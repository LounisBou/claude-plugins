#!/bin/sh
# hooks/machine-queue.sh <asked> <rank> <cores> [seconds] [who]
# The machine's one queue for what its sessions start, every project and every account together
# (machine-queue.ts says which command asks). It waits until the machine has <cores> cores free and
# no earlier demand is waiting, then prints « start » ; « wait » when <seconds> pass first, and the
# caller asks again with the same <asked>, which keeps its place.
#   <asked>  the second the demand was first made
#   <rank>   0 goes before 1 whatever the hour: a targeted run before a whole suite
#   [who]    what is started and by which session, kept beside it in « started »: a heavy command of a
#            transcript that has no line there went around the queue
# Nothing is stopped or killed, and nothing is held while the machine has room. A demand older than
# OVERDUE starts as soon as no other has in the last SETTLE seconds, so a machine kept busy by
# something else delays a run and never forbids it. While someone is at the screen, SCREEN cores more
# stay free for it, a screen seen from afar included. One is enough, since what a session starts runs
# below the screen's priority (machine-queue.ts): three, on a machine of eight cores 40 % idle,
# would have held every run until it was overdue.
asked=$1
rank=$2
need=$3
who=${5:-}
limit=$(( $(date +%s) + ${4:-540} ))
LC_ALL=C
PATH=$PATH:/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL PATH
home=${MACHINE_QUEUE_HOME:-/tmp/machine-queue-$(id -u)}
# What was just started does not show yet in the processor's figures: its cores are counted by hand.
SETTLE=15
OVERDUE=${MACHINE_QUEUE_OVERDUE:-900}
SCREEN=1
AWAY=300

# A queue that cannot be kept holds nobody. A directory another user planted is not used.
umask 077
mkdir -p "$home" 2>/dev/null
if [ -L "$home" ] || [ ! -O "$home" ] || [ ! -w "$home" ]; then echo start; exit 0; fi

started="$home/started"
ticket="$home/$rank.$(printf '%012d' "$asked").$$"
: > "$ticket" && : >> "$started" || { echo start; exit 0; }
trap 'rm -f "$ticket"' EXIT
trap 'exit 130' INT TERM HUP

cpus=${MACHINE_QUEUE_CPUS:-$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 0)}

load() {
    if [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg; else sysctl -n vm.loadavg 2>/dev/null | awk '{ print $2 }'; fi
}

# The share of the processor left idle over one second, in percent.
idle() {
    if [ -n "${MACHINE_QUEUE_IDLE:-}" ]; then cat "$MACHINE_QUEUE_IDLE"; return; fi
    if [ -r /proc/loadavg ]; then vmstat 1 2 2>/dev/null | awk 'END { print $15 }'
    else iostat -n 0 -c 2 -w 1 2>/dev/null | awk 'END { print $3 }'; fi
}

# The seconds since the keyboard, the pointer or a remote screen last moved; none where that is not known.
untouched() {
    if [ -n "${MACHINE_QUEUE_UNTOUCHED:-}" ]; then echo "$MACHINE_QUEUE_UNTOUCHED"; return; fi
    ioreg -c IOHIDSystem -d 4 -r -k HIDIdleTime 2>/dev/null | awk '/"HIDIdleTime" =/ { printf "%d\n", $NF / 1000000000; exit }'
}

# The cores asked by what started in the last $1 seconds.
recent() {
    awk -v since="$(( $(date +%s) - $1 ))" '$1 > since { cores += $2 } END { print cores + 0 }' "$started" 2>/dev/null || echo 0
}

first() {
    for other in "$home"/[01].*; do
        [ "$other" = "$ticket" ] && return 0
        kill -0 "${other##*.}" 2>/dev/null && return 1
        rm -f "$other"
    done
    return 0
}

room() {
    just=$(recent "$SETTLE")
    [ $(( $(date +%s) - asked )) -ge "$OVERDUE" ] && [ "${just:-0}" = 0 ] && return 0
    still=$(untouched)
    screen=0
    [ -n "$still" ] && [ "$still" -lt "$AWAY" ] && [ "$cpus" -gt $(( SCREEN * 2 )) ] && screen=$SCREEN
    # The load follows by a minute: it is believed only when low, with nothing started since.
    if [ "$(recent 120)" = 0 ] && awk -v l="${MACHINE_QUEUE_LOAD:-$(load)}" -v c="$cpus" -v s="$screen" 'BEGIN { exit !(l != "" && (l + s) * 2 <= c) }'; then return 0; fi
    share=$(idle)
    # An unread processor holds nobody.
    [ -n "$share" ] || return 0
    awk -v i="$share" -v c="$cpus" -v j="${just:-0}" -v n="$(( need + screen ))" 'BEGIN { exit !(i * c / 100 - j >= n) }'
}

[ "$cpus" -gt 0 ] 2>/dev/null || { echo start; exit 0; }
# Asked over ssh, it outlives a call given up: its place would hold the others for nobody.
asker=$(ps -o pid= -p "$PPID" 2>/dev/null)
while :; do
    [ -n "$asker" ] && [ -z "$(ps -o pid= -p "$PPID" 2>/dev/null)" ] && exit 0
    if first && room; then
        now=$(date +%s)
        # One short appended line is never interleaved with another's; the file is cut when it grows.
        [ "$(wc -l < "$started")" -gt 4000 ] && tail -n 2000 "$started" > "$started.$$" && mv -f "$started.$$" "$started"
        echo "$now $need${who:+ $who}" >> "$started"
        echo start
        exit 0
    fi
    [ "$(date +%s)" -ge "$limit" ] && { echo wait; exit 0; }
    sleep "${MACHINE_QUEUE_STEP:-2}"
done
