# GhostProof existing-feature repair audit

Date: 20 Dec 2026. Phase 0 only. No app code changed, nothing pushed, nothing deployed.
Scope: repo at commit b623fc0, live https://ghostproof-arena.vercel.app (HTTP 200 checked),
contracts in contracts/DEPLOYMENTS.md, TEST_WALLETS_REPORT.md, qa/LIVE_FLOW.json, README.md.
Deadline frame: submit 28 Dec 2026, close 29 Dec 2026 21:00 WAT.

## Verdict

The chain core is real and strong. The product layer is a guided judge flow, not yet a usable
platform. Every money action signs a real testnet transaction and state reads come from Soroban
RPC, which is the right foundation and must be preserved. The defects are concentrated in
identity, disclosure content, data completeness, case and program management, and transaction
recovery. None of the top defects needs a contract redeploy to fix before 28 Dec. Two optional
contract changes are documented in section 5 and should not block the repair.

Verified in this audit:
- cargo test --workspace: 25 passed, 0 failed (19 escrow, 3 vulnerable arena, 3 patched arena).
- Fresh-wallet contract run: 38 of 38 steps behaved as expected (TEST_WALLETS_REPORT.md).
- Live browser flow: 22 transactions, 21 SUCCESS, patch replay FAILED as required (qa/LIVE_FLOW.json).
- Live site serves current config with the deployed contract IDs.

## 1. Current state by section

### 1.1 Arena
Works: refill 100 testnet XLM from program wallet, drain signed by researcher with victim set as
caller, balance before and after read from chain, proof hash is SHA-256 of the real drain tx,
patch replay submits the identical attack and shows the failed tx hash and held balance.
Gaps: attacker and victim are never named on screen, share ownership before and after is not
shown, attacker balance gain is not shown, patched comparison is one balance number, explanation
is one line, replay lives in Case Room not Arena, vaults are shared global contracts so other
visitors change the balances a judge sees.

### 1.2 File Case
Works: commit_case with bond, reserve, payout commitment verified on chain, duplicate priority
by report hash, duplicate bond refund.
Gaps: there is no report. Report hash is generated from a template string in code
(frontend/src/app.js line 230). No editor, title, description, impact, reproduction steps,
evidence, encryption, severity choice (fixed High, line 238), program choice, payout choice,
duplicate precheck, or public versus confidential explanation. This is the single largest
credibility gap against the spec: never submit fabricated report content as a genuine disclosure.

### 1.3 Case Room
Works: countdowns from on-chain deadlines, ack, triage, decide approve, escalate, seat approve,
auditor approvals, both tranches, patch replay, attestation, spam bond macro.
Gaps: one local case only, no case selection, no event timeline, no researcher, program, or
auditor views, every button shown to every role, no reject path for the main case, no disclose
or close actions in UI, no unavailable-action explanations, seat signer derived partly from
local tx history (line 331), spam flow is one opaque macro button.

### 1.4 Programs
Works: table of recent programs with pool, reserved, tiers, cases, ghost score from chain.
Setup creates one program with hardcoded config tiers, bond, and windows (config.json judgeFlow).
Gaps: no creation form, detail page, reward, bond, deadline, or auditor configuration, no fund,
withdraw, pause, resume, or auditor rotation in UI, no program history. The contract already
supports fund_program, withdraw_program, set_paused, update_auditors, so this is frontend work.
Contract limit: tiers, bond, and windows cannot be changed after creation, and programs have no
name or metadata field.

### 1.5 Explorer
Works: ghost score and counters from contract state, recent cases table.
Gaps: refresh loads only the last 6 programs and last 10 cases (lines 152 to 155), Explorer
shows 3 program cards, no search, filters, pagination, comparison, median times, deadline
compliance, or payout statistics. Score formula is undocumented in UI and README, uses average
ack seconds, counts paid cases not paid amount, and returns 100 for a program with zero cases
(lines 171 to 177). README claims median times from events, which the app does not compute.
That claim must be fixed in code or corrected in copy.

### 1.6 Passport
Works: cases, paid total, bond outcomes for the researcher wallet from loaded cases.
Gaps: computed over the same last-10-cases window, so history silently truncates. The screen
admits loaded window in empty state only. No profile, shareable verification link, duplicate
receipts, patch attestations, or evidence links per claim.

### 1.7 Wallet and roles
Works: 8 role wallets created in browser, friendbot funded, balances from Horizon, role switcher,
reset with confirm, testnet warning.
Gaps: secret keys stored in plaintext localStorage in one blob with all app state (lines 19 to
26, 194). Active role is cosmetic: it changes only the balance label, while each action signs
with a hardcoded role, so the displayed signer and the actual signer differ. No external wallet
(Freighter) support, no network detection (testnet hardcoded), no session lock, disconnect,
import, or export. Setup partial failure (friendbot or program creation) leaves half state with
no recovery path except reset.

