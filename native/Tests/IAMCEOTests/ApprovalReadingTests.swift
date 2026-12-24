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
