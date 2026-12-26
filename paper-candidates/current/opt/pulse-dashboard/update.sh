#!/bin/sh
set -eu
cd /var/cache/pulse-dashboard
# Only snapshots are regenerated. If the optional loop fails, keep the old
# one-shot mode and the last completely written dashboard available.
if test -f /opt/pulse-dashboard/refresh.py; then
 /usr/bin/python3 -B /opt/pulse-dashboard/refresh.py || echo "Pulse refresh fallback" >&2
fi
while true; do
 if /usr/bin/python3 -B /opt/pulse-dashboard/read.py >data.tmp && test -s data.tmp; then
   mv -f data.tmp data
 fi
 sleep 22
done
