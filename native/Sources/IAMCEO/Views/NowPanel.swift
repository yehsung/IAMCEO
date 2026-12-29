import SwiftUI

// 오른쪽 '지금' 칸: 대표가 볼 것과 지금 돌아가는 일을 한 줄로 쌓는다. 해당하는 것이 없는 묶음은 나오지 않는다.

/// 칸 안의 스크롤 자리(할 일의 체크를 지키는 셈이 쓴다).
enum PanelPlace { static let space = "side-panel" }

/// '지금' 칸의 묶음과 그 차례. 화면 없이 시험한다.
struct NowContents: Equatable {
    enum Section: CaseIterable {
        case turn, working, schedules, files, todos, previews, github
    }
    var missingReports = 0
    var turn = 0
    var working = 0
    var schedules = 0
    var files = 0
    var todos = 0
    var previews = 0
    var github = 0
    var finished = 0

    var sections: [Section] {
        Section.allCases.filter { section in
            switch section {
            case .turn: missingReports + turn > 0
            case .working: working > 0
            case .schedules: schedules > 0
            case .files: files > 0
            case .todos: todos > 0
            case .previews: previews > 0
            case .github: github > 0
            }
        }
    }
    /// 하실 일도 돌아가는 일도 없다.
    var isClear: Bool { sections.isEmpty }
    static let recentFiles = 3
    static let nextSchedules = 2
}

extension NowContents {
    @MainActor init(_ store: AppStore) {
        missingReports = store.deliveryNotices?.reportNotices?.count ?? 0
        turn = InboxHomePolicy.needsCount(decisions: store.decisions, todos: [], members: store.members, notices: store.deliveryNotices)
        if store.isHqFront {
            working = (HqNow.doing(store.secretaryMember) == nil && HqNow.stopped(store.secretaryMember) == nil ? 0 : 1) + HqNow.finished(store.messages).count
        } else {
            working = store.requestSummary?.open ?? store.requestBoard.list?.open.count ?? 0
        }
        schedules = store.serverSchedules ? (store.projectSchedules.map { $0.active + $0.missed } ?? 0) : 0
        files = min(Self.recentFiles, store.files.count)
        todos = store.todos.filter { !$0.done && $0.outcome != "dropped" }.count
        previews = store.previewScreens.count
        github = store.gitHubTargets().count
    }
}

/// 마우스가 목록 위에 있는 동안에는 줄의 차례를 바꾸지 않는다. 누르려던 줄이 바뀌지 않게, 새 줄은 맨 아래에 붙는다.
enum SteadyOrder {
    static func keep<Row: Identifiable>(_ rows: [Row], held: [Row.ID]?) -> [Row] {
        guard let held else { return rows }
        let place = Dictionary(held.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let old = rows.filter { place[$0.id] != nil }.sorted { (place[$0.id] ?? 0) < (place[$1.id] ?? 0) }
        return old + rows.filter { place[$0.id] == nil }
    }
}

struct SteadyRows<Row: Identifiable, Content: View>: View {
    let rows: [Row]
    @ViewBuilder let content: ([Row]) -> Content
    @State private var held: [Row.ID]?
    var body: some View {
        content(SteadyOrder.keep(rows, held: held))
            .onHover { inside in held = inside ? rows.map(\.id) : nil }
    }
}

#if os(macOS)
struct NowPanel: View {
    @Environment(Router.self) private var router

    var body: some View {
        SidePanelStack(open: Self.key(router.nowRoute)) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    NowClearLine()
                    ForEach(NowContents.Section.allCases, id: \.self) { NowSection(section: $0) }
                    NowFootRows()
                }
                .panelEdge().padding(.top, 4).padding(.bottom, 24)
                .coordinateSpace(name: PanelPlace.space)
            }
            .modifier(NowRefresh())
            .modifier(SchedulesLoading())
            .modifier(ProgramsLoading())
            .modifier(GitHubLoading())
        } detail: { route in
            if route == Self.key(.finished) { FinishedRequestsLayer() }
            else if let id = Self.stepsRequest(route) { RequestStepsLayer(requestID: id) }
            else { ScheduleLayer() }
        }
    }

    static func key(_ route: NowRoute?) -> String? {
        switch route {
        case .schedules: "schedules"
        case .finished: "finished"
        case .steps(let id): stepsKey + id
        case nil: nil
        }
    }
    private static let stepsKey = "steps:"
    /// 나가는 동안에는 nowRoute 가 이미 비어 있어 열쇠에서 요청을 읽는다.
    static func stepsRequest(_ key: String) -> String? { key.hasPrefix(stepsKey) ? String(key.dropFirst(stepsKey.count)) : nil }
}

