# GhostProof Proof Arena: QA log

Owner: QA and security lane. Companion: `qa/THREAT_MODEL.md`, `qa/TEST_PLAN.md`. Defects are reported here for the owning lane. This lane does not edit `contracts/` or `frontend/`.

## Run 1: 20 Dec 2026, about 09:37 to 09:45 WAT

Repo state at start of run: `~/workspace/ghostproof` contained only empty `docs/` and `mcp/` directories. During the run, parallel lanes landed `README.md`, `contracts/` (ghostproof 931 lines, arena-vault-vulnerable 82 lines, arena-vault-patched 82 lines), `frontend/` (static, zero dependencies), `docs/`, and `mcp/`. Checks below ran against that landed state, read-only. Frontend build and QA ran on a copy under `/tmp/gp-frontend` so the repo tree was not modified. Contract build output was directed outside `contracts/`.

### Results

| Check | Command or method | Result |
|---|---|---|
| Contract unit tests present | `grep -c '#[test]' contracts/*/src/lib.rs` | 0 tests in all three contracts |
| Contract test run | `cargo test` with `CARGO_TARGET_DIR` outside the repo | See defect D2 and the update note below |
| Frontend build | `node scripts/build.mjs` on a copy | PASS, dist produced: index.html, styles.css, app.js, config.js, config.json |
| Frontend QA script | `node scripts/qa.mjs` on a copy | FAIL overall, details in D3. Screenshots produced (desktop 200,310 bytes, mobile 59,284 bytes), console errors 0 on every screen, judge flow drain, file, ghost, flip, pay, attest passed with ghostScore 47 |
| Em dash in user-facing copy | grep for U+2014 across repo markdown, html, js | None found outside `qa/`, none in owned files |
| Placeholder scan | grep for placeholder, lorem, TODO in README, frontend, docs, mcp | README still says tests TO FILL with counts once qa lands. Frontend copy mentions placeholders filling in from session and config.json program id. See D4 |
| Arena vulnerable versus patched diff | `diff -u` on the two arena `lib.rs` files | PASS. Only difference is comments plus `caller.require_auth()` in patched withdraw. The named bug is missing authorization, fix is exactly that line |
| Auth entry point inventory | grep `pub fn` and `require_auth` in ghostproof contract | 18 state-changing functions, each shows a `require_auth` call site in grep. Stored-owner comparison present in withdraw, pause, update_auditors. Full per-function negative tests still missing, see D1 |
| Reserve accounting spot check | grep pool and reserved in ghostproof contract | `pool` is unreserved, `reserved` tracked separately, withdraw capped at `pool`, commit moves pool to reserved, payouts and releases decrement reserved. Matches invariant I1 and I8 on inspection, unproven by tests, see D1 |
| Auditor snapshot spot check | Read `update_auditors` | Rotates program auditors for future cases, comment states open cases keep frozen set. Snapshot behavior unproven by tests, see D1 |
| Storage types spot check | grep storage calls | Instance for token and counters, persistent for programs, cases, report and proof keys. No temporary storage found. Matches T-TTL-1 on inspection |

### Defects, ranked

D1. High. Contracts ship zero automated tests. Every required test ID in `qa/TEST_PLAN.md` section 1.2 is currently unimplemented, including reserved withdrawal, quorum replay, double pay, deadline boundaries, and negative auth tests. Code inspection looks aligned with invariants I1, I2, I8, but inspection is not proof and judges score what they can confirm. Owner: contracts lane. Close by: `cargo test` passing with named tests covering at least the Critical and High attack IDs A1, A2, A3, A7, A8, A11, A15, test count stated in README.

D2. Medium. First `cargo test` attempt failed before compiling project code: `No space left on device` writing to `/tmp`, which is a 512 MB tmpfs at 100 percent. This is a VM environment limit, not a contract defect, but it will bite any lane building with default temp or target paths. Workaround used: `CARGO_TARGET_DIR` under the home filesystem. Owner: infra note for all lanes. Close by: build and test commands in README using a target directory on the home filesystem, or `/tmp` cleaned.

D3. Medium. Frontend QA script fails: `data-qa` attribute missing (reported as FAIL null) on arena, file, room, programs, and explorer screens at both desktop 1440x1000 and mobile 390x844, and on passport desktop. Passport mobile and agent at both sizes pass. Console errors are 0 everywhere and the judge flow passes, so this reads as a QA hook timing or emission bug rather than broken screens, but overflow and error checks for those screens are therefore unverified. Owner: frontend lane. Close by: `node scripts/qa.mjs` printing QA PASSED, then this lane re-runs it on a copy.

