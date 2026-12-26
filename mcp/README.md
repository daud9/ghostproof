# GhostProof MCP foundation

Agent surface for GhostProof on Stellar testnet: real read-only contract
reads, canonical report preparation, and signing requests for a human
wallet. It is a local CLI plus an MCP stdio server in one stdlib-only
Python file. There is no hosted endpoint, no stellar CLI dependency, and
no Stellar SDK dependency: the Soroban RPC calls and the minimal XDR
encoding and decoding are implemented in `ghostproof_mcp.py` with
`urllib`, `struct`, `hashlib`, and `json`.

Escrow contract (Stellar testnet):
`CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC`.
Demo funds are testnet funds with no real value. Mainnet is refused by
every tool, and read tools verify the RPC passphrase is the testnet
passphrase before trusting an endpoint.

Why it exists: AI security agents already find and triage bugs.
GhostProof gives them a preparation and reading surface where a case
cannot exist without bond, duplicate check, and a proof arena run bound
to the sealed report. The binding is the point; a bare form API would
not be new. The human still signs. That boundary is deliberate and is
not a missing feature to be quietly removed later.

## Capability table

| Capability | Status |
|---|---|
| RPC health and network check (`getHealth`, `getNetwork`, `getLatestLedger`) | Works now, real RPC reads |
| Discover programs (`program_count`, `get_program` per id) | Works now, read-only `simulateTransaction` with hand-built XDR, SCVal return decoding |
| Check one case (`get_case`, deadlines, approvals, tranches) | Works now, same read path |
| Transaction status by hash (`getTransaction`) | Works now, real RPC read |
| Canonical report commitment and `commit_case` call plan | Works now, local computation, matches the frontend spec below |
| Signing request payload for `commit_case` and `escalate` | Works now as a payload only. Requires a human wallet to rebuild, simulate, assemble, and sign |
| Filing or escalating from the agent | Not possible here by design. No keys, no signing, no submission in this code |
| Hosted MCP server | Not hosted. Run it locally over stdio or as a CLI |
| Encrypted report storage or delivery | Not provided. The deployed contract has no encrypted-report pointer field and is unchanged. Report text and encrypted copies stay local or exported by the researcher and are shared off chain |
| Mainnet | Refused everywhere, including a non-testnet RPC passphrase |

## Permission boundaries

- Read tools simulate read-only calls and sign nothing. Simulation uses
  a public read-source account with sequence number 0; it consumes no
  sequence number and moves no funds.
- `prepare_disclosure` is local. The report text stays with the caller;
  only the commitment hash is meant to go on chain. The output echoes
  the canonical JSON so the caller can verify the hash, so treat that
  output as private report material.
- `request_authorization` emits typed arguments, the signer address,
  and an unsigned planning envelope. It refuses secret keys, refuses a
  `sign` request, and refuses mainnet. The planning envelope has
  sequence number 0, no auth entries, and no Soroban footprint. It is
  not signable as-is.
- A human wallet (Freighter or the app demo wallet) rebuilds the
  transaction with the real sequence number, simulates it, shows the
  signer the contract, function, and amounts, and only then signs.
  Contract errors such as duplicate priority, proof replay, paused
  program, or early escalation surface in that simulation.
- Nothing in this folder submits a transaction. After a human submits,
  `tx_status` reads the result by hash.

## Tools

Schema: `tools.json` in this folder, generated from the same manifest
the server returns, with a test that fails if they drift.

### rpc_health

Inputs: optional `network` (only `testnet` accepted).
Returns health status, protocol version, latest ledger and close time,
oldest retained ledger, and whether the large `getLatestLedger` reply
was truncated in transport and salvaged. Scalar fields are extracted
from the reply prefix in that case and flagged, never invented.

### discover_programs

Inputs: `start_id` (default 1), `limit` (default 10, maximum 25).
Reads `program_count`, then `get_program` for each id in the page.
Returns raw program state: owner, pool and reserved stroops, tiers,
bond, deadline windows, auditors, paused flag, and the ghost counters
(`cases_total`, `acked_total`, `escalated_total`, `paid_total`,
`total_ack_secs`, `total_decide_secs`). No ghost score is computed
here; counters are reported as read. 128-bit amounts are decimal
strings in stroops (10,000,000 stroops = 1 testnet XLM). Page with
`next_start_id` until it is null.

