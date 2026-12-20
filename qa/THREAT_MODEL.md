# GhostProof Proof Arena: threat model

Date: 20 Dec 2026. Owner: QA and security lane. Scope: the flagship spec in `stellar-full-orbit/FEATURE_ANALYSIS.md` section 7.4. This document maps attacks to the spec invariants, names the required test for each, and rates severity. It is written before the contracts land, so every item is a requirement to verify against code, not a claim that code passes. Defects found later go in `qa/QA_LOG.md`, ranked. This lane does not edit `contracts/` or `frontend/`.

Severity scale: Critical means direct loss or theft of escrowed funds, or payout power captured by the wrong party. High means a case outcome can be forced, blocked, or falsified. Medium means griefing, cost, or score distortion with bounded loss. Low means cosmetic or recoverable.

## System in one paragraph

A program funds a pool and publishes severity tiers, deadline policy, and an auditor set. A researcher drains a clone arena vault as exploit proof, commits a report hash, payout address, encrypted report pointer, and a bond, and the case reserves bounty funds from the pool. The program must acknowledge, triage, and decide before deadlines. A missed deadline lets anyone escalate, which flips the program signer seat to the researcher. Payout needs the seat holder plus 2 of 3 auditors, in two tranches: tranche 1 on approval, tranche 2 on patch replay attestation or disclosure timer expiry. Rejection refunds or slashes the bond only by auditor quorum. Duplicate priority is by commitment ledger time. A public explorer derives ghosting scores from contract events. Agent filing through a thin MCP and CLI wrapper is in scope as an entry point, not as a trusted actor.

## Actors

| Actor | Powers by design | Assumed hostile behavior |
|---|---|---|
| Researcher | Commit case, post bond, approve after escalation seat flip, disclose after timer | Spam cases, duplicate races, fake proof, bond griefing, payout redirect attempts |
| Program (protocol team) | Fund pool, set tiers and deadlines, acknowledge, triage, decide, approve before escalation | Ghosting, reserved fund withdrawal, auditor swap, deadline manipulation, selective rejection |
| Auditor (3 per program snapshot) | Approve payout, confirm spam slash, attest patch replay | Collusion, replayed approvals, attesting without replay, seat capture |
| Anyone (permissionless caller) | Escalate after missed deadline, extend TTLs, read explorer | Escalation griefing, TTL games, front-running commits |
| Agent filer (MCP or CLI) | File case with bond and proof hash on behalf of a researcher key | Same as researcher, plus key misuse if wrapper holds keys |
| Contract admin or deployer | Deploy, possibly pause, possibly upgrade if such a function exists | Key compromise, silent rule rewrite |
| Frontend and explorer operator | Render state, countdowns, ghosting scores from events and RPC | Misleading countdowns, stale state, fake decentralization in UI copy |
| Token contract (SAC or SEP-41) | Hold and move escrowed funds | Clawback or freeze powers if the chosen asset has them, wrong token substitution |

## Trust boundaries

1. Contract storage is the only source of truth for reserves, case state, approver sets, payout address, and deadlines. Frontend, explorer, MCP wrapper, and README claims are untrusted renderings. Any score or status that cannot be recomputed from storage and events is a defect.
2. The auditor set is trusted as a 2 of 3 quorum, and only as snapshotted per case at commitment. Trust in auditors does not extend to letting the program replace them mid-case.
3. The arena vault is deliberately vulnerable. Its drain proves an exploit against a clone, nothing more. The boundary is that arena funds are demo funds, the arena contract holds no escrow, and a drain transaction bound to a case must be verifiable: vault address, drain transaction hash, balance before and after, report hash.
4. Encrypted report content lives off chain behind a pointer. The contract binds the hash, not the content. Confidentiality depends on the encryption and pointer host, which are out of contract scope and must be stated as limits.
5. Admin and upgrade keys, if they exist, sit above every invariant. Their existence, holder, and powers must be enumerated in the README. An undisclosed upgrade path voids every other guarantee in this document.
6. Ledger timestamp is the deadline clock. It is validator influenced within protocol bounds and coarse. Deadline policy must tolerate small drift, and boundary semantics must be identical in contract, frontend countdown, and tests.
7. The token is trusted to move exactly the amount requested. Pin the token address per program. If the asset supports clawback or authorization freezes (SAC admin functions), that issuer power is a documented trust assumption.

