import Foundation

/// 0.5.0 요청 하나의 과정 견본(지어낸 고객센터 이야기). 견본 서버가 GET …/requests/:rid/steps 에 이것으로 답한다.
/// 마디는 견본 요청의 시각과 팀 소식에서 만들고, 잔 단계만 여기 적어 둔다.
///
/// 화면 견본: `--demo --secretary-preview --secretary-first --screen chat` 이나 `--demo --tour --plain --screen chat` 에
/// `--request-steps <working|open|blocked|done>` 을 더하면 3초 뒤 그 과정이 열린다. `open` 은 첫 묶음을 펼친 채로(iPhone 은 전체 높이로) 연다.
enum SampleRequestSteps {
    typealias Object = [String: Any]

    #if DEBUG
    enum Launch: String { case working, open, blocked, done
        var requestID: String { switch self { case .working, .open: "rq_sample2"; case .blocked: "rq_sample3"; case .done: "rq_sample1" } }
    }
    static let launch: Launch? = LaunchOptions.demo ? LaunchOptions.value(after: "--request-steps").flatMap(Launch.init(rawValue:)) : nil
    /// 화면 견본: `--unblock <decision|site_login>`. 막힌 요청에 '결재하기'나 '로그인하기'가 붙는다.
    static let unblock: RequestUnblock.Kind? = LaunchOptions.demo ? LaunchOptions.value(after: "--unblock").flatMap(RequestUnblock.Kind.init(rawValue:)) : nil
    #endif

    /// 묶음 하나의 잔 단계: 갈래, 직원이 적은 설명(없으면 앱이 갈래의 말을 쓴다), 묶은 수.
    private typealias Act = (kind: String, ko: String?, en: String?, count: Int)

    /// 맡은 뒤 첫 묶음과, 소식을 올린 뒤의 묶음.
    private static func acts(_ member: String) -> ([Act], [Act]) {
        switch member {
        case "m-reply":
            ([("read", nil, nil, 3), ("search", "환불 문의에서 자주 나온 말 찾기", "Find the phrases customers use in refund tickets", 1),
              ("edit", "문의 번호를 답장 맨 위로 옮기기", "Move the ticket number to the top of the reply", 1), ("edit", nil, nil, 2),
              ("run", "답장 길이 재기", "Measure the reply length", 1), ("file", nil, nil, 1)],
             [("read", "지금 쓰는 영어 답장 읽기", "Read the current English reply", 1), ("web", nil, nil, 1), ("edit", "영어 답장 초안 쓰기", "Draft the English reply", 1)])
        case SampleSecretaryWorkspace.mailboxID:
            ([("read", nil, nil, 2), ("run", "시험 메일 20통 보내기", "Send 20 test emails", 1), ("run", "도착한 시각 확인하기", "Check when they arrived", 1)],
             [("edit", "켤 시각 넣을 자리 만들기", "Add a place for the start time", 1), ("ask", nil, nil, 1)])
        case "m-triage":
            ([("read", "어제 들어온 문의 읽기", "Read yesterday's tickets", 1), ("search", "환불 문의만 고르기", "Pick out the refund tickets", 1),
              ("run", "금액 더하기", "Add up the amounts", 1), ("file", nil, nil, 1)], [])
        case "m-faq":
            ([("read", nil, nil, 4), ("search", "가장 많이 들어온 질문 찾기", "Find the most common questions", 1), ("edit", "배송 지연 질문을 맨 위로 옮기기", "Move the late delivery question to the top", 1)],
             [("edit", "배송 지연 답 새로 쓰기", "Rewrite the late delivery answer", 1)])
        default:
            ([("read", nil, nil, 2), ("edit", nil, nil, 1)], [])
        }
    }
    private static func rows(_ list: [Act], id: String, from: Date, language: AppLanguage) -> [Object] {
        list.enumerated().map { index, act in
            var row: Object = ["id": "\(id)_\(index)", "at": SampleWorkspace.format(from.addingTimeInterval(Double(index) * 40)), "kind": act.kind]
            if let text = language == .en ? act.en : act.ko { row["text"] = text }
            if act.count > 1 { row["count"] = act.count }
            return row
        }
    }

