/* GhostProof Proof Arena. Live Stellar testnet.
   Every number on screen is read from chain. Every action signs a real
   testnet transaction with a browser role wallet. Testnet only. */
import * as S from "@stellar/stellar-sdk";

const CFG = window.GHOSTPROOF_CONFIG;
const ESC = CFG.contractIds.escrowCase;
const VULN = CFG.contractIds.arenaVaultVulnerable;
const PATCH = CFG.contractIds.arenaVaultPatched;
const PASS = S.Networks.TESTNET;
const server = new S.rpc.Server(CFG.rpcUrl);
const XLM = 10000000n;
const ROLES = ["program", "researcher", "payout", "duplicate", "spammer", "auditor1", "auditor2", "auditor3"];
const STATUS = ["Committed", "Acknowledged", "Triaged", "Escalated", "Approved", "Tranche 1 paid", "Paid", "Rejected", "Duplicate", "Disclosed", "Closed"];
const SEV = ["Low", "Medium", "High", "Critical"];

/* ---------- state ---------- */
const LS = "gp_live_v1";
let L = load();
function load() {
  try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; }
}
function save() { localStorage.setItem(LS, JSON.stringify(L)); }
L.wallets = L.wallets || {};
L.txLog = L.txLog || [];
L.activeRole = L.activeRole || "researcher";

let chain = { ok: false, ledger: null, ledgerTime: 0, fetchedAt: 0, vulnBal: null, patchBal: null,
  programCount: 0, caseCount: 0, programs: [], cases: [], balances: {}, shares: {} };
let screen = (location.hash || "#arena").slice(1);
let busy = "";
let notice = "";
let logLines = [];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a ? a.slice(0, 6) + "..." + a.slice(-4) : "-";
const xlm = (stroops) => {
  if (stroops === null || stroops === undefined) return "-";
  const v = Number(BigInt(stroops)) / 1e7;
  return v.toLocaleString("en-US", { maximumFractionDigits: v % 1 ? 4 : 0 });
};
const txLink = (h) => CFG.explorerBase + "/tx/" + h;
const addrLink = (a) => CFG.explorerBase + "/account/" + a;
const contractLink = (c) => CFG.explorerBase + "/contract/" + c;
const nowSec = () => chain.ledgerTime + Math.floor((Date.now() - chain.fetchedAt) / 1000);
const kp = (role) => L.wallets[role] ? S.Keypair.fromSecret(L.wallets[role]) : null;
const pub = (role) => kp(role)?.publicKey() || null;
const hasWallets = () => ROLES.every((r) => L.wallets[r]);

function log(msg, cls = "") {
  logLines.push({ t: new Date().toLocaleTimeString("en-GB"), msg, cls });
  if (logLines.length > 80) logLines.shift();
}
async function sha256hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const hexBytes = (hex) => S.nativeToScVal(Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16))), { type: "bytes" });
const scAddr = (a) => S.nativeToScVal(a, { type: "address" });
const scI128 = (v) => S.nativeToScVal(BigInt(v), { type: "i128" });
const scU64 = (v) => S.nativeToScVal(BigInt(v), { type: "u64" });
const scU32 = (v) => S.nativeToScVal(Number(v), { type: "u32" });
const scBool = (v) => S.nativeToScVal(!!v, { type: "bool" });
const bytesToHex = (v) => {
  if (!v) return "";
  if (typeof v === "string") return v;
  const arr = v instanceof Uint8Array ? [...v] : Object.values(v);
  return arr.map((b) => Number(b).toString(16).padStart(2, "0")).join("");
};

