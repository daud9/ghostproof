# GhostProof contracts

Stellar testnet only. Demo funds only. No mainnet deployment.

## Contracts

- `ghostproof`: case and escrow contract. Program pool funding, severity
  tiers, case commit with report hash, arena proof hash, payout address
  commitment and bond, escrow reserve, duplicate priority by ledger time
  with a receipt event, acknowledgement, triage and decision deadlines,
  permissionless escalation that flips the program signer seat to the
  researcher, 2 of 3 auditor quorum frozen per case, tranche 1 on
  approval, tranche 2 on patch replay attestation or the disclosure
  timer, rejection with bond refund or auditor confirmed spam slash, and
  public disclosure after the timer.
- `arena-vault-vulnerable`: deliberately vulnerable demo vault. Its
  `withdraw` trusts a `caller` argument with no authorization, so anyone
  can drain another depositor. Testnet only, never fund with real value.
- `arena-vault-patched`: identical interface with `caller.require_auth()`.
  The same drain attack fails and moves no funds.

## Invariants enforced and tested

- Reserved case funds cannot be withdrawn by the program owner.
- The auditor set is frozen into each case at commit time.
- Tranches pay only to the payout address committed at case creation.
- No double payment: each tranche pays exactly once, votes and
  attestations cannot replay, one arena proof hash binds to one case.
- A bond is slashed only on 2 of 3 frozen auditor spam votes. Every
  other rejection path refunds the bond.
- Duplicate report hashes lose to the earliest commitment and get an
  onchain receipt event naming the winning case and its ledger time.
- Contract token balance always equals pool plus reserved plus held
  bonds, checked after every step of a randomized transition sequence.

## Run

```bash
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
cargo test --workspace
stellar contract build
python3 scripts/seed_testnet.py
```

The seed script creates fresh friendbot funded testnet identities,
deploys all three contracts, runs the full proof chain (drain, pool,
case, duplicate, acknowledge, escalate, approvals, tranches, patch,
failed replay, invalid quorum, bond slash) and writes the real contract
IDs and transaction hashes to `contracts/DEPLOYMENTS.md`.
