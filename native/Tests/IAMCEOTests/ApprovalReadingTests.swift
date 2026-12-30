import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0: 대화 안 승인 카드는 글을 펼치지 않고 정한 높이 안에서 넘겨 본다. 안 본 줄을 두고 허용하지 않는 것은 그대로다.
@MainActor
final class ApprovalReadingTests: XCTestCase {
    private let readFirst = "전체 내용 보고 결정"
    private var decide: String { InlineDecisionText.confirm("허용") }

    override func setUp() async throws { ApprovalPress.enable() }

    /// 고르면 확인 단추 자리에 '전체 내용 보고 결정'이 나오고, 누르면 고른 채로 다 펼친 시트를 연다. 그 전에는 아무것도 보내지 않는다.
    func testUnreadLinesOpenTheSheetInsteadOfAllowing() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        try await bench.press("허용")
        let asked = await pollUntil("전체 내용 보고 결정", timeout: .seconds(3), every: .milliseconds(100)) { bench.button(readFirst) != nil }
        XCTAssertTrue(asked)
        XCTAssertNil(bench.button(decide), "안 본 줄이 남았는데 바로 허용할 수 있다")
        try await bench.press(readFirst)
        try await Task.sleep(for: .milliseconds(300))
        let sheet = try XCTUnwrap(bench.router.decisionSheet)
        XCTAssertEqual(sheet.decision.id, SampleSecretaryWorkspace.longApprovalID)
        XCTAssertEqual(sheet.choice, "opt1")
        XCTAssertTrue(sheet.showsAll)
        XCTAssertEqual(bench.store.decision(id: SampleSecretaryWorkspace.longApprovalID)?.status, "open")
    }

    /// 전체 글 시트의 카드는 답이 끝나면 한 번 알린다(시트는 그때 닫힌다).
    func testTheFullTextCardFinishesOnceAnswered() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        let sheet = try FullTextCard(bench)
        defer { sheet.window.close() }
        try await bench.press(decide)
        let finished = await pollUntil("끝났다고 알림") { sheet.finished > 0 }
        XCTAssertTrue(finished)
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(sheet.finished, 1)
        XCTAssertNotEqual(bench.store.decision(id: SampleSecretaryWorkspace.longApprovalID)?.status, "open")
    }

    /// 다른 기기에서 먼저 답했으면 이 시트도 끝난다.
    func testTheFullTextCardFinishesWhenAnsweredElsewhere() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        let sheet = try FullTextCard(bench)
        defer { sheet.window.close() }
        XCTAssertEqual(sheet.answerElsewhere("opt2"), 200)
        let finished = await pollUntil("끝났다고 알림") { sheet.finished > 0 }
        XCTAssertTrue(finished)
    }

    /// 보내지 못했으면(다른 기기가 먼저 다르게 답함) 카드가 닫혔어도 까닭이 보이도록 시트를 그대로 둔다.
    func testARefusedAnswerKeepsTheFullTextCard() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        let sheet = try FullTextCard(bench)
        defer { sheet.window.close() }
        let button = try await bench.locate(decide)
        // 이 기기가 새 상태를 받기 전에 누른다: 둘 사이에 기다림이 없다.
        XCTAssertEqual(sheet.answerElsewhere("opt2"), 200)
        XCTAssertTrue(ApprovalPress.press(button))
        let refreshed = await pollUntil("새 상태를 받음") { bench.store.decision(id: SampleSecretaryWorkspace.longApprovalID)?.status != "open" }
        XCTAssertTrue(refreshed)
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(sheet.finished, 0, "까닭을 읽기 전에 시트가 닫힌다")
    }

    /// 거절은 다 읽지 않아도 된다(예전 그대로).
    func testDenyNeedsNoReading() async throws {
        let bench = try await ApprovalBench.open(history: 0)
        defer { bench.close() }
        try await bench.press("거절")
        let asked = await pollUntil("거절 확인 단추", timeout: .seconds(3), every: .milliseconds(100)) { bench.button(InlineDecisionText.confirm("거절")) != nil }
        XCTAssertTrue(asked)
        XCTAssertNil(bench.button(readFirst))
    }

    /// 짧은 글은 예전 모양 그대로다: 넘겨 보는 칸도, '전체 보기'도 없고 칸 높이가 결재함과 같다.
    func testShortTextLooksTheSameAsTheInbox() async throws {
        let raw = SampleSecretaryWorkspace.permissionCards(base: ["projectId": "p", "status": "open"], now: Date(), language: .ko)
        let cards = try JSONDecoder().decode([Decision].self, from: JSONSerialization.data(withJSONObject: raw))
        let decision = try XCTUnwrap(cards.first { $0.id == "d-perm-screen" }), card = try XCTUnwrap(PermissionCardInfo(decision))
        var heights: [CGFloat] = []
        for inChat in [false, true] {
            let probes = ChatFrames()
            let window = HostWindow(ScrollView {
                VStack { ToolPermissionPanel(decision: decision, card: card, choice: .constant(nil), note: .constant(""), busy: false, locked: false, inChat: inChat) { _ in } }.padding()
            }
            .environment(Router(destination: .chat)).environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }, size: CGSize(width: 402, height: 874))
            defer { window.close() }
            let drawn = await pollUntil("로그 칸") { window.layout(); return probes.value["permission.log"] != nil }
            XCTAssertTrue(drawn)
            try await Task.sleep(for: .milliseconds(200)); window.layout()
            XCTAssertNil(probes.value["permission.log.full"]); XCTAssertNil(probes.value["permission.log.toggle"])
            heights.append(try XCTUnwrap(probes.value["permission.log"]).height)
        }
        XCTAssertEqual(heights[0], heights[1], accuracy: 0.5)
    }

    /// 끝까지 봤다는 것은 글의 마지막 줄이 보이는 칸의 바닥 안에 들어온 것이다. 칸의 높이를 아직 모르면 본 것이 아니다.
    func testReadingEndsOnlyAtTheLastLine() {
        XCTAssertTrue(PermissionLogReading.atEnd(bottom: 120, room: 120))
        XCTAssertTrue(PermissionLogReading.atEnd(bottom: 123, room: 120), "끝에서 반올림만큼 모자란 것은 본 것이다")
        XCTAssertFalse(PermissionLogReading.atEnd(bottom: 125, room: 120))
        // 전에는 글 아래에 단추 자리(34)가 있었다. 그만큼을 '봤다'에 넣으면 마지막 두 줄이 가린 채 허용된다.
        XCTAssertFalse(PermissionLogReading.atEnd(bottom: 154, room: 120))
        XCTAssertFalse(PermissionLogReading.atEnd(bottom: 0, room: nil)); XCTAssertFalse(PermissionLogReading.atEnd(bottom: 0, room: 0))
    }

    /// '전체 보기'는 승인할 명령 위에 얹히지 않고, 처음과 중간에서는 허용할 수 없으며, 마지막 줄까지 내리면 허용할 수 있다.
    func testTheFullTextButtonStaysBelowTheCommand() async throws {
        let raw = SampleSecretaryWorkspace.longApprovalCard(base: ["projectId": "p", "status": "open"], now: Date(), language: .ko)
        let decision = try JSONDecoder().decode(Decision.self, from: JSONSerialization.data(withJSONObject: raw)), card = try XCTUnwrap(PermissionCardInfo(decision))
        let probes = ChatFrames()
        let window = HostWindow(VStack {
            ToolPermissionPanel(decision: decision, card: card, choice: .constant("opt1"), note: .constant(""), busy: false, locked: false, inChat: true) { _ in }
            Spacer(minLength: 0)
        }
        .padding().environment(Router(destination: .chat)).environment(\.layoutProbes, true)
        .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }, size: CGSize(width: 402, height: 874))
        defer { window.close() }
        let drawn = await pollUntil("글 칸과 전체 보기") { window.layout(); return probes.value["permission.log.text"] != nil && probes.value["permission.log.full"] != nil }
        XCTAssertTrue(drawn)
        try await Task.sleep(for: .milliseconds(300)); window.layout()
        let log = try XCTUnwrap(probes.value["permission.log"]), text = try XCTUnwrap(probes.value["permission.log.text"]), full = try XCTUnwrap(probes.value["permission.log.full"])
        XCTAssertGreaterThanOrEqual(full.minY, text.maxY, "단추가 명령을 가린다")
        XCTAssertLessThanOrEqual(full.maxY, log.maxY + 0.5); XCTAssertGreaterThan(text.height, 60, "글이 보일 자리가 남아야 한다")
        XCTAssertNotNil(ApprovalPress.find(readFirst)); XCTAssertNil(ApprovalPress.find(decide))

        XCTAssertTrue(InnerScroll.move(to: 0.5)); try await Task.sleep(for: .milliseconds(300)); window.layout()
        XCTAssertNotNil(ApprovalPress.find(readFirst), "중간까지만 봤다"); XCTAssertNil(ApprovalPress.find(decide))
        XCTAssertTrue(InnerScroll.move(to: 1))
        let read = await pollUntil("마지막 줄까지 봄") { window.layout(); return ApprovalPress.find(decide) != nil }
        XCTAssertTrue(read)
    }
}

