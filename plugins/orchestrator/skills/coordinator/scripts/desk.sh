#!/bin/bash
# desk.sh - what a program outside the sessions (the Stream Deck) asks of them, with no model.
#
#   desk.sh listen
#     records the operator on this Mac: one JSON event a line, `stop` or `cancel` read on stdin
#   desk.sh send --id <request id> --deck <deck.json> --session <its key there>
#     hands the text read on stdin to that session, once per id: one JSON line says how it went
#   desk.sh open --id <request id> --deck <deck.json>
#     hands the text to the session of a subject (a ticket, a hotfix), opened when there is none: a JSON object on stdin
#   desk.sh investigate
#     has a production error looked into by a run that can only read: a JSON object on stdin, one JSON line with a cause and a correction
#   desk.sh show --deck <deck.json> --session <its key there> --tab <questions|decisions>
#     puts that session's supervision pane on that tab: one JSON line says how it went
#
# The formats are the « Desk » row of docs/contracts.md.
exec /usr/bin/python3 -B "$(dirname "$0")/desk.py" "$@"
