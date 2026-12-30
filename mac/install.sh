#!/bin/bash
# Installs or updates blank for the person who runs it, in their own home folder. No admin rights, no Homebrew, no compilers.
# The installed app handles updates in place. BLANK_NO_OPEN=1 leaves blank closed.
set -euo pipefail
umask 077
NODE=v26.15.1
NODE_SUM=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 # nodejs.org/dist/v26.15.1/SHASUMS256.txt
ELECTRON=v44.5.1
ELECTRON_SUM=1d75703019bb16461ae65f3081d7e6f5c0b11e901d0ccb5c343bcf7bcdd6435c # github.com/electron/electron/releases/download/v44.5.1/SHASUMS256.txt

here=$(cd "$(dirname "$0")" && pwd -P)
base="$HOME/Library/Application Support/blank" new="$HOME/Library/Application Support/blank/program.new"
say() { printf '%s\n' "$@"; }
stop() { say "" "$*"; exit 1; }
[ "$(uname -s)" = Darwin ] || stop "This installer is for a Mac."
[ "$(uname -m)" = arm64 ] || stop "This installer is for a Mac with Apple silicon."
[ "$(id -u)" != 0 ] || stop "Run it as yourself, without sudo."
if [ -e "$HOME/.blank" ] && [ -n "$(ls -A "$HOME/.blank")" ] && ! grep -q '"format":3' "$HOME/.blank/threads/one/meta.json" 2>/dev/null; then
  stop "There is an older blank in $HOME/.blank. This version cannot read it, so nothing was changed. Move that folder away first."
fi
if [ -f "$base/boot.mjs" ] && [ -d "$base/versions" ]; then
  if [ -x "$base/program/node/bin/node" ]; then
    BLANK_HOME="${BLANK_HOME:-$HOME/.blank}" "$base/program/node/bin/node" "$base/boot.mjs" --recover || true
  elif command -v node >/dev/null 2>&1; then
    BLANK_HOME="${BLANK_HOME:-$HOME/.blank}" node "$base/boot.mjs" --recover || true
  fi
  if [ ! -x "$base/program/blank/mac/blank" ] || grep -q '"trial"' "$base/versions/state.json" 2>/dev/null; then
    stop "blank did not finish recovering an earlier update. Nothing was changed."
  fi
fi
app="$HOME/Applications/blank.app"
if { [ -e "$app" ] || [ -L "$app" ]; } && [ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist" 2>/dev/null)" != computer.blank.app ]; then
  stop "There is another blank app in $HOME/Applications, which this did not make. Nothing was changed. Move that app away first."
fi
[ "$(df -k "$HOME" | awk 'NR==2 {print $4}')" -gt 2000000 ] || stop "This needs 2 GB of free disk space."

updating=no
[ -d "$base/program" ] && updating=yes
began=$(date +%s)
mkdir -p "$base/logs"
rm -rf "$new"; mkdir "$new"
trap 'rm -rf "$new"' EXIT
log="$base/logs/install.log"; : > "$log"

if [ "$updating" = yes ]; then
  say "Updating blank for $(id -un). Your conversation and sign-ins stay as they are." "" "1 of 4  Node, which blank runs on"
else
  say "Installing blank for $(id -un). It takes a minute or so." "" "1 of 4  Node, which blank runs on"
fi
curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$new/node.tar.gz" "https://nodejs.org/dist/$NODE/node-$NODE-darwin-arm64.tar.gz" || stop "nodejs.org can't be reached. Is this Mac online? Then start this again."
[ "$(shasum -a 256 "$new/node.tar.gz" | cut -d' ' -f1)" = "$NODE_SUM" ] || stop "What came from nodejs.org is not the file it should be. Nothing was installed."
mkdir "$new/node"
tar xzf "$new/node.tar.gz" -C "$new/node" --strip-components 1
rm "$new/node.tar.gz"

