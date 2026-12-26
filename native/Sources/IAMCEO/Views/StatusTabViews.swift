import SwiftUI

// 0.3.4(대표 12-23): iPhone 비서 모드의 맨 오른쪽 탭 '현황'. 컴퓨터와 AI 한도처럼 가끔 들여다보는 것을 모은다.
// 화면의 뼈대·읽기(10초마다)·자세히 보기 시트는 홈(HomeView.statusCards)의 것이고, 여기는 현황에만 있는 카드다.
// 결재함·팀·자료 탭에 있는 것은 되풀이하지 않는다.
// 0.4.0: Mac 의 오른쪽 '현황' 칸도 같은 값과 셈을 쓴다. 모양만 다르다(StatusMachine).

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

/// 많이 찬 한도 하나. 80% 부터다(색이 바뀌는 때와 같다).
enum StatusLimits {
    static func alert(_ status: HostStatus?) -> UsageLimitWindow? {
        status.flatMap { HostStatusText.summaryLimit($0) }.flatMap { HostLevel(pct: $0.usedPct).tone == nil ? nil : $0 }
    }
    /// 값이 오기 전에는 지난번에 그린 CLI 만큼 빈 줄을 둔다.
    static func rows(_ status: HostStatus?, remembered: [String]?) -> [HostLimitRow] {
        status.map { HostStatusText.limitRows($0) } ?? (remembered ?? []).map { HostLimitRow(cli: $0, windows: []) }
    }
}

/// 계정과 사용량. 연결 전에는 읽을 것이 없어 두 묶음이 비므로 그렇다고 말한다.
struct AccountsUsageSheet: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        CESheet(String(localized: "AI 계정과 사용량")) {
            VStack(alignment: .leading, spacing: 22) {
                if store.api == nil, !store.isDemo {
                    EmptyTile(icon: "wifi.slash", title: String(localized: "연결되면 계정과 사용량을 보여 드립니다"), framed: false)
                } else { CLIAccountsGroup(); UsageGroup() }
            }
        }
    }
}

#if os(macOS)
/// '현황' 칸의 두 단: 왼쪽 메인 컴퓨터, 오른쪽 AI 한도. 값이 오기 전에도 이 서버에서 지난번에 그린 만큼 같은 높이의 자리를 둔다.
struct StatusMachine: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel
    @State private var accounts = false

    var body: some View {
        // 읽기가 멈춘 동안에도 '…기준'과 초기화까지 남은 시간은 흐른다.
        let _ = MinuteClock.shared.minute
        if showsStatus(panel, store) {
            let status = statusValue(panel, store)
            // Mac 깔끔은 두 카드가 나란히 서고 높이가 같다.
            let clean = CE.macClean
            HStack(alignment: .top, spacing: clean ? PanelCardMetrics.gap : 28) {
                computer(status).frame(maxWidth: .infinity)
                limits(status).frame(maxWidth: .infinity)
            }
            .fixedSize(horizontal: false, vertical: clean)
            .sheet(isPresented: $accounts) {
                AccountsUsageSheet()
            }
        }
    }

    private func computer(_ status: HostStatus?) -> some View {
        let opens = panel.status != nil
        return HomeCard(title: String(localized: "메인 컴퓨터"), links: opens ? [HomeLink(title: String(localized: "자세히")) { panel.openDetail() }] : []) {
            HomeRowButton(vertical: 6) { panel.openDetail() } content: {
                VStack(alignment: .leading, spacing: 14) {
                    line(statusNote(panel, store) ?? status.map(HostStatusText.hostLine))
                    HostGauges(status: status, stacked: true)
                }
            }
            .disabled(!opens).allowsHitTesting(opens)
            .help(opens ? String(localized: "메인 컴퓨터 자세히 보기") : "")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(status.map { HostStatusText.accessibilitySummary($0) } ?? String(localized: "메인 컴퓨터"))
            .accessibilityAddTraits(opens ? .isButton : [])
            .accessibilityRemoveTraits(opens ? [] : .isButton)
        }
    }

    private func limits(_ status: HostStatus?) -> some View {
        let rows = StatusLimits.rows(status, remembered: store.rememberedHostStatus())
        let observed = store.isDemo ? nil : status.flatMap(HostStatusText.limitsObservedAt).map { relativeTime($0) }
        return HomeCard(title: String(localized: "AI 사용 한도"), links: store.isDemo ? [] : [HomeLink(title: String(localized: "계정·사용량")) { accounts = true }]) {
            VStack(alignment: .leading, spacing: 14) {
                line(status != nil && rows.isEmpty ? String(localized: "아직 한도 기록이 없습니다") : observed)
                ForEach(rows) { row in
                    StatusLimitGauge(row: row, now: Date())
                        .help(row.windows.map { window in
                            ["\(HostStatusText.windowTitle(window)) \(UsageText.used(window))", HostStatusText.limitHint(window) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
                        }.joined(separator: "\n"))
                        .accessibilityElement(children: .combine)
                    SecretaryAiLimitLine(cli: row.cli)
                }
                SecretaryAiLimitLine(missingFrom: rows)
            }
            .padding(.vertical, 6)
        }
    }

    private func line(_ text: String?) -> some View {
        Text(verbatim: text.flatMap { $0.isEmpty ? nil : $0 } ?? "—").font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1)
    }
}

