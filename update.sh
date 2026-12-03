#!/usr/bin/env bash
# Updates Deezer Enhanced: pulls the latest code, refreshes dependencies when they
# changed, then rebuilds and reinstalls via install.sh. Login and settings are kept.
# Use --no-pull to only rebuild and reinstall the code you already have.
set -euo pipefail

cd "$(dirname "$0")"

if [[ "${1:-}" != "--no-pull" ]]; then
  if ! command -v git >/dev/null || [[ ! -d .git ]]; then
    echo "Not a git checkout, cannot pull. Use --no-pull to just rebuild." >&2
    exit 1
  fi
  before="$(git rev-parse HEAD)"
  echo "Fetching updates..."
  git pull --ff-only
  after="$(git rev-parse HEAD)"
  if [[ "$before" == "$after" ]]; then
    echo "Already up to date, reinstalling anyway."
  elif ! git diff --quiet "$before" "$after" -- package-lock.json; then
    echo "Dependencies changed, refreshing..."
    rm -rf node_modules
  fi
fi

exec ./install.sh
