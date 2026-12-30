#if os(iOS)
import AppIntents
import SwiftUI
import WidgetKit

// 0.3.4: 위젯과 실시간 표시의 그림. 앱의 테마(CE)를 쓰지 않는다: 확장에는 없고, 홈 화면에서는 늘 같은 어두운 바탕이다.
// 크기를 박지 않는다(기기마다 다르다). 글이 늘거나 자리가 좁으면 줄 수를 줄인다(ViewThatFits).

/// 색. 홈(fullColor)만 색을 쓰고, 색조·유리(accented)와 잠금화면(vibrant)에서는 시스템이 물들이므로 밝기로만 가른다.
struct GlanceInk {
    let ink: Color, ink2: Color, ink3: Color, track: Color, fill: Color, alert: Color, danger: Color, waiting: Color, blocked: Color, working: Color
    static let background = Color(red: 0x14 / 255, green: 0x15 / 255, blue: 0x19 / 255)
    static let backgroundTop = Color(red: 0x1D / 255, green: 0x1E / 255, blue: 0x24 / 255)

    init(_ mode: WidgetRenderingMode) {
        func rgb(_ hex: UInt32) -> Color { Color(red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255) }
        if mode == .fullColor {
            ink = rgb(0xF2F3F6); ink2 = rgb(0xB4B7C0); ink3 = rgb(0x8E919C); track = .white.opacity(0.13); fill = rgb(0xB9A9FF)
            alert = rgb(0xFFB454); danger = rgb(0xFF7583); waiting = rgb(0xFFC47D); blocked = rgb(0xFF8F9C); working = rgb(0x7FB2FF)
        } else if mode == .vibrant {
            // 잠금화면: 투명도가 아니라 불투명한 회색 단계로(HIG).
            ink = .white; ink2 = Color(white: 0.78); ink3 = Color(white: 0.62); track = Color(white: 0.32); fill = .white
            alert = .white; danger = .white; waiting = .white; blocked = .white; working = Color(white: 0.78)
        } else {
            // 색조·유리: 시스템이 모두 흰색(이나 고른 색)으로 바꾸고 투명도만 남긴다.
            ink = .white; ink2 = .white.opacity(0.75); ink3 = .white.opacity(0.6); track = .white.opacity(0.25); fill = .white
            alert = .white; danger = .white; waiting = .white; blocked = .white; working = .white.opacity(0.75)
        }
    }
    func color(_ state: GlanceWorkState) -> Color {
        switch state { case .waiting: waiting; case .blocked: blocked; case .working: working }
    }
}

/// 홈 위젯의 바탕. 확장은 containerBackground 안에만 둔다(색조·StandBy 에서 시스템이 뺀다).
struct GlanceBackground: View {
    var body: some View { LinearGradient(colors: [GlanceInk.backgroundTop, GlanceInk.background], startPoint: .top, endPoint: .bottom) }
}

