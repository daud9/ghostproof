// QA: build, serve, drive the live UI in headless Chromium against Stellar
// testnet. Fresh encrypted demo wallets, real transactions end to end:
// setup, lock/unlock, program, arena drain, encrypted report filing,
// duplicate, ghost-deadline escalation, quorum, tranches, patch replay,
// spam bond slash, explorer/passport/agent, refresh persistence, pending
// reconcile, desktop + mobile overflow, zero console errors.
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
      await route.fulfill({ status: res.status,
        contentType: res.headers.get("content-type") || "application/json", body });
    } catch (e) { await route.abort(); }
  });
}

const errors = [];
const results = [];
let failed = false;
let modalsConfirmed = 0;
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra || "") });
  console.log(name + ": " + (ok ? "ok" : "FAIL") + (extra ? " " + extra : ""));
  if (!ok) failed = true;
};
const BANNED = /SIMULATED|DEMO SEED/; // 10,000 XLM is a real friendbot balance
const PASS = "QaVault!" + Math.random().toString(36).slice(2, 10) + "9";
const INJECTED_HASH = "dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d";

const text = (page) => page.evaluate(() => document.body.innerText);
async function waitText(page, needle, timeout = 120000) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), needle, { timeout });
}
async function waitChain(page, timeout = 180000) {
  await page.waitForFunction(() => /ledger \d+/.test(document.body.innerText) &&
    !document.body.innerText.includes("Chain read pending"), null, { timeout });
}
async function gotoScreen(page, screen) {
  await page.evaluate((s) => { location.hash = s; }, screen);
  await page.waitForTimeout(600);
}
const gpState = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("gp_v2") || "null"));
// Tx records confirm inside pollTx, before the action handler saves its
// follow-up state (drain, caseId, patchReplay). Wait for that state.
async function waitGp(page, expr, timeout = 60000) {
  await page.waitForFunction((e) => {
    const s = JSON.parse(localStorage.getItem("gp_v2") || "{}");
    return !!Function("s", "return (" + e + ")")(s);
  }, expr, { timeout });
}
const txRecords = (page) => page.evaluate(() => {
  try { return JSON.parse(localStorage.getItem("gp_txs_v2") || "{}").txs || []; }
  catch { return []; }
});

// Confirm any confirmation modal currently open. Returns true if clicked.
async function confirmModalIfOpen(page) {
  const modalText = await page.evaluate(() => {
    const btn = document.querySelector("#modalConfirmBtn");
    if (!btn) return null;
    const t = document.querySelector(".modal")?.innerText || "";
    btn.click();
    return t;
  }).catch(() => null);
  if (modalText != null) {
    modalsConfirmed++;
    if (modalsConfirmed === 1) {
      check("confirmation modal shows signer and network",
        /signer/i.test(modalText) && /Stellar testnet/.test(modalText),
        modalText.split("\n").slice(0, 4).join(" / "));
    }
    await page.waitForTimeout(300);
    return true;
  }
  return false;
}

async function waitEnabled(page, action, timeout = 90000) {
  const sel = `[data-action="${action}"]`;
  try {
    await page.waitForFunction((s) => {
      const el = document.querySelector(s);
      return el && !el.disabled;
    }, sel, { timeout });
  } catch {
    const ctx = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return "button not found";
      return (el.closest(".action")?.innerText || el.innerText || "").slice(0, 400);
    }, sel).catch(() => "?");
    throw new Error(`action ${action} never enabled: ${ctx}`);
  }
  return sel;
}

