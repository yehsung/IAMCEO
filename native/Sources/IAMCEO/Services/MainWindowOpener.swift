#if os(macOS)
import AppKit

/// 메뉴와 알림이 주 창을 앞으로 부르는 길. 설정 창이 떠 있는지와 상관없이 되고, 닫혔으면 새로 연다.
@MainActor final class MainWindowOpener {
    static let shared = MainWindowOpener()
    static let identifier = NSUserInterfaceItemIdentifier("IAMCEO.MainWindow")
    private struct Entry { weak var window: NSWindow? }
    private var entries: [Entry] = []
    private var open: (() -> Void)?
    private var observers: [any NSObjectProtocol] = []
    private let center: NotificationCenter
    private let present: (NSWindow) -> Void

    init(center: NotificationCenter = .default, present: @escaping (NSWindow) -> Void = { window in
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }) { self.center = center; self.present = present }

    /// 창이 하나도 없어도 살아 있는 메뉴가 여는 법을 맡긴다. 여러 번 불러도 처음 것만 쓴다.
    func install(open: @escaping () -> Void) {
        guard self.open == nil else { return }
        self.open = open
        observers = [
            center.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { [weak self] note in
                guard let window = note.object as? NSWindow else { return }
                MainActor.assumeIsolated { self?.forget(window) }
            },
            center.addObserver(forName: NSWindow.didBecomeMainNotification, object: nil, queue: .main) { [weak self] note in
                guard let window = note.object as? NSWindow else { return }
                MainActor.assumeIsolated { if window.identifier == Self.identifier { self?.adopt(window) } }
            }
        ]
    }

    /// 떠 있는(접어 둔 것도) 주 창. 닫힌 창은 치지 않는다.
    var window: NSWindow? { entries.last { $0.window != nil }?.window }
    func adopt(_ window: NSWindow) { forget(window); entries.append(Entry(window: window)) }
    private func forget(_ window: NSWindow) { entries.removeAll { $0.window == nil || $0.window === window } }

    func show() {
        if let window { present(window) } else if let open { open(); NSApp?.activate(ignoringOtherApps: true) }
    }
}
#endif
