#!/usr/bin/env bash
# Double-click entry point for people running the folder straight from Finder.
# Skyward.app is the nicer option; this is the fallback for the plain zip.
cd "$(dirname "$0")" || exit 1

# Clear our own quarantine flag once we're actually running, so later
# double-clicks aren't blocked again.
xattr -d com.apple.quarantine "$0" 2>/dev/null || true

exec bash launcher/bootstrap.sh
