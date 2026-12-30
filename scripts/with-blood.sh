#!/bin/sh
# Tauri can start Cargo alongside beforeDevCommand. Set BLOOD on their parent.
set -eu

case "$1:${2:-}" in
    tauri:dev|tauri:build|cargo:*) ;;
    *) exec "$@" ;;
esac

if [ -z "${BLOOD:-}" ]; then
    if candidate="$(command -v blood)" &&
        version="$(BLOOD_OFFLINE=1 "$candidate" --version 2>/dev/null)" &&
        [ "$(printf '%s\n' "$version" | awk 'NR == 1 { print $2 }')" = 0.0.28 ]; then
        BLOOD="$candidate"
    else
        BLOOD="$(sh "$(dirname "$0")/install-blood.sh")"
    fi
fi

# Cargo invokes Blood from a different working directory.
case "$BLOOD" in
    /*) ;;
    */*) BLOOD="$PWD/$BLOOD" ;;
    *) BLOOD="$(command -v "$BLOOD" || printf '%s' "$BLOOD")" ;;
esac
if [ ! -f "$BLOOD" ] || [ ! -x "$BLOOD" ]; then
    echo "BLOOD is not executable: $BLOOD. Unset BLOOD to use BulkPixel's verified compiler." >&2
    exit 1
fi

export BLOOD
exec "$@"
