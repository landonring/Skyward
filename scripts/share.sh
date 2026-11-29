#!/usr/bin/env bash
# Put Skyward on a public https:// link with no account, no card, no signup.
#
#   scripts/share.sh
#
# It starts the app if it isn't already running, downloads Cloudflare's
# `cloudflared` helper into .tools/ (once), and opens a public tunnel to it.
# The link looks like https://something-random.trycloudflare.com and stays alive
# while this terminal is open. Ctrl-C closes the link (the app keeps running).
#
# The URL changes every time you start it. For a permanent link on your own
# domain, see deploy/oracle/README.md or use a named Cloudflare tunnel.
set -euo pipefail

cd "$(dirname "$0")/.."
# This shell exports PORT=0 in some setups (start.sh then picks a random port),
# which breaks a fixed public tunnel — treat 0/empty as "use 8000".
PORT="${PORT:-8000}"
[ "$PORT" = "0" ] && PORT=8000
TOOLS=".tools"
BIN="${TOOLS}/cloudflared"

case "$(uname -s)/$(uname -m)" in
  Darwin/x86_64)  PLATFORM="darwin-amd64" ;;
  Darwin/arm64)   PLATFORM="darwin-arm64" ;;
  Linux/x86_64)   PLATFORM="linux-amd64" ;;
  Linux/aarch64)  PLATFORM="linux-arm64" ;;
  *) echo "Unsupported platform: $(uname -s)/$(uname -m)" >&2; exit 1 ;;
esac

if [ ! -x "$BIN" ]; then
  echo "==> Downloading cloudflared (${PLATFORM})"
  mkdir -p "$TOOLS"
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-${PLATFORM}.tgz" \
    -o "${TOOLS}/cloudflared.tgz"
  tar -xzf "${TOOLS}/cloudflared.tgz" -C "$TOOLS"
  rm -f "${TOOLS}/cloudflared.tgz"
  chmod +x "$BIN"
fi

if ! curl -fsS -m 3 "http://127.0.0.1:${PORT}/api/status" >/dev/null 2>&1; then
  echo "==> Starting Skyward on port ${PORT}"
  mkdir -p "$TOOLS"
  PORT="$PORT" nohup ./start.sh > "${TOOLS}/skyward.log" 2>&1 &
  for _ in $(seq 1 45); do
    curl -fsS -m 2 "http://127.0.0.1:${PORT}/api/status" >/dev/null 2>&1 && break
    sleep 1
  done
  if ! curl -fsS -m 2 "http://127.0.0.1:${PORT}/api/status" >/dev/null 2>&1; then
    echo "Skyward didn't come up — see ${TOOLS}/skyward.log" >&2
    exit 1
  fi
fi

echo "==> Opening the public link (Ctrl-C to close it)"
echo "    This machine must stay awake and online while people are using it."
exec "$BIN" tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}"
