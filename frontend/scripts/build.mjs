// Build: bundle src/app.js with esbuild (Stellar SDK inlined), copy shell,
// inline config, fail on dishonest copy.
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");
const dist = join(root, "dist");
const config = JSON.parse(readFileSync(join(src, "config.json"), "utf8"));
if (!config.contractIds || !config.rpcUrl) throw new Error("config.json must carry contractIds and rpcUrl");
if (config.demoSeed) throw new Error("demoSeed is banned: live chain reads only");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const f of ["index.html", "styles.css"]) cpSync(join(src, f), join(dist, f));
cpSync(join(src, "config.json"), join(dist, "config.json"));
writeFileSync(join(dist, "config.js"),
  "window.GHOSTPROOF_CONFIG = " + JSON.stringify(config) + ";\n");
await build({ entryPoints: [join(src, "app.js")], bundle: true, minify: true,
  format: "iife", platform: "browser", target: "es2022", outfile: join(dist, "app.js") });

for (const f of ["index.html", "styles.css"]) {
  const text = readFileSync(join(dist, f), "utf8");
  if (text.includes("\u2014")) throw new Error(f + " contains an em dash");
}
const appSrc = readFileSync(join(src, "app.js"), "utf8");
for (const banned of ["SIMULATED", "DEMO SEED", "demoSeed", "What judges can check", "Why a clone", "10,000"]) {
  if (appSrc.includes(banned)) throw new Error("app.js contains banned copy: " + banned);
}
if (!appSrc.includes("LIVE TESTNET")) throw new Error("app.js must label live testnet");
console.log("build ok: dist bundle " + statSync(join(dist, "app.js")).size + " bytes");