D4. Low. README test count line still says TO FILL, and frontend agent screen copy talks about placeholders filling in from session and config. Honest for now, must be replaced with real counts and real contract IDs before submission, per test plan F-UI-3 and submission checklist. Owner: docs and frontend lanes.

### Not yet checked

- Testnet deployment, Friendbot funding, and the 14 transaction proof chain: no contract IDs or transaction links existed in the repo at this run. All 14 link slots in `qa/TEST_PLAN.md` remain TODO.
- Clean-clone one-command verification: not run, repo is not yet in a submittable state and no git remote work was authorized in this lane.
- Browser visual verdict per screen: screenshots exist from the QA script but a scored visual pass waits for D3 fix and seeded chain state.
- MCP wrapper behavior: files exist, not exercised in this run.

### Update note

Cargo test outcome and any test files landed by the contracts lane after this run will be appended as Run 2. A defect closes only by re-running the failing check.

## Run 2: 20 Dec 2026, about 09:45 to 09:58 WAT

Contracts lane landed test files during Run 1. Re-ran the full contract suite read-only, build output outside the repo, then deleted the scratch target directory.

Command: `CARGO_TARGET_DIR=$HOME/workspace/.qa-cargo-target cargo test` in `~/workspace/ghostproof`, cargo from `~/.cargo/bin`. First full compile took 14m 50s. Exit 0.

Result: 25 passed, 0 failed.
- ghostproof: 19 passed, including happy path tranches and attestation, reserved funds cannot be withdrawn, duplicate priority with receipt and bond refund, replay protection, payout commitment mismatch, escalation after missed ack and missed decide deadlines, invalid quorum and double votes, auditor set frozen per case, clean reject refund, spam quorum slash to pool, reject without spam quorum refund after timer, tranche 2 on disclosure timer, attestation mismatch and wrong caller, disclose unpaid case releases everything, auth matrix roles and missing auth, paused program and invalid config and insufficient pool, ghosting counters, randomized sequence preserves money invariants.
- arena-vault-vulnerable: 3 passed, including drain attack works.
- arena-vault-patched: 3 passed, including same drain attack fails.

Warnings: 19 deprecated `events().publish` warnings in ghostproof, 2 in each arena vault. Not failures, but the SDK now prefers `#[contractevent]`. Low defect D5 for contracts lane, fix or accept in writing before submission so build output is clean for judges.

Defect updates:
- D1 downgraded from High to Medium and narrowed. The Critical and High attack paths now have named passing tests. Remaining gaps against `qa/TEST_PLAN.md`: no `env.auths()` exact-authorization assertions found (tests use `mock_all_auths`, with an auth matrix test for roles and missing auth), no TTL extension assertions (`extend_ttl` calls exist in lib.rs for instance, program, case, report, and proof keys, untested), deadline boundary tests at minus 1, exactly at, plus 1 not separately named. Close by adding those three test groups or recording a waiver.
- D2 stands as environment note. The successful run used a target directory on the home filesystem.
- D3 stands. Frontend QA script not re-run in Run 2, no evidence of a fix yet.
- D4 stands, now easy to close: README can state 25 contract tests passing.

Still not checked: testnet deploy and 14 transaction proof chain (no contract IDs or links in repo yet), clean-clone one-command run, scored visual pass, MCP wrapper exercise.

## Run 3: 20 Dec 2026, integration lane

All lanes landed. This run integrated them: filled frontend config from
`contracts/DEPLOYMENTS.md`, fixed defect D3, filled README proof chain,
added `run.sh` and `.env.example`, verified a clean run, re-ran contract
tests, and made the initial git commit on `main`. No push, no preview
deploy. Stellar testnet only, demo funds only.

### Results

