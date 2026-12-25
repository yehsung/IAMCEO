import Charts
import SwiftUI

// 0.4.0: '사용량'의 그래프. 셈(UsageChart)과 그리기를 나눠 시험이 셈만 따로 부른다.
// 색은 지금 테마의 것만 쓴다. AI 는 늘 같은 색(순위나 기간이 바뀌어도 그대로), 토큰 종류와 순위는 잉크의 진하기다.
// 주의·위험 색은 한도에만 쓴다. 색만으로 가르지 않게 모든 그래프 곁에 이름과 값이 있다.

enum UsagePalette {
    /// 쌓는 차례(Claude · Codex · Gemini)로 이웃한 색이 색각 이상에서도 갈리는지 모든 테마에서 쟀다.
    static func provider(_ provider: String?) -> Color {
        switch provider {
        // 기본 테마의 live 는 Codex 의 회색과 밝기가 비슷해 더 진한 보라를 쓴다.
        case "claude": CE.isStandard ? CE.violet : CE.live
        case "codex": CE.idle
        case "gemini": CE.success
        default: CE.ink2
        }
    }
    static func token(_ part: UsageTokenPart) -> Color {
        switch part {
        case .cacheRead: CE.ink.opacity(0.34)
        case .cacheWrite: CE.ink.opacity(0.54)
        case .input: CE.ink.opacity(0.76)
        case .output: CE.ink
        }
    }
}

/// 토큰의 네 갈래. 많은 것부터 보통의 차례.
enum UsageTokenPart: String, CaseIterable, Identifiable, Sendable {
    case cacheRead, cacheWrite, input, output
    var id: String { rawValue }
    var title: String {
        switch self {
        case .cacheRead: String(localized: "캐시 읽기")
        case .cacheWrite: String(localized: "캐시 쓰기")
        case .input: String(localized: "새 입력")
        case .output: String(localized: "출력")
        }
    }
    var hint: String {
        switch self {
        case .cacheRead: String(localized: "일을 이어 가려고 앞의 대화를 다시 읽은 양입니다. 값이 쌉니다.")
        case .cacheWrite: String(localized: "다음에 싸게 다시 읽으려고 저장한 양")
        case .input: String(localized: "저장된 것 없이 새로 읽은 양")
        case .output: String(localized: "AI가 생각하고 쓴 글과 코드")
        }
    }
    func count(_ tokens: UsageTokens) -> Int {
        switch self {
        case .cacheRead: tokens.cacheRead
        case .cacheWrite: tokens.cacheWrite
        case .input: tokens.input
        case .output: tokens.output
        }
    }
}

/// 날짜별 그래프에 그릴 값.
struct UsageChart: Equatable, Sendable {
    /// 한 AI 의 몫. provider 가 nil 이면 AI 별로 나누지 못한 합계(옛 서버).
    struct Part: Equatable, Sendable, Identifiable {
        let provider: String?
        let value: Double
        var id: String { provider ?? "" }
        var name: String { provider.map(providerName) ?? String(localized: "합계") }
    }
    struct Day: Equatable, Sendable, Identifiable {
        let day: String
        let parts: [Part]
        var id: String { day }
        var total: Double { parts.reduce(0) { $0 + $1.value } }
    }
    /// 막대의 한 토막(아래에서 위로).
    struct Segment: Equatable, Sendable, Identifiable {
        let day: String
        let provider: String?
        let start: Double
        let end: Double
        let top: Bool
        var id: String { "\(day).\(provider ?? "")" }
    }

    let metric: UsageMetric
    let days: [Day]
    /// 기간 전체의 AI 별 합.
    let totals: [Part]
    /// 세로 눈금(0 부터). 마지막 값이 그래프의 꼭대기다.
    let marks: [Double]
    /// 앞에서부터 이만큼의 날은 토큰을 세지 않았다(쓰지 않은 날과 다르다). 비용으로 볼 때는 0.
    let uncounted: Int

