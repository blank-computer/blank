package computer.blank

import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.util.Base64
import android.util.LruCache
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Generic Android OS bridge for blank plugins: default launcher status, native app launching &
 * icons, device telemetry, and system settings shortcuts.
 */
object OsState {
  const val EXTRA_VOICE = "voice"
  private const val PREFS = "os"
  private val iconCache = LruCache<String, String>(96)

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun homePath(ctx: Context): String = prefs(ctx).getString("homePath", "")?.takeIf { it.startsWith("/") } ?: ""
  fun setHomePath(ctx: Context, path: String) {
    val clean = if (path.startsWith("/")) path else ""
    prefs(ctx).edit().putString("homePath", clean).apply()
  }

  fun quietNotifs(ctx: Context): Boolean = prefs(ctx).getBoolean("quietNotifs", true)
  fun setQuietNotifs(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean("quietNotifs", on).apply()
  }

  fun isDefaultHome(ctx: Context): Boolean = runCatching {
    val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    ctx.packageManager.resolveActivity(i, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName == ctx.packageName
  }.getOrDefault(false)

  fun isNotificationAccessOn(ctx: Context): Boolean {
    if (Notify.connected) return true
    val enabled = runCatching {
      Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners")
    }.getOrNull() ?: return false
    val me = ComponentName(ctx, Notify::class.java)
    return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
  }

  fun statusJson(ctx: Context): String = JSONObject()
    .put("isDefaultHome", isDefaultHome(ctx))
    .put("notificationAccess", isNotificationAccessOn(ctx))
    .put("homePath", homePath(ctx))
    .put("quietNotifs", quietNotifs(ctx))
    .toString()

  fun deviceInfoJson(ctx: Context): String {
    val bat = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = bat?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = bat?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
    val pct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
    val status = bat?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

    val cm = ctx.getSystemService(ConnectivityManager::class.java)
    val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
    val net = when {
      caps == null -> "offline"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
      else -> "online"
    }
    val vpn = caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true

    val ringer = when (ctx.getSystemService(AudioManager::class.java)?.ringerMode) {
      AudioManager.RINGER_MODE_SILENT -> "silent"
      AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      else -> "ring"
    }
    val dnd = runCatching {
      val f = ctx.getSystemService(NotificationManager::class.java).currentInterruptionFilter
      f != NotificationManager.INTERRUPTION_FILTER_ALL && f != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
    }.getOrDefault(false)

    return JSONObject()
      .put("battery", pct)
      .put("charging", charging)
      .put("network", net)
      .put("vpn", vpn)
      .put("ringer", ringer)
      .put("dnd", dnd)
      .toString()
  }

  fun launchApp(ctx: Context, pkg: String): Boolean {
    if (pkg.isBlank()) return false
    if (GateState.isBlocked(ctx, pkg)) return false
    val i = ctx.packageManager.getLaunchIntentForPackage(pkg) ?: return false
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return runCatching { ctx.startActivity(i); true }.getOrDefault(false)
  }

  fun appIconBase64(ctx: Context, pkg: String): String {
    if (pkg.isBlank()) return ""
    iconCache.get(pkg)?.let { return it }
    val data = runCatching {
      val d = ctx.packageManager.getApplicationIcon(pkg)
      val size = 84
      val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      val c = Canvas(bmp)
      d.setBounds(0, 0, size, size)
      d.draw(c)
      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.PNG, 90, out)
      "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }.getOrDefault("")
    if (data.isNotEmpty()) iconCache.put(pkg, data)
    return data
  }

  fun openSetting(activity: Activity, which: String) {
    val intent = when (which) {
      "home" -> Intent(Settings.ACTION_HOME_SETTINGS)
      "notifications" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
      "assistant" -> Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)
      else -> return
    }
    runCatching { activity.startActivity(intent) }.onFailure {
      if (which == "assistant") runCatching { activity.startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) }
    }
  }
}

/**
 * Calm system-wide notification bridge: reads live notifications, supports native RemoteInput
 * inline replies without opening the source app, and silently holds distracting notifications
 * whenever an app gate / focus lock is active.
 */
class Notify : NotificationListenerService() {
  data class Entry(
    val key: String,
    val pkg: String,
    val appName: String,
    val title: String,
    val text: String,
    val subText: String,
    val time: Long,
    val ongoing: Boolean,
    val canReply: Boolean,
    val replyHint: String,
    val replyAction: Notification.Action?,
    val contentIntent: PendingIntent?,
  ) {
    fun toJson(): JSONObject = JSONObject()
      .put("key", key)
      .put("pkg", pkg)
      .put("appName", appName)
      .put("title", title)
      .put("text", text)
      .put("subText", subText)
      .put("time", time)
      .put("ongoing", ongoing)
      .put("canReply", canReply)
      .put("replyHint", replyHint)
  }

