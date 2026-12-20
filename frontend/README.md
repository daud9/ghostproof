# GhostProof frontend

Forensic workspace for the GhostProof Proof Arena: drain the clone, seal the
report, and if the protocol ghosts you, the contract flips payout power and
publishes their ghosting score.

## Run (one command)

```sh
cd frontend
npm start
```

Then open http://localhost:4173. No install step, no dependencies, no external
assets. Node 18 or newer. `PORT=8080 npm start` changes the port.

Build only: `npm run build` writes `dist/` (static, deployable anywhere).
QA screenshots and checks: `npm run qa` (needs a local Chromium, see below).

## Screens

Arena (drain, proof hash, patch toggle, replay fails), File Case (hash
commitment, severity tier, payout commitment, bond, duplicate receipt),
Case Room (ack/triage/decision countdowns, escalate on expiry, auditor
quorum, two tranches), Programs (pool, tiers, deadline policy, auditor
snapshot, ghost score), Explorer (ghosting scores, median times, proof tx
chain), Passport (closed cases, patch attestations, bond history),
Agent MCP (tool schema and CLI filing command).

The side case rail carries live status markers and the running ghost
deadline countdown. On mobile it becomes a drawer.

## Honesty model

- `DEMO SEED`: numbers from `src/config.json` under `demoSeed`. Not chain
  state, not real funds.
- `SIMULATED`: steps that run in the browser (drain, filing, demo clock).
  The demo clock compresses the deadline policy so expiry is watchable;
  real policy hours are shown beside it.
- `ON-CHAIN`: only shown when `src/config.json` carries a real contract ID
  or transaction link. It now carries the seeded Stellar testnet deployment
  from `contracts/DEPLOYMENTS.md`. Failed replay and invalid quorum render
  `SIMULATION REJECTION` with no hash, because no transaction was submitted.
  No fake hashes, balances, or wallets anywhere.
- Payout address is paste-and-validate (Stellar G address format checked
  locally). No wallet is connected and nothing is signed.

## Deployment config

`contractIds`, `txLinks`, and auditor addresses in `src/config.json` are
filled from `contracts/DEPLOYMENTS.md` (Stellar testnet, demo funds only).
After a reseed, update them from the new DEPLOYMENTS.md and run
`npm run build`. The UI picks the values up with no code change.

## QA

`npm run qa` builds, serves on a scratch port, and captures
`qa-desktop.png` (1440px) and `qa-mobile.png` (390px) with headless
Chromium, failing on console errors or horizontal overflow. It looks for
Chromium in `~/.cache/ms-playwright` or `CHROMIUM_BIN`.
