import SwiftUI

// 0.3.0 '메인 컴퓨터' 상태 카드(홈 맨 위)와 자세히 보기 시트. 명세: .pumasi/secretary/SPEC-host-status-0.3.0.md
// 홈 카드와 같은 부품(HomeCard·HomeRowButton·HomeDivider·Plate)과 간격, 앱에 있는 상태 색(주의 · 오류)만 쓴다. 새 색·테마 토큰은 없다.
// Mac 은 카드(첫 줄 · 계기 셋 · 한도 줄), iPhone 은 한 줄 요약(누르면 같은 자세히 보기). 서버가 주지 않으면(샘플·옛 서버) 아무것도 그리지 않는다:
// 그때 홈은 0.2.14 와 같다. 주는 서버면 값이 오기 전에도 같은 높이의 빈 자리('—')를 먼저 그려, 값이 와도 아래 카드가 움직이지 않는다.
// 빈 자리는 열 것이 없어 단추·'자세히'·꺾쇠를 끄고, 값이 오지 않으면 그 까닭(연결 끊김 · 확인하지 못함)을 머리의 조용한 글에 적는다.

/// 홈이 쥔 HostStatusPanel 의 값으로 카드를 그린다. 지원은 AppStore 의 기능 조회 값(hostStatusSupported)을 읽는다.
struct HostStatusCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceWide) private var wide
    let panel: HostStatusPanel

    var body: some View {
        // 읽기가 멈춘 동안에도(연결 끊김) 1분마다 다시 그려 '…기준'을 붙인다.
        let _ = MinuteClock.shared.minute
        if panel.showsCard(supported: store.hostStatusSupported, isDemo: store.isDemo) {
            let status = panel.status
            let offline = HostStatusText.offline(store.connectionStatus, showsOffline: store.showsOffline,
                                                 connectionIssue: store.connectionIssue != nil)
            let note = HostStatusText.note(hasValue: status != nil, staleSince: panel.staleSince(), failed: panel.failed, offline: offline)
            if wide {
                // 값이 오기 전의 자리는 이 서버에서 지난번에 그린 한도 줄 수만큼 빈 줄을 둔다(높이가 같게).
                HostStatusCardView(status: status, placeholderCLIs: status == nil ? (store.rememberedHostStatus() ?? []) : [],
                                   note: note) { panel.openDetail() }
            } else {
                HostStatusSummaryView(status: status, note: note) { panel.openDetail() }
            }
        }
    }
}