/// 홈 위젯의 새로 고침 단추. 끝나면 시스템이 그 위젯의 타임라인을 다시 받는다(하루 횟수에 들지 않는다).
struct GlanceRefreshIntent: AppIntent {
    static let title: LocalizedStringResource = "새로 고침"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult {
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

// MARK: - 부품

struct GlanceAing: View {
    var worried = false
    var size: CGFloat
    @Environment(\.widgetRenderingMode) private var mode
    var body: some View {
        // 색조·유리 모드는 그림을 한 가지 색 덩어리로 만든다: 그때는 그리지 않는다.
        if mode == .fullColor {
            Image(worried ? "aing-worried" : "aing-calm").resizable().scaledToFit()
                .frame(width: size, height: size).accessibilityHidden(true)
        }
    }
}

/// 이름·값·막대 한 벌.
struct GlanceMeter: View {
    let title: String
    let value: String
    let reading: GlanceReading
    let ink: GlanceInk
    var size: CGFloat = 11
    var body: some View {
        VStack(spacing: 3) {
            HStack(spacing: 3) {
                Text(title).font(.system(size: size, weight: .medium, design: .monospaced)).foregroundStyle(ink.ink3)
                Spacer(minLength: 2)
                // 색이 사라지는 모드에서도 주의를 알아보게 그림도 붙인다.
                if reading.alert { Image(systemName: "exclamationmark.triangle.fill").font(.system(size: size - 2)).foregroundStyle(ink.alert) }
                Text(value).font(.system(size: size + 0.5, weight: .semibold)).monospacedDigit().foregroundStyle(reading.alert ? ink.alert : ink.ink)
            }
            .lineLimit(1).minimumScaleFactor(0.8)
            GlanceBar(fraction: reading.fraction, fill: reading.alert ? ink.alert : ink.fill, track: ink.track)
        }
    }
}

struct GlanceBar: View {
    let fraction: Double?
    let fill: Color
    let track: Color
    var body: some View {
        Capsule().fill(track).frame(height: 4)
            .overlay(alignment: .leading) {
                GeometryReader { geo in
                    if let fraction { Capsule().fill(fill).frame(width: max(4, geo.size.width * fraction)).widgetAccentable() }
                }
            }
    }
}

/// CPU·RAM·SSD 세 줄(또는 세 칸).
struct GlanceMeters: View {
    let host: GlanceHost
    let text: GlanceText
    let ink: GlanceInk
    var spacing: CGFloat = 7
    var columns = false
    var body: some View {
        let layout = columns ? AnyLayout(HStackLayout(spacing: 14)) : AnyLayout(VStackLayout(spacing: spacing))
        layout {
            GlanceMeter(title: text.title(.cpu), value: text.percent(host.cpu), reading: host.cpu, ink: ink)
            GlanceMeter(title: text.title(.memory), value: text.percent(host.memory), reading: host.memory, ink: ink)
            GlanceMeter(title: text.title(.disk), value: text.diskFree(host), reading: host.disk, ink: ink)
        }
    }
}

/// "결재 1": 답할 것이 있을 때만 있는 알약.
struct GlancePill: View {
    let label: String
    let color: Color
    var body: some View {
        Text(label).font(.system(size: 11, weight: .semibold)).monospacedDigit().foregroundStyle(color).lineLimit(1)
            .padding(.horizontal, 7).padding(.vertical, 2.5)
            .background(color.opacity(0.17), in: Capsule())
            .fixedSize()
            .widgetAccentable()
    }
}

/// 답할 것(없으면 막힘)의 알약.
struct GlanceNeeds: View {
    let work: GlanceWork
    let text: GlanceText
    let ink: GlanceInk
    var body: some View {
        if work.waiting > 0 { GlancePill(label: text.waiting(work.waiting), color: ink.waiting) }
        else if work.blocked > 0 { GlancePill(label: text.blocked(work.blocked), color: ink.blocked) }
    }
}

/// 큰 숫자 하나와 그 이름: "3 일하는 중". 아무도 일하지 않으면 글만.
struct GlanceCount: View {
    let work: GlanceWork
    let text: GlanceText
    let ink: GlanceInk
    var size: CGFloat = 24
    var body: some View {
        if work.working > 0 {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text("\(work.working)").font(.system(size: size, weight: .semibold, design: .monospaced)).foregroundStyle(ink.ink)
                Text(text.working).font(.system(size: 12, weight: .medium)).foregroundStyle(ink.ink2)
            }
            .lineLimit(1).fixedSize()
        } else {
            Text(text.idle).font(.system(size: size * 0.67, weight: .semibold)).foregroundStyle(ink.ink).lineLimit(1).fixedSize()
        }
    }
}

/// 값의 시각. 받지 못했으면 "14:20 기준 · 연결 끊김".
struct GlanceStamp: View {
    let moment: GlanceMoment
    let text: GlanceText
    let ink: GlanceInk
    var short = false
    /// 늘 '14:20 기준'으로 적는다(시각이 무엇인지 둘레로 알 수 없는 자리).
    var asOf = false
    var body: some View {
        Group {
            if let at = moment.receivedAt {
                if let trouble = moment.trouble {
                    // 좁으면 기호를, 그래도 모자라면 까닭을 기호로만 적는다(언제 값인지는 남긴다).
                    let clock = text.clock(at, now: moment.now), both = "\(clock) · \(text.trouble(trouble, short: true))"
                    ViewThatFits(in: .horizontal) {
                        if !short { line(both); line(both, marked: false); line(clock); line(text.shortClock(at)) }
                        line(text.trouble(trouble, short: true))
                    }
                } else {
                    ViewThatFits(in: .horizontal) {
                        if asOf || moment.isOld { line(text.asOf(moment)) }
                        line(text.clock(at, now: moment.now))
                        line(text.shortClock(at))
                    }
                }
            }
        }
    }
    private func line(_ value: String, marked: Bool = true) -> some View {
        HStack(spacing: 3) {
            if marked, moment.trouble != nil { Image(systemName: "wifi.slash").font(.system(size: 9, weight: .semibold)) }
            Text(value).font(.system(size: 11)).monospacedDigit()
        }
        .foregroundStyle(moment.trouble == nil ? ink.ink3 : ink.ink2).lineLimit(1)
    }
}

struct GlanceRefreshButton: View {
    let text: GlanceText
    let ink: GlanceInk
    var size: CGFloat = 26
    var body: some View {
        Button(intent: GlanceRefreshIntent()) {
            Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .semibold)).foregroundStyle(ink.ink2)
                .frame(width: size, height: size).background(ink.track.opacity(0.7), in: Circle())
                .contentShape(Circle().inset(by: -8))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(text.refresh)
    }
}