## Invariants under test

From spec section 7.4, restated as checkable properties:

- I1. Reserved funds cannot be withdrawn by anyone, including the program and admin, while a case is open.
- I2. The auditor set for a case cannot change after commitment.
- I3. Payout goes only to the payout address committed at case creation, in tranches that sum to the approved amount, exactly once per tranche.
- I4. Duplicate priority is decided by commitment ledger time (and a deterministic tiebreak), and the loser gets a receipt stating the reason.
- I5. Bond is slashed only on auditor-confirmed spam by quorum, otherwise refunded on rejection, duplicate, or closure paths the spec defines.
- I6. Ghosting score and case timeline are derived only from contract events and storage, recomputable by a third party.
- I7. Escalation is possible only after a deadline is actually missed, is permissionless then, and flips only the program seat, never the auditor quorum requirement.
- I8. Pool solvency: contract token balance is always at least total reserved plus total unreserved pool obligations, across all cases and programs sharing the contract.
- I9. Terminal states (Paid, Rejected, Duplicate, Closed) have no outgoing transitions that move funds.
- I10. Patch attestation can only be recorded by the defined attesters, bound to the case and the patched clone, and tranche 2 pays at most once whether released by attestation or disclosure timer.

## Attack list

Each attack names the invariant, severity, and the required test. Test IDs are referenced from `qa/TEST_PLAN.md`. A required test means an automated contract test unless stated as a manual or frontend check. Negative tests must assert the exact typed error or auth failure, not just that the call panicked.

### A1. Reserved fund withdrawal by program
Program funds pool, case reserves bounty, program calls withdraw, pause-then-withdraw, tier change, or pool close to pull reserved funds before decision. Variants: withdraw exactly the unreserved amount plus one unit, withdraw during Escalated state, withdraw after tranche 1 hoping tranche 2 reserve is freed.
Invariant: I1, I8. Severity: Critical.
Required tests: T-RES-1 withdraw of reserved amount fails in every open case state. T-RES-2 withdraw of unreserved amount succeeds and leaves reserve intact, balance assertions for program, contract, and researcher. T-RES-3 pause does not unlock withdrawal of reserves and does not block payout of already approved cases, unless spec says otherwise in writing.

### A2. Auditor swap mid-case
Program replaces a strict auditor with a friendly one after commitment, or adds a fourth auditor, or removes one to change the 2 of 3 math. Variants: swap after escalation, swap between tranche 1 and tranche 2, duplicate auditor addresses in the set at program creation, auditor equal to program or researcher address.
Invariant: I2. Severity: Critical.
Required tests: T-AUD-1 case auditor snapshot unchanged after program auditor update, approvals from new auditor rejected, approvals from snapshot auditor still accepted. T-AUD-2 program creation rejects duplicate auditors and rejects auditor sets that overlap program or zero address, per spec decision recorded in QA log. T-AUD-3 no setter exists for per-case auditors, verified by entry point inventory in code review.

### A3. Payout redirect
Researcher, program, or attacker changes payout address after commitment, pays to a caller-supplied address, or exploits a muxed address or memo confusion so funds land elsewhere. Variants: approve call carrying a different payout argument, case update function, frontend substituting address.
Invariant: I3. Severity: Critical.
Required tests: T-PAY-1 payout lands only at committed address even when approver passes a different address argument, or such argument does not exist. T-PAY-2 no entry point mutates committed payout address, entry point inventory plus negative call attempts. T-PAY-3 frontend displays committed address from contract storage, checked against a seeded case in browser QA.

