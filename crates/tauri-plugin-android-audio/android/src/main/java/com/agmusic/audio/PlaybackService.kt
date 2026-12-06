package com.agmusic.audio

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.audiofx.LoudnessEnhancer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

private const val TAG = "AGMusicPlayback"
private const val YOUTUBE_CHUNK_BYTES = 2_097_152L
private const val LOUDNESS_TARGET_GAIN_MB = 400

/**
 * Thread-safe store holding custom HTTP request headers for the active media stream.
 */
object StreamHeadersStore {
    private val headers = ConcurrentHashMap<String, String>()

    /** Replaces the active header map atomically relative to concurrent readers. */
    @Synchronized
    fun setHeaders(newHeaders: Map<String, String>?) {
        headers.clear()
        if (!newHeaders.isNullOrEmpty()) {
            headers.putAll(newHeaders)
        }
    }

    /** Returns an immutable snapshot of the current HTTP headers. */
    @Synchronized
    fun snapshot(): Map<String, String> = HashMap(headers)
}

/**
 * Shared playback state bridged between [PlaybackService] and [AudioPlugin].
 */
object PlaybackBridgeState {
    val audioSessionId = AtomicInteger(C.AUDIO_SESSION_ID_UNSET)
    val pendingAction = AtomicReference<String?>(null)
    val lastError = AtomicReference<String?>(null)
    val autoRetryCount = AtomicInteger(0)
    val normalizationEnabled = AtomicBoolean(false)
    val skipSilenceEnabled = AtomicBoolean(false)
    val pauseOnMuteEnabled = AtomicBoolean(false)
    val resumeOnBluetoothEnabled = AtomicBoolean(false)
    val preferredAudioDeviceId = AtomicReference<String?>(null)

    @Volatile
    var activePlayer: ExoPlayer? = null
    private var loudnessEnhancer: LoudnessEnhancer? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    /** Updates silence skipping and applies it to the active [ExoPlayer] on the main looper. */
    @OptIn(UnstableApi::class)
    fun applySkipSilence(enabled: Boolean) {
        skipSilenceEnabled.set(enabled)
        runOnMainLooper {
            activePlayer?.skipSilenceEnabled = enabled
        }
    }

    /** Resolves and applies the preferred output [AudioDeviceInfo] (or system default) on the main looper. */
    fun applyPreferredDevice(context: Context, deviceId: String?) {
        val normalizedId = deviceId?.trim()?.takeIf { it.isNotEmpty() }
        preferredAudioDeviceId.set(normalizedId)
        val targetDevice = if (normalizedId == null) {
            null
        } else {
            val audioManager = context.getSystemService(AudioManager::class.java)
            audioManager?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                ?.firstOrNull { it.id.toString() == normalizedId }
        }
        runOnMainLooper {
            activePlayer?.setPreferredAudioDevice(targetDevice)
        }
    }

    private fun runOnMainLooper(action: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action()
        } else {
            mainHandler.post(action)
        }
    }

    /** Updates the active audio session ID and re-attaches [LoudnessEnhancer] if needed. */
    @Synchronized
    fun updateAudioSessionId(sessionId: Int) {
        audioSessionId.set(sessionId)
        try {
            loudnessEnhancer?.release()
        } catch (_: Exception) {
        }
        loudnessEnhancer = null

        if (sessionId != C.AUDIO_SESSION_ID_UNSET && sessionId > 0 && normalizationEnabled.get()) {
            try {
                val enhancer = LoudnessEnhancer(sessionId)
                enhancer.setTargetGain(LOUDNESS_TARGET_GAIN_MB)
                enhancer.enabled = true
                loudnessEnhancer = enhancer
            } catch (_: Exception) {
            }
        }
    }

    /** Enables or disables loudness normalization on the active audio session. */
    @Synchronized
    fun setNormalization(enabled: Boolean) {
        normalizationEnabled.set(enabled)
        if (enabled) {
            val sessionId = audioSessionId.get()
            if (sessionId != C.AUDIO_SESSION_ID_UNSET && sessionId > 0) {
                try {
                    val enhancer = loudnessEnhancer ?: LoudnessEnhancer(sessionId).also {
                        loudnessEnhancer = it
                    }
                    enhancer.setTargetGain(LOUDNESS_TARGET_GAIN_MB)
                    enhancer.enabled = true
                } catch (_: Exception) {
                }
            }
        } else {
            try {
                loudnessEnhancer?.enabled = false
            } catch (_: Exception) {
            }
        }
    }
}

