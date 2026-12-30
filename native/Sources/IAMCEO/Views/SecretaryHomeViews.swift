import SwiftUI

// MARK: - 0.3.4 비서 대화가 메인(iPhone)
//
// 대표(12-23): "비서와의 채팅창도 그냥 그게 메인이 되게끔 나머지들은 좀 숨겨놓고 원할때 언제든 접근가능하게". 비서 모드 프로젝트에서는
// 대화가 첫 탭이고(AppShell.secretaryPhone) 결재함·팀·자료·상태(StatusTabViews)이 아래 막대에 함께 있다. 이 파일은 그 둘레다:
// - SecretaryStatusHeader: 어느 탭에서나 가운데 위에 있는 아잉이와 지금 하는 일, 그 아래 프로젝트 이름.
// - SecretaryLeadingButton: 왼쪽 위. 다섯 탭에서는 메뉴, 팀 소식·팀장 칸이면 비서 대화로 돌아가기.
// - SecretaryDrawer / SecretaryMenu: 왼쪽에서 밀려 나오는 프로젝트 목록과 새 프로젝트·보관함·설정.
// - PendingDecisionsButton / PendingDecisionsSheet: 기다리는 결재를 그 자리에서 모아 답한다.

/// 화면 글자 한곳.
enum SecretaryHomeText {
    static var menu: String { String(localized: "메뉴") }
    static var back: String { String(localized: "뒤로") }
    static var pendingTitle: String { String(localized: "기다리는 결재") }
    static var openInbox: String { String(localized: "결재함 전체 보기") }
    static func pending(_ count: Int) -> String { String(localized: "결재 \(count)") }
    static func inboxLine(_ count: Int) -> String { count > 0 ? String(localized: "기다리는 결재 \(count)건") : String(localized: "기다리는 결재 없음") }
    static var statusTitle: String { String(localized: "상태") }
    /// 프로젝트 목록의 제목.
    static var projects: String { String(localized: "projects.title", defaultValue: "프로젝트") }
}

extension AppStore {
    /// 지금 보는 프로젝트의 이름. 아직 모르면 빈 글(자리만 둔다: 이름이 오는 순간 머리가 늘어나지 않는다).
    var shownProjectName: String {
        guard let id = selectedProjectID else { return "" }
        return projectName ?? projects.first { $0.id == id }?.name ?? archivedProjects.first { $0.id == id }?.name ?? ""
    }
}

/// 지금 상태를 그린다. 머리와 아잉이 화면이 같은 글을 같은 때에 바꾸도록 붙들어 둔 글 하나를 함께 읽는다.
struct SecretaryStatusReader<Content: View>: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @ViewBuilder let content: (SecretaryStatus) -> Content

    var body: some View { content(SecretaryStatusHold.shown(store.liveSecretaryStatus, held: router.secretaryStatusHold)) }
}
/// 붙들어 둘 글을 적는다. 비서 틀에 하나만 있고, 머리가 없는 동안(팀장·자료 상세)에도 이어 적는다.
struct SecretaryStatusKeeper: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let live = store.liveSecretaryStatus
        Color.clear
            .task(id: live) {
                if SecretaryStatusHold.waits(live, held: router.secretaryStatusHold) {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                }
                if router.secretaryStatusHold != live { router.secretaryStatusHold = live }
            }
            .onDisappear { router.secretaryStatusHold = nil }
            // 여러 일의 이름과 수를 보이는 동안은 대화가 아닌 탭에서도 요청 목록을 새로 읽는다. 끝난 일의 이름이 머리에 남지 않는다.
            .modifier(RequestCardFeed(active: store.tasksAhead != nil))
            #if DEBUG
            // 화면 견본: `--pick <종류>` 는 6초 뒤 그 아잉이로 바꾼다(머리와 아래 막대가 따라 바뀌는지 본다).
            .task {
                guard let character = LaunchOptions.value(after: "--pick").flatMap(SecretaryCharacter.init(rawValue:)) else { return }
                try? await Task.sleep(for: .seconds(6))
                guard store.isDemo, let id = store.selectedProjectID else { return }
                _ = await store.pickSecretaryCharacter(character, projectID: id)
            }
            #endif
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}
extension SecretaryStatus {
    var tone: Tone {
        switch kind { case .working: .live; case .waitsForMe: .attention; case .stuck: .danger; case .idle: .neutral }
    }
}

