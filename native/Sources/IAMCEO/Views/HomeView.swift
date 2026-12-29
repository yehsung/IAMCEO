import SwiftUI
import Observation
import UniformTypeIdentifiers

/// 홈 — "지금". It answers four questions, in this order, and nothing else:
/// 지금 상황 (what is going on) · 내 차례 (what waits on me) · 팀 (who is working on what) · 진척 (how far along),
/// plus 최근 (the latest results). Mac: 지금 상황 full width, then 내 차례 | 팀·진척·최근. iPhone: one column.
/// Cards with nothing to show are not drawn. Rows are compact (mark · title · quiet context · at most one action);
/// explanations live in tooltips and details. CLI state is never presented as task completion.
struct HomeView: View {
    /// 0.4.0 세 칸: 오른쪽 칸이 홈의 한 부분만 그린다. 셈과 누름은 홈과 같고 모양만 카드 대신 줄이다.
    /// 0.5.0 iPhone 비서 틀: `owner` 는 결재함의 '할 일'(대표가 답하거나 할 것 가운데 결재가 아닌 것), `situation` 은 아잉이 화면의
    /// '지금 상황'과 그 아래 접힌 '진척' 한 줄이다. 둘 다 카드로 그린다.
    enum Part { case page, turn, todos, board, owner, situation }
    private let part: Part
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceWide) private var wide
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    #endif

    @State private var width: CGFloat = isMac ? 900 : 0
    @State private var nowExpanded = false
    @State private var nowFullHeight: CGFloat = 0
    /// Five lines of the 지금 상황 body (web .hm-now__body: 14.5px × 1.6 × 5 = 116).
    @ScaledMetric(relativeTo: .body) private var nowClampHeight: CGFloat = isMac ? 116 : 120
    /// Mac: the pointing hand pushed while the pointer is over the collapsed 지금 상황 body.
    @State private var nowCursorPushed = false
    @State private var tidyNote: HomeNote?
    /// iPhone: 판 정리 asks once (no tooltip there, and the circular-arrows mark reads as "refresh").
    @State private var confirmTidy = false
    @State private var startError: String?
    @State private var completion: TodoCompletionReview?
    /// The open request awaiting the '필요 없음' confirmation.
    @State private var droppingTodo: Todo?
    /// Unassigned messages whose 보내기/정리 is in flight.
    @State private var unassignedBusy: Set<String> = []
    @State private var expandedTodos: Set<String> = []
    @State private var showDoneTodos = false
    @State private var contextID = UUID()
    @State private var todoError: String?
    @State private var shift = TapShift()
    /// Mac 현황 칸의 '업무 모두 보기', 아잉이 화면의 '진척' 펼침.
    @State private var showsWork = false
    /// 0.3.0 '메인 컴퓨터' 카드(HostStatusCard). 프로젝트와 상관없는 서버 Mac 의 값이라 프로젝트를 바꿔도 그대로 둔다.
    @State private var host: HostStatusPanel

    /// `host` 는 시험이 기다림을 손으로 넘기는 패널을 넣을 때만 준다.
    init(host: HostStatusPanel? = nil, part: Part = .page) {
        self.part = part
        _host = State(initialValue: host ?? HostStatusPanel())
        #if DEBUG
        if part == .situation, LaunchOptions.demo, LaunchOptions.value(after: "--show") == "progress" { _showsWork = State(initialValue: true) }
        #endif
    }

    /// The shared content column (`ceContentColumn`): 880 wide including the gutters, as the web .shell__column.
    private static let columnWidth: CGFloat = 880
    private static let topDecisions = 3

    /// A decision open for 6 hours or more: it is probably holding someone's work.
    static func waitedLong(_ decision: Decision, now: Date = Date(), waitingSince: Date? = nil) -> Bool {
        guard let created = waitingSince ?? parseISODate(decision.createdAt) else { return false }
        return now.timeIntervalSince(created) >= 6 * 3600
    }

    /// "9시간째" / "2일째" for a card that has waited long, nil otherwise.
    static func waitedLabel(_ decision: Decision, now: Date = Date(), waitingSince: Date? = nil) -> String? {
        guard waitedLong(decision, now: now, waitingSince: waitingSince), let created = waitingSince ?? parseISODate(decision.createdAt) else { return nil }
        let hours = Int(now.timeIntervalSince(created) / 3600)
        return hours >= 48 ? String(localized: "\(hours / 24)일째 기다림") : String(localized: "\(hours)시간째 기다림")
    }
    private static let topMembers = 5
    /// Web TOP_WORK: up to five work rows.
    private static let topNextWork = 5
    private static let topWorkRows = 5
    /// Web TOP_REPORTS.
    private static let topRecent = AppStore.latestReportLimit
    /// Web .hm-row__title 14.5 at 1.4, two lines at most.
    private static var rowTitleLeading: CGFloat { CELeading.spacing(14.5, 1.4) }
    /// 팀 summary: fixed order, zero counts dropped. 승인 창 앞 and 오류 are not counted here: they are in 내 차례.
    private static let summaryParts: [(status: String, label: String)] = [
        ("working", String(localized: "일하는 중")), ("waiting", String(localized: "내 답 기다림")), ("idle", String(localized: "쉬는 중")), ("asleep", String(localized: "잠듦")), ("offline", String(localized: "안 보임")),
    ]
    private static let tidyHint = String(localized: "결재·할 일·진행판을 지금 상태로 맞춥니다")

    var body: some View {
        if let project = store.stateProject {
            if part == .page { content(project) } else { flat(project) }
        } else if part == .page {
            placeholder
        }
    }

    /// 오른쪽 칸에 놓는 한 부분. 스크롤과 폭은 칸이 쥔다.
    private func flat(_ project: Project) -> some View {
        let _ = MinuteClock.shared.minute
        let turn = part == .board || part == .situation ? HomeTurn.none : turnRows(attention)
        return served(VStack(alignment: .leading, spacing: 0) {
            switch part {
            case .turn:
                missingReports
                if !turn.rows.isEmpty { washedTurn(turn) }
            case .todos:
                if !turn.rows.isEmpty {
                    // 위의 묶음이 늘거나 줄어도 체크할 줄이 손가락 밑에서 바뀐다. 자리가 바뀐 때를 적어 둔다.
                    turnCard(turn).onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(PanelPlace.space)).minY } action: { _ in shift.mark() }
                }
            // 팀 칸의 끝. 지금 상황과 진척은 지금 칸에 있다.
            case .board: recentCard
            case .owner:
                // 결재함의 묶음 사이(22)와 같은 자리를 제 아래에 둔다. 그릴 것이 없으면 자리도 없다.
                VStack(spacing: 10) {
                    missingReports
                    if !turn.rows.isEmpty { turnCard(turn) }
                }
                .padding(.bottom, turn.rows.isEmpty && (store.deliveryNotices?.reportNotices ?? []).isEmpty ? 0 : 22)
            case .situation: nowCard(project)
            case .page: EmptyView()
            }
        }.frame(maxWidth: .infinity, alignment: .leading), turn)
    }

    /// 내 차례의 줄은 은은한 면 하나씩이다. 결재는 셋까지 보이고 나머지는 결재함에 있다.
    private func washedTurn(_ turn: HomeTurn) -> some View {
        SidePanelSection(String(localized: "내 차례"), count: turn.count) {
            SteadyRows(rows: turn.rows) { rows in
                VStack(alignment: .leading, spacing: CE.macClean ? 0 : 6) {
                    ForEach(rows) { row in
                        if row.dividerAbove {
                            turnRow(row)
                                .padding(.horizontal, 8)
                                .background(CE.macClean ? Color.clear : CE.borderless ? CE.palette.leadBubble : CE.attention.opacity(0.09),
                                            in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
                                .padding(.horizontal, -8)
                        } else { turnRow(row) }
                    }
                }
            }
        }
    }

    static func openReport(_ notice: MissingReportNotice, store: AppStore, router: Router) {
        router.openChat(store.chatTarget(forMember: store.members.first { $0.id == notice.memberId }), messageID: notice.messageId)
    }

    static func openRuntime(router: Router, openSettings: () -> Void) {
        SettingsView.showRuntime()
        if isMac { openSettings() } else { router.showSettings = true }
    }

    // MARK: - Derived data

    private var hPad: CGFloat { isMac ? 24 : 16 }
    private var contentWidth: CGFloat { min(width, Self.columnWidth) - hPad * 2 }
    /// Web: auto-fit columns of at least 320.
    private var twoColumn: Bool { wide && contentWidth >= 652 }
    private var isHq: Bool { store.projectIsHq == true }
    /// 비서가 있는 프로젝트의 총괄은 PM 이다. '총괄'은 보관함과 옛 서버에서만 보인다.
    private var withPM: Bool { store.projectSecretary != nil }
    private var leadLabel: String { isHq ? String(localized: "본사 AI") : rankName("conductor", pm: withPM) }
    /// Web .hm-row / .hm-check: 44 on every platform.
    private var rowMinHeight: CGFloat { 44 }
    /// 내 차례: every row has the same 22pt leading column (glyph or checkbox), so titles start here
    /// (web: 44 check − 11 margin + 2 padding = 35).
    private var titleInset: CGFloat { part == .turn ? CE.macClean ? PanelCardMetrics.lead + PanelCardMetrics.leadGap : 18 : (rowMinHeight + 22) / 2 + 2 }
    private var glyphGap: CGFloat { titleInset - 22 }

    private var openDecisions: [Decision] { InboxHomePolicy.prioritized(store.decisions.filter { $0.status == "open" }, members: store.members, notices: store.deliveryNotices) }
    private var attention: HomeAttention { HomeAttention(members: store.members, notices: store.deliveryNotices, messages: store.failedDeliveries) }

    private func todoBusy(_ id: String) -> Bool {
        store.pendingActions.contains("todo:\(id)") || [.sending, .checking].contains(store.todoWrites[id])
    }
    private func todoNeedsNotice(_ id: String) -> Bool { todoBusy(id) || store.todoWrites[id] == .conflict || store.todoWrites[id] == .notApplied }
    /// AI가 '필요 없어짐'으로 정리한 할 일은 할 일도, 한 일도 아니다.
    private var visibleTodos: [Todo] { store.todos.filter { $0.outcome != "dropped" || todoNeedsNotice($0.id) }.sorted { $0.createdAt < $1.createdAt } }
    private var liveTodos: [Todo] { visibleTodos.filter { !$0.done || todoNeedsNotice($0.id) } }
    /// Same order reversed: newest-created first. 0.2.10 창 묶음이면 최근 끝낸 순서(서버의 창·'더 보기'와 같은 순서라 더 받은 것이 아래에 붙는다).
    private var doneTodos: [Todo] {
        if let done = store.windowedDoneTodos { return done.filter { $0.outcome != "dropped" && !todoNeedsNotice($0.id) } }
        return visibleTodos.filter { $0.done && !todoNeedsNotice($0.id) }.reversed()
    }
    /// '완료한 할 일 n'의 n. 창 묶음이면 서버가 센 수(필요 없음 뺀 것)에서 확인 중이라 위로 올라간 것을 뺀다.
    private func doneTodoCount(_ done: [Todo]) -> Int {
        guard let window = store.stateWindow else { return done.count }
        let lifted = store.todos.filter { $0.done && $0.outcome != "dropped" && todoNeedsNotice($0.id) }.count
        return max(done.count, window.doneTodos - lifted)
    }

    private func work(_ section: WorkSection) -> [WorkItem] {
        store.work.filter { $0.sec == section.rawValue }.sorted { $0.order < $1.order }
    }

    /// 팀원 상세의 뒤로가 돌아올 칸.
    private var origin: SidePanel? { part == .board ? .team : part == .turn || part == .todos ? .now : nil }

    private func memberName(_ id: String?) -> String? { id.flatMap { id in store.members.first { $0.id == id }?.name } }
    /// Chat target for a member's report: workers get their own thread, the lead lives in the project conversation.
    /// 0.3.0 비서 모드: the PM lives on 팀 소식, the 비서 in the default (비서) thread.
    private func chatTarget(for memberID: String?) -> String? {
        guard let memberID else { return nil }
        return store.chatTarget(forMember: store.members.first { $0.id == memberID })
    }

    // MARK: - Layout

    private func content(_ project: Project) -> some View {
        // 경과 시간 표시('3분 전', 'n시간째 기다림')와 오래된 결재 우선 정렬이 늘 맞도록 1분마다, 그리고 상태를 받을 때마다 다시 그린다.
        followRelativeTimes(store, visible: tabVisible)
        let turn = asStatus ? HomeTurn.none : turnRows(attention)
        let page = ScrollView {
            VStack(alignment: .leading, spacing: CESpace.m) {
                #if os(iOS)
                if asStatus { statusCards(project) } else { homeCards(project, turn) }
                #else
                homeCards(project, turn)
                #endif
            }
            .ceContentColumn()
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .refreshable { await store.refresh() }
        .modifier(HostStatusPolling(panel: host))
        .modifier(ProgramsLoading())
        .modifier(GitHubLoading())
        return served(page, turn)
    }

    /// 할 일의 시트와 확인, 프로젝트가 바뀔 때 비우기.
    private func served<Content: View>(_ content: Content, _ turn: HomeTurn) -> some View {
        content
        .sheet(item: $completion) { review in TodoCompletionEditor(review: review) }
        .confirmationDialog(droppingTodo.map { "'\($0.title)'\(objectParticle($0.title)) 필요 없음으로 정리할까요?" } ?? "",
                            isPresented: Binding(get: { droppingTodo != nil }, set: { if !$0 { droppingTodo = nil } }),
                            titleVisibility: .visible, presenting: droppingTodo) { todo in
            Button("필요 없음으로 정리", role: .destructive) { dropTodo(todo) }
            Button("취소", role: .cancel) {}
        } message: { todo in
            Text(part == .owner ? (todo.who.isEmpty ? "목록에서 빠집니다." : "\(todo.who)에게 알리고 목록에서 빠집니다. 다시 필요하면 다시 부탁할 것입니다.")
                 : todo.who.isEmpty ? "홈의 내 차례에서 빠집니다." : "\(todo.who)에게 알리고 홈의 내 차례에서 빠집니다. 다시 필요하면 다시 부탁할 것입니다.")
        }
        .onChange(of: store.selectedProjectID) { _, _ in resetLocalState() }
        .onChange(of: store.drafts.namespace) { _, _ in resetLocalState() }
        // Any row that moves inside 내 차례 can put another todo under the pointer.
        .onChange(of: turn.rows.map(\.id)) { _, _ in shift.mark() }
        .onChange(of: turn.waiting) { _, _ in shift.mark() }
        // 결재함에서는 위의 결재가 늘거나 줄어도 체크할 줄이 손가락 밑에서 바뀐다.
        .onChange(of: part == .owner ? store.openDecisions.map(\.id) : []) { _, _ in shift.mark() }
    }

    @ViewBuilder private func homeCards(_ project: Project, _ turn: HomeTurn) -> some View {
        // 0.3.0: 서버가 hostStatus 를 알릴 때만 그린다(옛 서버·샘플이면 없다). 값이 오기 전에도 같은 높이의 자리를 그린다.
        HostStatusCard(panel: host)
        gateCard(project)
        nowCard(project)
        PreviewCard()
        GitHubCard()
        missingReports
        columns(turn)
    }

    /// iPhone 비서 틀의 '상태' 탭인가. 다른 탭과 아잉이 화면에 있는 것은 여기서 되풀이하지 않는다.
    private var asStatus: Bool { !isMac && part == .page && store.chatFirst }

    #if os(iOS)
    /// 0.5.0: AI 한도와 메인 컴퓨터를 보러 오는 화면이다. 그 둘이 스크롤하지 않고 함께 보인다. 실행 연결이 막혔을 때만 그 까닭이 위에 온다.
    /// 할 일은 결재함에, 지금 상황과 진척은 아잉이 화면에 있다.
    @ViewBuilder private func statusCards(_ project: Project) -> some View {
        gateCard(project)
        StatusUnsupportedTile(panel: host)
        StatusLimitsCard(panel: host)
        StatusComputerCard(panel: host)
        StatusServerLine(panel: host)
        StatusHqCard()
        PreviewCard()
        GitHubCard()
        StatusTeamNewsRow()
    }
    #endif

    /// Mac: left = 내 차례 (the primary card), right = 팀 · 진척 · 최근.
    /// iPhone: one column, 내 차례 → 팀 → 진척 → 최근. An empty column gives its width to the other.
    /// Nothing waiting (finished todos may remain): one full-width quiet line instead of the card, with the 완료 fold
    /// at its end, and the right-column cards take the full width under it.
    @ViewBuilder private func columns(_ turn: HomeTurn) -> some View {
        let hasLeft = turn.waiting
        let hasRight = !store.members.isEmpty || !store.work.isEmpty || !recentItems.isEmpty
        if !hasLeft { clearBlock(turn.rows) }
        if twoColumn && hasLeft && hasRight {
            HStack(alignment: .top, spacing: CESpace.m) {
                turnCard(turn)
                    .frame(maxWidth: .infinity)
                VStack(spacing: CESpace.m) {
                    teamCard
                    progressCard
                    recentCard
                }
                .frame(maxWidth: .infinity)
            }
        } else {
            if hasLeft { turnCard(turn) }
            teamCard
            progressCard
            recentCard
        }
    }

    /// Notes and folds belong to one project; never show them on another.
    private func resetLocalState() {
        contextID = UUID()
        completion = nil; droppingTodo = nil; unassignedBusy = []
        nowExpanded = false; confirmTidy = false
        tidyNote = nil; startError = nil; todoError = nil
        expandedTodos = []; showDoneTodos = false; showsWork = false
    }

    /// No project state yet: one centred note at the top of the same column the home cards use.
    @ViewBuilder private var placeholder: some View {
        Group {
            if store.isLoading || store.connectionStatus == .connecting {
                EmptyTile(loading: true, title: String(localized: "프로젝트를 불러오는 중입니다"))
            } else if store.projects.isEmpty {
                EmptyTile(icon: "folder.badge.plus", title: String(localized: "아직 프로젝트가 없습니다"),
                          detail: store.serverSecretaryAlways ? String(localized: "새 프로젝트를 만들면 비서에게 바로 일을 맡길 수 있습니다.") : String(localized: "새 프로젝트를 만들면 총괄이 팀을 꾸리고 지금 상황을 여기에 정리합니다.")) {
                    Button("새 프로젝트") { router.showNewProject = true }
                        .ceProminentButton()
                        .disabled(!store.canWrite)
                }
            } else {
                EmptyTile(icon: "exclamationmark.circle", title: String(localized: "프로젝트를 불러오지 못했습니다"),
                          detail: store.connectionStatus == .connected ? String(localized: "다시 불러오거나 다른 프로젝트를 고르세요.") : String(localized: "서버에 다시 연결되면 불러올 수 있습니다.")) {
                    Button("다시 불러오기") {
                        Task { if let id = store.selectedProjectID ?? store.projects.first?.id { await store.selectProject(id: id) } }
                    }
                    .ceSecondaryButton()
                    .disabled(store.connectionStatus != .connected)
                }
            }
        }
        .ceContentColumn()
        .frame(maxHeight: .infinity, alignment: .top)
    }

    // MARK: - 연결 게이트

    /// Web ConnectGate: the reason in bold and the one step that fixes it. Server-down is the global status strip's.
    @ViewBuilder private func gateCard(_ project: Project) -> some View {
        if !project.connection.ok {
            let reason = project.connection.reason
            // Web .gate: radius 20, padding 10 10 10 16, gap 8 × 14, text 14/1.5 (650 ink-1 for the reason),
            // the action a glass size m button (44pt, 15/600).
            let textFont: Font = isMac ? .ceSystem(size: 14, weight: .semibold) : CEFont.rowTitle
            Plate(padding: 0, radius: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .center, spacing: 14) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Image(systemName: gateIcon(reason))
                                .font(textFont)
                                .foregroundStyle(reason == "backend_down" ? CE.danger : CE.attention)
                                .accessibilityHidden(true)
                            Text(project.connection.ownerDetail ?? gateFallback(reason))
                                .font(textFont).foregroundStyle(CE.ink)
                                .lineSpacing(CELeading.spacing(14, 1.5))
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        gateAction(reason)
                    }
                    if let startError { HomeNoteLine(note: HomeNote(text: startError, tone: .danger)) }
                }
                .padding(.leading, isMac ? 16 : 14).padding(.trailing, 10).padding(.vertical, 10)
            }
            .accessibilityElement(children: .contain)
        }
    }

    private func gateIcon(_ reason: String?) -> String {
        switch reason {
        case "runner_off": "power"
        case "backend_down": "bolt.horizontal.circle"
        case "archived": "archivebox"
        default: "exclamationmark.circle"
        }
    }

    private func gateFallback(_ reason: String?) -> String {
        switch reason {
        case "runner_off": String(localized: "AI가 아직 연결되지 않았습니다")
        case "backend_down": String(localized: "실행 환경에 연결할 수 없습니다")
        case "archived": String(localized: "보관된 프로젝트입니다")
        default: String(localized: "연결을 확인해 주세요")
        }
    }

    @ViewBuilder private func gateAction(_ reason: String?) -> some View {
        switch reason {
        case "runner_off":
            let starting = store.pendingActions.contains("conductor-start")
            Button(starting ? "시작하는 중" : "\(leadLabel) 시작") {
                Task {
                    startError = nil
                    let context = contextID
                    if !(await store.startConductor()), contextID == context {
                        startError = String(localized: "\(leadLabel) 시작에 실패했습니다.") + (store.errorMessage.map { " \($0)" } ?? "")
                    }
                }
            }
            // The one action that unblocks everything: the web's size m (44pt), not the dense in-row size.
            .ceProminentButton()
            .controlSize(.regular)
            .fixedSize()
            .disabled(!store.canWrite || starting)
        case "backend_down":
            Button("실행 환경 보기") {
                #if os(macOS)
                Self.openRuntime(router: router) { openSettings() }
                #else
                Self.openRuntime(router: router) {}
                #endif
            }
            .ceSecondaryButton()
            .controlSize(.regular)
            .fixedSize()
        default:
            EmptyView()
        }
    }

    // MARK: - 지금 상황 (+ 판 정리)

    /// The lead's own summary. Always drawn so 판 정리 stays reachable; the tidy action sits in the header with the
    /// last tidy time beside it (web TidyBar: "마지막 판 정리 3분 전 · 지금 판 정리").
    private func nowCard(_ project: Project) -> some View {
        let hasNow = !project.now.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HomeCard(title: String(localized: "지금 상황"), meta: hasNow ? relativeTime(project.nowAt) : nil) {
            tidyAccessory(project)
        } content: {
            VStack(alignment: .leading, spacing: 6) {
                if hasNow {
                    nowBody(project.now)
                } else {
                    Text("아직 요약이 없습니다 — 판 정리를 맡기면 \(isHq ? String(localized: "본사 AI가") : withPM ? String(localized: "PM이") : String(localized: "총괄이")) 정리합니다")
                        .font(CEFont.note).foregroundStyle(CE.ink2)
                        .lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 2)
                }
                if let tidyNote { HomeNoteLine(note: tidyNote).padding(.bottom, 2) }
            }
            // CSS half-leading above the first line.
            .padding(.top, 2)
            if part == .situation { progressFold }
        }
    }

    /// The last tidy time (the hint when there was none), then the button. The time drops first when the header is
    /// narrow (iPhone): the confirmation there repeats it.
    private func tidyAccessory(_ project: Project) -> some View {
        let last = relativeTime(project.tidiedAt)
        // 오른쪽 칸에서는 제목과 시각의 자리가 먼저다. 설명은 단추의 도움말에 있다.
        return ViewThatFits(in: .horizontal) {
            if part != .situation { HStack(spacing: 12) {
                Text(last.isEmpty ? Self.tidyHint : String(localized: "마지막 판 정리 \(last)"))
                    .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2)
                    .lineLimit(1).fixedSize()
                    // The button's hint already says it.
                    .accessibilityHidden(true)
                tidyButton(project)
            } }
            tidyButton(project)
            // 큰 글자: 글이 잘리느니 그림만 둔다.
            tidyButton(project, titled: false)
        }
        .confirmationDialog("지금 판 정리", isPresented: $confirmTidy, titleVisibility: .visible) {
            Button("\(leadLabel)에게 맡기기") { Task { await tidy() } }
                .disabled(!store.uiCanWrite)
            Button("취소", role: .cancel) {}
        } message: {
            Text((isHq ? String(localized: "본사 AI가 \(Self.tidyHint).") : withPM ? String(localized: "PM이 \(Self.tidyHint).") : String(localized: "총괄이 \(Self.tidyHint).")) + (last.isEmpty ? "" : String(localized: "\n마지막 판 정리 \(last)")))
        }
        // Offered the header's room before the spacer, so the time shows whenever it fits.
        .layoutPriority(1)
    }

    /// A labelled capsule ("판 정리") on every platform: the circular arrows alone read as "refresh". Mac runs it at
    /// once, with the explanation in the tooltip; iPhone (no tooltip, next to pull-to-refresh) asks once before
    /// it hands the lead a turn.
    private func tidyButton(_ project: Project, titled: Bool = true) -> some View {
        let busy = store.pendingActions.contains("tidy")
        let last = relativeTime(project.tidiedAt)
        let detail = Self.tidyHint + (last.isEmpty ? "" : String(localized: " · 마지막 판 정리 \(last)"))
        return HomeIconButton(icon: "arrow.triangle.2.circlepath", title: titled ? (busy ? String(localized: "맡기는 중") : String(localized: "판 정리")) : nil, busy: busy) {
            if isMac { Task { await tidy() } } else { confirmTidy = true }
        }
        .disabled(!store.uiCanWrite || busy)
        .help(busy ? String(localized: "판 정리를 맡기는 중입니다") : String(localized: "지금 판 정리 — \(detail)"))
        .accessibilityLabel(busy ? "판 정리를 맡기는 중" : "지금 판 정리")
        .accessibilityHint(detail)
    }

    private func tidy() async {
        let lead = leadLabel
        tidyNote = nil
        let note: HomeNote, context = contextID
        let answer = await store.tidyBoard()
        // 기다리는 사이 다른 프로젝트로 갔으면 거기에 앞 프로젝트의 결과를 띄우지 않는다.
        guard contextID == context else { return }
        if let already = answer {
            note = HomeNote(text: already ? String(localized: "판 정리 지시가 이미 기다리고 있습니다") : String(localized: "\(lead)에게 판 정리를 맡겼습니다. 바뀐 게 있으면 대화에 알립니다"), tone: .neutral)
        } else {
            note = HomeNote(text: String(localized: "판 정리를 맡기지 못했습니다.") + (store.errorMessage.map { " \($0)" } ?? ""), tone: .danger)
        }
        withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { tidyNote = note }
        // Like the web, a failure stays until the next try; the confirmation fades after 6 s.
        guard note.tone != .danger else { return }
        try? await Task.sleep(for: .seconds(6))
        if tidyNote?.id == note.id { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { tidyNote = nil } }
    }

    private func nowBody(_ now: String) -> some View {
        let overflows = nowFullHeight > nowClampHeight + 4
        let collapsed = overflows && !nowExpanded
        return VStack(alignment: .leading, spacing: 4) {
            // Web .hm-now__body .md: 14.5 at 1.6.
            MarkdownText(text: now, size: 14.5, lineHeight: 1.6)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { nowFullHeight = $0 }
                .frame(maxHeight: collapsed ? nowClampHeight : nil, alignment: .top)
                .clipped()
                .mask {
                    if collapsed {
                        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.7), .init(color: .black.opacity(0), location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    } else {
                        Rectangle()
                    }
                }
                // The faded body itself opens it (the 더 보기 button stays for keyboard and VoiceOver).
                .contentShape(Rectangle())
                .gesture(TapGesture().onEnded {
                    guard collapsed else { return }
                    setNowCursor(false)
                    withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { nowExpanded = true }
                }, including: collapsed ? .all : .subviews)
                .onHover { setNowCursor($0 && collapsed) }
                .onChange(of: collapsed) { _, isCollapsed in if !isCollapsed { setNowCursor(false) } }
                .onDisappear { setNowCursor(false) }
            if overflows {
                HomeFoldButton(title: nowExpanded ? String(localized: "접기") : String(localized: "더 보기"), open: nowExpanded) {
                    withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { nowExpanded.toggle() }
                }
                .accessibilityLabel(nowExpanded ? "지금 상황 접기" : "지금 상황 더 보기")
            }
        }
        .padding(.bottom, overflows ? 0 : 2)
    }

    /// Mac: a pointing hand over the collapsed body, popped exactly once however the hover ends.
    private func setNowCursor(_ on: Bool) {
        #if os(macOS)
        guard on != nowCursorPushed else { return }
        if on { NSCursor.pointingHand.push() } else { NSCursor.pop() }
        nowCursorPushed = on
        #endif
    }

    /// Web .hm-clear: nothing waits on me — a quiet full-width line, not a card. Finished todos fold into its trailing
    /// end ("완료한 할 일 n"); opened, they list under it, where unchecking still works. Also carries a todo error and
    /// the resend note, which have no card to sit in here.
    private func clearBlock(_ rows: [HomeTurnRow]) -> some View {
        let shape = RoundedRectangle(cornerRadius: !isMac && CE.borderless ? CERadius.plate : CERadius.r(16), style: .continuous)
        let fold = rows.lazy.compactMap { row -> Int? in if case .doneFold(let count) = row { count } else { nil } }.first
        let rest = rows.filter { if case .doneFold = $0 { false } else { true } }
        // The fold's 44pt hit area overlaps the line's padding instead of making the line taller.
        let foldPull: CGFloat = -12
        // Web .hm-clear: 14 at 1.5.
        let font: Font = isMac ? .ceSystem(size: 14) : CEFont.body
        let leading = CELeading.spacing(isMac ? 14 : 15, 1.5)
        return VStack(alignment: .leading, spacing: 0) {
            if let fold {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        clearText.font(font).fixedSize()
                        Spacer(minLength: 12)
                        doneFoldButton(fold).fixedSize().padding(.vertical, foldPull)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        clearText.font(font).lineSpacing(leading).fixedSize(horizontal: false, vertical: true)
                        doneFoldButton(fold).padding(.top, foldPull + 6).padding(.bottom, foldPull - 2)
                    }
                }
            } else {
                clearText.font(font).lineSpacing(leading).fixedSize(horizontal: false, vertical: true)
            }
            if !rest.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rest.enumerated()), id: \.element.id) { index, row in
                        if index > 0 || row.dividerAbove { HomeDivider() }
                        if case .todoError(let text) = row {
                            HomeNoteLine(note: HomeNote(text: text, tone: .danger)).padding(.vertical, 6)
                        } else {
                            turnRow(row)
                        }
                    }
                }
                .padding(.top, 10).padding(.bottom, -6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(CE.isStandard ? Color(red: 12 / 255, green: 9 / 255, blue: 28 / 255).opacity(0.5) : CE.borderless ? CE.palette.leadBubble : CE.surfaceAlt, in: shape)
        .overlay { if !CE.borderless { shape.strokeBorder(CE.line, lineWidth: CE.borderWidth) } }
    }

    private var clearText: Text {
        let working = store.members.contains { $0.presentedStatus == "working" }
        let lead = Text("지금 하실 일이 없습니다.").fontWeight(.semibold).foregroundStyle(CE.ink)
        let rest = Text(working ? "AI가 일하는 중입니다." : "새 일이 생기면 여기에 나타납니다.").foregroundStyle(CE.ink2)
        return Text("\(lead) \(rest)")
    }

    @ViewBuilder private var missingReports: some View {
        if let notices = store.deliveryNotices?.reportNotices, !notices.isEmpty {
            HomeCard(title: String(localized: "결과 보고 누락"), count: notices.count) {
                ForEach(notices) { notice in
                    HStack {
                        HomeRowButton(action: {
                            Self.openReport(notice, store: store, router: router)
                        }) {
                            Text(notice.displayTitle()).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        }
                        Button(memberName(notice.memberId) ?? String(localized: "팀원 보기")) { router.openMember(notice.memberId, from: origin) }
                            .ceSecondaryButton().ceCompactControl()
                    }
                }
            }
        }
    }

    // MARK: - 내 차례

    /// Everything that is stopped until the CEO acts, in priority order: approval prompts, member errors, my sends that
    /// need me, the newest open decisions, open todos. A todo error and the 완료 fold (with its rows) come last.
    /// `waiting` is false when only finished todos (or a todo error) remain: then 내 차례 is the full-width clear line.
    private func turnRows(_ attention: HomeAttention) -> HomeTurn {
        if part == .todos { return todoRows([], waiting: false, count: 0) }
        // 결재함의 '할 일'에서는 바로 위에 있는 것(결재·도구 승인)을 뺀다.
        let people = part == .owner ? attention.members.filter { $0.member.status == "error" || $0.delivery != nil } : attention.members
        var rows: [HomeTurnRow] = people.map { .member($0.member, $0.delivery) }
        rows += attention.missingMembers.map(HomeTurnRow.delivery)
        if attention.unassigned > 0 { rows.append(.unassigned(attention.unassigned)) }
        rows += attention.failedMessages.map(HomeTurnRow.failedMessage)
        let open = part == .owner ? [] : openDecisions
        // Old or blocking decisions stay ahead of fresh, unrelated decisions.
        let shown = open.prefix(Self.topDecisions) + open.dropFirst(part == .turn ? open.count : Self.topDecisions).filter { Self.waitedLong($0, waitingSince: InboxHomePolicy.waitingStart($0, members: store.members, notices: store.deliveryNotices)) }
        rows += shown.map(HomeTurnRow.decision)
        if open.count > shown.count { rows.append(.moreDecisions(open.count - shown.count)) }
        if part == .turn {
            let waiting = !rows.isEmpty
            if let todoError { rows.append(.todoError(todoError)) }
            return HomeTurn(rows: rows, waiting: waiting, count: InboxHomePolicy.needsCount(decisions: store.decisions, todos: [], members: store.members, notices: store.deliveryNotices))
        }
        // Web .hm-count: everything that waits on me — every open decision (also those behind "n건 더"), not the
        // follow-up, error or fold lines.
        let count = part == .owner ? store.statusBadge : InboxHomePolicy.needsCount(decisions: store.decisions, todos: store.todos,
                                               members: store.members, notices: store.deliveryNotices)
        return todoRows(rows, waiting: !rows.isEmpty, count: count)
    }

    /// 내 할 일, 그 끝에 오류 한 줄과 완료한 할 일 접기.
    private func todoRows(_ before: [HomeTurnRow], waiting: Bool, count: Int) -> HomeTurn {
        let live = liveTodos
        var rows = before + live.map(HomeTurnRow.todo)
        let waiting = waiting || !live.isEmpty
        let count = part == .todos ? live.count : count
        if let todoError { rows.append(.todoError(todoError)) }
        let done = doneTodos
        // 창 묶음이면 창 안의 끝난 것이 모두 '필요 없음'이어도 서버가 센 완료가 있으면 접기를 둔다(펼쳐 더 받는다).
        let doneCount = doneTodoCount(done)
        if doneCount > 0 {
            rows.append(.doneFold(doneCount))
            if showDoneTodos {
                rows += done.map(HomeTurnRow.todo)
                // 0.2.10 창 묶음: 오래전에 끝낸 할 일은 눌러서 더 받는다.
                if store.canLoadOlderTodos || store.olderDone.loadingTodos { rows.append(.olderTodos(store.olderDone.loadingTodos)) }
            }
        }
        return HomeTurn(rows: rows, waiting: waiting, count: count)
    }

    private func turnCard(_ turn: HomeTurn) -> some View {
        HomeCard(title: part == .todos ? String(localized: "내 할 일") : part != .owner ? String(localized: "내 차례") : turn.onlyTodos ? String(localized: "할 일") : String(localized: "확인할 것"),
                 count: turn.count, more: part != .page || openDecisions.isEmpty ? nil : String(localized: "결재함"), onMore: { router.go(.inbox) }) {
            ForEach(Array(turn.rows.enumerated()), id: \.element.id) { index, row in
                if index > 0 && row.dividerAbove { HomeDivider() }
                turnRow(row)
            }
        }
    }

    @ViewBuilder private func turnRow(_ row: HomeTurnRow) -> some View {
        switch row {
        case .member(let member, let delivery): attentionRow(member, delivery: delivery)
        case .delivery(let summary):
            deliveryAttentionRow(title: String(localized: "담당자 확인 필요"), count: summary.needsOwnerCount,
                                 detail: homeDeliverySummary(summary))
        case .unassigned(let count): unassignedRows(count)
        case .failedMessage(let message):
            HStack(spacing: 8) {
                HomeRowButton(bleedTrailing: false, action: { openFailed(message) }) {
                    turnLine("exclamationmark.bubble", tint: CE.danger) {
                        Text(homePlainLine(message.body)).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                            .lineSpacing(Self.rowTitleLeading).lineLimit(2).multilineTextAlignment(.leading)
                        Text([String(localized: "전달 실패"), message.deliveryNote.map { plainDeliveryNote($0, code: message.deliveryCode) }].compactMap { $0 }.joined(separator: " · "))
                            .font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                // The existing retry endpoint schedules evidence collection and preserves recovery fences.
                Button("다시 보내기") { Task { await store.resend(message) } }
                .ceSecondaryButton().ceCompactControl()
                .disabled(!store.uiCanWrite || store.isSending(projectID: message.projectId, targetMemberID: message.targetMemberId))
                .help(String(localized: "같은 글·대상·첨부의 전달 근거를 다시 확인합니다"))
            }
        case .decision(let decision): decisionRow(decision)
        case .moreDecisions(let count):
            HomeQuietLink(text: String(localized: "결재함에서 \(count)건 더")) { router.go(.inbox) }
                .padding(.leading, titleInset)
                .accessibilityLabel("결재함에서 \(count)건 더 보기")
        case .todo(let todo): todoRow(todo)
        case .todoError(let text):
            HomeNoteLine(note: HomeNote(text: text, tone: .danger))
                .padding(.leading, titleInset).padding(.vertical, 6)
        case .doneFold(let count):
            doneFoldButton(count)
                .padding(.leading, titleInset)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .olderTodos(let loading):
            HStack(spacing: 8) {
                HomeQuietLink(text: loading ? String(localized: "이전 완료를 불러오는 중") : String(localized: "이전 완료 더 보기")) {
                    Task { await store.loadOlderDoneTodos() }
                }
                .disabled(loading)
                if let error = store.olderDone.todosError, !loading {
                    Text(error).font(CEFont.secondary).foregroundStyle(CE.danger).lineLimit(2)
                }
            }
            .padding(.leading, titleInset)
            .accessibilityLabel(loading ? "이전 완료를 불러오는 중" : "이전에 완료한 할 일 더 보기")
        }
    }

    private func doneFoldButton(_ count: Int) -> some View {
        // A 내 차례 row: the full 44pt (web .hm-more-btn).
        HomeFoldButton(title: String(localized: "완료한 할 일 \(count)"), open: showDoneTodos, minHeight: 44) {
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showDoneTodos.toggle() }
        }
        .accessibilityLabel(showDoneTodos ? "완료한 할 일 \(count)개 접기" : "완료한 할 일 \(count)개 보기")
    }

    /// Leading 22pt glyph, then the title block. The title starts where todo titles start.
    private func turnLine<Lines: View>(_ icon: String, tint: Color, @ViewBuilder lines: () -> Lines) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: part == .turn ? CE.macClean ? PanelCardMetrics.leadGap : 10 : glyphGap) {
            if part == .turn, CE.macClean {
                Circle().fill(tint).frame(width: 8, height: 8).panelLead().accessibilityHidden(true)
            } else if part == .turn {
                Circle().fill(tint).frame(width: 8, height: 8).alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }.accessibilityHidden(true)
            } else { HomeGlyph(icon: icon, tint: tint) }
            // Web: title 14.5/1.4 and sub 13/1.45 with a 2px gap; SwiftUI has no half-leading, so the gap carries it.
            VStack(alignment: .leading, spacing: 4) { lines() }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// One intervention per member, with delivery evidence attached to the same row.
    private func attentionRow(_ member: Member, delivery: MemberDeliverySummary?) -> some View {
        let info = MemberStatusInfo(member)
        let approval = info.tone == .approval
        let error = member.status == "error" ? member.lastError.map { friendlyError($0, code: member.errorTextCode) } : nil
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                HomeRowButton(bleedTrailing: !approval, action: { router.openMember(member.id, from: origin) }) {
                    turnLine(info.icon, tint: info.tone.color) {
                        Text(member.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                        Text([info.label, error.flatMap { $0.isEmpty ? nil : $0 }].compactMap { $0 }.joined(separator: " · "))
                            .font(CEFont.secondary).foregroundStyle(info.tone.color)
                            .lineSpacing(CELeading.secondary).lineLimit(2)
                    }
                }
                .help(info.explanation)
                .accessibilityElement(children: .combine)
                .accessibilityHint("팀원 상세에서 상태와 전달 근거 보기")
                if approval {
                    Button { router.openTerminal(member.id) } label: { Label("터미널", systemImage: "terminal") }
                        .ceSecondaryButton().ceCompactControl()
                        .help("확인된 승인 창을 보고 직접 승인하거나 거절합니다")
                        .accessibilityLabel("\(member.name) 터미널 열기")
                }
            }
            if approval { CLIApprovalCard(member: member) }
            DeliveryWaitReasonView(summary: store.deliverySummary(memberID: member.id))
                .padding(.leading, titleInset)
            if let delivery, let detail = homeDeliverySummary(delivery) {
                Text(detail)
                    .font(CEFont.meta).foregroundStyle(CE.attention)
                    .lineSpacing(CELeading.meta)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, titleInset).padding(.bottom, 8)
            }
        }
    }

    /// My messages that never had a recipient. Each shows what was sent and the two exits the server allows,
    /// so the count can always be cleared. Until the list arrives, the count line stands in.
    @ViewBuilder private func unassignedRows(_ count: Int) -> some View {
        let items = store.unassignedDeliveries
        if items.isEmpty {
            deliveryAttentionRow(title: String(localized: "담당 미배정"), count: count, detail: String(localized: "받을 팀원이 정해지지 않았습니다"))
                .task(id: count) { await store.loadUnassignedDeliveries() }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 { HomeDivider() }
                    unassignedRow(item)
                }
            }
        }
    }

    private func unassignedRow(_ item: UnassignedDeliveryItem) -> some View {
        let busy = unassignedBusy.contains(item.messageId)
        return VStack(alignment: .leading, spacing: 4) {
            HomeRowButton(action: { router.openChat(nil) }) {
                turnLine("exclamationmark.bubble", tint: CE.attention) {
                    Text(homePlainLine(ServerErrorText.display(item.preview, code: "note_preview_user_message"))).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        .lineSpacing(Self.rowTitleLeading).lineLimit(2).multilineTextAlignment(.leading)
                    HomeSub(text: [String(localized: "받을 팀원이 없어 전달하지 못함"), relativeTime(item.createdAt)].filter { !$0.isEmpty }.joined(separator: " · "))
                }
            }
            .accessibilityHint("프로젝트 대화에서 원문 보기")
            HStack(spacing: 8) {
                if item.allowedActions.contains(.sendToConductor) {
                    Button("\(leadLabel)에게 보내기") { resolveUnassigned(item, send: true) }
                        .ceSecondaryButton().ceCompactControl()
                        .help(String(localized: "지금 \(leadLabel)을 받을 사람으로 정해 이 글을 보냅니다"))
                }
                if item.allowedActions.contains(.dismiss) {
                    Button("정리") { resolveUnassigned(item, send: false) }
                        .ceSecondaryButton().ceCompactControl()
                        .help(String(localized: "보내지 않고 정리합니다. 대화에는 '정리함'으로 남습니다"))
                }
            }
            .disabled(!store.canWrite || busy)
            .padding(.leading, titleInset).padding(.bottom, 8)
        }
    }

    private func resolveUnassigned(_ item: UnassignedDeliveryItem, send: Bool) {
        guard store.canWrite, !unassignedBusy.contains(item.messageId) else { return }
        unassignedBusy.insert(item.messageId)
        todoError = nil
        let context = contextID
        Task { @MainActor in
            let ok = send ? await store.sendUnassignedToConductor(messageID: item.messageId)
                          : await store.dismissUndelivered(messageID: item.messageId)
            unassignedBusy.remove(item.messageId)
            guard contextID == context, !ok else { return }
            todoError = String(localized: "'\(homePlainLine(item.preview))' \(send ? String(localized: "보내기") : String(localized: "정리"))를 반영하지 않았습니다. ") + (store.errorMessage ?? String(localized: "최신 상태를 확인하세요."))
        }
    }

    private func deliveryAttentionRow(title: String, count: Int, detail: String?) -> some View {
        HomeRowButton(action: { router.openChat(nil) }) {
            turnLine("exclamationmark.bubble", tint: CE.attention) {
                Text("\(title) \(DeliveryInfo.badgeCount(count))")
                    .font(CEFont.rowTitle).monospacedDigit().foregroundStyle(CE.ink)
                if let detail { HomeSub(text: detail) }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(([String(localized: "\(title) \(count)건")] + [detail].compactMap { $0 }).joined(separator: ", "))
        .accessibilityHint("프로젝트 대화에서 원문 보기")
    }

    private func decisionRow(_ decision: Decision) -> some View {
        HomeRowButton(action: { router.openDecision(decision.id) }) {
            HStack(spacing: 10) {
            turnLine("checkmark.seal", tint: part == .turn ? CE.attention : CE.accent) {
                Text(decision.title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                    .lineSpacing(Self.rowTitleLeading).lineLimit(2).multilineTextAlignment(.leading)
                // 0.3.1(A13): 비서 모드에서 PM 이 물은 결재는 'PM'.
                let waited = Self.waitedLabel(decision, waitingSince: InboxHomePolicy.waitingStart(decision, members: store.members, notices: store.deliveryNotices))
                if isMac, part == .page {
                    HStack(spacing: 6) {
                        HomeSub(text: [store.askerName(decision), relativeTime(decision.createdAt)].filter { !$0.isEmpty }.joined(separator: " · "))
                        if let waited { Tag(waited, tone: .attention) }
                    }
                } else {
                    // iPhone: '2일 전'과 '2일째 기다림'을 나란히 쓰지 않는다.
                    HomeSub(text: [store.askerName(decision), waited ?? relativeTime(decision.createdAt)].filter { !$0.isEmpty }.joined(separator: " · "))
                }
            }
            if part == .turn, !CE.macClean { Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true) }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("결재함에서 답하기")
        .layoutProbe("home.decision.\(decision.id)")
    }

    // MARK: 할 일 rows

    /// Web .hm-todo: 22pt rounded checkbox · one-line title · chevron. The fold holds detail, who and when.
    private func todoRow(_ todo: Todo) -> some View {
        let checked = todo.done
        let expanded = expandedTodos.contains(todo.id)
        let hit = rowMinHeight
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 0) {
                HomeTodoCheck(checked: checked, busy: todoBusy(todo.id), hit: hit) {
                    if checked { toggleTodo(todo, to: false) }
                    else { completion = TodoCompletionReview(todo: todo, store: store) }
                }
                // The 22pt box lines up with the card's text edge; the hit area extends past it.
                .padding(.leading, -(hit - 22) / 2)
                .disabled(!store.canWrite || todoBusy(todo.id))
                .help(checked ? String(localized: "했음 표시 지우기") : String(localized: "했음으로 표시 (결재 답이 아닙니다)"))
                .accessibilityLabel("\(todo.title) 했음")
                .accessibilityValue([checked ? String(localized: "표시함") : String(localized: "표시 안 함"), todoWriteNotice(todo.id)?.text].compactMap { $0 }.joined(separator: ", "))

                Button {
                    withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) {
                        if expanded { expandedTodos.remove(todo.id) } else { expandedTodos.insert(todo.id) }
                    }
                } label: {
                    HStack(alignment: .center, spacing: 10) {
                        // Web .hm-todo__title: 15/600 at 1.4, wraps when open.
                        Text(todo.title)
                            .font(isMac ? .ceSystem(size: 15, weight: .semibold) : CEFont.rowTitle)
                            .foregroundStyle(checked ? CE.ink2 : CE.ink)
                            .strikethrough(checked, color: CE.ink3)
                            .lineSpacing(CELeading.spacing(15, 1.4))
                            .lineLimit(expanded ? nil : 1)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        // An open request three days or older says so, so the pile is easy to prune.
                        if !checked, let days = Self.openDays(todo), days >= 3 {
                            Text("\(days)일째").font(CEFont.meta).foregroundStyle(CE.ink3)
                                .monospacedDigit().lineLimit(1).fixedSize()
                        }
                        HomeChevron(open: expanded)
                    }
                    .padding(.leading, 2).padding(.trailing, 8).padding(.vertical, 6)
                    .frame(minHeight: hit)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle(radius: CERadius.row))
                .padding(.trailing, -8)
                .accessibilityHint(expanded ? "접기" : "자세히 보기")
            }
            if let notice = todoWriteNotice(todo.id) {
                Text(notice.text).font(CEFont.note).foregroundStyle(notice.tone == .neutral ? CE.ink2 : notice.tone.color)
                    .lineSpacing(CELeading.note)
                    .padding(.leading, titleInset).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Fold text starts where the title starts.
            if expanded { todoFold(todo, checked: checked).padding(.leading, titleInset) }
        }
    }

    private func todoFold(_ todo: Todo, checked: Bool) -> some View {
        let closedBy = checked ? (todo.closedBy ?? "") : ""
        let reason = ServerErrorText.display(todo.closeReason ?? "", code: "note_todo_dropped")
        // Done rows: the AI closed it ("{who}의 요청"), or I checked it and {who} gets a notice.
        let whoLine = todo.who.isEmpty ? "" : checked && closedBy.isEmpty ? String(localized: "\(todo.who)에게 알림") : String(localized: "\(todo.who)의 요청")
        let time = relativeTime(checked ? (todo.doneAt ?? todo.createdAt) : todo.createdAt)
        return VStack(alignment: .leading, spacing: 6) {
            if !todo.detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // Web .md.hm-todo__detail: 14 at 1.55.
                MarkdownText(text: todo.detail, size: 14, lineHeight: 1.55)
            }
            // Web .hm-todo__meta: 13 at 1.45, ink-2.
            if checked, todo.outcome == "delegated" {
                // 0.2.7: 대표가 하지 않고 맡긴 일.
                let target = todo.who.isEmpty ? leadLabel : todo.who
                Text(reason.isEmpty ? String(localized: "\(target)에게 맡김") : String(localized: "\(target)에게 맡김: \(reason)"))
                    .font(CEFont.secondary).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !closedBy.isEmpty {
                Text(reason.isEmpty ? "\(closedBy) 정리" : "\(closedBy) 정리: \(reason)")
                    .font(CEFont.secondary).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if !whoLine.isEmpty { Text(whoLine).lineLimit(1) }
                if !time.isEmpty { Text(time).monospacedDigit().lineLimit(1).fixedSize() }
                if !checked {
                    Spacer(minLength: 8)
                    // Not done but no longer wanted: the requester is told, and the row leaves 홈.
                    Button { droppingTodo = todo } label: {
                        Text("필요 없음").fontWeight(.semibold).foregroundStyle(CE.accent)
                            .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .fixedSize()
                    .disabled(!store.canWrite || todoBusy(todo.id))
                    .opacity(!store.canWrite || todoBusy(todo.id) ? 0.45 : 1)
                    .help(String(localized: "하지 않았지만 이제 필요 없는 일로 정리"))
                }
            }
            .font(CEFont.secondary).foregroundStyle(CE.ink2)
        }
        .padding(.trailing, 8).padding(.top, 2).padding(.bottom, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .transition(.opacity)
    }

    private func todoWriteNotice(_ id: String) -> (text: String, tone: Tone)? {
        switch store.todoWrites[id] {
        case .sending: (String(localized: "보내는 중"), .neutral)
        case nil where store.pendingActions.contains("todo:\(id)"): (String(localized: "보내는 중"), .neutral)
        case .checking: (String(localized: "결과 확인 중 · 확인이 끝나면 다시 바꿀 수 있습니다"), .attention)
        case .conflict: (String(localized: "이전 상태의 변경은 반영하지 않았습니다. 최신 내용과 정리 이유를 확인하세요."), .attention)
        case .notApplied: (String(localized: "변경이 서버에 닿지 않았습니다. 다시 바꿔 주세요."), .attention)
        case .confirmedCurrent: (String(localized: "최신 상태를 확인했습니다"), .neutral)
        default: nil
        }
    }

    /// Whole days since the request, for open rows only.
    static func openDays(_ todo: Todo, now: Date = Date()) -> Int? {
        guard let created = parseISODate(todo.createdAt) else { return nil }
        return Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: created), to: Calendar.current.startOfDay(for: now)).day
    }

    private func dropTodo(_ todo: Todo) {
        guard store.canWrite, !todoBusy(todo.id) else { return }
        let projectID = store.selectedProjectID
        let namespace = store.drafts.namespace
        let context = contextID
        todoError = nil
        Task { @MainActor in
            let ok = await store.dropTodo(todo)
            guard contextID == context, store.selectedProjectID == projectID, store.drafts.namespace == namespace else { return }
            let status = store.todoWrites[todo.id]
            if !ok && ![.sending, .checking, .conflict].contains(status) {
                todoError = String(localized: "'\(todo.title)' 정리를 반영하지 않았습니다. ") + (store.errorMessage ?? String(localized: "최신 상태를 확인하세요."))
            }
        }
    }

    private func toggleTodo(_ todo: Todo, to done: Bool) {
        guard store.canWrite, shift.allowsTap(), !todoBusy(todo.id) else { return }
        let projectID = store.selectedProjectID
        let namespace = store.drafts.namespace
        let context = contextID
        todoError = nil
        Task { @MainActor in
            let ok = await store.setTodoDone(todo, done: done)
            guard contextID == context, store.selectedProjectID == projectID, store.drafts.namespace == namespace else { return }
            let status = store.todoWrites[todo.id]
            let confirmedCurrent = status == .confirmedCurrent && store.todos.first(where: { $0.id == todo.id })?.done == done
            if !ok && ![.sending, .checking, .conflict].contains(status) && !confirmedCurrent {
                todoError = String(localized: "'\(todo.title)' 변경을 반영하지 않았습니다. ") + (store.errorMessage ?? String(localized: "최신 상태를 확인하세요."))
            }
        }
    }

    // MARK: - 팀

    /// Active members and observations that cannot be confirmed, in team order.
    /// 승인 창 앞 and 오류 are listed in 내 차례, not here.
    private var activeMembers: [Member] {
        store.members.filter { ["working", "waiting"].contains($0.presentedStatus) || MemberStatusInfo.isUncertain($0) }
    }

    private var teamSummary: [(status: String, label: String, count: Int)] {
        let counts = MemberStatusInfo.summaryCounts(store.members)
        let paused: [(status: String, label: String)] = MemberStatusInfo.networkPauseCodes.map { (status: $0, label: MemberStatusInfo($0).label) }
        return (Self.summaryParts + paused + [("unknown", String(localized: "상태 확인 불가"))]).compactMap { part in
            let count = counts[part.status] ?? 0
            return count > 0 ? (part.status, part.label, count) : nil
        }
    }

    @ViewBuilder private var teamCard: some View {
        if let first = store.members.first {
            if isHq {
                // HQ has one AI: its row is the card.
                let lead = store.members.first { $0.kind == "root" } ?? first
                HomeCard(title: String(localized: "본사 AI")) { memberRow(lead, showsState: true) }
            } else {
                let active = activeMembers
                let shown = Array(active.prefix(Self.topMembers))
                let summary = teamSummary
                HomeCard(title: String(localized: "팀"), more: String(localized: "사무실 보기"), onMore: { router.go(.team) }) {
                    if summary.isEmpty {
                        Text("지금 일하는 팀원이 없습니다").font(CEFont.secondary).foregroundStyle(CE.ink2)
                            .padding(.top, 2).padding(.bottom, 6)
                    } else {
                        // Web .hm-chips: padding 4 0 6.
                        teamSummaryLine(summary).padding(.top, 4).padding(.bottom, 6)
                    }
                    ForEach(Array(shown.enumerated()), id: \.element.id) { index, member in
                        HomeDivider().opacity(index == 0 ? 0.6 : 1)
                        activeRow(member)
                    }
                    if active.count > shown.count {
                        HomeQuietLink(text: String(localized: "외 \(active.count - shown.count)명")) { router.go(.team) }
                            .padding(.leading, 18)
                            .accessibilityLabel("일하는 팀원 \(active.count - shown.count)명 더 보기")
                    }
                }
            }
        }
    }

    /// Web .hm-chips: "● 일하는 중 2" capsules (28pt, white .07), wrapping on narrow widths.
    private func teamSummaryLine(_ parts: [(status: String, label: String, count: Int)]) -> some View {
        // iPhone: 카드 안에 알약을 또 두지 않고 점과 글로만 잇는다.
        HomeFlow(spacing: isMac ? 6 : 14, lineSpacing: isMac ? 6 : 2) {
            ForEach(parts, id: \.status) { part in
                let info = MemberStatusInfo(part.status)
                HStack(spacing: 6) {
                    StatusDot(tone: info.tone, size: 8)
                    Text(part.label)
                    Text("\(part.count)").monospacedDigit().fontWeight(.semibold)
                }
                .font(CEFont.secondary).foregroundStyle(CE.ink)
                .lineLimit(1)
                .padding(.leading, isMac ? 9 : 0).padding(.trailing, isMac ? 10 : 0)
                .frame(minHeight: isMac ? 28 : 22)
                .background(isMac ? CE.wash.opacity(0.07) : .clear, in: CECapsule())
                .fixedSize()
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(part.label) \(part.count)명")
            }
        }
    }

    /// 팀 카드 줄의 둘째 줄(무엇을 하는지). The dot already says working / waiting; a state the dot cannot say (확인 불가)
    /// keeps its words. 0.2.7: 서브에이전트만 일하는 팀장(턴은 끝남)은 그 수를 먼저 쓰고, 맡은 일 글은 지금 일이 아니라
    /// '마지막:'으로 쓴다(어제 쓴 '지금' 글이 지금 하는 일처럼 보이던 것. 사무실·팀장 상세와 같은 '서브에이전트 N개').
    static func activeRowDoing(_ member: Member, info: MemberStatusInfo) -> String {
        let now = plainOneLine(member.now)
        if let line = member.subagentsAtWorkLine { return now.isEmpty ? line : "\(line) · " + String(localized: "마지막: \(now)") }
        return now.isEmpty ? info.label : (info.icon == "questionmark.circle" ? "\(info.label) · " : "") + now
    }

    /// Web .hm-row__main--stack: the name line (with when, on the right), then what it is doing on the full width.
    private func activeRow(_ member: Member) -> some View {
        let info = MemberStatusInfo(member)
        let now = plainOneLine(member.now)
        let doing = Self.activeRowDoing(member, info: info)
        let time = relativeTime(member.nowAt)
        return HomeRowButton(action: { router.openMember(member.id, from: origin) }) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 8)
                    .frame(width: 8)
                    .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(member.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                        Spacer(minLength: 8)
                        if !time.isEmpty {
                            Text(time).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
                        }
                    }
                    Text(doing).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                    DeliveryWaitReasonView(summary: store.deliverySummary(memberID: member.id))
                }
            }
        }
        .help([info.explanation, now.isEmpty ? "" : String(localized: "마지막 보고 · \(now)")].filter { !$0.isEmpty }.joined(separator: "\n"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([member.name, info.label, member.subagentsAtWorkLine ?? "", now.isEmpty ? "" : String(localized: "마지막 보고 \(now)"), time].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityHint("팀원 보기")
    }

    /// HQ's single AI with its state label.
    private func memberRow(_ member: Member, showsState: Bool = false) -> some View {
        let info = MemberStatusInfo(member)
        let error = member.lastError.flatMap { $0.isEmpty ? nil : friendlyError($0, code: member.errorTextCode) }
        let sub = member.status == "error" ? (error ?? info.label) : member.now.isEmpty ? "" : String(localized: "마지막 보고 · \(member.now)")
        return HomeRowButton(action: { router.openMember(member.id, from: origin) }) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 8)
                    .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(member.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                        if showsState { Text(info.label).font(CEFont.meta.weight(.medium)).foregroundStyle(info.tone.color).fixedSize() }
                    }
                    if !sub.isEmpty { HomeSub(text: sub) }
                    DeliveryWaitReasonView(summary: store.deliverySummary(memberID: member.id))
                }
            }
        }
        .help(info.explanation)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(member.name), \(info.label)\(sub.isEmpty ? "" : ", \(sub)")")
        .accessibilityHint("팀원 보기")
    }

    // MARK: - 진척

    /// 진행판의 셈. 카드와 아잉이 화면의 접힌 줄이 함께 쓴다.
    private struct Progress {
        struct Group { let section: WorkSection, items: [WorkItem], rest: Int }
        var done = 0, doing = 0, next = 0, hold = 0, total = 0, today = 0
        var parts: [(WorkSection, Int)] = []
        var groups: [Group] = []
    }

    private var progress: Progress {
        let done = work(.done), hold = work(.hold)
        var doing = work(.doing), next = work(.next)
        // 아잉이 화면에서는 바로 아래에 '진행 중' 요청이 있다. 거기 있는 일을 위에서 '예정'이라고 하지 않는다.
        if part == .situation, let project = store.selectedProjectID, store.requestBoard.showsList(for: store.api, projectID: project), let open = store.requestBoard.list?.open {
            doing += next.filter { item in open.contains { $0.covers(item) } }
            next.removeAll { item in open.contains { $0.covers(item) } }
        }
        // 0.2.10 창 묶음: 완료 칸은 최근 것만 오므로 수는 서버가 센 전체 수를 쓴다(오늘 끝낸 것은 창에 모두 있다: 24시간 안의 것을 다 싣는다).
        let doneCount = store.doneWorkTotal
        // Doing items are not listed: the 팀 rows already say who works on what. 보류 first, then 예정, five in all,
        // each group under its own label (web .hm-work__label) with "외 n건" for the rest.
        let rows = Array((hold + next.prefix(Self.topNextWork)).prefix(Self.topWorkRows))
        return Progress(
            done: doneCount, doing: doing.count, next: next.count, hold: hold.count,
            total: store.work.count - done.count + doneCount,
            today: done.filter { item in parseISODate(item.doneAt).map { Calendar.current.isDateInToday($0) } ?? false }.count,
            // 아래 목록이 요청을 세므로, 일을 센 '진행 중'을 함께 적으면 같은 이름에 수가 둘이 된다.
            parts: [(WorkSection.doing, part == .situation && !isHq ? 0 : doing.count), (WorkSection.next, next.count), (WorkSection.hold, hold.count)].filter { $0.1 > 0 },
            groups: [(WorkSection.hold, hold.count), (WorkSection.next, next.count)].compactMap { section, total in
                let items = rows.filter { $0.sec == section.rawValue }
                return items.isEmpty ? nil : Progress.Group(section: section, items: items, rest: total - items.count)
            })
    }

    @ViewBuilder private var progressCard: some View {
        if !store.work.isEmpty {
            let progress = progress
            HomeCard(title: String(localized: "진척"), more: isHq || part == .board ? nil : String(localized: "일 목록"), onMore: isHq || part == .board ? nil : { router.go(.team) }) {
                progressSummary(progress)
                if !progress.groups.isEmpty {
                    HomeDivider()
                    progressGroups(progress)
                }
                if part == .board {
                    HomeFoldButton(title: showsWork ? String(localized: "접기") : String(localized: "업무 모두 보기"), open: showsWork) {
                        withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showsWork.toggle() }
                    }
                    if showsWork { TeamWorkList(work: store.work).padding(.top, 6).transition(.opacity) }
                }
            }
        }
    }

    /// 아잉이 화면: '지금 상황' 아래의 한 줄. 진행 중인 일은 바로 아래 목록에 있으므로 접어 두고, 펼치면 막대와 보류·예정만 보인다.
    @ViewBuilder private var progressFold: some View {
        if !store.work.isEmpty {
            let progress = progress
            HomeDivider().padding(.top, CE.borderless ? 0 : 4)
            HomeRowButton(vertical: 6, action: { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showsWork.toggle() } }) {
                HStack(spacing: 10) {
                    Text("진척").font(CEFont.rowTitle).foregroundStyle(CE.ink)
                    Spacer(minLength: 8)
                    if !showsWork {
                        Text("완료 \(progress.done) / 전체 \(progress.total)").font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
                            .transition(.opacity)
                    }
                    HomeChevron(open: showsWork)
                }
            }
            .accessibilityLabel(progressLabel(done: progress.done, total: progress.total, parts: progress.parts, today: progress.today))
            .accessibilityHint(showsWork ? "접기" : "자세히 보기")
            if showsWork {
                VStack(alignment: .leading, spacing: 0) {
                    // 읽어 주기는 위 줄이 같은 말을 이미 한다.
                    progressSummary(progress).accessibilityHidden(true)
                    progressGroups(progress)
                    if !isHq {
                        HomeQuietLink(text: String(localized: "전체 작업 보기")) { router.go(.team) }
                    }
                }
                .transition(.opacity)
            }
        }
    }

    private func progressSummary(_ progress: Progress) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HomeProgressBar(segments: [
                (progress.done, Self.workColor(.done)), (progress.doing, Self.workColor(.doing)),
                (progress.next, Self.workColor(.next)), (progress.hold, Self.workColor(.hold)),
            ])
            progressLine(done: progress.done, total: progress.total, parts: progress.parts, today: progress.today)
        }
        .padding(.top, 2).padding(.bottom, progress.groups.isEmpty ? 6 : 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(progressLabel(done: progress.done, total: progress.total, parts: progress.parts, today: progress.today))
    }

    private func progressGroups(_ progress: Progress) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(progress.groups, id: \.section) { group in
                Text(group.section.title)
                    .font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
                    .padding(.top, 6).padding(.bottom, 2)
                    .accessibilityAddTraits(.isHeader)
                ForEach(group.items) { item in workRow(item) }
                if group.rest > 0 {
                    if isHq {
                        Text("외 \(group.rest)건").font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2)
                            .padding(.top, 4).padding(.bottom, 2)
                    } else {
                        HomeQuietLink(text: String(localized: "외 \(group.rest)건")) {
                            if part == .board { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showsWork = true } } else { router.go(.team) }
                        }
                            .accessibilityLabel("\(group.section.title) \(group.rest)건 더 보기")
                    }
                }
            }
        }
        .padding(.top, 2)
    }

    private static func workColor(_ section: WorkSection) -> Color {
        // 깔끔: 색은 일하는 중 하나만 쓰고 나머지는 진한 정도로 나눈다.
        if CE.borderless {
            return switch section {
            case .done: CE.ink
            case .doing: CE.live
            case .next: CE.wash.opacity(0.18)
            case .hold: CE.wash.opacity(0.45)
            }
        }
        return switch section {
        case .done: CE.success
        case .doing: CE.live
        case .next: CE.wash.opacity(0.22)
        case .hold: CE.warn.opacity(0.7)
        }
    }

    /// Legend and row dot colour: the bar colour at full strength, with 예정 a touch brighter so a 6pt dot still reads.
    private static func legendColor(_ section: WorkSection) -> Color {
        if CE.borderless { return workColor(section) }
        return switch section {
        case .next: CE.wash.opacity(0.38)
        case .hold: CE.warn
        default: workColor(section)
        }
    }

    /// "완료 d / 전체 t   ● 진행 중 3  ● 예정 2  ● 보류 1      오늘 끝냄 n". Two lines when one does not fit.
    private func progressLine(done: Int, total: Int, parts: [(WorkSection, Int)], today: Int) -> some View {
        let head = Text("완료 \(done) / 전체 \(total)")
            .font(CEFont.secondary.weight(.semibold)).monospacedDigit().foregroundStyle(CE.ink)
        let legend = HStack(spacing: 10) {
            ForEach(parts, id: \.0) { part in
                HStack(spacing: 5) {
                    Circle().fill(Self.legendColor(part.0)).frame(width: 6, height: 6)
                    Text("\(part.0.title) \(part.1)").monospacedDigit()
                }
            }
        }
        .font(CEFont.meta).foregroundStyle(CE.ink2)
        let todayText = Text("오늘 끝냄 \(today)").font(CEFont.meta.weight(.semibold)).monospacedDigit().foregroundStyle(CE.borderless ? CE.ink2 : CE.success)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                head.fixedSize()
                legend.fixedSize()
                Spacer(minLength: 8)
                if today > 0 { todayText.fixedSize() }
            }
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    head
                    Spacer(minLength: 8)
                    if today > 0 { todayText }
                }
                legend
            }
        }
    }

    private func progressLabel(done: Int, total: Int, parts: [(WorkSection, Int)], today: Int) -> String {
        var text = String(localized: "진척: 전체 \(total)건 중 완료 \(done)건")
        for (section, count) in parts { text += String(localized: ", \(section.title) \(count)건") }
        if today > 0 { text += String(localized: ", 오늘 끝냄 \(today)건") }
        return text
    }

    /// 보류: title and the reason. 예정: title and who. One line when both fit whole; otherwise the reason (or who) moves
    /// to a second line under the title, so neither is cut to "…" — the reason is all a 보류 row has to say.
    private func workRow(_ item: WorkItem) -> some View {
        let section = WorkSection(rawValue: item.sec) ?? .next
        let trailing = section == .hold ? plainOneLine(item.detail) : item.who
        let dot = Circle().fill(Self.legendColor(section)).frame(width: 6, height: 6)
            .frame(width: 8)
            .accessibilityHidden(true)
        // Web .hm-work__title 14 at 1.45; .hm-work__who 12.5 ink-2.
        let title = Text(item.title).font(isMac ? .ceSystem(size: 14) : CEFont.body).foregroundStyle(CE.ink)
        let context = Text(trailing).font(CEFont.meta).foregroundStyle(CE.ink2)
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                dot.alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                title.lineLimit(1).fixedSize()
                Spacer(minLength: 12)
                if !trailing.isEmpty { context.lineLimit(1).fixedSize() }
            }
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                dot.alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                VStack(alignment: .leading, spacing: 3) {
                    // The web title wraps rather than being cut.
                    title.lineSpacing(CELeading.spacing(14, 1.45)).lineLimit(2)
                    if !trailing.isEmpty { context.lineLimit(1) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, isMac ? 5 : 7)
        .frame(minHeight: isMac ? 30 : 34)
        .help([item.detail, item.who].filter { !$0.isEmpty }.joined(separator: " · "))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([section.title, item.title, trailing].filter { !$0.isEmpty }.joined(separator: ", "))
    }

    /// 보내지 못한 글로 가기. 대화방을 없앤 화면에서는 그 사람 상세의 '직접 보낸 말'에 까닭과 다시 보내기가 있다.
    private func openFailed(_ message: Message) {
        if store.roomsHidden, let id = message.targetMemberId, store.takesDirectWords(id) { router.openMember(id, from: origin) }
        else { router.openChat(chatTarget(for: message.targetMemberId), messageID: message.id) }
    }

    // MARK: - 최근 (보고 · 자료)

    /// Reports and files in one list, newest first. A file a shown report already points to is not listed twice.
    private var recentItems: [HomeRecent] {
        let reports = store.latestReports
        // 자료는 '지금' 칸의 '새 자료'에 있다.
        if part == .board { return reports.map(HomeRecent.report) }
        let linked = Set(reports.compactMap(\.fileId))
        // 0.2.7: 자료는 최신 판만(옛 판은 자료 탭의 '이전 판'에서 연다).
        let files = FileVersions.listed(store.files).filter { !linked.contains($0.id) }.sorted { $0.createdAt > $1.createdAt }.prefix(Self.topRecent)
        let merged = reports.map(HomeRecent.report) + files.map(HomeRecent.file)
        return Array(merged.sorted { $0.date > $1.date }.prefix(Self.topRecent))
    }

    @ViewBuilder private var recentCard: some View {
        let items = recentItems
        if !items.isEmpty {
            HomeCard(title: part == .board ? String(localized: "최근 보고") : String(localized: "최근"), links: part == .board ? [] : [
                HomeLink(title: String(localized: "대화")) { router.openChat(nil) },
                HomeLink(title: String(localized: "tab.files", defaultValue: "자료")) { router.go(.files) },
            ]) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 { HomeDivider() }
                    recentRow(item)
                }
            }
        }
    }

    /// Web .hm-row__main--stack: a title of up to two lines, then kind badge · who · when (.hm-row__sub--meta).
    private func recentRow(_ item: HomeRecent) -> some View {
        let icon: String, tint: Color, title: String, who: String, at: String, kind: String
        let badge: (text: String, tone: Tone)?
        let action: () -> Void
        switch item {
        case .report(let message):
            let mark = reportMark(message.kind)
            icon = mark.icon; tint = mark.tint
            title = message.title.isEmpty ? homePlainLine(message.body) : message.title
            // 0.3.1(A13): 비서 모드 팀 소식의 PM 글은 'PM'.
            who = store.senderName(message); at = message.at; kind = String(localized: "\(messageKindLabel(message.kind)) 보고")
            badge = message.kind.isEmpty ? nil : (messageKindLabel(message.kind), Self.reportTone(message.kind))
            action = { router.openChat(chatTarget(for: message.memberId), messageID: message.id) }
        case .file(let file):
            icon = fileKindIcon(file.kind); tint = CE.ink3
            title = file.title
            who = file.who; at = file.createdAt; kind = fileKindName(file.kind)
            badge = nil
            action = { router.openFile(file.id) }
        }
        let time = relativeTime(at)
        return HomeRowButton(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: icon)
                    .font(.ceSystem(size: isMac ? 13 : 15, weight: .medium))
                    .foregroundStyle(tint)
                    .frame(width: 18)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        .lineSpacing(Self.rowTitleLeading).lineLimit(2).multilineTextAlignment(.leading)
                    HStack(spacing: 8) {
                        if let badge {
                            if isMac { Tag(badge.text, tone: badge.tone) } else { Text(badge.text).lineLimit(1).fixedSize() }
                        }
                        if !who.isEmpty { Text(who).lineLimit(1) }
                        if !time.isEmpty { Text(time).monospacedDigit().lineLimit(1).fixedSize() }
                    }
                    .font(CEFont.secondary).foregroundStyle(CE.ink2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .help([kind, who].filter { !$0.isEmpty }.joined(separator: " · "))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([kind, title, who, time].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityHint(item.isFile ? "자료 열기" : "대화에서 보기")
    }

    private func reportMark(_ kind: String) -> (icon: String, tint: Color) {
        switch kind {
        case "완료": ("checkmark.circle", CE.borderless ? CE.ink2 : CE.success)
        case "진행": ("arrow.forward.circle", CE.live)
        case "질문": ("questionmark.circle", CE.borderless ? CE.ink2 : CE.attention)
        case "막힘": ("exclamationmark.octagon", CE.danger)
        case "답변": ("arrowshape.turn.up.left", CE.ink3)
        default: ("bell", CE.ink3)
        }
    }

    /// Web KIND_TONE: 완료 ok, 질문 accent, 막힘 danger, the rest neutral.
    private static func reportTone(_ kind: String) -> Tone {
        switch kind {
        case "완료": .success
        case "질문": .accent
        case "막힘": .danger
        // 바로 위 팀 목록의 같은 배지와 같은 색으로.
        case "진행": CE.macClean ? .live : .neutral
        default: .neutral
        }
    }
}

/// 줄이 밀린 뒤 0.4초 동안은 할 일의 체크를 받지 않는다. 누르려던 줄이 아닐 수 있다.
@MainActor final class TapShift {
    static let guardTime: TimeInterval = 0.4
    private var last = Date.distantPast
    func mark(_ now: Date = Date()) { last = now }
    func allowsTap(_ now: Date = Date()) -> Bool { now.timeIntervalSince(last) > Self.guardTime }
}

// MARK: - Private model helpers

/// Recovery totals are authoritative. Automatic checking never creates an intervention.
struct HomeAttention {
    var members: [(member: Member, delivery: MemberDeliverySummary?)] = []
    var missingMembers: [MemberDeliverySummary] = []
    var unassigned = 0
    var failedMessages: [Message] = []

    init(members: [Member], notices: DeliveryNotices?, messages: [Message] = []) {
        let summaries = notices?.members ?? []
        failedMessages = unresolvedDeliveries(messages, status: "failed").filter { message in
            if let id = message.targetMemberId {
                return summaries.contains { $0.memberId == id && $0.needsOwnerCount > 0 }
            }
            return (notices?.unassigned.needsOwnerCount ?? 0) > 0
        }
        for member in members {
            let info = MemberStatusInfo(member)
            let delivery = summaries.first { $0.memberId == member.id && $0.needsOwnerCount > 0 }
            if member.status == "error" || (info.needsMe && member.status != "waiting") || delivery != nil {
                self.members.append((member, delivery))
            }
        }
        let known = Set(members.map(\.id))
        missingMembers = summaries.filter { $0.needsOwnerCount > 0 && !known.contains($0.memberId) }
        unassigned = max(0, notices?.unassigned.needsOwnerCount ?? 0)
    }
}

/// 내 차례: its rows, and whether anything in them waits on me (beyond finished todos and a todo error).
private struct HomeTurn {
    var rows: [HomeTurnRow]
    var waiting: Bool
    /// The header count: things that wait on me.
    var count: Int
    static let none = HomeTurn(rows: [], waiting: false, count: 0)
    /// 할 일뿐이다(오류 난 사람이나 전하지 못한 메시지가 없다).
    var onlyTodos: Bool {
        !rows.contains { row in
            switch row {
            case .todo, .todoError, .doneFold, .olderTodos: false
            default: true
            }
        }
    }
}

/// One row of 내 차례, in priority order.
private enum HomeTurnRow: Identifiable {
    case member(Member, MemberDeliverySummary?)
    case delivery(MemberDeliverySummary)
    case unassigned(Int)
    case failedMessage(Message)
    case decision(Decision)
    case moreDecisions(Int)
    case todo(Todo)
    case todoError(String)
    case doneFold(Int)
    /// 0.2.10 창 묶음: 펼친 완료 목록 끝의 '이전 완료 더 보기'(불러오는 중이면 true).
    case olderTodos(Bool)

    var id: String {
        switch self {
        case .member(let member, _): "member:\(member.id)"
        case .delivery(let summary): "delivery:\(summary.memberId)"
        case .unassigned: "delivery-unassigned"
        case .failedMessage(let message): "failed-message:\(message.id)"
        case .decision(let decision): "decision:\(decision.id)"
        case .moreDecisions: "more-decisions"
        // Open and done rows of the same todo share an id, so a checked row moves into the fold.
        case .todo(let todo): "todo:\(todo.id)"
        case .todoError: "todo-error"
        case .doneFold: "done-fold"
        case .olderTodos: "older-todos"
        }
    }

    /// Follow-up lines (more, a todo error) belong to the row above them.
    var dividerAbove: Bool {
        switch self {
        case .moreDecisions, .todoError, .olderTodos: false
        default: true
        }
    }
}

private enum HomeRecent: Identifiable {
    case report(Message)
    case file(FileDoc)
    var id: String {
        switch self {
        case .report(let message): "report:\(message.id)"
        case .file(let file): "file:\(file.id)"
        }
    }
    var isFile: Bool { if case .file = self { true } else { false } }
    var date: Date {
        switch self {
        case .report(let message): parseISODate(message.at) ?? .distantPast
        case .file(let file): parseISODate(file.createdAt) ?? .distantPast
        }
    }
}

private struct HomeNote: Identifiable {
    let id = UUID()
    let text: String
    let tone: Tone
}

// MARK: - Private building blocks

/// A header link ("결재함", "대화"). Internal: the 0.3.0 '메인 컴퓨터' card (HostStatusCard.swift) uses the home parts.
struct HomeLink {
    let title: String
    let action: () -> Void
}

/// Web .hm-card: tinted glass card (Plate), padding 10 16 12 (phone 8 14 10), a 32pt header (title 14/650, count
/// pill, quiet meta, then a trailing accessory or links) and a 4pt gap before the content.
struct HomeCard<Accessory: View, Content: View>: View {
    let title: String
    var meta: String?
    var count: Int?
    var links: [HomeLink]
    let accessory: Accessory
    let content: Content
    @Environment(\.sidePanel) private var panel

    init(title: String, meta: String? = nil, count: Int? = nil, more: String? = nil, onMore: (() -> Void)? = nil,
         links: [HomeLink] = [], @ViewBuilder accessory: () -> Accessory, @ViewBuilder content: () -> Content) {
        self.title = title; self.meta = meta; self.count = count
        var all: [HomeLink] = []
        if let more, let onMore { all.append(HomeLink(title: more, action: onMore)) }
        self.links = all + links
        self.accessory = accessory(); self.content = content()
    }

    var body: some View { if panel == nil { plate } else if CE.macClean { card } else { section } }

    /// Mac 깔끔의 오른쪽 칸: 묶음 하나가 카드 하나(SidePanelSection 과 같은 틀).
    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelHead(title: title, count: count.flatMap { $0 > 0 ? $0 : nil }, meta: meta) {
                accessory
                ForEach(links, id: \.title) { link in PanelLeadButton(title: link.title, action: link.action).accessibilityLabel("\(link.title) 열기") }
            }
            .padding(.top, 10).padding(.bottom, 2)
            content
        }
        // 나란히 선 두 카드(메인 컴퓨터, AI 사용 한도)는 낮은 쪽이 높은 쪽만큼 늘어난다. 그 밖에는 내용만큼이다.
        .frame(maxHeight: .infinity, alignment: .top)
        .panelCard()
        .padding(.top, PanelCardMetrics.gap)
        .accessibilityElement(children: .contain)
    }

    /// 오른쪽 칸 안: 카드 없이 묶음 제목과 줄(SidePanelSection 과 같은 모양에 머리의 단추만 더한다).
    private var section: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                Text(title).font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
                    .accessibilityAddTraits(.isHeader)
                if let count, count > 0 {
                    Text(verbatim: "\(count)").font(.ceSystem(size: 13)).monospacedDigit().foregroundStyle(CE.ink3).ceRoll(count)
                        .accessibilityLabel("\(count)건")
                }
                if let meta, !meta.isEmpty { Text(meta).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1) }
                Spacer(minLength: 8)
                accessory
                ForEach(links, id: \.title) { link in HomeHeaderLink(title: link.title, action: link.action) }
            }
            .frame(minHeight: 32).padding(.top, 10)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    private var plate: some View {
        Plate(padding: 0) {
            VStack(alignment: .leading, spacing: 4) {
                header
                // Rows and dividers sit flush: the 4pt gap is only under the header.
                VStack(alignment: .leading, spacing: 0) { content }
            }
            .padding(.horizontal, isMac || CE.borderless ? 16 : 14)
            .padding(.top, isMac ? 10 : 8)
            .padding(.bottom, isMac ? 12 : 10)
        }
        .accessibilityElement(children: .contain)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(title).font(!isMac && CE.borderless ? CEFont.title : CEFont.section).tracking(-0.14).foregroundStyle(CE.ink)
                .lineLimit(1).fixedSize()
                .accessibilityAddTraits(.isHeader)
            if let count, count > 0 {
                Text("\(count)")
                    .font(isMac ? CEFont.caption.weight(.semibold) : CEFont.secondary).monospacedDigit().foregroundStyle(isMac ? CE.ink : CE.ink2)
                    .padding(.horizontal, isMac ? 6 : 0)
                    .frame(minWidth: isMac ? 20 : nil, minHeight: 20)
                    .background(isMac ? CE.wash.opacity(0.12) : .clear, in: CECapsule())
                    .fixedSize()
                    .accessibilityLabel("\(count)건")
            }
            if let meta, !meta.isEmpty {
                Text(meta).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
            }
            Spacer(minLength: 8)
            accessory
            if !links.isEmpty {
                HStack(spacing: 12) {
                    ForEach(links, id: \.title) { link in HomeHeaderLink(title: link.title, action: link.action) }
                }
            }
        }
        .frame(minHeight: 32)
    }
}

