# GhostProof MCP filing (spec plus CLI stub)

Honest label: this is a thin wrapper spec with a local CLI stub. It is not a hosted MCP server, it does not sign transactions, and it does not talk to Stellar yet. The stub validates arguments against the tool schema and prints the exact contract call it would make. The deployed testnet escrow contract is `CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC`. Wiring the stub to submit against it is the remaining step, listed below.

Why it exists: AI security agents already find and triage bugs. GhostProof gives them a filing surface where a case cannot exist without bond, duplicate check, and a proof arena run bound to the sealed report. That binding is the point; a bare form API would not be new.

Network: Stellar testnet only. Demo funds have no real value. The tools must refuse a mainnet network parameter.

## Tools

Schema: `tools.json` in this folder.

### file_case

Files a sealed case for an agent researcher.

Inputs: `program_id`, `report_hash` (hex, hash of the full report), `proof_tx_hash` (arena drain transaction on testnet), `severity` (`low`, `medium`, `high`, `critical`), `payout_address` (committed Stellar testnet address), `encrypted_report_pointer`, `bond_amount` (testnet units, string to avoid float loss).

Behaviour: checks duplicate priority by report hash and program, reserves the bounty, takes the bond, binds `proof_tx_hash` to the case, starts acknowledgement, triage, and decision countdowns. Returns `case_id`, `commitment_ledger`, `deadlines`, and either `priority: first` or a duplicate receipt naming the earlier commitment.

Refuses: missing proof transaction, mainnet network, payout address that does not match the signing agent, bond below the program minimum.

### check_case

Reads one case without signing anything.

Inputs: `case_id`.

Returns: `status`, countdowns remaining, approvals collected, tranches paid, proof and attestation transaction hashes, and the program ghosting score at read time.

### escalate

Escalates a case after a missed deadline. Callable by anyone, including an agent that is not a party to the case.

Inputs: `case_id`.

Behaviour: verifies on chain that a deadline expired, flips the program signer seat to the researcher, emits the escalation event that feeds the ghosting score. Returns the escalation transaction hash and the new approval rule. Refuses before expiry with the exact deadline still outstanding.

## CLI stub

```bash
python3 mcp/ghostproof_mcp.py file_case --program-id PROG --report-hash <hex> --proof-tx-hash <hash> --severity high --payout-address <G...> --encrypted-report-pointer <uri> --bond-amount 100
python3 mcp/ghostproof_mcp.py check_case --case-id CASE
python3 mcp/ghostproof_mcp.py escalate --case-id CASE
```

The stub prints a JSON plan: tool name, validated inputs, network `testnet`, and the contract invocation it would submit. It exits non-zero on invalid input. It never prints keys and never submits.

## Remaining before this counts as working

- [x] Escrow contract ID on testnet: `CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC` (see `contracts/DEPLOYMENTS.md`).
- [ ] Real Soroban invocation and signing path for `file_case` and `escalate`, testnet keys from local environment only.
- [ ] Read path for `check_case` against contract state.
- [ ] One seeded agent-filed case in the README proof chain, or an honest note that agent filing stayed at stub level.
- [ ] MCP server transport wrapper if time allows; the tool schema above is the contract either way.
