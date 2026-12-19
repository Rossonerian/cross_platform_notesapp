import Foundation
import Security

enum SecureStoreError: LocalizedError {
    case invalidKey
    case invalidValue
    case operationFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidKey:
            return "Invalid secure store key"
        case .invalidValue:
            return "Invalid secure store value"
        case .operationFailed(let message):
            return message
        }
    }
}

/// Fail-closed Keychain store using kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly.
final class SecureStore {
    static let serviceName = "dev.notesapp.app.secure"
    private static let maxValueBytes = 65_536
    private static let keyPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9._:-]{1,128}$")

    func get(key: String) throws -> String? {
        try validateKey(key)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SecureStore.serviceName,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess,
              let data = item as? Data,
              let value = String(data: data, encoding: .utf8) else {
            throw SecureStoreError.operationFailed("Secure store read failed")
        }
        return value
    }

    func set(key: String, value: String) throws {
        try validateKey(key)
        try validateValue(value)
        guard let data = value.data(using: .utf8) else {
            throw SecureStoreError.invalidValue
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SecureStore.serviceName,
            kSecAttrAccount as String: key,
        ]

        let attributesToUpdate: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]

        let updateStatus = SecItemUpdate(query as CFDictionary, attributesToUpdate as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus != errSecItemNotFound {
            throw SecureStoreError.operationFailed("Secure store write failed")
        }

        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw SecureStoreError.operationFailed("Secure store write failed")
        }
    }

    func del(key: String) throws {
        try validateKey(key)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SecureStore.serviceName,
            kSecAttrAccount as String: key,
        ]

        let status = SecItemDelete(query as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            return
        }
        throw SecureStoreError.operationFailed("Secure store delete failed")
    }

    private func validateKey(_ key: String) throws {
        if key.contains("\0") {
            throw SecureStoreError.invalidKey
        }
        let range = NSRange(key.startIndex..<key.endIndex, in: key)
        if SecureStore.keyPattern.firstMatch(in: key, options: [], range: range) == nil {
            throw SecureStoreError.invalidKey
        }
    }

    private func validateValue(_ value: String) throws {
        if value.contains("\0") {
            throw SecureStoreError.invalidValue
        }
        if value.utf8.count > SecureStore.maxValueBytes {
            throw SecureStoreError.invalidValue
        }
    }
}