/// 읽기(10초마다 GET /api/host)와 자세히 보기 시트. 서버가 주고(AppStore.hostStatusSupported), 부르는 화면이 보이고(Mac 은 홈 탭이나 '현황' 칸이 앞,
/// iPhone 은 설정 시트에 가리지 않음), 앱이 맨 앞(scenePhase .active: Mac 도 같다)이고, 서버에 연결된 동안만 읽는다.
/// 조건이 바뀌면 .task 가 다시 시작하거나 멈춘다(앞으로 오면 곧바로 한 번 읽는다).
struct HostStatusPolling: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.ceTabVisible) private var tabVisible
    @Bindable var panel: HostStatusPanel

    func body(content: Content) -> some View {
        content
            .task(id: key) { await panel.run(store.api, active: active) }
            // 다음 연결(앱을 다시 켠 때 포함)의 빈 자리가 같은 높이로 그려지게, 받은 값의 한도 줄을 기기에 남긴다(같으면 쓰지 않는다).
            .onChange(of: panel.receivedAt) { _, _ in
                if let status = panel.status { store.rememberHostStatus(limitCLIs: HostStatusText.limitRows(status).map(\.cli)) }
            }
            // /api/host 가 없는 서버(알린 뒤 되돌린 옛 서버)면 기기 기억도 지운다. 남기면 기능 조회가 답하지 않는 연결마다
            // 기억으로 자리를 그렸다가 404 를 받고 거두어, 홈 맨 위가 매번 생겼다 사라진다.
            .onChange(of: panel.refused, initial: true) { _, refused in
                if refused, store.rememberedHostStatus() != nil { store.forgetHostStatus() }
            }
            // 0.3.4: 한도 위젯을 눌러 들어왔다. 첫 값이 오면 연다.
            .onChange(of: router.hostDetailRequested && panel.status != nil, initial: true) { _, opens in
                guard opens else { return }
                router.hostDetailRequested = false; panel.openDetail()
            }
            .sheet(isPresented: $panel.detailOpen) { HostStatusDetailSheet(panel: panel) }
    }

    private var active: Bool {
        Self.reads(demo: store.isDemo, supported: store.hostStatusSupported, tabVisible: tabVisible, phase: scenePhase,
                   connected: store.connectionStatus == .connected, settingsCover: !isMac && router.showSettings,
                   hasValue: panel.status != nil)
    }

    /// 읽는 조건(시험이 부른다). 앱이 맨 앞이 아니면(Mac 에서 다른 앱이 앞에 있어 inactive 인 때도) 읽지 않는다.
    /// iPhone 은 설정 시트가 홈을 덮는 동안 읽지 않는다(Mac 의 설정은 따로 뜬 창이라 홈이 그대로 보인다: 부르는 쪽이 false 를 준다).
    /// 다만 아직 값이 하나도 없으면(hasValue false) 맨 앞이 아니어도(inactive) 한 번은 읽는다: 로그인 때 뒤에서 켜진 Mac 처럼
    /// 창만 보이는 동안 '—' 자리가 까닭 없이 남지 않게. 첫 값이 오면 hasValue 가 참이 되어 다시 맨 앞일 때만 읽는다.
    static func reads(demo: Bool, supported: Bool?, tabVisible: Bool, phase: ScenePhase, connected: Bool, settingsCover: Bool, hasValue: Bool = true) -> Bool {
        let front = phase == .active || (!hasValue && phase == .inactive)
        return !demo && supported == true && tabVisible && front && connected && !settingsCover
    }

    private var key: String {
        "\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none")|\(active)"
    }
}

// MARK: - 카드

/// 카드 자체(값만 받는다: 시험이 창에 띄워 본다). `status` 가 nil 이면 값이 오기 전의 자리: 같은 줄들을 빈 값('—')으로 그리고,
/// 열 것이 없으니 단추와 '자세히'를 끈다(머리 높이는 '자세히'가 없어도 32 그대로).
struct HostStatusCardView: View {
    let status: HostStatus?
    /// 값이 오기 전 자리에 그릴 한도 줄의 CLI(이 서버에서 지난번에 그린 것).
    var placeholderCLIs: [String] = []
    /// 머리의 조용한 글(HostStatusText.note): 묵은 값의 '…기준', 값이 오기 전이면 값이 오지 않는 까닭.
    var note: String? = nil
    var now: Date = Date()
    let onOpen: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var nameWidth: CGFloat = 54
    @State private var exact = LimitReset.sample

    /// 머리의 '자세히'. 값이 오기 전의 자리에는 열 것이 없어 두지 않는다.
    var headerLinks: [HomeLink] {
        status == nil ? [] : [HomeLink(title: String(localized: "자세히"), action: onOpen)]
    }

