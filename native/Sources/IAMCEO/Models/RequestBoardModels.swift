import Foundation

// 0.3.1 요청판(.pumasi/secretary/SPEC-0.3.1.md R2·A3·A8)의 모델. 서버 shared/types.ts 의 OwnerRequest·OwnerRequestList·OwnerRequestSummary 와 같은 모양이다.
// 0단계(계약)는 해석만 둔다. 줄 나누기·단계 걸음·경과 같은 계산과 화면은 요청판 담당이 이 파일(또는 새 파일)에 더한다.
// 모두 lenient: 요청 원소는 id·stage·summary 가 없으면 그 원소만 버리고, 나머지 칸은 모양이 어긋나면 없는 것으로 읽는다.
// 0.3.0 서버도 GET /api/projects/:id/requests 를 주지만 replyMessageId·resultMessageId·amendedAt 은 없다(nil).

private struct RequestKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 요청 단계. 서버가 새 단계를 더하면 unknown(앱은 '진행 중'으로 다룬다).
enum OwnerRequestStage: String, SafeStringEnum {
    case received, accepted, assigned
    case inProgress = "in_progress"
    case reported, done, blocked, dropped, unknown

    /// 끝난 단계(done·dropped).
    var isClosed: Bool { self == .done || self == .dropped }
}

/// Project.secretary.requests(서버 OwnerRequestSummary). 0.3.0 서버는 싣지 않는다.
struct OwnerRequestSummary: Codable, Sendable, Equatable {
    /// 끝나지 않은 요청 수(blocked·reported 포함).
    var open = 0
    /// 막힌 요청 수.
    var blocked = 0
    /// 요청 줄 가운데 가장 늦은 updated_at. 요청이 없으면 nil.
    var updatedAt: String? = nil
    /// 0.5.1: 열린 요청의 줄 수를 절마다(막힘·진행 중·보류). 목록을 읽기 전에도 있다. 옛 서버에는 없다.
    struct Lines: Codable, Sendable, Equatable { var blocked = 0; var going = 0; var held = 0 }
    var lines: Lines? = nil

    /// 막힘 절의 줄 수. 옛 서버면 막힌 요청의 수. 머리 글, 얼굴, 왼쪽 목록이 모두 이것을 읽는다.
    var blockedLines: Int { max(0, lines?.blocked ?? min(open, blocked)) }
    /// 막힘을 말하는 글. 없으면 nil.
    var blockedText: String? {
        guard blockedLines > 0 else { return nil }
        return lines == nil ? String(localized: "막힌 요청 \(blockedLines)건") : String(localized: "막힌 일 \(blockedLines)개")
    }
}
extension OwnerRequestSummary.Lines {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        // 셋이 다 있어야 셈이다. 하나라도 없으면 전의 수를 쓴다.
        blocked = try c.decode(Int.self, forKey: RequestKey("blocked"))
        going = try c.decode(Int.self, forKey: RequestKey("going"))
        held = try c.decode(Int.self, forKey: RequestKey("held"))
    }
}
extension OwnerRequestSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        open = c.lenient(Int.self, forKey: RequestKey("open")) ?? 0
        blocked = c.lenient(Int.self, forKey: RequestKey("blocked")) ?? 0
        updatedAt = c.lenient(String.self, forKey: RequestKey("updatedAt"))
        lines = c.lenient(Lines.self, forKey: RequestKey("lines"))
    }
}

/// 요청에 이어진 팀장 지시 하나와 그 팀장의 완료·막힘 보고(서버 OwnerRequestLink).
struct OwnerRequestLink: Codable, Sendable, Equatable {
    var deliveryId = ""
    var memberId = ""
    /// 그 팀장의 지금 화면 이름. 닫혀 명부에 없으면 nil.
    var memberName: String? = nil
    var createdAt = ""
    /// 지시가 그 팀장에게 들어갔다.
    var delivered = false
    /// "완료"·"막힘"·nil.
    var reportedKind: String? = nil
    var reportedAt: String? = nil
    var reportMessageId: String? = nil
}
extension OwnerRequestLink {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        deliveryId = c.lenient(String.self, forKey: RequestKey("deliveryId")) ?? ""
        memberId = c.lenient(String.self, forKey: RequestKey("memberId")) ?? ""
        memberName = c.lenient(String.self, forKey: RequestKey("memberName"))
        createdAt = c.lenient(String.self, forKey: RequestKey("createdAt")) ?? ""
        delivered = c.lenient(Bool.self, forKey: RequestKey("delivered")) ?? false
        reportedKind = c.lenient(String.self, forKey: RequestKey("reportedKind"))
        reportedAt = c.lenient(String.self, forKey: RequestKey("reportedAt"))
        reportMessageId = c.lenient(String.self, forKey: RequestKey("reportMessageId"))
    }
}

