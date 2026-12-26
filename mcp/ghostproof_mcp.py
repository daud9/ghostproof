#!/usr/bin/env python3
"""GhostProof MCP foundation: real testnet reads, local prepare, no signing.

What is real here (stdlib only, no stellar CLI, no SDK):
  - Soroban RPC reads over HTTPS (urllib): getHealth, getNetwork,
    getLatestLedger, getTransaction, and simulateTransaction with a
    hand-built minimal XDR transaction envelope for read-only contract
    calls (program_count, get_program, get_case). Return values are
    decoded from SCVal XDR by the parser in this file.
  - The canonical report commitment calculator matching the frontend
    spec: sha256("ghostproof-report-v1\\n" + canonical JSON).
  - A signing-request payload builder for a human wallet.
  - A minimal MCP stdio server (initialize, ping, tools/list, tools/call).

What this never does: hold keys, sign, submit transactions, or touch
mainnet. Filing and escalation require a human wallet to rebuild the
transaction with a real sequence number, simulate, assemble, and sign.
Stellar testnet only; demo funds have no real value.
"""

import argparse
import base64
import gzip
import hashlib
import http.client
import json
import os
import re
import struct
import sys
import urllib.error
import urllib.request
import zlib

VERSION = "0.2.0"
NETWORK = "testnet"
TESTNET_PASSPHRASE = "Test SDF Network ; September 2015"
DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org"
ESCROW_CONTRACT = "CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC"
# Read-only simulation source account (from frontend/src/config.json).
# Simulation does not sign and does not consume its sequence number.
READ_SOURCE = "GC3V2Q3F4BYB6K4JTZE6CB26PIDK6HMKQ33OZDMNUGUEB7GOXOZR3WS4"
EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/"

SEVERITIES = ["low", "medium", "high", "critical"]
STATUS_NAMES = [
    "Committed", "Acknowledged", "Triaged", "Escalated", "Approved",
    "Tranche 1 paid", "Paid", "Rejected", "Duplicate", "Disclosed", "Closed",
]
BOND_STATE_NAMES = ["Held", "Refunded", "Slashed"]
REPORT_FIELDS = [
    "title", "programId", "severity", "category", "description", "impact",
    "reproduction", "poc", "remediation", "evidence", "payoutAddress",
    "contact", "proofHash",
]
HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")
SECRET_KEY = re.compile(r"^S[A-Z2-7]{55}$")


class ToolError(Exception):
    """Validation or refusal error shown to the caller as JSON."""


class RpcError(Exception):
    """Soroban RPC transport or protocol error."""


# --------------------------------------------------------------------------
# StrKey (base32 + version byte + CRC16-XMODEM), account G... / contract C...
# --------------------------------------------------------------------------