    var body: some View {
        HomeCard(title: String(localized: "메인 컴퓨터"), meta: note, links: headerLinks) {
            let rows = status.map { HostStatusText.limitRows($0, now: now) } ?? placeholderCLIs.map { HostLimitRow(cli: $0, windows: []) }
            VStack(alignment: .leading, spacing: 0) {
                HomeRowButton(vertical: 6, action: onOpen) {
                    VStack(alignment: .leading, spacing: 10) {
                        // 첫 줄·계기 아래 줄은 값이 없어도 그린다('—'): 값이 와도, 칸 하나를 잠깐 읽지 못해도 높이가 같다.
                        let line = status.map(HostStatusText.hostLine) ?? ""
                        Text(verbatim: line.isEmpty ? "—" : line).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
                            .layoutProbe("host.line")
                        gauges
                    }
                    .background(HostOpenProbe())
                }
                // 값이 오기 전의 자리는 눌러도 열 것이 없다: 단추를 끄고, 마우스를 올려도 밝아지지 않게 한다.
                .disabled(status == nil)
                .allowsHitTesting(status != nil)
                .help(String(localized: "메인 컴퓨터 자세히 보기"))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(status.map { HostStatusText.accessibilitySummary($0, now: now) } ?? String(localized: "메인 컴퓨터"))
                .accessibilityHint(status == nil ? "" : String(localized: "메인 컴퓨터 자세히 보기"))
                .accessibilityAddTraits(status == nil ? [] : .isButton)
                // 빈 자리는 Button 이 원래 가진 단추 성격도 뺀다(VoiceOver 가 쓸 수 없는 단추로 읽지 않게).
                .accessibilityRemoveTraits(status == nil ? .isButton : [])
                if !rows.isEmpty {
                    // 한도는 누르면 그 자리에서 초기화 시각을 보인다. 읽을 글은 위의 단추가 모두 가진다.
                    VStack(alignment: .leading, spacing: 10) {
                        HomeDivider()
                        limits(rows)
                    }
                    .padding(.top, 4).padding(.bottom, 6)
                    .accessibilityHidden(true)
                }
            }
        }
        .layoutProbe("host.card")
        .layoutProbe(status == nil ? "host.placeholder" : "host.value")
    }

    private var gauges: some View { HostGauges(status: status) }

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
                    if row.windows.isEmpty {
                        // 값이 오기 전의 자리.
                        Text(verbatim: "—").font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                        Spacer(minLength: 0)
                    } else if wraps {
                        ChipFlow(spacing: 14, lineSpacing: 4) {
                            ForEach(row.windows) { window in windowItem(window, long: long, last: window.id == row.windows.last?.id) }
                            age(row)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 16) {
                            ForEach(row.windows) { window in windowItem(window, long: long, last: window.id == row.windows.last?.id).fixedSize() }
                            age(row)
                        }
                        Spacer(minLength: 0)
                    }
                }
                .layoutProbe("host.limit.\(row.cli)")
            }
        }
    }

    @ViewBuilder private func age(_ row: HostLimitRow) -> some View {
        if let age = HostStatusText.limitAge(row.windows, now: now) {
            Text(verbatim: age).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
                // 마지막 창의 정확한 시각이 이 자리까지 온다.
                .opacity(row.windows.last.map { exact.contains($0.id) } == true ? 0 : 1)
        }
    }

    /// "5시간 23% · 2시간 뒤", "주간 초기화됨". 사용률은 80% 이상 주의, 95% 이상 경고 색. 누르면 남은 시간이 정확한 시각으로 바뀐다.
    /// 자리는 늘 남은 시간이 정하고 정확한 시각은 그 위에 겹친다: 옆의 창과 줄 수가 그대로다. 좁으면 사용률을 잠시 접는다.
    private func windowItem(_ window: UsageLimitWindow, long: Bool, last: Bool) -> some View {
        LimitResetButton(window: window, exact: $exact, now: now) { shown in
            windowText(window, reset: HostStatusText.resetText(window, long: long, now: now)).opacity(shown ? 0 : 1)
                .overlay(alignment: .leading) {
                    if shown {
                        let moments = HostStatusText.resetMoments(window, now: now)
                        ViewThatFits(in: .horizontal) {
                            ForEach(long ? moments : [moments.last ?? ""], id: \.self) { windowText(window, reset: $0).fixedSize() }
                            windowText(window, reset: moments.last, used: false).fixedSize()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, last ? -70 : -12)
                    }
                }
        }
        .help(HostStatusText.limitHint(window, now: now) ?? "")
    }

    private func windowText(_ window: UsageLimitWindow, reset: String?, used: Bool = true) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(UsageText.windowLabel(window) ?? window.window)
                .font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
            if used {
                Text(UsageText.used(window, now: now))
                    .font(CEFont.secondary.weight(.semibold)).monospacedDigit().foregroundStyle(HostLevel(pct: window.used(at: now)).tone?.color ?? CE.ink)
                    .lineLimit(1).fixedSize().layoutPriority(1)
            }
            if let reset {
                Text(verbatim: "· \(reset)")
                    .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2)
                    .lineLimit(1).fixedSize().layoutPriority(1)
            }
        }
    }
}

