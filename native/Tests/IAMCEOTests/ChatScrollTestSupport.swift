import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 대화 목록 스크롤 시험의 공용 도우미(0.3.1: ChatThreadScrollTests 의 private 도우미를 옮겨 함께 쓴다).

/// 화면이 보고한 행 위치(ChatMessageFramesKey). 대화 목록의 좌표(스크롤 뷰의 보이는 영역 위 끝이 0)다.
@MainActor final class ChatFrames { var value: [String: CGRect] = [:] }

enum ChatScrollProbe {
    static func rowID(_ id: String) -> String { "m:" + Data(id.utf8).base64EncodedString() }

    /// 화면(대화 목록) 안에 들어온 글 행. 맨 아래 표시(history-bottom)의 아래 끝이 보이는 영역의 아래 끝이다(맨 아래에 붙어 있을 때).
    static func visibleRows(_ frames: [String: CGRect]) -> [String: CGRect] {
        guard let bottom = frames["history-bottom"]?.maxY, bottom > 0 else { return [:] }
        return frames.filter { id, frame in id.hasPrefix("m:") && frame.height > 0 && frame.maxY > 1 && frame.minY < bottom - 1 }
    }

    /// 그 행이 실제 보이는 자리(0..viewport)에 걸쳐 있는가.
    static func shows(_ id: String, frames: [String: CGRect], viewport: CGFloat) -> Bool {
        guard let frame = frames[id], frame.height > 0 else { return false }
        return frame.maxY > 1 && frame.minY < viewport - 1
    }
}

/// 시험에서 SwiftUI 화면을 실제 창에 띄운다(LazyVStack 의 배치와 스크롤은 창 안에서만 돈다).
@MainActor
final class HostWindow {
    #if os(macOS)
    private let window: NSWindow
    private let hosting: NSView
    init<V: View>(_ view: V, size: CGSize) {
        hosting = NSHostingView(rootView: view)
        window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = hosting
        window.orderFront(nil)
    }
    func layout() { hosting.layoutSubtreeIfNeeded() }
    func close() { window.orderOut(nil); window.contentView = nil }
    /// 창 크기를 바꾼다(Mac 요청판 칸 여닫기처럼 대화 너비가 바뀌는 경우).
    func resize(to size: CGSize) { window.setContentSize(size); layout() }
    /// 대화 목록 스크롤 뷰의 보이는 높이. 대화 안에 넣은 위치 탐지기(ChatScrollProbeView)의 가장 가까운 스크롤 뷰다.
    func chatViewport() -> CGFloat? {
        var probes: [NSView] = []
        func walk(_ view: NSView) {
            if view is ChatScrollProbeView { probes.append(view) }
            view.subviews.forEach(walk)
        }
        walk(hosting)
        for probe in probes.reversed() {
            var ancestor = probe.superview
            while let view = ancestor {
                if let scroll = view as? NSScrollView { return scroll.frame.height }
                ancestor = view.superview
            }
        }
        return nil
    }
    #else
    private let window: UIWindow
    init<V: View>(_ view: V, size: CGSize) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(origin: .zero, size: size)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
    }
    func layout() { window.layoutIfNeeded() }
    func close() { window.isHidden = true; window.rootViewController = nil }
    func resize(to size: CGSize) { window.frame = CGRect(origin: .zero, size: size); layout() }
    func chatViewport() -> CGFloat? {
        var probes: [UIView] = []
        func walk(_ view: UIView) {
            if view is ChatScrollProbeView { probes.append(view) }
            view.subviews.forEach(walk)
        }
        walk(window)
        for probe in probes.reversed() {
            var ancestor = probe.superview
            while let view = ancestor {
                if let scroll = view as? UIScrollView { return scroll.frame.height }
                ancestor = view.superview
            }
        }
        return nil
    }
    #endif
}

/// 대화 화면 한 장: 창, 위치 보고, 그리고 '지금 그려져 있는가' 판정.
@MainActor
struct ChatScreen {
    let window: HostWindow
    let frames: ChatFrames

    /// 마지막 행(또는 그 아래 답 줄)이 보이는 자리에 있고, 빈 화면(보이는 자리에 글 행·답 줄 없음)이 아니다.
    func drawn(lastRowID: String) -> Bool {
        window.layout()
        guard let viewport = window.chatViewport(), viewport > 0 else { return false }
        let value = frames.value
        let last = ChatScrollProbe.shows(lastRowID, frames: value, viewport: viewport)
            || ChatScrollProbe.shows(ChatThreadLayout.replyLineRow, frames: value, viewport: viewport) && value[lastRowID] != nil
        return last && !ChatThreadLayout.isBlank(frames: value, viewportHeight: viewport, hasRows: true)
    }

    /// 실패 기록용 요약: 보이는 글 행 수, 맨 아래 표시의 아래 끝, 보이는 높이, 마지막 행 위치.
    func describe(lastRowID: String) -> String {
        let viewport = window.chatViewport() ?? -1
        let value = frames.value
        let visible = value.filter { id, frame in id.hasPrefix("m:") && frame.maxY > 0 && frame.minY < viewport }.count
        let rows = value.keys.filter { $0.hasPrefix("m:") }.count
        return "viewport=\(Int(viewport)) visibleRows=\(visible) reportedRows=\(rows) bottomMaxY=\(value["history-bottom"].map { Int($0.maxY) } ?? -1) "
            + "last=\(value[lastRowID].map { "\(Int($0.minY))..\(Int($0.maxY))" } ?? "nil") reply=\(value[ChatThreadLayout.replyLineRow].map { "\(Int($0.minY))..\(Int($0.maxY))" } ?? "nil") "
            + "blank=\(ChatThreadLayout.isBlank(frames: value, viewportHeight: viewport, hasRows: true))"
    }

    /// 마지막 행이 보일 때까지(기한 안) 기다린 뒤, 한 번 보이는 것으로 끝내지 않고 그 뒤 duration 동안 여러 번 다시 봐서
    /// 늦게 비는 것도 잡는다. 실패하면 그 순간의 요약을 남긴다.
    @discardableResult
    func assertStaysDrawn(lastRowID: String, within timeout: Duration = .seconds(8), for duration: Duration = .milliseconds(1500),
                          _ label: String, file: StaticString = #filePath, line: UInt = #line) async -> Bool {
        let shown = await pollUntil("\(label): 마지막 글이 맨 아래에 보인다", timeout: timeout, file: file, line: line) { drawn(lastRowID: lastRowID) }
        guard shown else {
            XCTFail("\(label): \(describe(lastRowID: lastRowID))", file: file, line: line)
            return false
        }
        let deadline = ContinuousClock.now + duration
        while ContinuousClock.now < deadline {
            if !drawn(lastRowID: lastRowID) {
                XCTFail("\(label): 보였다가 비었다 \(describe(lastRowID: lastRowID))", file: file, line: line)
                return false
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return true
    }
}
