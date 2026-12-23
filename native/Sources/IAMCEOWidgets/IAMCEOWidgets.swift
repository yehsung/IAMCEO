import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// 0.3.4: 위젯 확장. 그림·글·읽기는 앱과 함께 쓰는 IAMCEOGlance 에 있고, 여기에는 시스템에 등록하는 것만 있다.

@main
struct IAMCEOWidgetBundle: WidgetBundle {
    var body: some Widget {
        GlanceHomeWidget()
        GlanceLockWidget()
        GlanceMetricWidget()
        GlanceLimitsWidget()
        GlanceLiveActivity()
    }
}

struct GlanceEntry: TimelineEntry {
    let date: Date
    let moment: GlanceMoment
    let text: GlanceText
    var metric: GlanceMetric = .cpu
}

private enum GlanceTimeline {
    /// 요청일 뿐이다: 시스템은 하루 40~70번쯤 다시 읽힌다. 그래서 값의 시각을 함께 보인다(자리가 없는 원형·한 줄은 20분이 지나면).
    static let interval: TimeInterval = 15 * 60

    static func entry(preview: Bool) async -> GlanceEntry {
        if preview { return GlanceEntry(date: Date(), moment: GlanceSample.normal, text: GlanceText()) }
        let (moment, language) = await GlanceLoader().load()
        return GlanceEntry(date: moment.now, moment: moment, text: GlanceText(language))
    }
    /// `limits` 는 한도를 보이는 위젯, `countdown` 은 초기화까지 남은 시간을 글로 적는 위젯.
    static func timeline(metric: GlanceMetric = .cpu, limits: Bool = false, countdown: Bool = false) async -> Timeline<GlanceEntry> {
        var entry = await entry(preview: false)
        entry.metric = metric
        // 다시 읽지 못한 채 시간이 지나면 스스로 시각을 보이고 흐려지며, 초기화된 한도의 옛 값을 거둔다.
        let later = entry.moment.changes(limits: limits || metric.cli != nil, countdown: countdown)
            .map { GlanceEntry(date: $0, moment: entry.moment.at($0), text: entry.text, metric: metric) }
        return Timeline(entries: [entry] + later, policy: .after(entry.date.addingTimeInterval(interval)))
    }
}

struct GlanceProvider: TimelineProvider {
    var limits = false, countdown = false
    func placeholder(in context: Context) -> GlanceEntry { GlanceEntry(date: Date(), moment: GlanceSample.normal, text: GlanceText()) }
    func getSnapshot(in context: Context, completion: @escaping @Sendable (GlanceEntry) -> Void) {
        let preview = context.isPreview
        Task { completion(await GlanceTimeline.entry(preview: preview)) }
    }
    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<GlanceEntry>) -> Void) {
        let limits = limits, countdown = countdown
        Task { completion(await GlanceTimeline.timeline(limits: limits, countdown: countdown)) }
    }
}

// MARK: - 홈

struct GlanceHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.iamceo.glance.home", provider: GlanceProvider(limits: true)) { GlanceEntryView(entry: $0) }
            .configurationDisplayName("내 Mac과 AI 팀")
            .description("CPU·메모리·저장공간과 지금 하는 일을 보입니다.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
            .glancePush()
    }
}

// MARK: - 잠금화면

struct GlanceLockWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.iamceo.glance.lock", provider: GlanceProvider()) { GlanceEntryView(entry: $0) }
            .configurationDisplayName("작업 상태")
            .description("일하는 수, 답할 결재, Mac의 상태를 한눈에 보입니다.")
            .supportedFamilies([.accessoryRectangular, .accessoryInline])
            .glancePush()
    }
}

enum GlanceMetricChoice: String, AppEnum {
    case cpu, memory, disk, working, claude, codex, gemini
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "보일 값"
    static let caseDisplayRepresentations: [GlanceMetricChoice: DisplayRepresentation] = [
        .cpu: "CPU", .memory: "메모리", .disk: "저장공간", .working: "일하는 수",
        .claude: "Claude 한도", .codex: "Codex 한도", .gemini: "Gemini 한도"
    ]
    var metric: GlanceMetric { GlanceMetric(rawValue: rawValue) ?? .cpu }
}
struct GlanceMetricIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "보일 값"
    static let isDiscoverable = false
    @Parameter(title: "보일 값", default: .cpu) var choice: GlanceMetricChoice
}
struct GlanceMetricProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry { GlanceEntry(date: Date(), moment: GlanceSample.normal, text: GlanceText()) }
    func snapshot(for configuration: GlanceMetricIntent, in context: Context) async -> GlanceEntry {
        var entry = await GlanceTimeline.entry(preview: context.isPreview)
        entry.metric = configuration.choice.metric
        return entry
    }
    func timeline(for configuration: GlanceMetricIntent, in context: Context) async -> Timeline<GlanceEntry> {
        await GlanceTimeline.timeline(metric: configuration.choice.metric)
    }
}
struct GlanceMetricWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "com.iamceo.glance.metric", intent: GlanceMetricIntent.self, provider: GlanceMetricProvider()) { GlanceEntryView(entry: $0) }
            .configurationDisplayName("값 하나")
            .description("CPU·메모리·저장공간·일하는 수·AI 한도 가운데 하나를 골라 보입니다.")
            .supportedFamilies([.accessoryCircular])
            .glancePush()
    }
}

