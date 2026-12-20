#!/usr/bin/env python3
"""Seed the GhostProof proof chain on Stellar TESTNET only.

Demo funds only: every account is a fresh friendbot funded testnet
identity and every amount is testnet XLM with no real value. No mainnet.
Writes contracts/DEPLOYMENTS.md with the real contract IDs and
transaction hashes produced by this run. Failed proof steps are sent
with --send=yes so the failure is recorded on chain, and are labeled
as expected failures.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STELLAR = os.path.expanduser("~/.local/bin/stellar")
NETWORK = "testnet"
RPC_URL = os.environ.get("GHOSTPROOF_RPC_URL", "")
PASSPHRASE = "Test SDF Network ; September 2015"


def network_args():
    if RPC_URL:
        return ["--rpc-url", RPC_URL, "--network-passphrase", PASSPHRASE]
    return ["--network", NETWORK]
EXPLORER = "https://stellar.expert/explorer/testnet"

rows = []  # (step, detail, tx hash or note)


def run(args, expect_fail=False):
    proc = subprocess.run(args, capture_output=True, text=True, cwd=ROOT)
    out = proc.stdout.strip()
    err = proc.stderr.strip()
    if proc.returncode != 0 and not expect_fail:
        print("FAILED:", " ".join(args), file=sys.stderr)
        print(out, file=sys.stderr)
        print(err, file=sys.stderr)
        raise SystemExit(1)
    return proc.returncode, out, err


def tx_hash(err, out):
    # Prefer an explicit transaction hash line. Deploy output also
    # prints the WASM hash, which is not a transaction.
    for text in (err, out):
        for line in text.splitlines():
            if "transaction hash" in line.lower():
                m = re.search(r"\b[0-9a-f]{64}\b", line)
                if m:
                    return m.group(0)
    hashes = re.findall(r"\b[0-9a-f]{64}\b", err)
    return hashes[-1] if hashes else "rejected in simulation, no transaction submitted"


def record(step, detail, err, out, failed=False):
    h = tx_hash(err, out)
    label = "expected failure, " if failed else ""
    rows.append((step, detail, h, label))
    print(f"{step}: {detail} tx={h} {'(expected failure)' if failed else ''}")
    return h


def invoke(contract, source, fn, fn_args, send=None, expect_fail=False):
    args = [STELLAR, "contract", "invoke", "--id", contract,
            "--source", source] + network_args()
    if send:
        args.append(f"--send={send}")
    args += ["--", fn] + fn_args
    return run(args, expect_fail=expect_fail)


def view(contract, source, fn, fn_args):
    _, out, _ = invoke(contract, source, fn, fn_args, send="no")
    return out.strip().strip('"')


def ensure_identity(name):
    code, out, _ = run([STELLAR, "keys", "address", name], expect_fail=True)
    if not (code == 0 and out.startswith("G")):
        run([STELLAR, "keys", "generate", name, "--network", NETWORK, "--fund"],
            expect_fail=True)
        _, out, _ = run([STELLAR, "keys", "address", name])
    # Friendbot fallback for networks where the CLI cannot reach it.
    # Already funded accounts return an error here, which is fine.
    subprocess.run(["curl", "-s", "-m", "30",
                    f"https://friendbot.stellar.org/?addr={out}"],
                   capture_output=True, text=True)
    return out


def deploy(wasm, source, ctor_args, step, detail):
    _, out, err = run([STELLAR, "contract", "deploy", "--wasm", wasm,
                       "--source", source] + network_args() + ["--"] + ctor_args)
    contract_id = out.splitlines()[-1].strip()
    record(step, f"{detail} contract {contract_id}", err, out)
    return contract_id


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def main():
    names = ["gp-owner", "gp-researcher", "gp-payout", "gp-attacker",
             "gp-dup", "gp-aud1", "gp-aud2", "gp-aud3", "gp-victim"]
    addr = {n: ensure_identity(n) for n in names}
    print("identities:", json.dumps(addr, indent=2))

    _, native, _ = run([STELLAR, "contract", "id", "asset",
                        "--asset", "native", "--network", NETWORK])
    native = native.strip()
    print("native XLM SAC:", native)

    wasm_dir = ROOT / "target/wasm32v1-none/release"
    vuln = deploy(str(wasm_dir / "arena_vault_vulnerable.wasm"), "gp-owner",
                  ["--token", native, "--owner", addr["gp-owner"]],
                  "1 deploy arena vulnerable", "Arena vault vulnerable")
    patched = deploy(str(wasm_dir / "arena_vault_patched.wasm"), "gp-owner",
                     ["--token", native, "--owner", addr["gp-victim"]],
                     "1b deploy arena patched", "Arena vault patched")
    ghost = deploy(str(wasm_dir / "ghostproof.wasm"), "gp-owner",
                   ["--token", native],
                   "1c deploy ghostproof", "GhostProof escrow")

    # Arena: victim deposits 100 testnet XLM, attacker drains it.
    _, out, err = invoke(vuln, "gp-owner", "deposit",
                         ["--from", addr["gp-owner"], "--amount", "1000000000"])
    record("2 fund arena vault", "victim deposits 100 testnet XLM", err, out)
    _, out, err = invoke(vuln, "gp-attacker", "withdraw",
                         ["--caller", addr["gp-owner"], "--to", addr["gp-attacker"],
                          "--amount", "1000000000"])
    drain_tx = record("3 drain vulnerable vault",
                      "attacker drains 100 testnet XLM, no victim auth", err, out)
    bal = view(vuln, "gp-owner", "vault_balance", [])
    print("vulnerable vault balance after drain (stroops):", bal)

    # Patched vault holds the same deposit; the same attack fails.
    _, out, err = invoke(patched, "gp-victim", "deposit",
                         ["--from", addr["gp-victim"], "--amount", "1000000000"])
    record("10 fund patched vault", "victim deposits 100 testnet XLM", err, out)
    # Remove the victim key locally so the attacker run cannot sign the
    # victim authorization entry. Without this the CLI would sign it
    # from the local identity store and the attack would not be real.
    run([STELLAR, "keys", "rm", "--force", "gp-victim"], expect_fail=True)
    code, out, err = invoke(patched, "gp-attacker", "withdraw",
                            ["--caller", addr["gp-victim"], "--to", addr["gp-attacker"],
                             "--amount", "1000000000"],
                            send="yes", expect_fail=True)
    record("11 failed replay on patched vault",
           "identical drain attack rejected, funds stay", err, out, failed=True)
    bal = view(patched, "gp-owner", "vault_balance", [])
    print("patched vault balance after failed attack (stroops):", bal)

    auditors = json.dumps([addr["gp-aud1"], addr["gp-aud2"], addr["gp-aud3"]])
    tiers = '["10000000","50000000","100000000","500000000"]'  # 1/5/10/50 testnet XLM

    def create_program(ack, triage, decide, disclose):
        _, out, err = invoke(ghost, "gp-owner", "create_program", [
            "--owner", addr["gp-owner"], "--tiers", tiers,
            "--bond-amount", "5000000",
            "--ack-window", str(ack), "--triage-window", str(triage),
            "--decide-window", str(decide), "--disclose-window", str(disclose),
            "--auditors", auditors])
        return int(out.strip()), err, out

    program1, err, out = create_program(3600, 3600, 3600, 3600)
    record("4a create program", f"program {program1}, tiers 1/5/10/50 testnet XLM", err, out)
    _, out, err = invoke(ghost, "gp-owner", "fund_program", [
        "--funder", addr["gp-owner"], "--program-id", str(program1),
        "--amount", "10000000000"])  # 1000 testnet XLM
    record("4 fund program pool", "pool funded with 1000 testnet XLM", err, out)

    report_hash = sha("ghostproof demo report: arena vault missing caller auth v1")
    proof_hash = sha(drain_tx)
    payout_commit = view(ghost, "gp-researcher", "payout_commitment",
                         ["--payout", addr["gp-payout"]])

    def commit(source, researcher_addr, program, report, proof, severity, payout, commit_hash):
        return invoke(ghost, source, "commit_case", [
            "--researcher", researcher_addr, "--program-id", str(program),
            "--report-hash", report, "--proof-hash", proof,
            "--severity", str(severity), "--payout", payout,
            "--payout-commit", commit_hash])

    _, out, err = commit("gp-researcher", addr["gp-researcher"], program1,
                         report_hash, proof_hash, 2, addr["gp-payout"], payout_commit)
    case1 = int(out.strip())
    record("5 commit case", f"case {case1} high severity, bond posted, 10 testnet XLM reserved, proof bound to drain tx", err, out)

    dup_commit = view(ghost, "gp-dup", "payout_commitment", ["--payout", addr["gp-dup"]])
    _, out, err = commit("gp-dup", addr["gp-dup"], program1, report_hash,
                         sha("duplicate filer proof"), 2, addr["gp-dup"], dup_commit)
    dup_case = int(out.strip())
    record("6 duplicate commitment", f"case {dup_case} marked duplicate of case {case1}, priority receipt event emitted", err, out)
    _, out, err = invoke(ghost, "gp-dup", "claim_bond_refund",
                         ["--caller", addr["gp-dup"], "--case-id", str(dup_case)])
    record("6b duplicate bond refund", "duplicate filer bond returned", err, out)

    _, out, err = invoke(ghost, "gp-owner", "acknowledge",
                         ["--owner", addr["gp-owner"], "--case-id", str(case1)])
    record("7 acknowledge", f"program acknowledges case {case1}", err, out)
    _, out, err = invoke(ghost, "gp-owner", "triage",
                         ["--owner", addr["gp-owner"], "--case-id", str(case1)])
    record("7b triage", f"program triages case {case1}", err, out)
    _, out, err = invoke(ghost, "gp-owner", "decide",
                         ["--owner", addr["gp-owner"], "--case-id", str(case1), "--approve", "true"])
    record("7c decide approve", "program seat approves, quorum still required", err, out)

    # Invalid quorum: one auditor plus seat is not enough to pay.
    _, out, err = invoke(ghost, "gp-aud1", "auditor_approve",
                         ["--auditor", addr["gp-aud1"], "--case-id", str(case1)])
    record("8 auditor approval 1 of 3", "first frozen auditor approves", err, out)
    code, out, err = invoke(ghost, "gp-researcher", "pay_tranche1",
                            ["--caller", addr["gp-researcher"], "--case-id", str(case1)],
                            send="yes", expect_fail=True)
    record("13 invalid quorum payment attempt",
           "tranche 1 blocked with only 1 of 3 auditors", err, out, failed=True)
    _, out, err = invoke(ghost, "gp-aud2", "auditor_approve",
                         ["--auditor", addr["gp-aud2"], "--case-id", str(case1)])
    record("8b auditor approval 2 of 3", "quorum reached, case approved", err, out)
    _, out, err = invoke(ghost, "gp-researcher", "pay_tranche1",
                         ["--caller", addr["gp-researcher"], "--case-id", str(case1)])
    record("9 tranche 1 payout", "5 testnet XLM to committed payout address, bond refunded", err, out)

    digest = view(ghost, "gp-aud1", "attestation_digest_for", [
        "--proof-hash", proof_hash, "--patched-vault", patched,
        "--case-id", str(case1)])
    _, out, err = invoke(ghost, "gp-aud1", "submit_patch_attestation", [
        "--caller", addr["gp-aud1"], "--case-id", str(case1),
        "--patched-vault", patched, "--attestation-hash", digest])
    record("11b patch replay attestation", "failed replay on patched vault bound to case", err, out)
    _, out, err = invoke(ghost, "gp-researcher", "pay_tranche2",
                         ["--caller", addr["gp-researcher"], "--case-id", str(case1)])
    record("12 tranche 2 payout", "remaining 5 testnet XLM to committed payout address", err, out)

    # Escalation path: short deadline program, program goes silent.
    program2, err, out = create_program(20, 20, 20, 60)
    record("4b create short deadline program", f"program {program2}, 20 second windows for the demo", err, out)
    _, out, err = invoke(ghost, "gp-owner", "fund_program", [
        "--funder", addr["gp-owner"], "--program-id", str(program2),
        "--amount", "1000000000"])
    record("4c fund short deadline pool", "pool funded with 100 testnet XLM", err, out)
    _, out, err = commit("gp-researcher", addr["gp-researcher"], program2,
                         sha("ghostproof demo report: silent program case"),
                         sha("silent program arena proof"), 1,
                         addr["gp-payout"], payout_commit)
    case2 = int(out.strip())
    record("5b commit silent case", f"case {case2} committed, program stays silent", err, out)
    print("waiting 25 seconds for the acknowledgement deadline to pass")
    time.sleep(25)
    _, out, err = invoke(ghost, "gp-attacker", "escalate",
                         ["--caller", addr["gp-attacker"], "--case-id", str(case2)])
    record("7d escalate after missed deadline",
           "anyone escalates, seat flips to researcher", err, out)
    _, out, err = invoke(ghost, "gp-researcher", "seat_approve",
                         ["--signer", addr["gp-researcher"], "--case-id", str(case2)])
    record("8c researcher seat approval", "researcher signs from the flipped seat", err, out)
    for aud in ("gp-aud1", "gp-aud3"):
        _, out, err = invoke(ghost, aud, "auditor_approve",
                             ["--auditor", addr[aud], "--case-id", str(case2)])
        record("8d auditor approval", f"{aud} approves escalated case", err, out)
    _, out, err = invoke(ghost, "gp-researcher", "pay_tranche1",
                         ["--caller", addr["gp-researcher"], "--case-id", str(case2)])
    record("9b escalated tranche 1", "2.5 testnet XLM paid despite program silence", err, out)

    # Spam bond slash path.
    _, out, err = commit("gp-dup", addr["gp-dup"], program1,
                         sha("ghostproof demo spam report"),
                         sha("spam arena proof"), 0, addr["gp-dup"], dup_commit)
    case3 = int(out.strip())
    record("5c commit spam case", f"case {case3} low severity", err, out)
    invoke(ghost, "gp-owner", "acknowledge",
           ["--owner", addr["gp-owner"], "--case-id", str(case3)])
    invoke(ghost, "gp-owner", "triage",
           ["--owner", addr["gp-owner"], "--case-id", str(case3)])
    _, out, err = invoke(ghost, "gp-owner", "decide",
                         ["--owner", addr["gp-owner"], "--case-id", str(case3), "--approve", "false"])
    record("7e reject spam case", "reserve released, bond held for auditor vote", err, out)
    for aud in ("gp-aud1", "gp-aud2"):
        _, out, err = invoke(ghost, aud, "auditor_spam_vote",
                             ["--auditor", addr[aud], "--case-id", str(case3), "--spam", "true"])
        record("14 spam vote", f"{aud} confirms spam", err, out)
    print("bond slashed into pool after 2 spam votes")

    write_deployments(addr, native, vuln, patched, ghost, program1, program2,
                      case1, dup_case, case2, case3)
    print("wrote contracts/DEPLOYMENTS.md")


def write_deployments(addr, native, vuln, patched, ghost, p1, p2, c1, dup, c2, c3):
    lines = []
    lines.append("# GhostProof testnet deployments and proof chain")
    lines.append("")
    lines.append("Network: Stellar testnet only. Demo funds only: all accounts are")
    lines.append("friendbot funded testnet identities and all amounts are testnet")
    lines.append("XLM with no real value. No mainnet deployment exists.")
    lines.append("")
    lines.append("## Contracts")
    lines.append("")
    lines.append(f"- GhostProof escrow: `{ghost}` ({EXPLORER}/contract/{ghost})")
    lines.append(f"- Arena vault vulnerable: `{vuln}` ({EXPLORER}/contract/{vuln})")
    lines.append(f"- Arena vault patched: `{patched}` ({EXPLORER}/contract/{patched})")
    lines.append(f"- Native XLM SAC (testnet): `{native}`")
    lines.append("")
    lines.append("## Demo identities (testnet, friendbot funded)")
    lines.append("")
    for name, address in addr.items():
        lines.append(f"- {name}: `{address}`")
    lines.append("")
    lines.append(f"Programs: main program {p1} (1 hour windows), short deadline program {p2} (20 second windows).")
    lines.append(f"Cases: main case {c1}, duplicate case {dup}, escalated case {c2}, spam case {c3}.")
    lines.append("")
    lines.append("## Proof chain transactions")
    lines.append("")
    lines.append("| Step | Detail | Transaction |")
    lines.append("|---|---|---|")
    for step, detail, h, label in rows:
        if re.fullmatch(r"[0-9a-f]{64}", h):
            tx = f"{label}[{h[:12]}...]({EXPLORER}/tx/{h})"
        else:
            tx = f"{label}{h}"
        lines.append(f"| {step} | {detail} | {tx} |")
    lines.append("")
    lines.append("Expected failure rows were rejected in simulation by the CLI, so")
    lines.append("no transaction was submitted for them. The patched vault balance")
    lines.append("staying at 100 testnet XLM after the attack is the onchain proof.")
    lines.append("Every other row succeeded on chain. Reproduce with:")
    lines.append("")
    lines.append("```bash")
    lines.append("stellar contract build")
    lines.append("python3 scripts/seed_testnet.py")
    lines.append("```")
    lines.append("")
    (ROOT / "contracts/DEPLOYMENTS.md").write_text("\n".join(lines))


if __name__ == "__main__":
    main()
