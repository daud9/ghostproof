# GhostProof Proof Arena

Drain the clone, seal the report, silence flips payout power, ghosting score published.

GhostProof is a Stellar testnet proof arena for security disclosure. A researcher drains a clone vault inside the product, seals that proof to a case, and escrowed testnet funds pay out by rule, not by goodwill. All funds in the demo are Stellar testnet funds with no real value. There is no mainnet case and no real funds are used.

## What is new here

Four features are the headline. Everything else is table stakes, listed under prior art below.

1. **In-product exploit proof bound to the case.** The researcher runs the drain against a clone or demo Soroban vault inside GhostProof. The drain transaction hash and the vault state before and after are bound to the sealed report hash, so the case evidence is an executed proof, not a claim in a PDF.
2. **Patch replay attestation tranche.** After a fix, the same attack runs against the patched clone and must fail. That attestation closes the case and unlocks the final payout tranche. Exploit, fix, and payment form one loop.
3. **Public ghosting score explorer.** Per program: median acknowledgement, triage, and decision times from case timestamps read from the contract, missed deadlines, and escalation count. Response behaviour is public, not a private support metric. The exact formula and its minimum sample rule are published under Ghost score below.
4. **Agent MCP foundation bound to proof.** An AI security agent reads programs and cases from chain, prepares the canonical report commitment, and emits a signing request with bond, duplicate check, and proof binding in the call plan. A human wallet signs; the agent never holds keys. See `mcp/README.md`. It is a local CLI plus MCP stdio server, not a hosted service and not an agent marketplace.

## Prior art disclosure

Escrow, hash commitment, acknowledgement and decision deadlines, silence escalation, auditor quorum, encrypted report pointers, anti-spam bonds, reputation records, and disclosure timers are not claimed as unique. Patch3Q, Hats Finance, Immunefi, and BugChan already cover escrow, deadlines, and quorum designs in various forms. GhostProof builds on that table-stakes layer and differentiates only on the four features above. If any prior design is reused, it is disclosed here and only work built in the hackathon window is presented as new.

## How a case flows

1. A program funds a testnet escrow pool and sets severity tiers, deadline policy, and a fixed auditor set.
2. A researcher drains the arena clone. The proof hash is sealed into a case with a report hash commitment, a committed payout address, and a bond. The report itself stays off chain: the researcher keeps the encrypted copy locally or exported and shares it with the program off chain, because the contract has no report pointer field. The bounty amount is reserved at commit time.
3. Countdowns run for acknowledgement, triage, and decision. A duplicate case is marked Duplicate on chain with `duplicate_of` naming the earlier commitment that beat it. There is no separate signed receipt; the case record and its commitment ledger are the evidence.
4. If the program decides on time, approval pays tranche 1. If a deadline is missed, anyone can escalate: the program signer seat flips to the researcher, and researcher plus 2 of 3 auditors can approve. The program cannot withdraw reserved funds or swap auditors mid-case.
5. The patched clone is replayed with the same attack. Failure of the attack is attested on chain and pays tranche 2, or the disclosure timer expiry releases it.

## Screens

1. **Arena:** live clone balance from chain, refill, drain signed by the researcher wallet, proof receipt with drain tx.
2. **File Case:** report editor and encryption in the upgrade, report hash commitment, severity, payout address commitment, bond, duplicate outcome naming the winning case.
3. **Programs:** pools, tiers, cases and ghost scores read from chain, with program management in the upgrade below.
4. **Case Room:** acknowledgement, triage, and decision countdowns, status timeline, escalate button that unlocks on expiry, auditor approvals, payout tranches.
5. **Explorer:** cases and ghosting scores from contract counters and case timestamps, paginated in the upgrade below.
6. **Researcher Passport:** closed cases, patch attestations, duplicate losses with the winning case named, bond history.
7. **Agent foundation:** MCP tools in `mcp/` for chain reads, report preparation, and human-wallet signing requests. The agent does not sign or submit.

