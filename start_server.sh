#!/bin/bash
# Production start script. It runs the Node.js server as one process.
# The environment sets IP (listen address), PORT, and optionally DATA_DIR.

# Strict mode
set -e

BASE_DIR="/home/workouts/archery/www"
APP_DIR="$BASE_DIR/backend-node"

cd "$APP_DIR" || exit 1

# Install the dependencies when they are missing. When node_modules is a link to
# a shared folder, other applications use that folder. Do not run npm ci then.
if [ ! -d node_modules/ws ]; then
    if [ -L node_modules ]; then
        echo "node_modules is a link to a shared folder and does not contain ws." >&2
        echo "Install the dependencies in that folder, then start again." >&2
        exit 1
    fi
    npm ci --omit=dev --no-fund --no-audit
fi

export HOST="${IP:-0.0.0.0}"
export PORT="${PORT:-8000}"
export DATA_DIR="${DATA_DIR:-$BASE_DIR/data}"

# One process only. The server refuses a second process on the same data directory.
exec node src/server.js
