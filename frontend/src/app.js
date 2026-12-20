"use strict";
/* GhostProof Proof Arena frontend.
   Honesty model: DEMO SEED numbers come from config.json demoSeed.
   SIMULATED steps run locally in this browser. ON-CHAIN steps only appear
   when config.json carries a real contract ID or transaction link. */
const CFG = window.GHOSTPROOF_CONFIG;
const SEED = CFG.demoSeed;
const $ = (s, r) => (r || document).querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("en-US");
const short = (s, n) => (s && s.length > (n || 18) ? s.slice(0, 10) + "..." + s.slice(-6) : s || "");

const S = {
  screen: "arena",
  address: "",
  vault: SEED.arena.openingBalance,
  drained: false, patched: false, replayFailed: false, proofHash: null, hashAlgo: "SHA-256",
  log: [],
  caseFiled: false, caseId: null, caseHash: null, severity: "Critical",
  duplicateReceipt: false, acked: false, escalated: false,
  approvals: { seat: false, A1: false, A2: false, A3: false },
  tranche1: false, tranche2: false,
  deadlines: null, clockOffsetMs: 0, filedAtLabel: null,
};
const now = () => Date.now() + S.clockOffsetMs;
const tier = () => SEED.program.tiers.find((t) => t.severity === S.severity) || SEED.program.tiers[0];
const anyDeployed = () => Object.values(CFG.contractIds).some(Boolean);

