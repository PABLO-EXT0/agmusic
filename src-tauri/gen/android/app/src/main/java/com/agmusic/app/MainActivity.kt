package com.agmusic.app

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  private var webViewRef: WeakReference<WebView>? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = WeakReference(webView)
    // Song/Video plays http://127.0.0.1 (loopback proxy) from the app origin: allow it and muted autoplay.
    webView.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
    webView.settings.mediaPlaybackRequiresUserGesture = false
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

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