### A4. Duplicate race and priority theft
Second researcher commits the same report hash after seeing the first commitment, front-runs within the same ledger, or copies the hash with a different payout address. Program marks the first case duplicate to favor the second. Variants: same ledger timestamp tie, identical hash different severity claim, duplicate marking without earlier commitment proof.
Invariant: I4. Severity: High.
Required tests: T-DUP-1 earlier commitment wins, later identical hash is marked duplicate with receipt data naming winning case and commitment time. T-DUP-2 same-ledger tiebreak is deterministic and documented, tested with equal timestamps and sequences. T-DUP-3 duplicate marking by program alone fails, only the contract rule or auditor quorum per spec can mark duplicate. T-DUP-4 duplicate case bond refunded and reserve released back to pool, solvency asserted.

### A5. Bond griefing and spam economics
Attacker files many junk cases to lock pool reserves, or files and abandons to freeze funds until deadlines pass. Program rejects valid cases to harvest slashed bonds. Researcher bond too small to matter, or bond slash path pays the program creating a rejection incentive. Variants: bond refund on spam rejection, slash without quorum, reserve lock duration abuse.
Invariant: I5, I8. Severity: High.
Required tests: T-BOND-1 slash fails without 2 of 3 auditor confirmation, succeeds with it, slash destination matches spec and is not silently the program. T-BOND-2 bond refunded on valid rejection, duplicate loss, and paid closure, exact amounts asserted. T-BOND-3 reserve is released on every terminal path so junk cases cannot lock the pool past their deadline plus decision window. Manual check: bond size versus reserve size stated in README, spam cost to lock the demo pool computed in numbers.

### A6. Deadline manipulation
Program sets zero or absurd deadlines at creation, extends deadlines after commitment, acknowledges at the last second repeatedly to reset clocks, or exploits boundary semantics so escalation is never or always available. Researcher escalates one second early. Frontend countdown disagrees with contract.
Invariant: I7, I6. Severity: High.
Required tests: T-DL-1 deadline policy snapshotted per case, later program policy change does not move open case deadlines. T-DL-2 escalate fails at deadline minus 1, behavior at exactly deadline matches spec, succeeds at deadline plus 1, for acknowledge, triage, and decision deadlines separately. T-DL-3 acknowledge, triage, and decide after their deadlines fail or are recorded as late per spec, and cannot un-escalate a case. T-DL-4 program creation rejects zero, negative-equivalent, and overflow deadline values. Frontend check F-DL-1 countdown and escalate button enablement match contract boundary on a seeded case.

### A7. Quorum replay and double counting
One auditor approves twice and counts as two. Approval from case A replayed on case B. Approval recorded before escalation counted after seat flip without re-confirmation, if spec requires fresh approval. Researcher approves own case as seat holder plus counts as auditor. Approvals survive rejection and pay a reopened case.
Invariant: I3, I7, I9. Severity: Critical.
Required tests: T-Q-1 same auditor approving twice counts once, payout still blocked. T-Q-2 approvals are keyed by case and auditor, approval on one case has no effect on another. T-Q-3 seat holder approval plus one auditor is not enough, seat plus two distinct snapshot auditors pays. T-Q-4 invalid quorum attempt on testnet is seeded as proof transaction 13 and fails on chain. T-Q-5 approvals after terminal state fail.

### A8. Double pay and tranche abuse
Pay called twice, tranche 2 paid before tranche 1, tranche amounts sum above approved amount through rounding, pay after rejection, pay racing escalation in the same ledger, reentry through token callback or cross-contract call paying twice.
Invariant: I3, I9, I8. Severity: Critical.
Required tests: T-PAY-4 second pay of each tranche fails, balances unchanged. T-PAY-5 tranche 1 plus tranche 2 equals approved amount for odd amounts, rounding remainder destination asserted. T-PAY-6 pay in Rejected, Duplicate, and Closed states fails. T-PAY-7 state marked paid before token transfer, verified in code review and by a reentrant token test double if the harness allows. T-PAY-8 approved amount cannot exceed reserved amount or severity tier cap.