extension HomeCard where Accessory == EmptyView {
    init(title: String, meta: String? = nil, count: Int? = nil, more: String? = nil, onMore: (() -> Void)? = nil,
         links: [HomeLink] = [], @ViewBuilder content: () -> Content) {
        self.init(title: title, meta: meta, count: count, more: more, onMore: onMore, links: links,
                  accessory: { EmptyView() }, content: content)
    }
}

/// Web .hm-head__more: 13/500 in the focus colour, underlined on hover; a 44pt hit area on iPhone while the header
/// line stays low.
private struct HomeHeaderLink: View {
    let title: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(CEFont.secondary.weight(.medium))
                .foregroundStyle(CE.borderless ? CE.ink2 : CE.accent)
                .underline(isMac && hovering, color: CE.accent.opacity(0.7))
                .lineLimit(1).fixedSize()
                .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? 32 : 44, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, isMac ? 0 : -6)
        .onHover { hovering = $0 }
        .accessibilityLabel("\(title) 열기")
    }
}

/// Small quiet button for a card header (판 정리). With a title: a capsule (Mac 28pt, 12.5/600; iPhone 30pt in a
/// 44pt hit area). Without one: a circle. While busy a spinner takes the icon's place.
private struct HomeIconButton: View {
    let icon: String
    var title: String?
    let busy: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    private var size: CGFloat { isMac ? 28 : 30 }
    private var hit: CGFloat { isMac ? 28 : 44 }

