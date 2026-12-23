#if os(iOS)
import SwiftUI
import WidgetKit

// 0.3.4: 설정 › 위젯과 잠금화면. 놓는 방법, 실제 위젯과 같은 그림(IAMCEOGlance)의 미리 보기, 실시간 표시 켜기.

/// 위젯 한 장을 실제 크기로 그린다(390·393·402pt 화면의 크기). 크기를 주지 않으면 있는 폭에 맞춘다.
struct GlancePreview: View {
    let size: GlanceSize
    let moment: GlanceMoment
    var metric: GlanceMetric = .cpu
    var mode: WidgetRenderingMode? = nil
    /// 'AI 한도' 위젯.
    var limits = false
    var text = GlanceText()
    static func points(_ size: GlanceSize) -> CGSize {
        switch size {
        case .small: CGSize(width: 158, height: 158)
        case .medium: CGSize(width: 338, height: 158)
        case .large: CGSize(width: 338, height: 354)
        case .circular: CGSize(width: 72, height: 72)
        case .rectangular: CGSize(width: 160, height: 72)
        case .inline: CGSize(width: 234, height: 26)
        }
    }
    private var onHome: Bool { [.small, .medium, .large].contains(size) }
    var body: some View {
        let points = Self.points(size), mode = mode ?? (onHome ? .fullColor : .vibrant)
        Group {
            if limits { GlanceLimitsView(size: size, moment: moment, text: text) } else { GlanceWidgetView(size: size, moment: moment, text: text, metric: metric) }
        }
            .environment(\.widgetRenderingMode, mode)
            .padding(onHome ? 16 : 0)
            .frame(width: points.width, height: points.height)
            .background {
                if onHome {
                    let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
                    if mode == .fullColor { GlanceBackground().clipShape(shape) } else { shape.fill(.white.opacity(0.16)) }
                } else if size == .circular, metric == .working || moment.glance == nil { Circle().fill(.white.opacity(0.16)) }
            }
            .foregroundStyle(.white)
            .font(size == .inline ? .system(size: 15, weight: .medium) : nil)
            .environment(\.colorScheme, .dark)
            .dynamicTypeSize(.large)
            .allowsHitTesting(false)
    }
}

/// 잠금화면 실시간 표시의 배너.
struct GlanceBannerPreview: View {
    let moment: GlanceMoment
    var text = GlanceText()
    var body: some View {
        GlanceBanner(moment: moment, text: text)
            .padding(.horizontal, 16).padding(.vertical, 14)
            .frame(maxWidth: 371)
            .background(GlanceInk.background.opacity(0.85), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
            .environment(\.colorScheme, .dark)
            .dynamicTypeSize(.large)
    }
}

/// 미리 보기 뒤의 잠금화면 배경.
private struct LockWallpaper: View {
    var body: some View {
        LinearGradient(colors: [Color(red: 0.25, green: 0.22, blue: 0.42), Color(red: 0.09, green: 0.10, blue: 0.17)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// 지금 Mac 의 값이 아니라 지어낸 값이다.
private struct SampleTag: View {
    var body: some View {
        Text("예시").font(SetupFont.hint).foregroundStyle(CE.ink2).padding(.horizontal, 7).padding(.vertical, 2).background(CE.ink.opacity(0.08), in: Capsule())
    }
}

struct WidgetSettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    /// 지금 서버의 값(받지 못하면 지어낸 값).
    @State private var live: GlanceMoment?
    /// 시스템의 실시간 현황이 꺼져 있다(설정 앱에 다녀오면 다시 본다).
    @State private var blocked = false
    @State private var pending: Bool?

    private var moment: GlanceMoment { live ?? GlanceSample.waiting }
    private var isSample: Bool { live == nil }
    private var service: GlanceService? { store.glance }

    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            if store.bootstrap != nil, !store.isDemo, store.capabilitiesLoaded, !store.serverGlance {
                InlineNotice(tone: .attention, icon: "arrow.down.circle", title: String(localized: "Mac의 IAMCEO를 업데이트해 주세요"),
                             detail: String(localized: "지금 서버는 위젯에 값을 줄 수 없습니다. Mac 앱을 새 판으로 바꾸면 바로 보입니다."))
            }
            if service?.showsLive == true || store.isDemo { liveGroup }
            section(String(localized: "잠금화면"), steps: String(localized: "잠금화면을 길게 눌러 사용자화 › 위젯 추가에서 IAMCEO를 고릅니다. 원형은 놓은 뒤 눌러 보일 값을 바꿉니다.")) { lockPreview }
            section(String(localized: "홈 화면"), steps: String(localized: "홈 화면의 빈 곳을 길게 눌러 편집 › 위젯 추가에서 IAMCEO를 고릅니다. 크기는 세 가지입니다.")) { homePreview }
            Text("iPhone이 정한 때에 새로 읽어 몇 분 늦을 수 있습니다. 값 옆의 시각이 그 값을 받은 때이고, 연결이 끊기면 흐리게 보입니다.")
                .font(SetupFont.hint).foregroundStyle(CE.ink2).lineSpacing(SetupFont.hintLeading)
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16)
        }
        .task(id: "\(scenePhase == .active):\(store.connectionStatus.rawValue):\(store.serverGlance)") {
            blocked = service?.systemBlocksLive ?? false
            guard scenePhase == .active, !store.isDemo, store.serverGlance, let api = store.api else { return }
            if let glance: Glance = try? await api.request("/api/glance") { live = GlanceMoment(glance: glance, receivedAt: Date()) }
        }
    }

