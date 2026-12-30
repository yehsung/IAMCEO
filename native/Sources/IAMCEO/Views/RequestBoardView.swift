import SwiftUI

// MARK: - 0.3.1 요청판 (명세 §5 A8, .pumasi 설계 plan-requests-board)
//
// 비서가 PM 에게 넘긴 대표 요청이 어디까지 왔는지 한 판에 본다. 보기만 한다(취소·다시 맡기기는 지금처럼 비서에게 말로, 0.3.2 에 단추).
// - Mac: 오른쪽 비서 칸의 '지금 일'(iPhone 의 아잉이 화면과 같은 줄). 세 칸이 아닌 화면에서는 같은 내용을 시트로.
// - iPhone: 시트(머리 부제 '요청 2건 진행 중 · …'·프로젝트 메뉴 '요청판…'·대화 안 요청 카드에서).
// 줄을 누르면 펼쳐 대표 원문·팀장별 상태·글로 가기 단추를 보인다. 목록은 AppStore.requestBoard 하나를 대화 안 요청 카드와 함께 쓴다.

/// 화면 글자 한곳(시험이 같은 함수를 부른다).
enum RequestBoardText {
    static var title: String { String(localized: "요청판") }
    static var loadFailed: String { String(localized: "요청판을 불러오지 못했습니다.") }
    static var refreshFailed: String { String(localized: "요청판을 새로 읽지 못했습니다. 마지막으로 읽은 내용입니다.") }
    static var offline: String { String(localized: "서버에 연결되면 요청판을 새로 읽습니다.") }
    static var loading: String { String(localized: "요청판을 불러오는 중") }
    static var unsupportedTitle: String { String(localized: "서버가 옛 버전이라 요청판을 볼 수 없습니다") }
    static var unsupportedDetail: String { String(localized: "서버를 업데이트하면 여기에서 볼 수 있습니다.") }
    static var emptyTitle: String { String(localized: "아직 맡긴 요청이 없습니다") }
    static var emptyDetail: String { String(localized: "비서에게 일을 말하면 비서가 PM에게 요청으로 넘기고, 여기에서 어디까지 왔는지 볼 수 있습니다.") }
    static var nothingOpen: String { String(localized: "진행 중인 요청이 없습니다") }
    static var sectionBlocked: String { String(localized: "막힘") }
    static var sectionOpen: String { String(localized: "진행 중") }
    static var sectionClosed: String { String(localized: "끝난 요청") }
    static var sectionFresh: String { String(localized: "새 결과") }
    static func moreClosed(_ count: Int) -> String { String(localized: "끝난 요청 \(count)개 더 보기") }
    static var latestOnly: String { String(localized: "최근 50개까지 보입니다") }
    static var refresh: String { String(localized: "요청판 다시 읽기") }
    static var ownerWords: String { String(localized: "대표 원문") }
    static func ownerWordsCount(_ count: Int) -> String { String(localized: "대표 글 \(count)개") }
    static var assistantNote: String { String(localized: "비서 메모") }
    static var showAll: String { String(localized: "원문 전체 보기") }
    static var showOwner: String { String(localized: "대표 글 보기") }
    static var showTeam: String { String(localized: "팀 소식에서 보기") }
    /// 팀 소식 칸을 없앤 화면에서 같은 단추.
    static var showRecord: String { String(localized: "기록 보기") }
    static var showResult: String { String(localized: "결과 보기") }
    static var showReport: String { String(localized: "보고 보기") }
    static var closedLead: String { String(localized: "닫힌 팀장") }
    static var expand: String { String(localized: "펼치기") }
    static var collapse: String { String(localized: "접기") }

    /// 단계 꼬리표.
    static func stage(_ stage: OwnerRequestStage) -> String {
        switch stage {
        case .received: String(localized: "넘김")
        case .accepted: String(localized: "PM 확인")
        case .assigned: String(localized: "배정")
        case .inProgress, .unknown: String(localized: "진행 중")
        case .reported: String(localized: "마무리 중")
        case .done: String(localized: "끝남")
        case .blocked: String(localized: "막힘")
        case .dropped: String(localized: "취소됨")
        }
    }
    static func tone(_ stage: OwnerRequestStage) -> Tone {
        switch stage {
        case .received, .accepted, .unknown: .neutral
        case .assigned, .reported: .accent
        case .inProgress: .live
        case .done: .success
        case .blocked: .danger
        case .dropped: .dim
        }
    }
    /// 단계 꼬리표의 도움말(Mac 툴팁·VoiceOver).
    static func stageHelp(_ stage: OwnerRequestStage) -> String {
        switch stage {
        case .received: String(localized: "비서가 PM에게 넘겼고, PM이 앞 일을 마치면 받습니다")
        case .accepted: String(localized: "PM이 받아 살피는 중입니다")
        case .assigned: String(localized: "PM이 팀장에게 맡겼고, 팀장이 아직 받지 않았습니다")
        case .inProgress, .unknown: String(localized: "팀장이 일하는 중입니다")
        case .reported: String(localized: "팀장이 끝냈다고 보고했고, PM이 정리하는 중입니다")
        case .done: String(localized: "PM이 끝났다고 알렸습니다")
        case .blocked: String(localized: "막혔습니다. 까닭을 보세요")
        case .dropped: String(localized: "대표님 말로 비서가 취소했습니다")
        }
    }

    /// 담당: 팀장 한 명은 그 이름, 둘 이상이면 'A 외 n', 링크가 없으면 'PM'(모드의 PM 은 저장 이름이 아니라 'PM', critic A10).
    static func assignee(_ request: OwnerRequest) -> String {
        let names = request.assigneeNames
        guard let first = names.first else { return rankName("conductor", pm: true) }
        let lead = first ?? closedLead
        return names.count == 1 ? lead : String(localized: "\(lead) 외 \(names.count - 1)")
    }

    /// 막힌 일을 바로 푸는 단추의 이름.
    static func unblock(_ kind: RequestUnblock.Kind) -> String {
        switch kind {
        case .decision: String(localized: "결재하기")
        case .siteLogin: String(localized: "로그인하기")
        }
    }

