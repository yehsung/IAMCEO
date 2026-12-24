import Foundation
import Observation
import SwiftUI
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 0.4.0: 비서 대화 안의 긴 승인 카드에서 '허용'을 누르면 화면이 멈추던 문제.
/// 실제 대화 화면(ChatView)을 창에 띄우고 단추를 누른 뒤, 메인 스레드가 비는지와 대화 목록이 배치를 그치는지를 본다.
/// 0.3.4 코드에서도 그대로 컴파일된다(고치기 전 코드에서 실패하는지 견주려고 새 이름을 쓰지 않는다).
@MainActor
final class ApprovalFreezeTests: XCTestCase {
    /// 단추를 누른 뒤 1초가 지나면 목록은 멈춰 있어야 한다. 그 뒤 2초 동안 봐주는 위치 보고·대화 기록 쓰기 수.
    static let quietLimit = 3
    /// 메인 스레드가 한 번에 막혀도 되는 시간. 시험 기계가 바빠도 넘지 않게 넉넉히 둔다.
    static let gapLimit: Duration = .milliseconds(500)
    /// 고른 뒤 확인 단추로 바뀌며 커져도 되는 높이. 화면 글을 다 펼치면 iPhone 폭에서 1,000pt 넘게 커진다.
    static let growthLimit: CGFloat = 160

    override func setUp() async throws { ApprovalPress.enable() }

    func testAllowInAShortChatDoesNotFreeze() async throws { try await pressAndWatch("허용", history: 0) }
    func testAllowInALongChatDoesNotFreeze() async throws { try await pressAndWatch("허용", history: 150) }
    func testAllowWithLargeTextDoesNotFreeze() async throws { try await pressAndWatch("허용", history: 40, type: .xxLarge) }
    /// 견줌: '거절'은 예전에도 글을 펼치지 않았다. 고치기 전 코드에서 이것만 통과하면 펼침이 방아쇠다.
    func testDenyIsTheControl() async throws { try await pressAndWatch("거절", history: 150) }