/// 0.5.1 막힌 일을 바로 푸는 자리(서버 RequestUnblock). 막고 있는 열린 카드가 하나로 분명할 때만 온다.
struct RequestUnblock: Codable, Sendable, Equatable {
    enum Kind: String, Codable, Sendable { case decision, siteLogin = "site_login" }
    var kind: Kind = .decision
    /// 열린 결재의 id. 사이트 로그인도 결재함의 카드다.
    var decisionId: String

    init(kind: Kind = .decision, decisionId: String) { self.kind = kind; self.decisionId = decisionId }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        decisionId = try c.decode(String.self, forKey: RequestKey("decisionId"))
        // 모르는 갈래도 가는 곳은 같은 카드라 결재로 본다.
        kind = c.lenient(Kind.self, forKey: RequestKey("kind")) ?? .decision
    }
}

/// 요청판의 한 줄(서버 OwnerRequest). 비서가 request 도구로 PM 에게 넘긴 대표 요청 하나다.
struct OwnerRequest: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var projectId = ""
    /// 근거인 대표 글(첫 글이 요청의 열쇠).
    var sourceMessageIds: [String] = []
    var secretaryId: String? = nil
    var pmId: String? = nil
    /// 비서의 요약.
    var summary = ""
    /// 서버가 복사한 대표 원문.
    var quote = ""
    var note: String? = nil
    var stage: OwnerRequestStage = .unknown
    var stageAt = ""
    var createdAt = ""
    var updatedAt = ""
    var closedAt: String? = nil
    /// 막힌 까닭·끝낸 말·취소 까닭.
    var closeNote: String? = nil
    /// 팀 소식의 요청 기록 글.
    var recordMessageId: String? = nil
    var links: [OwnerRequestLink] = []
    /// 0.3.1: 비서가 request.reply 로 남긴 한 줄(이 글 아래에 대화 안 요청 카드가 붙는다).
    var replyMessageId: String? = nil
    /// 0.3.1: 끝냄·막힘을 알린 글('결과 보기').
    var resultMessageId: String? = nil
    /// 0.3.1: 마지막으로 조건을 덧붙인 때('조건 바뀜 hh:mm').
    var amendedAt: String? = nil
    /// 0.3.5: 시키신 일의 항목 수. 보일 항목이 둘 이상이거나 못 한 것이 있을 때만 온다(아래 두 칸도 같다).
    var itemCounts: RequestItemCounts? = nil
    /// 0.3.5: 아직 답이 없는 항목의 이름(셋까지).
    var openItemNames: [String] = []
    /// 0.3.5: 못 한 항목의 이름과 까닭(셋까지).
    var notDoneItems: [RequestNotDoneItem] = []
    /// 0.3.5: 보내신 글과 다른 채 나간 곳의 수.
    var textDiffs: Int? = nil
    /// 0.5.1: 시키신 일을 하나씩. 둘 이상일 때만 있고 시킨 차례다(RequestTaskModels.swift).
    var tasks: [RequestTask]? = nil
    /// 0.5.1: tasks 가 모두 답을 받았는데 아직 일로 나누지 않은 말의 수.
    var tasksRest = 0
    /// 0.5.1: 막힌 일을 바로 푸는 자리. 옛 서버와 분명하지 않은 막힘에는 없다.
    var unblock: RequestUnblock? = nil
    /// 0.5.1: 요청째 보류. tasks 가 없을 때만 온다.
    var hold: RequestHold? = nil
    /// 0.5.1: 막혔다는 보고는 있는데 어느 일인지 모르는 것. tasks 가 있을 때만 온다.
    var looseBlocks: [RequestBlock] = []
    /// 0.5.1: 보류를 풀고 다시 시작한 때. 있으면 걸린 시간을 여기부터 센다.
    var askedAt: String? = nil
}
extension OwnerRequest {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        // id·단계·요약이 없으면 요청 줄이 아니다(그 원소만 버린다).
        id = try c.decode(String.self, forKey: RequestKey("id"))
        stage = try c.decode(OwnerRequestStage.self, forKey: RequestKey("stage"))
        summary = try c.decode(String.self, forKey: RequestKey("summary"))
        projectId = c.lenient(String.self, forKey: RequestKey("projectId")) ?? ""
        sourceMessageIds = c.lenientArray(String.self, forKey: RequestKey("sourceMessageIds")) ?? []
        secretaryId = c.lenient(String.self, forKey: RequestKey("secretaryId"))
        pmId = c.lenient(String.self, forKey: RequestKey("pmId"))
        quote = c.lenient(String.self, forKey: RequestKey("quote")) ?? ""
        note = c.lenient(String.self, forKey: RequestKey("note"))
        stageAt = c.lenient(String.self, forKey: RequestKey("stageAt")) ?? ""
        createdAt = c.lenient(String.self, forKey: RequestKey("createdAt")) ?? ""
        updatedAt = c.lenient(String.self, forKey: RequestKey("updatedAt")) ?? ""
        closedAt = c.lenient(String.self, forKey: RequestKey("closedAt"))
        closeNote = c.lenient(String.self, forKey: RequestKey("closeNote"))
        recordMessageId = c.lenient(String.self, forKey: RequestKey("recordMessageId"))
        links = c.lenientArray(OwnerRequestLink.self, forKey: RequestKey("links")) ?? []
        replyMessageId = c.lenient(String.self, forKey: RequestKey("replyMessageId"))
        resultMessageId = c.lenient(String.self, forKey: RequestKey("resultMessageId"))
        amendedAt = c.lenient(String.self, forKey: RequestKey("amendedAt"))
        itemCounts = c.lenient(RequestItemCounts.self, forKey: RequestKey("itemCounts"))
        openItemNames = c.lenientArray(String.self, forKey: RequestKey("openItemNames")) ?? []
        notDoneItems = c.lenientArray(RequestNotDoneItem.self, forKey: RequestKey("notDoneItems")) ?? []
        textDiffs = c.lenient(Int.self, forKey: RequestKey("textDiffs"))
        // 하나라도 읽지 못하면 통째로 없는 것으로 본다. 한 줄만 말없이 빠지면 시킨 일이 사라진 것처럼 보인다.
        tasks = RequestTask.ordered(c.lenient([RequestTask].self, forKey: RequestKey("tasks")))
        tasksRest = max(0, c.lenient(Int.self, forKey: RequestKey("tasksRest")) ?? 0)
        unblock = c.lenient(RequestUnblock.self, forKey: RequestKey("unblock"))
        hold = tasks == nil ? c.lenient(RequestHold.self, forKey: RequestKey("hold")) : nil
        looseBlocks = tasks == nil ? [] : c.lenientArray(RequestBlock.self, forKey: RequestKey("looseBlocks")) ?? []
        askedAt = c.lenient(String.self, forKey: RequestKey("askedAt"))
    }
}