    /// 걸린 시간: 열림 'n분째·n시간째·n일째', 끝남 '1시간 20분 걸림'. 1분이 안 되면 '방금'.
    static func elapsed(_ request: OwnerRequest, now: Date) -> String? {
        guard let seconds = request.elapsed(now: now) else { return nil }
        let minutes = Int(seconds / 60)
        if request.stage.isClosed {
            if minutes < 1 { return String(localized: "1분 안에 끝남") }
            if minutes < 60 { return String(localized: "\(minutes)분 걸림") }
            let hours = minutes / 60, rest = minutes % 60
            if hours >= 48 { return String(localized: "\(hours / 24)일 걸림") }
            return rest == 0 ? String(localized: "\(hours)시간 걸림") : String(localized: "\(hours)시간 \(rest)분 걸림")
        }
        if minutes < 1 { return String(localized: "방금") }
        if minutes < 60 { return String(localized: "\(minutes)분째") }
        let hours = minutes / 60
        return hours >= 48 ? String(localized: "\(hours / 24)일째") : String(localized: "\(hours)시간째")
    }

    /// 접힌 줄의 메타: '담당 · 걸린 시간'.
    static func meta(_ request: OwnerRequest, now: Date) -> String {
        [assignee(request), elapsed(request, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    /// iPhone 줄의 상태 한 줄. 절 제목이 이미 말하는 상태('진행 중'·'막힘'·'끝')는 되풀이하지 않고, 그보다 자세한 단계만 앞에 쓴다.
    static func rowStatus(_ request: OwnerRequest, now: Date) -> String {
        let step: String? = switch request.stage {
        case .received, .accepted, .assigned, .reported, .dropped: stage(request.stage)
        case .inProgress, .unknown, .done, .blocked: nil
        }
        // 'PM 확인 · PM' 처럼 겹치지 않게, 단계를 썼고 맡은 팀장이 없으면 담당은 뺀다.
        let who = step != nil && request.links.isEmpty ? nil : assignee(request)
        return [step, who, elapsed(request, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    /// iPhone 줄의 설명 한 줄: '팀장 · 3/5 · 지금 하는 일'. 끝난 일은 결과를 이어 적는다. 묶음 제목이 말하는 상태는 되풀이하지 않는다.
    static func line(_ request: OwnerRequest, doing: String? = nil) -> String {
        let step: String? = switch request.stage {
        case .received, .accepted, .assigned, .reported, .dropped: stage(request.stage)
        case .inProgress, .unknown, .done, .blocked: nil
        }
        let who = step != nil && request.links.isEmpty ? nil : assignee(request)
        let count = request.stage.isClosed ? nil : request.shownItemCounts.map { "\($0.done)/\($0.total)" }
        return [step, who, count, request.stage.isClosed ? closeText(request).map(plainOneLine) : doing].compactMap { $0 }.joined(separator: " · ")
    }
    /// iPhone 줄 오른쪽의 시간: 열린 일은 'n분째', 끝난 일은 끝난 때.
    static func age(_ request: OwnerRequest, now: Date) -> String {
        guard request.stage.isClosed else { return elapsed(request, now: now) ?? "" }
        return relativeTime(request.closedAt ?? request.stageAt, now: now)
    }

    /// iPhone 줄에 보이는 막힌 까닭·결과 글(머리말 없이).
    static func closeText(_ request: OwnerRequest) -> String? {
        guard request.stage == .blocked || request.stage.isClosed,
              let note = request.closeNote?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty else { return nil }
        return note
    }

    /// 막힘·끝·취소의 한 줄. 다시 맡겨져 진행 중이면 옛 글은 숨긴다.
    static func closeLine(_ request: OwnerRequest) -> String? {
        guard let note = request.closeNote?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty else { return nil }
        switch request.stage {
        case .blocked: return String(localized: "막힌 까닭: \(note)")
        case .done: return String(localized: "끝: \(note)")
        case .dropped: return String(localized: "취소: \(note)")
        default: return nil
        }
    }

    /// 대표가 말로 조건을 덧붙인 때('조건 바뀜 14:05').
    static func amended(_ request: OwnerRequest) -> String? {
        guard let at = request.amendedAt, parseISODate(at) != nil else { return nil }
        return String(localized: "조건 바뀜 \(clockTime(at))")
    }

    /// 팀장별 한 줄: '지시 보냄 / 받아서 일하는 중 / 완료 보고 · 3분 전 / 막힘 보고 · 3분 전'.
    static func linkState(_ link: OwnerRequestLink, now: Date = Date()) -> String {
        switch link.reportedKind {
        case "완료": return String(localized: "완료 보고 · \(relativeTime(link.reportedAt, now: now))")
        case "막힘": return String(localized: "막힘 보고 · \(relativeTime(link.reportedAt, now: now))")
        default: return link.delivered ? String(localized: "받아서 일하는 중") : String(localized: "지시 보냄")
        }
    }

    /// 넘긴 때와 지금 단계가 시작된 때.
    static func times(_ request: OwnerRequest) -> String {
        var parts: [String] = []
        if parseISODate(request.createdAt) != nil { parts.append(String(localized: "넘긴 때 \(clockTime(request.createdAt))")) }
        if !request.stage.isClosed, parseISODate(request.stageAt) != nil, request.stageAt != request.createdAt {
            parts.append(String(localized: "지금 단계 \(clockTime(request.stageAt))부터"))
        }
        if request.stage.isClosed, let closed = request.closedAt, parseISODate(closed) != nil { parts.append(String(localized: "끝난 때 \(clockTime(closed))")) }
        return parts.joined(separator: " · ")
    }

    /// Mac 머리 단추의 도움말.
    static func buttonHelp(_ summary: OwnerRequestSummary?) -> String {
        guard let summary else { return String(localized: "비서가 PM에게 넘긴 요청") }
        return summary.blocked > 0 ? String(localized: "비서가 PM에게 넘긴 요청 \(summary.open)건 · 막힘 \(summary.blocked)")
                                   : String(localized: "비서가 PM에게 넘긴 요청 \(summary.open)건")
    }

    /// VoiceOver 한 줄: '요청: 요약. 진행 중. 담당 결제 연동 · 12분째. 막힌 까닭: …. 조건 바뀜 14:05'.
    /// 카드·줄은 안쪽 글을 지우고 이 한 줄만 읽히므로, 화면에 보이는 막힌 까닭(대표가 할 일)·결과 한 줄·조건 바뀜도 넣는다.
    /// 0.3.5: 시키신 일의 셈('네 가지 중 세 가지 끝')과 카드의 덧줄도 넣는다. 덧줄이 따로 누르는 줄인 iPhone 카드는 뺀 요청(withoutItems)을 준다.
    static func accessibility(_ request: OwnerRequest, now: Date) -> String {
        [String(localized: "요청: \(request.summary)"), stage(request.stage),
         request.shownItemCounts.map { RequestItemsText.spokenCount(total: $0.total, done: $0.done) }, meta(request, now: now),
         request.itemsLine.map(RequestItemsText.line), closeLine(request), amended(request)]
            .compactMap { $0 }.joined(separator: ". ")
    }
}

/// 옛 Mac 대화 화면의 왼쪽 자리.
enum RequestBoardLayout {
    /// 대화 왼쪽의 받는 이 목록 230 + 선 1. 팀 칸을 없앤 화면에는 없다: 목록 그리기와 입력칸 비킴이 모두 이 값을 본다.
    static let recipientListWidth: CGFloat = 230
    static func leading(roomsHidden: Bool) -> CGFloat { roomsHidden ? 0 : recipientListWidth + 1 }
}

/// 다섯 칸 걸음 점(6pt, 사이 4). 지금 칸은 단계 색, 지난 칸은 ink3, 남은 칸은 선 색. 장식이라 VoiceOver 는 건너뛴다.
struct RequestStepDots: View {
    let request: OwnerRequest
    var body: some View {
        let current = request.stepIndex
        let tone = RequestBoardText.tone(request.stage)
        HStack(spacing: 4) {
            ForEach(0..<5, id: \.self) { index in
                Circle()
                    .fill(index == current ? (tone == .neutral ? CE.ink2 : tone.color) : index < current ? CE.ink3 : CE.line)
                    .frame(width: 6, height: 6)
            }
        }
        .accessibilityHidden(true)
    }
}

/// iPhone 의 펼친 줄: 다섯 단계를 글로 잇는다('넘김 › PM 확인 › 배정 › 진행 중 › 끝남'). 지금 단계만 진하다.
/// 지금 단계는 줄의 접근성 이름이 이미 읽으므로 VoiceOver 는 건너뛴다.
private struct RequestStepPath: View {
    let request: OwnerRequest
    var body: some View {
        Text(path).font(CEFont.secondary).lineSpacing(CELeading.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityHidden(true)
    }
    private var path: AttributedString {
        let current = request.stepIndex
        let steps: [OwnerRequestStage] = [.received, .accepted, .assigned, request.stage == .reported ? .reported : .inProgress, .done]
        var out = AttributedString()
        for (index, step) in steps.enumerated() {
            if index > 0 {
                var mark = AttributedString(" › ")
                mark.foregroundColor = CE.ink3
                out.append(mark)
            }
            var name = AttributedString(RequestBoardText.stage(step))
            name.foregroundColor = index == current ? CE.ink : CE.ink3
            if index == current { name.font = CEFont.secondary.weight(.semibold) }
            out.append(name)
        }
        return out
    }
}

/// 목록 한 줄의 판(요청판·결정 기록·보관함). 깔끔은 테두리 없는 회색 면 하나, 다른 테마는 옅은 면과 1pt 선.
/// `flash`: 방금 찾아온 줄. 깔끔은 면이 잠깐 진해지고, 다른 테마는 강조색 테두리가 켜진다.
struct ListRowPlate: ViewModifier {
    @Environment(\.sidePanel) private var panel
    var flash = false
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: (!isMac || panel != nil) && CE.borderless ? CERadius.card : CERadius.r(14), style: .continuous)
        if CE.borderless {
            content.background {
                shape.fill(panel != nil ? CE.panelCardFill : CE.palette.leadBubble)
                if flash { shape.fill(CE.selectionFill) }
            }
        } else {
            content
                .background(CE.wash.opacity(0.04), in: shape)
                .overlay { shape.strokeBorder(flash ? CE.accent : CE.wash.opacity(0.09), lineWidth: flash ? 2 : 1) }
        }
    }
}

extension AppStore {
    /// 막힌 요청을 바로 푸는 자리. 그 카드가 아직 열려 있을 때만 있다: 이미 답한 카드나 모르는 카드로 보내지 않는다.
    func unblocking(_ request: OwnerRequest) -> RequestUnblock? {
        guard request.stage == .blocked, let way = request.unblock,
              decisions.contains(where: { $0.status == "open" && $0.id.utf8.elementsEqual(way.decisionId.utf8) }) else { return nil }
        return way
    }
}

extension Router {
    /// 막힌 일을 막고 있는 카드로 간다. 요청을 보이던 시트가 있으면 닫고, 결재함에서 그 카드를 연다.
    func unblock(_ way: RequestUnblock) {
        leaveRequestItems()
        openDecision(way.decisionId)
    }
}

/// 회색 판 위의 알약 단추(iPhone 요청판 줄). 바로 푸는 단추만 채운다.
private struct RequestPillStyle: ButtonStyle {
    var filled = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(CEFont.body.weight(.medium)).foregroundStyle(filled ? CE.filledInk(enabled: true) : CE.ink)
            .multilineTextAlignment(.center)
            .padding(.horizontal, isMac ? 14 : 16).padding(.vertical, isMac ? 5 : 8)
            .frame(minHeight: isMac ? 32 : 44)
            .background(filled ? CE.filledFill(enabled: true) : CE.controlFill, in: CECapsule())
            .contentShape(CECapsule())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// 요청판 목록(iPhone·Mac 칸·시트가 같이 쓴다). 막힘 → 진행 중 → 끝난 요청(5개, 더 보기로 50개까지).
struct RequestBoardList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 시트 안이면 글로 갈 때 시트를 닫는다.
    var inSheet = false
    /// Mac 시트의 다시 읽기 단추. 한 줄을 혼자 차지하지 않게 첫 절 머리('막힘 1') 줄 오른쪽에 둔다(절이 없으면 맨 위 오른쪽).
    /// iPhone 시트는 당겨서 새로 고침만 쓰고, Mac 칸은 머리에 이미 있어 nil 이다.
    var refresh: (() -> Void)? = nil
    @State private var expanded: Set<String> = []
    /// 접어 둔 일까지 모두 보이는 요청. 줄이 아니라 여기서 들고 있어, 요청이 막힘과 진행 중 사이를 옮겨도 읽던 것이 접히지 않는다. 화면을 떠나면 비운다.
    @State private var unfolded: Set<String> = []
    @State private var showAllClosed = false
    @State private var flashID: String?
    @State private var seen: Seen?
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.sidePanel) private var side
    @Environment(\.ceTabVisible) private var tabVisible
    /// iPhone 의 꼴(묶음이 판 하나, 새 결과 먼저). Mac 의 시트만 줄마다 판이 있다.
    private var grouped: Bool { !isMac || side != nil }

    private var panel: RequestBoardPanel { store.requestBoard }

    var body: some View {
        ScrollViewReader { proxy in
            VStack(alignment: .leading, spacing: 10) { notices; content }
            .onChange(of: router.requestBoardFocusID, initial: true) { _, id in focus(id, proxy: proxy) }
            .onChange(of: panel.list) { _, _ in focus(router.requestBoardFocusID, proxy: proxy) }
        }
        .onChange(of: finished, initial: true) { old, new in
            guard grouped else { return }
            if old.projectID != new.projectID { markSeen(old) }
            recall(new)
        }
        .onDisappear { unfolded = []; if grouped { markSeen(finished) } }
        .onChange(of: tabVisible) { _, now in if !now { unfolded = [] } }
        // Mac 의 칸은 숨어도 지워지지 않는다. 다른 칸으로 가거나 닫으면 iPhone 에서 이 화면을 닫은 것과 같다.
        .onChange(of: isMac && side != nil && tabVisible) { was, now in
            guard isMac, side != nil else { return }
            if was, !now { markSeen(finished) } else if now { seen = nil; recall(finished) }
        }
        #if os(macOS)
        // 칸을 연 채 앱을 끝내면 닫힌다는 소식이 오지 않는다. 보고 있던 목록은 본 것이다.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
            if side != nil, tabVisible { markSeen(finished) }
        }
        #endif
        .task(id: store.requestBoardTaskID) { await sync(force: false) }
    }

    /// 요약이 바뀌면 다시 읽는다(첫 번째는 바로, 그 뒤는 잇따른 바뀜을 묶으려고 0.25초 기다린다).
    private func sync(force: Bool) async {
        guard let key = store.requestBoardReloadKey, let project = store.selectedProjectID, store.connectionStatus == .connected else { return }
        // 기다리는 것은 같은 서버·프로젝트의 목록이 있을 때만이다. 프로젝트를 바꾼 직후에는 앞 프로젝트 목록을 0.25초 보이지 않고 바로 읽는다.
        if panel.showsList(for: store.api, projectID: project) && !force {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
        }
        await panel.sync(store.api, projectID: project, key: key, force: force)
    }

    /// 지금 고른 프로젝트의 목록(다른 서버·프로젝트의 목록이 남아 있으면 nil: 그 줄을 펼쳐 글로 가면 이 대화에 없는 글을 찾는다).
    private var currentList: OwnerRequestList? {
        guard let project = store.selectedProjectID, panel.showsList(for: store.api, projectID: project), let list = panel.list else { return nil }
        return store.serverRequestItems ? list : OwnerRequestList(open: list.open.map(\.withoutItems), closed: list.closed.map(\.withoutItems))
    }

    @ViewBuilder private var notices: some View {
        if store.connectionStatus != .connected || store.lastSeen != nil {
            InlineNotice(tone: .neutral, icon: "wifi.slash", title: RequestBoardText.offline)
        } else if currentList != nil, let error = panel.error {
            InlineNotice(tone: .attention, title: RequestBoardText.refreshFailed, detail: error,
                         actionTitle: String(localized: "다시 시도"), action: { Task { await sync(force: true) } }, wrapsAction: true)
        }
    }

    @ViewBuilder private var content: some View {
        if panel.unsupported {
            InlineNotice(tone: .neutral, icon: "arrow.up.circle", title: RequestBoardText.unsupportedTitle, detail: RequestBoardText.unsupportedDetail)
        } else if let list = currentList {
            let parts = RequestBoardSections.split(list)
            if parts.blocked.isEmpty && parts.open.isEmpty && parts.closed.isEmpty {
                if refresh != nil { HStack { Spacer(minLength: 0); refreshButton } }
                EmptyTile(icon: "list.bullet.rectangle.portrait", title: RequestBoardText.emptyTitle, detail: RequestBoardText.emptyDetail)
            } else {
                if parts.blocked.isEmpty && parts.open.isEmpty {
                    HStack(alignment: .center, spacing: 8) {
                        Text(RequestBoardText.nothingOpen).font(CEFont.note).foregroundStyle(CE.ink2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if refresh != nil { refreshButton }
                    }
                    .padding(.vertical, 4)
                }
                let closed = RequestSeen.split(parts.closed, seen: grouped ? seen?.ids : nil)
                freshSection(closed.fresh)
                // 시트에서 맨 위에 오는 절만 제목 막대에 붙는다(Mac 시트는 그 줄에 다시 읽기 단추가 있다).
                let first = grouped && !inSheet || !closed.fresh.isEmpty ? nil : !parts.blocked.isEmpty ? RequestBoardText.sectionBlocked : !parts.open.isEmpty ? RequestBoardText.sectionOpen : nil
                section(RequestBoardText.sectionBlocked, parts.blocked, first: first)
                section(RequestBoardText.sectionOpen, parts.open, first: first)
                closedSection(closed.rest)
            }
        } else if let error = panel.error {
            InlineNotice(tone: .danger, title: RequestBoardText.loadFailed, detail: error,
                         actionTitle: String(localized: "다시 시도"), action: { Task { await sync(force: true) } }, wrapsAction: true)
        } else {
            EmptyTile(loading: true, title: RequestBoardText.loading)
        }
    }

    @ViewBuilder private func section(_ title: String, _ rows: [OwnerRequest], first: String?) -> some View {
        if !rows.isEmpty {
            // 요청이 아니라 남은 일을 센다. 하나씩만 시켰으면 요청 수와 같다.
            sectionHeader(title, count: rows.reduce(0) { $0 + $1.tasksLeft }, refreshes: title == first)
            group(rows)
        }
    }

    /// 한 묶음이 판 하나이고 줄은 가는 선으로 나뉜다. Mac 시트는 줄마다 판이 있다.
    @ViewBuilder private func group(_ rows: [OwnerRequest], fresh: Bool = false) -> some View {
        if grouped { VStack(spacing: 0) {
            ForEach(rows) { request in
                if request.id != rows.first?.id { Rectangle().fill(CE.line).frame(height: 1 / displayScale).padding(.leading, RequestBoardRow.textInset(typeSize)) }
                row(request, fresh: fresh)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: CE.borderless ? CERadius.card : CERadius.r(14), style: .continuous))
        .modifier(ListRowPlate())
        } else { ForEach(rows) { row($0) } }
    }

    /// 끝났는데 아직 보지 않은 일. 이 목록을 닫으면 본 것이 되어 다음에는 '끝난 요청'에 있다.
    @ViewBuilder private func freshSection(_ rows: [OwnerRequest]) -> some View {
        if !rows.isEmpty {
            sectionHeader(RequestBoardText.sectionFresh, count: rows.count, refreshes: inSheet)
            group(rows, fresh: true)
        }
    }
    private struct Seen: Equatable { let projectID: String; var ids: Set<String> }
    private struct Finished: Equatable { let projectID: String?; let ids: Set<String>? }
    private var finished: Finished {
        Finished(projectID: store.selectedProjectID, ids: currentList.map { Set(RequestBoardSections.split($0).closed.map(\.id)) })
    }
    /// 목록이 오면 이 기기에서 본 기록을 붙든다. 보는 동안 끝난 일은 새 결과로 들어온다.
    private func recall(_ now: Finished) {
        guard let project = now.projectID, let ids = now.ids, seen?.projectID != project else { return }
        let known = RequestSeen.load(namespace: store.writeNamespace, projectID: project, defaults: store.navigationDefaults)
        seen = Seen(projectID: project, ids: Self.sampleFresh ? [] : known ?? ids)
        if known == nil { RequestSeen.save(ids, namespace: store.writeNamespace, projectID: project, defaults: store.navigationDefaults) }
    }
    private func markSeen(_ last: Finished) {
        guard let project = last.projectID, let ids = last.ids, seen?.projectID == project else { return }
        RequestSeen.save(ids, namespace: store.writeNamespace, projectID: project, defaults: store.navigationDefaults)
    }
    /// 화면 견본: `--fresh-results` 는 끝난 요청을 아직 보지 않은 것으로 보인다.
    private static var sampleFresh: Bool {
        #if DEBUG
        LaunchOptions.demo && LaunchOptions.arguments.contains("--fresh-results")
        #else
        false
        #endif
    }

    /// 다시 읽기 단추(Mac 시트). 칸 머리의 단추와 같은 모양·같은 길.
    @ViewBuilder private var refreshButton: some View {
        if let refresh {
            SettingsRefreshButton(label: RequestBoardText.refresh, busy: panel.loading, action: refresh)
                .disabled(store.connectionStatus != .connected)
                .layoutProbe("request.sheet.refresh")
        }
    }

    @ViewBuilder private func closedSection(_ rows: [OwnerRequest]) -> some View {
        if !rows.isEmpty {
            // 열린 요청이 없으면 이 절이 첫 절이다(다시 읽기 단추는 위 '열린 요청 없음' 줄에 있다).
            sectionHeader(RequestBoardText.sectionClosed, count: rows.count)
            let shown = showAllClosed ? rows : Array(rows.prefix(5))
            group(shown)
            if rows.count > 5 && !showAllClosed {
                Button(RequestBoardText.moreClosed(rows.count - 5)) { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showAllClosed = true } }
                    .ceGhostButton().controlSize(.regular)
                    .frame(maxWidth: .infinity)
            }
            // 다 펼쳤을 때만(몇 개 없는 목록에서 '최근 50개'는 뜻이 없다). Mac 시트는 늘 적는다.
            if showAllClosed || (!grouped && rows.count <= 5) {
                Text(RequestBoardText.latestOnly).font(CEFont.caption).foregroundStyle(CE.ink3)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private func sectionHeader(_ title: String, count: Int, refreshes: Bool = false) -> some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                Text(title).font(grouped ? CEFont.section : CEFont.meta.weight(.semibold)).foregroundStyle(grouped ? CE.ink : CE.ink2)
                // 답은 다 왔고 PM 이 마무리만 하는 중이면 남은 일이 없다.
                if count > 0 { Text("\(count)").font(grouped ? CEFont.secondary : CEFont.meta).monospacedDigit().foregroundStyle(grouped ? CE.ink2 : CE.ink3) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if refreshes && refresh != nil {
                Spacer(minLength: 4)
                refreshButton
            }
        }
        // iPhone: 절 사이는 24, 맨 위 절은 제목 막대 바로 아래.
        .padding(.top, isMac ? 6 : refreshes ? 0 : 14)
        .padding(.leading, isMac && grouped ? 4 : 0)
    }

    private func row(_ request: OwnerRequest, fresh: Bool = false) -> some View {
        RequestBoardRow(request: request, expanded: expanded.contains(request.id), flash: flashID == request.id, fresh: fresh, unfolded: unfolded.contains(request.id),
                        onUnfold: {
                            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) {
                                if unfolded.contains(request.id) { unfolded.remove(request.id) } else { unfolded.insert(request.id) }
                            }
                        },
                        onToggle: {
                            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) {
                                if expanded.contains(request.id) { expanded.remove(request.id) } else { expanded.insert(request.id) }
                            }
                        },
                        onJump: { jump in
                            if inSheet, !store.opensAsRecord(jump) { router.requestBoardSheet = false }
                            // 보고를 보고 돌아오면 이 요청이 다시 펼쳐져 있다.
                            router.aingStage?.requestID = request.id
                            store.openRequestJump(jump, router: router)
                        },
                        onTalk: {
                            if inSheet { router.requestBoardSheet = false }
                            router.move { router.openChat(nil); router.focusComposer &+= 1 }
                        },
                        onUnblock: { router.unblock($0) })
            .id(request.id)
    }

    /// 대화 안 요청 카드를 누르면: 그 줄로 가서 펼치고 잠깐 강조한다. 아직 목록에 없으면 목록이 오면 다시 한다.
    private func focus(_ id: String?, proxy: ScrollViewProxy) {
        guard let id, let request = panel.request(id) else { return }
        if request.stage.isClosed, !(panel.list?.closed.prefix(5).contains { $0.id == id } ?? false) {
            showAllClosed = true
        }
        expanded.insert(id)
        flashID = id
        router.requestBoardFocusID = nil
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { proxy.scrollTo(id, anchor: .top) }
            try? await Task.sleep(for: .seconds(1.6))
            if flashID == id { withAnimation(CEMotion.fade) { flashID = nil } }
        }
    }
}

/// 요청판의 한 줄. Mac 시트는 ProjectRulesView 줄과 같은 판(안쪽 14/12). iPhone 과 Mac 의 비서 칸은 왼쪽 그림이 상태를 말하고, 제목과 설명 한 줄만 둔다
/// (꼬리표·단계 점·까닭 상자 없음). 막힌 요청은 까닭을 다 보이고 비서에게 바로 말하는 단추를 둔다. 갈 곳이 분명하면(unblock) 그리로 가는 단추가 그 앞에 선다.
struct RequestBoardRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.sidePanel) private var panel
    let request: OwnerRequest
    let expanded: Bool
    var flash = false
    /// iPhone: 끝났는데 아직 보지 않은 일.
    var fresh = false
    /// 접어 둔 일까지 모두 보인다.
    var unfolded = false
    let onUnfold: () -> Void
    let onToggle: () -> Void
    let onJump: (RequestJump) -> Void
    /// iPhone: 막힌 요청에서 비서 대화의 입력칸으로 간다.
    let onTalk: () -> Void
    /// 막힌 요청을 막고 있는 결재나 로그인 카드로 간다.
    let onUnblock: (RequestUnblock) -> Void
    @State private var fullQuote = false