/// 화면에 하나뿐인 넘겨 보는 칸을 사람이 민 것처럼 옮긴다(0 은 첫 줄, 1 은 마지막 줄).
@MainActor
private enum InnerScroll {
    #if os(macOS)
    static func move(to part: CGFloat) -> Bool {
        func find(_ view: NSView) -> NSScrollView? {
            if let scroll = view as? NSScrollView, let page = scroll.documentView, page.frame.height > scroll.contentView.bounds.height + 1 { return scroll }
            for child in view.subviews { if let found = find(child) { return found } }
            return nil
        }
        var found: NSScrollView?
        for window in NSApp.windows.reversed() where found == nil && window.isVisible { if let root = window.contentView { found = find(root) } }
        guard let scroll = found, let page = scroll.documentView else { return false }
        let room = page.frame.height - scroll.contentView.bounds.height
        scroll.contentView.scroll(to: CGPoint(x: 0, y: room * (page.isFlipped ? part : 1 - part)))
        scroll.reflectScrolledClipView(scroll.contentView)
        return true
    }
    #else
    static func move(to part: CGFloat) -> Bool {
        func find(_ view: UIView) -> UIScrollView? {
            if let scroll = view as? UIScrollView, scroll.contentSize.height > scroll.bounds.height + 1 { return scroll }
            for child in view.subviews { if let found = find(child) { return found } }
            return nil
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).filter { !$0.isHidden }
        var found: UIScrollView?
        for window in windows.reversed() where found == nil { found = find(window) }
        guard let scroll = found else { return false }
        scroll.setContentOffset(CGPoint(x: 0, y: (scroll.contentSize.height - scroll.bounds.height) * part), animated: false)
        return true
    }
    #endif
}

