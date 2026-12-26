import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  TX_STATES,
  TxStore,
  applyPollResult,
  canTransition,
  classifyPollResult,
  createMemoryStorage,
  createTxRecord,
  isActive,
  isPending,
  isTerminal,
  transition,
} from "../src/lib/txlifecycle.js";
import {
  TESTNET_PASSPHRASE,
  connectFreighter,
  detectFreighter,
  signWithFreighter,
  watchFreighter,
} from "../src/lib/freighter.js";

const T0 = 1_700_000_000_000;

function record(fields = {}, now = T0) {
  return createTxRecord({ label: "Commit proof", signer: "GAAA", caseId: 7, ...fields }, now);
}

describe("createTxRecord and transitions", () => {
  test("defaults to preparing with history and null fields", () => {
    const r = record();
    assert.equal(r.state, TX_STATES.PREPARING);
    assert.equal(r.hash, null);
    assert.equal(r.attempts, 0);
    assert.deepEqual(r.history, [{ state: "preparing", at: T0 }]);
    assert.ok(r.id.startsWith("tx_"));
  });

  test("label and known state are required", () => {
    assert.throws(() => createTxRecord({}), TypeError);
    assert.throws(() => createTxRecord({ label: "x", state: "bogus" }), TypeError);
  });

  test("happy path preparing to confirmed, input not mutated", () => {
    const r0 = record();
    const r1 = transition(r0, "awaiting_signature", {}, T0 + 1);
    const r2 = transition(r1, "submitted", { hash: "abc" }, T0 + 2);
    const r3 = transition(r2, "pending", {}, T0 + 3);
    const r4 = transition(r3, "confirmed", {}, T0 + 4);
    assert.equal(r0.state, "preparing");
    assert.equal(r4.state, "confirmed");
    assert.equal(r4.hash, "abc");
    assert.equal(r4.updatedAt, T0 + 4);
    assert.deepEqual(
      r4.history.map((h) => h.state),
      ["preparing", "awaiting_signature", "submitted", "pending", "confirmed"]
    );
  });

  test("local signer may skip awaiting_signature", () => {
    assert.equal(canTransition("preparing", "submitted"), true);
    assert.equal(transition(record(), "submitted").state, "submitted");
  });

  test("illegal transitions throw, terminal states are final", () => {
    assert.throws(() => transition(record(), "confirmed"), /Invalid tx transition/);
    assert.throws(() => transition(record(), "pending"), /Invalid tx transition/);
    const confirmed = transition(
      transition(record(), "submitted"), "confirmed"
    );
    assert.throws(() => transition(confirmed, "pending"), /Invalid tx transition/);
    const rejected = transition(record(), "rejected");
    assert.throws(() => transition(rejected, "submitted"), /Invalid tx transition/);
    assert.throws(() => transition(record(), "nope"), TypeError);
  });

  test("same-state transition is a patch-only update", () => {
    const r = transition(record(), "submitted", { hash: "h1" }, T0 + 1);
    const r2 = transition(r, "submitted", { attempts: 2 }, T0 + 2);
    assert.equal(r2.attempts, 2);
    assert.equal(r2.history.length, r.history.length);
    // patch cannot rewrite identity fields
    const r3 = transition(r2, "submitted", { id: "evil", state: "failed" }, T0 + 3);
    assert.equal(r3.id, r.id);
    assert.equal(r3.state, "submitted");
  });

  test("state predicates", () => {
    assert.equal(isTerminal("confirmed"), true);
    assert.equal(isTerminal(record()), false);
    assert.equal(isActive("awaiting_signature"), true);
    assert.equal(isActive("unknown"), false);
    assert.equal(isPending("submitted"), true);
    assert.equal(isPending("unknown"), true);
    assert.equal(isPending("preparing"), false);
  });
});