### 1.8 Transaction engine
Works: simulate before submit, assemble, sign, send, poll getTransaction every second up to 40
times, success only shown after SUCCESS status, failed patch replay hash surfaced, contract
errors mapped to plain text, global busy flag blocks double clicks.
Gaps: pending hash is never shown before confirmation, poll timeout after 40 seconds logs
UNKNOWN and throws with no resume, refresh during pending loses the transaction entirely,
no retry with sequence refresh, fixed fee, multi-tab use can collide on sequence numbers,
tx log capped at 40 entries, no per-action signing confirmation showing signer, contract,
function, and amount.

### 1.9 Persistence
Works: wallets, programId, caseId, duplicate and spam case IDs, drain proof, report hash, patch
replay, tx log, active role, and screen hash survive refresh. Chain state is re-read on load and
every 20 seconds.
Gaps: no schema version or migration, one corrupted blob loses everything, myCase and myProgram
search only the loaded window so an older case vanishes from Case Room after enough new cases,
log lines and notices are not persisted, report content does not exist to persist, selected
workspace beyond screen hash is not restored.

### 1.10 Visual and interaction
Works: unique case-rail side menu with live status, mobile drawer, focus states, reduced motion,
no horizontal overflow at 390px in QA.
Gaps: workspace is light bone paper, not the premium dark interface in the spec. Tables scroll
sideways on Android. Topbar status hidden on mobile. Case Room re-renders every second, which
fights screen readers and text selection. No charts, no detailed transaction view, action states
are disabled buttons with no reason. QA screenshots predate current copy.

### 1.11 Testing
Works: 25 contract tests including randomized money invariants, auth matrix, frozen auditors,
duplicate, escalation, spam slash, disclosure timer. Wallet harness 38 of 38. Browser QA drives
the full live flow and checks banned copy and overflow.
Gaps: no frontend unit tests, QA is one happy path with fresh wallets, no refresh persistence
test, no pending or timeout recovery test, no role-view test, no external wallet test, no
explorer recomputation test, no accessibility pass beyond overflow and console errors.

## 2. Ranked defects

Severity: P0 blocks trust or funds, P1 core feature unusable or misleading, P2 usable with
friction, P3 polish.