def _crc16(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def strkey_decode(address, expect_prefix=None):
    """Return (version_byte, 32-byte payload) or raise ToolError."""
    if not isinstance(address, str):
        raise ToolError("address must be a string")
    address = address.strip()
    if SECRET_KEY.match(address):
        raise ToolError("secret keys are refused: this tool never accepts or holds keys")
    if len(address) != 56 or not re.fullmatch(r"[A-Z2-7]{56}", address):
        raise ToolError("invalid Stellar address: %r" % address[:60])
    if expect_prefix and not address.startswith(expect_prefix):
        raise ToolError("address must start with %s: %s" % (expect_prefix, address))
    try:
        raw = base64.b32decode(address)
    except Exception:
        raise ToolError("invalid Stellar address encoding: %s" % address)
    if len(raw) != 35:
        raise ToolError("invalid Stellar address length: %s" % address)
    version, payload, checksum = raw[0], raw[1:33], raw[33:35]
    if _crc16(raw[:33]).to_bytes(2, "little") != checksum:
        raise ToolError("Stellar address checksum mismatch: %s" % address)
    expected_version = {"G": 48, "C": 16}.get(address[0])
    if expected_version is None or version != expected_version:
        raise ToolError("unsupported Stellar address type: %s" % address)
    return version, payload


def strkey_encode(version, payload):
    raw = bytes([version]) + payload
    raw += _crc16(raw).to_bytes(2, "little")
    return base64.b32encode(raw).decode().rstrip("=")


def validate_account(address, field="address"):
    try:
        strkey_decode(address, expect_prefix="G")
    except ToolError as exc:
        raise ToolError("%s: %s" % (field, exc))
    return address.strip()


def refuse_secrets(value, path="input"):
    if isinstance(value, str) and SECRET_KEY.match(value.strip()):
        raise ToolError("secret keys are refused at %s: this tool never accepts or holds keys" % path)
    if isinstance(value, dict):
        for key, item in value.items():
            refuse_secrets(item, "%s.%s" % (path, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            refuse_secrets(item, "%s[%d]" % (path, index))


def check_network(network):
    if network is None:
        return NETWORK
    if network != NETWORK:
        raise ToolError(
            "network %r refused: GhostProof MCP is Stellar testnet only, "
            "mainnet is never accepted" % network)
    return NETWORK


# --------------------------------------------------------------------------
# Minimal XDR encode (simulateTransaction envelope + SCVal args)
# --------------------------------------------------------------------------

def _u32(n):
    return struct.pack(">I", n)


def _i64(n):
    return struct.pack(">q", n)


def _u64(n):
    return struct.pack(">Q", n)


def _opaque(data):
    return _u32(len(data)) + data + b"\x00" * ((4 - len(data) % 4) % 4)


def scval_u32(n):
    return _u32(3) + _u32(n)


def scval_u64(n):
    return _u32(5) + _u64(n)


def scval_bytes32(hex_string):
    return _u32(13) + _opaque(bytes.fromhex(hex_string))


def sc_address_xdr(address):
    """SCAddress XDR for a G... account or C... contract address."""
    version, payload = strkey_decode(address)
    if version == 48:  # account: switch 0, PublicKey switch 0, ed25519 key
        return _u32(0) + _u32(0) + payload
    return _u32(1) + payload  # contract


def scval_address(address):
    return _u32(18) + sc_address_xdr(address)


def payout_commitment(payout_address):
    """Contract hash_address: sha256 of the payout address ScVal XDR.

    Verified against case 1 on chain: payout
    GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO commits to
    ce5b5b193ad30c0d658d55c3d1f5e25f7ed787486edcc6761bae06226d765a48.
    """
    return hashlib.sha256(scval_address(payout_address)).hexdigest()


def build_simulation_tx_xdr(source_account, contract_id, function_name, arg_scvals):
    """Unsigned TransactionEnvelope XDR for simulateTransaction.

    Sequence number is 0 and there are no signatures or auth entries.
    This is a simulation and planning artifact only. It is not signable
    as-is: a human wallet must rebuild with a real sequence number,
    simulate, assemble the Soroban footprint and auth, then sign.
    """
    _, source_payload = strkey_decode(source_account, expect_prefix="G")
    operation = _u32(0)                       # no per-operation source
    operation += _u32(24)                     # INVOKE_HOST_FUNCTION
    operation += _u32(0)                      # HOST_FUNCTION_TYPE_INVOKE_CONTRACT
    operation += sc_address_xdr(contract_id)  # contract address
    operation += _opaque(function_name.encode())  # SCSymbol function name
    operation += _u32(len(arg_scvals)) + b"".join(arg_scvals)
    operation += _u32(0)                      # auth entries: none
    tx = _u32(0) + source_payload             # MuxedAccount ed25519
    tx += _u32(100000)                        # fee (simulation only)
    tx += _i64(0)                             # sequence number placeholder
    tx += _u32(0)                             # preconditions: none
    tx += _u32(0)                             # memo: none
    tx += _u32(1) + operation                 # one operation
    tx += _u32(0)                             # tx ext: v0
    envelope = _u32(2) + tx + _u32(0)         # ENVELOPE_TYPE_TX, no signatures
    return base64.b64encode(envelope).decode()


# --------------------------------------------------------------------------
# SCVal XDR decode (contract return values)
# --------------------------------------------------------------------------

class _Reader:
    def __init__(self, data):
        self.data = data
        self.pos = 0

    def take(self, count):
        chunk = self.data[self.pos:self.pos + count]
        if len(chunk) != count:
            raise RpcError("truncated SCVal XDR")
        self.pos += count
        return chunk

    def u32(self):
        return struct.unpack(">I", self.take(4))[0]

    def i32(self):
        return struct.unpack(">i", self.take(4))[0]

    def u64(self):
        return struct.unpack(">Q", self.take(8))[0]

    def i64(self):
        return struct.unpack(">q", self.take(8))[0]

    def opaque(self):
        length = self.u32()
        data = self.take(length)
        self.take((4 - length % 4) % 4)
        return data


def _decode_address(reader):
    switch = reader.u32()
    if switch == 0:  # account
        key_type = reader.u32()
        if key_type != 0:
            raise RpcError("unsupported account key type %d" % key_type)
        return strkey_encode(48, reader.take(32))
    if switch == 1:  # contract
        return strkey_encode(16, reader.take(32))
    raise RpcError("unsupported SCAddress type %d" % switch)


def decode_scval_xdr(base64_xdr):
    """Decode one SCVal to JSON-safe Python values.

    128-bit integers become decimal strings (JSON numbers cannot hold
    them exactly in every client). Bytes become lowercase hex. Maps
    with symbol or string keys become objects.
    """
    reader = _Reader(base64.b64decode(base64_xdr))
    value = _decode_scval(reader)
    if reader.pos != len(reader.data):
        raise RpcError("trailing bytes in SCVal XDR")
    return value


def _decode_scval(reader):
    switch = reader.u32()
    if switch == 0:    # bool
        return bool(reader.u32())
    if switch == 1:    # void
        return None
    if switch == 2:    # error
        error_type = reader.u32()
        code = reader.u32() if error_type == 0 else None
        return {"error_type": error_type, "code": code}
    if switch == 3:
        return reader.u32()
    if switch == 4:
        return reader.i32()
    if switch == 5:
        return reader.u64()
    if switch == 6:
        return reader.i64()
    if switch in (7, 8):  # timepoint, duration
        return reader.u64()
    if switch == 9:    # u128
        return str((reader.u64() << 64) | reader.u64())
    if switch == 10:   # i128
        return str((reader.i64() << 64) | reader.u64())
    if switch == 11:   # u256
        value = 0
        for _ in range(4):
            value = (value << 64) | reader.u64()
        return str(value)
    if switch == 12:   # i256
        value = reader.i64()
        for _ in range(3):
            value = (value << 64) | reader.u64()
        return str(value)
    if switch == 13:   # bytes
        return reader.opaque().hex()
    if switch in (14, 15):  # string, symbol
        return reader.opaque().decode("utf-8", "replace")
    if switch == 16:   # vec (optional array)
        if reader.u32() == 0:
            return None
        return [_decode_scval(reader) for _ in range(reader.u32())]
    if switch == 17:   # map (optional array of key/val entries)
        if reader.u32() == 0:
            return None
        result = {}
        for _ in range(reader.u32()):
            key = _decode_scval(reader)
            result[str(key)] = _decode_scval(reader)
        return result
    if switch == 18:   # address
        return _decode_address(reader)
    raise RpcError("unsupported SCVal type %d" % switch)


# --------------------------------------------------------------------------
# Soroban RPC client (urllib, gzip, salvage of truncated large replies)
# --------------------------------------------------------------------------

class RpcClient:
    def __init__(self, url=None, timeout=20):
        self.url = url or os.environ.get("GHOSTPROOF_RPC_URL") or DEFAULT_RPC_URL
        self.timeout = timeout
        self._id = 0

    def _post(self, method, params):
        """Return (decoded_text, truncated_flag). Retries transport errors.

        Some egress proxies truncate large gzip replies and drop the
        tail; the partial gzip stream usually still decompresses to the
        full JSON, so IncompleteRead is salvaged before retrying.
        """
        self._id += 1
        body = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            body["params"] = params
        payload = json.dumps(body).encode()
        last_error = None
        for _attempt in range(3):
            request = urllib.request.Request(
                self.url, data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Accept-Encoding": "gzip",
                    # The public RPC returns 403 to the default urllib agent.
                    "User-Agent": "ghostproof-mcp/" + VERSION,
                })
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    raw = response.read()
                    encoding = response.headers.get("Content-Encoding")
                return self._decode_body(raw, encoding), False
            except http.client.IncompleteRead as exc:
                text = self._decode_body(exc.partial, "gzip")
                if text:
                    return text, True
                last_error = exc
            except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
                last_error = exc
        raise RpcError("RPC %s failed after retries: %s" % (method, last_error))

    @staticmethod
    def _decode_body(raw, encoding):
        if not raw:
            return ""
        if encoding == "gzip" or raw[:2] == b"\x1f\x8b":
            try:
                raw = gzip.decompress(raw)
            except Exception:
                try:
                    raw = zlib.decompressobj(31).decompress(raw)
                except Exception:
                    return ""
        return raw.decode("utf-8", "replace")

    def call(self, method, params=None):
        text, truncated = self._post(method, params)
        try:
            data = json.loads(text)
        except ValueError:
            raise RpcError("RPC %s returned truncated or invalid JSON (%d bytes)"
                           % (method, len(text)))
        if "error" in data:
            raise RpcError("RPC %s error: %s" % (method, json.dumps(data["error"])[:300]))
        result = data.get("result")
        if truncated and isinstance(result, dict):
            result = dict(result)
            result["_transport_truncated_salvaged"] = True
        return result

    def call_salvage_scalars(self, method, params, fields):
        """For huge replies (getLatestLedger metadata): parse if possible,
        else extract the named scalar fields from the reply prefix."""
        text, truncated = self._post(method, params)
        try:
            data = json.loads(text)
            if "error" in data:
                raise RpcError("RPC %s error: %s" % (method, json.dumps(data["error"])[:300]))
            return data.get("result") or {}, truncated
        except ValueError:
            result = {}
            for field in fields:
                if field == "id":  # ledger id is 64 hex; skip the JSON-RPC id
                    match = re.search(r'"id"\s*:\s*"([0-9a-f]{64})"', text)
                    if match:
                        result[field] = match.group(1)
                    continue
                match = re.search(r'"%s"\s*:\s*("(?:[^"\\]*)"|[0-9]+|true|false)' % field, text)
                if match:
                    result[field] = json.loads(match.group(1))
            if not result:
                raise RpcError("RPC %s reply truncated before any usable field" % method)
            return result, True

    def verify_testnet(self):
        network = self.call("getNetwork")
        passphrase = (network or {}).get("passphrase")
        if passphrase != TESTNET_PASSPHRASE:
            raise ToolError(
                "RPC endpoint is not Stellar testnet (passphrase %r); refused" % passphrase)
        return network

    def simulate_read(self, contract_id, function_name, arg_scvals):
        tx_xdr = build_simulation_tx_xdr(READ_SOURCE, contract_id, function_name, arg_scvals)
        result = self.call("simulateTransaction", {"transaction": tx_xdr})
        if not isinstance(result, dict):
            raise RpcError("simulateTransaction returned no result")
        if result.get("error"):
            raise RpcError("simulation of %s failed: %s"
                           % (function_name, str(result["error"])[:300]))
        results = result.get("results") or []
        if not results or "xdr" not in results[0]:
            raise RpcError("simulation of %s returned no value" % function_name)
        return decode_scval_xdr(results[0]["xdr"]), result.get("latestLedger")


# --------------------------------------------------------------------------
# Canonical report commitment (frontend spec)
# --------------------------------------------------------------------------

def _normalize_text(value, field):
    if not isinstance(value, str):
        raise ToolError("%s must be a string" % field)
    return value.replace("\r\n", "\n").replace("\r", "\n").strip()


def canonical_report(report):
    """Validate a report dict and return (canonical_dict, canonical_json).

    Fixed field order, trimmed strings, LF line endings, severity and
    proofHash lowercased, programId an integer. Canonical JSON has no
    spaces and does not escape non-ASCII, matching JSON.stringify.
    """
    if not isinstance(report, dict):
        raise ToolError("report must be a JSON object")
    refuse_secrets(report, "report")
    unknown = sorted(set(report) - set(REPORT_FIELDS) - {"network"})
    if unknown:
        raise ToolError("unknown report fields: %s" % ", ".join(unknown))
    missing = [field for field in REPORT_FIELDS if field not in report]
    if missing:
        raise ToolError("missing report fields: %s" % ", ".join(missing))
    check_network(report.get("network"))

    canonical = {}
    for field in REPORT_FIELDS:
        value = report[field]
        if field == "programId":
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise ToolError("programId must be an integer of 1 or more")
            canonical[field] = value
        elif field == "severity":
            text = _normalize_text(value, field).lower()
            if text not in SEVERITIES:
                raise ToolError("severity must be one of: %s" % ", ".join(SEVERITIES))
            canonical[field] = text
        elif field == "payoutAddress":
            canonical[field] = validate_account(_normalize_text(value, field), field)
        elif field == "proofHash":
            text = _normalize_text(value, field).lower()
            if not HEX64.match(text):
                raise ToolError("proofHash must be 64 hex characters (sha256 of the proof tx hash bytes or the arena proof digest used by the frontend)")
            canonical[field] = text
        else:
            text = _normalize_text(value, field)
            if not text:
                raise ToolError("%s must not be empty" % field)
            if len(text) > 20000:
                raise ToolError("%s is too long (20000 character limit)" % field)
            canonical[field] = text
    if len(canonical["title"]) > 200:
        raise ToolError("title is too long (200 character limit)")
    canonical_json = json.dumps(canonical, ensure_ascii=False, separators=(",", ":"))
    return canonical, canonical_json


def report_commitment(report):
    canonical, canonical_json = canonical_report(report)
    digest = hashlib.sha256(
        ("ghostproof-report-v1\n" + canonical_json).encode("utf-8")).hexdigest()
    return canonical, canonical_json, digest


# --------------------------------------------------------------------------
# Tools. Each takes (inputs dict, rpc client) and returns a JSON dict.
# --------------------------------------------------------------------------

def tool_rpc_health(inputs, rpc):
    check_network(inputs.get("network"))
    network = rpc.verify_testnet()
    health = rpc.call("getHealth") or {}
    latest, truncated = rpc.call_salvage_scalars(
        "getLatestLedger", None,
        ["id", "protocolVersion", "sequence", "closeTime"])
    return {
        "tool": "rpc_health",
        "network": NETWORK,
        "rpc_url": rpc.url,
        "passphrase": network.get("passphrase"),
        "protocol_version": network.get("protocolVersion"),
        "health_status": health.get("status"),
        "latest_ledger": latest.get("sequence", health.get("latestLedger")),
        "latest_ledger_close_time": int(latest.get("closeTime") or health.get("latestLedgerCloseTime") or 0) or None,
        "latest_ledger_id": latest.get("id"),
        "oldest_ledger": health.get("oldestLedger"),
        "ledger_retention_window": health.get("ledgerRetentionWindow"),
        "get_latest_ledger_reply_truncated": truncated,
        "note": "Real RPC reads. getLatestLedger carries large metadata XDR that some proxies truncate; scalar fields are salvaged and flagged, never invented.",
    }


def tool_discover_programs(inputs, rpc):
    check_network(inputs.get("network"))
    rpc.verify_testnet()
    start_id = inputs.get("start_id", 1)
    limit = inputs.get("limit", 10)
    if isinstance(start_id, bool) or not isinstance(start_id, int) or start_id < 1:
        raise ToolError("start_id must be an integer of 1 or more")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 25:
        raise ToolError("limit must be an integer between 1 and 25")
    count, latest_ledger = rpc.simulate_read(ESCROW_CONTRACT, "program_count", [])
    programs = []
    for program_id in range(start_id, min(start_id + limit, count + 1)):
        try:
            program, _ = rpc.simulate_read(
                ESCROW_CONTRACT, "get_program", [scval_u64(program_id)])
            programs.append(program)
        except RpcError as exc:
            programs.append({"id": program_id, "error": str(exc)})
    next_start = start_id + len(programs)
    return {
        "tool": "discover_programs",
        "network": NETWORK,
        "contract_id": ESCROW_CONTRACT,
        "program_count": count,
        "start_id": start_id,
        "returned": len(programs),
        "next_start_id": next_start if next_start <= count else None,
        "latest_ledger": latest_ledger,
        "programs": programs,
        "note": "Real read-only simulation against the deployed testnet escrow. Amounts are stroops; 128-bit values are decimal strings. Ghost counters are raw contract counters, no score is computed here.",
    }


def tool_check_case(inputs, rpc):
    check_network(inputs.get("network"))
    case_id = inputs.get("case_id")
    if isinstance(case_id, bool) or not isinstance(case_id, int) or case_id < 1:
        raise ToolError("case_id must be an integer of 1 or more")
    rpc.verify_testnet()
    case, latest_ledger = rpc.simulate_read(
        ESCROW_CONTRACT, "get_case", [scval_u64(case_id)])
    health = rpc.call("getHealth") or {}
    ledger_time = health.get("latestLedgerCloseTime")
    result = {
        "tool": "check_case",
        "network": NETWORK,
        "contract_id": ESCROW_CONTRACT,
        "case_id": case_id,
        "latest_ledger": latest_ledger,
        "ledger_close_time": int(ledger_time) if ledger_time else None,
        "case": case,
    }
    if isinstance(case, dict):
        status = case.get("status")
        severity = case.get("severity")
        bond_state = case.get("bond_state")
        result["status_name"] = STATUS_NAMES[status] if isinstance(status, int) and 0 <= status < len(STATUS_NAMES) else None
        result["severity_name"] = SEVERITIES[severity] if isinstance(severity, int) and 0 <= severity < len(SEVERITIES) else None
        result["bond_state_name"] = BOND_STATE_NAMES[bond_state] if isinstance(bond_state, int) and 0 <= bond_state < len(BOND_STATE_NAMES) else None
        result["auditor_approvals_count"] = len(case.get("auditor_approvals") or [])
        result["tranches_paid"] = int(bool(case.get("tranche1_paid"))) + int(bool(case.get("tranche2_paid")))
        if ledger_time:
            now = int(ledger_time)
            result["deadline_seconds_remaining"] = {
                name: (case.get(name) - now if isinstance(case.get(name), int) else None)
                for name in ("ack_by", "triage_by", "decide_by", "disclose_by")
            }
    result["note"] = "Real read-only simulation. Nothing was signed or submitted."
    return result


def tool_prepare_disclosure(inputs, rpc):
    report = inputs.get("report", inputs)
    canonical, canonical_json, commitment = report_commitment(report)
    severity_u32 = SEVERITIES.index(canonical["severity"])
    warnings = []
    if len(canonical["description"]) < 50:
        warnings.append("description is under 50 characters; programs usually need more detail")
    if len(canonical["reproduction"]) < 30:
        warnings.append("reproduction is under 30 characters; include exact steps")
    return {
        "tool": "prepare_disclosure",
        "network": NETWORK,
        "signed": False,
        "submitted": False,
        "commitment": commitment,
        "report_hash": commitment,
        "canonicalization": "sha256(\"ghostproof-report-v1\\n\" + canonical JSON), fixed field order %s, trimmed, LF normalized, severity and proofHash lowercased, no-space JSON, UTF-8"
                            % ",".join(REPORT_FIELDS),
        "canonical_json": canonical_json,
        "warnings": warnings,
        "contract_call_plan": {
            "contract_id": ESCROW_CONTRACT,
            "function": "commit_case",
            "args": [
                {"name": "researcher", "type": "address", "value": "<researcher G address, the signer>"},
                {"name": "program_id", "type": "u64", "value": canonical["programId"]},
                {"name": "report_hash", "type": "bytes32", "value": commitment},
                {"name": "proof_hash", "type": "bytes32", "value": canonical["proofHash"]},
                {"name": "severity", "type": "u32", "value": severity_u32,
                 "label": canonical["severity"]},
                {"name": "payout", "type": "address", "value": canonical["payoutAddress"]},
                {"name": "payout_commit", "type": "bytes32",
                 "value": payout_commitment(canonical["payoutAddress"])},
            ],
            "effects_on_chain": [
                "researcher authorization required",
                "duplicate priority checked by (program_id, report_hash); a later duplicate is marked Duplicate with duplicate_of set",
                "proof_hash replay rejected if already used by any case",
                "bounty amount reserved from the program pool at the severity tier; bond taken from the researcher at the program bond_amount",
                "acknowledgement, triage, decision and disclosure deadlines start at commit time",
            ],
            "not_on_chain": "The deployed contract has no encrypted-report pointer field and it is unchanged by this upgrade. The report text and any encrypted copy stay local or exported by the researcher and are shared off chain. Only the commitment hash above goes on chain.",
        },
        "next_step": "Pass this plan to request_authorization, then a human wallet signs. This tool never signs.",
    }


def _require_hex64(value, field):
    if not isinstance(value, str) or not HEX64.match(value.strip()):
        raise ToolError("%s must be 64 hex characters" % field)
    return value.strip().lower()


def tool_request_authorization(inputs, rpc):
    check_network(inputs.get("network"))
    refuse_secrets(inputs)
    if inputs.get("sign") or inputs.get("private_key") or inputs.get("secret"):
        raise ToolError("signing is refused: this tool never holds keys or signs. "
                        "A human wallet must sign.")
    action = inputs.get("action")
    if action == "commit_case":
        researcher = validate_account(inputs.get("researcher") or "", "researcher")
        payout = validate_account(inputs.get("payout_address") or "", "payout_address")
        program_id = inputs.get("program_id")
        if isinstance(program_id, bool) or not isinstance(program_id, int) or program_id < 1:
            raise ToolError("program_id must be an integer of 1 or more")
        report_hash = _require_hex64(inputs.get("report_hash"), "report_hash")
        proof_hash = _require_hex64(inputs.get("proof_hash"), "proof_hash")
        severity = inputs.get("severity")
        if isinstance(severity, str):
            severity = severity.strip().lower()
            if severity not in SEVERITIES:
                raise ToolError("severity must be one of: %s" % ", ".join(SEVERITIES))
            severity_u32 = SEVERITIES.index(severity)
        elif isinstance(severity, int) and not isinstance(severity, bool) and 0 <= severity <= 3:
            severity_u32 = severity
            severity = SEVERITIES[severity]
        else:
            raise ToolError("severity must be low, medium, high, critical, or 0 to 3")
        commit = payout_commitment(payout)
        args = [
            {"name": "researcher", "type": "address", "value": researcher},
            {"name": "program_id", "type": "u64", "value": program_id},
            {"name": "report_hash", "type": "bytes32", "value": report_hash},
            {"name": "proof_hash", "type": "bytes32", "value": proof_hash},
            {"name": "severity", "type": "u32", "value": severity_u32, "label": severity},
            {"name": "payout", "type": "address", "value": payout},
            {"name": "payout_commit", "type": "bytes32", "value": commit},
        ]
        arg_scvals = [scval_address(researcher), scval_u64(program_id),
                      scval_bytes32(report_hash), scval_bytes32(proof_hash),
                      scval_u32(severity_u32), scval_address(payout),
                      scval_bytes32(commit)]
        signer = researcher
        function = "commit_case"
    elif action == "escalate":
        caller = validate_account(inputs.get("caller") or "", "caller")
        case_id = inputs.get("case_id")
        if isinstance(case_id, bool) or not isinstance(case_id, int) or case_id < 1:
            raise ToolError("case_id must be an integer of 1 or more")
        args = [
            {"name": "caller", "type": "address", "value": caller},
            {"name": "case_id", "type": "u64", "value": case_id},
        ]
        arg_scvals = [scval_address(caller), scval_u64(case_id)]
        signer = caller
        function = "escalate"
    else:
        raise ToolError("action must be commit_case or escalate")

    result = {
        "tool": "request_authorization",
        "network": NETWORK,
        "network_passphrase": TESTNET_PASSPHRASE,
        "signed": False,
        "submitted": False,
        "signing": "refused: this tool never holds keys or signs",
        "signing_request": {
            "contract_id": ESCROW_CONTRACT,
            "function": function,
            "args": args,
            "signer": signer,
            "requires_human_wallet": True,
            "simulation_tx_xdr_base64": build_simulation_tx_xdr(
                signer, ESCROW_CONTRACT, function, arg_scvals),
            "simulation_tx_note": "Unsigned planning envelope with sequence number 0, no auth entries, no footprint. Not signable as-is. The human wallet rebuilds with the real sequence number, simulates, assembles, shows the signer the contract, function and amounts, then signs.",
            "next_steps": [
                "Human reviews contract, function, arguments and signer in their wallet (Freighter or the app demo wallet).",
                "Wallet simulates against testnet RPC and surfaces any contract error before signing.",
                "Human signs and submits; then tx_status reads the result by hash.",
            ],
        },
    }
    if action == "escalate" and inputs.get("verify_deadline"):
        checked = tool_check_case({"case_id": inputs["case_id"]}, rpc)
        result["deadline_check"] = {
            "status_name": checked.get("status_name"),
            "deadline_seconds_remaining": checked.get("deadline_seconds_remaining"),
            "note": "Escalation only succeeds on chain after a missed acknowledgement, triage, or decision deadline and before a terminal state. The contract is the judge; simulation in the wallet will reject early escalation.",
        }
    return result


def tool_tx_status(inputs, rpc):
    check_network(inputs.get("network"))
    tx_hash = _require_hex64(inputs.get("hash"), "hash")
    rpc.verify_testnet()
    result = rpc.call("getTransaction", {"hash": tx_hash}) or {}
    output = {
        "tool": "tx_status",
        "network": NETWORK,
        "hash": tx_hash,
        "status": result.get("status"),
        "ledger": result.get("ledger"),
        "created_at": result.get("createdAt"),
        "application_order": result.get("applicationOrder"),
        "fee_bump": result.get("feeBump"),
        "latest_ledger": result.get("latestLedger"),
        "explorer_url": EXPLORER_TX + tx_hash,
        "note": "Real getTransaction read. Envelope and result XDR are not echoed; open the explorer link for full detail.",
    }
    return_value = result.get("returnValue")
    if return_value:
        try:
            output["return_value"] = decode_scval_xdr(return_value)
        except Exception as exc:
            output["return_value_error"] = str(exc)
    return output


TOOLS = {
    "rpc_health": {
        "description": "Real Soroban RPC health and network check on Stellar testnet: getHealth, getNetwork (passphrase verified as testnet), getLatestLedger scalar fields. Signs nothing.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {"network": {"type": "string", "enum": ["testnet"],
                                       "description": "Only testnet is accepted. Mainnet is refused."}},
        },
        "handler": tool_rpc_health,
    },
    "discover_programs": {
        "description": "Read program_count and get_program for a page of program ids from the deployed testnet escrow via read-only simulateTransaction. Returns raw program state and ghost counters. Signs nothing.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "network": {"type": "string", "enum": ["testnet"]},
                "start_id": {"type": "integer", "minimum": 1, "default": 1},
                "limit": {"type": "integer", "minimum": 1, "maximum": 25, "default": 10},
            },
        },
        "handler": tool_discover_programs,
    },
    "check_case": {
        "description": "Read one case with get_case via read-only simulateTransaction: status, deadlines and seconds remaining at the latest ledger close, auditor approvals, tranches paid, proof and report hashes, seat signer. Signs nothing.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "network": {"type": "string", "enum": ["testnet"]},
                "case_id": {"type": "integer", "minimum": 1},
            },
            "required": ["case_id"],
        },
        "handler": tool_check_case,
    },
    "prepare_disclosure": {
        "description": "Validate a full report and compute the canonical commitment sha256(\"ghostproof-report-v1\\n\" + canonical JSON, fixed field order, trimmed, LF normalized). Returns the commitment and the exact commit_case call plan. Local only: signs nothing, submits nothing, report text stays with the caller.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "network": {"type": "string", "enum": ["testnet"]},
                "report": {
                    "type": "object", "additionalProperties": False,
                    "properties": {
                        "title": {"type": "string", "maxLength": 200},
                        "programId": {"type": "integer", "minimum": 1},
                        "severity": {"type": "string", "enum": SEVERITIES},
                        "category": {"type": "string"},
                        "description": {"type": "string"},
                        "impact": {"type": "string"},
                        "reproduction": {"type": "string"},
                        "poc": {"type": "string"},
                        "remediation": {"type": "string"},
                        "evidence": {"type": "string"},
                        "payoutAddress": {"type": "string",
                                          "description": "Stellar testnet G address, checksum validated."},
                        "contact": {"type": "string"},
                        "proofHash": {"type": "string", "pattern": "^[0-9a-fA-F]{64}$"},
                    },
                    "required": REPORT_FIELDS,
                },
            },
            "required": ["report"],
        },
        "handler": tool_prepare_disclosure,
    },
    "request_authorization": {
        "description": "Build a signing request payload for a human wallet for commit_case or escalate: contract, function, typed arguments, signer, and an unsigned simulation envelope. Refuses to sign, refuses secret keys, refuses mainnet. A human wallet rebuilds, simulates, and signs.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "network": {"type": "string", "enum": ["testnet"]},
                "action": {"type": "string", "enum": ["commit_case", "escalate"]},
                "researcher": {"type": "string", "description": "commit_case signer G address."},
                "program_id": {"type": "integer", "minimum": 1},
                "report_hash": {"type": "string", "pattern": "^[0-9a-fA-F]{64}$"},
                "proof_hash": {"type": "string", "pattern": "^[0-9a-fA-F]{64}$"},
                "severity": {"description": "low, medium, high, critical, or 0 to 3."},
                "payout_address": {"type": "string"},
                "caller": {"type": "string", "description": "escalate signer G address, anyone may call after a missed deadline."},
                "case_id": {"type": "integer", "minimum": 1},
                "verify_deadline": {"type": "boolean", "default": False,
                                    "description": "escalate only: also read the case and report deadline state."},
            },
            "required": ["action"],
        },
        "handler": tool_request_authorization,
    },
    "tx_status": {
        "description": "Real getTransaction read by hash on Stellar testnet: status, ledger, creation time, decoded return value when present, explorer link. Signs nothing.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "network": {"type": "string", "enum": ["testnet"]},
                "hash": {"type": "string", "pattern": "^[0-9a-fA-F]{64}$"},
            },
            "required": ["hash"],
        },
        "handler": tool_tx_status,
    },
}


