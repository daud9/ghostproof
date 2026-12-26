#!/usr/bin/env python3
"""Tests for the GhostProof MCP foundation.

Offline tests cover canonicalization, validation, mainnet and secret
refusal, StrKey and XDR helpers, the signing-request payload, and the
MCP stdio handshake. Network tests read live Stellar testnet and skip
when the RPC is unreachable (set GHOSTPROOF_MCP_NETWORK_TESTS=0 to skip
them explicitly). Nothing here signs or submits.

Run: python3 -m unittest mcp/test_mcp.py  (from the repo root)
 or: python3 mcp/test_mcp.py
"""

import base64
import hashlib
import json
import os
import struct
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ghostproof_mcp as g

PAYOUT = "GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO"
RESEARCHER = "GAEXDBTE3RQKNITD7WZ67JORDXULKFRSIHV7HTDVFJEF2LLEUZM4CQRR"
KNOWN_TX = "dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d"


def sample_report(**overrides):
    report = {
        "title": "  Arena drain allows unauthenticated withdrawal  ",
        "programId": 1,
        "severity": "High",
        "category": "authorization",
        "description": "The vulnerable arena vault withdraw function does not "
                       "require caller authorization, so any account can drain it.",
        "impact": "Full loss of vault deposits to an unauthenticated caller.",
        "reproduction": "1. Victim deposits.\r\n2. Attacker calls withdraw.\r3. Funds move.",
        "poc": "Arena drain transaction bound as proofHash.",
        "remediation": "Require caller authorization before withdrawal.",
        "evidence": "https://stellar.expert/explorer/testnet/tx/13801b32",
        "payoutAddress": PAYOUT,
        "contact": "researcher@example.com",
        "proofHash": "EEE1F17DB7BED5B676B91DB02D0402EC03FE8F81C56374F0090F6041B34E32B0",
    }
    report.update(overrides)
    return report


class CanonicalizationTests(unittest.TestCase):
    def test_known_vector(self):
        canonical, canonical_json, commitment = g.report_commitment(sample_report())
        expected_json = (
            '{"title":"Arena drain allows unauthenticated withdrawal",'
            '"programId":1,"severity":"high","category":"authorization",'
            '"description":"The vulnerable arena vault withdraw function does not '
            'require caller authorization, so any account can drain it.",'
            '"impact":"Full loss of vault deposits to an unauthenticated caller.",'
            '"reproduction":"1. Victim deposits.\\n2. Attacker calls withdraw.\\n3. Funds move.",'
            '"poc":"Arena drain transaction bound as proofHash.",'
            '"remediation":"Require caller authorization before withdrawal.",'
            '"evidence":"https://stellar.expert/explorer/testnet/tx/13801b32",'
            '"payoutAddress":"%s","contact":"researcher@example.com",'
            '"proofHash":"eee1f17db7bed5b676b91db02d0402ec03fe8f81c56374f0090f6041b34e32b0"}'
            % PAYOUT)
        self.assertEqual(canonical_json, expected_json)
        expected = hashlib.sha256(
            ("ghostproof-report-v1\n" + expected_json).encode("utf-8")).hexdigest()
        self.assertEqual(commitment, expected)
        self.assertEqual(list(canonical), g.REPORT_FIELDS)

    def test_trim_and_lf_normalization_idempotent(self):
        messy = sample_report(description="  line one\r\nline two  \n")
        clean = sample_report(description="line one\nline two")
        self.assertEqual(g.report_commitment(messy)[2],
                         g.report_commitment(clean)[2])

    def test_field_order_of_input_does_not_matter(self):
        report = sample_report()
        shuffled = dict(reversed(list(report.items())))
        self.assertEqual(g.report_commitment(report)[2],
                         g.report_commitment(shuffled)[2])

    def test_prepare_disclosure_plan(self):
        out = g.call_tool("prepare_disclosure", {"report": sample_report()})
        self.assertFalse(out["signed"])
        self.assertFalse(out["submitted"])
        plan = out["contract_call_plan"]
        self.assertEqual(plan["function"], "commit_case")
        self.assertEqual(plan["contract_id"], g.ESCROW_CONTRACT)
        args = {a["name"]: a["value"] for a in plan["args"]}
        self.assertEqual(args["report_hash"], out["commitment"])
        self.assertEqual(args["severity"], 2)
        self.assertEqual(args["payout_commit"], g.payout_commitment(PAYOUT))
        self.assertIn("no encrypted-report pointer field", plan["not_on_chain"])