## Architecture

- `contracts/` Soroban contracts: program pool, case escrow with deadlines and quorum, arena vault in vulnerable and patched forms, ghosting score events.
- `frontend/` Web app, live testnet reads, browser role wallets, real signed transactions.
- `mcp/` Agent foundation: stdlib-only Python CLI and MCP stdio server with real read-only Soroban RPC simulation, canonical report commitment preparation, and signing-request payloads. It never signs or submits.
- `docs/` Demo script, outreach draft, DoraHacks draft.
- `qa/` Test plans and seeded proof chain checks.

State that decides money lives in the contracts. The frontend reads contract state over Soroban RPC and signs with testnet role wallets. There is no backend: no server stores reports, keys, or case state. Ghosting scores derive from contract counters and case timestamps read from chain.

## Ghost score

Computed in the frontend from the program record and its cases as read
from the contract. It is not stored on chain as a score.

- Response times are medians, not averages: median acknowledgement
  time (`acked_at - committed_at`), median triage time
  (`triaged_at - committed_at`), and median decision time
  (`decided_at - committed_at`), each over the cases that reached that
  stage with a recorded timestamp. For an even number of samples the
  median is the average of the two middle values.
- Sample: the program cases from the full loaded case set, excluding
  duplicates (status Duplicate or `duplicate_of` set), because
  duplicates never enter the ack flow. Minimum sample: fewer than 3
  sampled cases shows "insufficient data" and no numeric score. A
  program with zero cases does not score 100, and a single fast
  acknowledgement does not earn a perfect score.
- Formula, once the sample rule is met, exactly as computed in
  `frontend/src/lib/chainstate.js`:
  `score=clamp(round(100 - escalationRate*50 - (1-ackRate)*30 - min(20, medianAckSecs/ack_window*20)),0,100)`
  where escalationRate is escalated sampled cases / sample, ackRate is
  sampled cases with `acked_at` set / sample, and medianAckSecs is the
  median of `acked_at - committed_at` over acknowledged sampled cases.
  If no sampled case was ever acknowledged, the median penalty is the
  full 20 points. The medians, missed deadline count, and escalation
  count are shown beside the score so the number can be checked, not
  just trusted.

## Platform upgrade in progress

On the `upgrade/platform-complete` branch, not yet the live demo. Only
work actually being built is listed here, and the live demo link below
still serves the previous build until a merge and deploy are approved:

- Encrypted demo wallet storage with lock, replacing plaintext role
  keys, plus Freighter connect with testnet network check and signing
  through the external wallet. Demo wallets remain the judge path.
- Real report editor with validation, canonical SHA-256 commitment
  (the same `ghostproof-report-v1` format the MCP tools compute), and
  client-side encryption. Encrypted report copies are local or
  exported by the researcher; there is no backend and no hosted report
  storage, and the unchanged contract has no encrypted-report pointer
  field, so only the commitment hash goes on chain.
- Paginated program and case history with loaded-of-total labels, so
  Explorer and Passport no longer present a recent window as complete.
- Case Room with case selection, timeline, and role views, and program
  management (create form, fund, withdraw unreserved, pause, resume,
  auditor rotation) using functions the deployed contract already
  exposes.
- MCP foundation in `mcp/` as described above: real reads and
  preparation, human signing, no hosted endpoint.

The contract is unchanged by this upgrade: no redeploy, same contract
IDs, same proof chain. Anything that would need a contract change is
documented as optional future work, not shipped silently.

## Contract state machine

Program: `Created -> Funded -> Paused`

Case: `Committed -> Reserved -> Acknowledged -> Triaged -> Decided -> Approved -> Paid -> Closed`, with `Escalated` reachable from any state after a missed deadline, and terminal side states `Rejected`, `Duplicate`, and `Disclosed`.

Key transitions:

- `commit_case` reserves the bounty and takes the bond.
- `acknowledge`, `triage`, `decide` by the program, each before its deadline.
- `escalate` by anyone after a missed deadline; flips the program signer seat to the researcher.
- `approve` by program plus 2 of 3 auditors before escalation, or researcher plus 2 of 3 auditors after escalation.
- Tranche 1 pays on approval. Tranche 2 pays on patch replay attestation or disclosure timer expiry.
- `reject` refunds or slashes the bond only by auditor quorum. `duplicate` resolves by earlier commitment and records `duplicate_of` on the losing case. `disclose` fires after the disclosure timer.

Invariants:

- Reserved funds cannot be withdrawn by the program.
- The auditor set cannot change for an open case.
- Payout goes only to the address committed at filing.
- Duplicate priority follows commitment ledger time.
- The bond is slashed only on auditor-confirmed spam.
- The ghosting score is derived only from contract events.

## Run it

One command, from a clean clone:

```bash
./run.sh
```

That installs frontend deps if needed, builds, and serves at http://localhost:4173 (set `PORT` to change the port). Requirements: Node 18 or newer. The app reads live Stellar testnet state over RPC and signs real testnet transactions with browser role wallets created in Setup. No secrets belong in the repo.

Contract tests, from the repo root (Rust toolchain required):

```bash
cargo test --workspace
```

25 tests pass: 19 in the GhostProof escrow contract, 3 in the vulnerable arena vault, 3 in the patched arena vault.

## Testnet proof chain

Stellar testnet only. Demo funds are testnet funds with no real value, funded by friendbot. Full detail, demo identities, and reproduction command: `contracts/DEPLOYMENTS.md`. The same links are in `frontend/src/config.json` and shown in the Explorer screen.

Contract IDs (Stellar testnet):

