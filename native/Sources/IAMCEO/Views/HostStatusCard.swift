import SwiftUI

// 0.3.0 '메인 컴퓨터' 상태 카드(홈 맨 위)와 자세히 보기 시트. 명세: .pumasi/secretary/SPEC-host-status-0.3.0.md
// 홈 카드와 같은 부품(HomeCard·HomeRowButton·HomeDivider)과 간격, 앱에 있는 상태 색(주의 · 오류)만 쓴다. 새 색·테마 토큰은 없다.
// 값이 없으면(샘플·옛 서버·아직 받은 값 없음) 아무것도 그리지 않는다: 그때 홈은 0.2.14 와 같다.

/// 홈이 쥔 HostStatusPanel 의 값으로 카드를 그린다. 값이 없으면 아무것도 그리지 않는다.
struct HostStatusCard: View {
    @Environment(AppStore.self) private var store
    let panel: HostStatusPanel

    var body: some View {
        // 읽기가 멈춘 동안에도(연결 끊김) 1분마다 다시 그려 '…기준'을 붙인다.
        let _ = MinuteClock.shared.minute
        if let status = panel.visibleStatus(isDemo: store.isDemo) {
            HostStatusCardView(status: status, staleSince: panel.staleSince()) { panel.detailOpen = true }
        }
    }
}

/// 읽기(10초마다 GET /api/host)와 자세히 보기 시트. 홈이 보이고(Mac 은 홈 탭이 앞, iPhone 은 설정 시트에 가리지 않음)
/// 앱이 앞에 있고(ApplicationLifecycle 과 같은 기준) 서버에 연결된 동안만 읽는다. 조건이 바뀌면 .task 가 다시 시작하거나 멈춘다.
struct HostStatusPolling: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.ceTabVisible) private var tabVisible
    @Bindable var panel: HostStatusPanel

    func body(content: Content) -> some View {
        content
            .task(id: key) { await panel.run(store.api, active: active) }
            .sheet(isPresented: $panel.detailOpen) { HostStatusDetailSheet(panel: panel) }
    }

    private var active: Bool {
        guard !store.isDemo, tabVisible, ApplicationLifecycle.syncs(in: scenePhase), store.connectionStatus == .connected else { return false }
        // iPhone: 설정 시트가 홈을 덮는 동안은 읽지 않는다(Mac 의 설정은 따로 뜬 창이라 홈이 그대로 보인다).
        return isMac || !router.showSettings
    }

    private var key: String {
        "\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none")|\(active)"
    }
}

// MARK: - 카드

/// 카드 자체(값만 받는다: 시험이 창에 띄워 본다).
struct HostStatusCardView: View {
    let status: HostStatus
    /// 마지막으로 받은 지 오래되었으면 그때.
    var staleSince: Date? = nil
    var now: Date = Date()
    let onOpen: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var nameWidth: CGFloat = 54
    private static let iso = ISO8601DateFormatter()

    var body: some View {
        HomeCard(title: String(localized: "메인 컴퓨터"), meta: staleMeta, links: [HomeLink(title: String(localized: "자세히"), action: onOpen)]) {
            let rows = HostStatusText.limitRows(status)
            HomeRowButton(vertical: 6, action: onOpen) {
                VStack(alignment: .leading, spacing: 10) {
                    let line = HostStatusText.hostLine(status)
                    if !line.isEmpty {
                        Text(line).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
                            .layoutProbe("host.line")
                    }
                    gauges
                    if !rows.isEmpty {
                        HomeDivider()
                        limits(rows)
                    }
                }
            }
            .help(String(localized: "메인 컴퓨터 자세히 보기"))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(HostStatusText.accessibilitySummary(status, now: now))
            .accessibilityHint(String(localized: "메인 컴퓨터 자세히 보기"))
            .accessibilityAddTraits(.isButton)
        }
        .layoutProbe("host.card")
    }

    private var staleMeta: String? {
        guard let staleSince else { return nil }
        let when = relativeTime(Self.iso.string(from: staleSince), now: now)
        return when.isEmpty ? nil : String(localized: "\(when) 기준")
    }

