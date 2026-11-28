#!/bin/bash
# machine-add.sh - a remote machine's ssh destination, given at run time, for the coordinator's views.
#
#   machine-add.sh <machine> <user@host or alias>
#
# Runs `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes <destination> hostname -s` (no password
# asked, a host key known_hosts does not hold refused whatever ssh's configuration says), and only when it answers with <machine>'s host name writes the pair in
# <state>/remote-machines.json, under its lock, over what the file holds then (a machine already
# there takes the new destination). Prints « added <machine> <destination> »; any other answer is a
# refusal on stderr, exit 1, nothing written. The address lives in that local file only.
. "$(dirname "$0")/../../orchestrator/scripts/node-ts.sh" || exit 1
node_ts_exec machine-add "$(dirname "$0")/machines.ts" "$@"