    // MARK: 실시간 표시

    private var liveGroup: some View {
        SettingsGroup(footnote: String(localized: "일하는 동안 잠금화면과 다이내믹 아일랜드에 떠 있고 저절로 바뀝니다. 한 시간 조용하면 내려가고, 다시 일을 시작하면 소리 없는 알림과 함께 뜹니다.")) {
            SettingsRow(String(localized: "잠금화면에 실시간 표시"), hint: liveHint, hintTone: liveHint != nil ? CE.attention : CE.ink2) {
                if service?.isBusy == true { ProgressView().controlSize(.small) }
                Toggle("잠금화면에 실시간 표시", isOn: Binding(get: { pending ?? service?.isLive ?? false }, set: turn))
                    .labelsHidden().settingsSwitch().disabled(service == nil || service?.isBusy == true || (blocked && service?.isLive != true))
            }
            Text("켜면 직원·프로젝트 이름, 하는 일, 결재 제목이 Apple 알림 서버를 거쳐 이 iPhone에 옵니다.")
                .font(SetupFont.hint).foregroundStyle(CE.ink2).lineSpacing(SetupFont.hintLeading)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, 12)
            VStack(alignment: .leading, spacing: 8) {
                if isSample { SampleTag().padding(.leading, 4) }
                GlanceBannerPreview(moment: moment).frame(maxWidth: .infinity)
            }
            .padding(.bottom, 14)
        }
    }
    private var liveHint: String? {
        if let note = service?.liveNote { return note }
        return blocked ? String(localized: "iPhone 설정 › IAMCEO에서 실시간 현황을 켜 주세요.") : nil
    }
    private func turn(_ on: Bool) {
        guard let service else { return }
        pending = on
        Task { await service.setLive(on); pending = nil }
    }

    // MARK: 미리 보기

    private func section(_ title: String, steps: String, @ViewBuilder preview: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(title).font(SetupFont.caption).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                if isSample { SampleTag() }
            }
            .padding(.horizontal, 16)
            preview()
            Text(steps).font(SetupFont.hint).foregroundStyle(CE.ink2).lineSpacing(SetupFont.hintLeading)
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16)
        }
    }
    private var lockPreview: some View {
        VStack(spacing: 10) {
            GlancePreview(size: .inline, moment: moment)
            HStack(spacing: 12) {
                GlancePreview(size: .rectangular, moment: moment)
                GlancePreview(size: .circular, moment: moment, metric: .cpu)
                GlancePreview(size: .circular, moment: moment, metric: .working)
            }
            .frame(maxWidth: .infinity)
            if showsLimits {
                HStack(spacing: 12) {
                    GlancePreview(size: .rectangular, moment: moment, limits: true)
                    ForEach((moment.glance?.limits ?? []).prefix(2)) { GlancePreview(size: .circular, moment: moment, metric: GlanceMetric(rawValue: $0.cli.rawValue) ?? .claude) }
                }
            }
        }
        .padding(.vertical, 18)
        .background { LockWallpaper().clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous)) }
    }
    private var homePreview: some View {
        VStack(alignment: .leading, spacing: 14) {
            GlancePreview(size: .medium, moment: moment)
            if showsLimits { GlancePreview(size: .medium, moment: moment, limits: true) }
            HStack(spacing: 14) {
                GlancePreview(size: .small, moment: moment)
                if showsLimits { GlancePreview(size: .small, moment: moment, limits: true) }
            }
        }
        .frame(maxWidth: .infinity)
    }
    private var showsLimits: Bool { moment.glance?.limits.isEmpty == false }
}