async function sha256(text) {
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  S.hashAlgo = "FNV-1a fallback (no WebCrypto here)";
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0").repeat(8);
}
function logLine(text, cls) {
  const t = new Date(now()).toISOString().slice(11, 19);
  S.log.push({ t, text, cls: cls || "" });
}
function txCell(key) {
  const v = CFG.txLinks[key];
  const note = (CFG.txNotes || {})[key];
  if (v) return '<a href="' + esc(v) + '" target="_blank" rel="noreferrer">explorer link</a> <span class="tag chain">ON-CHAIN</span>' +
    (note ? '<br><span class="muted" style="font-size:12px">' + esc(note) + "</span>" : "");
  if (note) return '<span class="tag missing">SIMULATION REJECTION</span><br><span class="muted" style="font-size:12px">' + esc(note) + "</span>";
  return '<span class="tag missing">NOT DEPLOYED</span>';
}
function contractCell(key) {
  const v = CFG.contractIds[key];
  return v ? '<a class="mono" href="' + esc(CFG.explorerBase + "/contract/" + v) + '" target="_blank" rel="noreferrer">' + esc(short(v, 26)) + '</a> <span class="tag chain">ON-CHAIN</span>'
           : '<span class="tag missing">NOT DEPLOYED</span>';
}
function mmss(ms) {
  if (ms <= 0) return "00:00";
  const s = Math.ceil(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}
function deadlineState() {
  if (!S.deadlines) return null;
  const n = now();
  return {
    ack: { left: S.deadlines.ack - n, done: S.acked, missed: !S.acked && n > S.deadlines.ack },
    triage: { left: S.deadlines.triage - n, done: S.escalated || S.tranche1, missed: !S.escalated && n > S.deadlines.triage },
    decision: { left: S.deadlines.decision - n, done: S.tranche1, missed: !S.tranche1 && n > S.deadlines.decision },
  };
}
const escalateUnlocked = () => {
  const d = deadlineState();
  return S.caseFiled && !S.escalated && d && (d.ack.missed || d.triage.missed || d.decision.missed);
};
const auditorCount = () => ["A1", "A2", "A3"].filter((a) => S.approvals[a]).length;
const quorumMet = () => S.approvals.seat && auditorCount() >= 2;
const ghostScore = () => SEED.program.ghostScore - (S.escalated ? 15 : 0);

/* ---------------- rail ---------------- */
const SCREENS = [
  ["arena", "Arena", "Drain the clone vault"],
  ["file", "File Case", "Seal the report hash"],
  ["room", "Case Room", "Deadlines and tranches"],
  ["programs", "Programs", "Pool, tiers, auditors"],
  ["explorer", "Explorer", "Ghosting scores"],
  ["passport", "Passport", "Researcher record"],
  ["agent", "Agent MCP", "File by tool call"],
];
function railStatus(id) {
  const d = deadlineState();
  switch (id) {
    case "arena":
      if (S.replayFailed) return ["patch holds", "teal", "VERIFIED"];
      if (S.drained) return ["drained, sealed", "rust", "DRAINED"];
      return ["clone funded", "amber", fmt(S.vault) + " XLM"];
    case "file":
      if (S.caseFiled) return ["case " + S.caseId, "teal", "SEALED"];
      if (S.proofHash) return ["proof ready", "amber", "READY"];
      return ["needs proof", "dim", "STEP 2"];
    case "room":
      if (S.tranche2) return ["paid, closed", "teal", "CLOSED"];
      if (escalateUnlocked()) return ["escalate open", "rust", "ESCALATE"];
      if (S.caseFiled && d) {
        const next = !S.acked ? d.ack : d.decision;
        return ["deadline running", "amber", mmss(next.left)];
      }
      return ["no open case", "dim", "STEP 3"];
    case "programs": return ["pool + policy", "dim", "GHOST " + ghostScore()];
    case "explorer": return ["scores by event", S.escalated ? "rust" : "dim", "3 PROGRAMS"];
    case "passport": return ["cases + bonds", "dim", SEED.passport.closedCases + (S.tranche2 ? 1 : 0) + " CLOSED"];
    case "agent": return ["schema + CLI", "dim", "TOOL"];
  }
  return ["", "dim", ""];
}
function renderRail() {
  $("#railChain").innerHTML =
    "<b>" + esc(CFG.network) + "</b><br>" +
    (anyDeployed()
      ? '<span class="ok">contracts configured in config.json</span> <span class="tag chain">ON-CHAIN</span>'
      : '<span class="warn">contracts not deployed yet</span><br>walkthrough runs on DEMO SEED');
  $("#railNav").innerHTML = SCREENS.map(([id, name], i) => {
    const [status, tone, chip] = railStatus(id);
    const dotCls = tone === "teal" ? "dot-teal" : tone === "rust" ? "dot-rust pulse" : tone === "amber" ? "dot-amber pulse" : "dot-dim";
    const chipCls = tone === "amber" || tone === "rust" ? "amber" : tone === "teal" ? "teal" : "";
    return '<button type="button" class="rail-item' + (S.screen === id ? " active" : "") + '" data-screen="' + id + '">' +
      '<span class="rail-idx">GP-0' + (i + 1) + '</span>' +
      '<span><span class="rail-name"><i class="dot ' + dotCls + '"></i>' + name + '</span>' +
      '<span class="rail-status">' + esc(status) + '</span></span>' +
      '<span class="rail-chip ' + chipCls + '">' + esc(chip) + '</span></button>';
  }).join("");
  document.querySelectorAll("[data-screen]").forEach((b) =>
    b.addEventListener("click", () => go(b.dataset.screen)));
  const stamp = $("#modeStamp");
  stamp.textContent = anyDeployed() ? "TESTNET LINKED" : "DEMO SEED";
  stamp.className = "stamp" + (anyDeployed() ? " onchain" : "");
  $("#footContracts").textContent =
    "escrow/case: " + (CFG.contractIds.escrowCase || "not deployed") +
    " · arena vault: " + (CFG.contractIds.arenaVaultVulnerable || "not deployed") +
    " · patched vault: " + (CFG.contractIds.arenaVaultPatched || "not deployed");
}

/* ---------------- screens ---------------- */
const LEDES = {
  arena: "A clone vault built to be drained. Run the exploit here, seal the proof hash, then file it. The patch replay at the end is what releases the second tranche.",
  file: "The report stays sealed. Only its hash, your payout commitment, and the bond go on record. Priority belongs to the earliest commitment.",
  room: "Acknowledgement, triage, and decision deadlines run in the open. Miss one and anyone can escalate. The program seat flips to the researcher.",
  programs: "What a program locks up before it can receive cases: pool, severity tiers, deadline policy, and the auditor set frozen per case.",
  explorer: "Ghosting scores derived from case events only. Missed deadlines and median response times, per program, with proof links.",
  passport: "The researcher record that travels: closed cases, patch attestations, duplicate receipts, and bond history.",
  agent: "Agents file the same way humans do: proof hash, bond, duplicate check. One MCP tool, one CLI command.",
};

function stepsBar() {
  const steps = [
    ["1 · Drain", S.drained], ["2 · Seal and file", S.caseFiled],
    ["3 · Ghost deadline", S.escalated], ["4 · Quorum pays", S.tranche1],
    ["5 · Patch replay", S.tranche2],
  ];
  const current = steps.findIndex((s) => !s[1]);
  return '<div class="steps" style="margin-bottom:18px">' + steps.map(([label, done], i) =>
    '<div class="' + (done ? "done" : i === current ? "on" : "") + '"><b>STEP ' + (i + 1) + '</b>' + label + "</div>").join("") + "</div>";
}

function screenArena() {
  const pct = Math.round((S.vault / SEED.arena.openingBalance) * 100);
  const log = S.log.length
    ? S.log.map((l) => '<span class="t">' + l.t + '</span> <span class="' + l.cls + '">' + esc(l.text) + "</span>").join("\n")
    : '<span class="t">--:--:--</span> arena idle. Clone vault funded, withdraw path unpatched.';
  return stepsBar() +
  '<div class="grid grid-main"><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>' + esc(SEED.arena.vaultName) + '</h2>' +
      '<span><span class="tag seed">DEMO SEED</span> ' + (anyDeployed() ? '<span class="tag chain">ON-CHAIN LINKED</span>' : "") + "</span></div>" +
      '<p class="muted" style="margin:0">Bug class: <strong>' + esc(SEED.arena.bugClass) + '</strong>. ' + esc(SEED.arena.cloneOf) + '.</p>' +
      '<p class="big-num">' + fmt(S.vault) + ' <small>' + esc(SEED.arena.asset) + '</small></p>' +
      '<div class="bar ' + (S.vault === 0 ? "rust" : "") + '"><i style="width:' + pct + '%"></i></div>' +
      '<dl class="kv" style="margin-top:16px">' +
        "<dt>before</dt><dd>" + fmt(SEED.arena.openingBalance) + " XLM · " + fmt(SEED.arena.sharesOutstanding) + " shares</dd>" +
        "<dt>after</dt><dd>" + (S.drained ? "0 XLM · shares still on the books" : "not attacked yet") + "</dd>" +
        "<dt>share price</dt><dd>" + esc(SEED.arena.sharePrice) + " XLM</dd>" +
        "<dt>patch</dt><dd>" + (S.patched ? '<span class="teal-t">applied: caller.require_auth() in withdraw</span>' : '<span class="rust-t">not applied</span>') + "</dd>" +
        "<dt>vulnerable vault</dt><dd>" + contractCell("arenaVaultVulnerable") + "</dd>" +
        "<dt>patched vault</dt><dd>" + contractCell("arenaVaultPatched") + "</dd>" +
      "</dl>" +
      '<div class="btn-row">' +
        '<button class="btn danger" id="drainBtn" ' + (S.drained && !S.patched ? "disabled" : "") + ">" +
          (S.patched ? "Replay attack on patched vault" : "Drain the clone") + "</button>" +
        '<label class="switch"><input type="checkbox" id="patchToggle" ' + (S.patched ? "checked" : "") + '><span class="track"></span>' +
          "<span>Patch toggle<br><span class=\"muted\" style=\"font-size:12px\">require caller authorization</span></span></label>" +
        (S.proofHash ? '<button class="btn primary" id="toFile">File this proof</button>' : "") +
      "</div>" +
      '<p class="muted" style="font-size:12.5px;margin:12px 0 0"><span class="tag sim">SIMULATED</span> Drain walkthrough runs in this browser. The seeded testnet drain is linked here: ' + txCell("drain") + "</p>" +
    "</div>" +
    '<div class="panel"><div class="panel-head"><h3>Attack log</h3><span class="tag sim">SIMULATED</span></div>' +
      '<div class="log" id="attackLog">' + log + "</div></div>" +
  "</div>" +
  '<div class="grid" style="align-content:start">' +
    '<div class="receipt"><h3>PROOF RECEIPT</h3>' +
      '<div class="row"><span>vault</span><span>' + esc(SEED.arena.vaultName) + "</span></div>" +
      '<div class="row"><span>balance before</span><span>' + fmt(SEED.arena.openingBalance) + " XLM</span></div>" +
      '<div class="row"><span>balance after</span><span>' + fmt(S.vault) + " XLM</span></div>" +
      '<div class="row"><span>proof hash (' + esc(S.hashAlgo) + ')</span><span>' + (S.proofHash ? esc(short(S.proofHash, 30)) : "not sealed yet") + "</span></div>" +
      '<div class="row"><span>replay on patch</span><span>' + (S.replayFailed ? '<span class="teal-t">FAILED, as it should</span>' : "not run") + "</span></div>" +
      '<div class="row"><span>failed replay</span><span>' + txCell("failedReplay") + "</span></div>" +
      '<div class="row"><span>patch attestation tx</span><span>' + txCell("patchAttestation") + "</span></div>" +
    "</div>" +
    '<div class="note"><p><strong>Why a clone.</strong> The exploit is proven against a disposable copy, never against live funds. The proof hash binds this drain to the case you file next.</p></div>' +
    '<div class="panel"><div class="panel-head"><h3>What judges can check</h3></div>' +
      '<table><tr><th>Claim</th><th>Evidence</th></tr>' +
      "<tr><td>Vault deployed and funded</td><td>" + txCell("arenaDeployAndFund") + "</td></tr>" +
      "<tr><td>Drain empties the clone</td><td>" + txCell("drain") + "</td></tr>" +
      "<tr><td>Patch deployed</td><td>" + txCell("patchDeploy") + "</td></tr>" +
      "<tr><td>Same attack fails after patch</td><td>" + txCell("failedReplay") + "</td></tr>" +
      "<tr><td>Patch replay attestation bound to case</td><td>" + txCell("patchAttestation") + "</td></tr></table></div>" +
  "</div></div>";
}

function screenFile() {
  const t = tier();
  const reportDefault = "Missing authorization in Arena Vault Clone 04: withdraw() trusts the caller argument with no require_auth, so anyone can pass a victim as caller and drain their shares. Proof hash from arena run attached.";
  return stepsBar() +
  '<div class="grid grid-main"><div class="panel">' +
    '<div class="panel-head"><h2>Seal a case</h2><span class="tag sim">SIMULATED FILING</span></div>' +
    '<div class="field"><label for="reportText">Report text (stays sealed, only the hash is committed)</label>' +
      '<textarea id="reportText">' + esc(reportDefault) + "</textarea>" +
      '<p class="hint">Hash is computed in your browser with ' + esc(S.hashAlgo) + '. The text never leaves this page in the demo.</p></div>' +
    '<div class="grid grid-2">' +
      '<div class="field"><label for="sevSel">Severity tier</label><select id="sevSel">' +
        SEED.program.tiers.map((x) => '<option ' + (x.severity === S.severity ? "selected" : "") + ">" + x.severity + "</option>").join("") +
        '</select><p class="hint">Tier sets the reserved payout and your bond.</p></div>' +
      '<div class="field"><label for="payAddr">Payout address commitment</label>' +
        '<input id="payAddr" type="text" spellcheck="false" placeholder="G... (56 characters)" value="' + esc(S.address) + '">' +
        '<p class="hint">Payout can only go to this address. Set it in the case rail or paste here.</p>' +
        '<p class="err" id="payErr" role="alert"></p></div>' +
    "</div>" +
    '<div class="field"><label>Arena proof hash</label>' +
      '<p class="mono" style="margin:0">' + (S.proofHash ? esc(S.proofHash) : '<span class="rust-t">none yet. Drain the clone in the Arena first.</span>') + "</p></div>" +
    '<div class="btn-row"><button class="btn primary" id="commitBtn" ' + (S.caseFiled ? "disabled" : "") + ">" +
      (S.caseFiled ? "Case " + S.caseId + " committed" : "Commit hash, post bond, reserve payout") + "</button>" +
      (S.caseFiled ? '<button class="btn" id="dupBtn">Simulate a second filer, same bug</button>' : "") +
      (S.caseFiled ? '<button class="btn amber" id="toRoom">Open Case Room</button>' : "") + "</div>" +
  "</div>" +
  '<div class="grid" style="align-content:start">' +
    '<div class="receipt"><h3>COMMITMENT RECEIPT</h3>' +
      '<div class="row"><span>program</span><span>' + esc(SEED.program.name) + "</span></div>" +
      '<div class="row"><span>severity</span><span>' + esc(S.severity) + "</span></div>" +
      '<div class="row"><span>reserved payout</span><span>' + fmt(t.payout) + " " + esc(SEED.program.asset) + "</span></div>" +
      '<div class="row"><span>your bond</span><span>' + fmt(t.bond) + " " + esc(SEED.program.asset) + "</span></div>" +
      '<div class="row"><span>case hash</span><span>' + (S.caseHash ? esc(short(S.caseHash, 30)) : "not committed") + "</span></div>" +
      '<div class="row"><span>payout commitment</span><span>' + (S.address ? esc(short(S.address, 26)) : "not set") + "</span></div>" +
      '<div class="row"><span>commitment tx</span><span>' + txCell("caseCommitment") + "</span></div>" +
      '<div class="row"><span>values</span><span>DEMO SEED</span></div>' +
    "</div>" +
    (S.duplicateReceipt
      ? '<div class="receipt"><h3>DUPLICATE RECEIPT, SECOND FILER</h3>' +
        '<div class="row"><span>same case hash</span><span>' + esc(short(S.caseHash, 30)) + "</span></div>" +
        '<div class="row"><span>priority</span><span>earlier commitment wins</span></div>' +
        '<div class="row"><span>second filer bond</span><span>refunded, receipt issued</span></div>' +
        '<div class="row"><span>duplicate tx</span><span>' + txCell("duplicateReceipt") + "</span></div></div>"
      : '<div class="note"><p><strong>Duplicate rule.</strong> Priority is commitment ledger time, not who shouts first in a ticket. A later filer with the same hash gets a receipt and their bond back.</p></div>') +
    '<div class="note teal"><p><strong>Bond rule.</strong> Slashed only on auditor-confirmed spam. A duplicate or a good faith miss refunds it.</p></div>' +
  "</div></div>";
}

function deadlineCard(kind, title, policyHours, state, doneText) {
  const cls = state.done ? "done" : state.missed ? "missed" : "live";
  const face = state.done ? '<span class="teal-t">met</span>'
    : state.missed ? '<span class="countdown expired">EXPIRED</span>'
    : '<span class="countdown" data-count="' + kind + '">' + mmss(state.left) + "</span>";
  return '<div class="deadline ' + cls + '"><h3>' + title + "</h3>" + face +
    "<p>Policy: " + policyHours + "h. Demo clock runs faster so expiry is watchable. " + doneText + "</p></div>";
}
function screenRoom() {
  if (!S.caseFiled) {
    return stepsBar() + '<div class="panel" style="max-width:720px"><div class="panel-head"><h2>No open case</h2></div>' +
      "<p>Drain the clone, seal the report, and the countdowns start here. Acknowledgement in " +
      SEED.program.deadlinePolicyHours.acknowledge + "h, triage in " + SEED.program.deadlinePolicyHours.triage +
      "h, decision in " + SEED.program.deadlinePolicyHours.decision + "h, per the program policy.</p>" +
      '<div class="btn-row"><button class="btn primary" data-go="arena">Start in the Arena</button>' +
      '<button class="btn" data-go="file">File a case</button></div></div>';
  }
  const d = deadlineState();
  const t = tier();
  const t1 = Math.round(t.payout * 0.6), t2 = t.payout - t1;
  const tl = [
    ["done", "Case committed", "Hash sealed, bond posted, " + fmt(t.payout) + " " + SEED.program.asset + " reserved. Reserved funds cannot be withdrawn by the program.", S.filedAtLabel],
    [S.acked ? "done" : d.ack.missed ? "missed" : "live", "Acknowledgement", S.acked ? "Program acknowledged, then went quiet." : "Waiting on the program.", "policy " + SEED.program.deadlinePolicyHours.acknowledge + "h"],
    [S.escalated ? "missed" : "live", "Decision deadline", S.escalated ? "Missed. Silence is now a contract event, not a support ticket." : "Program must decide before this expires.", "policy " + SEED.program.deadlinePolicyHours.decision + "h"],
    [S.escalated ? "done" : "", "Escalation", S.escalated ? "Escalated by a third party. Program signer seat flipped to the researcher." : "Anyone can escalate after a missed deadline.", ""],
    [S.tranche1 ? "done" : quorumMet() ? "live" : "", "Quorum and tranche 1", "Researcher seat plus 2 of 3 auditors. Pays " + fmt(t1) + " " + SEED.program.asset + " to the committed address.", ""],
    [S.tranche2 ? "done" : "", "Patch replay and tranche 2", "Same attack replayed against the patched vault must fail. Pays the remaining " + fmt(t2) + " " + SEED.program.asset + ".", ""],
  ];
  const approvalRow = (key, label) =>
    "<tr><td>" + label + '</td><td class="num">' + (S.approvals[key]
      ? '<span class="teal-t">approved</span>'
      : '<button class="btn small" data-approve="' + key + '" ' + (S.escalated ? "" : "disabled") + ">Approve</button>") + "</td></tr>";
  return stepsBar() +
  '<div class="grid grid-3" style="margin-bottom:18px">' +
    deadlineCard("ack", "ACKNOWLEDGE", SEED.program.deadlinePolicyHours.acknowledge, d.ack, S.acked ? "Met." : "") +
    deadlineCard("triage", "TRIAGE", SEED.program.deadlinePolicyHours.triage, d.triage, "") +
    deadlineCard("decision", "DECISION", SEED.program.deadlinePolicyHours.decision, d.decision, S.tranche1 ? "Paid after escalation." : "") +
  "</div>" +
  '<div class="grid grid-main"><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>Case ' + S.caseId + " timeline</h2>" +
      '<span class="tag ' + (S.tranche2 ? "chain" : "sim") + '">' + (S.tranche2 ? "CLOSED" : "SIMULATED CLOCK") + "</span></div>" +
      '<ul class="timeline">' + tl.map(([cls, title, body, when]) =>
        '<li class="' + cls + '"><span class="node"></span><span><b>' + title + "</b><p>" + body + "</p></span><time>" + esc(when || "") + "</time></li>").join("") + "</ul>" +
      '<div class="btn-row">' +
        (!S.acked && !S.escalated ? '<button class="btn" id="ackBtn">Program acknowledges</button>' : "") +
        (!S.escalated ? '<button class="btn" id="ffBtn">Fast-forward demo clock past decision</button>' : "") +
        '<button class="btn amber" id="escalateBtn" ' + (escalateUnlocked() ? "" : "disabled") + ">Escalate (anyone)</button>" +
      "</div>" +
      '<p class="muted" style="font-size:12.5px;margin:10px 0 0">Escalate stays locked until a deadline is missed. Escalation tx: ' + txCell("escalation") + "</p></div>" +
    '<div class="panel"><div class="panel-head"><h3>Auditor approvals</h3><span class="tag sim">SIMULATED</span></div>' +
      "<p class=\"muted\" style=\"margin-top:0\">Auditor set is frozen at filing and cannot change per case. Quorum: " + esc(SEED.program.quorum) + ". Invalid quorum proof: " + txCell("invalidQuorumFailure") + "</p>" +
      "<table><tr><th>Seat</th><th class=\"num\">Decision</th></tr>" +
      approvalRow("seat", S.escalated ? "Researcher (flipped program seat)" : "Program seat (flips on escalation)") +
      SEED.program.auditors.map((a) => approvalRow(a.seat, a.name + " · " + a.seat)).join("") + "</table>" +
      '<div class="btn-row"><button class="btn teal" id="pay1Btn" ' + (quorumMet() && !S.tranche1 ? "" : "disabled") + ">Pay tranche 1, " + fmt(t1) + " " + esc(SEED.program.asset) + "</button>" +
      '<span class="muted" style="font-size:12.5px">' + auditorCount() + " of 3 auditors, seat " + (S.approvals.seat ? "approved" : "pending") + "</span></div></div>" +
  "</div>" +
  '<div class="grid" style="align-content:start">' +
    '<div class="receipt"><h3>PAYOUT RECEIPT</h3>' +
      '<div class="row"><span>case</span><span>' + S.caseId + " · " + esc(S.severity) + "</span></div>" +
      '<div class="row"><span>case hash</span><span>' + esc(short(S.caseHash, 30)) + "</span></div>" +
      '<div class="row"><span>pays only to</span><span>' + esc(short(S.address, 26) || "not set") + "</span></div>" +
      '<div class="row"><span>tranche 1 (60%)</span><span>' + (S.tranche1 ? fmt(t1) + " paid" : fmt(t1) + " reserved") + "</span></div>" +
      '<div class="row"><span>tranche 1 tx</span><span>' + txCell("tranche1Payout") + "</span></div>" +
      '<div class="row"><span>tranche 2 (40%)</span><span>' + (S.tranche2 ? fmt(t2) + " paid" : fmt(t2) + " held for patch replay") + "</span></div>" +
      '<div class="row"><span>tranche 2 tx</span><span>' + txCell("tranche2Payout") + "</span></div>" +
      '<div class="row"><span>bond</span><span>' + (S.tranche2 ? fmt(t.bond) + " returned" : fmt(t.bond) + " held") + "</span></div>" +
      '<div class="row"><span>values</span><span>DEMO SEED</span></div></div>' +
    '<div class="panel"><div class="panel-head"><h3>Patch attestation</h3></div>' +
      "<p class=\"muted\" style=\"margin-top:0\">Tranche 2 needs the same attack to fail against the patched vault, or the disclosure timer to expire.</p>" +
      '<dl class="kv"><dt>patch applied</dt><dd>' + (S.patched ? '<span class="teal-t">yes</span>' : "no") + "</dd>" +
      "<dt>replay result</dt><dd>" + (S.replayFailed ? '<span class="teal-t">attack failed</span>' : "not run") + "</dd></dl>" +
      '<div class="btn-row"><button class="btn" id="attestBtn" ' + (S.tranche1 && !S.tranche2 ? "" : "disabled") + ">Apply patch, replay attack, attest</button></div></div>" +
    (S.tranche2 ? '<div class="note teal"><p><strong>Case closed.</strong> Ghost score updated in the Explorer. This case now sits on the researcher Passport.</p></div>' : "") +
  "</div></div>";
}

function screenPrograms() {
  const p = SEED.program;
  return '<div class="grid grid-main"><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>' + esc(p.name) + '</h2><span class="tag seed">DEMO SEED</span></div>' +
      '<p class="big-num">' + fmt(p.pool) + ' <small>' + esc(p.asset) + " in pool</small></p>" +
      '<dl class="kv"><dt>pool funding tx</dt><dd>' + txCell("programPoolFunding") + "</dd>" +
      "<dt>escrow contract</dt><dd>" + contractCell("escrowCase") + "</dd>" +
      "<dt>reserved funds</dt><dd>locked per case, program cannot withdraw</dd>" +
      "<dt>quorum</dt><dd>" + esc(p.quorum) + "</dd></dl></div>" +
    '<div class="panel"><div class="panel-head"><h3>Severity tiers</h3></div>' +
      "<table><tr><th>Severity</th><th class=\"num\">Reserved payout</th><th class=\"num\">Researcher bond</th><th class=\"num\">Tranche 1 / 2</th></tr>" +
      p.tiers.map((x) => "<tr><td><strong>" + x.severity + '</strong></td><td class="num">' + fmt(x.payout) + '</td><td class="num">' + fmt(x.bond) +
        '</td><td class="num">' + fmt(Math.round(x.payout * 0.6)) + " / " + fmt(x.payout - Math.round(x.payout * 0.6)) + "</td></tr>").join("") +
      "</table><p class=\"muted\" style=\"font-size:12.5px\">Amounts in " + esc(p.asset) + ", DEMO SEED. Bond slashed only on auditor-confirmed spam: " + txCell("spamBondSlash") + "</p></div>" +
  "</div><div class=\"grid\" style=\"align-content:start\">" +
    '<div class="panel"><div class="panel-head"><h3>Deadline policy</h3></div>' +
      "<table><tr><th>Step</th><th class=\"num\">Policy</th><th>On miss</th></tr>" +
      "<tr><td>Acknowledge</td><td class=\"num\">" + p.deadlinePolicyHours.acknowledge + "h</td><td>escalation unlocks</td></tr>" +
      "<tr><td>Triage</td><td class=\"num\">" + p.deadlinePolicyHours.triage + "h</td><td>escalation unlocks</td></tr>" +
      "<tr><td>Decision</td><td class=\"num\">" + p.deadlinePolicyHours.decision + "h</td><td>seat flips on escalation</td></tr></table></div>" +
    '<div class="panel"><div class="panel-head"><h3>Auditor snapshot</h3><span class="tag sim">FROZEN PER CASE</span></div>' +
      "<table><tr><th>Seat</th><th>Address</th></tr>" +
      p.auditors.map((a) => "<tr><td>" + a.name + " · " + a.seat + '</td><td class="mono">' + (a.address ? esc(short(a.address, 26)) : "not set") + "</td></tr>").join("") +
      "</table></div>" +
    '<div class="panel"><div class="panel-head"><h3>Ghost score preview</h3><span class="tag seed">DEMO SEED</span></div>' +
      '<p class="score">' + ghostScore() + '<span class="muted" style="font-size:18px"> / 100</span></p>' +
      '<div class="bar ' + (ghostScore() < 50 ? "rust" : "amber") + '"><i style="width:' + ghostScore() + '%"></i></div>' +
      "<p class=\"muted\" style=\"font-size:13px\">" + (S.escalated
        ? "Dropped 15 points after the missed decision deadline in the Case Room. Derived from events only."
        : "Miss a deadline in the Case Room and watch this fall. Derived from events only, never self-reported.") + "</p></div>" +
  "</div></div>";
}

function screenExplorer() {
  const rows = SEED.explorerPrograms.map((r) => {
    const live = r.program.startsWith("Meridian");
    const score = live ? ghostScore() : r.ghostScore;
    const missed = r.missedDeadlines + (live && S.escalated ? 1 : 0);
    return "<tr><td><strong>" + esc(r.program) + '</strong></td><td class="num">' + r.cases +
      '</td><td class="num"><strong class="' + (score < 50 ? "rust-t" : score < 75 ? "amber-t" : "teal-t") + '">' + score +
      '</strong></td><td class="num">' + r.medianAckHours + 'h</td><td class="num">' + r.medianDecisionDays +
      'd</td><td class="num">' + missed + "</td></tr>";
  }).join("");
  const caseRow = S.caseFiled
    ? "<tr><td class=\"mono\">" + S.caseId + "</td><td>" + esc(SEED.program.name) + "</td><td>" + esc(S.severity) +
      "</td><td>" + (S.tranche2 ? '<span class="teal-t">Paid, closed</span>' : S.escalated ? '<span class="rust-t">Escalated</span>' : S.acked ? "Acknowledged" : "Committed") +
      "</td><td>" + txCell("caseCommitment") + "</td></tr>"
    : '<tr><td colspan="5" class="muted">No demo case filed yet. File one and it appears here.</td></tr>';
  return '<div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>Program ghosting scores</h2><span class="tag seed">DEMO SEED</span></div>' +
      "<table><tr><th>Program</th><th class=\"num\">Cases</th><th class=\"num\">Ghost score</th><th class=\"num\">Median ack</th><th class=\"num\">Median decision</th><th class=\"num\">Missed deadlines</th></tr>" +
      rows + "</table>" +
      '<p class="muted" style="font-size:12.5px">Score 100 means every deadline met. Ghosting counters live in the escrow contract: ' + contractCell("escrowCase") + ". Seed rows above are labeled demo data, not live registry reads.</p></div>" +
    '<div class="panel"><div class="panel-head"><h3>Cases</h3><span class="tag sim">THIS SESSION</span></div>' +
      "<table><tr><th>Case</th><th>Program</th><th>Severity</th><th>Status</th><th>Proof</th></tr>" + caseRow + "</table></div>" +
    '<div class="panel"><div class="panel-head"><h3>Proof transaction chain</h3></div>' +
      "<table><tr><th>Step</th><th>Link</th></tr>" +
      [["Arena vault deploy", "arenaDeploy"], ["Arena vault funded, 100 testnet XLM", "arenaDeployAndFund"], ["Drain vulnerable vault", "drain"],
       ["Patched vault funded, 100 testnet XLM", "patchedVaultFund"], ["Failed replay on patched vault", "failedReplay"],
       ["GhostProof escrow deploy", "ghostproofDeploy"], ["Program created", "programCreate"], ["Program pool funding", "programPoolFunding"],
       ["Case commitment with bond and reserve", "caseCommitment"], ["Duplicate receipt", "duplicateReceipt"], ["Duplicate bond refund", "duplicateBondRefund"],
       ["Acknowledgement", "acknowledgement"], ["Triage", "triage"], ["Decide approve", "decideApprove"],
       ["Auditor approval 1 of 3", "auditorApproval1"], ["Invalid quorum payment attempt", "invalidQuorumFailure"],
       ["Auditor approval 2 of 3, quorum reached", "auditorApprovals"], ["Tranche 1 payout", "tranche1Payout"],
       ["Patch deploy (contract page)", "patchDeploy"], ["Patch replay attestation", "patchAttestation"], ["Tranche 2 payout", "tranche2Payout"],
       ["Short deadline program created", "shortProgramCreate"], ["Short deadline pool funded", "shortProgramFund"],
       ["Silent case committed", "silentCaseCommit"], ["Escalation after expiry", "escalation"],
       ["Researcher seat approval", "researcherSeatApproval"], ["Escalated auditor approval, gp-aud1", "escalatedAuditorApproval1"],
       ["Escalated auditor approval, gp-aud3", "escalatedAuditorApproval3"], ["Escalated tranche 1 payout", "escalatedTranche1"],
       ["Spam case committed", "spamCaseCommit"], ["Spam case rejected", "spamReject"],
       ["Spam vote, gp-aud1", "spamVote1"], ["Spam vote, gp-aud2, bond slashed", "spamBondSlash"]]
        .map(([label, key]) => "<tr><td>" + label + "</td><td>" + txCell(key) + "</td></tr>").join("") +
      "</table><p class=\"muted\" style=\"font-size:12.5px\">Links come from <code>frontend/src/config.json</code>, filled from <code>contracts/DEPLOYMENTS.md</code>. Simulation rejections carry no hash, because no transaction was submitted.</p></div></div>";
}

function screenPassport() {
  const p = SEED.passport;
  const closed = p.closedCases + (S.tranche2 ? 1 : 0);
  const attest = p.patchAttestations + (S.tranche2 ? 1 : 0);
  return '<div class="grid grid-main"><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>' + esc(p.researcher) + '</h2><span class="tag seed">DEMO SEED</span></div>' +
      '<div class="grid grid-3">' +
        "<div><p class=\"score\">" + closed + '</p><p class="muted" style="margin:2px 0">closed cases</p></div>' +
        "<div><p class=\"score\">" + attest + '</p><p class="muted" style="margin:2px 0">patch attestations</p></div>' +
        "<div><p class=\"score\">" + (p.duplicateReceipts + (S.duplicateReceipt ? 1 : 0)) + '</p><p class="muted" style="margin:2px 0">duplicate receipts</p></div>' +
      "</div>" +
      '<dl class="kv" style="margin-top:14px"><dt>payout address</dt><dd>' + (S.address ? esc(short(S.address, 26)) : "not set, use the case rail") + "</dd>" +
      "<dt>bond returned</dt><dd>" + fmt(p.bondReturned + (S.tranche2 ? tier().bond : 0)) + " " + esc(SEED.program.asset) + "</dd>" +
      "<dt>bond slashed</dt><dd>" + fmt(p.bondSlashed) + "</dd></dl></div>" +
    '<div class="panel"><div class="panel-head"><h3>Case history</h3></div>' +
      "<table><tr><th>Case</th><th>Outcome</th><th>Evidence</th></tr>" +
      (S.caseFiled
        ? "<tr><td class=\"mono\">" + S.caseId + "</td><td>" + (S.tranche2 ? "Paid in two tranches, patch attested" : "Open in Case Room") + "</td><td>" + txCell("tranche2Payout") + "</td></tr>"
        : '<tr><td colspan="3" class="muted">This session has no case yet.</td></tr>') +
      "<tr><td class=\"mono\">seed cases</td><td>" + p.closedCases + " closed, " + p.patchAttestations + " patch attestations (DEMO SEED)</td><td>" + txCell("tranche1Payout") + "</td></tr>" +
      "</table></div>" +
  "</div><div class=\"grid\" style=\"align-content:start\">" +
    '<div class="receipt"><h3>BOND HISTORY</h3>' +
      '<div class="row"><span>posted (seed)</span><span>' + fmt(p.bondReturned) + " " + esc(SEED.program.asset) + "</span></div>" +
      '<div class="row"><span>returned (seed)</span><span>' + fmt(p.bondReturned) + "</span></div>" +
      '<div class="row"><span>slashed</span><span>' + fmt(p.bondSlashed) + "</span></div>" +
      (S.caseFiled ? '<div class="row"><span>' + S.caseId + ' bond</span><span>' + fmt(tier().bond) + (S.tranche2 ? " returned" : " held") + "</span></div>" : "") +
      '<div class="row"><span>spam slash proof</span><span>' + txCell("spamBondSlash") + "</span></div></div>" +
    '<div class="note"><p><strong>What travels.</strong> Closed cases and patch attestations are the credential. A duplicate receipt proves you found it too, just later, with the bond refunded.</p></div>' +
  "</div></div>";
}

function screenAgent() {
  const schema = {
    tool: "ghostproof_file_case",
    description: "File a sealed bug bounty case with arena proof hash and bond.",
    input: {
      program_id: "string, escrow contract program id",
      report_hash: "string, sha256 hex of sealed report",
      proof_hash: "string, sha256 hex from arena drain",
      severity: "Critical | High | Medium | Low",
      payout_address: "string, Stellar G address, payout commitment",
      bond_asset: "string, testnet asset for the bond",
    },
    output: {
      case_id: "string", commitment_tx: "string",
      reserved_payout: "string", deadlines: "{ acknowledge, triage, decision }",
      duplicate_receipt: "object or null, set when an earlier hash wins",
    },
  };
  const cli = "ghostproof file-case \\\n" +
    "  --program " + (CFG.contractIds.escrowCase || "<escrow-contract-id>") + " \\\n" +
    "  --report ./report.sealed.md \\\n" +
    "  --proof-hash " + (S.proofHash || "<arena-proof-hash>") + " \\\n" +
    "  --severity " + S.severity.toLowerCase() + " \\\n" +
    "  --payout " + (S.address || "<G... payout address>") + " \\\n" +
    "  --network testnet";
  return '<div class="grid grid-main"><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h2>MCP tool schema</h2><span class="tag sim">THIN WRAPPER</span></div>' +
      '<pre class="code">' + esc(JSON.stringify(schema, null, 2)) + "</pre>" +
      '<p class="muted" style="font-size:13px">Same rules as the human flow: bond posted, duplicate check by commitment time, payout only to the committed address. No agent marketplace, no special lane.</p></div>' +
  '</div><div class="grid" style="align-content:start">' +
    '<div class="panel"><div class="panel-head"><h3>CLI filing command</h3></div>' +
      '<pre class="code" id="cliCmd">' + esc(cli) + "</pre>" +
      '<div class="btn-row"><button class="btn primary" id="copyCli">Copy command</button>' +
      '<span class="muted" id="copyMsg" style="font-size:12.5px"></span></div>' +
      '<p class="muted" style="font-size:12.5px">Session values fill in as you go: drain the arena for a proof hash and set a payout address in the rail. The escrow contract id comes from <code>config.json</code>. MCP filing is a spec plus CLI stub, it does not sign or submit.</p></div>' +
    '<div class="note teal"><p><strong>Agent accountability.</strong> An agent that files spam loses its bond the same way a human does, by auditor quorum. The passport records both.</p></div>' +
  "</div></div>";
}

/* ---------------- actions ---------------- */
const RENDER = { arena: screenArena, file: screenFile, room: screenRoom, programs: screenPrograms, explorer: screenExplorer, passport: screenPassport, agent: screenAgent };
function go(id) {
  S.screen = id;
  if (location.hash !== "#" + id) history.replaceState(null, "", "#" + id);
  closeDrawer();
  render();
  window.scrollTo(0, 0);
}
function render() {
  const name = SCREENS.find((s) => s[0] === S.screen)[1];
  $("#crumb").textContent = "GhostProof / " + name;
  $("#screenTitle").textContent = name;
  $("#screenLede").textContent = LEDES[S.screen];
  $("#screen").innerHTML = RENDER[S.screen]();
  renderRail();
  bind();
  emitQa();
  const logEl = $("#attackLog");
  if (logEl) logEl.scrollTop = logEl.scrollHeight;
}
function bind() {
  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go)));
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

  on("#drainBtn", "click", async () => {
    if (S.patched) {
      logLine("replay: withdraw(10000) against patched vault", "warn");
      logLine("authorization blocked: patched withdraw requires caller.require_auth(), attacker cannot sign as victim", "good");
      logLine("vault balance holds at " + fmt(S.vault) + " XLM. Attack failed.", "good");
      S.replayFailed = true;
      if (S.vault === 0) { S.vault = SEED.arena.openingBalance; logLine("patched clone refilled to " + fmt(S.vault) + " XLM for replay evidence", ""); }
      render(); return;
    }
    logLine("attacker calls withdraw(victim, attacker, full balance), no victim signature", "warn");
    logLine("vulnerable withdraw trusts the caller argument, no require_auth check", "hit");
    logLine("victim shares debited, funds sent to attacker, balance is 0", "hit");
    S.vault = 0; S.drained = true;
    S.proofHash = await sha256("ghostproof-arena|" + SEED.arena.vaultName + "|" + SEED.arena.openingBalance + "->0|" + S.log.map((l) => l.text).join(";"));
    logLine("proof hash sealed: " + S.proofHash.slice(0, 24) + "...", "good");
    render();
  });
  on("#patchToggle", "change", (e) => {
    S.patched = e.target.checked;
    logLine(S.patched ? "patch applied: caller.require_auth() added to withdraw" : "patch removed: vulnerable withdraw restored", S.patched ? "good" : "warn");
    if (!S.patched) S.replayFailed = false;
    render();
  });
  on("#toFile", "click", () => go("file"));
  on("#toRoom", "click", () => go("room"));
  on("#sevSel", "change", (e) => { S.severity = e.target.value; render(); });

  on("#commitBtn", "click", async () => {
    const addr = ($("#payAddr").value || "").trim();
    const err = $("#payErr");
    if (!S.proofHash) { err.textContent = "No arena proof hash yet. Drain the clone first."; return; }
    if (!validAddress(addr)) { err.textContent = "Payout address must be a Stellar G address: 56 characters, starting with G."; return; }
    S.address = addr; syncAddressUI("Payout address set.");
    const report = $("#reportText").value;
    S.caseHash = await sha256(report + "|" + S.proofHash + "|" + addr);
    S.caseId = "GP-" + S.caseHash.slice(0, 6).toUpperCase();
    S.caseFiled = true; S.filedAtLabel = new Date(now()).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const dc = SEED.demoClock;
    S.deadlines = {
      ack: now() + dc.acknowledgeSeconds * 1000,
      triage: now() + dc.triageSeconds * 1000,
      decision: now() + dc.decisionSeconds * 1000,
    };
    render();
  });
  on("#dupBtn", "click", () => { S.duplicateReceipt = true; render(); });

  on("#ackBtn", "click", () => { S.acked = true; render(); });
  on("#ffBtn", "click", () => {
    if (S.deadlines) S.clockOffsetMs += Math.max(0, S.deadlines.decision - now()) + 5000;
    render();
  });
  on("#escalateBtn", "click", () => { if (escalateUnlocked()) { S.escalated = true; render(); } });
  document.querySelectorAll("[data-approve]").forEach((b) =>
    b.addEventListener("click", () => { S.approvals[b.dataset.approve] = true; render(); }));
  on("#pay1Btn", "click", () => { if (quorumMet()) { S.tranche1 = true; render(); } });
  on("#attestBtn", "click", async () => {
    S.patched = true;
    if (S.vault === 0) S.vault = SEED.arena.openingBalance;
    logLine("attestation replay: same withdraw attack against patched vault", "warn");
    logLine("attack failed, patched withdraw requires victim authorization", "good");
    S.replayFailed = true; S.tranche2 = true;
    render();
  });
  on("#copyCli", "click", async () => {
    const text = $("#cliCmd").textContent;
    try { await navigator.clipboard.writeText(text); $("#copyMsg").textContent = "Copied."; }
    catch { $("#copyMsg").textContent = "Clipboard blocked here. Select the command text manually."; }
  });
}

