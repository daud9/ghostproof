#!/usr/bin/env python3
"""GhostProof fresh-wallet test on Stellar TESTNET only.

Creates one fresh friendbot-funded wallet per role, stores keys mode 600
under .test-wallets/ (gitignored, never printed, never committed), then
runs the full case flow against the deployed testnet contracts from
contracts/DEPLOYMENTS.md. Demo funds only, no mainnet, no real value.
Attack steps run from an isolated config dir holding only the attacker
key, so a victim authorization entry cannot be signed locally.
Writes TEST_WALLETS_REPORT.md with public addresses only.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STELLAR = os.path.expanduser("~/.local/bin/stellar")
CFG = ROOT / ".test-wallets" / "stellar-config"
EXPLORER = "https://stellar.expert/explorer/testnet"
ESCROW = "CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC"
VULN = "CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC"
PATCHED = "CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN"

ROLES = ["program", "researcher", "duplicate", "auditor1", "auditor2",
         "auditor3", "spammer", "escalator", "payout"]
steps = []


def run(args, cfg=CFG):
    env = dict(os.environ)
    if "--" in args:
        i = args.index("--")
        args = args[:i] + ["--config-dir", str(cfg)] + args[i:]
    else:
        args = args + ["--config-dir", str(cfg)]
    proc = subprocess.run(args,
                          capture_output=True, text=True, cwd=ROOT, env=env)
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


def tx_of(err, out):
    for text in (err, out):
        for line in text.splitlines():
            if "transaction hash" in line.lower():
                m = re.search(r"\b[0-9a-f]{64}\b", line)
                if m:
                    return m.group(0)
    hashes = re.findall(r"\b[0-9a-f]{64}\b", err)
    return hashes[-1] if hashes else None


def invoke(contract, source, fn, fn_args, cfg=CFG, send=None):
    args = [STELLAR, "contract", "invoke", "--id", contract,
            "--source", source, "--rpc-url", "http://127.0.0.1:8899",
            "--network-passphrase", "Test SDF Network ; September 2015"]
    if send:
        args.append(f"--send={send}")
    args += ["--", fn] + fn_args
    return run(args, cfg=cfg)


def view(contract, source, fn, fn_args):
    _, out, _ = invoke(contract, source, fn, fn_args, send="no")
    return out.strip().strip('"')


def curl_json(url):
    proc = subprocess.run(["curl", "-s", "-m", "30", url],
                          capture_output=True, text=True)
    return json.loads(proc.stdout)


def balance(addr):
    try:
        data = curl_json(f"https://horizon-testnet.stellar.org/accounts/{addr}")
        for b in data["balances"]:
            if b["asset_type"] == "native":
                return float(b["balance"])
    except Exception:
        return None
    return None


def step(name, expect, code, out, err, detail=""):
    ok = (code == 0) if expect == "pass" else (code != 0)
    tx = tx_of(err, out)
    errline = ""
    if code != 0:
        for line in (err + "\n" + out).splitlines():
            if "error" in line.lower() or "Error" in line:
                errline = line.strip()[:220]
                break
    steps.append({"name": name, "expect": expect, "ok": ok, "tx": tx,
                  "detail": detail, "error": errline,
                  "result": out[:300] if code == 0 else ""})
    print(f"{'PASS' if ok else 'FAIL'} [{expect}] {name} tx={tx} {detail}")
    if not ok:
        print("  stdout:", out[:400])
        print("  stderr:", err[-600:])
    return ok


def isolated(role):
    """Config dir holding only this role's key, for honest attack tests."""
    dst = ROOT / ".test-wallets" / f"isolated-{role}"
    ident = dst / "identity"
    ident.mkdir(parents=True, exist_ok=True)
    os.chmod(dst, 0o700)
    src = CFG / "identity" / f"tw-{role}.toml"
    target = ident / f"tw-{role}.toml"
    shutil.copyfile(src, target)
    os.chmod(target, 0o600)
    return dst