  companion object {
    @Volatile var instance: Notify? = null
    @Volatile var connected = false
    @Volatile var onChange: (() -> Unit)? = null
    private val held = CopyOnWriteArrayList<Entry>()
    private val appLabels = LruCache<String, String>(128)

    private val IGNORE_PKGS = setOf("android", "com.android.systemui", "com.google.android.gms")

    private fun labelOf(ctx: Context, pkg: String): String {
      appLabels.get(pkg)?.let { return it }
      val name = runCatching {
        val ai = ctx.packageManager.getApplicationInfo(pkg, 0)
        ctx.packageManager.getApplicationLabel(ai).toString().trim()
      }.getOrDefault(pkg).ifEmpty { pkg }
      appLabels.put(pkg, name)
      return name
    }

    private fun extract(ctx: Context, sbn: StatusBarNotification): Entry? {
      val pkg = sbn.packageName ?: return null
      if (pkg == ctx.packageName || pkg in IGNORE_PKGS) return null
      val n = sbn.notification ?: return null
      if ((n.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return null
      val ex = n.extras ?: Bundle.EMPTY
      val title = ex.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
        ?: ex.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim() ?: ""
      val big = ex.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
      val plain = ex.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
      val text = (big?.takeIf { it.isNotEmpty() } ?: plain ?: "").take(600)
      val sub = ex.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim() ?: ""
      if (title.isEmpty() && text.isEmpty()) return null
      val ongoing = (n.flags and (Notification.FLAG_ONGOING_EVENT or Notification.FLAG_FOREGROUND_SERVICE)) != 0
      val replyAct = n.actions?.firstOrNull { a -> a.remoteInputs?.isNotEmpty() == true && a.actionIntent != null }
      val hint = replyAct?.remoteInputs?.firstOrNull()?.label?.toString()?.trim() ?: "Reply"
      return Entry(
        key = sbn.key,
        pkg = pkg,
        appName = labelOf(ctx, pkg),
        title = title,
        text = text,
        subText = sub,
        time = sbn.postTime,
        ongoing = ongoing,
        canReply = replyAct != null,
        replyHint = hint,
        replyAction = replyAct,
        contentIntent = n.contentIntent,
      )
    }

    fun listJson(ctx: Context): String {
      val active = JSONArray()
      val svc = instance
      if (svc != null && connected) {
        val items = runCatching { svc.activeNotifications?.toList() ?: emptyList() }.getOrDefault(emptyList())
        items.mapNotNull { extract(ctx, it) }
          .filter { !it.ongoing || it.canReply }
          .sortedByDescending { it.time }
          .forEach { active.put(it.toJson()) }
      }
      val heldArr = JSONArray()
      held.sortedByDescending { it.time }.forEach { heldArr.put(it.toJson()) }
      return JSONObject()
        .put("connected", connected)
        .put("active", active)
        .put("held", heldArr)
        .toString()
    }

    fun dismiss(key: String) {
      held.removeAll { it.key == key }
      runCatching { instance?.cancelNotification(key) }
      onChange?.invoke()
    }

    fun clearHeld() {
      held.clear()
      onChange?.invoke()
    }

    fun open(ctx: Context, key: String): Boolean {
      val h = held.firstOrNull { it.key == key }
      val pi = h?.contentIntent ?: runCatching {
        instance?.activeNotifications?.firstOrNull { it.key == key }?.notification?.contentIntent
      }.getOrNull()
      if (pi != null) {
        return runCatching {
          if (Build.VERSION.SDK_INT >= 34) {
            val opts = android.app.ActivityOptions.makeBasic()
              .setPendingIntentBackgroundActivityStartMode(android.app.ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
            pi.send(ctx, 0, null, null, null, null, opts.toBundle())
          } else pi.send()
          held.removeAll { it.key == key }
          true
        }.getOrDefault(false)
      }
      val pkg = h?.pkg ?: instance?.activeNotifications?.firstOrNull { it.key == key }?.packageName ?: return false
      return OsState.launchApp(ctx, pkg)
    }

    fun reply(ctx: Context, key: String, message: String): Boolean {
      val text = message.trim()
      if (text.isEmpty()) return false
      val entry = held.firstOrNull { it.key == key } ?: runCatching {
        instance?.activeNotifications?.firstOrNull { it.key == key }?.let { extract(ctx, it) }
      }.getOrNull() ?: return false
      val act = entry.replyAction ?: return false
      val inputs = act.remoteInputs ?: return false
      val fillIn = Intent()
      val bundle = Bundle()
      for (ri in inputs) bundle.putCharSequence(ri.resultKey, text)
      RemoteInput.addResultsToIntent(inputs, fillIn, bundle)
      return runCatching {
        act.actionIntent.send(ctx, 0, fillIn)
        held.removeAll { it.key == key }
        onChange?.invoke()
        true
      }.getOrDefault(false)
    }
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    instance = this
    connected = true
    onChange?.invoke()
  }

  override fun onListenerDisconnected() {
    connected = false
    if (instance === this) instance = null
    super.onListenerDisconnected()
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val entry = extract(this, sbn) ?: return
    // While locked/focused with quiet notifications enabled, silently hold distracting notifications
    // in blank's calm inbox and remove them from Android's status bar.
    if (!entry.ongoing && OsState.quietNotifs(this) && GateState.isBlocked(this, entry.pkg)) {
      held.removeAll { it.key == entry.key }
      held.add(0, entry)
      while (held.size > 60) held.removeAt(held.lastIndex)
      runCatching { cancelNotification(sbn.key) }
    }
    onChange?.invoke()
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification?) {
    onChange?.invoke()
  }
}

/**
 * Pull-down Quick Settings tile: one tap from anywhere on the phone jumps into blank voice capture.
 */
class QuickTile : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.let { t ->
      t.state = if (GateState.isLockedNow(this)) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
      t.updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    val i = Intent(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(OsState.EXTRA_VOICE, true)
    if (Build.VERSION.SDK_INT >= 34) {
      val pi = PendingIntent.getActivity(this, 77, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      runCatching { startActivityAndCollapse(pi) }
    } else {
      @Suppress("DEPRECATION") runCatching { startActivityAndCollapse(i) }
    }
  }
}
