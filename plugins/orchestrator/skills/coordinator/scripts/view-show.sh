#!/bin/bash
# view-show.sh - the tab that shows a remote orchestrator on this Mac, opened first where there is none.
#
#   view-show.sh <orchestrator's name>
#
# Prints the tab's terminal, « /dev/ttysNNN », for a caller that then brings it forward (the Stream
# Deck). A view that is not live is opened as the pane's « open here » opens it, a view the operator
# closed included. A view that cannot be shown is its reason on stderr, exit 1.
. "$(dirname "$0")/../../orchestrator/scripts/node-ts.sh" || exit 1
node_ts_exec view-show "$(dirname "$0")/view-show.ts" "$@"
