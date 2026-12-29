#!/bin/bash
# blank for a Mac with Apple silicon:
#   curl -fsSL https://raw.githubusercontent.com/blank-computer/blank/alpha/install.sh | bash
# It fetches blank from GitHub and hands over to mac/install.sh, which puts everything in your own home folder.
# No admin rights, no Homebrew. To take it off again: mac/uninstall.sh.
# BLANK_REF takes another branch or tag.
set -euo pipefail
main() {
  [ "$(uname -s)" = Darwin ] || { echo "This line is for a Mac. On Linux, see the README: https://github.com/blank-computer/blank"; exit 1; }
  local dir; dir=$(mktemp -d); trap 'rm -rf "'"$dir"'"' EXIT
  echo "Fetching blank from GitHub."
  curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$dir/blank.tar.gz" "https://codeload.github.com/blank-computer/blank/tar.gz/${BLANK_REF:-alpha}" || { echo "GitHub can't be reached. Is this Mac online? Then try again."; exit 1; }
  mkdir "$dir/blank"; tar xzf "$dir/blank.tar.gz" -C "$dir/blank" --strip-components 1
  cp "$dir/blank/mac/install.sh" "$dir/install.sh"
  /bin/bash "$dir/install.sh" < /dev/null
}
main # the whole file is read before anything runs
