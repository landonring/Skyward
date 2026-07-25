#!/usr/bin/env bash
# Launch the ATC Command Center and open it in your browser.
set -e
cd "$(dirname "$0")"

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

# Install deps on first run if FastAPI is missing.
if ! python3 -c "import fastapi, httpx, uvicorn" 2>/dev/null; then
  echo "Installing Python dependencies…"
  python3 -m pip install --user -r requirements.txt
fi

echo "ATC Command Center → http://$HOST:$PORT"
( sleep 1.5; open "http://$HOST:$PORT" 2>/dev/null || true ) &

exec python3 -m uvicorn backend.main:app --host "$HOST" --port "$PORT"
