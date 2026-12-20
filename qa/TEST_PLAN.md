# GhostProof Proof Arena: test plan

Date: 20 Dec 2026. Owner: QA and security lane. Companion: `qa/THREAT_MODEL.md` (attack IDs A1 to A18, invariants I1 to I10), results in `qa/QA_LOG.md`. This lane owns `qa/` only. It does not edit `contracts/` or `frontend/`, defects are reported ranked in the QA log for the owning lane.

Internal submit target: 28 Dec 2026. Official close: 29 Dec 2026 21:00 WAT. Judging: Working product 30, Innovation 25, Market fit 25, Code quality 20. Anything judges cannot confirm counts as not done, so every claim in README and video needs a test, a transaction link, or an honest limit note.

## 1. Contract tests

Run: `cargo test` in the contracts workspace, record command, toolchain versions, test count, and pass or fail in `qa/QA_LOG.md`. No test result is claimed without the command output behind it.

### 1.1 State machine coverage

Case states: Committed, Reserved, Acknowledged, Triaged, Decided, Escalated, Approved, Paid, Rejected, Duplicate, Disclosed, Closed. Program states: Created, Funded, Paused.

- Happy path on time: fund, commit, acknowledge, triage, decide, approve by program seat plus 2 auditors, tranche 1, patch attestation, tranche 2, Closed. Balances asserted for program, researcher, auditors, contract at each step.
- Happy path ghosted: fund, commit, acknowledge, silence past decision deadline, anyone escalates, researcher seat plus 2 auditors approve, tranche 1, disclosure timer expiry, tranche 2.
- Rejection path: decide reject, bond refunded, reserve released, terminal.
- Spam path: auditor quorum confirms spam, bond slashed to spec destination, reserve released.
- Duplicate path: second identical hash marked duplicate with receipt, bond refunded, reserve released.
- Every illegal transition attempted from every state where it matters: pay before approve, approve after reject, escalate after decide, acknowledge after escalate, second tranche 2, transitions out of terminal states. Each asserts the typed error.

### 1.2 Threat model test IDs

All required tests from the threat model, grouped. Each ID must exist as a named automated test or a recorded manual check before submission. Missing IDs are defects in the QA log.

- Reserves and pool: T-RES-1, T-RES-2, T-RES-3, T-POOL-1, T-POOL-2, T-POOL-3, T-POOL-4.
- Auditors and quorum: T-AUD-1, T-AUD-2, T-AUD-3, T-Q-1, T-Q-2, T-Q-3, T-Q-4, T-Q-5.
- Payout: T-PAY-1, T-PAY-2, T-PAY-3, T-PAY-4, T-PAY-5, T-PAY-6, T-PAY-7, T-PAY-8.
- Duplicate: T-DUP-1, T-DUP-2, T-DUP-3, T-DUP-4.
- Bond: T-BOND-1, T-BOND-2, T-BOND-3.
- Deadlines and escalation: T-DL-1, T-DL-2, T-DL-3, T-DL-4, T-ESC-1, T-ESC-2, T-ESC-3, T-ESC-4.
- Patch and proof: T-PATCH-1, T-PATCH-2, T-PATCH-3, T-PATCH-4, T-PROOF-1, T-PROOF-2.
- Score and events: T-SCORE-1, T-SCORE-2.
- Auth and admin: T-AUTH-1, T-AUTH-2, T-AUTH-3, T-ADM-1, T-ADM-2, T-ADM-3.
- Storage and token: T-TTL-1, T-TTL-2, T-TTL-3, T-TOK-1, T-TOK-2, T-TOK-3.

### 1.3 Auth test discipline

- Every state-changing entry point: one negative test with wrong caller and no auth mock, one happy path asserting `env.auths()` exactly.
- `mock_all_auths` alone is not coverage. Tests that only mock all auths are flagged in review.
- Quorum tests use selective mocks or per-approver calls so one auditor cannot impersonate another.

### 1.4 Boundary and arithmetic tests

- Deadline boundaries: minus 1, exactly at, plus 1, for each deadline type, matching spec semantics.
- Amounts: zero, negative, one smallest unit, odd tranche splits, amount above tier cap, amount above unreserved pool, overflow-scale amounts.
- Deadline policy values: zero, huge, overflow on addition to current timestamp.
- Auditor set: duplicates, overlap with program, wrong count.
- Report hash: empty, wrong length, identical hash from same researcher twice.

### 1.5 Invariant and property tests

Randomized or table-driven adversarial sequences across at least 3 cases and 2 programs, asserting after every step:

- Contract token balance equals total reserved plus total unreserved plus bonds held.
- No case pays a tranche twice, payout address never changes, auditor snapshot never changes.
- Terminal states never move funds again.
- Ghosting events emitted exactly once per transition.

If proptest is not in the toolchain, write deterministic sequence tests with a fixed seed list of operations and say so. Do not add dependencies without approval. A property that restates the implementation is not a test, invariants must constrain behavior independently.

### 1.6 Arena vault tests