    /// 대화 목록 안의 카드는 고를 때 높이가 크게 바뀌지 않는다.
    func testAllowKeepsTheRowHeight() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        let before = try XCTUnwrap(bench.rowHeight)
        try await bench.press("허용")
        try await Task.sleep(for: .seconds(1))
        let after = try XCTUnwrap(bench.rowHeight)
        print("[승인 카드] 행 높이 \(Int(before)) → \(Int(after))")
        XCTAssertLessThan(abs(after - before), Self.growthLimit, "행 높이 \(Int(before)) → \(Int(after))")
    }

    /// 결재함과 답 시트의 모양은 그대로다: 허용을 고르면 접힌 글이 모두 펼쳐진다.
    func testPanelOutsideTheChatStillUnfolds() async throws {
        let raw = SampleSecretaryWorkspace.longApprovalCard(base: ["projectId": "p", "status": "open"], now: Date(), language: .ko)
        let decision = try JSONDecoder().decode(Decision.self, from: JSONSerialization.data(withJSONObject: raw))
        let card = try XCTUnwrap(PermissionCardInfo(decision))
        let pick = ApprovalPick(), probes = ChatFrames()
        let window = HostWindow(ApprovalPanelHost(decision: decision, card: card, pick: pick)
            .environment(Router(destination: .inbox)).environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }, size: CGSize(width: 402, height: 874))
        defer { window.close() }
        func height() -> CGFloat { window.layout(); return probes.value["permission.log"]?.height ?? 0 }
        let folded = await pollUntil("접힌 로그 칸") { height() > 100 && probes.value["permission.log.toggle"] != nil }
        XCTAssertTrue(folded)
        let before = height()
        pick.choice = "opt1"
        let unfolded = await pollUntil("모두 펼침", timeout: .seconds(3)) { height() > before + 300 }
        XCTAssertTrue(unfolded, "높이 \(before) → \(height())")
    }

    private func pressAndWatch(_ label: String, history: Int, type: DynamicTypeSize = .large, file: StaticString = #filePath, line: UInt = #line) async throws {
        let bench = try await ApprovalBench.open(history: history, type: type)
        defer { bench.close() }
        // 단추는 재기 전에 찾아 둔다. 찾기는 메인 스레드에서 접근성 요소를 모두 만들고 훑으므로, 재는 동안 하면 그 시간이 '막힘'으로 섞인다.
        let seeking = ContinuousClock.now
        _ = try await bench.locate(label)
        let sought = seeking.duration(to: .now)
        try await bench.rest()
        let button = try await bench.locate(label)
        bench.gap.start()
        defer { bench.gap.stop() }
        try await Task.sleep(for: .milliseconds(100))
        let start = bench.count
        XCTAssertTrue(ApprovalPress.press(button), "'\(label)' 누르기를 단추가 받지 않았다(시험 도구의 문제)", file: file, line: line)
        try await Task.sleep(for: .seconds(1))
        let settled = bench.count
        try await Task.sleep(for: .seconds(2))
        let end = bench.count
        let worst = bench.gap.worst
        print("[승인 멈춤] '\(label)' 지난 글 \(history) \(type): 1초 안 위치 보고 \(settled.reports - start.reports)·쓰기 \(settled.writes - start.writes), "
            + "그 뒤 2초 보고 \(end.reports - settled.reports)·쓰기 \(end.writes - settled.writes), 메인 스레드 가장 길게 막힘 \(worst) (단추 찾기 \(sought)는 넣지 않음)")
        XCTAssertNil(bench.button(label), "'\(label)'을 누르면 확인 단추로 바뀐다", file: file, line: line)
        XCTAssertLessThanOrEqual(end.reports - settled.reports, Self.quietLimit, "누른 지 1초 뒤에도 목록이 배치를 되풀이한다", file: file, line: line)
        XCTAssertLessThanOrEqual(end.writes - settled.writes, Self.quietLimit, "누른 지 1초 뒤에도 대화 기록 쓰기가 이어진다", file: file, line: line)
        XCTAssertLessThan(worst, Self.gapLimit, "메인 스레드가 막혔다", file: file, line: line)
        XCTAssertTrue(bench.screen.drawn(lastRowID: bench.row), "카드가 보인다: \(bench.screen.describe(lastRowID: bench.row))", file: file, line: line)
    }
}

// MARK: - 시험대

@MainActor @Observable final class ApprovalPick { var choice: String?; var note = "" }

private struct ApprovalPanelHost: View {
    let decision: Decision
    let card: PermissionCardInfo
    @Bindable var pick: ApprovalPick
    var body: some View {
        ScrollView {
            VStack { ToolPermissionPanel(decision: decision, card: card, choice: $pick.choice, note: $pick.note, busy: false, locked: false) { _ in } }.padding()
        }
    }
}

/// 긴 승인 카드가 맨 끝에 있는 비서 대화 한 장.
@MainActor
final class ApprovalBench {
    struct Count { var reports = 0; var writes = 0 }
    private(set) var count = Count()
    let gap = MainThreadGap()
    let store: AppStore
    let router: Router
    let screen: ChatScreen
    let row = ChatScrollProbe.rowID(SampleSecretaryWorkspace.longApprovalMessageID)
    var rowHeight: CGFloat? { screen.window.layout(); return screen.frames.value[row]?.height }

