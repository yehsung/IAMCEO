import Foundation
import Observation

// 0.4.0 비서 답의 '원래 기록'(Message.sources). 지금 화면 위의 한 장에서 열고, 닫으면 보던 자리 그대로다.
// 뒤의 화면은 옮기지 않는다: 이 한 장 안의 링크(자료·결재·새 판)는 Router 대신 RecordTrail 로 같은 장 안에서 연다.

/// 어느 글의 근거를 여는가.
struct RecordSourceSelection: Identifiable, Equatable {
    let messageID: String
    let projectID: String
    let sources: [MessageSource]
    /// 비서 답의 근거가 아니라 팀의 글 하나를 바로 연 것이다(팀장 상세의 최근 보고, 요청판의 결과, 옛 알림).
    var single = false
    var id: String { messageID }
}

/// 한 장 안에서 본 차례. 환경에 있으면 그 안의 부품은 뒤 화면을 옮기지 않고 여기로 연다.
@MainActor @Observable final class RecordTrail {
    /// 비서 답에 붙어 온 기록들.
    let sources: [MessageSource]
    /// 지금 보는 것이 마지막이다.
    private(set) var path: [MessageSource]

    init(sources: [MessageSource]) {
        self.sources = sources
        path = Array(sources.prefix(1))
    }
    var current: MessageSource? { path.last }
    /// 처음에 고른 기록(위의 줄에서 어느 것이 골라졌는지).
    var root: MessageSource? { path.first }
    var canGoBack: Bool { path.count > 1 }

    func pick(_ source: MessageSource) { if path != [source] { path = [source] } }
    func open(_ kind: MessageSource.Kind, _ id: String) {
        guard !id.isEmpty else { return }
        // 두 자료가 서로를 가리키면 되돌아간다(끝없이 쌓이지 않게).
        if let index = path.firstIndex(where: { $0.kind == kind && $0.id == id }) { path.removeSubrange((index + 1)...) }
        else { path.append(MessageSource(kind: kind, id: id)) }
    }
    /// 보던 자료의 다른 판으로 바꿔 끼운다. 뒤로 가기는 늘지 않는다. 처음 고른 기록 자신이면 그 위에 한 겹만 둔다.
    func replace(_ kind: MessageSource.Kind, _ id: String) {
        guard !id.isEmpty else { return }
        if canGoBack, current?.kind == kind { path.removeLast() }
        open(kind, id)
    }
    func back() { if canGoBack { path.removeLast() } }
}

extension Router {
    /// 자료 열기. '원래 기록' 한 장 안이면 그 장 안에서 연다.
    func openFile(_ id: String, in trail: RecordTrail?) {
        if let trail { trail.open(.file, id) } else { openFile(id) }
    }
}

/// 원래 기록 하나를 읽는 길. 시험이 바꿔 넣는다.
protocol RecordSourceService: Sendable {
    func record(_ source: MessageSource, projectID: String) async throws -> RecordContent
}
extension APIClient: RecordSourceService {}

@MainActor @Observable final class RecordSourceModel {
    enum Phase: Equatable {
        case loading, ready(RecordContent), failed(String)
        /// 지웠거나 다른 프로젝트의 것이라 보일 수 없다.
        case gone
    }
    private(set) var phase = Phase.loading
    @ObservationIgnored private var shown: MessageSource?
    @ObservationIgnored private var ticket = 0

    /// 같은 기록을 이미 읽었으면 다시 읽지 않는다: 연결이 끊겼다 이어져도 읽던 글이 사라지지 않는다.
    /// `held` 는 이미 받아 둔 글이다. 있으면 묻지 않고 바로 보인다(연결이 끊겼어도 보인다).
    func load(_ source: MessageSource, projectID: String, held: Message? = nil, service: (any RecordSourceService)?) async {
        if shown == source, case .ready = phase { return }
        shown = source; phase = .loading
        ticket &+= 1
        let mine = ticket
        if let held, held.projectId == projectID { phase = .ready(.message(held)); return }
        guard let service else { phase = .failed(RecordSourceText.offline); return }
        do {
            let content = try await service.record(source, projectID: projectID)
            guard mine == ticket else { return }
            let other = !content.projectID.isEmpty && content.projectID != projectID
            phase = other || content.isBlank ? .gone : .ready(content)
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            // 이 경로들의 404 는 모두 '그런 기록이 없다'는 답이다.
            phase = (error as? APIError)?.status == 404 ? .gone : .failed(friendlyLoadError(error, what: "기록", verb: "불러오지"))
        }
    }
    /// 보고 있는 결재를 이 장에서 바꿨다.
    func accept(_ decision: Decision) {
        if case .ready(.decision(let shown)) = phase, shown.id == decision.id { phase = .ready(.decision(decision)) }
    }
}

/// '대표님'이 든 글은 화면이 store.calling 으로 부르는 이름에 맞춘다.
enum RecordSourceText {
    static var title: String { String(localized: "원래 기록") }
    static var help: String { String(localized: "비서가 이 답을 하며 찾아본 기록") }
    /// 바로 연 글 하나의 제목. 팀의 보고면 '보고', 대표의 글이나 시스템 글이면 '원래 기록'.
    static func heading(single: Bool, record: Message?) -> String {
        guard single, let record, !record.mine, record.kind != "시스템" else { return title }
        return String(localized: "보고")
    }
    static var goneTitle: String { String(localized: "더는 볼 수 없는 기록이에요") }
    static var goneDetail: String { String(localized: "지웠거나 이 프로젝트에 없는 기록이에요") }
    static var offline: String { String(localized: "서버에 연결되면 볼 수 있어요") }

    static func icon(_ source: MessageSource) -> String {
        switch source.kind {
        case .message: source.by == .team ? "person.2" : "bubble.left"
        case .decision: "checkmark.seal"
        case .file: "doc.text"
        case .rule: "bookmark"
        case .request: "tray"
        case .note: "note.text"
        }
    }
    /// 무엇인가: '대표님 말', '팀 보고', '결재' …
    static func kind(_ source: MessageSource) -> String {
        switch source.kind {
        case .message:
            switch source.by {
            case .owner: String(localized: "대표님 말")
            case .secretary: String(localized: "비서 답")
            case .team: String(localized: "팀 보고")
            case nil: String(localized: "대화")
            }
        case .decision: String(localized: "결재")
        case .file: String(localized: "자료")
        // 영어에서는 결재도 Decision 이라 낱말을 따로 둔다.
        case .rule: String(localized: "record.source.rule", defaultValue: "결정")
        case .request: String(localized: "요청")
        case .note: String(localized: "알아 둘 것")
        }
    }
    /// 언제인가. 해가 다르면 해까지 쓴다.
    static func day(_ source: MessageSource, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard let date = parseISODate(source.at) else { return "" }
        return calendar.isDate(date, equalTo: now, toGranularity: .year) ? appFormatted(date, ko: "M월 d일", en: "MMMd") : appFormatted(date, ko: "yyyy년 M월 d일", en: "yMMMd")
    }
    /// 기록 하나의 이름. 결재와 자료는 제목, 나머지는 날짜로 가른다.
    static func name(_ source: MessageSource, now: Date = Date()) -> String {
        [kind(source), source.title.map(plainOneLine) ?? day(source, now: now)].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    /// 비서 글 아래 한 줄: 첫 기록의 이름과 나머지 수.
    static func line(_ sources: [MessageSource], now: Date = Date()) -> String {
        guard let first = sources.first else { return "" }
        let lead = name(first, now: now)
        return sources.count > 1 ? String(localized: "\(lead) 외 \(sources.count - 1)개") : lead
    }
}