    init(_ report: UsageReport, metric: UsageMetric) {
        self.metric = metric
        let rows = Dictionary(report.daily.map { ($0.day, $0) }, uniquingKeysWith: { first, _ in first })
        let range = UsageText.days(from: report.from, to: report.to)
        let days = (range.isEmpty ? report.daily.map(\.day) : range).map { day in
            Day(day: day, parts: rows[day].map { Self.parts($0, metric) } ?? [])
        }
        var sums: [String: Double] = [:], ids: [String?] = []
        for part in days.flatMap(\.parts) {
            if sums[part.id] == nil { ids.append(part.provider) }
            sums[part.id, default: 0] += part.value
        }
        self.days = days
        totals = ids.sorted { Self.order($0) < Self.order($1) }.map { Part(provider: $0, value: sums[$0 ?? ""] ?? 0) }
        marks = Self.marks(max: days.map(\.total).max() ?? 0)
        uncounted = metric == .tokens ? report.tokensFrom.map { from in days.prefix { $0.day < from && $0.parts.isEmpty }.count } ?? 0 : 0
    }

    func isUncounted(_ day: Day) -> Bool { days.prefix(uncounted).contains { $0.day == day.day } }

    /// 쓴 날만으로 나눈 하루의 값: 앞부분이 빈 새 사용자에게 0 에 가까운 평균을 보이지 않는다. 쉰 날이 있으면 그렇게 나눴다고 적는다.
    var averageText: String {
        let used = days.map(\.total).filter { $0 > 0 }
        let value = UsageText.value(used.isEmpty ? 0 : used.reduce(0, +) / Double(used.count), metric)
        return used.count == days.count ? String(localized: "하루 평균 \(value)") : String(localized: "사용한 날 평균 \(value)")
    }

    var isEmpty: Bool { totals.isEmpty }

    /// 그 단위의 값이 있는 AI 만, 늘 같은 차례로.
    private static func parts(_ row: UsageDayRow, _ metric: UsageMetric) -> [Part] {
        let parts = row.providers.compactMap { one in metric.number(one.amounts).flatMap { $0 > 0 ? Part(provider: one.provider, value: $0) : nil } }
        if !parts.isEmpty { return parts.sorted { order($0.provider) < order($1.provider) } }
        return metric.number(row.amounts).flatMap { $0 > 0 ? [Part(provider: nil, value: $0)] : nil } ?? []
    }

    private static func order(_ provider: String?) -> String {
        guard let provider else { return "9" }
        return "\(RankSettingsCLI.allCases.firstIndex { $0.rawValue == provider } ?? 8)\(provider)"
    }

    /// 0 을 포함해 서너 개의 떨어지는 수(1·2·5 × 10ⁿ).
    static func marks(max: Double) -> [Double] {
        guard max > 0, max.isFinite else { return [0] }
        let raw = max / 3, power = pow(10, floor(log10(raw)))
        let step = ([1, 2, 5].first { raw <= $0 * power } ?? 10) * power
        return (0...Int((max / step).rounded(.up))).map { Double($0) * step }
    }

    /// 토막 사이에 틈(그래프 높이의 `gap` 배)을 둔다. 틈보다 얇은 토막은 줄이지 않는다: 적은 몫도 보여야 한다.
    func segments(gap: Double) -> [Segment] {
        let space = (marks.last ?? 0) * gap
        return days.flatMap { day -> [Segment] in
            var base = 0.0
            return day.parts.enumerated().map { index, part in
                let start = index > 0 && part.value > space * 2 ? base + space : base
                base += part.value
                return Segment(day: day.day, provider: part.provider, start: start, end: base, top: index == day.parts.count - 1)
            }
        }
    }

    /// 가로축에 적을 날. 일주일은 모두, 그보다 길면 오늘부터 한 주씩 거슬러. `sparse`(아주 큰 글자)면 처음과 끝만.
    func labelledDays(sparse: Bool = false) -> [String] {
        let keys = days.map(\.day)
        guard keys.count > 1, let first = keys.first, let last = keys.last else { return keys }
        if sparse { return [first, last] }
        return keys.count <= 8 ? keys : stride(from: keys.count - 1, through: 0, by: -7).reversed().map { keys[$0] }
    }

    /// 화면 낭독: "12월 24일 (목), 토큰 34.5억, Claude 30.1억, Codex 4.4억".
    func spoken(_ day: Day, now: Date = Date()) -> String {
        guard !day.parts.isEmpty else { return isUncounted(day) ? String(localized: "토큰 기록 없음") : String(localized: "기록 없음") }
        var words = ["\(metric.title) \(UsageText.value(day.total, metric))"]
        if day.parts.count > 1 || day.parts.first?.provider != nil { words += day.parts.map { "\($0.name) \(UsageText.value($0.value, metric))" } }
        return words.joined(separator: ", ")
    }
}

