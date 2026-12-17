package computer.blank

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.InputType
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import kotlin.math.ceil
import java.io.File

/**
 * A window around the page and nothing more. The page is everything he sees;
 * this owns only what a page cannot do on a phone: pairing, the mic, the
 * camera, downloads, the back gesture, the floating panel's real web view,
 * and opening the thread a notification names.
 */
class MainActivity : AppCompatActivity() {
  private lateinit var root: FrameLayout
  private var web: WebView? = null
  private var link: Pairing.Link? = null
  private var loaded = false        // the page arrived at least once since this view was made
  private var failed = false
  private var cover: View? = null   // the pairing screen or the one line with Retry
  private var openWhenLoaded: String? = null
  @Volatile private var pendingShare: String? = null
  private var startVoice = false
  private var startHome = false
  private lateinit var panel: Panel
  private val main = Handler(Looper.getMainLooper())

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // A debug build's pages can be inspected (chrome://inspect); a release build's cannot.
    if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    root = FrameLayout(this)
    root.setBackgroundColor(getColor(R.color.ground))
    setContentView(root)
    // The bars show the page itself: its view runs under both, so what is behind them is the page's own grey, drawn
    // the way the rest of it is (a native view of the same colour behind the navigation bar read a shade off on his
    // Pixel, 4 Dec). Transparent bars, no contrast scrim (three-button navigation would get one), dark icons.
    if (Build.VERSION.SDK_INT >= 29) { window.isNavigationBarContrastEnforced = false; window.isStatusBarContrastEnforced = false }
    @Suppress("DEPRECATION") run { window.statusBarColor = Color.TRANSPARENT; window.navigationBarColor = Color.TRANSPARENT }
    WindowCompat.getInsetsController(window, root).apply { isAppearanceLightStatusBars = true; isAppearanceLightNavigationBars = true }
    // The page keeps its words clear of the bars itself (`edges`, the bars' sizes it pads by), and the keyboard takes
    // its height from the foot of the view. The WebViews themselves are told of no inset at all (see `noInsets`): one
    // that reads the keyboard's inset shrinks only its visual viewport, and how far each WebView version honours that
    // differs (the emulator's ignored it; his Pixel's left the input bar under the keys, 4 Dec). Resizing the view is
    // the same on every WebView.
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      keys = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      fit()
      insets
    }
    panel = Panel(this, root) { web }

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      // The page's history first (a thread, the floating panel); leave only when there is none.
      override fun handleOnBackPressed() {
        val w = web
        if (GateState.isMorningLocked(this@MainActivity)) { moveTaskToBack(true); return }
        val hp = OsState.homePath(this@MainActivity)
        if (OsState.isDefaultHome(this@MainActivity) && hp.isNotEmpty() && w?.url?.startsWith((link?.origin ?: "") + hp) == true) return
        if (w != null && cover == null && w.canGoBack()) w.goBack() else moveTaskToBack(true)
      }
    })

    Pairing.fromIntent(intent)?.let { Pairing.save(this, it) }
    captureIntent(intent)
    openWhenLoaded = intent?.getStringExtra(Watch.THREAD)
    link = Pairing.load(this)
    if (link == null) askPairing() else start()
  }

  private fun captureIntent(i: Intent?) {
    if (i == null) return
    startHome = i.hasCategory(Intent.CATEGORY_HOME)
    startVoice = i.action == Intent.ACTION_ASSIST || i.getBooleanExtra(OsState.EXTRA_VOICE, false)
    if (i.action == Intent.ACTION_SEND) {
      val mime = i.type ?: ""
      val obj = JSONObject().put("time", System.currentTimeMillis()).put("mime", mime)
      i.getStringExtra(Intent.EXTRA_SUBJECT)?.let { obj.put("title", it) }
      i.getStringExtra(Intent.EXTRA_TEXT)?.let { obj.put("text", it) }
      @Suppress("DEPRECATION")
      val uri = i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      if (uri != null && mime.startsWith("image/")) {
        runCatching {
          contentResolver.openInputStream(uri)?.use { stream ->
            val bytes = stream.readBytes()
            if (bytes.size <= 10 * 1024 * 1024) {
              obj.put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
              obj.put("name", "shared.${mime.substringAfter('/', "jpg").substringBefore(';')}")
            }
          }
        }
      }
      pendingShare = obj.toString()
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    Pairing.fromIntent(intent)?.let { Pairing.save(this, it); link = it; restart(); return }
    captureIntent(intent)
    if (intent.getBooleanExtra(GateState.EXTRA_GATE, false) || GateState.isMorningLocked(this)) { openGate(); return }
    val l = link
    if (pendingShare != null && l != null) {
      val hp = OsState.homePath(this)
      if (hp.isNotEmpty()) { openPath("$hp?share=1"); web?.evaluateJavascript("window.blankShared&&blankShared()", null); return }
    }
    if (startVoice && l != null) {
      val hp = OsState.homePath(this)
      if (hp.isNotEmpty()) { openPath("$hp?voice=1"); web?.evaluateJavascript("window.blankVoice&&blankVoice()", null); return }
    }
    intent.getStringExtra(Watch.THREAD)?.let { openThread(it); return }
    if (startHome && l != null) {
      val hp = OsState.homePath(this)
      if (hp.isNotEmpty()) { openPath(hp); return }
    }
    if (GateState.isFocusLocked(this)) openGate()
  }

  private fun start() {
    Watch.start(this)
    askNotifications()
    makeWeb()
    load()
  }

  private fun restart() {
    web?.let { root.removeView(it); it.destroy() }
    web = null
    panel.destroy()
    cover?.let { root.removeView(it) }; cover = null
    stopService(Intent(this, Watch::class.java))
    start()
  }

  private fun load() {
    val l = link ?: return
    loaded = false; failed = false
    val gp = GateState.activeGatePath(this)
    val hp = OsState.homePath(this)
    val target = when {
      GateState.isMorningLocked(this) && gp.isNotEmpty() -> l.origin + gp
      pendingShare != null && hp.isNotEmpty() -> l.origin + hp + "?share=1"
      startVoice && hp.isNotEmpty() -> l.origin + hp + "?voice=1"
      GateState.isFocusLocked(this) && gp.isNotEmpty() -> l.origin + gp
      (startHome || (openWhenLoaded == null && hp.isNotEmpty())) && hp.isNotEmpty() -> l.origin + hp
      else -> l.page
    }
    startVoice = false; startHome = false
    web?.loadUrl(target + "#" + l.secret)
  }

  private fun openPath(pathWithQuery: String) {
    val l = link ?: return
    panel.act("close")
    val w = web ?: return
    val base = pathWithQuery.substringBefore('?')
    if (w.url?.startsWith(l.origin + base) == true && !pathWithQuery.contains('?')) return
    loaded = false; failed = false
    w.loadUrl(l.origin + pathWithQuery + "#" + l.secret)
  }

  private fun onGateUrl(url: String?): Boolean {
    val l = link ?: return false
    val path = GateState.activeGatePath(this)
    if (path.isEmpty()) return true
    val u = url ?: return false
    return u.startsWith(l.origin + path)
  }

  private fun openGate() {
    val l = link ?: return
    panel.act("close")
    if (cover != null && failed) { load(); return }
    val w = web ?: return
    val gp = GateState.activeGatePath(this)
    if (gp.isNotEmpty() && !onGateUrl(w.url)) {
      loaded = false; failed = false
      w.loadUrl(l.origin + gp + "#" + l.secret)
    }
  }

  // ---- the page ----

  @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
  private fun makeWeb() {
    val w = WebView(this)
    w.settings.javaScriptEnabled = true
    w.settings.domStorageEnabled = true
    w.settings.mediaPlaybackRequiresUserGesture = false
    w.setBackgroundColor(getColor(R.color.ground))
    // The seam: window.blankShell before the page's script runs.
    w.addJavascriptInterface(Shell(), "blankAndroid")
    val seam = "window.blankShell={kind:'android',version:'${packageManager.getPackageInfo(packageName, 0).versionName}'," +
      "view:function(o){blankAndroid.view(typeof o==='string'?o:JSON.stringify(o))}," +
      "viewDo:function(a){blankAndroid.viewDo(String(a))}," +
      "viewEval:function(i,j){blankAndroid.viewEval(String(i),String(j))}," +
      "viewShot:function(i,a){blankAndroid.viewShot(String(i),String(a))}," +
      "viewType:function(t){blankAndroid.viewType(String(t))},viewKey:function(k){blankAndroid.viewKey(String(k))}," +
      "edges:function(){return JSON.parse(blankAndroid.edges())}," +
      "gateStatus:function(){return JSON.parse(blankAndroid.gateStatus())}," +
      "gateConfig:function(o){blankAndroid.gateConfig(typeof o==='string'?o:JSON.stringify(o))}," +
      "gateUnlock:function(d){blankAndroid.gateUnlock(d?String(d):'')}," +
      "gateLockNow:function(){blankAndroid.gateLockNow()}," +
      "gateApps:function(){return JSON.parse(blankAndroid.gateApps())}," +
      "gateAsk:function(w){blankAndroid.gateAsk(String(w))}," +
      "focusStart:function(m,p){blankAndroid.focusStart(Number(m)||25,p?String(p):'')}," +
      "focusStop:function(){blankAndroid.focusStop()}," +
      "osStatus:function(){return JSON.parse(blankAndroid.osStatus())}," +
      "osSetHome:function(p){blankAndroid.osSetHome(p?String(p):'')}," +
      "osQuietNotifs:function(on){blankAndroid.osQuietNotifs(Boolean(on))}," +
      "osAsk:function(w){blankAndroid.osAsk(String(w))}," +
      "deviceInfo:function(){return JSON.parse(blankAndroid.deviceInfo())}," +
      "launchApp:function(p){return blankAndroid.launchApp(String(p))}," +
      "appIcon:function(p){return blankAndroid.appIcon(String(p))}," +
      "notifs:function(){return JSON.parse(blankAndroid.notifs())}," +
      "notifDismiss:function(k){blankAndroid.notifDismiss(String(k))}," +
      "notifOpen:function(k){return blankAndroid.notifOpen(String(k))}," +
      "notifReply:function(k,t){return blankAndroid.notifReply(String(k),String(t))}," +
      "notifClearHeld:function(){blankAndroid.notifClearHeld()}," +
      "takeShare:function(){var s=blankAndroid.takeShare();return s?JSON.parse(s):null}};"
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
      WebViewCompat.addDocumentStartJavaScript(w, seam, setOf(link!!.origin))
    w.webViewClient = object : WebViewClient() {
      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        // Old WebViews without document-start scripts: as early as this allows.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) view.evaluateJavascript(seam, null)
      }
      override fun onPageFinished(view: WebView, url: String) {
        if (failed || url == "about:blank") return
        loaded = true
        view.evaluateJavascript("window.blankEdges&&blankEdges($edgesNow)", null)
        hideCover()
        openWhenLoaded?.let { openWhenLoaded = null; openThread(it) }
      }
      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (!request.isForMainFrame) return
        // Never a browser error page: one quiet line with Retry.
        failed = true; loaded = false
        view.stopLoading()
        view.loadUrl("about:blank")
        unreachable()
      }
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (url.toString().startsWith(link!!.origin)) return false
        // Never leave to another app while locked.
        if (GateState.isLockedNow(this@MainActivity)) return true
        // Links that leave go to the phone's browser.
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
        return true
      }
      // A renderer that dies (memory taken while away, a crash) would take the app
      // with it: the page is made again instead.
      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        root.removeView(view); view.destroy()
        if (web === view) { web = null; panel.destroy(); makeWeb(); load() }
        return true
      }
    }
    w.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) = runOnUiThread { mediaAsked(request) }
      override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams) = chooseFiles(cb, params)
    }
    w.setDownloadListener { url, agent, disposition, mime, _ -> download(url, agent, disposition, mime) }
    noInsets(w)
    root.addView(w, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    web = w
    ViewCompat.requestApplyInsets(root)
  }

  private var bars = Insets.NONE
  private var keys = 0   // the keyboard's height from the screen's foot, the navigation bar under it included

  /** What the page keeps clear, in whole CSS pixels: the bars, except the navigation bar while the keyboard covers it.
   *  Rounded up, and the far edges one more: the page's height in CSS pixels is rounded up from the view's (915 for
   *  2400 px at 2.625), so its foot lies up to a pixel below the screen's; a little more ground is never seen, a page
   *  that reaches into a bar is. */
  private fun edges(): String {
    val d = resources.displayMetrics.density
    fun near(px: Int) = ceil(px / d).toInt()
    fun far(px: Int) = if (px > 0) ceil(px / d).toInt() + 1 else 0
    return JSONObject().put("top", near(bars.top)).put("left", near(bars.left)).put("right", far(bars.right))
      .put("bottom", if (keys > 0) 0 else far(bars.bottom)).toString()
  }

  /** The page's view: the whole window under the bars, its foot lifted by an open keyboard (the floating panel follows
   *  the page's rectangle); the page is told the bars' sizes to pad by. */
  private fun fit() {
    edgesNow = edges()
    val w = web ?: return
    val lp = w.layoutParams as FrameLayout.LayoutParams
    if (lp.bottomMargin != keys || lp.topMargin != 0 || lp.leftMargin != 0 || lp.rightMargin != 0)
      w.layoutParams = lp.apply { setMargins(0, 0, 0, keys) }
    w.evaluateJavascript("window.blankEdges&&blankEdges($edgesNow)", null)
  }

  /** A WebView already placed clear of the bars and the keys: it is told of no inset, so none shrinks it twice. */
  fun noInsets(v: View) = ViewCompat.setOnApplyWindowInsetsListener(v) { _, _ -> WindowInsetsCompat.CONSUMED }

  /** What the page calls: `blankShell.view(json)` and `blankShell.viewDo(what)`. */
  inner class Shell {
    @JavascriptInterface fun view(json: String) = runOnUiThread { panel.place(json) }
    @JavascriptInterface fun viewDo(what: String) = runOnUiThread { panel.act(what) }
    @JavascriptInterface fun viewEval(id: String, js: String) = runOnUiThread { panel.eval(id, js) }
    @JavascriptInterface fun viewShot(id: String, at: String) = runOnUiThread { panel.shot(id, at) }
    @JavascriptInterface fun viewType(text: String) = runOnUiThread { panel.type(text) }
    @JavascriptInterface fun viewKey(key: String) = runOnUiThread { panel.key(key) }
    @JavascriptInterface fun edges(): String = edgesNow
    @JavascriptInterface fun gateStatus(): String = GateState.statusJson(this@MainActivity)
    @JavascriptInterface fun gateConfig(json: String) { GateState.applyConfig(this@MainActivity, json) }
    @JavascriptInterface fun gateUnlock(day: String) { GateState.unlockToday(this@MainActivity, day.takeIf { it.isNotEmpty() }) }
    @JavascriptInterface fun gateLockNow() = runOnUiThread { GateState.lockNow(this@MainActivity); openGate() }
    @JavascriptInterface fun gateApps(): String = GateState.installedAppsJson(this@MainActivity)
    @JavascriptInterface fun gateAsk(which: String) = runOnUiThread { GateState.openSetting(this@MainActivity, which) }
    @JavascriptInterface fun focusStart(minutes: Int, path: String) { GateState.startFocus(this@MainActivity, minutes, path) }
    @JavascriptInterface fun focusStop() { GateState.stopFocus(this@MainActivity) }
    @JavascriptInterface fun osStatus(): String = OsState.statusJson(this@MainActivity)
    @JavascriptInterface fun osSetHome(path: String) { OsState.setHomePath(this@MainActivity, path) }
    @JavascriptInterface fun osQuietNotifs(on: Boolean) { OsState.setQuietNotifs(this@MainActivity, on) }
    @JavascriptInterface fun osAsk(which: String) = runOnUiThread { OsState.openSetting(this@MainActivity, which) }
    @JavascriptInterface fun deviceInfo(): String = OsState.deviceInfoJson(this@MainActivity)
    @JavascriptInterface fun launchApp(pkg: String): Boolean = OsState.launchApp(this@MainActivity, pkg)
    @JavascriptInterface fun appIcon(pkg: String): String = OsState.appIconBase64(this@MainActivity, pkg)
    @JavascriptInterface fun notifs(): String = Notify.listJson(this@MainActivity)
    @JavascriptInterface fun notifDismiss(key: String) { Notify.dismiss(key) }
    @JavascriptInterface fun notifOpen(key: String): Boolean = Notify.open(this@MainActivity, key)
    @JavascriptInterface fun notifReply(key: String, text: String): Boolean = Notify.reply(this@MainActivity, key, text)
    @JavascriptInterface fun notifClearHeld() { Notify.clearHeld() }
    @JavascriptInterface fun takeShare(): String { val s = pendingShare ?: ""; pendingShare = null; return s }
  }
  // Read by the page's first script on the WebView's own thread: kept as text whenever the insets change.
  @Volatile private var edgesNow = "{}"

  fun openThread(id: String) {
    val w = web
    if (w == null || !loaded) { openWhenLoaded = id; return }
    // The page defines blankOpen; give it a few seconds to finish starting.
    w.evaluateJavascript("(function t(n){if(typeof blankOpen==='function')blankOpen(${JSONObject.quote(id)});" +
      "else if(n<50)setTimeout(function(){t(n+1)},200)})(0)", null)
  }

  // ---- back in front: tell the page, reload one that does not answer ----

  private var asked = 0
  override fun onStart() {
    super.onStart()
    Watch.front = true
    Watch.clear(this)
    link?.let { Update.check(this, it) }
    Notify.onChange = { runOnUiThread { web?.evaluateJavascript("window.blankNotifsChanged&&blankNotifsChanged()", null) } }
    if (GateState.isMorningLocked(this)) openGate()
    val w = web ?: return
    if (!loaded) { if (cover != null && link != null && failed) load(); return }
    w.evaluateJavascript("window.blankGateRefresh&&blankGateRefresh()", null)
    w.evaluateJavascript("window.blankNotifsChanged&&blankNotifsChanged()", null)
    // The page reconnects by itself on visibilitychange; this only catches a dead one.
    val mine = ++asked
    var answered = false
    main.postDelayed({ if (!answered && mine == asked && web === w) { w.reload() } }, 4000)
    w.evaluateJavascript("document.readyState") { answered = true }
  }

  override fun onStop() {
    Watch.front = false
    Notify.onChange = null
    stopOfflineTimer()
    asked++
    CookieManager.getInstance().flush()
    panel.pause()
    super.onStop()
  }

  override fun onDestroy() {
    web?.destroy()
    panel.destroy()
    super.onDestroy()
  }

  // ---- the mic: Android asked the first time the page asks ----

  private var mediaRequest: PermissionRequest? = null
  private val askMedia = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
    val r = mediaRequest ?: return@registerForActivityResult
    mediaRequest = null
    val allow = mutableListOf<String>()
    if (r.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
      allow += PermissionRequest.RESOURCE_AUDIO_CAPTURE
    if (r.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
      allow += PermissionRequest.RESOURCE_VIDEO_CAPTURE
    if (allow.isNotEmpty()) r.grant(allow.toTypedArray()) else r.deny()
  }

  internal fun mediaAsked(request: PermissionRequest) {
    val need = mutableListOf<String>()
    val want = mutableListOf<String>()
    if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
      want += PermissionRequest.RESOURCE_AUDIO_CAPTURE
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
        need += Manifest.permission.RECORD_AUDIO
    }
    if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
      want += PermissionRequest.RESOURCE_VIDEO_CAPTURE
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
        need += Manifest.permission.CAMERA
    }
    if (want.isEmpty()) { request.deny(); return }
    if (need.isEmpty()) { request.grant(want.toTypedArray()); return }
    mediaRequest?.deny()
    mediaRequest = request
    askMedia.launch(need.toTypedArray())
  }

  private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}
  private fun askNotifications() {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
      askNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
  }

  // ---- uploads: Android's chooser, with the camera (photo and film) offered ----

  private var fileCallback: ValueCallback<Array<Uri>>? = null
  private var shots: List<Pair<File, Uri>> = emptyList()
  private val pick = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val data = result.data
    val handed = LinkedHashSet<Uri>()
    if (result.resultCode == RESULT_OK) {
      data?.clipData?.let { c -> for (i in 0 until c.itemCount) c.getItemAt(i).uri?.let(handed::add) }
      data?.data?.let(handed::add)
    }
    // A camera answers with an empty result: it wrote to the file it was given.
    // So a photo or film is known by its file having bytes, not by the answer.
    val taken = if (result.resultCode == RESULT_OK && handed.isEmpty()) shots.filter { it.first.length() > 0 }.map { it.second } else emptyList()
    val out = (handed + taken).toTypedArray()
    fileCallback?.onReceiveValue(out.takeIf { it.isNotEmpty() })
    fileCallback = null
  }

  fun chooseFiles(cb: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
    fileCallback?.onReceiveValue(null)
    fileCallback = cb
    val dir = File(cacheDir, "camera").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
    val stamp = System.currentTimeMillis()
    val photo = File(dir, "photo-$stamp.jpg")
    val film = File(dir, "film-$stamp.mp4")
    shots = listOf(photo, film).map { it to FileProvider.getUriForFile(this, "$packageName.files", it) }
    val cameras = listOf(MediaStore.ACTION_IMAGE_CAPTURE to shots[0].second, MediaStore.ACTION_VIDEO_CAPTURE to shots[1].second)
      .map { (action, uri) ->
        Intent(action).putExtra(MediaStore.EXTRA_OUTPUT, uri)
          .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      .filter { it.resolveActivity(packageManager) != null }
      .onEach { i ->
        for (m in packageManager.queryIntentActivities(i, PackageManager.MATCH_DEFAULT_ONLY))
          grantUriPermission(m.activityInfo.packageName, i.getParcelableExtra(MediaStore.EXTRA_OUTPUT),
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    val files = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
    if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) files.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
    params.acceptTypes.filter { it.contains('/') }.takeIf { it.isNotEmpty() }?.let { files.putExtra(Intent.EXTRA_MIME_TYPES, it.toTypedArray()) }
    val chooser = Intent.createChooser(files, getString(R.string.choose)).putExtra(Intent.EXTRA_INITIAL_INTENTS, cameras.toTypedArray())
    return try { pick.launch(chooser); true } catch (_: Exception) { fileCallback = null; false }
  }

  // ---- downloads: to the phone's Downloads, with the system's own notification ----

  fun download(url: String, agent: String?, disposition: String?, mime: String?) {
    if (!url.startsWith("http")) return
    val name = URLUtil.guessFileName(url, disposition, mime)
    val r = DownloadManager.Request(Uri.parse(url))
      .setTitle(name)
      .setMimeType(mime)
      .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
    CookieManager.getInstance().getCookie(url)?.let { r.addRequestHeader("Cookie", it) }
    agent?.let { r.addRequestHeader("User-Agent", it) }
    // The secret only ever goes to the server it belongs to.
    link?.takeIf { url.startsWith(it.origin + "/") }?.let { r.addRequestHeader("Authorization", "Bearer ${it.secret}") }
    if (Build.VERSION.SDK_INT >= 29) r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
    else r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name)
    runCatching { getSystemService(DownloadManager::class.java).enqueue(r) }
  }

  // ---- the two native screens: pairing, and the one line when the server is away ----

  private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

  private fun screen(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    gravity = Gravity.CENTER
    setPadding(dp(32f), dp(32f), dp(32f), dp(32f))
    setBackgroundColor(getColor(R.color.ground))
    isClickable = true
  }

  private fun button(text: Int) = Button(this).apply {
    setText(text)
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    setTextColor(getColor(R.color.accent_ink))
    background = GradientDrawable().apply { setColor(getColor(R.color.accent)); cornerRadius = dp(12f).toFloat() }
    stateListAnimator = null
  }

  private fun showCover(v: View) {
    cover?.let { root.removeView(it) }
    cover = v
    root.addView(v, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  private fun hideCover() { cover?.let { root.removeView(it) }; cover = null; pairField = null; pairNote = null }

  // The pairing screen's field and note, while it is up: a pairing link found in the clipboard is put there.
  private var pairField: EditText? = null
  private var pairNote: TextView? = null

  /** The page he got the app from copies the pairing link as he downloads; coming to the front with one in the
   *  clipboard fills the field, so pairing is one tap and nothing is pasted. He still presses Pair himself: a link
   *  some other page copied must not pair the app silently. (The clipboard is only readable while in front.) */
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    val field = pairField ?: return
    if (!hasFocus || link != null || field.text.isNotEmpty()) return
    val clip = (getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager).primaryClip ?: return
    val found = clip.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()?.trim() ?: return
    if (Pairing.parse(found) == null) return
    field.setText(found)
    pairNote?.let { it.text = getString(R.string.pair_found, android.net.Uri.parse(found).host ?: ""); it.visibility = View.VISIBLE }
  }

  private fun askPairing() {
    val s = screen()
    val note = TextView(this).apply {
      setTextColor(getColor(R.color.muted)); setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      visibility = View.GONE; setPadding(0, 0, 0, dp(12f))
    }
    val field = EditText(this).apply {
      hint = getString(R.string.pair_field)
      setTextColor(getColor(R.color.ink)); setHintTextColor(getColor(R.color.muted))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
      imeOptions = EditorInfo.IME_ACTION_GO
      isSingleLine = true
      background = GradientDrawable().apply { setStroke(dp(1f), getColor(R.color.muted)); cornerRadius = dp(12f).toFloat() }
      setPadding(dp(16f), dp(14f), dp(16f), dp(14f))
    }
    val go = button(R.string.pair_button)
    val submit = {
      val l = Pairing.parse(field.text.toString())
      if (l == null) { note.setText(R.string.pair_bad); note.visibility = View.VISIBLE }
      else { Pairing.save(this, l); link = l; hideCover(); start() }
    }
    go.setOnClickListener { submit() }
    field.setOnEditorActionListener { _, a, _ -> if (a == EditorInfo.IME_ACTION_GO) { submit(); true } else false }
    s.addView(note, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    s.addView(field, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12f) })
    s.addView(go, LinearLayout.LayoutParams(MATCH_PARENT, dp(52f)))
    s.addView(TextView(this).apply {
      setText(R.string.pair_hint); setTextColor(getColor(R.color.muted)); setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setPadding(0, dp(16f), 0, 0)
    }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    pairField = field; pairNote = note
    showCover(s)
  }

  private var offlineTick: Runnable? = null

  private fun stopOfflineTimer() {
    offlineTick?.let { main.removeCallbacks(it) }
    offlineTick = null
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun unreachable() {
    stopOfflineTimer()
    val locked = GateState.isLockedNow(this)
    val s = screen()
    val msg = TextView(this).apply {
      setText(if (locked) R.string.gate_offline_title else R.string.unreachable)
      setTextColor(getColor(R.color.ink))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f); gravity = Gravity.CENTER; setPadding(0, 0, 0, dp(20f))
    }
    s.addView(msg)
    s.addView(button(R.string.retry).apply { setOnClickListener { load() } },
      LinearLayout.LayoutParams(dp(220f), dp(48f)).apply { bottomMargin = dp(12f) })
    if (locked) {
      packageManager.getLaunchIntentForPackage("com.tailscale.ipn")?.let { ts ->
        s.addView(button(R.string.gate_offline_tailscale).apply {
          background = GradientDrawable().apply { setStroke(dp(1f), getColor(R.color.muted)); cornerRadius = dp(12f).toFloat() }
          setTextColor(getColor(R.color.ink))
          setOnClickListener { runCatching { startActivity(ts.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
        }, LinearLayout.LayoutParams(dp(220f), dp(48f)).apply { bottomMargin = dp(12f) })
      }
      val mins = GateState.offlineMinutes(this)
      val hint = TextView(this).apply {
        setText(R.string.gate_offline_hint); setTextColor(getColor(R.color.muted))
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f); gravity = Gravity.CENTER; setPadding(0, dp(12f), 0, dp(10f))
      }
      val clock = TextView(this).apply {
        setTextColor(getColor(R.color.ink)); setTextSize(TypedValue.COMPLEX_UNIT_SP, 32f)
        gravity = Gravity.CENTER; visibility = View.GONE; setPadding(0, dp(8f), 0, dp(12f))
      }
      val waitBtn = button(R.string.retry).apply {
        text = getString(R.string.gate_offline_wait, mins)
        background = GradientDrawable().apply { setStroke(dp(1f), getColor(R.color.muted)); cornerRadius = dp(12f).toFloat() }
        setTextColor(getColor(R.color.ink))
      }
      waitBtn.setOnClickListener {
        if (offlineTick != null) return@setOnClickListener
        waitBtn.isEnabled = false; waitBtn.alpha = 0.5f; clock.visibility = View.VISIBLE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        var left = mins * 60
        lateinit var step: Runnable
        step = Runnable {
          if (left <= 0) {
            stopOfflineTimer()
            GateState.unlockToday(this@MainActivity)
            msg.setText(R.string.gate_offline_done)
            clock.visibility = View.GONE; hint.visibility = View.GONE; waitBtn.visibility = View.GONE
            return@Runnable
          }
          clock.text = String.format("%d:%02d", left / 60, left % 60)
          left--
          main.postDelayed(step, 1000)
        }
        offlineTick = step
        step.run()
      }
      s.addView(hint)
      s.addView(clock)
      s.addView(waitBtn, LinearLayout.LayoutParams(dp(240f), dp(48f)))
    }
    showCover(s)
  }
}