/// 하는 일 한 줄: 두 줄(이름·프로젝트 / 하는 일) 또는 한 줄(이름 하는 일).
struct GlanceItemRow: View {
    let item: GlanceItem
    let text: GlanceText
    let ink: GlanceInk
    var single = false
    /// 이 줄 끝에 붙는 '+3'(보이는 줄에 없는 남은 일).
    var more: Int? = nil
    var body: some View {
        HStack(alignment: .top, spacing: 7) {
            Circle().fill(ink.color(item.state)).frame(width: 6, height: 6).padding(.top, 5).widgetAccentable()
            if single {
                (Text(item.name).font(.system(size: 13, weight: .semibold)).foregroundColor(ink.ink)
                    + Text("  \(text.doing(item))").font(.system(size: 13)).foregroundColor(ink.ink2)).lineLimit(1)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(item.name).font(.system(size: 12, weight: .semibold)).foregroundStyle(ink.ink).layoutPriority(1)
                        Text(item.project).font(.system(size: 11)).foregroundStyle(ink.ink3)
                    }
                    Text(text.doing(item)).font(.system(size: 11.5)).foregroundStyle(item.state == .working ? ink.ink2 : ink.color(item.state))
                }
                .lineLimit(1)
            }
            Spacer(minLength: 0)
            if let more { Text(verbatim: "+\(more)").font(.system(size: 11.5)).monospacedDigit().foregroundStyle(ink.ink3).fixedSize().padding(.top, 1) }
        }
        .privacySensitive()
    }
}

/// 들어가는 만큼만 보이는 하는 일 목록.
struct GlanceItems: View {
    let work: GlanceWork
    let text: GlanceText
    let ink: GlanceInk
    let most: Int
    var spacing: CGFloat = 7
    /// 줄이지 않고 다 보인다(들어가는지는 부르는 쪽이 본다).
    var all = false
    var body: some View {
        if work.items.isEmpty {
            Text(work.headline ?? text.quiet).font(.system(size: 12.5)).foregroundStyle(ink.ink2).lineLimit(3).lineSpacing(2)
                .privacySensitive(work.headline != nil)
        } else if all {
            rows(most)
        } else {
            ViewThatFits(in: .vertical) {
                ForEach(Array(stride(from: min(most, work.items.count), through: 1, by: -1)), id: \.self) { rows($0) }
            }
        }
    }
    private func rows(_ count: Int) -> some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(work.items.prefix(count)) { GlanceItemRow(item: $0, text: text, ink: ink) }
        }
    }
}

