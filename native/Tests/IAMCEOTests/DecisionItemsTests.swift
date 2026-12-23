import Foundation
import XCTest
@testable import IAMCEO

/// 0.3.5 목록 결재: 항목 읽기(옛 서버 포함), 고르기 상태, 보낼 몸, 고르던 것 남기기.
@MainActor final class DecisionItemsTests: XCTestCase {
    private static let card = #"""
    {"id":"d","projectId":"p","title":"첫 화면 손보기","detail":"배경\n\n1. 정렬","status":"open","updatedAt":"v1","itemsLead":"배경",
     "options":[],"items":[
      {"id":"1","title":"정렬","desc":"목록의 순서","options":[{"k":"new","label":"최신순"},{"k":"old","label":"오래된순"}],"rec":"new","recReason":"새 글을 먼저 봅니다"},
      {"id":"2","title":"색","options":[{"k":"blue","label":"파랑"},{"k":"memo","label":"메모에 적음","needsNote":true}],"rec":"memo"},
      {"id":"3","title":"오늘 배포","options":[{"k":"go","label":"올리기"},{"k":"wait","label":"내일"}],"rec":"go","irreversible":true},
      {"id":"4","title":"이름","options":[{"k":"a","label":"가"},{"k":"b","label":"나"}],"rec":"a","answer":{"choice":"b","note":"짧게","at":"2026-12-23T01:00:00.000Z","answeredBy":"secretary","quote":"4번은 나"}}]}
    """#
    private func decode(_ json: String) throws -> Decision { try JSONDecoder().decode(Decision.self, from: Data(json.utf8)) }
    private func picks(_ stored: String? = nil) throws -> DecisionItemPicks { DecisionItemPicks(items: try decode(Self.card).items, stored: stored) }

    func testCardCarriesItsItemsAndHidesTheListWrittenForOlderApps() throws {
        let card = try decode(Self.card)
        XCTAssertEqual(card.items.map(\.id), ["1", "2", "3", "4"])
        XCTAssertEqual(card.shownDetail, "배경")
        XCTAssertEqual(card.items[2].irreversible, true)
        XCTAssertEqual(card.items[1].options[1].needsNote, true)
        XCTAssertEqual(card.answeredItemCount, 1)
        XCTAssertEqual(card.items[3].answerText, "나 · 짧게")
        XCTAssertEqual(card.answerLabel, String(localized: "항목 \(1)개"), "접힌 줄에는 어느 항목의 답인지 모를 글 대신 개수를 보인다")
        XCTAssertEqual(card.items[0].outline, String(localized: "추천: \("최신순")"))
        XCTAssertEqual(card.items[3].outline, String(localized: "답함: \("나 · 짧게")"))
        var done = card
        done.status = "answered"
        XCTAssertEqual(chatDecisionLink(done).title, String(localized: "답함: \(String(localized: "항목 \(1)개"))"))
        // 저장했다 다시 읽어도 같다.
        XCTAssertEqual(try JSONDecoder().decode(Decision.self, from: JSONEncoder().encode(card)), card)
    }

    func testOlderServerAndUnreadableItemsStayAnOrdinaryCard() throws {
        let old = try decode(#"{"id":"d","title":"보통 결재","detail":"배경","options":[{"k":"y","label":"네"}],"choice":"y","status":"answered"}"#)
        XCTAssertFalse(old.hasItems)
        XCTAssertEqual(old.shownDetail, "배경")
        XCTAssertEqual(old.answerLabel, "네")
        // 항목 하나를 읽지 못하면 그 항목만 빠뜨리지 않고, 번호 목록이 든 보통 결재로 보인다.
        let broken = try decode(#"{"id":"d","detail":"1. 정렬\n2. 색","itemsLead":"배경","items":[{"id":"1","title":"정렬","options":[]},{"title":"색"}]}"#)
        XCTAssertFalse(broken.hasItems)
        XCTAssertEqual(broken.shownDetail, "1. 정렬\n2. 색")
    }

    func testRecommendationsSkipIrreversibleItemsAndThoseThatNeedANote() throws {
        var state = try picks()
        XCTAssertTrue(state.replies.isEmpty)
        state.takeRecommendations()
        XCTAssertEqual(state.replies, [DecisionItemReply(id: "1", choice: "new", note: nil)])
        XCTAssertFalse(state.canTakeRecommendations)
        XCTAssertTrue(state.leavesIrreversible)
        // 직접 고른 것은 추천으로 덮지 않는다.
        var chosen = try picks()
        chosen.choose("old", for: "1"); chosen.takeRecommendations()
        XCTAssertEqual(chosen.pick("1").choice, "old")
        chosen.choose("go", for: "3")
        XCTAssertFalse(chosen.leavesIrreversible)
        XCTAssertEqual(chosen.replies.map(\.id), ["1", "3"])
    }

    func testOnlyFinishedChoicesAreSentAndTheRestStay() throws {
        var state = try picks()
        XCTAssertEqual(state.open.count, 3)
        state.choose("new", for: "1"); state.choose("new", for: "1")
        XCTAssertTrue(state.picks.isEmpty, "다시 누르면 지운다")
        state.choose("memo", for: "2")
        XCTAssertTrue(state.hasNoteMissing)
        XCTAssertTrue(state.replies.isEmpty, "메모가 필요한 선택지는 메모 없이 보내지 않는다")
        state.setNote("  회색으로 ", for: "2"); state.setNote("다음 주에", for: "3")
        XCTAssertEqual(state.replies, [DecisionItemReply(id: "2", choice: "memo", note: "회색으로"), DecisionItemReply(id: "3", choice: nil, note: "다음 주에")])
        let sent = state.replies
        state.setNote("내일 다시", for: "3")
        state.remove(sent)
        XCTAssertEqual(state.replies, [DecisionItemReply(id: "3", choice: nil, note: "내일 다시")], "보내는 사이 고친 항목은 남는다")
    }

    func testChoicesSurviveARestartAndDropWhatTheCardNoLongerAsks() throws {
        let suite = "decision-items-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("drafts"), key = DecisionItemPicks.draftKey("d")
        var state = try picks()
        state.choose("old", for: "1"); state.setNote("다음 주에", for: "3")
        let drafts = DraftStore(namespace: "server", storageURL: url, defaults: defaults)
        drafts.setMemo(state.stored, for: key); drafts.flush()
        let reopened = DraftStore(namespace: "server", storageURL: url, defaults: defaults)
        XCTAssertEqual(try picks(reopened.memo(for: key)), state)
        // 4번은 이미 답했고, 1번의 그 선택지는 없어졌다.
        let stale = #"{"1":{"choice":"gone","note":"메모"},"4":{"choice":"a"},"9":{"choice":"a"}}"#
        XCTAssertEqual(try picks(stale).picks, ["1": DecisionItemPick(choice: nil, note: "메모")])
        XCTAssertTrue(try picks("").picks.isEmpty)
        XCTAssertEqual(try picks().stored, "")
    }

    func testOnlyTheAssistantsRecentAnswerCanBeChangedAndOnlyAfterAsking() throws {
        var items = try decode(Self.card).items
        // 옛 서버는 마지막 때를 보내지 않는다: 바꿀 수 없다.
        XCTAssertFalse(items[3].canReanswer())
        items[3].answer?.reanswerableUntil = "2999-01-01T00:00:00.000Z"
        XCTAssertTrue(items[3].canReanswer())
        var expired = items[3], own = items[3]
        expired.answer?.reanswerableUntil = "2020-01-01T00:00:00.000Z"; own.answer?.answeredBy = nil
        XCTAssertFalse(expired.canReanswer()); XCTAssertFalse(own.canReanswer(), "대표가 직접 한 답은 여기서 바꾸지 않는다")
        // '다르게 답하기'를 누르지 않았으면 예전에 골라 둔 것이 비서의 답을 덮지 않는다.
        let stored = #"{"4":{"choice":"a"}}"#
        XCTAssertTrue(DecisionItemPicks(items: items, stored: stored).replies.isEmpty)
        var state = DecisionItemPicks(items: items, stored: stored, changing: ["4"])
        XCTAssertEqual(state.replies, [DecisionItemReply(id: "4", choice: "a", note: nil)])
        XCTAssertEqual(state.total, 4)
        XCTAssertFalse(state.closes, "남은 항목이 있으면 카드는 닫히지 않는다")
        state.choose("b", for: "4"); state.setNote("짧게", for: "4")
        XCTAssertTrue(state.replies.isEmpty, "지금 답과 같으면 보낼 것이 없다")
        // 다 답한 카드에서는 고치는 항목만 센다.
        var answered = DecisionItemPicks(items: [items[3]], stored: nil, changing: ["4"])
        XCTAssertFalse(answered.nothingToSend); XCTAssertTrue(DecisionItemPicks(items: [items[3]], stored: nil).nothingToSend)
        answered.choose("a", for: "4")
        XCTAssertEqual(answered.replies.count, 1); XCTAssertEqual(answered.total, 1); XCTAssertFalse(answered.closes)
        var card = try decode(Self.card)
        card.items = items; card.status = "delivered"
        XCTAssertTrue(card.hasReanswerableItem)
        card.status = "closed"
        XCTAssertFalse(card.hasReanswerableItem)
    }

    func testAnUndeliveredAnswerComesBackAsTheStartingChoice() throws {
        let items = try decode(#"{"id":"d","items":[{"id":"1","title":"정렬","options":[{"k":"new","label":"최신순"}],"last":{"choice":"new","note":"확인"}}]}"#).items
        XCTAssertEqual(DecisionItemPicks(items: items, stored: nil).replies, [DecisionItemReply(id: "1", choice: "new", note: "확인")])
        XCTAssertTrue(DecisionItemPicks(items: items, stored: "").replies.isEmpty, "지운 것을 다시 채우지 않는다")
    }

    func testAnswersGoOutInOneRequestAndOrdinaryAnswersKeepTheirShape() async throws {
        let ordinary = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(AnswerRequest(choice: "y", note: nil, batch: false, expectedVersion: "v"))) as? [String: Any])
        XCTAssertNil(ordinary["items"])

        let server = ItemServer(card: Self.card), network = try IsolatedTestNetwork(handler: server.handle)
        let store = AppStore(session: network.session, persistCredentials: false)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect(); store.setForeground(false)
        defer { store.disconnect() }
        let card = try XCTUnwrap(store.decisions.first)
        XCTAssertTrue(card.hasItems)
        let sent = [DecisionItemReply(id: "1", choice: "new", note: nil), DecisionItemReply(id: "3", choice: nil, note: "다음 주에")]
        let result = await store.answerDecisionItems(card, replies: sent)
        XCTAssertEqual(result?.status, "open")
        XCTAssertEqual(result?.recorded(sent), true)
        let bodies = server.bodies
        XCTAssertEqual(bodies.count, 1)
        XCTAssertEqual(bodies.first?["expectedVersion"] as? String, "v1")
        XCTAssertNil(bodies.first?["choice"])
        let items = try XCTUnwrap(bodies.first?["items"] as? [[String: Any]])
        XCTAssertEqual(items.map { $0["id"] as? String }, ["1", "3"])
        XCTAssertEqual(items[0]["choice"] as? String, "new")
        XCTAssertEqual(items[1]["note"] as? String, "다음 주에")
        // 항목을 모르는 서버가 카드를 그대로 돌려주면 보냈다고 하지 않는다.
        server.forget()
        let unknown = await store.answerDecisionItems(card, replies: sent)
        XCTAssertNil(unknown)
        await network.close()
    }
}

private final class ItemServer: @unchecked Sendable {
    private let lock = NSLock()
    private var card: Decision
    private var records = true
    private var received: [[String: Any]] = []
    init(card: String) { self.card = try! JSONDecoder().decode(Decision.self, from: Data(card.utf8)) }
    var bodies: [[String: Any]] { lock.withLock { received } }
    func forget() { lock.withLock { records = false; for i in card.items.indices { card.items[i].answer = nil } } }
    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        try lock.withLock {
            func reply<T: Encodable>(_ value: T) throws -> IsolatedTestHTTPReply { IsolatedTestHTTPReply(data: try JSONEncoder().encode(value)) }
            switch request.url?.path {
            case "/api/bootstrap": return try reply(Bootstrap(projects: [ProjectSummary(id: "p")]))
            case "/api/runtime": return IsolatedTestHTTPReply()
            case "/api/projects/p/state":
                return try reply(ProjectState(project: Project(id: "p", connection: ProjectConnection(ok: true)), decisions: [card]))
            case "/api/decisions/d/answer":
                let body = try WriteTestServer.body(request)
                received.append(body)
                if records {
                    for entry in body["items"] as? [[String: Any]] ?? [] {
                        guard let index = card.items.firstIndex(where: { $0.id == entry["id"] as? String }) else { continue }
                        card.items[index].answer = DecisionItemAnswer(choice: entry["choice"] as? String, note: entry["note"] as? String)
                    }
                }
                return try reply(card)
            default: return IsolatedTestHTTPReply(status: 404)
            }
        }
    }
}
