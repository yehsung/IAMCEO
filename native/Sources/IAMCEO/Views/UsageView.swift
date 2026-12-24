import SwiftUI

// T(F6): 설정 → AI 모델 끝의 '사용량' 묶음(Mac·iPhone 같은 모양, 설정의 다른 묶음과 같은 부품).
// 기간(오늘·7일·30일), 합계, 계정 한도, 그리고 팀원별·프로젝트별·날짜별 줄. 값은 CLI 가 보고한 그대로다(UsageText).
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
    static var items: [(value: UsageBreakdown, title: String)] { allCases.map { ($0, $0.title) } }
}

/// 한 CLI 의 한도 창들(한 줄로 보인다). Gemini 의 따로 세는 모델들(Antigravity 의 Claude·GPT, Argon)은 제 이름으로 한 줄(models),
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
}

extension UsageText {
    /// 고른 기준의 줄들. 팀원·프로젝트는 서버 순서(큰 것부터), 날짜는 새 날부터. `pmProjects`: 비서가 있어 총괄이 PM 인 프로젝트.
    static func lines(_ report: UsageReport, by breakdown: UsageBreakdown, pmProjects: Set<String> = [], now: Date = Date()) -> [UsageLine] {
        switch breakdown {
        case .members:
            let names = Dictionary(report.projects.map { ($0.projectId, $0.name) }, uniquingKeysWith: { first, _ in first })
            return report.members.map { UsageLine(id: $0.memberId, title: $0.name, hint: memberHint($0, projectName: names[$0.projectId], pm: pmProjects.contains($0.projectId)), amounts: $0.amounts) }
        case .projects:
            return report.projects.map { UsageLine(id: $0.projectId, title: $0.name, hint: projectHint($0), amounts: $0.amounts) }
        case .days:
            return report.daily.reversed().map { UsageLine(id: $0.day, title: dayLabel($0.day, now: now), hint: nil, amounts: $0.amounts) }
        }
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

    static func limitsTitle(_ group: UsageLimitGroup) -> String {
        group.models.map { String(localized: "\($0) 사용 한도") } ?? limitsTitle(group.provider)
    }

    /// 한도 줄의 오른쪽 값. 모르는 묶음 하나가 한 줄이면(Gemini) 사용률만이다. 이름은 줄 아래 글에 있다.
    static func limitsValue(_ group: UsageLimitGroup, now: Date = Date()) -> String {
        guard group.bucket != nil, let only = group.limits.first else { return limitsValue(group.limits, now: now) }
        return used(only, now: now)
    }

    /// 한도 줄 아래 글. 모르는 묶음 하나가 한 줄이면(Gemini) 그 묶음의 이름이 꼭 들어간다.
    static func limitsHint(_ group: UsageLimitGroup, now: Date = Date()) -> String {
        let base = limitsHint(group.limits, now: now)
        guard group.bucket != nil, let only = group.limits.first, let label = windowLabel(only) else { return base }
        // 초기화 시각이 앞으로 남아 있으면 위 글이 이미 '<이름> 한도 <시각> 초기화'로 이름을 적는다. 그렇지 않을 때만 이름을 앞에 둔다.
        if let resets = parseISODate(only.resetsAt), resets > now { return base }
        return base.isEmpty ? label : "\(label) · \(base)"
    }
}

struct UsageGroup: View {
    @Environment(AppStore.self) private var store
    @State private var panel = UsagePanel()
    @State private var breakdown: UsageBreakdown = .members
    @State private var expanded = false
    /// 펼치기 전에 보이는 줄 수.
    static let collapsedRows = 8

    var body: some View {
        content
            .task(id: reloadKey) { await panel.attach(store.api) }
            .onChange(of: breakdown) { _, _ in expanded = false }
    }

    /// 연결이 바뀌거나 기간을 바꾸면 다시 읽는다.
    private var reloadKey: String {
        "\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none")|\(panel.days)"
    }

    private var period: Binding<Int> { Binding(get: { panel.days }, set: { panel.days = $0 }) }

