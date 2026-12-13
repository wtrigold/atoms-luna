#!/usr/bin/env bash
# Start a throwaway mock-provider server on PORT (default 8790), run the browser
# walkthrough against it, and stop it again. Exit code is the walkthrough's.
set -u
cd "$(dirname "$0")/.."
PORT="${PORT:-8790}"
DATA="$(mktemp -d)"
if lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "port $PORT is already in use; set PORT to a free port" >&2
  exit 1
fi
LLM_PROVIDER=mock DATA_DIR="$DATA" PORT="$PORT" node --disable-warning=ExperimentalWarning server/index.ts >"$DATA/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null; rm -rf "$DATA"' EXIT
for _ in $(seq 40); do curl -sf "localhost:$PORT/healthz" >/dev/null && break; sleep 0.25; done
BASE_URL="http://localhost:$PORT" node test/e2e.mjs