describe("classifyPollResult and applyPollResult", () => {
  test("maps RPC statuses", () => {
    assert.equal(classifyPollResult("SUCCESS"), "confirmed");
    assert.equal(classifyPollResult({ status: "FAILED" }), "failed");
    assert.equal(classifyPollResult({ status: "ERROR" }), "failed");
    assert.equal(classifyPollResult("NOT_FOUND"), "pending");
    assert.equal(classifyPollResult({ status: "PENDING" }), "pending");
    assert.equal(classifyPollResult("TRY_AGAIN_LATER"), "pending");
    assert.equal(classifyPollResult(" success "), "confirmed");
  });

  test("timeout and unreadable answers are unknown, never failed", () => {
    assert.equal(classifyPollResult("TIMEOUT"), "unknown");
    assert.equal(classifyPollResult(null), "unknown");
    assert.equal(classifyPollResult(undefined), "unknown");
    assert.equal(classifyPollResult({}), "unknown");
    assert.equal(classifyPollResult({ status: "SOMETHING_NEW" }), "unknown");
  });

  test("unknown can still reconcile to confirmed later", () => {
    let r = transition(record(), "submitted", { hash: "h" });
    r = applyPollResult(r, "TIMEOUT");
    assert.equal(r.state, "unknown");
    assert.equal(r.attempts, 1);
    r = applyPollResult(r, { status: "NOT_FOUND" });
    assert.equal(r.state, "pending");
    r = applyPollResult(r, { status: "SUCCESS" });
    assert.equal(r.state, "confirmed");
    assert.equal(r.attempts, 3);
    // terminal record: further polls only count attempts
    r = applyPollResult(r, { status: "FAILED" });
    assert.equal(r.state, "confirmed");
    assert.equal(r.attempts, 4);
  });
});

describe("TxStore persistence", () => {
  test("roundtrip through fake storage, versioned envelope", () => {
    const storage = createMemoryStorage();
    const store = new TxStore(storage, "k");
    const r = transition(record(), "submitted", { hash: "deadbeef" }, T0 + 5);
    store.upsert(r);

    const raw = JSON.parse(storage.getItem("k"));
    assert.equal(raw.v, 2);
    assert.equal(raw.txs.length, 1);

    const reloaded = new TxStore(storage, "k");
    assert.equal(reloaded.all().length, 1);
    assert.equal(reloaded.get("deadbeef").state, "submitted");
    assert.equal(reloaded.get(r.id).hash, "deadbeef");
    assert.equal(reloaded.pending().length, 1);
    assert.equal(reloaded.lastLoadError, null);
  });

  test("upsert matches by hash and preserves the stored id", () => {
    const store = new TxStore(createMemoryStorage(), "k");
    const first = store.upsert(record({ hash: "h9" }));
    const again = store.upsert({ ...record({ hash: "h9" }, T0 + 9), state: "pending" });
    assert.equal(store.all().length, 1);
    assert.equal(again.id, first.id);
    assert.equal(store.get("h9").state, "pending");
  });

  test("corrupted storage recovers empty and stays usable", () => {
    const storage = createMemoryStorage();
    storage.setItem("k", "{not json");
    const store = new TxStore(storage, "k");
    assert.deepEqual(store.all(), []);
    assert.ok(store.lastLoadError instanceof Error);
    store.upsert(record());
    assert.equal(new TxStore(storage, "k").all().length, 1);
  });

  test("wrong shape and invalid entries are dropped, v1 array loads", () => {
    const storage = createMemoryStorage();
    storage.setItem("k", JSON.stringify({ nope: true }));
    assert.deepEqual(new TxStore(storage, "k").all(), []);

    const good = record();
    storage.setItem("k", JSON.stringify([good, { id: "x" }, null, "junk"]));
    const store = new TxStore(storage, "k");
    assert.equal(store.all().length, 1);
    assert.equal(store.get(good.id).label, "Commit proof");
  });

  test("save failure is reported, not thrown, state kept in memory", () => {
    const storage = {
      getItem: () => null,
      setItem: () => { throw new Error("quota"); },
      removeItem: () => {},
    };
    const store = new TxStore(storage, "k");
    store.upsert(record());
    assert.equal(store.all().length, 1);
    assert.ok(store.lastSaveError instanceof Error);
  });
});