| ID | Sev | Defect | Evidence | Fix | Contract change | Phase |
|---|---|---|---|---|---|---|
| D1 | P1 | Report hash fabricated from template string, no disclosure workflow, no encryption | app.js:230, screenFile has no inputs | Real editor, validation, SHA-256 of canonical report, client-side encryption, public versus confidential panel, severity and payout confirmation | No, pointer stays off chain, hash binds content. Optional pointer field is section 5 | 2 |
| D2 | P1 | Secret keys plaintext in localStorage, one blob with all state | app.js:19-26, 194 | Split storage, encrypt demo keys with session passphrase or WebCrypto key, lock and disconnect, clear demo versus external labeling | No | 1 |
| D3 | P1 | Active role cosmetic, signer differs from displayed role | app.js:26, 632-661, actions hardcode roles | Signer banner per action, role switch changes signer where authorized, unauthorized actions disabled with reason | No | 1 |
| D4 | P1 | Seat signer partly from local txLog, not chain seat | app.js:331, case.seat exists on chain | Compare case.seat to role wallets, sign only with matching wallet, show seat address and flip state from chain | No | 1 |
| D5 | P1 | Explorer and Passport truncated to last 6 programs, last 10 cases, presented as complete | app.js:152-155, 562-583 | Paginated ID scan with progress, cache, completeness label with counts loaded of total | No | 4 |
| D6 | P1 | Ghost score formula undocumented, average not median, zero-case program scores 100, README overclaims medians from events | app.js:171-177, README line 13 | Publish formula, compute medians from full case set, no score under minimum sample, fix README to match | No | 4 |
| D7 | P1 | No external wallet, no network detection | No Freighter code, PASS hardcoded app.js:9 | Freighter connect, testnet check, sign via wallet, demo wallets remain judge path | No | 1 |
| D8 | P1 | Pending tx invisible, 40s poll timeout unrecoverable, refresh loses pending | app.js:101-116 | Pending panel with hash and explorer link at submit, persist pending, resume polling on load, timeout state with recheck | No | 1 |
| D9 | P1 | Case Room single local case, no selection, timeline, or role views, no reject, disclose, close in UI | screenRoom app.js:475-530 | Case picker, timeline from case timestamps and events, three role views, full action set with reasons | No, contract has decide, disclose, claim_bond_refund | 3 |
| D10 | P1 | Programs read-only, creation hardcoded | screenPrograms, setupProgram app.js:205-215 | Create form, detail page, fund, withdraw unreserved, pause, resume, auditor rotation, history | No for listed items. Tier, bond, window edits need new program or section 5 | 3 |
| D11 | P2 | Arena does not name attacker and victim, no share or gain comparison, shared global vault interference | screenArena app.js:403-437 | Before and after table for vault, victim shares, attacker balance, patched twin side by side, plain-language result | No. Per-user clone needs factory, section 5 | 2 |
| D12 | P2 | Patch attestation binds digest, not the failed replay tx, auditor assertion is trust based | lib.rs submit_patch_attestation, app.js attestPatch | Show attester, digest inputs, failed tx beside attestation, label trust assumption in UI | Optional, section 5 | 2 |
| D13 | P2 | Duplicate detection only after filing, no precheck | fileDuplicate flow | Precheck report hash against loaded cases and contract index via simulation, warn before bond is taken | No | 2 |
| D14 | P2 | Spam macro opaque, multi-tx with partial failure states hidden | spamFlow app.js:283-309 | Step list with per-step status, resume from chain state | No | 3 |
| D15 | P2 | Persistence fragile, no schema version, older case falls out of window | app.js:19-26, 168-169 | Versioned storage, direct get_case and get_program by saved ID, restore workspace and pending tx | No | 1 |
| D16 | P2 | Setup partial failure leaves half state | setupWallets, setupProgram | Idempotent setup steps with status and retry, friendbot error detail | No | 1 |
| D17 | P2 | update_auditors validation weaker than create: duplicates and owner allowed | lib.rs:293-310 vs 183-215 | Frontend validation now, contract fix only if redeploy approved | Yes, optional | 3 |
| D18 | P2 | Light workspace, sideways tables on Android, per-second rerender | styles.css, app.js render interval | Premium dark redesign, card tables on mobile, targeted countdown updates | No | 5 |
| D19 | P2 | MCP filing is stub, screen implies tool filing works | mcp/README.md, screenAgent | Wire stub to real testnet invocation or label stub plainly in UI | No | 4 |
| D20 | P3 | QA screenshots stale, no frontend unit or recovery tests | frontend/qa-*.png, scripts/qa.mjs | Test matrix section 4 phase 6, fresh screenshots each phase | No | 6 |

No P0 found. Contract money invariants held in tests and live runs. D2 would be P0 on mainnet,
it is P1 here because funds are testnet only and labeled, but it must be fixed before any
real-value use and judges will read it as a security product defect.

## 3. What must be preserved

- Real signed transactions for every action, chain reads for every number, no mock data return.
- Proof binding: drain tx hash to proof hash to case. Duplicate priority by commitment.
- Frozen auditor set per case, seat flip on escalation, 2 of 3 quorum, tranche rules,
  reserved funds untouchable, bond slash only on auditor confirmation.
- 25 contract tests, wallet harness, live QA flow, banned-copy build checks, no em dash rule.
- Case-rail side menu identity and short copy standard.

## 4. Phased repair plan to 28 Dec submit

Each phase ends with: files modified, functionality improved, contract changes, test results,
remaining defects, known limitations. No push or deploy without Daud authorization per phase.

### Phase 1, core trust, 21 to 22 Dec
Wallet and signer honesty, tx engine, seat from chain, persistence.
Files: frontend/src/app.js, index.html, styles.css, new frontend/src/wallet.js and tx.js if split.
Work: D2, D3, D4, D7, D8, D15, D16. Encrypted demo key storage with lock, Freighter connect
with network check, signing confirmation panel, pending tx persistence and resume, versioned
storage, direct ID reads for saved program and case, idempotent setup.
Tests: refresh mid-pending recovery, wrong network rejection, lock and unlock, seat signer
match after escalation with cleared txLog, setup retry after forced friendbot failure.
Exit: displayed signer always equals actual signer, no plaintext secrets at rest, pending tx
survives refresh.

### Phase 2, Arena and File Case, 22 to 24 Dec
Files: frontend/src/app.js, styles.css, docs for report format.
Work: D1, D11, D12, D13. Arena before and after comparison with named attacker and victim,
shares, gain, patched twin, plain-language authorization explanation. Report editor with title,
description, impact, reproduction, evidence links, severity, validation, canonical SHA-256,
client-side encryption with researcher-held key, payout confirmation, bond and reward preview,
duplicate precheck, public versus confidential panel, proof receipt.
Tests: hash recomputed from exported report matches on-chain report_hash, duplicate precheck
warns before bond, arena numbers match explorer reads, encrypted report decrypts only with key.
Exit: a real written disclosure can be filed end to end, nothing fabricated.

