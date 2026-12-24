import SwiftUI
import QuartzCore
#if os(macOS)
import AppKit
#else
import UIKit
#endif

private struct WindowVisibleKey: EnvironmentKey { static let defaultValue = true }
private struct CoveredKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Mac 창이 화면에 보이는지. 다른 창에 다 가려졌거나, 최소화했거나, 화면이 꺼졌거나 잠겼으면 false. iPhone 은 늘 true
    /// (앱이 뒤로 가면 시스템이 그리기를 멈춘다).
    var ceWindowVisible: Bool {
        get { self[WindowVisibleKey.self] }
        set { self[WindowVisibleKey.self] = newValue }
    }
    /// 0.4.0: 위에 얹은 화면(아잉이 화면)이 덮고 있다. 탭은 그대로 보이는 탭이다: `ceTabVisible` 을 끄면 대화가 따라잡기·읽음을 멈춘다.
    var ceCovered: Bool {
        get { self[CoveredKey.self] }
        set { self[CoveredKey.self] = newValue }
    }
    /// 되풀이하는 움직임을 그려도 되는가: 보이는 탭이고 창도 보이고 덮이지 않았을 때만. 점·커서·캐릭터가 모두 이 값 하나를 본다.
    var ceMoves: Bool { ceTabVisible && ceWindowVisible && !ceCovered }
}

extension View {
    /// 창 뿌리에 한 번 붙인다: 이 창이 보이는지를 안쪽 화면 모두에 알린다.
    @ViewBuilder func tracksWindowVisibility() -> some View {
        #if os(macOS)
        modifier(WindowVisibilityModifier())
        #else
        self
        #endif
    }
}

#if os(iOS)
/// 비서 모드의 대화 탭에 `ceTabVisible` 을 준다. 탭을 누르면 고른 탭이 먼저 바뀌고 옛 화면은 0.32초 동안 옆으로 밀려나므로(SecretaryTabSlide),
/// 다 나간 뒤에야 '안 보임'으로 바꾼다. 밀려나는 동안 '쓰는 중' 점·커서·상태 점은 계속 움직인다. 돌아올 때는 곧바로 '보임'이다.
struct TabVisibleUntilGone: ViewModifier {
    let selected: Bool
    /// 처음 여는 탭은 화면을 만드느라 미끄러짐이 늦게 출발하기도 해서 넉넉히 둔다.
    var after: Duration = .seconds(1)
    @State private var leaving = true
    @State private var timer: Task<Void, Never>? = nil

    func body(content: Content) -> some View {
        content.environment(\.ceTabVisible, selected || leaving)
            .onChange(of: selected, initial: true) { _, selected in
                timer?.cancel(); timer = nil
                guard !selected else { leaving = true; return }
                timer = Task {
                    do { try await Task.sleep(for: after) } catch { return }
                    leaving = false
                }
            }
    }
}
#endif

#if os(macOS)
private struct WindowVisibilityModifier: ViewModifier {
    @State private var visible = true
    func body(content: Content) -> some View {
        content.environment(\.ceWindowVisible, visible)
            .background(WindowVisibilityReader { if visible != $0 { visible = $0 } }.accessibilityHidden(true))
    }
}

private struct WindowVisibilityReader: NSViewRepresentable {
    let changed: (Bool) -> Void
    func makeNSView(context: Context) -> WindowVisibilityView { let view = WindowVisibilityView(); view.changed = changed; return view }
    func updateNSView(_ view: WindowVisibilityView, context: Context) { view.changed = changed }
}

final class WindowVisibilityView: NSView {
    var changed: ((Bool) -> Void)?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        guard let window else { return }
        // Selector observers are automatically removed when this view is deallocated.
        NotificationCenter.default.addObserver(self, selector: #selector(windowChanged),
                                               name: NSWindow.didChangeOcclusionStateNotification, object: window)
        // 창이 처음 뜨는 순간에는 아직 '안 보임'으로 읽힐 수 있다. 처음에는 보인다고 두고, 바뀌었다는 알림이 올 때만 따른다.
    }

    @objc private func windowChanged(_ notification: Notification) {
        Task { @MainActor [weak self] in
            guard let self, let window else { return }
            changed?(window.occlusionState.contains(.visible))
        }
    }
}

