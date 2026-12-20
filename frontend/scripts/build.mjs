// Build: copy src to dist, inline config.json as config.js so first frame
// needs no fetch, and fail the build on copy or honesty violations.
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");
const dist = join(root, "dist");

const config = JSON.parse(readFileSync(join(src, "config.json"), "utf8"));
if (!config.demoSeed || !config.contractIds || !config.txLinks) {
  throw new Error("config.json must carry contractIds, txLinks, demoSeed");
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const f of ["index.html", "styles.css", "app.js"]) cpSync(join(src, f), join(dist, f));
cpSync(join(src, "config.json"), join(dist, "config.json"));
writeFileSync(join(dist, "config.js"),
  "window.GHOSTPROOF_CONFIG = " + JSON.stringify(config) + ";\n");

// Gates: no em dash in shipped copy, no external assets, demo seed labeled.
for (const f of ["index.html", "styles.css", "app.js"]) {
  const text = readFileSync(join(dist, f), "utf8");
  if (text.includes("\u2014")) throw new Error(f + " contains an em dash");
  if (/https?:\/\/(?!stellar\.expert)/.test(text.replace(/stellar\.expert[^\s"']*/g, ""))) {
    // explorer links are built from config at runtime; literal externals fail
    const bad = text.match(/https?:\/\/[^\s"')]+/g) || [];
    const real = bad.filter((u) => !u.includes("stellar.expert") && !u.includes("www.w3.org"));
    if (real.length) throw new Error(f + " references external asset: " + real[0]);
  }
}
const app = readFileSync(join(dist, "app.js"), "utf8");
if (!app.includes("DEMO SEED")) throw new Error("app.js must label demo seed values");
console.log("build ok: dist/index.html, styles.css, app.js, config.js, config.json");
