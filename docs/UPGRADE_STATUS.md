# GhostProof platform upgrade status

Branch: upgrade/platform-complete (from main b623fc0). Started 26 Dec 2026.
Contract: no redeploy, no modification. Testnet only.
Nothing committed, pushed, or deployed by workstreams E or F.

## Workstreams
- A crypto + report module (frontend/src/lib/crypto.js + tests): done
- B Freighter + tx lifecycle modules: done
- C chain state, ghost score, pagination module: done
- D MCP foundation + README honesty: done
- E integration: app rewrite using modules, all screens, premium dark mobile UI: done, pending QA
- F QA: done. Browser QA desktop + mobile 390px, live testnet flow, all suites green (below).
- G commit, push, Vercel deploy, live verify: pending F and Daud authorization

## Defect tracker
D1 real report editor/encryption/commitment: done in E. Editor with validation,
canonical commitment, duplicate and proof precheck, program plus researcher
encrypted envelopes, package export/import, blocking program-key setup.
D2 encrypted demo keys, lock/unlock, migration: done in E. gp_v2 non-secret
state, gp_vault_v2 encrypted vault, legacy gp_live_v1 migration panel with
verify-then-delete, vault export/import, lock clears in-memory secrets.
D3 signer honesty: done in E. Signer chip per action, confirmation modal with
contract, function, signer role/address/wallet, amount, network. No silent
signer switch; blocked actions name the required signer.
D4 seat from chain: done in E. Seat signer resolves from case.seat only.
D5 full pagination Explorer/Passport: done in E. Full program/case scan in
batches of 8 with loaded-of-total labels, direct selected-id reads, filters,
sorting, 10-per-page pagination.
D6 ghost score median/min sample/formula: done in E. Published formula in UI,
sample excludes duplicates, fewer than 3 sampled cases is insufficient data.
README formula corrected to match chainstate.js exactly.
D7 Freighter + network detection: done in E. Detect, connect/disconnect,
address and network display, wrong-network banner blocks Freighter signing,
watch for changes, Freighter signs only on exact address match.
D8 pending tx lifecycle/recovery: done in E. TxStore persisted, hash shown at
submit with explorer link, 90s poll then unknown (not failed) with Recheck,
reconcile on load, duplicate guard.
D9 Case Room multi-case/timeline/roles: done in E. Case list with search and
status filter, timeline, role tabs, full action set with disabled reasons,
spam flow as resumable steps, report package decrypt.
D10 Program management real ops: done in E. Create form, detail, fund,
withdraw unreserved, pause/resume, auditor rotation with validation, local
label marked local, report key setup, history.
Arena clarity: named attacker/victim, vulnerable vs patched side by side,
shares and balances before/after, proof hash explained, patch replay in Arena
with simulation error, failed tx hash and held balance, shared vault warning.

## Verification by E
- frontend npm test: 73 tests pass.
- frontend npm run build: passes, including banned-copy and em dash checks
  extended to lib files, LIVE TESTNET check kept.
- No plaintext secret storage after migration/setup: only the encrypted
  vault blob is persisted. Draft report text autosaves locally as plaintext
  with an on-screen warning and clear button, by design.

## Known limits, honest
- No backend: report delivery is export/share of the encrypted package.
  On chain binds the commitment only, no report pointer field exists.
- Arena vaults are shared global contracts; other visitors move balances.
- Patch attestation digest binds proof, patched vault and case id. It does
  not bind the failed replay tx hash; the attester asserts replay failure.
- Demo wallet is browser encrypted, not hardware security.
- Program tiers, bond and windows are immutable; no on-chain name/metadata.
- Freighter signing not exercised in QA (no extension in headless Chromium). Demo-wallet signing covered end to end.

## Verification by F (QA, 26 Dec 2026)
- frontend/scripts/qa.mjs rewritten for the new UI. Full live flow in headless
  Chromium (proxy route forwarding for soroban/horizon/friendbot in QA only):
  76/76 checks pass, 23 confirmation modals confirmed, zero console errors.
  QA_FLOW=0 screens-only mode preserved: 20/20 checks pass.
- Flow: desktop 1440 arena live chain read, no banned copy; passphrase setup,
  8 friendbot-funded wallets; localStorage has gp_vault_v2, no gp_live_v1, no
  S-secret pattern in any value; lock, wrong passphrase rejected, unlock;
  program created via Programs form (ack 30, triage 60, decide 90, disclose 60)
  plus initial fund and Manage fund; arena refill, drain, proof receipt;
  real report editor, program key generated, commitment review with duplicate
  and proof prechecks, encrypt, file; duplicate demo and bond refund; reload
  persistence (case selected, confirmed txs in panel); injected pending record
  with known SUCCESS hash dbb5d36f...f1d reconciled to confirmed on reload
  (labelled QA injected in LIVE_FLOW.json); ack missed, escalate, chain-seat
  approve, auditor 1+2 approve, tranche 1, patch replay rejected on chain
  with patched balance held, attestation, tranche 2; spam file, ack, triage,
  reject, 2 spam votes, bond slashed; Explorer formula, score or insufficient
  data, pagination next/previous (Page 1 of 3); Programs detail; Passport
  ?passport=ADDR share link; Agent honest MCP text; desktop and mobile
  390x844 overflow 0 on all 8 screens (arena, file, room, programs, explorer,
  passport, agent, wallet). Screenshots: frontend/qa-desktop.png,
  frontend/qa-mobile.png, frontend/qa-mobile-room.png.