// Click an action, confirm every modal it raises, wait for its tx record
// (matched by label) to reach a terminal state.
async function clickTx(page, action, label, opts = {}) {
  const expectFail = !!opts.expectFail;
  const attempts = opts.attempts || 1;
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const before = new Set((await txRecords(page)).filter((t) => t.label === label).map((t) => t.id));
    const sel = await waitEnabled(page, action, opts.enableTimeout || 90000);
    await page.click(sel);
    const deadline = Date.now() + (opts.timeout || 180000);
    let rec = null;
    while (Date.now() < deadline) {
      await confirmModalIfOpen(page);
      const txs = await txRecords(page);
      rec = txs.find((t) => t.label === label && !before.has(t.id) &&
        ["confirmed", "failed", "rejected"].includes(t.state)) || null;
      if (rec) break;
      const t = await text(page);
      if (t.includes("Blocked.") && !(await page.$("#modalConfirmBtn"))) {
        const inFlight = txs.some((x) => x.label === label && !before.has(x.id) &&
          ["preparing", "awaiting_signature", "submitted", "pending", "unknown"].includes(x.state));
        if (!inFlight) {
          const notice = t.split("\n").find((l) => l.includes("Blocked.")) || "";
          rec = { label, state: "blocked", error: notice };
          break;
        }
      }
      await page.waitForTimeout(700);
    }
    if (rec && ((expectFail && rec.state === "failed") || (!expectFail && rec.state === "confirmed"))) {
      console.log(`flow ${action} -> ${label} ${rec.state} ${rec.hash || ""}`);
      return rec;
    }
    lastErr = new Error(`${label} ended ${rec ? rec.state : "timeout"} ${rec?.error || ""} ${rec?.hash || ""}`);
    console.log(`flow ${action} attempt ${attempt} failed: ${lastErr.message}`);
    if (attempt < attempts) await page.waitForTimeout(opts.retryWait || 8000);
  }
  throw lastErr;
}

// Click a non-tx action and wait for a text marker.
async function clickWait(page, action, needle, timeout = 120000) {
  const sel = await waitEnabled(page, action);
  await page.click(sel);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await confirmModalIfOpen(page);
    if ((await text(page)).includes(needle)) { console.log(`flow ${action} ok (${needle})`); return; }
    await page.waitForTimeout(600);
  }
  throw new Error(`${action} did not produce "${needle}". Page: ${(await text(page)).slice(0, 800)}`);
}

async function writeLiveFlow(page, note) {
  try {
    const state = await gpState(page);
    const txs = await txRecords(page);
    if (!state) return null;
    const out = {
      generatedAt: new Date().toISOString(),
      network: "Stellar testnet",
      note: note || "QA live flow, public state only. Wallets and vault stripped.",
      programId: state.programId, caseId: state.caseId,
      dupCaseId: state.dupCaseId, spamCaseId: state.spamCaseId,
      drainTx: state.drain?.tx || null,
      proofHash: state.drain?.proofHash || null,
      patchReplayFailTx: state.patchReplay?.failTx || null,
      counts: {
        txs: txs.length,
        confirmed: txs.filter((t) => t.state === "confirmed").length,
        failed: txs.filter((t) => t.state === "failed").length,
      },
      txs: txs.map((t) => ({ label: t.label, hash: t.hash, state: t.state,
        caseId: t.caseId ?? null, programId: t.programId ?? null })),
    };
    writeFileSync(join(root, "..", "qa", "LIVE_FLOW.json"), JSON.stringify(out, null, 2) + "\n");
    console.log("LIVE_FLOW.json written:", JSON.stringify(out.counts),
      "program", out.programId, "case", out.caseId, "dup", out.dupCaseId, "spam", out.spamCaseId);
    return out;
  } catch (e) { console.log("LIVE_FLOW write failed:", e.message); return null; }
}

