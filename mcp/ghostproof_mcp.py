#!/usr/bin/env python3
"""GhostProof MCP filing CLI stub.

Honest label: validates arguments and prints the testnet contract call it
would make. It does not sign, submit, or read chain state. Stellar testnet
only; mainnet is refused.
"""

import argparse
import json
import re
import sys

SEVERITIES = ["low", "medium", "high", "critical"]
REPORT_HASH = re.compile(r"^[0-9a-fA-F]{64}$")
AMOUNT = re.compile(r"^[0-9]+(\.[0-9]+)?$")


def fail(message):
    print(json.dumps({"error": message, "network": "testnet"}))
    sys.exit(2)


def plan(tool, inputs, invocation):
    print(json.dumps({
        "tool": tool,
        "network": "testnet",
        "stub": True,
        "note": "Plan only. Nothing signed or submitted. Demo funds are testnet funds with no real value.",
        "inputs": inputs,
        "would_invoke": invocation,
    }, indent=2))


def main():
    parser = argparse.ArgumentParser(description="GhostProof MCP filing CLI stub (testnet only)")
    parser.add_argument("--network", default="testnet", help="must be testnet")
    sub = parser.add_subparsers(dest="tool", required=True)

    p = sub.add_parser("file_case")
    p.add_argument("--program-id", required=True)
    p.add_argument("--report-hash", required=True)
    p.add_argument("--proof-tx-hash", required=True)
    p.add_argument("--severity", required=True, choices=SEVERITIES)
    p.add_argument("--payout-address", required=True)
    p.add_argument("--encrypted-report-pointer", required=True)
    p.add_argument("--bond-amount", required=True)

    p = sub.add_parser("check_case")
    p.add_argument("--case-id", required=True)

    p = sub.add_parser("escalate")
    p.add_argument("--case-id", required=True)

    args = parser.parse_args()

    if args.network != "testnet":
        fail("mainnet refused: GhostProof demo is Stellar testnet only")

    if args.tool == "file_case":
        if not REPORT_HASH.match(args.report_hash):
            fail("report_hash must be 64 hex characters")
        if not AMOUNT.match(args.bond_amount):
            fail("bond_amount must be a non-negative decimal string")
        if not args.payout_address.startswith("G"):
            fail("payout_address must be a Stellar account address starting with G")
        plan("file_case", {
            "program_id": args.program_id,
            "report_hash": args.report_hash.lower(),
            "proof_tx_hash": args.proof_tx_hash,
            "severity": args.severity,
            "payout_address": args.payout_address,
            "encrypted_report_pointer": args.encrypted_report_pointer,
            "bond_amount": args.bond_amount,
        }, "escrow.commit_case(program_id, report_hash, proof_tx_hash, severity, payout_address, encrypted_report_pointer, bond_amount) contract CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC (Stellar testnet, stub only, not submitted)")
    elif args.tool == "check_case":
        plan("check_case", {"case_id": args.case_id},
             "escrow.get_case(case_id) contract CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC (Stellar testnet, stub only, not submitted)")
    elif args.tool == "escalate":
        plan("escalate", {"case_id": args.case_id},
             "escrow.escalate(case_id) contract CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC (Stellar testnet, stub only, not submitted)")


if __name__ == "__main__":
    main()