### Phase 3, Case Room and Programs, 24 to 25 Dec
Files: frontend/src/app.js, styles.css.
Work: D9, D10, D14, D17 frontend validation. Case selection, timeline, researcher, program,
and auditor views with authorized actions and reasons, reject, disclose, close, spam steps.
Program create form, detail, fund, withdraw unreserved, pause, resume, auditor rotation,
performance and history from cases.
Tests: each role view against live cases in every status, unauthorized action blocked in UI and
rejected on chain, withdraw cannot touch reserved, pause blocks new cases only.
Exit: a program owner and researcher can run a case without the guided judge script.

### Phase 4, Explorer, Passport, MCP honesty, 25 to 26 Dec
Files: frontend/src/app.js, README.md, mcp/.
Work: D5, D6, D19. Paginated complete history with loaded-of-total labels, search and filters,
program comparison, median ack and decision, deadline compliance, escalation rate, verified
payout totals, published score formula with minimum sample. Passport complete history,
duplicate receipts, attestations, shareable verification link by address. MCP wired to real
invocation or relabeled stub in UI and README.
Tests: independent recomputation script matches explorer for all programs and cases, passport
totals match chain scan, share link loads read-only without wallets.
Exit: no statistic presented beyond the data actually loaded.

### Phase 5, visual premium dark, Android first, 26 to 27 Dec
Files: frontend/src/styles.css, index.html, app.js render paths.
Work: D18. Premium dark workspace keeping case rail, professional typography, dashboard
hierarchy, transaction detail views, score and deadline visualizations, card layouts instead of
sideways tables on Android, targeted countdown updates, accessibility pass.
Tests: 390px and desktop screenshots every screen, contrast check, keyboard path, screen reader
spot check, zero console errors, overflow zero.
Exit: Daud phone test passes on design and copy.

### Phase 6, full test matrix and submission pack, 27 to 28 Dec
Files: frontend/scripts/qa.mjs, qa/, README.md, docs/DEMO_SCRIPT.md.
Work: D20 plus spec section 11 matrix: wallet, roles, refill, exploit, replay, commitment,
filing, duplicate, refund, ack, triage, approve, reject, escalate, quorum, tranches,
attestation, explorer math, passport accuracy, tx recovery, refresh persistence. Preserve 25
contract tests, add frontend tests for hash canonicalization, score formula, pagination.
Demo video only after Daud finalizes. DoraHacks fields shown to Daud before sending.
Exit: submit 28 Dec with proof chain, live link, honest limits matching the shipped app.

### Cut list if time slips, in order
1. MCP real invocation, keep honest stub label.
2. Program comparison charts, keep table and medians.
3. Freighter signing, keep connect and network detection plus demo wallets. Cut only with
   Daud approval because D7 is P1.
4. Shareable passport link polish, keep address lookup.
Never cut: D1 real report, D3 signer honesty, D4 seat from chain, D5 completeness labels,
D8 pending recovery. Cutting those reopens the simulated and generic verdict.

## 5. Contract changes, documented before any implementation

None required for phases 1 to 6. The deployed contract already exposes every function the
repair needs. Optional changes, each requiring redeploy, new proof chain, and explicit Daud
authorization, ranked by value:
1. Encrypted report pointer and report metadata hash fields on commit_case, so the pointer is
   bound on chain instead of held only by the researcher. Value: disclosure completeness.
2. Attestation binding to failed replay transaction hash. Value: removes auditor assertion gap.
3. Program name, metadata, and update functions for tiers, bond, and windows for future cases.
   Value: real program management.
4. update_auditors validation parity with create_program (D17). Value: config safety.
5. Arena clone factory for per-user vault pairs. Value: no shared-vault interference.
6. Researcher case index for passport scans. Value: cheaper complete history, frontend
   pagination already solves correctness.
Recommendation: ship repair on the deployed contract. Revisit items 1 and 2 only if phases 1
to 4 finish early, because redeploy resets program and case history that Explorer and Passport
need to look complete.

## 6. Decisions needed from Daud before implementation

1. Approve phase order and start Phase 1, or reorder.
2. Demo wallet security level: session passphrase encryption, or Freighter-first with demo
   wallets as fallback. Recommendation: both, demo encrypted, Freighter supported.
3. Report encryption key custody: researcher-held key exported by user, or program public key
   encryption so only the program can read. Recommendation: program key plus researcher copy.
4. Contract stance: no redeploy before submission as recommended, or approve optional items.
5. Visual direction: premium dark workspace keeping amber, teal, rust case rail, confirm.
6. Push and deploy cadence per phase, each still needs his authorization.
