#!/bin/bash
# blank for a Mac (Apple silicon) and Linux (x64, arm64):
#   curl -fsSL blank.computer/install | bash
# It fetches blank from GitHub and hands over to mac/install.sh or linux/install.sh, putting everything in your own home folder.
# No admin rights, no Homebrew, no sudo. To take it off again: mac/uninstall.sh or linux/uninstall.sh.
# BLANK_REF takes another branch or tag.
set -euo pipefail
main() {
  local os; os=$(uname -s)
  if [ "$os" = Darwin ]; then
    local dir; dir=$(mktemp -d); trap 'rm -rf "'"$dir"'"' EXIT
    echo "Fetching blank from GitHub."
    curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$dir/blank.tar.gz" "https://codeload.github.com/blank-computer/blank/tar.gz/${BLANK_REF:-alpha}" || { echo "GitHub can't be reached. Is this Mac online? Then try again."; exit 1; }
    mkdir "$dir/blank"; tar xzf "$dir/blank.tar.gz" -C "$dir/blank" --strip-components 1
    cp "$dir/blank/mac/install.sh" "$dir/install.sh"
    /bin/bash "$dir/install.sh" < /dev/null
    return
  fi
  [ "$os" = Linux ] || { echo "This installer is for a Mac or Linux. See the README: https://github.com/blank-computer/blank"; exit 1; }
  [ "$(id -u)" != 0 ] || { echo "Run it as yourself, without sudo."; exit 1; }
  command -v curl >/dev/null 2>&1 || { echo "curl is not installed. Install curl first, then run this again."; exit 1; }
  command -v tar >/dev/null 2>&1 || { echo "tar is not installed. Install tar first, then run this again."; exit 1; }
  command -v gzip >/dev/null 2>&1 || { echo "gzip is not installed. Install gzip first, then run this again."; exit 1; }
  local dir; dir=$(mktemp -d); trap 'rm -rf "'"$dir"'"' EXIT
  echo "Fetching blank from GitHub."
  curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$dir/blank.tar.gz" "https://codeload.github.com/blank-computer/blank/tar.gz/${BLANK_REF:-alpha}" || { echo "GitHub can't be reached. Is this computer online? Then try again."; exit 1; }
  mkdir "$dir/blank"; tar xzf "$dir/blank.tar.gz" -C "$dir/blank" --strip-components 1
  cp "$dir/blank/linux/install.sh" "$dir/install.sh"
  /bin/bash "$dir/install.sh" < /dev/null
}
main # the whole file is read before anything runs
