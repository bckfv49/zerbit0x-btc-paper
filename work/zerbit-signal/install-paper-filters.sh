#!/bin/sh
set -eu
export LC_ALL=C
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

src=${1:?Path to staged paper filter files required}
base=/opt/zerbit-paper-filters
runtime=/opt/zerbit-paper/bin/node
unit=/etc/systemd/system/zerbit-paper-filter@.service
envfile=/etc/zerbit-paper-filters.env

test -x "$runtime"
for file in live-paper.mjs strategy.mjs paper-filters.mjs; do
  "$runtime" --check "$src/$file"
done
test ! -e "$unit"
test ! -e "$envfile"
test ! -e /var/lib/zerbit-paper-filter-maker/wallet.json
test ! -e /var/lib/zerbit-paper-filter-taker/wallet.json

install -d -m 0755 "$base"
install -m 0644 "$src/live-paper.mjs" "$src/strategy.mjs" "$src/paper-filters.mjs" "$base/"
install -m 0644 "$src/zerbit-paper-filter@.service" "$unit"
now=$(date +%s)
start=$((((now + 10) / 300 + 1) * 300))
printf 'TRIAL_START_MS=%s000\n' "$start" > "$envfile"
chmod 0644 "$envfile"
systemd-analyze verify zerbit-paper-filter@maker.service zerbit-paper-filter@taker.service
systemctl daemon-reload
systemctl enable --now zerbit-paper-filter@maker.service zerbit-paper-filter@taker.service
systemctl is-active zerbit-paper-filter@maker.service zerbit-paper-filter@taker.service
date -u -d "@$start" '+Virtual entries start %Y-%m-%dT%H:%M:%SZ'
date -u -d "@$((start + 172800))" '+Virtual entries end %Y-%m-%dT%H:%M:%SZ'
