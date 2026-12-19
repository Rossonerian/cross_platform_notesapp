import Social
import UIKit
import UniformTypeIdentifiers

class ShareViewController: SLComposeServiceViewController {
    override func isContentValid() -> Bool {
        let text = (contentText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            return (try? InboxStore.sanitizeCaptureText(text)) != nil
        }
        return hasShareableAttachments()
    }

    override func didSelectPost() {
        extractSharedContent { [weak self] combinedText in
            guard let self else { return }
            let trimmed = combinedText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                self.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
                return
            }

            do {
                try InboxStore.shared.append(text: trimmed, source: "share")
                self.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
            } catch {
                self.extensionContext?.cancelRequest(withError: error)
            }
        }
    }

    override func configurationItems() -> [Any]! {
        []
    }

    private func hasShareableAttachments() -> Bool {
        guard let items = extensionContext?.inputItems as? [NSExtensionItem] else {
            return false
        }
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
                    || provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    return true
                }
            }
        }
        return false
    }

    private func extractSharedContent(completion: @escaping (String) -> Void) {
        let typedText = (contentText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let items = extensionContext?.inputItems as? [NSExtensionItem] else {
            completion(typedText)
            return
        }

        let group = DispatchGroup()
        let lock = NSLock()
        var parts: [String] = []
        if !typedText.isEmpty {
            parts.append(typedText)
        }

        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    group.enter()
                    provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { value, _ in
                        if let url = value as? URL {
                            lock.lock()
                            parts.append(url.absoluteString)
                            lock.unlock()
                        }
                        group.leave()
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    group.enter()
                    provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { value, _ in
                        if let str = value as? String {
                            let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !trimmed.isEmpty && trimmed != typedText {
                                lock.lock()
                                parts.append(trimmed)
                                lock.unlock()
                            }
                        }
                        group.leave()
                    }
                }
            }
        }

        group.notify(queue: .main) {
            completion(parts.joined(separator: "\n"))
        }
    }
}
