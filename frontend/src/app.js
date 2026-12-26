/* GhostProof Proof Arena. LIVE TESTNET.
   Every number on screen is read from chain. Every action shows its signer
   and signs a real testnet transaction. Demo wallet keys live only in an
   encrypted browser vault. Reports are encrypted locally, never fabricated. */
import * as S from "@stellar/stellar-sdk";
import {
  encryptVault, decryptVault, generateReportKeypair, exportPublicKeyJwk,
  exportPrivateKeyJwk, encryptReportForRecipient, decryptReport,
  reportCommitment, validateReport,
} from "./lib/crypto.js";
import {
  detectFreighter, connectFreighter, signWithFreighter, watchFreighter,
} from "./lib/freighter.js";
import {
  TxStore, createTxRecord, transition, applyPollResult, classifyPollResult,
} from "./lib/txlifecycle.js";
import {
  STATUS_NAMES, SEVERITY_NAMES, GHOST_FORMULA_TEXT, ghostScore, paginate,
  completenessLabel, filterCases, filterPrograms, sortCases, sortPrograms,
  passportStats, caseTimeline, rolesForAddress, seatRole,
} from "./lib/chainstate.js";

const CFG = window.GHOSTPROOF_CONFIG;
const ESC = CFG.contractIds.escrowCase;
const VULN = CFG.contractIds.arenaVaultVulnerable;
const PATCH = CFG.contractIds.arenaVaultPatched;
const PASS = S.Networks.TESTNET;
const server = new S.rpc.Server(CFG.rpcUrl);
const XLM = 10000000n;
const ROLES = ["program", "researcher", "payout", "duplicate", "spammer", "auditor1", "auditor2", "auditor3"];
const STATUS = STATUS_NAMES;
const SEV = SEVERITY_NAMES;
const BOND_STATES = ["held", "refunded", "slashed"];
const CATEGORIES = ["authorization", "escrow accounting", "deadline logic", "reentrancy",
  "access control", "arithmetic", "oracle", "other"];

/* ---------- persistent non-secret state (gp_v2) and encrypted vault ---------- */
const LS2 = "gp_v2";
const VAULT_KEY = "gp_vault_v2";
const LEGACY_KEY = "gp_live_v1";
const defaults = () => ({
  v: 2, programId: null, caseId: null, selectedCaseId: null, selectedProgramId: null,
  dupCaseId: null, spamCaseId: null, drain: null, patchReplay: null,
  addresses: {}, draft: null, packages: [], programKeys: {}, labels: {},
  fundStatus: {}, ui: {}, lastReceipt: null,
});
let L = defaults();
try {
  const raw = JSON.parse(localStorage.getItem(LS2) || "null");
  if (raw && raw.v === 2) L = { ...defaults(), ...raw };
} catch { /* corrupted state recovers to defaults, vault is separate */ }
function save() {
  try { localStorage.setItem(LS2, JSON.stringify(L)); }
  catch { notice = "Local storage is full or blocked. Export your vault and report packages now."; }
}
let legacy = null;
try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || "null"); } catch { legacy = null; }
const legacyHasWallets = !!(legacy && legacy.wallets &&
  Object.values(legacy.wallets).some((s) => typeof s === "string" && s.startsWith("S")));
if (legacy && !legacyHasWallets) {
  for (const k of ["programId", "caseId", "drain", "patchReplay"]) {
    if (L[k] == null && legacy[k] != null) L[k] = legacy[k];
  }
  localStorage.removeItem(LEGACY_KEY);
  legacy = null;
  save();
}
/* In-memory secrets only. Cleared by Lock. Never persisted in plaintext. */
let V = null;              // decrypted vault: { wallets, reportKeys }
let sessionPass = null;    // kept in memory so new report keys can be re-encrypted
let decryptedView = null;  // { commitment, which, report } memory only
const vaultExists = () => !!localStorage.getItem(VAULT_KEY);
const unlocked = () => !!V;
const secretOf = (role) => V?.wallets?.[role] || null;
const pub = (role) => L.addresses?.[role] || null;
const hasDemoAddresses = () => ROLES.every((r) => pub(r));
function roleOfAddress(addr) {
  if (!addr) return null;
  return ROLES.find((r) => pub(r) === addr) || null;
}
async function persistVault() {
  if (!V || !sessionPass) throw new Error("Vault is locked.");
  const blob = await encryptVault(V, sessionPass);
  localStorage.setItem(VAULT_KEY, JSON.stringify(blob));
}
async function unlockVault(passphrase) {
  const raw = localStorage.getItem(VAULT_KEY);
  if (!raw) throw new Error("No encrypted vault in this browser yet.");
  let data;
  try { data = await decryptVault(JSON.parse(raw), passphrase); }
  catch { throw new Error("Wrong passphrase, or the vault is corrupted."); }
  V = { wallets: data.wallets || {}, reportKeys: data.reportKeys || {} };
  sessionPass = passphrase;
  for (const r of ROLES) {
    if (V.wallets[r]) {
      try { L.addresses[r] = S.Keypair.fromSecret(V.wallets[r]).publicKey(); } catch { /* skip bad entry */ }
    }
  }
  for (const k of ["auditor0", "auditor1", "auditor2"]) delete U.bind[k];
  if (L.draft && !L.draft.payoutAddress && L.addresses.payout) L.draft.payoutAddress = L.addresses.payout;
  save();
}
function lockVault() {
  V = null; sessionPass = null; decryptedView = null;
  log("Vault locked. In-memory secrets cleared.", "warn");
}

/* ---------- tx store ---------- */
const txStore = new TxStore(localStorage, "gp_txs_v2");

/* ---------- ephemeral UI state ---------- */
let screen = (location.hash || "#arena").slice(1).split("?")[0];
let notice = "";
let logLines = [];
const busySet = new Set();
let modal = null; // { title, bodyHtml, confirmLabel, resolve }
const U = {
  bind: {}, roomTab: "all", fileStep: "edit", reviewed: null,
  explorerPage: 1, passportPage: 1, programCasesPage: 1,
  passportAddr: new URLSearchParams(location.search).get("passport") || "",
  fundBusy: {}, setupStep: "",
};
let chain = {
  ok: false, error: "", ledger: null, ledgerTime: 0, fetchedAt: 0,
  vulnBal: null, patchBal: null, programCount: 0, caseCount: 0,
  programs: [], cases: [], loadedPrograms: 0, loadedCases: 0, scanning: false,
  balances: {}, shares: {}, stale: false,
};
let F = { available: false, connected: false, address: null, network: null, isTestnet: false, checked: false };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a ? String(a).slice(0, 6) + "..." + String(a).slice(-4) : "-";
const num = (v) => Number(v ?? 0);
function xlm(stroops) {
  if (stroops === null || stroops === undefined || stroops === "") return "-";
  let v;
  try { v = BigInt(stroops); } catch { return "-"; }
  const neg = v < 0n; if (neg) v = -v;
  const whole = v / XLM; const frac = v % XLM;
  const fracText = frac ? "." + frac.toString().padStart(7, "0").replace(/0+$/, "") : "";
  return (neg ? "-" : "") + whole.toLocaleString("en-US") + fracText;
}
function parseXlm(text, field) {
  const t = String(text ?? "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(t)) throw new Error(field + " must be a positive XLM amount, up to 7 decimals.");
  const [w, f = ""] = t.split(".");
  const v = BigInt(w) * XLM + BigInt(f.padEnd(7, "0") || "0");
  if (v <= 0n) throw new Error(field + " must be greater than zero.");
  return v;
}
const txLink = (h) => CFG.explorerBase + "/tx/" + h;
const addrLink = (a) => CFG.explorerBase + "/account/" + a;
const contractLink = (c) => CFG.explorerBase + "/contract/" + c;
const nowSec = () => chain.ledgerTime
  ? chain.ledgerTime + Math.floor((Date.now() - chain.fetchedAt) / 1000)
  : Math.floor(Date.now() / 1000);
const fmtTime = (secs) => num(secs) > 0
  ? new Date(num(secs) * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })
  : "-";
function log(msg, cls = "") {
  logLines.push({ t: new Date().toLocaleTimeString("en-GB"), msg, cls });
  if (logLines.length > 80) logLines.shift();
}
async function sha256hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const hexBytes = (hex) => S.nativeToScVal(
  Uint8Array.from(String(hex).match(/../g).map((h) => parseInt(h, 16))), { type: "bytes" });
const scAddr = (a) => S.nativeToScVal(a, { type: "address" });
const scI128 = (v) => S.nativeToScVal(BigInt(v), { type: "i128" });
const scU64 = (v) => S.nativeToScVal(BigInt(v), { type: "u64" });
const scU32 = (v) => S.nativeToScVal(Number(v), { type: "u32" });
const scBool = (v) => S.nativeToScVal(!!v, { type: "bool" });
const scVecAddr = (list) => S.xdr.ScVal.scvVec(list.map(scAddr));
const scVecI128 = (list) => S.xdr.ScVal.scvVec(list.map(scI128));
function bytesToHex(v) {
  if (!v) return "";
  if (typeof v === "string") return v.toLowerCase();
  const arr = v instanceof Uint8Array ? [...v] : Object.values(v);
  return arr.map((b) => Number(b).toString(16).padStart(2, "0")).join("");
}
const isValidAddr = (a) => { try { return S.StrKey.isValidEd25519PublicKey(String(a || "").trim()); } catch { return false; } };
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
window.addEventListener("unhandledrejection", (e) => {
  notice = "Unexpected error: " + String(e.reason?.message || e.reason || "unknown").slice(0, 240);
  render();
});

/* ---------- signer resolution: displayed signer is the actual signer ---------- */
/* Returns { ok, address, role, type } or { ok:false, reason, address, role }. */
function resolveSigner(requiredAddress, roleLabel) {
  const role = roleLabel || roleOfAddress(requiredAddress) ||
    (F.address === requiredAddress ? "freighter" : "signer");
  if (!requiredAddress) return { ok: false, reason: "No signer address known yet.", role };
  if (F.address && F.address === requiredAddress) {
    if (!F.isTestnet) return { ok: false, address: requiredAddress, role, type: "Freighter",
      reason: "Freighter is on " + (F.network || "another network") + ". Switch Freighter to Testnet to sign." };
    return { ok: true, address: requiredAddress, role, type: "Freighter" };
  }
  const demoRole = roleOfAddress(requiredAddress);
  if (demoRole) {
    if (unlocked() && secretOf(demoRole)) {
      return { ok: true, address: requiredAddress, role: demoRole, type: "demo wallet" };
    }
    return { ok: false, address: requiredAddress, role: demoRole, type: "demo wallet",
      reason: "Unlock the demo vault to sign as " + demoRole + " (" + short(requiredAddress) + ")." };
  }
  return { ok: false, address: requiredAddress, role,
    reason: "Required signer is " + role + " " + short(requiredAddress) +
      ". No unlocked demo wallet or connected Freighter matches that address." };
}
/* For anyone-can-call actions: prefer a named demo role, else Freighter. */
function anyoneSigner(preferredRole, roleLabel) {
  if (preferredRole && pub(preferredRole)) {
    const s = resolveSigner(pub(preferredRole), roleLabel || preferredRole);
    if (s.ok) return s;
    if (F.address && F.isTestnet) return { ok: true, address: F.address, role: roleLabel || "caller", type: "Freighter" };
    return s;
  }
  if (F.address) return resolveSigner(F.address, roleLabel || "caller");
  return { ok: false, role: roleLabel || "caller",
    reason: "Set up and unlock demo wallets, or connect Freighter, to sign." };
}
function requireSigner(signer) {
  if (!signer?.ok || !signer.address) {
    throw new Error(signer?.reason || "No signer available for this action.");
  }
  return signer;
}
function signerChip(signer) {
  if (!signer) return "";
  const cls = signer.ok ? "" : " blocked";
  const addr = signer.address ? short(signer.address) : "no address";
  const type = signer.type || "no wallet";
  return `<span class="signer-chip${cls}">signer <b>${esc(signer.role)}</b> ${esc(addr)} ` +
    `<span class="wallet-type">${esc(type)}</span></span>`;
}

