package computer.blank

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * A WebView cannot receive web push, so this small service keeps one WebSocket
 * to the server (the `threads` feed every window gets) and turns only what
 * needs him into notifications: an agent's `notify`, a new question, a new
 * blocker. Nothing while the app is in front; nothing twice; nothing older
 * than the moment of pairing.
 */
class Watch : Service() {
  companion object {
    const val THREAD = "thread"
    private const val SELF = 1
    @Volatile var front = false

    fun start(context: Context) {
      if (Pairing.load(context) == null) return
      runCatching { context.startForegroundService(Intent(context, Watch::class.java)) }
    }

    /** He is looking at the page: what it already shows him leaves the shade. */
    fun clear(context: Context) {
      val nm = context.getSystemService(NotificationManager::class.java)
      for (n in nm.activeNotifications) if (n.id != SELF) nm.cancel(n.tag, n.id)
    }
  }

  /** After a restart, or after the app is updated. */
  class Boot : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) start(context)
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val whoopSyncIntervalMs = 30 * 60 * 1000L
  private val whoopSyncTick = object : Runnable {
    override fun run() {
      if (stopped) return
      if (Whoop.hasPermission(this@Watch) && Whoop.bondedStrap(this@Watch) != null) {
        Whoop.syncAsync(this@Watch)
      }
      main.postDelayed(this, whoopSyncIntervalMs)
    }
  }
  // Pings find a connection that died quietly (a network change, a NAT that forgot it).
  private val http = OkHttpClient.Builder().pingInterval(45, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
  private var socket: WebSocket? = null
  private var open = false
  private var tries = 0
  private var stopped = false
  private val wasBusy = HashMap<String, Boolean>()
  private val reconnect = Runnable { connect() }
  private val net = object : ConnectivityManager.NetworkCallback() {
    // A network came back: try now rather than wait out the growing pause.
    override fun onAvailable(network: Network) { main.post { if (!open) { tries = 0; connect() } } }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    val nm = getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel("watch", getString(R.string.channel_watch), NotificationManager.IMPORTANCE_MIN).apply {
      setShowBadge(false); setSound(null, null); enableVibration(false)
    })
    nm.createNotificationChannel(NotificationChannel("waiting", getString(R.string.channel_waiting), NotificationManager.IMPORTANCE_HIGH))
    val quiet = NotificationCompat.Builder(this, "watch")
      .setSmallIcon(R.drawable.ic_note)
      .setContentText(getString(R.string.watching))
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setSilent(true).setOngoing(true).setShowWhen(false)
      .setContentIntent(opening(null))
      .build()
    ServiceCompat.startForeground(this, SELF, quiet, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(net)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (Pairing.load(this) == null) { stopSelf(); return START_NOT_STICKY }
    if (socket == null) connect()
    main.removeCallbacks(whoopSyncTick)
    main.postDelayed(whoopSyncTick, 60_000L)
    return START_STICKY
  }

  override fun onDestroy() {
    stopped = true
    main.removeCallbacksAndMessages(null)
    runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(net) }
    socket?.cancel()
    super.onDestroy()
  }

  private fun connect() {
    if (stopped) return
    main.removeCallbacks(reconnect)
    socket?.cancel()
    val link = Pairing.load(this) ?: run { stopSelf(); return }
    val url = link.origin.replaceFirst("http", "ws") + "/ws"
    socket = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
      override fun onOpen(ws: WebSocket, response: Response) {
        ws.send(JSONObject().put("op", "hello").put("secret", link.secret).toString())
      }
      override fun onMessage(ws: WebSocket, text: String) {
        val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
        main.post {
          if (socket !== ws) return@post
          when (msg.optString("op")) {
            "hello" -> { open = true; tries = 0; ws.send("""{"op":"threads"}""") }
            "threads" -> threads(msg.optJSONArray("threads") ?: JSONArray(), msg.optJSONArray("viewing"))
            "notify" -> directNotify(msg)
          }
        }
      }
      override fun onClosing(ws: WebSocket, code: Int, reason: String) { ws.close(1000, null) }
      override fun onClosed(ws: WebSocket, code: Int, reason: String) = main.post { lost(ws, code) }.let {}
      override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) = main.post { lost(ws, 0) }.let {}
    })
  }

  private fun lost(ws: WebSocket, code: Int) {
    if (socket !== ws) return
    socket = null; open = false
    // The server refused the secret: this phone is no longer paired with it.
    if (code == 4001) { stopSelf(); return }
    // A growing wait: 2 s, 4 s, … up to 5 minutes.
    val wait = minOf(300_000L, 2_000L shl minOf(tries++, 8))
    main.postDelayed(reconnect, wait)
  }

  /** Each thread's newest seq already announced, kept so a restart announces nothing twice. */
  private fun threads(list: JSONArray, viewingArr: JSONArray? = null) {
    val prefs = getSharedPreferences("announced", Context.MODE_PRIVATE)
    val first = !prefs.getBoolean("baseline", false)
    val seeded = wasBusy.isNotEmpty()
    val viewed = HashSet<String>()
    if (viewingArr != null) {
      for (i in 0 until viewingArr.length()) {
        val tid = viewingArr.optString(i)
        if (tid.isNotEmpty()) viewed.add(tid)
      }
    }
    val edit = prefs.edit()
    for (i in 0 until list.length()) {
      val t = list.optJSONObject(i) ?: continue
      val id = t.optString("id")
      if (id.isEmpty()) continue
      val prevBusy = wasBusy[id] == true
      val nowBusy = t.optBoolean("busy", false)
      wasBusy[id] = nowBusy
      val last = prefs.getLong(id, 0L)
      var newest = last
      var say: Pair<String, String>? = null
      val name = t.optString("title").takeIf { it.isNotEmpty() && !t.isNull("title") } ?: getString(R.string.thread)
      t.optJSONArray("asked")?.let { a ->
        for (j in 0 until a.length()) {
          val q = a.optJSONObject(j) ?: continue
          val seq = q.optLong("seq")
          if (seq > last) { if (seq > newest) newest = seq; say = name to getString(R.string.question, q.optString("question")) }
        }
      }
      t.optJSONObject("blocked")?.let { b ->
        val seq = b.optLong("seq")
        if (seq > last) {
          if (seq > newest) newest = seq
          say = name to getString(if (b.optString("kind") == "signin") R.string.blocked_signin else R.string.blocked_limit)
        }
      }
      // An agent's notify is said in its own words, before a question or a blocker.
      t.optJSONObject("notified")?.let { n ->
        val seq = n.optLong("seq")
        if (seq > last) {
          if (seq > newest) newest = seq
          say = n.optString("title").ifEmpty { name } to n.optString("body")
        }
      }
      // A top-level thread finished its turn while Noah isn't viewing it.
      if (say == null && seeded && prevBusy && !nowBusy) {
        val isChild = t.optString("parent").isNotEmpty() && !t.isNull("parent")
        val archived = t.optBoolean("archived", false)
        val interrupted = t.optBoolean("interrupted", false)
        if (!isChild && !archived && !interrupted && !viewed.contains(id)) {
          val lastObj = t.optJSONObject("last")
          val preview = lastObj?.optString("text")?.trim()?.take(140)?.takeIf { it.isNotEmpty() } ?: "Finished"
          say = name to preview
        }
      }
      if (newest > last) edit.putLong(id, newest)
      val words = say
      if (!first && !front && !viewed.contains(id) && words != null) announce(id, words.first, words.second)
    }
    edit.putBoolean("baseline", true).apply()
  }

  /** Direct notification outside any thread (e.g. an app alert that opens Leads on tap). */
  private fun directNotify(msg: JSONObject) {
    val id = msg.optLong("id", 0L)
    val title = msg.optString("title")
    val body = msg.optString("body")
    if (title.isEmpty() && body.isEmpty()) return
    val prefs = getSharedPreferences("announced", Context.MODE_PRIVATE)
    val first = !prefs.getBoolean("baseline", false)
    val last = prefs.getLong("direct_notify", 0L)
    if (id > 0L && id <= last) return
    if (id > last) prefs.edit().putLong("direct_notify", id).apply()
    val app = msg.optString("app")
    val tag = msg.optString("tag").ifEmpty { if (app.isNotEmpty()) "app:$app" else "notify" }
    val target = app.takeIf { it.isNotEmpty() }?.let { "app:$it" }
    if (!first && !front) announce(tag, title.ifEmpty { app }, body, target)
  }

  private fun announce(tag: String, title: String, body: String, target: String? = tag) {
    val n = NotificationCompat.Builder(this, "waiting")
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setContentIntent(opening(target))
      .build()
    runCatching { getSystemService(NotificationManager::class.java).notify(tag, 2, n) }
    // Gently buzz a paired WHOOP 5.0 strap so notifications & leads are felt on the wrist.
    Whoop.buzzAsync(this, count = 1, fromNotify = true)
  }

  private fun opening(thread: String?): PendingIntent {
    val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (thread != null) i.putExtra(THREAD, thread)
    return PendingIntent.getActivity(this, thread?.hashCode() ?: 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }
}
