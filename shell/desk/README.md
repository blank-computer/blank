# blank for the desk

A window around blank's page and nothing more. Everything you see is the page; this app adds only what a page
cannot do on its own: a real web view for the floating panel's browser and web apps (signed in, kept between runs,
apart from the page), the microphone, downloads, and outside links that open in your own browser.

## Run it

Needs Node.js and npm. From this folder:

    npm install
    npm start

Its own Electron is pinned in `package-lock.json` (npm may skip Electron's download step: then run
`node node_modules/electron/install.js`).

On the computer that runs blank's server it opens the page by itself: it reads the secret from
`~/.blank/secret` (or `$BLANK_HOME/secret`) and finds the server at `http://127.0.0.1:5070`
(or `$BLANK_PORT`).

## Pair it with blank on another computer

Anywhere else it asks once for a pairing link: the page's address with the secret after a `#`, as in
`https://your-computer.example:8443/#the-secret`. Paste it into the small window, or start it with the link:

    npm start -- --pair 'https://your-computer.example:8443/#the-secret'

The link is kept in the app's own data folder (`~/.config/blank/desk/pairing`). Starting it again with
`--pair` while it runs hands the new link to the open window.

## What it does

- One window, which remembers its size and place. No menu bar on Linux; the usual keys work: copy and paste,
  Ctrl+R or F5 to reload, Ctrl+Q to quit, Ctrl+= / Ctrl+- / Ctrl+0 to zoom, F11 for full screen.
- If the page cannot be reached it says so in one line, with Retry, and tries again by itself every few seconds.
- The page's own new tabs and outside links open in your system's browser. Inside the web view, popups and new
  windows load in the same web view, and only `http` and `https` addresses load at all.
- In the web view a site asks you, the first time, before it uses the microphone, camera or notifications; your
  answer is kept per site (`permissions.json` in the data folder). Everything else is refused.
- An agent can work the web view while you watch (its `browser` tool): the page runs one small script in it with
  the web view's own `executeJavaScript`; nothing in the app itself is added for that.
- Downloads go straight to your Downloads folder, never over a file already there.
- One copy runs at a time: launching it again brings the open window forward.
- Wayland is used where your session is Wayland (`XDG_SESSION_TYPE=wayland`), X11 otherwise.

## AMD graphics

On AMD, Chromium's OpenGL path (radeonsi) can crash WebGL pages, so where the Vulkan loader finds RADV the app draws
through Vulkan instead. On NixOS RADV lives in `/run/opengl-driver`, which the loader does not search; start the app
with it named, or it falls back to OpenGL and says so on stderr:

    VK_ADD_DRIVER_FILES=/run/opengl-driver/share/vulkan/icd.d/radeon_icd.x86_64.json npm start

## Tests

`test/drive.mjs` drives the app from inside (a stand-in page in `test/page.html`, the permission dialog answered by
the test) and writes pictures to `shots/desk/` at the repository's root. `test/headless.sh <scenario>` runs it with
no screen, on a headless sway. Scenarios: `real`, `browse` (the agent's browser through the real server: open,
look, click, type with submit, back; pictures in `shots/browse/`), `typing` (real typing into a form that believes
only real input, a split code, a key, Enter; `see`, whole and one field; then the panel minimized, still laid out at
full size and seen so, typed into, dragged and brought back), `apps`
(the person's own apps from the drawer), `agent` (connects and waits two minutes for an
agent's turn), `web`, `google`, `pair`, `unreachable`, `second`.

## Later: one file for any distribution

Not built yet. The likely way is electron-builder's AppImage target (one file that runs on any glibc distribution),
with a `.desktop` entry and icon, plus a Flatpak or an AUR package for those who want one; a Nix package that wraps
the binary with `VK_ADD_DRIVER_FILES` set. The Mac build is another shell on the same seam.
