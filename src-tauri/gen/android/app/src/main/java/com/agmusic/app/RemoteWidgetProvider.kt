package com.agmusic.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

/** Home-screen widget: shows the desktop's current track with previous / play-pause / next buttons. */
class RemoteWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    render(context, manager, ids)
  }

  companion object {
    fun render(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
      val s = RemoteState.load(ctx)
      val connected = s.optBoolean("connected", false)
      val playing = s.optBoolean("playing", false)
      val views = RemoteViews(ctx.packageName, R.layout.widget_remote)
      views.setTextViewText(
        R.id.widget_title,
        if (!connected) "Desktop offline" else s.optString("title").ifEmpty { "Nothing playing" }
      )
      views.setTextViewText(
        R.id.widget_subtitle,
        if (!connected) "Open Vesper to reconnect" else s.optString("artist").ifEmpty { s.optString("host") }
      )
      views.setImageViewResource(
        R.id.widget_toggle,
        if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
      )
      views.setOnClickPendingIntent(R.id.widget_prev, remoteActionIntent(ctx, ACTION_PREV, 11))
      views.setOnClickPendingIntent(R.id.widget_toggle, remoteActionIntent(ctx, ACTION_TOGGLE, 12))
      views.setOnClickPendingIntent(R.id.widget_next, remoteActionIntent(ctx, ACTION_NEXT, 13))
      val open = PendingIntent.getActivity(
        ctx, 10, Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
      )
      views.setOnClickPendingIntent(R.id.widget_text, open)
      for (id in ids) {
        manager.updateAppWidget(id, views)
      }
    }
  }
}