say "2 of 4  blank"
mkdir "$new/blank"
tar xzf "$here/blank.tar.gz" -C "$new/blank" --strip-components 1
export npm_config_cache="$new/cache" NPM_CONFIG_USERCONFIG=/dev/null npm_config_update_notifier=false
packages() { (cd "$1" && PATH="$new/node/bin:/usr/bin:/bin:/usr/sbin:/sbin" npm ci --ignore-scripts --omit=optional --omit=dev --no-audit --no-fund) >> "$log" 2>&1 || stop "The packages did not load. Is this Mac online? Then start this again. What went wrong is in $log"; }
packages "$new/blank"
packages "$new/blank/mac/pi"
rm -rf "$new/cache"

say "3 of 4  The blank app"
have_electron() {
  [ -x "$app/Contents/MacOS/blank" ] &&
  [ -f "$app/Contents/Resources/app/main.mjs" ] &&
  [ "$(cat "$app/Contents/Resources/electron-version" 2>/dev/null)" = "$ELECTRON" ] &&
  codesign --verify --deep --strict "$app" >> "$log" 2>&1
}
if have_electron; then
  say "Keeping the blank app already installed ($ELECTRON)."
else
  if curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$new/electron.zip" "https://github.com/electron/electron/releases/download/$ELECTRON/electron-$ELECTRON-darwin-arm64.zip"; then
    if [ "$(shasum -a 256 "$new/electron.zip" | cut -d' ' -f1)" != "$ELECTRON_SUM" ]; then
      rm -f "$new/electron.zip"
      stop "What came from github.com is not the file it should be. Nothing was installed."
    fi
    mkdir "$new/electron"
    if command -v ditto >/dev/null 2>&1; then
      ditto -xk "$new/electron.zip" "$new/electron" >> "$log" 2>&1 || { rm -rf "$new/electron"; say "The native app could not be unpacked. Continuing with blank in your browser."; }
    else
      unzip -q "$new/electron.zip" -d "$new/electron" >> "$log" 2>&1 || { rm -rf "$new/electron"; say "The native app could not be unpacked. Continuing with blank in your browser."; }
    fi
    rm -f "$new/electron.zip"
    if [ -d "$new/electron/Electron.app" ]; then
      printf '%s\n' "$ELECTRON" > "$new/electron/version"
    elif [ -d "$new/electron" ]; then
      rm -rf "$new/electron"
      say "The native app archive was incomplete. Continuing with blank in your browser."
    fi
  else
    rm -f "$new/electron.zip"
    say "The native app could not be downloaded from github.com. Continuing with blank in your browser."
  fi
fi

say "4 of 4  Starting it"
if [ -d "$base/program" ]; then
  "$base/program/blank/mac/blank" stop >> "$log" 2>&1 || true
  rm -rf "$base/program.old"; mv "$base/program" "$base/program.old"
fi
mv "$new" "$base/program"
trap - EXIT
if ! "$base/program/blank/mac/blank" setup >> "$log" 2>&1; then
  if [ -d "$base/program.old" ]; then
    "$base/program/blank/mac/blank" stop >> "$log" 2>&1 || true
    rm -rf "$base/program"; mv "$base/program.old" "$base/program"; "$base/program/blank/mac/blank" setup >> "$log" 2>&1 || true
    stop "The new version did not start, so the one before is back. What went wrong is in $log"
  fi
  stop "blank did not start. What went wrong is in $log"
fi
rm -rf "$base/program.old"

if [ "$updating" = yes ]; then
  say "" "blank is updated ($(( $(date +%s) - began )) seconds)."
else
  say "" "blank is installed ($(( $(date +%s) - began )) seconds)."
fi
say "It is in the Applications folder of your home: $HOME/Applications/blank.app" "It starts by itself when you log in."
if [ -z "${BLANK_NO_OPEN:-}" ]; then
  if [ -x "$app/Contents/MacOS/blank" ] && [ -f "$app/Contents/Resources/app/main.mjs" ]; then
    say "" "Opening blank now. You can close this window."
  else
    say "" "It opens in your browser now. You can close this window."
  fi
  "$base/program/blank/mac/blank" open
fi
