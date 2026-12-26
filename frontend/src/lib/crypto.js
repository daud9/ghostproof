// GhostProof crypto and disclosure report module.
//
// Fixes audit defects D1 (no real report content, no encryption, report hash
// fabricated from a template string) and D2 (secret keys stored in plaintext).
// Vanilla JS ESM on WebCrypto only, so the same code runs in the browser and
// in Node 20+ (globalThis.crypto.subtle) for tests. No dependencies.
//
// Nothing in this module logs passphrases, keys, or plaintext.

const subtle = () => {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new Error("WebCrypto subtle is not available in this environment");
  return s;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const DEFAULT_PBKDF2_ITERATIONS = 210000;
export const VAULT_ALG = "PBKDF2-SHA256+AES-256-GCM";
export const REPORT_ENVELOPE_ALG = "ECDH-P256+HKDF-SHA256+AES-256-GCM";
export const COMMITMENT_PREFIX = "ghostproof-report-v1\n";
const HKDF_INFO = encoder.encode("ghostproof-report-v1");

// ---------------------------------------------------------------------------
// Base64 helpers (browser and Node safe, chunked to avoid call stack limits)
// ---------------------------------------------------------------------------

function bytesToB64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function b64ToBytes(b64) {
  if (typeof b64 !== "string" || b64.length === 0) {
    throw new Error("expected a non-empty base64 string");
  }
  let binary;
  try {
    binary = atob(b64);
  } catch {
    throw new Error("invalid base64 data");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function requirePassphrase(passphrase) {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("passphrase must be a non-empty string");
  }
}

// ---------------------------------------------------------------------------
// Passphrase vault: PBKDF2-SHA256 -> AES-256-GCM (audit defect D2)
// ---------------------------------------------------------------------------

/**
 * Derive a non-extractable AES-256-GCM key from a passphrase.
 * @param {string} passphrase
 * @param {string} saltB64 base64 salt (16+ random bytes recommended)
 * @param {number} [iterations] PBKDF2 iteration count, default 210000
 * @returns {Promise<CryptoKey>} non-extractable key for encrypt/decrypt
 */
export async function deriveKey(passphrase, saltB64, iterations = DEFAULT_PBKDF2_ITERATIONS) {
  requirePassphrase(passphrase);
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error("iterations must be a positive integer");
  }
  const salt = b64ToBytes(saltB64);
  const baseKey = await subtle().importKey(
    "raw",
    encoder.encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return subtle().deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false, // non-extractable: the derived key can never be exported
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypt a string under a passphrase with a fresh random salt and IV.
 * @returns {Promise<{v:1, alg:string, iter:number, salt:string, iv:string, ct:string}>}
 *   salt, iv and ct are base64. Safe to store (for example in localStorage).
 */
export async function encryptWithPassphrase(plaintextString, passphrase) {
  requirePassphrase(passphrase);
  if (typeof plaintextString !== "string") {
    throw new Error("plaintext must be a string");
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const iter = DEFAULT_PBKDF2_ITERATIONS;
  const key = await deriveKey(passphrase, bytesToB64(salt), iter);
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintextString),
  );
  return {
    v: 1,
    alg: VAULT_ALG,
    iter,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct)),
  };
}

/**
 * Decrypt a blob produced by encryptWithPassphrase.
 * Throws on a wrong passphrase or corrupted/tampered data (AES-GCM auth).
 * @returns {Promise<string>}
 */
export async function decryptWithPassphrase(blob, passphrase) {
  requirePassphrase(passphrase);
  if (!blob || typeof blob !== "object") throw new Error("encrypted blob must be an object");
  if (blob.v !== 1) throw new Error("unsupported encrypted blob version: " + blob.v);
  if (blob.alg !== undefined && blob.alg !== VAULT_ALG) {
    throw new Error("unsupported encrypted blob algorithm: " + blob.alg);
  }
  const iter = blob.iter === undefined ? DEFAULT_PBKDF2_ITERATIONS : blob.iter;
  const key = await deriveKey(passphrase, blob.salt, iter);
  let plain;
  try {
    plain = await subtle().decrypt(
      { name: "AES-GCM", iv: b64ToBytes(blob.iv) },
      key,
      b64ToBytes(blob.ct),
    );
  } catch {
    throw new Error("decryption failed: wrong passphrase or corrupted data");
  }
  return decoder.decode(plain);
}

/** Encrypt a JSON-serializable object (for example the demo wallet vault). */
export async function encryptVault(object, passphrase) {
  return encryptWithPassphrase(JSON.stringify(object), passphrase);
}

