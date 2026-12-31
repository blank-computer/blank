#!/bin/bash
. "$(dirname "$0")/common.sh"
echo "Signing blank in to Gemini, with your Google plan. Your browser opens; sign in there with your own account."; echo
export PATH="$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Antigravity.app/Contents/Resources/app/bin:$PATH"
command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash || ended 1
agy login; ended $?
