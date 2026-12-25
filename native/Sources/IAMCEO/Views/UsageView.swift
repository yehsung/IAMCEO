import SwiftUI

// T(F6): 설정 → AI 모델 끝의 '사용량' 묶음(Mac·iPhone 같은 모양, 설정의 다른 묶음과 같은 부품).
// 0.4.0: 그래프로 바꿨다(UsageCharts.swift). 위에서 고른 기간과 단위(토큰·비용)가 아래 전부에 적용된다: 합계, 날짜별 막대, 토큰의 쓰임,
// 팀원·프로젝트·날짜의 순위. 계정 한도는 기간과 상관없는 지금 값이라 제 묶음으로 둔다. 값은 CLI 가 보고한 그대로다(UsageText).
// 옛 서버(404)면 아무것도 그리지 않는다. 그때 AI 모델 화면은 예전 그대로다.

/// 나눠 보는 기준.
enum UsageBreakdown: String, CaseIterable, Hashable, Sendable {
    case members, projects, days
    var title: String {
        switch self {
        case .members: String(localized: "팀원별")
        case .projects: String(localized: "프로젝트별")
        case .days: String(localized: "날짜별")
        }
    }
    /// 나눌 것이 있는 기준만: 프로젝트가 하나뿐이면 프로젝트별을, 하루만 보면 날짜별을 뺀다.
    static func choices(_ report: UsageReport) -> [UsageBreakdown] {
        allCases.filter { ($0 != .projects || report.projects.count > 1) && ($0 != .days || report.days > 1) }
    }
}

/// 한 CLI 의 한도 창들(한 묶음으로 보인다). Gemini 의 따로 세는 모델들(Antigravity 의 Claude·GPT, Argon)은 제 이름으로 한 줄(models),
/// 모르는 묶음은 이름이 길 수 있어 하나가 한 줄이다(bucket 이 그 묶음의 이름).
struct UsageLimitGroup: Identifiable, Sendable, Equatable {
    let provider: String
    let limits: [UsageLimitWindow]
    var models: String? = nil
    var bucket: String? = nil
    var id: String { (models ?? bucket).map { "\(provider).\($0)" } ?? provider }
}

/// 나눠 본 한 줄(팀원·프로젝트·날짜 가운데 하나).
struct UsageLine: Identifiable, Sendable, Equatable {
    let id: String
    let title: String
    let hint: String?
    let amounts: UsageAmounts
    /// AI 별 몫(막대를 날짜별 그래프와 같은 색으로 나눠 칠한다). 모르면 비어 있다.
    var shares: [UsageProviderAmounts] = []
}

extension UsageText {
    /// 고른 기준의 줄들. 팀원·프로젝트는 고른 단위로 큰 것부터(값이 없는 것은 뒤에 서버 순서로), 날짜는 새 날부터.
    /// `pmProjects`: 비서가 있어 총괄이 PM 인 프로젝트.
    static func lines(_ report: UsageReport, by breakdown: UsageBreakdown, metric: UsageMetric, pmProjects: Set<String> = [], now: Date = Date()) -> [UsageLine] {
        func ranked(_ lines: [UsageLine]) -> [UsageLine] {
            lines.enumerated().sorted { a, b in
                let left = metric.number(a.element.amounts) ?? -1, right = metric.number(b.element.amounts) ?? -1
                return left == right ? a.offset < b.offset : left > right
            }.map(\.element)
        }
        switch breakdown {
        case .members:
            // 프로젝트가 하나뿐이면 줄마다 같은 이름을 되풀이하지 않는다.
            let names = report.projects.count > 1 ? Dictionary(report.projects.map { ($0.projectId, $0.name) }, uniquingKeysWith: { first, _ in first }) : [:]
            return ranked(report.members.map {
                UsageLine(id: $0.memberId, title: $0.name, hint: memberHint($0, projectName: names[$0.projectId], pm: pmProjects.contains($0.projectId)), amounts: $0.amounts, shares: $0.byProvider ?? [])
            })
        case .projects:
            return ranked(report.projects.map { UsageLine(id: $0.projectId, title: $0.name, hint: projectHint($0), amounts: $0.amounts, shares: projectShares($0.projectId, report)) })
        case .days:
            return report.daily.reversed().map { UsageLine(id: $0.day, title: dayLabel($0.day, now: now), hint: nil, amounts: $0.amounts, shares: $0.providers) }
        }
    }