/** Decrypt a vault blob back to the original object. Throws on wrong passphrase. */
export async function decryptVault(blob, passphrase) {
  const text = await decryptWithPassphrase(blob, passphrase);
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------
// Report recipient keys: ECDH P-256 (audit defect D1, confidential reports)
// ---------------------------------------------------------------------------

/**
 * Generate an extractable ECDH P-256 keypair for report encryption.
 * The program publishes the public JWK; only the private JWK holder can read
 * reports encrypted to it. Extractable so the owner can back the key up.
 * @returns {Promise<CryptoKeyPair>}
 */
export async function generateReportKeypair() {
  return subtle().generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"],
  );
}

function pickKey(keyOrPair, which) {
  if (keyOrPair && typeof keyOrPair === "object" && keyOrPair[which]) {
    return keyOrPair[which];
  }
  return keyOrPair;
}

/** Export a public key (CryptoKey or keypair) as a minimal shareable JWK. */
export async function exportPublicKeyJwk(keyOrPair) {
  const jwk = await subtle().exportKey("jwk", pickKey(keyOrPair, "publicKey"));
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

/** Export a private key (CryptoKey or keypair) as a JWK. Treat as a secret. */
export async function exportPrivateKeyJwk(keyOrPair) {
  const jwk = await subtle().exportKey("jwk", pickKey(keyOrPair, "privateKey"));
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d };
}

/** Import a recipient public JWK. Accepts a CryptoKey unchanged. */
export async function importPublicKeyJwk(jwk) {
  if (jwk && typeof jwk === "object" && jwk.type === "public") return jwk;
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("recipient public key must be an EC P-256 JWK with x and y");
  }
  return subtle().importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
}

/** Import a private JWK. Accepts a CryptoKey unchanged. */
export async function importPrivateKeyJwk(jwk) {
  if (jwk && typeof jwk === "object" && jwk.type === "private") return jwk;
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y || !jwk.d) {
    throw new Error("private key must be an EC P-256 JWK with x, y and d");
  }
  return subtle().importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"],
  );
}

async function hybridAesKey(privateKey, publicKey, salt, usages) {
  const shared = await subtle().deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const hkdfKey = await subtle().importKey("raw", shared, { name: "HKDF" }, false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: HKDF_INFO },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * Encrypt a report object to a recipient public JWK.
 * Hybrid scheme: fresh ephemeral ECDH P-256 keypair per report, shared secret
 * through HKDF-SHA256 (random salt, info "ghostproof-report-v1"), AES-256-GCM.
 * @returns {Promise<{v:1, alg:string, epk:object, salt:string, iv:string, ct:string}>}
 *   epk is the ephemeral public JWK; salt, iv, ct are base64.
 */
export async function encryptReportForRecipient(reportObject, recipientPublicJwk) {
  const recipientKey = await importPublicKeyJwk(recipientPublicJwk);
  const ephemeral = await generateReportKeypair();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await hybridAesKey(ephemeral.privateKey, recipientKey, salt, ["encrypt"]);
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(reportObject)),
  );
  return {
    v: 1,
    alg: REPORT_ENVELOPE_ALG,
    epk: await exportPublicKeyJwk(ephemeral),
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct)),
  };
}

/**
 * Decrypt a report envelope with the recipient private JWK.
 * Throws if the key is wrong or the envelope was tampered with.
 * @returns {Promise<object>} the original report object
 */
export async function decryptReport(envelope, privateJwk) {
  if (!envelope || typeof envelope !== "object") throw new Error("envelope must be an object");
  if (envelope.v !== 1) throw new Error("unsupported envelope version: " + envelope.v);
  if (envelope.alg !== undefined && envelope.alg !== REPORT_ENVELOPE_ALG) {
    throw new Error("unsupported envelope algorithm: " + envelope.alg);
  }
  const privateKey = await importPrivateKeyJwk(privateJwk);
  const ephemeralPublic = await importPublicKeyJwk(envelope.epk);
  const key = await hybridAesKey(
    privateKey,
    ephemeralPublic,
    b64ToBytes(envelope.salt),
    ["decrypt"],
  );
  let plain;
  try {
    plain = await subtle().decrypt(
      { name: "AES-GCM", iv: b64ToBytes(envelope.iv) },
      key,
      b64ToBytes(envelope.ct),
    );
  } catch {
    throw new Error("report decryption failed: wrong key or corrupted envelope");
  }
  return JSON.parse(decoder.decode(plain));
}

// ---------------------------------------------------------------------------
// Canonical report, commitment, validation (audit defect D1)
// ---------------------------------------------------------------------------