| Check | Command or method | Result |
|---|---|---|
| Config fill | Parsed `contracts/DEPLOYMENTS.md` programmatically into `frontend/src/config.json` | PASS. 4 contract IDs (escrow, arena vulnerable, arena patched, native XLM SAC), 3 auditor addresses, 30 unique transaction hashes linked. Failed replay and invalid quorum carry a SIMULATION REJECTION note and no hash, because no transaction was submitted. Patched vault deploy links its contract page, deploy tx hash was not recorded |
| D3 fix | `data-qa` now emitted synchronously on every render in QA mode, refreshed at 50ms and 400ms. Root cause: the hook was set only by a lone 400ms timer, and headless dump-dom could snapshot before it fired | Fixed in `frontend/src/app.js` |
| Frontend QA | `node scripts/qa.mjs` in `frontend/`, run three times during integration | QA PASSED every run. All 7 screens ok at 1440x1000 and 390x844, console errors 0, judge flow drain, file, ghost, flip, pay, attest ok with ghostScore 47. Fresh `frontend/qa-desktop.png` (224,948 bytes) and `frontend/qa-mobile.png` (64,597 bytes) show TESTNET LINKED, ON-CHAIN contract links, and the SIMULATION REJECTION label |
| Bug class copy | Compared frontend copy against arena contract source | Fixed a mismatch: frontend said reentrant withdraw, the deployed arena bug is missing authorization (`withdraw` trusts caller, no `require_auth`, patch adds it). Copy, attack log, and report default now match the contract |
| Contract tests | `TMPDIR` on disk, `PATH` including `~/.cargo/bin`, `cargo test --workspace` | PASS. 25 passed, 0 failed: ghostproof 19, arena vulnerable 3, arena patched 3. Compile took 11m 04s on this VM |
| Deprecated events | Warnings from the test run | 23 deprecated `events().publish` warnings (19 ghostproof, 2 per arena vault). Left as is: converting 20 publish sites to `#[contractevent]` types is not trivial and would change event shapes versus the deployed testnet contracts. Accepted for submission, revisit after |
| Clean run | Fresh copy to `~/workspace/ghostproof-clean-check` (no `target/`, no `frontend/dist/`, no `.git`), `PORT=4319 ./run.sh`, curl, kill, delete copy | PASS. Build ok, server printed its URL, HTTP 200 for `/` and `/config.js`, config carries the escrow contract ID and SIMULATION REJECTION notes. Server start was slow under parallel cargo compile load, first curl attempts refused, then 200 |
| README | TO FILL rows replaced from DEPLOYMENTS.md | PASS. 33 proof rows (30 transactions, patched deploy contract link, 2 simulation rejections), contract IDs, 25 test count, exact `./run.sh` command, honest limits cover simulation rejections, MCP stub, and demo clock compression. Live demo link and demo video stated as not yet done, not faked |
| MCP stub | `python3 mcp/ghostproof_mcp.py check_case --case-id 1` | PASS. Prints plan only, stub true, names the deployed testnet escrow contract, signs and submits nothing |
| Secret scan | Grep for Stellar secret seeds (S plus 55 base32), private key markers, key files | PASS. None found. Only policy mentions of seed phrases in qa docs. `.gitignore` covers `target/`, `frontend/dist/`, `.env`, keys |
| Em dash | Grep U+2014 across repo excluding `target/` and `dist/` | None found |
| Git | `git init -b main`, staged tree inspected | 64 files, no `target/`, `dist/`, or `.env` staged. Initial commit on `main`, not pushed |

### Defect updates

- D1: narrowed state stands. 25 named tests pass. Remaining gaps: no exact
  `env.auths()` assertions, no TTL extension assertions, no separately named
  deadline boundary tests.
- D2: stands as environment note. This run used `TMPDIR` on the home
  filesystem and the in-repo `target/` on disk.
- D3: CLOSED. `node scripts/qa.mjs` prints QA PASSED, all screens both
  viewports, three consecutive runs.
- D4: CLOSED. README states 25 tests and real contract IDs, frontend agent
  screen no longer talks about placeholders.
- D5 (deprecated events): accepted in writing above, not fixed.

### Still open, owned outside integration

- Live demo link: not deployed. Coordinator handles GitHub route and any
  preview deploy.
- Demo video: not recorded, script in `docs/DEMO_SCRIPT.md`.
- `docs/DORAHACKS_DRAFT.md` and `docs/OUTREACH_DRAFT.md` still carry TO FILL
  rows for repo URL, demo link, video, team, and outreach names. Those need
  Daud or coordinator inputs, none invented here.
- `qa/TEST_PLAN.md` proof chain link slots still say TODO. The links now
  exist in README and `contracts/DEPLOYMENTS.md`, ticking the plan boxes is
  a QA lane call.
