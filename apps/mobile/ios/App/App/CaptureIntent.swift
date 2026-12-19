import AppIntents
import Foundation

@available(iOS 16.0, *)
enum CaptureIntentError: LocalizedError {
    case emptyText

    var errorDescription: String? {
        switch self {
        case .emptyText:
            return "Capture text must not be empty."
        }
    }
}

@available(iOS 16.0, *)
struct AddCaptureIntent: AppIntent {
    static var title: LocalizedStringResource = "Add to Pebble"
    static var description = IntentDescription("Append a note to Pebble's inbox.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Text")
    var text: String

    func perform() async throws -> some IntentResult {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CaptureIntentError.emptyText
        }
        try InboxStore.shared.append(text: trimmed, source: "intent")
        return .result()
    }
}

@available(iOS 16.0, *)
struct QuickCaptureIntent: AppIntent {
    static var title: LocalizedStringResource = "Quick Capture"
    static var description = IntentDescription("Open Pebble to capture a note.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingCapture.shared.handleCapture(text: "")
        return .result()
    }
}

@available(iOS 16.0, *)
struct PebbleShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddCaptureIntent(),
            phrases: [
                "Add to \(.applicationName)",
                "Save note to \(.applicationName)",
            ]
        )
        AppShortcut(
            intent: QuickCaptureIntent(),
            phrases: [
                "Quick capture in \(.applicationName)",
                "Capture in \(.applicationName)",
            ]
        )
    }
}
