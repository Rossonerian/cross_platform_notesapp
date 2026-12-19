package dev.notesapp.app

import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.CodingErrorAction
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.UUID

data class CaptureItem(
    val id: String,
    val text: String,
    val capturedAt: String,
    val source: String,
)

class InboxStore(baseDir: File) {
    private val inboxDir = File(baseDir, "inbox")
    private val inboxFile = File(inboxDir, INBOX_FILE_NAME)
    private val lockFile = File(inboxDir, LOCK_FILE_NAME)
    private val quarantineFile = File(inboxDir, QUARANTINE_FILE_NAME)

    fun append(text: String, source: String): CaptureItem {
        val cleaned = sanitizeCaptureText(text)
        require(source.isNotBlank()) { "Capture source must not be blank" }

        return withFileLock {
            val existingCount = if (inboxFile.exists()) {
                readParsedLinesUnlocked().count { it.item != null }
            } else {
                0
            }
            if (existingCount >= MAX_INBOX_ENTRIES) {
                throw IllegalStateException("Capture inbox entry limit ($MAX_INBOX_ENTRIES) reached")
            }

            val id = UUID.randomUUID().toString()
            val capturedAt = DateTimeFormatter.ISO_INSTANT.format(Instant.now())
            val obj = JSONObject().apply {
                put("id", id)
                put("text", cleaned)
                put("capturedAt", capturedAt)
                put("source", source)
            }
            val lineBytes = (obj.toString() + "\n").toByteArray(Charsets.UTF_8)
            val currentSize = if (inboxFile.exists()) inboxFile.length() else 0L
            if (currentSize + lineBytes.size > MAX_INBOX_BYTES) {
                throw IllegalStateException("Capture inbox size limit ($MAX_INBOX_BYTES bytes) reached")
            }

            FileOutputStream(inboxFile, true).use { fos ->
                fos.write(lineBytes)
                fos.flush()
                fos.channel.force(true)
            }

            CaptureItem(id = id, text = cleaned, capturedAt = capturedAt, source = source)
        }
    }

    fun peek(): List<CaptureItem> {
        return withFileLock {
            if (!inboxFile.exists()) {
                return@withFileLock emptyList()
            }
            readParsedLinesUnlocked().mapNotNull { it.item }
        }
    }

    fun hasItems(): Boolean = peek().isNotEmpty()

    fun ack(ids: Collection<String>) {
        withFileLock {
            if (!inboxFile.exists()) {
                return@withFileLock
            }
            val idSet = ids.toSet()
            val parsed = readParsedLinesUnlocked()
            val keptLines = ArrayList<String>(parsed.size)
            val corruptLines = ArrayList<String>()

            for (entry in parsed) {
                if (entry.item == null) {
                    corruptLines.add(entry.rawLine)
                } else if (entry.item.id !in idSet) {
                    keptLines.add(entry.rawLine)
                }
            }

            if (corruptLines.isNotEmpty()) {
                val quarantineBytes = (corruptLines.joinToString("\n") + "\n").toByteArray(Charsets.UTF_8)
                FileOutputStream(quarantineFile, true).use { fos ->
                    fos.write(quarantineBytes)
                    fos.flush()
                    fos.channel.force(true)
                }
            }

            val tempFile = File(inboxDir, "$INBOX_FILE_NAME.tmp.${UUID.randomUUID()}")
            try {
                FileOutputStream(tempFile, false).use { fos ->
                    if (keptLines.isNotEmpty()) {
                        val content = (keptLines.joinToString("\n") + "\n").toByteArray(Charsets.UTF_8)
                        fos.write(content)
                    }
                    fos.flush()
                    fos.channel.force(true)
                }
                try {
                    Files.move(
                        tempFile.toPath(),
                        inboxFile.toPath(),
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE,
                    )
                } catch (_: AtomicMoveNotSupportedException) {
                    Files.move(
                        tempFile.toPath(),
                        inboxFile.toPath(),
                        StandardCopyOption.REPLACE_EXISTING,
                    )
                }
            } finally {
                if (tempFile.exists()) {
                    tempFile.delete()
                }
            }
        }
    }

    private data class ParsedLine(
        val rawLine: String,
        val item: CaptureItem?,
    )

    private fun readParsedLinesUnlocked(): List<ParsedLine> {
        val lines = inboxFile.readLines(Charsets.UTF_8)
        val result = ArrayList<ParsedLine>(lines.size)
        for (line in lines) {
            if (line.isBlank()) continue
            result.add(ParsedLine(rawLine = line, item = parseLine(line)))
        }
        return result
    }