#if os(iOS)
/// 머리의 둥근 단추(44). 글자가 있으면 알약으로 늘어난다.
struct SecretaryRoundButtonStyle: ButtonStyle {
    var size: CGFloat = 38
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 11)
            .frame(minWidth: size, minHeight: size)
            .liquidGlass(Capsule())
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .animation(.spring(duration: 0.25, bounce: 0.3), value: configuration.isPressed)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }
}

/// 시트가 펼쳐져 나오는 자리(iOS 18+).
struct SheetSource: ViewModifier {
    let id: String
    let space: Namespace.ID
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) { content.matchedTransitionSource(id: id, in: space) } else { content }
    }
}

/// 가운데 위의 아잉이와 지금 하는 일. 누르면 그 자리에서 아잉이 화면이 펼쳐진다.
struct SecretaryStatusHeader: View {
    /// 기본 글자 크기에서의 높이: 원에 상태 줄과 프로젝트 이름이 살짝 겹친다.
    static let height = AingStageMath.seed * 2 + 30
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// 0.4.0: 아잉이 화면이 퍼지기 시작하는 자리를 적어 둔다.
    let anchor: AingStageAnchor
    @Environment(\.ceCovered) private var covered
    @AccessibilityFocusState private var focused: Bool

    var body: some View { SecretaryStatusReader { button($0) } }

    private func button(_ status: SecretaryStatus) -> some View {
        Button { router.openAingStage() } label: {
            VStack(spacing: -9) {
                // 늘 유리 원 안에 있고, 누르면 이 원이 그대로 커진다. 다섯 탭에서 움직이는 아잉이는 이 하나다.
                SecretaryOrb(character: store.shownCharacter, size: AingStageMath.seed * 2)
                    .overlay {
                        SecretaryLife(size: AingStageMath.seed * 2 * SecretaryOrbAvatar.share)
                            // 0.5.0: 앱에 들어올 때 아잉이가 여기로 날아온다. 닿을 때까지는 선 자세로 기다린다.
                            .modifier(LaunchHeadSpot())
                            .offset(y: -AingStageMath.seed * 2 * SecretaryOrbAvatar.lift)
                            // 떠나 있는 동안에는 큰 아잉이만 움직인다.
                            .environment(\.ceCovered, covered || anchor.lifted)
                    }
                    .opacity(anchor.lifted ? 0 : 1).animation(nil, value: anchor.lifted)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { anchor.center = CGPoint(x: $0.midX, y: $0.midY) }
                CappedWidth(max: 270) {
                    VStack(spacing: 0) {
                        line(status)
                        ProjectNameLine(font: .caption2.weight(.medium)).dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    }
                    .padding(.horizontal, 13).padding(.vertical, 4)
                }
                .liquidGlass(Capsule())
                // 유리 뒤로 지나가는 글이 상태 글과 겹쳐 읽히지 않게 바탕색을 깐다.
                .background(CE.bg.opacity(0.82), in: Capsule())
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .animation(.snappy(duration: 0.3), value: status)
        .onDisappear { anchor.center = nil }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([store.shownProjectName, status.spoken].filter { !$0.isEmpty }.joined(separator: ". "))
        .accessibilityHint(AingStageText.hint(schedules: store.serverSchedules))
        .accessibilityAddTraits([.isButton, .updatesFrequently])
        // 아잉이 화면을 그냥 닫으면 읽어 주기가 누른 자리로 돌아온다. 다른 화면으로 옮겨 가며 닫혔으면 그 화면에 둔다.
        .accessibilityFocused($focused)
        .onChange(of: router.aingStageReturns) { _, _ in focused = true }
    }

    private func line(_ status: SecretaryStatus) -> some View {
        HStack(spacing: 6) {
            StatusDot(tone: status.tone, pulsing: status.kind == .working, size: 7)
            Text(status.text).font(.footnote.weight(.medium)).foregroundStyle(status.kind == .idle ? CE.ink2 : CE.ink)
                .lineLimit(1).truncationMode(.tail)
                .id(status.text).transition(.push(from: .bottom).combined(with: .opacity))
            if status.others > 0 { Text(verbatim: "+\(status.others)").font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(CE.ink3).fixedSize() }
        }
        .clipped()
    }
}

/// 내용만큼만 넓고 `max` 를 넘지 않는다. 넘는 내용에는 그 폭을 알려 주어 글이 끝을 줄이게 한다.
struct CappedWidth: Layout {
    let max: CGFloat
    private func proposal(_ subviews: Subviews, within width: CGFloat?) -> ProposedViewSize {
        let limit = min(max, width ?? max), ideal = subviews.reduce(0) { Swift.max($0, $1.sizeThatFits(.unspecified).width) }
        return ideal > limit ? ProposedViewSize(width: limit, height: nil) : .unspecified
    }
    func sizeThatFits(proposal size: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let given = proposal(subviews, within: size.width)
        return subviews.map { $0.sizeThatFits(given) }.reduce(.zero) { CGSize(width: Swift.max($0.width, $1.width), height: Swift.max($0.height, $1.height)) }
    }
    func placeSubviews(in bounds: CGRect, proposal size: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for view in subviews { view.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: ProposedViewSize(bounds.size)) }
    }
}

/// 아잉이 아래의 프로젝트 이름 한 줄. 긴 이름은 끝을 줄인다. 상태 글과 따로 있어 어느 쪽이 길어도 서로 밀지 않는다.
struct ProjectNameLine: View {
    @Environment(AppStore.self) private var store
    let font: Font