def call_tool(name, inputs, rpc=None):
    if name not in TOOLS:
        raise ToolError("unknown tool: %s" % name)
    if inputs is None:
        inputs = {}
    if not isinstance(inputs, dict):
        raise ToolError("tool inputs must be a JSON object")
    return TOOLS[name]["handler"](inputs, rpc or RpcClient())


def tools_manifest():
    return {
        "name": "ghostproof",
        "version": VERSION,
        "description": "GhostProof agent foundation for Stellar testnet: real read-only contract reads via Soroban RPC simulation, canonical report commitment preparation, and human-wallet signing requests. Not hosted, never signs, never submits, mainnet refused.",
        "network": {
            "allowed": ["testnet"],
            "passphrase": TESTNET_PASSPHRASE,
            "rpc_url": DEFAULT_RPC_URL,
            "refuse": ["mainnet"],
            "note": "Demo funds are Stellar testnet funds with no real value.",
        },
        "contract_id": ESCROW_CONTRACT,
        "transport": "Local CLI plus MCP stdio server (python3 mcp/ghostproof_mcp.py serve). No hosted endpoint.",
        "permission_boundaries": [
            "Read tools simulate read-only calls and sign nothing.",
            "prepare_disclosure is local computation only.",
            "request_authorization emits a payload for a human wallet and refuses to sign or accept secret keys.",
            "No tool submits a transaction. Filing and escalation happen only when a human signs in their own wallet.",
        ],
        "tools": [
            {"name": name, "description": spec["description"],
             "inputSchema": spec["inputSchema"]}
            for name, spec in TOOLS.items()
        ],
    }


