// GhostProof chain state helpers.
//
// Pure functions only: no network, no storage, no clock reads. Every input is
// a Program or Case object as decoded from Soroban RPC, so numeric fields may
// be Number, BigInt, or numeric strings. Amounts that can exceed
// Number.MAX_SAFE_INTEGER are summed with BigInt and returned as strings.
//
// This module fixes audit defects D5 and D6 on the data side: pagination,
// search, filters, and sorting over the full loaded set, plus a published
// ghost score computed from medians with a minimum sample size. A program
// with zero cases never scores 100; it reports insufficient data.

export const STATUS_NAMES = [
  "Committed",
  "Acknowledged",
  "Triaged",
  "Escalated",
  "Approved",
  "Tranche 1 paid",
  "Paid",
  "Rejected",
  "Duplicate",
  "Disclosed",
  "Closed",
];

export const SEVERITY_NAMES = ["Low", "Medium", "High", "Critical"];

export const GHOST_MIN_SAMPLE = 3;

export const GHOST_FORMULA_TEXT = [
  "Ghost score, computed from the full case set loaded from chain.",
  "Sample: cases for the program, excluding duplicates (status 8 or",
  "duplicate_of set), because duplicates never enter the ack flow.",
  "Fewer than 3 sampled cases: no score, label Insufficient data.",
  "Otherwise start at 100 and subtract:",
  "  escalation rate x 50, where escalation rate is escalated cases / sample;",
  "  (1 - ack rate) x 30, where ack rate is cases with acked_at set / sample;",
  "  median ack penalty: min(20, median ack seconds / ack window x 20).",
  "  If no case was ever acknowledged the median ack penalty is the full 20.",
  "Median ack seconds uses acked_at - committed_at over acknowledged cases.",
  "Median decide seconds uses decided_at - committed_at over decided cases.",
  "The result is clamped to 0..100 and rounded to a whole number.",
  "Labels: 90+ Responsive, 75+ Mostly responsive, 50+ Slow,",
  "25+ Ghosting risk, below 25 Ghosting.",
  "Missed deadlines count each stage once per case: ack, triage, or decide",
  "completed after its deadline, or escalated while waiting on that stage.",
  "The disclose deadline is excluded; it unlocks researcher disclosure and",
  "is not a program response deadline.",
].join("\n");

/* ---------- coercion helpers ---------- */

