package com.agmusic.audio

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.audiofx.AudioEffect
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.Settings
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.text.Normalizer
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

@InvokeArg
internal class LoadTrackArgs {
    var url: String? = null
    var title: String? = null
    var artist: String? = null
    var album: String? = null
    var artworkUrl: String? = null
    var mimeType: String? = null
    var headers: Map<String, String>? = null
}

@InvokeArg
internal class SeekArgs {
    var positionMs: Long = 0L
}

@InvokeArg
internal class VolumeArgs {
    var volume: Float = 1.0f
}

@InvokeArg
internal class SpeedArgs {
    var speed: Float = 1.0f
}

@InvokeArg
internal class NormalizationArgs {
    var enabled: Boolean = false
}

@InvokeArg
internal class BooleanToggleArgs {
    var enabled: Boolean = false
}

@InvokeArg
internal class AudioDeviceArgs {
    var deviceId: String? = null
}

@InvokeArg
internal class YtDlpResolveArgs {
    var url: String? = null
    var cookie: String? = null
    var priority: String? = null
}

@InvokeArg
internal class DownloadNotificationArgs {
    var activeCount: Int = 0
    var completedCount: Int = 0
    var failedCount: Int = 0
    var pausedCount: Int = 0
    var progressPercent: Int = 0
    var currentTitle: String? = null
    var dismiss: Boolean = false
}

@InvokeArg
internal class ImportLocalFolderArgs {
    var downloadsDir: String? = null
}

@InvokeArg
internal class InstallApkArgs {
    var apkPath: String? = null
}

@InvokeArg
internal class OpenUrlArgs {
    var url: String? = null
}

/**
 * Tauri v2 Android plugin bridging Rust playback, audio effect, and yt-dlp commands to
 * [PlaybackService] and the embedded `youtubedl-android` runtime.
 */
