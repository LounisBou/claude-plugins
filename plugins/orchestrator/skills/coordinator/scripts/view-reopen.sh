#!/bin/bash
# view-reopen.sh - a remote view the operator closed, opened again by the coordinator.
#
#   view-reopen.sh <machine> <socket>
#
# A view whose tab he closed is kept closed while its home server runs (remote-view.ts CLOSED_FILE).
# This forgets that close in <state>/remote-views-closed.json, under its lock, over what the file
# holds then: the coordinator opens the view at its next check of that server. Prints « reopened
# <machine> <socket> »; a view not kept closed is a refusal on stderr naming those that are, exit 1.
. "$(dirname "$0")/../../orchestrator/scripts/node-ts.sh" || exit 1
node_ts_exec view-reopen "$(dirname "$0")/machines.ts" --reopen "$@"
