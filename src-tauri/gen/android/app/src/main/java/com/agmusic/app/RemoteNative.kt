package com.agmusic.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.webkit.JavascriptInterface
import org.json.JSONObject

/** Persisted summary of the desktop's now-playing state, shared by the notification and the widget. */
object RemoteState {
  private const val PREFS = "vesper_remote_native"

  fun save(ctx: Context, json: String) {
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("state", json).apply()
  }

  fun load(ctx: Context): JSONObject {
    val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("state", null)
    return try { if (raw == null) JSONObject() else JSONObject(raw) } catch (e: Exception) { JSONObject() }
  }
}

const val ACTION_TOGGLE = "com.agmusic.app.REMOTE_TOGGLE"
const val ACTION_NEXT = "com.agmusic.app.REMOTE_NEXT"
const val ACTION_PREV = "com.agmusic.app.REMOTE_PREV"

fun remoteActionIntent(ctx: Context, action: String, requestCode: Int): PendingIntent {
  val intent = Intent(ctx, RemoteControlReceiver::class.java).setAction(action)
  return PendingIntent.getBroadcast(
    ctx, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )
}

/** Media-style notification (lock screen and shade) that controls the paired desktop. */
object RemoteNotification {
  private const val CHANNEL = "vesper_remote"
  private const val ID = 4782

  fun refresh(ctx: Context) {
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val s = RemoteState.load(ctx)
    if (!s.optBoolean("connected", false)) {
      nm.cancel(ID)
      return
    }
    if (Build.VERSION.SDK_INT >= 26) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL, "Desktop remote", NotificationManager.IMPORTANCE_LOW)
      )
    }
    val playing = s.optBoolean("playing", false)
    @Suppress("DEPRECATION")
    val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, CHANNEL) else Notification.Builder(ctx)
    fun action(icon: Int, label: String, act: String, code: Int) =
      Notification.Action.Builder(Icon.createWithResource(ctx, icon), label, remoteActionIntent(ctx, act, code)).build()
    val open = PendingIntent.getActivity(
      ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_IMMUTABLE
    )
    val title = s.optString("title").ifEmpty { "Nothing playing" }
    val host = s.optString("host").ifEmpty { "your computer" }
    b.setSmallIcon(R.drawable.ic_stat_vesper)
      .setContentTitle(title)
      .setContentText(s.optString("artist").ifEmpty { "Playing on $host" })
      .setSubText(host)
      .setContentIntent(open)
      .setOngoing(playing)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(action(android.R.drawable.ic_media_previous, "Previous", ACTION_PREV, 1))
      .addAction(
        if (playing) action(android.R.drawable.ic_media_pause, "Pause", ACTION_TOGGLE, 2)
        else action(android.R.drawable.ic_media_play, "Play", ACTION_TOGGLE, 2)
      )
      .addAction(action(android.R.drawable.ic_media_next, "Next", ACTION_NEXT, 3))
      .setStyle(Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2))
    try {
      nm.notify(ID, b.build())
    } catch (e: SecurityException) {
      // POST_NOTIFICATIONS not granted
    }
  }
}

/** Receives notification and widget button presses and forwards them to the WebView. */
class RemoteControlReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val name = when (intent.action) {
      ACTION_TOGGLE -> "toggle"
      ACTION_NEXT -> "next"
      ACTION_PREV -> "prev"
      else -> return
    }
    MainActivity.sendRemoteCommand(name)
  }
}

/** Exposed to JS as `window.VesperRemoteNative`. */
class RemoteBridge(private val ctx: Context) {
  @JavascriptInterface
  fun update(json: String) {
    RemoteState.save(ctx, json)
    RemoteNotification.refresh(ctx)
    val mgr = AppWidgetManager.getInstance(ctx)
    val ids = mgr.getAppWidgetIds(ComponentName(ctx, RemoteWidgetProvider::class.java))
    if (ids.isNotEmpty()) {
      RemoteWidgetProvider.render(ctx, mgr, ids)
    }
  }

  @JavascriptInterface
  fun setCaptureVolumeKeys(capture: Boolean) {
    MainActivity.captureVolumeKeys = capture
  }
}
