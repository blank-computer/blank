package computer.blank

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.MediaStore
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Generic screen recorder foreground service using Android's MediaProjection.
 * Records the display (including WebViews / floating panels) to MP4 and uploads
 * it straight to the paired server (falling back to Movies/blank on failure).
 */
class Recorder : Service() {
  private var projection: MediaProjection? = null
  private var vdisplay: VirtualDisplay? = null
  private var recorder: MediaRecorder? = null
  private var outFile: File? = null
  private var uploadUrl: String = ""
  private var secret: String = ""
  private var finishing = false
  private val main = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        finishAndUpload()
        return START_NOT_STICKY
      }
      ACTION_START -> {
        if (State.recording) return START_NOT_STICKY
        val code = intent.getIntExtra(EXTRA_CODE, 0)
        @Suppress("DEPRECATION")
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
          else intent.getParcelableExtra(EXTRA_DATA)
        val mic = intent.getBooleanExtra(EXTRA_MIC, false)
        uploadUrl = intent.getStringExtra(EXTRA_UPLOAD_URL).orEmpty()
        secret = intent.getStringExtra(EXTRA_SECRET).orEmpty()
        if (data == null) {
          State.update(recording = false, uploading = false, error = "Screen capture was cancelled.")
          stopSelf()
          return START_NOT_STICKY
        }
        startCapture(code, data, mic)
      }
    }
    return START_NOT_STICKY
  }

  private fun ensureChannel() {
    val nm = getSystemService(NotificationManager::class.java)
    if (nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Screen recording", NotificationManager.IMPORTANCE_LOW))
    }
  }

  private fun buildNotification(text: String, showStop: Boolean): Notification {
    ensureChannel()
    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val b = Notification.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle("blank")
      .setContentText(text)
      .setOngoing(true)
      .setContentIntent(open)
    if (showStop) {
      val stopPi = PendingIntent.getService(
        this, 1, Intent(this, Recorder::class.java).setAction(ACTION_STOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      b.addAction(Notification.Action.Builder(null, "Stop", stopPi).build())
    }
    return b.build()
  }

  private fun startCapture(code: Int, data: Intent, mic: Boolean) {
    try {
      // Android 14+ requires startForeground with FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION before getMediaProjection.
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIF_ID, buildNotification("Recording screen…", true), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
      } else {
        startForeground(NOTIF_ID, buildNotification("Recording screen…", true))
      }

      val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
      val mp = mgr.getMediaProjection(code, data) ?: throw IllegalStateException("Could not obtain screen capture session.")
      projection = mp

      // Android 14+ requires registering a callback before createVirtualDisplay.
      mp.registerCallback(object : MediaProjection.Callback() {
        override fun onStop() {
          main.post { if (!finishing) finishAndUpload() }
        }
      }, main)

      val (rawW, rawH, dpi) = screenMetrics()
      val scale = minOf(1f, 1920f / maxOf(rawW, rawH).toFloat())
      val w = ((rawW * scale).toInt() / 16) * 16
      val h = ((rawH * scale).toInt() / 16) * 16
      val dir = File(cacheDir, "recordings").apply { mkdirs() }
      val stamp = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(Date())
      val file = File(dir, "${stamp}_phone.mp4")
      outFile = file

      val useMic = mic && ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
      @Suppress("DEPRECATION")
      val mr = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder()
      if (useMic) mr.setAudioSource(MediaRecorder.AudioSource.MIC)
      mr.setVideoSource(MediaRecorder.VideoSource.SURFACE)
      mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      mr.setOutputFile(file.absolutePath)
      mr.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
      mr.setVideoSize(maxOf(320, w), maxOf(320, h))
      mr.setVideoFrameRate(30)
      mr.setVideoEncodingBitRate(8_000_000)
      if (useMic) {
        mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        mr.setAudioSamplingRate(44100)
        mr.setAudioEncodingBitRate(128_000)
      }
      mr.prepare()
      recorder = mr

      vdisplay = mp.createVirtualDisplay(
        "blank-recorder", maxOf(320, w), maxOf(320, h), dpi,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, mr.surface, null, null
      )
      mr.start()
      finishing = false
      State.update(recording = true, uploading = false, startedAt = System.currentTimeMillis(), error = "")
    } catch (e: Exception) {
      cleanupMedia()
      State.update(recording = false, uploading = false, startedAt = 0L, error = e.message ?: "Could not start recording.")
      stopSelf()
    }
  }

  private fun screenMetrics(): Triple<Int, Int, Int> {
    val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
    return if (Build.VERSION.SDK_INT >= 30) {
      val b = wm.currentWindowMetrics.bounds
      Triple(b.width(), b.height(), resources.displayMetrics.densityDpi)
    } else {
      val dm = DisplayMetrics()
      @Suppress("DEPRECATION")
      wm.defaultDisplay.getRealMetrics(dm)
      Triple(dm.widthPixels, dm.heightPixels, dm.densityDpi)
    }
  }

  private fun cleanupMedia() {
    runCatching { recorder?.stop() }
    runCatching { recorder?.reset() }
    runCatching { recorder?.release() }
    recorder = null
    runCatching { vdisplay?.release() }
    vdisplay = null
    runCatching { projection?.stop() }
    projection = null
  }

  private fun finishAndUpload() {
    if (finishing) return
    finishing = true
    cleanupMedia()
    val file = outFile
    outFile = null
    if (file == null || !file.exists() || file.length() == 0L) {
      State.update(recording = false, uploading = false, startedAt = 0L, error = "Recording was empty.")
      stopSelf()
      return
    }

    if (uploadUrl.isBlank() || secret.isBlank()) {
      saveToMovies(file)
      file.delete()
      State.update(recording = false, uploading = false, startedAt = 0L, lastFile = file.name, error = "")
      stopSelf()
      return
    }

    State.update(recording = false, uploading = true, startedAt = 0L, error = "")
    runCatching {
      val nm = getSystemService(NotificationManager::class.java)
      nm.notify(NOTIF_ID, buildNotification("Uploading recording…", false))
    }

    Thread {
      var err = ""
      var uploadedName = file.name
      try {
        val client = OkHttpClient.Builder()
          .connectTimeout(15, TimeUnit.SECONDS)
          .writeTimeout(120, TimeUnit.SECONDS)
          .readTimeout(120, TimeUnit.SECONDS)
          .build()
        val sep = if (uploadUrl.contains('?')) '&' else '?'
        val url = "$uploadUrl${sep}device=phone&name=${URLEncoder.encode(file.name, "UTF-8")}"
        val req = Request.Builder()
          .url(url)
          .header("Authorization", "Bearer $secret")
          .post(file.asRequestBody("video/mp4".toMediaType()))
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IllegalStateException("Upload failed (${resp.code})")
          runCatching { JSONObject(body).optString("name", "") }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { uploadedName = it }
        }
        file.delete()
      } catch (e: Exception) {
        // Keep a copy in Movies/blank so no clip is ever lost if the PC is unreachable.
        saveToMovies(file)
        file.delete()
        err = "Saved to phone Movies/blank (upload failed: ${e.message ?: "offline"})"
      }
      main.post {
        State.update(recording = false, uploading = false, startedAt = 0L, lastFile = uploadedName, error = err)
        stopSelf()
      }
    }.start()
  }

  private fun saveToMovies(file: File) {
    runCatching {
      val values = ContentValues().apply {
        put(MediaStore.Video.Media.DISPLAY_NAME, file.name)
        put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
        if (Build.VERSION.SDK_INT >= 29) {
          put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/blank")
        }
      }
      val uri = contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values) ?: return
      contentResolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
    }
  }

  override fun onDestroy() {
    if (!finishing && State.recording) finishAndUpload()
    super.onDestroy()
  }

  object State {
    @Volatile var recording = false
    @Volatile var uploading = false
    @Volatile var startedAt = 0L
    @Volatile var lastFile = ""
    @Volatile var error = ""
    @Volatile var listener: ((String) -> Unit)? = null

    fun json(): String = JSONObject()
      .put("supported", true)
      .put("recording", recording)
      .put("uploading", uploading)
      .put("startedAt", startedAt)
      .put("lastFile", lastFile)
      .put("error", error)
      .toString()

    fun update(
      recording: Boolean = this.recording,
      uploading: Boolean = this.uploading,
      startedAt: Long = this.startedAt,
      lastFile: String = this.lastFile,
      error: String = this.error,
    ) {
      this.recording = recording
      this.uploading = uploading
      this.startedAt = startedAt
      this.lastFile = lastFile
      this.error = error
      val payload = json()
      listener?.invoke(payload)
    }
  }

  companion object {
    const val ACTION_START = "computer.blank.REC_START"
    const val ACTION_STOP = "computer.blank.REC_STOP"
    const val EXTRA_CODE = "code"
    const val EXTRA_DATA = "data"
    const val EXTRA_MIC = "mic"
    const val EXTRA_UPLOAD_URL = "uploadUrl"
    const val EXTRA_SECRET = "secret"
    private const val CHANNEL = "recorder"
    private const val NOTIF_ID = 42
  }
}
