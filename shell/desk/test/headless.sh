#!/bin/sh
# Runs a scenario of test/drive.mjs with no screen: a headless sway (wlroots' headless backend, drawn in software)
# is the Wayland display, and both run under systemd-run, in a slice of their own when one is named.
#   test/headless.sh web            (scenarios: real web google pair unreachable second)
#   DESK_SLICE=some.slice test/headless.sh web
# Electron's own headless ozone platform crashes on making a window (Electron 44), so a real compositor stands in.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
slice=${DESK_SLICE:+--slice=$DESK_SLICE}
display=wayland-desk-test
electron=$(cd "$here" && node -e 'process.stdout.write(require("electron"))')
if [ ! -S "$XDG_RUNTIME_DIR/$display" ]; then
  conf=$(mktemp)
  printf 'output * resolution 1600x1000\nfor_window [app_id=".*"] floating enable\ndefault_border none\n' > "$conf"
  # sway names its socket wayland-N itself; a link under a fixed name finds it again.
  before=$(ls "$XDG_RUNTIME_DIR" | grep -E '^wayland-[0-9]+$' || true)
  systemd-run --user $slice --collect -q --unit=desk-test-display -E WLR_BACKENDS=headless -E WLR_LIBINPUT_NO_DEVICES=1 \
    -E WLR_RENDERER=pixman -E XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" -E WAYLAND_DISPLAY= sway -c "$conf"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    made=$(ls "$XDG_RUNTIME_DIR" | grep -E '^wayland-[0-9]+$' | grep -vxF "$before" | head -1 || true)
    [ -n "$made" ] && break; sleep 0.5
  done
  ln -sf "$XDG_RUNTIME_DIR/$made" "$XDG_RUNTIME_DIR/$display"
fi
data=$(mktemp -d)
exec systemd-run --user $slice --wait --collect --pipe -q -p RuntimeMaxSec=200 -E WAYLAND_DISPLAY=$display -E XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" \
  ${NIX_LD_LIBRARY_PATH:+-E NIX_LD_LIBRARY_PATH="$NIX_LD_LIBRARY_PATH"} -E HOME="$HOME" -E XDG_SESSION_TYPE=wayland \
  ${VK_ADD_DRIVER_FILES:+-E VK_ADD_DRIVER_FILES="$VK_ADD_DRIVER_FILES"} \
  ${DESK_TRY_UA:+-E DESK_TRY_UA="$DESK_TRY_UA"} ${DESK_APP:+-E DESK_APP="$DESK_APP"} ${DESK_APP:+-E DESK_APP="$DESK_APP"} ${BLANK_PORT:+-E BLANK_PORT="$BLANK_PORT"} ${BLANK_HOME:+-E BLANK_HOME="$BLANK_HOME"} "$electron" "$here/test/drive.mjs" "$1" --user-data-dir="$data"