### A9. Patch attestation forgery
Anyone attests patch replay, attestation bound to wrong case or wrong patched vault, replay attack actually succeeds but attestation says it failed, attestation before tranche 1, disclosure timer and attestation both releasing tranche 2.
Invariant: I10, I3. Severity: High.
Required tests: T-PATCH-1 attestation by non-attester fails, by defined attesters succeeds once. T-PATCH-2 attestation records patched clone address and failed replay transaction hash, mismatched case ID rejected. T-PATCH-3 tranche 2 pays once across both release paths, second path call fails. T-PATCH-4 arena replay against patched vault fails on testnet as seeded proof transaction 11, and the same attack against vulnerable vault succeeds as transaction 2, so the pair is honest.

### A10. Escalation griefing
Anyone escalates a healthy case early through boundary bugs, escalates repeatedly to reset state or spam events, escalates after decision to flip seat and overturn a fair rejection, or program deliberately misses deadline to collude with researcher against auditors. Note the last is bounded by quorum, which must still hold.
Invariant: I7. Severity: High.
Required tests: T-ESC-1 escalate before any missed deadline fails in Committed, Acknowledged, and Triaged states. T-ESC-2 second escalate is a no-op or typed error, seat and state unchanged, no duplicate score event. T-ESC-3 escalate after Decided or terminal state fails. T-ESC-4 after escalation, payout still needs 2 of 3 auditors, researcher seat alone cannot pay.

### A11. Pool insolvency across cases
Many cases reserve against one pool, total reserves exceed balance through accounting drift, tier change reprices open cases, one program's cases spend another program's pool if multi-program, bond funds counted as pool, tranche 2 reserve released early then spent by a new case.
Invariant: I8, I1. Severity: Critical.
Required tests: T-POOL-1 reserve fails when unreserved pool is insufficient, partial reserve never happens. T-POOL-2 randomized sequence test across at least 3 cases and 2 programs asserting balance equals reserves plus unreserved plus bonds held, after every step. T-POOL-3 severity tier or pool config change does not reprice or under-reserve open cases. T-POOL-4 bond balances tracked separately from pool and never fund payouts.

### A12. Admin and upgrade key abuse
Deployer upgrades contract code to rewrite payout rules, admin pauses forever locking funds, admin changes token address to a worthless token, admin key is a single hot wallet with no disclosure. Variants: initialize called twice to reset admin, constructor admin set to wrong address with no recovery.
Invariant: all. Severity: Critical if upgrade or fund-moving admin exists, otherwise Medium for pause-only.
Required tests: T-ADM-1 entry point inventory lists every admin, pause, upgrade, and config function with its auth check, reviewed against README disclosure. T-ADM-2 non-admin calls to each fail, admin calls emit events. T-ADM-3 second initialize fails, or constructor-only initialization verified. Manual check: README states plainly whether upgrade exists, who holds admin, and that testnet demo keys are not custody for real funds. Recommendation for the hackathon build: no upgrade function, pause if present must not block payout of approved cases or bond refunds.

### A13. Fake proof binding
Researcher binds a drain transaction from a different vault, an old drain, someone else's drain, or a drain of a vault they funded themselves with no bug, and the case treats it as exploit proof. Report hash does not match the revealed report. Arena vault is secretly patched for the demo drain or secretly vulnerable in the patch replay.
Invariant: I6, I10. Severity: High for demo honesty, Medium for funds because quorum still gates payout.
Required tests: T-PROOF-1 case commitment stores arena vault address, drain transaction hash, and report hash, and explorer links resolve to those exact values. T-PROOF-2 hash of revealed demo report matches commitment, checked in rehearsal. Manual check: arena vulnerable and patched source both in repo, difference is the named bug fix only, reviewed line by line. README states the proof is a clone drain bound to the case, not a proof against a live protocol.