    var body: some View {
        let name = plainOneLine(store.shownProjectName)
        Text(verbatim: name.isEmpty ? " " : name).font(font).foregroundStyle(CE.ink2)
            .lineLimit(1).truncationMode(.tail)
            .layoutProbe("secretary.project")
    }
}

/// 0.4.0: 팀 소식·팀장 대화의 머리. 높이는 비서의 머리와 같다(드나들 때 아래 화면이 위아래로 움직이지 않게).
struct SecretaryThreadHeader: View {
    let title: String
    let project: String

    var body: some View {
        VStack(spacing: 1) {
            Text(title).font(.headline).foregroundStyle(CE.ink)
            Text(project).font(.footnote).foregroundStyle(CE.ink2)
        }
        .lineLimit(1).truncationMode(.tail)
        .padding(.horizontal, 60)
        .frame(minHeight: 44)
        .frame(minHeight: SecretaryStatusHeader.height, alignment: .top)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
}

/// 왼쪽 위 단추. 다섯 탭에서는 메뉴(점은 다른 프로젝트에 볼 것이 있다는 뜻), 팀 소식·팀장 칸에서는 들어온 곳으로 돌아가기.
struct SecretaryLeadingButton: View {
    @Environment(Router.self) private var router
    let back: (() -> Void)?
    /// 다른 프로젝트에 확인할 일의 수.
    let others: Int

    var body: some View {
        let look = back == nil && others > 0
        Button { if let back { back() } else { router.secretaryMenu = true } } label: {
            Image(systemName: back == nil ? "line.3.horizontal" : "chevron.left")
                .contentTransition(.symbolEffect(.replace))
                .overlay(alignment: .topTrailing) {
                    if look { Circle().fill(CE.danger).frame(width: 7, height: 7).offset(x: 6, y: -5) }
                }
        }
        .accessibilityLabel(back == nil ? SecretaryHomeText.menu : SecretaryHomeText.back)
        .accessibilityValue(look ? String(localized: "다른 프로젝트에 확인할 일 \(others)건") : "")
    }
}

/// 오른쪽 위 '결재 2'. 기다리는 결재가 있을 때만 있다.
struct PendingDecisionsButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Button { router.pendingDecisions = true } label: {
            Text(SecretaryHomeText.pending(store.openDecisions.count)).font(.subheadline.weight(.semibold)).monospacedDigit()
                .contentTransition(.numericText()).foregroundStyle(CE.ink)
        }
        .accessibilityLabel(SecretaryHomeText.inboxLine(store.openDecisions.count))
        .accessibilityHint("모아서 바로 답합니다")
    }
}

