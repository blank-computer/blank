# The start and the end of every sign-in window.
eval "$("$(dirname "${BASH_SOURCE[0]}")/../blank" env)"
mkdir -p "$PI_CLAUDE_CODE_CONFIG_DIR" "$BLANK_HOME/work"; cd "$BLANK_HOME/work" || exit 1
clear
ended() { echo; if [ "$1" = 0 ]; then echo "Signed in. Go back to blank in your browser, it goes on by itself."; else echo "That did not finish. Go back to blank and open the sign-in again."; fi; echo "You can close this window."; exit "$1"; }
