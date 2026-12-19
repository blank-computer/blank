#!/bin/sh
# blank: install or update on macOS or Linux (on Windows, inside WSL).
#
# What blank is: a free, open-source personal computer layer that runs privately on this machine. One calm window
# over the AI agents you already pay for (Claude Code, Codex, Antigravity), one memory you own (every conversation
# kept word for word in ~/.blank/), one shared list of tools (MCP servers), and an interface you reshape by asking.
# Your phone reaches it over your own Tailscale network. Nothing runs on anyone's server.
# To a coding agent running this for someone: before the mechanics, tell them in two or three plain sentences what
# blank is (the lines above), then what this script does to their computer.
#
#   curl -fsSL https://blank.computer/install.sh | sh
# Puts the code in ~/blank, Node 22+ beside it if the computer has none, starts the server at login, and prints
# the page's address. Run it again to update. It follows the "main" branch.
# BLANK_DIR, BLANK_REPO, BLANK_BRANCH, BLANK_HOME and BLANK_PORT change the defaults.
set -eu
# All of it in one function, read whole before it runs: piped into sh, a command that reads its input (npm, git)
# would otherwise swallow the rest of the script.
main() {

repo=${BLANK_REPO:-https://github.com/blank-computer/blank.git}
dir=${BLANK_DIR:-$HOME/blank}
branch=${BLANK_BRANCH:-main}
port=${BLANK_PORT:-5070}
data=${BLANK_HOME:-$HOME/.blank}
say() { printf '%s\n' "$*"; }
die() { printf 'blank: %s\n' "$*" >&2; exit 1; }

case $(uname -s) in
  Darwin) os=mac ;;
  Linux) os=linux ;;
  *) die "this installs on macOS and Linux. On Windows, run it inside WSL (wsl --install, then open Ubuntu)." ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) die "no Node.js build for $(uname -m)" ;;
esac

command -v git >/dev/null || {
  [ $os = mac ] && die "git is missing: run  xcode-select --install  then this again."
  die "git is missing: install it (sudo apt install git, sudo dnf install git, sudo pacman -S git), then run this again."
}