def main():
    proxy = subprocess.Popen(
        ["python3", str(ROOT / "scripts" / "rpc_proxy.py"), "8899"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    assert ".test-wallets/" in (ROOT / ".gitignore").read_text(), \
        ".test-wallets/ must be gitignored before keys exist"
    (CFG / "identity").mkdir(parents=True, exist_ok=True)
    os.chmod(ROOT / ".test-wallets", 0o700)
    os.chmod(CFG, 0o700)

    addr = {}
    for role in ROLES:
        name = f"tw-{role}"
        code, out, _ = run([STELLAR, "keys", "address", name])
        if not (code == 0 and out.startswith("G")):
            run([STELLAR, "keys", "generate", name, "--network", "testnet",
                 "--fund"])
            _, out, _ = run([STELLAR, "keys", "address", name])
        addr[role] = out
        keyfile = CFG / "identity" / f"{name}.toml"
        if keyfile.exists():
            os.chmod(keyfile, 0o600)
        subprocess.run(["curl", "-s", "-m", "30",
                        f"https://friendbot.stellar.org/?addr={out}"],
                       capture_output=True, text=True)
    print("wallets:", json.dumps(addr, indent=2))
    bal_before = {r: balance(addr[r]) for r in ROLES}
    print("balances before:", bal_before)

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    sha = lambda t: hashlib.sha256(t.encode()).hexdigest()
    A = lambda r: addr[r]
    S = lambda r: f"tw-{r}"

    # Arena: program deposits 25 testnet XLM into vulnerable vault,
    # researcher drains it naming program as caller, no program auth.
    c, o, e = invoke(VULN, S("program"), "deposit",
                     ["--from", A("program"), "--amount", "250000000"])
    step("arena deposit vulnerable 25 XLM", "pass", c, o, e)
    c, o, e = invoke(VULN, S("researcher"), "withdraw",
                     ["--caller", A("program"), "--to", A("researcher"),
                      "--amount", "250000000"],
                     cfg=isolated("researcher"))
    step("arena drain vulnerable by researcher", "pass", c, o, e,
         "no victim auth, isolated attacker key")
    drain_tx = steps[-1]["tx"]
    vuln_bal = view(VULN, S("program"), "vault_balance", [])
    print("vulnerable vault balance stroops:", vuln_bal)

    # Patched twin: same deposit, same attack must fail.
    patched_before = view(PATCHED, S("program"), "vault_balance", [])
    c, o, e = invoke(PATCHED, S("program"), "deposit",
                     ["--from", A("program"), "--amount", "250000000"])
    step("arena deposit patched 25 XLM", "pass", c, o, e)
    c, o, e = invoke(PATCHED, S("researcher"), "withdraw",
                     ["--caller", A("program"), "--to", A("researcher"),
                      "--amount", "250000000"],
                     cfg=isolated("researcher"), send="yes")
    step("patch replay attack rejected", "fail", c, o, e,
         "caller.require_auth, attacker cannot sign for program")
    patched_after = view(PATCHED, S("program"), "vault_balance", [])
    print("patched vault before/after attack stroops:",
          patched_before, patched_after)

    auditors = json.dumps([A("auditor1"), A("auditor2"), A("auditor3")])
    tiers = '["10000000","50000000","100000000","500000000"]'

    def create_program(windows):
        c, o, e = invoke(ESCROW, S("program"), "create_program", [
            "--owner", A("program"), "--tiers", tiers,
            "--bond-amount", "5000000",
            "--ack-window", str(windows[0]),
            "--triage-window", str(windows[1]),
            "--decide-window", str(windows[2]),
            "--disclose-window", str(windows[3]),
            "--auditors", auditors])
        return c, o, e

    c, o, e = create_program((3600, 3600, 3600, 3600))
    step("create program A (1h windows)", "pass", c, o, e)
    prog_a = int(o.strip())
    c, o, e = invoke(ESCROW, S("program"), "fund_program", [
        "--funder", A("program"), "--program-id", str(prog_a),
        "--amount", "2000000000"])
    step("fund program A pool 200 XLM", "pass", c, o, e)

    report = sha(f"tw report {stamp}: arena missing caller auth")
    proof = sha(drain_tx or stamp)
    payout_commit = view(ESCROW, S("researcher"), "payout_commitment",
                         ["--payout", A("payout")])

    def commit(role, program, rep, prf, sev, payout, commit_hash, cfg=CFG):
        return invoke(ESCROW, S(role), "commit_case", [
            "--researcher", A(role), "--program-id", str(program),
            "--report-hash", rep, "--proof-hash", prf,
            "--severity", str(sev), "--payout", payout,
            "--payout-commit", commit_hash], cfg=cfg)

    # Wrong payout commitment must be rejected before the real case.
    wrong_commit = view(ESCROW, S("researcher"), "payout_commitment",
                        ["--payout", A("escalator")])
    c, o, e = commit("researcher", prog_a, sha(f"tw wrong {stamp}"),
                     sha(f"tw wrong proof {stamp}"), 2, A("payout"),
                     wrong_commit)
    step("commit with wrong payout commitment rejected", "fail", c, o, e)

    c, o, e = commit("researcher", prog_a, report, proof, 2,
                     A("payout"), payout_commit)
    step("researcher commits case, bond + 10 XLM reserve, proof bound to drain tx",
         "pass", c, o, e)
    case1 = int(o.strip())

    dup_commit = view(ESCROW, S("duplicate"), "payout_commitment",
                      ["--payout", A("duplicate")])
    c, o, e = commit("duplicate", prog_a, report,
                     sha(f"tw dup proof {stamp}"), 2, A("duplicate"),
                     dup_commit)
    step("duplicate researcher commits same report hash", "pass", c, o, e,
         "expected duplicate status + priority receipt")
    dup_case = int(o.strip())
    print("duplicate case state:", view(ESCROW, S("duplicate"), "get_case",
                                        ["--case-id", str(dup_case)])[:400])
    c, o, e = invoke(ESCROW, S("duplicate"), "claim_bond_refund",
                     ["--caller", A("duplicate"), "--case-id", str(dup_case)])
    step("duplicate bond refund", "pass", c, o, e)

    # Wrong-role and early-escalation attacks, isolated keys.
    c, o, e = invoke(ESCROW, S("researcher"), "acknowledge",
                     ["--owner", A("program"), "--case-id", str(case1)],
                     cfg=isolated("researcher"), send="yes")
    step("wrong role: researcher acknowledges as program", "fail", c, o, e)
    c, o, e = invoke(ESCROW, S("escalator"), "escalate",
                     ["--caller", A("escalator"), "--case-id", str(case1)],
                     cfg=isolated("escalator"), send="yes")
    step("early escalation before deadline", "fail", c, o, e)
    c, o, e = invoke(ESCROW, S("spammer"), "auditor_approve",
                     ["--auditor", A("auditor1"), "--case-id", str(case1)],
                     cfg=isolated("spammer"), send="yes")
    step("wrong role: spammer approves as auditor1", "fail", c, o, e)

    for fn, label in [("acknowledge", "program acknowledges"),
                      ("triage", "program triages")]:
        c, o, e = invoke(ESCROW, S("program"), fn,
                         ["--owner", A("program"), "--case-id", str(case1)])
        step(label, "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("program"), "decide",
                     ["--owner", A("program"), "--case-id", str(case1),
                      "--approve", "true"])
    step("program decides approve (seat)", "pass", c, o, e)

    c, o, e = invoke(ESCROW, S("auditor1"), "auditor_approve",
                     ["--auditor", A("auditor1"), "--case-id", str(case1)])
    step("auditor1 approves 1/3", "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("researcher"), "pay_tranche1",
                     ["--caller", A("researcher"), "--case-id", str(case1)],
                     send="yes")
    step("invalid quorum: tranche1 with 1/3 auditors", "fail", c, o, e)
    c, o, e = invoke(ESCROW, S("auditor2"), "auditor_approve",
                     ["--auditor", A("auditor2"), "--case-id", str(case1)])
    step("auditor2 approves 2/3 quorum", "pass", c, o, e)

    payout_mid = balance(A("payout"))
    c, o, e = invoke(ESCROW, S("escalator"), "pay_tranche1",
                     ["--caller", A("escalator"), "--case-id", str(case1)])
    step("tranche1 paid by anyone to committed payout", "pass", c, o, e,
         "5 XLM + bond refund to researcher")
    c, o, e = invoke(ESCROW, S("escalator"), "pay_tranche1",
                     ["--caller", A("escalator"), "--case-id", str(case1)],
                     send="yes")
    step("double-pay tranche1 attempt", "fail", c, o, e)

    digest = view(ESCROW, S("auditor1"), "attestation_digest_for", [
        "--proof-hash", proof, "--patched-vault", PATCHED,
        "--case-id", str(case1)])
    c, o, e = invoke(ESCROW, S("auditor3"), "submit_patch_attestation", [
        "--caller", A("auditor3"), "--case-id", str(case1),
        "--patched-vault", PATCHED, "--attestation-hash", digest])
    step("patch attestation bound to case", "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("researcher"), "pay_tranche2",
                     ["--caller", A("researcher"), "--case-id", str(case1)])
    step("tranche2 paid to committed payout", "pass", c, o, e, "5 XLM")
    c, o, e = invoke(ESCROW, S("researcher"), "pay_tranche2",
                     ["--caller", A("researcher"), "--case-id", str(case1)],
                     send="yes")
    step("double-pay tranche2 attempt", "fail", c, o, e)
    case1_state = view(ESCROW, S("program"), "get_case",
                       ["--case-id", str(case1)])

    # Silence path: short-window program, escalator flips the seat.
    c, o, e = create_program((20, 20, 20, 60))
    step("create program B (20s windows)", "pass", c, o, e)
    prog_b = int(o.strip())
    c, o, e = invoke(ESCROW, S("program"), "fund_program", [
        "--funder", A("program"), "--program-id", str(prog_b),
        "--amount", "500000000"])
    step("fund program B pool 50 XLM", "pass", c, o, e)
    c, o, e = commit("researcher", prog_b, sha(f"tw silent {stamp}"),
                     sha(f"tw silent proof {stamp}"), 1, A("payout"),
                     payout_commit)
    step("researcher commits silent-program case", "pass", c, o, e)
    case2 = int(o.strip())
    print("waiting 26s for ack deadline")
    time.sleep(26)
    c, o, e = invoke(ESCROW, S("escalator"), "escalate",
                     ["--caller", A("escalator"), "--case-id", str(case2)])
    step("anyone-escalator escalates after missed deadline", "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("program"), "acknowledge",
                     ["--owner", A("program"), "--case-id", str(case2)],
                     send="yes")
    step("late program acknowledge after escalation", "fail", c, o, e)
    c, o, e = invoke(ESCROW, S("researcher"), "seat_approve",
                     ["--signer", A("researcher"), "--case-id", str(case2)])
    step("researcher seat approval after flip", "pass", c, o, e)
    for aud in ("auditor1", "auditor3"):
        c, o, e = invoke(ESCROW, S(aud), "auditor_approve",
                         ["--auditor", A(aud), "--case-id", str(case2)])
        step(f"{aud} approves escalated case", "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("researcher"), "pay_tranche1",
                     ["--caller", A("researcher"), "--case-id", str(case2)])
    step("escalated tranche1 paid despite silence", "pass", c, o, e, "2.5 XLM")

    # Spam path: bond slashed only after 2 auditor spam votes.
    spam_commit = view(ESCROW, S("spammer"), "payout_commitment",
                       ["--payout", A("spammer")])
    c, o, e = commit("spammer", prog_a, sha(f"tw spam {stamp}"),
                     sha(f"tw spam proof {stamp}"), 0, A("spammer"),
                     spam_commit)
    step("spammer commits low case", "pass", c, o, e)
    spam_case = int(o.strip())
    for fn in ("acknowledge", "triage"):
        invoke(ESCROW, S("program"), fn,
               ["--owner", A("program"), "--case-id", str(spam_case)])
    c, o, e = invoke(ESCROW, S("program"), "decide",
                     ["--owner", A("program"), "--case-id", str(spam_case),
                      "--approve", "false"])
    step("program rejects spam case", "pass", c, o, e)
    c, o, e = invoke(ESCROW, S("spammer"), "claim_bond_refund",
                     ["--caller", A("spammer"), "--case-id", str(spam_case)],
                     send="yes")
    step("spammer bond refund before auditor vote", "fail", c, o, e)
    for aud in ("auditor1", "auditor2"):
        c, o, e = invoke(ESCROW, S(aud), "auditor_spam_vote",
                         ["--auditor", A(aud), "--case-id", str(spam_case),
                          "--spam", "true"])
        step(f"{aud} spam vote", "pass", c, o, e)
    spam_state = view(ESCROW, S("program"), "get_case",
                      ["--case-id", str(spam_case)])

    bal_after = {r: balance(addr[r]) for r in ROLES}
    write_report(addr, bal_before, bal_after, prog_a, prog_b,
                 case1, dup_case, case2, spam_case,
                 vuln_bal, patched_before, patched_after,
                 case1_state, spam_state, payout_mid)
    passed = sum(1 for s in steps if s["ok"])
    print(f"RESULT {passed}/{len(steps)} steps as expected")


def write_report(addr, before, after, prog_a, prog_b, case1, dup_case,
                 case2, spam_case, vuln_bal, patched_before, patched_after,
                 case1_state, spam_state, payout_mid):
    lines = []
    lines.append("# GhostProof fresh-wallet test report")
    lines.append("")
    lines.append(f"Run: {datetime.now(timezone.utc).isoformat()} UTC. "
                 "Stellar testnet only, friendbot demo funds, no mainnet. "
                 "Keys stored mode 600 under `.test-wallets/` (gitignored), "
                 "public addresses only below.")
    lines.append("")
    lines.append(f"Contracts: escrow `{ESCROW}`, vulnerable `{VULN}`, "
                 f"patched `{PATCHED}`.")
    lines.append(f"Programs created: A={prog_a} (1h windows), "
                 f"B={prog_b} (20s windows). Cases: main={case1}, "
                 f"duplicate={dup_case}, escalated={case2}, spam={spam_case}.")
    lines.append("")
    lines.append("## Wallets and balances (testnet XLM)")
    lines.append("")
    lines.append("| Role | Address | Before | After | Delta |")
    lines.append("|---|---|---|---|---|")
    for r in ROLES:
        b, a = before.get(r), after.get(r)
        d = f"{a-b:+.4f}" if (a is not None and b is not None) else "n/a"
        lines.append(f"| {r} | `{addr[r]}` | {b} | {a} | {d} |")
    lines.append("")
    lines.append(f"Payout balance before tranche1: {payout_mid} testnet XLM. "
                 "Tranche1 + tranche2 + escalated tranche1 should add "
                 "5 + 5 + 2.5 = 12.5 testnet XLM to payout.")
    lines.append(f"Vulnerable vault balance after drain: {vuln_bal} stroops. "
                 f"Patched vault before attack: {patched_before} stroops, "
                 f"after attack: {patched_after} stroops.")
    lines.append("")
    lines.append("## Steps")
    lines.append("")
    lines.append("| Step | Expected | Result | Transaction |")
    lines.append("|---|---|---|---|")
    for s in steps:
        tx = (f"[{s['tx'][:12]}...]({EXPLORER}/tx/{s['tx']})"
              if s["tx"] else "rejected in simulation, no tx")
        lines.append(f"| {s['name']} | {s['expect']} | "
                     f"{'PASS' if s['ok'] else 'FAIL'} | {tx} |")
    lines.append("")
    lines.append("## Case states (raw get_case)")
    lines.append("")
    lines.append(f"- Main case {case1}: `{case1_state[:600]}`")
    lines.append(f"- Spam case {spam_case}: `{spam_state[:600]}`")
    lines.append("")
    (ROOT / "TEST_WALLETS_REPORT.md").write_text("\n".join(lines) + "\n")
    print("wrote TEST_WALLETS_REPORT.md")


if __name__ == "__main__":
    main()
