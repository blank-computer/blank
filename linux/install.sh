#!/bin/bash
# Installs blank on Linux for the person who runs it, in their own home folder. No sudo, no compilers.
# Run it again to repair: the conversation, the port and the sign-ins stay. BLANK_NO_OPEN=1 leaves the browser closed.
set -euo pipefail
umask 077
NODE=v24.24.0 # Node 24: from 26 on it needs libatomic, which a fresh Ubuntu, Debian or Fedora does not have
NODE_SUM_X64=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 # nodejs.org/dist/v24.24.0/SHASUMS256.txt
NODE_SUM_ARM64=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 # nodejs.org/dist/v24.24.0/SHASUMS256.txt

here=$(cd "$(dirname "$0")" && pwd -P)
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
base="$data_home/blank" new="$data_home/blank/program.new"
home="${BLANK_HOME:-$HOME/.blank}"
unit="${BLANK_UNIT:-blank}"
unit_file="$config_home/systemd/user/$unit.service"
cli_link="$HOME/.local/bin/blank"
desktop="$data_home/applications/blank.desktop"

say() { printf '%s\n' "$@"; }
stop() { say "" "$*"; exit 1; }

[ "$(uname -s)" = Linux ] || stop "This installer is for Linux."
[ "$(id -u)" != 0 ] || stop "Run it as yourself, without sudo."
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64; NODE_SUM="$NODE_SUM_X64" ;;
  aarch64|arm64) ARCH=arm64; NODE_SUM="$NODE_SUM_ARM64" ;;
  *) stop "This installer needs 64-bit Linux on x86_64 or arm64 (this computer is $(uname -m))." ;;
esac
command -v curl >/dev/null 2>&1 || stop "curl is not installed. Install curl first, then run this again."
command -v tar >/dev/null 2>&1 || stop "tar is not installed. Install tar first, then run this again."
command -v gzip >/dev/null 2>&1 || stop "gzip is not installed. Install gzip first, then run this again."
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}
(command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1) || stop "sha256sum is not installed. Install coreutils first, then run this again."

ldd_out=""
if command -v ldd >/dev/null 2>&1; then
  ldd_out=$(ldd --version 2>&1 || true)
fi
if printf '%s' "$ldd_out" | grep -qi musl; then
  stop "This Linux uses musl (such as Alpine). blank needs a glibc Linux (Ubuntu, Debian, Fedora, Arch, WSL, or similar)."
fi
glibc_ver=""
if command -v getconf >/dev/null 2>&1; then
  glibc_ver=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)
fi
if [ -z "$glibc_ver" ] && printf '%s' "$ldd_out" | grep -qiE 'glibc|gnu libc'; then
  glibc_ver=$(printf '%s\n' "$ldd_out" | awk 'NR==1 {print $NF}')
fi
if [ -z "$glibc_ver" ]; then
  if compgen -G '/lib/ld-musl-*.so.1' >/dev/null 2>&1; then
    stop "This Linux uses musl (such as Alpine). blank needs a glibc Linux (Ubuntu, Debian, Fedora, Arch, WSL, or similar)."
  fi
  stop "Could not find glibc on this Linux. blank needs glibc 2.28 or newer."
