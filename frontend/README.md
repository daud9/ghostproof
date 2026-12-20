# GhostProof frontend

Live Stellar testnet workspace. Balances, programs, cases and ghosting
scores read from chain. Every action signs a real testnet transaction with
a browser role wallet.

## Run

```sh
./run.sh
```

From the repo root. Installs deps if needed, builds, serves on
http://localhost:4173. Node 18 or newer.

## Flow

1. Setup: 8 role wallets in browser local storage, friendbot funded,
   program created, pool funded. Testnet only. Never fund these wallets
   with real assets.
2. Arena: refill clone from program wallet, drain as researcher.
   Proof hash is SHA-256 of the drain transaction hash.
3. File Case: bond, reserve, duplicate priority receipt.
4. Case Room: 90 second ack window, escalate on silence, seat plus
   2 of 3 auditors, tranche 1, patch replay attack rejected on chain,
   attestation, tranche 2. Spam bond slash flow included.
5. Explorer and Passport read contract counters and cases.

Role switcher sits in the case rail. Reset clears browser wallets.

## QA

```sh
cd frontend && npm run qa
```

Drives the full judge flow in headless Chromium with fresh wallets
against testnet, screenshots desktop and mobile, fails on console
errors, overflow, or simulated copy. `QA_FLOW=0` for screens only.
