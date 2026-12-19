package computer.blank

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Outline
import android.os.SystemClock
import android.util.Base64
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * The floating panel's web view: one real WebView over the page, placed by the
 * page (`blankShell.view`) and reporting back to it (`window.blankView`).
 * Slack, Gmail, Instagram sign in here and stay signed in: its own cookie
 * profile where the WebView has profiles, kept on disk.
 */
class Panel(private val activity: MainActivity, private val root: FrameLayout, private val page: () -> WebView?) {
  private var view: WebView? = null
  private var radiusPx = 0f
  @Volatile private var currentUrl: String? = null

  /**
   * `{url?, rect: {x, y, w, h} | null, radius, mini, full?: {w, h}}` in CSS pixels. Minimized, the view keeps its full
   * size and is drawn scaled into the small rectangle: laid out small, a shop asked to rotate the phone (9 Dec).
   */
  fun place(json: String) {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return
    val rect = o.optJSONObject("rect")
    mini = o.optBoolean("mini")
    val url = o.optString("url", "").takeIf { it.isNotEmpty() && !o.isNull("url") }
    if (rect == null) { view?.visibility = View.GONE; return }
    val v = view ?: make().also { view = it }
    val d = activity.resources.displayMetrics.density
    val full = o.optJSONObject("full")
    val size = full ?: rect
    val scale = if (full == null) 1f else (rect.optDouble("w") / full.optDouble("w")).toFloat()
    radiusPx = (o.optDouble("radius", 0.0) * d).toFloat() / scale
    v.layoutParams = FrameLayout.LayoutParams((size.optDouble("w") * d).toInt(), (size.optDouble("h") * d).toInt())
    v.pivotX = 0f; v.pivotY = 0f; v.scaleX = scale; v.scaleY = scale
    // The page's CSS pixels start at the page view's own corner.
    val at = page()
    v.translationX = (at?.x ?: 0f) + (rect.optDouble("x") * d).toFloat()
    v.translationY = (at?.y ?: 0f) + (rect.optDouble("y") * d).toFloat()
    v.invalidateOutline()
    v.visibility = View.VISIBLE
    if (url != null) {
      val target = withBlankSecret(url)
      val curBase = v.url?.substringBefore('#')
      if (url.substringBefore('#') != curBase) {
        currentUrl = target
        v.loadUrl(target)
      }
    }
  }

  private fun withBlankSecret(url: String): String {
    val l = Pairing.load(activity) ?: return url
    if (!url.startsWith(l.origin + "/") && url != l.origin) return url
    return if ('#' in url) url else "$url#${l.secret}"
  }

  private fun onBlankOrigin(): Boolean {
    val l = Pairing.load(activity) ?: return false
    val cur = currentUrl ?: return false
    return cur.startsWith(l.origin + "/") || cur == l.origin
  }

  fun notifyWhoop(json: String) {
    val v = view ?: return
    if (onBlankOrigin()) v.evaluateJavascript("window.blankWhoopEvent&&blankWhoopEvent($json)", null)
  }

  inner class WhoopBridge {
    @android.webkit.JavascriptInterface fun status(): String =
      if (onBlankOrigin()) Whoop.statusJson(activity) else """{"supported":false}"""
    @android.webkit.JavascriptInterface fun requestPermission() = activity.runOnUiThread {
      if (onBlankOrigin()) activity.askBluetoothPermission()
    }
    @android.webkit.JavascriptInterface fun openBluetoothSettings() = activity.runOnUiThread {
      if (onBlankOrigin()) activity.openBluetoothSettings()
    }
    @android.webkit.JavascriptInterface fun pair() = activity.runOnUiThread {
      if (onBlankOrigin()) Whoop.pairAsync(activity) { activity.pushWhoopEvent("pair", it) }
    }
    @android.webkit.JavascriptInterface fun sync() = activity.runOnUiThread {
      if (onBlankOrigin()) Whoop.syncAsync(activity) { activity.pushWhoopEvent("sync", it) }
    }
    @android.webkit.JavascriptInterface fun buzz(count: Int) = activity.runOnUiThread {
      if (onBlankOrigin()) Whoop.buzzAsync(activity, count = count) { activity.pushWhoopEvent("buzz", it) }
    }
  }

