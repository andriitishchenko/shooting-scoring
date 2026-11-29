#!/usr/bin/env bash
# Update the Node.js server files and the frontend on the production server.
# This script does not copy node_modules, data, .env, or frontend/scoring.
# It does not delete the files on the server that are not in the project.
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
rsync "${RSYNC_OPTIONS[@]}" --exclude /node_modules/ --exclude /data/ \
    --exclude /.env --exclude .pytest_cache \
    backend-node/ "$DEPLOY_HOST:$DEPLOY_DIR/backend-node/"

if [ "$DRY_RUN" = false ]; then
    "${SSH_COMMAND[@]}" "$DEPLOY_HOST" "cd '$DEPLOY_DIR/backend-node' && npm ci --no-fund --no-audit"
fi
echo "Done. Restart the site in the alwaysdata administration panel."