/**
 * The exact content fields bound by the report commitment, in fixed order.
 *
 * createdAt is deliberately EXCLUDED, along with any other field not listed
 * here (id, status, caseId, tx hashes, UI state). The commitment must verify
 * later from the disclosed report content alone: if a timestamp or workflow
 * field were bound, re-exporting the same report would change the hash and
 * break duplicate priority and on-chain report_hash verification. Only what
 * the researcher actually disclosed is committed.
 */
export const REPORT_FIELDS = [
  "title",
  "programId",
  "severity",
  "category",
  "description",
  "impact",
  "reproduction",
  "poc",
  "remediation",
  "evidence",
  "payoutAddress",
  "contact",
  "proofHash",
];

function normString(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .normalize("NFC")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function normInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value).trim();
  if (/^-?\d+$/.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n)) return n;
  }
  return text;
}

/**
 * Deterministic canonical JSON for a report: fixed field order (REPORT_FIELDS),
 * strings NFC-normalized with line endings normalized to \n and outer
 * whitespace trimmed, evidence kept as an ordered array of trimmed non-empty
 * strings, programId and severity normalized to integers when numeric,
 * payoutAddress uppercased, proofHash lowercased. Missing string fields
 * become "", missing evidence becomes [], missing integers become null, so
 * the same content canonicalizes identically however it was assembled.
 * @returns {string}
 */
export function canonicalReport(report) {
  const r = report && typeof report === "object" ? report : {};
  const evidence = Array.isArray(r.evidence)
    ? r.evidence.map(normString).filter((entry) => entry.length > 0)
    : [];
  const canonical = {
    title: normString(r.title),
    programId: normInteger(r.programId),
    severity: normInteger(r.severity),
    category: normString(r.category),
    description: normString(r.description),
    impact: normString(r.impact),
    reproduction: normString(r.reproduction),
    poc: normString(r.poc),
    remediation: normString(r.remediation),
    evidence,
    payoutAddress: normString(r.payoutAddress).toUpperCase(),
    contact: normString(r.contact),
    proofHash: normString(r.proofHash).toLowerCase(),
  };
  return JSON.stringify(canonical);
}

/**
 * SHA-256 commitment to a report, as lowercase hex. This is the value that
 * belongs in the on-chain report_hash: it binds the exact disclosed content
 * (see REPORT_FIELDS) without revealing it.
 * Preimage: "ghostproof-report-v1\n" + canonicalReport(report)
 * @returns {Promise<string>} 64 hex characters
 */
export async function reportCommitment(report) {
  const digest = await subtle().digest(
    "SHA-256",
    encoder.encode(COMMITMENT_PREFIX + canonicalReport(report)),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

/**
 * Validate a report before filing.
 * @returns {string[]} human-readable errors; empty array means valid.
 * Rules: title at least 8 chars, description at least 40, impact at least 20,
 * reproduction at least 20, category required, severity an integer 0 to 3,
 * payoutAddress a Stellar G address (56 chars, base32). Lengths are measured
 * after trimming, matching canonicalReport.
 */
export function validateReport(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    return ["report must be an object"];
  }
  const errors = [];
  if (normString(report.title).length < 8) {
    errors.push("title is required and must be at least 8 characters");
  }
  if (normString(report.description).length < 40) {
    errors.push("description is required and must be at least 40 characters");
  }
  if (normString(report.impact).length < 20) {
    errors.push("impact is required and must be at least 20 characters");
  }
  if (normString(report.reproduction).length < 20) {
    errors.push("reproduction is required and must be at least 20 characters");
  }
  if (normString(report.category).length === 0) {
    errors.push("category is required");
  }
  const severity = normInteger(report.severity);
  if (!Number.isInteger(severity) || severity < 0 || severity > 3) {
    errors.push("severity must be an integer between 0 and 3");
  }
  if (!STELLAR_ADDRESS_RE.test(normString(report.payoutAddress))) {
    errors.push("payoutAddress must be a Stellar G address (56 characters, base32)");
  }
  if (report.evidence !== undefined && !Array.isArray(report.evidence)) {
    errors.push("evidence must be an array of strings");
  } else if (
    Array.isArray(report.evidence) &&
    report.evidence.some((entry) => typeof entry !== "string")
  ) {
    errors.push("evidence must be an array of strings");
  }
  const proofHash = normString(report.proofHash);
  if (proofHash.length > 0 && !SHA256_HEX_RE.test(proofHash)) {
    errors.push("proofHash must be a SHA-256 hex string (64 hex characters)");
  }
  return errors;
}
