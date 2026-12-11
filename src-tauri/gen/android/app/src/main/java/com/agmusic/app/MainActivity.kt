package com.agmusic.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  private var webViewRef: WeakReference<WebView>? = null

  companion object {
    private var sharedWebView: WeakReference<WebView>? = null

    /** True while the phone remote screen is open and connected: volume keys go to the desktop. */
    @Volatile
    var captureVolumeKeys = false

    private fun runJs(js: String) {
      val wv = sharedWebView?.get() ?: return
      wv.post { wv.evaluateJavascript(js, null) }
    }

    /** Notification / widget buttons: toggle, next or prev (fixed names only). */
    fun sendRemoteCommand(name: String) {
      if (name == "toggle" || name == "next" || name == "prev") {
        runJs("window.__agmusicRemoteCommand && window.__agmusicRemoteCommand('$name')")
      }
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val code = event.keyCode
    if (captureVolumeKeys && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
      if (event.action == KeyEvent.ACTION_DOWN) {
        val dir = if (code == KeyEvent.KEYCODE_VOLUME_UP) 1 else -1
        runJs("window.__agmusicVolumeKey && window.__agmusicVolumeKey($dir)")
      }
      return true
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onPause() {
    captureVolumeKeys = false
    super.onPause()
  }

  override fun onStop() {
    captureVolumeKeys = false
    super.onStop()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    sharedWebView = WeakReference(webView)
    webView.addJavascriptInterface(RemoteBridge(applicationContext), "VesperRemoteNative")
    webView.settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webViewRef = WeakReference(webView)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    if (Build.VERSION.SDK_INT >= 33 &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4782)
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val webView = webViewRef?.get()
          if (webView == null) {
            moveTaskToBack(true)
            return
          }
          webView.evaluateJavascript(
            "(function(){ return typeof window.__agmusicHandleBack === 'function' ? window.__agmusicHandleBack() : false; })()"
          ) { result ->
            if (result != "true") {
              runOnUiThread { moveTaskToBack(true) }
            }
          }
        }
      }
    )
  }
}