/// GET /api/projects/:id/requests. open 은 열린 요청 전부(만든 차례), closed 는 끝난 요청 최근 것부터 50개.
struct OwnerRequestList: Codable, Sendable, Equatable {
    var open: [OwnerRequest] = []
    var closed: [OwnerRequest] = []
}
extension OwnerRequestList {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RequestKey.self)
        // 열린 목록이 없으면 이 경로의 답이 아니다.
        open = try c.requiredLossyArray(OwnerRequest.self, forKey: RequestKey("open"))
        closed = c.lenientArray(OwnerRequest.self, forKey: RequestKey("closed")) ?? []
    }
}

// MARK: - 0.3.1 요청판·요청 카드 계산(문구 없음, 명세 §5 A3·A8)
// 화면 글자는 Views/RequestBoardView.swift 의 RequestBoardText 가 갖는다. 여기는 시험하기 쉬운 순수 계산만 둔다.

extension OwnerRequestStage {
    /// 다섯 칸 걸음(넘김·PM 확인·배정·진행·끝)의 지금 칸(0~4). reported 는 진행과 끝 사이(4 직전, 진행 칸에 둔다).
    /// 막힘은 팀장 링크가 있으면 진행 칸, 없으면 PM 확인 칸. 취소는 멈춘 칸이라 링크 유무로 같은 규칙을 쓴다.
    func stepIndex(hasLinks: Bool) -> Int {
        switch self {
        case .received: 0
        case .accepted: 1
        case .assigned: 2
        case .inProgress, .reported, .unknown: 3
        case .done: 4
        case .blocked, .dropped: hasLinks ? 3 : 1
        }
    }
    /// 열린 요청인데 일이 멈춘 것(막힘).
    var isBlocked: Bool { self == .blocked }
}