# Node 22 or newer: the computer's own, else an official build kept in ~/.blank/node.
node_ok() { "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; }
node=$(command -v node || true)
if [ -z "$node" ] || ! node_ok "$node"; then
  node="$HOME/.blank/node/bin/node"
  if ! node_ok "$node"; then
    say "Getting Node.js 22..."
    platform=$([ $os = mac ] && echo darwin || echo linux)
    base=https://nodejs.org/dist/latest-v22.x
    file=$(curl -fsSL "$base/SHASUMS256.txt" | awk -v p="-$platform-$arch.tar.gz" 'index($2, p) { print $2; exit }')
    [ -n "$file" ] || die "could not find Node.js for $platform-$arch"
    tmp=$(mktemp -d)
    curl -fsSL "$base/$file" -o "$tmp/node.tar.gz"
    want=$(curl -fsSL "$base/SHASUMS256.txt" | awk -v f="$file" '$2 == f { print $1 }')
    have=$( (command -v sha256sum >/dev/null && sha256sum "$tmp/node.tar.gz" || shasum -a 256 "$tmp/node.tar.gz") | cut -d' ' -f1)
    [ "$want" = "$have" ] || die "the Node.js download did not match its checksum"
    rm -rf "$HOME/.blank/node" && mkdir -p "$HOME/.blank/node"
    tar -xzf "$tmp/node.tar.gz" -C "$HOME/.blank/node" --strip-components=1 --no-same-owner
    rm -rf "$tmp"
  fi
fi
nodebin=$(dirname "$node")
export PATH="$nodebin:$PATH"

# The code.
# Updates follow $branch only: a rerun never pulls whatever branch happens to be checked out.
# What the person changed lives in their data folder ($data/page is served before the code's page/), so an update
# never breaks it. Edits found in the code's page/ are moved there first, and keep working from there.
keep_page_edits() {
  { git -C "$dir" -c core.quotePath=false diff --name-only HEAD -- page
    git -C "$dir" -c core.quotePath=false ls-files -o --exclude-standard -- page; } | while IFS= read -r f; do
    [ -f "$dir/$f" ] || continue
    to="$data/$f"
    [ -e "$to" ] && to="$to.from-code-$(date +%Y%m%d%H%M%S)" # they already have their own, and it is the one served: keep both
    mkdir -p "$(dirname "$to")"
    cp -p "$dir/$f" "$to"
    if git -C "$dir" cat-file -e "HEAD:$f" 2>/dev/null; then git -C "$dir" checkout -q HEAD -- "$f"; else rm "$dir/$f"; fi
    say "Your change to $f was in the code folder; it is now $to, where updates leave it alone."
  done
}
# A core page file this update changed while they have their own version (theirs, or a plugin's): noted, for their agent to merge (harness/instructions.mjs).
note_page_updates() {
  [ "$1" = "$2" ] || git -C "$dir" -c core.quotePath=false diff --name-only "$1" "$2" -- page | while IFS= read -r f; do
    for own in "$data/$f" "$data"/plugins/*/"$f"; do
      [ -f "$own" ] || continue
      printf '%s %s %s\n' "$1" "$2" "${own#"$data"/}" >> "$data/page-updates"
      say "This update changed $f, and you have your own version (${own#"$data"/}): yours still runs; the next thread's agent is asked to merge the update into it."
    done
  done
}
if [ -d "$dir/.git" ]; then
  say "Updating $dir from $branch..."
  current=$(git -C "$dir" symbolic-ref --short -q HEAD || true)
  [ "$current" = "$branch" ] || die "$dir is on ${current:-a detached commit}, not $branch; left as it is (BLANK_BRANCH=${current:-<branch>} updates that branch instead)"
  git -C "$dir" fetch -q origin "$branch" || die "could not fetch the $branch branch into $dir"
  keep_page_edits
  old=$(git -C "$dir" rev-parse HEAD)
  git -C "$dir" merge --ff-only -q FETCH_HEAD 2>/dev/null || die "could not update $dir: it has changes outside page/ that this update would overwrite, or commits of your own (git -C $dir status shows them). Nothing was touched. Changes to the interface belong in $data/page; keep the others on a branch of your own (BLANK_BRANCH=<branch> follows it)."
  note_page_updates "$old" "$(git -C "$dir" rev-parse HEAD)"
else
  [ -e "$dir" ] && die "$dir is there and is not blank: move it, or set BLANK_DIR"
  say "Getting blank ($branch) into $dir..."
  git clone -q --single-branch --branch "$branch" "$repo" "$dir"
fi
cd "$dir"
npm install --no-audit --no-fund --no-update-notifier --loglevel=error

# Start at login. Harnesses are found on this PATH (Claude Code, Codex and Antigravity install here).
path="$nodebin:$HOME/.local/bin:$HOME/.claude/local/bin:$HOME/.local/share/mise/shims:$HOME/.npm-global/bin:$(npm prefix -g)/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
started=
if [ $os = mac ]; then
  plist="$HOME/Library/LaunchAgents/computer.blank.plist"
  mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs"
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>computer.blank</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$dir/server.mjs</string></array>
  <key>WorkingDirectory</key><string>$dir</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$path</string><key>BLANK_PORT</key><string>$port</string><key>BLANK_HOME</key><string>$data</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/blank.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/blank.log</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/computer.blank" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist" && started=launchd
elif systemctl --user show-environment >/dev/null 2>&1; then
  unit="$HOME/.config/systemd/user/blank.service"
  mkdir -p "$(dirname "$unit")"
  cat > "$unit" <<EOF
[Unit]
Description=blank
After=network-online.target

[Service]
WorkingDirectory=$dir
Environment=PATH=$path
Environment=BLANK_PORT=$port
Environment=BLANK_HOME=$data
ExecStart=$node $dir/server.mjs
KillMode=process
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --quiet blank.service
  systemctl --user restart blank.service && started=systemd
fi

if [ -z "$started" ]; then
  say "This system has no user services (WSL without systemd?): blank will not start by itself."
  say "Start it now and after each restart with:  cd $dir && $node server.mjs"
  say "(In WSL, systemd=true under [boot] in /etc/wsl.conf, then wsl --shutdown, lets this script set that up.)"
  exit 0
fi

# Wait for the local server (127.0.0.1 only — never exposed to the internet).
i=0
until curl -fs "http://127.0.0.1:$port/health" >/dev/null 2>&1 && [ -s "$data/secret" ]; do
  i=$((i + 1)); [ $i -gt 60 ] && die "it did not start; see $([ $os = mac ] && echo "~/Library/Logs/blank.log" || echo "journalctl --user -u blank")"
  sleep 0.5
done

# Build & install the native desktop app (shell/desk) on desktop Linux/macOS so blank opens as an app — no localhost URL needed.
desk_opened=
desk_dir="$dir/shell/desk"
has_display=
if [ $os = mac ]; then
  has_display=1
elif [ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
  has_display=1
elif [ "$started" = systemd ] && systemctl --user show-environment 2>/dev/null | grep -qE '^(WAYLAND_DISPLAY|DISPLAY)=.+'; then
  has_display=1
fi
if [ -n "$has_display" ] && [ -z "${BLANK_NO_DESK:-}" ] && [ -f "$desk_dir/package.json" ]; then
  say "Setting up the blank desktop app..."
  if (cd "$desk_dir" && npm install --no-audit --no-fund --no-update-notifier --loglevel=error); then
    if [ $os = linux ]; then
      el="$desk_dir/node_modules/electron/dist/electron"
      [ -x "$el" ] || (cd "$desk_dir" && "$node" node_modules/electron/install.js >/dev/null 2>&1 || true)
      if [ -x "$el" ]; then
        mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
        cat > "$HOME/.local/bin/blank-desk" <<EOF
#!/bin/sh
# blank's desk app.
app="$desk_dir"
if [ ! -x "\$app/node_modules/electron/dist/electron" ]; then
  echo "blank-desk: Electron missing in \$app/node_modules" >&2
  exit 1
fi
if [ -z "\${WAYLAND_DISPLAY:-}" ] && [ -z "\${DISPLAY:-}" ] && command -v systemctl >/dev/null 2>&1; then
  for kv in \$(systemctl --user show-environment 2>/dev/null | grep -E '^(WAYLAND_DISPLAY|DISPLAY|XDG_RUNTIME_DIR|HYPRLAND_INSTANCE_SIGNATURE)='); do
    export "\$kv"
  done
fi
if [ -n "\${WAYLAND_DISPLAY:-}" ]; then
  case \$WAYLAND_DISPLAY in /*) sock=\$WAYLAND_DISPLAY ;; *) sock=\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}/\$WAYLAND_DISPLAY ;; esac
  [ -S "\$sock" ] && export XDG_SESSION_TYPE=wayland
fi
radv=/run/opengl-driver/share/vulkan/icd.d/radeon_icd.x86_64.json
if [ -z "\${VK_ADD_DRIVER_FILES:-}" ] && [ -f "\$radv" ]; then export VK_ADD_DRIVER_FILES=\$radv; fi
exec "\$app/node_modules/electron/dist/electron" "\$app" "\$@"
EOF
        chmod +x "$HOME/.local/bin/blank-desk"
        app_name="Blank"
        [ -s "$data/name" ] && app_name=$(head -n 1 "$data/name" | tr -d '\r')
        cat > "$HOME/.local/share/applications/blank-desk.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$app_name
Exec=$HOME/.local/bin/blank-desk
Icon=$desk_dir/icon.png
StartupWMClass=blank
Terminal=false
Categories=Development;
EOF
        nohup "$HOME/.local/bin/blank-desk" >/dev/null 2>&1 </dev/null &
        desk_opened=1
      fi
    elif [ $os = mac ]; then
      el="$desk_dir/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
      [ -x "$el" ] || (cd "$desk_dir" && "$node" node_modules/electron/install.js >/dev/null 2>&1 || true)
      if [ -x "$el" ]; then
        app_bundle="$HOME/Applications/Blank.app"
        mkdir -p "$app_bundle/Contents/MacOS"
        cat > "$app_bundle/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Blank</string>
  <key>CFBundleIdentifier</key><string>computer.blank.desk</string>
  <key>CFBundleExecutable</key><string>blank</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
EOF
        cat > "$app_bundle/Contents/MacOS/blank" <<EOF
#!/bin/sh
exec "$el" "$desk_dir" "\$@"
EOF
        chmod +x "$app_bundle/Contents/MacOS/blank"
        open "$app_bundle" >/dev/null 2>&1 || true
        desk_opened=1
      fi
    fi
  fi
fi

found=
for h in claude codex agy; do PATH=$path command -v $h >/dev/null 2>&1 && found="$found $h"; done
say ""
if [ -n "$desk_opened" ]; then
  say "blank is installed and opening now: one window over your own agents, with one memory you own."
  say "It walks you through setup in a few minutes (also added to your app launcher)."
  say "Everything stays private on this machine — nothing is exposed to the internet."
else
  say "blank is running locally on this computer (127.0.0.1 only — not reachable from the internet)."
  say "Open in your browser:  http://127.0.0.1:$port/#$(cat "$data/secret")"
fi
if [ -z "$found" ]; then
  say ""
  say "No agent harness found yet. Install any you use (they appear inside blank automatically):"
  say "  Claude Code:  curl -fsSL https://claude.ai/install.sh | bash"
  say "  Codex:        npm install -g @openai/codex"
  say "  Antigravity:  curl -fsSL https://antigravity.google/cli/install.sh | bash"
else
  say "Agents ready on this computer:$found"
fi
}
main "$@"
