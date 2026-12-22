#!/usr/bin/env bash
# Skyward installer — the script that ships inside every GitHub release.
#
#   curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash
#
# It downloads the newest Skyward.app, verifies it against the release's
# SHA256SUMS, installs it (replacing any older copy) and opens it. Because curl
# never sets com.apple.quarantine, the app opens without the Gatekeeper prompt
# that a browser download or .dmg would trigger.
#
#   ... | bash -s -- --uninstall [--purge]     uninstall (--purge: also data)
#   ... | bash -s -- --prefix DIR              install somewhere else
#   bash install.sh path/to/Skyward-2.0.0.zip   install a local build
#
# Environment: SKYWARD_BASE_URL (release download folder),
#              SKYWARD_VERSION (pick a version instead of the newest).
set -euo pipefail

APP_NAME="Skyward"
BUNDLE_NAME="Skyward.app"
EXECUTABLE="Skyward"
BUNDLE_ID="com.skyward.radar"
REPO_SLUG="landonring/Skyward"
BASE_URL="${SKYWARD_BASE_URL:-https://github.com/${REPO_SLUG}/releases/latest/download}"
SUPPORT_DIR="$HOME/Library/Application Support/Skyward"
LAUNCH_AGENT="$HOME/Library/LaunchAgents/${BUNDLE_ID}.plist"
MIN_MACOS_MAJOR=11

step() { printf '  %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*" >&2; }
fail() { printf '\n  ERROR: %s\n\n' "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Skyward installer

  bash install.sh                       install or update from the newest release
  bash install.sh <zip|url>             install a specific package
  bash install.sh --uninstall           remove the app
  bash install.sh --uninstall --purge   remove the app and its saved data

Options:
  --prefix DIR        install to DIR/Skyward.app (default /Applications, or
                      ~/Applications when /Applications isn't writable)
  --no-launch         don't open the app afterwards
  --skip-checksum     install without verifying SHA256SUMS (not recommended)
  --checksum SHA256   verify against a hash given on the command line
  -h, --help          this text
EOF
}

PACKAGE=""
PREFIX=""
UNINSTALL=0
PURGE=0
LAUNCH=1
SKIP_CHECKSUM=0
EXPECTED=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --prefix)      [ "$#" -ge 2 ] || fail "--prefix needs a directory"; PREFIX="$2"; shift 2 ;;
    --prefix=*)    PREFIX="${1#*=}"; shift ;;
    --uninstall)   UNINSTALL=1; shift ;;
    --purge)       PURGE=1; shift ;;
    --no-launch)   LAUNCH=0; shift ;;
    --skip-checksum) SKIP_CHECKSUM=1; shift ;;
    --checksum)    [ "$#" -ge 2 ] || fail "--checksum needs a value"; EXPECTED="$2"; shift 2 ;;
    --checksum=*)  EXPECTED="${1#*=}"; shift ;;
    -h|--help)     usage; exit 0 ;;
    -*)            fail "Unknown option: $1 (try --help)" ;;
    *)             PACKAGE="$1"; shift ;;
  esac
done

[ "$PURGE" = "1" ] && [ "$UNINSTALL" = "0" ] && fail "--purge only makes sense with --uninstall"

# ------------------------------------------------------------------ sanity
if [ "$(uname -s)" != "Darwin" ]; then
  cat <<'EOF'

  This installer is for the macOS app.

    Linux:   clone the repository and run ./skyward
    Windows: in PowerShell, run:
               irm https://github.com/landonring/Skyward/releases/latest/download/install-windows.ps1 | iex
             or download Skyward-windows.zip and double-click Skyward.bat

  https://github.com/landonring/Skyward

EOF
  exit 1
fi

MACOS_VERSION="$(sw_vers -productVersion 2>/dev/null || echo 0)"
MACOS_MAJOR="${MACOS_VERSION%%.*}"
[ "${MACOS_MAJOR:-0}" -ge "$MIN_MACOS_MAJOR" ] 2>/dev/null \
  || fail "Skyward needs macOS ${MIN_MACOS_MAJOR} or newer (this Mac runs ${MACOS_VERSION})."

ARCH="$(uname -m)"
step "macOS ${MACOS_VERSION} · ${ARCH}"

# ----------------------------------------------------------------- helpers
default_prefix() {
  if [ -n "$PREFIX" ]; then printf '%s' "$PREFIX"; return; fi
  if [ -w /Applications ]; then printf '/Applications'; else printf '%s/Applications' "$HOME"; fi
}

quit_app() {
  osascript -e "tell application \"${APP_NAME}\" to quit" >/dev/null 2>&1 || true
  local i
  for i in $(seq 1 20); do
    pgrep -x "$EXECUTABLE" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  # Only ever by exact name: never pattern-match a process list here.
  pkill -x "$EXECUTABLE" 2>/dev/null || true
  sleep 0.5
}

installed_copies() {
  local dir
  for dir in "$(default_prefix)" /Applications "$HOME/Applications"; do
    [ -d "$dir/$BUNDLE_NAME" ] && printf '%s/%s\n' "$dir" "$BUNDLE_NAME"
  done | awk '!seen[$0]++'
}

# --------------------------------------------------------------- uninstall
if [ "$UNINSTALL" = "1" ]; then
  step "Quitting ${APP_NAME}…"
  quit_app

  removed=0
  while IFS= read -r bundle; do
    [ -n "$bundle" ] || continue
    rm -rf "$bundle"
    step "Removed $bundle"
    removed=1
  done <<EOF
