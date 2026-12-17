package computer.blank

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.telecom.TelecomManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.InputMethodManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale

/**
 * Local gate state and Android authority helpers. Everything lives in SharedPreferences so
 * locking holds across reboots and offline periods; the web page (or a plugin) owns the ritual
 * and simply calls unlock when done.
 */
object GateState {
  const val EXTRA_GATE = "gate"
  private const val PREFS = "gate"

  private val TAMPER = setOf(
    "com.android.settings",
    "com.google.android.packageinstaller",
    "com.android.packageinstaller",
    "com.android.vending",
  )

  private val PHONE_AND_CLOCK = setOf(
    "com.android.systemui",
    "com.google.android.dialer",
    "com.android.dialer",
    "com.android.server.telecom",
    "com.android.phone",
    "com.android.incallui",
    "com.android.emergency",
    "com.samsung.android.dialer",
    "com.samsung.android.incallui",
    "com.google.android.deskclock",
    "com.android.deskclock",
    "com.sec.android.app.clockpackage",
    "com.tailscale.ipn",
    "com.android.permissioncontroller",
    "com.google.android.permissioncontroller",
  )

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /**
   * The current ritual day (YYYY-MM-DD), rolling over at lockHour:lockMinute local time
   * instead of midnight so staying up past midnight never triggers tomorrow's morning lock.
   */
  fun ritualDay(ctx: Context, now: Calendar = Calendar.getInstance()): String {
    val p = prefs(ctx)
    val lh = p.getInt("lockHour", 4).coerceIn(0, 23)
    val lm = p.getInt("lockMinute", 0).coerceIn(0, 59)
    val c = (now.clone() as Calendar)
    val h = c.get(Calendar.HOUR_OF_DAY)
    val m = c.get(Calendar.MINUTE)
    if (h < lh || (h == lh && m < lm)) c.add(Calendar.DAY_OF_YEAR, -1)
    return String.format(
      Locale.US, "%04d-%02d-%02d",
      c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
    )
  }

  fun isEnabled(ctx: Context): Boolean = prefs(ctx).getBoolean("enabled", false)
  fun isStrict(ctx: Context): Boolean = prefs(ctx).getBoolean("strict", true)
  fun gatePath(ctx: Context): String = prefs(ctx).getString("path", "")?.takeIf { it.startsWith("/") } ?: ""
  fun focusPath(ctx: Context): String = prefs(ctx).getString("focusPath", "")?.takeIf { it.startsWith("/") } ?: ""
  fun focusUntil(ctx: Context): Long = prefs(ctx).getLong("focusUntil", 0L)
  fun offlineMinutes(ctx: Context): Int = prefs(ctx).getInt("offlineMinutes", 3).coerceIn(1, 30)
  fun unlockedDay(ctx: Context): String = prefs(ctx).getString("unlockedDay", "") ?: ""

  fun isMorningLocked(ctx: Context): Boolean = isEnabled(ctx) && unlockedDay(ctx) != ritualDay(ctx)
  fun isFocusLocked(ctx: Context): Boolean = System.currentTimeMillis() < focusUntil(ctx)
  fun isLockedNow(ctx: Context): Boolean = isMorningLocked(ctx) || isFocusLocked(ctx)

  fun activeGatePath(ctx: Context): String = when {
    isMorningLocked(ctx) -> gatePath(ctx)
    isFocusLocked(ctx) -> focusPath(ctx).ifEmpty { OsState.homePath(ctx) }
    else -> ""
  }

  fun startFocus(ctx: Context, minutes: Int, path: String = "") {
    val until = System.currentTimeMillis() + minutes.coerceIn(1, 480) * 60_000L
    val e = prefs(ctx).edit().putLong("focusUntil", until)
    if (path.startsWith("/")) e.putString("focusPath", path)
    e.apply()
  }

  fun stopFocus(ctx: Context) {
    prefs(ctx).edit().putLong("focusUntil", 0L).apply()
  }