    @ViewBuilder private var content: some View {
        if !panel.unsupported, store.api != nil {
            // 읽기 실패는 묶음 아래 한 줄(위험 색)로, 평소에는 숫자가 무엇인지 적는다.
            let problem = panel.error
            SettingsGroup(String(localized: "사용량"), footnote: problem ?? panel.report.map { UsageText.footnote(retentionDays: $0.retentionDays, gemini: UsageText.reportsGemini($0)) },
                          footnoteTone: problem == nil ? CE.ink2 : CE.danger, accessory: {
                SettingsRefreshButton(label: String(localized: "사용량 다시 읽기"), busy: panel.loading) { Task { await panel.load(store.api) } }
                    .disabled(store.connectionStatus != .connected)
            }) {
                SettingsRow(String(localized: "기간")) {
                    CESegmentPill(selection: period, items: UsageText.periods, stretch: false)
                        .accessibilityLabel(String(localized: "기간"))
                }
                RowDivider(inset: 0)
                if let report = panel.report {
                    rows(report)
                } else {
                    SettingsRow(String(localized: "합계"), hint: panel.loading ? String(localized: "불러오는 중") : String(localized: "연결한 뒤 볼 수 있습니다")) {
                        if panel.loading { ProgressView().controlSize(.small) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func rows(_ report: UsageReport) -> some View {
        SettingsRow(String(localized: "합계"), hint: UsageText.totalHint(report)) { UsageValue(amounts: report.totals) }
        ForEach(UsageText.limitGroups(report.limits)) { group in
            RowDivider(inset: 0)
            // iPhone 은 제목 아래에 둔다: "5시간 초기화됨 · 주간 초기화됨"은 제목 옆에 들어가지 않는다.
            SettingsRow(UsageText.limitsTitle(group), hint: UsageText.limitsHint(group), stacksOnPhone: true) {
                let value = UsageText.limitsValue(group)
                Group {
                    if isMac {
                        Text(value).lineLimit(1).fixedSize()
                    } else {
                        // 큰 글자에서 한 줄을 넘으면 창마다 한 줄.
                        ViewThatFits(in: .horizontal) {
                            Text(value).lineLimit(1)
                            Text(value.replacingOccurrences(of: " · ", with: "\n")).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .font(SetupFont.value).monospacedDigit()
                // 80% 를 넘은 창이 있으면 주의 색. 값은 CLI 가 보고한 사용률 그대로다.
                .foregroundStyle(group.limits.contains { ($0.used(at: Date()) ?? 0) >= 80 } ? CE.attention : CE.ink)
            }
        }
        RowDivider(inset: 0)
        if report.members.isEmpty {
            SettingsRow(String(localized: "이 기간에 모은 사용량이 없습니다"), hint: String(localized: "팀원이 일하면 Claude Code와 Codex가 보고한 수치가 여기에 쌓입니다.")) { EmptyView() }
        } else {
            SettingsRow(String(localized: "나눠 보기"), stacksOnPhone: true) {
                CESegmentPill(selection: $breakdown, items: UsageBreakdown.items, stretch: !isMac)
                    .accessibilityLabel(String(localized: "나눠 보기"))
            }
            let lines = UsageText.lines(report, by: breakdown, pmProjects: Set(store.projects.filter { $0.secretaryMode == true }.map(\.id)))
            ForEach(Array(lines.prefix(expanded ? lines.count : Self.collapsedRows))) { line in
                RowDivider(inset: 0)
                SettingsRow(line.title, hint: line.hint) { UsageValue(amounts: line.amounts) }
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
}

/// 줄 오른쪽의 값: 큰 글자(비용, 없으면 토큰)와 그 아래 작은 글자(토큰 또는 입력·출력).
private struct UsageValue: View {
    let amounts: UsageAmounts
    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(UsageText.primary(amounts)).font(SetupFont.value).monospacedDigit().foregroundStyle(CE.ink)
            if let secondary = UsageText.secondary(amounts) {
                Text(secondary).font(SetupFont.hint).monospacedDigit().foregroundStyle(CE.ink2)
            }
        }
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}