    private fun parseLine(line: String): CaptureItem? {
        return try {
            val obj = JSONObject(line)
            val id = obj.opt("id") as? String ?: return null
            val text = obj.opt("text") as? String ?: return null
            val capturedAt = obj.opt("capturedAt") as? String ?: return null
            val source = obj.opt("source") as? String ?: return null
            if (id.isBlank() || capturedAt.isBlank() || source.isBlank()) {
                return null
            }
            CaptureItem(id = id, text = text, capturedAt = capturedAt, source = source)
        } catch (_: JSONException) {
            null
        }
    }

    private inline fun <T> withFileLock(block: () -> T): T {
        synchronized(PROCESS_LOCK) {
            if (!inboxDir.exists()) {
                inboxDir.mkdirs()
            }
            FileChannel.open(
                lockFile.toPath(),
                StandardOpenOption.CREATE,
                StandardOpenOption.WRITE,
            ).use { channel ->
                channel.lock().use {
                    return block()
                }
            }
        }
    }

    companion object {
        const val URL_SCHEME = "notesapp"
        const val MAX_CAPTURE_TEXT_BYTES = 16 * 1024
        const val MAX_INBOX_ENTRIES = 500
        const val MAX_INBOX_BYTES = 1024 * 1024

        private const val INBOX_FILE_NAME = "capture-inbox.jsonl"
        private const val LOCK_FILE_NAME = "capture-inbox.lock"
        private const val QUARANTINE_FILE_NAME = "capture-inbox.quarantine.jsonl"

        private val PROCESS_LOCK = Any()

        fun sanitizeCaptureText(raw: String): String {
            val sb = StringBuilder(raw.length)
            for (ch in raw) {
                if (ch.code >= 0x20 || ch == '\n' || ch == '\t') {
                    sb.append(ch)
                }
            }
            val cleaned = sb.toString()
            val bytes = cleaned.toByteArray(Charsets.UTF_8)
            if (bytes.size > MAX_CAPTURE_TEXT_BYTES) {
                throw IllegalArgumentException(
                    "Capture text exceeds maximum size of $MAX_CAPTURE_TEXT_BYTES bytes",
                )
            }
            return cleaned
        }

        /**
         * Parses a `notesapp://capture` deep link.
         * Returns `null` if the URL does not match scheme `notesapp`, host `capture`, and path `""` or `"/"`.
         * Returns the sanitized `text` query parameter (or `""` if omitted).
         */
        fun parseCaptureUrl(raw: String): String? {
            val trimmed = raw.trim()
            val expectedPrefix = "$URL_SCHEME://capture"
            if (!trimmed.startsWith(expectedPrefix)) {
                return null
            }
            val rest = trimmed.substring(expectedPrefix.length)
            val query = when {
                rest.isEmpty() || rest == "/" -> return ""
                rest.startsWith("?") -> rest.substring(1)
                rest.startsWith("/?") -> rest.substring(2)
                else -> return null
            }.substringBefore('#')

            for (pair in query.split('&')) {
                if (pair.isEmpty()) continue
                val eqIdx = pair.indexOf('=')
                val key = if (eqIdx >= 0) pair.substring(0, eqIdx) else pair
                val value = if (eqIdx >= 0) pair.substring(eqIdx + 1) else ""
                if (key == "text") {
                    if (value.length > MAX_CAPTURE_TEXT_BYTES * 3) {
                        throw IllegalArgumentException("Capture URL text parameter is too large")
                    }
                    val decoded = percentDecodeUtf8(value)
                    return sanitizeCaptureText(decoded)
                }
            }
            return ""
        }

        private fun percentDecodeUtf8(input: String): String {
            val out = ByteArrayOutputStream(input.length)
            var i = 0
            while (i < input.length) {
                when (val ch = input[i]) {
                    '%' -> {
                        if (i + 2 >= input.length) {
                            throw IllegalArgumentException("Invalid percent-encoding in capture URL")
                        }
                        val hi = Character.digit(input[i + 1], 16)
                        val lo = Character.digit(input[i + 2], 16)
                        if (hi < 0 || lo < 0) {
                            throw IllegalArgumentException("Invalid hex digit in capture URL")
                        }
                        out.write((hi shl 4) or lo)
                        i += 3
                    }
                    '+' -> {
                        out.write(' '.code)
                        i++
                    }
                    else -> {
                        val bytes = ch.toString().toByteArray(Charsets.UTF_8)
                        out.write(bytes, 0, bytes.size)
                        i++
                    }
                }
            }
            val decoder = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            return decoder.decode(ByteBuffer.wrap(out.toByteArray())).toString()
        }
    }
}
