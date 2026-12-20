// QA: build, serve, drive the live judge flow in headless Chromium against
// Stellar testnet. Fresh browser wallets, real transactions, screenshots.
// Set QA_FLOW=0 for screens-only. Proxy from env when present (VM egress).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
execFileSync("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });

function findChromium() {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).sort().reverse()) {
      for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = join(cache, dir, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}
const exe = findChromium();
if (!exe) { console.error("QA FAIL: no Chromium"); process.exit(1); }
const port = 4317;
const server = spawn("node", [join(root, "scripts/serve.mjs")], { env: { ...process.env, PORT: String(port) } });
const base = "http://127.0.0.1:" + port;
await new Promise((r) => setTimeout(r, 800));

const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY || "";
let proxy;
if (proxyUrl) {
  const u = new URL(proxyUrl);
  proxy = { server: u.protocol + "//" + u.hostname + ":" + u.port,
    username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    bypass: "127.0.0.1,localhost" };
}
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
// VM egress: browser tunnel is blocked, Node fetch is not. Forward testnet
// hosts through Node in QA only. Deployed app talks to RPC directly.
async function forwardRoutes(context) {
  if (!proxyUrl) return;
  await context.route(/soroban-testnet\.stellar\.org|horizon-testnet\.stellar\.org|friendbot\.stellar\.org/, async (route) => {
    const req = route.request();
    try {
      const res = await fetch(req.url(), { method: req.method(),
        headers: { "Content-Type": "application/json" }, body: req.postData() || undefined });
      const body = await res.text();
      await route.fulfill({ status: res.status, contentType: "application/json", body });
    } catch (e) { await route.abort(); }
  });
}
const errors = [];
let failed = false;
const check = (name, ok, extra = "") => { console.log(name + ": " + (ok ? "ok" : "FAIL") + (extra ? " " + extra : "")); if (!ok) failed = true; };

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await forwardRoutes(ctx);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/#arena");
  await page.waitForFunction(() => document.body.innerText.includes("ledger") &&
    !document.body.innerText.includes("Chain read pending"), null, { timeout: 60000 });
  let text = await page.evaluate(() => document.body.innerText);
  check("live chain read", /LIVE TESTNET/.test(text) && /ledger \d+/.test(text));
  check("no simulated copy", !/SIMULATED|DEMO SEED|10,000/.test(text));
  await page.screenshot({ path: join(root, "qa-desktop.png") });

  if (process.env.QA_FLOW !== "0") {
    const click = async (action, waitText, timeout = 120000) => {
      await page.click(`[data-action="${action}"]`);
      if (waitText) await page.waitForFunction((t) => document.body.innerText.includes(t), waitText, { timeout });
      console.log("flow " + action + " ok");
    };
    await click("setup", "Fund pool confirmed");
    await page.waitForFunction(() => !document.querySelector('[data-action="refill"]').disabled, null, { timeout: 60000 });
    await click("refill", "Refill arena clone confirmed");
    await page.waitForFunction(() => !document.querySelector('[data-action="drain"]').disabled, null, { timeout: 60000 });
    await click("drain", "Drain clone confirmed");
    await page.click('[data-screen="file"]');
    await click("file", "File case confirmed");
    await click("duplicate", "Duplicate filing confirmed");
    await click("dupRefund", "Duplicate bond refund confirmed");
    await page.click('[data-screen="room"]');
    console.log("waiting for ack deadline (90s window)...");
    await page.waitForFunction(() => /missed by (1[5-9]|[2-9]\d|\d{3,})s/.test(document.body.innerText), null, { timeout: 180000 });
    await click("escalate", "Escalate confirmed");
    await click("seat", "Seat approval confirmed");
    await click("aud1", "Auditor 1 approval confirmed");
    await click("aud2", "Auditor 2 approval confirmed");
    await click("tranche1", "Tranche 1 payout confirmed");
    await click("replay", "Patch replay rejected");
    await click("attest", "Patch attestation confirmed");
    await click("tranche2", "Tranche 2 payout confirmed");
    await click("spam", "bond slashed");
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem("gp_live_v1")));
    const { wallets, ...publicState } = state;
    writeFileSync(join(root, "..", "qa", "LIVE_FLOW.json"), JSON.stringify(publicState, null, 2));
    console.log("live flow state:", JSON.stringify({ programId: state.programId, caseId: state.caseId,
      dupCaseId: state.dupCaseId, spamCaseId: state.spamCaseId, drainTx: state.drain?.tx }));
    check("live flow txs", state.txLog.length >= 14, state.txLog.length + " txs");
    check("all tx success or patch fail", state.txLog.every((t) =>
      t.status === "SUCCESS" || t.label === "Patch replay attack"));
  }
  for (const screen of ["arena", "file", "room", "programs", "explorer", "passport", "agent"]) {
    await page.goto(base + "/#" + screen);
    await page.waitForTimeout(1200);
    const t = await page.evaluate(() => document.body.innerText);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check("screen " + screen, t.length > 200 && overflow <= 0 && !/SIMULATED|DEMO SEED/.test(t), "overflow=" + overflow);
  }
  const mob = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await forwardRoutes(mob);
  const mpage = await mob.newPage();
  mpage.on("console", (m) => { if (m.type() === "error") errors.push("mobile: " + m.text()); });
  mpage.on("pageerror", (e) => errors.push("mobile: " + String(e)));
  await mpage.goto(base + "/#arena");
  await mpage.waitForFunction(() => !document.body.innerText.includes("Chain read pending"), null, { timeout: 60000 });
  const moverflow = await mpage.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("mobile 390", moverflow <= 0, "overflow=" + moverflow);
  await mpage.screenshot({ path: join(root, "qa-mobile.png") });
  check("console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  console.error("QA exception:", e.message);
  try {
    const pages = browser.contexts()[0]?.pages() || [];
    if (pages[0]) {
      console.error("PAGE TEXT:", (await pages[0].evaluate(() => document.body.innerText)).slice(0, 1500));
      await pages[0].screenshot({ path: join(root, "qa-fail.png") });
    }
  } catch {}
  failed = true;
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? "QA FAILED" : "QA PASSED");
process.exit(failed ? 1 : 0);