class ValidationTests(unittest.TestCase):
    def assert_refused(self, report):
        with self.assertRaises(g.ToolError):
            g.report_commitment(report)

    def test_missing_field(self):
        report = sample_report()
        del report["impact"]
        self.assert_refused(report)

    def test_unknown_field(self):
        self.assert_refused(sample_report(extra="nope"))

    def test_bad_severity(self):
        self.assert_refused(sample_report(severity="severe"))

    def test_bad_program_id(self):
        for value in (0, -1, True, "1", 1.5):
            self.assert_refused(sample_report(programId=value))

    def test_bad_payout_checksum(self):
        bad = PAYOUT[:-1] + ("A" if PAYOUT[-1] != "A" else "B")
        self.assert_refused(sample_report(payoutAddress=bad))

    def test_contract_address_as_payout_refused(self):
        self.assert_refused(sample_report(payoutAddress=g.ESCROW_CONTRACT))

    def test_bad_proof_hash(self):
        self.assert_refused(sample_report(proofHash="xyz"))
        self.assert_refused(sample_report(proofHash="ab" * 31))

    def test_empty_text_field(self):
        self.assert_refused(sample_report(description="   \r\n "))

    def test_secret_key_refused_anywhere(self):
        secret = "S" + "A" * 55
        self.assert_refused(sample_report(contact=secret))
        with self.assertRaises(g.ToolError):
            g.call_tool("request_authorization", {
                "action": "escalate", "caller": secret, "case_id": 3})

    def test_mainnet_refused(self):
        self.assert_refused(sample_report(network="mainnet"))
        for name, inputs in [
            ("rpc_health", {"network": "mainnet"}),
            ("discover_programs", {"network": "mainnet"}),
            ("check_case", {"network": "mainnet", "case_id": 1}),
            ("tx_status", {"network": "mainnet", "hash": KNOWN_TX}),
            ("request_authorization", {"network": "mainnet", "action": "escalate",
                                       "caller": RESEARCHER, "case_id": 3}),
        ]:
            with self.assertRaises(g.ToolError, msg=name):
                g.call_tool(name, inputs)

    def test_signing_refused(self):
        with self.assertRaises(g.ToolError):
            g.call_tool("request_authorization", {
                "action": "escalate", "caller": RESEARCHER, "case_id": 3,
                "sign": True})


class StrKeyAndXdrTests(unittest.TestCase):
    def test_strkey_roundtrip(self):
        for address in (PAYOUT, RESEARCHER, g.ESCROW_CONTRACT, g.READ_SOURCE):
            version, payload = g.strkey_decode(address)
            self.assertEqual(len(payload), 32)
            self.assertEqual(g.strkey_encode(version, payload), address)

    def test_payout_commitment_matches_chain_case_1(self):
        # Case 1 on testnet: payout GCFU...WSXO, payout_commit ce5b...5a48.
        self.assertEqual(
            g.payout_commitment(PAYOUT),
            "ce5b5b193ad30c0d658d55c3d1f5e25f7ed787486edcc6761bae06226d765a48")

    def test_scval_decode_scalars(self):
        def xdr(raw):
            return base64.b64encode(raw).decode()
        self.assertEqual(g.decode_scval_xdr(xdr(struct.pack(">II", 3, 7))), 7)
        self.assertEqual(g.decode_scval_xdr(xdr(struct.pack(">IQ", 5, 9))), 9)
        self.assertTrue(g.decode_scval_xdr(xdr(struct.pack(">II", 0, 1))))
        self.assertIsNone(g.decode_scval_xdr(xdr(struct.pack(">I", 1))))
        # i128 -5: hi = -1, lo = 2**64 - 5
        raw = struct.pack(">IqQ", 10, -1, 2 ** 64 - 5)
        self.assertEqual(g.decode_scval_xdr(xdr(raw)), "-5")

    def test_scval_decode_map_vec_address_bytes(self):
        # Build a map {symbol "id": u64 1, symbol "who": address PAYOUT,
        #              symbol "hash": bytes 0xab*32, symbol "tiers": vec[i128 5]}
        def opaque(data):
            return struct.pack(">I", len(data)) + data + b"\x00" * ((4 - len(data) % 4) % 4)
        def symbol(text):
            return struct.pack(">I", 15) + opaque(text.encode())
        entries = b""
        entries += symbol("id") + g.scval_u64(1)
        entries += symbol("who") + g.scval_address(PAYOUT)
        entries += symbol("hash") + g.scval_bytes32("ab" * 32)
        vec = struct.pack(">III", 16, 1, 1) + struct.pack(">IqQ", 10, 0, 5)
        entries += symbol("tiers") + vec
        raw = struct.pack(">III", 17, 1, 4) + entries
        decoded = g.decode_scval_xdr(base64.b64encode(raw).decode())
        self.assertEqual(decoded, {"id": 1, "who": PAYOUT,
                                   "hash": "ab" * 32, "tiers": ["5"]})

    def test_simulation_envelope_shape(self):
        xdr = g.build_simulation_tx_xdr(
            RESEARCHER, g.ESCROW_CONTRACT, "escalate",
            [g.scval_address(RESEARCHER), g.scval_u64(3)])
        raw = base64.b64decode(xdr)
        self.assertEqual(struct.unpack(">I", raw[:4])[0], 2)  # ENVELOPE_TYPE_TX
        self.assertIn(b"escalate", raw)
        self.assertEqual(struct.unpack(">I", raw[-4:])[0], 0)  # no signatures