    var body: some View {
        // 0.5.1: 한 번에 시킨 일이 여럿이면 일마다 한 줄이다. 하나면 줄이 비어 있고 전과 같다.
        RequestTaskHold(rows: store.taskRows(request)) { tasks in
            #if os(iOS)
            phone(tasks)
            #else
            if panel != nil { phone(tasks) } else { plated(tasks) }
            #endif
        }
    }

    // MARK: 0.5.1 여러 일의 줄

    /// 펼치면 자세한 목록이 일 줄을 대신한다(같은 이름이 두 번 나오지 않게). 자세한 목록이 없는 서버면 일 줄을 모두 편다.
    private var listsItems: Bool { expanded && request.hasItemList }
    private func shownTasks(_ tasks: [RequestTaskRow]) -> [RequestTaskRow] { RequestTaskFold.split(tasks, all: expanded || unfolded).shown }
    private func foldedTasks(_ tasks: [RequestTaskRow]) -> [RequestTaskRow] { expanded ? [] : RequestTaskFold.split(tasks).hidden }
    private func foldButton(_ hidden: [RequestTaskRow], of tasks: [RequestTaskRow]) -> some View {
        RequestTaskFoldButton(title: RequestTaskText.more(hidden, of: tasks), open: unfolded, action: onUnfold)
        .layoutProbe("request.more.\(request.id)")
    }
    private func spoken(_ tasks: [RequestTaskRow]) -> String {
        RequestTaskText.spoken(request, rows: listsItems ? [] : shownTasks(tasks), now: Date())
    }