enum LimitReset {
    /// 화면 견본: `--limit-times <provider.window,…>` 는 그 창을 누른 모습으로 시작한다.
    static var sample: Set<String> {
        #if DEBUG
        LaunchOptions.demo ? Set(LaunchOptions.value(after: "--limit-times")?.split(separator: ",").map(String.init) ?? []) : []
        #else
        []
        #endif
    }
}

/// 한도 창 하나를 누르는 자리. 누르면 그 창의 '2시간 뒤 초기화'가 정확한 시각으로 바뀌고, 다시 누르면 돌아온다. 시각을 모르면 누를 것이 없다.
struct LimitResetButton<Label: View>: View {
    let window: UsageLimitWindow
    /// 정확한 시각을 보이는 창들.
    @Binding var exact: Set<String>
    var now = Date()
    /// 받는 값: 지금 정확한 시각을 보이는가.
    @ViewBuilder let label: (Bool) -> Label

    var body: some View {
        if HostStatusText.untilReset(window, now: now) != nil {
            Button { withAnimation(CEMotion.reduced) { if exact.remove(window.id) == nil { exact.insert(window.id) } } } label: {
                label(exact.contains(window.id))
                    .padding(.vertical, Self.reach).contentShape(Rectangle()).padding(.vertical, -Self.reach)
            }
            .buttonStyle(LimitPressStyle())
            .accessibilityHint(String(localized: "남은 시간과 초기화 시각을 바꿔 보여 줍니다"))
        } else {
            label(false)
        }
    }
    /// 위아래로 넓힌 누르는 자리. 창 사이의 간격(9)을 넘지 않는다.
    private static var reach: CGFloat { isMac ? 2 : 4.5 }
}
private struct LimitPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

/// 초기화 줄의 글. 남은 시간이 늘 자리를 정하고 정확한 시각은 그 위에 겹치므로, 눌러도 높이와 배치가 그대로다.
/// 정확한 시각은 들어가는 가장 긴 것을 고른다("12월 28일(월) 낮 12:00 초기화" → "28일(월) 낮 12:00").
struct LimitResetText: View {
    let window: UsageLimitWindow
    let long: Bool
    let exact: Bool
    var alignment: Alignment = .leading
    /// 옆 칸과의 사이로 넘어가도 되는 만큼.
    var spill: CGFloat = 0
    var now = Date()

