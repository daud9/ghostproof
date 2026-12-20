# GhostProof Proof Arena

Drain the clone, seal the report, silence flips payout power, ghosting score published.

GhostProof is a Stellar testnet proof arena for security disclosure. A researcher drains a clone vault inside the product, seals that proof to a case, and escrowed testnet funds pay out by rule, not by goodwill. All funds in the demo are Stellar testnet funds with no real value. There is no mainnet case and no real funds are used.

## What is new here

Four features are the headline. Everything else is table stakes, listed under prior art below.

1. **In-product exploit proof bound to the case.** The researcher runs the drain against a clone or demo Soroban vault inside GhostProof. The drain transaction hash and the vault state before and after are bound to the sealed report hash, so the case evidence is an executed proof, not a claim in a PDF.
2. **Patch replay attestation tranche.** After a fix, the same attack runs against the patched clone and must fail. That attestation closes the case and unlocks the final payout tranche. Exploit, fix, and payment form one loop.
3. **Public ghosting score explorer.** Per program: median acknowledgement, triage, and decision times, missed deadlines, and escalation count, computed from contract events. Response behaviour is public, not a private support metric.
4. **Agent MCP filing bound to proof.** An AI security agent files through an MCP tool surface with bond, duplicate check, and a proof arena run attached. See `mcp/README.md`. This is a thin wrapper spec with a CLI stub, not an agent marketplace.

## Prior art disclosure

Escrow, hash commitment, acknowledgement and decision deadlines, silence escalation, auditor quorum, encrypted report pointers, anti-spam bonds, reputation records, and disclosure timers are not claimed as unique. Patch3Q, Hats Finance, Immunefi, and BugChan already cover escrow, deadlines, and quorum designs in various forms. GhostProof builds on that table-stakes layer and differentiates only on the four features above. If any prior design is reused, it is disclosed here and only work built in the hackathon window is presented as new.

## How a case flows

1. A program funds a testnet escrow pool and sets severity tiers, deadline policy, and a fixed auditor set.
2. A researcher drains the arena clone. The proof hash is sealed into a case with a report hash commitment, a committed payout address, an encrypted report pointer, and a bond. The bounty amount is reserved at commit time.
3. Countdowns run for acknowledgement, triage, and decision. A duplicate filer receives a signed priority receipt showing the earlier commitment that beat them.
4. If the program decides on time, approval pays tranche 1. If a deadline is missed, anyone can escalate: the program signer seat flips to the researcher, and researcher plus 2 of 3 auditors can approve. The program cannot withdraw reserved funds or swap auditors mid-case.
5. The patched clone is replayed with the same attack. Failure of the attack is attested on chain and pays tranche 2, or the disclosure timer expiry releases it.

## Screens

1. **Arena:** demo Soroban vault with balance, Drain button, state before and after, attack log, patch toggle, replay that fails.
2. **File Case:** report hash commitment, severity, payout address commitment, bond, encrypted report pointer, duplicate priority receipt.
3. **Program Pool:** fund escrow, severity tiers, deadline policy, auditor set snapshot, ghosting score preview.
4. **Case Room:** acknowledgement, triage, and decision countdowns, status timeline, escalate button that unlocks on expiry, auditor approvals, payout tranches.
5. **Explorer:** all cases, program ghosting scores, median response times, missed deadlines, proof transaction links.
6. **Researcher Passport:** closed cases, patch attestations, duplicate losses with receipts, bond history.
7. **Agent filing:** MCP tool schema and CLI stub in `mcp/`, shown in the demo terminal.

## Architecture

- `contracts/` Soroban contracts: program pool, case escrow with deadlines and quorum, arena vault in vulnerable and patched forms, ghosting score events.
- `frontend/` Web app for the seven screens above, Stellar testnet wallet connect.
- `mcp/` Agent filing spec, tool schema, and CLI stub. Thin wrapper only.
- `docs/` Demo script, outreach draft, DoraHacks draft.
- `qa/` Test plans and seeded proof chain checks.

State that decides money lives in the contracts. The frontend reads contract state and events; it does not hold payout authority. The ghosting score is derived only from contract events.

## Contract state machine

Program: `Created -> Funded -> Paused`

Case: `Committed -> Reserved -> Acknowledged -> Triaged -> Decided -> Approved -> Paid -> Closed`, with `Escalated` reachable from any state after a missed deadline, and terminal side states `Rejected`, `Duplicate`, and `Disclosed`.

Key transitions:

