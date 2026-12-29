#!/bin/bash
. "$(dirname "$0")/common.sh"
echo "Signing blank in to Claude, with a Claude Pro or Max plan. Your browser opens; sign in there with your own account."; echo
bash "$BLANK_APP/claude/fetch.sh" || ended 1
CLAUDE_CONFIG_DIR="$PI_CLAUDE_CODE_CONFIG_DIR" "$PI_CLAUDE_CODE_COMMAND" auth login; ended $?