    #if os(macOS)
    private func plated(_ tasks: [RequestTaskRow]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button(action: onToggle) { collapsed(tasks).contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tasks.isEmpty ? RequestBoardText.accessibility(request, now: Date()) : spoken(tasks))
                .accessibilityHint(expanded ? RequestBoardText.collapse : RequestBoardText.expand)
                .help(store.calling(RequestBoardText.stageHelp(request.stage)))
            if !tasks.isEmpty {
                let hidden = foldedTasks(tasks)
                if !hidden.isEmpty { foldButton(hidden, of: tasks) }
                // 접는 단추가 일 줄 바로 아래에 오도록 나머지 줄은 단추 뒤에 둔다. 위의 단추가 이미 읽어 준다.
                VStack(alignment: .leading, spacing: 6) { foot }
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    .onTapGesture(perform: onToggle).accessibilityHidden(true)
            }
            if let way = store.unblocking(request) {
                Button(RequestBoardText.unblock(way.kind)) { onUnblock(way) }.ceProminentButton().controlSize(.small)
                    .layoutProbe("request.unblock.\(request.id)")
            }
            if expanded { detail(tasks).transition(.opacity) }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(ListRowPlate(flash: flash))
        .contextMenu { jumpButtons(menu: true) }
        .layoutProbe("request.row.\(request.id)")
    }

