#!/usr/bin/env bash
# GhostProof Proof Arena, one command run.
# Builds the static frontend and serves it. Stellar testnet only,
# demo funds only. No install step, no dependencies, Node 18+.
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-4173}"
node frontend/scripts/build.mjs
echo "GhostProof Proof Arena: http://localhost:${PORT}"
echo "Stellar testnet only. Demo funds have no real value."
exec node frontend/scripts/serve.mjs
