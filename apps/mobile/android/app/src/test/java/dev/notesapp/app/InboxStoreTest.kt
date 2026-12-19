package dev.notesapp.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class InboxStoreTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun appendAndPeekRoundTripStripsC0ExceptNewlineAndTab() {
        val store = InboxStore(tempFolder.root)
        val created = store.append("hello\u0000\u0007\n\tworld", "share")

        assertEquals("hello\n\tworld", created.text)
        assertEquals("share", created.source)

        val items = store.peek()
        assertEquals(1, items.size)
        assertEquals(created.id, items[0].id)
        assertEquals("hello\n\tworld", items[0].text)
        assertEquals("share", items[0].source)
    }

    @Test
    fun appendEnforces16KiBLimit() {
        val store = InboxStore(tempFolder.root)
        val oversized = "a".repeat(InboxStore.MAX_CAPTURE_TEXT_BYTES + 1)

        assertThrows(IllegalArgumentException::class.java) {
            store.append(oversized, "share")
        }
        assertTrue(store.peek().isEmpty())
    }

    @Test
    fun appendEnforces500EntriesLimit() {
        val store = InboxStore(tempFolder.root)
        for (i in 0 until InboxStore.MAX_INBOX_ENTRIES) {
            store.append("item-$i", "share")
        }

        assertEquals(InboxStore.MAX_INBOX_ENTRIES, store.peek().size)
        assertThrows(IllegalStateException::class.java) {
            store.append("overflow", "share")
        }
    }

    @Test
    fun appendEnforces1MiBFileLimit() {
        val store = InboxStore(tempFolder.root)
        val chunk = "x".repeat(16 * 1024)
        var added = 0
        var hitLimit = false
        for (i in 0 until 100) {
            try {
                store.append(chunk, "share")
                added++
            } catch (_: IllegalStateException) {
                hitLimit = true
                break
            }
        }

        assertTrue(hitLimit)
        assertTrue(added in 60..64)
    }

    @Test
    fun ackRemovesOnlyAckedIdsAndPreservesOthers() {
        val store = InboxStore(tempFolder.root)
        val first = store.append("first", "share")
        val second = store.append("second", "share")
        val third = store.append("third", "share")

        store.ack(listOf(first.id, third.id))

        val remaining = store.peek()
        assertEquals(1, remaining.size)
        assertEquals(second.id, remaining[0].id)
        assertEquals("second", remaining[0].text)
    }

    @Test
    fun corruptLinesAreSkippedByPeekAndQuarantinedByAck() {
        val store = InboxStore(tempFolder.root)
        val first = store.append("good-1", "share")

        val inboxFile = File(File(tempFolder.root, "inbox"), "capture-inbox.jsonl")
        inboxFile.appendText("{not valid json\n", Charsets.UTF_8)
        inboxFile.appendText("{\"id\":\"missing-fields\"}\n", Charsets.UTF_8)

        val second = store.append("good-2", "share")

        val peeked = store.peek()
        assertEquals(2, peeked.size)
        assertEquals(listOf(first.id, second.id), peeked.map { it.id })

        store.ack(listOf(first.id))

        val afterAck = store.peek()
        assertEquals(1, afterAck.size)
        assertEquals(second.id, afterAck[0].id)

        val quarantineFile = File(File(tempFolder.root, "inbox"), "capture-inbox.quarantine.jsonl")
        assertTrue(quarantineFile.exists())
        val quarantined = quarantineFile.readLines(Charsets.UTF_8).filter { it.isNotBlank() }
        assertEquals(2, quarantined.size)
        assertEquals("{not valid json", quarantined[0])
    }

    @Test
    fun parseCaptureUrlValidatesSchemeHostPathAndText() {
        assertEquals("", InboxStore.parseCaptureUrl("notesapp://capture"))
        assertEquals("", InboxStore.parseCaptureUrl("notesapp://capture/"))
        assertEquals("buy milk", InboxStore.parseCaptureUrl("notesapp://capture?text=buy%20milk"))
        assertEquals("a b\nc", InboxStore.parseCaptureUrl("notesapp://capture/?foo=1&text=a+b%0Ac%00#frag"))

        assertNull(InboxStore.parseCaptureUrl("https://capture?text=hi"))
        assertNull(InboxStore.parseCaptureUrl("notesapp://other?text=hi"))
        assertNull(InboxStore.parseCaptureUrl("notesapp://capture/extra?text=hi"))
        assertNull(InboxStore.parseCaptureUrl("notesapp://capture-evil?text=hi"))
    }
}
