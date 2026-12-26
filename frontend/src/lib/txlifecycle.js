/* GhostProof transaction lifecycle. Pure state machine plus a small
 * versioned store with injected storage (localStorage-like) so it is
 * testable in node and safe to reload mid-flight.
 *
 * States:
 *   preparing            building or simulating, nothing signed yet
 *   awaiting_signature   waiting on the wallet prompt
 *   submitted            handed to RPC, hash known
 *   pending              RPC has not finalised it yet
 *   unknown              poll timed out or answer was unreadable.
 *                        Unknown is NOT failed: reconcile again later.
 *   confirmed            terminal, on chain success
 *   failed               terminal, on chain or RPC failure
 *   rejected             terminal, user or wallet declined before submit
 *
 * A record survives reload in TxStore, so a submitted or pending
 * transaction can be reconciled on next load instead of resubmitted.
 * hasActiveDuplicate guards the double-click and reload-resubmit cases.
 */

export const TX_STATES = Object.freeze({
  PREPARING: "preparing",
  AWAITING_SIGNATURE: "awaiting_signature",
  SUBMITTED: "submitted",
  PENDING: "pending",
  UNKNOWN: "unknown",
  CONFIRMED: "confirmed",
  FAILED: "failed",
  REJECTED: "rejected",
});

const ALL_STATES = new Set(Object.values(TX_STATES));

export const TERMINAL_STATES = Object.freeze([
  TX_STATES.CONFIRMED,
  TX_STATES.FAILED,
  TX_STATES.REJECTED,
]);

/* In flight before or at submission: a second identical action must
 * not start while one of these exists. */
export const ACTIVE_STATES = Object.freeze([
  TX_STATES.PREPARING,
  TX_STATES.AWAITING_SIGNATURE,
  TX_STATES.SUBMITTED,
  TX_STATES.PENDING,
]);

/* Possibly on chain, needs polling or reconciliation after reload. */
export const PENDING_STATES = Object.freeze([
  TX_STATES.SUBMITTED,
  TX_STATES.PENDING,
  TX_STATES.UNKNOWN,
]);

const TRANSITIONS = Object.freeze({
  preparing: ["awaiting_signature", "submitted", "rejected", "failed"],
  awaiting_signature: ["submitted", "preparing", "rejected", "failed"],
  submitted: ["pending", "confirmed", "failed", "unknown"],
  pending: ["confirmed", "failed", "unknown"],
  unknown: ["pending", "confirmed", "failed"],
  confirmed: [],
  failed: [],
  rejected: [],
});

function stateOf(recordOrState) {
  return typeof recordOrState === "string"
    ? recordOrState
    : recordOrState && recordOrState.state;
}

export function isTerminal(recordOrState) {
  return TERMINAL_STATES.includes(stateOf(recordOrState));
}

export function isActive(recordOrState) {
  return ACTIVE_STATES.includes(stateOf(recordOrState));
}

/* Awaiting a final on-chain answer. Preparing and awaiting_signature
 * are active but not pending: nothing reached the chain yet. */
export function isPending(recordOrState) {
  return PENDING_STATES.includes(stateOf(recordOrState));
}

export function canTransition(fromState, toState) {
  if (!ALL_STATES.has(fromState) || !ALL_STATES.has(toState)) return false;
  if (fromState === toState) return true; // patch-only update
  return (TRANSITIONS[fromState] || []).includes(toState);
}

let idCounter = 0;
function newId(now) {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return "tx_" + now.toString(36) + "_" + idCounter.toString(36) + rand;
}

/**
 * Create a record in "preparing" (or opts.state if valid).
 * label is required: it is half of the duplicate guard key.
 * now is injectable (ms epoch) for tests.
 */
export function createTxRecord(fields = {}, now = Date.now()) {
  const {
    label, hash = null, contractId = null, fn = null, signer = null,
    role = null, caseId = null, programId = null, state = TX_STATES.PREPARING,
  } = fields;
  if (!label || typeof label !== "string") {
    throw new TypeError("createTxRecord needs a non-empty label string.");
  }
  if (!ALL_STATES.has(state)) {
    throw new TypeError("createTxRecord got unknown state: " + state);
  }
  return {
    id: fields.id || newId(now),
    label,
    hash: hash || null,
    contractId: contractId || null,
    fn: fn || null,
    signer: signer || null,
    role: role || null,
    caseId: caseId ?? null,
    programId: programId ?? null,
    state,
    attempts: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
    history: [{ state, at: now }],
  };
}

