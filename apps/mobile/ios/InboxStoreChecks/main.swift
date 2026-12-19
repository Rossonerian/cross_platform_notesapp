// Standalone checks for Shared/InboxStore.swift. Run: swiftc App/Shared/InboxStore.swift InboxStoreChecks/main.swift -o /tmp/inbox-checks && /tmp/inbox-checks
import Foundation
var fails = 0
func check(_ n: String, _ c: Bool) { print(c ? "ok   \(n)" : "FAIL \(n)"); if !c { fails += 1 } }
let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pebble-inbox-\(UUID().uuidString)")
try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
let st = InboxStore(containerURL: dir)
let tricky = "a\u{2028}b\u{2029}c\u{0085}d\ne\tf"
let a = try! st.append(text: tricky, source: "share")
let b = try! st.append(text: "second", source: "intent")
check("unicode newlines round-trip", (try! st.peek()).map(\.text) == [tricky, "second"])
try! st.ack(ids: [a.id])
check("ack keeps the other entry", (try! st.peek()) == [b])
let f = dir.appendingPathComponent("inbox/capture-inbox.jsonl")
let h = try! FileHandle(forWritingTo: f); try! h.seekToEnd(); try! h.write(contentsOf: Data([0xFF, 0xFE, 0x0A])); try! h.close()
let c = try! st.append(text: "after corrupt", source: "share")
check("corrupt line skipped", (try! st.peek()) == [b, c])
try! st.ack(ids: [b.id])
check("ack after corrupt keeps entry", (try! st.peek()) == [c])
check("corrupt line quarantined", FileManager.default.fileExists(atPath: dir.appendingPathComponent("inbox/capture-inbox.quarantine.jsonl").path))
check("16 KiB limit", (try? st.append(text: String(repeating: "x", count: 16385), source: "share")) == nil)
check("C0 stripped", (try! InboxStore.sanitizeCaptureText("a\u{0}\u{7}b\r\n")) == "ab\n")
for (u, want) in [("notesapp://capture?text=hi%20there", "hi there"), ("notesapp://capture", ""), ("notesapp://capture/", "")] as [(String, String?)] {
  check("url \(u)", (try! InboxStore.parseCaptureUrl(URL(string: u)!)) == want) }
for u in ["notesapp://other?text=x", "notesapp://capture/evil?text=x", "https://capture?text=x"] { check("reject \(u)", (try! InboxStore.parseCaptureUrl(URL(string: u)!)) == nil) }
DispatchQueue.concurrentPerform(iterations: 50) { i in _ = try? st.append(text: "c\(i)", source: "share") }
check("50 concurrent appends", (try! st.peek()).count == 51)
for i in 0..<449 { _ = try? st.append(text: "n\(i)", source: "share") }
check("500 entry limit", (try? st.append(text: "over", source: "share")) == nil && (try! st.peek()).count == 500)
try! st.writeWidgetSnapshot(WidgetSnapshot(date: "2026-12-20", tasks: [WidgetTask(text: "secret", done: false)], encrypted: true))
check("encrypted widget has no task text", !(try! String(contentsOf: dir.appendingPathComponent("widget_snapshot.json"), encoding: .utf8)).contains("secret"))
print(fails == 0 ? "ALL PASS" : "\(fails) FAILED"); exit(fails == 0 ? 0 : 1)