private struct NowRefresh: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View { content.refreshable { await store.refresh() } }
}

/// 묶음 하나. 저마다 자기 것만 읽어, 하나가 바뀌어도 나머지는 다시 셈하지 않는다.
private struct NowSection: View {
    @Environment(AppStore.self) private var store
    let section: NowContents.Section
    var body: some View {
        switch section {
        case .turn:
            HomeView(part: .turn)
            // iPhone 의 아잉이 화면과 같은 차례: 기다리는 것, 지금 상황(진척은 그 안에 접힌다), 돌아가는 일.
            HomeView(part: .situation)
        case .working: if store.isHqFront { HqNowList() } else { RequestBoardList(part: .open) }
        case .schedules: NowSchedules()
        case .files: NowFiles()
        case .todos: HomeView(part: .todos)
        case .previews: PreviewCard()
        case .github: GitHubCard()
        }
    }
}

private struct NowClearLine: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        if store.stateProject == nil {
            if CE.macClean {
                VStack(spacing: 0) { ForEach(0..<3, id: \.self) { _ in NowRowPlaceholder() } }.padding(.top, 6).panelCard().padding(.top, PanelCardMetrics.gap)
            } else {
                ForEach(0..<3, id: \.self) { _ in NowRowPlaceholder() }.padding(.top, 12)
            }
        } else if NowContents(store).isClear {
            Label("지금 하실 일이 없습니다", systemImage: "checkmark")
                .font(CEFont.body).foregroundStyle(CE.ink2)
                .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading).panelInset().padding(.top, 8)
        }
    }
}

/// 예약을 따라 읽는다. 예약이 하나도 없어 묶음이 비어 있는 동안에도 돌게 늘 있는 바깥 화면에 단다.
struct SchedulesLoading: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        content.task(id: "\(store.scheduleReloadKey ?? "-")|\(store.connectionStatus == .connected)") { await store.syncSchedules() }
    }
}

/// 다음 예약 둘. 나머지는 '모두 보기'에 있다.
private struct NowSchedules: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    private var panel: SchedulePanel { store.schedules }

    var body: some View {
        if store.serverSchedules {
            let read = panel.showsList(for: store.api, projectID: store.selectedProjectID)
            let rows = Array(panel.live.prefix(NowContents.nextSchedules))
            let expected = store.projectSchedules.map { min($0.active + $0.missed, NowContents.nextSchedules) } ?? 0
            if read ? !rows.isEmpty : expected > 0 {
                SidePanelSection(AingStageText.schedules, actionTitle: String(localized: "모두 보기"), leads: true, action: { router.openSchedules() }) {
                    if read { ForEach(rows) { row($0) } } else { ForEach(0..<expected, id: \.self) { _ in NowRowPlaceholder() } }
                }
            }
        }
    }

    private func row(_ schedule: Schedule) -> some View {
        SidePanelRow(chevron: false, help: String(localized: "이 예약을 봅니다"), action: { router.openSchedules(focus: schedule.id) }) {
            NowIconRow(icon: "clock") {
                Text(plainOneLine(schedule.quote)).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                ScheduleTimeText(schedule: schedule)
            }
        }
    }
}

/// 두 줄 글과 그림 하나. Mac 깔끔은 그림이 앞자리에 와서 점이 달린 줄과 글이 같은 자리에서 시작한다. 다른 테마는 줄 끝이다.
private struct NowIconRow<Lines: View>: View {
    let icon: String
    @ViewBuilder let lines: Lines
    var body: some View {
        let clean = CE.macClean
        HStack(alignment: clean ? .firstTextBaseline : .center, spacing: clean ? PanelCardMetrics.leadGap : 10) {
            if clean { mark.panelLead() }
            VStack(alignment: .leading, spacing: 3) { lines }.frame(maxWidth: .infinity, alignment: .leading)
            if !clean { mark }
        }
    }
    private var mark: some View { Image(systemName: icon).font(.ceSystem(size: 13)).foregroundStyle(CE.ink3).accessibilityHidden(true) }
}

/// 자정이 지나면 '내일'이 '오늘'이 된다. 1분마다 이 글만 다시 그린다.
private struct ScheduleTimeText: View {
    let schedule: Schedule
    var body: some View {
        let _ = MinuteClock.shared.minute
        let problem = ScheduleText.problem(schedule)
        Text(problem ?? [ScheduleText.time(schedule), ScheduleText.repeats(schedule)].compactMap { $0 }.joined(separator: " · "))
            .font(CEFont.secondary).monospacedDigit().foregroundStyle(problem == nil ? CE.ink2 : CE.attention).lineLimit(1)
    }
}