    var body: some View {
        Group {
            if let title {
                Button(action: action) {
                    HStack(spacing: 5) {
                        if busy {
                            ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 14, height: 14)
                        } else {
                            Image(systemName: icon).font(.ceSystem(size: isMac ? 11 : 12, weight: .semibold))
                        }
                        Text(title).font(isMac ? .ceSystem(size: 12.5, weight: .semibold) : CEFont.meta.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(ink)
                    .padding(.horizontal, 11)
                    .frame(height: size)
                    .background(CECapsule().fill(fill))
                    .overlay { if !CE.borderless { CECapsule().strokeBorder(isEnabled ? CE.lineStrong : CE.line) } }
                    .frame(minWidth: hit, minHeight: hit)
                    .contentShape(Rectangle())
                }
                .buttonStyle(HomePressStyle())
                .onHover { hovering = $0 }
            } else if busy {
                ProgressView().controlSize(.small)
                    .frame(width: size, height: size)
                    .frame(width: hit, height: hit)
            } else {
                Button(action: action) {
                    Image(systemName: icon)
                        .font(.ceSystem(size: isMac ? 11.5 : 13.5, weight: .semibold))
                        .foregroundStyle(ink)
                        .frame(width: size, height: size)
                        .background(Circle().fill(fill))
                        .overlay { if !CE.borderless { Circle().strokeBorder(isEnabled ? CE.lineStrong : CE.line) } }
                        .frame(width: hit, height: hit)
                        .contentShape(Rectangle())
                }
                .buttonStyle(HomePressStyle())
                .onHover { hovering = $0 }
            }
        }
        // The hit area is 44pt on iPhone; the header line stays low and the mark's edge meets the card's text edge.
        .padding(.vertical, isMac ? 0 : -4)
        .padding(.trailing, isMac || title != nil ? 0 : -(hit - size) / 2)
    }

    private var ink: Color { isEnabled ? (hovering ? CE.ink : CE.ink2) : CE.ink3.opacity(0.75) }
    private var fill: Color { CE.borderless && isEnabled && !hovering ? CE.controlFill : CE.wash.opacity(isEnabled ? (hovering ? 0.12 : 0.07) : 0.035) }
}

/// Segmented capsule: each part's width is proportional to its count, 1pt gaps between parts.
private struct HomeProgressBar: View {
    let segments: [(count: Int, color: Color)]

