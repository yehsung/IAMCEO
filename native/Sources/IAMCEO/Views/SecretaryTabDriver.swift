#if os(iOS)
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

// 머리는 고정된 듯 두고 그 아래만 옆으로 바뀐다. 아래 막대는 시스템 것(유리·배지·읽어 주기) 그대로 두고,
// 탭을 바꿀 때 두 화면이 함께 옆으로 미끄러지게만 한다. SwiftUI 의 TabView 에는 이 자리가 없어 그 밑의 UITabBarController 에 전환을 얹는다.
// SwiftUI 가 쓰는 대리자는 그대로 두고 나머지 물음을 모두 넘긴다. 뼈대를 찾지 못하면 시스템 기본 전환(바로 바뀜)으로 남는다.

@MainActor final class SecretaryTabDriver: NSObject, UITabBarControllerDelegate, UIGestureRecognizerDelegate {
    private weak var tabs: UITabBarController?
    /// SwiftUI 가 넣어 둔 대리자. `responds(to:)` 는 주 스레드 밖에서도 물을 수 있는 자리라 격리하지 않는다(쓰기는 주 스레드에서만 한다).
    nonisolated(unsafe) private weak var original: UITabBarControllerDelegate?
    private var edge: SecretaryEdgePan?
    /// 왼쪽 끝 밀기: 움직인 만큼, 손을 뗐을 때는 가던 빠르기로 더 갔을 자리.
    var edgeMoved: ((CGFloat) -> Void)?
    var edgeEnded: ((CGFloat) -> Void)?
    var edgeEnabled = true { didSet { setEdge() } }

