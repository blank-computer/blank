#!/bin/bash
blank="$HOME/Library/Application Support/blank/program/blank/mac"
[ -x "$blank/blank" ] || { echo "blank is not installed in this account yet. Double-click Install blank first."; exit 1; }
[ -e "$blank/phone.mjs" ] || { echo "This blank is from before phones. Double-click Install blank, which updates it and keeps everything. Then start this again."; exit 1; }
exec "$blank/blank" phone
