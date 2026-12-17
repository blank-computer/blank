# the Android shell

A window around blank's page and nothing more. The page, served by `server.mjs`, is everything you see; this
app owns only what a page cannot do on a phone:

- **Pairing.** The first screen asks for the pairing link once: the page's address with the secret in its fragment,
  `https://your-computer/#<secret>`. A tap on `blank://pair?link=<the pairing link, url-encoded>` pairs too.
  Address and secret stay in the app's private storage. To unpair, clear the app's storage in Android's settings.
- **The page** in one WebView, edge to edge. It finds `window.blankShell = {kind: 'android', view, viewDo,
  viewEval, edges}` before its script runs. The status and navigation bars are transparent, with no contrast
  scrim and dark icons, and the page's view runs under them, so what shows there is the page's own grey #BFBDBD;
  `blankShell.edges()` (and `window.blankEdges(e)` when they change) gives the page the bars' sizes in CSS
  pixels to keep clear of (the navigation bar's as 0 while the keyboard covers it). The keyboard shrinks the page's
  view from its foot (and with it the floating panel's), so the input bar and a focused field stay above it on every
  WebView version; with the keyboard open the navigation bar is the keyboard's own and takes its colour; a crashed renderer is rebuilt; back
  in front, a page that does not answer within four seconds is reloaded. Back goes to the page's history first.
- **The mic, camera, uploads, downloads.** Android is asked for the mic and camera the first time the page or floating panel asks (so video calls work inside the app's browser). The page's file input
  opens Android's chooser with the camera (photo and film). Downloads go to Downloads through `DownloadManager`.
- **The floating panel's web view**: `blankShell.view({url?, rect: {x, y, w, h} | null, radius})` in CSS pixels
  places one real WebView over the page, with its own lasting cookies; `blankShell.viewDo('back' | 'forward' |
  'reload' | 'close')`; the app calls `window.blankView({url, title, canBack, canForward, loading})` back.
  `blankShell.viewEval(id, js)` runs a script in that view (the agent's browser) and answers through
  `window.blankViewResult(id, json)` (`json` is the script's value as JSON text).
  `blankShell.viewType(text)` and `viewKey(key)` type into that view as a keyboard does (real key events, or the
  keyboard's input connection for text no key map holds), so a page's scripts believe them. With `mini: true` in
  `view(…)` the view is the panel minimized: it takes no touches; a drag moves it and the page is told where with
  `window.blankViewMini({x, y})`, a tap with `window.blankViewMini()`. With `full: {w, h}` beside it the view
  keeps that size and is drawn scaled into `rect`, so the page keeps its layout. `blankShell.viewShot(id, at)`
  answers `blankViewResult(id, '{"image": <base64 PNG>}')`: the view as drawn, or the part `at` names in fractions
  of it (`{x, y, w, h}`, or `null`), at most 1200 pixels on its longer side.
- **Its own update.** Coming to the front, at most every five minutes, it asks the paired server for
  `/app/android.json`; a higher versionCode than its own is offered in one dialog ("A new version of blank is
  ready.", Update or Later; Later holds for that version until the app is opened fresh). Update downloads
  `/app/android.apk` into the cache and hands it to Android's installer, which asks (the first time also for "allow
  from this source"; back from that switch it is offered again). Nothing published, or a failed download: nothing
  is said.
- **Notifications.** A small foreground service keeps one WebSocket to the server's `/ws` and turns an agent's
  `notify`, a new question and a new blocker into Android notifications (not while the app is in front). A tap opens
  the thread through `window.blankOpen(threadId)`. It starts again after a restart.
- **App gate (`Gate.kt`).** Optional foreground app lock and timed focus lock for plugins, driven by an
  `AccessibilityService`, `SYSTEM_ALERT_WINDOW` takeover, and `DeviceAdminReceiver` uninstall protection. Exposes
  `blankShell.gateStatus()`, `gateConfig(o)`, `gateUnlock(day)`, `gateLockNow()`, `gateApps()`, `gateAsk(which)`,
  `focusStart(min, path)`, and `focusStop()`; state stays in `SharedPreferences` across reboots and offline periods.
- **OS bridge (`Os.kt`).** Optional default Home launcher (`CATEGORY_HOME`), Digital Assistant (`ACTION_ASSIST`),
  Share sheet (`ACTION_SEND`), Quick Settings tile (`TileService`), and `NotificationListenerService` with native
  `RemoteInput` inline replies and focus notification holding. Exposes `osStatus()`, `osSetHome(path)`,
  `osQuietNotifs(on)`, `osAsk(which)`, `deviceInfo()`, `launchApp(pkg)`, `appIcon(pkg)`, `notifs()`,
  `notifDismiss(key)`, `notifOpen(key)`, `notifReply(key, text)`, `notifClearHeld()`, and `takeShare()`.

App id `computer.blank`. Each release's APK is attached to the release on GitHub.

## Build

JDK 17 or later and the Android SDK (platform 36). `local.properties` (not committed) names the SDK:
`sdk.dir=/path/to/Android/Sdk`.

```sh
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
BLANK_ANDROID_SIGNING=/path/to/signing.properties ./gradlew assembleRelease
```

To build and offer it to the phones in one step, from the repository's root: `node tools/publish-android.mjs`.
The versionCode is minutes since 1 Jan 2026 at build time (`BLANK_VERSION_CODE` overrides), so every build is
newer than the last.

The signing file holds `storeFile`, `storePassword`, `keyAlias` and `keyPassword`; keep it and the key out of the
repository. Every update must be signed with the same key.

Plain HTTP is allowed only to `localhost` (an emulator reaching the server through `adb reverse tcp:5070 tcp:5070`);
anything else must be HTTPS. A debug build's pages can be inspected from `chrome://inspect`.
