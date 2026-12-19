package computer.blank

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.CRC32

/**
 * Optional WHOOP 5.0 / MG BLE bridge for blank's Android shell.
 *
 * Keeps all storage and analytics on the paired blank server:
 * - Wrist buzz on every blank notification (Watch.kt) via Maverick haptic opcode 0x13.
 * - Persist-before-ACK historical sync: pulls CRC-verified WHOOP 5.0 frames over BLE,
 *   POSTs them to `/whoop/ingest` on the paired server, and ONLY sends the strap's
 *   trim ACK (`HISTORICAL_DATA_RESULT`, cmd 23) after the server confirms durable fsync.
 *
 * Uses Android's already-bonded WHOOP device (no hardcoded addresses; never asks for
 * Location permission; strictly allowlisted read/haptic/offload opcodes only).
 */
object Whoop {
  private val SERVICE_UUID = UUID.fromString("fd4b0001-cce1-4033-93ce-002d5875f58a")
  private val CMD_WRITE_UUID = UUID.fromString("fd4b0002-cce1-4033-93ce-002d5875f58a")
  private val NOTIFY_UUIDS = listOf(
    UUID.fromString("fd4b0003-cce1-4033-93ce-002d5875f58a"),
    UUID.fromString("fd4b0004-cce1-4033-93ce-002d5875f58a"),
    UUID.fromString("fd4b0005-cce1-4033-93ce-002d5875f58a"),
    UUID.fromString("fd4b0007-cce1-4033-93ce-002d5875f58a"),
  )
  private val CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

  private const val PACKET_COMMAND = 35
  private const val PACKET_COMMAND_RESPONSE = 36
  private const val PACKET_HISTORICAL_DATA = 47
  private const val PACKET_EVENT = 48
  private const val PACKET_METADATA = 49
  private const val PACKET_CONSOLE_LOGS = 50
  private const val META_HISTORY_END = 2
  private const val META_HISTORY_COMPLETE = 3

  private const val CMD_TOGGLE_REALTIME_HR = 3
  private const val CMD_MAVERICK_HAPTIC = 0x13
  private const val CMD_SEND_HISTORICAL_DATA = 22
  private const val CMD_HISTORICAL_DATA_RESULT = 23
  private const val CMD_GET_BATTERY_LEVEL = 26

  // Fixed WHOOP 5.0 puffin CLIENT_HELLO frame
  private val CLIENT_HELLO = hexToBytes("aa0108000001e67123019101363e5c8d")
  // Maverick "notify" haptic preset (effects 47, 152)
  private val MAVERICK_HAPTIC_NOTIFY = byteArrayOf(0x01, 47, 152.toByte(), 0, 0, 0, 0, 0, 0, 0, 0, 0)

  private const val NOTIFY_COOLDOWN_MS = 12_000L

  private val busy = AtomicBoolean(false)
  private val worker = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val http = OkHttpClient.Builder()
    .connectTimeout(12, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    .build()

  @Volatile private var lastNotifyBuzzMs = 0L
  @Volatile private var lastSyncMs = 0L
  @Volatile private var lastBuzzMs = 0L
  @Volatile private var lastBatteryPct: Int? = null
  @Volatile private var lastError: String? = null

  fun hasPermission(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < 31) return true
    return ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
  }

