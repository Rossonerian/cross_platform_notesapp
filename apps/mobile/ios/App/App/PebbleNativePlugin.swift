import Foundation
import UIKit
import UniformTypeIdentifiers
import WidgetKit
import Capacitor

@objc(PebbleNativePlugin)
public class PebbleNativePlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "PebbleNativePlugin"
    public let jsName = "PebbleNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getSystemAccentSeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureDel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "peekCaptureInbox", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ackCaptureInbox", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "publishWidgetSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePendingQuickCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveExportZip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickImportFiles", returnType: CAPPluginReturnPromise),
    ]

    private static let maxExportBytes = 100 * 1024 * 1024
    private static let maxImportFileBytes = 10 * 1024 * 1024
    private static let maxImportFiles = 5_000
    private static let maxImportTotalBytes = 50 * 1024 * 1024

    private enum ActivePicker {
        case export(call: CAPPluginCall, tempDir: URL)
        case importFiles(call: CAPPluginCall, isDirectory: Bool)
    }

    private let ioQueue = DispatchQueue(label: "dev.notesapp.app.pebbleNative.io", qos: .userInitiated)
    private let secureStore = SecureStore()
    private var activePicker: ActivePicker?

    public override func load() {
        super.load()
        PendingCapture.shared.register(plugin: self)
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func handleWillEnterForeground() {
        ioQueue.async { [weak self] in
            guard let self else { return }
            let hasItems = (try? InboxStore.shared.hasItems()) ?? false
            if hasItems {
                DispatchQueue.main.async {
                    self.notifyListeners("inboxUpdated", data: [:])
                }
            }
        }
    }

    @objc func getSystemAccentSeed(_ call: CAPPluginCall) {
        call.resolve(["seed": NSNull()])
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("Missing key")
            return
        }
        ioQueue.async { [weak self] in
            guard let self else { return }
            do {
                let value = try self.secureStore.get(key: key)
                call.resolve(["value": value ?? NSNull()])
            } catch let error as SecureStoreError {
                call.reject(error.errorDescription ?? "Secure store read failed")
            } catch {
                call.reject("Secure store read failed")
            }
        }
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"),
              let value = call.getString("value") else {
            call.reject("Missing key or value")
            return
        }
        ioQueue.async { [weak self] in
            guard let self else { return }
            do {
                try self.secureStore.set(key: key, value: value)
                call.resolve()
            } catch let error as SecureStoreError {
                call.reject(error.errorDescription ?? "Secure store write failed")
            } catch {
                call.reject("Secure store write failed")
            }
        }
    }

    @objc func secureDel(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("Missing key")
            return
        }
        ioQueue.async { [weak self] in
            guard let self else { return }
            do {
                try self.secureStore.del(key: key)
                call.resolve()
            } catch let error as SecureStoreError {
                call.reject(error.errorDescription ?? "Secure store delete failed")
            } catch {
                call.reject("Secure store delete failed")
            }
        }
    }

    @objc func peekCaptureInbox(_ call: CAPPluginCall) {
        ioQueue.async {
            do {
                let items = try InboxStore.shared.peek()
                let encoded = items.map { item -> [String: Any] in
                    [
                        "id": item.id,
                        "text": item.text,
                        "capturedAt": item.capturedAt,
                        "source": item.source,
                    ]
                }
                call.resolve(["items": encoded])
            } catch let error as InboxStoreError {
                call.reject(error.errorDescription ?? "Failed to read capture inbox")
            } catch {
                call.reject("Failed to read capture inbox")
            }
        }
    }

    @objc func ackCaptureInbox(_ call: CAPPluginCall) {
        let rawIds = call.getArray("ids", String.self) ?? []
        let ids = rawIds.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        ioQueue.async {
            do {
                try InboxStore.shared.ack(ids: ids)
                call.resolve()
            } catch let error as InboxStoreError {
                call.reject(error.errorDescription ?? "Failed to acknowledge capture inbox")
            } catch {
                call.reject("Failed to acknowledge capture inbox")
            }
        }
    }

    @objc func publishWidgetSnapshot(_ call: CAPPluginCall) {
        let date = call.getString("date") ?? ""
        let encrypted = call.getBool("encrypted") ?? false
        let rawTasks = call.getArray("tasks") ?? []

        var tasks: [WidgetTask] = []
        if !encrypted {
            for entry in rawTasks {
                guard let dict = entry as? [String: Any],
                      let text = dict["text"] as? String else {
                    continue
                }
                let done = dict["done"] as? Bool ?? false
                tasks.append(WidgetTask(text: text, done: done))
            }
        }

        let snapshot = WidgetSnapshot(date: date, tasks: tasks, encrypted: encrypted)
        ioQueue.async {
            do {
                try InboxStore.shared.writeWidgetSnapshot(snapshot)
                WidgetCenter.shared.reloadAllTimelines()
                call.resolve()
            } catch let error as InboxStoreError {
                call.reject(error.errorDescription ?? "Failed to publish widget snapshot")
            } catch {
                call.reject("Failed to publish widget snapshot")
            }
        }
    }

    @objc func takePendingQuickCapture(_ call: CAPPluginCall) {
        let text = PendingCapture.shared.takePending()
        call.resolve(["text": text ?? NSNull()])
    }

    @objc func saveExportZip(_ call: CAPPluginCall) {
        guard let base64 = call.getString("base64") else {
            call.reject("Missing base64 payload")
            return
        }
        let suggestedName = call.getString("suggestedName") ?? "pebble-export.zip"

        ioQueue.async { [weak self] in
            guard let self else { return }
            let maxEncodedLen = (PebbleNativePlugin.maxExportBytes / 3 + 1) * 4 + 4096
            if base64.utf8.count > maxEncodedLen {
                call.reject("Export payload exceeds 100 MiB limit")
                return
            }
            guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
                call.reject("Invalid base64 export payload")
                return
            }
            if data.count > PebbleNativePlugin.maxExportBytes {
                call.reject("Export payload exceeds 100 MiB limit")
                return
            }

            let safeName = PebbleNativePlugin.sanitizeBasename(suggestedName)
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("pebble-export-\(UUID().uuidString)", isDirectory: true)
            let tempFile = tempDir.appendingPathComponent(safeName, isDirectory: false)

            do {
                try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
                try data.write(to: tempFile, options: .atomic)
            } catch {
                try? FileManager.default.removeItem(at: tempDir)
                call.reject("Failed to prepare export file")
                return
            }

            DispatchQueue.main.async {
                guard self.activePicker == nil else {
                    try? FileManager.default.removeItem(at: tempDir)
                    call.reject("Another document picker is already active")
                    return
                }
                guard let presenter = self.bridge?.viewController else {
                    try? FileManager.default.removeItem(at: tempDir)
                    call.reject("Unable to present document picker")
                    return
                }
                let picker = UIDocumentPickerViewController(forExporting: [tempFile], asCopy: true)
                picker.delegate = self
                self.activePicker = .export(call: call, tempDir: tempDir)
                presenter.present(picker, animated: true)
            }
        }
    }

    @objc func pickImportFiles(_ call: CAPPluginCall) {
        let isDirectory = call.getBool("directory") ?? false
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard self.activePicker == nil else {
                call.reject("Another document picker is already active")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("Unable to present document picker")
                return
            }

            let picker: UIDocumentPickerViewController
            if isDirectory {
                picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            } else {
                let mdType = UTType(filenameExtension: "md") ?? .plainText
                picker = UIDocumentPickerViewController(
                    forOpeningContentTypes: [.plainText, .data, .zip, mdType],
                    asCopy: true
                )
                picker.allowsMultipleSelection = true
            }
            picker.delegate = self
            self.activePicker = .importFiles(call: call, isDirectory: isDirectory)
            presenter.present(picker, animated: true)
        }
    }

    // MARK: - UIDocumentPickerDelegate

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let current = activePicker else { return }
        activePicker = nil
        switch current {
        case .export(let call, let tempDir):
            try? FileManager.default.removeItem(at: tempDir)
            call.resolve(["saved": false])
        case .importFiles(let call, _):
            call.resolve(["files": NSNull()])
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let current = activePicker else { return }
        activePicker = nil

        switch current {
        case .export(let call, let tempDir):
            try? FileManager.default.removeItem(at: tempDir)
            call.resolve(["saved": true])

        case .importFiles(let call, let isDirectory):
            if urls.isEmpty {
                call.resolve(["files": NSNull()])
                return
            }
            ioQueue.async {
                do {
                    let result = isDirectory
                        ? try PebbleNativePlugin.readImportDirectory(urls[0])
                        : try PebbleNativePlugin.readImportFiles(urls)
                    call.resolve(["files": result])
                } catch let error as ImportReadError {
                    call.reject(error.localizedDescription)
                } catch {
                    call.reject("Failed to read import files")
                }
            }
        }
    }

    private enum ImportReadError: LocalizedError {
        case tooManyFiles
        case fileTooLarge
        case totalTooLarge
        case readFailed

        var errorDescription: String? {
            switch self {
            case .tooManyFiles:
                return "Import exceeds maximum of \(PebbleNativePlugin.maxImportFiles) files"
            case .fileTooLarge:
                return "Import file exceeds 10 MiB limit"
            case .totalTooLarge:
                return "Import total size exceeds 50 MiB limit"
            case .readFailed:
                return "Failed to read import files"
            }
        }
    }

    private static func readImportFiles(_ urls: [URL]) throws -> [[String: String]] {
        if urls.count > maxImportFiles {
            throw ImportReadError.tooManyFiles
        }
        var results: [[String: String]] = []
        results.reserveCapacity(urls.count)
        var totalBytes = 0

        for url in urls {
            let accessed = url.startAccessingSecurityScopedResource()
            defer {
                if accessed {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            let data = try readBoundedFile(at: url)
            totalBytes += data.count
            if totalBytes > maxImportTotalBytes {
                throw ImportReadError.totalTooLarge
            }
            results.append([
                "path": url.lastPathComponent,
                "base64": data.base64EncodedString(),
            ])
        }
        return results
    }

    private static func readImportDirectory(_ rootURL: URL) throws -> [[String: String]] {
        let accessed = rootURL.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                rootURL.stopAccessingSecurityScopedResource()
            }
        }

        let standardizedRoot = rootURL.standardizedFileURL
        let rootPath = standardizedRoot.path.hasSuffix("/")
            ? standardizedRoot.path
            : standardizedRoot.path + "/"

        guard let enumerator = FileManager.default.enumerator(
            at: standardizedRoot,
            includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey],
            options: [.skipsPackageDescendants]
        ) else {
            throw ImportReadError.readFailed
        }

        var results: [[String: String]] = []
        var totalBytes = 0

        for case let fileURL as URL in enumerator {
            let resourceValues = try? fileURL.resourceValues(forKeys: [.isRegularFileKey])
            guard resourceValues?.isRegularFile == true,
                  ["md", "markdown", "zip"].contains(fileURL.pathExtension.lowercased()) else {
                continue
            }
            if results.count >= maxImportFiles {
                throw ImportReadError.tooManyFiles
            }

            let data = try readBoundedFile(at: fileURL)
            totalBytes += data.count
            if totalBytes > maxImportTotalBytes {
                throw ImportReadError.totalTooLarge
            }

            let fullPath = fileURL.standardizedFileURL.path
            let relativePath = fullPath.hasPrefix(rootPath)
                ? String(fullPath.dropFirst(rootPath.count))
                : fileURL.lastPathComponent

            results.append([
                "path": relativePath,
                "base64": data.base64EncodedString(),
            ])
        }
        return results
    }

    private static func readBoundedFile(at url: URL) throws -> Data {
        let values = try? url.resourceValues(forKeys: [.fileSizeKey])
        if let fileSize = values?.fileSize, fileSize > maxImportFileBytes {
            throw ImportReadError.fileTooLarge
        }
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        if data.count > maxImportFileBytes {
            throw ImportReadError.fileTooLarge
        }
        return data
    }

    static func sanitizeBasename(_ name: String) -> String {
        let base = (name as NSString).lastPathComponent
        var cleaned = String(base.unicodeScalars.map { scalar -> Character in
            let v = scalar.value
            let isAsciiAlphaNum = (v >= 0x30 && v <= 0x39)
                || (v >= 0x41 && v <= 0x5A)
                || (v >= 0x61 && v <= 0x7A)
            if isAsciiAlphaNum || scalar == "." || scalar == "_" || scalar == "-" {
                return Character(scalar)
            }
            return "_"
        })
        while cleaned.hasPrefix(".") {
            cleaned.removeFirst()
        }
        return cleaned.isEmpty ? "pebble-export.zip" : cleaned
    }
}
