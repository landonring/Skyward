#!/usr/bin/env bash
# Skyward launcher — the engine behind Skyward.app (and Skyward.command).
#
# It finds Python, builds an isolated environment, installs dependencies on
# first run, starts the server on the first free port, and opens the browser.
# Everything is written to a log so a failure never leaves a blank screen:
#
#   ~/Library/Application Support/Skyward/Skyward.log   (Skyward.app)
#   <project>/Skyward.log                               (Skyward.command)
#
# Environment knobs: SKYWARD_APP=1 (GUI dialogs), SKYWARD_HOME=<dir>,
# PORT=<preferred port>.
set -uo pipefail

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# When we were launched from Skyward.app, remember which bundle that was so the
# in-app updater can replace it. Empty for a plain folder checkout.
SKYWARD_BUNDLE=""
case "$SOURCE_DIR" in
  */Contents/Resources/Skyward) SKYWARD_BUNDLE="${SOURCE_DIR%/Contents/Resources/Skyward}" ;;
esac
export SKYWARD_BUNDLE
GUI="${SKYWARD_APP:-0}"
HOME_DIR="${SKYWARD_HOME:-$HOME/Library/Application Support/Skyward}"
LOG="${SKYWARD_LOG:-$HOME_DIR/Skyward.log}"
PREFERRED_PORT="${PORT:-8000}"
[ "$PREFERRED_PORT" = "0" ] && PREFERRED_PORT=8000

mkdir -p "$HOME_DIR" 2>/dev/null

# In-app installs run from a copy in Application Support: macOS may run a
# quarantined .app from a read-only translocated path, and the app writes its
# playback history next to the code.
if [ "$GUI" = "1" ]; then
  APP_DIR="$HOME_DIR/app"
  LOG="${SKYWARD_LOG:-$HOME_DIR/Skyward.log}"
else
  APP_DIR="$SOURCE_DIR"
  LOG="$SOURCE_DIR/Skyward.log"
fi
mkdir -p "$(dirname "$LOG")" 2>/dev/null
# Keep the log from growing forever across months of use.
if [ -f "$LOG" ] && [ "$(wc -c <"$LOG" 2>/dev/null || echo 0)" -gt 5000000 ]; then
  mv -f "$LOG" "$LOG.1" 2>/dev/null
fi
exec >>"$LOG" 2>&1

echo ""
echo "=== $(date '+%Y-%m-%d %H:%M:%S') starting (gui=$GUI) ==="

dialog() {  # dialog <text> [buttons] [default]
  [ "$GUI" = "1" ] || { echo "$1"; return 0; }
  osascript -e "display dialog \"$1\" buttons {${2:-\"OK\"}} default button ${3:-\"OK\"} with title \"Skyward\" with icon note" 2>/dev/null
}

fail() {  # fail <text>
  echo "ERROR: $1"
  if [ "$GUI" = "1" ]; then
    osascript -e "display dialog \"$1\n\nDetails are in:\n$LOG\" buttons {\"OK\", \"Open log\"} default button \"OK\" with title \"Skyward couldn't start\" with icon caution" >/dev/null 2>&1
    open "$LOG" 2>/dev/null || true
  fi
  exit 1
}

find_python() {
  local c
  for c in python3 /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    command -v "$c" >/dev/null 2>&1 || continue
    "$c" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1 && {
      echo "$c"; return 0
    }
  done
  return 1
}

# ---------------------------------------------------------------- copy files
if [ "$APP_DIR" != "$SOURCE_DIR" ]; then
  echo "syncing $SOURCE_DIR -> $APP_DIR"
  mkdir -p "$APP_DIR"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete \
      --exclude '.venv' --exclude 'backend/cache' --exclude '.env' \
      --exclude 'Skyward.log' --exclude '__pycache__' --exclude '.git' \
      --exclude '.tools' --exclude 'dist' \
      "$SOURCE_DIR/" "$APP_DIR/" || fail "Could not copy the app into $APP_DIR."
  else
    cp -R "$SOURCE_DIR/." "$APP_DIR/" || fail "Could not copy the app into $APP_DIR."
  fi
fi
cd "$APP_DIR" || fail "Could not open $APP_DIR."

# ------------------------------------------------------------------ python
PY="$(find_python)" || {
  if [ "$GUI" = "1" ]; then
    answer=$(osascript -e 'display dialog "Skyward needs Python 3.9 or newer.\n\nClick “Get Python” to open the free download page, install it, then open Skyward again." buttons {"Quit", "Get Python"} default button "Get Python" with title "Python is required" with icon caution' 2>/dev/null)
    case "$answer" in
      *"Get Python"*) open "https://www.python.org/downloads/" ;;
    esac
  fi
  echo "ERROR: python3 not found"
  exit 1
}
echo "python: $PY"

# --------------------------------------------------------------------- venv
VENV="$HOME_DIR/.venv"
if [ ! -x "$VENV/bin/python" ] || ! "$VENV/bin/python" -c 'import sys' >/dev/null 2>&1; then
  echo "creating venv"
  [ "$GUI" = "1" ] && osascript -e 'display notification "Setting up for the first time — this takes a minute or two." with title "Skyward"' >/dev/null 2>&1
  rm -rf "$VENV"
  "$PY" -m venv "$VENV" || fail "Could not create the Python environment."
fi

if ! "$VENV/bin/python" -c 'import fastapi, uvicorn, httpx, numpy' >/dev/null 2>&1; then
  echo "installing dependencies"
  [ "$GUI" = "1" ] && osascript -e 'display notification "Installing components (a few minutes)…" with title "Skyward"' >/dev/null 2>&1
  "$VENV/bin/python" -m pip install -q --upgrade pip >>"$LOG" 2>&1
  "$VENV/bin/python" -m pip install -q -r requirements.txt || fail "Installing dependencies failed. Check your internet connection and try again."
fi

# ------------------------------------------------------------- port + launch
is_skyward() { curl -fsS -m 3 "http://127.0.0.1:$1/api/status" >/dev/null 2>&1; }
is_busy()    { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

if is_skyward "$PREFERRED_PORT"; then
  echo "already running on $PREFERRED_PORT — opening browser"
  open "http://127.0.0.1:$PREFERRED_PORT/radar"
  exit 0
fi

PORT="$PREFERRED_PORT"
n=0
while is_busy "$PORT" && [ "$n" -lt 20 ]; do
  PORT=$((PORT + 1)); n=$((n + 1))
done

echo "starting on port $PORT"
"$VENV/bin/python" -m uvicorn backend.main:app --host 127.0.0.1 --port "$PORT" >>"$LOG" 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null' EXIT INT TERM

for _ in $(seq 1 90); do
  is_skyward "$PORT" && break
  kill -0 "$SERVER_PID" 2>/dev/null || fail "The server stopped while starting."
  sleep 1
done
is_skyward "$PORT" || fail "The server didn't answer on port $PORT."

echo "ready: http://127.0.0.1:$PORT/radar"
open "http://127.0.0.1:$PORT/radar"

wait "$SERVER_PID"
