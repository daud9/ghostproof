/* GhostProof Freighter wallet identity. Testnet only.
 *
 * Verified against @stellar/freighter-api 6.0.2 source and bundle
 * (npm pack, 2026-12-26), because the obvious assumption is wrong:
 *
 * - The Freighter extension does NOT inject window.freighterApi.
 *   That global only exists if a page loads the freighter-api UMD
 *   bundle itself (exports.freighterApi). The extension sets
 *   window.freighter = true and answers window.postMessage requests.
 * - Request:  window.postMessage(
 *     { source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId, type, ... },
 *     window.location.origin)
 *   Response event: event.source === window,
 *     data.source === "FREIGHTER_EXTERNAL_MSG_RESPONSE",
 *     data.messagedId === messageId   (sic: "messagedId" in upstream)
 * - Types used here: REQUEST_CONNECTION_STATUS -> { isConnected },
 *   REQUEST_ACCESS -> { publicKey, apiError? },
 *   REQUEST_PUBLIC_KEY -> { publicKey, apiError? },
 *   REQUEST_NETWORK_DETAILS -> { networkDetails: { network, networkName,
 *     networkUrl, networkPassphrase, sorobanRpcUrl }, apiError? },
 *   SUBMIT_TRANSACTION { transactionXdr, networkPassphrase,
 *     accountToSign } -> { signedTransaction, signerAddress, apiError? }.
 *   apiError is { code, message }.
 * - Upstream only times out REQUEST_CONNECTION_STATUS and
 *   REQUEST_PUBLIC_KEY (2000 ms). Access and signing wait for the user,
 *   so this module also leaves them untimed unless opts.timeoutMs is set.
 * - @stellar/freighter-api 6.0.2 is deprecated upstream in favour of
 *   @stellar/varial-sdk, which is another reason not to add it as a
 *   dependency for five message types.
 *
 * Choice: speak the verified postMessage protocol directly, no new
 * dependency. If window.freighterApi with callable methods is present
 * (UMD bundle loaded by the page, or a future injection), it is used
 * instead, since it wraps the same protocol. Both paths are normalised
 * to the same return shapes and FreighterError codes.
 *
 * Every function accepts opts.window to inject a fake window in tests.
 * detectFreighter never throws. The others throw FreighterError with a
 * stable .code so the UI can show a clear message.
 */

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

export class FreighterError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "FreighterError";
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

const MSG_REQUEST = "FREIGHTER_EXTERNAL_MSG_REQUEST";
const MSG_RESPONSE = "FREIGHTER_EXTERNAL_MSG_RESPONSE";

function resolveWindow(opts) {
  if (opts && "window" in opts) return opts.window;
  return typeof window !== "undefined" ? window : null;
}

function apiOf(win) {
  const api = win && win.freighterApi;
  return api && typeof api === "object" ? api : null;
}

function withTimeout(promise, timeoutMs, makeError) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(makeError()), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/* One postMessage round trip to the extension content script. */
function sendToExtension(win, type, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const messageId = Date.now() + Math.random(); // upstream id scheme
    let timer = null;
    const cleanup = () => {
      win.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
    };
    const onMessage = (event) => {
      const data = event && event.data;
      if (!data || event.source !== win) return;
      if (data.source !== MSG_RESPONSE) return;
      const echoed = data.messagedId !== undefined ? data.messagedId : data.messageId;
      if (echoed !== messageId) return;
      cleanup();
      resolve(data);
    };
    win.addEventListener("message", onMessage, false);
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        cleanup();
        reject(new FreighterError(
          "TIMEOUT",
          "Freighter did not answer " + type + " within " + timeoutMs + " ms. " +
          "The extension may be locked, removed, or not installed."
        ));
      }, timeoutMs);
    }
    try {
      const origin = (win.location && win.location.origin) || "*";
      win.postMessage({ source: MSG_REQUEST, messageId, type, ...payload }, origin);
    } catch (err) {
      cleanup();
      reject(new FreighterError("NOT_INSTALLED", "Could not message the Freighter extension.", err));
    }
  });
}

function throwIfApiError(data, fallbackMessage) {
  const apiError = data && data.apiError;
  if (apiError) {
    const message = apiError.message || fallbackMessage;
    const declined = /declin|reject|denied|cancel/i.test(message);
    throw new FreighterError(declined ? "DECLINED" : "API_ERROR", message, apiError);
  }
}

/* Normalise a window.freighterApi style result: { ..., error? }. */
function throwIfLibError(result, fallbackMessage) {
  const error = result && result.error;
  if (error) {
    const message = error.message || String(error) || fallbackMessage;
    const declined = /declin|reject|denied|cancel/i.test(message);
    throw new FreighterError(declined ? "DECLINED" : "API_ERROR", message, error);
  }
}

function requireWindow(opts) {
  const win = resolveWindow(opts);
  if (!win) {
    throw new FreighterError("NOT_INSTALLED", "Freighter is only available in a browser window.");
  }
  return win;
}