/* ---------------- address, drawer, clock ---------------- */
const validAddress = (a) => /^G[A-Z2-7]{55}$/.test(a || "");
function syncAddressUI(msg) {
  const input = $("#addrInput"), out = $("#addrMsg");
  if (S.address) input.value = S.address;
  out.textContent = msg || "";
  out.className = "addr-msg" + (S.address ? " good" : "");
}
$("#addrBtn").addEventListener("click", () => {
  const v = $("#addrInput").value.trim();
  const out = $("#addrMsg");
  if (!validAddress(v)) {
    out.textContent = "Not a Stellar address. Expected G plus 55 base32 characters.";
    out.className = "addr-msg bad"; return;
  }
  S.address = v;
  syncAddressUI("Set: " + short(v, 26) + " (format checked locally, no wallet connected)");
  render();
});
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

setInterval(() => {
  $("#topClock").textContent = new Date(now()).toISOString().slice(0, 19).replace("T", " ") + " UTC" +
    (S.clockOffsetMs ? " (demo clock advanced)" : "");
  const d = deadlineState();
  if (S.caseFiled && !S.tranche2 && d) {
    document.querySelectorAll("[data-count]").forEach((el) => {
      el.textContent = mmss(d[el.dataset.count].left);
    });
    renderRail();
    const escBtn = $("#escalateBtn");
    if (escalateUnlocked() && S.screen === "room" && escBtn && escBtn.disabled) render();
  }
}, 1000);

