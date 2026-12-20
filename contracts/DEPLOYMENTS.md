# GhostProof testnet deployments and proof chain

Network: Stellar testnet only. Demo funds only: all accounts are
friendbot funded testnet identities and all amounts are testnet
XLM with no real value. No mainnet deployment exists.

## Contracts

- GhostProof escrow: `CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC` (https://stellar.expert/explorer/testnet/contract/CDM2YHT3DNJ5X7CA2EP47AWXBDRGZGQB337PGR642F7OGC6Y25W2U7TC)
- Arena vault vulnerable: `CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC` (https://stellar.expert/explorer/testnet/contract/CAP6X4XL63SAZYKLAO3LYLRL325JZVJXIEX3OM55WNUHQSIH3A3V4FFC)
- Arena vault patched: `CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN` (https://stellar.expert/explorer/testnet/contract/CDCWBVE3U52MPZ3V5MFM2S5XXBZXWG6WGQAVSDMWJECNV5MALSCBLVTN)
- Native XLM SAC (testnet): `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

## Demo identities (testnet, friendbot funded)

- gp-owner: `GC3V2Q3F4BYB6K4JTZE6CB26PIDK6HMKQ33OZDMNUGUEB7GOXOZR3WS4`
- gp-researcher: `GAEXDBTE3RQKNITD7WZ67JORDXULKFRSIHV7HTDVFJEF2LLEUZM4CQRR`
- gp-payout: `GCFUEDYDQHQLHGAAHVG2T63NE24TF2MGPNM5KXXCUVPPC55ILNOQWSXO`
- gp-attacker: `GDWYHGXF2BIKEIBSID2XAIXI7TSVQLEXXKXIK4UYYARMZAQF736HWX4G`
- gp-dup: `GB77IMSOVQE24QBHQ4W65WVBRJIMTMZOMVRTV52WLCOMPNQTMUN4VOO7`
- gp-aud1: `GDPWYMREIXGHNFQ6365Y5XHLCYFLYPLIW6YA2ZESCW7OTYDIO66R5NRA`
- gp-aud2: `GAUSAVP3FNWQHHSIK6HF7IWIX6LEGFEEXFTKMZ5EXNU6S7VV4F72RKUS`
- gp-aud3: `GB3FR6EMZS4HPXUMKNQYCOSATUR6JZVKC33NKNKSIQQICU245MS5U67O`
- gp-victim: `GCOOOY6LEY54J2GXVTHECTCPKS23OB6VZIFTBECFZ4ZMLRLIQ6MAZM23`

Programs: main program 1 (1 hour windows), short deadline program 2 (20 second windows).
Cases: main case 1, duplicate case 2, escalated case 3, spam case 4.

## Proof chain transactions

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

Expected failure rows were rejected in simulation by the CLI, so
no transaction was submitted for them. The patched vault balance
staying at 100 testnet XLM after the attack is the onchain proof.
Every other row succeeded on chain. Reproduce with:

```bash
stellar contract build
python3 scripts/seed_testnet.py
```