  fun unlockToday(ctx: Context, day: String? = null) {
    val d = day?.takeIf { it.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) } ?: ritualDay(ctx)
    prefs(ctx).edit().putString("unlockedDay", d).apply()
  }

  fun lockNow(ctx: Context) {
    prefs(ctx).edit().putBoolean("enabled", true).putString("unlockedDay", "").apply()
  }

  fun noteBlocked(ctx: Context, pkg: String) {
    prefs(ctx).edit().putString("blockedLast", pkg).putLong("blockedAt", System.currentTimeMillis()).apply()
  }

  fun applyConfig(ctx: Context, json: String) {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return
    val p = prefs(ctx)
    val e = p.edit()
    if (o.has("enabled")) e.putBoolean("enabled", o.optBoolean("enabled"))
    if (o.has("mode")) {
      val m = o.optString("mode")
      if (m == "allowlist" || m == "blocklist") e.putString("mode", m)
    }
    if (o.has("packages")) {
      val arr = o.optJSONArray("packages")
      val set = LinkedHashSet<String>()
      if (arr != null) for (i in 0 until arr.length()) arr.optString(i).trim().takeIf { it.isNotEmpty() }?.let(set::add)
      e.putStringSet("packages", set)
    }
    if (o.has("lockHour")) e.putInt("lockHour", o.optInt("lockHour", 4).coerceIn(0, 23))
    if (o.has("lockMinute")) e.putInt("lockMinute", o.optInt("lockMinute", 0).coerceIn(0, 59))
    if (o.has("strict")) e.putBoolean("strict", o.optBoolean("strict", true))
    if (o.has("path")) {
      val path = o.optString("path", "")
      if (path.isEmpty() || path.startsWith("/")) e.putString("path", path)
    }
    if (o.has("offlineMinutes")) e.putInt("offlineMinutes", o.optInt("offlineMinutes", 3).coerceIn(1, 30))
    if (o.has("unlockedDay")) {
      val incoming = o.optString("unlockedDay", "")
      val today = ritualDay(ctx)
      val current = unlockedDay(ctx)
      // Never lose a local unlock for today unless the caller explicitly forces relock.
      if (o.optBoolean("forceRelock", false)) {
        e.putString("unlockedDay", incoming)
      } else if (incoming == today || current != today) {
        e.putString("unlockedDay", incoming)
      }
    }
    e.apply()
  }

  fun essentialPackages(ctx: Context): Set<String> {
    val out = LinkedHashSet<String>(PHONE_AND_CLOCK)
    out += ctx.packageName
    runCatching {
      val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
      ctx.packageManager.resolveActivity(home, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName?.let(out::add)
    }
    runCatching {
      val imm = ctx.getSystemService(InputMethodManager::class.java)
      imm?.enabledInputMethodList?.forEach { out += it.packageName }
    }
    runCatching {
      ctx.getSystemService(TelecomManager::class.java)?.defaultDialerPackage?.let(out::add)
    }
    return out
  }

  fun isBlocked(ctx: Context, pkg: String?): Boolean {
    if (pkg.isNullOrBlank() || !isLockedNow(ctx)) return false
    if (pkg in essentialPackages(ctx)) return false
    val p = prefs(ctx)
    val strict = p.getBoolean("strict", true)
    if (strict && pkg in TAMPER) return true
    val mode = p.getString("mode", "allowlist") ?: "allowlist"
    val listed = p.getStringSet("packages", emptySet()) ?: emptySet()
    return if (mode == "blocklist") pkg in listed else pkg !in listed
  }

  fun isAccessibilityOn(ctx: Context): Boolean {
    if (Gate.running) return true
    val enabled = runCatching {
      Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
    }.getOrNull() ?: return false
    val me = ComponentName(ctx, Gate::class.java)
    return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
  }

  fun isOverlayOn(ctx: Context): Boolean = Settings.canDrawOverlays(ctx)

  fun isAdminOn(ctx: Context): Boolean = runCatching {
    ctx.getSystemService(DevicePolicyManager::class.java).isAdminActive(ComponentName(ctx, GateAdmin::class.java))
  }.getOrDefault(false)

  fun isBatteryUnrestricted(ctx: Context): Boolean = runCatching {
    ctx.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(ctx.packageName)
  }.getOrDefault(false)

  fun statusJson(ctx: Context): String {
    val p = prefs(ctx)
    val pkgs = JSONArray().apply { (p.getStringSet("packages", emptySet()) ?: emptySet()).sorted().forEach(::put) }
    val cfg = JSONObject()
      .put("enabled", p.getBoolean("enabled", false))
      .put("mode", p.getString("mode", "allowlist") ?: "allowlist")
      .put("packages", pkgs)
      .put("lockHour", p.getInt("lockHour", 4))
      .put("lockMinute", p.getInt("lockMinute", 0))
      .put("strict", p.getBoolean("strict", true))
      .put("path", gatePath(ctx))
      .put("offlineMinutes", offlineMinutes(ctx))
      .put("unlockedDay", unlockedDay(ctx))
    return JSONObject()
      .put("locked", isLockedNow(ctx))
      .put("morningLocked", isMorningLocked(ctx))
      .put("focusLocked", isFocusLocked(ctx))
      .put("focusUntil", focusUntil(ctx))
      .put("day", ritualDay(ctx))
      .put("accessibility", isAccessibilityOn(ctx))
      .put("overlay", isOverlayOn(ctx))
      .put("admin", isAdminOn(ctx))
      .put("battery", isBatteryUnrestricted(ctx))
      .put("blockedLast", p.getString("blockedLast", "") ?: "")
      .put("config", cfg)
      .toString()
  }

  fun installedAppsJson(ctx: Context): String {
    val pm = ctx.packageManager
    val essentials = essentialPackages(ctx)
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val resolved = if (Build.VERSION.SDK_INT >= 33) {
      pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
    } else {
      @Suppress("DEPRECATION") pm.queryIntentActivities(intent, 0)
    }
    val seen = LinkedHashMap<String, String>()
    for (r in resolved) {
      val pkg = r.activityInfo?.packageName ?: continue
      if (pkg == ctx.packageName || seen.containsKey(pkg)) continue
      val label = runCatching { r.loadLabel(pm).toString().trim() }.getOrDefault(pkg).ifEmpty { pkg }
      seen[pkg] = label
    }
    val arr = JSONArray()
    seen.entries.sortedBy { it.value.lowercase(Locale.US) }.forEach { (pkg, name) ->
      arr.put(JSONObject().put("pkg", pkg).put("name", name).put("essential", pkg in essentials).put("tamper", pkg in TAMPER))
    }
    return arr.toString()
  }

  fun openSetting(activity: Activity, which: String) {
    val uri = Uri.parse("package:${activity.packageName}")
    val intent = when (which) {
      "appinfo" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, uri)
      "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      "overlay" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, uri)
      "admin" -> Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
        putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, ComponentName(activity, GateAdmin::class.java))
        putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, activity.getString(R.string.gate_admin_desc))
      }
      "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, uri)
      else -> return
    }
    runCatching { activity.startActivity(intent) }.onFailure {
      if (which == "battery") runCatching { activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
    }
  }
}