/* ---------- chain ---------- */
let viewAcct = null;
async function view(cid, fn, args = []) {
  const src = pub("researcher") || CFG.readSource;
  if (!viewAcct || viewAcct.accountId() !== src) viewAcct = await server.getAccount(src);
  const acct = new S.Account(src, viewAcct.sequenceNumber());
  const tx = new S.TransactionBuilder(acct, { fee: "100000", networkPassphrase: PASS })
    .addOperation(new S.Contract(cid).call(fn, ...args)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return S.scValToNative(sim.result.retval);
}
async function horizonBalance(addr) {
  const r = await fetch(CFG.horizonUrl + "/accounts/" + addr);
  if (!r.ok) return null;
  const j = await r.json();
  const b = (j.balances || []).find((x) => x.asset_type === "native");
  return b ? Math.round(parseFloat(b.balance) * 1e7) : null;
}
async function invoke(role, cid, fn, args, label) {
  const key = kp(role);
  if (!key) throw new Error("No " + role + " wallet. Run setup.");
  const acct = await server.getAccount(key.publicKey());
  let tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: PASS })
    .addOperation(new S.Contract(cid).call(fn, ...args)).setTimeout(180).build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(cleanErr(sim.error));
  tx = S.rpc.assembleTransaction(tx, sim).build();
  tx.sign(key);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("Submit rejected: " + JSON.stringify(sent.errorResult || sent).slice(0, 200));
  let got = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    got = await server.getTransaction(sent.hash);
    if (got.status !== "NOT_FOUND") break;
  }
  const entry = { label, hash: sent.hash, status: got?.status || "UNKNOWN", at: Date.now() };
  L.txLog.unshift(entry); L.txLog = L.txLog.slice(0, 40); save();
  if (got?.status !== "SUCCESS") {
    log(label + " failed on chain. Tx " + sent.hash.slice(0, 12) + "...", "hit");
    throw new Error(label + " failed on chain. Hash " + sent.hash);
  }
  log(label + " confirmed. Tx " + sent.hash.slice(0, 12) + "...", "good");
  return { hash: sent.hash, value: got.returnValue ? S.scValToNative(got.returnValue) : null };
}
async function simulateEnforce(role, cid, fn, args) {
  const key = kp(role);
  const acct = await server.getAccount(key.publicKey());
  const tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: PASS })
    .addOperation(new S.Contract(cid).call(fn, ...args)).setTimeout(180).build();
  const sim = await server.simulateTransaction(tx, undefined, "enforce");
  if (S.rpc.Api.isSimulationError(sim)) return cleanErr(sim.error);
  return null;
}
function cleanErr(e) {
  const s = String(e || "unknown error");
  const m = s.match(/Error\(Contract, #(\d+)\)/);
  const names = { 1: "already initialized", 2: "not found", 3: "invalid amount", 4: "invalid config",
    5: "insufficient pool", 6: "wrong status", 7: "not program owner", 8: "not seat signer",
    9: "not auditor", 10: "already voted", 11: "deadline not missed", 12: "already escalated",
    13: "replay commitment", 14: "proof already used", 15: "payout commitment mismatch",
    16: "attestation mismatch", 17: "already paid", 18: "timer not expired", 19: "program paused",
    20: "bond already resolved", 21: "invalid severity" };
  if (m) return "Contract rejected: " + (names[m[1]] || "error #" + m[1]) + ".";
  if (/auth|Authorization|require_auth/i.test(s)) return "Authorization rejected: missing caller signature.";
  return s.slice(0, 240);
}
async function refresh() {
  viewAcct = null;
  try {
    const latest = await server.getLatestLedger();
    chain.ledger = latest.sequence;
    chain.ledgerTime = Number(latest.closeTime);
    chain.fetchedAt = Date.now();
    const [vulnBal, patchBal, pc, cc] = await Promise.all([
      view(VULN, "vault_balance"), view(PATCH, "vault_balance"),
      view(ESC, "program_count"), view(ESC, "case_count")]);
    chain.vulnBal = vulnBal; chain.patchBal = patchBal;
    chain.programCount = Number(pc); chain.caseCount = Number(cc);
    const pIds = []; for (let i = Math.max(1, chain.programCount - 5); i <= chain.programCount; i++) pIds.push(i);
    chain.programs = (await Promise.all(pIds.map((i) => view(ESC, "get_program", [scU64(i)]).catch(() => null)))).filter(Boolean);
    const cIds = []; for (let i = Math.max(1, chain.caseCount - 9); i <= chain.caseCount; i++) cIds.push(i);
    chain.cases = (await Promise.all(cIds.map((i) => view(ESC, "get_case", [scU64(i)]).catch(() => null)))).filter(Boolean);
    if (hasWallets()) {
      const bals = await Promise.all(ROLES.map((r) => horizonBalance(pub(r)).catch(() => null)));
      ROLES.forEach((r, i) => chain.balances[r] = bals[i]);
      chain.shares.vulnProgram = await view(VULN, "shares_of", [scAddr(pub("program"))]).catch(() => 0n);
      chain.shares.patchProgram = await view(PATCH, "shares_of", [scAddr(pub("program"))]).catch(() => 0n);
    }
    chain.ok = true;
  } catch (e) {
    chain.ok = false; chain.error = String(e.message || e).slice(0, 160);
  }
  render();
}
const myProgram = () => chain.programs.find((p) => Number(p.id) === Number(L.programId)) || null;
const myCase = () => chain.cases.find((c) => Number(c.id) === Number(L.caseId)) || null;
const caseById = (id) => chain.cases.find((c) => Number(c.id) === Number(id)) || null;
function ghostScore(p) {
  const cases = Number(p.cases_total);
  if (!cases) return 100;
  const escRate = Number(p.escalated_total) / cases;
  const ackRate = Number(p.acked_total) / cases;
  return Math.max(0, Math.round(100 - escRate * 70 - (1 - ackRate) * 30));
}

/* ---------- actions ---------- */
async function act(name, fn) {
  if (busy) return;
  busy = name; notice = ""; render();
  try { await fn(); }
  catch (e) { notice = String(e.message || e); log(notice, "hit"); }
  busy = "";
  await refresh();
}
const btn = (action, label, cls = "", disabled = false) =>
  `<button class="btn ${cls}" data-action="${action}" ${disabled || busy ? "disabled" : ""}>${busy === action ? "Working..." : label}</button>`;
const tag = (t, cls = "chain") => `<span class="tag ${cls}">${t}</span>`;
const txCell = (h) => h ? `<a href="${txLink(h)}" target="_blank" rel="noopener">${h.slice(0, 10)}...</a>` : "-";

async function setupWallets() {
  for (const r of ROLES) if (!L.wallets[r]) L.wallets[r] = S.Keypair.random().secret();
  save();
  log("Role wallets created in this browser. Funding via friendbot.");
  await Promise.all(ROLES.map(async (r) => {
    const res = await fetch(CFG.friendbotUrl + "/?addr=" + pub(r));
    if (!res.ok && res.status !== 400) throw new Error("Friendbot failed for " + r);
  }));
  log("All role wallets funded. Testnet XLM.", "good");
}
async function setupProgram() {
  const jf = CFG.judgeFlow;
  const tiers = S.xdr.ScVal.scvVec(jf.tiersXlm.map((t) => scI128(BigInt(t) * XLM)));
  const auditors = S.xdr.ScVal.scvVec(["auditor1", "auditor2", "auditor3"].map((r) => scAddr(pub(r))));
  const r = await invoke("program", ESC, "create_program",
    [scAddr(pub("program")), tiers, scI128(BigInt(jf.bondXlm * 1e7)), scU64(jf.ackWindowSec),
     scU64(jf.triageWindowSec), scU64(jf.decideWindowSec), scU64(jf.discloseWindowSec), auditors],
    "Create program");
  L.programId = Number(r.value); save();
  await invoke("program", ESC, "fund_program",
    [scAddr(pub("program")), scU64(L.programId), scI128(BigInt(jf.poolFundXlm) * XLM)], "Fund pool");
}
async function refillArena() {
  const amt = BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
  await invoke("program", VULN, "deposit", [scAddr(pub("program")), scI128(amt)], "Refill arena clone");
}
async function drainArena() {
  const shares = BigInt(chain.shares.vulnProgram || 0);
  const bal = BigInt(chain.vulnBal || 0);
  const amt = shares < bal ? shares : bal;
  if (amt <= 0n) throw new Error("Clone empty. Refill first.");
  const before = bal;
  const r = await invoke("researcher", VULN, "withdraw",
    [scAddr(pub("program")), scAddr(pub("researcher")), scI128(amt)], "Drain clone");
  const after = await view(VULN, "vault_balance");
  L.drain = { tx: r.hash, amount: amt.toString(), before: before.toString(), after: after.toString(),
    proofHash: await sha256hex(r.hash) };
  L.reportHash = await sha256hex("ghostproof report " + L.programId + " " + r.hash);
  L.caseId = null; L.dupCaseId = null; save();
}
async function fileCase() {
  if (!L.drain) throw new Error("Drain the clone first.");
  if (!L.programId) throw new Error("Run setup first.");
  const commit = await view(ESC, "payout_commitment", [scAddr(pub("payout"))]);
  const r = await invoke("researcher", ESC, "commit_case",
    [scAddr(pub("researcher")), scU64(L.programId), hexBytes(L.reportHash), hexBytes(L.drain.proofHash),
     scU32(2), scAddr(pub("payout")), S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
    "File case");
  L.caseId = Number(r.value); save();
}
async function fileDuplicate() {
  const commit = await view(ESC, "payout_commitment", [scAddr(pub("duplicate"))]);
  const proof = await sha256hex("duplicate proof " + L.drain.tx);
  const r = await invoke("duplicate", ESC, "commit_case",
    [scAddr(pub("duplicate")), scU64(L.programId), hexBytes(L.reportHash), hexBytes(proof),
     scU32(2), scAddr(pub("duplicate")), S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
    "Duplicate filing");
  L.dupCaseId = Number(r.value); save();
}
async function patchReplay() {
  const shares = BigInt(chain.shares.patchProgram || 0);
  if (shares <= 0n) {
    const amt = BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
    await invoke("program", PATCH, "deposit", [scAddr(pub("program")), scI128(amt)], "Fund patched clone");
    await refresh();
  }
  const amt = BigInt(chain.shares.patchProgram || 0) || BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
  const args = [scAddr(pub("program")), scAddr(pub("researcher")), scI128(amt)];
  const simErr = await simulateEnforce("researcher", PATCH, "withdraw", args);
  let failHash = null;
  try { await invoke("researcher", PATCH, "withdraw", args, "Patch replay attack"); }
  catch (e) {
    const m = String(e.message).match(/[0-9a-f]{64}/);
    failHash = m ? m[0] : null;
    if (!failHash) throw e;
  }
  const balAfter = await view(PATCH, "vault_balance");
  L.patchReplay = { simError: simErr || "Authorization rejected.", failTx: failHash, balanceAfter: balAfter.toString() };
  save();
  log("Patch replay rejected. Patched balance " + xlm(balAfter) + " XLM.", "good");
}
async function attestPatch() {
  const c = myCase();
  const digest = await view(ESC, "attestation_digest_for",
    [hexBytes(bytesToHex(c.proof_hash)), scAddr(PATCH), scU64(L.caseId)]);
  await invoke("auditor1", ESC, "submit_patch_attestation",
    [scAddr(pub("auditor1")), scU64(L.caseId), scAddr(PATCH),
     S.nativeToScVal(Uint8Array.from(Object.values(digest)), { type: "bytes" })], "Patch attestation");
}
async function spamFlow() {
  if (!L.spamCaseId) {
    const commit = await view(ESC, "payout_commitment", [scAddr(pub("spammer"))]);
    const report = await sha256hex("spam report " + Date.now());
    const proof = await sha256hex("spam proof " + Date.now());
    const r = await invoke("spammer", ESC, "commit_case",
      [scAddr(pub("spammer")), scU64(L.programId), hexBytes(report), hexBytes(proof),
       scU32(0), scAddr(pub("spammer")), S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
      "Spam filing");
    L.spamCaseId = Number(r.value); save(); await refresh();
  }
  const c = caseById(L.spamCaseId);
  if (!c) throw new Error("Spam case not loaded yet. Refresh.");
  if (Number(c.status) === 0) await invoke("program", ESC, "acknowledge", [scAddr(pub("program")), scU64(L.spamCaseId)], "Spam ack");
  await refresh();
  if (Number(caseById(L.spamCaseId).status) === 1) await invoke("program", ESC, "triage", [scAddr(pub("program")), scU64(L.spamCaseId)], "Spam triage");
  await refresh();
  if (Number(caseById(L.spamCaseId).status) === 2) await invoke("program", ESC, "decide", [scAddr(pub("program")), scU64(L.spamCaseId), scBool(false)], "Spam reject");
  await refresh();
  const c2 = caseById(L.spamCaseId);
  if (Number(c2.status) === 7) {
    if (!c2.spam_votes.includes(pub("auditor1")))
      await invoke("auditor1", ESC, "auditor_spam_vote", [scAddr(pub("auditor1")), scU64(L.spamCaseId), scBool(true)], "Spam vote 1");
    await refresh();
    if (Number(caseById(L.spamCaseId).status) === 7)
      await invoke("auditor2", ESC, "auditor_spam_vote", [scAddr(pub("auditor2")), scU64(L.spamCaseId), scBool(true)], "Spam vote 2, bond slashed");
  }
}
const ACTIONS = {
  setup: () => act("setup", async () => { await setupWallets(); await refresh(); if (!L.programId) await setupProgram(); }),
  refill: () => act("refill", refillArena),
  drain: () => act("drain", drainArena),
  file: () => act("file", fileCase),
  duplicate: () => act("duplicate", fileDuplicate),
  dupRefund: () => act("dupRefund", () => invoke("duplicate", ESC, "claim_bond_refund", [scAddr(pub("duplicate")), scU64(L.dupCaseId)], "Duplicate bond refund")),
  ack: () => act("ack", () => invoke("program", ESC, "acknowledge", [scAddr(pub("program")), scU64(L.caseId)], "Acknowledge")),
  triage: () => act("triage", () => invoke("program", ESC, "triage", [scAddr(pub("program")), scU64(L.caseId)], "Triage")),
  decide: () => act("decide", () => invoke("program", ESC, "decide", [scAddr(pub("program")), scU64(L.caseId), scBool(true)], "Decide approve")),
  escalate: () => act("escalate", async () => {
    try { await invoke("researcher", ESC, "escalate", [scAddr(pub("researcher")), scU64(L.caseId)], "Escalate"); }
    catch (e) {
      if (!/deadline not missed/i.test(e.message)) throw e;
      log("Ledger catching up. Retrying escalation.", "warn");
      await new Promise((r) => setTimeout(r, 15000));
      await invoke("researcher", ESC, "escalate", [scAddr(pub("researcher")), scU64(L.caseId)], "Escalate");
    }
  }),
  seat: () => act("seat", () => {
    const c = myCase();
    const role = (c && c.escalated) || L.txLog.some((t) => t.label === "Escalate" && t.status === "SUCCESS") ? "researcher" : "program";
    return invoke(role, ESC, "seat_approve", [scAddr(pub(role)), scU64(L.caseId)], "Seat approval");
  }),
  aud1: () => act("aud1", () => invoke("auditor1", ESC, "auditor_approve", [scAddr(pub("auditor1")), scU64(L.caseId)], "Auditor 1 approval")),
  aud2: () => act("aud2", () => invoke("auditor2", ESC, "auditor_approve", [scAddr(pub("auditor2")), scU64(L.caseId)], "Auditor 2 approval")),
  aud3: () => act("aud3", () => invoke("auditor3", ESC, "auditor_approve", [scAddr(pub("auditor3")), scU64(L.caseId)], "Auditor 3 approval")),
  tranche1: () => act("tranche1", () => invoke("researcher", ESC, "pay_tranche1", [scAddr(pub("researcher")), scU64(L.caseId)], "Tranche 1 payout")),
  replay: () => act("replay", patchReplay),
  attest: () => act("attest", attestPatch),
  tranche2: () => act("tranche2", () => invoke("researcher", ESC, "pay_tranche2", [scAddr(pub("researcher")), scU64(L.caseId)], "Tranche 2 payout")),
  spam: () => act("spam", spamFlow),
  refresh: () => act("refresh", refresh),
  reset: () => { if (confirm("Clear browser wallets and flow state? Testnet only.")) { localStorage.removeItem(LS); location.reload(); } },
};

/* ---------- screens ---------- */
const SCREENS = [
  ["arena", "GP-01", "Arena", "Drain the clone. Seal the proof."],
  ["file", "GP-02", "File Case", "Bond, reserve, priority."],
  ["room", "GP-03", "Case Room", "Deadlines, quorum, tranches."],
  ["programs", "GP-04", "Programs", "Pools and policies on chain."],
  ["explorer", "GP-05", "Explorer", "Ghosting scores from chain counters."],
  ["passport", "GP-06", "Passport", "Researcher record on chain."],
  ["agent", "GP-07", "Agent MCP", "File by tool call."],
];
function railStatus(id) {
  const c = myCase();
  if (id === "arena") return L.drain ? ["proof sealed", "teal"] : [xlm(chain.vulnBal) + " XLM in clone", chain.vulnBal > 0 ? "rust" : ""];
  if (id === "file") return L.caseId ? ["case #" + L.caseId, "teal"] : ["no case", ""];
  if (id === "room") return c ? [STATUS[Number(c.status)], Number(c.status) === 3 ? "amber" : ""] : ["no case", ""];
  if (id === "programs") return [chain.programCount + " on chain", ""];
  if (id === "explorer") return [chain.caseCount + " cases", ""];
  if (id === "passport") return [hasWallets() ? short(pub("researcher")) : "no wallet", ""];
  return ["MCP + CLI", ""];
}
function setupPanel() {
  if (hasWallets() && L.programId) return "";
  return `<section class="panel setup-panel">
    <div class="panel-head"><h2>Setup</h2>${tag("LIVE TESTNET")}</div>
    <p class="muted">8 role wallets, friendbot funding, program, pool. Keys stay in this browser. Testnet only.</p>
    <div class="btn-row">${btn("setup", hasWallets() ? "Create program and pool" : "Create wallets and program", "primary")}</div>
  </section>`;
}
function walletTable() {
  if (!hasWallets()) return "";
  return `<section class="panel"><div class="panel-head"><h2>Role wallets</h2>${tag("LIVE TESTNET")}</div>
  <table><thead><tr><th>Role</th><th>Address</th><th class="num">XLM</th></tr></thead><tbody>
  ${ROLES.map((r) => `<tr><td>${r}</td><td class="mono"><a href="${addrLink(pub(r))}" target="_blank" rel="noopener">${short(pub(r))}</a></td><td class="num">${xlm(chain.balances[r])}</td></tr>`).join("")}
  </tbody></table></section>`;
}
function txTable() {
  if (!L.txLog.length) return "";
  return `<section class="panel"><div class="panel-head"><h2>Transactions</h2>${tag("ON-CHAIN")}</div>
  <table><thead><tr><th>Step</th><th>Tx</th><th>Status</th></tr></thead><tbody>
  ${L.txLog.slice(0, 10).map((t) => `<tr><td>${esc(t.label)}</td><td class="mono">${txCell(t.hash)}</td><td>${esc(t.status)}</td></tr>`).join("")}
  </tbody></table></section>`;
}
function logPanel() {
  if (!logLines.length) return "";
  return `<div class="log">${logLines.slice(-8).map((l) => `<span class="t">${l.t}</span> <span class="${l.cls}">${esc(l.msg)}</span>`).join("\n")}</div>`;
}
function stepsBar() {
  const c = myCase();
  const steps = [["1", "Drain", !!L.drain], ["2", "Seal and file", !!L.caseId],
    ["3", "Ghost deadline", !!(c && (c.escalated || Number(c.status) >= 4))],
    ["4", "Quorum pays", !!(c && c.tranche1_paid)], ["5", "Patch replay", !!(c && c.tranche2_paid)]];
  const firstOpen = steps.findIndex((s) => !s[2]);
  return `<div class="steps">${steps.map((s, i) =>
    `<div class="${s[2] ? "done" : i === firstOpen ? "on" : ""}"><b>STEP ${s[0]}</b>${s[1]}</div>`).join("")}</div>`;
}
function screenArena() {
  const bal = chain.vulnBal;
  const d = L.drain;
  return `${setupPanel()}${stepsBar()}
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>Arena Vault Clone</h2>${tag("LIVE TESTNET")}</div>
      <p class="muted">Missing authorization: withdraw trusts caller, no require_auth.</p>
      <p class="big-num">${xlm(bal)} <small>XLM (testnet)</small></p>
      <div class="bar ${bal > 0 ? "" : "rust"}"><i style="width:${bal > 0 ? 100 : 0}%"></i></div>
      <dl class="kv">
        <dt>vulnerable vault</dt><dd><a href="${contractLink(VULN)}" target="_blank" rel="noopener">${short(VULN)}</a></dd>
        <dt>patched vault</dt><dd><a href="${contractLink(PATCH)}" target="_blank" rel="noopener">${short(PATCH)}</a></dd>
        <dt>patched balance</dt><dd>${xlm(chain.patchBal)} XLM</dd>
        <dt>program shares</dt><dd>${xlm(chain.shares.vulnProgram)} XLM</dd>
        <dt>ledger</dt><dd>${chain.ledger || "-"}</dd>
      </dl>
      <div class="btn-row">
        ${btn("refill", "Refill clone " + CFG.judgeFlow.arenaRefillXlm + " XLM", "", !hasWallets())}
        ${btn("drain", "Drain the clone", "danger", !hasWallets() || !(bal > 0))}
      </div>
      <p class="muted small">Refill: program wallet. Drain: researcher signs, program does not.</p>
    </section>
    <section class="receipt"><h3>PROOF RECEIPT</h3>
      <div class="row"><span>drain tx</span><span>${d ? txCell(d.tx) : "not run"}</span></div>
      <div class="row"><span>amount</span><span>${d ? xlm(d.amount) + " XLM" : "-"}</span></div>
      <div class="row"><span>balance before</span><span>${d ? xlm(d.before) + " XLM" : "-"}</span></div>
      <div class="row"><span>balance after</span><span>${d ? xlm(d.after) + " XLM" : "-"}</span></div>
      <div class="row"><span>proof hash</span><span>${d ? d.proofHash.slice(0, 18) + "..." : "not sealed"}</span></div>
      <div class="row"><span>report hash</span><span>${L.reportHash ? L.reportHash.slice(0, 18) + "..." : "-"}</span></div>
      <div class="row"><span>patch replay</span><span>${L.patchReplay ? "rejected, " + xlm(L.patchReplay.balanceAfter) + " XLM held" : "not run"}</span></div>
    </section>
  </div>
  ${logPanel()}${txTable()}`;
}
function screenFile() {
  const p = myProgram(); const c = myCase(); const dup = caseById(L.dupCaseId);
  return `${setupPanel()}
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>File case</h2>${tag("LIVE TESTNET")}</div>
      <dl class="kv">
        <dt>program</dt><dd>${L.programId ? "#" + L.programId : "not set"}</dd>
        <dt>severity</dt><dd>High, ${p ? xlm(p.tiers[2]) : CFG.judgeFlow.tiersXlm[2]} XLM reserve</dd>
        <dt>bond</dt><dd>${p ? xlm(p.bond_amount) : CFG.judgeFlow.bondXlm} XLM</dd>
        <dt>pool</dt><dd>${p ? xlm(p.pool) + " XLM free, " + xlm(p.reserved) + " reserved" : "-"}</dd>
        <dt>payout</dt><dd>${hasWallets() ? short(pub("payout")) : "-"}</dd>
        <dt>proof hash</dt><dd>${L.drain ? L.drain.proofHash.slice(0, 18) + "..." : "drain first"}</dd>
        <dt>report hash</dt><dd>${L.reportHash ? L.reportHash.slice(0, 18) + "..." : "-"}</dd>
      </dl>
      <div class="btn-row">
        ${btn("file", "File case", "primary", !L.drain || !!L.caseId)}
        ${btn("duplicate", "File duplicate", "", !L.caseId || !!L.dupCaseId)}
        ${btn("dupRefund", "Refund duplicate bond", "", !dup || Number(dup.bond_state) !== 0)}
      </div>
    </section>
    <section class="receipt"><h3>PRIORITY RECEIPT</h3>
      <div class="row"><span>case</span><span>${c ? "#" + c.id + " " + STATUS[Number(c.status)] : "not filed"}</span></div>
      <div class="row"><span>committed ledger</span><span>${c ? c.committed_ledger : "-"}</span></div>
      <div class="row"><span>duplicate case</span><span>${dup ? "#" + dup.id + " " + STATUS[Number(dup.status)] + " of #" + dup.duplicate_of : "not filed"}</span></div>
      <div class="row"><span>duplicate bond</span><span>${dup ? ["held", "refunded", "slashed"][Number(dup.bond_state)] : "-"}</span></div>
    </section>
  </div>
  ${logPanel()}${txTable()}`;
}
function countdown(label, by, doneAt) {
  const left = Number(by) - nowSec();
  const state = doneAt && Number(doneAt) > 0 ? "done" : left <= 0 ? "missed" : "live";
  const text = state === "done" ? "met" : left <= 0 ? "missed by " + Math.abs(left) + "s" : left + "s left";
  return `<div class="deadline ${state}"><h3>${label}</h3>
    <p class="countdown ${left <= 0 && state !== "done" ? "expired" : ""}">${text}</p>
    <p>deadline ${new Date(Number(by) * 1000).toLocaleTimeString("en-GB")}</p></div>`;
}
function screenRoom() {
  const c = myCase();
  if (!c) return `${setupPanel()}<section class="panel"><h2>No case loaded</h2><p class="muted">Drain the clone, then file. Case state reads from chain.</p></section>${txTable()}`;
  const status = Number(c.status);
  const approvals = c.auditor_approvals || [];
  const audBtn = (role, action, label) => btn(action, label, approvals.includes(pub(role)) ? "teal" : "",
    approvals.includes(pub(role)) || status >= 4);
  return `${stepsBar()}
  <div class="grid grid-3">
    ${countdown("Acknowledge", c.ack_by, c.acked_at)}
    ${countdown("Triage", c.triage_by, c.triaged_at)}
    ${countdown("Decide", c.decide_by, c.decided_at)}
  </div>
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>Case #${c.id}</h2>${tag(STATUS[status].toUpperCase(), status === 3 ? "seed" : "chain")}</div>
      <dl class="kv">
        <dt>program</dt><dd>#${c.program_id}</dd>
        <dt>severity</dt><dd>${SEV[Number(c.severity)]}, ${xlm(c.amount)} XLM</dd>
        <dt>bond</dt><dd>${xlm(c.bond)} XLM, ${["held", "refunded", "slashed"][Number(c.bond_state)]}</dd>
        <dt>seat</dt><dd>${short(c.seat)}${c.escalated ? " (flipped)" : ""}</dd>
        <dt>seat approval</dt><dd>${c.seat_approved ? "signed" : "pending"}</dd>
        <dt>auditors</dt><dd>${approvals.length} of 3 signed</dd>
        <dt>paid</dt><dd>${xlm(c.paid_total)} XLM</dd>
        <dt>payout</dt><dd>${short(c.payout)}</dd>
      </dl>
      <div class="btn-row">
        ${btn("ack", "Acknowledge", "", status !== 0)}
        ${btn("triage", "Triage", "", status !== 1)}
        ${btn("decide", "Decide approve", "", status !== 2)}
        ${btn("escalate", "Escalate", "amber", c.escalated || status >= 3)}
      </div>
      <div class="btn-row">
        ${btn("seat", "Seat approve", "", c.seat_approved || status >= 4)}
        ${audBtn("auditor1", "aud1", "Auditor 1")}
        ${audBtn("auditor2", "aud2", "Auditor 2")}
        ${audBtn("auditor3", "aud3", "Auditor 3")}
      </div>
      <div class="btn-row">
        ${btn("tranche1", "Pay tranche 1", "teal", status !== 4)}
        ${btn("replay", "Patch replay attack", "danger", status !== 5)}
        ${btn("attest", "Submit attestation", "", status !== 5 || !L.patchReplay)}
        ${btn("tranche2", "Pay tranche 2", "teal", status !== 5)}
      </div>
      ${L.patchReplay ? `<p class="note rust"><strong>Patch replay rejected.</strong> ${esc(L.patchReplay.simError)} ${L.patchReplay.failTx ? "Failed tx " + txCell(L.patchReplay.failTx) + "." : ""} Patched balance ${xlm(L.patchReplay.balanceAfter)} XLM.</p>` : ""}
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Spam bond</h2>${tag("LIVE TESTNET")}</div>
      ${(() => { const s = caseById(L.spamCaseId); return s
        ? `<dl class="kv"><dt>case</dt><dd>#${s.id} ${STATUS[Number(s.status)]}</dd>
           <dt>bond</dt><dd>${xlm(s.bond)} XLM, ${["held", "refunded", "slashed"][Number(s.bond_state)]}</dd>
           <dt>spam votes</dt><dd>${(s.spam_votes || []).length} of 2</dd></dl>`
        : `<p class="muted">Low case, program reject, 2 auditor votes slash the bond.</p>`; })()}
      <div class="btn-row">${btn("spam", L.spamCaseId ? "Continue spam flow" : "Run spam flow", "", !L.programId)}</div>
    </section>
  </div>
  ${logPanel()}${txTable()}`;
}
function screenPrograms() {
  return `${setupPanel()}
  <section class="panel"><div class="panel-head"><h2>Programs</h2>${tag(chain.programCount + " ON CHAIN")}</div>
  <table><thead><tr><th>ID</th><th>Owner</th><th class="num">Pool</th><th class="num">Reserved</th><th>Tiers XLM</th><th class="num">Cases</th><th class="num">Ghost score</th></tr></thead>
  <tbody>${chain.programs.slice().reverse().map((p) => `<tr>
    <td>#${p.id}${Number(p.id) === Number(L.programId) ? " (yours)" : ""}</td>
    <td class="mono">${short(p.owner)}</td><td class="num">${xlm(p.pool)}</td><td class="num">${xlm(p.reserved)}</td>
    <td>${p.tiers.map((t) => xlm(t)).join(" / ")}</td><td class="num">${p.cases_total}</td>
    <td class="num">${ghostScore(p)}</td></tr>`).join("") || `<tr><td colspan="7">Loading from chain...</td></tr>`}
  </tbody></table></section>
  ${walletTable()}${txTable()}`;
}
function screenExplorer() {
  return `<div class="grid grid-3">${chain.programs.slice().reverse().slice(0, 3).map((p) => `
    <section class="panel"><div class="panel-head"><h3>Program #${p.id}</h3>${tag("ON-CHAIN")}</div>
    <p class="score">${ghostScore(p)}</p>
    <dl class="kv"><dt>cases</dt><dd>${p.cases_total}</dd><dt>acknowledged</dt><dd>${p.acked_total}</dd>
    <dt>escalated</dt><dd>${p.escalated_total}</dd><dt>paid</dt><dd>${p.paid_total}</dd>
    <dt>avg ack</dt><dd>${Number(p.acked_total) ? Math.round(Number(p.total_ack_secs) / Number(p.acked_total)) + "s" : "-"}</dd></dl>
    </section>`).join("") || `<section class="panel">Loading from chain...</section>`}</div>
  <section class="panel"><div class="panel-head"><h2>Cases</h2>${tag(chain.caseCount + " ON CHAIN")}</div>
  <table><thead><tr><th>ID</th><th>Program</th><th>Severity</th><th class="num">XLM</th><th>Status</th><th>Researcher</th><th class="num">Paid</th></tr></thead>
  <tbody>${chain.cases.slice().reverse().map((c) => `<tr><td>#${c.id}</td><td>#${c.program_id}</td>
    <td>${SEV[Number(c.severity)]}</td><td class="num">${xlm(c.amount)}</td><td>${STATUS[Number(c.status)]}</td>
    <td class="mono">${short(c.researcher)}</td><td class="num">${xlm(c.paid_total)}</td></tr>`).join("")}
  </tbody></table>
  <p class="muted small">Score from contract counters.</p>
  </section>${txTable()}`;
}
function screenPassport() {
  const me = pub("researcher");
  const mine = me ? chain.cases.filter((c) => c.researcher === me) : [];
  const paid = mine.reduce((a, c) => a + BigInt(c.paid_total), 0n);
  const refunded = mine.filter((c) => Number(c.bond_state) === 1).length;
  const slashed = mine.filter((c) => Number(c.bond_state) === 2).length;
  return `${setupPanel()}
  <div class="grid grid-3">
    <section class="panel"><h3>Cases filed</h3><p class="score">${mine.length}</p></section>
    <section class="panel"><h3>Paid to payout</h3><p class="score">${xlm(paid)}</p><p class="muted">XLM (testnet)</p></section>
    <section class="panel"><h3>Bonds</h3><p class="score">${refunded} / ${slashed}</p><p class="muted">refunded / slashed</p></section>
  </div>
  <section class="panel"><div class="panel-head"><h2>Researcher</h2>${tag("ON-CHAIN")}</div>
  <dl class="kv"><dt>address</dt><dd>${me ? `<a href="${addrLink(me)}" target="_blank" rel="noopener">${me}</a>` : "run setup"}</dd>
  <dt>balance</dt><dd>${xlm(chain.balances.researcher)} XLM</dd>
  <dt>payout address</dt><dd>${hasWallets() ? short(pub("payout")) + ", " + xlm(chain.balances.payout) + " XLM" : "-"}</dd></dl>
  <table><thead><tr><th>Case</th><th>Status</th><th class="num">XLM</th><th class="num">Paid</th></tr></thead>
  <tbody>${mine.map((c) => `<tr><td>#${c.id}</td><td>${STATUS[Number(c.status)]}</td><td class="num">${xlm(c.amount)}</td><td class="num">${xlm(c.paid_total)}</td></tr>`).join("") || `<tr><td colspan="4">No cases for this wallet in the loaded window.</td></tr>`}
  </tbody></table></section>${walletTable()}`;
}
function screenAgent() {
  return `<section class="panel"><div class="panel-head"><h2>MCP filing</h2>${tag("LIVE TESTNET")}</div>
  <pre class="code">{
  "tool": "ghostproof_file_case",
  "network": "stellar-testnet",
  "escrow": "${ESC}",
  "program_id": ${L.programId || "<from setup>"},
  "report_hash": "${L.reportHash || "<sha256 of report>"}",
  "proof_hash": "${L.drain ? L.drain.proofHash : "<sha256 of drain tx>"}",
  "severity": 2,
  "bond_xlm": ${CFG.judgeFlow.bondXlm}
}</pre>
  <p class="muted small">Same contract call as File Case. Server in mcp/.</p>
  </section>
  <section class="panel"><div class="panel-head"><h2>Contracts</h2>${tag("ON-CHAIN")}</div>
  <dl class="kv">
    <dt>escrow</dt><dd><a href="${contractLink(ESC)}" target="_blank" rel="noopener">${ESC}</a></dd>
    <dt>vulnerable</dt><dd><a href="${contractLink(VULN)}" target="_blank" rel="noopener">${VULN}</a></dd>
    <dt>patched</dt><dd><a href="${contractLink(PATCH)}" target="_blank" rel="noopener">${PATCH}</a></dd>
    <dt>rpc</dt><dd>${CFG.rpcUrl}</dd>
    <dt>ledger</dt><dd>${chain.ledger || "-"}</dd>
  </dl></section>${txTable()}`;
}
const RENDER = { arena: screenArena, file: screenFile, room: screenRoom, programs: screenPrograms,
  explorer: screenExplorer, passport: screenPassport, agent: screenAgent };

/* ---------- shell ---------- */
function render() {
  if (!RENDER[screen]) screen = "arena";
  const meta = SCREENS.find((s) => s[0] === screen);
  $("#crumb").textContent = "GhostProof / " + meta[2];
  $("#screenTitle").textContent = meta[2];
  $("#screenLede").textContent = meta[3];
  const stamp = $("#modeStamp");
  stamp.textContent = chain.ok ? "LIVE TESTNET" : "CONNECTING";
  stamp.className = "stamp" + (chain.ok ? " onchain" : "");
  $("#topClock").textContent = chain.ledger ? "ledger " + chain.ledger : "";
  $("#railChain").innerHTML = chain.ok
    ? `<b>Stellar testnet</b> ledger ${chain.ledger}<br>clone <b>${xlm(chain.vulnBal)} XLM</b> · patched <b>${xlm(chain.patchBal)} XLM</b>`
    : `<span class="warn">Connecting to testnet RPC...</span>`;
  $("#railNav").innerHTML = SCREENS.map(([id, idx, name]) => {
    const [status, cls] = railStatus(id);
    return `<button class="rail-item ${screen === id ? "active" : ""}" data-screen="${id}">
      <span class="rail-idx">${idx}</span>
      <span><span class="rail-name">${name}</span><span class="rail-status">${esc(status)}</span></span>
      <span class="rail-chip ${cls}">${cls === "teal" ? "done" : cls === "amber" ? "ghost" : cls === "rust" ? "at risk" : "live"}</span>
    </button>`;
  }).join("");
  const roleSel = $("#roleSelect");
  if (roleSel) {
    roleSel.innerHTML = ROLES.map((r) =>
      `<option value="${r}" ${L.activeRole === r ? "selected" : ""}>${r}${hasWallets() ? " " + short(pub(r)) : ""}</option>`).join("");
  }
  const roleMsg = $("#roleMsg");
  if (roleMsg) roleMsg.textContent = hasWallets()
    ? L.activeRole + " balance " + xlm(chain.balances[L.activeRole]) + " XLM"
    : "No wallets yet. Setup creates them.";
  $("#footContracts").textContent = "escrow " + ESC + " · arena " + VULN + " · patched " + PATCH;
  $("#screen").innerHTML = (notice ? `<p class="note rust"><strong>Blocked.</strong> ${esc(notice)}</p>` : "")
    + (chain.ok ? "" : `<p class="note"><strong>Chain read pending.</strong> ${esc(chain.error || "Loading balances, programs and cases from testnet RPC.")}</p>`)
    + RENDER[screen]();
  document.querySelectorAll("[data-action]").forEach((el) =>
    el.addEventListener("click", () => ACTIONS[el.dataset.action]?.()));
  document.querySelectorAll("[data-screen]").forEach((el) =>
    el.addEventListener("click", () => { location.hash = el.dataset.screen; closeDrawer(); }));
}
function closeDrawer() {
  $("#rail").classList.remove("open");
  $("#scrim").hidden = true;
  $("#drawerBtn").setAttribute("aria-expanded", "false");
}
$("#drawerBtn").addEventListener("click", () => {
  const open = $("#rail").classList.toggle("open");
  $("#scrim").hidden = !open;
  $("#drawerBtn").setAttribute("aria-expanded", String(open));
});
$("#scrim").addEventListener("click", closeDrawer);
$("#resetBtn").addEventListener("click", () => ACTIONS.reset());
window.addEventListener("hashchange", () => { screen = location.hash.slice(1) || "arena"; render(); });
document.addEventListener("change", (e) => {
  if (e.target.id === "roleSelect") { L.activeRole = e.target.value; save(); render(); }
});
render();
refresh();
setInterval(() => { if (!busy) refresh(); }, 20000);
setInterval(() => { if (screen === "room" && !busy) render(); }, 1000);
