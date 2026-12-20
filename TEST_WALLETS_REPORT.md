# GhostProof fresh-wallet test report

Run: 2026-12-20T10:20:38.417373+00:00 UTC. Stellar testnet only, friendbot demo funds, no mainnet. Keys stored mode 600 under `.test-wallets/` (gitignored), public addresses only below.

Contracts: escrow `CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC`, vulnerable `CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC`, patched `CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN`.
Programs created: A=3 (1h windows), B=4 (20s windows). Cases: main=5, duplicate=6, escalated=7, spam=8.

## Wallets and balances (testnet XLM)

| Role | Address | Before | After | Delta |
|---|---|---|---|---|
| program | `GCJJGSMWEASUBKVTHRU5RRXWOHL7FDHRJKDWJ6EA45TBYL6PDHS4C6IZ` | 10000.0 | 9699.8313111 | -300.1687 |
| researcher | `GAKKTDLMZ5REAP5Y4PYF42ZZPUQO6QWWMVJLA4TKID6O66JKAXAGFRKF` | 10000.0 | 10024.7111991 | +24.7112 |
| duplicate | `GDHXFK4U4GBIN7DNKXDBIZ2DVZ4F3UHPWXRN6XBQNMLHGZBI4F3JNJ5F` | 10000.0 | 9999.8678402 | -0.1322 |
| auditor1 | `GAEFRIAATFGCRUAXRSX2LKJXZLFPRFUB4K4M3GIRCLQU7JCT5CYVKDKK` | 10000.0 | 9999.9886133 | -0.0114 |
| auditor2 | `GAZXJYFFRLHUFPAKGBONGPDKLZANLGRCZJ4WEQXI7U2RHUA2XGG2ZECQ` | 10000.0 | 9999.9923779 | -0.0076 |
| auditor3 | `GDMFZC2JDKV5ZHHI6XBQGBLMN5URDPLFPCTGZLI575UIZCIPR33L3YVA` | 10000.0 | 9999.9956617 | -0.0043 |
| spammer | `GCQKJBC4IMAHMQPAX65T4XZ6ZYPDL4Z7ZMABEXZRWFGD2OSQRUYSHL22` | 10000.0 | 9999.3573786 | -0.6426 |
| escalator | `GDNUC7RGQ5PAAMVI3BD3AN7VQOQYZMMM4R4C6OEPYUP4ARORD7LV57E6` | 10000.0 | 9999.9979681 | -0.0020 |
| payout | `GDWI6Q2NCCSOYDWTK3W27O4A6PXF4YLUF72PNIBQPUFRCSLXDFYXOXHE` | 10000.0 | 10012.5 | +12.5000 |

Payout balance before tranche1: 10000.0 testnet XLM. Tranche1 + tranche2 + escalated tranche1 should add 5 + 5 + 2.5 = 12.5 testnet XLM to payout.
Vulnerable vault balance after drain: 0 stroops. Patched vault before attack: 1000000000 stroops, after attack: 1250000000 stroops.

## Steps