/**
 * Is Freighter present? Never throws.
 * Returns { available, connected, via } where via is "freighterApi",
 * "extension", or null. available means we got an answer (or the
 * window.freighter flag); connected mirrors isConnected.
 */
export async function detectFreighter(opts = {}) {
  try {
    const win = resolveWindow(opts);
    if (!win) return { available: false, connected: false, via: null, reason: "no-window" };
    const timeoutMs = opts.timeoutMs ?? 2000;
    const api = apiOf(win);
    if (api && typeof api.isConnected === "function") {
      const res = await withTimeout(
        Promise.resolve().then(() => api.isConnected()),
        timeoutMs,
        () => new FreighterError("TIMEOUT", "Freighter isConnected timed out.")
      );
      const connected = !!(res && res.isConnected);
      return { available: connected, connected, via: "freighterApi" };
    }
    if (win.freighter === true) {
      return { available: true, connected: true, via: "extension" };
    }
    const data = await sendToExtension(win, "REQUEST_CONNECTION_STATUS", {}, timeoutMs);
    const connected = !!(data && data.isConnected);
    return { available: connected, connected, via: connected ? "extension" : null };
  } catch (err) {
    return {
      available: false,
      connected: false,
      via: null,
      reason: err && err.code === "TIMEOUT" ? "timeout" : "error",
    };
  }
}

async function requestAddress(win, opts) {
  const api = apiOf(win);
  if (api && typeof api.requestAccess === "function") {
    const res = await withTimeout(
      Promise.resolve().then(() => api.requestAccess()),
      opts.timeoutMs,
      () => new FreighterError("TIMEOUT", "Freighter access request timed out.")
    );
    throwIfLibError(res, "Freighter access was declined.");
    return res && res.address;
  }
  const data = await sendToExtension(win, "REQUEST_ACCESS", {}, opts.timeoutMs);
  throwIfApiError(data, "Freighter access was declined.");
  return data && data.publicKey;
}

async function readAddress(win, opts) {
  const api = apiOf(win);
  if (api && typeof api.getAddress === "function") {
    const res = await withTimeout(
      Promise.resolve().then(() => api.getAddress()),
      opts.timeoutMs ?? 2000,
      () => new FreighterError("TIMEOUT", "Freighter getAddress timed out.")
    );
    throwIfLibError(res, "Freighter did not return an address.");
    return res && res.address;
  }
  const data = await sendToExtension(
    win, "REQUEST_PUBLIC_KEY", {}, opts.timeoutMs ?? 2000
  );
  throwIfApiError(data, "Freighter did not return an address.");
  return data && data.publicKey;
}

/**
 * Current Freighter network. Throws FreighterError when absent.
 * Returns { network, networkUrl, networkPassphrase, sorobanRpcUrl, isTestnet }.
 */
export async function getFreighterNetwork(opts = {}) {
  const win = requireWindow(opts);
  const api = apiOf(win);
  let details;
  if (api && typeof api.getNetworkDetails === "function") {
    const res = await withTimeout(
      Promise.resolve().then(() => api.getNetworkDetails()),
      opts.timeoutMs,
      () => new FreighterError("TIMEOUT", "Freighter getNetworkDetails timed out.")
    );
    throwIfLibError(res, "Freighter did not return network details.");
    details = res || {};
  } else {
    const data = await sendToExtension(win, "REQUEST_NETWORK_DETAILS", {}, opts.timeoutMs);
    throwIfApiError(data, "Freighter did not return network details.");
    details = (data && data.networkDetails) || {};
  }
  const networkPassphrase = details.networkPassphrase || "";
  return {
    network: details.network || "",
    networkUrl: details.networkUrl || "",
    networkPassphrase,
    sorobanRpcUrl: details.sorobanRpcUrl || null,
    isTestnet: networkPassphrase === TESTNET_PASSPHRASE,
  };
}

/**
 * Ask the user to grant access, then read the network.
 * Returns { address, network, networkPassphrase, networkUrl,
 * sorobanRpcUrl, isTestnet }. Throws FreighterError with code
 * NOT_INSTALLED, DECLINED, TIMEOUT, or API_ERROR. Connecting on the
 * wrong network is not an error here; signing refuses instead, so the
 * UI can tell the user to switch Freighter to Testnet.
 */
export async function connectFreighter(opts = {}) {
  const win = requireWindow(opts);
  const detected = await detectFreighter({ ...opts, timeoutMs: opts.detectTimeoutMs ?? 2000 });
  if (!detected.available) {
    throw new FreighterError(
      "NOT_INSTALLED",
      "Freighter was not detected. Install the Freighter extension, unlock it, then try again."
    );
  }
  let address;
  try {
    address = await requestAddress(win, opts);
  } catch (err) {
    if (err instanceof FreighterError) throw err;
    throw new FreighterError("DECLINED", "Freighter access was declined or failed.", err);
  }
  if (!address) {
    throw new FreighterError("DECLINED", "Freighter returned no address. Access may have been declined.");
  }
  const net = await getFreighterNetwork(opts);
  return { address, ...net };
}