/// 보일 값이 없을 때: 아잉이와 할 일 한 문장.
struct GlanceEmpty: View {
    @Environment(\.widgetRenderingMode) private var mode
    let moment: GlanceMoment
    let text: GlanceText
    let ink: GlanceInk
    /// 연결 탓이 아닐 때의 말.
    var message: String? = nil
    var body: some View {
        VStack(spacing: 8) {
            GlanceAing(worried: message == nil, size: 38)
            if mode != .fullColor { Image(systemName: message != nil ? "gauge.with.needle" : moment.trouble == .locked ? "lock.fill" : "wifi.slash").font(.system(size: 20, weight: .semibold)).foregroundStyle(ink.ink) }
            Text(message ?? text.trouble(moment.trouble ?? .unreachable)).font(.system(size: 12.5, weight: .medium)).foregroundStyle(ink.ink2)
                .multilineTextAlignment(.center).lineLimit(3).minimumScaleFactor(0.85)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - 위젯

enum GlanceSize: String, CaseIterable, Sendable { case small, medium, large, circular, rectangular, inline }

struct GlanceWidgetView: View {
    let size: GlanceSize
    let moment: GlanceMoment
    let text: GlanceText
    /// 잠금화면 원형이 재는 값.
    var metric: GlanceMetric = .cpu
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let ink = GlanceInk(mode)
        Group {
            switch size {
            case .inline:
                ViewThatFits(in: .horizontal) { ForEach(text.inline(moment), id: \.self) { Label($0, systemImage: symbol) } }.monospacedDigit()
            case .circular: circular(ink)
            case .rectangular: rectangular(ink)
            case .small, .medium, .large:
                if let glance = moment.glance {
                    Group {
                        switch size {
                        case .medium: medium(glance, ink)
                        case .large: large(glance, ink)
                        default: small(glance, ink)
                        }
                    }
                } else { GlanceEmpty(moment: moment, text: text, ink: ink) }
            }
        }
        .accessibilityElement(children: size == .inline || size == .circular || size == .rectangular ? .ignore : .contain)
        .accessibilityLabel(spoken)
    }
    private var spoken: String {
        guard size == .circular, let cli = metric.cli, let glance = moment.glance else { return text.spoken(moment) }
        guard let row = glance.limits.first(where: { $0.cli == cli }) else { return "\(cli.name) \(text.used(.unreadable))" }
        return ["\(cli.name) \(text.fullest(row, now: moment.now))", moment.isDim || moment.isLate ? text.asOf(moment) : moment.limitAge(row).map(text.age) ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
    }

    private var symbol: String {
        guard let work = moment.glance?.work, moment.trouble == nil else { return "wifi.slash" }
        return work.waiting > 0 ? "tray.full.fill" : work.blocked > 0 ? "exclamationmark.triangle.fill" : work.working > 0 ? "bolt.fill" : "moon.zzz.fill"
    }
    private var dim: Double { moment.isDim ? 0.5 : 1 }

    // MARK: 홈

    private func small(_ glance: Glance, _ ink: GlanceInk) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                GlanceCount(work: glance.work, text: text, ink: ink).opacity(dim)
                Spacer(minLength: 0)
                GlanceRefreshButton(text: text, ink: ink)
            }
            .frame(height: 26)
            HStack(spacing: 5) {
                if !moment.isDim, let needs = needsLine(glance.work) {
                    Text(needs.text).font(.system(size: 11, weight: .semibold)).foregroundStyle(needs.waiting ? ink.waiting : ink.blocked).fixedSize().widgetAccentable()
                }
                GlanceStamp(moment: moment, text: text, ink: ink)
            }
            .lineLimit(1).padding(.top, 1)
            Spacer(minLength: 6)
            GlanceMeters(host: glance.host, text: text, ink: ink, spacing: 6).opacity(dim)
        }
    }
    private func needsLine(_ work: GlanceWork) -> (text: String, waiting: Bool)? {
        work.waiting > 0 ? (text.waiting(work.waiting), true) : work.blocked > 0 ? (text.blocked(work.blocked), false) : nil
    }

