#!/bin/bash
# The pages as static files, their addresses under <base>: what the preview plugin serves.
#   build.sh <out> <base>
# Its router lets a browser keep them for a year: they stand in a directory named after what they hold, so
# that a page never runs with the files of an earlier build.
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: build.sh <out> <base>" >&2; exit 2; }
WEB=$(cd "$(dirname "$0")/web" && pwd)
HASH=$(cd "$WEB" && find . -type f | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-12)
mkdir -p "$1/$HASH"
cp -R "$WEB"/. "$1/$HASH"/
rm "$1/$HASH/index.html"
sed "s|%BASE%|${2%/}/$HASH/|g" "$WEB/index.html" > "$1/index.html"
