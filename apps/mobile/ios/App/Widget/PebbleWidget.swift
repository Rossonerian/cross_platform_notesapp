import SwiftUI
import WidgetKit

struct PebbleWidgetEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

struct PebbleWidgetProvider: TimelineProvider {
    func placeholder(in context: Context) -> PebbleWidgetEntry {
        PebbleWidgetEntry(
            date: Date(),
            snapshot: WidgetSnapshot(date: "", tasks: [], encrypted: false)
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (PebbleWidgetEntry) -> Void) {
        let snapshot = InboxStore.shared.readWidgetSnapshot()
        completion(PebbleWidgetEntry(date: Date(), snapshot: snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PebbleWidgetEntry>) -> Void) {
        let snapshot = InboxStore.shared.readWidgetSnapshot()
        let entry = PebbleWidgetEntry(date: Date(), snapshot: snapshot)
        completion(Timeline(entries: [entry], policy: .never))
    }
}

struct PebbleWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: PebbleWidgetEntry

    private var maxTasks: Int {
        family == .systemSmall ? 3 : 5
    }

    var body: some View {
        widgetContent
            .widgetURL(URL(string: "notesapp://capture"))
    }

    @ViewBuilder
    private var widgetContent: some View {
        let base = VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(entry.snapshot.date.isEmpty ? "Pebble" : "Pebble • \(entry.snapshot.date)")
                    .font(.caption.bold())
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "plus.circle.fill")
                    .font(.caption)
                    .foregroundColor(.accentColor)
            }

            if entry.snapshot.encrypted {
                Text("Encrypted vault")
                    .font(.caption)
                    .foregroundColor(.secondary)
            } else if entry.snapshot.tasks.isEmpty {
                Text("No tasks for today")
                    .font(.caption)
                    .foregroundColor(.secondary)
            } else {
                ForEach(Array(entry.snapshot.tasks.prefix(maxTasks).enumerated()), id: \.offset) { _, task in
                    HStack(spacing: 5) {
                        Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
                            .font(.caption2)
                            .foregroundColor(task.done ? .accentColor : .secondary)
                        Text(task.text)
                            .font(.caption)
                            .lineLimit(1)
                            .strikethrough(task.done, color: .secondary)
                            .foregroundColor(task.done ? .secondary : .primary)
                    }
                }
            }

            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

        if #available(iOSApplicationExtension 17.0, *) {
            base.containerBackground(.background, for: .widget)
        } else {
            base.padding(12)
        }
    }
}

@main
struct PebbleWidget: Widget {
    let kind: String = "PebbleWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: PebbleWidgetProvider()) { entry in
            PebbleWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Pebble")
        .description("Today's tasks and quick capture.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