    var body: some View {
        let left = HostStatusText.resetText(window, long: long, now: now), moments = exact ? HostStatusText.resetMoments(window, now: now) : []
        // 모르거나 이미 초기화된 창도 줄의 자리는 남긴다.
        Text(verbatim: left ?? " ").lineLimit(1).minimumScaleFactor(alignment == .leading ? 1 : 0.7)
            .fixedSize(horizontal: alignment == .leading, vertical: false).opacity(moments.isEmpty ? 1 : 0)
            .frame(maxWidth: .infinity, alignment: alignment)
            .overlay(alignment: alignment) {
                if let last = moments.last {
                    ViewThatFits(in: .horizontal) {
                        ForEach(moments.dropLast(), id: \.self) { Text(verbatim: $0).lineLimit(1).fixedSize() }
                        Text(verbatim: last).lineLimit(1).minimumScaleFactor(0.7)
                    }
                    .frame(maxWidth: .infinity, alignment: alignment)
                    .padding(alignment == .leading ? .trailing : .leading, -spill)
                    .transition(.opacity)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(HostStatusText.resetSpoken(window, now: now) ?? "")
            .accessibilityHidden(left == nil)
    }
}

/// CPU · 램 · SSD. 한 줄에 들어가지 않으면(큰 글자) 세 줄로.
struct HostGauges: View {
    let status: HostStatus?
    /// 늘 세 줄('현황' 칸의 한 단).
    var stacked = false
    var body: some View {
        let cpu = HostGauge(id: "cpu", title: "CPU", value: status?.cpu.usagePct, level: HostLevel(pct: status?.cpu.usagePct),
                            detail: status.flatMap(HostStatusText.cpuDetail))
        let memory = HostGauge(id: "memory", title: String(localized: "램"), value: status?.memory.usedPct,
                               level: status.map(HostStatusText.memoryLevel) ?? .normal,
                               detail: status.flatMap(HostStatusText.memoryDetail), detailLevel: HostLevel(pressure: status?.memory.pressure))
        let disk = HostGauge(id: "disk", title: "SSD", value: status?.disk?.usedPct, level: HostLevel(pct: status?.disk?.usedPct),
                             detail: status.flatMap(HostStatusText.diskDetail), detailLevel: HostLevel(pct: status?.disk?.usedPct))
        return Group {
            if stacked {
                VStack(alignment: .leading, spacing: 14) { cpu; memory; disk }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: isMac ? 20 : 14) { cpu; memory; disk }
                    VStack(alignment: .leading, spacing: 10) { cpu; memory; disk }
                }
            }
        }
    }
}

/// 계기 하나: 이름과 값, 막대, 아래 한 줄(값이 없으면 '—': 줄이 빠져 높이가 바뀌지 않게).
struct HostGauge: View {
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
            Text(verbatim: detail ?? "—").font(CEFont.meta).monospacedDigit().foregroundStyle(detail == nil ? CE.ink2 : detailLevel.tone?.color ?? CE.ink2)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutProbe("host.gauge.\(id)")
    }
}

// MARK: - iPhone 한 줄 요약

/// iPhone 홈: 카드 전체(약 200pt) 대신 한 줄 요약 'Mac 이름 · CPU n% · 램 n% · SSD n%' 와 한도 하나(80% 를 넘은 것, 없으면 가장 많이 쓴 것).
/// 누르면 같은 자세히 보기. 80%·95% 색 규칙은 카드와 같다. 한 줄에 다 들어가지 않으면 한도(와 머리 글)가 둘째 줄로 내려가고 이름·한도 이름이
/// 먼저 줄어든다. 그래도 넘치면(큰 글자·영어·날짜가 붙은 '…기준'·모델 이름이 붙은 긴 창 이름) 통계 세 칸이 감기고 한도와 머리 글이 각자 한 줄이다:
/// 어느 배치든 글이 꺾쇠와 카드 밖으로 넘치지 않는다(넘칠 글은 말줄임).
/// 한 줄이든 두 줄이든 보통 글자 크기에서는 44pt 줄 하나라, 값이 오기 전의 자리(한 줄)와 높이가 같다.
struct HostStatusSummaryView: View {
    /// nil: 값이 오기 전의 자리('—'). 열 것이 없어 단추를 끄고 꺾쇠를 감춘다(자리는 그대로).
    let status: HostStatus?
    /// 끝의 조용한 글(HostStatusText.note): 묵은 값의 '…기준', 값이 오기 전이면 값이 오지 않는 까닭.
    var note: String? = nil
    var now: Date = Date()
    let onOpen: () -> Void

    /// 두 줄 배치를 고를 때 이름·한도 이름은 이만큼만 있으면 들어간다고 잰다(실제로는 남는 자리만큼 보이고, 모자라면 말줄임).
    @ScaledMetric(relativeTo: .footnote) private var nameFloor: CGFloat = 56
    @ScaledMetric(relativeTo: .footnote) private var limitFloor: CGFloat = 88