/* ---------------- boot + QA hooks ---------------- */
const QA_MODE = new URLSearchParams(location.search).has("qa");
window.__qaErrors = [];
if (QA_MODE) window.addEventListener("error", (e) => window.__qaErrors.push(String(e.message)));
function emitQa() {
  if (!QA_MODE || !document.body) return;
  document.body.dataset.qa = JSON.stringify({
    screen: S.screen,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    errors: window.__qaErrors, title: document.title,
    railItems: document.querySelectorAll(".rail-item").length,
  });
}
const startScreen = (location.hash || "#arena").slice(1);
if (RENDER[startScreen]) S.screen = startScreen;
render();
window.__ghostproof = { state: S, go };
if (QA_MODE) {
  emitQa();
  if (new URLSearchParams(location.search).get("qa") === "flow") {
    // Scripted judge walkthrough for headless QA: drain, file, ghost, flip, pay.
    (async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const click = async (sel) => { const el = $(sel); if (el) el.click(); await wait(120); };
      go("arena"); await click("#drainBtn");
      go("file");
      $("#payAddr").value = "G" + "A".repeat(55);
      await click("#commitBtn"); await click("#dupBtn");
      go("room"); await click("#ackBtn"); await click("#ffBtn"); await click("#escalateBtn");
      for (const k of ["seat", "A1", "A2"]) await click('[data-approve="' + k + '"]');
      await click("#pay1Btn"); await click("#attestBtn");
      document.body.dataset.flow = JSON.stringify({
        drained: S.drained, proof: Boolean(S.proofHash), filed: S.caseFiled,
        duplicate: S.duplicateReceipt, escalated: S.escalated,
        tranche1: S.tranche1, tranche2: S.tranche2, replayFailed: S.replayFailed,
        ghostScore: ghostScore(),
      });
    })();
  }
  // Refresh after layout settles. The synchronous emit above is the fix
  // for defect D3: dump-dom could snapshot before a lone 400ms timer fired.
  setTimeout(emitQa, 50);
  setTimeout(emitQa, 400);
}
