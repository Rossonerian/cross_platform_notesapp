import Foundation

final class PendingCapture {
    static let shared = PendingCapture()

    private let lock = NSLock()
    private var pendingText: String?
    private weak var plugin: PebbleNativePlugin?

    private init() {}

    func register(plugin: PebbleNativePlugin) {
        lock.lock()
        self.plugin = plugin
        lock.unlock()
    }

    @discardableResult
    func handle(url: URL) -> Bool {
        guard let text = try? InboxStore.parseCaptureUrl(url) else {
            return false
        }
        handleCapture(text: text)
        return true
    }

    func handleCapture(text: String) {
        let sanitized = (try? InboxStore.sanitizeCaptureText(text)) ?? ""
        lock.lock()
        let activePlugin = plugin
        let shouldEmit = activePlugin?.hasListeners("quickCapture") ?? false
        if !shouldEmit {
            pendingText = sanitized
        }
        lock.unlock()

        if shouldEmit, let activePlugin {
            DispatchQueue.main.async {
                activePlugin.notifyListeners("quickCapture", data: ["text": sanitized])
            }
        }
    }

    func takePending() -> String? {
        lock.lock()
        defer {
            pendingText = nil
            lock.unlock()
        }
        return pendingText
    }
}
