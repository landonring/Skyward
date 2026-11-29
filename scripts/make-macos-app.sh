#!/usr/bin/env bash
# Builds dist/Skyward.app — a double-clickable Mac app around the tracker, with
# the launcher, backend and frontend bundled inside it.
#
#   scripts/make-macos-app.sh            # build the .app
#   scripts/make-macos-app.sh --zip      # also dist/Skyward-mac.zip for sharing
#
# The bundle is not Apple-notarized (that needs a paid developer account), so
# the very first launch on someone else's Mac shows the standard "unidentified
# developer" warning and needs Open Anyway once. See RUN-MAC.txt.
set -euo pipefail
cd "$(dirname "$0")/.."

APP="dist/Skyward.app"
RES="$APP/Contents/Resources/Skyward"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "==> Building $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$RES"

# Ship only what the app needs to run: no venv, no cache, no dev files.
rsync -a \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  --exclude 'cache' \
  backend frontend launcher "$RES/"
cp requirements.txt "$RES/"
[ -f .env.example ] && cp .env.example "$RES/"

# Finder and Launch Services expect the bundle executable to be a real Mach-O
# binary. A shell script works when run directly but can fail from Finder with
# a generic "can't be opened" error (often -47), so compile a small native
# launcher that execs the bootstrap script.
cat > "$TMP/launcher.c" <<'EOF'
#include <mach-o/dyld.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(void) {
    char executable[PATH_MAX];
    uint32_t size = (uint32_t)sizeof(executable);
    if (_NSGetExecutablePath(executable, &size) != 0) return 1;

    char resolved[PATH_MAX];
    if (realpath(executable, resolved) == NULL) return 1;

    char *slash = strrchr(resolved, '/');
    if (slash == NULL) return 1;
    *slash = '\0';

    char bootstrap[PATH_MAX];
    if (snprintf(bootstrap, sizeof(bootstrap),
                 "%s/../Resources/Skyward/launcher/bootstrap.sh",
                 resolved) >= (int)sizeof(bootstrap)) return 1;

    setenv("SKYWARD_APP", "1", 1);
    execl("/bin/bash", "/bin/bash", bootstrap, (char *)NULL);
    perror("Skyward");
    return 1;
}
EOF

if ! command -v clang >/dev/null 2>&1; then
  echo "ERROR: clang is required to build the Mac app launcher." >&2
  exit 1
fi
if ! clang -O2 -Wall -Wextra -arch x86_64 -arch arm64 \
    -o "$APP/Contents/MacOS/Skyward" "$TMP/launcher.c" 2>"$TMP/clang.log"; then
  echo "    universal build unavailable; building for this Mac"
  clang -O2 -Wall -Wextra -o "$APP/Contents/MacOS/Skyward" "$TMP/launcher.c"
fi
chmod +x "$APP/Contents/MacOS/Skyward"

cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>            <string>Skyward</string>
  <key>CFBundleDisplayName</key>     <string>Skyward</string>
  <key>CFBundleIdentifier</key>      <string>com.skyward.radar</string>
  <key>CFBundleVersion</key>         <string>1.0.2</string>
  <key>CFBundleShortVersionString</key><string>1.0.2</string>
  <key>CFBundlePackageType</key>     <string>APPL</string>
  <key>CFBundleExecutable</key>      <string>Skyward</string>
  <key>CFBundleIconFile</key>        <string>Skyward</string>
  <key>LSMinimumSystemVersion</key>  <string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key> <true/>
</dict>
</plist>
EOF
plutil -lint "$APP/Contents/Info.plist" >/dev/null

echo "==> Icon"
# scripts/make-icon.py draws the mark with real transparency. (Rasterising the
# SVG with qlmanage flattens it onto white, which showed as white boxes in the
# corners of the Dock icon.)
if [ ! -f assets/Skyward.png ] || [ scripts/make-icon.py -nt assets/Skyward.png ]; then
  python3 scripts/make-icon.py assets/Skyward.png
fi
SRC="assets/Skyward.png"
if [ -f "$SRC" ]; then
  ICONSET="$TMP/Skyward.iconset"
  mkdir -p "$ICONSET"
  for s in 16 32 64 128 256 512 1024; do
    sips -z "$s" "$s" "$SRC" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  done
  # iconutil expects the @2x names as well
  cp "$ICONSET/icon_32x32.png"   "$ICONSET/icon_16x16@2x.png"
  cp "$ICONSET/icon_64x64.png"   "$ICONSET/icon_32x32@2x.png"
  cp "$ICONSET/icon_256x256.png" "$ICONSET/icon_128x128@2x.png"
  cp "$ICONSET/icon_512x512.png" "$ICONSET/icon_256x256@2x.png"
  cp "$ICONSET/icon_1024x1024.png" "$ICONSET/icon_512x512@2x.png"
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Skyward.icns" 2>/dev/null || true
else
  echo "    (couldn't render the icon — the app will use the default)"
fi
# Strip attributes inherited from a downloaded zip/project folder. Left in
# place, quarantine/provenance metadata can make Finder refuse the bundle with
# a generic Launch Services error even though the app itself is valid.
xattr -cr "$APP" 2>/dev/null || true

# Ad-hoc signature: keeps Apple Silicon happier and makes the bundle consistent.
codesign --force --sign - "$APP" >/dev/null 2>&1 || true

echo "==> Done: $APP"
if [ "${1:-}" = "--zip" ]; then
  echo "==> Zipping for sharing"
  rm -f dist/Skyward-mac.zip
  ditto -c -k --sequesterRsrc --keepParent "$APP" dist/Skyward-mac.zip
  ls -lh dist/Skyward-mac.zip
fi