/**
 * [BaseDataSource] wrapper that fetches `googlevideo.com` streams in 2 MiB `&range=`
 * chunks when `clen` is present and no `range=` parameter is already set, delegating
 * all other HTTP requests straight through to [upstream].
 */
@OptIn(UnstableApi::class)
private class YouTubeRangeDataSource(
    private val upstream: DefaultHttpDataSource
) : BaseDataSource(true) {

    private var isRangeMode = false
    private var opened = false
    private var isChunkOpen = false
    private var baseUri: Uri? = null
    private var clen: Long = 0L
    private var currentPos: Long = 0L
    private var endPos: Long = 0L
    private var chunkRemaining: Long = 0L
    private var chunkBytesRead: Long = 0L
    private var requestHeaders: Map<String, String> = emptyMap()

    override fun open(dataSpec: DataSpec): Long {
        isRangeMode = false
        isChunkOpen = false
        opened = false

        val uri = dataSpec.uri
        val host = uri.host?.lowercase().orEmpty()
        val parsedClen = uri.getQueryParameter("clen")?.toLongOrNull()
        val uriString = uri.toString()
        val hasRange = uriString.contains("&range=") || uriString.contains("?range=")

        if (!host.contains("googlevideo.com") || parsedClen == null || parsedClen <= 0L || hasRange) {
            transferInitializing(dataSpec)
            val length = upstream.open(dataSpec)
            opened = true
            transferStarted(dataSpec)
            return length
        }

        isRangeMode = true
        baseUri = uri
        clen = parsedClen
        currentPos = dataSpec.position.coerceAtLeast(0L)
        endPos = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            minOf(clen, currentPos + dataSpec.length)
        } else {
            clen
        }
        requestHeaders = dataSpec.httpRequestHeaders

        transferInitializing(dataSpec)
        if (currentPos < endPos) {
            openNextChunk()
        }
        opened = true
        transferStarted(dataSpec)
        return (endPos - currentPos).coerceAtLeast(0L)
    }

    override fun read(buffer: ByteArray, offset: Int, readLength: Int): Int {
        if (!isRangeMode) {
            val bytesRead = upstream.read(buffer, offset, readLength)
            if (bytesRead > 0) {
                bytesTransferred(bytesRead)
            }
            return bytesRead
        }

        if (readLength == 0) {
            return 0
        }

        while (true) {
            if (currentPos >= endPos) {
                return C.RESULT_END_OF_INPUT
            }

            if (!isChunkOpen || chunkRemaining <= 0L) {
                openNextChunk()
            }

            val toRead = minOf(readLength.toLong(), chunkRemaining).toInt()
            val bytesRead = try {
                upstream.read(buffer, offset, toRead)
            } catch (e: IOException) {
                closeChunk()
                if (currentPos < endPos) {
                    openNextChunk()
                    val retryToRead = minOf(readLength.toLong(), chunkRemaining).toInt()
                    upstream.read(buffer, offset, retryToRead)
                } else {
                    throw e
                }
            }
            if (bytesRead == C.RESULT_END_OF_INPUT) {
                val readFromChunk = chunkBytesRead
                closeChunk()
                if (readFromChunk > 0L && currentPos < endPos) {
                    openNextChunk()
                    continue
                }
                return C.RESULT_END_OF_INPUT
            }

            if (bytesRead > 0) {
                currentPos += bytesRead
                chunkRemaining -= bytesRead
                chunkBytesRead += bytesRead
                bytesTransferred(bytesRead)
                if (chunkRemaining <= 0L) {
                    closeChunk()
                }
            }
            return bytesRead
        }
    }

    override fun getUri(): Uri? {
        return if (isRangeMode) {
            upstream.uri ?: baseUri
        } else {
            upstream.uri
        }
    }

    override fun getResponseHeaders(): Map<String, List<String>> {
        return upstream.responseHeaders
    }

    override fun close() {
        try {
            if (isRangeMode) {
                closeChunk()
            } else {
                runCatching { upstream.close() }
            }
        } finally {
            baseUri = null
            requestHeaders = emptyMap()
            isRangeMode = false
            if (opened) {
                opened = false
                transferEnded()
            }
        }
    }

    private fun openNextChunk() {
        closeChunk()
        val uriStr = baseUri?.toString() ?: throw IOException("Missing base URI for chunked read")
        val chunkStart = currentPos
        val chunkEnd = minOf(chunkStart + YOUTUBE_CHUNK_BYTES - 1L, endPos - 1L)
        val separator = if (uriStr.contains("?")) "&" else "?"
        val chunkUri = Uri.parse("${uriStr}${separator}range=${chunkStart}-${chunkEnd}")
        val chunkSpec = DataSpec.Builder()
            .setUri(chunkUri)
            .setPosition(0L)
            .setLength(C.LENGTH_UNSET.toLong())
            .setHttpMethod(DataSpec.HTTP_METHOD_GET)
            .setHttpRequestHeaders(requestHeaders)
            .build()

        val retryDelaysMs = longArrayOf(250L, 700L)
        var lastException: IOException? = null
        for (attempt in 0..retryDelaysMs.size) {
            try {
                upstream.open(chunkSpec)
                chunkRemaining = (chunkEnd - chunkStart) + 1L
                chunkBytesRead = 0L
                isChunkOpen = true
                return
            } catch (e: IOException) {
                isChunkOpen = false
                chunkRemaining = 0L
                chunkBytesRead = 0L
                runCatching { upstream.close() }
                lastException = e
                if (attempt < retryDelaysMs.size) {
                    try {
                        Thread.sleep(retryDelaysMs[attempt])
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        throw e
                    }
                }
            }
        }
        throw lastException ?: IOException("Failed to open chunk")
    }

    private fun closeChunk() {
        if (isChunkOpen) {
            isChunkOpen = false
            chunkRemaining = 0L
            chunkBytesRead = 0L
            runCatching { upstream.close() }
        }
    }
}

