#!/bin/sh
set -eu
export LC_ALL=C
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

src=${1:?Path to staged paper bot files required}
base=/opt/zerbit-paper
unit=/etc/systemd/system/zerbit-paper.service
release=v24.24.0
artifact=node-${release}-linux-x64.tar.xz
temporary=$(mktemp -d /var/tmp/zerbit-paper-runtime.XXXXXXXX)
trap 'rm -rf -- "$temporary"' EXIT

test "$(uname -m)" = x86_64
test ! -e "$base"
test ! -e "$unit"
test -r "$src/live-paper.mjs"
test -r "$src/strategy.mjs"
test -r "$src/paper-filters.mjs"
test -r "$src/zerbit-paper.service"

curl --proto '=https' --tlsv1.2 -fsS --retry 2 --max-time 120 \
  "https://nodejs.org/dist/${release}/${artifact}" -o "$temporary/$artifact"
curl --proto '=https' --tlsv1.2 -fsS --retry 2 --max-time 20 \
  "https://nodejs.org/dist/${release}/SHASUMS256.txt" -o "$temporary/shasums"
(
  cd "$temporary"
  awk -v file="$artifact" '$2 == file {print}' shasums > pinned.sum
  test -s pinned.sum
  sha256sum --strict -c pinned.sum
  tar -xJf "$artifact" -- "node-${release}-linux-x64/bin/node"
)
runtime="$temporary/node-${release}-linux-x64/bin/node"
test "$("$runtime" --version)" = "$release"
"$runtime" --check "$src/live-paper.mjs"
"$runtime" --check "$src/strategy.mjs"
"$runtime" --check "$src/paper-filters.mjs"

install -d -m 0755 "$base" "$base/bin"
install -m 0755 "$runtime" "$base/bin/node"
install -m 0644 "$src/live-paper.mjs" "$src/strategy.mjs" "$src/paper-filters.mjs" "$base/"
install -m 0644 "$src/zerbit-paper.service" "$unit"
systemd-analyze verify "$unit"
systemctl daemon-reload
systemctl enable --now zerbit-paper.service
systemctl is-active zerbit-paper.service
systemctl is-active weatherbot weatherbot-early weatherbot-intraday
