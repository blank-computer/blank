#!/bin/bash
# Takes blank out of this person's home on Linux. The conversation in ~/.blank stays, unless they type delete or give --conversation-too.
set -uo pipefail
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
base="$data_home/blank"
home="${BLANK_HOME:-$HOME/.blank}"
unit="${BLANK_UNIT:-blank}"
unit_file="$config_home/systemd/user/$unit.service"
cli_link="$HOME/.local/bin/blank"
desktop="$data_home/applications/blank.desktop"
too=no
if [ "${1:-}" = --conversation-too ]; then too=yes
elif [ -t 0 ]; then
  echo "This removes blank and signs it out of your models."
  echo "Your conversation stays in $home. To delete that as well, for good, type: delete"
  read -r -p "Otherwise press Return. To keep blank, press Ctrl-C. " answer
  [ "$answer" = delete ] && too=yes
fi
if [ $too != yes ] && [ -f "$base/versions/state.json" ] && grep -q '"trial"' "$base/versions/state.json" 2>/dev/null; then
  node=""
  if [ -x "$base/program/node/bin/node" ]; then node="$base/program/node/bin/node"
  elif command -v node >/dev/null 2>&1; then node=$(command -v node); fi
  if [ -n "$node" ] && [ -f "$base/boot.mjs" ]; then
    BLANK_HOME="$home" "$node" "$base/boot.mjs" --recover || { echo "blank could not finish recovering an unfinished update, so nothing was deleted."; exit 1; }
  else
    save=$(sed -n 's/.*"trial":{.*"save":"\([a-f0-9-]\{36\}\)".*/\1/p' "$base/versions/state.json" 2>/dev/null)
    if [ -z "$save" ] || [ ! -d "$base/versions/$save/plugins" ]; then
      echo "blank has an unfinished update and could not restore your plugins, so nothing was deleted."; exit 1
    fi
    if [ -d "$home/plugins" ]; then
      mkdir -p "$home/plugins-saved"
      dest="$home/plugins-saved/$save"
      while [ -e "$dest" ]; do dest="$dest-1"; done
      mv "$home/plugins" "$dest" || { echo "Could not preserve current plugins, so nothing was deleted."; exit 1; }
    fi
    mv "$base/versions/$save/plugins" "$home/plugins" || { echo "Could not restore your plugins, so nothing was deleted."; exit 1; }
  fi
fi
if [ -x "$base/program/blank/linux/blank" ]; then "$base/program/blank/linux/blank" remove || { echo "blank did not stop, so nothing was deleted."; exit 1; }; fi
if [ $too != yes ] && [ -d "$base/versions" ]; then
  for dir in "$base"/versions/*/plugins; do
    [ -d "$dir" ] || continue
    id=$(basename "$(dirname "$dir")")
    mkdir -p "$home/plugins-saved"
    dest="$home/plugins-saved/$id"
    while [ -e "$dest" ]; do dest="$dest-1"; done
    mv "$dir" "$dest" || { echo "Could not preserve saved plugins, so nothing was deleted."; exit 1; }
  done
fi
# Only remove files that this installer created.
if [ -f "$unit_file" ] && grep -q 'computer\.blank\.app' "$unit_file" 2>/dev/null; then
  [ -z "${BLANK_NO_SYSTEMD:-}" ] && systemctl --user disable --now "$unit.service" >/dev/null 2>&1 || true
  rm -f "$unit_file"
  [ -z "${BLANK_NO_SYSTEMD:-}" ] && systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
[ -f "$cli_link" ] && grep -q 'computer\.blank\.app' "$cli_link" 2>/dev/null && rm -f "$cli_link"
[ -f "$desktop" ] && grep -q 'computer\.blank\.app' "$desktop" 2>/dev/null && rm -f "$desktop"
rm -rf "$base"/{program,program.new,program.old,program.next,boot.mjs,boot.mjs.new,versions,claude,claude.new,sign-ins,logs,port,port.new,pid,pid.new}
rmdir "$base" 2>/dev/null || true
if [ $too = yes ]; then rm -rf "$home"; echo "blank and its conversation are gone."
else echo "blank is gone. Your conversation and plugins are still in $home, with your ElevenLabs key if you gave one."; fi
