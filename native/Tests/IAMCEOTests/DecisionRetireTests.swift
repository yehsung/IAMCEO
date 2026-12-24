import XCTest
@testable import IAMCEO

/// 0.4.0 지난 결재의 답을 더는 따르지 않기: 어느 카드에 단추가 있는지와 읽는 모양.
@MainActor final class DecisionRetireTests: XCTestCase {
    private func card(_ status: String, _ change: (inout Decision) -> Void = { _ in }) -> Decision {
        var value = Decision(); value.id = "d"; value.projectId = "p"; value.status = status
        change(&value); return value
    }

    func testOnlyCardsThatStillHoldAnAnswer() {
        XCTAssertTrue(card("answered").holdsAnswer); XCTAssertTrue(card("delivered").holdsAnswer); XCTAssertTrue(card("closed") { $0.closeKind = "decided" }.holdsAnswer)
        XCTAssertFalse(card("open").holdsAnswer); XCTAssertFalse(card("closed").holdsAnswer); XCTAssertFalse(card("closed") { $0.closeKind = "moot" }.holdsAnswer)
        for kind in ["usage_limit", "tool_permission"] { XCTAssertFalse(card("delivered") { $0.kind = kind }.holdsAnswer) }
    }

    func testOnlyWhereTheAssistantLooksThingsUp() {
        let store = AppStore(persistCredentials: false); defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", secretary: ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")))
        XCTAssertFalse(store.canRetire(card("delivered")), "찾기가 꺼진 서버")
        store.serverFeatures = ServerFeatures(recall: true)
        XCTAssertTrue(store.canRetire(card("delivered"))); XCTAssertFalse(store.canRetire(card("delivered") { $0.projectId = "q" }))
        store.state?.project.secretary = nil
        XCTAssertFalse(store.canRetire(card("delivered")), "비서 모드가 아니면 없다")
    }

    func testShape() throws {
        func read(_ json: String) throws -> Decision { try JSONDecoder().decode(Decision.self, from: Data(json.utf8)) }
        XCTAssertNil(try read(#"{"id":"d"}"#).retiredAt); XCTAssertNil(try read(#"{"id":"d","retiredAt":3}"#).retiredAt)
        let retired = try read(#"{"id":"d","retiredAt":"2026-12-25T03:00:00.000Z"}"#)
        XCTAssertEqual(DecisionRetireText.state(retired), "지금은 따르지 않아요 · 12월 25일")
        XCTAssertEqual(try JSONDecoder().decode(Decision.self, from: JSONEncoder().encode(retired)).retiredAt, retired.retiredAt)
        let kept = try JSONDecoder().decode(DecisionRetireResult.self, from: Data(#"{"id":"d","retiredAt":"2026-12-25T03:00:00.000Z","keptRules":[{"id":"r","text":"가"},{"id":"s","text":"나"}]}"#.utf8))
        XCTAssertEqual(kept.decision.retiredAt, retired.retiredAt); XCTAssertEqual(kept.keptRules, 2)
        XCTAssertEqual(try JSONDecoder().decode(DecisionRetireResult.self, from: Data(#"{"id":"d"}"#.utf8)).keptRules, 0)
        XCTAssertTrue(try JSONDecoder().decode(Schedule.self, from: Data(#"{"id":"s","reminder":true}"#.utf8)).reminder)
        XCTAssertFalse(try JSONDecoder().decode(Schedule.self, from: Data(#"{"id":"s"}"#.utf8)).reminder)
    }
}