/// 비율 띠의 폭 셈. 작은 몫도 최소 폭은 갖고, 그만큼을 큰 몫에서 던다.
enum UsageBandMath {
    static func widths(_ values: [Double], width: CGFloat, gap: CGFloat = 2, least: CGFloat = 3) -> [CGFloat] {
        let whole = values.reduce(0, +)
        let count = values.filter { $0 > 0 }.count
        let room = width - gap * CGFloat(max(0, count - 1))
        guard whole > 0, room > least * CGFloat(count) else { return values.map { _ in 0 } }
        let small = values.filter { $0 > 0 && room * $0 / whole < least }
        let rest = whole - small.reduce(0, +), left = room - least * CGFloat(small.count)
        return values.map { $0 <= 0 ? 0 : room * $0 / whole < least ? least : left * $0 / rest }
    }
}

// MARK: - 그리기

/// 색 표시와 이름, 값. 그래프의 범례이면서 값을 읽는 자리다.
struct UsageLegendItem: View {
    let color: Color
    let name: String
    let value: String
    /// 이름 아래에 값(폭이 좁은 iPhone).
    var stacked = false
    var body: some View {
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        layout {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2.5).fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
                Text(name).foregroundStyle(CE.ink2)
            }
            Text(value).fontWeight(.semibold).monospacedDigit().foregroundStyle(CE.ink)
        }
        .font(SetupFont.hint).lineLimit(1).fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// 날을 고를 때 값의 길이가 바뀌어도 줄 수가 바뀌지 않는다(그 아래 그래프가 움직이지 않게): iPhone 은 같은 폭의 칸, 큰 글자는 늘 한 줄에 하나.
private struct UsageLegend: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let parts: [UsageChart.Part]
    let metric: UsageMetric
    /// 하루만 볼 때는 몫도 함께 적는다.
    var shares = false
    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 4) { items(stacked: false) }
        } else if isMac {
            HStack(spacing: 14) { items(stacked: false) }
        } else {
            HStack(alignment: .top, spacing: 8) { items(stacked: true) }
        }
    }
    private func items(stacked: Bool) -> some View {
        let whole = parts.reduce(0) { $0 + $1.value }
        return ForEach(parts) { part in
            let value = UsageText.value(part.value, metric)
            UsageLegendItem(color: UsagePalette.provider(part.provider), name: part.name, value: shares ? "\(value) · \(UsageText.share(part.value, of: whole))" : value, stacked: stacked)
                .frame(maxWidth: stacked ? .infinity : nil, alignment: .leading)
        }
    }
}

/// 한 전체를 나눈 가는 띠. 이름과 값은 곁의 글이 맡는다.
struct UsageBand: View {
    let parts: [(color: Color, value: Double)]
    var body: some View {
        GeometryReader { geometry in
            let widths = UsageBandMath.widths(parts.map(\.value), width: geometry.size.width)
            HStack(spacing: 2) {
                ForEach(parts.indices, id: \.self) { index in
                    if widths[index] > 0 { Rectangle().fill(parts[index].color).frame(width: widths[index]) }
                }
            }
            .clipShape(CECapsule())
        }
        .frame(height: 10)
        .accessibilityHidden(true)
    }
}