/**
 * [DataSource.Factory] that applies the latest [StreamHeadersStore] headers and wraps HTTP
 * streams with [YouTubeRangeDataSource] while supporting local URIs via [DefaultDataSource].
 */
@OptIn(UnstableApi::class)
private class HeaderAwareDataSourceFactory(
    private val context: Context
) : DataSource.Factory {
    override fun createDataSource(): DataSource {
        val currentHeaders = StreamHeadersStore.snapshot()
        var userAgent: String? = null
        val requestProperties = LinkedHashMap<String, String>(currentHeaders.size)

        for ((key, value) in currentHeaders) {
            if (key.equals("User-Agent", ignoreCase = true)) {
                userAgent = value
            } else {
                requestProperties[key] = value
            }
        }

        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(20_000)
            .setUserAgent(userAgent)
            .setDefaultRequestProperties(requestProperties)

        val rangeAwareHttpFactory = DataSource.Factory {
            YouTubeRangeDataSource(httpFactory.createDataSource())
        }

        return DefaultDataSource.Factory(context, rangeAwareHttpFactory).createDataSource()
    }
}

/**
 * Background Media3 [MediaSessionService] hosting [ExoPlayer] and exposing a [MediaSession]
 * for lock-screen, notification, and Bluetooth media controls.
 */
class PlaybackService : MediaSessionService() {
    private var mediaSession: MediaSession? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var audioManager: AudioManager? = null
    private var audioDeviceCallback: AudioDeviceCallback? = null
    private var volumeReceiver: BroadcastReceiver? = null
    private var transitionWakeLock: PowerManager.WakeLock? = null
    @Volatile
    private var isServiceDestroyed = false

