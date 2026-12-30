package dev.notesapp.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import java.util.concurrent.Executors

class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val currentIntent = intent
        if (currentIntent?.action != Intent.ACTION_SEND || Intent.normalizeMimeType(currentIntent.type) != "text/plain") {
            finish()
            return
        }

        val sharedText = currentIntent.getStringExtra(Intent.EXTRA_TEXT)
        if (sharedText.isNullOrBlank()) {
            finish()
            return
        }

        val appContext = applicationContext
        ioExecutor.execute {
            val saved = try {
                InboxStore(appContext.filesDir).append(sharedText, "share")
                true
            } catch (_: Exception) {
                false
            }
            runOnUiThread {
                val msgRes = if (saved) R.string.share_saved_toast else R.string.share_error_toast
                Toast.makeText(appContext, msgRes, Toast.LENGTH_SHORT).show()
                finish()
            }
        }
    }

    companion object {
        private val ioExecutor = Executors.newSingleThreadExecutor()
    }
}