describe("duplicate guard and prune", () => {
  test("active duplicate matches label, signer, and case", () => {
    const store = new TxStore(createMemoryStorage(), "k");
    store.upsert(record());
    assert.equal(
      store.hasActiveDuplicate({ label: "Commit proof", signer: "GAAA", caseId: 7 }),
      true
    );
    assert.equal(
      store.hasActiveDuplicate({ label: "Commit proof", signer: "GAAA", caseId: 8 }),
      false
    );
    assert.equal(
      store.hasActiveDuplicate({ label: "Commit proof", signer: "GBBB", caseId: 7 }),
      false
    );
    assert.equal(store.hasActiveDuplicate({ label: "Other", signer: "GAAA", caseId: 7 }), false);
    assert.equal(store.findActiveDuplicate({ label: "Commit proof", caseId: "7" }).signer, "GAAA");
  });

  test("terminal and unknown records do not block, programId scoping works", () => {
    const store = new TxStore(createMemoryStorage(), "k");
    store.upsert({ ...record({ label: "Fund", caseId: null, programId: 3 }), state: "confirmed" });
    assert.equal(store.hasActiveDuplicate({ label: "Fund", signer: "GAAA", programId: 3 }), false);
    store.upsert({ ...record({ label: "Fund", caseId: null, programId: 4 }), state: "pending" });
    assert.equal(store.hasActiveDuplicate({ label: "Fund", signer: "GAAA", programId: 4 }), true);
    assert.equal(store.hasActiveDuplicate({ label: "Fund", signer: "GAAA", programId: 3 }), false);
    const unknown = transition(
      transition(record({ label: "Reveal" }), "submitted"), "unknown"
    );
    store.upsert(unknown);
    assert.equal(store.hasActiveDuplicate({ label: "Reveal", signer: "GAAA", caseId: 7 }), false);
    assert.equal(store.pending().some((t) => t.label === "Reveal"), true);
  });

  test("prune keeps newest and never drops active or pending", () => {
    const store = new TxStore(createMemoryStorage(), "k");
    for (let i = 0; i < 10; i++) {
      store.upsert({
        ...record({ label: "old " + i }, T0 + i),
        state: "confirmed",
        updatedAt: T0 + i,
      });
    }
    const inFlight = { ...record({ label: "in flight" }, T0 - 100), state: "pending", updatedAt: T0 - 100 };
    store.txs.push(inFlight); // oldest of all, must survive prune
    const removed = store.prune(3);
    assert.equal(removed, 7);
    assert.equal(store.all().length, 4);
    assert.ok(store.get(inFlight.id));
    assert.equal(store.all()[0].label, "old 9");
  });
});

