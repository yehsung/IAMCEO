import XCTest
@testable import IAMCEO

/// 0.4.0 추천안으로 먼저 진행: 카드에 보일 말, 한 번에 답해도 되는 카드, 서버에 보내는 것.
@MainActor final class ProvisionalTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_900_000_000)
    private func iso(_ seconds: TimeInterval) -> String { SampleWorkspace.format(now.addingTimeInterval(seconds)) }
    private func card(_ provisional: DecisionProvisional?, rec: String? = "a", kind: DecisionChange.Kind? = nil, status: String = "open") -> Decision {
        var one = Decision(id: "d", title: "가")
        one.options = [DecisionOption(k: "a", label: "파랑"), DecisionOption(k: "b", label: "빨강")]
        one.rec = rec; one.status = status; one.provisional = provisional
        one.change = kind.map { DecisionChange(kind: $0, source: "w", key: "unpushed.k", files: 1) }
        return one
    }

    func testEachStateSaysWhatHappensNext() {
        func text(_ value: DecisionProvisional) -> String? { ProvisionalNotice(value, now: now)?.text }
        XCTAssertEqual(text(DecisionProvisional(state: .waiting, startsAt: iso(30 * 60))), "30분 안에 답이 없으면 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.")
        XCTAssertEqual(text(DecisionProvisional(state: .waiting, startsAt: iso(61))), "2분 안에 답이 없으면 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.")
        XCTAssertEqual(text(DecisionProvisional(state: .waiting, startsAt: iso(-60))), "곧 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.", "팀장이 아직 받지 못했다")
        XCTAssertEqual(text(DecisionProvisional(state: .waiting, itemIds: ["1", "2"], startsAt: iso(90 * 60))), "1시간 30분 안에 답이 없으면 항목 2개를 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.")
        XCTAssertEqual(text(DecisionProvisional(state: .running, startsAt: iso(-9000), startedAt: iso(-2 * 3600))), "추천안으로 먼저 하고 있어요 · 2시간째. 다른 것을 고르면 되돌리고 다시 해요.")
        XCTAssertEqual(text(DecisionProvisional(state: .running, startedAt: iso(-5))), "추천안으로 먼저 하고 있어요. 다른 것을 고르면 되돌리고 다시 해요.")
        XCTAssertEqual(text(DecisionProvisional(state: .done)), "추천안으로 해 두었어요. 아직 기준 브랜치에는 넣지 않았어요.")
        XCTAssertEqual(text(DecisionProvisional(state: .held)), "답하실 때까지 기다려요.")
        for ended in [ProvisionalState.confirmed, .changed, .ended, .unknown] { XCTAssertNil(ProvisionalNotice(DecisionProvisional(state: ended), now: now)) }
        XCTAssertNil(ProvisionalNotice(nil))
        XCTAssertEqual(ProvisionalNotice(DecisionProvisional(state: .waiting), now: now)?.button, .hold)
        XCTAssertEqual(ProvisionalNotice(DecisionProvisional(state: .held), now: now)?.button, .resume)
        XCTAssertEqual(ProvisionalNotice(DecisionProvisional(state: .done), now: now)?.button, .keep)
        XCTAssertEqual(ProvisionalNotice.unanswered(240), "4시간 안에 답이 없으면")
    }

    /// '추천대로'·'모두 이대로'는 밖으로 내보내는 카드를 고르지 않는다. 서버가 추천을 비워 보내지만, 실수로 실려 와도 마찬가지다.
    func testBatchNeverPicksCardsThatSendWorkOut() {
        XCTAssertTrue(card(nil).takesBatchAnswer)
        XCTAssertTrue(card(nil, kind: .merge).takesBatchAnswer)
        for kind in [DecisionChange.Kind.push, .pr, .unknown] {
            XCTAssertFalse(card(nil, kind: kind).takesBatchAnswer); XCTAssertFalse(card(nil, rec: nil, kind: kind).takesBatchAnswer)
        }
        XCTAssertFalse(card(nil, rec: nil).takesBatchAnswer); XCTAssertFalse(card(nil, rec: "z").takesBatchAnswer)
        XCTAssertFalse(card(nil, status: "answered").takesBatchAnswer)
        var list = card(nil); list.items = [DecisionItem(id: "1", title: "가")]
        XCTAssertFalse(list.takesBatchAnswer)
    }

    func testCardsStayInTheGroupAfterAnswering() {
        XCTAssertFalse(card(nil).startedAhead); XCTAssertFalse(card(DecisionProvisional(state: .waiting)).startedAhead)
        XCTAssertFalse(card(DecisionProvisional(state: .held)).startedAhead)
        XCTAssertTrue(card(DecisionProvisional(state: .running)).startedAhead); XCTAssertTrue(card(DecisionProvisional(state: .done)).startedAhead)
        XCTAssertTrue(card(DecisionProvisional(state: .confirmed, startedAt: "x"), status: "answered").startedAhead)
        XCTAssertFalse(card(DecisionProvisional(state: .confirmed), status: "answered").startedAhead, "시작하기 전에 답한 카드는 원래 자리에 남는다")
    }

    func testListKeepsOnlyWhatWasStartedAndStillUnanswered() {
        func item(_ id: String, answered: Bool = false, irreversible: Bool = false) -> DecisionItem {
            DecisionItem(id: id, title: id, options: [DecisionOption(k: "a", label: "가")], rec: "a", irreversible: irreversible,
                         answer: answered ? DecisionItemAnswer(choice: "a") : nil)
        }
        var list = card(DecisionProvisional(state: .running, itemIds: ["1", "2", "4"]))
        list.items = [item("1"), item("2", answered: true), item("3"), item("4", irreversible: true)]
        XCTAssertEqual(list.provisionalReplies, [DecisionItemReply(id: "1", choice: "a", note: nil)])
    }
}
