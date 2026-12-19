import Foundation

public struct CaptureItem: Codable, Equatable {
    public let id: String
    public let text: String
    public let capturedAt: String
    public let source: String

    public init(id: String, text: String, capturedAt: String, source: String) {
        self.id = id
        self.text = text
        self.capturedAt = capturedAt
        self.source = source
    }
}

public struct WidgetTask: Codable, Equatable {
    public let text: String
    public let done: Bool

    public init(text: String, done: Bool) {
        self.text = text
        self.done = done
    }
}

public struct WidgetSnapshot: Codable, Equatable {
    public let date: String
    public let tasks: [WidgetTask]
    public let encrypted: Bool

    public init(date: String, tasks: [WidgetTask], encrypted: Bool) {
        self.date = date
        self.tasks = tasks
        self.encrypted = encrypted
    }
}

public enum InboxStoreError: LocalizedError {
    case appGroupUnavailable
    case invalidSource
    case textTooLarge
    case entryLimitReached
    case fileSizeLimitReached
    case coordinationFailed(String)

    public var errorDescription: String? {
        switch self {
        case .appGroupUnavailable:
            return "App Group container is unavailable"
        case .invalidSource:
            return "Capture source must not be empty"
        case .textTooLarge:
            return "Capture text exceeds 16 KiB limit"
        case .entryLimitReached:
            return "Capture inbox entry limit (500) reached"
        case .fileSizeLimitReached:
            return "Capture inbox size limit (1 MiB) reached"
        case .coordinationFailed(let message):
            return message
        }
    }
}

public final class InboxStore {
    public static let appGroupIdentifier = "group.dev.notesapp.app"
    public static let urlScheme = "notesapp"
    public static let maxCaptureTextBytes = 16 * 1024
    public static let maxInboxEntries = 500
    public static let maxInboxBytes = 1024 * 1024

    private static let inboxDirName = "inbox"
    private static let inboxFileName = "capture-inbox.jsonl"
    private static let quarantineFileName = "capture-inbox.quarantine.jsonl"
    private static let widgetSnapshotFileName = "widget_snapshot.json"

    public static let shared = InboxStore()

    private let processLock = NSLock()
    private let fileManager = FileManager.default
    private let customContainerURL: URL?

    public init(containerURL: URL? = nil) {
        self.customContainerURL = containerURL
    }

    private func containerDirectory() throws -> URL {
        if let customContainerURL {
            return customContainerURL
        }
        guard let url = fileManager.containerURL(
            forSecurityApplicationGroupIdentifier: InboxStore.appGroupIdentifier
        ) else {
            throw InboxStoreError.appGroupUnavailable
        }
        return url
    }