    var body: some View {
        Plate(padding: 0) {
            HomeRowButton(vertical: 5, action: onOpen) {
                HStack(alignment: .center, spacing: 8) {
                    ViewThatFits(in: .horizontal) {
                        oneLine
                        twoLines
                        stacked
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(HostOpenProbe())
                    Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.ink2)
                        // 값이 오기 전의 자리는 열 것이 없다: 꺾쇠를 감춘다(자리는 두어 값이 와도 글이 움직이지 않게).
                        .opacity(status == nil ? 0 : 1)
                        .accessibilityHidden(true)
                        .layoutProbe("host.summary.chevron")
                }
            }
            // 값이 오기 전의 자리는 눌러도 열 것이 없다: 단추를 끈다(눌러도 밝아지지 않는다).
            .disabled(status == nil)
            .allowsHitTesting(status != nil)
            .help(String(localized: "메인 컴퓨터 자세히 보기"))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityLabel)
            .accessibilityHint(status == nil ? "" : String(localized: "메인 컴퓨터 자세히 보기"))
            .accessibilityAddTraits(status == nil ? [] : .isButton)
            // 빈 자리는 Button 이 원래 가진 단추 성격도 뺀다(VoiceOver 가 쓸 수 없는 단추로 읽지 않게).
            .accessibilityRemoveTraits(status == nil ? .isButton : [])
            .padding(.horizontal, 14).padding(.vertical, 4)
            .layoutProbe("host.summary")
        }
        .layoutProbe("host.card")
        .layoutProbe(status == nil ? "host.placeholder" : "host.value")
    }

    /// 한 줄: 이름을 줄이지 않고 다 들어갈 때(다 들어갈 때만 고르므로 줄이지 않는다).
    private var oneLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            name.fixedSize()
            stats.fixedSize()
            if let limit { separator; limitText(limit).fixedSize() }
            if let note { separator; noteText(note).fixedSize() }
        }
        .layoutProbe("host.summary.text")
    }

    /// 두 줄: 이름과 한도 이름이 먼저 줄어들고(말줄임), 한도와 머리 글은 둘째 줄. 넘치지 않게 크기를 묶지 않는다.
    private var twoLines: some View {
        VStack(alignment: .leading, spacing: 1) {
            headLine
            if limit != nil || note != nil {
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    if let limit { limitText(limit, floor: limitFloor).layoutPriority(-1) }
                    if let note {
                        if limit != nil { separator }
                        noteText(note)
                    }
                }
            }
        }
        .layoutProbe("host.summary.text")
    }

    /// 큰 글자·긴 글(마지막 배치): 첫 줄이 넘치면 이름 아래로 통계 세 칸이 감기고, 한도와 머리 글은 각자 한 줄(넘치면 말줄임).
    private var stacked: some View {
        VStack(alignment: .leading, spacing: 1) {
            ViewThatFits(in: .horizontal) {
                headLine
                VStack(alignment: .leading, spacing: 1) {
                    // 빈 자리에서는 이름 '—' 한 칸만 따로 한 줄을 차지하지 않게 뺀다(큰 글자).
                    if status != nil { name }
                    ChipFlow(spacing: 10, lineSpacing: 1) { cpu; memory; disk }
                }
            }
            if let limit { limitText(limit) }
            if let note { noteText(note) }
        }
        .layoutProbe("host.summary.text")
    }

    /// 'Mac 이름 · CPU n% · 램 n% · SSD n%'. 이름이 먼저 줄어든다.
    private var headLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            name.idealWidth(nameFloor).layoutPriority(-1)
            stats
        }
    }

    private var limit: UsageLimitWindow? { status.flatMap { HostStatusText.summaryLimit($0, now: now) } }

    private var name: some View {
        let host = status?.hostName ?? ""
        return Text(verbatim: host.isEmpty ? "—" : host)
            .font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
    }

    private var separator: some View {
        Text(verbatim: " · ").font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize()
    }

    /// " · CPU 15% · 램 62% · SSD 97%"(값은 단계 색).
    private var stats: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            separator; cpu
            separator; memory
            separator; disk
        }
    }

    private var cpu: some View { metric("CPU", status?.cpu.usagePct, HostLevel(pct: status?.cpu.usagePct)) }
    private var memory: some View { metric(String(localized: "램"), status?.memory.usedPct, status.map(HostStatusText.memoryLevel) ?? .normal) }
    private var disk: some View { metric("SSD", status?.disk?.usedPct, HostLevel(pct: status?.disk?.usedPct)) }

    private func metric(_ title: String, _ value: Double?, _ level: HostLevel) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: title).font(CEFont.secondary).foregroundStyle(CE.ink2)
            Text(HostStatusText.percent(value)).font(CEFont.secondary.weight(.semibold)).monospacedDigit()
                .foregroundStyle(level.tone?.color ?? CE.ink)
                .layoutPriority(1)
        }
        .lineLimit(1)
    }

    /// 한도 이름. 창 이름이 이미 제공자 이름으로 시작하면(모르는 Gemini 묶음 'Gemini 3.5 Pro' 등) 제공자 이름을 다시 붙이지 않는다.
    static func limitName(_ window: UsageLimitWindow, provider: String) -> String {
        let label = UsageText.windowLabel(window) ?? window.window
        return label.lowercased().hasPrefix(provider.lowercased()) ? label : "\(provider) \(label)"
    }

    /// "Codex 주간 96%"(사용률만 단계 색). 한도 이름이 길면(모델별 주간 한도) 이름이 줄어든다. `floor` 를 주면 배치를 고를 때 그만큼만 잰다.
    private func limitText(_ window: UsageLimitWindow, floor: CGFloat? = nil) -> some View {
        let level = HostLevel(pct: window.usedPct)
        return HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: Self.limitName(window, provider: providerName(window.provider)))
                .font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                .idealWidth(floor)
            Text(HostStatusText.percent(window.usedPct)).font(CEFont.secondary.weight(.semibold)).monospacedDigit()
                .foregroundStyle(level.tone?.color ?? CE.ink)
                .lineLimit(1).fixedSize().layoutPriority(1)
        }
        .layoutProbe("host.summary.limit")
    }

    private func noteText(_ text: String) -> some View {
        Text(verbatim: text).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1)
            .layoutProbe("host.summary.note")
    }

    private var accessibilityLabel: String {
        let summary = status.map { HostStatusText.accessibilitySummary($0, now: now) } ?? String(localized: "메인 컴퓨터")
        return note.map { "\(summary), \($0)" } ?? summary
    }
}