/// 시스템의 흐림을 정한 만큼만 건다. 재질을 그대로 쓰면 어두운 바탕 위에 회색 띠가 생긴다.
struct EdgeBlur: UIViewRepresentable {
    let dark: Bool
    func makeUIView(context: Context) -> EdgeBlurView { EdgeBlurView() }
    func updateUIView(_ view: EdgeBlurView, context: Context) { view.dark = dark }
}
final class EdgeBlurView: UIVisualEffectView {
    /// 시스템 흐림에 대한 비율. 더 세면 글이 번지는 대신 사라지고 회색이 돈다.
    static let strength: CGFloat = 0.35
    private(set) var animator: UIViewPropertyAnimator?
    var dark: Bool? { didSet { if dark != oldValue, window != nil { again() } } }
    init() {
        super.init(effect: nil)
        isUserInteractionEnabled = false
        // 앱이 뒤로 가면 시스템이 멈춰 둔 움직임을 끝까지 보내 버린다. 돌아올 때 다시 건다.
        NotificationCenter.default.addObserver(self, selector: #selector(again), name: UIApplication.willEnterForegroundNotification, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    @objc private func again() {
        clear()
        guard let dark else { return }
        let next = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in self?.effect = UIBlurEffect(style: dark ? .dark : .light) }
        next.pausesOnCompletion = true
        next.fractionComplete = Self.strength
        animator = next
    }
    private func clear() { animator?.stopAnimation(true); animator = nil; effect = nil }
    /// 창을 떠나면 걷는다(끝나지 않은 움직임을 쥔 채로 없어지면 안 된다). 다시 걸 때는 한 박자 쉰다: 창에 오르는 동안에는 움직임이 꺼져 있어
    /// 정한 만큼에서 멈추지 않고 끝까지 흐려진다.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { return clear() }
        DispatchQueue.main.async { [weak self] in if self?.window != nil { self?.again() } }
    }
}

/// 머리 뒤의 흐림. 지나가는 글이 상태 줄에 닿기 전에 번지기 시작해 위로 갈수록 바탕색에 묻힌다. 흐림 한 장을 가려 쓰므로 줄마다
/// 따로 흐리지 않는다. 투명도를 줄이거나 대비를 높인 기기에서는 흐리는 대신 바탕색으로 다 덮는다.
struct SecretaryTopFade: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast

    /// (자리, 바탕색의 진하기). 0 은 화면 맨 위, 1 은 머리 바로 아래.
    nonisolated static let soft: [(CGFloat, Double)] = [(0, 0.9), (0.3, 0.76), (0.6, 0.55), (0.8, 0.4), (1, 0)]
    /// (자리, 흐림의 진하기). 상태 줄 아래 끝까지는 다 흐리다.
    nonisolated static let blur: [(CGFloat, Double)] = [(0, 1), (0.8, 1), (0.9, 0.6), (1, 0)]
    nonisolated static let solid: [(CGFloat, Double)] = [(0, 1), (0.76, 1), (0.88, 0.7), (1, 0)]

    var body: some View {
        let covers = reduceTransparency || contrast == .increased
        ZStack {
            if !covers { EdgeBlur(dark: CE.style.dark).mask { Self.gradient(Self.blur, .black) } }
            Self.gradient(covers ? Self.solid : Self.soft, CE.bg)
        }
    }
    private static func gradient(_ stops: [(CGFloat, Double)], _ color: Color) -> LinearGradient {
        LinearGradient(stops: stops.map { .init(color: color.opacity($0.1), location: $0.0) }, startPoint: .top, endPoint: .bottom)
    }
}

/// 위쪽 흐림은 `SecretaryTopFade` 하나만 쓴다. 시스템의 흐림까지 겹치면 머리 뒤가 까맣게 막힌다.
private struct SecretaryScrollEdges: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.scrollEdgeEffectStyle(.soft, for: .bottom).scrollEdgeEffectHidden(true, for: .top) } else { content }
    }
}