- Vulnerable vault: drain attack succeeds, balance before and after asserted, drain is the named bug and nothing else.
- Patched vault: identical attack fails with the expected error, funds intact.
- Source diff between vulnerable and patched is the fix only, reviewed line by line, result recorded in QA log.
- Arena holds demo funds only, no path from arena to escrow contract funds.

### 1.7 Events and explorer derivation

- Each transition emits spec event with case ID, actor, timestamp, deadline and amount data where relevant. Assert topics and data in tests.
- Independent recomputation of ghosting score and median response times from events matches explorer output for seeded cases.

## 2. Frontend QA

Screens: Arena, File Case, Program Pool, Case Room, Explorer, Researcher Passport. Agent filing shown in README and demo terminal.

Method: run the frontend locally or at the live link, drive it in a real browser at desktop and phone widths, screenshot each screen in each key state, judge screenshots against the spec (visual verdict: PASS or FAIL per screen with defects listed, not vibes). Wait for network idle and chain reads to settle before capture. Record URL, commit, viewport, wallet state, and network for every capture in the QA log.

Checks:

- F-UI-1. Every status, countdown, balance, score, and transaction link on screen traces to a contract read or event. Spot-check at least one value per screen against an explorer or CLI read.
- F-UI-2. Disconnected wallet, wrong network, and rejected signature states are explicit and recoverable. No silent spinner, no fake success.
- F-UI-3. No placeholder contract IDs, addresses, hashes, or lorem copy anywhere. Grep the repo and eyeball every screen.
- F-UI-4. Seeded demo data labeled as seeded testnet demo where a judge could mistake it for organic usage.
- F-DL-1. Countdown and escalate enablement match contract deadline boundary on a seeded case, including the exact expiry moment.
- F-ARENA-1. Drain button shows vault balance before and after from chain, attack log matches the drain transaction, patch toggle replay failure is a real failed transaction or simulation result labeled honestly.
- F-FILE-1. File Case shows report hash, severity, payout address, bond, and duplicate receipt data exactly as committed on chain after submission.
- F-CASE-1. Case Room timeline order matches event order, auditor approvals show distinct snapshot auditors, tranche states match contract.
- F-EXP-1. Explorer ghosting score, medians, missed deadline counts match independent recomputation (T-SCORE-2).
- F-PASS-1. Passport closed cases, patch attestations, duplicate receipts match chain records for the seeded researcher.
- F-MOB-1. Phone width layout: no overflow, tap targets usable, countdowns and payout address readable without horizontal scroll. Daud reviews on his Android phone before video.
- F-COPY-1. No em dash in user-facing copy. No claim that escrow, deadlines, escalation, or quorum are novel. Novelty copy limited to proof binding, patch replay attestation, public ghosting score, agent filing. Limits stated: testnet only, clone proof, auditor trust, encrypted report hosting.
- F-PERF-1. First load reaches interactive demo state without wallet connection. Judge path with no wallet: Arena visible, explorer readable, proof links clickable.

## 3. Demo rehearsal checklist

Target: under 2 minutes, one take if possible, drain then seal then ghost then flip then payout then score.

Before recording:

- [ ] Testnet identities funded by Friendbot, balances checked same day. Testnet reset risk checked, proof chain reseeded if reset happened.
- [ ] Contracts deployed, contract IDs in README match the deployed instances the video uses.
- [ ] Seeded cases in the exact states the script needs: one ghosted case ready to escalate, one duplicate receipt, arena vault funded, patched vault ready.
- [ ] Deadline values for demo are short enough to expire on camera or pre-expired honestly. No editing trick that misrepresents waiting time. If time is compressed, say so in voiceover or caption.
- [ ] Wallet connected to testnet, correct identities for researcher, program, auditors, each labeled on screen or in script.
- [ ] Explorer links open in tabs, each resolves, amounts and addresses match script numbers.
- [ ] Script numbers rehearsed against chain values: vault balance, bounty, bond, tranche amounts.
- [ ] Backup plan if a transaction is slow: pre-seeded proof chain links shown, live action retried once, no fake success screen.

Script beats with pass criteria:

- [ ] 0:00 Arena vault holds testnet funds, balance visible. Drain clicked, vault empties, proof hash appears. Pass: drain transaction link shown.
- [ ] 0:25 File case: hash sealed, bond posted, escrow reserved, countdowns start, duplicate receipt shown. Pass: case ID and reserve visible.
- [ ] 0:50 Program acknowledges, then goes silent, decision deadline expires, Escalate unlocks. Pass: countdown hits zero on screen.
- [ ] 1:15 Anyone escalates, researcher plus two auditors approve, tranche 1 pays to committed address. Pass: payout transaction and balance change shown.
- [ ] 1:35 Patch toggle on, same attack replay fails, attestation pays tranche 2. Pass: failed replay and tranche 2 transaction shown.
- [ ] 1:50 Explorer ghosting score drops, timeline and links visible, close on passport. Pass: score change explained in one sentence.
- [ ] Full run timed twice, both under 2 minutes, no dead air over 3 seconds, audio intelligible on phone speaker.

