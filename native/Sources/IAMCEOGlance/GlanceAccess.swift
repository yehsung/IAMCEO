import Foundation
import Security

/// 위젯 확장이 서버를 읽는 데 쓰는 것. 앱이 연결될 때 적고, 연결을 끊거나 지우면 지운다.
struct GlanceAccess: Codable, Sendable, Hashable {
    var endpoint: String
    var code: String
    /// 앱 화면의 언어(확장은 앱의 언어 설정을 물려받지 않는다).
    var language: GlanceText.Language
    /// 위젯 푸시를 등록할 때 쓰는 이 설치의 이름표와 APNs 환경. 직접 푸시가 없는 서버면 nil.
    var push: GlancePushIdentity? = nil
}
struct GlancePushIdentity: Codable, Sendable, Hashable {
    var installationID: String
    var environment: String
}

/// 이 iPhone 의 등록이 남아 있을 수 있는 서버. 접속 코드가 들어 있어 키체인에만 둔다.
struct GlanceServer: Codable, Sendable, Hashable {
    var access: GlanceAccess
    var serverID: String?
    /// 실시간 표시의 토큰을 올렸거나 올리려 했다(올리기 전에 먼저 적는다).
    var live = false
    /// 연결을 끊거나 바꾼 때. 지금 연결이면 nil.
    var leftAt: Date?
}

enum GlanceAccessReading: Sendable, Equatable {
    case found(GlanceAccess), missing
    /// 다시 켠 뒤 첫 잠금 해제 전이라 읽을 수 없다. '연결 없음'이 아니다.
    case locked
}

/// 앱과 확장이 함께 보는 자리. 시험은 다른 것을 끼운다(키체인을 만지지 않는다).
protocol GlanceAccessVault: Sendable {
    func read() async -> GlanceAccessReading
    func save(_ access: GlanceAccess) async
    func remove() async
    /// 앱만 쓴다: 이 iPhone 의 등록이 남아 있을 수 있는 서버들(GlanceRegistry). 접속 정보와 다른 항목이라 연결을 끊어도 남는다. 잠겨 있으면 nil.
    func servers() async -> [GlanceServer]?
    func save(servers: [GlanceServer]) async
}

/// 키체인 항목 둘(지금 접속 정보, 등록한 서버들). 앱과 확장은 keychain-access-groups 로 같은 그룹(앱의 기본 그룹)을 쓴다. 그룹을 적지 않은 넣기는 기본 그룹에
/// 들어가고, 읽기는 가진 그룹을 모두 찾는다. App Group 은 쓰지 않는다.
/// 키체인 호출은 동기라 전용 줄에서 차례로 부른다(쓰기와 지우기의 순서도 지켜진다).
final class GlanceKeychain: GlanceAccessVault {
    static let shared = GlanceKeychain()
    private let queue = DispatchQueue(label: "com.iamceo.glance-access", qos: .utility)

    func read() async -> GlanceAccessReading { await run { Self.copy() } }
    /// 실시간 표시의 그림은 기다릴 수 없다(확장에서만 부른다: 앱의 메인 스레드에서는 read 를 쓴다).
    func languageNow() -> GlanceText.Language? {
        guard case .found(let access) = Self.copy() else { return nil }
        return access.language
    }
    private static func copy() -> GlanceAccessReading {
        let (status, data) = find(item)
        if status == errSecInteractionNotAllowed { return .locked }
        return data.flatMap { try? JSONDecoder().decode(GlanceAccess.self, from: $0) }.map(GlanceAccessReading.found) ?? .missing
    }
    func save(_ access: GlanceAccess) async {
        guard let data = try? JSONEncoder().encode(access) else { return }
        await run { Self.write(data, to: Self.item) }
    }
    func remove() async { await run { _ = SecItemDelete(Self.item as CFDictionary) } }

    func servers() async -> [GlanceServer]? {
        await run {
            let (status, data) = Self.find(Self.serversItem)
            if status == errSecInteractionNotAllowed { return nil }
            return data.flatMap { try? JSONDecoder().decode([GlanceServer].self, from: $0) } ?? []
        }
    }
    func save(servers: [GlanceServer]) async {
        guard let data = try? JSONEncoder().encode(servers) else { return }
        await run { if servers.isEmpty { SecItemDelete(Self.serversItem as CFDictionary) } else { Self.write(data, to: Self.serversItem) } }
    }

    private static func find(_ item: [String: Any]) -> (OSStatus, Data?) {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        return (status, status == errSecSuccess ? value as? Data : nil)
    }
    private static func write(_ data: Data, to item: [String: Any]) {
        let content: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(item as CFDictionary, content as CFDictionary) == errSecItemNotFound {
            SecItemAdd(item.merging(content) { $1 } as CFDictionary, nil)
        }
    }
    private func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: work()) } }
    }
    private static var item: [String: Any] { entry("current") }
    private static var serversItem: [String: Any] { entry("servers") }
    private static func entry(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.iamceo.native.glance", kSecAttrAccount as String: account]
    }
}