    /// CPU · 램 · SSD. 한 줄에 들어가지 않으면(큰 글자) 세 줄로.
    private var gauges: some View {
        let cpu = HostGauge(id: "cpu", title: "CPU", value: status.cpu.usagePct, level: HostLevel(pct: status.cpu.usagePct),
                            detail: HostStatusText.cpuDetail(status))
        let memory = HostGauge(id: "memory", title: String(localized: "램"), value: status.memory.usedPct, level: HostStatusText.memoryLevel(status),
                               detail: HostStatusText.memoryDetail(status), detailLevel: HostLevel(pressure: status.memory.pressure))
        let disk = HostGauge(id: "disk", title: "SSD", value: status.disk?.usedPct, level: HostLevel(pct: status.disk?.usedPct),
                             detail: HostStatusText.diskDetail(status), detailLevel: HostLevel(pct: status.disk?.usedPct))
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: isMac ? 20 : 14) { cpu; memory; disk }
            VStack(alignment: .leading, spacing: 10) { cpu; memory; disk }
        }
    }

    /// 로그인된 CLI 마다 한 줄. 넓으면 "2시간 뒤 초기화", 좁으면 "2시간 뒤", 그래도 넘치면 창이 다음 줄로.
    private func limits(_ rows: [HostLimitRow]) -> some View {
        ViewThatFits(in: .horizontal) {
            limitList(rows, long: true, wraps: false)
            limitList(rows, long: false, wraps: false)
            limitList(rows, long: false, wraps: true)
        }
    }

    private func limitList(_ rows: [HostLimitRow], long: Bool, wraps: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(rows) { row in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(providerName(row.cli))
                        .font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink)
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .frame(width: nameWidth, alignment: .leading)
                    if wraps {
                        ChipFlow(spacing: 14, lineSpacing: 4) {
                            ForEach(row.windows) { window in windowItem(window, long: long) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 16) {
                            ForEach(row.windows) { window in windowItem(window, long: long).fixedSize() }
                        }
                        Spacer(minLength: 0)
                    }
                }
                .layoutProbe("host.limit.\(row.cli)")
            }
        }
    }

    /// "5시간 23% · 2시간 뒤". 사용률은 80% 이상 주의, 95% 이상 경고 색.
    private func windowItem(_ window: UsageLimitWindow, long: Bool) -> some View {
        let level = HostLevel(pct: window.usedPct)
        return HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(UsageText.windowLabel(window) ?? window.window)
                .font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
            Text(HostStatusText.percent(window.usedPct))
                .font(CEFont.secondary.weight(.semibold)).monospacedDigit().foregroundStyle(level.tone?.color ?? CE.ink)
                .lineLimit(1).fixedSize().layoutPriority(1)
            if let reset = HostStatusText.resetText(window, long: long, now: now) {
                Text(verbatim: "· \(reset)")
                    .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2)
                    .lineLimit(1).fixedSize().layoutPriority(1)
            }
        }
        .help(HostStatusText.resetHint(window, now: now) ?? "")
    }
}

/// 계기 하나: 이름과 값, 막대, 아래 한 줄.
private struct HostGauge: View {
    let id: String
    let title: String
    let value: Double?
    let level: HostLevel
    let detail: String?
    var detailLevel: HostLevel = .normal

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(title).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2).lineLimit(1)
                Spacer(minLength: 4)
                Text(HostStatusText.percent(value))
                    .font(CEFont.rowTitle).monospacedDigit().foregroundStyle(level.tone?.color ?? CE.ink)
                    .lineLimit(1).fixedSize()
            }
            HostMeter(value: value, level: level)
            if let detail {
                Text(detail).font(CEFont.meta).monospacedDigit().foregroundStyle(detailLevel.tone?.color ?? CE.ink2)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutProbe("host.gauge.\(id)")
    }
}

/// 6pt 막대(ContextMeter 와 같은 바탕·색 규칙: 평소 조용한 글자색, 80% 이상 주의, 95% 이상 경고).
private struct HostMeter: View {
    let value: Double?
    let level: HostLevel

    var body: some View {
        let fraction = min(max((value ?? 0) / 100, 0), 1)
        CECapsule().fill(CE.wash.opacity(0.1))
            .overlay(alignment: .leading) {
                GeometryReader { geometry in
                    CECapsule().fill(level.tone?.color ?? CE.ink2)
                        .frame(width: fraction > 0 ? max(geometry.size.width * fraction, 6) : 0)
                }
            }
            .frame(height: 6)
            .accessibilityHidden(true)
    }
}

// MARK: - 자세히 보기

/// 모든 값: 컴퓨터 · CPU · 메모리 · 저장 공간 · AI 계정 · AI 사용 한도 · IAMCEO 서버. 열려 있는 동안에도 10초마다 새 값이 온다.
struct HostStatusDetailSheet: View {
    let panel: HostStatusPanel

    var body: some View {
        // 값이 사라지면(연결이 바뀜·되돌린 옛 서버) 패널이 detailOpen 을 끄므로 시트도 닫힌다.
        CESheet(String(localized: "메인 컴퓨터"), subtitle: subtitle, icon: "desktopcomputer", width: 520) {
            if let status = panel.status {
                HostStatusDetails(status: status)
            }
        }
    }

