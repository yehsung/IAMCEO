#if os(iOS)
import SwiftUI

// 0.3.4(대표 12-23): iPhone 비서 모드의 맨 오른쪽 탭 '현황'. 컴퓨터와 AI 한도처럼 가끔 들여다보는 것을 모은다.
// 화면의 뼈대·읽기(10초마다)·자세히 보기 시트는 홈(HomeView.statusCards)의 것이고, 여기는 현황에만 있는 카드다.
// 결재함·팀·자료 탭에 있는 것은 되풀이하지 않는다.

/// 카드에 그릴 값. 샘플 작업 공간에는 서버가 없어 견본 값을 보인다.
@MainActor private func statusValue(_ panel: HostStatusPanel, _ store: AppStore) -> HostStatus? { store.isDemo ? .sample : panel.status }

@MainActor private func statusNote(_ panel: HostStatusPanel, _ store: AppStore) -> String? {
    if store.isDemo { return nil }
    return HostStatusText.note(hasValue: panel.status != nil, staleSince: panel.staleSince(), failed: panel.failed,
                               offline: HostStatusText.offline(store.connectionStatus, showsOffline: store.showsOffline, connectionIssue: store.connectionIssue != nil))
}

@MainActor private func showsStatus(_ panel: HostStatusPanel, _ store: AppStore) -> Bool {
    store.isDemo || panel.showsCard(supported: store.hostStatusSupported, isDemo: false)
}

/// CPU · 램 · SSD.
struct StatusComputerCard: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel

    var body: some View {
        let _ = MinuteClock.shared.minute
        if showsStatus(panel, store) {
            let status = statusValue(panel, store)
            HomeCard(title: String(localized: "메인 컴퓨터"), meta: statusNote(panel, store),
                     links: panel.status == nil ? [] : [HomeLink(title: String(localized: "자세히")) { panel.openDetail() }]) {
                VStack(alignment: .leading, spacing: 12) {
                    let line = status.map(HostStatusText.hostLine) ?? ""
                    Text(verbatim: line.isEmpty ? "—" : line).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
                    HostGauges(status: status)
                }
                .padding(.top, 2).padding(.bottom, 6)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(status.map { HostStatusText.accessibilitySummary($0) } ?? String(localized: "메인 컴퓨터"))
            }
        }
    }
}

/// 로그인된 AI 마다 한도 창 하나에 막대 하나.
struct StatusLimitsCard: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel
    @State private var accounts = false

    var body: some View {
        let _ = MinuteClock.shared.minute
        if showsStatus(panel, store) {
            let status = statusValue(panel, store)
            let rows = status.map(HostStatusText.limitRows) ?? []
            let observed = status.flatMap(HostStatusText.limitsObservedAt).map { relativeTime($0) }
            HomeCard(title: String(localized: "AI 사용 한도"), meta: store.isDemo ? nil : observed,
                     links: store.isDemo ? [] : [HomeLink(title: String(localized: "계정·사용량")) { accounts = true }]) {
                if rows.isEmpty {
                    Text(status == nil ? "—" : String(localized: "아직 한도 기록이 없습니다")).font(CEFont.secondary).foregroundStyle(CE.ink2).padding(.vertical, 6)
                }
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { HomeDivider() }
                    provider(row, plan: CLIAccountText.plan(status?.accounts.first { $0.cli == row.cli }?.plan))
                }
            }
            .sheet(isPresented: $accounts) {
                CESheet(String(localized: "AI 계정과 사용량")) {
                    VStack(alignment: .leading, spacing: 22) { CLIAccountsGroup(); UsageGroup() }
                }
            }
        }
    }

    private func provider(_ row: HostLimitRow, plan: String?) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(providerName(row.cli)).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                if let plan { Text(plan).font(CEFont.meta).foregroundStyle(CE.ink2) }
            }
            ForEach(row.windows) { window in limit(window) }
        }
        .padding(.top, 8).padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func limit(_ window: UsageLimitWindow) -> some View {
        let level = HostLevel(pct: window.usedPct)
        return VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(UsageText.windowLabel(window) ?? window.window).foregroundStyle(CE.ink2).lineLimit(1)
                Spacer(minLength: 8)
                if let reset = HostStatusText.resetText(window, long: true) { Text(reset).foregroundStyle(CE.ink3).lineLimit(1) }
                Text(HostStatusText.percent(window.usedPct)).fontWeight(.semibold).foregroundStyle(level.tone?.color ?? CE.ink).fixedSize()
                    .frame(minWidth: 38, alignment: .trailing)
            }
            .font(CEFont.secondary).monospacedDigit()
            HostMeter(value: window.usedPct, level: level)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 0.4.0 본사: 팀 탭이 없으니 본사 AI 의 상세(터미널·모델·깨우기)로 가는 줄을 맨 위에 둔다.