/// 날짜별 막대. 막대를 누르거나(iPhone) 마우스를 올리면(Mac) 위의 글이 그날의 값으로 바뀐다: 덮는 풍선이 없어 다른 막대를 가리지 않는다.
struct UsageDailyChart: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    let chart: UsageChart
    @State private var selected: String?

    init(chart: UsageChart, selected: String? = nil) { self.chart = chart; _selected = State(initialValue: selected) }

    private static let height: CGFloat = 150
    private var shown: UsageChart.Day? { chart.days.first { $0.day == selected } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            readout
            plot
        }
        .onChange(of: chart.days.map(\.day)) { _, _ in selected = nil }
    }

    /// 고른 날이 없으면 기간 전체. 고른 날에 쓰지 않은 AI 도 0 으로 남겨 줄이 흔들리지 않는다.
    private var readout: some View {
        let day = shown
        let parts = day.map { day in chart.totals.map { part in UsageChart.Part(provider: part.provider, value: day.parts.first { $0.id == part.id }?.value ?? 0) } } ?? chart.totals
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(day.map { UsageText.dayLabel($0.day) } ?? String(localized: "날짜별")).font(SetupFont.row).foregroundStyle(CE.ink)
                Spacer(minLength: 8)
                Text(day.map { chart.isUncounted($0) ? String(localized: "토큰 기록 없음") : UsageText.value($0.total, chart.metric) } ?? chart.averageText)
                    .font(day == nil ? SetupFont.hint : SetupFont.value.weight(.semibold)).monospacedDigit().foregroundStyle(day == nil ? CE.ink2 : CE.ink)
            }
            .lineLimit(1)
            if chart.totals.contains(where: { $0.provider != nil }) { UsageLegend(parts: parts, metric: chart.metric) }
        }
        .accessibilityElement(children: .combine)
    }

    private var plot: some View {
        let week = chart.days.count <= 8
        let labelled = Set(chart.labelledDays(sparse: typeSize.isAccessibilitySize))
        return Chart(chart.segments(gap: 1.5 / Self.height)) { segment in
            BarMark(x: .value(String(localized: "날짜"), segment.day), yStart: .value(chart.metric.title, segment.start), yEnd: .value(chart.metric.title, segment.end),
                    width: week ? .fixed(22) : .ratio(0.68))
                .foregroundStyle(UsagePalette.provider(segment.provider))
                .cornerRadius(segment.top ? 3 : 0)
                .opacity(selected == nil || selected == segment.day ? 1 : 0.4)
        }
        .chartXScale(domain: chart.days.map(\.day))
        .chartYScale(domain: 0...(chart.marks.last.flatMap { $0 > 0 ? $0 : nil } ?? 1))
        .chartLegend(.hidden)
        .chartXAxis {
            // 글자 축에서는 Charts 가 `values` 로 고른 날을 무시하고 자리대로 적는다: 모든 날을 주고 적을 날에만 글을 둔다.
            AxisMarks(values: chart.days.map(\.day)) { mark in
                if let day = mark.as(String.self), labelled.contains(day) {
                    // 한 달이면 막대가 가늘어 가운데 맞춘 마지막 이름이 그래프 밖으로 나간다: 끝을 맞춘다.
                    AxisValueLabel(anchor: !week && day == chart.days.last?.day ? .topTrailing : nil, collisionResolution: .disabled) {
                        Text(UsageText.axisDay(day)).font(CEFont.caption).monospacedDigit().foregroundStyle(day == selected ? CE.ink : CE.ink3).fixedSize()
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: chart.marks) { mark in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 1)).foregroundStyle(CE.line)
                AxisValueLabel {
                    if let value = mark.as(Double.self), value > 0 { Text(axisValue(value)).font(CEFont.caption).monospacedDigit().foregroundStyle(CE.ink3) }
                }
            }
        }
        .chartBackground { proxy in
            // 토큰을 세지 않은 앞부분: 쓰지 않은 날의 빈칸과 구별되게 바탕을 깔고 까닭을 적는다.
            GeometryReader { geometry in
                if chart.uncounted > 0, let frame = proxy.plotFrame {
                    let plot = geometry[frame], width = plot.width * CGFloat(chart.uncounted) / CGFloat(chart.days.count)
                    ZStack {
                        Rectangle().fill(CE.ink.opacity(0.06))
                        if width >= 96 { Text("토큰 기록 없음").font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1).minimumScaleFactor(0.7).padding(.horizontal, 6) }
                    }
                    .frame(width: width, height: plot.height)
                    .offset(x: plot.minX, y: plot.minY)
                }
            }
        }
        .chartOverlay { proxy in
            GeometryReader { geometry in
                Rectangle().fill(.clear).contentShape(Rectangle())
                    #if os(macOS)
                    .onContinuousHover { phase in
                        switch phase {
                        case .active(let point): select(day(at: point, proxy, geometry))
                        case .ended: select(nil)
                        }
                    }
                    #else
                    .onTapGesture { point in
                        let day = day(at: point, proxy, geometry)
                        select(day == selected ? nil : day)
                    }
                    #endif
            }
        }
        .frame(height: Self.height)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .animation(reduceMotion ? nil : CEMotion.change, value: chart.metric)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "날짜별 사용량"))
        .accessibilityChildren {
            ForEach(chart.days) { day in
                Rectangle().accessibilityLabel(UsageText.dayLabel(day.day)).accessibilityValue(chart.spoken(day))
            }
        }
    }

    /// 눈금은 "$500"처럼 짧게(센트까지 적지 않는다).
    private func axisValue(_ value: Double) -> String {
        guard chart.metric == .cost else { return UsageText.value(value, .tokens) }
        return "$" + value.formatted(.number.precision(.fractionLength(0...2)))
    }

    /// 막대가 아니라 그날의 칸 전체가 누를 자리다.
    private func day(at point: CGPoint, _ proxy: ChartProxy, _ geometry: GeometryProxy) -> String? {
        guard let frame = proxy.plotFrame else { return nil }
        return proxy.value(atX: point.x - geometry[frame].minX, as: String.self)
    }

    private func select(_ day: String?) {
        guard day != selected else { return }
        withAnimation(reduceMotion ? nil : CEMotion.fade) { selected = day }
    }
}

