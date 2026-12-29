#if os(macOS)
import AppKit
import Observation
import SwiftUI

// 세 칸 화면: 왼쪽 프로젝트 목록 │ 아잉이와의 대화 │ 오른쪽 칸 하나. 대화는 칸과 상관없이 늘 같은 하나다.

/// 창 하나의 폭 셈과 왼쪽 목록 접기. 창마다 다르므로 라우터가 아니라 창이 쥔다.
/// 잰 값은 화면이 지켜보지 않는다. 모습이 정말 달라질 때만 상태를 쓴다.
@MainActor @Observable final class DeskSidebarKeeper {
    private(set) var columns: NavigationSplitViewVisibility = .all
    private(set) var layout = DeskLayout(mode: .closed, hidesSidebar: false)
    /// 지금 칸의 폭: 목록이면 늘 같고, 자료 하나를 열면 넓다.
    private(set) var width: CGFloat = SidePanel.seat
    /// 대화 오른쪽에 비워 둔 폭(닫혔거나 덮었으면 0).
    private(set) var seat: CGFloat = 0
    @ObservationIgnored private var window: CGFloat
    @ObservationIgnored private var sidebar: CGFloat = 232
    @ObservationIgnored private var panel: SidePanel?
    @ObservationIgnored private var reading = false
    @ObservationIgnored private var hiddenByHand = false
    /// 저절로 접힌 목록을 사람이 다시 폈다.
    @ObservationIgnored private var keptByHand = false
    @ObservationIgnored private var settling: Task<Void, Never>?
    /// 마우스를 누르고 있는가(시험은 바꿔 넣는다).
    @ObservationIgnored var mouseDown: @MainActor () -> Bool = { NSEvent.pressedMouseButtons != 0 }

    init(window: CGFloat = 1440, hidden: Bool = false) {
        self.window = window
        if hidden { hiddenByHand = true; columns = .detailOnly }
    }

    /// 칸을 열거나 바꾸거나 닫았다. 같은 창 폭에서 같은 칸은 늘 같은 모습이 되게 새로 셈한다.
    /// `reading` 은 자료 하나를 연 것이다.
    func place(_ next: SidePanel?, reading: Bool = false) {
        if next != panel || reading != self.reading { keptByHand = false }
        panel = next; self.reading = reading && next?.reads == true
        settle(fresh: true)
    }
    func measureWindow(_ width: CGFloat) {
        guard width > 0, width != window else { return }
        window = width
        settle(fresh: false)
    }
    /// 목록 경계를 끄는 동안에는 기다렸다가 마우스를 놓은 뒤 한 번 셈한다. 접히는 중에 잰 폭은 적지 않는다.
    func measureSidebar(_ width: CGFloat) {
        let width = width.rounded()
        guard width >= 220, width != sidebar else { return }
        sidebar = width
        settling?.cancel()
        settling = Task { [weak self] in
            repeat { do { try await Task.sleep(for: .milliseconds(200)) } catch { return } } while self?.mouseDown() == true
            self?.settle(fresh: false)
        }
    }
    /// 목록이 접히거나 펴졌다. 우리가 먼저 적어 둔 값과 같으면 우리가 한 것이고, 다르면 사람이 한 것이다.
    func choose(_ next: NavigationSplitViewVisibility) {
        let hides = next == .detailOnly
        guard hides != (columns == .detailOnly) else { return }
        columns = next
        hiddenByHand = hides
        keptByHand = !hides
        settle(fresh: false)
    }

    private func settle(fresh: Bool) {
        let next = DeskLayout.resolve(window: window, sidebar: sidebar, panel: panel?.width, reading: reading, hiddenByHand: hiddenByHand,
                                      keptByHand: keptByHand, wasHidden: !fresh && layout.hidesSidebar)
        if next.mode != .over { keptByHand = false }
        let hides = next.hidesSidebar || hiddenByHand
        let wide = reading ? next.wide : panel?.width ?? SidePanel.seat
        let room = next.mode == .side ? wide : 0
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            if layout != next { layout = next }
            if width != wide { width = wide }
            if seat != room { seat = room }
            if hides != (columns == .detailOnly) { columns = hides ? .detailOnly : .all }
        }
    }
}

struct SecretaryDesk: View {
    @Environment(Router.self) private var router
    let keeper: DeskSidebarKeeper