/**
 * Move a record to a new state, returning a new record (input is not
 * mutated). Same-state calls are patch-only updates and do not add a
 * history entry. patch may set hash, error, attempts, or any extra
 * field, but never id, createdAt, history, or state itself.
 * Throws on an unknown state or a transition the machine forbids,
 * including any move out of a terminal state.
 */
export function transition(record, toState, patch = {}, now = Date.now()) {
  if (!record || !ALL_STATES.has(record.state)) {
    throw new TypeError("transition needs a record with a known state.");
  }
  if (!ALL_STATES.has(toState)) {
    throw new TypeError("transition got unknown state: " + toState);
  }
  if (!canTransition(record.state, toState)) {
    throw new Error(
      "Invalid tx transition " + record.state + " -> " + toState +
      " for " + (record.label || record.id) + "."
    );
  }
  const { id, createdAt, history, state, ...safePatch } = patch || {};
  const changed = toState !== record.state;
  return {
    ...record,
    ...safePatch,
    id: record.id,
    createdAt: record.createdAt,
    state: toState,
    updatedAt: now,
    history: changed
      ? [...(record.history || []), { state: toState, at: now }]
      : [...(record.history || [])],
  };
}

/**
 * Map an RPC poll answer to a lifecycle verdict:
 *   "confirmed" | "failed" | "pending" | "unknown"
 * Accepts a status string or an object with .status (Soroban
 * getTransaction and sendTransaction shapes). NOT_FOUND means not
 * finalised yet, so pending. A timeout, a missing status, or anything
 * unrecognised is unknown, never failed: the transaction may still
 * land, and marking it failed would invite a duplicate resubmit.
 */
export function classifyPollResult(result) {
  const raw = typeof result === "string"
    ? result
    : result && typeof result === "object"
      ? result.status
      : null;
  if (!raw || typeof raw !== "string") return "unknown";
  switch (raw.trim().toUpperCase()) {
    case "SUCCESS":
      return "confirmed";
    case "FAILED":
    case "ERROR":
      return "failed";
    case "NOT_FOUND":
    case "PENDING":
    case "TRY_AGAIN_LATER":
    case "DUPLICATE":
      return "pending";
    default:
      return "unknown"; // includes TIMEOUT and anything new
  }
}

/**
 * Apply one poll answer to a record: bump attempts, move to the
 * classified state when the machine allows it. A verdict that cannot
 * apply (for example confirmed arriving for a rejected record) leaves
 * the state untouched and only records the attempt. Terminal records
 * are returned as a patch-only copy.
 */
export function applyPollResult(record, result, patch = {}, now = Date.now()) {
  const verdict = classifyPollResult(result);
  const attempts = (record.attempts || 0) + 1;
  const target = verdict; // verdict names match state names
  if (isTerminal(record) || !canTransition(record.state, target)) {
    return transition(record, record.state, { ...patch, attempts }, now);
  }
  return transition(record, target, { ...patch, attempts }, now);
}

/* ---------------- store ---------------- */

export const TX_STORE_VERSION = 2;
export const DEFAULT_TX_STORE_KEY = "ghostproof.txs.v2";

/* Minimal localStorage-like shim, for node and for browsers where
 * localStorage throws (private mode, disabled storage). */
export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

function defaultStorage() {
  try {
    if (typeof localStorage !== "undefined") {
      const probe = "__ghostproof_probe__";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return localStorage;
    }
  } catch { /* fall through to memory */ }
  return createMemoryStorage();
}

function isValidRecord(r) {
  return !!r && typeof r === "object" &&
    typeof r.id === "string" && r.id.length > 0 &&
    typeof r.label === "string" &&
    ALL_STATES.has(r.state);
}

export class TxStore {
  /**
   * storage: localStorage-like { getItem, setItem, removeItem }.
   * Omit it to use localStorage when usable, else in-memory.
   */
  constructor(storage, key = DEFAULT_TX_STORE_KEY) {
    this.storage = storage || defaultStorage();
    this.key = key;
    this.lastLoadError = null;
    this.lastSaveError = null;
    this.txs = this.load();
  }

