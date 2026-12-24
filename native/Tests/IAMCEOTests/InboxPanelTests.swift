import XCTest
@testable import IAMCEO

/// 0.4.1 결재함 칸: 하나만 펼치고, 급하게 누르면 안 되는 결재는 따로 둔다.
@MainActor final class InboxPanelTests: XCTestCase {
    private let pair = [DecisionOption(k: "a", label: "파란 쪽"), DecisionOption(k: "b", label: "빨간 쪽"), DecisionOption(k: "c", label: "초록 쪽")]
    private func card(_ id: String, kind: String? = nil, title: String = "어느 쪽으로 할까요?", rec: String? = "b", group: String? = nil, status: String = "open", note: String? = nil) -> Decision {
        // 기다린 때가 같아 이름 차례로 놓인다.
        Decision(id: id, projectId: "p", kind: kind, title: title, options: pair, rec: rec, group: group, status: status,
                 createdAt: "2026-01-01T00:00:00Z", updatedAt: "1", answeredAt: status == "open" ? nil : "2026-01-02T00:00:0\(id.count)Z", lastNote: note)
    }
    private func panel(_ decisions: [Decision], members: [Member] = [], kept: Set<String> = []) throws -> InboxPanelModel {
        try XCTUnwrap(InboxListModel(InboxListInput(decisions: decisions, members: members, kept: kept, panel: true)).panel)
    }

    func testOnlyOneIsExpanded() throws {
        let rows = try panel([card("d1"), card("d2"), card("d3")]).rows
        XCTAssertEqual(rows.map(\.id), ["d1", "d2", "d3"])
        XCTAssertEqual(InboxPanelRules.first(rows), "d1")
        XCTAssertEqual(InboxPanelRules.step(from: "d1", by: 1, rows: rows), "d2"); XCTAssertEqual(InboxPanelRules.step(from: "d2", by: -1, rows: rows), "d1")
        XCTAssertNil(InboxPanelRules.step(from: "d3", by: 1, rows: rows), "끝에서 처음으로 돌지 않는다")
        XCTAssertEqual(InboxPanelRules.step(from: nil, by: 1, rows: rows), "d1")
    }

    func testIrreversibleAndCommandsAreApart() throws {
        let model = try panel([card("d1"), card("gone", title: "지금 삭제할까요?", group: "정리"), card("cmd", kind: "tool_permission"), card("limit", kind: "usage_limit"),
                               card("g1", group: "정리"), card("g2", group: "정리")])
        XCTAssertEqual(model.singles.map(\.id), ["d1"])
        XCTAssertEqual(Set(model.apart.map(\.id)), ["gone", "cmd", "limit"])
        XCTAssertEqual(model.groups.map(\.group), ["정리"]); XCTAssertEqual(model.groups.first?.decisions.map(\.id), ["g1", "g2"])
        XCTAssertEqual(model.count, 6)
        XCTAssertEqual(Set(model.rows.filter(\.apart).map(\.id)), ["gone", "cmd", "limit"])
        XCTAssertNil(InboxPanelRules.first(try panel([card("gone", title: "지금 삭제할까요?")]).rows), "열어서 확인할 것은 저절로 펼치지 않는다")
        // 옛 화면의 묶음은 그대로다.
        XCTAssertEqual(InboxListModel.group(card("gone", title: "지금 삭제할까요?", group: "정리"), ahead: false, panel: false), "정리")
    }

    func testNoKeysOrBatchForThoseApart() {
        for decision in [card("gone", title: "지금 삭제할까요?", group: "정리"), card("cmd", kind: "tool_permission", group: "정리"), card("limit", kind: "usage_limit", group: "정리")] {
            XCTAssertFalse(InboxPanelRules.takesKeys(decision), decision.id)
            XCTAssertNil(InboxPanelRules.option(1, in: decision), decision.id)
            XCTAssertNil(InboxListModel.group(decision, ahead: true, panel: true), decision.id)
        }
        XCTAssertTrue(InboxPanelRules.takesKeys(card("d1")))
        XCTAssertFalse(InboxPanelRules.takesKeys(card("d1", status: "answered")))
        XCTAssertNil(ApprovalKeyboardShortcuts.optionNumber("1", editing: true), "글을 쓰는 중에는 숫자가 답을 고르지 않는다")
    }

    func testAnswerExpandsTheNextWithNothingPicked() throws {
        let rows = try panel([card("d1"), card("d2"), card("d3"), card("gone", title: "지금 삭제할까요?")]).rows
        XCTAssertEqual(InboxPanelRules.expansion(answering: ["d1"], expanded: "d1", rows: rows), "d2")
        XCTAssertEqual(InboxPanelRules.expansion(answering: ["d3"], expanded: "d3", rows: rows), "d1", "뒤에 없으면 앞에서 찾는다")
        XCTAssertNil(InboxPanelRules.expansion(answering: ["d1", "d2", "d3"], expanded: "d2", rows: rows), "열어서 확인할 것으로는 저절로 넘어가지 않는다")
        XCTAssertNil(DecisionReview(decision: card("d2")).choice, "추천이 있어도 고른 것은 없다")
    }