| Step | Expected | Result | Transaction |
|---|---|---|---|
| arena deposit vulnerable 25 XLM | pass | PASS | [ae9bb999c06f...](https://stellar.expert/explorer/testnet/tx/ae9bb999c06f0b0fa84fd522664a8c7858d7f4823165c73cde35f9aacc3ab3c2) |
| arena drain vulnerable by researcher | pass | PASS | [9a0bf1fc1c2c...](https://stellar.expert/explorer/testnet/tx/9a0bf1fc1c2cbf1f0e866ae91fd797435e4b3fa3ff6d9aad757c2cbc82ff8771) |
| arena deposit patched 25 XLM | pass | PASS | [1598b238c5aa...](https://stellar.expert/explorer/testnet/tx/1598b238c5aa70f77141d5a8dee6fa90e2805b9ab981342a682eb08346cee2fb) |
| patch replay attack rejected | fail | PASS | rejected in simulation, no tx |
| create program A (1h windows) | pass | PASS | [62ae881d472e...](https://stellar.expert/explorer/testnet/tx/62ae881d472ebb3033e5672d952902c9651a37ddaf2de15e1b48121b75b8ec30) |
| fund program A pool 200 XLM | pass | PASS | [395e6db609ea...](https://stellar.expert/explorer/testnet/tx/395e6db609ea8cee61749a9d1cada0c4b729fd9161e4dee53e60dfe7486de5a4) |
| commit with wrong payout commitment rejected | fail | PASS | rejected in simulation, no tx |
| researcher commits case, bond + 10 XLM reserve, proof bound to drain tx | pass | PASS | [e1ffecbb2d13...](https://stellar.expert/explorer/testnet/tx/e1ffecbb2d130b198e8049da1a655161bc2fcb52d3b50e7faf4b9faf179b6a21) |
| duplicate researcher commits same report hash | pass | PASS | [343b14e736dd...](https://stellar.expert/explorer/testnet/tx/343b14e736dd28307b12d3975f32385f141db9b926488750eb01b96b0d2a4cd8) |
| duplicate bond refund | pass | PASS | [482d0888cd6c...](https://stellar.expert/explorer/testnet/tx/482d0888cd6cf6aebd618d2a08eeb83f16c8a7ccb9a87dbbce59f4df2fe613a4) |
| wrong role: researcher acknowledges as program | fail | PASS | rejected in simulation, no tx |
| early escalation before deadline | fail | PASS | rejected in simulation, no tx |
| wrong role: spammer approves as auditor1 | fail | PASS | rejected in simulation, no tx |
| program acknowledges | pass | PASS | [4b2793b892eb...](https://stellar.expert/explorer/testnet/tx/4b2793b892eb433d08d2d0862fc5477757cf19b831316abca9756c7ca8f2c172) |
| program triages | pass | PASS | [9686c005c756...](https://stellar.expert/explorer/testnet/tx/9686c005c75607596e4748b531ff6d4d373bd3eefb2d258023b5eae19d03e67a) |
| program decides approve (seat) | pass | PASS | [66b23009616c...](https://stellar.expert/explorer/testnet/tx/66b23009616c704afdd9f9fa821f5c2e341ddde284eb000d4f176a025d162be9) |
| auditor1 approves 1/3 | pass | PASS | [b1fc621e83d3...](https://stellar.expert/explorer/testnet/tx/b1fc621e83d373f8fa2f4f07761598e0f05c804d8beda90a2a4f3fc02da677ec) |
| invalid quorum: tranche1 with 1/3 auditors | fail | PASS | rejected in simulation, no tx |
| auditor2 approves 2/3 quorum | pass | PASS | [f443717d0b4d...](https://stellar.expert/explorer/testnet/tx/f443717d0b4da89a2179e90fce43a2adc6bd01d8f2a4d6f515c8b53714005a39) |
| tranche1 paid by anyone to committed payout | pass | PASS | [a499d7486fd4...](https://stellar.expert/explorer/testnet/tx/a499d7486fd4bcb065a29a17c0eb79010a4577f0069b458a13f5fa49daad7186) |
| double-pay tranche1 attempt | fail | PASS | rejected in simulation, no tx |
| patch attestation bound to case | pass | PASS | [65c82ad66bf1...](https://stellar.expert/explorer/testnet/tx/65c82ad66bf1d8e5555c6cbe905d37c03a2a741b860cf20b5fcc70f7f6f2284d) |
| tranche2 paid to committed payout | pass | PASS | [57d9a343980d...](https://stellar.expert/explorer/testnet/tx/57d9a343980d0df4ef3ba7d512bb8d20618ad419d0a17a716da927f10ab02756) |
| double-pay tranche2 attempt | fail | PASS | rejected in simulation, no tx |
| create program B (20s windows) | pass | PASS | [e56ffc4d6cd3...](https://stellar.expert/explorer/testnet/tx/e56ffc4d6cd3759b64dc7197d80697fa9884d372418431d6ff70ce460ea4ad38) |
| fund program B pool 50 XLM | pass | PASS | [6e2384412480...](https://stellar.expert/explorer/testnet/tx/6e2384412480bea5161fcd5dce203ae0f124eb4ea1cc531382db040fe645ddd4) |
| researcher commits silent-program case | pass | PASS | [74368afa8889...](https://stellar.expert/explorer/testnet/tx/74368afa8889ae32511843af4b1b9f32dc5b24b2f69810f0ff4e5d3cfe64075c) |
| anyone-escalator escalates after missed deadline | pass | PASS | [d237a9fdd188...](https://stellar.expert/explorer/testnet/tx/d237a9fdd188abdc6aea14571d30d31ee6b51eac5990b599a57ee24a999ecf77) |
| late program acknowledge after escalation | fail | PASS | rejected in simulation, no tx |
| researcher seat approval after flip | pass | PASS | [6849704474c8...](https://stellar.expert/explorer/testnet/tx/6849704474c8d45721ed5642d1e692a85ca5321ad9ccf00a5aa5010bfde2b398) |
| auditor1 approves escalated case | pass | PASS | [79b08cbd0fda...](https://stellar.expert/explorer/testnet/tx/79b08cbd0fda7e1ea5cf827f523dc4ddbd9a5c152c4c700055c26a1d9e99d575) |
| auditor3 approves escalated case | pass | PASS | [f01b07967544...](https://stellar.expert/explorer/testnet/tx/f01b07967544916b8cfe825ca663ac636c12ba82224a0b31c783ba36ac8c1661) |
| escalated tranche1 paid despite silence | pass | PASS | [4b1fb2a798f5...](https://stellar.expert/explorer/testnet/tx/4b1fb2a798f559bad280c95cb66182668a8efc9d1cb1ba94413fafed8f3d57d1) |
| spammer commits low case | pass | PASS | [9cfa082eea47...](https://stellar.expert/explorer/testnet/tx/9cfa082eea474c288f49fc40ad224def3bce554ebe43e99f8353c27f26043433) |
| program rejects spam case | pass | PASS | [6c8fc79d6208...](https://stellar.expert/explorer/testnet/tx/6c8fc79d6208709f2e1bed0a2c381a7c9796f176992966e7566c6b80f6dee05a) |
| spammer bond refund before auditor vote | fail | PASS | rejected in simulation, no tx |
| auditor1 spam vote | pass | PASS | [cd5e38315a24...](https://stellar.expert/explorer/testnet/tx/cd5e38315a2483e4198befa65f6e9dfa7feee78b62be71f06e3a81ab1bf65bdd) |
| auditor2 spam vote | pass | PASS | [971004075dae...](https://stellar.expert/explorer/testnet/tx/971004075daebd6ef01e8d4dcbf3df5277b74e9059e858a225aec96ce8e2dede) |

## Case states (raw get_case)

- Main case 5: `{"ack_by":1797765146,"acked_at":1797761631,"amount":"100000000","approved_at":1797761696,"attestation_hash":"65c82ad66bf1d8e5555c6cbe905d37c03a2a741b860cf20b5fcc70f7f6f2284d","auditor_approvals":["GAEFRIAATFGCRUAXRSX2LKJXZLFPRFUB4K4M3GIRCLQU7JCT5CYVKDKK","GAZXJYFFRLHUFPAKGBONGPDKLZANLGRCZJ4WEQXI7U2RHUA2XGG2ZECQ"],"auditors":["GAEFRIAATFGCRUAXRSX2LKJXZLFPRFUB4K4M3GIRCLQU7JCT5CYVKDKK","GAZXJYFFRLHUFPAKGBONGPDKLZANLGRCZJ4WEQXI7U2RHUA2XGG2ZECQ","GDMFZC2JDKV5ZHHI6XBQGBLMN5URDPLFPCTGZLI575UIZCIPR33L3YVA"],"bond":"5000000","bond_state":1,"clean_votes":[],"committed_at":1797761546,"committed_ledger":6`
- Spam case 8: `{"ack_by":1797765531,"acked_at":1797761951,"amount":"10000000","approved_at":0,"attestation_hash":"0000000000000000000000000000000000000000000000000000000000000000","auditor_approvals":[],"auditors":["GAEFRIAATFGCRUAXRSX2LKJXZLFPRFUB4K4M3GIRCLQU7JCT5CYVKDKK","GAZXJYFFRLHUFPAKGBONGPDKLZANLGRCZJ4WEQXI7U2RHUA2XGG2ZECQ","GDMFZC2JDKV5ZHHI6XBQGBLMN5URDPLFPCTGZLI575UIZCIPR33L3YVA"],"bond":"5000000","bond_state":2,"clean_votes":[],"committed_at":1797761931,"committed_ledger":6347655,"decide_by":1797772731,"decided_at":1797761986,"disclose_by":1797776331,"disclosed_at":0,"duplicate_of":0,"escalated":fa`


## UI audit vs chain (live demo, Dec 20)

Live demo https://ghostproof-sheik-s-projects1.vercel.app returned HTTP 200.
The contract flow above was tested directly against the deployed testnet
contracts because the UI does not hit chain at all: frontend/src/app.js
contains zero fetch/RPC calls and no wallet connection. Every interactive
step is local browser state, labeled SIMULATED in the UI. Gaps ranked:

1. P1 No wallet connect, no Soroban RPC. Drain, patch replay, file case,
   duplicate receipt, acknowledge, escalate, auditor approvals, tranche
   payments, and patch attestation in the UI change only local state.
   Fix: Freighter (or testnet key import for demo) plus RPC simulate/sign/
   submit for commit_case, escalate, auditor_approve, pay_tranche1/2, or
   at minimum read-only get_case/vault_balance so screens show chain state.
2. P1 Explorer ghosting scores and Passport are DEMO SEED config values
   (Meridian/Northpool/Quietbridge, passport counters), not derived from
   contract events. Fix: index escrow events or read program/case counters
   and compute medians; until then keep DEMO SEED label prominent.
3. P2 Arena seed balance shows 10,000 XLM while the seeded onchain drain
   was 100 testnet XLM and this wallet run drained 25. Fix: align seed
   numbers with the linked drain transaction or label units as demo points.
4. P2 UI proof hash is SHA-256 of local log text, not bound to the drain
   transaction hash as the contract proof_hash is. Fix: display the real
   drain tx and sha256(tx) beside the simulated hash.
5. P2 Payout address field is format-checked locally only ("no wallet
   connected"). Fix: verify account exists on testnet Horizon and show
   balance before filing.
6. P3 Demo clock compresses deadlines (90/180/240s) and fast-forward is a
   local offset. Labeled, acceptable for judges, but Case Room should show
   the real onchain ack_by/triage_by/decide_by for the seeded cases.

Contract defects found in this run: none. 38/38 steps behaved as expected,
including 11 expected-failure attacks rejected in simulation (no tx hash,
labeled as such). Note: concurrent frontend changes were present in the
working tree during this run (frontend/package.json modified,
frontend/proto.mjs and package-lock.json untracked) and were left untouched.