  /**
   * Read and normalise persisted records. Corrupted JSON, a wrong
   * shape, or unreadable storage recovers to an empty list and sets
   * lastLoadError instead of throwing: a broken cache must never
   * block the app. A bare array (v1) or { v, txs } both load.
   */
  load() {
    this.lastLoadError = null;
    let raw = null;
    try {
      raw = this.storage.getItem(this.key);
    } catch (err) {
      this.lastLoadError = err;
      this.txs = [];
      return this.txs;
    }
    if (!raw) {
      this.txs = [];
      return this.txs;
    }
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.txs)
          ? parsed.txs
          : null;
      if (!list) throw new Error("Stored tx data has no txs array.");
      const byId = new Map();
      for (const record of list) {
        if (!isValidRecord(record)) continue;
        const existing = byId.get(record.id);
        if (!existing || (record.updatedAt || 0) >= (existing.updatedAt || 0)) {
          byId.set(record.id, record);
        }
      }
      this.txs = [...byId.values()].sort(
        (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
      );
    } catch (err) {
      this.lastLoadError = err;
      this.txs = [];
    }
    return this.txs;
  }

  /**
   * Persist as { v: 2, savedAt, txs }. On a quota-style failure,
   * prune hard and retry once. Returns true on success; on failure
   * sets lastSaveError and returns false rather than throwing into
   * a signing flow. In-memory state stays correct either way.
   */
  save() {
    const write = () => this.storage.setItem(this.key, JSON.stringify({
      v: TX_STORE_VERSION,
      savedAt: Date.now(),
      txs: this.txs,
    }));
    try {
      write();
      this.lastSaveError = null;
      return true;
    } catch (err) {
      try {
        this.prune(25, { persist: false });
        write();
        this.lastSaveError = null;
        return true;
      } catch (retryErr) {
        this.lastSaveError = retryErr || err;
        return false;
      }
    }
  }

  all() {
    return [...this.txs];
  }

  /* Look up by record id or by transaction hash. */
  get(idOrHash) {
    if (!idOrHash) return null;
    return this.txs.find((t) => t.id === idOrHash || (t.hash && t.hash === idOrHash)) || null;
  }

  /**
   * Insert or replace a record, matching on id first, then on hash
   * (a record created before submission gains its hash later; the
   * stored id is preserved). Persists and returns the stored record.
   */
  upsert(record) {
    if (!isValidRecord(record)) {
      throw new TypeError("TxStore.upsert needs a valid tx record.");
    }
    let index = this.txs.findIndex((t) => t.id === record.id);
    if (index === -1 && record.hash) {
      index = this.txs.findIndex((t) => t.hash && t.hash === record.hash);
    }
    let stored = record;
    if (index === -1) {
      this.txs.unshift(record);
    } else {
      stored = { ...record, id: this.txs[index].id };
      this.txs[index] = stored;
    }
    this.txs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    this.prune(100, { persist: false });
    this.save();
    return stored;
  }

  remove(idOrHash) {
    const before = this.txs.length;
    this.txs = this.txs.filter(
      (t) => t.id !== idOrHash && !(t.hash && t.hash === idOrHash)
    );
    if (this.txs.length !== before) this.save();
    return this.txs.length !== before;
  }

  clear() {
    this.txs = [];
    try { this.storage.removeItem(this.key); } catch { /* memory state already clear */ }
  }

  /* Records that may be on chain and need reconciliation. */
  pending() {
    return this.txs.filter((t) => isPending(t));
  }

  active() {
    return this.txs.filter((t) => isActive(t));
  }

  /**
   * The active record that would make a new action a duplicate, or
   * null. Matches on label, on signer when both sides have one, and
   * on caseId / programId for whichever of those the query provides
   * (both provided means both must match). Only preparing,
   * awaiting_signature, submitted, and pending count: a confirmed,
   * failed, rejected, or unknown record does not block a fresh try,
   * though unknown should be reconciled first by the caller.
   */
  findActiveDuplicate(query = {}) {
    const { label, signer = null, caseId = null, programId = null } = query;
    if (!label) return null;
    return this.txs.find((t) => {
      if (!isActive(t) || t.label !== label) return false;
      if (signer && t.signer && t.signer !== signer) return false;
      if (caseId !== null && caseId !== undefined && String(t.caseId) !== String(caseId)) return false;
      if (programId !== null && programId !== undefined && String(t.programId) !== String(programId)) return false;
      return true;
    }) || null;
  }

  hasActiveDuplicate(query = {}) {
    return this.findActiveDuplicate(query) !== null;
  }

  /**
   * Keep the newest `keep` records, but never drop an active or
   * pending one, even past the limit: losing an in-flight record is
   * how duplicates get submitted. Returns the number removed.
   */
  prune(keep = 100, opts = {}) {
    const sorted = [...this.txs].sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
    );
    const kept = sorted.filter(
      (t, i) => i < keep || isActive(t) || isPending(t)
    );
    const removed = this.txs.length - kept.length;
    this.txs = kept;
    if (removed > 0 && opts.persist !== false) this.save();
    return removed;
  }
}
