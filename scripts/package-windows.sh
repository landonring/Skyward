#!/usr/bin/env bash
# Build the Windows package: <output zip> (default website/downloads/Skyward-windows.zip).
#
#   scripts/package-windows.sh [OUTPUT_ZIP]
#
# The package holds the tracker app (backend/ + frontend/), Skyward.bat and
# READ-ME-FIRST.txt. Its archive root is Skyward/.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
OUT="${1:-$ROOT/website/downloads/Skyward-windows.zip}"
mkdir -p "$(dirname "$OUT")"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
DEST="$STAGE/Skyward"
mkdir -p "$DEST"
cp -R backend frontend "$DEST/"
cp requirements.txt .env.example README.md Skyward.bat install-windows.ps1 "$DEST/"
cp RUN-WINDOWS.txt "$DEST/READ-ME-FIRST.txt"
find "$DEST" -name "__pycache__" -type d -exec rm -rf {} + 2>/dev/null || true
find "$DEST" -name "*.pyc" -delete
rm -rf "$DEST/backend/cache"

# Windows expects CRLF in batch files and text files opened by old Notepad.
python3 - "$DEST/Skyward.bat" "$DEST/install-windows.ps1" "$DEST/READ-ME-FIRST.txt" <<'PY'
import sys
for path in sys.argv[1:]:
    data = open(path, "rb").read().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    open(path, "wb").write(data)
PY

rm -f "$OUT"
( cd "$STAGE" && zip -q -r "$OUT" Skyward )
echo "Built $OUT"
