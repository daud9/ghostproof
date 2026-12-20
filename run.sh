#!/usr/bin/env bash
# GhostProof Proof Arena, one command run.
# Installs frontend deps if needed, builds, serves. Stellar testnet only.
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-4173}"
if [ ! -d frontend/node_modules ]; then
  (cd frontend && npm install --no-audit --no-fund)
fi
node frontend/scripts/build.mjs
echo "GhostProof Proof Arena: http://localhost:${PORT}"
echo "Stellar testnet only. Testnet funds have no real value."
exec node frontend/scripts/serve.mjs
