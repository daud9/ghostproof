// Tests for frontend/src/lib/crypto.js (audit defects D1 and D2).
// Run: cd frontend && node --test test/crypto.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  deriveKey,
  encryptWithPassphrase,
  decryptWithPassphrase,
  encryptVault,
  decryptVault,
  generateReportKeypair,
  exportPublicKeyJwk,
  exportPrivateKeyJwk,
  importPublicKeyJwk,
  importPrivateKeyJwk,
  encryptReportForRecipient,
  decryptReport,
  canonicalReport,
  reportCommitment,
  validateReport,
  REPORT_FIELDS,
} from "../src/lib/crypto.js";

// Pattern-valid Stellar address shape: G plus 55 base32 chars (56 total).
// validateReport checks the pattern only, not the StrKey checksum.
const PAYOUT = "G" + "A".repeat(55);

function sampleReport(overrides = {}) {
  return {
    title: "Vault drain via missing caller check",
    programId: 7,
    severity: 2,
    category: "authorization",
    description:
      "The withdraw entry point never checks that the caller owns the shares being redeemed, so any account can redeem another account's position in full.",
    impact: "An attacker can drain the entire vault balance to their own account.",
    reproduction:
      "Fund a victim position, then call withdraw with the victim as owner from an unrelated attacker account and observe the payout.",
    poc: "stellar contract invoke withdraw --owner VICTIM --caller ATTACKER",
    remediation: "Require caller authorization and check share ownership before payout.",
    evidence: ["tx hash abc123", "https://example.invalid/proof"],
    payoutAddress: PAYOUT,
    contact: "researcher@example.invalid",
    proofHash: "a".repeat(64),
    createdAt: "2026-12-26T10:00:00Z",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Passphrase vault (D2)
// ---------------------------------------------------------------------------

test("vault roundtrip preserves the object and leaks no plaintext", async () => {
  const vault = { wallets: [{ role: "researcher", secret: "SDEMOSECRETVALUE" }], v: 1 };
  const blob = await encryptVault(vault, "correct horse battery staple");
  assert.equal(blob.v, 1);
  assert.equal(blob.alg, "PBKDF2-SHA256+AES-256-GCM");
  assert.equal(blob.iter, 210000);
  assert.ok(blob.salt && blob.iv && blob.ct);
  assert.ok(!JSON.stringify(blob).includes("SDEMOSECRETVALUE"));
  assert.deepEqual(await decryptVault(blob, "correct horse battery staple"), vault);
});

test("passphrase string roundtrip", async () => {
  const blob = await encryptWithPassphrase("hello ghostproof", "passphrase-one");
  assert.equal(await decryptWithPassphrase(blob, "passphrase-one"), "hello ghostproof");
});

test("wrong passphrase throws", async () => {
  const blob = await encryptVault({ secret: 1 }, "right-passphrase");
  await assert.rejects(decryptVault(blob, "wrong-passphrase"), /wrong passphrase/);
});

test("tampered ciphertext throws", async () => {
  const blob = await encryptWithPassphrase("integrity matters", "passphrase-one");
  const raw = Buffer.from(blob.ct, "base64");
  raw[0] ^= 0xff;
  const tampered = { ...blob, ct: raw.toString("base64") };
  await assert.rejects(decryptWithPassphrase(tampered, "passphrase-one"), /wrong passphrase/);
});

test("each encryption uses a unique salt and IV", async () => {
  const a = await encryptWithPassphrase("same plaintext", "passphrase-one");
  const b = await encryptWithPassphrase("same plaintext", "passphrase-one");
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
  assert.equal(Buffer.from(a.salt, "base64").length, 16);
  assert.equal(Buffer.from(a.iv, "base64").length, 12);
});

test("deriveKey returns a non-extractable AES-256-GCM key", async () => {
  const salt = Buffer.from(new Uint8Array(16).fill(7)).toString("base64");
  const key = await deriveKey("passphrase-one", salt);
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, "AES-GCM");
  assert.equal(key.algorithm.length, 256);
  await assert.rejects(crypto.subtle.exportKey("raw", key));
});

// ---------------------------------------------------------------------------
// Report hybrid encryption (D1)
// ---------------------------------------------------------------------------

test("report hybrid encryption roundtrip via exported JWKs", async () => {
  const recipient = await generateReportKeypair();
  const publicJwk = await exportPublicKeyJwk(recipient);
  const privateJwk = await exportPrivateKeyJwk(recipient);
  assert.equal(publicJwk.kty, "EC");
  assert.equal(publicJwk.crv, "P-256");
  assert.ok(publicJwk.x && publicJwk.y);
  assert.equal(publicJwk.d, undefined);
  assert.ok(privateJwk.d);

  const report = sampleReport();
  const envelope = await encryptReportForRecipient(report, publicJwk);
  assert.equal(envelope.v, 1);
  assert.equal(envelope.alg, "ECDH-P256+HKDF-SHA256+AES-256-GCM");
  assert.ok(envelope.epk.x && envelope.epk.y);
  assert.equal(envelope.epk.d, undefined);
  assert.ok(envelope.salt && envelope.iv && envelope.ct);
  assert.ok(!JSON.stringify(envelope).includes("Vault drain"));

  assert.deepEqual(await decryptReport(envelope, privateJwk), report);
});

test("imported JWKs re-export to the same key material", async () => {
  const pair = await generateReportKeypair();
  const publicJwk = await exportPublicKeyJwk(pair);
  const privateJwk = await exportPrivateKeyJwk(pair);
  assert.deepEqual(await exportPublicKeyJwk(await importPublicKeyJwk(publicJwk)), publicJwk);
  assert.deepEqual(await exportPrivateKeyJwk(await importPrivateKeyJwk(privateJwk)), privateJwk);
});

test("wrong recipient key throws", async () => {
  const recipient = await generateReportKeypair();
  const stranger = await generateReportKeypair();
  const envelope = await encryptReportForRecipient(
    sampleReport(),
    await exportPublicKeyJwk(recipient),
  );
  await assert.rejects(
    decryptReport(envelope, await exportPrivateKeyJwk(stranger)),
    /wrong key/,
  );
});

test("tampered report envelope throws", async () => {
  const recipient = await generateReportKeypair();
  const envelope = await encryptReportForRecipient(
    sampleReport(),
    await exportPublicKeyJwk(recipient),
  );
  const raw = Buffer.from(envelope.ct, "base64");
  raw[raw.length - 1] ^= 0xff;
  await assert.rejects(
    decryptReport({ ...envelope, ct: raw.toString("base64") }, await exportPrivateKeyJwk(recipient)),
    /wrong key/,
  );
});

test("each report envelope uses a fresh ephemeral key", async () => {
  const recipient = await generateReportKeypair();
  const publicJwk = await exportPublicKeyJwk(recipient);
  const a = await encryptReportForRecipient(sampleReport(), publicJwk);
  const b = await encryptReportForRecipient(sampleReport(), publicJwk);
  assert.notEqual(a.epk.x, b.epk.x);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

// ---------------------------------------------------------------------------
// Canonical report and commitment (D1)
// ---------------------------------------------------------------------------

test("canonicalReport uses fixed field order and excludes createdAt", () => {
  const parsed = JSON.parse(canonicalReport(sampleReport({ status: "open", id: 42 })));
  assert.deepEqual(Object.keys(parsed), REPORT_FIELDS);
  assert.equal(parsed.createdAt, undefined);
  assert.equal(parsed.status, undefined);
  assert.equal(parsed.id, undefined);
});

test("commitment is stable across key order, whitespace, CRLF and createdAt", async () => {
  const base = sampleReport();
  const reordered = {};
  for (const key of Object.keys(base).reverse()) reordered[key] = base[key];
  const messy = {
    ...reordered,
    title: "  " + base.title + "  \n",
    description: "\r\n" + base.description.replace(/ /g, " ") + "\r\n",
    reproduction: base.reproduction.replace(/, /g, ",\r\n"),
    severity: "2",
    programId: "7",
    evidence: ["  tx hash abc123 ", "https://example.invalid/proof\n", ""],
    payoutAddress: " " + PAYOUT + " ",
    proofHash: "A".repeat(64),
    createdAt: "2030-01-01T00:00:00Z",
  };
  // Note: reproduction line break insertion changes content, so compare the
  // whitespace-trimmed variant without that edit for the equality claim.
  const trimmedOnly = { ...messy, reproduction: "  " + base.reproduction + "\r\n" };
  assert.equal(canonicalReport(trimmedOnly), canonicalReport(base));
  assert.equal(await reportCommitment(trimmedOnly), await reportCommitment(base));
  assert.notEqual(await reportCommitment(messy), await reportCommitment(base));
});

test("commitment matches an independent SHA-256 of the documented preimage", async () => {
  const report = sampleReport();
  const expected = createHash("sha256")
    .update("ghostproof-report-v1\n" + canonicalReport(report), "utf8")
    .digest("hex");
  const commitment = await reportCommitment(report);
  assert.match(commitment, /^[0-9a-f]{64}$/);
  assert.equal(commitment, expected);
});

test("commitment changes when content changes", async () => {
  const base = await reportCommitment(sampleReport());
  assert.notEqual(await reportCommitment(sampleReport({ title: "A different title here" })), base);
  assert.notEqual(await reportCommitment(sampleReport({ severity: 3 })), base);
  assert.notEqual(await reportCommitment(sampleReport({ payoutAddress: "G" + "B".repeat(55) })), base);
  assert.notEqual(
    await reportCommitment(
      sampleReport({ evidence: ["https://example.invalid/proof", "tx hash abc123"] }),
    ),
    base,
  );
});

// ---------------------------------------------------------------------------
// validateReport
// ---------------------------------------------------------------------------

test("validateReport accepts a complete report", () => {
  assert.deepEqual(validateReport(sampleReport()), []);
  assert.deepEqual(validateReport(sampleReport({ severity: 0 })), []);
  assert.deepEqual(validateReport(sampleReport({ severity: 3 })), []);
});

test("validateReport rejects missing and too-short text fields", () => {
  const errors = validateReport({});
  assert.ok(errors.some((e) => e.startsWith("title")));
  assert.ok(errors.some((e) => e.startsWith("description")));
  assert.ok(errors.some((e) => e.startsWith("impact")));
  assert.ok(errors.some((e) => e.startsWith("reproduction")));
  assert.ok(errors.some((e) => e.startsWith("category")));
  assert.ok(errors.some((e) => e.startsWith("severity")));
  assert.ok(errors.some((e) => e.startsWith("payoutAddress")));

  assert.ok(validateReport(sampleReport({ title: "short" })).some((e) => e.startsWith("title")));
  assert.ok(
    validateReport(sampleReport({ title: "  padded  " })).some((e) => e.startsWith("title")),
  );
  assert.ok(
    validateReport(sampleReport({ description: "too short" })).some((e) =>
      e.startsWith("description"),
    ),
  );
  assert.ok(
    validateReport(sampleReport({ impact: "small" })).some((e) => e.startsWith("impact")),
  );
  assert.ok(
    validateReport(sampleReport({ reproduction: "run it" })).some((e) =>
      e.startsWith("reproduction"),
    ),
  );
  assert.ok(
    validateReport(sampleReport({ category: "   " })).some((e) => e.startsWith("category")),
  );
});

test("validateReport rejects out-of-range severity", () => {
  for (const severity of [-1, 4, 1.5, "high", null, undefined]) {
    assert.ok(
      validateReport(sampleReport({ severity })).some((e) => e.startsWith("severity")),
      "severity " + severity + " should fail",
    );
  }
});

test("validateReport rejects malformed payout addresses", () => {
  const bad = [
    "",
    "G" + "A".repeat(54), // 55 chars, too short
    "G" + "A".repeat(56), // 57 chars, too long
    "S" + "A".repeat(55), // secret key prefix, not a G address
    "g" + "A".repeat(55), // lowercase
    "G" + "A".repeat(54) + "1", // 1 is not in the base32 alphabet
    "G" + "A".repeat(54) + "8", // 8 is not in the base32 alphabet
    "G" + "A".repeat(54) + "0", // 0 is not in the base32 alphabet
  ];
  for (const payoutAddress of bad) {
    assert.ok(
      validateReport(sampleReport({ payoutAddress })).some((e) =>
        e.startsWith("payoutAddress"),
      ),
      "address " + payoutAddress + " should fail",
    );
  }
  assert.deepEqual(validateReport(sampleReport({ payoutAddress: "G" + "Z27".repeat(18) + "Z" })), []);
});

test("validateReport rejects non-object reports and bad optional fields", () => {
  assert.deepEqual(validateReport(null), ["report must be an object"]);
  assert.deepEqual(validateReport("nope"), ["report must be an object"]);
  assert.ok(
    validateReport(sampleReport({ evidence: "not-an-array" })).some((e) =>
      e.startsWith("evidence"),
    ),
  );
  assert.ok(
    validateReport(sampleReport({ proofHash: "xyz" })).some((e) => e.startsWith("proofHash")),
  );
});
