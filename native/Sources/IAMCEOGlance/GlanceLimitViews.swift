#if os(iOS)
import SwiftUI
import WidgetKit

// 0.3.4: 'AI 한도' 위젯의 그림. 한 CLI 가 한 줄이고 5시간과 주간이 나란히 놓인다(열 머리는 맨 위에 한 번).
// 80%·95% 는 색만으로 가르지 않는다: 색조·유리·잠금화면에서는 색이 사라지므로 80% 부터 굵게, 95% 부터 기호를 붙인다.

extension GlanceInk {
    func color(_ level: GlanceLimitLevel) -> Color { switch level { case .calm: ink; case .high: alert; case .full: danger } }
    func fill(_ level: GlanceLimitLevel) -> Color { switch level { case .calm: fill; case .high: alert; case .full: danger } }
}
private extension GlanceLimitLevel { var weight: Font.Weight { self == .calm ? .semibold : .heavy } }

/// 값 한 칸의 글: 95% 부터 앞에 기호.
private struct GlanceLimitValue: View {
    let reading: GlanceLimitReading
    let text: GlanceText
    let ink: GlanceInk
    var size: CGFloat = 12
    var body: some View {
        HStack(spacing: 2) {
            if reading.level == .full { Image(systemName: "exclamationmark.triangle.fill").font(.system(size: size - 3)) }
            Text(text.used(reading)).font(.system(size: reading.percent == nil ? size - 1 : size, weight: reading.percent == nil ? .medium : reading.level.weight)).monospacedDigit()
        }
        .foregroundStyle(reading.percent == nil ? ink.ink3 : ink.color(reading.level)).lineLimit(1).fixedSize()
    }
}