/**
 * Sign a transaction XDR with Freighter. Refuses before prompting when
 * Freighter is not on testnet, and refuses a signer that does not match
 * the expected address when one is given.
 * Returns { signedTxXdr, signerAddress }.
 */
export async function signWithFreighter(xdr, address, opts = {}) {
  if (!xdr || typeof xdr !== "string") {
    throw new FreighterError("BAD_XDR", "signWithFreighter needs a transaction XDR string.");
  }
  const win = requireWindow(opts);
  const net = await getFreighterNetwork({ ...opts, timeoutMs: opts.networkTimeoutMs ?? 3000 });
  if (net.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new FreighterError(
      "WRONG_NETWORK",
      "Freighter is on " + (net.network || "an unknown network") +
      ", not Stellar Testnet. Switch Freighter to Testnet and try again. Nothing was signed."
    );
  }
  const api = apiOf(win);
  let signedTxXdr;
  let signerAddress;
  try {
    if (api && typeof api.signTransaction === "function") {
      const res = await withTimeout(
        Promise.resolve().then(() =>
          api.signTransaction(xdr, { networkPassphrase: TESTNET_PASSPHRASE, address })
        ),
        opts.timeoutMs,
        () => new FreighterError("TIMEOUT", "Freighter signing timed out.")
      );
      throwIfLibError(res, "Freighter signing was declined.");
      signedTxXdr = res && res.signedTxXdr;
      signerAddress = res && res.signerAddress;
    } else {
      const data = await sendToExtension(win, "SUBMIT_TRANSACTION", {
        transactionXdr: xdr,
        networkPassphrase: TESTNET_PASSPHRASE,
        accountToSign: address,
      }, opts.timeoutMs);
      throwIfApiError(data, "Freighter signing was declined.");
      signedTxXdr = data && data.signedTransaction;
      signerAddress = data && data.signerAddress;
    }
  } catch (err) {
    if (err instanceof FreighterError) throw err;
    throw new FreighterError("DECLINED", "Freighter signing was declined or failed.", err);
  }
  if (!signedTxXdr) {
    throw new FreighterError("DECLINED", "Freighter returned no signed transaction. Signing may have been declined.");
  }
  if (address && signerAddress && signerAddress !== address) {
    throw new FreighterError(
      "SIGNER_MISMATCH",
      "Freighter signed with " + signerAddress + " but this action needs " + address +
      ". Switch the active Freighter account and try again."
    );
  }
  return { signedTxXdr, signerAddress: signerAddress || address || null };
}

/**
 * Poll address and network (Freighter has no change event; upstream
 * WatchWalletChanges polls every 3000 ms, same default here).
 * callback(event) with event.type one of:
 *   "change"     { address, network, networkPassphrase, isTestnet }
 *   "disconnect" { address: null, ... } after a previously seen wallet
 *                stops answering or returns no address
 *   "error"      { error } for a failed poll before any wallet was seen
 * The first successful read fires "change". Returns a stop function.
 */
export function watchFreighter(callback, opts = {}) {
  if (typeof callback !== "function") {
    throw new FreighterError("BAD_CALLBACK", "watchFreighter needs a callback function.");
  }
  const intervalMs = opts.intervalMs ?? 3000;
  const pollTimeoutMs = opts.timeoutMs ?? 2500;
  let stopped = false;
  let timer = null;
  let last = null; // last { address, network, networkPassphrase } seen
  let lastErrorCode = null; // dedupe repeated pre-connect errors

  const emit = (event) => {
    try { callback(event); } catch { /* a UI callback must not kill the watcher */ }
  };

  const poll = async () => {
    if (stopped) return;
    try {
      const win = requireWindow(opts);
      const address = await readAddress(win, { ...opts, timeoutMs: pollTimeoutMs });
      if (!address) throw new FreighterError("DECLINED", "Freighter returned no address.");
      const net = await getFreighterNetwork({ ...opts, timeoutMs: pollTimeoutMs });
      const current = {
        address,
        network: net.network,
        networkPassphrase: net.networkPassphrase,
      };
      const changed = !last ||
        last.address !== current.address ||
        last.network !== current.network ||
        last.networkPassphrase !== current.networkPassphrase;
      last = current;
      lastErrorCode = null;
      if (changed) {
        emit({ type: "change", ...current, isTestnet: net.isTestnet });
      }
    } catch (err) {
      if (last) {
        const previous = last;
        last = null;
        emit({
          type: "disconnect",
          address: null,
          network: "",
          networkPassphrase: "",
          isTestnet: false,
          previousAddress: previous.address,
          error: err,
        });
      } else if ((err && err.code) !== lastErrorCode) {
        lastErrorCode = err && err.code;
        emit({ type: "error", address: null, error: err });
      }
    } finally {
      if (!stopped) timer = setTimeout(poll, intervalMs);
    }
  };

  poll();
  return function stopWatchingFreighter() {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
