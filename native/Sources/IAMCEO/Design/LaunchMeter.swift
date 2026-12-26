#if DEBUG && os(iOS)
import QuartzCore
import SwiftUI
import UIKit

/// 앱을 켤 때를 재는 장치(`--launch-meter`). 때는 모두 프로세스가 생긴 때부터의 밀리초다. 주 스레드가 늦은 것만 재므로 그리기 쪽의 끊김은 녹화로 본다.
@MainActor final class LaunchMeter: NSObject {
    static let enabled = LaunchOptions.arguments.contains("--launch-meter")
    private static let shared = LaunchMeter()
    /// 재는 길이(초).
    private static let span: Double = 3

    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0, first: CFTimeInterval = 0
    private var gaps: [(at: Double, length: Double)] = []
    private var seen: Set<String> = []
    private var calm = LaunchCalm()
    /// 첫 화면에 보일 것이 왔는가.
    private var placed: () -> Bool = { false }

    private static func since(_ time: CFTimeInterval) -> Double { (time - LaunchClock.born) * 1000 }

    private static func say(_ text: String) { fputs("[LAUNCH] \(text)\n", stderr) }

    /// 처음 한 번만 적는다.
    static func mark(_ name: String, at time: CFTimeInterval = CACurrentMediaTime()) {
        guard enabled, shared.seen.insert(name).inserted else { return }
        say(String(format: "%@ %.0f", name, since(time)))
    }

    static func start(placed: @escaping () -> Bool) {
        guard enabled, shared.link == nil else { return }
        mark("window")
        shared.placed = placed
        let link = CADisplayLink(target: shared, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        shared.link = link
    }

    @objc private func tick(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        guard last > 0 else { first = now; last = now; Self.mark("first-frame"); return }
        let gap = now - last
        if gap > 0.025 { gaps.append((Self.since(last), gap * 1000)) }
        last = now
        // 보일 것이 놓이고 주 스레드가 한가해진 때. 움직임이 없다면 이때부터 누를 수 있다.
        calm.tick(placed: placed(), gap: gap, frame: link.duration)
        if calm.settled { Self.mark("settled") }
        guard now - first > Self.span else { return }
        link.invalidate(); self.link = nil
        let early = gaps.filter { $0.at < Self.since(first) + 1000 }
        Self.say("gaps " + gaps.map { String(format: "%.0f+%.0f", $0.at, $0.length) }.joined(separator: " "))
        Self.say(String(format: "first-second longest=%.0f late=%.0f", early.map(\.length).max() ?? 0, early.map { $0.length - 16.7 }.reduce(0, +)))
        Self.say("done")
    }
}

/// 화면이 다 놓였는가: 보일 것이 온 뒤로 주 스레드가 밀리지 않은 프레임이 잇달아 둘이면 그렇다고 본다.
struct LaunchCalm: Equatable {
    static let needed = 2
    private(set) var frames = 0
    /// `gap` 은 앞 프레임과의 사이, `frame` 은 한 프레임의 길이(초).
    mutating func tick(placed: Bool, gap: Double, frame: Double) {
        frames = placed && gap <= max(frame, 1.0 / 60) * 1.6 ? frames + 1 : 0
    }
    var settled: Bool { frames >= Self.needed }
}

/// 시작 화면을 재는 자리. 창의 뿌리에 붙인다.
struct LaunchMeterHooks: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        content
            .onAppear { LaunchMeter.start { store.launchPlaced(head: true) } }
            .onChange(of: store.bootstrap != nil, initial: true) { _, shown in if shown { LaunchMeter.mark(store.lastSeen != nil ? "last-seen" : "live") } }
            .onChange(of: store.connectionStatus == .connected, initial: true) { _, on in if on { LaunchMeter.mark("connected") } }
    }
}
#endif