    var body: some View {
        DeskStage(keeper: keeper, aim: DeskAim(panel: router.panel, open: router.panelOpen, reading: router.panelReading, jumps: router.panelJumps))
            .environment(keeper)
            .environment(\.composerCovered, keeper.layout.mode == .over)
            .toolbar {
                if #available(macOS 26.0, *) {
                    ToolbarItem(placement: .navigation) { DeskHead(width: keeper.layout.head) }
                        .sharedBackgroundVisibility(.hidden)
                    // 대화 위에 떠 있지 않고 오른쪽 칸의 머리에 온다.
                    ToolbarSpacer(.flexible)
                    ToolbarItem(placement: .primaryAction) { PanelSwitcher(tight: keeper.layout.tight) }
                        .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .navigation) { DeskHead(width: keeper.layout.head) }
                    ToolbarItem { Spacer() }
                    ToolbarItem(placement: .primaryAction) { PanelSwitcher(tight: keeper.layout.tight) }
                }
            }
            // 대화가 막대 바로 아래에서 스러진다. 전체 화면에서 막대 뒤에 어두운 띠를 깔지 않는다.
            .toolbarBackground(.hidden, for: .windowToolbar)
    }
}

/// 라우터가 가리키는 칸.
private struct DeskAim: Equatable {
    var panel: SidePanel
    var open: Bool
    /// 자료 하나를 열어 오른쪽이 넓다.
    var reading: Bool
    var jumps: Int
}

private struct DeskStage: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let keeper: DeskSidebarKeeper
    let aim: DeskAim
    @State private var track: PanelTrack

    init(keeper: DeskSidebarKeeper, aim: DeskAim) {
        self.keeper = keeper; self.aim = aim
        _track = State(initialValue: PanelTrack(aim.panel, open: aim.open))
    }

    var body: some View {
        let layout = keeper.layout
        let over = layout.mode == .over
        HStack(spacing: 0) {
            DeskChat()
                .environment(\.chatRoomy, layout.roomy)
                .environment(\.ceTabVisible, true)
                .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
            Color.clear.frame(width: keeper.seat)
        }
        .overlay {
            // 덮은 칸 뒤의 그늘. 누르면 칸이 닫힌다.
            CE.shadow.opacity(0.25)
                .opacity(over && aim.open ? 1 : 0)
                .animation(CEMotion.fade, value: over && aim.open)
                .allowsHitTesting(over && aim.open)
                .onTapGesture { router.closePanel() }
                .accessibilityHidden(true)
        }
        .overlay(alignment: .trailing) { SidePanelFrame(track: track, over: over, wide: layout.wide) }
        .background { SecretaryStatusKeeper() }
        .background { if over && aim.open { EscapeWatch { closeOver() } } }
        .onChange(of: aim) { old, new in follow(old, new) }
        // 창을 끌어 폭이 바뀐 것은 따라 움직이지 않고 바로 맞춘다. 칸을 옮긴 것은 위에서 이미 밀고 있다.
        .onChange(of: keeper.width) { _, width in track.fit(width) }
        .onAppear { keeper.place(aim.open ? aim.panel : nil, reading: aim.reading); track.fit(keeper.width) }
        .onDisappear { keeper.place(nil) }
        // 대화로 가는 길과 입력칸 부르기는 덮은 칸만 닫는다. 나란한 칸은 그대로 둔다.
        .onChange(of: router.deskChatRequest) { _, _ in uncover() }
        .onChange(of: router.focusComposer) { _, _ in uncover() }
        .task(id: store.selectedProjectID) { await startWriting() }
    }

    /// ① 대화 폭·목록 접힘을 움직임 없이 한 번에 ② 그것이 그려진 다음 칸만 민다(PanelTrack).
    private func follow(_ old: DeskAim, _ new: DeskAim) {
        keeper.place(new.open ? new.panel : nil, reading: new.reading)
        let width = new.open ? keeper.width : track.goal
        guard new.jumps == old.jumps else { track.jump(to: new.panel, open: new.open, width: width); return }
        #if DEBUG
        MotionMeter.shared.begin(new.open == old.open ? "\(old.panel.rawValue)-\(new.panel.rawValue)" : new.open ? "open" : "close", in: nil)
        #endif
        track.follow(new.panel, open: new.open, width: width, reduce: reduceMotion)
    }

    /// 덮은 칸의 Esc: 결재함에서 고른 것이 있으면 그것부터 취소한다. 나란한 칸에서와 같은 뜻이 되게.
    private func closeOver() {
        if router.shows(.inbox), router.inboxReview.cancelPick() { return }
        router.closePanel()
    }

    private func uncover() { if keeper.layout.mode == .over, router.panelOpen { router.foldPanelForChat() } }

    /// 켤 때와 프로젝트를 바꿀 때 입력칸에 커서를 한 번 둔다. 다른 것을 열러 왔거나 덮는 것이 있으면 두지 않는다.
    private func startWriting() async {
        guard store.selectedProjectID != nil else { return }
        do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
        guard DeskComposer.startsWriting(store: store, router: router, covered: keeper.layout.mode == .over),
              NSApp.keyWindow?.attachedSheet == nil else { return }
        router.focusComposer &+= 1
    }
}