/// 머리 자리(`height`)를 비우고 그 아래에 그린다. 시스템 내비 막대는 감춘다.
struct UnderSecretaryTop: ViewModifier {
    let height: CGFloat
    let driver: SecretaryTabDriver
    func body(content: Content) -> some View {
        content
            .ceBar(.top) { Color.clear.frame(height: height).allowsHitTesting(false).accessibilityHidden(true) }
            .modifier(SecretaryScrollEdges())
            .toolbar(.hidden, for: .navigationBar)
            .background { AmbientBackground() }
            .background { SecretaryTabLink(driver: driver).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

/// 왼쪽 메뉴를 얼마나 열지. 손가락을 따라가는 셈만 따로 둔다(시험).
enum SecretaryDrawerMath {
    static func width(screen: CGFloat) -> CGFloat { min(300, (screen * 0.73).rounded()) }
    /// 메뉴 오른쪽 끝이 뒤 화면으로 스러지는 폭. 메뉴와 화면 사이에 선이 없다.
    static let fade: CGFloat = 56
    /// 메뉴의 자리. 닫히면 스러지는 끝까지 화면 밖에 있다.
    static func panelOffset(_ progress: CGFloat, width: CGFloat) -> CGFloat { (progress - 1) * (width + fade) }
    /// 뒤로 물러나는 화면의 배율과, 메뉴에 밀리는 만큼.
    static func backScale(_ progress: CGFloat) -> CGFloat { 1 - 0.08 * progress }
    static func backShift(_ progress: CGFloat) -> CGFloat { 30 * progress }
    /// 손가락이 움직인 만큼. 열려 있던 정도(0 또는 1)에서 시작한다.
    static func progress(from start: CGFloat, moved: CGFloat, width: CGFloat) -> CGFloat {
        guard width > 0 else { return start }
        return min(1, max(0, start + moved / width))
    }
    /// 손을 뗐을 때 열릴지. `projected` 는 가던 빠르기로 더 갔을 자리까지의 움직임이다.
    static func opens(from start: CGFloat, projected: CGFloat, width: CGFloat) -> Bool {
        width > 0 && start + projected / width > 0.5
    }
}

/// 메뉴 뒤로 물러나는 화면. 그릴 때만 줄이고 배치는 그대로 둔다: 배치까지 줄이면 화면이 아래 여백에서 떨어진 것으로 셈해져, 줄어드는 순간
/// 입력칸과 아래 막대가 그 여백만큼 올라갔다가 다 닫힌 뒤 한 번에 내려온다.
private struct SecretaryDrawerBack: ViewModifier {
    let progress: CGFloat
    func body(content: Content) -> some View {
        content.modifier(Shrink(progress: progress).ignoredByLayout())
    }

    private struct Shrink: GeometryEffect {
        var progress: CGFloat
        var animatableData: CGFloat { get { progress } set { progress = newValue } }
        func effectValue(size: CGSize) -> ProjectionTransform {
            let scale = SecretaryDrawerMath.backScale(progress)
            return ProjectionTransform(CGAffineTransform(translationX: size.width / 2 + SecretaryDrawerMath.backShift(progress), y: size.height / 2)
                .scaledBy(x: scale, y: scale).translatedBy(x: -size.width / 2, y: -size.height / 2))
        }
    }
}

/// 메뉴는 누른 단추 쪽인 왼쪽에서 나온다. 화면 왼쪽 끝을 밀어도 열리고,
/// 왼쪽으로 밀거나 바깥을 누르면 닫힌다. 아래 막대까지 덮는다.
/// 0.4.0: 두 판이 선으로 갈리지 않고 이어진다. 뒤 화면은 조금 작아지며 뿌옇게 물러나고, 메뉴의 오른쪽 끝은 그 위로 스러진다.
struct SecretaryDrawer: ViewModifier {
    @Environment(Router.self) private var router
    let driver: SecretaryTabDriver
    /// 메뉴에서 들어간 화면이면 돌아가기. 그때 왼쪽 끝을 밀면 메뉴 대신 돌아간다. 밀 때마다 지금 화면을 묻는다.
    let back: () -> (() -> Void)?
    let openArchive: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.ceCovered) private var covered
    /// 0 닫힘, 1 열림.
    @State private var progress: CGFloat = 0
    /// 안에 든 것은 여는 동안에만 그린다.
    @State private var filled = false
    @State private var dragging = false
    /// 손가락을 떼어 끝낸 밀기. 아직 dragging 이어도 끊긴 것이 아니다.
    @State private var released = false
    @GestureState private var touching = false
    @State private var screen: CGFloat = 0

    private var width: CGFloat { SecretaryDrawerMath.width(screen: screen) }

    func body(content: Content) -> some View {
        content
            // 뿌연 판 밑에서 점과 커서가 움직이면 매 프레임 다시 흐리게 해야 한다.
            .environment(\.ceCovered, covered || filled)
            .accessibilityHidden(router.secretaryMenu)
            .modifier(SecretaryDrawerBack(progress: reduceMotion ? 0 : progress))
            .background { if filled { CE.bg.ignoresSafeArea() } }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screen = $0 }
            .overlay(alignment: .leading) { panel }
            .onChange(of: router.secretaryMenu, initial: true) { _, open in settle(open) }
            .onAppear {
                driver.edgeMoved = { edge($0, ended: false) }
                driver.edgeEnded = { edge($0, ended: true) }
            }
            .onChange(of: canSwipeOpen, initial: true) { _, on in driver.edgeEnabled = on }
    }

    private func edge(_ moved: CGFloat, ended: Bool) {
        if let back = back() { if ended, moved > width / 3 { back() }; return }
        if ended { finish(SecretaryDrawerMath.opens(from: 0, projected: moved, width: width)); return }
        filled = true
        progress = SecretaryDrawerMath.progress(from: 0, moved: moved, width: width)
    }

    /// 팀장·자료 하나를 연 화면에서는 시스템의 뒤로 밀기가 이 자리를 쓴다.
    private var canSwipeOpen: Bool { !router.secretaryMenu && !router.secretaryDetailOpen && router.aingStage == nil && router.secretaryCharacter == nil }

    private var panel: some View {
        ZStack(alignment: .leading) {
            if filled {
                haze.opacity(progress).ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { router.secretaryMenu = false }
                    .accessibilityHidden(true)
                    .transition(.identity)
            }
            ZStack {
                if filled {
                    SecretaryMenu(openArchive: openArchive) { action in
                        // 밀어서 닫는 손가락이 줄 위에서 떨어져도 누른 것이 아니다.
                        guard !dragging else { return }
                        router.secretaryMenu = false
                        action()
                    }
                    .transition(.identity)
                }
            }
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .background(alignment: .leading) {
                HStack(spacing: 0) {
                    ZStack { CE.bg; CE.palette.sidebar }.frame(width: width)
                    // 스러지는 자리는 뒤 화면이다: 누르면 닫힌다.
                    ZStack { fading(CE.bg); fading(CE.palette.sidebar) }.frame(width: SecretaryDrawerMath.fade).allowsHitTesting(false)
                }
                .fixedSize(horizontal: true, vertical: false).ignoresSafeArea()
            }
            .offset(x: reduceMotion ? 0 : SecretaryDrawerMath.panelOffset(progress, width: width))
            .opacity(reduceMotion ? progress : 1)
            .accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { router.secretaryMenu = false }
        }
        .allowsHitTesting(filled)
        .accessibilityHidden(!router.secretaryMenu)
        .simultaneousGesture(closing)
        // 전화·알림·여러 손가락으로 밀기가 끊기면 onEnded 가 오지 않는다. 반쯤 밀린 채로 두지 않고, 줄도 다시 눌리게 한다.
        .onChange(of: touching) { _, touching in
            guard !touching, dragging, !released else { return }
            settle(router.secretaryMenu)
        }
    }

    /// 뒤 화면을 살짝 뿌옇게 하는 판. '투명도 줄이기'면 흐리지 않고 바탕색만 얹는다.
    private var haze: some View {
        ZStack {
            // 재질은 옅게 쓰지 않는다: 덜 칠한 만큼 밑의 또렷한 글이 비쳐 흐려 보이지 않는다.
            if !reduceTransparency { Rectangle().fill(.ultraThinMaterial) }
            CE.bg.opacity(reduceTransparency ? 0.66 : 0.08)
        }
    }
    /// 끝이 티 나지 않게 천천히 스러진다.
    private func fading(_ color: Color) -> some View {
        LinearGradient(stops: [.init(color: color, location: 0), .init(color: color.opacity(0.78), location: 0.22), .init(color: color.opacity(0.42), location: 0.50),
                               .init(color: color.opacity(0.13), location: 0.78), .init(color: color.opacity(0), location: 1)], startPoint: .leading, endPoint: .trailing)
    }

    private var closing: some Gesture {
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .updating($touching) { _, touching, _ in touching = true }
            .onChanged { value in
                if !dragging {
                    guard router.secretaryMenu, abs(value.translation.width) > abs(value.translation.height) else { return }
                    dragging = true
                }
                progress = SecretaryDrawerMath.progress(from: 1, moved: value.translation.width, width: width)
            }
            .onEnded { value in
                guard dragging else { return }
                released = true
                finish(SecretaryDrawerMath.opens(from: 1, projected: value.predictedEndTranslation.width, width: width))
                Task { @MainActor in dragging = false; released = false }
            }
    }

    private func finish(_ open: Bool) {
        if router.secretaryMenu == open { settle(open) } else { router.secretaryMenu = open }
    }

    private func settle(_ open: Bool) {
        if !released { dragging = false }
        if open {
            filled = true
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.3, bounce: 0)) { progress = open ? 1 : 0 } completion: {
            if !router.secretaryMenu, progress == 0 { filled = false }
            if open { UIAccessibility.post(notification: .screenChanged, argument: nil) }
        }
    }
}