/* ---------- confirmation modal ---------- */
function confirmModal({ title, rows, confirmLabel = "Confirm and sign", danger = false }) {
  return new Promise((resolve) => {
    modal = { title, rows, confirmLabel, danger, resolve };
    renderModal();
  });
}
function renderModal() {
  const root = $("#modalRoot");
  if (!modal) { root.innerHTML = ""; return; }
  root.innerHTML = `<div class="modal-backdrop" data-action="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(modal.title)}">
      <h2>${esc(modal.title)}</h2>
      <p class="muted small">Check the signer before you confirm. Nothing signs silently.</p>
      <dl class="kv">${modal.rows.map(([k, v]) =>
        `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="modal-actions">
        <button class="btn ghost" data-action="modal-cancel">Cancel</button>
        <button class="btn ${modal.danger ? "danger" : "primary"}" data-action="modal-confirm" id="modalConfirmBtn">${esc(modal.confirmLabel)}</button>
      </div>
    </div></div>`;
  $("#modalConfirmBtn")?.focus();
}
function closeModal(value) {
  const m = modal; modal = null; renderModal();
  if (m) m.resolve(value);
}

/* ---------- chain reads ---------- */
let viewAcct = null;
async function view(cid, fn, args = [], srcOverride = null) {
  const src = srcOverride || pub("researcher") || F.address || CFG.readSource;
  if (!viewAcct || viewAcct.accountId() !== src) viewAcct = await server.getAccount(src);
  const acct = new S.Account(src, viewAcct.sequenceNumber());
  const tx = new S.TransactionBuilder(acct, { fee: "100000", networkPassphrase: PASS })
    .addOperation(new S.Contract(cid).call(fn, ...args)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(cleanErr(sim.error));
  return S.scValToNative(sim.result.retval);
}
async function horizonBalance(addr) {
  /* Native SAC balance via RPC simulation. Horizon would 404 (and log a
     console error) for every not-yet-funded demo role. Null = no account. */
  if (!addr) return null;
  try {
    return BigInt(await view(CFG.contractIds.nativeXlmSac, "balance",
      [scAddr(addr)], CFG.readSource));
  } catch { return null; }
}
function cleanErr(e) {
  const s = String(e?.message || e || "unknown error");
  const m = s.match(/Error\(Contract, #(\d+)\)/);
  const names = { 1: "already initialized", 2: "not found", 3: "invalid amount", 4: "invalid config",
    5: "insufficient pool", 6: "wrong status", 7: "not program owner", 8: "not seat signer",
    9: "not auditor", 10: "already voted", 11: "deadline not missed", 12: "already escalated",
    13: "replay commitment: same researcher already filed this report", 14: "proof already used",
    15: "payout commitment mismatch", 16: "attestation mismatch", 17: "already paid",
    18: "timer not expired", 19: "program paused", 20: "bond already resolved", 21: "invalid severity" };
  if (m) return "Contract rejected: " + (names[m[1]] || "error #" + m[1]) + ".";
  if (/auth|Authorization|require_auth/i.test(s)) return "Authorization rejected: missing caller signature.";
  return s.slice(0, 280);
}
const programById = (id) => chain.programs.find((p) => num(p.id) === num(id)) || null;
const caseById = (id) => chain.cases.find((c) => num(c.id) === num(id)) || null;
const selectedCase = () => caseById(L.selectedCaseId ?? L.caseId);
const selectedProgram = () => programById(L.selectedProgramId ?? L.programId);

let refreshing = false;
async function refresh(opts = {}) {
  if (refreshing) return;
  refreshing = true;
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
    chain.ok = true; chain.error = ""; chain.stale = false;
    /* Direct reads for selected ids first, so selection survives any scan gap. */
    const [directProgram, directCase] = await Promise.all([
      (L.selectedProgramId || L.programId)
        ? view(ESC, "get_program", [scU64(L.selectedProgramId ?? L.programId)]).catch(() => null)
        : Promise.resolve(null),
      (L.selectedCaseId || L.caseId)
        ? view(ESC, "get_case", [scU64(L.selectedCaseId ?? L.caseId)]).catch(() => null)
        : Promise.resolve(null),
    ]);
    /* Full scan in batches of 8 parallel, with progress. */
    chain.scanning = true;
    const scan = async (count, fn, onProgress) => {
      const out = [];
      for (let start = 1; start <= count; start += 8) {
        const ids = [];
        for (let i = start; i < Math.min(start + 8, count + 1); i++) ids.push(i);
        const batch = await Promise.all(ids.map((i) =>
          view(ESC, fn, [scU64(i)]).catch(() => null)));
        out.push(...batch.filter(Boolean));
        onProgress(out.length);
        updateProgressNodes();
      }
      return out;
    };
    chain.loadedPrograms = 0; chain.loadedCases = 0;
    chain.programs = await scan(chain.programCount, "get_program",
      (n) => { chain.loadedPrograms = n; });
    chain.cases = await scan(chain.caseCount, "get_case",
      (n) => { chain.loadedCases = n; });
    chain.scanning = false;
    if (directProgram && !programById(directProgram.id)) chain.programs.push(directProgram);
    if (directCase && !caseById(directCase.id)) chain.cases.push(directCase);
    chain.programs.sort((a, b) => num(a.id) - num(b.id));
    chain.cases.sort((a, b) => num(a.id) - num(b.id));
    const addrs = ROLES.map((r) => pub(r)).filter(Boolean);
    const bals = await Promise.all(addrs.map((a) => horizonBalance(a).catch(() => null)));
    ROLES.forEach((r) => {
      const i = addrs.indexOf(pub(r));
      if (i >= 0) chain.balances[r] = bals[i];
    });
    if (F.address) chain.balances.freighter = await horizonBalance(F.address).catch(() => null);
    if (pub("program")) {
      chain.shares.vulnProgram = await view(VULN, "shares_of", [scAddr(pub("program"))]).catch(() => 0n);
      chain.shares.patchProgram = await view(PATCH, "shares_of", [scAddr(pub("program"))]).catch(() => 0n);
    }
    chain.fetchedAt = Date.now();
  } catch (e) {
    chain.scanning = false;
    if (chain.fetchedAt) chain.stale = true; else chain.ok = false;
    chain.error = cleanErr(e);
  } finally {
    refreshing = false;
  }
  if (opts.render !== false) render();
  else updateCountdownNodes();
}
function updateProgressNodes() {
  document.querySelectorAll("[data-scan-progress]").forEach((el) => {
    el.textContent = scanProgressText();
  });
}
function scanProgressText() {
  return "Programs " + completenessLabel(chain.loadedPrograms, chain.programCount) +
    ". Cases " + completenessLabel(chain.loadedCases, chain.caseCount) + "." +
    (chain.scanning ? " Scanning chain..." : "");
}

/* ---------- transaction lifecycle ---------- */
/* spec: { label, contractId, contractName, fn, args, signer, amountText,
   caseId, programId, expectFail, confirmRows } */
async function invoke(spec) {
  const signer = spec.signer;
  if (!signer?.ok) throw new Error(signer?.reason || "No signer available for " + spec.label + ".");
  const dup = txStore.findActiveDuplicate({
    label: spec.label, signer: signer.address,
    caseId: spec.caseId ?? null, programId: spec.programId ?? null });
  if (dup) throw new Error("Already in flight: " + spec.label + " is " + dup.state +
    (dup.hash ? " (" + dup.hash.slice(0, 12) + "...)" : "") + ". Wait or recheck it in Transactions.");
  const rows = [
    ["action", spec.label],
    ["contract", (spec.contractName || "contract") + " " + short(spec.contractId)],
    ["function", spec.fn],
    ["signer role", signer.role],
    ["signer address", signer.address],
    ["wallet", signer.type],
    ...(spec.amountText ? [["amount / bond", spec.amountText]] : []),
    ...(spec.confirmRows || []),
    ["network", "Stellar testnet (LIVE TESTNET)"],
  ];
  const confirmed = await confirmModal({
    title: spec.label, rows, danger: !!spec.danger,
    confirmLabel: signer.type === "Freighter" ? "Confirm, then sign in Freighter" : "Confirm and sign",
  });
  if (!confirmed) throw new Error(spec.label + " cancelled before signing. Nothing was submitted.");
  let rec = createTxRecord({
    label: spec.label, contractId: spec.contractId, fn: spec.fn,
    signer: signer.address, role: signer.role,
    caseId: spec.caseId ?? null, programId: spec.programId ?? null });
  rec = txStore.upsert(rec);
  const move = (state, patch = {}) => { rec = txStore.upsert(transition(rec, state, patch)); render(); };
  try {
    const acct = await server.getAccount(signer.address);
    let tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: PASS })
      .addOperation(new S.Contract(spec.contractId).call(spec.fn, ...spec.args))
      .setTimeout(180).build();
    const sim = await server.simulateTransaction(tx);
    if (S.rpc.Api.isSimulationError(sim)) {
      if (!spec.expectFail) {
        move("failed", { error: cleanErr(sim.error) });
        throw new Error(cleanErr(sim.error));
      }
      /* Expected failure (patch replay): submit anyway to land a failed hash. */
      log(spec.label + " simulation error captured: " + cleanErr(sim.error), "warn");
    } else {
      tx = S.rpc.assembleTransaction(tx, sim).build();
    }
    move("awaiting_signature");
    if (signer.type === "Freighter") {
      const signed = await signWithFreighter(tx.toXDR(), signer.address);
      tx = S.TransactionBuilder.fromXDR(signed.signedTxXdr, PASS);
    } else {
      const secret = secretOf(signer.role);
      if (!secret) throw new Error("Demo wallet for " + signer.role + " is locked.");
      tx.sign(S.Keypair.fromSecret(secret));
    }
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      move("failed", { hash: sent.hash || null, error: "Submit rejected by RPC." });
      throw new Error("Submit rejected: " + JSON.stringify(sent.errorResult || sent).slice(0, 200));
    }
    move("submitted", { hash: sent.hash });
    log(spec.label + " submitted. Tx " + sent.hash.slice(0, 12) + "...", "warn");
    return await pollTx(rec, spec);
  } catch (e) {
    if (rec.state === "preparing" || rec.state === "awaiting_signature") {
      const declined = /declin|reject|cancel/i.test(String(e.message || e));
      try { move(declined ? "rejected" : "failed", { error: cleanErr(e) }); } catch { /* terminal already */ }
    }
    throw e;
  }
}
async function pollTx(rec, spec = {}) {
  const deadline = Date.now() + 90000;
  let current = rec;
  if (current.state === "submitted") {
    current = txStore.upsert(transition(current, "pending"));
    render();
  }
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    let got = null;
    try { got = await server.getTransaction(current.hash); }
    catch { continue; /* network error: still pending, never failed */ }
    const verdict = classifyPollResult(got);
    if (verdict === "confirmed") {
      current = txStore.upsert(applyPollResult(current, got));
      log(current.label + " confirmed. Tx " + current.hash.slice(0, 12) + "...", "good");
      render();
      return { hash: current.hash, failed: false,
        value: got.returnValue ? S.scValToNative(got.returnValue) : null };
    }
    if (verdict === "failed") {
      current = txStore.upsert(applyPollResult(current, got, { error: "Failed on chain." }));
      log(current.label + " failed on chain. Tx " + current.hash.slice(0, 12) + "...", "hit");
      render();
      if (spec.expectFail) return { hash: current.hash, failed: true, value: null };
      throw new Error(current.label + " failed on chain. Hash " + current.hash);
    }
    current = txStore.upsert(applyPollResult(current, got));
  }
  current = txStore.upsert(transition(current, "unknown",
    { error: "No final answer in 90 seconds. Unknown is not failed. Recheck before resubmitting." }));
  render();
  throw new Error(current.label + " is unknown after 90 seconds, not failed. Tx " +
    current.hash + ". Use Recheck in Transactions before trying again.");
}
async function recheckTx(id) {
  let rec = txStore.get(id);
  if (!rec?.hash) throw new Error("No hash recorded for that transaction yet.");
  let got;
  try { got = await server.getTransaction(rec.hash); }
  catch (e) { throw new Error("Recheck could not reach RPC: " + cleanErr(e) + " State stays " + rec.state + "."); }
  const verdict = classifyPollResult(got);
  if (verdict === "pending" && rec.state === "unknown") {
    rec = txStore.upsert(transition(rec, "pending"));
    log(rec.label + " is pending again on recheck.", "warn");
  } else {
    rec = txStore.upsert(applyPollResult(rec, got));
    log(rec.label + " recheck: " + rec.state + ".", rec.state === "confirmed" ? "good" : "warn");
  }
  await refresh();
  return rec;
}
async function reconcileOnLoad() {
  const pending = txStore.pending();
  for (const rec of pending) {
    if (!rec.hash) continue;
    try {
      const got = await server.getTransaction(rec.hash);
      txStore.upsert(applyPollResult(rec, got));
    } catch { /* stays pending or unknown, recheck stays available */ }
  }
  if (pending.length) render();
}
async function simulateEnforce(signerAddress, cid, fn, args) {
  const acct = await server.getAccount(signerAddress);
  const tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: PASS })
    .addOperation(new S.Contract(cid).call(fn, ...args)).setTimeout(180).build();
  const sim = await server.simulateTransaction(tx, undefined, "enforce");
  if (S.rpc.Api.isSimulationError(sim)) return cleanErr(sim.error);
  return null;
}
async function act(key, fn) {
  if (busySet.has(key)) return;
  busySet.add(key); notice = ""; render();
  try { await fn(); }
  catch (e) {
    notice = String(e.message || e);
    log(notice, "hit");
  } finally {
    busySet.delete(key);
    await refresh();
  }
}
const isBusy = (key) => busySet.has(key);
function actionButton(key, label, cls = "", disabledReason = "") {
  const dis = isBusy(key) || !!disabledReason;
  return `<button class="btn ${cls}" data-action="${key}" ${dis ? "disabled" : ""} ` +
    `aria-label="${esc(label)}">${isBusy(key) ? "Working..." : esc(label)}</button>` +
    (disabledReason ? `<p class="reason">${esc(disabledReason)}</p>` : "");
}
function actionCard({ key, title, desc, signer, cls = "", disabledReason = "", label }) {
  return `<div class="action"><h4>${esc(title)}</h4>
    ${desc ? `<p>${esc(desc)}</p>` : ""}
    ${signerChip(signer)}
    ${actionButton(key, label || title, cls,
      [disabledReason, signer && !signer.ok ? signer.reason : ""].filter(Boolean).join(" "))}
  </div>`;
}
const tag = (t, cls = "") => `<span class="tag ${cls}">${esc(t)}</span>`;
const txCell = (h) => h ? `<a href="${txLink(h)}" target="_blank" rel="noopener">${esc(h.slice(0, 10))}...</a>` : "-";
const addrCell = (a) => a ? `<a href="${addrLink(a)}" target="_blank" rel="noopener">${esc(short(a))}</a>` : "-";
function field(bind, label, inner, hint = "") {
  return `<div class="field"><label for="f-${esc(bind)}">${esc(label)}</label>${inner}` +
    (hint ? `<p class="hint">${esc(hint)}</p>` : "") + `</div>`;
}
const bindVal = (key, fallback = "") => U.bind[key] ?? L.ui?.[key] ?? fallback;
function textInput(bind, fallback = "", attrs = "") {
  return `<input id="f-${esc(bind)}" data-bind="${esc(bind)}" value="${esc(bindVal(bind, fallback))}" ${attrs}>`;
}
function textArea(bind, fallback = "", attrs = "") {
  return `<textarea id="f-${esc(bind)}" data-bind="${esc(bind)}" ${attrs}>${esc(bindVal(bind, fallback))}</textarea>`;
}
function selectInput(bind, options, fallback = "") {
  const current = String(bindVal(bind, fallback));
  return `<select id="f-${esc(bind)}" data-bind="${esc(bind)}">` + options.map(([v, label]) =>
    `<option value="${esc(v)}" ${String(v) === current ? "selected" : ""}>${esc(label)}</option>`).join("") + `</select>`;
}
function harvestForms() {
  document.querySelectorAll("[data-bind]").forEach((el) => { U.bind[el.dataset.bind] = el.value; });
}

/* ---------- wallet setup, migration, friendbot ---------- */
function checkPassphrase(pass, confirm) {
  if (!pass || pass.length < 8) throw new Error("Passphrase must be at least 8 characters.");
  if (pass !== confirm) throw new Error("Passphrase and confirmation do not match.");
}
async function createDemoWallets(pass, confirm) {
  checkPassphrase(pass, confirm);
  if (vaultExists()) throw new Error("An encrypted vault already exists. Unlock it, or export it before replacing.");
  const wallets = {};
  for (const r of ROLES) wallets[r] = S.Keypair.random().secret();
  V = { wallets, reportKeys: {} };
  sessionPass = pass;
  for (const r of ROLES) L.addresses[r] = S.Keypair.fromSecret(wallets[r]).publicKey();
  await persistVault();
  /* Verify the stored blob decrypts before trusting setup. */
  const check = await decryptVault(JSON.parse(localStorage.getItem(VAULT_KEY)), pass);
  if (check.wallets.researcher !== wallets.researcher) throw new Error("Vault verification failed. Do not fund these wallets.");
  L.fundStatus = {};
  for (const k of ["auditor0", "auditor1", "auditor2"]) delete U.bind[k];
  if (L.draft && !L.draft.payoutAddress) L.draft.payoutAddress = L.addresses.payout;
  save();
  log("Demo wallets created and encrypted in this browser. Funding next.", "good");
}
async function migrateLegacy(pass, confirm) {
  checkPassphrase(pass, confirm);
  if (!legacyHasWallets) throw new Error("No legacy plaintext wallets found to migrate.");
  const wallets = {};
  for (const r of ROLES) if (legacy.wallets[r]) wallets[r] = legacy.wallets[r];
  V = { wallets, reportKeys: {} };
  sessionPass = pass;
  await persistVault();
  const check = await decryptVault(JSON.parse(localStorage.getItem(VAULT_KEY)), pass);
  for (const r of Object.keys(wallets)) {
    if (check.wallets[r] !== wallets[r]) throw new Error("Migration verification failed for " + r + ". Legacy data kept.");
  }
  for (const k of ["programId", "caseId", "dupCaseId", "spamCaseId", "drain", "patchReplay"]) {
    if (legacy[k] != null) L[k] = legacy[k];
  }
  L.selectedCaseId = L.caseId; L.selectedProgramId = L.programId;
  for (const r of ROLES) {
    if (wallets[r]) L.addresses[r] = S.Keypair.fromSecret(wallets[r]).publicKey();
  }
  for (const t of (legacy.txLog || [])) {
    if (!t.hash) continue;
    txStore.upsert({ ...createTxRecord({ label: t.label || "Legacy transaction", hash: t.hash }),
      state: t.status === "SUCCESS" ? "confirmed" : "failed",
      createdAt: t.at || Date.now(), updatedAt: t.at || Date.now(),
      history: [{ state: t.status === "SUCCESS" ? "confirmed" : "failed", at: t.at || Date.now() }] });
  }
  localStorage.removeItem(LEGACY_KEY);
  legacy = null;
  save();
  log("Legacy wallets migrated into the encrypted vault. Plaintext copy deleted.", "good");
}
async function fundRole(role) {
  const addr = pub(role);
  if (!addr) throw new Error("No " + role + " address yet.");
  U.fundBusy[role] = true; render();
  try {
    const bal = await horizonBalance(addr).catch(() => null);
    if (bal !== null && bal > 0n) {
      L.fundStatus[role] = "funded";
      log(role + " already funded: " + xlm(bal) + " XLM. Friendbot skipped.");
    } else {
      const res = await fetch(CFG.friendbotUrl + "/?addr=" + encodeURIComponent(addr));
      if (!res.ok && res.status !== 400) throw new Error("Friendbot returned " + res.status + " for " + role + ".");
      L.fundStatus[role] = "funded";
      log(role + " funded by friendbot.", "good");
    }
  } catch (e) {
    L.fundStatus[role] = "failed: " + String(e.message || e).slice(0, 120);
    throw e;
  } finally {
    U.fundBusy[role] = false; save(); render();
  }
}
async function fundAll() {
  const failures = [];
  for (const r of ROLES) {
    try { await fundRole(r); } catch (e) { failures.push(r + ": " + e.message); }
  }
  if (failures.length) throw new Error("Some roles need a retry. " + failures.join(" "));
  log("All 8 demo roles funded. Testnet XLM.", "good");
}
async function createReportKeyVault(pass, confirm) {
  checkPassphrase(pass, confirm);
  if (vaultExists()) throw new Error("A vault already exists. Unlock it instead.");
  V = { wallets: {}, reportKeys: {} };
  sessionPass = pass;
  await ensureResearcherReportKey();
  log("Report-key vault created. No demo wallets in it.", "good");
}
async function ensureResearcherReportKey() {
  if (!V) throw new Error("Unlock the vault first. Your researcher report private key lives inside it.");
  if (!V.reportKeys) V.reportKeys = {};
  if (V.reportKeys.researcher?.privateJwk) return V.reportKeys.researcher;
  const pair = await generateReportKeypair();
  V.reportKeys.researcher = {
    publicJwk: await exportPublicKeyJwk(pair),
    privateJwk: await exportPrivateKeyJwk(pair),
  };
  await persistVault();
  return V.reportKeys.researcher;
}
function exportVault() {
  const raw = localStorage.getItem(VAULT_KEY);
  if (!raw) throw new Error("No encrypted vault to export yet.");
  download("ghostproof-vault-encrypted.json", raw);
  log("Encrypted vault exported. It still needs your passphrase.", "good");
}
async function importVaultText(text) {
  let blob;
  try { blob = JSON.parse(text); } catch { throw new Error("Vault import is not valid JSON."); }
  if (!blob || blob.v !== 1 || !blob.ct || !blob.salt || !blob.iv) {
    throw new Error("That file is not a GhostProof encrypted vault blob.");
  }
  if (vaultExists()) {
    const ok = await confirmModal({ title: "Replace current vault?",
      rows: [["current", "encrypted vault in this browser"], ["import", "encrypted vault from file"],
        ["warning", "Export the current vault first if you still need it."]],
      confirmLabel: "Replace vault", danger: true });
    if (!ok) throw new Error("Vault import cancelled.");
  }
  localStorage.setItem(VAULT_KEY, JSON.stringify(blob));
  lockVault();
  log("Encrypted vault imported. Unlock it with its passphrase.", "good");
}

/* ---------- Freighter ---------- */
async function initFreighter() {
  try {
    const d = await detectFreighter();
    F.available = !!d.available;
    F.connected = !!d.connected;
  } catch { F.available = false; }
  F.checked = true;
  render();
  watchFreighter((ev) => {
    const before = [F.address, F.network, F.isTestnet, F.connected].join("|");
    if (ev.type === "change") {
      F.address = ev.address; F.network = ev.network; F.isTestnet = !!ev.isTestnet;
      F.connected = !!ev.address; F.available = true;
    } else if (ev.type === "disconnect") {
      F.address = null; F.connected = false;
    }
    if ([F.address, F.network, F.isTestnet, F.connected].join("|") !== before) render();
  });
}
async function connectFreighterUi() {
  const r = await connectFreighter();
  F.available = true; F.connected = true; F.address = r.address;
  F.network = r.network; F.isTestnet = !!r.isTestnet;
  log("Freighter connected: " + short(r.address) + " on " + (r.network || "unknown network") + ".",
    r.isTestnet ? "good" : "warn");
}
function disconnectFreighterUi() {
  /* Freighter has no revoke API here; disconnect is local to this app. */
  F.address = null; F.connected = false;
  log("Freighter disconnected in this app. The extension grant itself is unchanged.", "warn");
}

/* ---------- Arena actions ---------- */
function attackerSigner() {
  if (pub("researcher")) {
    const s = resolveSigner(pub("researcher"), "researcher (attacker)");
    if (s.ok) return s;
    if (F.address && F.isTestnet) return { ok: true, address: F.address, role: "researcher (attacker)", type: "Freighter" };
    return s;
  }
  if (F.address) return resolveSigner(F.address, "researcher (attacker)");
  return { ok: false, role: "researcher (attacker)", reason: "Set up demo wallets or connect Freighter." };
}
async function refillArena() {
  const signer = resolveSigner(pub("program"), "program (victim)");
  const amt = BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
  await invoke({ label: "Refill vulnerable vault", contractId: VULN, contractName: "vulnerable arena vault",
    fn: "deposit", args: [scAddr(pub("program")), scI128(amt)], signer,
    amountText: xlm(amt) + " testnet XLM from victim" });
}
async function drainArena() {
  const signer = requireSigner(attackerSigner());
  const victim = pub("program");
  if (!victim) throw new Error("Victim is the demo program wallet. Set up demo wallets first.");
  /* Fresh reads: the last refresh scan may predate the refill landing. */
  const [shares, bal] = await Promise.all([
    view(VULN, "shares_of", [scAddr(victim)]).catch(() => BigInt(chain.shares.vulnProgram || 0)),
    view(VULN, "vault_balance").catch(() => BigInt(chain.vulnBal || 0))]);
  const amt = shares < bal ? shares : bal;
  if (amt <= 0n) throw new Error("Clone empty or victim has no shares. Refill first.");
  const attackerBefore = await horizonBalance(signer.address).catch(() => null);
  const r = await invoke({ label: "Drain vulnerable vault", contractId: VULN,
    contractName: "vulnerable arena vault", fn: "withdraw", danger: true,
    args: [scAddr(victim), scAddr(signer.address), scI128(amt)], signer,
    amountText: xlm(amt) + " testnet XLM to attacker",
    confirmRows: [["victim (caller, does not sign)", victim], ["attacker receives", signer.address]] });
  const [after, sharesAfter, attackerAfter] = await Promise.all([
    view(VULN, "vault_balance"),
    view(VULN, "shares_of", [scAddr(victim)]).catch(() => 0n),
    horizonBalance(signer.address).catch(() => null)]);
  L.drain = { tx: r.hash, amount: amt.toString(), before: bal.toString(), after: after.toString(),
    sharesBefore: shares.toString(), sharesAfter: sharesAfter.toString(),
    attacker: signer.address, victim,
    attackerBefore: attackerBefore?.toString() ?? null,
    attackerAfter: attackerAfter?.toString() ?? null,
    proofHash: await sha256hex(r.hash), at: Date.now() };
  L.caseId = null; L.dupCaseId = null;
  if (L.draft) L.draft.proofHash = L.drain.proofHash;
  save();
  log("Drain sealed. Proof hash is SHA-256 of the drain tx hash.", "good");
}
async function fundPatched() {
  const signer = resolveSigner(pub("program"), "program (victim)");
  const amt = BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
  await invoke({ label: "Fund patched vault", contractId: PATCH, contractName: "patched arena vault",
    fn: "deposit", args: [scAddr(pub("program")), scI128(amt)], signer,
    amountText: xlm(amt) + " testnet XLM from victim" });
}
async function patchReplay() {
  const signer = requireSigner(attackerSigner());
  const victim = pub("program");
  if (!victim) throw new Error("Victim is the demo program wallet. Set up demo wallets first.");
  let shares = await view(PATCH, "shares_of", [scAddr(victim)])
    .catch(() => BigInt(chain.shares.patchProgram || 0));
  if (shares <= 0n) {
    await fundPatched();
    shares = await view(PATCH, "shares_of", [scAddr(victim)])
      .catch(() => BigInt(chain.shares.patchProgram || 0));
  }
  const amt = shares > 0n ? shares : BigInt(CFG.judgeFlow.arenaRefillXlm) * XLM;
  const args = [scAddr(victim), scAddr(signer.address), scI128(amt)];
  const simErr = await simulateEnforce(signer.address, PATCH, "withdraw", args);
  const balBefore = await view(PATCH, "vault_balance");
  const r = await invoke({ label: "Patch replay attack", contractId: PATCH,
    contractName: "patched arena vault", fn: "withdraw", args, signer, expectFail: true, danger: true,
    amountText: xlm(amt) + " testnet XLM attempted",
    confirmRows: [["expected result", "rejected: patched vault requires victim authorization"],
      ["victim (caller, does not sign)", victim]] });
  const balAfter = await view(PATCH, "vault_balance");
  L.patchReplay = { simError: simErr || "Authorization rejected.", failTx: r.hash,
    failed: !!r.failed, balanceBefore: balBefore.toString(), balanceAfter: balAfter.toString(),
    amount: amt.toString(), attacker: signer.address, victim, at: Date.now() };
  save();
  if (!r.failed) throw new Error("Patch replay unexpectedly succeeded. Do not attest. Investigate the patched vault.");
  log("Patch replay rejected. Patched balance held at " + xlm(balAfter) + " XLM.", "good");
}

/* ---------- report draft, encryption, filing ---------- */
function defaultDraft() {
  return {
    programId: L.selectedProgramId ?? L.programId ?? chain.programs[0]?.id ?? "",
    severity: 2, category: "authorization", title: "", description: "", impact: "",
    reproduction: "", poc: "", remediation: "", evidence: "",
    payoutAddress: pub("payout") || "", contact: "",
    proofHash: L.drain?.proofHash || "", proofTx: L.drain?.tx || "",
  };
}
function draft() {
  if (!L.draft) { L.draft = defaultDraft(); }
  return L.draft;
}
function draftReport() {
  const d = draft();
  return {
    title: d.title, programId: num(d.programId) || null, severity: num(d.severity),
    category: d.category, description: d.description, impact: d.impact,
    reproduction: d.reproduction, poc: d.poc, remediation: d.remediation,
    evidence: String(d.evidence || "").split("\n").map((s) => s.trim()).filter(Boolean),
    payoutAddress: String(d.payoutAddress || "").trim().toUpperCase(),
    contact: d.contact, proofHash: String(d.proofHash || "").trim().toLowerCase(),
  };
}
function fileSigner() {
  const choice = bindVal("fileSignerChoice", "demo");
  if (choice === "freighter" && F.address) return resolveSigner(F.address, "researcher");
  if (pub("researcher")) {
    const s = resolveSigner(pub("researcher"), "researcher");
    if (s.ok || choice === "demo") return s;
  }
  if (F.address) return resolveSigner(F.address, "researcher");
  return { ok: false, role: "researcher", reason: "Unlock demo wallets or connect Freighter to file." };
}
async function reviewReport() {
  harvestForms();
  const report = draftReport();
  const errors = validateReport(report);
  if (!report.proofHash) errors.push("proofHash is required. Drain the arena or paste a proof tx hash.");
  if (!isValidAddr(report.payoutAddress)) errors.push("payoutAddress must pass Stellar StrKey validation.");
  for (const link of report.evidence) {
    if (!/^https?:\/\//i.test(link)) errors.push("Evidence links must start with http:// or https:// : " + link);
  }
  const program = programById(report.programId);
  if (!program) errors.push("Choose a program that exists on chain.");
  else if (program.paused) errors.push("Program #" + program.id + " is paused and rejects new cases.");
  const commitment = errors.length ? null : await reportCommitment(report);
  const duplicateOf = commitment ? chain.cases.find((c) =>
    num(c.program_id) === num(report.programId) && bytesToHex(c.report_hash) === commitment) : null;
  const proofUsed = report.proofHash ? chain.cases.find((c) =>
    bytesToHex(c.proof_hash) === report.proofHash) : null;
  U.reviewed = { report, commitment, errors, duplicateOf: duplicateOf?.id ?? null,
    proofUsedBy: proofUsed?.id ?? null, at: Date.now() };
  U.fileStep = "review";
  if (errors.length) throw new Error("Report needs fixes: " + errors.join(" "));
  log("Commitment computed from your report text. Review encryption before filing.", "good");
}
async function encryptAndStorePackage() {
  if (!U.reviewed?.commitment) throw new Error("Review the report first so the commitment is computed.");
  const { report, commitment } = U.reviewed;
  const programKey = L.programKeys[String(report.programId)];
  if (!programKey) {
    throw new Error("No program report public key for program #" + report.programId +
      ". Generate one as the owner or paste the program public JWK. Encryption is never faked.");
  }
  const researcherKey = await ensureResearcherReportKey();
  const [programEnvelope, researcherEnvelope] = await Promise.all([
    encryptReportForRecipient(report, programKey),
    encryptReportForRecipient(report, researcherKey.publicJwk),
  ]);
  const pkg = {
    kind: "ghostproof-report-package", v: 1, commitment,
    programId: report.programId, caseId: null, createdAt: new Date().toISOString(),
    metadata: { severity: report.severity, category: report.category,
      payoutAddress: report.payoutAddress, proofHash: report.proofHash },
    programEnvelope, researcherEnvelope,
  };
  L.packages = [pkg, ...L.packages.filter((p) => p.commitment !== commitment)];
  save();
  log("Report encrypted for the program and for your researcher copy. Export the package.", "good");
  return pkg;
}
const packageFor = (commitment) => L.packages.find((p) => p.commitment === commitment) || null;
async function fileCase() {
  harvestForms();
  if (!U.reviewed?.commitment) throw new Error("Review and encrypt the report before filing.");
  const report = draftReport();
  const commitmentNow = await reportCommitment(report);
  if (commitmentNow !== U.reviewed.commitment) {
    U.fileStep = "edit";
    throw new Error("Report changed after review. Review again so the commitment matches the text.");
  }
  const pkg = packageFor(commitmentNow);
  if (!pkg) throw new Error("Encrypt the report package before filing. The chain binds only the commitment.");
  const program = programById(report.programId);
  if (!program) throw new Error("Program not loaded from chain. Refresh and retry.");
  const signer = fileSigner();
  if (signer.address === program.owner) throw new Error("Researcher cannot be the program owner. The contract rejects self-filing.");
  const commit = await view(ESC, "payout_commitment", [scAddr(report.payoutAddress)]);
  const r = await invoke({ label: "File case", contractId: ESC, contractName: "escrow",
    fn: "commit_case", signer, programId: report.programId,
    args: [scAddr(signer.address), scU64(report.programId), hexBytes(commitmentNow),
      hexBytes(report.proofHash), scU32(report.severity), scAddr(report.payoutAddress),
      S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
    amountText: "bond " + xlm(program.bond_amount) + " XLM, reserve " +
      xlm(program.tiers[report.severity]) + " XLM (" + SEV[report.severity] + ")",
    confirmRows: [["program", "#" + report.programId], ["commitment", commitmentNow],
      ["payout", report.payoutAddress]] });
  const caseId = Number(r.value);
  L.caseId = caseId; L.selectedCaseId = caseId; L.selectedProgramId = report.programId;
  pkg.caseId = caseId;
  L.lastReceipt = { caseId, commitment: commitmentNow, tx: r.hash, programId: report.programId, at: Date.now() };
  save();
  log("Case #" + caseId + " filed. Export the encrypted package and share it with the program off chain.", "good");
}
async function fileDuplicateDemo() {
  let base = L.caseId ? await freshCase(L.caseId) : selectedCase();
  if (!base) throw new Error("File or select the original case first.");
  const signer = resolveSigner(pub("duplicate"), "duplicate (demo)");
  const commitment = bytesToHex(base.report_hash);
  const proof = await sha256hex("duplicate proof " + commitment + " " + pub("duplicate"));
  const commit = await view(ESC, "payout_commitment", [scAddr(pub("duplicate"))]);
  const r = await invoke({ label: "Duplicate filing (demo)", contractId: ESC, contractName: "escrow",
    fn: "commit_case", signer, programId: num(base.program_id),
    args: [scAddr(pub("duplicate")), scU64(base.program_id), hexBytes(commitment),
      hexBytes(proof), scU32(base.severity), scAddr(pub("duplicate")),
      S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
    amountText: "bond held, then refundable. Priority stays with case #" + base.id,
    confirmRows: [["demo note", "second filer copies the same report hash on purpose"]] });
  L.dupCaseId = Number(r.value); save();
  log("Duplicate case #" + L.dupCaseId + " marked Duplicate of #" + base.id + ". Claim its bond refund.", "good");
}
function exportPackage(commitment) {
  const pkg = packageFor(commitment);
  if (!pkg) throw new Error("No encrypted package stored for that commitment.");
  download("ghostproof-report-package-" + commitment.slice(0, 12) + ".json",
    JSON.stringify(pkg, null, 2));
}
async function importPackageText(text) {
  let pkg;
  try { pkg = JSON.parse(text); } catch { throw new Error("Report package is not valid JSON."); }
  if (!pkg || pkg.kind !== "ghostproof-report-package" || !pkg.commitment ||
      !pkg.programEnvelope || !pkg.researcherEnvelope) {
    throw new Error("That file is not a GhostProof encrypted report package.");
  }
  if (/title|description|impact|reproduction/.test(JSON.stringify(pkg.metadata || {}))) {
    throw new Error("Package metadata looks like plaintext report content. Refusing to store it.");
  }
  L.packages = [pkg, ...L.packages.filter((p) => p.commitment !== pkg.commitment)];
  save();
  log("Encrypted report package imported for commitment " + pkg.commitment.slice(0, 12) + "...", "good");
}

/* ---------- program management ---------- */
function ownerChoiceSigner() {
  const choice = bindVal("ownerSignerChoice", "demo");
  if (choice === "freighter" && F.address) return resolveSigner(F.address, "program owner");
  if (pub("program")) {
    const s = resolveSigner(pub("program"), "program owner");
    if (s.ok || choice === "demo") return s;
  }
  if (F.address) return resolveSigner(F.address, "program owner");
  return { ok: false, role: "program owner", reason: "Unlock demo wallets or connect Freighter." };
}
function validateAuditors(list, owner) {
  if (list.length !== 3) throw new Error("Exactly 3 auditor addresses are required.");
  for (const a of list) if (!isValidAddr(a)) throw new Error("Auditor address is not a valid Stellar G address: " + a);
  if (new Set(list).size !== 3) throw new Error("Auditors must be 3 distinct addresses.");
  if (owner && list.includes(owner)) throw new Error("Auditors must not include the program owner.");
}
async function createProgram() {
  harvestForms();
  const signer = requireSigner(ownerChoiceSigner());
  const tiers = [0, 1, 2, 3].map((i) => parseXlm(bindVal("tier" + i), SEV[i] + " tier"));
  for (let i = 1; i < 4; i++) {
    if (tiers[i] <= tiers[i - 1]) throw new Error("Tiers must strictly increase: Low, Medium, High, Critical.");
  }
  const bond = parseXlm(bindVal("bondXlm"), "Bond");
  const windows = ["ackWindow", "triageWindow", "decideWindow", "discloseWindow"].map((k) => {
    const v = Number(bindVal(k));
    if (!Number.isInteger(v) || v <= 0) throw new Error(k + " must be a positive whole number of seconds.");
    return v;
  });
  const auditors = [0, 1, 2].map((i) => String(bindVal("auditor" + i) || "").trim().toUpperCase());
  validateAuditors(auditors, signer.address);
  const r = await invoke({ label: "Create program", contractId: ESC, contractName: "escrow",
    fn: "create_program", signer,
    args: [scAddr(signer.address), scVecI128(tiers), scI128(bond),
      scU64(windows[0]), scU64(windows[1]), scU64(windows[2]), scU64(windows[3]),
      scVecAddr(auditors)],
    amountText: "bond " + xlm(bond) + " XLM per case",
    confirmRows: [["tiers XLM", tiers.map(xlm).join(" / ")],
      ["windows seconds", windows.join(" / ")],
      ["note", "tiers, bond and windows are immutable after creation"]] });
  const programId = Number(r.value);
  L.programId = programId; L.selectedProgramId = programId;
  const label = String(bindVal("programLabel") || "").trim();
  if (label) L.labels[String(programId)] = label;
  save();
  const fundText = String(bindVal("initialFund") || "").trim();
  if (fundText) {
    const amt = parseXlm(fundText, "Initial pool funding");
    await invoke({ label: "Fund program pool", contractId: ESC, contractName: "escrow",
      fn: "fund_program", signer, programId,
      args: [scAddr(signer.address), scU64(programId), scI128(amt)],
      amountText: xlm(amt) + " testnet XLM into pool" });
  }
  log("Program #" + programId + " created on chain.", "good");
}
async function programAction(kind) {
  harvestForms();
  const p = selectedProgram();
  if (!p) throw new Error("Select a program first.");
  const ownerSigner = resolveSigner(p.owner, "program owner");
  if (kind === "fund") {
    const amt = parseXlm(bindVal("fundAmount"), "Fund amount");
    const signer = anyoneSigner(roleOfAddress(p.owner) || "program", "funder");
    await invoke({ label: "Fund program #" + p.id, contractId: ESC, contractName: "escrow",
      fn: "fund_program", signer, programId: num(p.id),
      args: [scAddr(signer.address), scU64(p.id), scI128(amt)],
      amountText: xlm(amt) + " testnet XLM into pool" });
  } else if (kind === "withdraw") {
    const amt = parseXlm(bindVal("withdrawAmount"), "Withdraw amount");
    if (amt > BigInt(p.pool)) throw new Error("Withdraw exceeds the unreserved pool (" + xlm(p.pool) +
      " XLM). Reserved case funds are untouchable.");
    await invoke({ label: "Withdraw unreserved pool", contractId: ESC, contractName: "escrow",
      fn: "withdraw_program", signer: ownerSigner, programId: num(p.id),
      args: [scAddr(p.owner), scU64(p.id), scI128(amt)],
      amountText: xlm(amt) + " testnet XLM to owner" });
  } else if (kind === "pause" || kind === "resume") {
    await invoke({ label: (kind === "pause" ? "Pause" : "Resume") + " program #" + p.id,
      contractId: ESC, contractName: "escrow", fn: "set_paused", signer: ownerSigner,
      programId: num(p.id), args: [scAddr(p.owner), scU64(p.id), scBool(kind === "pause")],
      confirmRows: [["effect", kind === "pause" ? "blocks new cases only" : "accepts new cases again"]] });
  } else if (kind === "auditors") {
    const auditors = [0, 1, 2].map((i) => String(bindVal("newAuditor" + i) || "").trim().toUpperCase());
    validateAuditors(auditors, p.owner);
    await invoke({ label: "Update auditors", contractId: ESC, contractName: "escrow",
      fn: "update_auditors", signer: ownerSigner, programId: num(p.id),
      args: [scAddr(p.owner), scU64(p.id), scVecAddr(auditors)],
      confirmRows: [["warning", "open cases keep their frozen auditor set"]] });
  }
}
async function generateProgramReportKey(programId) {
  const p = programById(programId);
  if (!p) throw new Error("Program not loaded.");
  const signer = resolveSigner(p.owner, "program owner");
  if (!signer.ok) throw new Error("Only the program owner sets the report key. " + signer.reason);
  if (!V) throw new Error("Unlock the vault. The program report private key is stored encrypted inside it.");
  const pair = await generateReportKeypair();
  const publicJwk = await exportPublicKeyJwk(pair);
  const privateJwk = await exportPrivateKeyJwk(pair);
  if (!V.reportKeys) V.reportKeys = {};
  if (!V.reportKeys.programById) V.reportKeys.programById = {};
  V.reportKeys.programById[String(programId)] = { publicJwk, privateJwk };
  await persistVault();
  L.programKeys[String(programId)] = publicJwk;
  save();
  log("Program #" + programId + " report key generated. Private key encrypted in vault, public JWK stored locally.", "good");
}
function savePastedProgramKey(programId) {
  harvestForms();
  const text = String(bindVal("pasteProgramKey") || "").trim();
  let jwk;
  try { jwk = JSON.parse(text); } catch { throw new Error("Program public key must be a JSON JWK."); }
  if (!jwk || jwk.kty !== "EC" || !jwk.x || !jwk.y) throw new Error("That JWK is not an EC public key.");
  if (jwk.d) throw new Error("That JWK contains a private component. Paste the public JWK only.");
  L.programKeys[String(programId)] = jwk;
  save();
  log("Program #" + programId + " report public key saved locally.", "good");
}

/* ---------- case actions ---------- */
async function freshCase(id) {
  const c = await view(ESC, "get_case", [scU64(id)]).catch(() => null);
  if (!c) return caseById(id);
  const i = chain.cases.findIndex((x) => num(x.id) === num(c.id));
  if (i >= 0) chain.cases[i] = c; else chain.cases.push(c);
  return c;
}
function caseInvoke(c, label, fn, args, signer, extra = {}) {
  return invoke({ label, contractId: ESC, contractName: "escrow", fn, args, signer,
    caseId: num(c.id), programId: num(c.program_id), ...extra });
}
async function caseAction(kind, arg) {
  const c = L.selectedCaseId || L.caseId
    ? await freshCase(L.selectedCaseId ?? L.caseId) : selectedCase();
  if (!c) throw new Error("Select a case first.");
  const p = programById(c.program_id);
  const ownerSigner = p ? resolveSigner(p.owner, "program owner") : { ok: false, reason: "Program not loaded." };
  const anyone = anyoneSigner("researcher", "caller");
  if (["escalate", "tranche1", "tranche2", "claimRefund", "disclose"].includes(kind)) requireSigner(anyone);
  if (kind === "ack") await caseInvoke(c, "Acknowledge case #" + c.id, "acknowledge",
    [scAddr(p.owner), scU64(c.id)], ownerSigner);
  else if (kind === "triage") await caseInvoke(c, "Triage case #" + c.id, "triage",
    [scAddr(p.owner), scU64(c.id)], ownerSigner);
  else if (kind === "decideApprove" || kind === "decideReject") {
    await caseInvoke(c, (kind === "decideApprove" ? "Decide approve" : "Decide reject") + " case #" + c.id,
      "decide", [scAddr(p.owner), scU64(c.id), scBool(kind === "decideApprove")], ownerSigner,
      { danger: kind === "decideReject" });
  } else if (kind === "escalate") {
    await caseInvoke(c, "Escalate case #" + c.id, "escalate",
      [scAddr(anyone.address), scU64(c.id)], anyone,
      { confirmRows: [["effect", "seat flips from program owner to researcher"]] });
  } else if (kind === "seat") {
    const signer = resolveSigner(c.seat, "seat");
    await caseInvoke(c, "Seat approve case #" + c.id, "seat_approve",
      [scAddr(c.seat), scU64(c.id)], signer);
  } else if (kind === "auditorApprove") {
    const auditor = c.auditors[num(arg)];
    const signer = resolveSigner(auditor, "auditor " + (num(arg) + 1));
    await caseInvoke(c, "Auditor " + (num(arg) + 1) + " approve case #" + c.id, "auditor_approve",
      [scAddr(auditor), scU64(c.id)], signer);
  } else if (kind === "spamVote" || kind === "cleanVote") {
    const auditor = c.auditors[num(arg)];
    const signer = resolveSigner(auditor, "auditor " + (num(arg) + 1));
    await caseInvoke(c, (kind === "spamVote" ? "Spam vote" : "Clean vote") + " case #" + c.id,
      "auditor_spam_vote", [scAddr(auditor), scU64(c.id), scBool(kind === "spamVote")], signer,
      { amountText: "bond " + xlm(c.bond) + " XLM at stake, 2 votes decide" });
  } else if (kind === "tranche1") {
    await caseInvoke(c, "Pay tranche 1 case #" + c.id, "pay_tranche1",
      [scAddr(anyone.address), scU64(c.id)], anyone,
      { amountText: xlm(BigInt(c.amount) / 2n) + " XLM to payout, bond refunded to researcher" });
  } else if (kind === "tranche2") {
    await caseInvoke(c, "Pay tranche 2 case #" + c.id, "pay_tranche2",
      [scAddr(anyone.address), scU64(c.id)], anyone,
      { amountText: xlm(BigInt(c.amount) - BigInt(c.paid_total)) + " XLM to payout" });
  } else if (kind === "attest") {
    const digest = await view(ESC, "attestation_digest_for",
      [hexBytes(bytesToHex(c.proof_hash)), scAddr(PATCH), scU64(c.id)]);
    const signer = requireSigner(attestSigner(c, p));
    await caseInvoke(c, "Submit patch attestation case #" + c.id, "submit_patch_attestation",
      [scAddr(signer.address), scU64(c.id), scAddr(PATCH),
        S.nativeToScVal(Uint8Array.from(Object.values(digest)), { type: "bytes" })], signer,
      { confirmRows: [["digest binds", "proof hash + patched vault + case id"],
        ["failed replay tx", L.patchReplay?.failTx || "not recorded locally"],
        ["trust note", "auditor asserts the replay failed; digest does not bind the failed tx hash"]] });
  } else if (kind === "claimRefund") {
    await caseInvoke(c, "Claim bond refund case #" + c.id, "claim_bond_refund",
      [scAddr(anyone.address), scU64(c.id)], anyone,
      { amountText: xlm(c.bond) + " XLM bond back to researcher" });
  } else if (kind === "disclose") {
    await caseInvoke(c, "Disclose case #" + c.id, "disclose",
      [scAddr(anyone.address), scU64(c.id)], anyone, { danger: true,
        confirmRows: [["effect", "public disclosure marker on chain; unpaid case closes, reserve frees, bond refunds"]] });
  }
}
async function spamStep(step) {
  const p = programById(L.programId ?? L.selectedProgramId) || selectedProgram();
  if (step === "file") {
    if (!p) throw new Error("Create or select your program first.");
    const signer = resolveSigner(pub("spammer"), "spammer (demo)");
    const stamp = Date.now() + " " + pub("spammer");
    const report = await sha256hex("spam demo report " + stamp);
    const proof = await sha256hex("spam demo proof " + stamp);
    const commit = await view(ESC, "payout_commitment", [scAddr(pub("spammer"))]);
    const r = await invoke({ label: "Spam demo filing", contractId: ESC, contractName: "escrow",
      fn: "commit_case", signer, programId: num(p.id),
      args: [scAddr(pub("spammer")), scU64(p.id), hexBytes(report), hexBytes(proof),
        scU32(0), scAddr(pub("spammer")),
        S.nativeToScVal(Uint8Array.from(Object.values(commit)), { type: "bytes" })],
      amountText: "Low tier, bond " + xlm(p.bond_amount) + " XLM",
      confirmRows: [["demo note", "labelled spam demo, hash of a demo string, not a real report"]] });
    L.spamCaseId = Number(r.value); save();
    return;
  }
  const c = await freshCase(L.spamCaseId);
  if (!c) throw new Error("Spam demo case not loaded. Refresh.");
  const prog = programById(c.program_id);
  const ownerSigner = resolveSigner(prog.owner, "program owner");
  if (step === "ack") await caseInvoke(c, "Spam ack", "acknowledge", [scAddr(prog.owner), scU64(c.id)], ownerSigner);
  else if (step === "triage") await caseInvoke(c, "Spam triage", "triage", [scAddr(prog.owner), scU64(c.id)], ownerSigner);
  else if (step === "reject") await caseInvoke(c, "Spam reject", "decide",
    [scAddr(prog.owner), scU64(c.id), scBool(false)], ownerSigner, { danger: true });
  else if (step.startsWith("vote")) {
    const i = num(step.slice(4));
    const auditor = c.auditors[i];
    await caseInvoke(c, "Spam vote " + (i + 1), "auditor_spam_vote",
      [scAddr(auditor), scU64(c.id), scBool(true)],
      resolveSigner(auditor, "auditor " + (i + 1)),
      { amountText: "second spam vote slashes bond " + xlm(c.bond) + " XLM into pool" });
  }
}
async function decryptPackageCopy(commitment, which) {
  const pkg = packageFor(commitment);
  if (!pkg) throw new Error("No local encrypted package for this case. Import the package first.");
  if (!V) throw new Error("Unlock the vault to decrypt. Private keys never leave it in plaintext storage.");
  let privateJwk = null;
  if (which === "researcher") privateJwk = V.reportKeys?.researcher?.privateJwk;
  else privateJwk = V.reportKeys?.programById?.[String(pkg.programId)]?.privateJwk;
  if (!privateJwk) throw new Error(which === "researcher"
    ? "No researcher report private key in this vault."
    : "No program report private key for program #" + pkg.programId + " in this vault.");
  const report = await decryptReport(
    which === "researcher" ? pkg.researcherEnvelope : pkg.programEnvelope, privateJwk);
  const check = await reportCommitment(report);
  decryptedView = { commitment, which, report, verified: check === commitment };
  log("Decrypted " + which + " copy in memory. Commitment " +
    (decryptedView.verified ? "verified against chain hash." : "MISMATCH with package commitment."),
    decryptedView.verified ? "good" : "hit");
}

/* ---------- shared panels ---------- */
const SCREENS = [
  ["arena", "GP-01", "Arena", "Attacker drains victim. Patched twin holds."],
  ["file", "GP-02", "File Case", "Write, encrypt, commit. Bond and reserve on chain."],
  ["room", "GP-03", "Case Room", "Deadlines, seat, quorum, tranches, timeline."],
  ["programs", "GP-04", "Programs", "Pools, tiers, auditors, ghost score."],
  ["explorer", "GP-05", "Explorer", "All programs and cases, ghost scores published."],
  ["passport", "GP-06", "Passport", "Researcher record from the full case set."],
  ["agent", "GP-07", "Agent MCP", "Agents prepare. Humans sign."],
  ["wallet", "GP-08", "Wallet", "Encrypted demo vault and Freighter."],
];
function railStatus(id) {
  const c = selectedCase();
  if (id === "arena") return L.drain ? ["proof sealed", "teal"]
    : [xlm(chain.vulnBal) + " XLM in clone", BigInt(chain.vulnBal || 0) > 0n ? "rust" : ""];
  if (id === "file") return L.caseId ? ["case #" + L.caseId, "teal"] : ["no case yet", ""];
  if (id === "room") return c ? [STATUS[num(c.status)], num(c.status) === 3 ? "amber" : ""] : ["pick a case", ""];
  if (id === "programs") return [chain.programCount + " on chain", ""];
  if (id === "explorer") return [chain.caseCount + " cases", ""];
  if (id === "passport") return [pub("researcher") ? short(pub("researcher")) : "no wallet", ""];
  if (id === "wallet") return [unlocked() ? "vault unlocked" : vaultExists() ? "vault locked" : "not set up",
    unlocked() ? "teal" : "amber"];
  return ["local MCP", ""];
}
function logPanel() {
  if (!logLines.length) return "";
  return `<div class="log" aria-label="Activity log">${logLines.slice(-8).map((l) =>
    `<span class="t">${esc(l.t)}</span> <span class="${esc(l.cls)}">${esc(l.msg)}</span>`).join("\n")}</div>`;
}
function txPanel(filterCaseId = null) {
  let txs = txStore.all();
  if (filterCaseId != null) txs = txs.filter((t) => String(t.caseId) === String(filterCaseId));
  if (!txs.length) return filterCaseId == null ? "" :
    `<section class="panel"><div class="panel-head"><h2>Case transactions</h2>${tag("LOCAL RECEIPTS", "dim")}</div>
     <p class="muted">No local receipts for this case in this browser. Chain state above is still authoritative.</p></section>`;
  return `<section class="panel"><div class="panel-head"><h2>${filterCaseId == null ? "Transactions" : "Case transactions"}</h2>${tag("LIVE TESTNET")}</div>
  <div class="table-wrap"><table><thead><tr><th>Step</th><th>Signer</th><th>Tx</th><th>State</th><th></th></tr></thead><tbody>
  ${txs.slice(0, 12).map((t) => `<tr>
    <td data-label="Step">${esc(t.label)}${t.error ? `<br><span class="small rust-t">${esc(t.error)}</span>` : ""}</td>
    <td data-label="Signer" class="mono">${esc(t.role || "-")} ${esc(short(t.signer))}</td>
    <td data-label="Tx" class="mono">${txCell(t.hash)}</td>
    <td data-label="State"><span class="state-chip ${esc(t.state)}">${esc(t.state.replace("_", " "))}</span></td>
    <td data-label="">${["unknown", "pending", "submitted"].includes(t.state) && t.hash
      ? `<button class="btn small" data-action="recheck:${esc(t.id)}" ${isBusy("recheck:" + t.id) ? "disabled" : ""}>Recheck</button>` : ""}</td>
  </tr>`).join("")}
  </tbody></table></div>
  <p class="muted small">Pending and unknown transactions survive refresh and reconcile on load. Unknown is not failed.</p>
  </section>`;
}
function stepsBar() {
  const c = selectedCase() || caseById(L.caseId);
  const steps = [["1", "Drain", !!L.drain], ["2", "Seal and file", !!L.caseId],
    ["3", "Ghost deadline", !!(c && (c.escalated || num(c.status) >= 4))],
    ["4", "Quorum pays", !!(c && c.tranche1_paid)], ["5", "Patch replay", !!(c && c.tranche2_paid)]];
  const firstOpen = steps.findIndex((s) => !s[2]);
  return `<div class="steps">${steps.map((s, i) =>
    `<div class="${s[2] ? "done" : i === firstOpen ? "on" : ""}"><b>STEP ${s[0]}</b>${esc(s[1])}</div>`).join("")}</div>`;
}
function migrationPanel() {
  if (!legacyHasWallets) return "";
  return `<section class="panel accent-rust">
    <div class="panel-head"><h2>Migrate legacy wallets</h2>${tag("ACTION NEEDED", "rust")}</div>
    <p>Old app state holds demo secret keys in plaintext local storage. Set a passphrase:
    keys move into the encrypted vault, decryption is verified, then the plaintext copy is deleted.
    Nothing is silently discarded.</p>
    <div class="form-grid">
      ${field("migPass", "New vault passphrase (min 8)", `<input id="f-migPass" data-bind="migPass" type="password" value="${esc(bindVal("migPass"))}" autocomplete="new-password">`)}
      ${field("migPass2", "Confirm passphrase", `<input id="f-migPass2" data-bind="migPass2" type="password" value="${esc(bindVal("migPass2"))}" autocomplete="new-password">`)}
    </div>
    <div class="btn-row">${actionButton("migrate", "Encrypt and migrate", "primary")}</div>
  </section>`;
}
function setupPanel() {
  if (legacyHasWallets) return migrationPanel();
  if (vaultExists() && hasDemoAddresses()) {
    if (unlocked()) return "";
    return `<section class="panel accent-amber">
      <div class="panel-head"><h2>Vault locked</h2>${tag("DEMO WALLET", "amber")}</div>
      <p class="muted">Demo wallet, browser encrypted, not hardware security. Unlock to sign demo actions.
      Freighter signing and all chain reads work while locked.</p>
      <div class="form-grid">
        ${field("unlockPass", "Vault passphrase", `<input id="f-unlockPass" data-bind="unlockPass" type="password" value="${esc(bindVal("unlockPass"))}" autocomplete="current-password">`)}
      </div>
      <div class="btn-row">${actionButton("unlock", "Unlock vault", "primary")}
      <a class="btn ghost" href="#wallet">Wallet settings</a></div>
    </section>`;
  }
  return `<section class="panel accent-amber">
    <div class="panel-head"><h2>Setup demo wallets</h2>${tag("LIVE TESTNET", "amber")}</div>
    <p class="muted">8 role wallets: program (victim), researcher (attacker), payout, duplicate,
    spammer, 3 auditors. Keys are generated in memory and stored only as an encrypted vault.
    Demo wallet, browser encrypted, not hardware security. Testnet only.
    Or connect Freighter in the top bar and skip demo setup for real-address actions.</p>
    <div class="form-grid">
      ${field("setupPass", "Vault passphrase (min 8)", `<input id="f-setupPass" data-bind="setupPass" type="password" value="${esc(bindVal("setupPass"))}" autocomplete="new-password">`)}
      ${field("setupPass2", "Confirm passphrase", `<input id="f-setupPass2" data-bind="setupPass2" type="password" value="${esc(bindVal("setupPass2"))}" autocomplete="new-password">`)}
    </div>
    <div class="btn-row">${actionButton("setupWallets", "Create encrypted demo wallets", "primary")}</div>
    <p class="muted small">Next steps after creation: friendbot funding per role, then create a program.
    Both are resumable with retry buttons in Wallet and Programs.</p>
  </section>`;
}
function walletTable() {
  if (!hasDemoAddresses() && !F.address) return "";
  const rows = ROLES.filter((r) => pub(r)).map((r) => `<tr>
    <td data-label="Role">${esc(r)}</td>
    <td data-label="Address" class="mono">${addrCell(pub(r))}</td>
    <td data-label="XLM" class="num">${xlm(chain.balances[r])}</td>
    <td data-label="Friendbot">${esc(L.fundStatus[r] || "not checked")}
      <button class="btn small ghost" data-action="fund:${r}" ${U.fundBusy[r] ? "disabled" : ""}>${U.fundBusy[r] ? "Funding..." : "Fund / retry"}</button></td>
  </tr>`).join("");
  return `<section class="panel"><div class="panel-head"><h2>Demo role wallets</h2>
    ${tag(unlocked() ? "VAULT UNLOCKED" : "VAULT LOCKED", unlocked() ? "" : "amber")}</div>
  <div class="table-wrap"><table><thead><tr><th>Role</th><th>Address</th><th class="num">XLM</th><th>Friendbot</th></tr></thead>
  <tbody>${rows}</tbody></table></div>
  <div class="btn-row">
    ${hasDemoAddresses() ? actionButton("fundAll", "Fund all roles (idempotent)") : ""}
    ${unlocked() ? actionButton("lock", "Lock vault", "amber") : ""}
  </div></section>`;
}
function screenWallet() {
  const freighterState = !F.checked ? "checking..."
    : !F.available ? "not detected. Install Freighter, then reload."
    : F.address ? short(F.address) + " on " + (F.network || "unknown") + (F.isTestnet ? " (testnet)" : " (wrong network)")
    : "detected, not connected";
  return `${migrationPanel()}${setupPanel()}
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>Freighter</h2>${tag(F.isTestnet && F.address ? "TESTNET" : "EXTERNAL WALLET", F.address && !F.isTestnet ? "rust" : "dim")}</div>
      <dl class="kv">
        <dt>status</dt><dd>${esc(freighterState)}</dd>
        <dt>address</dt><dd>${F.address ? addrCell(F.address) : "-"}</dd>
        <dt>balance</dt><dd>${F.address ? xlm(chain.balances.freighter) + " XLM" : "-"}</dd>
        <dt>signing rule</dt><dd>Freighter signs only when the action signer address equals the Freighter address</dd>
      </dl>
      ${F.address && !F.isTestnet ? `<p class="note rust"><strong>Wrong network.</strong> Switch Freighter to Testnet. Freighter signing is blocked until then.</p>` : ""}
      <div class="btn-row">
        ${F.address ? actionButton("freighterDisconnect", "Disconnect in app")
          : actionButton("freighterConnect", "Connect Freighter", "primary", F.checked && !F.available ? "Freighter not detected in this browser." : "")}
      </div>
      <p class="muted small">Role for a Freighter address comes from chain fields: researcher, program owner,
      auditor, seat or payout on each case. No role switcher fakes it.</p>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Vault backup</h2>${tag("ENCRYPTED ONLY", "dim")}</div>
      <p class="muted">Export downloads the encrypted vault JSON. Import replaces the vault after confirmation.
      The passphrase is never stored.</p>
      <div class="btn-row">
        ${actionButton("exportVault", "Export encrypted vault", "", vaultExists() ? "" : "No vault yet.")}
        ${unlocked() ? actionButton("lock", "Lock vault", "amber") : ""}
      </div>
      ${field("importVaultText", "Import encrypted vault JSON", textArea("importVaultText", "", `placeholder="Paste encrypted vault JSON"`))}
      <div class="btn-row">${actionButton("importVault", "Import vault")}</div>
      ${!vaultExists() ? `<h3 class="sub">Freighter only? Report-key vault</h3>
      <p class="muted small">Encrypted reports need a researcher report private key in a vault, even without demo wallets.</p>
      <div class="form-grid">
        ${field("rkPass", "Vault passphrase (min 8)", `<input id="f-rkPass" data-bind="rkPass" type="password" value="${esc(bindVal("rkPass"))}" autocomplete="new-password">`)}
        ${field("rkPass2", "Confirm passphrase", `<input id="f-rkPass2" data-bind="rkPass2" type="password" value="${esc(bindVal("rkPass2"))}" autocomplete="new-password">`)}
      </div>
      <div class="btn-row">${actionButton("createReportKeyVault", "Create report-key vault")}</div>` : ""}
      <h3 class="sub">Danger zone</h3>
      <p class="muted small">Reset deletes gp_v2 state, the encrypted vault and local tx receipts in this browser.
      Chain state is untouched. Export first if unsure.</p>
      <div class="btn-row">${actionButton("reset", "Reset browser state", "danger")}</div>
    </section>
  </div>
  ${walletTable()}${logPanel()}${txPanel()}`;
}

/* ---------- Arena screen ---------- */
function screenArena() {
  const d = L.drain; const pr = L.patchReplay;
  const victim = pub("program");
  const attacker = attackerSigner();
  const gain = d && d.attackerBefore != null && d.attackerAfter != null
    ? BigInt(d.attackerAfter) - BigInt(d.attackerBefore) : null;
  return `${setupPanel()}${stepsBar()}
  <p class="note"><strong>Shared global vaults.</strong> Both arena contracts are shared by every visitor.
  Balances and shares can change between your reads. Your proof binds your drain tx, not the balance.</p>
  <div class="grid grid-2">
    <section class="panel accent-rust">
      <div class="panel-head"><h2>Vulnerable vault</h2>${tag("MISSING AUTH", "rust")}</div>
      <p><strong>Victim:</strong> program wallet ${victim ? addrCell(victim) : "(set up demo wallets)"}.
      <strong>Attacker:</strong> researcher ${attacker.address ? addrCell(attacker.address) : ""}.</p>
      <p class="muted">Why the drain succeeds: <code>withdraw(caller, to, amount)</code> trusts the
      <code>caller</code> argument and never calls <code>require_auth</code> on it.
      The attacker names the victim as caller, signs only as attacker, and takes the victim shares.</p>
      <p class="big-num">${xlm(chain.vulnBal)} <small>XLM in vault</small></p>
      <dl class="kv">
        <dt>contract</dt><dd><a href="${contractLink(VULN)}" target="_blank" rel="noopener">${esc(short(VULN))}</a></dd>
        <dt>victim shares now</dt><dd>${xlm(chain.shares.vulnProgram)} XLM</dd>
        <dt>victim shares before drain</dt><dd>${d ? xlm(d.sharesBefore) + " XLM" : "-"}</dd>
        <dt>victim shares after drain</dt><dd>${d ? xlm(d.sharesAfter) + " XLM" : "-"}</dd>
        <dt>vault before / after</dt><dd>${d ? xlm(d.before) + " / " + xlm(d.after) + " XLM" : "-"}</dd>
        <dt>attacker balance before</dt><dd>${d?.attackerBefore != null ? xlm(d.attackerBefore) + " XLM" : "-"}</dd>
        <dt>attacker balance after</dt><dd>${d?.attackerAfter != null ? xlm(d.attackerAfter) + " XLM" : "-"}</dd>
        <dt>attacker gain (minus fees)</dt><dd>${gain != null ? xlm(gain) + " XLM" : "-"}</dd>
        <dt>drain amount</dt><dd>${d ? xlm(d.amount) + " XLM" : "-"}</dd>
        <dt>drain tx</dt><dd>${d ? txCell(d.tx) : "not run"}</dd>
      </dl>
      <div class="action-grid">
        ${actionCard({ key: "refill", title: "Refill clone " + CFG.judgeFlow.arenaRefillXlm + " XLM",
          desc: "Victim deposits, gaining shares.", signer: resolveSigner(victim, "program (victim)") })}
        ${actionCard({ key: "drain", title: "Drain the clone", cls: "danger",
          desc: "Attacker withdraws victim shares. Victim does not sign.", signer: attacker,
          disabledReason: BigInt(chain.vulnBal || 0) <= 0n ? "Vault empty. Refill first." : "" })}
      </div>
    </section>
    <section class="panel accent-teal">
      <div class="panel-head"><h2>Patched vault</h2>${tag("AUTH ENFORCED")}</div>
      <p class="muted">Why the replay fails: the patched <code>withdraw</code> requires the caller
      authorization, so the identical attack cannot spend victim shares without the victim signature.
      Simulation error is captured, then the attack is submitted anyway to land a failed tx hash.</p>
      <p class="big-num">${xlm(chain.patchBal)} <small>XLM held</small></p>
      <dl class="kv">
        <dt>contract</dt><dd><a href="${contractLink(PATCH)}" target="_blank" rel="noopener">${esc(short(PATCH))}</a></dd>
        <dt>victim shares now</dt><dd>${xlm(chain.shares.patchProgram)} XLM</dd>
        <dt>attempted amount</dt><dd>${pr ? xlm(pr.amount) + " XLM" : "-"}</dd>
        <dt>balance before / after</dt><dd>${pr ? xlm(pr.balanceBefore) + " / " + xlm(pr.balanceAfter) + " XLM" : "-"}</dd>
        <dt>simulation error</dt><dd>${pr ? esc(pr.simError) : "not run"}</dd>
        <dt>failed tx</dt><dd>${pr ? txCell(pr.failTx) : "not run"}</dd>
        <dt>result</dt><dd>${pr ? (pr.failed ? "rejected on chain, funds held" : "unexpected success") : "-"}</dd>
      </dl>
      <div class="action-grid">
        ${actionCard({ key: "fundPatched", title: "Fund patched vault",
          desc: "Victim deposits into the patched twin.", signer: resolveSigner(victim, "program (victim)") })}
        ${actionCard({ key: "replay", title: "Patch replay attack", cls: "danger",
          desc: "Identical attack. Expected to fail on chain.", signer: attacker })}
      </div>
    </section>
  </div>
  <section class="receipt"><h3>PROOF RECEIPT</h3>
    <div class="row"><span>drain tx</span><span>${d ? txCell(d.tx) : "not run"}</span></div>
    <div class="row"><span>proof hash</span><span>${d ? esc(d.proofHash) : "not sealed"}</span></div>
    <div class="row"><span>meaning</span><span>proof hash = SHA-256 of the drain tx hash text. File Case binds it on chain, one proof one case.</span></div>
    <div class="row"><span>next</span><span>${d ? `<a href="#file">Write and encrypt the report</a>` : "refill, then drain"}</span></div>
  </section>
  ${logPanel()}${txPanel()}`;
}

/* ---------- File Case screen ---------- */
function programOptions(selected) {
  return chain.programs.map((p) => [String(p.id),
    "#" + p.id + (L.labels[String(p.id)] ? " " + L.labels[String(p.id)] : "") +
    " pool " + xlm(p.pool) + " XLM, bond " + xlm(p.bond_amount) +
    ", tiers " + p.tiers.map(xlm).join("/") + (p.paused ? " PAUSED" : "")]);
}
function programKeyPanel(programId) {
  const existing = L.programKeys[String(programId)];
  const p = programById(programId);
  const ownerSigner = p ? resolveSigner(p.owner, "program owner") : null;
  return `<section class="panel ${existing ? "accent-teal" : "accent-rust"}">
    <div class="panel-head"><h2>Program report encryption key</h2>
    ${tag(existing ? "KEY ON FILE" : "BLOCKING", existing ? "" : "rust")}</div>
    ${existing
      ? `<p class="muted">Reports for program #${esc(programId)} encrypt to the stored public JWK.
         Only the program private key holder can read the program copy.</p>
         <div class="btn-row"><button class="btn small" data-action="exportProgramKey:${esc(programId)}">Export public JWK</button></div>`
      : `<p><strong>No report public key for program #${esc(programId)}.</strong>
         Filing stays blocked. Encryption is never faked and plaintext is never sent as a package.</p>
         <p class="muted">Program owner path: generate a keypair here. Private key goes into the encrypted
         vault, public JWK is stored locally and can be exported for researchers.</p>
         ${signerChip(ownerSigner)}
         <div class="btn-row">${actionButton("genProgramKey:" + programId, "Generate program report key", "primary",
           ownerSigner && !ownerSigner.ok ? ownerSigner.reason : "")}</div>
         <p class="muted">Researcher path: paste the program public JWK the owner published.</p>
         ${field("pasteProgramKey", "Program public JWK (JSON)", textArea("pasteProgramKey"))}
         <div class="btn-row">${actionButton("saveProgramKey:" + programId, "Save pasted public key")}</div>`}
  </section>`;
}
function screenFile() {
  const d = draft();
  const program = programById(d.programId);
  const signer = fileSigner();
  const reviewed = U.reviewed;
  const pkg = reviewed?.commitment ? packageFor(reviewed.commitment) : null;
  const dup = caseById(L.dupCaseId);
  const receipt = L.lastReceipt;
  const draftField = (key, label, kind = "input", hint = "", attrs = "") => {
    const inner = kind === "textarea"
      ? `<textarea id="f-draft-${key}" data-draft="${key}" ${attrs}>${esc(d[key] ?? "")}</textarea>`
      : `<input id="f-draft-${key}" data-draft="${key}" value="${esc(d[key] ?? "")}" ${attrs}>`;
    return field("draft-" + key, label, inner, hint);
  };
  return `${setupPanel()}
  <p class="note"><strong>Public vs confidential.</strong> On chain: commitment, proof hash, severity,
  payout, bond, deadlines. Off chain: report text, encrypted for the program plus your researcher copy.
  No backend exists, so delivery means exporting and sharing the encrypted package.
  The chain binds the commitment only.</p>
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>Report editor</h2>${tag("DRAFT LOCAL ONLY", "amber")}</div>
      <p class="muted small">Draft autosaves in this browser as plaintext so refresh does not lose work.
      Clear it when done. The filed package contains envelopes only, no plaintext.</p>
      <div class="form-grid">
        <div class="field"><label for="f-draft-programId">Program</label>
          <select id="f-draft-programId" data-draft="programId">
            <option value="">Choose a program</option>
            ${programOptions(d.programId).map(([v, label]) =>
              `<option value="${esc(v)}" ${String(d.programId) === v ? "selected" : ""}>${esc(label)}</option>`).join("")}
          </select>
          <p class="hint">${esc(scanProgressText())}</p></div>
        <div class="field"><label for="f-draft-severity">Severity (reserve)</label>
          <select id="f-draft-severity" data-draft="severity">
            ${SEV.map((s, i) => `<option value="${i}" ${num(d.severity) === i ? "selected" : ""}>${s}${program ? ", reserve " + xlm(program.tiers[i]) + " XLM" : ""}</option>`).join("")}
          </select>
          <p class="hint">${program ? "Bond " + xlm(program.bond_amount) + " XLM. Pool free " + xlm(program.pool) +
            " XLM, reserved " + xlm(program.reserved) + " XLM." + (program.paused ? " Program is paused." : "") : "Pick a program to see bond and reserve."}</p></div>
        <div class="field"><label for="f-draft-category">Category</label>
          <select id="f-draft-category" data-draft="category">
            ${CATEGORIES.map((c) => `<option value="${esc(c)}" ${d.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select></div>
        ${draftField("contact", "Contact (optional, inside encrypted report)")}
      </div>
      ${draftField("title", "Title (min 8 chars)")}
      ${draftField("description", "Description (min 40 chars)", "textarea")}
      ${draftField("impact", "Impact (min 20 chars)", "textarea")}
      ${draftField("reproduction", "Reproduction steps (min 20 chars)", "textarea")}
      ${draftField("poc", "Proof of concept notes", "textarea")}
      ${draftField("remediation", "Remediation", "textarea")}
      ${draftField("evidence", "Evidence links, one per line", "textarea")}
      <div class="form-grid">
        ${draftField("payoutAddress", "Payout address", "input",
          "Validated with Stellar StrKey. Defaults to the payout role. Tranches can only ever pay this address.")}
        ${draftField("proofTx", "Proof tx hash (paste to compute proof hash)", "input",
          "Proof hash is SHA-256 of the drain tx hash text.")}
      </div>
      ${draftField("proofHash", "Proof hash (required, 64 hex)", "input",
        L.drain ? "Sealed from your arena drain. One proof hash, one case, ever." : "Drain the arena, or paste a proof tx hash above.")}
      <div class="field"><label for="f-fileSignerChoice">Researcher signer</label>
        ${selectInput("fileSignerChoice",
          [["demo", "Demo researcher wallet"], ["freighter", "Freighter"]], "demo")}
      </div>
      ${signerChip(signer)}
      <div class="btn-row">
        ${actionButton("reviewReport", "Review commitment", "primary")}
        ${actionButton("clearDraft", "Clear draft", "ghost")}
      </div>
    </section>
    <div>
      ${d.programId ? programKeyPanel(d.programId) : ""}
      <section class="panel">
        <div class="panel-head"><h2>Review and encrypt</h2>${tag(reviewed ? "REVIEWED" : "NOT REVIEWED", reviewed ? "" : "dim")}</div>
        ${reviewed ? `<dl class="kv">
          <dt>commitment</dt><dd>${esc(reviewed.commitment || "-")}</dd>
          <dt>program / severity</dt><dd>#${esc(reviewed.report.programId)} / ${esc(SEV[reviewed.report.severity])}</dd>
          <dt>bond / reserve</dt><dd>${program ? xlm(program.bond_amount) + " / " + xlm(program.tiers[reviewed.report.severity]) + " XLM" : "-"}</dd>
          <dt>pool check</dt><dd>${program ? (BigInt(program.pool) >= BigInt(program.tiers[reviewed.report.severity])
            ? "pool covers reserve" : "pool below reserve, filing will be rejected unless duplicate") : "-"}</dd>
          <dt>duplicate precheck</dt><dd>${reviewed.duplicateOf
            ? "same program and report hash as case #" + reviewed.duplicateOf + ". Filing marks Duplicate, bond refundable."
            : "no matching commitment in loaded cases"}</dd>
          <dt>proof precheck</dt><dd>${reviewed.proofUsedBy
            ? "proof already used by case #" + reviewed.proofUsedBy + ". Filing will be rejected."
            : "proof not used in loaded cases"}</dd>
          <dt>encrypted package</dt><dd>${pkg ? "stored locally, envelopes only" : "not encrypted yet"}</dd>
        </dl>
        ${reviewed.errors?.length ? `<p class="note rust">${esc(reviewed.errors.join(" "))}</p>` : ""}
        <div class="btn-row">
          ${actionButton("encryptPackage", pkg ? "Re-encrypt package" : "Encrypt for program + researcher", "teal",
            L.programKeys[String(d.programId)] ? "" : "Program report key missing. See panel above.")}
          ${pkg ? `<button class="btn" data-action="exportPackage:${esc(pkg.commitment)}">Export package JSON</button>` : ""}
        </div>
        <div class="action-grid">
          ${actionCard({ key: "fileCase", title: "File case on chain", cls: "primary", signer,
            desc: "commit_case with reportHash = commitment, chosen severity and payout.",
            disabledReason: pkg ? "" : "Encrypt the package first." })}
        </div>`
        : `<p class="muted">Review computes the canonical commitment from your exact report text,
           checks duplicates against all loaded cases, and checks bond, reserve and pool.</p>`}
        <h3 class="sub">Import encrypted package</h3>
        ${field("importPackageText", "Package JSON", textArea("importPackageText", "", `placeholder="Paste encrypted report package JSON"`))}
        <div class="btn-row">${actionButton("importPackage", "Import package")}</div>
      </section>
      ${receipt ? `<section class="receipt"><h3>FILING RECEIPT</h3>
        <div class="row"><span>case</span><span>#${esc(receipt.caseId)}</span></div>
        <div class="row"><span>commitment</span><span>${esc(receipt.commitment)}</span></div>
        <div class="row"><span>tx</span><span>${txCell(receipt.tx)}</span></div>
        <div class="row"><span>delivery</span><span>export the encrypted package and share it with the program. No backend stores it.</span></div>
        <div class="row"><span>next</span><span><a href="#room">Open Case Room</a></span></div>
      </section>` : ""}
      <section class="panel">
        <div class="panel-head"><h2>Duplicate priority demo</h2>${tag("DEMO", "amber")}</div>
        <p class="muted">Clearly labelled demo: the duplicate role copies the filed report hash.
        Chain marks it Duplicate of the first case and its bond becomes refundable.</p>
        <dl class="kv">
          <dt>duplicate case</dt><dd>${dup ? "#" + dup.id + " " + STATUS[num(dup.status)] + " of #" + dup.duplicate_of : "not filed"}</dd>
          <dt>duplicate bond</dt><dd>${dup ? BOND_STATES[num(dup.bond_state)] : "-"}</dd>
        </dl>
        <div class="action-grid">
          ${actionCard({ key: "fileDuplicate", title: "File duplicate (demo)",
            signer: resolveSigner(pub("duplicate"), "duplicate (demo)"),
            disabledReason: L.caseId ? "" : "File the original case first." })}
          ${actionCard({ key: "dupRefund", title: "Refund duplicate bond",
            signer: anyoneSigner("duplicate", "caller"),
            disabledReason: dup && num(dup.bond_state) === 0 ? "" : "No held duplicate bond." })}
        </div>
      </section>
    </div>
  </div>
  ${logPanel()}${txPanel()}`;
}

/* ---------- Case Room screen ---------- */
function countdownCard(label, by, doneAt) {
  const left = num(by) - nowSec();
  const done = num(doneAt) > 0;
  const state = done ? "done" : left <= 0 ? "missed" : "live";
  const text = done ? "met" : left <= 0 ? "missed by " + Math.abs(left) + "s" : left + "s left";
  return `<div class="deadline ${state}"><h3>${esc(label)}</h3>
    <p class="countdown ${!done && left <= 0 ? "expired" : ""}" data-countdown-by="${num(by)}" data-countdown-done="${num(doneAt)}">${esc(text)}</p>
    <p>deadline ${esc(fmtTime(by))}${done ? ", done " + esc(fmtTime(doneAt)) : ""}</p></div>`;
}
function updateCountdownNodes() {
  document.querySelectorAll("[data-countdown-by]").forEach((el) => {
    const by = num(el.dataset.countdownBy); const doneAt = num(el.dataset.countdownDone);
    const left = by - nowSec();
    el.textContent = doneAt > 0 ? "met" : left <= 0 ? "missed by " + Math.abs(left) + "s" : left + "s left";
    el.classList.toggle("expired", doneAt <= 0 && left <= 0);
  });
}
function attestSigner(c, p) {
  const candidates = [...(c.auditors || []), p?.owner].filter(Boolean);
  for (const addr of candidates) {
    const s = resolveSigner(addr, addr === p?.owner ? "program owner" : "auditor (attester)");
    if (s.ok) return s;
  }
  return resolveSigner(candidates[0], "auditor (attester)");
}
function caseActions(c, p) {
  const status = num(c.status);
  const open = status <= 3;
  const ownerSigner = p ? resolveSigner(p.owner, "program owner") : { ok: false, role: "program owner", reason: "Program not loaded." };
  const anyone = anyoneSigner("researcher", "caller");
  const seatSigner = resolveSigner(c.seat, "seat");
  const deadlineBy = status === 0 ? c.ack_by : status === 1 ? c.triage_by : status === 2 ? c.decide_by : null;
  const escalateReady = deadlineBy != null && nowSec() > num(deadlineBy);
  const attested = /[1-9a-f]/i.test(bytesToHex(c.attestation_hash));
  const tranche2Ready = attested || num(c.disclosed_at) > 0 || nowSec() >= num(c.tranche2_unlock_at);
  const actions = [];
  const add = (group, card) => actions.push({ group, html: actionCard(card) });
  add("program", { key: "case:ack", title: "Acknowledge", signer: ownerSigner,
    disabledReason: status === 0 ? "" : "Only from Committed. Now " + STATUS[status] + "." });
  add("program", { key: "case:triage", title: "Triage", signer: ownerSigner,
    disabledReason: status === 1 ? "" : "Only from Acknowledged. Now " + STATUS[status] + "." });
  add("program", { key: "case:decideApprove", title: "Decide approve", signer: ownerSigner, cls: "teal",
    disabledReason: status === 2 ? "" : "Only from Triaged. Now " + STATUS[status] + "." });
  add("program", { key: "case:decideReject", title: "Decide reject", signer: ownerSigner, cls: "danger",
    desc: "Bond stays held until disclose window passes or auditors vote spam.",
    disabledReason: status === 2 ? "" : "Only from Triaged. Now " + STATUS[status] + "." });
  add("researcher", { key: "case:escalate", title: "Escalate (ghost deadline)", signer: anyone, cls: "amber",
    desc: "Anyone may escalate after a missed deadline. Seat flips to researcher.",
    disabledReason: c.escalated ? "Already escalated."
      : deadlineBy == null ? "No open deadline stage. Now " + STATUS[status] + "."
      : escalateReady ? "" : "Deadline not missed yet. " + (num(deadlineBy) - nowSec()) + "s left." });
  add(p && c.seat === p.owner ? "program" : "researcher",
    { key: "case:seat", title: "Seat approve", signer: seatSigner,
    desc: "Seat signer comes from chain case.seat, never local history. Seat role: " +
      (seatRole(c, Object.fromEntries(ROLES.map((r) => [r, pub(r)]))) || "external address") + ".",
    disabledReason: c.seat_approved ? "Seat already approved."
      : open ? "" : "Case no longer open for approvals. Now " + STATUS[status] + "." });
  (c.auditors || []).forEach((auditor, i) => {
    const signer = resolveSigner(auditor, "auditor " + (i + 1));
    const approved = (c.auditor_approvals || []).includes(auditor);
    add("auditor", { key: "case:auditorApprove:" + i, title: "Auditor " + (i + 1) + " approve",
      signer, cls: approved ? "teal" : "",
      desc: short(auditor) + (approved ? " has approved." : " has not approved. Quorum is seat plus 2 of 3."),
      disabledReason: approved ? "Already approved." : open ? "" : "Case no longer open. Now " + STATUS[status] + "." });
    const voted = (c.spam_votes || []).includes(auditor) || (c.clean_votes || []).includes(auditor);
    add("auditor", { key: "case:spamVote:" + i, title: "Auditor " + (i + 1) + " spam vote",
      signer, cls: "danger", desc: "2 spam votes slash the bond into the pool.",
      disabledReason: status !== 7 ? "Only on a Rejected case. Now " + STATUS[status] + "."
        : voted ? "Already voted." : "" });
    add("auditor", { key: "case:cleanVote:" + i, title: "Auditor " + (i + 1) + " clean vote",
      signer, desc: "2 clean votes refund the bond.",
      disabledReason: status !== 7 ? "Only on a Rejected case. Now " + STATUS[status] + "."
        : voted ? "Already voted." : "" });
  });
  add("researcher", { key: "case:tranche1", title: "Pay tranche 1", signer: anyone, cls: "teal",
    desc: "Half the bounty to payout, bond refunded to researcher.",
    disabledReason: status === 4 ? "" : "Only from Approved. Now " + STATUS[status] + "." });
  add("auditor", { key: "replay", title: "Patch replay attack", cls: "danger",
    signer: attackerSigner(), desc: "Identical attack on patched vault. Expected to fail.",
    disabledReason: status === 5 ? "" : "Only after tranche 1. Now " + STATUS[status] + "." });
  add("auditor", { key: "case:attest", title: "Submit patch attestation",
    signer: attestSigner(c, p),
    desc: "Digest binds proof hash, patched vault and case id. Failed replay tx: " +
      (L.patchReplay?.failTx ? L.patchReplay.failTx.slice(0, 12) + "..." : "not recorded locally") +
      ". Trust note: attester asserts replay failure.",
    disabledReason: attested ? "Attestation already submitted."
      : status !== 5 ? "Only after tranche 1. Now " + STATUS[status] + "."
      : L.patchReplay?.failTx ? "" : "Run patch replay first so the failed tx is recorded." });
  add("researcher", { key: "case:tranche2", title: "Pay tranche 2", signer: anyone, cls: "teal",
    desc: "Remainder to payout after attestation, disclosure, or timer.",
    disabledReason: status !== 5 ? "Only after tranche 1. Now " + STATUS[status] + "."
      : tranche2Ready ? "" : "Locked until attestation or " + fmtTime(c.tranche2_unlock_at) + "." });
  const refundReady = num(c.bond_state) === 0 &&
    (status === 8 || (status === 7 && nowSec() > num(c.disclose_by)));
  add("researcher", { key: "case:claimRefund", title: "Claim bond refund", signer: anyone,
    disabledReason: num(c.bond_state) !== 0 ? "Bond already " + BOND_STATES[num(c.bond_state)] + "."
      : refundReady ? "" : "Refund opens for duplicates, or rejected cases after the disclose deadline." });
  add("researcher", { key: "case:disclose", title: "Disclose", signer: anyone, cls: "danger",
    desc: "After disclose deadline. Unpaid case closes, reserve frees, bond refunds.",
    disabledReason: num(c.disclosed_at) > 0 ? "Already disclosed."
      : status > 5 ? "Not disclosable from " + STATUS[status] + "."
      : nowSec() > num(c.disclose_by) ? "" : "Disclose timer ends " + fmtTime(c.disclose_by) + "." });
  return actions;
}
function spamPanel() {
  const c = caseById(L.spamCaseId);
  const p = programById(L.programId ?? L.selectedProgramId) || selectedProgram();
  const stepState = (done, ready) => done ? "done" : ready ? "ready" : "waiting";
  const steps = [];
  if (!c) {
    steps.push({ key: "spam:file", title: "1. File spam demo case (Low)", state: "ready",
      signer: resolveSigner(pub("spammer"), "spammer (demo)"),
      disabledReason: p ? "" : "Create or select your program first." });
  } else {
    const status = num(c.status);
    steps.push({ key: "spam:file", title: "1. Spam case #" + c.id + " filed", state: "done",
      signer: resolveSigner(c.researcher, "spammer (demo)"), disabledReason: "Already filed. Steps resume from chain state." });
    steps.push({ key: "spam:ack", title: "2. Program acknowledges", state: stepState(status >= 1, status === 0),
      signer: resolveSigner(programById(c.program_id)?.owner, "program owner"),
      disabledReason: status === 0 ? "" : "Chain status is " + STATUS[status] + "." });
    steps.push({ key: "spam:triage", title: "3. Program triages", state: stepState(status >= 2, status === 1),
      signer: resolveSigner(programById(c.program_id)?.owner, "program owner"),
      disabledReason: status === 1 ? "" : "Needs Acknowledged. Now " + STATUS[status] + "." });
    steps.push({ key: "spam:reject", title: "4. Program rejects", state: stepState(status === 7 || num(c.bond_state) === 2, status === 2),
      signer: resolveSigner(programById(c.program_id)?.owner, "program owner"), cls: "danger",
      disabledReason: status === 2 ? "" : "Needs Triaged. Now " + STATUS[status] + "." });
    (c.auditors || []).slice(0, 2).forEach((auditor, i) => {
      const voted = (c.spam_votes || []).includes(auditor);
      steps.push({ key: "spam:vote" + i, title: (5 + i) + ". Auditor " + (i + 1) + " spam vote",
        state: stepState(voted || num(c.bond_state) === 2, status === 7 && !voted),
        signer: resolveSigner(auditor, "auditor " + (i + 1)), cls: "danger",
        disabledReason: voted ? "Vote recorded on chain."
          : status === 7 ? "" : "Needs Rejected. Now " + STATUS[status] + "." });
    });
  }
  return `<section class="panel">
    <div class="panel-head"><h2>Spam bond flow</h2>${tag("STEP BY STEP", "amber")}</div>
    <p class="muted">No opaque macro. Each step is its own signed transaction and resumes from chain state.
    ${c ? "Case #" + c.id + ": " + STATUS[num(c.status)] + ", bond " + xlm(c.bond) + " XLM " +
      BOND_STATES[num(c.bond_state)] + ", spam votes " + (c.spam_votes || []).length + " of 2, clean votes " +
      (c.clean_votes || []).length + " of 2." : "Low demo case, program reject, 2 auditor spam votes slash the bond."}</p>
    <div class="action-grid">${steps.map((s) => actionCard({
      ...s, desc: "State: " + s.state + "." })).join("")}</div>
    ${c ? `<div class="btn-row"><button class="btn small ghost" data-action="clearSpam">Start a new spam demo</button></div>` : ""}
  </section>`;
}
function screenRoom() {
  const query = bindVal("roomQuery", "");
  const statusFilter = bindVal("roomStatus", "");
  const filtered = sortCases(filterCases(chain.cases,
    { query, status: statusFilter === "" ? undefined : num(statusFilter) }), "id", "desc");
  const c = selectedCase();
  const listPanel = `<section class="panel">
    <div class="panel-head"><h2>Cases</h2>${tag(completenessLabel(chain.loadedCases, chain.caseCount), "dim")}</div>
    <div class="filter-bar">
      ${field("roomQuery", "Search id, address, status", textInput("roomQuery", "", `placeholder="Search cases"`))}
      ${field("roomStatus", "Status", selectInput("roomStatus",
        [["", "All statuses"], ...STATUS.map((s, i) => [String(i), s])], ""))}
    </div>
    <div class="case-list" role="listbox" aria-label="Case list">
      ${filtered.map((x) => `<button class="case-item ${c && num(x.id) === num(c.id) ? "active" : ""}"
        data-action="selectCase:${x.id}" role="option" aria-selected="${c && num(x.id) === num(c.id)}">
        <b>Case #${x.id} · ${esc(STATUS[num(x.status)])}</b>
        <span>program #${x.program_id} · ${esc(SEV[num(x.severity)])} · ${xlm(x.amount)} XLM · researcher ${esc(short(x.researcher))}</span>
      </button>`).join("") || `<p class="muted">No cases match. ${esc(scanProgressText())}</p>`}
    </div>
  </section>`;
  if (!c) {
    return `${setupPanel()}<div class="grid grid-main">${listPanel}
      <section class="panel"><h2>No case selected</h2>
      <p class="muted">Pick a case from the list, or drain and file one. Selection persists across refresh.</p></section></div>
      ${spamPanel()}${logPanel()}${txPanel()}`;
  }
  const p = programById(c.program_id);
  const status = num(c.status);
  const commitment = bytesToHex(c.report_hash);
  const pkg = packageFor(commitment) || L.packages.find((x) => num(x.caseId) === num(c.id));
  const myRoles = F.address ? rolesForAddress(c, p, F.address) : [];
  const actions = caseActions(c, p).filter((a) => U.roomTab === "all" || a.group === U.roomTab);
  const timeline = caseTimeline(c, nowSec());
  return `${stepsBar()}
  <div class="grid grid-3">
    ${countdownCard("Acknowledge", c.ack_by, c.acked_at)}
    ${countdownCard("Triage", c.triage_by, c.triaged_at)}
    ${countdownCard("Decide", c.decide_by, c.decided_at)}
  </div>
  <div class="grid grid-main">
    ${listPanel}
    <section class="panel">
      <div class="panel-head"><h2>Case #${c.id}</h2>${tag(STATUS[status].toUpperCase(), status === 3 ? "amber" : "")}</div>
      <dl class="kv">
        <dt>program</dt><dd>#${c.program_id}${L.labels[String(c.program_id)] ? " " + esc(L.labels[String(c.program_id)]) + " (local label)" : ""}</dd>
        <dt>severity / amount</dt><dd>${esc(SEV[num(c.severity)])}, ${xlm(c.amount)} XLM</dd>
        <dt>bond</dt><dd>${xlm(c.bond)} XLM, ${esc(BOND_STATES[num(c.bond_state)])}</dd>
        <dt>researcher</dt><dd>${addrCell(c.researcher)}${roleOfAddress(c.researcher) ? " (" + esc(roleOfAddress(c.researcher)) + ")" : ""}</dd>
        <dt>program owner</dt><dd>${p ? addrCell(p.owner) : "-"}</dd>
        <dt>payout</dt><dd>${addrCell(c.payout)}</dd>
        <dt>seat (chain)</dt><dd>${addrCell(c.seat)}${c.escalated ? " flipped to researcher" : ""}, ${c.seat_approved ? "approved" : "not approved"}</dd>
        <dt>auditors (frozen)</dt><dd>${(c.auditors || []).map((a) => esc(short(a))).join(", ")}</dd>
        <dt>auditor approvals</dt><dd>${(c.auditor_approvals || []).length} of 3</dd>
        <dt>spam / clean votes</dt><dd>${(c.spam_votes || []).length} / ${(c.clean_votes || []).length}</dd>
        <dt>paid total</dt><dd>${xlm(c.paid_total)} XLM</dd>
        <dt>duplicate of</dt><dd>${num(c.duplicate_of) ? "#" + c.duplicate_of : "-"}</dd>
        <dt>report commitment</dt><dd>${esc(commitment)}</dd>
        <dt>proof hash</dt><dd>${esc(bytesToHex(c.proof_hash))}</dd>
        <dt>committed</dt><dd>${esc(fmtTime(c.committed_at))}, ledger ${esc(c.committed_ledger)}</dd>
        <dt>disclose by</dt><dd>${esc(fmtTime(c.disclose_by))}</dd>
        ${F.address ? `<dt>Freighter role here</dt><dd>${esc(myRoles.join(", "))}</dd>` : ""}
      </dl>
      <h3 class="sub">Timeline from chain timestamps</h3>
      <ul class="timeline">${timeline.map((e) => `<li class="${e.kind === "deadline-missed" ? "missed" : e.kind === "escalated" ? "escalated" : "done"}">
        <span class="node"></span><b>${esc(e.label)}</b><time>${esc(fmtTime(e.at))}</time></li>`).join("")
        || `<li><span class="node"></span><b>No timestamps yet</b><time>-</time></li>`}</ul>
      <h3 class="sub">Report package</h3>
      ${pkg ? `<p class="muted">Encrypted package stored locally for this commitment. Decryption happens in memory only.</p>
        <div class="btn-row">
          <button class="btn small" data-action="decryptPkg:${esc(pkg.commitment)}:researcher">Decrypt researcher copy</button>
          <button class="btn small" data-action="decryptPkg:${esc(pkg.commitment)}:program">Decrypt program copy</button>
          <button class="btn small" data-action="exportPackage:${esc(pkg.commitment)}">Export package</button>
        </div>`
        : `<p class="muted">No local encrypted package for this case. Import it in File Case to decrypt here.
           The chain holds only the commitment.</p>`}
      ${decryptedView && pkg && decryptedView.commitment === pkg.commitment
        ? `<p class="note ${decryptedView.verified ? "teal" : "rust"}"><strong>${esc(decryptedView.which)} copy.</strong>
           Commitment ${decryptedView.verified ? "verified" : "MISMATCH"}.</p>
           <pre class="code">${esc(JSON.stringify(decryptedView.report, null, 2))}</pre>` : ""}
    </section>
  </div>
  <section class="panel">
    <div class="panel-head"><h2>Actions by role</h2>${tag("SIGNER SHOWN PER ACTION", "dim")}</div>
    <div class="tabs" role="tablist" aria-label="Role views">
      ${[["all", "All"], ["researcher", "Researcher"], ["program", "Program"], ["auditor", "Auditor"]]
        .map(([id, label]) => `<button class="tab ${U.roomTab === id ? "active" : ""}" data-action="roomTab:${id}" role="tab" aria-selected="${U.roomTab === id}">${label}</button>`).join("")}
    </div>
    <div class="action-grid">${actions.map((a) => a.html).join("")}</div>
  </section>
  ${spamPanel()}
  ${logPanel()}${txPanel(c.id)}`;
}

/* ---------- Programs screen ---------- */
function ghostPanel(p, compact = false) {
  const cases = chain.cases.filter((c) => num(c.program_id) === num(p.id));
  const g = ghostScore(p, cases);
  const pct = (v) => v == null ? "-" : Math.round(v * 100) + "%";
  const secs = (v) => v == null ? "-" : Math.round(v) + "s";
  return `<dl class="kv">
    <dt>ghost score</dt><dd>${g.score == null ? "Insufficient data" : g.score + " (" + esc(g.label) + ")"}</dd>
    <dt>sample (excl duplicates)</dt><dd>${g.sample} cases, min 3</dd>
    <dt>ack rate</dt><dd>${pct(g.ackRate)} (${g.ackedCases} acked)</dd>
    <dt>escalation rate</dt><dd>${pct(g.escalationRate)} (${g.escalatedCases} escalated)</dd>
    <dt>median ack</dt><dd>${secs(g.medianAckSecs)}</dd>
    <dt>median decide</dt><dd>${secs(g.medianDecideSecs)}</dd>
    <dt>missed deadlines</dt><dd>${g.missedDeadlines}</dd>
    <dt>paid cases / amount</dt><dd>${g.paidCases} / ${xlm(g.paidAmount)} XLM</dd>
  </dl>${compact ? "" : `<p class="muted small">Formula: score = clamp(round(100 - escalationRate*50 -
    (1-ackRate)*30 - min(20, medianAckSecs/ack_window*20)), 0, 100).
    Sample excludes duplicates. Fewer than 3 sampled cases: insufficient data, no score.</p>`}`;
}
function createProgramPanel() {
  const jf = CFG.judgeFlow;
  const signer = ownerChoiceSigner();
  return `<section class="panel">
    <div class="panel-head"><h2>Create program</h2>${tag("LIVE TESTNET")}</div>
    <p class="muted">Defaults prefilled from the judge flow, fully editable. Contract limits:
    tiers, bond and windows are immutable after creation. No name or metadata on chain;
    the label below is local only and marked as such.</p>
    <div class="form-grid">
      ${field("programLabel", "Local label (optional, not on chain)", textInput("programLabel"))}
      <div class="field"><label for="f-ownerSignerChoice">Owner signer</label>
        ${selectInput("ownerSignerChoice", [["demo", "Demo program wallet"], ["freighter", "Freighter"]], "demo")}</div>
      ${[0, 1, 2, 3].map((i) => field("tier" + i, SEV[i] + " tier XLM",
        textInput("tier" + i, String(jf.tiersXlm[i]), `inputmode="decimal"`))).join("")}
      ${field("bondXlm", "Bond XLM per case", textInput("bondXlm", String(jf.bondXlm), `inputmode="decimal"`))}
      ${field("initialFund", "Initial pool funding XLM (optional)", textInput("initialFund", String(jf.poolFundXlm), `inputmode="decimal"`))}
      ${field("ackWindow", "Ack window seconds", textInput("ackWindow", String(jf.ackWindowSec), `inputmode="numeric"`))}
      ${field("triageWindow", "Triage window seconds", textInput("triageWindow", String(jf.triageWindowSec), `inputmode="numeric"`))}
      ${field("decideWindow", "Decide window seconds", textInput("decideWindow", String(jf.decideWindowSec), `inputmode="numeric"`))}
      ${field("discloseWindow", "Disclose window seconds", textInput("discloseWindow", String(jf.discloseWindowSec), `inputmode="numeric"`))}
      ${[0, 1, 2].map((i) => field("auditor" + i, "Auditor " + (i + 1) + " address",
        textInput("auditor" + i, pub("auditor" + (i + 1)) || ""))).join("")}
    </div>
    ${signerChip(signer)}
    <div class="btn-row">${actionButton("createProgram", "Create program", "primary",
      signer.ok ? "" : signer.reason)}</div>
    <p class="muted small">Validation: tiers strictly increase, bond and windows positive,
    3 distinct auditors, none equal to the owner.</p>
  </section>`;
}
function screenPrograms() {
  const query = bindVal("programQuery", "");
  const filtered = sortPrograms(filterPrograms(chain.programs, { query }), "id", "desc");
  const p = selectedProgram();
  const ownerSigner = p ? resolveSigner(p.owner, "program owner") : null;
  const itsCases = p ? sortCases(chain.cases.filter((c) => num(c.program_id) === num(p.id)), "id", "desc") : [];
  const casePage = paginate(itsCases, U.programCasesPage, 10);
  return `${setupPanel()}
  <div class="grid grid-main">
    <section class="panel">
      <div class="panel-head"><h2>Programs</h2>${tag(completenessLabel(chain.loadedPrograms, chain.programCount), "dim")}</div>
      ${field("programQuery", "Search id, owner, auditor", textInput("programQuery", "", `placeholder="Search programs"`))}
      <div class="case-list" role="listbox" aria-label="Program list">
        ${filtered.map((x) => {
          const g = ghostScore(x, chain.cases);
          return `<button class="case-item ${p && num(x.id) === num(p.id) ? "active" : ""}"
            data-action="selectProgram:${x.id}" role="option" aria-selected="${p && num(x.id) === num(p.id)}">
            <b>Program #${x.id}${L.labels[String(x.id)] ? " " + esc(L.labels[String(x.id)]) + " (local)" : ""}${x.paused ? " PAUSED" : ""}</b>
            <span>pool ${xlm(x.pool)} XLM · reserved ${xlm(x.reserved)} · cases ${x.cases_total} · ghost ${g.score == null ? "insufficient data" : g.score}</span>
          </button>`;
        }).join("") || `<p class="muted">No programs match. ${esc(scanProgressText())}</p>`}
      </div>
    </section>
    ${p ? `<section class="panel">
      <div class="panel-head"><h2>Program #${p.id}${L.labels[String(p.id)] ? " " + esc(L.labels[String(p.id)]) : ""}</h2>
      ${tag(p.paused ? "PAUSED" : "ACTIVE", p.paused ? "rust" : "")}</div>
      <dl class="kv">
        <dt>owner</dt><dd>${addrCell(p.owner)}${roleOfAddress(p.owner) ? " (" + esc(roleOfAddress(p.owner)) + ")" : ""}</dd>
        <dt>pool free</dt><dd>${xlm(p.pool)} XLM</dd>
        <dt>reserved</dt><dd>${xlm(p.reserved)} XLM</dd>
        <dt>tiers XLM</dt><dd>${p.tiers.map(xlm).join(" / ")}</dd>
        <dt>bond</dt><dd>${xlm(p.bond_amount)} XLM</dd>
        <dt>windows ack/triage/decide/disclose</dt><dd>${p.ack_window}s / ${p.triage_window}s / ${p.decide_window}s / ${p.disclose_window}s</dd>
        <dt>auditors</dt><dd>${(p.auditors || []).map((a) => esc(short(a))).join(", ")}</dd>
        <dt>cases total</dt><dd>${p.cases_total}</dd>
        <dt>created</dt><dd>${esc(fmtTime(p.created_at))}</dd>
      </dl>
      <h3 class="sub">Ghost score</h3>
      ${ghostPanel(p)}
      <div class="form-grid">
        ${field("localLabel", "Local label (not on chain)", textInput("localLabel", L.labels[String(p.id)] || ""))}
      </div>
      <div class="btn-row"><button class="btn small" data-action="saveLabel:${p.id}">Save local label</button></div>
    </section>` : `<section class="panel"><h2>No program selected</h2>
      <p class="muted">Pick a program, or create one below.</p></section>`}
  </div>
  ${p ? `<section class="panel">
    <div class="panel-head"><h2>Manage program #${p.id}</h2>${tag("OWNER ACTIONS", "dim")}</div>
    <p class="muted small">Only the owner signer can withdraw, pause or rotate auditors.
    Anyone can fund. Auditor rotation never changes open cases: their set is frozen at commit.</p>
    <div class="form-grid">
      ${field("fundAmount", "Fund amount XLM", textInput("fundAmount", "50", `inputmode="decimal"`))}
      ${field("withdrawAmount", "Withdraw unreserved XLM (max " + xlm(p.pool) + ")",
        textInput("withdrawAmount", "", `inputmode="decimal"`))}
      ${[0, 1, 2].map((i) => field("newAuditor" + i, "New auditor " + (i + 1),
        textInput("newAuditor" + i, (p.auditors || [])[i] || ""))).join("")}
    </div>
    <div class="action-grid">
      ${actionCard({ key: "program:fund", title: "Fund pool", signer: anyoneSigner(roleOfAddress(p.owner) || "program", "funder") })}
      ${actionCard({ key: "program:withdraw", title: "Withdraw unreserved", signer: ownerSigner,
        desc: "Reserved funds are untouchable." })}
      ${p.paused
        ? actionCard({ key: "program:resume", title: "Resume program", signer: ownerSigner, cls: "teal" })
        : actionCard({ key: "program:pause", title: "Pause program", signer: ownerSigner, cls: "danger",
            desc: "Blocks new cases only. Open cases continue." })}
      ${actionCard({ key: "program:auditors", title: "Update auditors", signer: ownerSigner,
        desc: "Distinct, not the owner. Open cases keep frozen auditors." })}
    </div>
  </section>
  ${programKeyPanel(p.id)}
  <section class="panel">
    <div class="panel-head"><h2>Program history</h2>${tag(itsCases.length + " CASES LOADED", "dim")}</div>
    ${caseTable(casePage.pageItems)}
    ${pagerHtml("programCases", casePage)}
  </section>` : ""}
  ${createProgramPanel()}
  ${walletTable()}${logPanel()}${txPanel()}`;
}
function caseTable(cases) {
  if (!cases.length) return `<p class="muted">No cases in this view.</p>`;
  return `<div class="table-wrap"><table><thead><tr>
    <th>Case</th><th>Program</th><th>Severity</th><th class="num">XLM</th><th>Status</th>
    <th>Researcher</th><th class="num">Paid</th><th>Bond</th></tr></thead><tbody>
  ${cases.map((c) => `<tr class="clickable" data-action="selectCase:${c.id}" tabindex="0" aria-label="Open case ${c.id}">
    <td data-label="Case">#${c.id}</td><td data-label="Program">#${c.program_id}</td>
    <td data-label="Severity">${esc(SEV[num(c.severity)])}</td>
    <td data-label="XLM" class="num">${xlm(c.amount)}</td>
    <td data-label="Status">${esc(STATUS[num(c.status)])}</td>
    <td data-label="Researcher" class="mono">${esc(short(c.researcher))}</td>
    <td data-label="Paid" class="num">${xlm(c.paid_total)}</td>
    <td data-label="Bond">${esc(BOND_STATES[num(c.bond_state)])}</td></tr>`).join("")}
  </tbody></table></div>`;
}
function pagerHtml(kind, page) {
  return `<div class="pager">
    <button class="btn small" data-action="page:${kind}:${page.page - 1}" ${page.hasPrev ? "" : "disabled"}>Previous</button>
    <span>Page ${page.page} of ${page.pages} · ${page.total} total · 10 per page</span>
    <button class="btn small" data-action="page:${kind}:${page.page + 1}" ${page.hasNext ? "" : "disabled"}>Next</button>
  </div>`;
}

/* ---------- Explorer screen ---------- */
function screenExplorer() {
  const query = bindVal("explorerQuery", "");
  const status = bindVal("explorerStatus", "");
  const severity = bindVal("explorerSeverity", "");
  const programId = bindVal("explorerProgram", "");
  const sort = bindVal("explorerSort", "id:desc");
  const [sortKey, sortDir] = sort.split(":");
  const filtered = sortCases(filterCases(chain.cases, {
    query, status: status === "" ? undefined : num(status),
    severity: severity === "" ? undefined : num(severity),
    programId: programId === "" ? undefined : num(programId),
  }), sortKey, sortDir);
  const page = paginate(filtered, U.explorerPage, 10);
  return `<section class="panel">
    <div class="panel-head"><h2>Completeness</h2>${tag(chain.scanning ? "SCANNING" : "FULL SCAN", chain.scanning ? "amber" : "")}</div>
    <p class="progress" data-scan-progress>${esc(scanProgressText())}</p>
    <p class="muted">Public on chain: programs, cases, commitments, deadlines, payouts, ghost metrics.
    Confidential off chain: report text, encrypted to the program. Scores below use every loaded case,
    never a recent window.</p>
    ${chain.stale ? `<p class="note rust"><strong>Stale data.</strong> Last good fetch ${esc(new Date(chain.fetchedAt).toLocaleTimeString("en-GB"))}. ${esc(chain.error)}</p>` : ""}
    <div class="btn-row">${actionButton("refresh", "Refresh chain now")}</div>
  </section>
  <section class="panel">
    <div class="panel-head"><h2>Ghost scores</h2>${tag("FORMULA PUBLISHED", "dim")}</div>
    <div class="table-wrap"><table><thead><tr>
      <th>Program</th><th>Score</th><th>Sample</th><th>Ack rate</th><th>Escalation</th>
      <th>Median ack</th><th>Median decide</th><th>Missed</th><th>Paid</th></tr></thead><tbody>
    ${chain.programs.map((p) => {
      const g = ghostScore(p, chain.cases);
      const pct = (v) => v == null ? "-" : Math.round(v * 100) + "%";
      const secs = (v) => v == null ? "-" : Math.round(v) + "s";
      return `<tr class="clickable" data-action="selectProgram:${p.id}" tabindex="0" aria-label="Open program ${p.id}">
        <td data-label="Program">#${p.id}${L.labels[String(p.id)] ? " " + esc(L.labels[String(p.id)]) : ""}</td>
        <td data-label="Score">${g.score == null ? "Insufficient data" : g.score + " " + esc(g.label)}</td>
        <td data-label="Sample">${g.sample}</td><td data-label="Ack rate">${pct(g.ackRate)}</td>
        <td data-label="Escalation">${pct(g.escalationRate)}</td>
        <td data-label="Median ack">${secs(g.medianAckSecs)}</td>
        <td data-label="Median decide">${secs(g.medianDecideSecs)}</td>
        <td data-label="Missed">${g.missedDeadlines}</td>
        <td data-label="Paid">${g.paidCases} cases, ${xlm(g.paidAmount)} XLM</td></tr>`;
    }).join("") || `<tr><td data-label="Program">No programs loaded yet.</td></tr>`}
    </tbody></table></div>
    <h3 class="sub">Published formula</h3>
    <pre class="code">${esc(GHOST_FORMULA_TEXT)}</pre>
  </section>
  <section class="panel">
    <div class="panel-head"><h2>Cases</h2>${tag(completenessLabel(chain.loadedCases, chain.caseCount), "dim")}</div>
    <div class="filter-bar">
      ${field("explorerQuery", "Search", textInput("explorerQuery", "", `placeholder="id, address, status"`))}
      ${field("explorerStatus", "Status", selectInput("explorerStatus",
        [["", "All statuses"], ...STATUS.map((s, i) => [String(i), s])], ""))}
      ${field("explorerSeverity", "Severity", selectInput("explorerSeverity",
        [["", "All severities"], ...SEV.map((s, i) => [String(i), s])], ""))}
      ${field("explorerProgram", "Program", selectInput("explorerProgram",
        [["", "All programs"], ...chain.programs.map((p) => [String(p.id), "#" + p.id])], ""))}
      ${field("explorerSort", "Sort", selectInput("explorerSort", [
        ["id:desc", "Newest first"], ["id:asc", "Oldest first"],
        ["amount:desc", "Amount high to low"], ["paid_total:desc", "Paid high to low"],
        ["severity:desc", "Severity high to low"], ["committed_at:desc", "Committed newest"],
      ], "id:desc"))}
    </div>
    ${caseTable(page.pageItems)}
    ${pagerHtml("explorer", page)}
  </section>
  ${txPanel()}`;
}

/* ---------- Passport screen ---------- */
function screenPassport() {
  const addr = (U.passportAddr || pub("researcher") || F.address || "").trim().toUpperCase();
  const stats = addr ? passportStats(chain.cases, addr) : null;
  const mine = addr ? sortCases(filterCases(chain.cases, { researcher: addr }), "id", "desc") : [];
  const page = paginate(mine, U.passportPage, 10);
  const shareUrl = addr ? location.origin + location.pathname + "?passport=" + addr + "#passport" : "";
  const statCard = (label, value, sub = "") => `<section class="panel"><h3>${esc(label)}</h3>
    <p class="score">${esc(value)}</p>${sub ? `<p class="muted">${esc(sub)}</p>` : ""}</section>`;
  return `<section class="panel">
    <div class="panel-head"><h2>Researcher passport</h2>${tag("READ ONLY, NO WALLET NEEDED")}</div>
    <p class="muted">Stats compute over the full loaded case set. ${esc(scanProgressText())}
    Share link opens this view without any wallet.</p>
    <div class="form-grid">
      ${field("passportInput", "Researcher address", textInput("passportInput", addr, `placeholder="G..."`))}
    </div>
    <div class="btn-row">
      ${actionButton("passportGo", "Load passport", "primary")}
      ${pub("researcher") ? `<button class="btn" data-action="passportMine">My demo researcher</button>` : ""}
      ${F.address ? `<button class="btn" data-action="passportFreighter">My Freighter</button>` : ""}
    </div>
    ${addr ? `<dl class="kv"><dt>address</dt><dd>${addrCell(addr)}</dd>
      <dt>shareable link</dt><dd><a href="${esc(shareUrl)}">${esc(shareUrl)}</a></dd></dl>` : ""}
  </section>
  ${stats ? `<div class="grid grid-4">
    ${statCard("Cases filed", stats.filed, stats.open + " open, " + stats.resolved + " resolved")}
    ${statCard("Accepted", stats.accepted, stats.fullyPaid + " fully paid")}
    ${statCard("Paid amount", xlm(stats.paidAmount), "XLM testnet, " + stats.paid + " paid cases")}
    ${statCard("Duplicates / rejected", stats.duplicates + " / " + stats.rejected)}
    ${statCard("Escalated", stats.escalated, "ghost deadlines flipped")}
    ${statCard("Bonds refunded", stats.bondsRefunded, xlm(stats.bondRefundedAmount) + " XLM")}
    ${statCard("Bonds slashed", stats.bondsSlashed, xlm(stats.bondSlashedAmount) + " XLM")}
    ${statCard("Bonds held", stats.bondsHeld, xlm(stats.bondHeldAmount) + " XLM")}
    ${statCard("Patch attestations", stats.attestations)}
    ${statCard("Programs", stats.programsParticipated, stats.programIds.map((i) => "#" + i).join(", "))}
  </div>
  <section class="panel">
    <div class="panel-head"><h2>Cases</h2>${tag(completenessLabel(chain.loadedCases, chain.caseCount), "dim")}</div>
    ${caseTable(page.pageItems)}
    ${pagerHtml("passport", page)}
    <p class="note"><strong>Verified vs local.</strong> Everything above is chain state anyone can recheck.
    Report text, titles and local labels are not passport claims and never appear here as verified.</p>
  </section>` : `<section class="panel"><p class="muted">Enter an address, or set up demo wallets.</p></section>`}
  ${txPanel()}`;
}

/* ---------- Agent MCP screen ---------- */
function screenAgent() {
  const p = selectedProgram() || chain.programs[chain.programs.length - 1];
  const c = selectedCase() || chain.cases[chain.cases.length - 1];
  const example = {
    tool: "prepare_disclosure",
    network: "stellar-testnet",
    escrow: ESC,
    report: {
      title: "Arena drain allows unauthenticated withdrawal",
      programId: p ? num(p.id) : "<program id from discover_programs>",
      severity: "high",
      category: "authorization",
      description: "The vulnerable arena vault withdraw function does not require caller authorization, so any account can drain deposited funds.",
      impact: "Full loss of vault deposits to an unauthenticated caller.",
      reproduction: "1. Victim deposits. 2. Attacker calls withdraw with victim as caller. 3. Funds move to attacker.",
      poc: "Arena drain transaction bound as proofHash.",
      remediation: "Require caller authorization and check share ownership before withdrawal.",
      evidence: L.drain ? [CFG.explorerBase + "/tx/" + L.drain.tx] : ["<drain tx explorer link>"],
      payoutAddress: pub("payout") || "<payout G address>",
      contact: "",
      proofHash: L.drain?.proofHash || "<sha256 of drain tx hash>",
    },
    then: "request_authorization returns a signing payload. A human wallet rebuilds, simulates and signs commit_case.",
    caseCheck: c ? { tool: "check_case", case_id: num(c.id), status: STATUS[num(c.status)] } : null,
  };
  const rows = [
    ["RPC health and network check", "Works now, real RPC reads"],
    ["Discover programs", "Works now, read-only simulation"],
    ["Check one case, deadlines, approvals", "Works now, read-only simulation"],
    ["Transaction status by hash", "Works now, real RPC read"],
    ["Canonical report commitment and commit_case plan", "Works now, local computation, same ghostproof-report-v1 format as this app"],
    ["Signing request for commit_case and escalate", "Payload only. Human wallet rebuilds, simulates, signs"],
    ["Filing or escalating from the agent", "Not possible by design. No keys, no signing, no submission"],
    ["Hosted MCP server", "Not hosted. Local stdio server or CLI from the repo mcp folder"],
    ["Encrypted report storage or delivery", "Not provided. No backend, no on-chain pointer field. Packages stay local or exported"],
    ["Mainnet", "Refused everywhere"],
  ];
  return `<section class="panel">
    <div class="panel-head"><h2>Agent MCP foundation</h2>${tag("HUMAN SIGNS", "amber")}</div>
    <p>Agents read chain state and prepare the exact commitment. A human wallet signs.
    That boundary is deliberate. There is no fake filing button here.</p>
    <div class="table-wrap"><table><thead><tr><th>Capability</th><th>Status</th></tr></thead><tbody>
    ${rows.map(([a, b]) => `<tr><td data-label="Capability">${esc(a)}</td><td data-label="Status">${esc(b)}</td></tr>`).join("")}
    </tbody></table></div>
    <h3 class="sub">Tools</h3>
    <p class="mono">rpc_health · discover_programs · check_case · prepare_disclosure · request_authorization · tx_status</p>
    <p class="muted">Run locally from the repo: <code>python3 mcp/ghostproof_mcp.py serve</code>
    or CLI subcommands. Source: <a href="https://github.com/daud9/ghostproof/tree/main/mcp" target="_blank" rel="noopener">github.com/daud9/ghostproof/mcp</a></p>
  </section>
  <section class="panel">
    <div class="panel-head"><h2>Example payload, real values</h2>${tag("LIVE TESTNET")}</div>
    <pre class="code">${esc(JSON.stringify(example, null, 2))}</pre>
  </section>
  <section class="panel">
    <div class="panel-head"><h2>Contracts</h2>${tag("ON-CHAIN")}</div>
    <dl class="kv">
      <dt>escrow</dt><dd><a href="${contractLink(ESC)}" target="_blank" rel="noopener">${esc(ESC)}</a></dd>
      <dt>vulnerable</dt><dd><a href="${contractLink(VULN)}" target="_blank" rel="noopener">${esc(VULN)}</a></dd>
      <dt>patched</dt><dd><a href="${contractLink(PATCH)}" target="_blank" rel="noopener">${esc(PATCH)}</a></dd>
      <dt>rpc</dt><dd>${esc(CFG.rpcUrl)}</dd>
      <dt>ledger</dt><dd>${esc(chain.ledger || "-")}</dd>
    </dl>
  </section>
  ${txPanel()}`;
}
const RENDER = { arena: screenArena, file: screenFile, room: screenRoom, programs: screenPrograms,
  explorer: screenExplorer, passport: screenPassport, agent: screenAgent, wallet: screenWallet };

/* ---------- shell and rendering ---------- */
function isTyping() {
  const el = document.activeElement;
  return !!modal || (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}
function render() {
  if (!RENDER[screen]) screen = "arena";
  harvestForms();
  const active = document.activeElement;
  const activeBind = active?.dataset?.bind || (active?.dataset?.draft ? "draft:" + active.dataset.draft : null);
  const selStart = active?.selectionStart ?? null;
  const meta = SCREENS.find((s) => s[0] === screen);
  $("#crumb").textContent = "GhostProof / " + meta[2];
  $("#screenTitle").textContent = meta[2];
  $("#screenLede").textContent = meta[3];
  const stamp = $("#modeStamp");
  stamp.textContent = "LIVE TESTNET";
  stamp.className = "stamp" + (chain.ok && !chain.stale ? " onchain" : "");
  $("#topClock").textContent = chain.ledger
    ? "ledger " + chain.ledger + (chain.stale ? " · stale, fetched " +
      new Date(chain.fetchedAt).toLocaleTimeString("en-GB") : " · fetched " +
      new Date(chain.fetchedAt).toLocaleTimeString("en-GB"))
    : "connecting to testnet RPC";
  $("#railChain").innerHTML = chain.ok
    ? `<b>Stellar testnet</b> ledger ${esc(chain.ledger)}<br>clone <b>${xlm(chain.vulnBal)} XLM</b> · patched <b>${xlm(chain.patchBal)} XLM</b><br>${esc(scanProgressText())}`
    : `<span class="warn">Connecting to testnet RPC...</span>`;
  $("#railNav").innerHTML = SCREENS.map(([id, idx, name]) => {
    const [status, cls] = railStatus(id);
    return `<button class="rail-item ${screen === id ? "active" : ""}" data-screen="${id}"
      aria-current="${screen === id ? "page" : "false"}">
      <span class="rail-idx">${idx}</span>
      <span><span class="rail-name">${esc(name)}</span><span class="rail-status">${esc(status)}</span></span>
      <span class="rail-chip ${cls}">${cls === "teal" ? "done" : cls === "amber" ? "ghost" : cls === "rust" ? "at risk" : "live"}</span>
    </button>`;
  }).join("");
  $("#railWallet").innerHTML = `<div class="rail-wallet">
    <span>Demo vault: <span class="mono">${unlocked() ? "unlocked" : vaultExists() ? "locked" : "not set up"}</span></span>
    <span>Freighter: <span class="mono">${F.address ? esc(short(F.address)) + " " + esc(F.network || "") : F.available ? "detected" : "not detected"}</span></span>
    <a class="btn small" href="#wallet">Wallet</a>
  </div>`;
  $("#topWallet").innerHTML = `
    ${F.address && !F.isTestnet ? `<span class="rust-t">Freighter wrong network: ${esc(F.network || "unknown")}. Signing blocked.</span>` : ""}
    ${F.address ? `<span>Freighter ${esc(short(F.address))} · ${esc(F.network || "")}</span>
      <button class="btn small ghost" data-action="freighterDisconnect">Disconnect</button>`
      : `<button class="btn small" data-action="freighterConnect" ${F.checked && !F.available ? "disabled title=\"Freighter not detected\"" : ""}>Connect Freighter</button>`}
    ${unlocked() ? `<button class="btn small amber" data-action="lock">Lock vault</button>`
      : vaultExists() ? `<a class="btn small" href="#wallet">Unlock vault</a>` : ""}`;
  $("#footContracts").textContent = "escrow " + ESC + " · arena " + VULN + " · patched " + PATCH;
  const activeTxs = txStore.active().concat(txStore.pending())
    .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i);
  $("#pendingStrip").innerHTML = activeTxs.length ? `<div class="pending-strip">
    ${activeTxs.map((t) => `<span><b>${esc(t.state.replace("_", " "))}</b> ${esc(t.label)}
      ${t.hash ? txCell(t.hash) : "hash pending"}
      ${t.hash ? `<button class="btn small" data-action="recheck:${esc(t.id)}">Recheck</button>` : ""}</span>`).join("")}
  </div>` : "";
  $("#screen").innerHTML =
    (legacyHasWallets && screen !== "wallet" ? migrationPanel() : "") +
    (notice ? `<p class="note rust" role="alert"><strong>Blocked.</strong> ${esc(notice)}</p>` : "") +
    (!chain.ok ? `<p class="note"><strong>Chain read pending.</strong> ${esc(chain.error || "Loading balances, programs and cases from testnet RPC.")}
      <button class="btn small" data-action="refresh">Retry</button></p>` : "") +
    (chain.stale ? `<p class="note rust"><strong>Stale chain data</strong> from ${esc(new Date(chain.fetchedAt).toLocaleTimeString("en-GB"))}. ${esc(chain.error)}
      <button class="btn small" data-action="refresh">Retry</button></p>` : "") +
    RENDER[screen]();
  if (activeBind) {
    const el = activeBind.startsWith("draft:")
      ? document.querySelector(`[data-draft="${activeBind.slice(6)}"]`)
      : document.querySelector(`[data-bind="${activeBind}"]`);
    if (el && document.activeElement !== el) {
      el.focus();
      if (selStart != null && el.setSelectionRange) {
        try { el.setSelectionRange(selStart, selStart); } catch { /* select element */ }
      }
    }
  }
}
function closeDrawer() {
  $("#rail").classList.remove("open");
  $("#scrim").hidden = true;
  $("#drawerBtn").setAttribute("aria-expanded", "false");
}

/* ---------- events ---------- */
const SIMPLE_ACTIONS = {
  refill: () => act("refill", refillArena),
  drain: () => act("drain", drainArena),
  fundPatched: () => act("fundPatched", fundPatched),
  replay: () => act("replay", patchReplay),
  refresh: () => act("refresh", () => refresh()),
  lock: () => { lockVault(); render(); },
  unlock: () => act("unlock", async () => {
    harvestForms();
    await unlockVault(String(U.bind.unlockPass || ""));
    U.bind.unlockPass = "";
    log("Vault unlocked for this session.", "good");
  }),
  setupWallets: () => act("setupWallets", async () => {
    harvestForms();
    await createDemoWallets(String(U.bind.setupPass || ""), String(U.bind.setupPass2 || ""));
    U.bind.setupPass = ""; U.bind.setupPass2 = "";
    await fundAll();
    location.hash = "programs";
  }),
  migrate: () => act("migrate", async () => {
    harvestForms();
    await migrateLegacy(String(U.bind.migPass || ""), String(U.bind.migPass2 || ""));
    U.bind.migPass = ""; U.bind.migPass2 = "";
  }),
  fundAll: () => act("fundAll", fundAll),
  freighterConnect: () => act("freighterConnect", connectFreighterUi),
  freighterDisconnect: () => { disconnectFreighterUi(); render(); },
  exportVault: () => act("exportVault", async () => exportVault()),
  importVault: () => act("importVault", async () => {
    harvestForms();
    await importVaultText(String(U.bind.importVaultText || ""));
    U.bind.importVaultText = "";
  }),
  createReportKeyVault: () => act("createReportKeyVault", async () => {
    harvestForms();
    await createReportKeyVault(String(U.bind.rkPass || ""), String(U.bind.rkPass2 || ""));
    U.bind.rkPass = ""; U.bind.rkPass2 = "";
  }),
  reviewReport: () => act("reviewReport", reviewReport),
  encryptPackage: () => act("encryptPackage", encryptAndStorePackage),
  fileCase: () => act("fileCase", fileCase),
  fileDuplicate: () => act("fileDuplicate", fileDuplicateDemo),
  dupRefund: () => act("dupRefund", async () => {
    const dup = L.dupCaseId ? await freshCase(L.dupCaseId) : null;
    if (!dup) throw new Error("Duplicate case not loaded.");
    await caseInvoke(dup, "Duplicate bond refund", "claim_bond_refund",
      [scAddr(anyoneSigner("duplicate", "caller").address), scU64(dup.id)],
      anyoneSigner("duplicate", "caller"), { amountText: xlm(dup.bond) + " XLM bond back" });
  }),
  clearSpam: () => { L.spamCaseId = null; save(); render(); },
  clearDraft: () => {
    L.draft = null; U.reviewed = null; save();
    log("Local plaintext draft cleared.", "warn");
    render();
  },
  importPackage: () => act("importPackage", async () => {
    harvestForms();
    await importPackageText(String(U.bind.importPackageText || ""));
    U.bind.importPackageText = "";
  }),
  createProgram: () => act("createProgram", createProgram),
  passportGo: () => {
    harvestForms();
    const addr = String(U.bind.passportInput || "").trim().toUpperCase();
    if (addr && !isValidAddr(addr)) { notice = "Passport address must be a valid Stellar G address."; render(); return; }
    U.passportAddr = addr; U.passportPage = 1;
    history.replaceState(null, "", location.pathname + (addr ? "?passport=" + addr : "") + "#passport");
    render();
  },
  passportMine: () => { U.passportAddr = pub("researcher") || ""; U.bind.passportInput = U.passportAddr; render(); },
  passportFreighter: () => { U.passportAddr = F.address || ""; U.bind.passportInput = U.passportAddr; render(); },
  reset: () => act("reset", async () => {
    const ok = await confirmModal({ title: "Reset browser state?",
      rows: [["deletes", "gp_v2 state, encrypted vault, local tx receipts"],
        ["keeps", "all chain state"], ["warning", "export the vault first if you need these wallets"]],
      confirmLabel: "Reset everything", danger: true });
    if (!ok) throw new Error("Reset cancelled.");
    localStorage.removeItem(LS2);
    localStorage.removeItem(VAULT_KEY);
    txStore.clear();
    location.reload();
  }),
};
document.addEventListener("click", (e) => {
  const screenBtn = e.target.closest("[data-screen]");
  if (screenBtn) { location.hash = screenBtn.dataset.screen; closeDrawer(); return; }
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const action = el.dataset.action;
  if (action === "modal-confirm") { closeModal(true); return; }
  if (action === "modal-cancel" || action === "modal-backdrop") {
    if (action === "modal-backdrop" && e.target !== el) return;
    closeModal(false); return;
  }
  if (SIMPLE_ACTIONS[action]) { SIMPLE_ACTIONS[action](); return; }
  const [kind, a, b] = action.split(":");
  if (kind === "selectCase") {
    L.selectedCaseId = num(a); save();
    if (screen !== "room") location.hash = "room"; else render();
  } else if (kind === "selectProgram") {
    L.selectedProgramId = num(a); save();
    for (const k of ["newAuditor0", "newAuditor1", "newAuditor2", "localLabel", "withdrawAmount"]) delete U.bind[k];
    if (screen !== "programs") location.hash = "programs"; else render();
  } else if (kind === "roomTab") { U.roomTab = a; render(); }
  else if (kind === "page") {
    if (a === "explorer") U.explorerPage = num(b);
    if (a === "passport") U.passportPage = num(b);
    if (a === "programCases") U.programCasesPage = num(b);
    render();
  } else if (kind === "fund") act("fund:" + a, () => fundRole(a));
  else if (kind === "recheck") act("recheck:" + a, () => recheckTx(a));
  else if (kind === "case") act(action, () => caseAction(a, b));
  else if (kind === "spam") act(action, () => spamStep(a));
  else if (kind === "program") act(action, () => programAction(a));
  else if (kind === "genProgramKey") act(action, () => generateProgramReportKey(num(a)));
  else if (kind === "saveProgramKey") act(action, async () => savePastedProgramKey(num(a)));
  else if (kind === "exportProgramKey") {
    const key = L.programKeys[String(a)];
    if (key) download("ghostproof-program-" + a + "-report-public-jwk.json", JSON.stringify(key, null, 2));
  } else if (kind === "exportPackage") act(action, async () => exportPackage(a));
  else if (kind === "decryptPkg") act(action, () => decryptPackageCopy(a, b));
  else if (kind === "saveLabel") {
    harvestForms();
    const label = String(U.bind.localLabel || "").trim();
    if (label) L.labels[String(a)] = label; else delete L.labels[String(a)];
    save(); log("Local label saved. It is not on chain.", "good"); render();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modal) closeModal(false);
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.("tr.clickable")) {
    e.preventDefault();
    e.target.click();
  }
});
let draftSaveTimer = null;
document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset?.bind) {
    U.bind[el.dataset.bind] = el.value;
    if (["roomQuery", "programQuery", "explorerQuery"].includes(el.dataset.bind)) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = setTimeout(render, 350);
    }
  }
  if (el.dataset?.draft) {
    const d = draft();
    d[el.dataset.draft] = el.dataset.draft === "severity" || el.dataset.draft === "programId"
      ? (el.value === "" ? "" : num(el.value)) : el.value;
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(async () => {
      if (el.dataset.draft === "proofTx" && /^[0-9a-fA-F]{64}$/.test(String(d.proofTx).trim())) {
        d.proofHash = await sha256hex(String(d.proofTx).trim().toLowerCase());
        save(); render(); return;
      }
      save();
    }, 300);
  }
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset?.bind) {
    U.bind[el.dataset.bind] = el.value;
    if (["roomStatus", "explorerStatus", "explorerSeverity", "explorerProgram",
      "explorerSort", "fileSignerChoice", "ownerSignerChoice"].includes(el.dataset.bind)) {
      U.explorerPage = 1;
      render();
    }
  }
  if (el.dataset?.draft) {
    const d = draft();
    d[el.dataset.draft] = el.dataset.draft === "severity" || el.dataset.draft === "programId"
      ? (el.value === "" ? "" : num(el.value)) : el.value;
    save();
    if (["programId", "severity"].includes(el.dataset.draft)) render();
  }
});
$("#drawerBtn").addEventListener("click", () => {
  const open = $("#rail").classList.toggle("open");
  $("#scrim").hidden = !open;
  $("#drawerBtn").setAttribute("aria-expanded", String(open));
});
$("#scrim").addEventListener("click", closeDrawer);
window.addEventListener("hashchange", () => {
  screen = (location.hash || "#arena").slice(1).split("?")[0];
  notice = "";
  render();
});

/* ---------- init ---------- */
if (U.passportAddr) screen = "passport";
render();
initFreighter();
refresh().then(() => reconcileOnLoad());
setInterval(() => {
  if (isTyping()) { refresh({ render: false }); }
  else refresh();
}, 20000);
setInterval(updateCountdownNodes, 1000);