#if DEBUG
/// 화면 견본: `--show widgets` [`--widgets-page 1…9`] 는 모든 크기를 실제 pt 로 그린다(보통·답할 것 있음·끊김·저장공간 부족·쉬는 중. 7~9 는 AI 한도).
struct WidgetGallery: View {
    static var isShown: Bool { LaunchOptions.demo && LaunchOptions.value(after: "--show") == "widgets" }
    private let page = LaunchOptions.value(after: "--widgets-page").flatMap(Int.init) ?? 0
    private let gap: CGFloat = 14
    var body: some View {
        ScrollView {
            VStack(spacing: gap) {
                if page == 0 || page == 1 {
                    HStack(spacing: gap) { home(.small, GlanceSample.normal); home(.small, GlanceSample.waiting) }
                    HStack(spacing: gap) { home(.small, GlanceSample.disconnected); home(.small, GlanceSample.low) }
                    home(.medium, GlanceSample.normal)
                    home(.medium, GlanceSample.waiting)
                }
                if page == 0 || page == 2 {
                    home(.medium, GlanceSample.disconnected)
                    home(.medium, GlanceSample.low)
                    home(.large, GlanceSample.waiting)
                }
                if page == 0 || page == 3 {
                    home(.large, GlanceSample.low)
                    home(.medium, GlanceSample.idle)
                    HStack(spacing: gap) { home(.small, GlanceSample.idle); home(.small, empty(.unlinked)) }
                }
                if page == 0 || page == 4 { lock }
                if page == 0 || page == 5 {
                    HStack(spacing: gap) { home(.small, GlanceSample.low, .accented); home(.small, empty(.outdated), .accented) }
                    home(.medium, GlanceSample.waiting, .accented)
                    home(.large, GlanceSample.disconnected, .accented)
                }
                if page == 0 || page == 6 { island(GlanceSample.waiting); island(GlanceSample.disconnected); island(GlanceSample.low); GlanceBannerPreview(moment: GlanceSample.low); GlanceBannerPreview(moment: GlanceSample.idle) }
                if page == 0 || page == 7 {
                    HStack(spacing: gap) { limits(.small, GlanceSample.normal); limits(.small, GlanceSample.fullLimits) }
                    limits(.medium, GlanceSample.normal)
                    limits(.medium, GlanceSample.fullLimits)
                    limits(.medium, GlanceSample.resetLimits)
                }
                if page == 0 || page == 8 {
                    HStack(spacing: gap) { limits(.small, GlanceSample.oneLimit); limits(.small, GlanceSample.resetLimits) }
                    limits(.medium, GlanceSample.oneLimit)
                    limits(.medium, GlanceSample.disconnected)
                    HStack(spacing: gap) { limits(.small, GlanceSample.disconnected); limits(.small, GlanceSample.fullLimits, .accented) }
                }
                if page == 0 || page == 9 { lockLimits }
            }
            .frame(maxWidth: .infinity).padding(.vertical, 8)
        }
        .background { LockWallpaper().ignoresSafeArea() }
        .environment(\.colorScheme, .dark)
    }
    private func empty(_ trouble: GlanceTrouble) -> GlanceMoment { GlanceMoment(glance: nil, receivedAt: nil, trouble: trouble) }
    private func home(_ size: GlanceSize, _ moment: GlanceMoment, _ mode: WidgetRenderingMode? = nil) -> some View { GlancePreview(size: size, moment: moment, mode: mode) }