/// 한 AI 의 한도: 창마다 제 막대를 늘 같은 자리(5시간, 주간)에 나란히 둔다. 어느 창이 더 찼는지에 따라 막대의 주인이 바뀌지 않는다.
/// 막대 하나의 폭이 109pt 뿐이라 이름과 사용률은 막대 위, 초기화까지 남은 시간은 막대 아래에 둔다: 한 줄에 두면
/// 두 자릿수나 100% 일 때 남은 시간이 들어가지 않는다. 남은 시간을 모르거나 초기화된 창도 그 줄의 자리는 남긴다.
private struct StatusLimitGauge: View {
    let row: HostLimitRow
    /// 부르는 쪽이 넘긴다: 값이 그대로여도 1분마다 남은 시간이 흐른다.
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(providerName(row.cli)).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2).lineLimit(1)
                Spacer(minLength: 4)
                if let age = HostStatusText.limitAge(row.windows, now: now) {
                    Text(verbatim: age).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1)
                }
            }
            HStack(alignment: .top, spacing: 14) {
                if row.windows.isEmpty { bar(nil, reset: nil) { Text(verbatim: "—").foregroundStyle(CE.ink2) } }
                ForEach(row.windows) { window in
                    bar(window.used(at: now), reset: HostStatusText.resetText(window, long: false, now: now)) { title(window) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutProbe("host.gauge.limit.\(row.cli)")
    }

    private func bar<Title: View>(_ used: Double?, reset: String?, @ViewBuilder title: () -> Title) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            title()
            HostMeter(value: used, level: HostLevel(pct: used))
            Text(verbatim: reset ?? " ").foregroundStyle(CE.ink3).accessibilityHidden(reset == nil)
        }
        .font(CEFont.meta).monospacedDigit().lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// "주간 96%", "주간 초기화됨".
    private func title(_ window: UsageLimitWindow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(UsageText.windowLabel(window) ?? window.window).foregroundStyle(CE.ink2)
            Text(UsageText.used(window, now: now)).fontWeight(.semibold)
                .foregroundStyle(HostLevel(pct: window.used(at: now)).tone?.color ?? CE.ink).fixedSize()
        }
    }
}
#endif

#if os(iOS)
/// 한도가 많이 찼을 때만 위에 나오는 한 줄. 전체는 아래 'AI 사용 한도'에 있다.
struct StatusLimitNotice: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel
    var body: some View {
        let _ = MinuteClock.shared.minute
        if showsStatus(panel, store), let window = StatusLimits.alert(statusValue(panel, store)) {
            let level = HostLevel(pct: window.usedPct), name = HostStatusSummaryView.limitName(window, provider: providerName(window.provider))
            Plate(padding: 0) {
                HomeRowButton { panel.openDetail() } content: {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.circle").font(CEFont.secondary).foregroundStyle(level.tone?.color ?? CE.ink2).accessibilityHidden(true)
                        Text("\(name) 한도를 \(HostStatusText.percent(window.usedPct)) 썼습니다").font(CEFont.rowTitle).monospacedDigit().foregroundStyle(CE.ink).lineLimit(2)
                        Spacer(minLength: 8)
                        if let reset = HostStatusText.resetText(window, long: false) { Text(reset).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).fixedSize() }
                    }
                }
                .disabled(panel.status == nil)
                .padding(.horizontal, CE.borderless ? 16 : 14)
            }
            .accessibilityElement(children: .combine)
        }
    }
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
            let rows = status.map { HostStatusText.limitRows($0) } ?? []
            let observed = status.flatMap(HostStatusText.limitsObservedAt).map { relativeTime($0) }
            HomeCard(title: String(localized: "AI 사용 한도"), meta: store.isDemo ? nil : observed,
                     links: store.isDemo ? [] : [HomeLink(title: String(localized: "계정·사용량")) { accounts = true }]) {
                if rows.isEmpty {
                    Text(status == nil ? "—" : String(localized: "아직 한도 기록이 없습니다")).font(CEFont.secondary).foregroundStyle(CE.ink2).padding(.vertical, 6)
                }
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { HomeDivider() }
                    provider(row, plan: CLIAccountText.plan(status?.accounts.first { $0.cli == row.cli }?.plan))
                    SecretaryAiLimitLine(cli: row.cli)
                }
                SecretaryAiLimitLine(missingFrom: rows)
            }
            .sheet(isPresented: $accounts) {
                AccountsUsageSheet()
            }
        }
    }

    private func provider(_ row: HostLimitRow, plan: String?) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(providerName(row.cli)).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                if let plan { Text(plan).font(CEFont.meta).foregroundStyle(CE.ink2) }
                if let age = HostStatusText.limitAge(row.windows) {
                    Spacer(minLength: 8)
                    Text(verbatim: age).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1)
                }
            }
            ForEach(row.windows) { window in limit(window) }
        }
        .padding(.top, 8).padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func limit(_ window: UsageLimitWindow) -> some View {
        let used = window.used(at: Date()), level = HostLevel(pct: used)
        return VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(UsageText.windowLabel(window) ?? window.window).foregroundStyle(CE.ink2).lineLimit(1)
                Spacer(minLength: 8)
                if let reset = HostStatusText.resetText(window, long: true) { Text(reset).foregroundStyle(CE.ink3).lineLimit(1) }
                Text(UsageText.used(window)).fontWeight(.semibold).foregroundStyle(level.tone?.color ?? CE.ink).fixedSize()
                    .frame(minWidth: 38, alignment: .trailing)
            }
            .font(CEFont.secondary).monospacedDigit()
            HostMeter(value: used, level: level)
        }
        .accessibilityElement(children: .combine)
    }
}

