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
    /// 견본이 프레임마다 할 일(대화 넘기기).
    var step: ((CFTimeInterval) -> Void)?

    func begin(_ name: String, in view: NSView?) {
        guard Self.enabled, let view = view ?? NSApp.windows.first(where: { $0.isVisible })?.contentView else { return }
        end()
        self.name = name; asked = CACurrentMediaTime(); first = 0; last = 0
        longest = 0; late = 0; frames = 0; missed = 0; cpu = Self.cpuTime()
        interval = signposter.beginInterval("motion")
        let link = view.displayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// 대화를 그 빠르기로 넘긴다(음수면 위로). 보이는 스크롤 가운데 내용이 가장 긴 것이 대화다.
    func scrollChat(pointsPerSecond: CGFloat) {
        guard let content = NSApp.windows.first(where: { $0.isVisible && $0.identifier?.rawValue == "IAMCEO.MainWindow" })?.contentView else { return }
        func scrolls(in view: NSView) -> [NSScrollView] { (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrolls(in:)) }
        guard let chat = scrolls(in: content).max(by: { ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0) }) else { return }
        begin("chat-scroll", in: chat)
        step = { [weak chat] time in
            guard let chat, let document = chat.documentView else { return }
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
        last = link.timestamp
        step?(link.duration)
    }

    func end() {
        guard let interval else { return }
        signposter.endInterval("motion", interval)
        self.interval = nil; link?.invalidate(); link = nil; step = nil
        let time = max(last - first, 0.001)
        NSLog("[MOTION] %@ start=%.1fms frames=%d missed=%d longest=%.1fms late=%.2fms/s cpu=%.0f%%",
              name, (first - asked) * 1000, frames, missed, longest * 1000, late * 1000 / time, (Self.cpuTime() - cpu) / time * 100)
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