class AuthorizationTests(unittest.TestCase):
    def test_commit_case_payload(self):
        out = g.call_tool("request_authorization", {
            "action": "commit_case", "researcher": RESEARCHER, "program_id": 1,
            "report_hash": "ab" * 32, "proof_hash": "cd" * 32,
            "severity": "high", "payout_address": PAYOUT})
        self.assertFalse(out["signed"])
        self.assertIn("refused", out["signing"])
        request = out["signing_request"]
        self.assertTrue(request["requires_human_wallet"])
        self.assertEqual(request["signer"], RESEARCHER)
        args = {a["name"]: a["value"] for a in request["args"]}
        self.assertEqual(args["payout_commit"], g.payout_commitment(PAYOUT))
        self.assertEqual(args["severity"], 2)
        self.assertIn("Not signable as-is", request["simulation_tx_note"])

    def test_escalate_payload(self):
        out = g.call_tool("request_authorization", {
            "action": "escalate", "caller": RESEARCHER, "case_id": 3})
        self.assertEqual(out["signing_request"]["function"], "escalate")
        self.assertNotIn("deadline_check", out)

    def test_bad_action(self):
        with self.assertRaises(g.ToolError):
            g.call_tool("request_authorization", {"action": "file_case"})


class ManifestTests(unittest.TestCase):
    def test_tools_json_matches_code(self):
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools.json")
        with open(path, encoding="utf-8") as handle:
            manifest = json.load(handle)
        self.assertEqual(manifest, g.tools_manifest())
        self.assertEqual([t["name"] for t in manifest["tools"]],
                         ["rpc_health", "discover_programs", "check_case",
                          "prepare_disclosure", "request_authorization", "tx_status"])


class McpStdioTests(unittest.TestCase):
    def run_server(self, messages):
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "ghostproof_mcp.py")
        proc = subprocess.run(
            [sys.executable, script, "serve"],
            input="\n".join(json.dumps(m) for m in messages) + "\n",
            capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]

    def test_initialize_list_and_prepare_call(self):
        replies = self.run_server([
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                        "clientInfo": {"name": "test", "version": "0"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": {"name": "prepare_disclosure",
                        "arguments": {"report": sample_report()}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call",
             "params": {"name": "rpc_health",
                        "arguments": {"network": "mainnet"}}},
        ])
        self.assertEqual(len(replies), 4)
        self.assertEqual(replies[0]["result"]["serverInfo"]["name"], "ghostproof")
        names = [t["name"] for t in replies[1]["result"]["tools"]]
        self.assertIn("prepare_disclosure", names)
        self.assertFalse(replies[2]["result"]["isError"])
        structured = replies[2]["result"]["structuredContent"]
        self.assertEqual(structured["commitment"],
                         g.report_commitment(sample_report())[2])
        self.assertTrue(replies[3]["result"]["isError"])
        self.assertIn("mainnet", replies[3]["result"]["content"][0]["text"])


@unittest.skipIf(os.environ.get("GHOSTPROOF_MCP_NETWORK_TESTS") == "0",
                 "network tests disabled by GHOSTPROOF_MCP_NETWORK_TESTS=0")
class LiveTestnetTests(unittest.TestCase):
    """Real reads against https://soroban-testnet.stellar.org.
    Skipped, not failed, when the RPC is unreachable."""

    def call_or_skip(self, name, inputs):
        try:
            return g.call_tool(name, inputs)
        except (g.RpcError, OSError) as exc:
            self.skipTest("testnet RPC unreachable: %s" % exc)

    def test_rpc_health(self):
        out = self.call_or_skip("rpc_health", {})
        self.assertEqual(out["passphrase"], g.TESTNET_PASSPHRASE)
        self.assertEqual(out["health_status"], "healthy")
        self.assertGreater(out["latest_ledger"], 0)

    def test_discover_programs(self):
        out = self.call_or_skip("discover_programs", {"start_id": 1, "limit": 2})
        self.assertGreaterEqual(out["program_count"], 2)
        self.assertEqual(out["returned"], 2)
        self.assertEqual(out["programs"][0]["id"], 1)
        self.assertIn("cases_total", out["programs"][0])

    def test_check_case_1(self):
        out = self.call_or_skip("check_case", {"case_id": 1})
        self.assertEqual(out["case"]["id"], 1)
        self.assertEqual(out["case"]["payout"], PAYOUT)
        self.assertEqual(out["case"]["payout_commit"], g.payout_commitment(PAYOUT))
        self.assertEqual(out["status_name"], "Paid")
        self.assertEqual(out["tranches_paid"], 2)

    def test_tx_status_known_hash(self):
        out = self.call_or_skip("tx_status", {"hash": KNOWN_TX})
        self.assertEqual(out["status"], "SUCCESS")
        self.assertEqual(out["ledger"], 6347135)


if __name__ == "__main__":
    unittest.main(verbosity=2)