    /// 요청 하나의 답과 묶음마다의 잔 단계.
    static func build(_ request: Object, messages: [Object], members: [Object], language: AppLanguage) -> (result: Object, work: [String: [Object]]) {
        func date(_ value: Any?) -> Date? { (value as? String).flatMap(parseISODate) }
        let created = date(request["createdAt"]) ?? Date(), closed = date(request["closedAt"])
        let stage = request["stage"] as? String ?? ""
        var steps: [(at: Date, value: Object)] = [], work: [String: [Object]] = [:], doing: [Object] = []
        func add(_ id: String, _ kind: String, _ at: Date, _ more: Object = [:]) {
            var value = more
            value["id"] = id; value["kind"] = kind; value["at"] = SampleWorkspace.format(at)
            steps.append((at, value))
        }
        add("handed", "handed", created)
        if let amended = date(request["amendedAt"]) { add("amended:1", "amended", amended) }
        for link in request["links"] as? [Object] ?? [] {
            guard let member = link["memberId"] as? String, let given = date(link["createdAt"]) else { continue }
            let who: Object = ["memberId": member, "memberName": link["memberName"] ?? NSNull()]
            let started = given.addingTimeInterval(20), reported = date(link["reportedAt"]) ?? (stage == "blocked" ? date(request["stageAt"]) : nil)
            let end = reported ?? closed
            add("assigned:\(member)", "assigned", given, who)
            add("started:\(member)", "started", started, who)
            let news = messages.filter { $0["memberId"] as? String == member && $0["kind"] as? String == "진행" }
                .compactMap { row -> (Date, Object)? in date(row["at"]).map { ($0, row) } }.filter { $0.0 > started && $0.0 < end ?? .distantFuture }
            for (at, row) in news {
                add("news:\(row["id"] ?? "")", "news", at, who.merging(["text": row["title"] ?? "", "messageId": row["id"] ?? ""]) { $1 })
            }
            // 소식 앞의 묶음과 뒤의 묶음. 보고하지 않은 일의 마지막 묶음은 지금 하는 중이다.
            let list = acts(member)
            var groups: [(acts: [Act], from: Date, until: Date?)] = []
            if let first = news.first?.0 { groups = [(list.0, started.addingTimeInterval(1), first), (list.1, first.addingTimeInterval(1), end)] }
            else { groups = [(list.0 + list.1, started.addingTimeInterval(1), end)] }
            for (index, group) in groups.enumerated() where !group.acts.isEmpty {
                let id = "work_\(member)_\(index)", rows = rows(group.acts, id: id, from: group.from, language: language)
                work[id] = rows
                add(id, "work", group.from, who.merging(["count": rows.count, "until": group.until.map { SampleWorkspace.format($0) } ?? NSNull()]) { $1 })
            }
            if let reported {
                let blocked = link["reportedKind"] as? String != "완료"
                let text = messages.first { $0["id"] as? String == link["reportMessageId"] as? String }?["title"] ?? NSNull()
                add("\(blocked ? "blocked" : "reported"):\(member)", blocked ? "blocked" : "reported", reported, who.merging(["text": text]) { $1 })
            } else if closed == nil, stage != "blocked" {
                var one = who
                one["memberName"] = link["memberName"] as? String ?? ""
                one["since"] = SampleWorkspace.format(started)
                if let now = members.first(where: { $0["id"] as? String == member })?["now"] as? String, !now.isEmpty { one["text"] = now }
                if let last = groups.indices.last.flatMap({ work["work_\(member)_\($0)"]?.last }) { one["last"] = last }
                doing.append(one)
            }
        }
        if let closed { add(stage, stage, closed) }
        let ordered = steps.enumerated().sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(\.element.value)
        let total = ordered.reduce(0) { $0 + ($1["count"] as? Int ?? 1) }
        return (["steps": ordered, "earlier": 0, "total": total, "doing": doing], work)
    }
}
