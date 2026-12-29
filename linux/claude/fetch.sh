#!/bin/bash
# Claude Code for blank alone, only once somebody chooses Claude. npm checks it against the sum in package-lock.json.
set -euo pipefail
umask 077
to=$(dirname "$PI_CLAUDE_CODE_COMMAND")
[ -x "$to/claude" ] && exit 0
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "Claude Code is not available for $(uname -m) Linux."; exit 1 ;;
esac
echo "Fetching Claude Code first. It is about 340 MB on the disk."
rm -rf "$to.new"; mkdir -p "$to.new"; trap 'rm -rf "$to.new"' EXIT
cp "$BLANK_APP/claude/$arch/package.json" "$BLANK_APP/claude/$arch/package-lock.json" "$to.new"
(cd "$to.new" && npm_config_cache="$to.new/cache" NPM_CONFIG_USERCONFIG=/dev/null npm_config_update_notifier=false npm ci --ignore-scripts --no-audit --no-fund --loglevel=error) || { echo "It did not arrive. Is this computer online?"; exit 1; }
mv "$to.new/node_modules/@anthropic-ai/claude-code-linux-$arch/claude" "$to.new/claude"; chmod 700 "$to.new/claude"
rm -rf "$to.new/cache" "$to.new/node_modules"
rm -rf "$to"; mv "$to.new" "$to"
