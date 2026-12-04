#!/usr/bin/env bash
# Runs at the start of every Claude job (code-factory runner), in the job's checkout.
# WARM_DIR is the staging checkout that setup.sh installed in the golden image.
set -euo pipefail

if [ -d "${WARM_DIR:-}" ] && cmp -s package-lock.json "$WARM_DIR/package-lock.json"; then
  echo "Lockfile matches the golden image, reusing node_modules"
  # Moving is instant: same disk.
  (cd "$WARM_DIR" && find . -maxdepth 3 -name node_modules -type d -prune) | while read -r d; do
    mkdir -p "$(dirname "$d")" && mv "$WARM_DIR/$d" "$d"
  done
else
  echo "Lockfile differs from the golden image, running npm ci"
  npm ci --prefer-offline --no-audit --no-fund
fi