/**
 * Instant foreground app gate. Runs only when the user enables it in Android Accessibility
 * settings. While locked, any blocked app (including Settings in strict mode) is immediately
 * bounced into blank's gate page.
 */
class Gate : AccessibilityService() {
  companion object {
    @Volatile var running = false
  }

  private var lastBounce = 0L

  override fun onServiceConnected() {
    super.onServiceConnected()
    running = true
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }

  override fun onInterrupt() {}

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null || !GateState.isLockedNow(this)) return
    val pkg = event.packageName?.toString()
    if (pkg != null && GateState.isBlocked(this, pkg)) {
      bounce(pkg)
      return
    }
    // Also inspect interactive windows to catch split-screen or picture-in-picture bypasses.
    if (event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED || event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      val hit = runCatching {
        windows?.firstOrNull { w ->
          w.type == AccessibilityWindowInfo.TYPE_APPLICATION && GateState.isBlocked(this, w.root?.packageName?.toString())
        }?.root?.packageName?.toString()
      }.getOrNull()
      if (hit != null) bounce(hit)
    }
  }

  private fun bounce(pkg: String) {
    val now = SystemClock.elapsedRealtime()
    if (now - lastBounce < 350L) return
    lastBounce = now
    GateState.noteBlocked(this, pkg)
    // Dismiss Settings / installer from the foreground immediately before bringing blank up.
    if (pkg == "com.android.settings" || pkg.endsWith("packageinstaller") || pkg == "com.android.vending") {
      runCatching { performGlobalAction(GLOBAL_ACTION_HOME) }
    }
    val i = Intent(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
      .putExtra(GateState.EXTRA_GATE, true)
    runCatching { startActivity(i) }
  }
}

/**
 * Uninstall protection only (no wipe or lock-screen policies): prevents uninstalling blank
 * while enabled. Deactivate in Device Admin apps whenever you actually want to uninstall.
 */
class GateAdmin : DeviceAdminReceiver() {
  override fun onDisableRequested(context: Context, intent: Intent): CharSequence =
    context.getString(R.string.gate_admin_disable)
}