extension OwnerRequest {
    /// 다섯 칸 걸음의 지금 칸.
    var stepIndex: Int { stage.stepIndex(hasLinks: !links.isEmpty) }

    /// 맡은 팀장 이름(겹침 뺌, 차례 그대로). 닫혀 명부에 없는 팀장은 nil(화면이 '닫힌 팀장'으로 그린다).
    /// 진행판의 그 일이 이 요청인가: 글이 같거나, 같은 팀장이 맡았고 한쪽 글이 다른 쪽을 품는다. 서버는 둘을 잇지 않는다.
    func covers(_ work: WorkItem) -> Bool {
        func plain(_ text: String) -> String { String(text.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains)) }
        let a = plain(work.title), b = plain(summary)
        guard !a.isEmpty, !b.isEmpty else { return false }
        return a == b || min(a.count, b.count) >= 4 && !work.who.isEmpty && assigneeNames.contains(work.who) && (a.contains(b) || b.contains(a))
    }

    var assigneeNames: [String?] {
        var seen = Set<String>(), out: [String?] = []
        for link in links {
            guard seen.insert(link.memberId).inserted else { continue }
            out.append(link.memberName.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 })
        }
        return out
    }

    /// 걸린 시간(초). 열린 요청은 지금까지, 끝난 요청은 끝난 때까지. 막힌 요청은 막힌 때부터, 보류했다 다시 시작한 요청은 다시 시작한 때부터 센다(목록, 대화 카드, 과정이 모두 같다). 시각을 못 읽으면 nil.
    func elapsed(now: Date) -> TimeInterval? {
        guard let created = (stage == .blocked ? parseISODate(stageAt) : nil) ?? parseISODate(askedAt) ?? parseISODate(createdAt) else { return nil }
        let end = stage.isClosed ? (parseISODate(closedAt) ?? parseISODate(stageAt) ?? now) : now
        return max(0, end.timeIntervalSince(created))
    }

    /// 결과 글(끝냄·막힘을 알린 글). 서버의 resultMessageId(0.3.1), 없으면(0.3.0 서버) 막힘을 보고한 팀장 글. 끝·막힘에만.
    var resultMessageID: String? {
        guard stage == .done || stage == .blocked else { return nil }
        if let id = resultMessageId, !id.isEmpty { return id }
        return links.reversed().first { $0.reportedKind == "막힘" && $0.reportMessageId?.isEmpty == false }?.reportMessageId
    }

    /// 이 요청에서 갈 수 있는 글(없는 id 는 단추를 그리지 않는다).
    var jumpTargets: [RequestJump] {
        var out: [RequestJump] = []
        if let first = sourceMessageIds.first, !first.isEmpty { out.append(.ownerMessage(first)) }
        if let record = recordMessageId, !record.isEmpty { out.append(.teamRecord(record)) }
        if let result = resultMessageID { out.append(.result(result)) }
        return out
    }
}

/// 요청판·요청 카드에서 갈 수 있는 글. 대표 글은 비서 칸, 팀 소식 기록·결과(PM 알림·팀장 보고)는 그 글이 있는 칸(ChatMessageFocus 가 고른다).
enum RequestJump: Equatable, Sendable {
    case ownerMessage(String)
    case teamRecord(String)
    case result(String)
    var messageID: String {
        switch self {
        case .ownerMessage(let id), .teamRecord(let id), .result(let id): id
        }
    }
}

/// 대화 안 요청 카드(A3)를 붙일 글. 비서가 '맡겼어요'라고 답한 글(replyMessageId)이 이 대화에 있으면 그 아래, 없으면 요청을 만든 대표 글 아래.
/// 둘 다 화면에 없으면 붙이지 않는다(쪽을 넘겨 그 글이 오면 그때 붙는다). 한 요청에 카드 하나.
enum RequestCardPlacement {
    static func anchors(_ requests: [OwnerRequest], shown: Set<String>) -> [String: [OwnerRequest]] {
        var out: [String: [OwnerRequest]] = [:]
        var placed = Set<String>()
        for request in requests.sorted(by: { $0.createdAt < $1.createdAt }) where placed.insert(request.id).inserted {
            let candidates = [request.replyMessageId] + [request.sourceMessageIds.first]
            guard let anchor = candidates.compactMap({ $0 }).first(where: { shown.contains($0) }) else { continue }
            out[anchor, default: []].append(request)
        }
        return out
    }
}
