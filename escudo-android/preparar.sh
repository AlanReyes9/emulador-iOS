#!/bin/sh
# Descarga el motor del túnel (hev-socks5-tunnel, licencia MIT) en una versión fija.
set -e
COMMIT=b6a06542a08ab274074513228b8cb59bb03411eb
DIR="$(cd "$(dirname "$0")" && pwd)/native/hev-socks5-tunnel"
[ "$(git -C "$DIR" rev-parse HEAD 2>/dev/null)" = "$COMMIT" ] && [ -f "$DIR/Android.mk" ] && exit 0
mkdir -p "$DIR"
git -C "$DIR" init -q
git -C "$DIR" fetch -q --depth 1 https://github.com/heiher/hev-socks5-tunnel "$COMMIT"
git -C "$DIR" checkout -q FETCH_HEAD
git -C "$DIR" remote get-url origin >/dev/null 2>&1 || git -C "$DIR" remote add origin https://github.com/heiher/hev-socks5-tunnel
git -C "$DIR" submodule update -q --init --recursive --depth 1
