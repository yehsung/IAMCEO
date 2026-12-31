#if os(macOS)
import AppKit
import SwiftUI

/// 이 화면이 놓인 창이 전체 화면인지 알려 준다. 전체 화면이 되면 창 단추 셋이 숨어 막대의 왼쪽이 빈다.
/// 들어갈 때는 움직임이 시작하기 전에, 나올 때도 단추가 돌아오기 전에 바꾼다.
struct WindowFullScreenReader: NSViewRepresentable {
    @Binding var fullScreen: Bool

    func makeNSView(context: Context) -> Probe { Probe { fullScreen = $0 } }
    func updateNSView(_ view: Probe, context: Context) { view.report = { fullScreen = $0 } }

    final class Probe: NSView {
        var report: (Bool) -> Void
        private var last: Bool?

        init(report: @escaping (Bool) -> Void) { self.report = report; super.init(frame: .zero) }
        required init?(coder: NSCoder) { return nil }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let center = NotificationCenter.default
            center.removeObserver(self)
            guard let window else { return }
            center.addObserver(self, selector: #selector(entering), name: NSWindow.willEnterFullScreenNotification, object: window)
            center.addObserver(self, selector: #selector(leaving), name: NSWindow.willExitFullScreenNotification, object: window)
            // 들어가거나 나오다 만 때(다른 창이 끼어든 때)에도 끝 모습에 맞춘다.
            center.addObserver(self, selector: #selector(settled), name: NSWindow.didEnterFullScreenNotification, object: window)
            center.addObserver(self, selector: #selector(settled), name: NSWindow.didExitFullScreenNotification, object: window)
            DispatchQueue.main.async { [weak self] in self?.settled() }
        }

        @objc private func entering() {
            tell(true)
            // 들어가다 만 때(다른 앱이 앞에 있을 때 등)에는 '들어갔다'도 '나왔다'도 오지 않는다. 움직임이 끝났을 때쯤 창의 실제 모습에 맞춘다.
            NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(settled), object: nil)
            perform(#selector(settled), with: nil, afterDelay: Self.entryCheck, inModes: [.common])
        }
        static let entryCheck: TimeInterval = 2
        @objc private func leaving() { tell(false) }
        @objc private func settled() {
            guard let window else { return }
            #if DEBUG
            // 사진 찍기: `--as-full-screen` 은 화면을 차지하지 않고 전체 화면일 때의 배치만 흉내 낸다(창 단추를 숨긴다).
            if LaunchOptions.arguments.contains("--as-full-screen") {
                for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { window.standardWindowButton(kind)?.isHidden = true }
                return tell(true)
            }
            #endif
            tell(window.styleMask.contains(.fullScreen))
        }

        private func tell(_ now: Bool) {
            guard now != last else { return }
            last = now
            // 막대 아래의 검은 선은 전체 화면에서만 그어진다. 창일 때는 시스템에 맡긴 그대로 둔다.
            window?.titlebarSeparatorStyle = now ? .none : .automatic
            report(now)
        }
    }
}
#endif