/* Fake Freighter extension speaking the verified postMessage protocol. */
function fakeFreighterWindow(overrides = {}) {
  const listeners = new Set();
  const state = {
    address: "GAAA",
    networkPassphrase: TESTNET_PASSPHRASE,
    declineAccess: false,
    ...overrides,
  };
  const win = {
    freighter: true,
    location: { origin: "https://ghostproof.example" },
    addEventListener: (type, fn) => { if (type === "message") listeners.add(fn); },
    removeEventListener: (type, fn) => listeners.delete(fn),
    postMessage: (msg) => {
      if (msg.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      const reply = (data) => {
        const event = {
          source: win,
          data: { source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: msg.messageId, ...data },
        };
        queueMicrotask(() => listeners.forEach((fn) => fn(event)));
      };
      switch (msg.type) {
        case "REQUEST_CONNECTION_STATUS":
          reply({ isConnected: true });
          break;
        case "REQUEST_ACCESS":
          reply(state.declineAccess
            ? { publicKey: "", apiError: { code: -4, message: "User declined access" } }
            : { publicKey: state.address });
          break;
        case "REQUEST_PUBLIC_KEY":
          reply({ publicKey: state.address });
          break;
        case "REQUEST_NETWORK_DETAILS":
          reply({
            networkDetails: {
              network: state.networkPassphrase === TESTNET_PASSPHRASE ? "TESTNET" : "PUBLIC",
              networkUrl: "https://horizon-testnet.stellar.org",
              networkPassphrase: state.networkPassphrase,
              sorobanRpcUrl: "https://soroban-testnet.stellar.org",
            },
          });
          break;
        case "SUBMIT_TRANSACTION":
          win.lastSignRequest = msg;
          reply({ signedTransaction: "signed:" + msg.transactionXdr, signerAddress: state.address });
          break;
        default:
          reply({ apiError: { code: -1, message: "unknown type" } });
      }
    },
  };
  return { win, state };
}

describe("freighter module", () => {
  test("detect is safe with no window and with a silent window", async () => {
    assert.deepEqual(
      await detectFreighter({ window: null, timeoutMs: 10 }).catch(() => "threw"),
      // window: null falls back to globalThis window, absent in node
      { available: false, connected: false, via: null, reason: "no-window" }
    );
    const silent = {
      location: { origin: "https://x.example" },
      addEventListener: () => {},
      removeEventListener: () => {},
      postMessage: () => {},
    };
    const res = await detectFreighter({ window: silent, timeoutMs: 20 });
    assert.equal(res.available, false);
    assert.equal(res.reason, "timeout");
  });

  test("connect returns address and testnet details", async () => {
    const { win } = fakeFreighterWindow();
    const res = await connectFreighter({ window: win });
    assert.equal(res.address, "GAAA");
    assert.equal(res.networkPassphrase, TESTNET_PASSPHRASE);
    assert.equal(res.isTestnet, true);
  });

  test("declined access throws DECLINED", async () => {
    const { win } = fakeFreighterWindow({ declineAccess: true });
    await assert.rejects(
      connectFreighter({ window: win }),
      (err) => err.code === "DECLINED"
    );
  });

  test("sign refuses the wrong network before prompting", async () => {
    const { win } = fakeFreighterWindow({
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    await assert.rejects(
      signWithFreighter("xdr", "GAAA", { window: win }),
      (err) => err.code === "WRONG_NETWORK"
    );
    assert.equal(win.lastSignRequest, undefined);
  });

  test("sign sends testnet passphrase and accountToSign, checks signer", async () => {
    const { win } = fakeFreighterWindow();
    const res = await signWithFreighter("xdr", "GAAA", { window: win });
    assert.equal(res.signedTxXdr, "signed:xdr");
    assert.equal(win.lastSignRequest.networkPassphrase, TESTNET_PASSPHRASE);
    assert.equal(win.lastSignRequest.accountToSign, "GAAA");
    await assert.rejects(
      signWithFreighter("xdr", "GBBB", { window: win }),
      (err) => err.code === "SIGNER_MISMATCH"
    );
  });

  test("watch fires initial change, then disconnect when address vanishes", async () => {
    const { win, state } = fakeFreighterWindow();
    const events = [];
    const stop = watchFreighter((e) => events.push(e), {
      window: win, intervalMs: 5, timeoutMs: 50,
    });
    await new Promise((r) => setTimeout(r, 30));
    state.address = "";
    await new Promise((r) => setTimeout(r, 40));
    stop();
    assert.equal(events[0].type, "change");
    assert.equal(events[0].address, "GAAA");
    const disconnect = events.find((e) => e.type === "disconnect");
    assert.ok(disconnect);
    assert.equal(disconnect.previousAddress, "GAAA");
  });
});