/// 가운데의 대화. 받는 값이 없어 칸을 여닫고 바꿔도 다시 셈하지 않는다.
struct DeskChat: View {
    @Environment(AppStore.self) private var store
    /// 입력칸 위에 빠른 답이 떠 있다(Mac 깔끔에서 그 위의 글을 스러지게 한다). 빠른 답을 고르는 셈을 두 번 하지 않게 높이로 안다.
    @State private var replying = false

    var body: some View {
        Group {
            if store.hasState {
                VStack(spacing: 0) {
                    ChatThread().environment(\.quickRepliesBelow, replying)
                    VStack(spacing: 0) { ChatQuickReplies() }
                        .onGeometryChange(for: Bool.self) { $0.size.height > 1 } action: { replying = $0 }
                }
                    .transition(.asymmetric(insertion: .opacity.animation(CEMotion.fade), removal: .identity))
            } else {
                ChatPlaceholder()
                    .transition(.asymmetric(insertion: .opacity.animation(CEMotion.fade), removal: .identity))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .top) { DeskCeiling() }
        .ceBar(.top) { DeskTop() }
        .ceBar(.bottom) { DeskComposer() }
    }
}

/// 머리 바로 아래 28 에서 글이 스러진다.
private struct DeskCeiling: View {
    var body: some View {
        LinearGradient(colors: [CE.bg.opacity(CE.isStandard ? 0.6 : 0.95), CE.bg.opacity(0)], startPoint: .top, endPoint: .bottom)
            .frame(height: 28)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// 빠른 답 바로 위 28 에서 글이 스러진다(Mac 깔끔). 빠른 답이 없으면 입력칸 바닥(DeskFloor)이 이미 스러지게 하므로 그리지 않는다.
struct DeskReplyFade: View {
    @Environment(\.quickRepliesBelow) private var shown
    var body: some View {
        if shown, CE.macClean {
            LinearGradient(colors: [CE.bg.opacity(0), CE.bg], startPoint: .top, endPoint: .bottom).frame(height: 28)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

extension EnvironmentValues {
    /// 대화 바로 아래에 빠른 답 줄이 있다(세 칸 화면).
    @Entry var quickRepliesBelow = false
}

/// 덮은 칸을 Esc 로 닫는다. 한글을 조합하는 중이거나 시트·메뉴가 떠 있으면 그쪽이 먼저다.
private struct EscapeWatch: NSViewRepresentable {
    let close: () -> Void
    func makeNSView(context: Context) -> WatchView { WatchView() }
    func updateNSView(_ view: WatchView, context: Context) { view.close = close }
    static func dismantleNSView(_ view: WatchView, coordinator: ()) { view.stop() }

    final class WatchView: NSView {
        var close: (() -> Void)?
        private var monitor: Any?
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stop()
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                self?.takes(event) == true ? nil : event
            }
        }
        func stop() { if let monitor { NSEvent.removeMonitor(monitor) }; monitor = nil }
        private func takes(_ event: NSEvent) -> Bool {
            guard event.keyCode == 53, let window, event.window === window, window.isKeyWindow, window.attachedSheet == nil,
                  (window.firstResponder as? NSTextInputClient)?.hasMarkedText() != true, let close else { return false }
            close()
            return true
        }
    }
}
#endif
