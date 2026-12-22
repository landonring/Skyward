#!/usr/bin/env bash
# Rebuild the 1200x630 link-preview card from website/og-image.svg.
#
# The SVG loads Inter, Inter Tight and JetBrains Mono from Google Fonts, so it
# needs an internet connection. Outputs:
#   website/og-image.jpg  — the JPEG used by every page's og:image / twitter:image
#   website/og-image.png  — kept at the old /og-image.png path for cached pages
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SVG="$ROOT/website/og-image.svg"
PNG="$ROOT/website/og-image.png"
JPG="$ROOT/website/og-image.jpg"

CHROME="${CHROME:-}"
if [ -z "$CHROME" ]; then
  for candidate in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "$(command -v google-chrome 2>/dev/null || true)" \
    "$(command -v chromium 2>/dev/null || true)" \
    "$(command -v chromium-browser 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
  done
fi
if [ -z "$CHROME" ]; then
  echo "Chrome or Chromium not found. Set CHROME=/path/to/chrome and run again." >&2
  exit 1
fi
if ! command -v sips >/dev/null 2>&1; then
  echo "sips is required to write the JPEG (macOS)." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
URL="$(python3 -c 'import pathlib, sys; print(pathlib.Path(sys.argv[1]).as_uri())' "$SVG")"

"$CHROME" --headless=new --disable-gpu --hide-scrollbars \
  --window-size=1200,630 --force-device-scale-factor=1 \
  --user-data-dir="$TMP/profile" --virtual-time-budget=9000 \
  --screenshot="$TMP/og.png" "$URL" >/dev/null 2>&1

mv "$TMP/og.png" "$PNG"
sips -s format jpeg -s formatOptions 84 "$PNG" --out "$JPG" >/dev/null

sips -g pixelWidth -g pixelHeight "$PNG" | tail -2
ls -lh "$PNG" "$JPG" | awk '{print $5, $9}'