    private fun acquireTransitionWakeLock() {
        val powerManager = getSystemService(PowerManager::class.java) ?: return
        val lock = transitionWakeLock ?: powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "Vesper:TransitionWakeLock"
        ).apply {
            setReferenceCounted(false)
            transitionWakeLock = this
        }
        runCatching { lock.acquire(15_000L) }
    }

    private fun releaseTransitionWakeLock() {
        runCatching {
            transitionWakeLock?.let { lock ->
                if (lock.isHeld) {
                    lock.release()
                }
            }
        }
    }

    @OptIn(UnstableApi::class)
    override fun onCreate() {
        super.onCreate()
        isServiceDestroyed = false

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val dataSourceFactory = HeaderAwareDataSourceFactory(applicationContext)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(30_000, 120_000, 250, 1_500)
            .build()

        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .build()

        PlaybackBridgeState.activePlayer = player
        player.skipSilenceEnabled = PlaybackBridgeState.skipSilenceEnabled.get()
        PlaybackBridgeState.preferredAudioDeviceId.get()?.let { preferredId ->
            PlaybackBridgeState.applyPreferredDevice(applicationContext, preferredId)
        }
        PlaybackBridgeState.updateAudioSessionId(player.audioSessionId)

        val manager = getSystemService(AudioManager::class.java)
        audioManager = manager

        val deviceCallback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                val hasBluetoothOutput = addedDevices.any { device ->
                    device.isSink && isBluetoothAudioDevice(device.type)
                }
                if (hasBluetoothOutput && PlaybackBridgeState.resumeOnBluetoothEnabled.get()) {
                    mainHandler.post {
                        if (!isServiceDestroyed && player.mediaItemCount > 0 && !player.isPlaying) {
                            if (player.playbackState == Player.STATE_IDLE) {
                                player.prepare()
                            }
                            player.play()
                        }
                    }
                }
                val preferredId = PlaybackBridgeState.preferredAudioDeviceId.get()
                if (preferredId != null) {
                    PlaybackBridgeState.applyPreferredDevice(applicationContext, preferredId)
                }
            }
        }
        audioDeviceCallback = deviceCallback
        manager?.registerAudioDeviceCallback(deviceCallback, mainHandler)

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != "android.media.VOLUME_CHANGED_ACTION") return
                val streamType = intent.getIntExtra(
                    "android.media.EXTRA_VOLUME_STREAM_TYPE",
                    AudioManager.STREAM_MUSIC
                )
                if (streamType != AudioManager.STREAM_MUSIC) return
                val currentManager = audioManager ?: return
                if (PlaybackBridgeState.pauseOnMuteEnabled.get() &&
                    currentManager.getStreamVolume(AudioManager.STREAM_MUSIC) == 0
                ) {
                    mainHandler.post {
                        if (!isServiceDestroyed && player.isPlaying) {
                            player.pause()
                        }
                    }
                }
            }
        }
        volumeReceiver = receiver
        ContextCompat.registerReceiver(
            this,
            receiver,
            IntentFilter("android.media.VOLUME_CHANGED_ACTION"),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )

        player.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                Log.e(TAG, "ExoPlayer error: ${error.errorCodeName} - ${error.message}", error)
                val retryDelaysMs = longArrayOf(500L, 1_500L, 3_000L)
                val attempt = PlaybackBridgeState.autoRetryCount.getAndIncrement()
                if (attempt < retryDelaysMs.size) {
                    acquireTransitionWakeLock()
                    val delayMs = retryDelaysMs[attempt]
                    mainHandler.postDelayed({
                        if (!isServiceDestroyed) {
                            runCatching {
                                val pos = player.currentPosition.coerceAtLeast(0L)
                                player.seekTo(pos)
                                player.prepare()
                                player.playWhenReady = true
                            }
                        }
                    }, delayMs)
                } else {
                    PlaybackBridgeState.lastError.set(error.message ?: error.errorCodeName)
                    acquireTransitionWakeLock()
                    PlaybackBridgeState.pendingAction.set("reload")
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                Log.i(TAG, "Playback state changed: $playbackState, isPlaying=${player.isPlaying}")
                if (playbackState == Player.STATE_READY) {
                    PlaybackBridgeState.autoRetryCount.set(0)
                    PlaybackBridgeState.lastError.set(null)
                    releaseTransitionWakeLock()
                } else if (playbackState == Player.STATE_ENDED) {
                    acquireTransitionWakeLock()
                }
            }

            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                PlaybackBridgeState.updateAudioSessionId(audioSessionId)
            }
        })

        val forwardingPlayer = object : ForwardingPlayer(player) {
            override fun getAvailableCommands(): Player.Commands {
                return super.getAvailableCommands()
                    .buildUpon()
                    .addAll(
                        Player.COMMAND_PLAY_PAUSE,
                        Player.COMMAND_SEEK_TO_NEXT,
                        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                        Player.COMMAND_SEEK_TO_PREVIOUS,
                        Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM
                    )
                    .build()
            }

            override fun isCommandAvailable(command: Int): Boolean {
                return when (command) {
                    Player.COMMAND_PLAY_PAUSE,
                    Player.COMMAND_SEEK_TO_NEXT,
                    Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> true
                    else -> super.isCommandAvailable(command)
                }
            }

            private fun handlePlayOrRecover() {
                if (player.mediaItemCount == 0 ||
                    (player.playerError != null && PlaybackBridgeState.lastError.get() != null)
                ) {
                    acquireTransitionWakeLock()
                    PlaybackBridgeState.pendingAction.set("reload")
                    return
                }
                if (player.playerError != null || player.playbackState == Player.STATE_IDLE) {
                    PlaybackBridgeState.autoRetryCount.set(0)
                    player.seekTo(player.currentPosition.coerceAtLeast(0L))
                    player.prepare()
                } else if (player.playbackState == Player.STATE_ENDED) {
                    player.seekTo(0L)
                }
                super.play()
            }

            override fun play() {
                handlePlayOrRecover()
            }

            override fun setPlayWhenReady(playWhenReady: Boolean) {
                if (playWhenReady) {
                    handlePlayOrRecover()
                } else {
                    super.setPlayWhenReady(false)
                }
            }

            override fun seekToNext() {
                acquireTransitionWakeLock()
                PlaybackBridgeState.pendingAction.set("next")
            }

            override fun seekToNextMediaItem() {
                acquireTransitionWakeLock()
                PlaybackBridgeState.pendingAction.set("next")
            }

            override fun seekToPrevious() {
                acquireTransitionWakeLock()
                PlaybackBridgeState.pendingAction.set("prev")
            }

            override fun seekToPreviousMediaItem() {
                acquireTransitionWakeLock()
                PlaybackBridgeState.pendingAction.set("prev")
            }
        }

        val smallIconRes = resources.getIdentifier("ic_stat_vesper", "drawable", packageName)
        if (smallIconRes != 0) {
            val notificationProvider = DefaultMediaNotificationProvider.Builder(this).build()
            notificationProvider.setSmallIcon(smallIconRes)
            setMediaNotificationProvider(notificationProvider)
        }

        val sessionBuilder = MediaSession.Builder(this, forwardingPlayer)
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        if (launchIntent != null) {
            val launchPendingIntent = PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            sessionBuilder.setSessionActivity(launchPendingIntent)
        }
        mediaSession = sessionBuilder.build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player
        if (player == null || (!player.playWhenReady && !player.isPlaying) || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    private fun isBluetoothAudioDevice(type: Int): Boolean {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
            return true
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (type == AudioDeviceInfo.TYPE_BLE_HEADSET || type == AudioDeviceInfo.TYPE_BLE_SPEAKER) {
                return true
            }
        }
        return false
    }

    override fun onDestroy() {
        isServiceDestroyed = true
        mainHandler.removeCallbacksAndMessages(null)
        releaseTransitionWakeLock()
        transitionWakeLock = null
        audioDeviceCallback?.let { callback ->
            runCatching { audioManager?.unregisterAudioDeviceCallback(callback) }
            audioDeviceCallback = null
        }
        volumeReceiver?.let { receiver ->
            runCatching { unregisterReceiver(receiver) }
            volumeReceiver = null
        }
        audioManager = null
        PlaybackBridgeState.activePlayer = null
        PlaybackBridgeState.updateAudioSessionId(C.AUDIO_SESSION_ID_UNSET)
        mediaSession?.run {
            player.release()
            release()
            mediaSession = null
        }
        super.onDestroy()
    }
}
