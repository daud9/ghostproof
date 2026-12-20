// QA: build, serve on a scratch port, screenshot desktop + mobile with
// headless Chromium, fail on console errors, overflow, or a broken flow.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
execFileSync("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });

function findChromium() {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).sort().reverse()) {
      for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux64/chrome"]) {
        const p = join(cache, dir, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}
const chrome = findChromium();
if (!chrome) { console.error("QA FAIL: no Chromium found. Set CHROMIUM_BIN."); process.exit(1); }

const port = 4317;
const server = spawn("node", [join(root, "scripts/serve.mjs")], { env: { ...process.env, PORT: String(port) } });
const base = "http://localhost:" + port;
await new Promise((r) => setTimeout(r, 700));

function run(args) {
  try {
    return execFileSync(chrome, ["--headless", "--disable-gpu", "--no-sandbox",
      "--enable-logging=stderr", "--v=0", "--virtual-time-budget=6000", ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return (e.stdout || "") + "\nSTDERR:\n" + (e.stderr || "");
  }
}
let failed = false;
try {
  for (const [name, size] of [["qa-desktop.png", "1440,1000"], ["qa-mobile.png", "390,844"]]) {
    const out = join(root, name);
    run(["--window-size=" + size, "--screenshot=" + out, base + "/#arena"]);
    const ok = existsSync(out) && statSync(out).size > 10000;
    console.log(name + ": " + (ok ? statSync(out).size + " bytes" : "MISSING/SMALL"));
    if (!ok) failed = true;
  }
  for (const screen of ["arena", "file", "room", "programs", "explorer", "passport", "agent"]) {
    for (const size of ["1440,1000", "390,844"]) {
      const dom = run(["--window-size=" + size, "--dump-dom", base + "/?qa=1#" + screen]);
      const m = dom.match(/data-qa="([^"]+)"/);
      const qa = m ? JSON.parse(m[1].replace(/&quot;/g, '"')) : null;
      const consoleErrors = (dom.match(/CONSOLE.*(error|Error|Uncaught)/g) || []).length;
      const ok = qa && qa.overflowX <= 0 && qa.errors.length === 0 && qa.railItems === 7 && consoleErrors === 0;
      console.log(screen + " @" + size + ": " + (ok ? "ok" : "FAIL " + JSON.stringify(qa) + " consoleErrors=" + consoleErrors));
      if (!ok) failed = true;
    }
  }
  const flowDom = run(["--window-size=1440,1000", "--dump-dom", base + "/?qa=flow#arena"]);
  const fm = flowDom.match(/data-flow="([^"]+)"/);
  const flow = fm ? JSON.parse(fm[1].replace(/&quot;/g, '"')) : null;
  const flowOk = flow && flow.drained && flow.proof && flow.filed && flow.duplicate &&
    flow.escalated && flow.tranche1 && flow.tranche2 && flow.replayFailed && flow.ghostScore === 47;
  console.log("judge flow drain>file>ghost>flip>pay>attest: " + (flowOk ? "ok " + JSON.stringify(flow) : "FAIL " + JSON.stringify(flow)));
  if (!flowOk) failed = true;
} finally {
  server.kill();
}
console.log(failed ? "QA FAILED" : "QA PASSED");
process.exit(failed ? 1 : 0);