## 4. Clean-clone one-command verification

Judges clone and run. Unconfirmable counts as not done.

- [ ] Fresh clone into an empty directory, no local config, no pre-existing CLI identities assumed beyond documented setup.
- [ ] README first screen answers: what it is, who it is for, how to run, proof links, honest limits, in that order.
- [ ] One start command from README brings up the frontend (and any local services) exactly as written, copy-pasted, no undocumented steps.
- [ ] Environment variables listed with example values and no secrets. App runs with the documented testnet defaults or clearly says what to set.
- [ ] Contract build and test commands from README run as written: build produces Wasm, `cargo test` passes with the stated test count.
- [ ] Deploy-to-testnet steps from README work with a fresh Friendbot-funded identity, or README clearly separates judge run path (live link plus proof chain) from redeploy path.
- [ ] Live link loads, seeded demo state visible, proof transaction links resolve.
- [ ] Record clone commit hash, commands run verbatim, outputs, and timing in QA log. Any step needing a fix is a defect for the owning lane, then re-verify from a new clone.

## 5. Fourteen transaction proof chain checklist

Seed on testnet, link every item in README with explorer URL, date seeded, and one line on what it proves. Fill link slots as transactions land. A failed transaction that is part of the proof (invalid quorum, failed replay) must be a real submitted failure or clearly labeled simulation, never dressed as a success.

| # | Transaction | Proves | Link slot | Verified |
|---|---|---|---|---|
| 1 | Deploy arena vault and fund it | Arena holds real testnet funds | TODO link | [ ] |
| 2 | Drain transaction | Exploit empties vulnerable clone | TODO link | [ ] |
| 3 | Program pool funding | Escrow funded on chain | TODO link | [ ] |
| 4 | Case commitment with bond and reserve | Hash sealed, bond posted, bounty reserved | TODO link | [ ] |
| 5 | Duplicate commitment receipt | Later identical hash loses priority with receipt | TODO link | [ ] |
| 6 | Acknowledgement | Program responded inside first deadline | TODO link | [ ] |
| 7 | Escalation after expiry | Anyone flips seat after missed deadline | TODO link | [ ] |
| 8 | Auditor approvals | 2 of 3 snapshot auditors approve | TODO link | [ ] |
| 9 | Tranche 1 payout | Funds land at committed address | TODO link | [ ] |
| 10 | Patch deploy | Patched clone deployed | TODO link | [ ] |
| 11 | Failed replay attack | Same attack fails on patched clone | TODO link | [ ] |
| 12 | Tranche 2 payout | Attestation releases final tranche | TODO link | [ ] |
| 13 | Invalid quorum failure | Seat plus one auditor cannot pay | TODO link | [ ] |
| 14 | Spam bond slash case | Quorum-confirmed spam slashes bond | TODO link | [ ] |

Also record in README: contract IDs for escrow and arena contracts, program and researcher demo addresses, token address, network name, seed date. Check every link resolves on the day of submission and again on 29 Dec buffer day.

## 6. Submission checklist, 28 Dec 2026

Internal submit day. Official close 29 Dec 2026 21:00 WAT is buffer only.

- [ ] Public repo, full source, README complete: what, who, one-command run, contract IDs, 14 transaction proof chain, architecture, honest limits, prior art disclosure, foundation disclosure if any prior code or design reused.
- [ ] Only in-window work claimed as scored work. Anything pre-existing disclosed.
- [ ] Live link works from a clean browser session, no wallet needed to see Arena and Explorer.
- [ ] Demo video under 2 minutes, linked, plays without login, numbers match proof chain.
- [ ] Contract tests pass from clean clone, test count stated in README matches actual count.
- [ ] Threat model and test plan in repo under `qa/`, QA log shows final results and open defects with severity. No Critical or High defect open without a written waiver from Daud.
- [ ] No secrets in repo: grep for seed phrases, secret keys, identity files, env files with real values. CLI identity folder not committed.
- [ ] No placeholder addresses, hashes, or links. Every link clicked and verified on submission day.
- [ ] Copy pass: no em dash in user-facing copy, novelty claims limited to the four differentiators, testnet-only and trust assumptions stated.
- [ ] DoraHacks submission fields complete: title, description, repo link, live link, video link, contract IDs, transaction hashes, team info.
- [ ] Winner paperwork readiness noted: Didit ID and selfie check plus W-8BEN within 14 days if placed. No action needed on submission day beyond knowing the requirement.
- [ ] Submit on 28 Dec, screenshot or record confirmation, then verify public submission page renders links correctly.
- [ ] 29 Dec buffer: recheck live link, proof links, and testnet reset status. Reseed and update links only if reset killed them, before 21:00 WAT.

## 7. QA log discipline

Every QA run appends to `qa/QA_LOG.md`: date and time WAT, commit or state of repo, commands run verbatim, results, defects ranked Critical, High, Medium, Low with reproduction steps and owning lane. Not-ready is a valid result and is stated plainly, never dressed as partial pass. A defect is closed only by re-running the failing check after the fix.
