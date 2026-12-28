import Foundation

/// 끝난 요청을 '지금 일'에서 이미 봤는지. 프로젝트마다 이 기기에만 남긴다(서버는 모른다).
/// 처음 여는 프로젝트의 끝난 요청은 모두 본 것으로 친다: 예전에 끝난 일이 한꺼번에 새 결과로 뜨지 않는다.
enum RequestSeen {
    private static let defaultsKey = "iamceo.requests.seen.v1"
    private static func key(_ namespace: String, _ projectID: String) -> String { "\(namespace)|\(projectID)" }

    /// 본 적 없는 프로젝트면 nil.
    static func load(namespace: String, projectID: String, defaults: UserDefaults?) -> Set<String>? {
        (defaults?.dictionary(forKey: defaultsKey)?[key(namespace, projectID)] as? [String]).map(Set.init)
    }
    static func save(_ ids: Set<String>, namespace: String, projectID: String, defaults: UserDefaults?) {
        guard let defaults, load(namespace: namespace, projectID: projectID, defaults: defaults) != ids else { return }
        var all = defaults.dictionary(forKey: defaultsKey) ?? [:]
        all[key(namespace, projectID)] = ids.sorted()
        defaults.set(all, forKey: defaultsKey)
    }

    /// 끝난 요청을 아직 보지 않은 결과와 나머지로 나눈다. 대표가 취소한 일은 결과가 아니다.
    static func split(_ closed: [OwnerRequest], seen: Set<String>?) -> (fresh: [OwnerRequest], rest: [OwnerRequest]) {
        guard let seen else { return ([], closed) }
        func isFresh(_ request: OwnerRequest) -> Bool { request.stage == .done && !seen.contains(request.id) }
        return (closed.filter(isFresh), closed.filter { !isFresh($0) })
    }
}

extension AppStore {
    /// 이 요청을 맡은 팀장이 적어 둔 '지금 하는 일'. 그 팀장이 일을 둘 넘게 맡고 있으면 어느 일인지 알 수 없어 적지 않는다.
    func doing(_ request: OwnerRequest) -> String? {
        guard request.stage == .inProgress else { return nil }
        let open = requestBoard.list?.open ?? []
        for link in request.links.reversed() where link.reportedKind == nil {
            guard let member = members.first(where: { $0.id == link.memberId }), member.presentedStatus == "working" else { continue }
            let text = plainOneLine(member.now)
            guard !text.isEmpty, open.filter({ one in !one.stage.isClosed && one.links.contains { $0.memberId == member.id && $0.reportedKind == nil } }).count <= 1 else { continue }
            return text
        }
        return nil
    }
}
