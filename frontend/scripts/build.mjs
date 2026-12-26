// Build: bundle src/app.js with esbuild (Stellar SDK inlined), copy shell,
// inline config, fail on dishonest copy.
import { cpSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, statSync } from "node:fs";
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

const bannedCopy = ["SIMULATED", "DEMO SEED", "demoSeed", "What judges can check", "Why a clone", "10,000"];
const checkedFiles = [
  ...["index.html", "styles.css", "app.js"].map((f) => [f, readFileSync(join(src, f), "utf8")]),
  ...readdirSync(join(src, "lib")).filter((f) => f.endsWith(".js"))
    .map((f) => ["lib/" + f, readFileSync(join(src, "lib", f), "utf8")]),
];
for (const [f, text] of checkedFiles) {
  if (text.includes("\u2014")) throw new Error(f + " contains an em dash");
  for (const banned of bannedCopy) {
    if (text.includes(banned)) throw new Error(f + " contains banned copy: " + banned);
  }
}
const appSrc = readFileSync(join(src, "app.js"), "utf8");
if (!appSrc.includes("LIVE TESTNET")) throw new Error("app.js must label live testnet");
console.log("build ok: dist bundle " + statSync(join(dist, "app.js")).size + " bytes");
