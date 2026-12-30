package dev.notesapp.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import androidx.glance.appwidget.updateAll
import com.getcapacitor.Bridge
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@CapacitorPlugin(name = "PebbleNative")
class PebbleNativePlugin : Plugin() {
    private lateinit var inboxStore: InboxStore
    private lateinit var secureStore: SecureStore
    private val ioExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var pendingExportBytes: ByteArray? = null
    private val exportInProgress = AtomicBoolean(false)

    override fun load() {
        super.load()
        inboxStore = InboxStore(context.filesDir)
        secureStore = SecureStore(context)
        activeInstance = WeakReference(this)
    }

    override fun handleOnResume() {
        super.handleOnResume()
        ioExecutor.execute {
            val hasItems = try {
                inboxStore.hasItems()
            } catch (_: Exception) {
                false
            }
            if (hasItems) {
                notifyListeners("inboxUpdated", JSObject())
            }
        }
    }

    @PluginMethod
    fun getSystemAccentSeed(call: PluginCall) {
        val seed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val color = ContextCompat.getColor(context, android.R.color.system_accent1_500)
                String.format(Locale.US, "#%06x", color and 0xFFFFFF)
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }
        call.resolve(JSObject().put("seed", seed ?: JSONObject.NULL))
    }

    @PluginMethod
    fun secureGet(call: PluginCall) {
        val key = call.getString("key")
        if (key == null) {
            call.reject("Missing key")
            return
        }
        ioExecutor.execute {
            try {
                val value = secureStore.get(key)
                call.resolve(JSObject().put("value", value ?: JSONObject.NULL))
            } catch (e: SecureStoreException) {
                call.reject(e.message ?: "Secure store read failed")
            }
        }
    }

    @PluginMethod
    fun secureSet(call: PluginCall) {
        val key = call.getString("key")
        val value = call.getString("value")
        if (key == null || value == null) {
            call.reject("Missing key or value")
            return
        }
        ioExecutor.execute {
            try {
                secureStore.set(key, value)
                call.resolve()
            } catch (e: SecureStoreException) {
                call.reject(e.message ?: "Secure store write failed")
            }
        }
    }

    @PluginMethod
    fun secureDel(call: PluginCall) {
        val key = call.getString("key")
        if (key == null) {
            call.reject("Missing key")
            return
        }
        ioExecutor.execute {
            try {
                secureStore.del(key)
                call.resolve()
            } catch (e: SecureStoreException) {
                call.reject(e.message ?: "Secure store delete failed")
            }
        }
    }

    @PluginMethod
    fun peekCaptureInbox(call: PluginCall) {
        ioExecutor.execute {
            try {
                val items = inboxStore.peek()
                val arr = JSArray()
                for (item in items) {
                    arr.put(
                        JSObject().apply {
                            put("id", item.id)
                            put("text", item.text)
                            put("capturedAt", item.capturedAt)
                            put("source", item.source)
                        },
                    )
                }
                call.resolve(JSObject().put("items", arr))
            } catch (e: Exception) {
                call.reject("Failed to read capture inbox")
            }
        }
    }

    @PluginMethod
    fun ackCaptureInbox(call: PluginCall) {
        val idsArray = call.getArray("ids")
        val ids = mutableListOf<String>()
        if (idsArray != null) {
            for (i in 0 until idsArray.length()) {
                val id = idsArray.optString(i, null)
                if (!id.isNullOrBlank()) {
                    ids.add(id)
                }
            }
        }
        ioExecutor.execute {
            try {
                inboxStore.ack(ids)
                call.resolve()
            } catch (_: Exception) {
                call.reject("Failed to acknowledge capture inbox")
            }
        }
    }

    @PluginMethod
    fun publishWidgetSnapshot(call: PluginCall) {
        val date = call.getString("date") ?: ""
        val encrypted = call.getBoolean("encrypted", false) ?: false
        val rawTasks = call.getArray("tasks")

        ioExecutor.execute {
            try {
                val tasksJson = JSONArray()
                if (!encrypted && rawTasks != null) {
                    for (i in 0 until rawTasks.length()) {
                        val obj = rawTasks.optJSONObject(i) ?: continue
                        val text = obj.optString("text", "")
                        val done = obj.optBoolean("done", false)
                        tasksJson.put(
                            JSONObject().apply {
                                put("text", text)
                                put("done", done)
                            },
                        )
                    }
                }

                val payload = JSONObject().apply {
                    put("date", date)
                    put("encrypted", encrypted)
                    put("tasks", tasksJson)
                }

                writeFileAtomically(
                    File(context.filesDir, PebbleGlanceWidget.SNAPSHOT_FILE_NAME),
                    payload.toString().toByteArray(Charsets.UTF_8),
                )

                runBlocking {
                    PebbleGlanceWidget().updateAll(context)
                }
                call.resolve()
            } catch (_: Exception) {
                call.reject("Failed to publish widget snapshot")
            }
        }
    }

    @PluginMethod
    fun takePendingQuickCapture(call: PluginCall) {
        val text = synchronized(captureLock) {
            val current = pendingQuickCapture
            pendingQuickCapture = null
            current
        }
        call.resolve(JSObject().put("text", text ?: JSONObject.NULL))
    }

    @PluginMethod
    fun saveExportZip(call: PluginCall) {
        if (!exportInProgress.compareAndSet(false, true)) {
            call.reject("Another export is already in progress")
            return
        }
        val base64 = call.getString("base64")
        if (base64 == null) {
            exportInProgress.set(false)
            call.reject("Missing base64 payload")
            return
        }
        val suggestedName = call.getString("suggestedName") ?: "pebble-export.zip"

        ioExecutor.execute {
            var handedOff = false
            try {
                val maxEncodedLen = (MAX_EXPORT_BYTES / 3 + 1) * 4 + 1024
                if (base64.length > maxEncodedLen) {
                    exportInProgress.set(false)
                    call.reject("Export payload exceeds 100 MiB limit")
                    return@execute
                }
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                if (bytes.size > MAX_EXPORT_BYTES) {
                    exportInProgress.set(false)
                    call.reject("Export payload exceeds 100 MiB limit")
                    return@execute
                }
                val safeName = sanitizeBasename(suggestedName)
                pendingExportBytes = bytes

                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/zip"
                    putExtra(Intent.EXTRA_TITLE, safeName)
                }
                handedOff = true
                activity.runOnUiThread {
                    try {
                        startActivityForResult(call, intent, "handleSaveExportZip")
                    } catch (_: Exception) {
                        pendingExportBytes = null
                        exportInProgress.set(false)
                        call.reject("Failed to open the save dialog")
                    }
                }
            } catch (_: IllegalArgumentException) {
                handedOff = false
                exportInProgress.set(false)
                call.reject("Invalid base64 export payload")
            } catch (_: Exception) {
                handedOff = false
                pendingExportBytes = null
                exportInProgress.set(false)
                call.reject("Failed to prepare export")
            } finally {
                if (!handedOff) {
                    exportInProgress.set(false)
                }
            }
        }
    }

    @ActivityCallback
    private fun handleSaveExportZip(call: PluginCall?, result: ActivityResult) {
        val bytes = pendingExportBytes
        pendingExportBytes = null
        if (call == null) {
            exportInProgress.set(false)
            return
        }

        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null || bytes == null) {
            exportInProgress.set(false)
            call.resolve(JSObject().put("saved", false))
            return
        }

        ioExecutor.execute {
            var cleared = false
            try {
                val outStream = context.contentResolver.openOutputStream(uri)
                    ?: throw IllegalStateException("Could not open output stream")
                outStream.use { os ->
                    os.write(bytes)
                    os.flush()
                }
                exportInProgress.set(false)
                cleared = true
                call.resolve(JSObject().put("saved", true))
            } catch (_: Exception) {
                if (!cleared) {
                    exportInProgress.set(false)
                    cleared = true
                }
                call.reject("Failed to write export zip")
            } finally {
                if (!cleared) {
                    exportInProgress.set(false)
                }
            }
        }
    }

    @PluginMethod
    fun pickImportFiles(call: PluginCall) {
        val directory = call.getBoolean("directory", false) ?: false
        if (directory) {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            startActivityForResult(call, intent, "handlePickImportTree")
        } else {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                putExtra(
                    Intent.EXTRA_MIME_TYPES,
                    arrayOf("text/markdown", "text/plain", "application/zip", "application/octet-stream"),
                )
            }
            startActivityForResult(call, intent, "handlePickImportFiles")
        }
    }

    @ActivityCallback
    private fun handlePickImportFiles(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(JSObject().put("files", JSONObject.NULL))
            return
        }

        val uris = mutableListOf<Uri>()
        val clipData = data.clipData
        if (clipData != null) {
            for (i in 0 until clipData.itemCount) {
                clipData.getItemAt(i).uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }

        if (uris.isEmpty()) {
            call.resolve(JSObject().put("files", JSONObject.NULL))
            return
        }

        ioExecutor.execute {
            try {
                if (uris.size > MAX_IMPORT_FILES) {
                    call.reject("Import exceeds maximum of $MAX_IMPORT_FILES files")
                    return@execute
                }
                val filesArray = JSArray()
                var totalBytes = 0L
                for ((index, uri) in uris.withIndex()) {
                    val name = queryDisplayName(uri) ?: "import-$index"
                    val bytes = readUriBounded(uri, MAX_IMPORT_FILE_BYTES)
                    totalBytes += bytes.size
                    if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
                        call.reject("Import total size exceeds 50 MiB limit")
                        return@execute
                    }
                    filesArray.put(
                        JSObject().apply {
                            put("path", name)
                            put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                        },
                    )
                }
                call.resolve(JSObject().put("files", filesArray))
            } catch (e: IllegalStateException) {
                call.reject(e.message ?: "Import failed")
            } catch (_: Exception) {
                call.reject("Failed to read import files")
            }
        }
    }

    @ActivityCallback
    private fun handlePickImportTree(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            call.resolve(JSObject().put("files", JSONObject.NULL))
            return
        }

        ioExecutor.execute {
            try {
                val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val queue = ArrayDeque<Pair<String, String>>()
                queue.add(rootDocId to "")

                val filesArray = JSArray()
                var fileCount = 0
                var totalBytes = 0L

                val projection = arrayOf(
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                )

                while (queue.isNotEmpty()) {
                    val (parentDocId, prefix) = queue.removeFirst()
                    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
                    context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                        val idCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                        val nameCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                        val mimeCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)

                        while (cursor.moveToNext()) {
                            val childId = cursor.getString(idCol) ?: continue
                            val name = cursor.getString(nameCol) ?: continue
                            val mime = cursor.getString(mimeCol) ?: ""
                            val relativePath = if (prefix.isEmpty()) name else "$prefix/$name"

                            if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                                queue.addLast(childId to relativePath)
                            } else if (isImportableName(name)) {
                                fileCount++
                                if (fileCount > MAX_IMPORT_FILES) {
                                    call.reject("Import exceeds maximum of $MAX_IMPORT_FILES files")
                                    return@execute
                                }
                                val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childId)
                                val bytes = readUriBounded(docUri, MAX_IMPORT_FILE_BYTES)
                                totalBytes += bytes.size
                                if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
                                    call.reject("Import total size exceeds 50 MiB limit")
                                    return@execute
                                }
                                filesArray.put(
                                    JSObject().apply {
                                        put("path", relativePath)
                                        put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                                    },
                                )
                            }
                        }
                    }
                }

                call.resolve(JSObject().put("files", filesArray))
            } catch (e: IllegalStateException) {
                call.reject(e.message ?: "Import failed")
            } catch (_: Exception) {
                call.reject("Failed to read import folder")
            }
        }
    }

    private fun isImportableName(name: String): Boolean =
        listOf(".md", ".markdown", ".zip").any { name.endsWith(it, ignoreCase = true) }

    private fun queryDisplayName(uri: Uri): String? {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) {
                    return cursor.getString(idx)
                }
            }
        }
        return uri.lastPathSegment
    }

    private fun readUriBounded(uri: Uri, maxBytes: Int): ByteArray {
        val input = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Could not open import file")
        input.use { stream ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            var total = 0
            while (true) {
                val read = stream.read(buffer)
                if (read < 0) break
                total += read
                if (total > maxBytes) {
                    throw IllegalStateException("Import file exceeds 10 MiB limit")
                }
                out.write(buffer, 0, read)
            }
            return out.toByteArray()
        }
    }

    private fun writeFileAtomically(target: File, bytes: ByteArray) {
        val parent = target.parentFile ?: context.filesDir
        if (!parent.exists()) {
            parent.mkdirs()
        }
        val tempFile = File(parent, "${target.name}.tmp.${UUID.randomUUID()}")
        try {
            FileOutputStream(tempFile, false).use { fos ->
                fos.write(bytes)
                fos.flush()
                fos.channel.force(true)
            }
            try {
                Files.move(
                    tempFile.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(
                    tempFile.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                )
            }
        } finally {
            if (tempFile.exists()) {
                tempFile.delete()
            }
        }
    }

    private fun emitOrQueueQuickCapture(text: String) {
        synchronized(captureLock) {
            if (hasListeners("quickCapture")) {
                notifyListeners("quickCapture", JSObject().put("text", text))
            } else {
                pendingQuickCapture = text
            }
        }
    }

    companion object {
        const val MAX_EXPORT_BYTES = 100 * 1024 * 1024
        const val MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024
        const val MAX_IMPORT_FILES = 5_000
        const val MAX_IMPORT_TOTAL_BYTES = 50 * 1024 * 1024

        private val captureLock = Any()
        private var pendingQuickCapture: String? = null
        private var activeInstance: WeakReference<PebbleNativePlugin>? = null

        @JvmStatic
        fun handleExternalIntent(intent: Intent?, bridge: Bridge?) {
            if (intent?.action != Intent.ACTION_VIEW) return
            val url = intent.dataString ?: return
            val text = try {
                InboxStore.parseCaptureUrl(url)
            } catch (_: IllegalArgumentException) {
                null
            } ?: return

            val plugin = (bridge?.getPlugin("PebbleNative")?.instance as? PebbleNativePlugin)
                ?: activeInstance?.get()

            if (plugin != null) {
                plugin.emitOrQueueQuickCapture(text)
            } else {
                synchronized(captureLock) {
                    pendingQuickCapture = text
                }
            }
        }

        fun sanitizeBasename(name: String): String {
            val base = name.substringAfterLast('/').substringAfterLast('\\')
            val cleaned = buildString(base.length) {
                for (c in base) {
                    if (c.isLetterOrDigit() && c.code < 128 || c == '.' || c == '_' || c == '-') {
                        append(c)
                    } else {
                        append('_')
                    }
                }
            }.trimStart('.')
            return if (cleaned.isEmpty()) "pebble-export.zip" else cleaned
        }
    }
}
