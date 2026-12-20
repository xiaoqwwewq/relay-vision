#!/usr/bin/env sh
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
node "$DIR/scripts/open-ui.mjs" "$@"