# --------------------------------------------------------------------------
# MCP stdio server (minimal, newline-delimited JSON-RPC)
# --------------------------------------------------------------------------

def serve_stdio(rpc=None, instream=None, outstream=None):
    rpc = rpc or RpcClient()
    instream = instream or sys.stdin
    outstream = outstream or sys.stdout
    for line in instream:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        method = message.get("method")
        msg_id = message.get("id")
        if msg_id is None:  # notification, no reply
            continue
        try:
            if method == "initialize":
                params = message.get("params") or {}
                result = {
                    "protocolVersion": params.get("protocolVersion") or "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "ghostproof", "version": VERSION},
                    "instructions": "Stellar testnet only. Reads are real; prepare is local; signing is refused and left to a human wallet.",
                }
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": [
                    {"name": name, "description": spec["description"],
                     "inputSchema": spec["inputSchema"]}
                    for name, spec in TOOLS.items()]}
            elif method == "tools/call":
                params = message.get("params") or {}
                output = call_tool(params.get("name"), params.get("arguments") or {}, rpc)
                result = {
                    "content": [{"type": "text", "text": json.dumps(output, indent=2)}],
                    "structuredContent": output,
                    "isError": False,
                }
            else:
                raise ToolError("method not supported: %s" % method)
            reply = {"jsonrpc": "2.0", "id": msg_id, "result": result}
        except (ToolError, RpcError) as exc:
            if method == "tools/call":
                reply = {"jsonrpc": "2.0", "id": msg_id, "result": {
                    "content": [{"type": "text", "text": json.dumps({"error": str(exc)})}],
                    "isError": True}}
            else:
                reply = {"jsonrpc": "2.0", "id": msg_id,
                         "error": {"code": -32602, "message": str(exc)}}
        outstream.write(json.dumps(reply) + "\n")
        outstream.flush()


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def _load_json_input(path):
    if path == "-":
        return json.load(sys.stdin)
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="GhostProof MCP foundation (Stellar testnet only, never signs)")
    parser.add_argument("--network", default="testnet",
                        help="must be testnet; mainnet is refused")
    parser.add_argument("--rpc-url", default=None,
                        help="Soroban RPC URL override; passphrase is verified as testnet before reads")
    sub = parser.add_subparsers(dest="tool", required=True)

    sub.add_parser("rpc_health", help="real RPC health and network check")
    p = sub.add_parser("discover_programs", help="read programs from chain")
    p.add_argument("--start-id", type=int, default=1)
    p.add_argument("--limit", type=int, default=10)
    p = sub.add_parser("check_case", help="read one case from chain")
    p.add_argument("--case-id", type=int, required=True)
    p = sub.add_parser("prepare_disclosure",
                       help="validate a report JSON file and compute its commitment")
    p.add_argument("--input", required=True,
                   help="report JSON file, or - for stdin. Fields: " + ", ".join(REPORT_FIELDS))
    p = sub.add_parser("request_authorization",
                       help="emit a human-wallet signing request; never signs")
    p.add_argument("--action", required=True, choices=["commit_case", "escalate"])
    p.add_argument("--researcher")
    p.add_argument("--program-id", type=int)
    p.add_argument("--report-hash")
    p.add_argument("--proof-hash")
    p.add_argument("--severity")
    p.add_argument("--payout-address")
    p.add_argument("--caller")
    p.add_argument("--case-id", type=int)
    p.add_argument("--verify-deadline", action="store_true")
    p = sub.add_parser("tx_status", help="real getTransaction read by hash")
    p.add_argument("--hash", required=True)
    sub.add_parser("tools", help="print the tool manifest JSON (same as tools.json)")
    sub.add_parser("serve", help="run the MCP stdio server")

    args = parser.parse_args(argv)
    try:
        check_network(args.network)
        rpc = RpcClient(url=args.rpc_url)
        if args.tool == "serve":
            serve_stdio(rpc)
            return 0
        if args.tool == "tools":
            print(json.dumps(tools_manifest(), indent=2))
            return 0
        if args.tool == "rpc_health":
            inputs = {}
        elif args.tool == "discover_programs":
            inputs = {"start_id": args.start_id, "limit": args.limit}
        elif args.tool == "check_case":
            inputs = {"case_id": args.case_id}
        elif args.tool == "prepare_disclosure":
            inputs = {"report": _load_json_input(args.input)}
        elif args.tool == "request_authorization":
            inputs = {key: value for key, value in {
                "action": args.action, "researcher": args.researcher,
                "program_id": args.program_id, "report_hash": args.report_hash,
                "proof_hash": args.proof_hash, "severity": args.severity,
                "payout_address": args.payout_address, "caller": args.caller,
                "case_id": args.case_id, "verify_deadline": args.verify_deadline,
            }.items() if value not in (None, False)}
        elif args.tool == "tx_status":
            inputs = {"hash": args.hash}
        print(json.dumps(call_tool(args.tool, inputs, rpc), indent=2))
        return 0
    except (ToolError, RpcError, OSError, ValueError) as exc:
        print(json.dumps({"error": str(exc), "network": NETWORK}))
        return 2


if __name__ == "__main__":
    sys.exit(main())