    var body: some View {
        let parts = segments.filter { $0.count > 0 }
        let total = parts.reduce(0) { $0 + $1.count }
        GeometryReader { geo in
            let usable = max(geo.size.width - CGFloat(max(parts.count - 1, 0)), 0)
            HStack(spacing: 1) {
                ForEach(parts.indices, id: \.self) { index in
                    Rectangle().fill(parts[index].color)
                        .frame(width: total > 0 ? usable * CGFloat(parts[index].count) / CGFloat(total) : 0)
                }
            }
        }
        .frame(height: 8)
        .clipShape(CECapsule())
        .accessibilityHidden(true)
    }
}

/// Web .hm-row: a tappable row (44pt, padding 7 8) whose hover/press fill bleeds 8pt past the card's text edge.
/// The vertical padding is 9: SwiftUI text has no CSS half-leading, so a two-line row lands on the web's 55.
struct HomeRowButton<Content: View>: View {
    var bleedTrailing = true
    var minHeight: CGFloat = 44
    var vertical: CGFloat = 9
    let action: () -> Void
    @ViewBuilder var content: Content

    var body: some View {
        Button(action: action) {
            content
                .padding(.horizontal, 8).padding(.vertical, vertical)
                .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle(radius: CERadius.row))
        .padding(.leading, -8)
        .padding(.trailing, bleedTrailing ? -8 : 0)
    }
}

/// 내 차례 leading mark: a 22pt column so every title starts at the same x.
private struct HomeGlyph: View {
    let icon: String
    let tint: Color
    var body: some View {
        Image(systemName: icon)
            .font(.ceSystem(size: isMac ? 13.5 : 15, weight: .semibold))
            .foregroundStyle(tint)
            .frame(width: 22)
            .accessibilityHidden(true)
    }
}

/// Quiet one-line context under a row title (web .hm-row__sub: 13, ink-2).
private struct HomeSub: View {
    let text: String
    var body: some View {
        // Sub-lines carry times ("· 3분 전"): tabular digits, like the web's <Time>.
        Text(text).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
    }
}

/// "결재함에서 n건 더", "외 n명": a quiet line that is itself a link (web .hm-rest: 13, ink-2).
private struct HomeQuietLink: View {
    let text: String
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(text).monospacedDigit()
                Image(systemName: "chevron.right").font(.ceSystem(size: isMac ? 9 : 10, weight: .bold))
            }
            .font(CEFont.secondary.weight(.medium))
            .foregroundStyle(hovering ? CE.ink : CE.ink2)
            .frame(minHeight: isMac ? 30 : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomePressStyle())
        .onHover { hovering = $0 }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Web .hm-check: a 22pt rounded box; checked fills with the ok colour and a dark tick. The box dips while pressed
/// and the tick springs in, so a tick feels like it landed.
private struct HomeTodoCheck: View {
    let checked: Bool
    let busy: Bool
    let hit: CGFloat
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(7), style: .continuous)
        Button(action: action) {
            ZStack {
                if checked {
                    shape.fill(CE.success)
                    Image(systemName: "checkmark")
                        .font(.ceSystem(size: 11, weight: .heavy))
                        .foregroundStyle(CE.isStandard ? Color(hex: 0x0B1A14) : CE.onStatus)
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
                } else {
                    // Read-only (sample, offline): a quieter box, never hidden.
                    shape.strokeBorder(hovering && isEnabled ? CE.ink : CE.ink2.opacity(isEnabled ? 1 : 0.6), lineWidth: 1.5)
                }
            }
            .frame(width: 22, height: 22)
            .opacity(busy ? 0.55 : 1)
            .animation(reduceMotion ? .linear(duration: 0.12) : .spring(response: 0.25, dampingFraction: 0.55), value: checked)
            .frame(width: hit, height: hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeCheckPressStyle(reduceMotion: reduceMotion))
        .onHover { hovering = $0 }
        .accessibilityAddTraits(.isToggle)
    }
}

