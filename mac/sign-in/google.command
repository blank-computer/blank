#!/bin/bash
. "$(dirname "$0")/common.sh"
echo "Signing blank in to Gemini, with a Google AI Ultra plan. Your browser opens; sign in there with your own account."; echo
pi auth login google-ai-ultra; ended $?