/// '일하는 중' 맥동 원. SwiftUI 의 되풀이 애니메이션은 화면 주사율로 앱의 메인 스레드를 돌린다(점 하나에도 코어의 약 40%).
/// 레이어 애니메이션은 시스템의 그리기 프로세스가 돌리므로, 한 번 걸면 앱은 아무 일도 하지 않는다.
struct LayerPulse: NSViewRepresentable {
    let color: Color
    let size: CGFloat
    func makeNSView(context: Context) -> LayerPulseView { LayerPulseView() }
    func updateNSView(_ view: LayerPulseView, context: Context) {
        view.show(color: NSColor(color.opacity(0.45)), size: size)
    }
}

final class LayerPulseView: NSView {
    static let key = "pulse"
    let dot = CALayer()
    private var fill = NSColor.clear

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        clipsToBounds = false
        layer?.masksToBounds = false
        layer?.addSublayer(dot)
        dot.opacity = 0
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func show(color: NSColor, size: CGFloat) {
        fill = color
        CATransaction.begin(); CATransaction.setDisableActions(true)
        dot.bounds = CGRect(x: 0, y: 0, width: size, height: size)
        dot.cornerRadius = size / 2
        paint()
        CATransaction.commit()
        needsLayout = true
    }

    override func layout() {
        super.layout()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        dot.position = CGPoint(x: bounds.midX, y: bounds.midY)
        CATransaction.commit()
    }

    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); paint() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { dot.removeAnimation(forKey: Self.key) } else { start() }
    }

    private func paint() { effectiveAppearance.performAsCurrentDrawingAppearance { dot.backgroundColor = fill.cgColor } }

    private func start() {
        guard dot.animation(forKey: Self.key) == nil else { return }
        dot.add(makePulse(), forKey: Self.key)
    }
}
#else
/// '일하는 중' 맥동 원(iPhone). Mac 과 같은 까닭으로 레이어에 맡긴다: 점이 뛰는 동안에도 앱의 메인 스레드는 쉰다.
struct LayerPulse: UIViewRepresentable {
    let color: Color
    let size: CGFloat
    func makeUIView(context: Context) -> LayerPulseView { LayerPulseView() }
    func updateUIView(_ view: LayerPulseView, context: Context) {
        // 테마·밝기를 SwiftUI 가 그리던 것과 같게: 이 자리의 환경으로 색을 정한다.
        view.show(color: color.opacity(0.45).resolve(in: context.environment).cgColor, size: size)
    }
}

final class LayerPulseView: UIView {
    static let key = "pulse"
    let dot = CALayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = false
        layer.addSublayer(dot)
        dot.opacity = 0
        // 앱이 뒤에 있는 동안 시스템이 움직임을 걷어 갔으면 돌아올 때 다시 건다.
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.willEnterForegroundNotification, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(color: CGColor, size: CGFloat) {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        dot.bounds = CGRect(x: 0, y: 0, width: size, height: size)
        dot.cornerRadius = size / 2
        dot.backgroundColor = color
        CATransaction.commit()
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        dot.position = CGPoint(x: bounds.midX, y: bounds.midY)
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { dot.removeAnimation(forKey: Self.key) } else { resume() }
    }

    @objc private func resume() {
        guard window != nil, dot.animation(forKey: Self.key) == nil else { return }
        dot.add(makePulse(), forKey: Self.key)
    }
}
#endif

/// 맥동 한 번: 1.8초 동안 2.4배로 커지며 사라지고(easeOut) 되풀이한다. Mac 과 iPhone 이 같다.
private func makePulse() -> CAAnimationGroup {
    let scale = CABasicAnimation(keyPath: "transform.scale"); scale.fromValue = 1; scale.toValue = 2.4
    let fade = CABasicAnimation(keyPath: "opacity"); fade.fromValue = 0.9; fade.toValue = 0
    let group = CAAnimationGroup()
    group.animations = [scale, fade]
    group.duration = 1.8
    group.timingFunction = CAMediaTimingFunction(name: .easeOut)
    group.repeatCount = .infinity
    group.isRemovedOnCompletion = false
    return group
}