    private var subtitle: String? {
        guard let status = panel.status else { return nil }
        let when = panel.receivedAt.map { String(localized: "\(koTime($0, seconds: true)) 기준") }
        return [status.hostName, when ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// 시트의 본문(값만 받는다: 시험이 창에 띄워 본다). 설정 화면과 같은 묶음·줄 부품.
struct HostStatusDetails: View {
    let status: HostStatus
    var now: Date = Date()

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            SettingsGroup(String(localized: "컴퓨터")) {
                SettingsRow(String(localized: "이름")) { value(status.hostName.isEmpty ? "—" : status.hostName) }
                if let uptime = status.uptimeSec {
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "켜진 시간")) { value(HostStatusText.duration(uptime)) }
                }
                if let battery = status.battery {
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "배터리"), hint: HostStatusText.batteryState(battery)) {
                        value(HostStatusText.percent(battery.percent), level: battery.onAC ? .normal : HostLevel(pct: 100 - battery.percent))
                    }
                }
            }
            SettingsGroup("CPU") {
                SettingsRow(String(localized: "사용률"), hint: status.cpu.cores.map { String(localized: "코어 \($0)개") }) {
                    value(HostStatusText.precisePercent(status.cpu.usagePct), level: HostLevel(pct: status.cpu.usagePct))
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "평균 부하"), hint: String(localized: "1분 · 5분 · 15분")) {
                    value([status.cpu.load1, status.cpu.load5, status.cpu.load15].map(HostStatusText.load).joined(separator: " · "))
                }
            }
            SettingsGroup(String(localized: "메모리")) {
                SettingsRow(String(localized: "사용 중"), hint: status.memory.totalBytes.map { String(localized: "전체 \(HostStatusText.bytes($0, binary: true))") }) {
                    value(memoryUsed, level: HostLevel(pct: status.memory.usedPct))
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "메모리 압박")) {
                    value(HostStatusText.pressureName(status.memory.pressure), level: HostLevel(pressure: status.memory.pressure))
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "스왑")) { value(status.memory.swapUsedBytes.map { HostStatusText.bytes($0, binary: true) } ?? "—") }
            }
            if let disk = status.disk {
                SettingsGroup(String(localized: "저장 공간")) {
                    SettingsRow(String(localized: "사용 중"), hint: String(localized: "전체 \(HostStatusText.bytes(disk.totalBytes))")) {
                        value(HostStatusText.precisePercent(disk.usedPct), level: HostLevel(pct: disk.usedPct))
                    }
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "남은 공간")) { value(HostStatusText.bytes(disk.freeBytes), level: HostLevel(pct: disk.usedPct)) }
                }
            }
            if !status.accounts.isEmpty {
                SettingsGroup(String(localized: "AI 계정")) {
                    ForEach(Array(status.accounts.enumerated()), id: \.offset) { index, account in
                        if index > 0 { RowDivider(inset: 0) }
                        // 설정 › AI 계정과 같은 이름·요금제 글.
                        SettingsRow(CLIAccountText.name(account.cli), hint: HostStatusText.accountState(account)) {
                            if let plan = CLIAccountText.plan(account.plan) { value(String(localized: "\(plan) 요금제")) }
                        }
                    }
                }
            }
            SettingsGroup(String(localized: "AI 사용 한도"), footnote: limitsFootnote) {
                let windows = HostStatusText.allWindows(status)
                if windows.isEmpty {
                    SettingsRow(String(localized: "아직 한도 기록이 없습니다")) { EmptyView() }
                }
                ForEach(Array(windows.enumerated()), id: \.element.id) { index, window in
                    if index > 0 { RowDivider(inset: 0) }
                    SettingsRow(HostStatusText.windowTitle(window), hint: HostStatusText.resetHint(window, now: now)) {
                        value(HostStatusText.percent(window.usedPct), level: HostLevel(pct: window.usedPct))
                    }
                }
            }
            if let server = status.server {
                SettingsGroup(String(localized: "IAMCEO 서버")) {
                    SettingsRow(String(localized: "서버 버전")) { value(server.version.isEmpty ? "—" : server.version) }
                    if let started = parseISODate(server.startedAt) {
                        RowDivider(inset: 0)
                        SettingsRow(String(localized: "켜진 시간")) { value(HostStatusText.duration(now.timeIntervalSince(started))) }
                    }
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "메모리")) { value(server.rssMb.map(HostStatusText.megabytes) ?? "—") }
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "데이터베이스")) { value(server.dbMb.map(HostStatusText.megabytes) ?? "—") }
                }
            }
            Text("10초마다 새로 읽습니다.").font(SetupFont.hint).foregroundStyle(CE.ink2)
                .padding(.horizontal, isMac ? 20 : 16)
        }
        .layoutProbe("host.details")
    }

    /// "39.4 GB (57%)".
    private var memoryUsed: String {
        guard let used = status.memory.usedBytes else { return "—" }
        let text = HostStatusText.bytes(used, binary: true)
        return status.memory.usedPct.map { "\(text) (\(HostStatusText.percent($0)))" } ?? text
    }

    private var limitsFootnote: String? {
        guard let observed = HostStatusText.limitsObservedAt(status) else { return nil }
        let when = relativeTime(observed, now: now)
        return when.isEmpty ? nil : String(localized: "CLI가 보고한 마지막 값입니다(\(when) 기준).")
    }

    /// 줄 오른쪽의 값(설정의 사용량 줄과 같은 글자).
    private func value(_ text: String, level: HostLevel = .normal) -> some View {
        Text(text).font(SetupFont.value).monospacedDigit().foregroundStyle(level.tone?.color ?? CE.ink)
            .lineLimit(1).fixedSize()
    }
}