fi
glibc_major=${glibc_ver%%.*}
glibc_rest=${glibc_ver#*.}
glibc_minor=${glibc_rest%%[^0-9]*}
if ! [[ "$glibc_major" =~ ^[0-9]+$ && "$glibc_minor" =~ ^[0-9]+$ ]]; then
  stop "Could not read the glibc version ($glibc_ver). blank needs glibc 2.28 or newer."
fi
if [ "$glibc_major" -lt 2 ] || { [ "$glibc_major" -eq 2 ] && [ "$glibc_minor" -lt 28 ]; }; then
  stop "This Linux is too old for blank (glibc $glibc_ver; needs glibc 2.28 or newer, such as Ubuntu 20.04 or Debian 10)."
fi

if [ -e "$home" ] && [ -n "$(ls -A "$home")" ] && ! grep -q '"format":3' "$home/threads/one/meta.json" 2>/dev/null; then
  stop "There is an older blank in $home. This version cannot read it, so nothing was changed. Move that folder away first."
fi
if { [ -e "$cli_link" ] || [ -L "$cli_link" ]; } && ! grep -q 'computer\.blank\.app' "$cli_link" 2>/dev/null; then
  stop "There is another blank at $cli_link, which this did not make. Nothing was changed. Move it away first."
fi
if { [ -e "$desktop" ] || [ -L "$desktop" ]; } && ! grep -q 'computer\.blank\.app' "$desktop" 2>/dev/null; then
  stop "There is another blank launcher at $desktop, which this did not make. Nothing was changed. Move it away first."
fi
if { [ -e "$unit_file" ] || [ -L "$unit_file" ]; } && ! grep -q 'computer\.blank\.app' "$unit_file" 2>/dev/null; then
  stop "There is another blank service at $unit_file, which this did not make. Nothing was changed. Move it away first."
fi

if [ -f "$base/boot.mjs" ] && [ -d "$base/versions" ]; then
  if [ -x "$base/program/node/bin/node" ]; then
    BLANK_HOME="$home" "$base/program/node/bin/node" "$base/boot.mjs" --recover || true
  elif command -v node >/dev/null 2>&1; then
    BLANK_HOME="$home" node "$base/boot.mjs" --recover || true
  fi
  if [ ! -x "$base/program/blank/linux/blank" ] || grep -q '"trial"' "$base/versions/state.json" 2>/dev/null; then
    stop "blank did not finish recovering an earlier update. Nothing was changed."
  fi
  mkdir -p "$base/logs"
  log="$base/logs/install.log"
  if ! "$base/program/blank/linux/blank" setup >> "$log" 2>&1; then
    stop "blank did not start. What went wrong is in $log"
  fi
  say "blank is already installed and ready."
  [ -n "${BLANK_NO_OPEN:-}" ] || "$base/program/blank/linux/blank" open
  exit 0
fi

[ "$(df -Pk "$HOME" | awk 'NR==2 {print $4}')" -gt 2000000 ] || stop "This needs 2 GB of free disk space."

began=$(date +%s)
mkdir -p "$base/logs"
rm -rf "$new"; mkdir "$new"
trap 'rm -rf "$new"' EXIT
log="$base/logs/install.log"; : > "$log"

say "Installing blank for $(id -un). It takes a minute or so." "" "1 of 3  Node, which blank runs on"
curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$new/node.tar.gz" "https://nodejs.org/dist/$NODE/node-$NODE-linux-$ARCH.tar.gz" || stop "nodejs.org can't be reached. Is this computer online? Then start this again."
[ "$(sha256_of "$new/node.tar.gz")" = "$NODE_SUM" ] || stop "What came from nodejs.org is not the file it should be. Nothing was installed."
mkdir "$new/node"
tar xzf "$new/node.tar.gz" -C "$new/node" --strip-components 1
rm "$new/node.tar.gz"
"$new/node/bin/node" -v >> "$log" 2>&1 || stop "blank's Node could not run on this Linux. Nothing was installed. What went wrong is in $log"

say "2 of 3  blank"
mkdir "$new/blank"
tar xzf "$here/blank.tar.gz" -C "$new/blank" --strip-components 1
chmod 700 "$new/blank/linux/blank" "$new/blank/linux/install.sh" "$new/blank/linux/uninstall.sh" "$new/blank/linux/claude/fetch.sh" "$new/blank/linux/sign-in/"*.sh "$new/blank/mac/bin/pi"
packages() {
  (
    export PATH="$new/node/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    export npm_config_cache="$new/cache" NPM_CONFIG_USERCONFIG=/dev/null npm_config_update_notifier=false
    cd "$1" && npm ci --ignore-scripts --omit=optional --omit=dev --no-audit --no-fund
  ) >> "$log" 2>&1 || stop "The packages did not load. Is this computer online? Then start this again. What went wrong is in $log"
}
packages "$new/blank"
packages "$new/blank/mac/pi"
rm -rf "$new/cache"

say "3 of 3  Starting it"
if [ -d "$base/program" ]; then
  if [ -x "$base/program/blank/linux/blank" ]; then
    "$base/program/blank/linux/blank" stop >> "$log" 2>&1 || true
  fi
  rm -rf "$base/program.old"; mv "$base/program" "$base/program.old"
fi
mv "$new" "$base/program"
trap - EXIT
if ! setup_out=$("$base/program/blank/linux/blank" setup 2>&1); then
  printf '%s\n' "$setup_out" >> "$log"
  if [ -d "$base/program.old" ]; then
    rm -rf "$base/program"; mv "$base/program.old" "$base/program"
    [ -x "$base/program/blank/linux/blank" ] && "$base/program/blank/linux/blank" setup >> "$log" 2>&1 || true
    stop "The new version did not start, so the one before is back. What went wrong is in $log"
  fi
  stop "blank did not start. What went wrong is in $log"
fi
printf '%s\n' "$setup_out" >> "$log"
rm -rf "$base/program.old"

say "" "blank is installed ($(( $(date +%s) - began )) seconds)." "Command: $cli_link"
if printf '%s\n' "$setup_out" | grep -q '(systemd)'; then
  say "It starts by itself when you sign in, and restarts if it stops."
else
  say "systemd --user is not available here, so blank is running directly in the background." \
      "It will not restart on its own after a crash or when you sign in again. Run '$cli_link start' to start it again."
fi
if [ -z "${BLANK_NO_OPEN:-}" ]; then
  say ""
  "$base/program/blank/linux/blank" open
fi