function toNumber(value) {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

function toBigInt(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}

function isSet(value) {
  return value !== null && value !== undefined && value !== "";
}

function sameAddress(a, b) {
  if (!isSet(a) || !isSet(b)) return false;
  return String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
}

function addressList(value) {
  return Array.isArray(value) ? value : [];
}

function hasTimestamp(value) {
  const n = toNumber(value);
  return Number.isFinite(n) && n > 0;
}

/* ---------- statistics ---------- */

// Median of finite numbers. Returns null for an empty or all-invalid input.
// BigInt and numeric string entries are accepted.
export function median(nums) {
  const values = (Array.isArray(nums) ? nums : [])
    .map(toNumber)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const mid = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[mid];
  return (values[mid - 1] + values[mid]) / 2;
}

// Percentile with linear interpolation between closest ranks, so
// percentile(nums, 50) equals median(nums). p is clamped to 0..100.
export function percentile(nums, p) {
  const values = (Array.isArray(nums) ? nums : [])
    .map(toNumber)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const pct = Math.min(100, Math.max(0, toNumber(p) || 0));
  if (values.length === 1) return values[0];
  const rank = (pct / 100) * (values.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return values[low];
  return values[low] + (values[high] - values[low]) * (rank - low);
}

/* ---------- ghost score (D6) ---------- */

function isDuplicate(caseObj) {
  return toNumber(caseObj?.status) === 8 || toNumber(caseObj?.duplicate_of) > 0;
}

function isEscalated(caseObj) {
  return (
    caseObj?.escalated === true ||
    hasTimestamp(caseObj?.escalated_at) ||
    toNumber(caseObj?.status) === 3
  );
}

// Count missed ack, triage, and decide deadlines. Each stage counts at most
// once per case: either it completed after its deadline, or the case
// escalated while still waiting on that stage. The stage at escalation is
// inferred from which completion timestamps are still unset. Disclose is
// excluded, see GHOST_FORMULA_TEXT.
function missedDeadlineCount(caseObj) {
  const stages = [
    { by: caseObj?.ack_by, doneAt: caseObj?.acked_at },
    { by: caseObj?.triage_by, doneAt: caseObj?.triaged_at },
    { by: caseObj?.decide_by, doneAt: caseObj?.decided_at },
  ];
  let missed = 0;
  let escalationStageCounted = false;
  for (const stage of stages) {
    if (!hasTimestamp(stage.by)) continue;
    if (hasTimestamp(stage.doneAt)) {
      if (toNumber(stage.doneAt) > toNumber(stage.by)) missed += 1;
    } else if (isEscalated(caseObj) && !escalationStageCounted) {
      // First incomplete stage is the one the escalation fired on.
      missed += 1;
      escalationStageCounted = true;
    }
  }
  return missed;
}

function scoreLabel(score) {
  if (score >= 90) return "Responsive";
  if (score >= 75) return "Mostly responsive";
  if (score >= 50) return "Slow";
  if (score >= 25) return "Ghosting risk";
  return "Ghosting";
}

// Published formula, see GHOST_FORMULA_TEXT:
//   score = clamp(round(100
//     - escalationRate * 50
//     - (1 - ackRate) * 30
//     - min(20, medianAckSecs / ack_window * 20)), 0, 100)
// with the full 20 point median penalty when nothing was ever acknowledged,
// and no score at all below GHOST_MIN_SAMPLE sampled cases.
export function ghostScore(program, casesForProgram) {
  const all = Array.isArray(casesForProgram) ? casesForProgram : [];
  const programId = program?.id;
  const mine = all.filter((c) => {
    if (!isSet(programId) || !isSet(c?.program_id)) return true;
    return String(c.program_id) === String(programId);
  });
  const sampled = mine.filter((c) => !isDuplicate(c));
  const sample = sampled.length;

  const ackSecs = [];
  const decideSecs = [];
  let ackedCases = 0;
  let escalatedCases = 0;
  let missedDeadlines = 0;
  for (const c of sampled) {
    if (hasTimestamp(c.acked_at)) {
      ackedCases += 1;
      const diff = toNumber(c.acked_at) - toNumber(c.committed_at);
      if (Number.isFinite(diff) && diff >= 0) ackSecs.push(diff);
    }
    if (hasTimestamp(c.decided_at)) {
      const diff = toNumber(c.decided_at) - toNumber(c.committed_at);
      if (Number.isFinite(diff) && diff >= 0) decideSecs.push(diff);
    }
    if (isEscalated(c)) escalatedCases += 1;
    missedDeadlines += missedDeadlineCount(c);
  }

  const paid = mine.filter((c) => toBigInt(c.paid_total) > 0n);
  const paidAmount = mine
    .reduce((sum, c) => sum + toBigInt(c.paid_total), 0n)
    .toString();

  const medianAckSecs = median(ackSecs);
  const medianDecideSecs = median(decideSecs);
  const ackRate = sample > 0 ? ackedCases / sample : null;
  const escalationRate = sample > 0 ? escalatedCases / sample : null;

  const base = {
    sample,
    medianAckSecs,
    medianDecideSecs,
    ackRate,
    escalationRate,
    missedDeadlines,
    ackedCases,
    escalatedCases,
    paidCases: paid.length,
    paidAmount,
  };

  if (sample < GHOST_MIN_SAMPLE) {
    return { score: null, label: "Insufficient data", ...base };
  }

  const ackWindow = toNumber(program?.ack_window);
  let medianPenalty;
  if (medianAckSecs === null) {
    medianPenalty = 20;
  } else if (Number.isFinite(ackWindow) && ackWindow > 0) {
    medianPenalty = Math.min(20, Math.max(0, (medianAckSecs / ackWindow) * 20));
  } else {
    medianPenalty = 0;
  }

  const raw =
    100 - escalationRate * 50 - (1 - ackRate) * 30 - medianPenalty;
  const score = Math.min(100, Math.max(0, Math.round(raw)));
  return { score, label: scoreLabel(score), ...base };
}

/* ---------- pagination and completeness (D5) ---------- */

// Clamped pagination. page and perPage may be BigInt or strings. pages is at
// least 1 so an empty list renders as page 1 of 1 with no items.
export function paginate(items, page, perPage) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  const size = Math.max(1, Math.floor(toNumber(perPage)) || 10);
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(pages, Math.max(1, Math.floor(toNumber(page)) || 1));
  const start = (current - 1) * size;
  return {
    pageItems: list.slice(start, start + size),
    page: current,
    pages,
    total,
    hasPrev: current > 1,
    hasNext: current < pages,
  };
}

// Honest completeness label for a partially loaded chain scan, so a truncated
// window is never presented as the full history.
export function completenessLabel(loaded, total) {
  const loadedCount = Math.max(0, Math.floor(toNumber(loaded)) || 0);
  const totalCount = Math.max(0, Math.floor(toNumber(total)) || 0);
  if (totalCount === 0) return "Loaded 0 of 0";
  if (loadedCount >= totalCount) return `Loaded all ${totalCount}`;
  return `Loaded ${loadedCount} of ${totalCount}`;
}

/* ---------- filtering and sorting ---------- */

function matchesQuery(haystacks, query) {
  if (!isSet(query)) return true;
  const needle = String(query).trim().toLowerCase();
  if (needle === "") return true;
  return haystacks.some(
    (h) => isSet(h) && String(h).toLowerCase().includes(needle),
  );
}

function matchesExact(value, filter) {
  if (!isSet(filter)) return true;
  const wanted = Array.isArray(filter) ? filter : [filter];
  return wanted.some((w) => String(value) === String(w));
}

// Filters: query (substring over id, program id, researcher, payout, seat,
// status name, severity name), status and severity (single value or array),
// programId, researcher (exact address). Unset filters match everything.
export function filterCases(cases, filters = {}) {
  const { query, status, severity, programId, researcher } = filters || {};
  return (Array.isArray(cases) ? cases : []).filter((c) => {
    if (!matchesExact(c?.status, status)) return false;
    if (!matchesExact(c?.severity, severity)) return false;
    if (!matchesExact(c?.program_id, programId)) return false;
    if (isSet(researcher) && !sameAddress(c?.researcher, researcher)) {
      return false;
    }
    return matchesQuery(
      [
        c?.id,
        c?.program_id,
        c?.researcher,
        c?.payout,
        c?.seat,
        STATUS_NAMES[toNumber(c?.status)],
        SEVERITY_NAMES[toNumber(c?.severity)],
      ],
      query,
    );
  });
}

// Filters: query (substring over id, owner, auditors), owner (exact address),
// auditor (exact address in the current auditor set), paused (boolean).
export function filterPrograms(programs, filters = {}) {
  const { query, owner, auditor, paused } = filters || {};
  return (Array.isArray(programs) ? programs : []).filter((p) => {
    if (isSet(owner) && !sameAddress(p?.owner, owner)) return false;
    if (
      isSet(auditor) &&
      !addressList(p?.auditors).some((a) => sameAddress(a, auditor))
    ) {
      return false;
    }
    if (typeof paused === "boolean" && Boolean(p?.paused) !== paused) {
      return false;
    }
    return matchesQuery([p?.id, p?.owner, ...addressList(p?.auditors)], query);
  });
}

function compareValues(a, b) {
  const aMissing = !isSet(a);
  const bMissing = !isSet(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1; // missing values sort last in both directions
  if (bMissing) return -1;
  const aNum = toNumber(a);
  const bNum = toNumber(b);
  const numeric =
    (typeof a === "bigint" || typeof a === "number" || /^-?\d+(\.\d+)?$/.test(String(a))) &&
    (typeof b === "bigint" || typeof b === "number" || /^-?\d+(\.\d+)?$/.test(String(b)));
  if (numeric && Number.isFinite(aNum) && Number.isFinite(bNum)) {
    // BigInt comparison keeps large stroop amounts exact.
    const aBig = toBigInt(a);
    const bBig = toBigInt(b);
    if (aBig !== bBig) return aBig < bBig ? -1 : 1;
    return aNum === bNum ? 0 : aNum < bNum ? -1 : 1;
  }
  return String(a).localeCompare(String(b));
}

function sortBy(items, key, dir) {
  const field = isSet(key) ? String(key) : "id";
  const sign = String(dir).toLowerCase() === "asc" ? 1 : -1;
  return (Array.isArray(items) ? items : [])
    .map((item, index) => ({ item, index }))
    .sort((x, y) => {
      const a = x.item?.[field];
      const b = y.item?.[field];
      const missing =
        (!isSet(a) && isSet(b)) || (isSet(a) && !isSet(b));
      const cmp = compareValues(a, b);
      if (cmp !== 0) return missing ? cmp : cmp * sign;
      const byId = compareValues(x.item?.id, y.item?.id);
      return byId !== 0 ? byId : x.index - y.index;
    })
    .map(({ item }) => item);
}

// Stable sort, input not mutated. key is any case field (id, committed_at,
// amount, paid_total, severity, status, ...). dir is "asc" or "desc"
// (default "desc"). Ties break by ascending id.
export function sortCases(cases, key = "id", dir = "desc") {
  return sortBy(cases, key, dir);
}

export function sortPrograms(programs, key = "id", dir = "desc") {
  return sortBy(programs, key, dir);
}

/* ---------- passport ---------- */

function hasAttestation(caseObj) {
  if (caseObj?.attested === true || caseObj?.attestation === true) return true;
  const hash = caseObj?.attestation_hash;
  if (!isSet(hash)) return false;
  if (typeof hash === "string") return /[1-9a-f]/i.test(hash);
  const bytes =
    hash instanceof Uint8Array
      ? Array.from(hash)
      : Array.isArray(hash)
        ? hash
        : typeof hash === "object"
          ? Object.values(hash)
          : [];
  return bytes.some((b) => toNumber(b) > 0);
}

function isAccepted(caseObj) {
  const status = toNumber(caseObj?.status);
  if (status === 4 || status === 5 || status === 6) return true;
  // Closed or disclosed after approval still counts as accepted; a plain
  // disclosure without approval or payment does not.
  if (status === 9 || status === 10) {
    return hasTimestamp(caseObj?.approved_at) || toBigInt(caseObj?.paid_total) > 0n;
  }
  return false;
}

function isRejected(caseObj) {
  const status = toNumber(caseObj?.status);
  if (status === 7) return true;
  // Status 10 after a rejection (bond refund after disclose window, or spam
  // slash) has a decision, no approval, no payment, and is not a duplicate.
  return (
    status === 10 &&
    !isDuplicate(caseObj) &&
    hasTimestamp(caseObj?.decided_at) &&
    !hasTimestamp(caseObj?.approved_at) &&
    toBigInt(caseObj?.paid_total) === 0n
  );
}

// Researcher passport over the cases supplied. Callers must pass the full
// loaded set and label completeness with completenessLabel; this function
// never invents history beyond its input. Bond fields are counts, with the
// matching stroop sums as decimal strings.
export function passportStats(cases, address) {
  const mine = (Array.isArray(cases) ? cases : []).filter(
    (c) => isSet(address) && sameAddress(c?.researcher, address),
  );
  const bondCount = (state) =>
    mine.filter((c) => toNumber(c?.bond_state) === state).length;
  const bondAmount = (state) =>
    mine
      .filter((c) => toNumber(c?.bond_state) === state)
      .reduce((sum, c) => sum + toBigInt(c.bond), 0n)
      .toString();
  const programIds = [...new Set(mine.map((c) => String(c.program_id)))];
  const resolved = mine.filter((c) =>
    [6, 7, 8, 9, 10].includes(toNumber(c?.status)),
  ).length;

  return {
    address: isSet(address) ? String(address) : null,
    filed: mine.length,
    accepted: mine.filter(isAccepted).length,
    resolved,
    open: mine.length - resolved,
    paid: mine.filter((c) => toBigInt(c.paid_total) > 0n).length,
    fullyPaid: mine.filter((c) => toNumber(c?.status) === 6).length,
    duplicates: mine.filter(isDuplicate).length,
    rejected: mine.filter(isRejected).length,
    escalated: mine.filter(isEscalated).length,
    paidAmount: mine
      .reduce((sum, c) => sum + toBigInt(c.paid_total), 0n)
      .toString(),
    bondsHeld: bondCount(0),
    bondsRefunded: bondCount(1),
    bondsSlashed: bondCount(2),
    bondHeldAmount: bondAmount(0),
    bondRefundedAmount: bondAmount(1),
    bondSlashedAmount: bondAmount(2),
    attestations: mine.filter(hasAttestation).length,
    programsParticipated: programIds.length,
    programIds,
  };
}

/* ---------- case timeline ---------- */

// Chronological events from chain timestamps, plus a deadline-missed marker
// at the deadline itself for each missed ack, triage, or decide stage.
// Pass nowSecs to also mark a still-open stage whose deadline has passed;
// without it the function stays deterministic and only marks misses proven
// by chain timestamps. Each event is { at, label, kind } with at in seconds.
export function caseTimeline(caseObj, nowSecs) {
  const c = caseObj || {};
  const events = [];
  const add = (at, label, kind, order) => {
    if (hasTimestamp(at)) {
      events.push({ at: toNumber(at), label, kind, order });
    }
  };

  add(c.committed_at, "Committed", "committed", 0);
  add(c.acked_at, "Acknowledged", "acked", 2);
  add(c.triaged_at, "Triaged", "triaged", 2);
  add(c.decided_at, "Decision recorded", "decided", 2);
  add(c.escalated_at, "Escalated, seat flipped to researcher", "escalated", 3);
  add(c.approved_at, "Approved", "approved", 2);
  add(c.disclosed_at, "Disclosed", "disclosed", 2);

  const stages = [
    { by: c.ack_by, doneAt: c.acked_at, label: "Ack deadline missed" },
    { by: c.triage_by, doneAt: c.triaged_at, label: "Triage deadline missed" },
    { by: c.decide_by, doneAt: c.decided_at, label: "Decide deadline missed" },
  ];
  let escalationStageMarked = false;
  for (const stage of stages) {
    if (!hasTimestamp(stage.by)) continue;
    let missed = false;
    if (hasTimestamp(stage.doneAt)) {
      missed = toNumber(stage.doneAt) > toNumber(stage.by);
    } else if (isEscalated(c) && !escalationStageMarked) {
      missed = true;
      escalationStageMarked = true;
    } else if (hasTimestamp(nowSecs) && toNumber(nowSecs) > toNumber(stage.by)) {
      // Only the first still-open stage can be overdue; later stage
      // deadlines are cumulative, so stop after marking one.
      missed = true;
      add(stage.by, stage.label, "deadline-missed", 1);
      break;
    }
    if (missed) add(stage.by, stage.label, "deadline-missed", 1);
  }

  return events
    .sort((a, b) => a.at - b.at || a.order - b.order)
    .map(({ at, label, kind }) => ({ at, label, kind }));
}

/* ---------- roles from chain fields only (D4) ---------- */

// Every role an address holds on a case, from chain fields only: researcher,
// program-owner, auditor (frozen case auditor set, falling back to the
// program set), seat, payout. Returns ["public"] when none match.
export function rolesForAddress(caseObj, program, address) {
  if (!isSet(address)) return ["public"];
  const roles = [];
  if (sameAddress(caseObj?.researcher, address)) roles.push("researcher");
  if (sameAddress(program?.owner, address)) roles.push("program-owner");
  const auditors = addressList(caseObj?.auditors).length
    ? addressList(caseObj.auditors)
    : addressList(program?.auditors);
  if (auditors.some((a) => sameAddress(a, address))) roles.push("auditor");
  if (sameAddress(caseObj?.seat, address)) roles.push("seat");
  if (sameAddress(caseObj?.payout, address)) roles.push("payout");
  return roles.length ? roles : ["public"];
}

// Primary role for display. Precedence: researcher, program-owner, auditor,
// seat, payout, public. Use rolesForAddress when an address holds several,
// for example the researcher holding the seat after escalation.
export function roleForAddress(caseObj, program, address) {
  return rolesForAddress(caseObj, program, address)[0];
}

// Which local wallet role holds the on-chain seat for this case. The seat
// address comes from chain state (case.seat), never from local tx history.
// walletsByRole maps role name to an address string or an object with a
// publicKey, address, or pub field. An array of { role, address } entries
// is also accepted. Returns the role name, or null when no local wallet
// matches the seat.
export function seatRole(caseObj, walletsByRole) {
  const seat = caseObj?.seat;
  if (!isSet(seat) || !walletsByRole) return null;
  const entries = Array.isArray(walletsByRole)
    ? walletsByRole.map((w) => [w?.role, w?.address ?? w?.publicKey ?? w?.pub])
    : Object.entries(walletsByRole).map(([role, wallet]) => [
        role,
        typeof wallet === "string"
          ? wallet
          : (wallet?.publicKey ?? wallet?.address ?? wallet?.pub),
      ]);
  for (const [role, address] of entries) {
    if (isSet(role) && sameAddress(address, seat)) return String(role);
  }
  return null;
}