    func testDoesNotExpandWhileWritingOrWhenAnsweredElsewhere() throws {
        let rows = try panel([card("d1"), card("d2")]).rows
        XCTAssertNil(InboxPanelRules.expansion(answering: ["d1"], expanded: "d1", rows: rows, writing: true))
        XCTAssertNil(InboxPanelRules.expansion(answering: ["d1"], expanded: "d1", rows: rows, scrolling: true))
        XCTAssertEqual(InboxPanelRules.expansion(answering: ["d1"], expanded: "d2", rows: rows), "d2", "그사이 펼친 것은 그대로 둔다")
        // 다른 곳에서 끝난 결재는 보는 동안 제자리에 남는다.
        let after = try panel([card("d1", status: "answered"), card("d2")], kept: ["d1"])
        XCTAssertEqual(after.rows.map(\.id), ["d1", "d2"]); XCTAssertEqual(after.rows.map(\.open), [false, true])
        XCTAssertTrue(after.done.isEmpty, "같은 결재를 두 곳에 두지 않는다"); XCTAssertEqual(after.count, 1)
    }

    func testRowsKeepTheirSeatsWhileWatching() {
        let cache = InboxListCache()
        _ = cache.model(InboxListInput(decisions: [card("d2"), card("d3")], panel: true), holdsOrder: true)
        let next = InboxListInput(decisions: [card("d1"), card("d2"), card("d3")], panel: true)
        XCTAssertEqual(cache.model(next, holdsOrder: true).live.map(\.id), ["d2", "d3", "d1"], "새로 온 결재는 뒤에 붙는다")
        XCTAssertEqual(InboxListCache().model(next).live.map(\.id), ["d1", "d2", "d3"])
    }

    func testOptionsKeepTheirOrder() {
        let decision = card("d1", rec: "c")
        XCTAssertEqual((1...3).map { InboxPanelRules.option($0, in: decision)?.k }, ["a", "b", "c"], "추천이 앞으로 오지 않는다")
        XCTAssertNil(InboxPanelRules.option(4, in: decision)); XCTAssertNil(InboxPanelRules.option(0, in: decision))
    }

    func testConfirmIgnoresOnlyTheFirstMoment() {
        XCTAssertFalse(ConfirmHold.accepts(shownAt: 100, now: 100.3))
        XCTAssertTrue(ConfirmHold.accepts(shownAt: 100, now: 100.36))
        XCTAssertTrue(ConfirmHold.accepts(shownAt: nil, now: 100))
        XCTAssertFalse(ConfirmHold.accepts(shownAt: .infinity, now: 100), "글자를 잘못 누른 뒤에는 다시 고를 때까지 받지 않는다")
    }

    func testVisitEndsWhenThePanelLeaves() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        router.showPanel(.inbox)
        let inbox = router.reviewPlace
        router.openFile("f", from: .inbox)
        XCTAssertFalse(InboxReviewState.visitEnds(from: inbox, to: router.reviewPlace), "결재의 자료를 보고 오는 길은 방문을 끝내지 않는다")
        router.showPanel(.now)
        XCTAssertTrue(InboxReviewState.visitEnds(from: inbox, to: router.reviewPlace))
        router.showPanel(.inbox); router.closePanel()
        XCTAssertTrue(InboxReviewState.visitEnds(from: inbox, to: router.reviewPlace), "칸을 닫아도 떠난 것이다")
        let session = router.inboxReview
        session.answeredHere = ["d1"]; session.expandedID = "d1"
        session.settleVisit(decisions: [card("d1", status: "answered"), card("d2")])
        XCTAssertNil(session.expandedID); XCTAssertTrue(session.answeredHere.isEmpty)
        session.expandedID = "d2"
        session.settleVisit(decisions: [card("d2")])
        XCTAssertEqual(session.expandedID, "d2", "기다리는 결재는 펼친 채로 남는다")
    }

    func testMemoSurvivesPanelChanges() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        router.showPanel(.inbox); router.inboxReview.expandedID = "d1"
        var review = DecisionReview(decision: card("d1")); review.choice = "a"; review.note = "내일 다시 보기"
        router.inboxReview.reviews["d1"] = review; router.inboxReview.engaged = ["d1"]
        store.drafts.setMemo("내일 다시 보기", for: "d1")
        router.showPanel(.files); router.closePanel(); router.showPanel(.inbox)
        router.inboxReview.settleVisit(decisions: [card("d1")])
        XCTAssertEqual(router.inboxReview.expandedID, "d1"); XCTAssertEqual(router.inboxReview.reviews["d1"]?.choice, "a")
        XCTAssertEqual(router.inboxReview.reviews["d1"]?.note, "내일 다시 보기"); XCTAssertEqual(store.drafts.memo(for: "d1"), "내일 다시 보기")
    }

    func testAnsweredLinkOpensItsFoldAndKeepsTheOpenList() {
        let session = InboxReviewState()
        session.expandedID = "d1"
        XCTAssertFalse(session.opensInPlace(card("old", status: "answered")), "끝난 결재는 '결재한 항목'에서 펼친다")
        XCTAssertTrue(session.opensInPlace(card("d2")))
        session.answeredHere = ["d3"]
        XCTAssertTrue(session.opensInPlace(card("d3", status: "answered")), "방금 답한 결재는 아직 제자리에 있다")
        XCTAssertEqual(session.expandedID, "d1")
    }
}