let page = null;
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await forwardRoutes(ctx);
  page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  page.on("response", (r) => { if (r.status() >= 400) console.log("HTTP " + r.status() + " " + r.url().slice(0, 120)); });
  page.on("download", (d) => d.cancel().catch(() => {}));

  // ---- Desktop arena, live chain read ----
  await page.goto(base + "/#arena");
  await waitChain(page);
  let t = await text(page);
  check("desktop live chain read", /LIVE TESTNET/.test(t) && /ledger \d+/.test(t));
  check("desktop no banned copy", !BANNED.test(t));
  check("arena named attacker/victim", /Victim:/.test(t) && /Attacker:/.test(t));
  await page.screenshot({ path: join(root, "qa-desktop.png") });

  if (process.env.QA_FLOW !== "0") {
    // ---- Setup: passphrase, create + friendbot fund wallets ----
    await page.fill("#f-setupPass", PASS);
    await page.fill("#f-setupPass2", PASS);
    await page.click('[data-action="setupWallets"]');
    // setupWallets creates the vault, funds all roles, lands on Programs.
    let funded = false;
    for (let i = 0; i < 4 && !funded; i++) {
      try {
        await page.waitForFunction(() =>
          document.body.innerText.includes("All 8 demo roles funded") ||
          document.body.innerText.includes("Blocked."), null, { timeout: 180000 });
      } catch { /* fall through to retry check */ }
      t = await text(page);
      if (t.includes("All 8 demo roles funded")) funded = true;
      else {
        console.log("setup funding retry", i, (t.split("\n").find((l) => l.includes("Blocked.")) || "").slice(0, 200));
        await gotoScreen(page, "wallet");
        const sel = await waitEnabled(page, "fundAll", 10000).catch(() => null);
        if (sel) await page.click(sel);
        await page.waitForTimeout(2000);
      }
    }
    check("create + friendbot fund 8 wallets", funded);
    if (!funded) throw new Error("wallet funding never completed");
    await gotoScreen(page, "programs");
    await waitChain(page);

    const storage = await page.evaluate(() => {
      const all = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i); all[k] = localStorage.getItem(k) || "";
      }
      return all;
    });
    check("gp_vault_v2 exists", !!storage.gp_vault_v2);
    check("gp_live_v1 absent", !("gp_live_v1" in storage));
    const secretHit = Object.entries(storage).find(([, v]) => /S[A-Z2-7]{55}/.test(v));
    check("no plaintext secret in localStorage", !secretHit, secretHit ? "key " + secretHit[0] : "");
    const st0 = await gpState(page);
    check("8 role addresses stored (public only)",
      ["program", "researcher", "payout", "duplicate", "spammer", "auditor1", "auditor2", "auditor3"]
        .every((r) => /^G[A-Z2-7]{55}$/.test(st0.addresses[r] || "")));

    // ---- Lock, wrong passphrase, unlock ----
    await page.click('[data-action="lock"] >> nth=0');
    await page.waitForFunction(() => document.body.innerText.includes("Vault locked"), null, { timeout: 30000 });
    check("lock vault", true);
    await page.fill("#f-unlockPass", "wrong-passphrase-qa");
    await page.click('[data-action="unlock"]');
    await waitText(page, "Wrong passphrase", 60000);
    check("wrong passphrase rejected", true);
    await page.fill("#f-unlockPass", PASS);
    await clickWait(page, "unlock", "Vault unlocked", 60000);
    check("unlock with correct passphrase", true);

    // ---- Create program (short windows) + fund pool ----
    await gotoScreen(page, "programs");
    await page.waitForSelector("#f-ackWindow", { timeout: 60000 });
    const auditors = await page.evaluate(() => [0, 1, 2].map((i) =>
      document.querySelector("#f-auditor" + i)?.value || ""));
    if (auditors.some((a) => !a)) {
      const st = await gpState(page);
      for (let i = 0; i < 3; i++) await page.fill("#f-auditor" + i, st.addresses["auditor" + (i + 1)]);
    }
    await page.fill("#f-programLabel", "QA program");
    await page.fill("#f-ackWindow", "30");
    await page.fill("#f-triageWindow", "60");
    await page.fill("#f-decideWindow", "90");
    await page.fill("#f-discloseWindow", "60");
    // Create invokes create_program then fund_program (initial fund default).
    const createP = clickTx(page, "createProgram", "Create program");
    const createRec = await createP;
    // Second modal (initial pool fund) may still be pending; confirm loop.
    let fundRec = null;
    for (let i = 0; i < 240 && !fundRec; i++) {
      await confirmModalIfOpen(page);
      fundRec = (await txRecords(page)).find((x) => x.label === "Fund program pool" && x.state === "confirmed") || null;
      if (!fundRec) await page.waitForTimeout(700);
    }
    check("create program tx confirmed", createRec.state === "confirmed", createRec.hash);
    check("initial pool fund tx confirmed", !!fundRec, fundRec?.hash || "missing");
    let st = await gpState(page);
    const programId = st.programId;
    check("program id recorded", Number.isInteger(programId), "program #" + programId);
    // Exercise Manage > Fund pool explicitly too.
    await waitChain(page);
    const fund2 = await clickTx(page, "program:fund", "Fund program #" + programId);
    check("fund pool (manage) confirmed", fund2.state === "confirmed", fund2.hash);

    // ---- Arena refill + drain, proof receipt ----
    await gotoScreen(page, "arena");
    await waitChain(page);
    const refill = await clickTx(page, "refill", "Refill vulnerable vault");
    check("arena refill confirmed", refill.state === "confirmed", refill.hash);
    const drain = await clickTx(page, "drain", "Drain vulnerable vault");
    check("arena drain confirmed", drain.state === "confirmed", drain.hash);
    await waitGp(page, "s.drain && s.drain.tx === '" + drain.hash + "'");
    await page.waitForFunction((h) => document.body.innerText.includes(h),
      drain.hash.slice(0, 10), { timeout: 60000 });
    await waitChain(page);
    t = await text(page);
    st = await gpState(page);
    check("proof receipt shows drain tx",
      t.includes("PROOF RECEIPT") && !!st.drain?.tx && t.includes(st.drain.tx.slice(0, 10)),
      st.drain?.tx || "");
    check("proof hash sealed", /^[0-9a-f]{64}$/.test(st.drain?.proofHash || ""));

    // ---- File Case: real editor, program key, review, encrypt, file ----
    await gotoScreen(page, "file");
    await page.waitForSelector("#f-draft-programId", { timeout: 60000 });
    await page.waitForFunction((id) =>
      [...document.querySelectorAll("#f-draft-programId option")].some((o) => o.value === String(id)),
      programId, { timeout: 120000 });
    await page.selectOption("#f-draft-programId", String(programId));
    await page.waitForTimeout(800);
    await page.selectOption("#f-draft-severity", "2");
    await page.waitForTimeout(500);
    const stamp = Date.now();
    await page.fill("#f-draft-title", "Arena vault withdraw lacks caller authorization " + stamp);
    await page.fill("#f-draft-description",
      "The vulnerable arena vault withdraw function trusts the caller argument and never requires caller authorization, so any account can withdraw another depositor shares to itself. QA run " + stamp + ".");
    await page.fill("#f-draft-impact",
      "Full loss of victim deposits in the vulnerable vault to an unauthenticated attacker in one transaction.");
    await page.fill("#f-draft-reproduction",
      "1. Victim deposits and gains shares. 2. Attacker calls withdraw naming the victim as caller and itself as recipient. 3. Victim shares move to the attacker. Drain tx is bound as proof.");
    await page.fill("#f-draft-poc", "Live drain transaction " + st.drain.tx + " on Stellar testnet.");
    await page.fill("#f-draft-remediation",
      "Require caller authorization in withdraw and check share ownership before paying out, as the patched vault does.");
    await page.fill("#f-draft-evidence",
      "https://stellar.expert/explorer/testnet/tx/" + st.drain.tx);
    const draftCheck = await page.evaluate(() => ({
      payout: document.querySelector("#f-draft-payoutAddress")?.value || "",
      proofHash: document.querySelector("#f-draft-proofHash")?.value || "",
    }));
    check("draft payout + proof hash prefilled",
      /^G[A-Z2-7]{55}$/.test(draftCheck.payout) && draftCheck.proofHash === st.drain.proofHash);
    // Program key setup (generate) if not already on file.
    t = await text(page);
    if (!t.includes("KEY ON FILE")) {
      await clickWait(page, "genProgramKey:" + programId, "KEY ON FILE", 60000);
    }
    check("program report key generated", (await text(page)).includes("KEY ON FILE"));
    await clickWait(page, "reviewReport", "duplicate precheck", 60000);
    t = await text(page);
    check("review commitment + prechecks",
      /commitment/.test(t) && t.includes("no matching commitment") && t.includes("proof not used"));
    await clickWait(page, "encryptPackage", "stored locally, envelopes only", 60000);
    check("report encrypted (envelopes only)", true);
    const fileRec = await clickTx(page, "fileCase", "File case");
    await waitGp(page, "s.caseId");
    st = await gpState(page);
    const caseId = st.caseId;
    check("case filed on chain", fileRec.state === "confirmed" && Number.isInteger(caseId),
      "case #" + caseId + " " + fileRec.hash);
    await waitText(page, "FILING RECEIPT", 60000);

    // ---- Duplicate demo + refund ----
    const dupRec = await clickTx(page, "fileDuplicate", "Duplicate filing (demo)");
    await waitGp(page, "s.dupCaseId");
    st = await gpState(page);
    check("duplicate case filed", dupRec.state === "confirmed" && Number.isInteger(st.dupCaseId),
      "dup #" + st.dupCaseId + " " + dupRec.hash);
    await waitChain(page);
    const dupRefund = await clickTx(page, "dupRefund", "Duplicate bond refund");
    check("duplicate bond refunded", dupRefund.state === "confirmed", dupRefund.hash);

    // ---- Refresh persistence (vault locks on reload by design) ----
    await page.reload();
    await waitChain(page);
    await gotoScreen(page, "room");
    await page.waitForFunction((id) => document.body.innerText.includes("Case #" + id),
      caseId, { timeout: 120000 });
    t = await text(page);
    check("refresh persistence: case still selected", t.includes("Case #" + caseId));
    await gotoScreen(page, "file");
    await waitChain(page);
    t = await text(page);
    check("refresh persistence: tx panel shows confirmed txs",
      t.includes("Transactions") && t.includes("File case") && t.includes("confirmed"));

    // ---- Pending reconcile: inject known SUCCESS hash as pending ----
    await page.evaluate((hash) => {
      const raw = JSON.parse(localStorage.getItem("gp_txs_v2") || "{}");
      raw.txs = raw.txs || [];
      const now = Date.now();
      raw.txs.unshift({ id: "qa-injected-pending", label: "QA injected pending reconcile",
        hash, contractId: null, fn: null, signer: null, role: "qa",
        caseId: null, programId: null, state: "pending", attempts: 0, error: null,
        createdAt: now, updatedAt: now, history: [{ state: "pending", at: now }] });
      localStorage.setItem("gp_txs_v2", JSON.stringify(raw));
    }, INJECTED_HASH);
    await page.reload();
    let reconciled = null;
    for (let i = 0; i < 260 && !reconciled; i++) {
      const rec = (await txRecords(page)).find((x) => x.id === "qa-injected-pending");
      if (rec && rec.state === "confirmed") reconciled = rec;
      else await page.waitForTimeout(700);
    }
    check("pending tx reconciles to confirmed on reload", !!reconciled, INJECTED_HASH);
    await gotoScreen(page, "wallet");
    await waitChain(page);
    t = await text(page);
    check("reconciled tx visible in tx panel",
      t.includes("QA injected pending reconcile") && t.includes("confirmed"));
    // Unlock again for the signing flow.
    await page.fill("#f-unlockPass", PASS);
    await clickWait(page, "unlock", "Vault unlocked", 60000);
    check("unlock after reload", true);

    // ---- Case Room: ack missed, escalate, quorum, tranches, replay ----
    await gotoScreen(page, "room");
    await waitChain(page);
    const selBtn = `[data-action="selectCase:${caseId}"]`;
    if (await page.$(selBtn)) await page.click(selBtn);
    await page.waitForFunction(() => /missed by \d+s/.test(document.body.innerText), null, { timeout: 180000 });
    check("ack deadline missed shown", true);
    const esc = await clickTx(page, "case:escalate", "Escalate case #" + caseId, { attempts: 3, retryWait: 10000 });
    check("escalate confirmed", esc.state === "confirmed", esc.hash);
    const seat = await clickTx(page, "case:seat", "Seat approve case #" + caseId);
    check("seat approve (chain seat) confirmed", seat.state === "confirmed", seat.hash);
    const a1 = await clickTx(page, "case:auditorApprove:0", "Auditor 1 approve case #" + caseId);
    check("auditor 1 approve confirmed", a1.state === "confirmed", a1.hash);
    const a2 = await clickTx(page, "case:auditorApprove:1", "Auditor 2 approve case #" + caseId);
    check("auditor 2 approve confirmed", a2.state === "confirmed", a2.hash);
    const tr1 = await clickTx(page, "case:tranche1", "Pay tranche 1 case #" + caseId);
    check("tranche 1 confirmed", tr1.state === "confirmed", tr1.hash);
    // Patch replay: may first fund the patched vault (extra modal + tx).
    const replayP = clickTx(page, "replay", "Patch replay attack", { expectFail: true, timeout: 240000 });
    const replay = await replayP;
    check("patch replay rejected on chain", replay.state === "failed", replay.hash);
    await waitGp(page, "s.patchReplay && s.patchReplay.failTx");
    st = await gpState(page);
    check("patch replay recorded failed, balance held",
      st.patchReplay?.failed === true &&
      BigInt(st.patchReplay.balanceAfter) >= BigInt(st.patchReplay.balanceBefore),
      "before " + st.patchReplay?.balanceBefore + " after " + st.patchReplay?.balanceAfter);
    const attest = await clickTx(page, "case:attest", "Submit patch attestation case #" + caseId);
    check("patch attestation confirmed", attest.state === "confirmed", attest.hash);
    const tr2 = await clickTx(page, "case:tranche2", "Pay tranche 2 case #" + caseId);
    check("tranche 2 confirmed", tr2.state === "confirmed", tr2.hash);
    await waitChain(page);
    t = await text(page);
    check("case paid in room", /Paid|paid total/.test(t) && t.includes("Case #" + caseId));

    // ---- Spam flow steps ----
    try {
      const steps = [
        ["spam:file", "Spam demo filing"], ["spam:ack", "Spam ack"],
        ["spam:triage", "Spam triage"], ["spam:reject", "Spam reject"],
        ["spam:vote0", "Spam vote 1"], ["spam:vote1", "Spam vote 2"],
      ];
      for (const [action, label] of steps) {
        const rec = await clickTx(page, action, label, { timeout: 180000 });
        check("spam step " + label, rec.state === "confirmed", rec.hash);
        await waitChain(page);
      }
      st = await gpState(page);
      await page.waitForFunction(() => /slashed/.test(document.body.innerText),
        null, { timeout: 90000 }).catch(() => {});
      t = await text(page);
      check("spam bond slashed", Number.isInteger(st.spamCaseId) && /slashed/.test(t),
        "spam #" + st.spamCaseId);
    } catch (e) {
      check("spam flow complete", false, "partial: " + e.message.slice(0, 300));
    }

    // ---- Explorer, programs detail, passport share, agent ----
    await gotoScreen(page, "explorer");
    await waitChain(page);
    t = await text(page);
    check("explorer formula published",
      t.includes("Ghost score, computed from the full case set") &&
      t.includes("Fewer than 3 sampled cases"));
    check("explorer score or insufficient data", /Insufficient data|\d+ (responsive|mixed|ghosting|slow)/i.test(t) || t.includes("Insufficient data"));
    const pager = t.match(/Page (\d+) of (\d+)/);
    check("explorer pagination controls", !!pager &&
      !!(await page.$('[data-action^="page:explorer:"]')), pager ? pager[0] : "no pager");
    if (pager && Number(pager[2]) > 1) {
      await page.click('[data-action="page:explorer:2"]');
      await page.waitForFunction(() => document.body.innerText.includes("Page 2 of"), null, { timeout: 30000 });
      check("explorer next page", true);
      await page.click('[data-action="page:explorer:1"]');
      await page.waitForFunction(() => document.body.innerText.includes("Page 1 of"), null, { timeout: 30000 });
      check("explorer previous page", true);
    }
    await gotoScreen(page, "programs");
    await waitChain(page);
    const progBtn = `[data-action="selectProgram:${programId}"]`;
    if (await page.$(progBtn)) await page.click(progBtn);
    await page.waitForTimeout(800);
    t = await text(page);
    check("programs detail (windows, ghost score)",
      t.includes("Program #" + programId) && t.includes("30s / 60s / 90s / 60s") &&
      (t.includes("Insufficient data") || t.includes("ghost score")));
    st = await gpState(page);
    const researcher = st.addresses.researcher;
    await page.goto(base + "/?passport=" + researcher + "#passport");
    await waitChain(page);
    t = await text(page);
    check("passport share link loads", t.includes("?passport=" + researcher) &&
      t.includes("Cases filed") && t.includes("Researcher passport"));
    await gotoScreen(page, "agent");
    await page.waitForTimeout(800);
    t = await text(page);
    check("agent screen honest MCP text",
      t.includes("Not hosted") && /No keys, no signing/.test(t) && /human/i.test(t));
    check("confirmation modals confirmed each invoke", modalsConfirmed >= 15, modalsConfirmed + " modals");

    await writeLiveFlow(page);
    // Clear ?passport= for the screen sweeps.
    await page.goto(base + "/#arena");
    await waitChain(page);
  }

  // ---- Desktop screen sweep ----
  for (const screen of ["arena", "file", "room", "programs", "explorer", "passport", "agent", "wallet"]) {
    await gotoScreen(page, screen);
    await page.waitForTimeout(1000);
    const tt = await text(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check("desktop screen " + screen, tt.length > 200 && overflow <= 0 && !BANNED.test(tt), "overflow=" + overflow);
  }

  // ---- Mobile 390x844, every screen (same populated state) ----
  await page.setViewportSize({ width: 390, height: 844 });
  for (const screen of ["arena", "file", "room", "programs", "explorer", "passport", "agent", "wallet"]) {
    await gotoScreen(page, screen);
    await page.waitForTimeout(1000);
    const tt = await text(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check("mobile screen " + screen, tt.length > 200 && overflow <= 0 && !BANNED.test(tt), "overflow=" + overflow);
    if (screen === "arena") await page.screenshot({ path: join(root, "qa-mobile.png") });
    if (screen === "room") await page.screenshot({ path: join(root, "qa-mobile-room.png") });
  }
  check("console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  console.error("QA exception:", e.message);
  failed = true;
  if (page) {
    try {
      console.error("PAGE TEXT:", (await text(page)).slice(0, 2000));
      await page.screenshot({ path: join(root, "qa-fail.png") });
      await writeLiveFlow(page, "QA partial flow (exception). Public state only. Wallets and vault stripped.");
    } catch {}
  }
} finally {
  await browser.close().catch(() => {});
  server.kill();
}
console.log("checks: " + results.filter((r) => r.ok).length + "/" + results.length + " passed, modals " + modalsConfirmed);
console.log(failed ? "QA FAILED" : "QA PASSED");
process.exit(failed ? 1 : 0);
