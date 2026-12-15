package computer.imperfect

import android.app.Activity
import android.content.Intent
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The app updates itself from the paired server (as v1's Update.kt). Coming to the front, at most every five
 * minutes, it asks `/app/android.json`; a higher versionCode than its own is offered in one small dialog. Update
 * downloads `/app/android.apk` into the cache with a progress line and hands it to Android's installer, which asks
 * the person (and the first time, to allow installs from imperfect). "Later" holds for that version until the app is
 * opened fresh. A server with nothing published, or a failed download, says nothing and changes nothing.
 */
object Update {
  @Volatile private var checking = false
  private var lastAsked = 0L
  private var putOff = 0L

  fun check(activity: Activity, link: Pairing.Link) {
    if (checking || System.currentTimeMillis() - lastAsked < 5 * 60_000) return
    checking = true
    lastAsked = System.currentTimeMillis()
    Thread {
      try {
        val about = JSONObject(get(link, "/app/android.json").use { it.readBytes().decodeToString() })
        val code = about.getLong("versionCode")
        val mine = activity.packageManager.getPackageInfo(activity.packageName, 0).longVersionCode
        if (code > mine && code != putOff) activity.runOnUiThread { offer(activity, link, code, about.optLong("size")) }
      } catch (_: Exception) {
      } finally { checking = false }
    }.start()
  }

  private fun offer(activity: Activity, link: Pairing.Link, code: Long, size: Long) {
    if (activity.isFinishing || activity.isDestroyed) return
    val dialog = AlertDialog.Builder(activity)
      .setMessage("A new version of this app is ready.")
      .setPositiveButton("Update", null)
      .setNegativeButton("Later") { _, _ -> putOff = code }
      .setOnCancelListener { putOff = code }
      .show()
    for (b in listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE)) dialog.getButton(b).setTextColor(activity.getColor(R.color.ink))
    // Update stays open with a progress line until the installer takes over.
    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { button ->
      button.isEnabled = false
      dialog.setMessage("Downloading…")
      Thread {
        val apk = runCatching { download(activity, link, size) { pct -> activity.runOnUiThread { dialog.setMessage("Downloading… $pct%") } } }.getOrNull()
        activity.runOnUiThread {
          dialog.dismiss()
          if (apk != null && !activity.isDestroyed) install(activity, apk)
        }
      }.start()
    }
  }

  private fun download(activity: Activity, link: Pairing.Link, size: Long, progress: (Int) -> Unit): File {
    val dir = File(activity.cacheDir, "updates").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
    val apk = File(dir, "imperfect.apk")
    get(link, "/app/android.apk").use { input ->
      apk.outputStream().use { output ->
        val buffer = ByteArray(64 shl 10)
        var total = 0L
        var said = -1
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          output.write(buffer, 0, n)
          total += n
          val pct = if (size > 0) (total * 100 / size).toInt() else 0
          if (pct != said) { said = pct; progress(pct) }
        }
        if (size > 0 && total != size) error("short")
      }
    }
    return apk
  }

  /** Android's installer asks the person; the first time it also asks to allow installs from imperfect. */
  private fun install(activity: Activity, apk: File) {
    // The first time Android sends him to its "allow from this source" switch; back from it, it is offered again.
    if (!activity.packageManager.canRequestPackageInstalls()) lastAsked = 0L
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", apk)
    activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
  }

  private fun get(link: Pairing.Link, path: String) = (URL(link.origin + path).openConnection() as HttpURLConnection).run {
    connectTimeout = 8_000
    readTimeout = 60_000
    setRequestProperty("Authorization", "Bearer ${link.secret}")
    if (responseCode != 200) { disconnect(); error("$path: $responseCode") }
    inputStream
  }
}
