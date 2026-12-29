#!/bin/bash
. "$(dirname "$0")/common.sh"
echo "Signing blank in to ChatGPT. Your browser opens; sign in there with your own account."; echo
pi auth login openai-codex; ended $?
