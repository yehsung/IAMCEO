import Foundation

/// 끝난 일을 '지금 일'에서 이미 봤는지. 프로젝트마다 이 기기에만 남긴다(서버는 모른다). 일의 id 를, 나누지 않은 요청이면 요청의 id 를 적는다.
/// 처음 여는 프로젝트의 끝난 일은 모두 본 것으로 친다: 예전에 끝난 일이 한꺼번에 새 결과로 뜨지 않는다.
enum RequestSeen {
    /// 일의 id 를 적기 시작했다는 표시. 없으면 요청의 id 만 적던 앱의 기록이다.
    static let tasksMark = "tasks.v1"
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

    /// 목록을 열 때 쓸 기록. 기록이 없으면 지금 끝나 있는 일을 모두 본 것으로 치고, 일의 id 를 적기 전의 기록이면 여럿 시킨 요청에서 끝나 있는 일만 더한다.
    /// `holds`: 일마다의 상태를 싣는 서버(capabilities.requestHolds)의 목록. 옛 서버의 목록에서 표시를 남기면 서버를 올린 날 한꺼번에 새 결과로 뜬다.
    /// 서버를 옛 판으로 되돌렸으면(false 인데 표시가 있다) 반대로 한다: 기록에는 일의 id 만 있고 목록은 요청의 id 라서, 끝나 있는 줄을 모두 본 것으로 더하고 표시를 뺀다. 서버의 기능을 아직 모르면 nil 이고 기록을 그대로 쓴다.
    static func opening(_ known: Set<String>?, lines: [RequestBoardLine], holds: Bool?) -> Set<String> {
        var ids = known ?? ended(lines)
        guard needsOpening(ids, holds: holds) else { return ids }
        guard holds == true else { return ids.union(ended(lines)).subtracting([tasksMark]) }
        ids.formUnion(ended(lines.filter(\.isPart)))
        ids.insert(tasksMark)
        return ids
    }
    /// 기록이 이 서버의 꼴이 아니다.
    static func needsOpening(_ ids: Set<String>, holds: Bool?) -> Bool { holds.map { $0 != ids.contains(tasksMark) } ?? false }
    /// 닫을 때 남길 기록: 지금 끝나 있는 일. 목록에서 밀려난 것은 빠지고 표시는 남는다.
    static func closing(_ ended: Set<String>, seen: Set<String>) -> Set<String> { seen.contains(tasksMark) ? ended.union([tasksMark]) : ended }
    /// 새 결과와 끝난 일에 있는 줄. 열린 요청의 못 한 일은 막힘에 있어 들지 않는다.
    static func ended(_ lines: [RequestBoardLine]) -> Set<String> { Set(lines.filter(\.section.isEnded).map(\.id)) }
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

    /// 줄에 덧붙일 '지금 하는 일'. 여럿 시킨 요청의 일은 그 직원이 하는 일이 이것 하나일 때만 있다.
    func doing(_ line: RequestBoardLine) -> String? {
        guard line.isPart else { return line.section == .going ? doing(line.request) : nil }
        guard let id = line.solo, let member = members.first(where: { $0.id == id }), member.presentedStatus == "working" else { return nil }
        let text = plainOneLine(member.now)
        return text.isEmpty ? nil : text
    }
}