    private func collapsed(_ tasks: [RequestTaskRow]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Tag(RequestBoardText.stage(request.stage), tone: RequestBoardText.tone(request.stage))
                if tasks.isEmpty || listsItems {
                    Text(tasks.isEmpty ? request.summary : RequestItemsText.title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        .lineSpacing(CELeading.body).lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    RequestTaskRows(rows: shownTasks(tasks), full: expanded) { EmptyView() }
                }
                Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3)
                    .rotationEffect(.degrees(expanded ? 180 : 0))
            }
            if tasks.isEmpty { foot }
        }
    }

    /// 제목 아래: 담당과 시간, 막힌 까닭, 조건 바뀜, 걸음 점.
    @ViewBuilder private var foot: some View {
        RequestClock(request: request, text: RequestBoardText.meta).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
        if let line = RequestBoardText.closeLine(request) {
            KeptText(line).font(CEFont.secondary).foregroundStyle(request.stage == .blocked ? CE.danger : CE.ink2)
                .lineSpacing(CELeading.secondary).lineLimit(expanded ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, request.stage == .blocked ? 8 : 0).padding(.vertical, request.stage == .blocked ? 5 : 0)
                .background(request.stage == .blocked ? CE.danger.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: CERadius.r(8), style: .continuous))
        }
        if let amended = RequestBoardText.amended(request) {
            Text(amended).font(CEFont.caption).foregroundStyle(CE.ink3)
        }
        RequestStepDots(request: request)
    }

    #endif

    // MARK: iPhone 과 Mac 의 비서 칸

    @Environment(\.dynamicTypeSize) private var typeSize
    /// 글이 시작되는 자리. 아주 큰 글자에서는 펼친 내용이 줄의 폭을 다 쓴다.
    static func textInset(_ size: DynamicTypeSize) -> CGFloat { size.isAccessibilitySize ? 14 : 45 }

    private func phone(_ tasks: [RequestTaskRow]) -> some View {
        let large = typeSize.isAccessibilitySize, hidden = foldedTasks(tasks)
        // 여럿이면 막힌 까닭은 일 줄 아래에 따로 한 번 적는다.
        let reason = tasks.isEmpty || request.stage != .blocked ? nil : RequestBoardText.closeText(request)
        return VStack(alignment: .leading, spacing: 0) {
            Button(action: onToggle) {
                Group {
                    if tasks.isEmpty || listsItems { phoneLine(large: large, title: tasks.isEmpty ? request.summary : RequestItemsText.title, reasoned: tasks.isEmpty) }
                    else { phoneTasks(shownTasks(tasks), stage: RequestTaskText.stage(request, rows: tasks), large: large, last: hidden.isEmpty && reason == nil) }
                }
                .contentShape(Rectangle())
            }
                .buttonStyle(.plain)
                .modifier(PanelPlateHover(radius: 0))
                .help(isMac ? store.calling(RequestBoardText.stageHelp(request.stage)) : "")
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tasks.isEmpty ? spoken : spoken(tasks))
                .accessibilityHint(expanded ? RequestBoardText.collapse : RequestBoardText.expand)
            if !hidden.isEmpty { foldButton(hidden, of: tasks).padding(.leading, Self.textInset(typeSize)).padding(.trailing, 14) }
            if let reason {
                KeptText(reason).font(CEFont.body).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.body).lineLimit(expanded ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, Self.textInset(typeSize)).padding(.trailing, 14).padding(.top, hidden.isEmpty ? 6 : 0).padding(.bottom, 11)
                    .contentShape(Rectangle())
                    .onTapGesture(perform: onToggle).accessibilityHidden(true)
            }
            if request.stage == .blocked {
                ChipFlow(spacing: 8) {
                    if let way = store.unblocking(request) {
                        Button(RequestBoardText.unblock(way.kind)) { onUnblock(way) }
                            .buttonStyle(RequestPillStyle(filled: true))
                            .layoutProbe("request.unblock.\(request.id)")
                    }
                    Button(String(localized: "\(SecretaryCharacter.name)에게 말하기"), action: onTalk)
                        .buttonStyle(RequestPillStyle())
                        .layoutProbe("request.talk.\(request.id)")
                }
                    .padding(.leading, Self.textInset(typeSize)).padding(.trailing, 14).padding(.bottom, 13)
            }
            if expanded { phoneDetail(tasks).padding(.leading, Self.textInset(typeSize)).padding(.trailing, 14).padding(.top, 4).padding(.bottom, 14).transition(.opacity) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background { if flash { CE.selectionFill } }
        .contextMenu { jumpButtons(menu: true) }
        .layoutProbe("request.row.\(request.id)")
    }

    /// 여럿을 시킨 요청의 일 줄. 시간과 펼침 표시는 첫 줄 오른쪽에 한 번만 있다. 아무도 하고 있지 않으면 아래에 단계 한 마디를 둔다.
    private func phoneTasks(_ tasks: [RequestTaskRow], stage: String?, large: Bool, last: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            RequestTaskRows(rows: tasks, full: expanded) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if !large { age }
                    chevron
                }
            }
            // 큰 글자에서는 이름 옆에 자리가 없어 시간도 줄 아래에 둔다.
            if large || stage != nil {
                HStack(alignment: .top, spacing: 12) {
                    StatusMark(kind: .waiting).hidden().frame(height: 0)
                    RequestClock(request: request) { [stage, large ? RequestBoardText.age($0, now: $1) : nil].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
                        .font(CEFont.secondary).foregroundStyle(CE.ink2).multilineTextAlignment(.leading)
                        .lineLimit(expanded ? nil : large ? 3 : 1).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, stage == nil ? 0 : 3)
            }
        }
        .padding(.horizontal, 14).padding(.top, 11).padding(.bottom, last ? 11 : 0)
        .frame(minHeight: 44)
    }
    private var chevron: some View {
        Image(systemName: "chevron.down").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3)
            .rotationEffect(.degrees(expanded ? 180 : 0))
    }

    private func phoneLine(large: Bool, title: String, reasoned: Bool) -> some View {
        let line = RequestBoardText.line(request, doing: store.doing(request))
        return HStack(alignment: .top, spacing: 12) {
            StatusMark(kind: .of(request, fresh: fresh))
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        .lineLimit(expanded ? nil : 2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !large { age }
                    chevron
                }
                Group {
                    // 큰 글자에서는 제목 옆에 자리가 없어 시간을 설명에 잇는다.
                    if large { RequestClock(request: request) { [line, RequestBoardText.age($0, now: $1)].filter { !$0.isEmpty }.joined(separator: " · ") } }
                    else if !line.isEmpty { Text(line).monospacedDigit() }
                }
                .font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(expanded ? nil : large ? 3 : 1)
                .fixedSize(horizontal: false, vertical: true)
                if reasoned, request.stage == .blocked, let note = RequestBoardText.closeText(request) {
                    KeptText(note).font(CEFont.body).foregroundStyle(CE.ink)
                        .lineSpacing(CELeading.body).lineLimit(expanded ? nil : 3)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 3)
                }
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(minHeight: 44)
    }
    private var age: some View {
        RequestClock(request: request, text: RequestBoardText.age).font(CEFont.secondary).foregroundStyle(CE.ink3).lineLimit(1).fixedSize()
    }
    private var spoken: String {
        [fresh ? RequestBoardText.sectionFresh : nil, RequestBoardText.accessibility(request, now: Date()), store.doing(request)].compactMap { $0 }.joined(separator: ". ")
    }

    private func phoneDetail(_ tasks: [RequestTaskRow]) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if request.hasItemList { RequestItemsList(projectID: request.projectId, requestID: request.id, titled: tasks.isEmpty, waiting: tasks) }
            if !request.quote.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(request.sourceMessageIds.count > 1 ? RequestBoardText.ownerWordsCount(request.sourceMessageIds.count) : RequestBoardText.ownerWords)
                        .font(CEFont.secondary).foregroundStyle(CE.ink2)
                    ClampedText(limit: 6, open: fullQuote) {
                        Text(request.quote).font(CEFont.body).foregroundStyle(CE.ink).lineSpacing(CELeading.body)
                            .textSelection(.enabled)
                    } more: {
                        if !fullQuote {
                            Button { fullQuote = true } label: {
                                Text(RequestBoardText.showAll).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.accent)
                                    .padding(.vertical, 2).quietHitArea()
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            if let note = request.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(RequestBoardText.assistantNote).font(CEFont.secondary).foregroundStyle(CE.ink2)
                    KeptText(note).font(CEFont.body).foregroundStyle(CE.ink).lineSpacing(CELeading.body)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            // 팀장 하나가 아직 보고 없이 일하는 중이면 위 상태 줄과 같은 말이라 뺀다.
            if request.links.count > 1 || request.links.contains(where: { $0.reportedKind != nil || $0.reportMessageId?.isEmpty == false || !$0.delivered }) {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(request.links.enumerated()), id: \.offset) { _, link in linkRow(link) }
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                if !request.stage.isClosed { RequestStepPath(request: request) }
                let took = request.stage.isClosed ? RequestBoardText.elapsed(request, now: Date()) ?? "" : ""
                let times = [RequestBoardText.times(request), took, RequestBoardText.amended(request) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
                if !times.isEmpty {
                    Text(times).font(CEFont.secondary).foregroundStyle(CE.ink2).monospacedDigit()
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            TeamWrapLayout(spacing: 8, lineSpacing: 8) { jumpButtons(menu: false) }
        }
    }

    // MARK: Mac 시트의 펼친 내용

    @ViewBuilder private func detail(_ tasks: [RequestTaskRow]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if request.hasItemList { RequestItemsList(projectID: request.projectId, requestID: request.id, titled: tasks.isEmpty, waiting: tasks).padding(.bottom, 4) }
            if !request.quote.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text(request.sourceMessageIds.count > 1 ? RequestBoardText.ownerWordsCount(request.sourceMessageIds.count) : RequestBoardText.ownerWords)
                        .font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink3)
                    ClampedText(limit: 6, open: fullQuote, spacing: 3) {
                        Text(request.quote).font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                            .textSelection(.enabled)
                    } more: {
                        if !fullQuote {
                            Button(RequestBoardText.showAll) { fullQuote = true }
                                .buttonStyle(.plain).font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.accent)
                        }
                    }
                }
            }
            if let note = request.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                Text("\(RequestBoardText.assistantNote): \(note)").font(CEFont.caption).foregroundStyle(CE.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(request.links.enumerated()), id: \.offset) { _, link in linkRow(link) }
            let times = RequestBoardText.times(request)
            if !times.isEmpty { Text(times).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit() }
            TeamWrapLayout(spacing: 8, lineSpacing: 8) { jumpButtons(menu: false) }
        }
    }

    private func linkRow(_ link: OwnerRequestLink) -> some View {
        let tone: Tone = link.reportedKind == "완료" ? .success : link.reportedKind == "막힘" ? .danger : link.delivered ? .live : .neutral
        // 좁은 칸에서는 상태를 이름 아래 줄에 둔다.
        let lines = panel == nil ? AnyLayout(HStackLayout(spacing: 8)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
        return HStack(spacing: 8) {
            StatusDot(tone: tone, size: 7)
            lines {
                Text(link.memberName ?? RequestBoardText.closedLead).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
                Text(RequestBoardText.linkState(link)).font(isMac && panel == nil ? CEFont.caption : CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
            }
            Spacer(minLength: 4)
            if let report = link.reportMessageId, !report.isEmpty {
                Button { onJump(.result(report)) } label: { Text(RequestBoardText.showReport).quietHitArea(14) }
                    .buttonStyle(.plain).font((isMac ? CEFont.caption : CEFont.secondary).weight(.semibold)).foregroundStyle(CE.accent).fixedSize()
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func jumpButtons(menu: Bool) -> some View {
        ForEach(Array(request.jumpTargets.enumerated()), id: \.offset) { _, jump in
            let title: String = {
                switch jump {
                case .ownerMessage: RequestBoardText.showOwner
                case .teamRecord: store.roomsHidden ? RequestBoardText.showRecord : RequestBoardText.showTeam
                case .result: RequestBoardText.showResult
                }
            }()
            if menu { Button(title) { onJump(jump) } }
            else if isMac { ChatJumpChip(title: title) { onJump(jump) } }
            else { Button(title) { onJump(jump) }.buttonStyle(RequestPillStyle()) }
        }
    }
}

/// 'n분째'가 든 한 줄. 1분마다 이 글만 다시 그린다.
private struct RequestClock: View {
    let request: OwnerRequest
    let text: (OwnerRequest, Date) -> String
    var body: some View {
        let _ = MinuteClock.shared.minute
        Text(text(request, Date())).monospacedDigit()
    }
}

/// 값이 오기 전의 한 줄(54). 실제 줄과 높이가 같다.
struct NowRowPlaceholder: View {
    var height: CGFloat = 54
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            CECapsule().fill(CE.wash.opacity(0.08)).frame(width: 168, height: 9)
            CECapsule().fill(CE.wash.opacity(0.05)).frame(width: 104, height: 8)
        }
        .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
        .overlay(alignment: .bottom) { if !CE.macClean { Rectangle().fill(CE.line).frame(height: 1) } }
        .accessibilityHidden(true)
    }
}

/// 30초마다 걸린 시간을 다시 그리는 시계의 시작점(한 번 정한다).
enum ChatReplyIndicatorsClock {
    static let epoch = Date()
}

/// 요청판 시트(iPhone·세 칸이 아닌 Mac 화면).
struct RequestBoardSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        // 다시 읽기 단추가 목록 위 한 줄을 혼자 차지해 부제와 첫 절 사이가 크게 비었다(검토 app-ui-13). iPhone 은 당겨서 새로 고침만,
        // Mac 은 첫 절 머리 줄 오른쪽에 둔다.
        // iPhone 은 뒤 대화의 머리가 프로젝트 이름을 이미 보여 부제를 두지 않는다.
        CESheet(RequestBoardText.title, subtitle: isMac ? store.currentProjectName : nil, icon: "list.bullet.rectangle.portrait", width: 560) {
            #if os(macOS)
            RequestBoardList(inSheet: true, refresh: refresh)
            #else
            RequestBoardList(inSheet: true)
            #endif
        }
        #if os(iOS)
        .refreshable { await store.refreshRequestBoard() }
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        // 결과와 보고는 요청판을 닫지 않고 그 위에 한 장으로 뜬다. 닫으면 보던 줄로 돌아온다.
        .sheet(item: Binding(get: { router.requestBoardSheet ? router.recordSource : nil }, set: { router.recordSource = $0 })) { RecordSourceSheet(selection: $0).id($0.id) }
        // 모드가 꺼지면(다른 기기에서 끔) 시트를 닫는다.
        .onChange(of: store.projectSecretary == nil) { _, off in if off { router.recordSource = nil; router.requestBoardSheet = false } }
    }

    private func refresh() { Task { await store.refreshRequestBoard() } }
}