    func attach(_ tabs: UITabBarController) {
        if tabs.delegate !== self {
            original = tabs.delegate
            tabs.delegate = self
        }
        guard self.tabs !== tabs else { return }
        warmUp?.cancel()
        if let edge { self.tabs?.view.removeGestureRecognizer(edge) }
        self.tabs = tabs
        let pan = SecretaryEdgePan(target: self, action: #selector(pan(_:)))
        pan.maximumNumberOfTouches = 1; pan.delegate = self
        tabs.view.addGestureRecognizer(pan)
        edge = pan; setEdge()
        warmUp = Task { [weak self] in await self?.prepareTabs() }
    }

    private var warmUp: Task<Void, Never>?

    /// 처음 여는 탭은 그때 화면을 만드느라 미끄러짐이 늦게 출발한다(시뮬레이터에서 약 0.12초). 대화가 자리 잡은 뒤 한 탭씩 맨 뒤에 잠깐
    /// 붙여 미리 만들어 두면 0.05초 안쪽이 된다. 창에 붙이지 않고 만들면 SwiftUI 가 그리지 않아 효과가 없었다.
    private func prepareTabs() async {
        try? await Task.sleep(for: .milliseconds(900))
        for index in 0..<(tabs.map { controllers(of: $0).count } ?? 0) {
            guard !Task.isCancelled, let tabs, tabs.transitionCoordinator == nil else { return }
            let list = controllers(of: tabs)
            guard index < list.count, let controller = list[index], controller !== tabs.selectedViewController, controller.viewIfLoaded?.window == nil else { continue }
            controller.view.frame = tabs.view.bounds
            tabs.view.insertSubview(controller.view, at: 0)
            controller.view.layoutIfNeeded()
            try? await Task.sleep(for: .milliseconds(60))
            // 그 사이에 대표가 이 탭을 눌렀으면 그대로 둔다.
            if tabs.selectedViewController !== controller, controller.view.superview === tabs.view { controller.view.removeFromSuperview() }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    private func setEdge() {
        // 미는 동안에는 끄지 않는다(끄면 손짓이 끊긴다).
        guard let edge, edge.state != .began, edge.state != .changed else { return }
        edge.isEnabled = edgeEnabled
    }

    @objc private func pan(_ gesture: UIPanGestureRecognizer) {
        let moved = gesture.translation(in: gesture.view).x
        switch gesture.state {
        case .began, .changed: edgeMoved?(moved)
        case .ended: edgeEnded?(moved + gesture.velocity(in: gesture.view).x * 0.2); setEdge()
        case .cancelled, .failed: edgeEnded?(0); setEdge()
        default: break
        }
    }

    /// 화면 왼쪽 끝에서 댄 손가락만 받는다. 나머지 화면의 손짓은 기다리지 않는다.
    /// (UIScreenEdgePanGestureRecognizer 는 스크롤 목록 위에서 시작되지 않아 쓰지 않는다: 12-23 시뮬레이터 확인)
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { touch.location(in: gesture.view).x < 22 }
    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard let pan = gesture as? UIPanGestureRecognizer else { return false }
        let speed = pan.velocity(in: pan.view)
        return speed.x > 0 && speed.x > abs(speed.y)
    }
    /// 대화를 끌어 넘기는 손짓은 이 손짓이 아닌 것이 정해진 뒤에 움직인다(시스템의 뒤로 밀기와 같다).
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
    /// SwiftUI 는 누르는 순간 자기 손짓을 먼저 시작해 이 손짓을 막는다. 함께 가게 해야 밀기가 시작된다.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { !(other is UIPanGestureRecognizer) }

    // MARK: 전환

    func tabBarController(_ tabs: UITabBarController, animationControllerForTransitionFrom from: UIViewController, to: UIViewController)
        -> (any UIViewControllerAnimatedTransitioning)? {
        // 앱을 켜는 덮개가 있는 동안(링크로 켰을 때)에는 미끄러지지 않고 바로 그 화면이 된다.
        guard !UIAccessibility.isReduceMotionEnabled, !LaunchIntro.shared.shown, let a = index(of: from, in: tabs), let b = index(of: to, in: tabs), a != b else { return nil }
        return SecretaryTabSlide(forward: b > a)
    }

    private func index(of controller: UIViewController, in tabs: UITabBarController) -> Int? {
        controllers(of: tabs).firstIndex { $0 === controller }
    }

    /// iOS 18 부터 SwiftUI 는 `tabs` 만 채우고 `viewControllers` 는 비워 둔다.
    private func controllers(of tabs: UITabBarController) -> [UIViewController?] {
        if let list = tabs.viewControllers, !list.isEmpty { return list }
        if #available(iOS 18.0, *) { return tabs.tabs.map(\.viewController) }
        return []
    }

    nonisolated override func responds(to selector: Selector!) -> Bool { super.responds(to: selector) || original?.responds(to: selector) == true }
    nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
        original?.responds(to: selector) == true ? original : super.forwardingTarget(for: selector)
    }
}

/// 이미 시작한 다른 손짓(SwiftUI 의 누르기)이 있어도 막히지 않는 밀기.
private final class SecretaryEdgePan: UIPanGestureRecognizer {
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

/// 두 화면이 나란히 붙어 옆으로 한 폭 움직인다.
private final class SecretaryTabSlide: NSObject, UIViewControllerAnimatedTransitioning {
    let forward: Bool
    init(forward: Bool) { self.forward = forward }
    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval { 0.32 }
    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        guard let from = context.view(forKey: .from), let to = context.view(forKey: .to), let target = context.viewController(forKey: .to) else {
            context.completeTransition(true); return
        }
        let width = context.containerView.bounds.width * (forward ? 1 : -1)
        let final = context.finalFrame(for: target)
        to.frame = final.isEmpty ? context.containerView.bounds : final
        context.containerView.addSubview(to)
        to.transform = CGAffineTransform(translationX: width, y: 0)
        let animator = UIViewPropertyAnimator(duration: transitionDuration(using: context), dampingRatio: 1) {
            from.transform = CGAffineTransform(translationX: -width, y: 0)
            to.transform = .identity
        }
        animator.addCompletion { _ in
            from.transform = .identity; to.transform = .identity
            context.completeTransition(!context.transitionWasCancelled)
        }
        animator.startAnimation()
    }
}

/// 탭 안에서 그 탭을 담은 UITabBarController 를 찾아 이어 준다.
struct SecretaryTabLink: UIViewControllerRepresentable {
    let driver: SecretaryTabDriver
    final class Probe: UIViewController {
        var driver: SecretaryTabDriver?
        override func loadView() { view = UIView(); view.isUserInteractionEnabled = false; view.backgroundColor = .clear }
        override func didMove(toParent parent: UIViewController?) { super.didMove(toParent: parent); link() }
        override func viewWillAppear(_ animated: Bool) { super.viewWillAppear(animated); link() }
        func link() { if let tabs = tabBarController { driver?.attach(tabs) } }
    }
    func makeUIViewController(context: Context) -> Probe { let probe = Probe(); probe.driver = driver; return probe }
    func updateUIViewController(_ probe: Probe, context: Context) { probe.driver = driver; probe.link() }
}
#endif