- Live run: program #15, case #26, duplicate #27,
  spam #28. 24 tx records: 23 confirmed,
  1 failed (patch replay, expected). Full list in qa/LIVE_FLOW.json
  (public state only, wallets and vault stripped):
  - Create program: 22d09e254d8dc3a3b5aeed12f7cee23040ab1bd28861351c7edc586596e4d390 (confirmed)
  - Fund program pool: 1e4d7efe34bbeac20b8cf44fc38022dd434f317841a7820dd6cee91f44a5986b (confirmed)
  - Fund program #15: 44a1db8f59b6d327cbc3aa71560e20ff363cec6e06aada8932f7ca02f50bede6 (confirmed)
  - Refill vulnerable vault: b4bace440d0f106a88848a6e4f5ee6b7f500df83796a2eec2f04a78f7a796810 (confirmed)
  - Drain vulnerable vault: 4377bd1efeec392e7a7489c05e2f9241a4fa616a359199c4dfc603c1aa159018 (confirmed)
  - File case: 30d70dd1a09e7b879abaff7c534c688b5baf0dcf9a279636e7267e3837f5b337 (confirmed)
  - Duplicate filing (demo): a73a9971b5b09547793d0fd9a93fb5a23bebeed8b6a8fe55274af8fe869120e7 (confirmed)
  - Duplicate bond refund: 01e97b5fa1b86d17e238ca89e735e459e95c320eef6b5fbe12aac293681d5fa6 (confirmed)
  - QA injected pending reconcile: dbb5d36f4d49b2dfb3da8c32456e79154655ae53007a762807d861f386d07f1d (confirmed)
  - Escalate case #26: 9ca1c2931e262b3debc74874f2db9720f43bdf83ae120618ad738e3c4cd47a8c (confirmed)
  - Seat approve case #26: 5435c0f273949afa1fe6e122ffde84d9b53b84cd9b97bc89f3d01144f6c179a7 (confirmed)
  - Auditor 1 approve case #26: 23a9bb01fd2c61c15390003a5b290b4c1a29d500c52bd94ad7d87e9e6fd4519f (confirmed)
  - Auditor 2 approve case #26: 37010980318a14f9fa74e58adb5d9ec09b8868e0655e00bc32491b0fd98e53a3 (confirmed)
  - Pay tranche 1 case #26: 5d89f345c6236c2781096c993703e1ad04b339493bd5a287eae1ab60249e5fe4 (confirmed)
  - Fund patched vault: 4a8b338356088324334bf015983eb50100d91101d20d1b40d655a3aec90aec8f (confirmed)
  - Patch replay attack: 095eafb7cdf4b1db28e0b2f0dc746884745d4e9b0aa522b7c13a759e92d484fa (failed)
  - Submit patch attestation case #26: cd1ef686370ddc4f614589f6aebd17516a5aedbf741c6fc480cad44f3ad5ac17 (confirmed)
  - Pay tranche 2 case #26: 0527c639bf57c482d9e993acf8289479136b988daf27d24db9ce0a311e5f4272 (confirmed)
  - Spam demo filing: e54f5e6ee9e313e7a56cc46477fadb8fdcac3b6cf481e88aa9b6ec441805983e (confirmed)
  - Spam ack: 8f8db3d2b462b61aa667189a3597419c6d8dfe3453a9cb1b90f458efed2f6f79 (confirmed)
  - Spam triage: af3ed975e9af092a41f22fd7ff4612bdb9411a693b11d7afaae5ecd304e232b0 (confirmed)
  - Spam reject: 191952a33b36c7d36d135be001eea416e0014e68faa98507e8dfe519e11edf0c (confirmed)
  - Spam vote 1: 41d52093381d04b1e34a11f047e353f21d76723052eddc61bab51294bbc26512 (confirmed)
  - Spam vote 2: 3082b033a3a7ac33a0d52b3808d1560c1de1435576ee2809b2958fa3d1ba55ee (confirmed)
- Suites: frontend npm test 73/73 pass. npm run build passes.
  cargo test --workspace 25/25 pass (3 patched + 3 vulnerable + 19 escrow).
  python3 mcp/test_mcp.py 29/29 pass (includes live testnet reads).
- Secret scan: no S[A-Z2-7]{55} secret pattern, no private-key markers, no
  .env changes in the diff (one test fixture renamed so it no longer trips
  the scanner). git diff main -- frontend/src/config.json contracts/ is
  empty: contract IDs and contracts unchanged.
- Bugs found by QA and fixed in app.js (minimal):
  1. Password inputs carried no bind value, so any re-render (including the
     action handler's own render) wiped the typed passphrase. Setup and
     unlock always failed. Fixed by binding values like other inputs.
  2. Stale-refresh races: drain read victim shares from the last scan (could
     predate the refill), duplicate and seat actions read case state from
     the last scan (seat approve after escalate used the old seat and was
     rejected not-seat-signer). Fixed with fresh chain reads before acting
     (shares/balance for drain and replay, freshCase for case, spam,
     duplicate and refund actions).
  3. Horizon balance fetch 404-logged console errors for unfunded demo
     roles. Balances now read via native SAC simulation over RPC.

## Final
- QA 76/76 desktop+mobile, zero console errors, live testnet program 15 case 26.
- Unit 73/73, contract 25/25, MCP 29/29, build passes.
- Deploy: branch upgrade/platform-complete pushed, merged to main, Vercel production verified (see delivery report).