// MARK: - 한도

struct GlanceLimitsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.iamceo.glance.limits", provider: GlanceProvider(limits: true, countdown: true)) { GlanceEntryView(entry: $0, showsLimits: true) }
            .configurationDisplayName("AI 한도")
            .description("Claude·Codex·Gemini를 얼마나 썼는지와 언제 초기화되는지 보입니다.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
            .glancePush()
    }
}

private struct GlanceEntryView: View {
    let entry: GlanceEntry
    var showsLimits = false
    @Environment(\.widgetFamily) private var family
    private var size: GlanceSize {
        switch family {
        case .systemMedium: .medium
        case .systemLarge: .large
        case .accessoryCircular: .circular
        case .accessoryRectangular: .rectangular
        case .accessoryInline: .inline
        default: .small
        }
    }
    var body: some View {
        let view = Group {
            if showsLimits { GlanceLimitsView(size: size, moment: entry.moment, text: entry.text) }
            else { GlanceWidgetView(size: size, moment: entry.moment, text: entry.text, metric: entry.metric) }
        }
        Group {
            // 원형 바탕: 재는 고리가 없는 '일하는 수'와 값이 없을 때만(고리에는 바탕이 필요 없다).
            if size == .circular, entry.metric == .working || entry.moment.glance == nil {
                ZStack { AccessoryWidgetBackground(); view }
            } else { view }
        }
        .containerBackground(for: .widget) {
            switch size {
            case .small, .medium, .large: GlanceBackground()
            default: Color.clear
            }
        }
        .widgetURL((showsLimits || (size == .circular && entry.metric.cli != nil) ? GlanceDestination.host : entry.moment.destination).url)
    }
}

// MARK: - 푸시(iOS 26+)

private extension WidgetConfiguration {
    func glancePush() -> some WidgetConfiguration {
        if #available(iOS 26.0, *) { return pushHandler(GlancePushHandler.self) }
        return self
    }
}

/// 첫 토큰, 토큰이 바뀔 때, 위젯을 놓거나 뺄 때 시스템이 부른다. 값은 실려 오지 않고 타임라인을 다시 받게 할 뿐이다.
@available(iOS 26.0, *)
struct GlancePushHandler: WidgetPushHandler {
    init() {}
    func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
        let token = pushInfo.token, placed = !widgets.isEmpty
        ProcessInfo.processInfo.performExpiringActivity(withReason: "glance push token") { expired in
            guard !expired else { return }
            // 이 함수가 돌아가면 확장이 멈출 수 있어 등록이 끝날 때까지 이 뒤쪽 스레드에서 기다린다.
            let done = DispatchSemaphore(value: 0)
            Task.detached {
                if case .found(let access) = await GlanceKeychain.shared.read(), let push = GlancePushClient(access) {
                    if placed { _ = await push.register(.widget, token: token) } else { await push.remove(GlancePushKind.widget.rawValue) }
                }
                done.signal()
            }
            _ = done.wait(timeout: .now() + 20)
        }
    }
}

// MARK: - 실시간 표시

struct GlanceLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: GlanceActivityAttributes.self) { context in
            let moment = context.state.moment(stale: context.isStale)
            GlanceBanner(moment: moment, text: GlanceLiveLanguage.text)
                .padding(.horizontal, 16).padding(.vertical, 14)
                .activityBackgroundTint(GlanceInk.background.opacity(0.85))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(moment.destination.url)
        } dynamicIsland: { context in
            let moment = context.state.moment(stale: context.isStale), text = GlanceLiveLanguage.text
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { GlanceIsland.ExpandedLeading(moment: moment, text: text) }
                DynamicIslandExpandedRegion(.trailing) { GlanceIsland.ExpandedTrailing(moment: moment, text: text) }
                DynamicIslandExpandedRegion(.bottom) { GlanceIsland.ExpandedBottom(moment: moment, text: text).padding(.top, 6) }
            } compactLeading: {
                GlanceIsland.Leading(moment: moment)
            } compactTrailing: {
                GlanceIsland.Trailing(moment: moment, text: text)
            } minimal: {
                GlanceIsland.Minimal(moment: moment)
            }
            .widgetURL(moment.destination.url)
            .keylineTint(GlanceInk(.fullColor).fill)
        }
    }
}

/// 실시간 표시는 그릴 때 기다릴 수 없어, 앱이 넘겨준 언어를 한 번 읽어 둔다. 못 읽었으면 다음에 그릴 때 다시 읽는다.
private enum GlanceLiveLanguage {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var known: (language: GlanceText.Language, at: Date)?
    static var text: GlanceText {
        lock.lock(); defer { lock.unlock() }
        if let known, Date().timeIntervalSince(known.at) < 600 { return GlanceText(known.language) }
        guard let language = GlanceKeychain.shared.languageNow() else { return GlanceText(known?.language) }
        known = (language, Date())
        return GlanceText(language)
    }
}