    private func limits(_ size: GlanceSize, _ moment: GlanceMoment, _ mode: WidgetRenderingMode? = nil) -> some View { GlancePreview(size: size, moment: moment, mode: mode, limits: true) }
    @ViewBuilder private var lockLimits: some View {
        limits(.inline, GlanceSample.normal); limits(.inline, GlanceSample.fullLimits); limits(.inline, GlanceSample.disconnected)
        HStack(spacing: gap) { limits(.rectangular, GlanceSample.normal); limits(.rectangular, GlanceSample.fullLimits) }
        HStack(spacing: gap) { limits(.rectangular, GlanceSample.resetLimits); limits(.rectangular, GlanceSample.disconnected) }
        HStack(spacing: gap) { limits(.rectangular, GlanceSample.oneLimit); limits(.rectangular, GlanceSample.late) }
        HStack(spacing: 8) { ForEach([GlanceMetric.claude, .codex, .gemini], id: \.self) { GlancePreview(size: .circular, moment: GlanceSample.normal, metric: $0) } }
        HStack(spacing: 8) {
            GlancePreview(size: .circular, moment: GlanceSample.fullLimits, metric: .claude)
            GlancePreview(size: .circular, moment: GlanceSample.resetLimits, metric: .codex)
            GlancePreview(size: .circular, moment: GlanceSample.late, metric: .cpu)
            GlancePreview(size: .circular, moment: GlanceSample.disconnected, metric: .gemini)
        }
        GlancePreview(size: .inline, moment: GlanceSample.late)
        GlancePreview(size: .rectangular, moment: GlanceSample.late)
        limits(.medium, GlanceSample.fullLimits, .accented)
        limits(.medium, GlanceSample.noLimits)
    }

    @ViewBuilder private var lock: some View {
        let moments = [GlanceSample.normal, GlanceSample.waiting, GlanceSample.disconnected, GlanceSample.low]
        ForEach(0..<2, id: \.self) { GlancePreview(size: .inline, moment: moments[$0 + 1]) }
        ForEach(0..<2, id: \.self) { row in
            HStack(spacing: 14) { ForEach(0..<2, id: \.self) { GlancePreview(size: .rectangular, moment: moments[row * 2 + $0]) } }
        }
        HStack(spacing: 8) { ForEach([GlanceMetric.cpu, .memory, .disk, .working], id: \.self) { GlancePreview(size: .circular, moment: GlanceSample.low, metric: $0) } }
        HStack(spacing: 8) {
            GlancePreview(size: .circular, moment: GlanceSample.disconnected, metric: .memory)
            GlancePreview(size: .circular, moment: empty(.locked), metric: .disk)
            GlancePreview(size: .rectangular, moment: empty(.outdated))
        }
        GlanceBannerPreview(moment: GlanceSample.waiting)
        GlanceBannerPreview(moment: GlanceSample.disconnected)
    }
    private func island(_ moment: GlanceMoment) -> some View {
        let text = GlanceText()
        return VStack(spacing: 10) {
            HStack(spacing: 10) {
                HStack(spacing: 0) {
                    GlanceIsland.Leading(moment: moment).frame(width: 52)
                    Color.clear.frame(width: 125)
                    GlanceIsland.Trailing(moment: moment, text: text).frame(width: 52)
                }
                .frame(height: 36.67).background(.black, in: Capsule())
                GlanceIsland.Minimal(moment: moment).frame(width: 36.67, height: 36.67).background(.black, in: Circle())
            }
            VStack(spacing: 6) {
                HStack { GlanceIsland.ExpandedLeading(moment: moment, text: text); Spacer(); GlanceIsland.ExpandedTrailing(moment: moment, text: text) }
                GlanceIsland.ExpandedBottom(moment: moment, text: text)
            }
            .padding(.horizontal, 20).padding(.vertical, 16).frame(width: 371).background(.black, in: RoundedRectangle(cornerRadius: 40, style: .continuous))
        }
    }
}
#endif
#endif