    private func inboxDirectoryURL() throws -> URL {
        let dir = try containerDirectory().appendingPathComponent(InboxStore.inboxDirName, isDirectory: true)
        if !fileManager.fileExists(atPath: dir.path) {
            try fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        excludeFromBackup(dir)
        return dir
    }

    private func inboxFileURL() throws -> URL {
        try inboxDirectoryURL().appendingPathComponent(InboxStore.inboxFileName, isDirectory: false)
    }

    private func quarantineFileURL() throws -> URL {
        try inboxDirectoryURL().appendingPathComponent(InboxStore.quarantineFileName, isDirectory: false)
    }

    private func widgetSnapshotURL() throws -> URL {
        try containerDirectory().appendingPathComponent(InboxStore.widgetSnapshotFileName, isDirectory: false)
    }

    private func excludeFromBackup(_ url: URL) {
        var mutableURL = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutableURL.setResourceValues(values)
    }

    public static func sanitizeCaptureText(_ raw: String) throws -> String {
        var scalars = String.UnicodeScalarView()
        scalars.reserveCapacity(raw.unicodeScalars.count)
        for scalar in raw.unicodeScalars {
            if scalar.value >= 0x20 || scalar == "\n" || scalar == "\t" {
                scalars.append(scalar)
            }
        }
        let cleaned = String(scalars)
        if cleaned.utf8.count > maxCaptureTextBytes {
            throw InboxStoreError.textTooLarge
        }
        return cleaned
    }

    /// Parses a `notesapp://capture` URL.
    /// Returns `nil` if scheme is not `notesapp`, host is not `capture`, or path is not empty / `"/"`.
    public static func parseCaptureUrl(_ url: URL) throws -> String? {
        guard url.scheme?.lowercased() == urlScheme,
              url.host?.lowercased() == "capture" else {
            return nil
        }
        let path = url.path
        guard path.isEmpty || path == "/" else {
            return nil
        }
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        if let textValue = components.queryItems?.first(where: { $0.name == "text" })?.value {
            return try sanitizeCaptureText(textValue)
        }
        return ""
    }

    @discardableResult
    public func append(text: String, source: String) throws -> CaptureItem {
        let cleaned = try InboxStore.sanitizeCaptureText(text)
        let trimmedSource = source.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedSource.isEmpty else {
            throw InboxStoreError.invalidSource
        }

        return try withCoordinatedWrite {
            let fileURL = try inboxFileURL()
            let existingLines = try readParsedLinesUnlocked(at: fileURL)
            let validCount = existingLines.reduce(0) { $0 + ($1.item != nil ? 1 : 0) }
            if validCount >= InboxStore.maxInboxEntries {
                throw InboxStoreError.entryLimitReached
            }

            let item = CaptureItem(
                id: UUID().uuidString.lowercased(),
                text: cleaned,
                capturedAt: InboxStore.formatISO8601Now(),
                source: trimmedSource
            )
            let encoded = try JSONEncoder().encode(item)
            guard var line = String(data: encoded, encoding: .utf8) else {
                throw InboxStoreError.coordinationFailed("Failed to encode capture item")
            }
            line.append("\n")
            guard let lineData = line.data(using: .utf8) else {
                throw InboxStoreError.coordinationFailed("Failed to encode capture line")
            }

            let currentSize = (try? fileManager.attributesOfItem(atPath: fileURL.path)[.size] as? NSNumber)?.intValue ?? 0
            if currentSize + lineData.count > InboxStore.maxInboxBytes {
                throw InboxStoreError.fileSizeLimitReached
            }

            if !fileManager.fileExists(atPath: fileURL.path) {
                fileManager.createFile(atPath: fileURL.path, contents: nil)
                excludeFromBackup(fileURL)
            }
            let handle = try FileHandle(forWritingTo: fileURL)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: lineData)
            try handle.synchronize()
            excludeFromBackup(fileURL)
            return item
        }
    }

    public func peek() throws -> [CaptureItem] {
        try withCoordinatedRead {
            let fileURL = try inboxFileURL()
            guard fileManager.fileExists(atPath: fileURL.path) else {
                return []
            }
            return try readParsedLinesUnlocked(at: fileURL).compactMap { $0.item }
        }
    }

    public func hasItems() throws -> Bool {
        try !peek().isEmpty
    }

    public func ack(ids: [String]) throws {
        try withCoordinatedWrite {
            let fileURL = try inboxFileURL()
            guard fileManager.fileExists(atPath: fileURL.path) else {
                return
            }

            let idSet = Set(ids)
            let parsed = try readParsedLinesUnlocked(at: fileURL)
            var keptLines: [String] = []
            var corruptLines: [String] = []

            for entry in parsed {
                if let item = entry.item {
                    if !idSet.contains(item.id) {
                        keptLines.append(entry.rawLine)
                    }
                } else {
                    corruptLines.append(entry.rawLine)
                }
            }

            if !corruptLines.isEmpty {
                let quarantineURL = try quarantineFileURL()
                let quarantineText = corruptLines.joined(separator: "\n") + "\n"
                if let qData = quarantineText.data(using: .utf8) {
                    if !fileManager.fileExists(atPath: quarantineURL.path) {
                        fileManager.createFile(atPath: quarantineURL.path, contents: nil)
                        excludeFromBackup(quarantineURL)
                    }
                    let handle = try FileHandle(forWritingTo: quarantineURL)
                    defer { try? handle.close() }
                    try handle.seekToEnd()
                    try handle.write(contentsOf: qData)
                    try handle.synchronize()
                    excludeFromBackup(quarantineURL)
                }
            }

            let tempURL = try inboxDirectoryURL().appendingPathComponent(
                "\(InboxStore.inboxFileName).tmp.\(UUID().uuidString)",
                isDirectory: false
            )
            defer {
                if fileManager.fileExists(atPath: tempURL.path) {
                    try? fileManager.removeItem(at: tempURL)
                }
            }

            let outputContent = keptLines.isEmpty ? Data() : Data((keptLines.joined(separator: "\n") + "\n").utf8)
            try outputContent.write(to: tempURL, options: .atomic)
            excludeFromBackup(tempURL)

            _ = try fileManager.replaceItemAt(
                fileURL,
                withItemAt: tempURL,
                backupItemName: nil,
                options: []
            )
            excludeFromBackup(fileURL)
        }
    }