/// 왼쪽 메뉴: 프로젝트를 오가는 목록(메신저의 대화 목록처럼 아잉이·이름·지금 상태·기다리는 수). 고르면 닫히면서 그 프로젝트의 대화가 열린다.
struct SecretaryMenu: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let openArchive: () -> Void
    let leave: (@escaping () -> Void) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(SecretaryHomeText.projects).font(.title3.weight(.semibold)).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button { leave { router.showNewProject = true } } label: {
                    Image(systemName: "plus").font(.system(size: 17, weight: .medium)).foregroundStyle(CE.ink).frame(width: 44, height: 44)
                }
                .buttonStyle(.plain).disabled(!store.canWrite)
                .accessibilityLabel("새 프로젝트")
            }
            .padding(.leading, 22).padding(.trailing, 12).padding(.top, 8).padding(.bottom, 4)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(store.projects.filter(\.isHq) + store.projects.filter { !$0.isHq }) { project in projectRow(project) }
                }
                .padding(.horizontal, 10).padding(.bottom, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(spacing: 0) {
                row("archivebox", String(localized: "보관함"), action: openArchive)
                row("gearshape", String(localized: "설정")) { router.showSettings = true }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
        .buttonStyle(SecretaryMenuRowStyle())
    }

    private func projectRow(_ project: ProjectSummary) -> some View {
        let selected = project.id == store.selectedProjectID
        let count = store.projectNeedsCount(project), line = projectRailLine(project)
        return HStack(spacing: 0) {
            Button {
                leave { if !selected { Task { await store.selectProject(id: project.id) } } }
            } label: {
                HStack(spacing: 12) {
                    if let character = store.secretaryCharacter(of: project) { SecretaryOrbAvatar(character: character, size: 44) }
                    else { Image(systemName: project.isHq ? "building.2" : "folder").font(.system(size: 17)).foregroundStyle(CE.ink2).frame(width: 44, height: 44) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(project.name).font(.callout.weight(selected ? .semibold : .medium)).foregroundStyle(CE.ink).lineLimit(1)
                        Text(line).font(.footnote).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                    Spacer(minLength: 6)
                    CountBadge(count: count, tone: store.projectNeedsDanger(project) ? .danger : .accent)
                }
                // 고른 줄의 '…' 만큼 비워 숫자가 모든 줄에서 같은 자리에 선다. 비운 자리도 눌린다.
                .padding(.trailing, selected ? 0 : 30)
                .frame(minHeight: 60)
            }
            // 옆에 '…' 단추가 있는 줄은 그 사이를 붙여 이름이 덜 잘리게 한다.
            .padding(.trailing, selected ? -14 : 0)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(project.name), \(line)\(count > 0 ? String(localized: ", 확인할 일 \(count)건") : "")")
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            // 지금 프로젝트는 단추로, 나머지는 길게 눌러 연다.
            if selected {
                Menu { manage(project) } label: {
                    Image(systemName: "ellipsis").font(.system(size: 15, weight: .semibold)).foregroundStyle(CE.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("\(project.name) 관리")
            }
        }
        .background(CE.surface.opacity(selected ? 1 : 0), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contextMenu { manage(project) }
    }

    @ViewBuilder private func manage(_ project: ProjectSummary) -> some View {
        let offline = !store.isDemo && store.connectionStatus != .connected
        if store.serverSecretaryCharacters, store.secretaryCharacter(of: project) != nil {
            Button { leave { router.secretaryCharacter = SecretaryCharacterSelection(projectID: project.id) } } label: { Label("캐릭터 바꾸기", systemImage: "face.smiling") }
                .disabled(offline)
        }
        Button { leave { router.manageProject(id: project.id, mode: .rename) } } label: { Label("이름 바꾸기…", systemImage: "pencil") }
            .disabled(store.isDemo || offline)
        if !project.isHq, project.id != "hq" {
            Button { leave { router.manageProject(id: project.id, mode: .archive) } } label: { Label("보관…", systemImage: "archivebox") }
                .disabled(!store.canWrite)
        }
    }

    private func row(_ icon: String, _ title: String, action: @escaping () -> Void) -> some View {
        Button { leave(action) } label: {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 16, weight: .regular)).foregroundStyle(CE.ink2).frame(width: 40)
                Text(title).foregroundStyle(CE.ink)
                Spacer(minLength: 8)
            }
            .frame(minHeight: 46)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 메뉴 줄: 평소에는 바탕이 없고 누르는 동안만 옅은 판이 깔린다.
struct SecretaryMenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 12)
            .background(CE.surface.opacity(configuration.isPressed ? 1 : 0), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
    }
}

/// 시트 오른쪽 위의 시스템 닫기 단추.
struct SystemCloseButton: View {
    let action: () -> Void
    var body: some View {
        if #available(iOS 26.0, *) { Button(role: .close, action: action) }
        else { Button(action: action) { Image(systemName: "xmark") }.accessibilityLabel("닫기") }
    }
}
#endif

/// 기다리는 결재를 모아 그 자리에서 답한다. 대화 안 결재 카드를 그대로 쓴다(고르기 → 확인 → 바로 전달).
struct PendingDecisionsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// 연 동안 보인 결재(답해도 한 줄로 접혀 남아, 방금 무엇을 답했는지 보인다).
    @State private var shown: [String] = []

    var body: some View {
        let open = store.openDecisions
        CESheet(SecretaryHomeText.pendingTitle, subtitle: open.isEmpty ? String(localized: "모두 답했습니다") : nil) {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(shown.compactMap { store.decision(id: $0) }) { decision in
                    if ChatSecretaryRow.showsInlineDecision(decision, newServer: true, archive: store.isArchive) {
                        InlineDecisionCard(decision: decision, wide: true)
                    } else {
                        // 사용 한도·도구 승인처럼 답하는 길이 다른 카드는 결재함에서 답한다.
                        ChatJumpChip(title: plainOneLine(decision.title), prominent: decision.status == "open") { router.openDecision(decision.id) }
                    }
                }
                Button(SecretaryHomeText.openInbox) { router.pendingDecisions = false; router.go(.inbox) }
                    .ceGhostButton().ceGhostLeading().controlSize(.regular)
            }
            .animation(.easeOut(duration: 0.18), value: shown)
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        .onChange(of: open.map(\.id), initial: true) { _, ids in shown += ids.filter { !shown.contains($0) } }
        // 다 답했으면 잠깐 보인 뒤 대화로 돌아온다.
        .task(id: open.isEmpty) {
            guard open.isEmpty else { return }
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled, store.openDecisions.isEmpty { router.pendingDecisions = false }
        }
    }
}
