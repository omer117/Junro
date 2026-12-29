#!/usr/bin/env bash
# Deploys one commit of the Junro server on the Oracle VM, and goes back to the commit that was
# running if anything fails. The Deploy workflow copies it to /tmp on the VM and runs it there, so
# the copy that runs is the one from the workflow's checkout, not a file that `git checkout`
# changes while it runs. By hand on the VM, run a copy for the same reason:
#   cp ~/Junro/deploy/deploy.sh /tmp/ && bash /tmp/deploy.sh <commit>
#
# Steps: fetch, check out the commit, npm ci, migrate, restart, wait for /health to report the new
# version. A failed migration goes back without a restart (the running server keeps the old code
# and the old schema it knows). A server that does not come up goes back to the previous commit
# and is restarted. Migrations are never undone, which is why they must only add things.
set -euo pipefail

TARGET="${1:?usage: deploy.sh <commit>}"
APP_DIR="${JUNRO_DIR:-/home/ubuntu/Junro}"
ENV_FILE="${JUNRO_ENV_FILE:-/etc/junro.env}"
HEALTH_TRIES=60 # one second apart

cd "$APP_DIR"
# /etc/junro.env sets NODE_ENV=production, which makes a plain `npm ci` skip devDependencies, and
# the server starts with tsx (a devDependency). So every `npm ci` here passes --include=dev.
set -a
# shellcheck source=/dev/null
. "$ENV_FILE"
set +a
HEALTH_URL="http://localhost:${PORT:-3000}/health"

log() { echo "[deploy] $*"; }

# Waits until /health answers with the version (short commit) that is checked out now.
healthy() {
  local want
  want="$(git rev-parse --short HEAD)"
  for _ in $(seq "$HEALTH_TRIES"); do
    if curl -fsS "$HEALTH_URL" 2>/dev/null | grep -q "\"version\":\"$want\""; then
      return 0
    fi
    sleep 1
  done
  return 1
}

restart() { sudo -n systemctl restart junro; }

PREVIOUS="$(git rev-parse HEAD)"
log "running now: $(git rev-parse --short HEAD), deploying: $TARGET"

git fetch --quiet origin
# No --force: if someone edited files on the VM, stop here before anything changes.
git checkout --quiet --detach "$TARGET"

back_to_previous() {
  log "going back to $(git rev-parse --short "$PREVIOUS")"
  git checkout --quiet --detach "$PREVIOUS"
  npm ci --include=dev
}

if ! npm ci --include=dev; then
  log "npm ci failed"
  back_to_previous
  exit 1
fi

if ! (cd server && npx tsx src/db/migrate-cli.ts); then
  log "migration failed, the server was not restarted"
  back_to_previous
  exit 1
fi

if ! restart; then
  log "restart failed (is the sudoers line for 'systemctl restart junro' in place?)"
  back_to_previous
  exit 1
fi
if healthy; then
  log "deployed $(git rev-parse --short HEAD)"
  exit 0
fi

log "/health did not report the new version"
back_to_previous
restart
if healthy; then
  log "rolled back to $(git rev-parse --short HEAD)"
else
  log "rollback did not come up either: look at 'journalctl -u junro -n 100' on the VM"
fi
exit 1