/// 하루만 볼 때: 막대 하나 대신 그날을 AI 별로 나눈 띠.
struct UsageProviderShare: View {
    let chart: UsageChart
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "AI별")).font(SetupFont.row).foregroundStyle(CE.ink)
            UsageBand(parts: chart.totals.map { (UsagePalette.provider($0.provider), $0.value) })
            UsageLegend(parts: chart.totals, metric: chart.metric, shares: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 토큰을 무엇에 썼나. 캐시 읽기가 거의 전부라 나머지가 보이지 않을 때는 나머지만 넓힌 띠를 하나 더 둔다.
struct UsageTokenBreakdown: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let tokens: UsageTokens

    /// 이만큼을 넘으면 나머지를 따로 넓혀 보인다.
    static func zooms(_ tokens: UsageTokens) -> Bool { tokens.total > tokens.cacheRead && Double(tokens.cacheRead) >= Double(tokens.total) * 0.8 }

    var body: some View {
        let rest = UsageTokenPart.allCases.filter { $0 != .cacheRead }
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "무엇에 썼나")).font(SetupFont.row).foregroundStyle(CE.ink)
            band(UsageTokenPart.allCases)
            row(.cacheRead)
            if Self.zooms(tokens) {
                VStack(alignment: .leading, spacing: 6) {
                    let left = tokens.total - tokens.cacheRead
                    Text(String(localized: "캐시 읽기를 뺀 나머지만 넓혀 보기 · \(UsageText.tokenCount(left)) (전체의 \(UsageText.share(Double(left), of: Double(tokens.total))))"))
                        .font(SetupFont.hint).monospacedDigit().foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                    band(rest)
                }
                .padding(.top, 4)
            }
            ForEach(rest) { row($0) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func band(_ parts: [UsageTokenPart]) -> some View {
        UsageBand(parts: parts.map { (UsagePalette.token($0), Double($0.count(tokens))) })
    }

    private func row(_ part: UsageTokenPart) -> some View {
        let count = part.count(tokens), share = UsageText.share(Double(count), of: Double(tokens.total))
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        return layout {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                RoundedRectangle(cornerRadius: 2.5).fill(UsagePalette.token(part)).frame(width: 9, height: 9).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(part.title).font(SetupFont.value).foregroundStyle(CE.ink)
                    Text(part.hint).font(SetupFont.hint).foregroundStyle(CE.ink2).lineSpacing(SetupFont.hintLeading).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(UsageText.tokenCount(count)).font(SetupFont.value.weight(.semibold)).foregroundStyle(CE.ink)
                // 넓힌 띠가 있으면 무엇의 몫인지 적는다: 띠의 길이는 나머지 안의 몫이고 이 값은 전체의 몫이다.
                Text(Self.zooms(tokens) ? String(localized: "전체의 \(share)") : share).font(SetupFont.hint).foregroundStyle(CE.ink2).frame(minWidth: Self.zooms(tokens) ? 78 : 44, alignment: .trailing)
            }
            .monospacedDigit().lineLimit(1).fixedSize()
            .padding(.leading, typeSize.isAccessibilitySize ? 17 : 0)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 순위의 한 줄: 이름과 값, 그 아래 설명과 다른 단위의 값, 가장 큰 것을 가득 채운 가로 막대.
struct UsageRankRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let line: UsageLine
    let metric: UsageMetric
    /// 가장 큰 값.
    let largest: Double
    let showsOther: Bool

    var body: some View {
        let number = metric.number(line.amounts)
        let value = Text(UsageText.value(line.amounts, metric)).font(SetupFont.value.weight(.semibold)).foregroundStyle(number == nil ? CE.ink3 : CE.ink)
        let other = showsOther && metric.other.number(line.amounts) != nil ? Text(UsageText.value(line.amounts, metric.other)).font(SetupFont.hint).foregroundStyle(CE.ink2) : nil
        VStack(alignment: .leading, spacing: 6) {
            let title = Text(line.title).font(SetupFont.row).foregroundStyle(CE.ink)
            if let hint = line.hint {
                pair(title, value)
                pair(Text(hint).font(SetupFont.hint).foregroundStyle(CE.ink2), other)
            } else {
                // 설명이 없는 날짜 줄은 두 값을 한 줄에 둔다.
                pair(title, other.map { Text("\($0)   \(value)") } ?? value)
            }
            GeometryReader { geometry in
                let fraction = largest > 0 ? (number ?? 0) / largest : 0, whole = fraction > 0 ? max(4, geometry.size.width * fraction) : 0
                // 날짜별 그래프와 같은 색으로, AI 를 여럿 쓴 줄은 나눠 칠한다. 몫을 모르면(옛 서버) 한 색이다.
                let shares = line.shares.compactMap { one in metric.number(one.amounts).flatMap { $0 > 0 ? (provider: one.provider, value: $0) : nil } }
                if shares.isEmpty {
                    CECapsule().fill(UsagePalette.provider(nil)).frame(width: whole)
                } else {
                    let widths = UsageBandMath.widths(shares.map(\.value), width: whole, gap: 1.5, least: 1.5)
                    HStack(spacing: 1.5) {
                        ForEach(shares.indices, id: \.self) { index in
                            if widths[index] > 0 { Rectangle().fill(UsagePalette.provider(shares[index].provider)).frame(width: widths[index]) }
                        }
                    }
                    .frame(width: whole, alignment: .leading)
                    .clipShape(CECapsule())
                }
            }
            .frame(height: 6)
            .accessibilityHidden(true)
        }
        .padding(.vertical, 11)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.title)
        .accessibilityValue(spoken)
    }

    private func pair(_ left: Text, _ right: Text?) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return layout {
            left.lineLimit(typeSize.isAccessibilitySize ? 3 : 1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
            if let right { right.monospacedDigit().lineLimit(1).fixedSize() }
        }
    }

    private var spoken: String {
        let values = [metric, metric.other].compactMap { one in one.number(line.amounts).map { "\(one.title) \(UsageText.value($0, one))" } }
        return (values + [line.hint ?? ""]).filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// 한 AI 의 한도: 창마다 막대 하나와 초기화 시각. 이름과 말은 현황의 'AI 사용 한도'와 같다.
struct UsageLimitGauges: View {
    let group: UsageLimitGroup
    var now = Date()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(group.models ?? providerName(group.provider)).font(SetupFont.row).foregroundStyle(CE.ink)
            if isMac && group.limits.count > 1 {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 24, alignment: .top), GridItem(.flexible(), alignment: .top)], alignment: .leading, spacing: 12) { gauges }
            } else {
                gauges
            }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var gauges: some View {
        ForEach(group.limits) { window in
            let used = window.used(at: now), level = HostLevel(pct: used)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(UsageText.shortLabel(window) ?? window.window).font(SetupFont.value).foregroundStyle(CE.ink2)
                    Spacer(minLength: 8)
                    if let tone = level.tone { Image(systemName: "exclamationmark.circle").font(SetupFont.hint).foregroundStyle(tone.color).accessibilityHidden(true) }
                    Text(UsageText.used(window, now: now)).font(SetupFont.value.weight(.semibold)).monospacedDigit().foregroundStyle(level.tone?.color ?? CE.ink).fixedSize()
                }
                HostMeter(value: used, level: level)
                if let hint = HostStatusText.limitHint(window, now: now) {
                    Text(hint).font(SetupFont.hint).monospacedDigit().foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