### check_case

Inputs: `case_id`.
Reads `get_case` and returns the full case record plus decoded
`status_name`, `severity_name`, `bond_state_name`, auditor approval
count, tranches paid (0 to 2), and deadline seconds remaining measured
against the latest ledger close time. Negative remaining time on a
closed case is expected; the status decides what it means.

### prepare_disclosure

Inputs: `report` object with exactly these fields, in the canonical
order used for hashing:

`title`, `programId`, `severity`, `category`, `description`, `impact`,
`reproduction`, `poc`, `remediation`, `evidence`, `payoutAddress`,
`contact`, `proofHash`

Canonicalization, matching the frontend spec:

1. Strings are trimmed and line endings normalized to LF.
2. `severity` is lowercased and must be `low`, `medium`, `high`, or
   `critical`. `proofHash` is lowercased and must be 64 hex characters.
3. `programId` must be an integer of 1 or more. `payoutAddress` must
   be a checksum-valid Stellar `G` address.
4. Canonical JSON is the fixed-order object above, no spaces, non-ASCII
   not escaped, UTF-8 encoded.
5. Commitment is `sha256("ghostproof-report-v1\n" + canonical JSON)`,
   hex encoded. This is the `report_hash` for `commit_case`.

Returns the commitment, the canonical JSON, validation warnings for
very short description or reproduction text, and the exact
`commit_case` call plan: researcher placeholder, program id, report
hash, proof hash, severity as u32 (low 0, medium 1, high 2, critical
3), payout address, and `payout_commit`. The payout commitment is
`sha256` of the payout address ScVal XDR, verified against case 1 on
chain (payout `GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO`
commits to `ce5b5b193ad30c0d658d55c3d1f5e25f7ed787486edcc6761bae06226d765a48`).
The plan also states the on-chain effects: duplicate priority by
(program, report hash), proof replay rejection, bounty reserve at the
severity tier, bond taken at the program `bond_amount`, and deadlines
starting at commit time.

### request_authorization

Inputs: `action` (`commit_case` or `escalate`) plus the action fields.
For `commit_case`: `researcher`, `program_id`, `report_hash`,
`proof_hash`, `severity`, `payout_address`. For `escalate`: `caller`,
`case_id`, and optional `verify_deadline` to also read the case and
report deadline state. Anyone may escalate after a missed deadline;
the contract rejects early escalation in simulation.

Returns the signing request payload described under permission
boundaries. It never signs.

### tx_status

Inputs: `hash` (64 hex characters).
Returns status, ledger, creation time, application order, fee-bump
flag, decoded return value when the RPC provides one, and the explorer
link. Envelope and result XDR are not echoed.

## Usage

CLI, from the repo root:

```bash
python3 mcp/ghostproof_mcp.py rpc_health
python3 mcp/ghostproof_mcp.py discover_programs --start-id 1 --limit 10
python3 mcp/ghostproof_mcp.py check_case --case-id 1
python3 mcp/ghostproof_mcp.py prepare_disclosure --input report.json
python3 mcp/ghostproof_mcp.py request_authorization --action escalate \
  --caller G... --case-id 3 --verify-deadline
python3 mcp/ghostproof_mcp.py tx_status --hash dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d
python3 mcp/ghostproof_mcp.py tools
```

`--network` defaults to `testnet` and any other value is refused.
`--rpc-url` or the `GHOSTPROOF_RPC_URL` environment variable can point
at another Soroban RPC, but reads still verify the testnet passphrase
first. Errors print a JSON object with an `error` field and exit 2.

MCP stdio server, for an MCP client that launches a local process:

```bash
python3 mcp/ghostproof_mcp.py serve
```

It speaks newline-delimited JSON-RPC: `initialize`, `ping`,
`tools/list`, and `tools/call`. Tool results carry both text content
and `structuredContent`. This is a local process transport only; there
is no hosted URL to connect to.

