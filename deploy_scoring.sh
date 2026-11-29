#!/usr/bin/env bash
# Update only frontend/scoring on the production server.
# Use `./deploy_scoring.sh BUILD [--dry-run]`. BUILD is the Flutter web build
# as a .zip file or as a folder. Make the build with
# `flutter build web --base-href /scoring/`. The script stops if the build has
# a different base path or registers the Flutter service worker.
# The script deletes the files on the server that are not in the build.
# Set DEPLOY_HOST, DEPLOY_KEY, and DEPLOY_DIR in the environment to change
# the defaults.
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-workouts@ssh-workouts.alwaysdata.net}"
DEPLOY_KEY="${DEPLOY_KEY:-$HOME/.ssh/id_ed25519_alwaysdata}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/workouts/archery/www}"

usage() {
    echo "Usage: $0 BUILD.zip|BUILD_FOLDER [--dry-run]" >&2
    exit 1
}

BUILD=""
DRY_RUN=()
for argument in "$@"; do
    case "$argument" in
        --dry-run) DRY_RUN=(--dry-run) ;;
        -*) usage ;;
        *) [ -z "$BUILD" ] || usage; BUILD="$argument" ;;
    esac
done
if [ -z "$BUILD" ] || [ ! -e "$BUILD" ]; then
    usage
fi

SOURCE="$BUILD"
if [ -f "$BUILD" ]; then
    SOURCE="$(mktemp -d)"
    trap 'rm -rf "$SOURCE"' EXIT
    unzip -q "$BUILD" -d "$SOURCE"
fi
if [ ! -f "$SOURCE/index.html" ] || [ ! -f "$SOURCE/flutter_bootstrap.js" ]; then
    echo "Error: index.html or flutter_bootstrap.js is not in the top folder of the build." >&2
    exit 1
fi
if ! grep -q '<base href="/scoring/">' "$SOURCE/index.html"; then
    echo "Error: the build does not use <base href=\"/scoring/\">." >&2
    echo "Make the build with: flutter build web --base-href /scoring/" >&2
    exit 1
fi
# The service worker settings are in the last call of the file.
if sed -n '/_flutter\.loader\.load(/,$p' "$SOURCE/flutter_bootstrap.js" |
    grep -q 'serviceWorkerSettings'; then
    echo "Error: flutter_bootstrap.js registers the Flutter service worker." >&2
    echo "Remove serviceWorkerSettings from the _flutter.loader.load call." >&2
    exit 1
fi

RSYNC_OPTIONS=(-rlt --delete --itemize-changes "${DRY_RUN[@]+"${DRY_RUN[@]}"}"
    -e "ssh -i '$DEPLOY_KEY' -o IdentitiesOnly=yes"
    --exclude .DS_Store --exclude /.last_build_id)

rsync "${RSYNC_OPTIONS[@]}" "$SOURCE/" "$DEPLOY_HOST:$DEPLOY_DIR/frontend/scoring/"
echo "Done."
