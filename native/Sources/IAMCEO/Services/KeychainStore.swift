import Foundation
import Security

/// 접속 코드를 넣어 두는 곳. 시험은 다른 것을 끼운다(키체인을 만지지 않는다).
protocol AccessCodeVault: Sendable {
    func read(_ endpoint: String) async -> AccessCodeReading
    func save(_ code: String, for endpoint: String) async throws
    func remove(for endpoint: String) async
}

enum AccessCodeReading: Sendable, Equatable {
    case found(String)
    case missing
    /// 있는지 알 수 없다: 허용 창에서 거부했거나 키체인이 잠겼다. '저장한 코드가 없음'과 다르다.
    case refused(OSStatus)
}

/// 키체인 호출은 모두 동기이고, macOS 가 허용 창을 띄우면 대표가 답할 때까지 돌아오지 않는다. 메인 스레드에서 부르면
/// 창도 못 그리고 종료도 못 한 채 앱이 얼어붙는다(12-22 에 겪었다). 그래서 전용 줄에서 차례로 부른다(읽기·저장·지우기의 순서도 지켜진다).
final class KeychainStore: AccessCodeVault {
    static let shared = KeychainStore()
    private let queue = DispatchQueue(label: "com.iamceo.keychain", qos: .userInitiated)

    func read(_ endpoint: String) async -> AccessCodeReading {
        await run {
            var query = Self.base(endpoint)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var value: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &value)
            if status == errSecItemNotFound { return .missing }
            guard status == errSecSuccess else { return .refused(status) }
            return (value as? Data).flatMap { String(data: $0, encoding: .utf8) }.map(AccessCodeReading.found) ?? .missing
        }
    }

    /// 있는 항목은 값만 바꾼다(지우고 다시 넣다가 멈추면 코드가 사라진다). 바꾸지 못하는 항목(서명이 다른 앱이 만든 것)만 새로 만든다.
    func save(_ code: String, for endpoint: String) async throws {
        let status: OSStatus = await run {
            let query = Self.base(endpoint)
            let content: [String: Any] = [kSecValueData as String: Data(code.utf8),
                                          kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
            let updated = SecItemUpdate(query as CFDictionary, content as CFDictionary)
            if updated == errSecSuccess { return updated }
            if updated != errSecItemNotFound { SecItemDelete(query as CFDictionary) }
            return SecItemAdd(query.merging(content) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw APIError(status: 0, message: String(localized: "접속 코드를 키체인에 저장하지 못했습니다 (\(status)).")) }
    }

    func remove(for endpoint: String) async { await run { _ = SecItemDelete(Self.base(endpoint) as CFDictionary) } }

    private func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: work()) } }
    }
    private static func base(_ endpoint: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.iamceo.native.access-code", kSecAttrAccount as String: endpoint]
    }
}