    private init(store: AppStore, router: Router, type: DynamicTypeSize) {
        self.store = store; self.router = router
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let frames = ChatFrames(), box = ReportBox()
        let view = ChatView()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.dynamicTypeSize, type)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value; box.report() } }
        screen = ChatScreen(window: HostWindow(view, size: size), frames: frames)
        box.report = { [weak self] in self?.count.reports += 1 }
        watchWrites()
    }

    static func open(history: Int, type: DynamicTypeSize = .large) async throws -> ApprovalBench {
        SampleSecretaryWorkspace.showsLongApproval = true; SampleSecretaryWorkspace.longApprovalHistory = history
        defer { SampleSecretaryWorkspace.showsLongApproval = false; SampleSecretaryWorkspace.longApprovalHistory = 0 }
        let store = AppStore(demo: true)
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .seconds(600)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        store.serverSecretaryChat = true
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let bench = ApprovalBench(store: store, router: router, type: type)
        guard await bench.screen.assertStaysDrawn(lastRowID: bench.row, "긴 승인 카드") else { bench.close(); throw TestDeadlineError.expired }
        // 여는 동안의 배치가 다 끝난 뒤부터 잰다.
        try await bench.rest()
        return bench
    }

    /// 위치 보고가 0.5초 동안 하나도 없을 때까지 기다린다(10초까지).
    func rest() async throws {
        var last = -1
        for _ in 0..<20 where last != count.reports { last = count.reports; try await Task.sleep(for: .milliseconds(500)) }
    }

    func close() { gap.stop(); screen.window.close(); store.prepareForReplacement() }

    /// 이름이 꼭 맞는 단추를 찾는다(접근성 요소). 앱에 시험용 길을 두지 않는다.
    func button(_ label: String) -> ApprovalPress.Element? { screen.window.layout(); return ApprovalPress.find(label) }

    func press(_ label: String) async throws {
        let found = try await locate(label)
        XCTAssertTrue(ApprovalPress.press(found), "'\(label)' 누르기를 단추가 받지 않았다(시험 도구의 문제)")
    }

    func locate(_ label: String) async throws -> ApprovalPress.Element {
        var found: ApprovalPress.Element?
        let seen = await pollUntil("'\(label)' 단추를 접근성 요소에서 찾음(못 찾으면 멈춤이 아니라 시험 도구의 문제)", timeout: .seconds(8), every: .milliseconds(100)) {
            found = button(label); return found != nil
        }
        guard seen, let found else { throw TestDeadlineError.expired }
        // 막 나타난 확인 단추는 0.35초 동안 누름을 받지 않는다(ConfirmHold). 사람이 읽고 누르는 만큼 기다린다.
        try await Task.sleep(for: .milliseconds(400))
        return found
    }

    /// 대화 기록(관찰되는 값)이 고쳐질 때마다 센다. 이 쓰기가 대화 몸체를 다시 계산시킨다.
    private func watchWrites() {
        withObservationTracking { _ = store.history?.pinnedToBottom } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.count.writes += 1
                self.watchWrites()
            }
        }
    }
    @MainActor private final class ReportBox { var report: () -> Void = {} }
}

/// 배경 스레드가 10ms 마다 메인 스레드에 일을 하나 넣고, 돌아오기까지 가장 오래 걸린 시간을 적는다.
/// 메인 스레드가 아주 멈추면 시험이 끝나지 않으므로, giveUp 을 넘기면 까닭을 남기고 프로세스를 끝낸다(그 시험은 실패로 적힌다).
final class MainThreadGap: @unchecked Sendable {
    private let lock = NSLock()
    private let giveUp: Duration
    private var sent: ContinuousClock.Instant?
    private var longest: Duration = .zero
    private var running = false

    init(giveUp: Duration = .seconds(20)) { self.giveUp = giveUp }
    var worst: Duration { lock.withLock { longest } }

    func start() {
        lock.withLock { running = true; longest = .zero; sent = nil }
        Thread.detachNewThread { [self] in
            while lock.withLock({ running }) { beat(); Thread.sleep(forTimeInterval: 0.01) }
        }
    }
    func stop() { lock.withLock { running = false } }