struct StatusHqCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        if store.isHqFront, let member = store.secretaryMember {
            let look = store.secretaryLook
            Plate(padding: 0) {
                HomeRowButton(minHeight: 52, action: { router.openMember(member.id) }) {
                    HStack(spacing: 10) {
                        SecretaryAvatar(character: store.shownCharacter, mood: look.mood, size: 30, lively: look.lively)
                        SecretaryStatusReader { status in
                            Text(status.text).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(2)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, CE.borderless ? 16 : 14)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(SecretaryCharacter.name)
            .accessibilityValue(store.secretaryStatus.text)
            .accessibilityHint("터미널과 모델, 깨우기를 봅니다")
        }
    }
}

/// 이 프로젝트에서 가끔 여는 것: 요청판(지금 일) · 예약 · 팀 소식 · 결정 기록. 본사에는 팀 소식이 없고 결정 기록 대신 상시 규칙이다.
struct StatusProjectCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    @Environment(\.ceTabVisible) private var tabVisible

    var body: some View {
        // 예약의 '내일'은 자정이 지나면 '오늘'이다.
        let _ = followRelativeTimes(nil, visible: tabVisible)
        HomeCard(title: store.currentProjectName) {
            row(store.serverSchedules || store.isHqFront ? AingStageText.now : RequestBoardText.title, SecretaryHomeText.requestLine(store.requestSummary)) { router.openRequestBoard() }
            HomeDivider()
            if store.serverSchedules {
                row(AingStageText.schedules, ScheduleText.summary(store.projectSchedules)) { router.openSchedules() }
                HomeDivider()
            }
            // 팀 칸을 없앤 화면에서는 팀 탭의 줄과 배지가 대신한다.
            if !store.isHqFront, !store.roomsHidden {
                row(SecretaryText.teamNews, nil, dot: store.teamThreadsNeedLook(router: router, drafts: drafts)) { router.openChat(store.secretaryPMID) }
                HomeDivider()
            }
            row(store.isHqFront ? ProjectRulesText.title : DecisionRecordText.title, nil) { if let id = store.selectedProjectID { router.showProjectRules(id: id) } }
        }
    }

    private func row(_ title: String, _ detail: String?, dot: Bool = false, action: @escaping () -> Void) -> some View {
        HomeRowButton(action: action) {
            HStack(spacing: 8) {
                Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                if dot { Circle().fill(CE.danger).frame(width: 7, height: 7).accessibilityLabel("확인할 것 있음") }
                Spacer(minLength: 8)
                if let detail { Text(detail).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1) }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// 맨 아래 한 줄: 서버 판과 켜진 시간.
struct StatusServerLine: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel
    var body: some View {
        if let server = statusValue(panel, store)?.server, !server.version.isEmpty {
            let up = parseISODate(server.startedAt).map { HostStatusText.duration(Date().timeIntervalSince($0)) }
            Text(up.map { String(localized: "IAMCEO 서버 \(server.version) · 켜진 지 \($0)") } ?? String(localized: "IAMCEO 서버 \(server.version)"))
                .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3)
                .frame(maxWidth: .infinity).padding(.top, 4)
        }
    }
}

extension HostStatus {
    /// 샘플 작업 공간의 견본 값.
    static var sample: HostStatus {
        func later(_ hours: Double) -> String { ISO8601DateFormatter().string(from: Date().addingTimeInterval(hours * 3600 + 60)) }
        let gb = 1_073_741_824.0
        return HostStatus(observedAt: later(0), hostName: "Mac mini", uptimeSec: 273_600, cpu: HostCPU(usagePct: 34, load1: 3.2, load5: 3, load15: 2.8, cores: 12),
                          memory: HostMemory(totalBytes: 32 * gb, usedBytes: 19.4 * gb, pressure: "normal"), disk: HostDisk(totalBytes: 994e9, freeBytes: 412e9, usedPct: 58.6),
                          server: HostServerInfo(version: AppVersion.version, startedAt: later(-52)),
                          limits: [UsageLimitWindow(provider: "claude", window: "five_hour", windowMinutes: 300, usedPct: 42, resetsAt: later(2)),
                                   UsageLimitWindow(provider: "claude", window: "seven_day", windowMinutes: 10_080, usedPct: 63, resetsAt: later(74)),
                                   UsageLimitWindow(provider: "codex", window: "primary", windowMinutes: 300, usedPct: 12, resetsAt: later(4)),
                                   UsageLimitWindow(provider: "codex", window: "secondary", windowMinutes: 10_080, usedPct: 84, resetsAt: later(28))],
                          accounts: [HostAccount(cli: "claude", loggedIn: true, plan: "max"), HostAccount(cli: "codex", loggedIn: true, plan: "pro")])
    }
}
#endif
