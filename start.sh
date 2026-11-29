#!/usr/bin/env bash
# Kept for compatibility: starting Skyward is now just ./skyward.
exec "$(cd "$(dirname "$0")" && pwd)/skyward" "$@"