    /// 프로젝트의 AI 별 몫은 그 팀원들의 합이다. 나누지 못하는 팀원이 하나라도 있으면(옛 서버) 비운다.
    static func projectShares(_ projectId: String, _ report: UsageReport) -> [UsageProviderAmounts] {
        var sums: [String: UsageAmounts] = [:]
        for member in report.members where member.projectId == projectId {
            guard let shares = member.byProvider else { return [] }
            for one in shares { sums[one.provider] = sums[one.provider].map { $0 + one.amounts } ?? one.amounts }
        }
        return RankSettingsCLI.allCases.compactMap { cli in sums[cli.rawValue].map { UsageProviderAmounts(provider: cli.rawValue, amounts: $0) } }
    }

    /// CLI 별 한도 묶음(아는 창이 하나라도 있는 것만). Claude 먼저, 그다음 Codex, Gemini.
    /// Gemini 의 5시간·주간도 다른 AI 처럼 한 줄이고, 따로 세는 모델들과 모르는 묶음은 그 뒤에 제 줄로 둔다. 서버가 보내지 않으면 없다.
    static func limitGroups(_ limits: [UsageLimitWindow]) -> [UsageLimitGroup] {
        let known = limits.filter { windowLabel($0) != nil }
        return RankSettingsCLI.allCases.flatMap { cli -> [UsageLimitGroup] in
            let mine = known.filter { $0.provider == cli.rawValue }
            guard !mine.isEmpty else { return [] }
            switch cli {
            case .claude, .codex: return [UsageLimitGroup(provider: cli.rawValue, limits: mine)]
            case .gemini:
                let timed = mine.filter { $0.minutes != nil }.sorted { ($0.minutes ?? 0) < ($1.minutes ?? 0) }
                let own = timed.filter { $0.separateModels == nil }
                var groups: [UsageLimitGroup] = own.isEmpty ? [] : [UsageLimitGroup(provider: cli.rawValue, limits: own)]
                for name in Set(timed.compactMap(\.separateModels)).sorted() {
                    groups.append(UsageLimitGroup(provider: cli.rawValue, limits: timed.filter { $0.separateModels == name }, models: name))
                }
                for window in mine where window.minutes == nil {
                    groups.append(UsageLimitGroup(provider: cli.rawValue, limits: [window], bucket: window.window))
                }
                return groups
            }
        }
    }
}

struct UsageGroup: View {
    @Environment(AppStore.self) private var store
    @State private var panel = UsagePanel()

    var body: some View {
        content
            .task(id: reloadKey) { await panel.attach(store.api) }
            // 지난 기록을 다시 세는 동안에는 끝난 값이 저절로 보이게 가끔 다시 읽는다.
            .task(id: panel.report?.tokensPending == true) {
                while panel.report?.tokensPending == true {
                    do { try await Task.sleep(for: .seconds(20)) } catch { return }
                    await panel.load(store.api)
                }
            }
    }

    /// 연결이 바뀌거나 기간을 바꾸면 다시 읽는다.
    private var reloadKey: String {
        "\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none")|\(panel.days)"
    }

    @ViewBuilder private var content: some View {
        if !panel.unsupported, store.api != nil {
            @Bindable var panel = panel
            VStack(alignment: .leading, spacing: 22) {
                // 읽기 실패는 묶음 아래 한 줄(위험 색)로, 평소에는 숫자가 무엇인지 적는다.
                let problem = panel.error
                SettingsGroup(String(localized: "사용량"), footnote: problem ?? panel.report.map { UsageText.footnote(retentionDays: $0.retentionDays, gemini: UsageText.reportsGemini($0)) },
                              footnoteTone: problem == nil ? CE.ink2 : CE.danger, accessory: {
                    SettingsRefreshButton(label: String(localized: "사용량 다시 읽기"), busy: panel.loading) { Task { await panel.load(store.api) } }
                        .disabled(store.connectionStatus != .connected)
                }) {
                    UsageBoard(report: panel.report, loading: panel.loading, days: $panel.days,
                               pmProjects: Set(store.projects.filter { $0.secretaryMode == true }.map(\.id)))
                }
                if let limits = panel.report?.limits { UsageLimitsGroup(limits: limits) }
            }
        }
    }
}