/// The check box shrinks to 0.88 while pressed and springs back on release.
private struct HomeCheckPressStyle: ButtonStyle {
    let reduceMotion: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.88 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(reduceMotion ? nil : .spring(response: 0.25, dampingFraction: 0.55), value: configuration.isPressed)
    }
}

private struct HomeChevron: View {
    let open: Bool
    var body: some View {
        Image(systemName: "chevron.down")
            .font(.ceSystem(size: isMac ? 10 : 12, weight: .semibold))
            .foregroundStyle(CE.ink2)
            .rotationEffect(.degrees(open ? 180 : 0))
            .accessibilityHidden(true)
    }
}

/// Web .hm-more-btn: "더 보기" / "접기" / "완료한 할 일 n" with a chevron — 13.5/600 ink-2 (ink-1 on hover), 7pt gap.
private struct HomeFoldButton: View {
    let title: String
    let open: Bool
    /// Mac: 32 under 지금 상황 (the line stays low); the 완료 fold is a 내 차례 row and passes 44. iPhone: always 44.
    var minHeight: CGFloat = 32
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Text(title).monospacedDigit().foregroundStyle(hovering ? CE.ink : CE.ink2)
                HomeChevron(open: open)
            }
            .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.note.weight(.semibold))
            .frame(minHeight: isMac ? minHeight : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomePressStyle())
        .onHover { hovering = $0 }
    }
}

