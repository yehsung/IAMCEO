import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0 결재함 칸: 하나만 펼치고, 급하게 누르면 안 되는 결재는 따로 둔다.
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
        XCTAssertEqual(InboxPanelRules.first(try panel([card("gone", title: "지금 삭제할까요?")]).rows), "gone", "하나만 기다리면 내용을 펼쳐 보인다")
        XCTAssertNil(InboxPanelRules.first(try panel([card("gone", title: "지금 삭제할까요?"), card("cmd", kind: "tool_permission")]).rows), "여럿이면 열어서 확인할 것은 저절로 펼치지 않는다")
        XCTAssertEqual(InboxPanelRules.first(try panel([card("gone", title: "지금 삭제할까요?"), card("d1")]).rows), "d1")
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

    // MARK: 키의 빗장

    private func key(_ text: String, _ modifiers: EventModifiers = []) -> ApprovalKey? { ApprovalKey(key: text.first!, characters: text, modifiers: modifiers) }
    /// 글자를 차례로 친다. 고른 답을 돌려준다.
    private func write(_ text: String, into gate: inout ApprovalKeyGate, from start: TimeInterval = 100, every step: TimeInterval = 0.5) -> Int? {
        var picked: Int?
        for (index, letter) in text.enumerated() {
            let now = start + Double(index) * step
            let answer: ApprovalKeyGate.Answer? = switch key(String(letter)) {
            case .number(let number): gate.number(number, now: now)
            case .text: gate.text()
            default: nil
            }
            if case .pick(let number) = answer { picked = number } else if case .undo = answer { picked = nil }
        }
        return picked
    }

    func testEveryVisibleCharacterIsText() {
        XCTAssertEqual(key("1"), .number(1)); XCTAssertEqual(key("9", .numericPad), .number(9))
        for text in ["0", ",", " ", ".", "ㅎ", "가", "a", "?"] { XCTAssertEqual(key(text), .text, text) }
        XCTAssertEqual(key("A", .shift), .text)
        XCTAssertEqual(key("\r"), .confirm); XCTAssertEqual(key("\u{1B}"), .cancel)
        XCTAssertNil(key("1", .command), "메뉴의 단축키는 건드리지 않는다"); XCTAssertNil(key("\r", .command)); XCTAssertNil(key("\t"))
        XCTAssertNil(key("\u{F702}"), "왼쪽 화살표는 글이 아니다")
    }

    func testTypingASentenceNeverAnswers() {
        for text in ["1000", "시간은 2", "1,000", "2시", "2 ", "abc"] {
            var gate = ApprovalKeyGate()
            XCTAssertNil(write(text, into: &gate), text)
            XCTAssertTrue(gate.blocked, text); XCTAssertFalse(gate.confirms(now: 200), "\(text) 뒤의 Return 은 보내지 않는다")
        }
        // 빠르게 이어 친 숫자도 글이다. 느리게 다시 누른 숫자는 다시 고른 것이다.
        var gate = ApprovalKeyGate()
        XCTAssertNil(write("12", into: &gate, every: 0.1)); XCTAssertTrue(gate.blocked)
        gate = ApprovalKeyGate()
        XCTAssertEqual(write("12", into: &gate, every: 1), 2); XCTAssertTrue(gate.confirms(now: 200))
    }

    func testBlockedKeysReleaseOnlyByHand() {
        var gate = ApprovalKeyGate()
        XCTAssertNil(write("시", into: &gate)); XCTAssertEqual(gate.number(2, now: 300), .hold, "숫자로는 풀리지 않는다"); XCTAssertTrue(gate.blocked)
        gate.release(now: 400)
        XCTAssertFalse(gate.confirms(now: 400.3), "다시 고른 뒤 0.35초만 기다린다"); XCTAssertTrue(gate.confirms(now: 400.4))
        XCTAssertEqual(gate.number(2, now: 401), .pick(2))
    }

    #if os(macOS)
    func testHeldKeysDoNotRepeatAnAnswer() {
        XCTAssertFalse(ApprovalKey.confirm.repeats); XCTAssertFalse(ApprovalKey.number(1).repeats); XCTAssertFalse(ApprovalKey.cancel.repeats)
        XCTAssertTrue(ApprovalKey.next.repeats)
        XCTAssertTrue(ComposerLender.lends(text: "", composing: false)); XCTAssertFalse(ComposerLender.lends(text: "쓰던 글", composing: false)); XCTAssertFalse(ComposerLender.lends(text: "", composing: true))
    }
    #endif

    /// 골라 두고 옮긴 결재가 다시 펼쳐져도 고른 것은 비어 있다. 메모는 남는다.
    func testReopenedDecisionKeepsItsMemoButNotItsPick() {
        let session = InboxReviewState()
        var review = DecisionReview(decision: card("d2")); review.choice = "a"; review.note = "메모"
        session.reviews["d2"] = review; session.memoOnly = ["d2"]; session.expandedID = "d2"
        XCTAssertEqual(session.pickedAnswer, "a")
        session.dropPick("d2")
        XCTAssertNil(session.reviews["d2"]?.choice); XCTAssertEqual(session.reviews["d2"]?.note, "메모"); XCTAssertTrue(session.memoOnly.isEmpty); XCTAssertNil(session.pickedAnswer)
    }

    func testFirstEscapeCancelsThePick() {
        let session = InboxReviewState()
        XCTAssertFalse(session.cancelPick())
        var review = DecisionReview(decision: card("d1")); review.choice = "a"
        session.reviews["d1"] = review; session.expandedID = "d1"
        XCTAssertTrue(session.cancelPick()); XCTAssertNil(session.pickedAnswer)
        XCTAssertFalse(session.cancelPick(), "취소할 것이 없으면 다음 Esc 는 칸을 닫는다")
        _ = session.keyGate.text()
        XCTAssertTrue(session.cancelPick()); XCTAssertFalse(session.keyGate.blocked)
    }

    // MARK: 접었다 펴도 남는 것

    func testItemSessionOutlivesTheCard() {
        let session = InboxReviewState()
        session.items("d1").changing = ["1"]
        XCTAssertTrue(session.items("d1") === session.items("d1")); XCTAssertEqual(session.items("d1").changing, ["1"], "고치던 항목이 남는다")
        session.items("d2").error = "보내지 못했습니다"; session.items("d3").busy = true
        session.forgetSettled(open: ["d1"])
        XCTAssertNil(session.items("d2").error, "끝난 결재의 것은 잊는다"); XCTAssertTrue(session.items("d3").busy, "보내는 중인 것은 둔다"); XCTAssertEqual(session.items("d1").changing, ["1"])
    }

    func testApprovalWindowKeepsItsPickUntilTheWindowChanges() {
        func window(_ mark: String) -> CLIApprovalPrompt { CLIApprovalPrompt(title: "확인", body: "", question: "", options: [], fingerprint: mark) }
        let session = InboxReviewState(), approval = session.approval("p/w")
        approval.take(window("a")); approval.picked = 2; approval.error = "보내지 못했습니다"
        session.approval("p/w").take(window("a"))
        XCTAssertEqual(session.approval("p/w").picked, 2); XCTAssertNotNil(session.approval("p/w").error)
        approval.take(window("b")); XCTAssertNil(approval.picked, "다른 창이면 고른 것을 버린다")
        approval.sent = true; approval.prompt = nil; approval.take(nil); XCTAssertTrue(approval.sent, "창이 닫힌 뒤에도 보낸 것은 보인다")
        approval.take(window("c")); XCTAssertFalse(approval.sent)
        XCTAssertFalse(session.approval("q/w") === approval, "다른 프로젝트의 같은 이름과 섞이지 않는다")
    }

    func testVisitEndsWhenThePanelLeaves() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        router.showPanel(.inbox)
        let inbox = router.reviewPlace
        router.openFile("f", from: .inbox)
        XCTAssertFalse(InboxReviewState.visitEnds(from: inbox, to: router.reviewPlace), "결재의 자료를 보고 오는 길은 방문을 끝내지 않는다")
        router.showPanel(.aing)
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