/// 전체 글을 보러 연 시트의 카드 한 장(DecisionAnswerSheet 가 그리는 것과 같다). 대화 화면과 같은 store 를 본다.
@MainActor
private final class FullTextCard {
    private(set) var finished = 0
    private(set) var window: HostWindow!
    private let server: SampleServer

    init(_ bench: ApprovalBench) throws {
        let store = bench.store
        server = try XCTUnwrap(store.sampleServer)
        let decision = try XCTUnwrap(store.decision(id: SampleSecretaryWorkspace.longApprovalID))
        window = HostWindow(FullTextCardHost(first: decision) { [weak self] in self?.finished += 1 }
            .environment(store).environment(bench.router).environment(store.drafts), size: CGSize(width: 402, height: 874))
        window.layout()
    }

    /// 다른 기기에서 답한 것처럼 샘플 서버에 바로 보낸다. 응답 번호를 돌려준다.
    func answerElsewhere(_ choice: String) -> Int {
        var request = URLRequest(url: URL(string: "\(SampleServer.endpoint)/api/decisions/\(SampleSecretaryWorkspace.longApprovalID)/answer")!)
        request.httpMethod = "POST"
        request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        return server.reply(to: request, body: Data(#"{"choice":"\#(choice)"}"#.utf8)).status
    }
}

private struct FullTextCardHost: View {
    @Environment(AppStore.self) private var store
    let first: Decision
    let onFinished: () -> Void
    var body: some View {
        ScrollView {
            InlineDecisionCard(decision: store.decision(id: first.id) ?? first, wide: true, showsAll: true, choice: "opt1", onFinished: onFinished).padding()
        }
    }
}
