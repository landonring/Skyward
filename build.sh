#!/usr/bin/env bash
# Build a Skyward release: dist/Skyward.app, the versioned zip, SHA256SUMS and
# the installer, ready to attach to a GitHub release.
#
#   ./build.sh
#
# Then publish (all three assets, every time — a stale install.sh ships old
# URLs to everyone):
#
#   git tag v1.1.0 && git push origin v1.1.0
#   gh release create v1.1.0 dist/Skyward-1.1.0.zip dist/Skyward-windows.zip \
#     dist/SHA256SUMS dist/install.sh dist/install-windows.ps1
#
# Or just push the tag and let .github/workflows/release.yml do it.
set -euo pipefail
cd "$(dirname "$0")"

ROOT="$(pwd)"
DIST="$ROOT/dist"

VERSION="${SKYWARD_VERSION:-$(python3 - <<'PY'
import re
src = open("backend/version.py", encoding="utf-8").read()
print(re.search(r'__version__\s*=\s*"([^"]+)"', src).group(1))
PY
)}"
BUILD="${SKYWARD_BUILD:-$(date +%Y%m%d%H%M)}"

step() { printf '  %s\n' "$*"; }
fail() { printf '\n  ERROR: %s\n\n' "$*" >&2; exit 1; }

printf '\n  Skyward %s (build %s)\n\n' "$VERSION" "$BUILD"

command -v clang >/dev/null 2>&1 || fail "clang is required to build the app (install the Xcode command line tools)."
command -v codesign >/dev/null 2>&1 || fail "codesign is required (Xcode command line tools)."

step "Building the app bundle"
SKYWARD_VERSION="$VERSION" SKYWARD_BUILD="$BUILD" "$ROOT/scripts/make-macos-app.sh"

APP="$DIST/Skyward.app"
[ -d "$APP" ] || fail "The build produced no $APP."

# The bundle must agree with the tag, or every user gets an update prompt that
# reinstalls the same version forever.
PLIST_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
[ "$PLIST_VERSION" = "$VERSION" ] || fail "Info.plist says $PLIST_VERSION but the release is $VERSION."

step "Verifying the signature"
codesign --verify --deep --strict "$APP" || fail "The app bundle failed signature verification."

step "Packaging Skyward-$VERSION.zip"
ZIP="$DIST/Skyward-$VERSION.zip"
rm -f "$ZIP"
# ditto keeps the bundle structure, permissions and signature intact.
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"

step "Packaging Skyward-windows.zip"
WINZIP="$DIST/Skyward-windows.zip"
"$ROOT/scripts/package-windows.sh" "$WINZIP"
WIN_ROOT="$(unzip -l "$WINZIP" 2>/dev/null | awk 'NR==4 {print $4}')"
[ "$WIN_ROOT" = "Skyward/" ] || fail "The Windows archive root should be Skyward/, found '$WIN_ROOT'."

step "Writing SHA256SUMS"
( cd "$DIST" && shasum -a 256 "Skyward-$VERSION.zip" "Skyward-windows.zip" > SHA256SUMS )
( cd "$DIST" && shasum -a 256 -c SHA256SUMS >/dev/null ) || fail "SHA256SUMS does not match the archives."

step "Staging the installers"
cp "$ROOT/install.sh" "$DIST/install.sh"
cp "$ROOT/install-windows.ps1" "$DIST/install-windows.ps1"
chmod +x "$DIST/install.sh"

ROOT_LISTING="$(unzip -l "$ZIP" 2>/dev/null | awk 'NR==4 {print $4}')"
[ "$ROOT_LISTING" = "Skyward.app/" ] || fail "The archive root should be Skyward.app/, found '$ROOT_LISTING'."

printf '\n  Release ready in dist/\n\n'
step "Skyward-$VERSION.zip   $(du -h "$ZIP" | cut -f1)"
step "Skyward-windows.zip   $(du -h "$WINZIP" | cut -f1)"
step "SHA256SUMS"
step "install.sh"
step "install-windows.ps1"
printf '\n  Publish it:\n\n'
printf '    git tag v%s && git push origin v%s\n' "$VERSION" "$VERSION"
printf '    gh release create v%s dist/Skyward-%s.zip dist/Skyward-windows.zip dist/SHA256SUMS dist/install.sh dist/install-windows.ps1\n\n' "$VERSION" "$VERSION"