Report JSON for `prepare_disclosure` (example values, testnet only):

```json
{
  "title": "Arena drain allows unauthenticated withdrawal",
  "programId": 1,
  "severity": "high",
  "category": "authorization",
  "description": "The vulnerable arena vault withdraw function does not require caller authorization, so any account can drain deposited funds.",
  "impact": "Full loss of vault deposits to an unauthenticated caller.",
  "reproduction": "1. Victim deposits.\n2. Attacker calls withdraw with victim as caller.\n3. Funds move to attacker.",
  "poc": "Arena drain transaction bound as proofHash.",
  "remediation": "Require caller authorization and check share ownership before withdrawal.",
  "evidence": "https://stellar.expert/explorer/testnet/tx/13801b320a22d25727b450c0d516d67316fe70e94bfebc3196376969f859ea95",
  "payoutAddress": "GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO",
  "contact": "researcher@example.com",
  "proofHash": "eee1f17db7bed5b676b91db02d0402ec03fe8f81c56374f0090f6041b34e32b0"
}
```

## Real outputs

Captured 26 Dec 2026 against `https://soroban-testnet.stellar.org`.
Ledger numbers and counts move; the shapes are the contract.

`rpc_health` (abridged):

```json
{
  "tool": "rpc_health",
  "network": "testnet",
  "passphrase": "Test SDF Network ; September 2015",
  "protocol_version": 30,
  "health_status": "healthy",
  "latest_ledger": 6455094,
  "latest_ledger_close_time": 1798299130,
  "get_latest_ledger_reply_truncated": false
}
```

`discover_programs --start-id 1 --limit 1` (abridged): program count
was 9, program 1 had `cases_total` 3, `acked_total` 2,
`escalated_total` 0, `paid_total` 1, tiers
`["10000000", "50000000", "100000000", "500000000"]` stroops, bond
`"5000000"` stroops, and 3600 second deadline windows.

`check_case --case-id 1` (abridged): `status_name` `Paid`,
`severity_name` `high`, `bond_state_name` `Refunded`,
`auditor_approvals_count` 2, `tranches_paid` 2, committed at ledger
6347135, payout
`GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO`.

`prepare_disclosure` on the example report above: commitment
`adaae4de4d948a293e60b5edb3e74a9557cbb594157487cbe3dac850aafc1315`,
severity u32 2, `signed` false, `submitted` false, with the full
`commit_case` argument list in `contract_call_plan`.

`tx_status` for the seeded case 1 commitment transaction
`dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d`:
status `SUCCESS`, ledger 6347135.

Mainnet refusal, exact behavior:

```bash
$ python3 mcp/ghostproof_mcp.py --network mainnet rpc_health
{"error": "network 'mainnet' refused: GhostProof MCP is Stellar testnet only, mainnet is never accepted", "network": "testnet"}
```

Exit code 2.

## Tests

```bash
python3 mcp/test_mcp.py
```

29 tests: canonicalization known vector and normalization, validation,
mainnet and secret refusal, StrKey round trip, payout commitment
against the on-chain case 1 vector, SCVal decoding, simulation
envelope shape, signing-request payloads, `tools.json` drift check,
MCP stdio handshake and tool call, and 4 live testnet reads
(`rpc_health`, `discover_programs`, `check_case` 1, `tx_status` known
hash). Live tests skip when the RPC is unreachable, or when
`GHOSTPROOF_MCP_NETWORK_TESTS=0` is set. No test signs or submits.

## Remaining limits, stated plainly

- No agent-filed case exists through this surface, because filing
  requires a human signature by design. An agent can discover,
  prepare, and request; a human files.
- Reads cover programs and cases by id. There is no search index, no
  event streaming, and no report content anywhere in this tool.
- The duplicate precheck is the contract itself at commit time. An
  agent can scan cases with `check_case` to look for a matching
  report hash before asking a human to sign, but that scan is only as
  complete as the ids it reads.
- If the public RPC truncates large replies in some network, health
  scalars are salvaged and flagged. A reply truncated before any
  usable field is an error, not a guess.