  /**
   * Minimized, the view is a small window over the page: it takes no touches of its own. A drag moves it (the page is
   * told where it was left, in CSS pixels); a tap tells the page to bring it back.
   */
  private var mini = false
  private var downX = 0f; private var downY = 0f; private var fromX = 0f; private var fromY = 0f; private var moved = false
  private fun drag(v: View, e: MotionEvent): Boolean {
    if (!mini) return false
    val p = page() ?: return true
    val d = activity.resources.displayMetrics.density
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; fromX = v.translationX; fromY = v.translationY; moved = false }
      MotionEvent.ACTION_MOVE -> {
        if (Math.hypot((e.rawX - downX).toDouble(), (e.rawY - downY).toDouble()) > 8 * d) moved = true
        if (moved) { v.translationX = fromX + e.rawX - downX; v.translationY = fromY + e.rawY - downY }
      }
      MotionEvent.ACTION_UP -> p.evaluateJavascript("window.blankViewMini && blankViewMini(" +
        (if (moved) "{x:${(v.translationX - p.x) / d},y:${(v.translationY - p.y) / d}}" else "") + ")", null)
    }
    return true
  }

  fun act(what: String) {
    val v = view ?: return
    when (what) {
      "back" -> if (v.canGoBack()) v.goBack()
      "forward" -> if (v.canGoForward()) v.goForward()
      "reload" -> v.reload()
      "close" -> { v.visibility = View.GONE; v.loadUrl("about:blank"); v.clearHistory() }
    }
    tell(v)
  }

  /** The agent's browser: `js` run in this view, its value handed back to the page as `blankViewResult(id, json)`. */
  fun eval(id: String, js: String) {
    val v = view ?: return answer(id, "{\"error\":\"The browser is not open.\"}")
    v.evaluateJavascript(js) { answer(id, it) }
  }
  private fun answer(id: String, json: String?) {
    page()?.evaluateJavascript("window.blankViewResult && window.blankViewResult(${JSONObject.quote(id)}, ${JSONObject.quote(json ?: "null")})", null)
  }

  /**
   * The agent's eyes: what the view shows (at its full size, even minimized), or the part `at` names in fractions of
   * it `{x, y, w, h}`, as a PNG at most 1200 pixels on its longer side, answered as `{image}` (base64).
   */
  fun shot(id: String, at: String) {
    val v = view?.takeIf { it.width > 0 && it.height > 0 } ?: return answer(id, "{\"error\":\"The browser is not open.\"}")
    val all = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888).also { v.draw(Canvas(it)) }
    val f = runCatching { JSONObject(at) }.getOrNull()
    val x = ((f?.optDouble("x") ?: 0.0) * v.width).toInt().coerceIn(0, v.width - 1)
    val y = ((f?.optDouble("y") ?: 0.0) * v.height).toInt().coerceIn(0, v.height - 1)
    val w = ((f?.optDouble("w") ?: 1.0) * v.width).toInt().coerceIn(1, v.width - x)
    val h = ((f?.optDouble("h") ?: 1.0) * v.height).toInt().coerceIn(1, v.height - y)
    val k = minOf(1f, 1200f / maxOf(w, h))
    val part = Bitmap.createScaledBitmap(Bitmap.createBitmap(all, x, y, w, h), maxOf(1, (w * k).toInt()), maxOf(1, (h * k).toInt()), true)
    val png = ByteArrayOutputStream().also { part.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    answer(id, JSONObject().put("image", Base64.encodeToString(png, Base64.NO_WRAP)).toString())
  }

  /**
   * The agent's browser types as a person does, so the page gets real (trusted) events: each character as the key
   * events a hardware keyboard sends, or, for text no keyboard map holds (accents, emoji), committed through the input
   * connection a soft keyboard uses. A key as a real key event. The page has already focused the field.
   */
  fun type(text: String) {
    val v = view ?: return
    val had = page()?.hasFocus() == true
    v.requestFocus()
    val keys = runCatching { KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray()) }.getOrNull()
    if (keys != null) {
      keys.forEach { v.dispatchKeyEvent(it) }
    } else {
      val ok = runCatching {
        val ic = v.onCreateInputConnection(EditorInfo()) ?: return@runCatching false
        ic.beginBatchEdit(); ic.commitText(text, 1); ic.endBatchEdit(); true
      }.getOrDefault(false)
      if (!ok) v.evaluateJavascript("document.execCommand('insertText', false, ${JSONObject.quote(text)})", null)
    }
    if (had) page()?.requestFocus()
  }

  fun key(name: String) {
    val v = view ?: return
    val code = KEYS[name] ?: KeyEvent.keyCodeFromString("KEYCODE_" + name.uppercase())
    if (code == KeyEvent.KEYCODE_UNKNOWN) return type(name)
    val had = page()?.hasFocus() == true
    v.requestFocus()
    val t = SystemClock.uptimeMillis()
    v.dispatchKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0))
    v.dispatchKeyEvent(KeyEvent(t, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, code, 0))
    if (had) page()?.requestFocus()
  }

  private val KEYS = mapOf("Enter" to KeyEvent.KEYCODE_ENTER, "Escape" to KeyEvent.KEYCODE_ESCAPE, "Tab" to KeyEvent.KEYCODE_TAB,
    "Backspace" to KeyEvent.KEYCODE_DEL, "Delete" to KeyEvent.KEYCODE_FORWARD_DEL, " " to KeyEvent.KEYCODE_SPACE, "Space" to KeyEvent.KEYCODE_SPACE,
    "ArrowUp" to KeyEvent.KEYCODE_DPAD_UP, "ArrowDown" to KeyEvent.KEYCODE_DPAD_DOWN, "ArrowLeft" to KeyEvent.KEYCODE_DPAD_LEFT,
    "ArrowRight" to KeyEvent.KEYCODE_DPAD_RIGHT, "PageUp" to KeyEvent.KEYCODE_PAGE_UP, "PageDown" to KeyEvent.KEYCODE_PAGE_DOWN,
    "Home" to KeyEvent.KEYCODE_MOVE_HOME, "End" to KeyEvent.KEYCODE_MOVE_END)

  fun pause() { CookieManager.getInstance().flush() }

  fun destroy() { view?.let { root.removeView(it); it.destroy() }; view = null }

  private var loading = false
  private fun tell(v: WebView) {
    val p = page() ?: return
    val state = JSONObject()
      .put("url", v.url ?: "").put("title", v.title ?: "")
      .put("canBack", v.canGoBack()).put("canForward", v.canGoForward()).put("loading", loading)
    p.evaluateJavascript("window.blankView && window.blankView($state)", null)
  }

  @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
  private fun make(): WebView {
    val v = WebView(activity)
    // Its own cookies, apart from the page's, where this WebView can (version 121 and later).
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) runCatching { WebViewCompat.setProfile(v, "panel") }
    v.settings.javaScriptEnabled = true
    v.settings.domStorageEnabled = true
    v.settings.mediaPlaybackRequiresUserGesture = false
    // A link to a new window loads here (no second window is ever made).
    v.settings.setSupportMultipleWindows(false)
    v.settings.javaScriptCanOpenWindowsAutomatically = true
    // Google refuses sign-in in a WebView that says it is one: drop "; wv" and "Version/x.x".
    v.settings.userAgentString = v.settings.userAgentString
      .replace("; wv", "").replace(Regex("Version/\\d+(\\.\\d+)* "), "")
    if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST))
      WebSettingsCompat.setRequestedWithHeaderOriginAllowList(v.settings, emptySet())
    CookieManager.getInstance().setAcceptThirdPartyCookies(v, true)
    v.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
    }
    v.clipToOutline = true
    v.setOnTouchListener { view, e -> drag(view, e) }
    v.webViewClient = object : WebViewClient() {
      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) { currentUrl = url; loading = true; tell(view) }
      override fun onPageFinished(view: WebView, url: String) { currentUrl = url; loading = false; tell(view) }
      override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) = tell(view)
      // Links the web can't open (blank://pair, intent:, mailto:, an app's own link) go to the phone, as in a browser.
      override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean {
        if (request.url.scheme in setOf("http", "https", "about", "data", "blob", "javascript")) return false
        runCatching { activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, request.url)) }
        return true
      }
      override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
        val was = view.url
        destroy()
        page()?.evaluateJavascript("window.blankView && window.blankView({url:${JSONObject.quote(was ?: "")},title:'',canBack:false,canForward:false,loading:false,gone:true})", null)
        return true
      }
    }
    v.webChromeClient = object : WebChromeClient() {
      override fun onReceivedTitle(view: WebView, title: String?) = tell(view)
      override fun onPermissionRequest(request: android.webkit.PermissionRequest) =
        activity.runOnUiThread { activity.mediaAsked(request) }
      override fun onShowFileChooser(w: WebView, cb: android.webkit.ValueCallback<Array<android.net.Uri>>, p: FileChooserParams) =
        activity.chooseFiles(cb, p)
    }
    v.setDownloadListener { url, agent, disposition, mime, _ -> activity.download(url, agent, disposition, mime) }
    v.addJavascriptInterface(WhoopBridge(), "blankWhoop")
    // Placed inside the page's rectangle, which the shell already keeps above the keyboard.
    activity.noInsets(v)
    v.visibility = View.GONE
    root.addView(v)
    return v
  }
}
