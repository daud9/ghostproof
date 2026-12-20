#!/usr/bin/env python3
"""Local Stellar testnet RPC forwarder for restricted networks.

Some sandboxes route HTTPS through an egress proxy that the stellar
CLI HTTP client does not pick up, while curl does. This forwards
local plain HTTP JSON-RPC calls to the public testnet RPC over HTTPS.
Testnet only. Usage:

    python3 scripts/rpc_proxy.py 8899 &
    GHOSTPROOF_RPC_URL=http://127.0.0.1:8899 python3 scripts/seed_testnet.py
"""
import sys
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer

UPSTREAM = "https://soroban-testnet.stellar.org"


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        proc = subprocess.run(
            ["curl", "-s", "-m", "60", "-X", "POST", UPSTREAM,
             "-H", "Content-Type: application/json", "--data-binary", "@-"],
            input=body, capture_output=True)
        data = proc.stdout
        self.send_response(200 if data else 502)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    print(f"forwarding http://127.0.0.1:{port} to {UPSTREAM}", flush=True)
    HTTPServer(("127.0.0.1", port), Handler).serve_forever()
