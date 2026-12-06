package com.agmusic.audio

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.util.concurrent.atomic.AtomicReference

/**
 * Single-shot bridge passing the captured YouTube Music cookie (or error) from
 * [YouTubeLoginActivity] back to [AudioPlugin].
 */
object YouTubeLoginBridge {
    private val pendingCallback = AtomicReference<((String?, String?) -> Unit)?>(null)

    fun start(callback: (cookie: String?, error: String?) -> Unit) {
        pendingCallback.getAndSet(callback)?.invoke(null, "Sign-in superseded")
    }

    fun finishSuccess(cookie: String) {
        pendingCallback.getAndSet(null)?.invoke(cookie, null)
    }

    fun finishError(error: String) {
        pendingCallback.getAndSet(null)?.invoke(null, error)
    }
}

/**
 * Embedded WebView activity for signing into Google / YouTube Music and capturing
 * the authenticated `Cookie` header (`SAPISID` / `__Secure-3PAPISID`).
 */
class YouTubeLoginActivity : Activity() {
    private var webView: WebView? = null
    private var progressBar: ProgressBar? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val density = resources.displayMetrics.density
        fun dp(value: Int): Int = (value * density).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#09090B"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            fitsSystemWindows = true
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#18181B"))
            setPadding(dp(16), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        val titleView = TextView(this).apply {
            text = "Sign in to YouTube Music"
            setTextColor(Color.parseColor("#F4F4F5"))
            textSize = 16f
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        val cancelButton = Button(this).apply {
            text = "Cancel"
            isAllCaps = false
            setTextColor(Color.parseColor("#10B981"))
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener {
                YouTubeLoginBridge.finishError("Sign-in cancelled")
                finish()
            }
        }

        header.addView(titleView)
        header.addView(cancelButton)
        root.addView(header)

        val progress = ProgressBar(
            this,
            null,
            android.R.attr.progressBarStyleHorizontal
        ).apply {
            max = 100
            progress = 10
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(3)
            )
        }
        progressBar = progress
        root.addView(progress)

        val wv = WebView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        webView = wv

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(false)
            // Remove WebView marker tokens so Google Sign-In does not block embedded browsers.
            userAgentString = userAgentString
                .replace("; wv", "")
                .replace("Version/4.0 ", "")
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress >= 100) View.GONE else View.VISIBLE
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val scheme = request?.url?.scheme?.lowercase()
                return scheme != "http" && scheme != "https"
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                tryCaptureCookies(url)
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                tryCaptureCookies(url)
            }
        }

        root.addView(wv)
        setContentView(root)

        wv.loadUrl(
            "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F"
        )
    }

    private fun tryCaptureCookies(rawUrl: String?) {
        val host = rawUrl?.let { runCatching { Uri.parse(it).host?.lowercase() }.getOrNull() }
            ?: return
        val isYouTubeHost = host == "music.youtube.com" ||
            host == "www.youtube.com" ||
            host == "m.youtube.com" ||
            host == "youtube.com"
        if (!isYouTubeHost) {
            return
        }

        val cookieManager = CookieManager.getInstance()
        val ytRaw = cookieManager.getCookie("https://www.youtube.com").orEmpty()
        val ytmRaw = cookieManager.getCookie("https://music.youtube.com").orEmpty()

        val merged = LinkedHashMap<String, String>()
        parseCookiePairs(ytRaw, merged)
        parseCookiePairs(ytmRaw, merged)

        if (!merged.containsKey("SAPISID") && !merged.containsKey("__Secure-3PAPISID")) {
            return
        }

        val header = merged.entries.joinToString("; ") { "${it.key}=${it.value}" }
        if (header.isBlank()) {
            return
        }

        cookieManager.flush()
        YouTubeLoginBridge.finishSuccess(header)
        finish()
    }

    private fun parseCookiePairs(raw: String, out: MutableMap<String, String>) {
        if (raw.isBlank()) {
            return
        }
        for (part in raw.split(";")) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val name = part.substring(0, idx).trim()
            val value = part.substring(idx + 1).trim()
            if (name.isNotEmpty() && value.isNotEmpty()) {
                out[name] = value
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val wv = webView
        if (wv != null && wv.canGoBack()) {
            wv.goBack()
            return
        }
        YouTubeLoginBridge.finishError("Sign-in cancelled")
        finish()
    }

    override fun onDestroy() {
        webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        }
        webView = null
        YouTubeLoginBridge.finishError("Sign-in cancelled")
        super.onDestroy()
    }
}