- `commit_case` reserves the bounty and takes the bond.
- `acknowledge`, `triage`, `decide` by the program, each before its deadline.
- `escalate` by anyone after a missed deadline; flips the program signer seat to the researcher.
- `approve` by program plus 2 of 3 auditors before escalation, or researcher plus 2 of 3 auditors after escalation.
- Tranche 1 pays on approval. Tranche 2 pays on patch replay attestation or disclosure timer expiry.
- `reject` refunds or slashes the bond only by auditor quorum. `duplicate` resolves by earlier commitment, with receipt. `disclose` fires after the disclosure timer.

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

That builds the frontend and serves it at http://localhost:4173 (set `PORT` to change the port, for example `PORT=8080 ./run.sh`). Requirements: Node 18 or newer, no install step, no dependencies. The frontend is static and reads the seeded testnet contract IDs and transaction links from `frontend/src/config.json`. No secrets belong in the repo. `.env.example` lists the optional local variables (port, QA Chromium path, testnet RPC override for reseeding); copy it to `.env` only if you need them, and never commit `.env`.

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
| 6 duplicate commitment | case 2 marked duplicate of case 1, priority receipt event emitted | [e0889473a395...](https://stellar.expert/explorer/testnet/tx/e0889473a395a661a786fdab94a7d6927e5b8dbedd6ce0e9dc7dcdf62d5338e5) |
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

Live demo: https://ghostproof-sheik-s-projects1.vercel.app (Stellar testnet, demo funds have no real value). Repository: https://github.com/daud9/ghostproof. Local run: `./run.sh`. Demo video: not yet recorded, script in `docs/DEMO_SCRIPT.md`.

## Honest limits

- Testnet only. No mainnet deployment, no real funds, no real vulnerability reports.
- The arena clone is a demo vault. Proving a drain on a clone does not prove exploitability of a production deployment with different configuration.
- Auditor quorum is a trust assumption. GhostProof makes silence costly and visible; it does not remove the need for honest auditors.
- Report contents stay off chain behind an encrypted pointer. The chain proves timing, priority, and proof binding, not report quality.
- MCP filing is a spec plus CLI stub. It is not a hosted agent service, it does not sign, and it does not submit transactions. The stub prints the contract call it would make against the deployed testnet escrow contract.
- Failed replay and invalid quorum are simulation rejections. The CLI rejected both before submission, so there is no transaction hash for either. The patched vault balance staying at 100 testnet XLM, plus the on-chain patch replay attestation transaction, is the proof. Both are labeled SIMULATION REJECTION in the frontend, never dressed up as transactions.
- The patched vault deploy transaction hash was not recorded. Its contract page is linked instead, and `contracts/DEPLOYMENTS.md` records the WASM hash prefix.
- Demo clock compression: the frontend walkthrough compresses deadline policy (90 second acknowledgement, 180 second triage, 240 second decision) so a judge can watch a deadline expire, with real policy hours shown beside it. On chain, program 1 used 1 hour windows and program 2 used 20 second windows for the escalation proof. Frontend balances, tiers, and ghost scores marked DEMO SEED are seeded walkthrough values, not live chain reads. The frontend does not connect a wallet and signs nothing.
- Cut by design: ZK exploit proof, anonymity relayer, token, chat, AI triage, multi-chain, legal arbitration, KYC flow.

## Demo in 2 minutes

Full script with timestamps and captions: `docs/DEMO_SCRIPT.md`. Summary: drain the arena vault (0:00), seal the case and start countdowns (0:25), program goes silent and the deadline expires (0:50), escalate and tranche 1 pays (1:15), patch replay fails and tranche 2 pays (1:35), ghosting score explorer and passport close (1:50).

## Judging map

Stellar Hacks Full Orbit, open theme, no tracks. Scores: Working product 30, Innovation 25, Market fit 25, Code quality 20.

- **Working product (30):** one-command run, seeded testnet proof chain above with linked transactions, failure cases shown (invalid quorum, duplicate loss, failed replay). Live demo deployed and public.
- **Innovation (25):** the four headline features only. Prior art is disclosed, not dressed up as new.
- **Market fit (25):** named users are Stellar protocol teams running bounties and the researchers who file into them. The pain is ghosting, duplicate disputes, and unprovable fix status.
- **Code quality (20):** contract state machine and invariants above, 25 contract tests passing (`cargo test --workspace`), frontend QA script passing on desktop and mobile viewports, honest limits, no placeholder contract IDs at submission.

## Status

Built during Stellar Hacks Full Orbit, December 2026. Contracts are deployed on Stellar testnet with the seeded proof chain above. Remaining before submission: demo video and team fields in `docs/DORAHACKS_DRAFT.md`.
