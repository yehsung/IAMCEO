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