    private func medium(_ glance: Glance, _ ink: GlanceInk) -> some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 0) {
                GlanceCount(work: glance.work, text: text, ink: ink).frame(height: 26)
                Spacer(minLength: 8)
                GlanceMeters(host: glance.host, text: text, ink: ink)
            }
            .frame(width: 108).opacity(dim)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    GlanceNeeds(work: glance.work, text: text, ink: ink).opacity(dim)
                    GlanceStamp(moment: moment, text: text, ink: ink)
                    Spacer(minLength: 0)
                    GlanceRefreshButton(text: text, ink: ink)
                }
                .frame(height: 26)
                GlanceItems(work: glance.work, text: text, ink: ink, most: 3, spacing: 4).opacity(dim)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }

    /// 하는 일을 들어가는 만큼 보이고, 한도 한 줄은 그러고도 자리가 남을 때만.
    private func large(_ glance: Glance, _ ink: GlanceInk) -> some View {
        ViewThatFits(in: .vertical) {
            ForEach(Array(stride(from: max(1, min(6, glance.work.items.count)), through: 1, by: -1)), id: \.self) { count in
                if !glance.limits.isEmpty { large(glance, ink, items: count, withLimits: true) }
                large(glance, ink, items: count, withLimits: false)
            }
        }
    }
    private func large(_ glance: Glance, _ ink: GlanceInk, items: Int, withLimits: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                GlanceAing(worried: glance.work.blocked > 0 || moment.isDim, size: 30)
                GlanceCount(work: glance.work, text: text, ink: ink).opacity(dim)
                GlanceNeeds(work: glance.work, text: text, ink: ink).opacity(dim)
                Spacer(minLength: 4)
                GlanceStamp(moment: moment, text: text, ink: ink)
                GlanceRefreshButton(text: text, ink: ink)
            }
            // 하는 일이 적으면 재는 값을 한 줄씩 넉넉히 놓아 아래가 비지 않게 한다.
            GlanceMeters(host: glance.host, text: text, ink: ink, spacing: 10, columns: glance.work.items.count > 3).padding(.top, 14).opacity(dim)
            if withLimits { GlanceLimitStrip(limits: glance.limits, moment: moment, text: text, ink: ink).padding(.top, 11).opacity(dim) }
            Rectangle().fill(ink.track.opacity(0.7)).frame(height: 1).padding(.vertical, 13)
            if let headline = glance.work.headline, !glance.work.items.isEmpty {
                Text(headline).font(.system(size: 13, weight: .medium)).foregroundStyle(ink.ink).lineLimit(2).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 11).opacity(dim).privacySensitive()
            }
            GlanceItems(work: glance.work, text: text, ink: ink, most: items, spacing: 9, all: true).opacity(dim)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    // MARK: 잠금화면

    /// 원형에는 시각을 적을 자리가 없다: 받은 지 오래됐거나 끊겼으면 표시로 알린다.
    private var ageMark: String? { moment.trouble != nil ? "wifi.slash" : moment.isLate || oldLimit ? "clock" : nil }
    /// 방금 받았어도 그 CLI 가 한동안 돌지 않았으면 묵은 한도다.
    private var oldLimit: Bool { metric.cli.flatMap { cli in moment.glance?.limits.first { $0.cli == cli } }.flatMap(moment.limitAge) != nil }

    @ViewBuilder private func circular(_ ink: GlanceInk) -> some View {
        if let glance = moment.glance {
            if metric == .working {
                VStack(spacing: 0) {
                    Image(systemName: ageMark ?? symbol).font(.system(size: 12, weight: .semibold)).widgetAccentable()
                    Text("\(glance.work.working)").font(.system(size: 24, weight: .semibold, design: .rounded)).monospacedDigit()
                    if let needs = needsLine(glance.work) { Text(needs.text).font(.system(size: 11, weight: .medium)).minimumScaleFactor(0.8) }
                }
                .lineLimit(1).opacity(dim)
            } else {
                let limit = metric.cli.map { cli in glance.limits.first { $0.cli == cli }?.fullest(at: moment.now).reading ?? .unreadable }
                let reading = limit.map { GlanceReading(fraction: $0.fraction, alert: $0.level == .full) }
                    ?? (metric == .cpu ? glance.host.cpu : metric == .memory ? glance.host.memory : glance.host.disk)
                Gauge(value: reading.fraction ?? 0) {
                    // 'Claude'·'Gemini' 는 고리의 틈보다 넓다.
                    if limit == nil { Text(text.title(metric)) } else { Text(text.title(metric)).font(.system(size: 9.5, weight: .medium)).fixedSize() }
                } currentValueLabel: {
                    VStack(spacing: -1) {
                        // 묵은 값이 먼저다: 지금 값이 아니면 주의할 값인지도 알 수 없다.
                        if let mark = ageMark ?? (reading.alert ? "exclamationmark.triangle.fill" : nil) { Image(systemName: mark).font(.system(size: 9, weight: .semibold)) }
                        if limit == .reset { Image(systemName: "arrow.counterclockwise").font(.system(size: 15, weight: .semibold)) }
                        else { Text(reading.percent.map(String.init) ?? "—").monospacedDigit().fontWeight(limit.map { $0.level == .calm ? .medium : .heavy }) }
                    }
                }
                .gaugeStyle(.accessoryCircular).widgetAccentable().opacity(dim)
            }
        } else {
            VStack(spacing: 2) {
                Image(systemName: moment.trouble == .locked ? "lock.fill" : "wifi.slash").font(.system(size: 16, weight: .semibold))
                Text(metric == .working ? "AI" : text.title(metric)).font(.system(size: 11, weight: .medium))
            }
        }
    }

    @ViewBuilder private func rectangular(_ ink: GlanceInk) -> some View {
        if let glance = moment.glance {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    // 영어는 시각과 나란히 들어가지 않을 수 있다: 조금 줄이고, 그래도 넘치면 결재·막힘을 기호로 적는다.
                    ViewThatFits(in: .horizontal) {
                        Text(text.workLine(glance.work)).font(.system(size: 14, weight: .semibold))
                        Text(text.workLine(glance.work)).font(.system(size: 12.5, weight: .semibold))
                        marked(glance.work).font(.system(size: 14, weight: .semibold))
                    }
                    .monospacedDigit().foregroundStyle(ink.ink).widgetAccentable().opacity(dim)
                    Spacer(minLength: 0)
                    // 시스템이 다시 읽히는 때는 들쭉날쭉하다: 언제 값인지 늘 적는다(흐릴 때는 셋째 줄이 까닭과 함께 적는다).
                    if !moment.isDim, let at = moment.receivedAt { Text(text.shortClock(at)).font(.system(size: 11)).monospacedDigit().foregroundStyle(ink.ink2).fixedSize() }
                }
                Text(situation(glance.work)).font(.system(size: 12.5)).foregroundStyle(ink.ink2).privacySensitive().opacity(dim)
                if moment.isDim { GlanceStamp(moment: moment, text: text, ink: ink) } else {
                    ViewThatFits(in: .horizontal) { ForEach(text.hostLines(glance.host), id: \.self) { Text($0) } }
                        .font(.system(size: 11.5, weight: .medium)).monospacedDigit().minimumScaleFactor(0.85).foregroundStyle(ink.ink)
                }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        } else {
            HStack(spacing: 8) {
                Image(systemName: moment.trouble == .locked ? "lock.fill" : "wifi.slash").font(.system(size: 16, weight: .semibold)).widgetAccentable()
                Text(text.trouble(moment.trouble ?? .unreachable)).font(.system(size: 13, weight: .medium)).lineLimit(3).minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
    private func marked(_ work: GlanceWork) -> Text {
        guard work.working > 0, work.waiting + work.blocked > 0 else { return Text(text.workLine(work)) }
        let mark = work.waiting > 0 ? "tray.full.fill" : "exclamationmark.triangle.fill"
        return Text("\(text.lead(work)) · ") + Text(Image(systemName: mark)).font(.system(size: 11)) + Text(" \(work.waiting > 0 ? work.waiting : work.blocked)")
    }
    /// 네모의 둘째 줄: 답할 것이 있으면 그것, 아니면 지금 상황.
    private func situation(_ work: GlanceWork) -> String {
        if let first = work.items.first, first.state != .working { return text.doing(first) }
        return work.headline ?? work.items.first.map(text.doing) ?? text.quiet
    }
}

// MARK: - 실시간 표시

/// 잠금화면 배너(와 알림 센터). 높이 160 을 넘지 않는다.
struct GlanceBanner: View {
    let moment: GlanceMoment
    let text: GlanceText
    var body: some View {
        let ink = GlanceInk(.fullColor), dim = moment.isDim ? 0.5 : 1
        if let glance = moment.glance {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 9) {
                    GlanceAing(worried: glance.work.blocked > 0 || moment.isDim, size: 30)
                    GlanceCount(work: glance.work, text: text, ink: ink, size: 22).opacity(dim)
                    GlanceNeeds(work: glance.work, text: text, ink: ink).opacity(dim)
                    Spacer(minLength: 4)
                    GlanceStamp(moment: moment, text: text, ink: ink)
                }
                GlanceLines(work: glance.work, text: text, ink: ink).opacity(dim)
                GlanceMeters(host: glance.host, text: text, ink: ink, columns: true).opacity(dim)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([text.spoken(moment), glance.work.items.isEmpty ? nil : glance.work.more.map(text.leftMore)].compactMap(\.self).joined(separator: ", "))
        }
    }
}