/// Web .hm-tidy__note (13 at 1.45, ink-2) and .hm-error (13.5 at 1.45, danger).
private struct HomeNoteLine: View {
    let note: HomeNote
    var trailing = false
    var body: some View {
        let danger = note.tone == .danger
        Text(note.text)
            .font(danger ? CEFont.note : CEFont.secondary)
            .lineSpacing(danger ? CELeading.note : CELeading.secondary)
            .foregroundStyle(danger ? CE.danger : CE.ink2)
            .multilineTextAlignment(trailing ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
    }
}

/// 카드 안 줄 사이의 선. 깔끔은 자리만 남기고 그리지 않는다(줄은 간격으로 나눈다).
struct HomeDivider: View {
    @Environment(\.sidePanel) private var panel
    var body: some View {
        Rectangle().fill(CE.macClean || CE.borderless && panel == nil ? .clear : CE.line).frame(height: 1).accessibilityHidden(true)
    }
}

private struct HomePressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Wraps chips onto new lines instead of squeezing them at iPhone width.
private struct HomeFlow: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                y += lineHeight + lineSpacing
                x = 0; lineHeight = 0
            }
            widest = max(widest, x + size.width)
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return CGSize(width: proposal.width ?? widest, height: y + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, lineHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                y += lineHeight + lineSpacing
                x = bounds.minX; lineHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

/// First readable line of a markdown body, without list/heading markers or emphasis symbols.
private func homePlainLine(_ text: String) -> String {
    for raw in text.components(separatedBy: .newlines) {
        var line = raw.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("```") { continue }
        while line.hasPrefix("#") { line.removeFirst() }
        for marker in ["- ", "* ", "• ", "> "] where line.hasPrefix(marker) { line.removeFirst(marker.count) }
        line = line.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
            .trimmingCharacters(in: .whitespaces)
        if !line.isEmpty { return line }
    }
    return ""
}

/// One definition for destination counts, project counts and the actual inbox approval section.
enum InboxHomePolicy {
    static func approvals(_ members: [Member]) -> [Member] {
        members.filter { $0.status == "blocked" && MemberStatusInfo($0).tone == .approval }
    }

    static func inboxCount(decisions: [Decision], members: [Member]) -> Int {
        // 승인 카드가 열린 직원은 그 카드로만 센다(같은 창을 두 번 세지 않는다).
        let carded = Set(decisions.filter { $0.status == "open" && $0.isToolPermission }.compactMap(\.memberId))
        return decisions.filter { $0.status == "open" }.count + approvals(members).filter { !carded.contains($0.id) }.count
    }

    /// Matches the server's additive needsCount, including separate delivery interventions for one employee.
    static func needsCount(decisions: [Decision], todos: [Todo], members: [Member], notices: DeliveryNotices?) -> Int {
        decisions.filter { $0.status == "open" }.count
            + members.filter { member in
                member.status == "blocked" && ["permission", "selection"].contains(member.blockedReason ?? "")
                    && !decisions.contains { $0.status == "open" && $0.isToolPermission && $0.memberId == member.id }
            }.count
            + besidesInboxCount(todos: todos, members: members, notices: notices)
    }

    /// 결재함에 없는, 대표를 기다리는 것: 할 일 · 오류 난 팀장 · 전하지 못한 글.
    static func besidesInboxCount(todos: [Todo], members: [Member], notices: DeliveryNotices?) -> Int {
        todos.filter { !$0.done }.count + members.filter { $0.status == "error" }.count
            + (notices?.members.reduce(0) { $0 + max(0, $1.needsOwnerCount) } ?? 0)
            + max(0, notices?.unassigned.needsOwnerCount ?? 0)
    }

    static func projectCount(_ project: ProjectSummary) -> Int {
        max(0, project.needsCount ?? (project.inboxCount + project.blockedCount + project.errorCount))
    }

    static func waitingStart(_ decision: Decision, members: [Member], notices: DeliveryNotices?) -> Date {
        let created = parseISODate(decision.createdAt)
        // A generic delivery wait is not evidence that this decision stops work. Require its asker to be waiting.
        let waiting = members.contains { $0.id == decision.memberId && $0.status == "waiting" }
            ? parseISODate(notices?.members.first { $0.memberId == decision.memberId }?.waitingSince) : nil
        return [created, waiting].compactMap { $0 }.min() ?? .distantFuture
    }

    static func prioritized(_ decisions: [Decision], members: [Member], notices: DeliveryNotices?, now: Date = Date()) -> [Decision] {
        decisions.sorted { left, right in
            let lhs = waitingStart(left, members: members, notices: notices)
            let rhs = waitingStart(right, members: members, notices: notices)
            let leftOld = now.timeIntervalSince(lhs) >= 6 * 3600
            let rightOld = now.timeIntervalSince(rhs) >= 6 * 3600
            if leftOld != rightOld { return leftOld }
            let leftBlocks = members.contains { $0.id == left.memberId && $0.status == "waiting" }
            let rightBlocks = members.contains { $0.id == right.memberId && $0.status == "waiting" }
            if leftBlocks != rightBlocks { return leftBlocks }
            if lhs != rhs { return lhs < rhs }
            return left.id < right.id
        }
    }
}

/// 0.2.7(D1-5·D3-9): 할 일을 닫는 결과. 했음만 있던 때는 '대표가 안 했으니 맡아 달라'는 메모도 '했음'으로 나갔다.
enum TodoCloseOutcome: String, CaseIterable, Identifiable {
    case done, dropped, delegated
    var id: String { rawValue }
    var label: String {
        switch self {
        case .done: String(localized: "했음")
        case .dropped: String(localized: "필요 없음")
        case .delegated: String(localized: "팀장에게 맡김")
        }
    }
    /// 서버에 싣는 값. 했음은 싣지 않는다(옛 서버도 그대로 받는다).
    var wire: String? { self == .done ? nil : rawValue }
}

/// Separate from the chat composer: completing a todo never consumes or changes its draft attachments.
@MainActor @Observable
final class TodoCompletionReview: Identifiable {
    let id = UUID()
    let todo: Todo
    let namespace: String
    let projectID: String?
    let connectionGeneration: UUID
    var outcome: TodoCloseOutcome = .done
    var note = ""
    var files: [Attachment] = []
    var sending = false
    var uploading = false
    var error: String?

    init(todo: Todo, store: AppStore) {
        self.todo = todo
        namespace = store.drafts.namespace
        projectID = store.selectedProjectID
        connectionGeneration = store.drafts.connectionGeneration
    }

    func isCurrent(in store: AppStore) -> Bool {
        namespace == store.drafts.namespace && projectID == store.selectedProjectID
            && connectionGeneration == store.drafts.connectionGeneration
    }

    func submit(store: AppStore) async -> Bool {
        guard !sending, !uploading, isCurrent(in: store), store.uiCanWrite else { return false }
        guard let current = store.todos.first(where: { $0.id == todo.id }), !current.done, current.outcome != "dropped" else {
            error = String(localized: "이미 완료되었거나 정리된 할 일입니다. 답과 첨부는 남겨 두었습니다.")
            return false
        }
        sending = true; error = nil
        defer { sending = false }
        let accepted = await store.setTodoDone(todo, done: true, note: note.isEmpty ? nil : note, fileIDs: files.map(\.id),
                                               outcome: store.serverTakesRevisions ? outcome.wire : nil)
        guard isCurrent(in: store) else { return false }
        if !accepted { error = store.errorMessage.map(friendlyError) ?? String(localized: "완료 답을 보내지 못했습니다. 답과 첨부는 남겨 두었습니다.") }
        return accepted
    }

    func upload(_ urls: [URL], store: AppStore) async {
        guard !uploading, !sending, isCurrent(in: store), store.uiCanWrite,
              let api = store.api, let projectID else { return }
        uploading = true; error = nil
        defer { uploading = false }
        for url in urls {
            guard isCurrent(in: store), store.uiCanWrite, !Task.isCancelled else { return }
            do {
                let access = url.startAccessingSecurityScopedResource()
                defer { if access { url.stopAccessingSecurityScopedResource() } }
                guard url.isFileURL else { throw PhotoAttachmentError.unavailable }
                try PhotoAttachment.validateSize(url)
                let data = try Data(contentsOf: url, options: .mappedIfSafe)
                #if os(iOS)
                let background = ShortBackgroundTask("Upload attachment")
                defer { background.end() }
                #endif
                let file = try await api.upload(data: data, filename: url.lastPathComponent,
                                               mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream",
                                               projectID: projectID, targetMemberID: todo.memberId)
                guard isCurrent(in: store), !Task.isCancelled else { return }
                if !files.contains(where: { $0.id == file.id }) { files.append(file) }
            } catch {
                guard isCurrent(in: store) else { return }
                self.error = friendlyLoadError(error, what: "첨부", verb: "올리지")
                return
            }
        }
    }
}

struct TodoCompletionEditor: View {
    @Bindable var review: TodoCompletionReview
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var importing = false

    private var requester: String { review.todo.who.isEmpty ? store.leadRankName : review.todo.who }
    private var placeholder: String {
        switch review.outcome {
        case .done: String(localized: "짧은 답 (선택)")
        case .dropped: String(localized: "까닭 (선택)")
        case .delegated: String(localized: "부탁할 말 (선택) — 예: 아직 못 했어요, 대신 해 주세요")
        }
    }
    private var outcomeNote: String {
        switch review.outcome {
        case .done: String(localized: "\(requester)에게 했다고 알립니다.")
        case .dropped: String(localized: "\(requester)에게 필요 없어졌다고 알리고 목록에서 뺍니다.")
        case .delegated: String(localized: "하지 않았다고 알리고 \(requester)에게 이 일을 맡깁니다.")
        }
    }
    private var submitTitle: String {
        if review.sending { return String(localized: "보내는 중") }
        if review.error != nil { return String(localized: "다시 시도") }
        switch review.outcome {
        case .done: return String(localized: "완료 답 보내기")
        case .dropped: return String(localized: "필요 없음으로 정리")
        case .delegated: return String(localized: "\(requester)에게 맡기기")
        }
    }

    var body: some View {
        framed
        .interactiveDismissDisabled(review.sending || review.uploading)
        .closesForNotification { importing = false; dismiss() }
        .holdsForNotification(review.sending || review.uploading || !review.files.isEmpty || !review.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): Task { await review.upload(urls, store: store) }
            case .failure(let error): review.error = friendlyLoadError(error, what: "첨부", verb: "읽지")
            }
        }
    }

    @ViewBuilder private var framed: some View {
        #if os(iOS)
        // 큰 글자나 키보드가 떠 있을 때도 내용을 다 넘겨 보고, 보내기 단추는 늘 아래에 남는다.
        ScrollView {
            fields.padding(CESpace.l).frame(maxWidth: .infinity, alignment: .topLeading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            buttons.padding(.horizontal, CESpace.l).padding(.vertical, CESpace.m)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.bar)
        }
        #else
        VStack(alignment: .leading, spacing: CESpace.m) { fields; buttons }
            .padding(CESpace.l)
            .frame(minWidth: 380, idealWidth: 440)
        #endif
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: CESpace.m) {
            Text(review.todo.title).font(isMac ? CEFont.section : CEFont.title).layoutProbe("todo.title")
            // 0.2.7: 했음 · 필요 없음 · 팀장에게 맡김. 결과에 맞는 글로 팀장에게 간다.
            // 옛 서버는 결과를 몰라 '했음'으로 보낸다: 그때는 고르지 않게 한다(capabilities.revisions).
            if store.serverTakesRevisions {
                Picker("닫는 방법", selection: $review.outcome) {
                    ForEach(TodoCloseOutcome.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented).labelsHidden().disabled(review.sending)
                Text(outcomeNote).font(CEFont.meta).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            }
            TextField(placeholder, text: $review.note, axis: .vertical)
                .lineLimit(2...5).ceField().disabled(review.sending)
            Text("비밀번호·인증 코드 같은 비밀은 쓰거나 첨부하지 마세요.").font(CEFont.meta).foregroundStyle(CE.ink2)
            ForEach(review.files) { file in
                HStack {
                    Text(file.name.isEmpty ? String(localized: "첨부") : file.name).font(CEFont.note)
                    Button("빼기") { review.files.removeAll { $0.id == file.id } }
                        .ceGhostButton().disabled(review.sending)
                }
            }
            if review.uploading { ProgressView("첨부 올리는 중") }
            if let error = review.error { InlineNotice(tone: .danger, title: error) }
            if !review.isCurrent(in: store) {
                Text("연결이 바뀌었습니다. 이 창을 닫고 할 일을 다시 열어 주세요.").font(CEFont.meta).foregroundStyle(CE.ink2)
            } else if let reason = store.writeBlockedReason {
                Text(reason).font(CEFont.meta).foregroundStyle(CE.ink2)
            }
        }
    }

    private var buttons: some View {
        // 한 줄에 다 들어가면 전과 같은 한 줄(단추 사이 8). 좁은 iPhone·긴 팀장 이름·큰 글자에서는 단추를 자르지 않고
        // 다음 줄로 넘긴다(영어 iPhone 에서 'Mark as not nee…'로 잘리던 것, 0.2.7 배포 전 확인).
        ChipFlow(spacing: 8, lineSpacing: 8) {
            Button("파일 붙이기") { importing = true }.ceSecondaryButton()
                .disabled(review.sending || review.uploading || !store.uiCanWrite || !review.isCurrent(in: store))
                .layoutProbe("todo.attach")
            Button(submitTitle) {
                Task { if await review.submit(store: store) { dismiss() } }
            }.ceProminentButton().disabled(review.sending || review.uploading || !store.uiCanWrite || !review.isCurrent(in: store))
                .layoutProbe("todo.submit")
            Button("취소") { dismiss() }.ceGhostButton().disabled(review.sending || review.uploading)
                .layoutProbe("todo.cancel")
        }
    }
}