- GhostProof escrow (program pool, case escrow, and ghosting counters in one contract): [`CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC`](https://stellar.expert/explorer/testnet/contract/CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC)
- Arena vault vulnerable: [`CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC`](https://stellar.expert/explorer/testnet/contract/CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC)
- Arena vault patched: [`CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN`](https://stellar.expert/explorer/testnet/contract/CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN)
- Native XLM SAC (testnet): `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

Programs: main program 1 (1 hour windows), short deadline program 2 (20 second windows). Cases: main case 1, duplicate case 2, escalated case 3, spam case 4. 30 transactions succeeded on chain. Two expected failures (failed replay, invalid quorum) were rejected in simulation, so no transaction was submitted for them and they carry no hash anywhere in this repo.

| Step | Detail | Transaction |
|---|---|---|
| 1 deploy arena vulnerable | Arena vault vulnerable contract CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC | [0f73ee9709ec...](https://stellar.expert/explorer/testnet/tx/0f73ee9709ec6a5dce7c654ccf5aa17d1ebcca03ced1e6ea3e9c6af3e5e15b00) |
| 1b deploy arena patched | Arena vault patched contract CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN | WASM hash 83dd6edfbb9b..., contract link above |
| 1c deploy ghostproof | GhostProof escrow contract CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC | [6658340c7cf5...](https://stellar.expert/explorer/testnet/tx/6658340c7cf5aca1afbb18f22b8a279e25d76dc202e6ce601c91bc46542209a1) |
| 2 fund arena vault | victim deposits 100 testnet XLM | [e33eb125da76...](https://stellar.expert/explorer/testnet/tx/e33eb125da7677b933e2e3e5e8834041ce97925d58c01f9ac29b13ba67208ec9) |
| 3 drain vulnerable vault | attacker drains 100 testnet XLM, no victim auth | [13801b320a22...](https://stellar.expert/explorer/testnet/tx/13801b320a22d25727b450c0d516d67316fe70e94bfebc3196376969f859ea95) |
| 10 fund patched vault | victim deposits 100 testnet XLM | [93e5bc2ec2a0...](https://stellar.expert/explorer/testnet/tx/93e5bc2ec2a0c47e4ffece19665f557184eff51b589b85e3f9fdc489a4f19ccb) |
| 11 failed replay on patched vault | identical drain attack rejected, funds stay | expected failure, rejected in simulation, no transaction submitted |
| 4a create program | program 1, tiers 1/5/10/50 testnet XLM | [e1c1f1a7fb10...](https://stellar.expert/explorer/testnet/tx/e1c1f1a7fb10e4c3478f62dcc5397e5b4ca56428baaa91c90e2ac91ee2cd071b) |
| 4 fund program pool | pool funded with 1000 testnet XLM | [82b6c5f75018...](https://stellar.expert/explorer/testnet/tx/82b6c5f750188ee6aff0bed72883b16ccec5a694cf4e819c6affaa8b67230ec5) |
| 5 commit case | case 1 high severity, bond posted, 10 testnet XLM reserved, proof bound to drain tx | [dbb5d36f4d49...](https://stellar.expert/explorer/testnet/tx/dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d) |
| 6 duplicate commitment | case 2 marked duplicate of case 1, `duplicate_of` recorded on chain | [e0889473a395...](https://stellar.expert/explorer/testnet/tx/e0889473a395a661a786fdab94a7d6927e5b8dbedd6ce0e9dc7dcdf62d5338e5) |
| 6b duplicate bond refund | duplicate filer bond returned | [ad60757459f2...](https://stellar.expert/explorer/testnet/tx/ad60757459f20adcdc6e08f7a3f1495be348196bab74bb9408da4a8896614608) |
| 7 acknowledge | program acknowledges case 1 | [b7b37bcfe95c...](https://stellar.expert/explorer/testnet/tx/b7b37bcfe95c1ae2802998ba910cbfe48995276f792942573e1c06595922b34f) |
| 7b triage | program triages case 1 | [9e51cca5ca99...](https://stellar.expert/explorer/testnet/tx/9e51cca5ca9991a46a77cda321cdf52fccf0c2927466e4566bb5683be3ccf967) |
| 7c decide approve | program seat approves, quorum still required | [096ed492172c...](https://stellar.expert/explorer/testnet/tx/096ed492172ce34c1b97d8c815a7bed2433850fea40a2480bf159841056a57f0) |
| 8 auditor approval 1 of 3 | first frozen auditor approves | [15a090474d25...](https://stellar.expert/explorer/testnet/tx/15a090474d2557c2c0a568ea8cb2941e7d727cc3634fcada15ced4c7638229d0) |
| 13 invalid quorum payment attempt | tranche 1 blocked with only 1 of 3 auditors | expected failure, rejected in simulation, no transaction submitted |
| 8b auditor approval 2 of 3 | quorum reached, case approved | [ff70c585b210...](https://stellar.expert/explorer/testnet/tx/ff70c585b210dc847c255335d7efd670ef7e1ae763725cd7a9e32bee64c76f06) |
| 9 tranche 1 payout | 5 testnet XLM to committed payout address, bond refunded | [c396bd66f2c6...](https://stellar.expert/explorer/testnet/tx/c396bd66f2c6790a19fdcc0905ab8cb56cca431dc93a0f0c8a8b358e2e333293) |
| 11b patch replay attestation | failed replay on patched vault bound to case | [2b9f457eb4cb...](https://stellar.expert/explorer/testnet/tx/2b9f457eb4cb3f1685d5a26c1ccddf1e2f23b77659e110554a4e393a75af94ad) |
| 12 tranche 2 payout | remaining 5 testnet XLM to committed payout address | [46dc4916d817...](https://stellar.expert/explorer/testnet/tx/46dc4916d817b54f7a6f10478191bf5cefee925ff1cbb6e1a0cea7bb7c2ca7f5) |
| 4b create short deadline program | program 2, 20 second windows for the demo | [405bd1f76676...](https://stellar.expert/explorer/testnet/tx/405bd1f76676685da9e6c2d97543a3a807b7162a338f952dc3145c52cf180f97) |
| 4c fund short deadline pool | pool funded with 100 testnet XLM | [f6c5dbe02b03...](https://stellar.expert/explorer/testnet/tx/f6c5dbe02b0399cd777d933595e236eea8df02736c16208490a89d03bc2c7ec6) |
| 5b commit silent case | case 3 committed, program stays silent | [0e184affb000...](https://stellar.expert/explorer/testnet/tx/0e184affb0004d3d3a74c1c3a9a1248f023346ca4100ce843033eca6c27aa3e0) |
| 7d escalate after missed deadline | anyone escalates, seat flips to researcher | [47c164a4f732...](https://stellar.expert/explorer/testnet/tx/47c164a4f7328ef8839cd5c2bcac2f48410ccc12b3772fb9c2de7ef9ef200dd4) |
| 8c researcher seat approval | researcher signs from the flipped seat | [0b932d87498b...](https://stellar.expert/explorer/testnet/tx/0b932d87498bcccec858e707bd8834e26e3e223aa12d4e99724d50781b1c2468) |
| 8d auditor approval | gp-aud1 approves escalated case | [cae4d3b22540...](https://stellar.expert/explorer/testnet/tx/cae4d3b225402a139839c67157ae93f322e7a6bf3a0e0eb7a2def6977973ee90) |
| 8d auditor approval | gp-aud3 approves escalated case | [eb7e21a22d66...](https://stellar.expert/explorer/testnet/tx/eb7e21a22d66618bcc23276ba2ed5d426db0151f4974e3adea0aa40244047728) |
| 9b escalated tranche 1 | 2.5 testnet XLM paid despite program silence | [4eb419faa752...](https://stellar.expert/explorer/testnet/tx/4eb419faa752674245912272bb9485ec789c111b2c2d7598892279b68aaad2a2) |
| 5c commit spam case | case 4 low severity | [b30c21993b71...](https://stellar.expert/explorer/testnet/tx/b30c21993b717b96549c5d16cdce165b5f8af73005dc5db4112297a2ebc178b5) |
| 7e reject spam case | reserve released, bond held for auditor vote | [b23b0f27329e...](https://stellar.expert/explorer/testnet/tx/b23b0f27329e2625563f7d948b09a3ac895a0973648477a7f1940754cf49559c) |
| 14 spam vote | gp-aud1 confirms spam | [a22ee8fa816a...](https://stellar.expert/explorer/testnet/tx/a22ee8fa816ac54999ce18f5194b398bd1fba607c44301ce512c08ca937fe2a7) |
| 14 spam vote | gp-aud2 confirms spam | [b6d81878fadc...](https://stellar.expert/explorer/testnet/tx/b6d81878fadc16e48fca7bdcba117152eafd9f9cc220ba082b4a9f08b1393369) |

Live demo: https://ghostproof-arena.vercel.app (Stellar testnet, demo funds have no real value). Repository: https://github.com/daud9/ghostproof. Local run: `./run.sh`. Demo video: not yet recorded, script in `docs/DEMO_SCRIPT.md`.

## Live app flow proof, Dec 20

Fresh browser wallets, app UI only, Stellar testnet. Program #8,
case #15, duplicate #16, spam #17.
Patch replay attack failed on chain, as required. Full record: `qa/LIVE_FLOW.json`.
Reproduce: `cd frontend && npm run qa`.

| Step | Status | Transaction |
|---|---|---|
| Create program | SUCCESS | [231355c7181b...](https://stellar.expert/explorer/testnet/tx/231355c7181bf330c7a1881a98cd40d62b24429e420b6542825fa9c734e18c4c) |
| Fund pool | SUCCESS | [e9a28866392e...](https://stellar.expert/explorer/testnet/tx/e9a28866392eb6d4c13b2e1572ede3e9cb51aa02f6282e4ae286ab43e8347d56) |
| Refill arena clone | SUCCESS | [bcb56bb50ccc...](https://stellar.expert/explorer/testnet/tx/bcb56bb50ccc5efb51ffc4eb3cb92a92bcd75b2463f1b3beed18d0fb2f176c72) |
| Drain clone | SUCCESS | [e26e7966592e...](https://stellar.expert/explorer/testnet/tx/e26e7966592e26608ba5a78bcded6fc98ba16a07671a6fd2010f52fed36feab9) |
| File case | SUCCESS | [8aba47b58691...](https://stellar.expert/explorer/testnet/tx/8aba47b5869196c7cb5baef557b156ff2eae9342044ed45bf8181d1e2c545768) |
| Duplicate filing | SUCCESS | [6a1332c5f020...](https://stellar.expert/explorer/testnet/tx/6a1332c5f0202fc049c40e8ee4cd1c5abc7e5799ad664471c88ea097ccf794d7) |
| Duplicate bond refund | SUCCESS | [0424b821e561...](https://stellar.expert/explorer/testnet/tx/0424b821e561f3a8cd97976325edb5a72755e7e03097093ad8be512e791776b1) |
| Escalate | SUCCESS | [7aa8e623a788...](https://stellar.expert/explorer/testnet/tx/7aa8e623a7887919d30795cf55ce6c4038eae0532a43c87861984f2629ec1899) |
| Seat approval | SUCCESS | [481f978a56c5...](https://stellar.expert/explorer/testnet/tx/481f978a56c56d7989e08992b35375e6d79699b263c5f2a401a8998e74e16e61) |
| Auditor 1 approval | SUCCESS | [6e1d0b8936ad...](https://stellar.expert/explorer/testnet/tx/6e1d0b8936adfc1f4c545b9ac080c63ad6218032635895910e91dff6c643267d) |
| Auditor 2 approval | SUCCESS | [2c0740ebbcdb...](https://stellar.expert/explorer/testnet/tx/2c0740ebbcdb033d6451fdf454eaac57436b5d86b18ccdd0251b566d19da4915) |
| Tranche 1 payout | SUCCESS | [1e377bba0c7a...](https://stellar.expert/explorer/testnet/tx/1e377bba0c7af653eae96d326296c7de6357c5f8dc7fc45f3c2f7e4a0b078d56) |
| Fund patched clone | SUCCESS | [d6dbdba74161...](https://stellar.expert/explorer/testnet/tx/d6dbdba741616f4e3b629c9bd61e69bc9aab38bd0a16b15a43bf50b652c7a4b3) |
| Patch replay attack | FAILED | [5193ba6d9cbb...](https://stellar.expert/explorer/testnet/tx/5193ba6d9cbbfc176d78bac1293a2624d26d0e423e1a2830e119bda1e04e9a3d) |
| Patch attestation | SUCCESS | [4ba3de2ed2fa...](https://stellar.expert/explorer/testnet/tx/4ba3de2ed2faf6e3e86603ae407e1395ab4b042e9c9687cfe989eb3950cab03e) |
| Tranche 2 payout | SUCCESS | [52a11d3a2e2e...](https://stellar.expert/explorer/testnet/tx/52a11d3a2e2e24005caf6c8313928464a9429ce26e65f7bba09ec77616ed3c98) |
| Spam filing | SUCCESS | [b20f7ac17d13...](https://stellar.expert/explorer/testnet/tx/b20f7ac17d13f104a7befd92735439ae1099402ab7dfd53db8c35701bf9a78b1) |
| Spam ack | SUCCESS | [b061e12ee3e6...](https://stellar.expert/explorer/testnet/tx/b061e12ee3e6c87089c589c3ebc74288851f4615eb8a33521eb5d1c410c05ebb) |
| Spam triage | SUCCESS | [893c1b7d5e0f...](https://stellar.expert/explorer/testnet/tx/893c1b7d5e0ff724def4ca2980eeb0b2f75c7c68aaa716439263277e5b0e27d1) |
| Spam reject | SUCCESS | [04ffe54b4594...](https://stellar.expert/explorer/testnet/tx/04ffe54b4594b9fbfd93555ff78ef63af96c173268e784755681f1487dd076a1) |
| Spam vote 1 | SUCCESS | [e3b41ff179b1...](https://stellar.expert/explorer/testnet/tx/e3b41ff179b1da755f358fd4ce9494dca48447feffc9a00c84a6069c21af3d00) |
| Spam vote 2, bond slashed | SUCCESS | [0e4103b7b043...](https://stellar.expert/explorer/testnet/tx/0e4103b7b043a9364735d887d81639c8c153e34db77b66be2e1714b67ae592f4) |

## Honest limits

- Testnet only. No mainnet deployment, no real funds, no real vulnerability reports.
- The arena clone is a demo vault. Proving a drain on a clone does not prove exploitability of a production deployment with different configuration.
- Auditor quorum is a trust assumption. GhostProof makes silence costly and visible; it does not remove the need for honest auditors.
- Report contents stay off chain behind an encrypted pointer. The chain proves timing, priority, and proof binding, not report quality.
- MCP is a local foundation, not a hosted agent service. Its reads are real read-only simulations against the deployed testnet escrow, and its report commitment matches the frontend format, but it does not sign and does not submit transactions. Filing and escalation require a human wallet. No agent-filed case exists through this surface.
- There is no backend. Report text and encrypted report copies live in the researcher's browser or in files they export, and are shared off chain by the researcher. Losing the local copy or its key loses the report; the chain keeps only the commitment hash, timing, priority, and proof binding.
- The contract is unchanged by the platform upgrade. It has no report pointer, program name, or metadata field, and tiers, bond, and deadline windows cannot be edited after program creation. Program management works within those limits.
- Patch replay in the app runs an enforce-mode RPC simulation, then submits the attack signed by the researcher. It fails on chain for missing caller authorization and the failed transaction hash is shown. The seeded CLI proof chain rejected the same attack in simulation before submission, so that historical row carries no hash.
- The patched vault deploy transaction hash was not recorded. Its contract page is linked instead, and `contracts/DEPLOYMENTS.md` records the WASM hash prefix.
- Judge program windows are short by design (90 second acknowledgement) so silence and escalation happen in one sitting. Deadlines, countdowns and balances are live chain values. In the live demo, role wallet keys live in browser local storage, testnet only; the upgrade branch replaces that with encrypted demo wallet storage and Freighter signing, and neither is live until merged and deployed.
- Cut by design: ZK exploit proof, anonymity relayer, token, chat, AI triage, multi-chain, legal arbitration, KYC flow.

## Demo in 2 minutes

Full script with timestamps and captions: `docs/DEMO_SCRIPT.md`. Summary: drain the arena vault (0:00), seal the case and start countdowns (0:25), program goes silent and the deadline expires (0:50), escalate and tranche 1 pays (1:15), patch replay fails and tranche 2 pays (1:35), ghosting score explorer and passport close (1:50).

## Judging map

Stellar Hacks Full Orbit, open theme, no tracks. Scores: Working product 30, Innovation 25, Market fit 25, Code quality 20.

- **Working product (30):** one-command run, live testnet flow in the app itself, seeded proof chain above, failure cases shown (duplicate loss, failed patch replay, spam slash). Live demo deployed and public.
- **Innovation (25):** the four headline features only. Prior art is disclosed, not dressed up as new.
- **Market fit (25):** named users are Stellar protocol teams running bounties and the researchers who file into them. The pain is ghosting, duplicate disputes, and unprovable fix status.
- **Code quality (20):** contract state machine and invariants above, 25 contract tests passing (`cargo test --workspace`), 29 MCP tests including live testnet reads (`python3 mcp/test_mcp.py`), frontend QA driving the full live flow in Chromium, honest limits, no placeholder contract IDs.

## Status

Built during Stellar Hacks Full Orbit, December 2026. Contracts are deployed on Stellar testnet with the seeded proof chain above. Remaining before submission: demo video and team fields in `docs/DORAHACKS_DRAFT.md`.
