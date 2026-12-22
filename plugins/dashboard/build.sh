#!/bin/bash
# The pages as static files, their addresses under <base>: what the preview plugin serves.
#   build.sh <out> <base>
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: build.sh <out> <base>" >&2; exit 2; }
WEB=$(cd "$(dirname "$0")/web" && pwd)
mkdir -p "$1"
cp -R "$WEB"/. "$1"/
sed "s|%BASE%|${2%/}/|g" "$WEB/index.html" > "$1/index.html"