$(installed_copies)
EOF
  [ "$removed" = "1" ] || warn "No ${BUNDLE_NAME} found in $(default_prefix), /Applications or ~/Applications."

  if [ -f "$LAUNCH_AGENT" ]; then
    launchctl bootout "gui/$(id -u)" "$LAUNCH_AGENT" >/dev/null 2>&1 || true
    rm -f "$LAUNCH_AGENT"
    step "Removed the login item."
  fi

  if [ "$PURGE" = "1" ]; then
    rm -rf "$SUPPORT_DIR"
    step "Deleted saved data: $SUPPORT_DIR"
  elif [ -d "$SUPPORT_DIR" ]; then
    step "Kept your data in $SUPPORT_DIR (use --purge to delete it)."
  fi

  printf '\n  %s is uninstalled.\n\n' "$APP_NAME"
  exit 0
fi

# ------------------------------------------------------- fetch the package
WORK="$(mktemp -d "${TMPDIR:-/tmp}/skyward-install.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

CHECKSUM_FILE="$WORK/SHA256SUMS"

download() {  # download <url> <dest>
  curl -fL --retry 3 --progress-bar "$1" -o "$2" \
    || fail "Download failed: $1"
}

if [ -n "$PACKAGE" ]; then
  case "$PACKAGE" in
    http://*|https://*)
      ZIP="$WORK/$(basename "${PACKAGE%%\?*}")"
      step "Downloading $PACKAGE"
      download "$PACKAGE" "$ZIP"
      ;;
    *)
      ZIP="$PACKAGE"
      [ -f "$ZIP" ] || fail "No such file: $PACKAGE"
      ;;
  esac
  # A local build lives next to its SHA256SUMS; a bare URL can't prove anything.
  if [ -f "$(dirname "$ZIP")/SHA256SUMS" ]; then
    cp "$(dirname "$ZIP")/SHA256SUMS" "$CHECKSUM_FILE"
  fi
else
  step "Fetching release manifest…"
  curl -fsSL --retry 3 "$BASE_URL/SHA256SUMS" -o "$CHECKSUM_FILE" \
    || fail "Could not download SHA256SUMS from $BASE_URL — the release is incomplete. See https://github.com/${REPO_SLUG}/releases"

  if [ -n "${SKYWARD_VERSION:-}" ]; then
    ZIP_NAME="${BUNDLE_NAME%.app}-${SKYWARD_VERSION#v}.zip"
  else
    ZIP_NAME="$(awk '$2 ~ /^Skyward-.*\.zip$/ {print $2; exit}' "$CHECKSUM_FILE")"
  fi
  [ -n "$ZIP_NAME" ] || fail "The release lists no Skyward-*.zip in SHA256SUMS."

  ZIP="$WORK/$ZIP_NAME"
  step "Downloading $ZIP_NAME"
  download "$BASE_URL/$ZIP_NAME" "$ZIP"
fi

# ------------------------------------------------------- verify, then open
if [ -n "$EXPECTED" ]; then
  WANT="$EXPECTED"
elif [ "$SKIP_CHECKSUM" = "1" ]; then
  WANT=""
  warn "Checksum verification skipped."
else
  BASE_NAME="$(basename "$ZIP")"
  WANT="$(awk -v name="$BASE_NAME" '$2 == name || $2 == "*" name {print $1; exit}' "$CHECKSUM_FILE" 2>/dev/null || true)"
  # Some shasum builds prefix the filename with '*' for binary mode.
  [ -n "$WANT" ] || WANT="$(awk -v name="$BASE_NAME" '$2 == "*"name {print $1; exit}' "$CHECKSUM_FILE" 2>/dev/null || true)"
  [ -n "$WANT" ] || fail "SHA256SUMS has no entry for $BASE_NAME — refusing to install an unverified download."
fi

if [ -n "$WANT" ]; then
  GOT="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
  [ "$GOT" = "$WANT" ] || fail "Checksum mismatch for $(basename "$ZIP").
    expected $WANT
    got      $GOT
  The download is corrupt or was tampered with. Nothing was installed."
  step "Checksum verified."
fi

step "Unpacking…"
mkdir -p "$WORK/unpack"
ditto -x -k "$ZIP" "$WORK/unpack" || fail "Could not unpack $(basename "$ZIP")."

APP_SRC="$WORK/unpack/$BUNDLE_NAME"
if [ ! -d "$APP_SRC" ]; then
  APP_SRC="$(/usr/bin/find "$WORK/unpack" -maxdepth 2 -name '*.app' -type d | head -1)"
fi
[ -n "$APP_SRC" ] && [ -d "$APP_SRC" ] || fail "The archive does not contain an .app bundle."

# --------------------------------------------------------------- install
DEST_DIR="$(default_prefix)"
DEST="$DEST_DIR/$BUNDLE_NAME"
mkdir -p "$DEST_DIR" || fail "Could not create $DEST_DIR."

step "Quitting any running copy…"
quit_app

rm -rf "$DEST"
ditto "$APP_SRC" "$DEST" || fail "Could not copy the app into $DEST."
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true
xattr -cr "$DEST" 2>/dev/null || true

if ! codesign --verify --deep --strict "$DEST" >/dev/null 2>&1; then
  warn "The app's signature did not verify. It should still run, but macOS may ask for confirmation."
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DEST/Contents/Info.plist" 2>/dev/null || echo '?')"
BUILD="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$DEST/Contents/Info.plist" 2>/dev/null || echo '?')"

printf '\n'
step "Skyward ${VERSION} (build ${BUILD}) installed → ${DEST}"
step "Your data stays in ${SUPPORT_DIR}"
step "Update later:  curl -fsSL ${BASE_URL}/install.sh | bash"
step "Uninstall:     curl -fsSL ${BASE_URL}/install.sh | bash -s -- --uninstall"
printf '\n'

if [ "$LAUNCH" = "1" ]; then
  open "$DEST"
  step "Opening Skyward…"
fi