    public func writeWidgetSnapshot(_ snapshot: WidgetSnapshot) throws {
        try withCoordinatedWrite {
            let url = try widgetSnapshotURL()
            let sanitizedSnapshot: WidgetSnapshot
            if snapshot.encrypted {
                sanitizedSnapshot = WidgetSnapshot(date: snapshot.date, tasks: [], encrypted: true)
            } else {
                sanitizedSnapshot = snapshot
            }
            let data = try JSONEncoder().encode(sanitizedSnapshot)
            let tempURL = try containerDirectory().appendingPathComponent(
                "\(InboxStore.widgetSnapshotFileName).tmp.\(UUID().uuidString)",
                isDirectory: false
            )
            defer {
                if fileManager.fileExists(atPath: tempURL.path) {
                    try? fileManager.removeItem(at: tempURL)
                }
            }
            try data.write(to: tempURL, options: .atomic)
            excludeFromBackup(tempURL)
            if fileManager.fileExists(atPath: url.path) {
                _ = try fileManager.replaceItemAt(url, withItemAt: tempURL, backupItemName: nil, options: [])
            } else {
                try fileManager.moveItem(at: tempURL, to: url)
            }
            excludeFromBackup(url)
        }
    }

    public func readWidgetSnapshot() -> WidgetSnapshot {
        do {
            return try withCoordinatedRead {
                let url = try widgetSnapshotURL()
                guard fileManager.fileExists(atPath: url.path) else {
                    return WidgetSnapshot(date: "", tasks: [], encrypted: false)
                }
                let data = try Data(contentsOf: url)
                let snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
                if snapshot.encrypted {
                    return WidgetSnapshot(date: snapshot.date, tasks: [], encrypted: true)
                }
                return snapshot
            }
        } catch {
            return WidgetSnapshot(date: "", tasks: [], encrypted: false)
        }
    }

    private struct ParsedLine {
        let rawLine: String
        let item: CaptureItem?
    }

    private func readParsedLinesUnlocked(at fileURL: URL) throws -> [ParsedLine] {
        guard fileManager.fileExists(atPath: fileURL.path) else {
            return []
        }
        let data = try Data(contentsOf: fileURL)
        var result: [ParsedLine] = []
        let decoder = JSONDecoder()
        // Split on the LF byte only: JSONEncoder leaves U+2028, U+2029 and U+0085 unescaped inside strings.
        for raw in data.split(separator: 0x0A) {
            let line = String(decoding: raw, as: UTF8.self)
            if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                continue
            }
            let item: CaptureItem?
            if let lineData = line.data(using: .utf8),
               let decoded = try? decoder.decode(CaptureItem.self, from: lineData),
               !decoded.id.isEmpty,
               !decoded.capturedAt.isEmpty,
               !decoded.source.isEmpty {
                item = decoded
            } else {
                item = nil
            }
            result.append(ParsedLine(rawLine: line, item: item))
        }
        return result
    }

    private func withCoordinatedRead<T>(_ block: () throws -> T) throws -> T {
        processLock.lock()
        defer { processLock.unlock() }

        let targetURL = try inboxDirectoryURL()
        var coordError: NSError?
        var blockResult: Result<T, Error>?
        let coordinator = NSFileCoordinator()
        coordinator.coordinate(readingItemAt: targetURL, options: [], error: &coordError) { _ in
            blockResult = Result { try block() }
        }
        if let coordError {
            throw InboxStoreError.coordinationFailed(coordError.localizedDescription)
        }
        return try blockResult!.get()
    }

    private func withCoordinatedWrite<T>(_ block: () throws -> T) throws -> T {
        processLock.lock()
        defer { processLock.unlock() }

        let targetURL = try inboxDirectoryURL()
        var coordError: NSError?
        var blockResult: Result<T, Error>?
        let coordinator = NSFileCoordinator()
        coordinator.coordinate(writingItemAt: targetURL, options: .forMerging, error: &coordError) { _ in
            blockResult = Result { try block() }
        }
        if let coordError {
            throw InboxStoreError.coordinationFailed(coordError.localizedDescription)
        }
        return try blockResult!.get()
    }

    private static func formatISO8601Now() -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: Date())
    }
}
