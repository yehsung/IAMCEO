import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0 대화 속 결재 카드: 결재함 칸이 보이면 한 줄, 닫으면 고른 것까지 그대로 돌아온다.
@MainActor final class InlineDecisionFoldTests: XCTestCase {
    private let decision = Decision(id: "d", projectId: "p", title: "어느 쪽으로 할까요?", detail: "첫 문장입니다. 이 일은 되돌릴 수 없습니다. 끝 문장입니다.",
                                    options: [DecisionOption(k: "a", label: "파란 쪽"), DecisionOption(k: "b", label: "빨간 쪽")], rec: "b", createdAt: "2026-01-01T00:00:00Z", updatedAt: "1")

    func testFoldsWhileTheInboxPanelShows() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        func folded(_ value: Decision, wide: Bool = false, busy: Bool = false) -> Bool {
            InlineDecisionFold.applies(value, panelShows: router.foldsInlineDecisions, wide: wide, busy: busy)
        }
        XCTAssertFalse(folded(decision))
        router.showPanel(.inbox)
        XCTAssertTrue(folded(decision))
        XCTAssertFalse(folded(decision, wide: true), "시트 안의 카드는 줄이지 않는다"); XCTAssertFalse(folded(decision, busy: true), "보내는 중인 카드는 줄이지 않는다")
        var done = decision; done.status = "answered"
        XCTAssertFalse(folded(done), "답한 카드는 제 접힘을 따른다")
        router.showPanel(.files); XCTAssertFalse(folded(decision))
        router.showPanel(.inbox); router.closePanel(); XCTAssertFalse(folded(decision))
    }

    #if os(macOS)
    func testKeepsThePickedOptionAfterUnfolding() async {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        store.state?.decisions = [decision]
        let router = DeskFixture.router(store)
        let probes = ChatFrames()
        let window = HostWindow(InlineDecisionCard(decision: decision, choice: "a").environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }, size: CGSize(width: 520, height: 600))
        defer { window.close() }
        let picked = await pollUntil("고른 카드의 확인 줄") { window.layout(); return probes.value["decision.inline.confirm"] != nil }
        XCTAssertTrue(picked)
        router.showPanel(.inbox)
        let folded = await pollUntil("한 줄") { window.layout(); return probes.value["decision.inline.folded"] != nil }
        XCTAssertTrue(folded); XCTAssertNil(probes.value["decision.inline.confirm"])
        router.closePanel()
        let back = await pollUntil("고른 것이 남은 카드") { window.layout(); return probes.value["decision.inline.confirm"] != nil }
        XCTAssertTrue(back, "펼치면 고른 선택지와 확인이 그대로 있다")
    }
    #endif

    /// 깔끔(Mac)에서는 고르기 전에 채워진 선택지가 없다. 이미 고른 것처럼 보이는 추천을 실수로 누르지 않게 한다. 다른 테마의 모양은 그대로다.
    func testCleanMacNeverFillsAnOption() {
        func filled(picked: Bool, recommended: Bool, some: Bool, clean: Bool) -> Bool {
            InlineDecisionPill.filled(picked: picked, recommended: recommended, somethingPicked: some, clean: clean)
        }
        for picked in [false, true] { for recommended in [false, true] { for some in [false, true] {
            XCTAssertFalse(filled(picked: picked, recommended: recommended, some: some, clean: true), "채운 단추는 '…로 결정' 하나뿐이다")
        } } }
        XCTAssertTrue(filled(picked: false, recommended: true, some: false, clean: false))
        XCTAssertFalse(filled(picked: false, recommended: true, some: true, clean: false))
        XCTAssertTrue(filled(picked: true, recommended: false, some: true, clean: false))
    }

    /// 경고와 배경은 배경이 근거 문장 하나뿐일 때만 한 줄로 합친다. 다른 문장이 있으면 배경을 다 보인다.
    func testWarningReplacesTheBackgroundOnlyWhenItIsTheWholeText() {
        var one = decision; one.detail = " 이 일은 되돌릴 수 없습니다.\n"
        let evidence = DecisionRisk.assess(one)?.evidence
        XCTAssertNotNil(evidence)
        XCTAssertTrue(InlineDecisionFold.evidenceIsWhole(one, evidence: evidence))
        XCTAssertFalse(InlineDecisionFold.evidenceIsWhole(decision, evidence: DecisionRisk.assess(decision)?.evidence), "앞뒤 문장이 사라지면 안 된다")
        XCTAssertFalse(InlineDecisionFold.evidenceIsWhole(one, evidence: nil))
    }

    /// 줄마다 제 면을 그리는 목록: 한 줄뿐이면 위아래가 모두 둥글다.
    func testListPlaces() {
        XCTAssertEqual(PanelListPlace(0, of: 1), PanelListPlace(first: true, last: true))
        XCTAssertEqual((0..<3).map { PanelListPlace($0, of: 3) }, [.init(first: true, last: false), .init(first: false, last: false), .init(first: false, last: true)])
    }

    func testNothingClosesByWritingAlone() {
        var review = DecisionReview(decision: decision)
        review.note = "파란 쪽이 좋겠어요"
        XCTAssertFalse(review.canSubmit(comparedTo: decision), "글만으로는 결정이 나가지 않는다")
        XCTAssertFalse(review.showsConfirmation(comparedTo: decision, memoOnly: false))
        XCTAssertFalse(InboxPanelRules.takesKeys(decision), "되돌리기 어려운 결재는 Return 으로 결정하지 않는다")
    }

    func testSendNoteNamesWhatGoesAlong() {
        XCTAssertNil(DecisionSendNote.text(memo: false, files: 0, uploading: false))
        XCTAssertEqual(DecisionSendNote.text(memo: true, files: 0, uploading: false), "메모도 함께 보냅니다")
        XCTAssertTrue(DecisionSendNote.text(memo: false, files: 2, uploading: false)?.contains("2개") == true)
        XCTAssertTrue(DecisionSendNote.text(memo: true, files: 2, uploading: false)?.contains("메모") == true)
        XCTAssertNotNil(DecisionSendNote.text(memo: true, files: 1, uploading: true))
    }

    func testLeadLeavesOutTheWarnedSentence() {
        let evidence = DecisionRisk.assess(decision)?.evidence
        XCTAssertEqual(evidence, "이 일은 되돌릴 수 없습니다.")
        XCTAssertEqual(InlineDecisionFold.lead(decision, without: evidence), "첫 문장입니다. 끝 문장입니다.")
    }
}
