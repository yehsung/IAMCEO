#if DEBUG
import QuartzCore
import SwiftUI
import os
#if os(macOS)
import AppKit

/// `--panel-cycle`·`--chat-scroll-cycle` 이 쓰는 재는 장치. 주 스레드가 늦은 것만 잰다.
@MainActor final class MotionMeter: NSObject {
    static let shared = MotionMeter()
    static let enabled = LaunchOptions.arguments.contains("--motion-meter")
    private let signposter = OSSignposter(subsystem: "IAMCEO", category: .pointsOfInterest)
    private var interval: OSSignpostIntervalState?
    private var link: CADisplayLink?
    private var name = "", asked: CFTimeInterval = 0, first: CFTimeInterval = 0, last: CFTimeInterval = 0
    private var longest: CFTimeInterval = 0, late: CFTimeInterval = 0, frames = 0, missed = 0, cpu: Double = 0
    /// 누른 때, 움직임을 시작한 때, 그 뒤 첫 프레임.
    private var pressedAt: CFTimeInterval = 0, movedAt: CFTimeInterval = 0, movedFrame: CFTimeInterval = 0
    /// 대화를 실제로 옮긴 거리. 맨 아래 따라가기에 되돌려졌으면 넘긴 거리보다 훨씬 짧다.
    private var scrolled: (from: CGFloat, view: NSScrollView)?
    /// 견본이 프레임마다 할 일(대화 넘기기).
    var step: ((CFTimeInterval) -> Void)?

    func begin(_ name: String, in view: NSView?) {
        guard Self.enabled, let view = view ?? NSApp.windows.first(where: { $0.isVisible })?.contentView else { return }
        end()
        let now = CACurrentMediaTime()
        // 누른 때부터 잰다. 화면을 다시 셈하는 앞부분도 기다림이다.
        self.name = name; asked = pressedAt > 0 && now - pressedAt < 1 ? pressedAt : now; first = 0; last = 0
        pressedAt = 0; movedAt = 0; movedFrame = 0
        longest = 0; late = 0; frames = 0; missed = 0; cpu = Self.cpuTime()
        interval = signposter.beginInterval("motion")
        let link = view.displayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func pressed() { if Self.enabled { pressedAt = CACurrentMediaTime() } }
    func moved() { if interval != nil, movedAt == 0 { movedAt = CACurrentMediaTime() } }

    /// 대화를 그 빠르기로 넘긴다(음수면 위로). 보이는 스크롤 가운데 내용이 가장 긴 것이 대화다.
    func scrollChat(pointsPerSecond: CGFloat) {
        guard let content = NSApp.windows.first(where: { $0.isVisible && $0.identifier?.rawValue == "IAMCEO.MainWindow" })?.contentView else { return }
        func scrolls(in view: NSView) -> [NSScrollView] { (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrolls(in:)) }
        guard let chat = scrolls(in: content).max(by: { ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0) }) else { return }
        begin("chat-scroll", in: chat)
        scrolled = (chat.contentView.bounds.minY, chat)
        step = { [weak chat] time in
            guard let chat, let document = chat.documentView else { return }
            // 손으로 넘기는 것으로 알린다. 그러지 않으면 맨 아래 따라가기가 되돌려 그 다툼을 재게 된다.
            NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: chat)
            let clip = chat.contentView
            let next = min(max(0, clip.bounds.minY + pointsPerSecond * CGFloat(time)), max(0, document.frame.height - clip.bounds.height))
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: next))
            chat.reflectScrolledClipView(clip)
        }
    }

    @objc private func tick(_ link: CADisplayLink) {
        if last > 0 {
            let gap = link.timestamp - last
            longest = max(longest, gap)
            late += max(0, gap - link.duration * 1.5)
            missed += max(0, Int((gap / link.duration).rounded()) - 1)
            frames += 1
        } else { first = link.timestamp }
        if movedAt > 0, movedFrame == 0, link.timestamp >= movedAt { movedFrame = link.timestamp }
        last = link.timestamp
        step?(link.duration)
    }

    func end() {
        guard let interval else { return }
        signposter.endInterval("motion", interval)
        self.interval = nil; link?.invalidate(); link = nil; step = nil
        let time = max(last - first, 0.001)
        let distance = scrolled.map { String(format: " moved=%.0fpt", $0.view.contentView.bounds.minY - $0.from) } ?? ""
        scrolled = nil
        // 움직임이 시작되지 않았으면(탭 바꾸기, 동작 줄이기) 첫 프레임까지.
        let start = (movedFrame > 0 ? movedFrame : first) - asked
        NSLog("[MOTION] %@ start=%.1fms frames=%d missed=%d longest=%.1fms late=%.2fms/s cpu=%.0f%%%@",
              name, start * 1000, frames, missed, longest * 1000, late * 1000 / time, (Self.cpuTime() - cpu) / time * 100, distance)
    }

    // 견본. 이 파일만 옛 판에 얹어도 돌게 Router 의 go 말고는 앱의 것을 쓰지 않는다(앞뒤 재기).

    /// 대화를 2초 위로, 2초 아래로 넘긴다. 칸이 없는 화면에서도 잰다.
    static func cycleChat(_ count: Int) async {
        for _ in 0..<count {
            for step in [-1.0, 1.0] {
                shared.scrollChat(pointsPerSecond: 2400 * step)
                if shared.interval == nil { NSLog("[MOTION] skipped scroll: no chat or no --motion-meter") }
                try? await Task.sleep(for: .seconds(2))
                shared.end()
            }
        }
        NSLog("[MOTION] done scroll")
    }
    /// 칸이 없는 화면에서 탭을 바꾸며 잰다.
    static func cycleTabs(_ router: Router, count: Int, every step: Duration) async {
        let tabs: [Destination] = [.home, .inbox, .files, .team, .chat]
        for turn in 0..<count {
            let tab = tabs[turn % tabs.count]
            shared.pressed()
            shared.begin("tab-\(tab.rawValue)", in: nil)
            router.go(tab)
            try? await Task.sleep(for: step)
            shared.end()
        }
        NSLog("[MOTION] done tabs=%@", router.destination.rawValue)
    }

    /// 이 앱이 지금까지 쓴 CPU 시간(초).
    private static func cpuTime() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        func seconds(_ time: timeval) -> Double { Double(time.tv_sec) + Double(time.tv_usec) / 1_000_000 }
        return seconds(usage.ru_utime) + seconds(usage.ru_stime)
    }
}
#endif
#endif
