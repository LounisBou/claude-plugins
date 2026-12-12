#!/bin/bash
# poc.sh — one project's set of proofs of concept and the guards of its publication: poc.ts holds the usage.
. "$(dirname "$0")/node-ts.sh"
node_ts_exec poc "$(dirname "$0")/poc.ts" "$@"