/// 최근 자료 셋. 누르면 자료 칸에서 열리고, 그 칸의 뒤로가 여기로 돌아온다.
private struct NowFiles: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var body: some View {
        let files = Self.recent(store.files)
        if !files.isEmpty {
            SidePanelSection(String(localized: "새 자료"), actionTitle: String(localized: "모두 보기"), leads: true, action: { router.go(.files) }) {
                ForEach(files) { file in
                    SidePanelRow(chevron: false, help: file.title, action: { router.openFile(file.id, from: .now) }) {
                        NowIconRow(icon: fileKindIcon(file.kind)) {
                            Text(file.title).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.tail)
                            HStack(spacing: 0) {
                                if !file.who.isEmpty { Text(verbatim: "\(file.who) · ").lineLimit(1) }
                                RelativeTimeText(file.createdAt).fixedSize()
                            }
                            .font(CEFont.secondary).foregroundStyle(CE.ink2)
                        }
                    }
                }
            }
        }
    }

    /// 새 판이 있는 옛 판은 빼고 새것부터.
    static func recent(_ files: [FileDoc]) -> [FileDoc] {
        Array(FileVersions.listed(files).sorted { ($0.createdAt, $0.order) > ($1.createdAt, $1.order) }.prefix(NowContents.recentFiles))
    }
}

/// 맨 아래 조용한 줄: 끝난 요청, 그리고 예약이 하나도 없을 때 예약 화면으로 가는 길.
private struct NowFootRows: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let finished = finishedCount
            if finished > 0 { row(RequestBoardText.sectionClosed, count: finished) { router.nowRoute = .finished } }
            if store.serverSchedules, NowContents(store).schedules == 0 { row(AingStageText.schedules, count: nil) { router.openSchedules() } }
        }
        .panelInset().padding(.top, 14)
    }

    private var finishedCount: Int {
        guard !store.isHqFront, let project = store.selectedProjectID, store.requestBoard.showsList(for: store.api, projectID: project),
              let list = store.requestBoard.list else { return 0 }
        return RequestBoardSections.split(list).closed.count
    }

    private func row(_ title: String, count: Int?, action: @escaping () -> Void) -> some View {
        SidePanelRow(minHeight: 44, action: action) {
            HStack(spacing: 7) {
                Text(title).font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
                if let count { Text(verbatim: "\(count)").font(.ceSystem(size: 13)).monospacedDigit().foregroundStyle(CE.ink3) }
            }
        }
    }
}

// MARK: - 한 겹 안

private struct FinishedRequestsLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var reading = false
    var body: some View {
        VStack(spacing: 0) {
            SidePanelBar(back: SidePanel.now.title, title: RequestBoardText.sectionClosed, onBack: { router.leavePanelDetail() }) {
                SettingsRefreshButton(label: RequestBoardText.refresh, busy: reading) {
                    Task { reading = true; await store.refreshRequestBoard(); reading = false }
                }
                .disabled(store.connectionStatus != .connected)
            }
            ScrollView { RequestBoardList(part: .closed).panelEdge().padding(.top, 8).padding(.bottom, 24) }
        }
    }
}

/// 0.5.0: 대화의 진행 카드를 누르면 여는 요청 하나의 과정.
private struct RequestStepsLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let requestID: String
    var body: some View {
        VStack(spacing: 0) {
            SidePanelBar(back: SidePanel.now.title, title: store.requestBoard.request(requestID)?.summary ?? RequestStepsText.title, onBack: { router.leavePanelDetail() }) { EmptyView() }
            ScrollView {
                if let project = store.selectedProjectID {
                    RequestStepsView(projectID: project, requestID: requestID).panelEdge().padding(.top, 8).padding(.bottom, 24)
                }
            }
        }
    }
}

private struct ScheduleLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var reading = false
    var body: some View {
        VStack(spacing: 0) {
            SidePanelBar(back: SidePanel.now.title, title: AingStageText.schedules, onBack: { router.leavePanelDetail() }) {
                SettingsRefreshButton(label: String(localized: "예약 다시 읽기"), busy: reading) {
                    Task { reading = true; await store.syncSchedules(fresh: true); reading = false }
                }
                .disabled(store.connectionStatus != .connected)
            }
            SchedulePanelList()
        }
    }
}
#endif