/// 하는 일 두 줄(한 줄에 하나씩). 하는 일이 없으면 지금 상황 한 줄.
struct GlanceLines: View {
    let work: GlanceWork
    let text: GlanceText
    let ink: GlanceInk
    var body: some View {
        if work.items.isEmpty {
            Text(work.headline ?? text.quiet).font(.system(size: 13)).foregroundStyle(ink.ink2).lineLimit(2).privacySensitive(work.headline != nil)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                let shown = work.items.prefix(2)
                ForEach(shown) { GlanceItemRow(item: $0, text: text, ink: ink, single: true, more: $0.id == shown.last?.id ? work.more : nil) }
            }
        }
    }
}

/// 다이내믹 아일랜드의 조각들. 미리 보기도 같은 조각으로 그린다.
enum GlanceIsland {
    struct Leading: View {
        let moment: GlanceMoment
        var body: some View {
            let work = moment.glance?.work ?? GlanceWork()
            HStack(spacing: 4) {
                GlanceAing(worried: work.blocked > 0 || moment.isDim, size: 21)
                Text("\(work.working)").font(.system(size: 15, weight: .semibold, design: .monospaced))
                    .foregroundStyle(work.waiting > 0 ? GlanceInk(.fullColor).waiting : .white).opacity(moment.isDim ? 0.5 : 1)
            }
        }
    }
    struct Trailing: View {
        let moment: GlanceMoment
        let text: GlanceText
        var body: some View {
            // 새 값이 끊기면 옛 CPU 를 지금 값처럼 두지 않는다.
            if moment.isDim { Image(systemName: "wifi.slash").font(.system(size: 13, weight: .semibold)).foregroundStyle(GlanceInk(.fullColor).ink2) }
            else { Text(text.percent(moment.glance?.host.cpu ?? GlanceReading())).font(.system(size: 13, weight: .semibold, design: .monospaced)).foregroundStyle(GlanceInk(.fullColor).fill).lineLimit(1) }
        }
    }
    struct Minimal: View {
        let moment: GlanceMoment
        var body: some View {
            let work = moment.glance?.work ?? GlanceWork()
            if moment.isDim {
                Image(systemName: "wifi.slash").font(.system(size: 13, weight: .semibold)).foregroundStyle(GlanceInk(.fullColor).ink2)
            } else if work.waiting > 0 {
                Image(systemName: "tray.full.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(GlanceInk(.fullColor).waiting)
            } else { GlanceAing(worried: work.blocked > 0, size: 21) }
        }
    }
    struct ExpandedLeading: View {
        let moment: GlanceMoment
        let text: GlanceText
        var body: some View {
            if let work = moment.glance?.work {
                HStack(spacing: 8) {
                    GlanceAing(worried: work.blocked > 0 || moment.isDim, size: 28)
                    GlanceCount(work: work, text: text, ink: GlanceInk(.fullColor), size: 20).opacity(moment.isDim ? 0.5 : 1)
                }
            }
        }
    }
    struct ExpandedTrailing: View {
        let moment: GlanceMoment
        let text: GlanceText
        var body: some View {
            if let work = moment.glance?.work {
                let ink = GlanceInk(.fullColor)
                HStack {
                    if moment.isDim || work.waiting + work.blocked == 0 { GlanceStamp(moment: moment, text: text, ink: ink, short: true) }
                    else { GlanceNeeds(work: work, text: text, ink: ink) }
                }
                .frame(height: 28)
            }
        }
    }
    struct ExpandedBottom: View {
        let moment: GlanceMoment
        let text: GlanceText
        var body: some View {
            if let glance = moment.glance {
                let ink = GlanceInk(.fullColor)
                VStack(alignment: .leading, spacing: 10) {
                    GlanceLines(work: glance.work, text: text, ink: ink)
                    GlanceMeters(host: glance.host, text: text, ink: ink, columns: true)
                }
                .opacity(moment.isDim ? 0.5 : 1)
            }
        }
    }
}
#endif
