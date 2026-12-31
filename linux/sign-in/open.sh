#!/bin/bash
# Opens a Linux terminal window running one of blank's sign-in scripts.
set -euo pipefail
id=${1:-}
case "$id" in
  claude-code|openai-codex|google|other) ;;
  *) exit 2 ;;
esac
[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || exit 1
here=$(cd "$(dirname "$0")" && pwd -P)
script="$here/$id.sh"
[ -f "$script" ] || exit 1
launch() {
  ( "$@" </dev/null >/dev/null 2>&1 & )
  exit 0
}
if [ -n "${TERMINAL:-}" ] && command -v "$TERMINAL" >/dev/null 2>&1; then
  launch "$TERMINAL" -e /bin/bash "$script"
fi
for term in xdg-terminal-exec x-terminal-emulator ghostty kitty alacritty foot wezterm gnome-terminal konsole xfce4-terminal xterm; do
  command -v "$term" >/dev/null 2>&1 || continue
  case "$term" in
    xdg-terminal-exec) launch "$term" /bin/bash "$script" ;;
    wezterm) launch "$term" start -- /bin/bash "$script" ;;
    gnome-terminal) launch "$term" -- /bin/bash "$script" ;;
    *) launch "$term" -e /bin/bash "$script" ;;
  esac
done
exit 1
