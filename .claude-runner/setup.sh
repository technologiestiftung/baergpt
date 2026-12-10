#!/usr/bin/env bash
# Builds BärGPT's golden image for the code-factory Claude runner (technologiestiftung/code-factory).
# Runs once per image build, inside the VM (Ubuntu arm64, user "admin", passwordless sudo), in a
# checkout of the branch set in the runner host config (staging). Docker, git, gh, jq, Bun and Claude
# Code are there already. Available: WARM_DIR (this checkout), TOOLCACHE (Actions tool cache).
# Jobs' environment: KEY=VALUE lines to ~/.runner-env, directories to ~/.runner-path.
set -euxo pipefail

# Versions come from this checkout. They end up in URLs and commands: allow plain versions only.
NODE_VERSION="$(tr -d 'v \n' < .nvmrc)"
NPM_VERSION="$(jq -r '.packageManager | split("@")[1] | split("+")[0]' package.json)"
PLAYWRIGHT_VERSION="$(jq -r '.overrides["playwright-core"]' package.json)"
SUPABASE_VERSION="$(awk '$1=="supabase-cli"{print $2}' .tool-versions)"
for v in NODE_VERSION NPM_VERSION PLAYWRIGHT_VERSION SUPABASE_VERSION; do
  [[ "${!v}" =~ ^[0-9]+(\.[0-9]+){2}$ ]] || { echo "Unexpected $v: '${!v}'"; exit 1; }
done

# Node into the Actions tool cache, so actions/setup-node finds it offline.
NODE_DIR="$TOOLCACHE/node/$NODE_VERSION/arm64"
mkdir -p "$NODE_DIR"
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-arm64.tar.xz" \
  | tar -xJ --strip-components=1 -C "$NODE_DIR"
touch "$NODE_DIR.complete"
export PATH="$NODE_DIR/bin:$PATH"
echo "$NODE_DIR/bin" >> ~/.runner-path
npm install -g "npm@$NPM_VERSION"

# Supabase CLI
curl -fsSL "https://github.com/supabase/cli/releases/download/v$SUPABASE_VERSION/supabase_linux_arm64.tar.gz" \
  | sudo tar -xz -C /usr/local/bin supabase

# Playwright system deps and browsers, in a shared path that every job reuses.
PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH
sudo mkdir -p "$PLAYWRIGHT_BROWSERS_PATH" && sudo chown admin:admin "$PLAYWRIGHT_BROWSERS_PATH"
sudo env PATH="$PATH" npx -y "playwright@$PLAYWRIGHT_VERSION" install-deps
npx -y "playwright@$PLAYWRIGHT_VERSION" install chromium firefox webkit
echo "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" >> ~/.runner-env

# Installed node_modules for restore.sh, and a filled npm cache for when the lockfile differs.
npm ci --no-audit --no-fund

# Supabase Docker images, so jobs start the local stack without pulling.
(cd apps/backend \
  && sudo env PATH="$PATH" SUPABASE_INTERNAL_IMAGE_REGISTRY=ghcr.io supabase start \
       --exclude studio,realtime,imgproxy,edge-runtime,supavisor,postgres-meta \
  && sudo env PATH="$PATH" supabase stop --no-backup)