### A14. Ghosting score manipulation
Program acknowledges instantly then ghosts on decision to keep a good score, explorer computes medians from frontend data instead of events, missed deadlines hidden by not emitting events, score reset by creating a new program identity.
Invariant: I6. Severity: Medium.
Required tests: T-SCORE-1 every transition emits the spec event with case ID, actor, timestamp, and deadline data, asserted in contract tests. T-SCORE-2 score recomputed from events by an independent script or manual calculation matches explorer display for seeded cases. Manual check: README admits new program identity resets public history, score is per program address.

### A15. Auth bypass through missing or mis-scoped require_auth
Any state-changing function trusts an address argument, auths the caller-supplied admin instead of stored admin, or relies on frontend hiding buttons. Agent wrapper holds researcher keys and files without per-case consent.
Invariant: all. Severity: Critical.
Required tests: T-AUTH-1 every state-changing entry point has a negative test with wrong caller and no auth mock, asserting failure. T-AUTH-2 happy path tests assert `env.auths()` contains exactly the expected authorizations. T-AUTH-3 entry point inventory cross-checked against `require_auth` call sites in code review. Manual check: MCP and CLI wrapper never stores seed phrases in repo, signs only with an explicitly named testnet identity, and prints the case parameters before submitting.

### A16. Storage expiry and TTL attacks
Case, reserve, or approval entries in temporary storage delete themselves. Instance or persistent entries archive mid-demo. Attacker extends TTL to keep a dead case alive or lets entries expire to block payout. Long deadline policy outlives entry TTL.
Invariant: I1, I3, I8. Severity: High.
Required tests: T-TTL-1 no funds, case, approval, or bond state in temporary storage, verified by storage type inventory in code review. T-TTL-2 instance and case persistent TTL extended on writes, asserted with `get_ttl` in tests after advancing ledger. T-TTL-3 deadline logic uses timestamp checks only, never TTL, tested by extending TTL and confirming escalation timing unchanged.

### A17. Token substitution and amount tricks
Program funds pool with a worthless lookalike token, researcher bond paid in wrong token, zero or negative amounts, huge amounts overflowing reserve math, decimals confusion between frontend display and contract units.
Invariant: I8, I3. Severity: High.
Required tests: T-TOK-1 deposit, bond, and payout only in the pinned program token, other token rejected or impossible by interface. T-TOK-2 zero, negative, and overflow amounts fail with typed errors. T-TOK-3 frontend amounts match contract smallest units for the seeded demo, checked by balance deltas on explorer, not by UI text alone.

### A18. Frontend and explorer deception
Countdowns, statuses, or scores rendered from local state instead of chain, escalate button shown enabled before deadline, wallet connected to wrong network, placeholder contract IDs, demo seeded state presented as organic usage.
Invariant: I6. Severity: Medium, High if it misleads judges about what is on chain.
Required checks: F-UI-1 every status, countdown, balance, and score on screen traced to a contract read or event during rehearsal. F-UI-2 wrong network and disconnected wallet states are explicit, no silent failure. F-UI-3 no placeholder addresses anywhere in UI or README, grep plus visual pass. F-UI-4 seeded demo data labeled as seeded testnet demo in README and video script.

## Residual risks to state honestly in README

- Auditor quorum is a trust assumption. Two colluding auditors plus a seat holder can pay a weak case, and two can block a valid one. GhostProof makes that visible, it does not remove it.
- Clone drain proof shows exploitability of the clone, not of a live protocol with real state.
- Encrypted report confidentiality depends on off-chain encryption and hosting.
- Ghosting score is per program address and resets with a new identity.
- Testnet only. No mainnet custody claim, no real vulnerability reports, admin and upgrade posture stated exactly.
- Prior art exists for escrow, deadlines, escalation, and quorum (Patch3Q, Hats, Immunefi, BugChan). The claimed novelty is in-product proof binding, patch replay attestation, public ghosting score, and agent filing bound to the arena. Marketing copy must not claim the table stakes as new.