@TauriPlugin
class AudioPlugin(private val activity: Activity) : Plugin(activity) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { runnable ->
        if (Looper.myLooper() == Looper.getMainLooper()) {
            runnable.run()
        } else {
            mainHandler.post(runnable)
        }
    }

    private val playbackExecutor = Executors.newSingleThreadExecutor()
    private val playbackWorker = YtDlpWorker(activity.applicationContext, "playback")
    private val playbackSeq = AtomicLong(0L)

    private val backgroundExecutor = Executors.newFixedThreadPool(3)
    private val backgroundWorkerPool = ArrayBlockingQueue<YtDlpWorker>(3)
    private val maintenanceExecutor = Executors.newSingleThreadExecutor()
    private val ytdlpLock = Any()

    @Volatile
    private var ytdlpInitialized: Boolean = false

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var isDestroyed: Boolean = false

    init {
        backgroundWorkerPool.offer(YtDlpWorker(activity.applicationContext, "bg-1"))
        backgroundWorkerPool.offer(YtDlpWorker(activity.applicationContext, "bg-2"))
        backgroundWorkerPool.offer(YtDlpWorker(activity.applicationContext, "bg-3"))

        mainHandler.post {
            if (!isDestroyed) {
                ensureControllerFuture()
            }
        }

        playbackExecutor.execute {
            runCatching {
                ensureYtDlpInitialized()
                playbackWorker.warmUp()
            }.onFailure { err ->
                Log.w("AudioPlugin", "playbackWorker warmUp deferred: ${err.message}")
            }
        }
    }

    override fun load(webView: WebView) {
        super.load(webView)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                activity,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    1001
                )
            }
        }
    }

    private fun ensureControllerFuture(): ListenableFuture<MediaController> {
        val existing = controllerFuture
        if (existing != null) {
            if (existing.isDone) {
                try {
                    existing.get()
                    return existing
                } catch (_: Exception) {
                    MediaController.releaseFuture(existing)
                    controllerFuture = null
                }
            } else {
                return existing
            }
        }

        val appContext = activity.applicationContext
        val sessionToken = SessionToken(
            appContext,
            ComponentName(appContext, PlaybackService::class.java)
        )
        val future = MediaController.Builder(appContext, sessionToken).buildAsync()
        controllerFuture = future
        return future
    }

    private fun withController(invoke: Invoke, action: (MediaController) -> Unit) {
        mainHandler.post {
            if (isDestroyed) {
                invoke.reject("AudioPlugin has been destroyed")
                return@post
            }
            val future = ensureControllerFuture()
            if (future.isDone) {
                dispatchToController(future, invoke, action)
            } else {
                future.addListener(
                    { dispatchToController(future, invoke, action) },
                    mainExecutor
                )
            }
        }
    }

    private fun dispatchToController(
        future: ListenableFuture<MediaController>,
        invoke: Invoke,
        action: (MediaController) -> Unit
    ) {
        val controller = try {
            future.get()
        } catch (e: Exception) {
            if (controllerFuture === future) {
                controllerFuture = null
            }
            invoke.reject("Failed to connect to PlaybackService: ${e.message}", e)
            return
        }

        try {
            action(controller)
        } catch (e: Exception) {
            invoke.reject("Audio playback command failed: ${e.message}", e)
        }
    }

    private fun ensureYtDlpInitialized() {
        if (!ytdlpInitialized) {
            synchronized(ytdlpLock) {
                if (!ytdlpInitialized) {
                    YoutubeDL.getInstance().init(activity.applicationContext)
                    ytdlpInitialized = true
                }
            }
        }
    }

    @Command
    fun loadAndPlay(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(LoadTrackArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid loadAndPlay arguments: ${e.message}", e)
            return
        }

        val url = args.url?.takeIf { it.isNotBlank() }
        if (url == null) {
            invoke.reject("loadAndPlay requires a non-empty url")
            return
        }

        PlaybackBridgeState.lastError.set(null)
        PlaybackBridgeState.autoRetryCount.set(0)

        val mediaUri = if (url.startsWith("file://")) {
            val path = Uri.parse(url).path
            val file = path?.takeIf { it.isNotBlank() }?.let { File(it) }
            if (file == null || !file.exists()) {
                invoke.reject("Downloaded file missing")
                return
            }
            Uri.fromFile(file)
        } else {
            Uri.parse(url)
        }

        StreamHeadersStore.setHeaders(args.headers)

        val metadataBuilder = MediaMetadata.Builder()
            .setTitle(args.title ?: "")
            .setArtist(args.artist ?: "")

        args.album?.takeIf { it.isNotBlank() }?.let { metadataBuilder.setAlbumTitle(it) }
        args.artworkUrl?.takeIf { it.isNotBlank() }?.let { artwork ->
            metadataBuilder.setArtworkUri(Uri.parse(artwork))
        }

        val itemBuilder = MediaItem.Builder()
            .setMediaId(url)
            .setUri(mediaUri)
            .setMediaMetadata(metadataBuilder.build())

        val normalizedMime = args.mimeType?.substringBefore(';')?.trim()?.takeIf { it.isNotBlank() }
        normalizedMime?.let { itemBuilder.setMimeType(it) }
        val mediaItem = itemBuilder.build()

        withController(invoke) { controller ->
            runCatching { controller.stop() }
            controller.clearMediaItems()
            controller.setMediaItem(mediaItem)
            controller.prepare()
            controller.play()
            invoke.resolve()
        }
    }

    @Command
    fun pause(invoke: Invoke) {
        withController(invoke) { controller ->
            controller.pause()
            invoke.resolve()
        }
    }

    @Command
    fun resume(invoke: Invoke) {
        withController(invoke) { controller ->
            if (controller.playbackState == Player.STATE_IDLE && controller.mediaItemCount > 0) {
                controller.prepare()
            }
            controller.play()
            invoke.resolve()
        }
    }

    @Command
    fun seek(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(SeekArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid seek arguments: ${e.message}", e)
            return
        }

        val targetMs = args.positionMs.coerceAtLeast(0L)
        withController(invoke) { controller ->
            controller.seekTo(targetMs)
            invoke.resolve()
        }
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(VolumeArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setVolume arguments: ${e.message}", e)
            return
        }

        val clampedVolume = args.volume.coerceIn(0.0f, 1.0f)
        withController(invoke) { controller ->
            controller.volume = clampedVolume
            invoke.resolve()
        }
    }

    @Command
    fun setPlaybackSpeed(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(SpeedArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setPlaybackSpeed arguments: ${e.message}", e)
            return
        }

        val clampedSpeed = args.speed.coerceIn(0.5f, 2.0f)
        withController(invoke) { controller ->
            controller.setPlaybackSpeed(clampedSpeed)
            invoke.resolve()
        }
    }

    @Command
    fun setNormalization(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(NormalizationArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setNormalization arguments: ${e.message}", e)
            return
        }

        PlaybackBridgeState.setNormalization(args.enabled)
        invoke.resolve()
    }

    @Command
    fun setSkipSilence(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BooleanToggleArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setSkipSilence arguments: ${e.message}", e)
            return
        }

        mainHandler.post {
            if (isDestroyed) {
                invoke.reject("AudioPlugin has been destroyed")
                return@post
            }
            PlaybackBridgeState.applySkipSilence(args.enabled)
            invoke.resolve()
        }
    }

    @Command
    fun setPauseOnMute(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BooleanToggleArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setPauseOnMute arguments: ${e.message}", e)
            return
        }

        PlaybackBridgeState.pauseOnMuteEnabled.set(args.enabled)
        invoke.resolve()
    }

    @Command
    fun setResumeOnBluetooth(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BooleanToggleArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setResumeOnBluetooth arguments: ${e.message}", e)
            return
        }

        PlaybackBridgeState.resumeOnBluetoothEnabled.set(args.enabled)
        invoke.resolve()
    }

    @Command
    fun listAudioDevices(invoke: Invoke) {
        val audioManager = activity.applicationContext.getSystemService(AudioManager::class.java)
        if (audioManager == null) {
            invoke.reject("AudioManager is unavailable")
            return
        }

        val activeId = PlaybackBridgeState.preferredAudioDeviceId.get()
        val devicesArray = JSONArray()

        val defaultDevice = JSObject().apply {
            put("id", "")
            put("name", "System Default")
            put("kind", "default")
            put("isDefault", true)
            put("isActive", activeId.isNullOrEmpty())
        }
        devicesArray.put(defaultDevice)

        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            .sortedBy { audioDevicePriority(it.type) }
        val seenKeys = HashSet<String>()

        for (device in outputs) {
            if (!device.isSink) continue
            val kind = audioDeviceKind(device.type) ?: continue
            val rawName = device.productName?.toString()?.trim().orEmpty()
            val name = rawName.ifEmpty { defaultDeviceNameForKind(kind) }
            val dedupKey = "$kind|${name.lowercase()}"
            if (!seenKeys.add(dedupKey)) continue

            val id = device.id.toString()
            val obj = JSObject().apply {
                put("id", id)
                put("name", name)
                put("kind", kind)
                put("isDefault", false)
                put("isActive", !activeId.isNullOrEmpty() && activeId == id)
            }
            devicesArray.put(obj)
        }

        val result = JSObject()
        result.put("devices", devicesArray)
        invoke.resolve(result)
    }

    @Command
    fun setAudioDevice(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(AudioDeviceArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid setAudioDevice arguments: ${e.message}", e)
            return
        }

        val deviceId = args.deviceId?.trim()?.takeIf { it.isNotEmpty() }
        PlaybackBridgeState.applyPreferredDevice(activity.applicationContext, deviceId)
        invoke.resolve()
    }

    private fun audioDeviceKind(type: Int): String? {
        if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
            return "speaker"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE
        ) {
            return "speaker"
        }
        if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            type == AudioDeviceInfo.TYPE_LINE_ANALOG ||
            type == AudioDeviceInfo.TYPE_LINE_DIGITAL ||
            type == AudioDeviceInfo.TYPE_AUX_LINE
        ) {
            return "wired"
        }
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
        ) {
            return "bluetooth"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            (type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                type == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
                type == AudioDeviceInfo.TYPE_BLE_BROADCAST)
        ) {
            return "bluetooth"
        }
        if (type == AudioDeviceInfo.TYPE_USB_DEVICE ||
            type == AudioDeviceInfo.TYPE_USB_ACCESSORY
        ) {
            return "usb"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            type == AudioDeviceInfo.TYPE_USB_HEADSET
        ) {
            return "usb"
        }
        return null
    }

    private fun audioDevicePriority(type: Int): Int {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return 0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            (type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                type == AudioDeviceInfo.TYPE_BLE_SPEAKER)
        ) {
            return 1
        }
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return 2
        return 0
    }

    private fun defaultDeviceNameForKind(kind: String): String {
        return when (kind) {
            "speaker" -> "Speaker"
            "wired" -> "Wired Headphones"
            "bluetooth" -> "Bluetooth Audio"
            "usb" -> "USB Audio"
            else -> "Audio Output"
        }
    }

    @Command
    fun openEqualizer(invoke: Invoke) {
        val intent = Intent(AudioEffect.ACTION_DISPLAY_AUDIO_EFFECT_CONTROL_PANEL).apply {
            putExtra(AudioEffect.EXTRA_AUDIO_SESSION, PlaybackBridgeState.audioSessionId.get())
            putExtra(AudioEffect.EXTRA_PACKAGE_NAME, activity.packageName)
            putExtra(AudioEffect.EXTRA_CONTENT_TYPE, AudioEffect.CONTENT_TYPE_MUSIC)
        }

        try {
            activity.startActivityForResult(intent, 1002)
            invoke.resolve()
        } catch (_: ActivityNotFoundException) {
            invoke.reject("No system equalizer found on this device")
        } catch (e: Exception) {
            invoke.reject("Failed to open system equalizer: ${e.message}", e)
        }
    }

    @Command
    fun openBatteryOptimizationSettings(invoke: Invoke) {
        try {
            val intent = Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:${activity.packageName}")
            )
            activity.startActivity(intent)
            invoke.resolve()
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                activity.startActivity(fallback)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("Failed to open battery optimization settings: ${e.message}", e)
            }
        }
    }

    @Command
    fun openExternalUrl(invoke: Invoke) {
        val args = invoke.parseArgs(OpenUrlArgs::class.java)
        val url = args.url?.trim().orEmpty()
        if (!url.startsWith("https://")) {
            invoke.reject("Only https:// URLs are allowed")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to open external URL: ${e.message}", e)
        }
    }

    @Command
    fun stop(invoke: Invoke) {
        withController(invoke) { controller ->
            controller.stop()
            controller.clearMediaItems()
            invoke.resolve()
        }
    }

    @Command
    fun getPosition(invoke: Invoke) {
        withController(invoke) { controller ->
            val positionMs = controller.currentPosition.coerceAtLeast(0L)
            val rawDuration = controller.duration
            val durationMs = if (rawDuration == C.TIME_UNSET || rawDuration < 0L) 0L else rawDuration
            val playbackState = controller.playbackState
            val isPlaying = controller.isPlaying && playbackState == Player.STATE_READY
            val pendingAction = PlaybackBridgeState.pendingAction.getAndSet(null)

            val result = JSObject()
            result.put("positionMs", positionMs)
            result.put("durationMs", durationMs)
            result.put("isPlaying", isPlaying)
            result.put("ended", playbackState == Player.STATE_ENDED)
            result.put("playbackState", playbackState)
            result.put("pendingAction", pendingAction ?: JSONObject.NULL)
            invoke.resolve(result)
        }
    }

    @Command
    fun resolveViaYtDlp(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(YtDlpResolveArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid resolveViaYtDlp arguments: ${e.message}", e)
            return
        }

        val url = args.url?.takeIf { it.isNotBlank() }
        if (url == null) {
            invoke.reject("resolveViaYtDlp requires a non-empty url")
            return
        }
        val rawCookie = args.cookie?.trim()?.takeIf { it.isNotEmpty() }
        val isBackground = args.priority.equals("background", ignoreCase = true)

        if (!isBackground) {
            val mySeq = playbackSeq.incrementAndGet()
            playbackWorker.abortIfBusy()
            playbackExecutor.execute {
                if (playbackSeq.get() != mySeq || isDestroyed) {
                    invoke.reject("Playback stream resolution superseded")
                    return@execute
                }
                try {
                    ensureYtDlpInitialized()
                    val result = resolveWithWorkerOrFallback(
                        worker = playbackWorker,
                        url = url,
                        rawCookie = rawCookie,
                        isStillRelevant = { playbackSeq.get() == mySeq && !isDestroyed },
                    )
                    if (playbackSeq.get() != mySeq || isDestroyed) {
                        invoke.reject("Playback stream resolution superseded")
                    } else {
                        invoke.resolve(result)
                    }
                } catch (e: Exception) {
                    if (playbackSeq.get() != mySeq) {
                        invoke.reject("Playback stream resolution superseded")
                    } else {
                        val concise = summarizeYtDlpError(e.message)
                        invoke.reject("yt-dlp resolve failed: $concise", e)
                    }
                }
            }
        } else {
            backgroundExecutor.execute {
                if (isDestroyed) {
                    invoke.reject("AudioPlugin has been destroyed")
                    return@execute
                }
                val worker = backgroundWorkerPool.take()
                try {
                    ensureYtDlpInitialized()
                    val result = resolveWithWorkerOrFallback(
                        worker = worker,
                        url = url,
                        rawCookie = rawCookie,
                        isStillRelevant = { !isDestroyed },
                    )
                    invoke.resolve(result)
                } catch (e: Exception) {
                    val concise = summarizeYtDlpError(e.message)
                    invoke.reject("yt-dlp resolve failed: $concise", e)
                } finally {
                    backgroundWorkerPool.offer(worker)
                }
            }
        }
    }

    private fun resolveWithWorkerOrFallback(
        worker: YtDlpWorker,
        url: String,
        rawCookie: String?,
        isStillRelevant: () -> Boolean,
    ): JSObject {
        return try {
            val workerJson = worker.resolve(url, rawCookie)
            workerJsonToStreamResult(workerJson)
        } catch (extractErr: YtDlpExtractionException) {
            throw extractErr
        } catch (workerErr: Exception) {
            if (!isStillRelevant()) {
                throw workerErr
            }
            Log.w(
                "AudioPlugin",
                "YtDlpWorker[${worker.name}] failed (${workerErr.message}); falling back to CLI"
            )
            resolveViaYoutubeDLCli(url, rawCookie)
        }
    }

    private fun workerJsonToStreamResult(json: JSONObject): JSObject {
        val streamUrl = json.optString("url", "")
        if (streamUrl.isBlank()) {
            throw IllegalStateException("yt-dlp worker output missing stream url")
        }

        val result = JSObject()
        result.put("url", streamUrl)
        result.put("mimeType", json.optString("mimeType", "audio/mp4"))
        result.put("bitrate", json.optInt("bitrate", 128).coerceAtLeast(0))

        val rawHeaders = json.optJSONObject("headers")
        if (rawHeaders != null && rawHeaders.length() > 0) {
            val headersObj = JSObject()
            val keys = rawHeaders.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawHeaders.optString(key, "")
                if (value.isNotEmpty()) {
                    headersObj.put(key, value)
                }
            }
            if (headersObj.length() > 0) {
                result.put("headers", headersObj)
            }
        }
        return result
    }

    private fun resolveViaYoutubeDLCli(url: String, rawCookie: String?): JSObject {
        var cookieFile: File? = null
        try {
            val cacheDir = File(activity.cacheDir, "ytdlp-cache").apply { mkdirs() }
            val request = YoutubeDLRequest(url)
                .addOption("-f", "bestaudio/best")
                .addOption("--no-playlist")
                .addOption("--no-update")
                .addOption("--no-warnings")
                .addOption("--no-check-formats")
                .addOption("--skip-download")
                .addOption("--dump-single-json")
                .addOption("--cache-dir", cacheDir.absolutePath)

            if (!rawCookie.isNullOrEmpty()) {
                cookieFile = writeNetscapeCookieFile(rawCookie)
                request.addOption("--cookies", cookieFile.absolutePath)
            }

            val processResponse = YoutubeDL.getInstance().execute(request)
            val rawOut = processResponse.out.trim()
            if (rawOut.isEmpty()) {
                throw IllegalStateException(summarizeYtDlpError(processResponse.err))
            }

            val json = JSONObject(rawOut)
            val streamUrl = json.optString("url", "")
            if (streamUrl.isBlank()) {
                throw IllegalStateException("yt-dlp JSON output missing stream url")
            }

            val ext = json.optString("ext", "").lowercase()
            val acodec = json.optString("acodec", "").lowercase()
            val mimeType = when {
                ext == "webm" || acodec.contains("opus") -> "audio/webm"
                ext == "m4a" || ext == "mp4" || acodec.contains("aac") || acodec.contains("mp4a") -> "audio/mp4"
                else -> "audio/mp4"
            }

            val rawAbr = json.optDouble("abr", 128.0)
            val bitrate = if (rawAbr.isNaN()) 128 else rawAbr.toInt().coerceAtLeast(0)

            val result = JSObject()
            result.put("url", streamUrl)
            result.put("mimeType", mimeType)
            result.put("bitrate", bitrate)

            val rawHeaders = json.optJSONObject("http_headers")
            if (rawHeaders != null && rawHeaders.length() > 0) {
                val headersObj = JSObject()
                val keys = rawHeaders.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val value = rawHeaders.optString(key, "")
                    if (value.isNotEmpty()) {
                        headersObj.put(key, value)
                    }
                }
                if (headersObj.length() > 0) {
                    result.put("headers", headersObj)
                }
            }

            return result
        } finally {
            cookieFile?.let { file ->
                runCatching { file.delete() }
            }
        }
    }

    @Command
    fun signInYouTubeMusic(invoke: Invoke) {
        mainHandler.post {
            if (isDestroyed) {
                invoke.reject("AudioPlugin has been destroyed")
                return@post
            }

            YouTubeLoginBridge.start { cookie, error ->
                if (!cookie.isNullOrBlank()) {
                    val result = JSObject()
                    result.put("cookie", cookie)
                    invoke.resolve(result)
                } else {
                    invoke.reject(error ?: "Sign-in cancelled")
                }
            }

            try {
                val intent = Intent(activity, YouTubeLoginActivity::class.java)
                activity.startActivity(intent)
            } catch (e: Exception) {
                YouTubeLoginBridge.finishError("Failed to open YouTube sign-in: ${e.message}")
            }
        }
    }

    @Command
    fun clearYouTubeCookies(invoke: Invoke) {
        mainHandler.post {
            try {
                val manager = CookieManager.getInstance()
                manager.removeAllCookies {
                    manager.flush()
                    invoke.resolve()
                }
            } catch (e: Exception) {
                invoke.reject("Failed to clear YouTube cookies: ${e.message}", e)
            }
        }
    }

    private fun writeNetscapeCookieFile(rawCookie: String): File {
        val file = File.createTempFile("yt_cookies_", ".txt", activity.cacheDir)
        val sb = StringBuilder("# Netscape HTTP Cookie File\n")
        for (part in rawCookie.split(";")) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val name = part.substring(0, idx).trim()
            val value = part.substring(idx + 1).trim()
            if (name.isEmpty() || value.isEmpty()) continue
            sb.append(".youtube.com\tTRUE\t/\tTRUE\t0\t").append(name).append('\t').append(value).append('\n')
            sb.append(".music.youtube.com\tTRUE\t/\tTRUE\t0\t").append(name).append('\t').append(value).append('\n')
        }
        file.writeText(sb.toString())
        return file
    }

    private fun summarizeYtDlpError(raw: String?): String {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) {
            return "yt-dlp returned empty output"
        }
        val errorLine = text
            .lines()
            .map { it.trim() }
            .lastOrNull { it.startsWith("ERROR:") }
        return errorLine ?: text.lines().lastOrNull { it.isNotBlank() }?.trim() ?: text
    }

    companion object {
        private const val DOWNLOAD_CHANNEL_ID = "agmusic_downloads"
        private const val DOWNLOAD_NOTIFICATION_ID = 2001
    }

    private fun ensureDownloadNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = activity.getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(DOWNLOAD_CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    DOWNLOAD_CHANNEL_ID,
                    "Downloads",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Offline track and playlist download progress"
                    setShowBadge(false)
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    @Command
    fun updateDownloadNotification(invoke: Invoke) {
        val args = invoke.parseArgs(DownloadNotificationArgs::class.java)
        try {
            ensureDownloadNotificationChannel()
            val manager = NotificationManagerCompat.from(activity)
            val hasAny = args.activeCount > 0 || args.pausedCount > 0 || args.completedCount > 0 || args.failedCount > 0
            if (args.dismiss || !hasAny) {
                manager.cancel(DOWNLOAD_NOTIFICATION_ID)
                invoke.resolve()
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                invoke.resolve()
                return
            }

            val launchIntent = activity.packageManager
                .getLaunchIntentForPackage(activity.packageName)
                ?.apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
            val contentIntent = launchIntent?.let { intent ->
                val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                PendingIntent.getActivity(activity, DOWNLOAD_NOTIFICATION_ID, intent, flags)
            }

            val pct = args.progressPercent.coerceIn(0, 100)
            val builder = NotificationCompat.Builder(activity, DOWNLOAD_CHANNEL_ID)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
            if (contentIntent != null) {
                builder.setContentIntent(contentIntent)
            }

            val customIcon = activity.resources.getIdentifier("ic_stat_vesper", "drawable", activity.packageName)
            val activeIcon = if (customIcon != 0) customIcon else android.R.drawable.stat_sys_download
            val pausedIcon = if (customIcon != 0) customIcon else android.R.drawable.ic_media_pause
            val doneIcon = if (customIcon != 0) customIcon else android.R.drawable.stat_sys_download_done

            if (args.activeCount > 0) {
                val plural = if (args.activeCount == 1) "" else "s"
                builder
                    .setSmallIcon(activeIcon)
                    .setContentTitle("Downloading ${args.activeCount} track$plural ($pct%)")
                    .setContentText(args.currentTitle ?: "Preparing download...")
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setProgress(100, pct, pct == 0)
            } else if (args.pausedCount > 0) {
                val plural = if (args.pausedCount == 1) "" else "s"
                builder
                    .setSmallIcon(pausedIcon)
                    .setContentTitle("Downloads paused (${args.pausedCount} track$plural remaining)")
                    .setContentText("Tap to open AGMusic and resume")
                    .setOngoing(false)
                    .setAutoCancel(true)
                    .setProgress(100, pct, false)
            } else {
                val plural = if (args.completedCount == 1) "" else "s"
                val title = if (args.failedCount > 0) {
                    "Downloads finished (${args.failedCount} failed)"
                } else {
                    "Downloads complete"
                }
                builder
                    .setSmallIcon(doneIcon)
                    .setContentTitle(title)
                    .setContentText("${args.completedCount} track$plural ready offline")
                    .setOngoing(false)
                    .setAutoCancel(true)
                    .setProgress(0, 0, false)
            }

            manager.notify(DOWNLOAD_NOTIFICATION_ID, builder.build())
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }
        invoke.resolve()
    }

    @Command
    fun importLocalFolder(invoke: Invoke) {
        val args = runCatching { invoke.parseArgs(ImportLocalFolderArgs::class.java) }.getOrNull()
        val destDirPath = args?.downloadsDir?.takeIf { it.isNotBlank() }
            ?: File(activity.filesDir.parentFile ?: activity.filesDir, "downloads").absolutePath

        mainHandler.post {
            if (isDestroyed) {
                invoke.reject("AudioPlugin has been destroyed")
                return@post
            }

            FolderPickerBridge.start { treeUri, error ->
                if (treeUri == null) {
                    invoke.reject(error ?: "Folder selection cancelled")
                    return@start
                }
                maintenanceExecutor.execute {
                    try {
                        val payload = scanAndImportSafFolder(treeUri, File(destDirPath))
                        invoke.resolve(payload)
                    } catch (e: Exception) {
                        invoke.reject(e.message ?: "Failed to import audio folder", e)
                    }
                }
            }

            try {
                val intent = Intent(activity, FolderPickerActivity::class.java)
                activity.startActivity(intent)
            } catch (e: Exception) {
                FolderPickerBridge.finishError("Failed to open folder picker: ${e.message}")
            }
        }
    }

    private data class SafDocEntry(
        val docId: String,
        val uri: Uri,
        val displayName: String,
        val mimeType: String,
        val sizeBytes: Long,
        val orderNum: Int,
        val dupPrefix: Int?,
        val cleanStem: String,
    )

    private fun scanAndImportSafFolder(treeUri: Uri, destDir: File): JSObject {
        val resolver = activity.contentResolver
        val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val folderName = querySafDisplayName(resolver, treeUri, treeDocId)
            ?: treeDocId.substringAfterLast(':').substringAfterLast('/').ifBlank { "Imported Folder" }

        val supportedExts = setOf("m4a", "mp3", "flac", "ogg", "opus", "wav", "webm", "aac")
        val rawDocs = ArrayList<SafDocEntry>()
        val subFolders = ArrayList<String>()

        fun enumerateDir(parentDocId: String, collectSubDirs: Boolean) {
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
            val projection = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE
            )
            resolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                val idCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val sizeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)

                while (cursor.moveToNext()) {
                    if (idCol < 0 || nameCol < 0) continue
                    val docId = cursor.getString(idCol) ?: continue
                    val displayName = cursor.getString(nameCol) ?: continue
                    if (displayName.startsWith(".")) continue
                    val mime = if (mimeCol >= 0) cursor.getString(mimeCol).orEmpty() else ""
                    val size = if (sizeCol >= 0 && !cursor.isNull(sizeCol)) cursor.getLong(sizeCol) else 0L

                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                        if (collectSubDirs) {
                            subFolders.add(docId)
                        }
                        continue
                    }

                    val ext = displayName.substringAfterLast('.', "").lowercase()
                    if (!supportedExts.contains(ext) && !mime.lowercase().startsWith("audio/")) {
                        continue
                    }

                    val stem = displayName.substringBeforeLast('.')
                    val dupMatch = Regex("^([12])\\s+(\\d+)\\s+(.+)$").find(stem.trim())
                    val ordMatch = Regex("^(\\d+)\\s+(.+)$").find(stem.trim())
                    val dupPrefix = dupMatch?.groupValues?.get(1)?.toIntOrNull()
                    val orderNum = dupMatch?.groupValues?.get(2)?.toIntOrNull()
                        ?: ordMatch?.groupValues?.get(1)?.toIntOrNull()
                        ?: Int.MAX_VALUE
                    val cleanStem = dupMatch?.groupValues?.get(3)?.trim()
                        ?: ordMatch?.groupValues?.get(2)?.trim()
                        ?: stem.trim()

                    rawDocs.add(
                        SafDocEntry(
                            docId = docId,
                            uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId),
                            displayName = displayName,
                            mimeType = mime,
                            sizeBytes = size.coerceAtLeast(0L),
                            orderNum = orderNum,
                            dupPrefix = dupPrefix,
                            cleanStem = cleanStem,
                        )
                    )
                }
            }
        }

        enumerateDir(treeDocId, collectSubDirs = true)
        if (rawDocs.isEmpty() && subFolders.isNotEmpty()) {
            for (subDocId in subFolders) {
                enumerateDir(subDocId, collectSubDirs = false)
            }
        }

        val canonicalKeys = HashSet<String>()
        for (doc in rawDocs) {
            if (doc.dupPrefix == null) {
                canonicalKeys.add("${doc.orderNum}|${foldForMatch(doc.cleanStem)}")
            }
        }

        val sortedDocs = rawDocs
            .filter { doc ->
                doc.dupPrefix == null || !canonicalKeys.contains("${doc.orderNum}|${foldForMatch(doc.cleanStem)}")
            }
            .sortedWith(compareBy<SafDocEntry> { it.orderNum }.thenBy { it.displayName.lowercase() })

        if (sortedDocs.isEmpty()) {
            throw IllegalStateException("No supported audio files found in selected folder")
        }

        if (!destDir.exists()) {
            destDir.mkdirs()
        }

        val tracksArray = JSONArray()
        val seenMetaKeys = HashSet<String>()

        for (doc in sortedDocs) {
            val ext = doc.displayName.substringAfterLast('.', "").lowercase()
                .ifBlank { extensionFromMimeLocal(doc.mimeType) }
            val fileHash = sha1Hex16("${doc.displayName}|${doc.sizeBytes}")
            val trackId = "local_$fileHash"
            val destFile = File(destDir, "local_${trackId}.$ext")

            val actualSize = if (destFile.exists() && doc.sizeBytes > 0L && destFile.length() == doc.sizeBytes) {
                destFile.length()
            } else {
                val input = resolver.openInputStream(doc.uri)
                    ?: throw IllegalStateException("Unable to read ${doc.displayName}")
                val tempFile = File(destDir, "${destFile.name}.tmp")
                var copiedBytes = 0L
                input.use { src ->
                    FileOutputStream(tempFile).use { dst ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = src.read(buffer)
                            if (read < 0) break
                            dst.write(buffer, 0, read)
                            copiedBytes += read
                        }
                    }
                }
                if (destFile.exists()) {
                    destFile.delete()
                }
                if (!tempFile.renameTo(destFile)) {
                    tempFile.copyTo(destFile, overwrite = true)
                    tempFile.delete()
                }
                copiedBytes
            }

            val meta = extractLocalAudioMeta(destFile, doc.cleanStem, ext, doc.mimeType)
            val dedupKey = "${foldForMatch(meta.title)}|${foldForMatch(meta.artists.joinToString(","))}"
            if (!seenMetaKeys.add(dedupKey)) {
                continue
            }

            val item = JSObject()
            item.put("id", trackId)
            item.put("title", meta.title)
            val artistsArr = JSONArray()
            meta.artists.forEach { artistsArr.put(it) }
            item.put("artists", artistsArr)
            item.put("album", meta.album ?: JSONObject.NULL)
            item.put("durationMs", meta.durationMs)
            item.put("filePath", destFile.absolutePath)
            item.put("mimeType", meta.mimeType)
            item.put("bitrate", meta.bitrate)
            item.put("fileSize", actualSize)
            tracksArray.put(item)
        }

        if (tracksArray.length() == 0) {
            throw IllegalStateException("No playable audio tracks imported from folder")
        }

        val result = JSObject()
        result.put("folderName", folderName)
        result.put("tracks", tracksArray)
        return result
    }

    private fun querySafDisplayName(
        resolver: android.content.ContentResolver,
        treeUri: Uri,
        docId: String,
    ): String? {
        return runCatching {
            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
            resolver.query(
                docUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) {
                    cursor.getString(0)?.takeIf { it.isNotBlank() }
                } else {
                    null
                }
            }
        }.getOrNull()
    }

    private data class ExtractedLocalMeta(
        val title: String,
        val artists: List<String>,
        val album: String?,
        val durationMs: Long,
        val mimeType: String,
        val bitrate: Int,
    )

    private fun extractLocalAudioMeta(
        file: File,
        cleanStem: String,
        ext: String,
        fallbackDocMime: String,
    ): ExtractedLocalMeta {
        val retriever = MediaMetadataRetriever()
        var rawTitle: String? = null
        var rawArtist: String? = null
        var rawAlbum: String? = null
        var durationMs = 0L
        var bitrateKbps = 128
        var retrieverMime: String? = null

        try {
            retriever.setDataSource(file.absolutePath)
            rawTitle = sanitizeTag(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE))
            rawArtist = sanitizeTag(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST))
                ?: sanitizeTag(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST))
            rawAlbum = sanitizeTag(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM))
            durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
            val rawBps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()
            if (rawBps != null && rawBps > 0L) {
                bitrateKbps = ((rawBps + 500L) / 1000L).toInt().coerceAtLeast(1)
            }
            retrieverMime = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
                ?.trim()?.takeIf { it.startsWith("audio/") }
        } catch (e: Exception) {
            Log.w("AudioPlugin", "MediaMetadataRetriever failed for ${file.name}: ${e.message}")
        } finally {
            runCatching { retriever.release() }
        }

        val (inferredTitle, inferredArtists) = inferTitleArtistFromStem(cleanStem)
        val finalTitle = rawTitle ?: inferredTitle
        val finalArtists = when {
            rawArtist != null -> rawArtist.split(",", ";")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .ifEmpty { listOf(rawArtist) }
            inferredArtists.isNotEmpty() -> inferredArtists
            else -> listOf("Unknown Artist")
        }

        val mime = retrieverMime
            ?: mimeTypeFromExtLocal(ext).ifBlank { fallbackDocMime.ifBlank { "audio/mp4" } }

        return ExtractedLocalMeta(
            title = finalTitle,
            artists = finalArtists,
            album = rawAlbum,
            durationMs = durationMs,
            mimeType = mime,
            bitrate = bitrateKbps,
        )
    }

    private fun sanitizeTag(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val lower = trimmed.lowercase()
        if (lower == "null" || lower == "none" || lower == "unknown" || lower == "<unknown>") {
            return null
        }
        return trimmed
    }

    private fun inferTitleArtistFromStem(cleanStem: String): Pair<String, List<String>> {
        val idx = cleanStem.indexOf(" - ")
        if (idx > 0) {
            val left = cleanStem.substring(0, idx).trim()
            val right = cleanStem.substring(idx + 3).trim()
            if (left.isNotEmpty() && right.isNotEmpty()) {
                val artists = left.split(Regex(",|&|\\bfeat\\.?\\b|\\bft\\.?\\b", RegexOption.IGNORE_CASE))
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                return Pair(right, artists)
            }
        }
        return Pair(cleanStem.ifBlank { "Untitled Track" }, emptyList())
    }

    private fun foldForMatch(text: String): String {
        val nfkc = Normalizer.normalize(text, Normalizer.Form.NFKC)
        val nfkd = Normalizer.normalize(nfkc, Normalizer.Form.NFKD)
        val noMarks = Regex("\\p{Mn}+").replace(nfkd, "")
        return noMarks.lowercase().replace(Regex("[^a-z0-9]+"), " ").trim()
    }

    private fun sha1Hex16(input: String): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(16)
    }

    private fun extensionFromMimeLocal(mime: String): String {
        val m = mime.lowercase()
        return when {
            m.contains("flac") -> "flac"
            m.contains("mpeg") || m.contains("mp3") -> "mp3"
            m.contains("ogg") || m.contains("opus") -> "ogg"
            m.contains("wav") -> "wav"
            m.contains("webm") -> "webm"
            else -> "m4a"
        }
    }

    private fun mimeTypeFromExtLocal(ext: String): String {
        return when (ext.lowercase()) {
            "m4a", "aac", "mp4" -> "audio/mp4"
            "mp3" -> "audio/mpeg"
            "flac" -> "audio/flac"
            "ogg", "opus" -> "audio/ogg"
            "wav" -> "audio/wav"
            "webm" -> "audio/webm"
            else -> "audio/mp4"
        }
    }

    @Command
    fun installApk(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(InstallApkArgs::class.java)
        } catch (e: Exception) {
            invoke.reject("Invalid installApk arguments: ${e.message}", e)
            return
        }

        val path = args.apkPath?.trim().orEmpty()
        if (path.isEmpty()) {
            invoke.reject("installApk requires a non-empty apkPath")
            return
        }

        val apkFile = File(path)
        if (!apkFile.exists() || !apkFile.isFile) {
            invoke.reject("Update APK file not found at $path")
            return
        }

        mainHandler.post {
            if (isDestroyed) {
                invoke.reject("AudioPlugin has been destroyed")
                return@post
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !activity.packageManager.canRequestPackageInstalls()
                ) {
                    val permIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    activity.startActivity(permIntent)
                    val res = JSObject()
                    res.put("status", "PERMISSION_REQUIRED")
                    invoke.resolve(res)
                    return@post
                }

                val apkUri = FileProvider.getUriForFile(
                    activity,
                    "${activity.packageName}.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(apkUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.startActivity(installIntent)
                val res = JSObject()
                res.put("status", "INSTALLER_LAUNCHED")
                invoke.resolve(res)
            } catch (e: Exception) {
                invoke.reject("Failed to launch APK installer: ${e.message}", e)
            }
        }
    }

    @Command
    fun updateYtDlp(invoke: Invoke) {
        maintenanceExecutor.execute {
            try {
                ensureYtDlpInitialized()
                val status = YoutubeDL.getInstance().updateYoutubeDL(
                    activity.applicationContext,
                    YoutubeDL.UpdateChannel.STABLE
                )
                if (status == YoutubeDL.UpdateStatus.DONE) {
                    playbackWorker.restart()
                    backgroundWorkerPool.forEach { it.restart() }
                    runCatching {
                        File(activity.cacheDir, "ytdlp-cache").deleteRecursively()
                    }
                }
                val result = JSObject()
                result.put("status", status?.name ?: "ALREADY_UP_TO_DATE")
                invoke.resolve(result)
            } catch (e: Exception) {
                invoke.reject("yt-dlp update failed: ${e.message}", e)
            }
        }
    }

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onDestroy() {
        mainExecutor.execute {
            isDestroyed = true
            controllerFuture?.let { MediaController.releaseFuture(it) }
            controllerFuture = null
        }
        playbackWorker.shutdown()
        backgroundWorkerPool.forEach { it.shutdown() }
        playbackExecutor.shutdownNow()
        backgroundExecutor.shutdownNow()
        maintenanceExecutor.shutdownNow()
        super.onDestroy()
    }
}
