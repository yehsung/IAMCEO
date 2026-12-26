import Foundation
import Security

// 0.3.4: 알림에 어느 프로젝트의 것인지 보인다. 서버는 이름을 싣지 않으므로(고정 문구만), 앱이 남긴 이름을 알림 확장(IAMCEONotify)이 찾아 붙인다.
// 확장이 앱과 함께 컴파일하는 것은 이 파일과 NoticePreview.swift·Tailnet.swift 뿐이다: 화면과 접속 정보 코드를 끌어오지 않는다.

/// 0.3.4 전의 서버가 붙이던 비서의 이름: '비서'·'Assistant', 겹치면 뒤에 번호.
/// 지금 이름('<프로젝트> 비서')은 보지 않는다. 비서는 닫을 수 없어 늘 명부에 있고, 끝말만 보면 '일정 비서' 같은 팀장까지 비서가 된다.
enum SecretaryName {
    /// 명부에서 빠진 비서의 글을 이름으로 알아볼 때만 쓴다.
    static func isGiven(_ name: String) -> Bool {
        var words = name.split(separator: " ")
        if words.count == 2, words[1].allSatisfy(\.isNumber) { words.removeLast() }
        return words == ["비서"] || words == ["Assistant"]
    }
}

struct ProjectLabel: Codable, Sendable, Equatable {
    var name: String
    /// 비서 모드인 프로젝트인가.
    var secretary: Bool
}

/// 프로젝트 id → 이름. 서버마다 하나씩 둔다. 앱이 적고 알림 확장이 읽는다.
struct ProjectNames: Sendable {
    /// 항목 하나를 읽고, 적고(nil 이면 지운다). 시험은 폴더를 끼운다(키체인을 만지지 않는다).
    let load: @Sendable (_ name: String) -> Data?
    let store: @Sendable (_ name: String, _ data: Data?) -> Void

    /// 알림 확장에 줄 것만 두는 키체인 그룹(프로젝트 이름, 앞부분을 읽는 열쇠). 앱(iOS.entitlements)과 알림 확장만 가지며, 접속 정보가 든 그룹은 확장에 주지 않는다. Mac 과 그룹을 적지 않은 빌드는 nil.
    static let shared: ProjectNames? = {
        #if os(iOS)
        (Bundle.main.object(forInfoDictionaryKey: "IAMCEONamesGroup") as? String).map(keychain(group:))
        #else
        nil
        #endif
    }()

    /// 서버 id 는 알림에 실려 온 값일 수 있다. UUID 만 항목 이름으로 쓴다.
    private func item(_ serverID: String) -> String? { UUID(uuidString: serverID)?.uuidString.lowercased() }
    func read(serverID: String) -> [String: ProjectLabel] {
        guard let item = item(serverID), let data = load(item) else { return [:] }
        return (try? JSONDecoder().decode([String: ProjectLabel].self, from: data)) ?? [:]
    }
    func write(_ labels: [String: ProjectLabel], serverID: String) {
        guard let item = item(serverID), let data = try? JSONEncoder().encode(labels) else { return }
        store(item, data)
    }
    func remove(serverID: String) {
        if let item = item(serverID) { store(item, nil) }
    }

    private static func keychain(group: String) -> ProjectNames {
        let item = NoticeKeychain(service: "com.iamceo.native.project-names", group: group)
        return ProjectNames(load: { item.load($0) }, store: { item.store($0, $1) })
    }
}

/// 앱과 알림 확장만 가진 키체인 그룹의 항목들. 쓰기는 동기라 전용 줄에서 차례로 한다(앱의 메인 스레드를 막지 않고, 쓰기와 지우기의 순서도 지켜진다).
struct NoticeKeychain: Sendable {
    let service: String, group: String
    private static let queue = DispatchQueue(label: "com.iamceo.project-names", qos: .utility)

    private func entry(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name, kSecAttrAccessGroup as String: group]
    }
    func load(_ name: String) -> Data? {
        var query = entry(name)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        return SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess ? value as? Data : nil
    }
    /// nil 이면 지운다.
    func store(_ name: String, _ data: Data?) {
        Self.queue.async {
            let query = entry(name)
            guard let data else { SecItemDelete(query as CFDictionary); return }
            // 다시 켠 뒤 첫 잠금 해제부터는 잠겨 있어도 확장이 읽을 수 있어야 한다. 다른 기기로는 옮겨 가지 않는다.
            let content: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
            if SecItemUpdate(query as CFDictionary, content as CFDictionary) == errSecItemNotFound {
                SecItemAdd(query.merging(content) { $1 } as CFDictionary, nil)
            }
        }
    }
}

/// 받은 알림을 바꿔 보일 제목·본문·묶음.
struct ProjectNotice: Equatable {
    var title: String
    var body: String
    var thread: String
    /// 비서의 말을 그대로 보일 때(NoticePreview)의 제목.
    var speaker: String

    /// 프로젝트의 알림이 아니거나 이름을 모르면 nil(받은 그대로 보인다).
    init?(payload: [AnyHashable: Any], body: String, labels: (_ serverID: String) -> [String: ProjectLabel]) {
        guard let object = payload["iamceo"] as? [String: Any], let server = object["serverId"] as? String,
              let project = (object["target"] as? [String: Any])?["projectId"] as? String,
              let name = labels(server)[project]?.name, !name.isEmpty else { return nil }
        let secretary = object["kind"] as? String == "secretary_reply", bundle = Self.bundle(matching: body)
        speaker = Self.secretaryTitle(name, bundle: bundle)
        title = secretary ? speaker : name
        // 제목이 비서의 이름이므로 '비서 아잉이가'를 되풀이하지 않는다. 다른 글(AI 가 바뀌었다는 알림)은 받은 그대로 보인다.
        self.body = secretary && Self.plainReply.contains(body) ? String(localized: "메시지를 보냈어요.", bundle: bundle) : body
        thread = Self.thread(serverID: server, projectID: project)
    }

    /// 서버가 비서 글마다 붙이는 고정 문구(server/push/apns.ts 의 secretary_reply).
    private static let plainReply: Set<String> = ["비서 아잉이가 메시지를 보냈어요.", "Your assistant Aing sent you a message."]

    static func secretaryTitle(_ project: String, bundle: Bundle = .main) -> String { String(localized: "\(project) 비서", bundle: bundle) }
    static func thread(serverID: String, projectID: String) -> String { "iamceo:\(serverID.lowercased()):\(projectID)" }

    /// 확장은 앱의 언어 설정을 물려받지 않는다. 서버가 이 기기의 언어로 쓴 본문을 따른다.
    static func language(of body: String) -> String {
        body.unicodeScalars.contains { (0xAC00...0xD7A3).contains($0.value) } ? "ko" : "en"
    }
    private static func bundle(matching body: String) -> Bundle {
        Bundle.main.path(forResource: language(of: body), ofType: "lproj").flatMap(Bundle.init(path:)) ?? .main
    }
}