/// 시험용 표시: 이 자리의 단추가 켜져 있는지(isEnabled)를 'host.open.on' · 'host.open.off' 로 알린다(시험이 layoutProbes 를 켤 때만).
private struct HostOpenProbe: View {
    @Environment(\.isEnabled) private var enabled
    var body: some View { Color.clear.layoutProbe(enabled ? "host.open.on" : "host.open.off") }
}

private extension View {
    /// 배치를 고를 때(ViewThatFits 가 잴 때) 이 너비만 있으면 들어간다고 알린다. 그릴 때 자리가 넉넉하면 다 보이고, 모자라면 말줄임.
    @ViewBuilder func idealWidth(_ width: CGFloat?) -> some View {
        if let width { frame(idealWidth: width, alignment: .leading) } else { self }
    }
}

/// 6pt 막대(평소 조용한 글자색, 80% 이상 주의, 95% 이상 경고).
struct HostMeter: View {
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
                VStack(alignment: .leading, spacing: 22) {
                    LeftoversRow()
                    HostStatusDetails(status: status)
                }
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
                    SettingsRow(HostStatusText.windowTitle(window), hint: HostStatusText.limitHint(window, now: now)) {
                        value(UsageText.used(window, now: now), level: HostLevel(pct: window.used(at: now)))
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
