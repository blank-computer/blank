#!/bin/bash
# Takes blank out of this person's home. The conversation in ~/.blank stays, unless they type delete or give --conversation-too.
set -uo pipefail
base="$HOME/Library/Application Support/blank"
home="${BLANK_HOME:-$HOME/.blank}"
too=no
if [ "${1:-}" = --conversation-too ]; then too=yes
elif [ -t 0 ]; then
  echo "This removes blank and signs it out of your models."
  echo "Your conversation stays in $home. To delete that as well, for good, type: delete"
  read -r -p "Otherwise press Return. To keep blank, close this window. " answer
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
if [ -x "$base/program/blank/mac/blank" ]; then "$base/program/blank/mac/blank" remove || { echo "blank did not stop, so nothing was deleted."; exit 1; }; fi
if command -v security >/dev/null 2>&1; then
  claude_hash=$(printf '%s' "$base/sign-ins/claude" | shasum -a 256 | awk '{print substr($1,1,8)}')
  [ -n "$claude_hash" ] && security delete-generic-password -s "Claude Code-credentials-$claude_hash" >/dev/null 2>&1 || true
  security delete-generic-password -s "Claude Code-write-check" >/dev/null 2>&1 || true
fi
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
# Only what the installer made: another blank app may be there, and keep its own things in the same folder.
app="$HOME/Applications/blank.app"
[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist" 2>/dev/null)" = computer.blank.app ] && rm -rf "$app"
rm -rf "$HOME/Applications/.blank.app.new"
rm -rf "$base"/{program,program.new,program.old,program.next,boot.mjs,boot.mjs.new,versions,claude,claude.new,sign-ins,logs,window,port,port.new,phone,phone.new}
rmdir "$base" 2>/dev/null || true
if [ $too = yes ]; then rm -rf "$home"; echo "blank and its conversation are gone."
else echo "blank is gone. Your conversation and plugins are still in $home, with your ElevenLabs key if you gave one."; fi
