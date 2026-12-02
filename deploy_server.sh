#!/usr/bin/env bash
# Update the Node.js server files, the frontend, and start_server.sh on the
# production server.
# This script does not copy node_modules, data, .env, or frontend/scoring.
# It does not delete the files on the server that are not in the project.
# It runs `npm ci` on the server only when node_modules is not a link.
# Use `./deploy_server.sh`. Add `--dry-run` to see the changes first.
# Set DEPLOY_HOST, DEPLOY_KEY, and DEPLOY_DIR in the environment to change
# the defaults.
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-workouts@ssh-workouts.alwaysdata.net}"
DEPLOY_KEY="${DEPLOY_KEY:-$HOME/.ssh/id_ed25519_alwaysdata}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/workouts/archery/www}"

DRY_RUN=false
case "${1:-}" in
    "") ;;
    --dry-run) DRY_RUN=true ;;
    *) echo "Usage: $0 [--dry-run]" >&2; exit 1 ;;
esac

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SSH_COMMAND=(ssh -i "$DEPLOY_KEY" -o IdentitiesOnly=yes)
RSYNC_OPTIONS=(-rlt --itemize-changes -e "ssh -i '$DEPLOY_KEY' -o IdentitiesOnly=yes"
    --exclude .DS_Store)
if [ "$DRY_RUN" = true ]; then
    RSYNC_OPTIONS+=(--dry-run)
fi

cd "$PROJECT_DIR"
# A pattern that starts with "/" applies only to the top of the copied folder.
rsync "${RSYNC_OPTIONS[@]}" --exclude /scoring/ \
    frontend/ "$DEPLOY_HOST:$DEPLOY_DIR/frontend/"
# The site starts with this script. Its checks must be the same as in the project.
rsync "${RSYNC_OPTIONS[@]}" start_server.sh "$DEPLOY_HOST:$DEPLOY_DIR/start_server.sh"
rsync "${RSYNC_OPTIONS[@]}" --exclude /node_modules/ --exclude /data/ \
    --exclude /.env --exclude .pytest_cache \
    backend-node/ "$DEPLOY_HOST:$DEPLOY_DIR/backend-node/"

if [ "$DRY_RUN" = false ]; then
    # npm ci deletes node_modules. When node_modules is a link to a shared
    # folder, other applications use that folder, so do not run npm ci.
    "${SSH_COMMAND[@]}" "$DEPLOY_HOST" "cd '$DEPLOY_DIR/backend-node' && if [ -L node_modules ]; then echo 'node_modules is a link to a shared folder. npm ci did not run. Install new dependencies in that folder yourself.'; else npm ci --no-fund --no-audit; fi"
fi
echo "Done. Restart the site in the alwaysdata administration panel."
