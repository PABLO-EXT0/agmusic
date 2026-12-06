package com.agmusic.audio

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import java.util.concurrent.atomic.AtomicReference

/**
 * Single-shot bridge passing the selected SAF folder [Uri] (or error) from
 * [FolderPickerActivity] back to [AudioPlugin].
 */
object FolderPickerBridge {
    private val pendingCallback = AtomicReference<((Uri?, String?) -> Unit)?>(null)

    fun start(callback: (uri: Uri?, error: String?) -> Unit) {
        pendingCallback.getAndSet(callback)?.invoke(null, "Folder selection superseded")
    }

    fun finishSuccess(uri: Uri) {
        pendingCallback.getAndSet(null)?.invoke(uri, null)
    }

    fun finishError(error: String) {
        pendingCallback.getAndSet(null)?.invoke(null, error)
    }
}

/**
 * Translucent helper [Activity] launching Android's Storage Access Framework folder picker
 * (`ACTION_OPEN_DOCUMENT_TREE`) so users can import local music folders for offline playback.
 */
class FolderPickerActivity : Activity() {
    companion object {
        private const val REQ_PICK_TREE = 2003
    }

    private var deliveredResult = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
                )
            }
            try {
                @Suppress("DEPRECATION")
                startActivityForResult(intent, REQ_PICK_TREE)
            } catch (e: ActivityNotFoundException) {
                deliveredResult = true
                FolderPickerBridge.finishError("No system folder picker available on this device")
                finish()
            } catch (e: Exception) {
                deliveredResult = true
                FolderPickerBridge.finishError("Failed to open folder picker: ${e.message}")
                finish()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PICK_TREE) {
            return
        }
        deliveredResult = true
        val uri = data?.data
        if (resultCode == RESULT_OK && uri != null) {
            val takeFlags = (data.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION).let {
                if (it == 0) Intent.FLAG_GRANT_READ_URI_PERMISSION else it
            }
            runCatching {
                contentResolver.takePersistableUriPermission(uri, takeFlags)
            }
            FolderPickerBridge.finishSuccess(uri)
        } else {
            FolderPickerBridge.finishError("Folder selection cancelled")
        }
        finish()
    }

    override fun onDestroy() {
        if (!deliveredResult && isFinishing) {
            FolderPickerBridge.finishError("Folder selection cancelled")
        }
        super.onDestroy()
    }
}