    private func beat() {
        let waiting: Duration? = lock.withLock {
            guard let sent else { self.sent = .now; return nil }
            let age = sent.duration(to: .now)
            longest = max(longest, age)
            return age
        }
        guard let waiting else {
            DispatchQueue.main.async { [self] in
                lock.withLock {
                    if let sent { longest = max(longest, sent.duration(to: .now)) }
                    sent = nil
                }
            }
            return
        }
        if waiting > giveUp {
            FileHandle.standardError.write(Data("[승인 멈춤] 메인 스레드가 \(giveUp) 넘게 돌아오지 않아 시험을 끝냅니다\n".utf8))
            abort()
        }
    }
}

/// 실제 화면의 단추를 접근성 길로 누른다(VoiceOver 의 '활성화'와 같다).
@MainActor
enum ApprovalPress {
    #if os(macOS)
    typealias Element = NSObject

    /// SwiftUI 는 보조 기술이 앱을 읽을 때만 접근성 요소를 만든다. 시험 프로세스에서만 그 표시를 켠다.
    static func enable() {
        let set = NSSelectorFromString("accessibilitySetValue:forAttribute:")
        guard NSApplication.shared.responds(to: set) else { return }
        NSApplication.shared.perform(set, with: NSNumber(value: true), with: "AXEnhancedUserInterface")
    }

    /// SwiftUI 의 접근성 요소(AccessibilityNode)는 NSAccessibilityProtocol 을 따른다고 밝히지 않아, 이름으로 물어본다.
    static func find(_ label: String) -> Element? {
        func ask(_ item: NSObject, _ name: String) -> Any? {
            let selector = NSSelectorFromString(name)
            return item.responds(to: selector) ? item.perform(selector)?.takeUnretainedValue() : nil
        }
        for window in NSApp.windows.reversed() where window.isVisible {
            guard let root = window.contentView else { continue }
            var queue: [NSObject] = [root], seen = Set<ObjectIdentifier>()
            while !queue.isEmpty {
                let item = queue.removeFirst()
                guard seen.insert(ObjectIdentifier(item)).inserted else { continue }
                if ask(item, "accessibilityRole") as? String == "AXButton", [ask(item, "accessibilityLabel") as? String, ask(item, "accessibilityTitle") as? String].contains(label) { return item }
                queue += (ask(item, "accessibilityChildren") as? [Any] ?? []).compactMap { $0 as? NSObject }
                if let view = item as? NSView { queue += view.subviews }
            }
        }
        return nil
    }
    static func press(_ element: Element) -> Bool {
        let selector = NSSelectorFromString("accessibilityPerformPress")
        guard element.responds(to: selector) else { return false }
        _ = element.perform(selector)
        return true
    }
    #else
    typealias Element = NSObject

    /// SwiftUI 는 접근성 자동화가 켜져 있을 때만 접근성 요소를 만든다. 시뮬레이터의 접근성 스위치를 켠다(시험 전용).
    static func enable() {
        let root = ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? ""
        guard let library = dlopen(root + "/usr/lib/libAccessibility.dylib", RTLD_NOW), let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return }
        typealias Switch = @convention(c) (Int32) -> Void
        unsafeBitCast(symbol, to: Switch.self)(1)
    }

    static func find(_ label: String) -> Element? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).filter { !$0.isHidden }
        for window in windows.reversed() {
            var queue: [NSObject] = [window], seen = Set<ObjectIdentifier>()
            while !queue.isEmpty {
                let item = queue.removeFirst()
                guard seen.insert(ObjectIdentifier(item)).inserted else { continue }
                if item.accessibilityTraits.contains(.button), item.accessibilityLabel == label { return item }
                if let listed = item.accessibilityElements { queue += listed.compactMap { $0 as? NSObject } }
                else {
                    let count = item.accessibilityElementCount()
                    if count > 0, count < 10_000 { queue += (0..<count).compactMap { item.accessibilityElement(at: $0) as? NSObject } }
                }
                if let view = item as? UIView { queue += view.subviews }
            }
        }
        return nil
    }
    static func press(_ element: Element) -> Bool { element.accessibilityActivate() }
    #endif
}
