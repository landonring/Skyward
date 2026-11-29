#!/usr/bin/env bash
# Builds the two downloadable tracker packages (website/downloads/Skyward-mac.zip,
# Skyward-windows.zip) — the tracker app (backend/ + frontend/) plus the
# platform launcher. Run this after any change that should ship in the
# downloads, then redeploy website/.
set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

STAGE="$(mktemp -d)"
OUT="website/downloads"
mkdir -p "$OUT"
# `zip` updates an existing archive in place rather than recreating it, so a
# file removed from the source tree would otherwise linger in old zips forever.
rm -f "$OUT/Skyward-mac.zip" "$OUT/Skyward-windows.zip"

copy_common() {
  local dest="$1"
  mkdir -p "$dest"
  cp -R backend "$dest/"
  cp -R frontend "$dest/"
  cp requirements.txt .env.example README.md "$dest/"
  find "$dest" -name "__pycache__" -type d -exec rm -rf {} + 2>/dev/null || true
  find "$dest" -name "*.pyc" -delete
  rm -rf "$dest/backend/cache"
}

# --- Mac package ---
# Ships the double-clickable Skyward.app (the no-Terminal path) alongside the
# source folder, plus a plain-text read-me that explains the one-time
# "unidentified developer" prompt.
MAC_DIR="$STAGE/Skyward"
copy_common "$MAC_DIR"
cp start.sh Skyward.command "$MAC_DIR/"
mkdir -p "$MAC_DIR/launcher"
cp launcher/bootstrap.sh "$MAC_DIR/launcher/"
chmod +x "$MAC_DIR/start.sh" "$MAC_DIR/Skyward.command" "$MAC_DIR/launcher/bootstrap.sh"

"$ROOT/scripts/make-macos-app.sh" >/dev/null
MAC_SHIP="$STAGE/mac-ship"
mkdir -p "$MAC_SHIP"
cp -R "$ROOT/dist/Skyward.app" "$MAC_SHIP/"
cp -R "$MAC_DIR" "$MAC_SHIP/Skyward"
cp "$ROOT/RUN-MAC.txt" "$MAC_SHIP/READ-ME-FIRST.txt"
# ditto (not zip) so the app's signature and permissions survive the archive.
# No --keepParent: the archive should open to Skyward.app, Skyward/ and
# READ-ME-FIRST.txt, not to a wrapper folder.
( cd "$MAC_SHIP" && ditto -c -k --sequesterRsrc . "$ROOT/$OUT/Skyward-mac.zip" )
rm -rf "$MAC_DIR" "$MAC_SHIP"

# --- Windows package ---
WIN_DIR="$STAGE/Skyward"
copy_common "$WIN_DIR"
cp Skyward.bat "$WIN_DIR/"
cp "$ROOT/RUN-WINDOWS.txt" "$WIN_DIR/READ-ME-FIRST.txt"
( cd "$STAGE" && zip -q -r "$ROOT/$OUT/Skyward-windows.zip" Skyward )
rm -rf "$WIN_DIR"

rm -rf "$STAGE"

# --- version.json (lets the running app detect it's outdated) ---
VERSION=$(python3 -c "import re; print(re.search(r'__version__ = \"([^\"]+)\"', open('backend/version.py').read()).group(1))")
printf '{"version": "%s"}\n' "$VERSION" > "website/version.json"

echo "Built $OUT/Skyward-mac.zip and $OUT/Skyward-windows.zip (version $VERSION)"