/// 묶음의 안쪽. 받은 보고만으로 그린다(서버도 저장소도 모른다).
struct UsageBoard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let report: UsageReport?
    var loading = false
    @Binding var days: Int
    var pmProjects: Set<String> = []
    @State private var metric: UsageMetric
    @State private var breakdown: UsageBreakdown
    @State private var expanded = false
    /// 펼치기 전에 보이는 줄 수.
    static let collapsedRows = 8

    init(report: UsageReport?, loading: Bool = false, days: Binding<Int>, pmProjects: Set<String> = [], metric: UsageMetric = .tokens, breakdown: UsageBreakdown = .members) {
        self.report = report; self.loading = loading; _days = days; self.pmProjects = pmProjects
        _metric = State(initialValue: metric); _breakdown = State(initialValue: breakdown)
    }

    var body: some View {
        let choices = report.map(UsageMetric.choices) ?? []
        controls(choices).padding(.vertical, 12)
        RowDivider(inset: 0)
        if let report {
            Group {
                if report.members.isEmpty {
                    SettingsRow(String(localized: "이 기간에 모은 사용량이 없습니다"), hint: String(localized: "팀원이 일하면 AI가 쓴 토큰과 비용이 여기에 쌓입니다.")) { EmptyView() }
                    if report.tokensPending { pending.padding(.bottom, 14) }
                } else {
                    filled(report, choices.contains(metric) ? metric : choices.first ?? .tokens)
                }
            }
            // 다른 기간을 읽는 동안 앞의 값을 흐리게 둔다. 빈 칸으로 깜빡이지 않는다.
            .opacity(report.days == days ? 1 : 0.5)
        } else {
            SettingsRow(String(localized: "합계"), hint: loading ? String(localized: "불러오는 중") : String(localized: "연결한 뒤 볼 수 있습니다")) {
                if loading { ProgressView().controlSize(.small) }
            }
        }
    }

    /// 기간과 단위. 좁거나 글자가 크면 두 줄로.
    private func controls(_ choices: [UsageMetric]) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { period; Spacer(minLength: 0); unit(choices) }
            VStack(alignment: .leading, spacing: 10) { period; unit(choices) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var period: some View {
        CESegmentPill(selection: $days, items: UsageText.periods, stretch: false).accessibilityLabel(String(localized: "기간"))
    }

    @ViewBuilder private func unit(_ choices: [UsageMetric]) -> some View {
        if choices.count > 1 {
            CESegmentPill(selection: $metric, items: UsageMetric.items, stretch: false).accessibilityLabel(String(localized: "보는 단위"))
        }
    }

    @ViewBuilder private func filled(_ report: UsageReport, _ metric: UsageMetric) -> some View {
        let chart = UsageChart(report, metric: metric)
        VStack(alignment: .leading, spacing: 8) {
            headline(report, metric)
            if report.tokensPending { pending }
            else if let note = UsageText.tokensNote(report), metric == .tokens || !report.tokensReliable { hint(note) }
        }
        .padding(.vertical, 14)
        if report.days > 1, !chart.isEmpty {
            RowDivider(inset: 0)
            VStack(alignment: .leading, spacing: 8) {
                UsageDailyChart(chart: chart)
                unpriced(report, metric)
            }
            .padding(.vertical, 14)
        } else if chart.totals.count > 1 {
            RowDivider(inset: 0)
            VStack(alignment: .leading, spacing: 8) {
                UsageProviderShare(chart: chart)
                unpriced(report, metric)
            }
            .padding(.vertical, 14)
        }
        if metric == .tokens, let split = report.totals.split, split.total > 0 {
            RowDivider(inset: 0)
            UsageTokenBreakdown(tokens: split).padding(.vertical, 14)
        }
        RowDivider(inset: 0)
        ranking(report, metric)
    }

    /// 이 기간의 합계 한 줄.
    private func headline(_ report: UsageReport, _ metric: UsageMetric) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(metric == .tokens ? String(localized: "토큰 \(UsageText.value(report.totals, .tokens))") : UsageText.value(report.totals, .cost))
                .font(isMac ? .ceSystem(size: 28, weight: .semibold) : .title.weight(.semibold)).foregroundStyle(CE.ink)
                .lineLimit(1).minimumScaleFactor(0.6)
                .contentTransition(reduceMotion ? .identity : .numericText())
                .animation(reduceMotion ? nil : CEMotion.change, value: report.totals)
            Text(summary(report, metric)).font(SetupFont.hint).monospacedDigit().foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    /// "12월 19일 (금) – 오늘 · 비용 $812.40"
    private func summary(_ report: UsageReport, _ metric: UsageMetric) -> String {
        var parts = [UsageText.totalHint(report)]
        // 토큰을 일부 날만 셌으면 비용이 어느 기간의 것인지 적고, 비용 곁에 모자란 토큰을 나란히 두지 않는다.
        if metric == .tokens, let cost = report.totals.costUsd {
            parts.append(report.tokensFrom == nil ? String(localized: "비용 \(UsageText.cost(cost))") : String(localized: "기간 전체의 비용 \(UsageText.cost(cost))"))
        }
        if metric == .cost, report.tokensReliable, report.tokensFrom == nil, let tokens = report.totals.tokens { parts.append(UsageText.tokens(tokens)) }
        return parts.joined(separator: " · ")
    }

    private var pending: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            ProgressView().controlSize(.small)
            hint(String(localized: "지난 기록의 토큰을 다시 세고 있습니다. 끝나면 숫자가 늘어납니다."))
        }
        .accessibilityElement(children: .combine)
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(SetupFont.hint).foregroundStyle(CE.ink2).lineSpacing(SetupFont.hintLeading).fixedSize(horizontal: false, vertical: true)
    }

    /// 비용으로 볼 때 그래프에서 빠지는 Codex.
    @ViewBuilder private func unpriced(_ report: UsageReport, _ metric: UsageMetric) -> some View {
        if metric == .cost, report.members.contains(where: { $0.providers.contains("codex") }) {
            hint(String(localized: "Codex는 비용을 알려 주지 않아 여기에 없습니다."))
        }
    }

    @ViewBuilder private func ranking(_ report: UsageReport, _ metric: UsageMetric) -> some View {
        let choices = UsageBreakdown.choices(report)
        let by = choices.contains(breakdown) ? breakdown : .members
        let lines = UsageText.lines(report, by: by, metric: metric, pmProjects: pmProjects)
        let largest = lines.compactMap { metric.number($0.amounts) }.max() ?? 0
        if choices.count > 1 {
            CESegmentPill(selection: Binding(get: { by }, set: { breakdown = $0; expanded = false }), items: choices.map { ($0, $0.title) }, stretch: !isMac)
                .accessibilityLabel(String(localized: "나눠 보기"))
                .padding(.top, 14).padding(.bottom, 3)
        } else {
            Text(by.title).font(SetupFont.row).foregroundStyle(CE.ink).padding(.top, 14).accessibilityAddTraits(.isHeader)
        }
        ForEach(Array(lines.prefix(expanded ? lines.count : Self.collapsedRows))) { line in
            UsageRankRow(line: line, metric: metric, largest: largest, showsOther: report.tokensReliable)
        }
        if lines.count > Self.collapsedRows {
            RowDivider(inset: 0)
            Button { expanded.toggle() } label: {
                Text(expanded ? String(localized: "접기") : String(localized: "모두 보기 (\(lines.count))"))
                    .font(CEFont.meta).foregroundStyle(CE.accent)
                    .frame(maxWidth: .infinity, minHeight: isMac ? 44 : 48, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// 계정 한도. 기간과 상관없는 지금 값이다.
struct UsageLimitsGroup: View {
    let limits: [UsageLimitWindow]
    var now: Date? = nil
    var body: some View {
        // 초기화까지 남은 시간은 읽지 않아도 흐른다.
        let _ = MinuteClock.shared.minute
        let groups = UsageText.limitGroups(limits)
        if !groups.isEmpty {
            SettingsGroup(String(localized: "AI 사용 한도"), footnote: String(localized: "위에서 고른 기간과 상관없는 지금 값입니다. 같은 계정으로 다른 곳에서 쓴 양도 들어 있습니다.")) {
                ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                    if index > 0 { RowDivider(inset: 0) }
                    UsageLimitGauges(group: group, now: now ?? Date())
                }
            }
        }
    }
}
