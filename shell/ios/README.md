# the iOS shell: a plan, not built yet

Nothing here runs. The iPhone app comes after the first release; this is what it has to do.

The iPhone's window around blank's page, the twin of `shell/android`. Read `shell/android/README.md` first: it is
the contract. The page and the server do not change for iOS; the shell owns only what a page cannot do on a phone.

## What it must do (same as Android)

- **Pairing.** Ask once for the pairing link `https://your-computer/#<secret>`; also accept
  `blank://pair?link=<url-encoded link>`. Keep address and secret in the Keychain.
- **The page** in one `WKWebView`, edge to edge, with `window.blankShell = {kind: 'ios', view, viewDo, viewEval,
  edges}` injected before the page's script runs (a `WKUserScript` at document start). `edges()` and
  `window.blankEdges(e)` give the safe-area and keyboard sizes in CSS pixels.
- **The floating panel's web view.** `view({url?, rect, radius})` places a second `WKWebView` over the page, with its
  own lasting cookies (a persistent `WKWebsiteDataStore`); `viewDo('back'|'forward'|'reload'|'close')`;
  `viewEval(id, js)` answers through `window.blankViewResult(id, json)`; the shell calls
  `window.blankView({url, title, canBack, canForward, loading})` as the view changes.
- **Mic, uploads, downloads.** Ask for the mic when the page does; the file input offers the camera; downloads go to
  Files.

## Where iOS differs

- **Notifications.** iOS does not let an app keep a WebSocket open in the background, so Android's way does not
  carry over. Real notifications need Apple's push service (APNs): the server sends them, which needs an Apple
  Developer account and a small addition to `server.mjs`. Until then, notify only while the app is open.
- **Updates.** An iPhone app cannot update itself. Builds go out through TestFlight (Apple Developer account, US$99
  a year) and Apple updates them.
- **Building.** Xcode on a Mac. Keep the project as small as the Android one (about 900 lines of Kotlin): Swift,
  no third-party packages.

## Checking

Use it the way a person would: pair, open a thread, speak, send, open the browser panel and sign in to a site, let
the agent's browser `look` at it, then close and reopen the app and check the sign-in held.

App id `computer.blank`.