  fun hasScanPermission(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < 31) return true
    return hasPermission(ctx) &&
      ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
  }

  private fun adapter(ctx: Context): BluetoothAdapter? =
    (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  @SuppressLint("MissingPermission")
  fun bondedStrap(ctx: Context): BluetoothDevice? {
    if (!hasPermission(ctx)) return null
    val ad = adapter(ctx)?.takeIf { it.isEnabled } ?: return null
    val bonded = runCatching { ad.bondedDevices }.getOrNull() ?: return null
    return bonded.firstOrNull { d ->
      val name = runCatching { d.name }.getOrNull() ?: ""
      name.startsWith("WHOOP", ignoreCase = true)
    }
  }

  @SuppressLint("MissingPermission")
  fun statusJson(ctx: Context): String {
    val ad = adapter(ctx)
    val perm = hasPermission(ctx)
    val dev = if (perm) bondedStrap(ctx) else null
    val name = if (dev != null) runCatching { dev.name }.getOrNull() else null
    return JSONObject()
      .put("supported", ad != null)
      .put("enabled", ad?.isEnabled == true)
      .put("permission", perm)
      .put("bonded", dev != null)
      .put("name", name ?: JSONObject.NULL)
      .put("address", dev?.address ?: JSONObject.NULL)
      .put("busy", busy.get())
      .put("batteryPct", lastBatteryPct ?: JSONObject.NULL)
      .put("lastSyncAt", if (lastSyncMs > 0) lastSyncMs else JSONObject.NULL)
      .put("lastBuzzAt", if (lastBuzzMs > 0) lastBuzzMs else JSONObject.NULL)
      .put("lastError", lastError ?: JSONObject.NULL)
      .toString()
  }

  /** Scan for a WHOOP 5.0 strap in pairing mode and trigger Android BLE bonding directly. */
  @SuppressLint("MissingPermission")
  fun pairAsync(ctx: Context, onDone: ((JSONObject) -> Unit)? = null) {
    val appCtx = ctx.applicationContext
    if (!hasScanPermission(appCtx)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "Bluetooth permission not granted"))
      return
    }
    val existing = bondedStrap(appCtx)
    if (existing != null) {
      onDone?.invoke(JSONObject().put("ok", true).put("name", existing.name ?: "WHOOP").put("address", existing.address).put("alreadyBonded", true))
      return
    }
    val ad = adapter(appCtx)?.takeIf { it.isEnabled }
    val scanner = ad?.bluetoothLeScanner
    if (ad == null || scanner == null) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "Bluetooth is turned off"))
      return
    }
    if (!busy.compareAndSet(false, true)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "WHOOP Bluetooth operation already running"))
      return
    }

    val finished = AtomicBoolean(false)
    var scanCb: ScanCallback? = null
    var bondRx: BroadcastReceiver? = null
    var target: BluetoothDevice? = null

    fun finish(ok: Boolean, name: String? = null, address: String? = null, error: String? = null) {
      if (!finished.compareAndSet(false, true)) return
      main.removeCallbacksAndMessages(finished)
      scanCb?.let { runCatching { scanner.stopScan(it) } }
      bondRx?.let { runCatching { appCtx.unregisterReceiver(it) } }
      lastError = error
      busy.set(false)
      val res = JSONObject()
        .put("ok", ok)
        .put("name", name ?: JSONObject.NULL)
        .put("address", address ?: JSONObject.NULL)
        .put("error", error ?: JSONObject.NULL)
      if (onDone != null) main.post { onDone(res) }
    }

    val rx = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != BluetoothDevice.ACTION_BOND_STATE_CHANGED) return
        @Suppress("DEPRECATION")
        val dev = if (Build.VERSION.SDK_INT >= 33) {
          intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
        } else {
          intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
        } ?: return
        val t = target ?: return
        if (dev.address != t.address) return
        val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)
        if (state == BluetoothDevice.BOND_BONDED) {
          finish(true, name = dev.name ?: "WHOOP", address = dev.address)
        } else if (state == BluetoothDevice.BOND_NONE) {
          finish(false, error = "Pairing cancelled or rejected — make sure LED is pulsing blue")
        }
      }
    }
    bondRx = rx
    if (Build.VERSION.SDK_INT >= 33) {
      appCtx.registerReceiver(rx, IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED), Context.RECEIVER_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      appCtx.registerReceiver(rx, IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED))
    }

    val cb = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        if (finished.get() || target != null) return
        val dev = result.device ?: return
        val name = runCatching { dev.name }.getOrNull() ?: result.scanRecord?.deviceName ?: ""
        val hasSvc = result.scanRecord?.serviceUuids?.any { it.uuid == SERVICE_UUID } == true
        if (!hasSvc && !name.startsWith("WHOOP", ignoreCase = true)) return
        target = dev
        runCatching { scanner.stopScan(this) }
        if (dev.bondState == BluetoothDevice.BOND_BONDED) {
          finish(true, name = name.ifEmpty { "WHOOP" }, address = dev.address)
          return
        }
        val started = runCatching { dev.createBond() }.getOrDefault(false)
        if (!started) {
          finish(false, error = "Android could not start bonding with $name")
        } else {
          // Give the user up to 25s to tap Pair on the system dialog
          main.removeCallbacksAndMessages(finished)
          main.postDelayed({
            if (dev.bondState == BluetoothDevice.BOND_BONDED) {
              finish(true, name = name.ifEmpty { "WHOOP" }, address = dev.address)
            } else {
              finish(false, error = "Pairing timed out — put strap in blue pulse mode and try again")
            }
          }, finished, 25_000L)
        }
      }

      override fun onScanFailed(errorCode: Int) {
        finish(false, error = "BLE scan failed ($errorCode)")
      }
    }
    scanCb = cb

    main.post {
      try {
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        // Scan without restrictive filter (some firmwares advertise name without service UUID in adv packet)
        scanner.startScan(null, settings, cb)
        main.postDelayed({
          if (target == null) finish(false, error = "No WHOOP found nearby — make sure the side LED is pulsing blue")
        }, finished, 14_000L)
      } catch (e: Exception) {
        finish(false, error = "Scan error: ${e.message}")
      }
    }
  }

  /** Non-blocking wrist buzz (safe to call from Watch.kt on any notification). */
  fun buzzAsync(ctx: Context, count: Int = 1, fromNotify: Boolean = false, onDone: ((JSONObject) -> Unit)? = null) {
    val appCtx = ctx.applicationContext
    if (!hasPermission(appCtx)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "Bluetooth permission not granted"))
      return
    }
    if (fromNotify) {
      val now = System.currentTimeMillis()
      if (now - lastNotifyBuzzMs < NOTIFY_COOLDOWN_MS) {
        onDone?.invoke(JSONObject().put("ok", false).put("skipped", "cooldown"))
        return
      }
      if (busy.get()) {
        onDone?.invoke(JSONObject().put("ok", false).put("skipped", "busy"))
        return
      }
      lastNotifyBuzzMs = now
    }
    val dev = bondedStrap(appCtx)
    if (dev == null) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "No paired WHOOP found on phone"))
      return
    }
    if (!busy.compareAndSet(false, true)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "WHOOP Bluetooth operation already running"))
      return
    }
    runSession(appCtx, dev, mode = Mode.BUZZ, buzzCount = count.coerceIn(1, 5), onDone = onDone)
  }

  /** Non-blocking historical sync -> POST /whoop/ingest -> persist-before-ACK trim. */
  fun syncAsync(ctx: Context, onDone: ((JSONObject) -> Unit)? = null) {
    val appCtx = ctx.applicationContext
    if (!hasPermission(appCtx)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "Bluetooth permission not granted"))
      return
    }
    if (Pairing.load(appCtx) == null) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "Not paired to blank server"))
      return
    }
    val dev = bondedStrap(appCtx)
    if (dev == null) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "No paired WHOOP found on phone"))
      return
    }
    if (!busy.compareAndSet(false, true)) {
      onDone?.invoke(JSONObject().put("ok", false).put("error", "WHOOP Bluetooth operation already running"))
      return
    }
    runSession(appCtx, dev, mode = Mode.SYNC, buzzCount = 0, onDone = onDone)
  }

  private enum class Mode { BUZZ, SYNC }

  // ---- Framing & CRC helpers (Format-1 WHOOP 5.0 puffin envelope) ----

  private fun crc16Modbus(data: ByteArray, len: Int = data.size): Int {
    var crc = 0xFFFF
    for (i in 0 until len) {
      crc = crc xor (data[i].toInt() and 0xFF)
      for (b in 0 until 8) {
        crc = if ((crc and 1) != 0) (crc ushr 1) xor 0xA001 else (crc ushr 1)
      }
    }
    return crc and 0xFFFF
  }

  private fun crc32Ieee(data: ByteArray, off: Int = 0, len: Int = data.size): Long {
    val c = CRC32()
    c.update(data, off, len)
    return c.value and 0xFFFFFFFFL
  }

  private fun buildPuffinCmd(cmd: Int, seq: Int, payload: ByteArray, pad4: Boolean = false): ByteArray {
    val innerLenNoPad = 3 + payload.size
    val padLen = if (pad4) (4 - (innerLenNoPad % 4)) % 4 else 0
    val inner = ByteArray(innerLenNoPad + padLen)
    inner[0] = PACKET_COMMAND.toByte()
    inner[1] = (seq and 0xFF).toByte()
    inner[2] = (cmd and 0xFF).toByte()
    System.arraycopy(payload, 0, inner, 3, payload.size)

    val decl = inner.size + 4
    val frame = ByteArray(8 + inner.size + 4)
    frame[0] = 0xAA.toByte()
    frame[1] = 0x01
    frame[2] = (decl and 0xFF).toByte()
    frame[3] = ((decl ushr 8) and 0xFF).toByte()
    frame[4] = 0x00
    frame[5] = 0x01
    val c16 = crc16Modbus(frame, 6)
    frame[6] = (c16 and 0xFF).toByte()
    frame[7] = ((c16 ushr 8) and 0xFF).toByte()
    System.arraycopy(inner, 0, frame, 8, inner.size)
    val c32 = crc32Ieee(inner)
    val t = 8 + inner.size
    frame[t] = (c32 and 0xFF).toByte()
    frame[t + 1] = ((c32 ushr 8) and 0xFF).toByte()
    frame[t + 2] = ((c32 ushr 16) and 0xFF).toByte()
    frame[t + 3] = ((c32 ushr 24) and 0xFF).toByte()
    return frame
  }

  private fun buildBuzzFrame(seq: Int): ByteArray =
    buildPuffinCmd(CMD_MAVERICK_HAPTIC, seq, MAVERICK_HAPTIC_NOTIFY, pad4 = true)

  private fun buildHistoryAckFrame(endToken8: ByteArray, seq: Int): ByteArray {
    val body = ByteArray(1 + endToken8.size)
    body[0] = 0x01
    System.arraycopy(endToken8, 0, body, 1, endToken8.size)
    return buildPuffinCmd(CMD_HISTORICAL_DATA_RESULT, seq, body, pad4 = false)
  }

  private fun verifyFrame(f: ByteArray): Boolean {
    if (f.size < 13 || (f[0].toInt() and 0xFF) != 0xAA) return false
    val decl = (f[2].toInt() and 0xFF) or ((f[3].toInt() and 0xFF) shl 8)
    if (decl + 8 != f.size) return false
    val want16 = (f[6].toInt() and 0xFF) or ((f[7].toInt() and 0xFF) shl 8)
    if (crc16Modbus(f, 6) != want16) return false
    val innerLen = f.size - 12
    val wire32 = (f[f.size - 4].toLong() and 0xFF) or
      ((f[f.size - 3].toLong() and 0xFF) shl 8) or
      ((f[f.size - 2].toLong() and 0xFF) shl 16) or
      ((f[f.size - 1].toLong() and 0xFF) shl 24)
    return crc32Ieee(f, 8, innerLen) == wire32
  }

  private class Reassembler {
    private val buf = ByteArrayOutputStream()
    fun feed(chunk: ByteArray): List<ByteArray> {
      buf.write(chunk)
      var data = buf.toByteArray()
      val out = ArrayList<ByteArray>()
      var pos = 0
      while (pos < data.size) {
        var sof = -1
        for (i in pos until data.size) {
          if ((data[i].toInt() and 0xFF) == 0xAA) { sof = i; break }
        }
        if (sof == -1) { pos = data.size; break }
        pos = sof
        if (data.size - pos < 4) break
        val decl = (data[pos + 2].toInt() and 0xFF) or ((data[pos + 3].toInt() and 0xFF) shl 8)
        val total = decl + 8
        if (total < 13 || total > 4096) { pos += 1; continue }
        if (data.size - pos < total) break
        out.add(data.copyOfRange(pos, pos + total))
        pos += total
      }
      buf.reset()
      if (pos < data.size) buf.write(data, pos, data.size - pos)
      return out
    }
  }

  private fun hexToBytes(hex: String): ByteArray {
    val out = ByteArray(hex.length / 2)
    for (i in out.indices) {
      out[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
    }
    return out
  }

  private fun bytesToHex(b: ByteArray): String {
    val chars = "0123456789abcdef"
    val sb = StringBuilder(b.size * 2)
    for (x in b) {
      val v = x.toInt() and 0xFF
      sb.append(chars[v ushr 4]).append(chars[v and 0x0F])
    }
    return sb.toString()
  }

  // ---- Serialized Android BLE GATT Session ----

  @SuppressLint("MissingPermission")
  private fun runSession(
    ctx: Context,
    device: BluetoothDevice,
    mode: Mode,
    buzzCount: Int,
    onDone: ((JSONObject) -> Unit)?,
  ) {
    val finished = AtomicBoolean(false)
    val opQueue = ArrayDeque<() -> Unit>()
    var opInFlight = false
    var gattRef: BluetoothGatt? = null
    var cmdChar: BluetoothGattCharacteristic? = null
    val reassemblers = HashMap<UUID, Reassembler>()
    val chunkFrames = ArrayList<ByteArray>()
    var seq = 2
    var buzzSent = 0
    var buzzAcked = 0
    var batteryPct: Int? = null
    var totalAdded = 0
    var totalBatches = 0
    var historyComplete = false
    var lastRxMs = System.currentTimeMillis()
    var uploading = false

    fun nextSeq(): Int {
      seq = (seq + 1) and 0xFF
      if (seq == 0) seq = 1
      return seq
    }

    fun finish(ok: Boolean, error: String? = null, reason: String? = null) {
      if (!finished.compareAndSet(false, true)) return
      main.removeCallbacksAndMessages(finished)
      runCatching { gattRef?.disconnect() }
      runCatching { gattRef?.close() }
      gattRef = null
      if (ok && mode == Mode.BUZZ) lastBuzzMs = System.currentTimeMillis()
      if (ok && mode == Mode.SYNC) lastSyncMs = System.currentTimeMillis()
      if (batteryPct != null) lastBatteryPct = batteryPct
      lastError = error
      busy.set(false)
      val res = JSONObject()
        .put("ok", ok)
        .put("mode", mode.name.lowercase())
        .put("batteryPct", batteryPct ?: JSONObject.NULL)
        .put("buzzSent", buzzSent)
        .put("buzzAcked", buzzAcked)
        .put("framesAdded", totalAdded)
        .put("batches", totalBatches)
        .put("historyComplete", historyComplete)
        .put("reason", reason ?: JSONObject.NULL)
        .put("error", error ?: JSONObject.NULL)
      if (onDone != null) main.post { onDone(res) }
    }

    fun pumpOps() {
      if (finished.get() || opInFlight) return
      val next = opQueue.pollFirst() ?: return
      opInFlight = true
      next()
    }

    fun enqueueOp(op: () -> Unit) {
      main.post {
        if (finished.get()) return@post
        opQueue.addLast(op)
        pumpOps()
      }
    }

    fun opDone() {
      main.post {
        opInFlight = false
        pumpOps()
      }
    }

    @Suppress("DEPRECATION")
    fun enqueueWrite(frame: ByteArray) {
      enqueueOp {
        val g = gattRef
        val c = cmdChar
        if (g == null || c == null) { opDone(); return@enqueueOp }
        val started = if (Build.VERSION.SDK_INT >= 33) {
          g.writeCharacteristic(c, frame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == android.bluetooth.BluetoothStatusCodes.SUCCESS
        } else {
          c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
          c.value = frame
          g.writeCharacteristic(c)
        }
        if (!started) opDone()
      }
    }

    @Suppress("DEPRECATION")
    fun enqueueNotify(ch: BluetoothGattCharacteristic) {
      enqueueOp {
        val g = gattRef ?: run { opDone(); return@enqueueOp }
        g.setCharacteristicNotification(ch, true)
        val cccd = ch.getDescriptor(CCCD_UUID)
        if (cccd == null) { opDone(); return@enqueueOp }
        val started = if (Build.VERSION.SDK_INT >= 33) {
          g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == android.bluetooth.BluetoothStatusCodes.SUCCESS
        } else {
          cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
          g.writeDescriptor(cccd)
        }
        if (!started) opDone()
      }
    }

    fun uploadChunk(sendAck: Boolean, finishAfter: Boolean = false) {
      val batch: List<ByteArray>
      synchronized(chunkFrames) {
        if (chunkFrames.isEmpty()) {
          if (finishAfter) finish(true, reason = if (historyComplete) "history_complete" else "idle")
          return
        }
        batch = ArrayList(chunkFrames)
        chunkFrames.clear()
      }
      uploading = true
      worker.execute {
        try {
          val link = Pairing.load(ctx) ?: run {
            finish(false, error = "Not paired to blank server")
            return@execute
          }
          val arr = JSONArray()
          for (f in batch) arr.put(bytesToHex(f))
          val bodyObj = JSONObject()
            .put("frames", arr)
            .put("source", "android")
          if (batteryPct != null) bodyObj.put("battery_pct", batteryPct)
          val req = Request.Builder()
            .url(link.origin + "/whoop/ingest")
            .header("Authorization", "Bearer ${link.secret}")
            .post(bodyObj.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
          http.newCall(req).execute().use { resp ->
            val txt = resp.body?.string() ?: "{}"
            if (!resp.isSuccessful) {
              finish(false, error = "Ingest HTTP ${resp.code}")
              return@execute
            }
            val jo = JSONObject(txt)
            totalAdded += jo.optInt("added", 0)
            val rejected = jo.optInt("rejected", 0)
            val acks = jo.optJSONArray("ack_tokens")
            if (sendAck && rejected == 0 && acks != null && acks.length() > 0 && !finished.get()) {
              val tokHex = acks.getString(acks.length() - 1)
              val tok = hexToBytes(tokHex)
              totalBatches += 1
              lastRxMs = System.currentTimeMillis()
              enqueueWrite(buildHistoryAckFrame(tok, nextSeq()))
            }
          }
          uploading = false
          if (finishAfter || totalBatches >= 120) {
            finish(true, reason = if (historyComplete) "history_complete" else "batch_limit")
          }
        } catch (e: Exception) {
          uploading = false
          finish(false, error = "Upload failed: ${e.message}")
        }
      }
    }

    fun handleIncoming(uuid: UUID, raw: ByteArray) {
      lastRxMs = System.currentTimeMillis()
      val ra = synchronized(reassemblers) { reassemblers.getOrPut(uuid) { Reassembler() } }
      for (frame in ra.feed(raw)) {
        if (!verifyFrame(frame)) continue
        val innerType = frame[8].toInt() and 0xFF
        if (innerType == PACKET_COMMAND_RESPONSE && frame.size >= 17) {
          val cmd = frame[10].toInt() and 0xFF
          val status = frame[12].toInt() and 0xFF
          if (cmd == CMD_GET_BATTERY_LEVEL && status == 1 && frame.size >= 18) {
            batteryPct = frame[13].toInt() and 0xFF
          } else if (cmd == CMD_MAVERICK_HAPTIC && status == 1) {
            buzzAcked += 1
            if (mode == Mode.BUZZ && buzzAcked >= buzzCount) {
              main.postDelayed({ finish(true, reason = "buzz_acked") }, finished, 200L)
            }
          }
        } else if (mode == Mode.SYNC && (
            innerType == PACKET_HISTORICAL_DATA ||
            innerType == PACKET_EVENT ||
            innerType == PACKET_METADATA ||
            innerType == PACKET_CONSOLE_LOGS
          )) {
          synchronized(chunkFrames) { chunkFrames.add(frame) }
          if (innerType == PACKET_METADATA && frame.size > 10) {
            val mt = frame[10].toInt() and 0xFF
            if (mt == META_HISTORY_END) {
              uploadChunk(sendAck = true)
            } else if (mt == META_HISTORY_COMPLETE) {
              historyComplete = true
              uploadChunk(sendAck = false, finishAfter = true)
            }
          }
        }
      }
    }

    // Idle watcher for SYNC + overall safety timeout
    val overallMs = if (mode == Mode.BUZZ) 12_000L else 90_000L
    main.postDelayed({
      if (mode == Mode.SYNC) uploadChunk(sendAck = false, finishAfter = true)
      else finish(buzzAcked > 0 || buzzSent > 0, error = if (buzzSent == 0) "Strap not reachable" else null, reason = "timeout")
    }, finished, overallMs)

    if (mode == Mode.SYNC) {
      lateinit var idleCheck: Runnable
      idleCheck = Runnable {
        if (finished.get()) return@Runnable
        if (!uploading && System.currentTimeMillis() - lastRxMs >= 7_000L && cmdChar != null) {
          uploadChunk(sendAck = false, finishAfter = true)
          return@Runnable
        }
        main.postDelayed(idleCheck, finished, 1_500L)
      }
      main.postDelayed(idleCheck, finished, 5_000L)
    }

    val cb = object : BluetoothGattCallback() {
      override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
        if (status != BluetoothGatt.GATT_SUCCESS) {
          finish(false, error = "BLE status $status")
          return
        }
        if (newState == BluetoothProfile.STATE_CONNECTED) {
          lastRxMs = System.currentTimeMillis()
          // Request larger MTU for fast WHOOP history throughput; fallback to discoverServices if requestMtu returns false
          if (!gatt.requestMtu(247)) gatt.discoverServices()
        } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
          if (mode == Mode.SYNC && !finished.get()) uploadChunk(sendAck = false, finishAfter = true)
          else finish(mode == Mode.BUZZ && (buzzAcked > 0 || buzzSent > 0), reason = "disconnected")
        }
      }

      override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
        gatt.discoverServices()
      }

      override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
        if (status != BluetoothGatt.GATT_SUCCESS) {
          finish(false, error = "Service discovery failed ($status)")
          return
        }
        val svc = gatt.getService(SERVICE_UUID)
        val wch = svc?.getCharacteristic(CMD_WRITE_UUID)
        if (svc == null || wch == null) {
          finish(false, error = "WHOOP 5.0 service not found")
          return
        }
        cmdChar = wch

        val subs = if (mode == Mode.BUZZ) listOf(NOTIFY_UUIDS[0]) else NOTIFY_UUIDS
        for (u in subs) {
          svc.getCharacteristic(u)?.let { enqueueNotify(it) }
        }
        enqueueWrite(CLIENT_HELLO)
        if (mode == Mode.BUZZ) {
          for (i in 0 until buzzCount) {
            val delayMs = i * 1_400L
            if (delayMs == 0L) {
              enqueueOp {
                buzzSent += 1
                val frame = buildBuzzFrame(nextSeq())
                val g = gattRef; val c = cmdChar
                if (g == null || c == null) { opDone(); return@enqueueOp }
                @Suppress("DEPRECATION")
                val ok = if (Build.VERSION.SDK_INT >= 33) {
                  g.writeCharacteristic(c, frame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == android.bluetooth.BluetoothStatusCodes.SUCCESS
                } else {
                  c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT; c.value = frame; g.writeCharacteristic(c)
                }
                if (!ok) opDone()
              }
            } else {
              main.postDelayed({
                if (!finished.get()) {
                  buzzSent += 1
                  enqueueWrite(buildBuzzFrame(nextSeq()))
                }
              }, finished, delayMs + 400L)
            }
          }
        } else {
          enqueueWrite(buildPuffinCmd(CMD_GET_BATTERY_LEVEL, nextSeq(), byteArrayOf(0x00)))
          enqueueWrite(buildPuffinCmd(CMD_TOGGLE_REALTIME_HR, nextSeq(), byteArrayOf(0x00)))
          enqueueWrite(buildPuffinCmd(CMD_SEND_HISTORICAL_DATA, nextSeq(), byteArrayOf(0x00)))
        }
      }

      override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
        opDone()
      }

      override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
        opDone()
      }

      override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
        handleIncoming(characteristic.uuid, value)
      }

      @Suppress("DEPRECATION")
      @Deprecated("Deprecated in API 33")
      override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
        if (Build.VERSION.SDK_INT < 33) {
          characteristic.value?.let { handleIncoming(characteristic.uuid, it) }
        }
      }
    }

    main.post {
      try {
        gattRef = device.connectGatt(ctx, false, cb, BluetoothDevice.TRANSPORT_LE)
        if (gattRef == null) finish(false, error = "connectGatt returned null")
      } catch (e: Exception) {
        finish(false, error = "connectGatt failed: ${e.message}")
      }
    }
  }
}