#endif

/// 0.4.0 본사: 팀 탭이 없으니 본사 AI 의 상세(터미널·모델·깨우기)로 가는 줄을 맨 위에 둔다.
/// Mac '현황' 칸은 프로젝트에서도 둔다. 비서에게 문제가 있을 때는 팀 목록에 그 줄이 있어 여기서는 뺀다.
struct StatusHqCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.sidePanel) private var panel

    static func shows(_ member: Member, isHq: Bool, inPanel: Bool) -> Bool {
        isHq || inPanel && !OfficeView.listsSecretary(member)
    }

    var body: some View {
        if let member = store.secretaryMember, Self.shows(member, isHq: store.isHqFront, inPanel: panel != nil) {
            let look = store.secretaryLook
            HqPlate(flat: panel != nil) {
                HomeRowButton(minHeight: 52, action: { router.openMember(member.id, from: panel) }) {
                    HStack(spacing: 10) {
                        SecretaryAvatar(character: store.shownCharacter, mood: look.mood, size: 30, lively: look.lively)
                        VStack(alignment: .leading, spacing: 2) {
                            if panel != nil { Text(SecretaryCharacter.name).font(CEFont.rowTitle).foregroundStyle(CE.ink) }
                            SecretaryStatusReader { status in
                                Text(status.text).font(panel != nil ? CEFont.secondary : CEFont.rowTitle)
                                    .foregroundStyle(panel != nil ? CE.ink2 : CE.ink).lineLimit(2)
                            }
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, panel != nil ? 0 : CE.borderless ? 16 : 14)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(SecretaryCharacter.name)
            .accessibilityValue(store.secretaryStatus.text)
            .accessibilityHint("터미널과 모델, 깨우기를 봅니다")
        }
    }
}

private struct HqPlate<Content: View>: View {
    let flat: Bool
    @ViewBuilder let content: Content
    var body: some View {
        if flat, CE.macClean {
            content.padding(.horizontal, PanelCardMetrics.inset(.status)).padding(.vertical, 4)
                .background { MacCardFill(shape: RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)) }
                .padding(.top, PanelCardMetrics.gap)
        } else if flat { content.overlay(alignment: .bottom) { Rectangle().fill(CE.line).frame(height: 1) } } else { Plate(padding: 0) { content } }
    }
}

#if os(iOS)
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

#endif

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
        var status = HostStatus(observedAt: later(0), hostName: "Mac mini", uptimeSec: 273_600, cpu: HostCPU(usagePct: 34, load1: 3.2, load5: 3, load15: 2.8, cores: 12),
                          memory: HostMemory(totalBytes: 32 * gb, usedBytes: 19.4 * gb, pressure: "normal"), disk: HostDisk(totalBytes: 994e9, freeBytes: 412e9, usedPct: 58.6),
                          server: HostServerInfo(version: AppVersion.version, startedAt: later(-52)),
                          limits: [UsageLimitWindow(provider: "claude", window: "five_hour", windowMinutes: 300, usedPct: 42, resetsAt: later(2)),
                                   UsageLimitWindow(provider: "claude", window: "seven_day", windowMinutes: 10_080, usedPct: 63, resetsAt: later(74)),
                                   UsageLimitWindow(provider: "codex", window: "primary", windowMinutes: 300, usedPct: 12, resetsAt: later(4)),
                                   UsageLimitWindow(provider: "codex", window: "secondary", windowMinutes: 10_080, usedPct: 84, resetsAt: later(28))],
                          accounts: [HostAccount(cli: "claude", loggedIn: true, plan: "max"), HostAccount(cli: "codex", loggedIn: true, plan: "pro")])
        #if DEBUG
        SampleAiSwitch.launch?.addLimits(to: &status)
        #endif
        return status
    }
}
