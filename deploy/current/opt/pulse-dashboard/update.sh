#!/bin/sh
set -eu
cd /var/cache/pulse-dashboard
while true; do
 if /usr/bin/python3 -B /opt/pulse-dashboard/read.py >data.tmp && test -s data.tmp; then
   mv -f data.tmp data
 fi
 sleep 22
done
