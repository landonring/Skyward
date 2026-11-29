#!/usr/bin/env bash
# Push this folder to a Skyward server and restart it.
#
#   scripts/deploy.sh ubuntu@203.0.113.10
#   scripts/deploy.sh ubuntu@203.0.113.10 skyward.example.com   # + HTTPS
#
# Uses deploy/oracle/skyward_key when it exists (the key generated for this
# project); set SKYWARD_KEY=/path/to/key to override.
#
# The server keeps its own .env, its cache/ (playback history) and its venv;
# none of those are overwritten.
set -euo pipefail

TARGET="${1:-}"
DOMAIN="${2:-}"
if [ -z "$TARGET" ]; then
  echo "usage: scripts/deploy.sh user@host [domain]" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
REMOTE_DIR="${SKYWARD_DIR:-skyward}"
KEY="${SKYWARD_KEY:-deploy/oracle/skyward_key}"

SSH_ARGS=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=15)
if [ -f "$KEY" ]; then
  SSH_ARGS+=(-i "$KEY")
  echo "==> Using key ${KEY}"
fi
SSH_CMD="ssh ${SSH_ARGS[*]}"

echo "==> Syncing to ${TARGET}:${REMOTE_DIR}/"
$SSH_CMD "$TARGET" "mkdir -p '${REMOTE_DIR}'"
rsync -az --delete \
  --exclude '.git' \
  --exclude '.venv' \
  --exclude '.env' \
  --exclude 'backend/cache' \
  --exclude 'node_modules' \
  --exclude 'desktop/dist' \
  --exclude 'desktop/build' \
  --exclude 'website/downloads' \
  --exclude 'cf' \
  --exclude 'screenshots' \
  --exclude 'deploy/oracle/skyward_key' \
  --exclude '.DS_Store' \
  -e "$SSH_CMD" \
  ./ "${TARGET}:${REMOTE_DIR}/"

echo "==> Installing / restarting on the server"
$SSH_CMD -t "$TARGET" "cd '${REMOTE_DIR}' && bash deploy/oracle/setup.sh ${DOMAIN:+--domain ${DOMAIN}}"