struct GlanceLimitsView: View {
    let size: GlanceSize
    let moment: GlanceMoment
    let text: GlanceText
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let ink = GlanceInk(mode)
        Group {
            switch size {
            case .inline: inline
            case .rectangular: rectangular(ink)
            default:
                if let glance = moment.glance, !glance.limits.isEmpty {
                    if size == .small { small(glance.limits, ink) } else { medium(glance.limits, ink) }
                } else { GlanceEmpty(moment: moment, text: text, ink: ink, message: moment.glance == nil ? nil : text.noLimits) }
            }
        }
        .accessibilityElement(children: size == .inline || size == .rectangular ? .ignore : .contain)
        .accessibilityLabel(text.spokenLimits(moment))
    }
    private var dim: Double { moment.isDim ? 0.5 : 1 }

    // MARK: 잠금화면

    private var inline: some View {
        let full = moment.glance?.limits.contains { $0.fullest(at: moment.now).reading.level == .full } == true
        return ViewThatFits(in: .horizontal) {
            ForEach(text.inlineLimits(moment), id: \.self) { Label($0, systemImage: moment.trouble != nil ? "wifi.slash" : full ? "exclamationmark.triangle.fill" : "gauge.with.needle") }
        }
        .monospacedDigit()
    }

    @ViewBuilder private func rectangular(_ ink: GlanceInk) -> some View {
        if let limits = moment.glance?.limits, !limits.isEmpty {
            let stamped = moment.isDim || moment.isLate
            VStack(alignment: .leading, spacing: stamped && limits.count > 2 ? 0 : 3) {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 5, verticalSpacing: stamped && limits.count > 2 ? 1 : 4) {
                    ForEach(limits.prefix(3)) { row in
                        GridRow {
                            Text(row.cli.name).font(.system(size: 12, weight: .semibold)).foregroundStyle(ink.ink).fixedSize()
                            line(row, ink)
                        }
                    }
                }
                .opacity(dim)
                if stamped { GlanceStamp(moment: moment, text: text, ink: ink, asOf: true) }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        } else {
            HStack(spacing: 8) {
                Image(systemName: moment.glance != nil ? "gauge.with.needle" : moment.trouble == .locked ? "lock.fill" : "wifi.slash").font(.system(size: 16, weight: .semibold)).widgetAccentable()
                Text(moment.glance != nil ? text.noLimits : text.trouble(moment.trouble ?? .unreachable)).font(.system(size: 13, weight: .medium)).lineLimit(3).minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
    /// "5시간 4% · 주간 71%". 나이는 빼지 않는다: 자리가 모자라면 가운뎃점, 덜 찬 창, 창 이름 차례로 뺀다.
    private func line(_ row: GlanceCLILimits, _ ink: GlanceInk) -> some View {
        let age = moment.limitAge(row).map { Text(" \(text.age($0))").font(.system(size: 11)).foregroundColor(ink.ink2) } ?? Text("")
        let top = row.fullest(at: moment.now)
        return ViewThatFits(in: .horizontal) {
            both(row, " · ", ink) + age
            both(row, " ", ink) + age
            piece(top.window, top.reading, ink) + age
            piece(nil, top.reading, ink) + age
        }
    }
    private func both(_ row: GlanceCLILimits, _ separator: String, _ ink: GlanceInk) -> Text {
        GlanceLimitWindow.allCases.reduce(Text("")) { all, window in
            let reading = row.reading(window, at: moment.now)
            guard reading != .absent else { return all }
            return all + (all == Text("") ? Text("") : Text(separator).font(.system(size: 11)).foregroundColor(ink.ink3)) + piece(window, reading, ink)
        }
    }
    private func piece(_ window: GlanceLimitWindow?, _ reading: GlanceLimitReading, _ ink: GlanceInk) -> Text {
        let mark = reading.level == .full ? Text(Image(systemName: "exclamationmark.triangle.fill")).font(.system(size: 9)) + Text(" ") : Text("")
        return Text(window.map { "\(text.window($0)) " } ?? "").font(.system(size: 11)).foregroundColor(ink.ink2)
            + (mark + Text(text.used(reading)).font(.system(size: 12, weight: reading.percent == nil ? .medium : reading.level.weight)).monospacedDigit()).foregroundColor(ink.ink)
    }

    // MARK: 홈

    private func header(_ ink: GlanceInk) -> some View {
        HStack(spacing: 6) {
            // 작은 칸에서 끊겼으면 제목보다 언제 값이고 왜 끊겼는지가 먼저다.
            if size != .small || moment.trouble == nil { Text(text.limitsTitle).font(.system(size: 13, weight: .semibold)).foregroundStyle(ink.ink).fixedSize() }
            GlanceStamp(moment: moment, text: text, ink: ink)
            Spacer(minLength: 0)
            GlanceRefreshButton(text: text, ink: ink, size: size == .small ? 26 : 22)
        }
        .lineLimit(1).frame(height: size == .small ? 26 : 22)
    }

    private func small(_ limits: [GlanceCLILimits], _ ink: GlanceInk) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(ink)
            if limits.count == 1 { single(limits[0], ink).opacity(dim) } else { rows(limits, ink).opacity(dim) }
        }
    }
    /// "주간 · 4일 뒤". 묵은 값이면 남은 시간 대신 그 나이.
    private func caption(_ row: GlanceCLILimits, long: Bool = false) -> String {
        let top = row.fullest(at: moment.now)
        let rest = moment.limitAge(row).map(text.age) ?? text.untilReset(top.reading, now: moment.now, short: !long)
        return [text.window(top.window, long: long), rest].compactMap(\.self).joined(separator: " · ")
    }
    /// 쓰는 CLI 가 하나면 숫자를 크게.
    private func single(_ row: GlanceCLILimits, _ ink: GlanceInk) -> some View {
        let top = row.fullest(at: moment.now)
        return VStack(alignment: .leading, spacing: 0) {
            Spacer(minLength: 0)
            Text(row.cli.name).font(.system(size: 12, weight: .medium)).foregroundStyle(ink.ink2)
            GlanceLimitValue(reading: top.reading, text: text, ink: ink, size: top.reading.percent == nil ? 20 : 32)
            GlanceBar(fraction: top.reading.fraction, fill: ink.fill(top.reading.level), track: ink.track).padding(.top, 5).padding(.bottom, 6)
            Text(caption(row, long: true)).font(.system(size: 11)).monospacedDigit().foregroundStyle(ink.ink2).lineLimit(1).minimumScaleFactor(0.85)
        }
    }
    private func rows(_ limits: [GlanceCLILimits], _ ink: GlanceInk) -> some View {
        VStack(spacing: 0) {
            ForEach(limits.prefix(3)) { row in
                let top = row.fullest(at: moment.now)
                Spacer(minLength: 3)
                VStack(alignment: .leading, spacing: limits.count > 2 ? 0 : 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(row.cli.name).font(.system(size: 12, weight: .semibold)).foregroundStyle(ink.ink)
                        Spacer(minLength: 2)
                        GlanceLimitValue(reading: top.reading, text: text, ink: ink)
                    }
                    // 셋이면 막대와 글을 한 줄에 놓아 작은 화면에서도 잘리지 않게 한다. 막대의 길이는 셋이 같다.
                    let layout = limits.count > 2 ? AnyLayout(HStackLayout(spacing: 6)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
                    layout {
                        GlanceBar(fraction: top.reading.fraction, fill: ink.fill(top.reading.level), track: ink.track)
                            .frame(width: limits.count > 2 ? 42 : nil)
                        Text(caption(row)).font(.system(size: 11)).monospacedDigit().foregroundStyle(ink.ink2).lineLimit(1).minimumScaleFactor(0.85)
                            .frame(maxWidth: .infinity, alignment: limits.count > 2 ? .trailing : .leading)
                    }
                }
            }
            if limits.count < 3 { Spacer(minLength: 0) }
        }
    }

    private func medium(_ limits: [GlanceCLILimits], _ ink: GlanceInk) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(ink)
            // 가장 작은 화면에서 셋이 다 들어가지 않으면 막대 아래 글을 뺀다.
            ViewThatFits(in: .vertical) {
                table(limits, ink, captions: true)
                table(limits, ink, captions: false)
            }
            .opacity(dim)
            .frame(maxHeight: .infinity, alignment: .top)
        }
    }
    private static let nameWidth: CGFloat = 62, gap: CGFloat = 16
    private func table(_ limits: [GlanceCLILimits], _ ink: GlanceInk, captions: Bool) -> some View {
        VStack(spacing: 0) {
            if limits.count == 1 { Spacer(minLength: 0) }
            HStack(spacing: Self.gap) {
                Color.clear.frame(width: Self.nameWidth, height: 1)
                ForEach(GlanceLimitWindow.allCases, id: \.self) {
                    Text(text.window($0, long: true)).font(.system(size: 11, weight: .medium)).foregroundStyle(ink.ink3).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            ForEach(Array(limits.prefix(3).enumerated()), id: \.element.id) { index, row in
                // 열 머리는 첫 줄에 붙여 둔다.
                if index > 0 { Spacer(minLength: 1) } else if limits.count < 3 { Color.clear.frame(height: 6) }
                HStack(alignment: .top, spacing: Self.gap) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 3) {
                            Text(row.cli.name).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(ink.ink)
                            if !captions, moment.limitAge(row) != nil { Image(systemName: "clock").font(.system(size: 9, weight: .semibold)).foregroundStyle(ink.ink2) }
                        }
                        if captions, let age = moment.limitAge(row) { Text(text.age(age)).font(.system(size: 11)).monospacedDigit().foregroundStyle(ink.ink2) }
                    }
                    .lineLimit(1).minimumScaleFactor(0.85).frame(width: Self.nameWidth, alignment: .leading)
                    ForEach(GlanceLimitWindow.allCases, id: \.self) { cell(row.reading($0, at: moment.now), ink, caption: captions, valueWidth: valueWidth(limits, $0)) }
                }
            }
            if limits.count < 3 { Spacer(minLength: 0) }
        }
    }
    /// 한 열의 막대는 길이가 같아야 견줄 수 있다: 그 열에서 가장 넓은 값에 맞춘다.
    private func valueWidth(_ limits: [GlanceCLILimits], _ window: GlanceLimitWindow) -> CGFloat {
        let readings = limits.map { $0.reading(window, at: moment.now) }
        return readings.contains { $0.level == .full } ? 52 : readings.contains(.reset) ? 46 : 34
    }
    /// 막대와 오른쪽 맞춘 값, 그 아래 초기화까지. 없는 창은 막대 없이 '없음'(못 읽은 '—' 는 빈 막대가 있다).
    private func cell(_ reading: GlanceLimitReading, _ ink: GlanceInk, caption: Bool, valueWidth: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                if reading == .absent { Spacer(minLength: 0) }
                else { GlanceBar(fraction: reading.fraction, fill: ink.fill(reading.level), track: ink.track) }
                GlanceLimitValue(reading: reading, text: text, ink: ink, size: 12.5).frame(minWidth: valueWidth, alignment: .trailing)
            }
            .frame(height: 15)
            if caption {
                Text(text.untilReset(reading, now: moment.now) ?? " ").font(.system(size: 11)).monospacedDigit().foregroundStyle(ink.ink3).lineLimit(1).minimumScaleFactor(0.85)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 큰 위젯의 한도 한 줄: CLI 마다 더 찬 창.
struct GlanceLimitStrip: View {
    let limits: [GlanceCLILimits]
    let moment: GlanceMoment
    let text: GlanceText
    let ink: GlanceInk
    var body: some View {
        HStack(spacing: 14) {
            ForEach(limits.prefix(3)) { row in
                HStack(spacing: 3) {
                    Text(row.cli.name).font(.system(size: 11, weight: .medium)).foregroundStyle(ink.ink3)
                    if moment.limitAge(row) != nil { Image(systemName: "clock").font(.system(size: 9, weight: .semibold)).foregroundStyle(ink.ink3) }
                    Spacer(minLength: 2)
                    GlanceLimitValue(reading: row.fullest(at: moment.now).reading, text: text, ink: ink, size: 11.5)
                }
                .lineLimit(1).frame(maxWidth: .infinity)
            }
        }
    }
}
#endif
