import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.3.5 요청 항목(시키신 일의 셈과 목록, 보내신 글과의 비교): 새 칸 읽기, 카드에 더하는 한 줄, 읽어 주는 글, 영어, 견본, 목록 읽기.
/// 새 칸이 없는 서버와 capabilities.requestItems 가 없는 서버에서는 0.3.4 와 똑같다.
@MainActor
final class RequestItemsTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }

    private func request(_ stage: OwnerRequestStage = .inProgress, total: Int, done: Int, notDone: Int = 0, notes: [String] = [], left: [String] = [], diffs: Int? = nil) -> OwnerRequest {
        var value = OwnerRequest(id: "rq", projectId: "p", summary: "버튼 고치기", stage: stage, createdAt: SampleWorkspace.format(base),
                                 closedAt: stage.isClosed ? SampleWorkspace.format(base.addingTimeInterval(3600)) : nil,
                                 links: [OwnerRequestLink(deliveryId: "d", memberId: "w", memberName: "화면 담당")])
        value.itemCounts = RequestItemCounts(total: total, done: done, notDone: notDone, open: total - done - notDone)
        value.notDoneItems = notes.map { RequestNotDoneItem(text: "이름", note: $0) }
        value.openItemNames = left; value.textDiffs = diffs
        return value
    }

    // MARK: 읽기

    func testRequestsReadWithAndWithoutTheNewFields() throws {
        let old = try decode(OwnerRequest.self, #"{"id":"rq","stage":"in_progress","summary":"하나"}"#)
        XCTAssertNil(old.itemCounts); XCTAssertNil(old.textDiffs); XCTAssertEqual(old.openItemNames, []); XCTAssertEqual(old.notDoneItems, [])
        XCTAssertNil(old.itemsLine); XCTAssertFalse(old.hasItemList)
        let new = try decode(OwnerRequest.self, #"""
        {"id":"rq","stage":"in_progress","summary":"하나","itemCounts":{"total":4,"done":2,"notDone":1,"open":1},"openItemNames":["속도 조절"],
         "notDoneItems":[{"text":"심사","note":"심사 자료가 아직 없음"}],"textDiffs":2}
        """#)
        XCTAssertEqual(new.itemCounts, RequestItemCounts(total: 4, done: 2, notDone: 1, open: 1))
        XCTAssertEqual(new.openItemNames, ["속도 조절"])
        XCTAssertEqual(new.notDoneItems, [RequestNotDoneItem(text: "심사", note: "심사 자료가 아직 없음")])
        XCTAssertEqual(new.textDiffs, 2)
        XCTAssertTrue(new.hasItemList)
        // 모양이 어긋난 새 칸은 없는 것으로 읽고 요청은 남는다.
        let odd = try decode(OwnerRequest.self, #"{"id":"rq","stage":"done","summary":"하나","itemCounts":{"done":1},"openItemNames":3,"notDoneItems":"x","textDiffs":"둘"}"#)
        XCTAssertEqual(odd, OwnerRequest(id: "rq", summary: "하나", stage: .done))
    }

    func testDecisionReadsTheTextCheckAndShowsOnlyRealDifferences() throws {
        let old = try decode(Decision.self, #"{"id":"d"}"#)
        XCTAssertNil(old.textCheck)
        let differs = try decode(Decision.self, #"{"id":"d","textCheck":{"diffs":2,"compared":true,"requestId":"rq"}}"#)
        XCTAssertEqual(differs.textCheck, DecisionTextCheck(diffs: 2, compared: true, requestId: "rq"))
        XCTAssertEqual(DecisionTextCheckLine.diffs(differs, on: true), 2)
        XCTAssertNil(DecisionTextCheckLine.diffs(differs, on: false), "항목을 모르는 서버")
        XCTAssertNil(DecisionTextCheckLine.diffs(old, on: true))
        let same = try decode(Decision.self, #"{"id":"d","textCheck":{"diffs":0,"compared":true}}"#)
        XCTAssertNil(DecisionTextCheckLine.diffs(same, on: true))
        let not = try decode(Decision.self, #"{"id":"d","textCheck":{"diffs":3,"compared":false}}"#)
        XCTAssertNil(DecisionTextCheckLine.diffs(not, on: true), "못 견줬으면 아무 말도 하지 않는다")
        XCTAssertNil(try decode(Decision.self, #"{"id":"d","textCheck":"x"}"#).textCheck)
    }

    func testItemListReadsUnknownValuesWithoutClaimingDone() throws {
        let result = try decode(RequestItemsResult.self, #"""
        {"items":[
          {"id":"b","n":2,"text":"둘","quote":null,"attachmentId":"at","sourceKind":"message","sourceId":"m1","state":"waiting","members":[]},
          {"id":"a","n":1,"text":"하나","quote":"하나 해 줘","sourceKind":"decision_note","sourceId":"d1","state":"done","ref":"설정 화면","via":"pm","members":["화면"]},
          {"n":3,"text":"id 없음"}],
         "skipped":[{"quote":"고마워"}],
         "texts":[{"keepId":"k","fileId":null,"fileName":null,"compared":"later","diffs":[{"was":null,"now":null}]}],"extra":1}
        """#)
        XCTAssertEqual(result.items.map(\.id), ["a", "b"], "차례대로, 읽지 못한 항목만 버린다")
        XCTAssertEqual(result.items[0].source, .decision("d1"))
        XCTAssertEqual(result.items[1].source, .message("m1"))
        XCTAssertEqual(result.items[1].state, .unknown)
        XCTAssertEqual(RequestItemsText.state(result.items[1].state), "대기", "모르는 상태를 끝났다고 말하지 않는다")
        XCTAssertEqual(result.doneCount, 1)
        XCTAssertEqual(RequestItemsText.verdict(result.texts[0]), "글자를 못 견줬어요", "모르는 결과를 같다고 말하지 않는다")
        XCTAssertEqual(result.texts[0].diffs, [])
        XCTAssertThrowsError(try decode(RequestItemsResult.self, #"{"error":"x"}"#))
        XCTAssertEqual(try decode(ServerCapabilities.self, #"{"capabilities":{"requestItems":true}}"#).capabilities?.requestItems, true)
        XCTAssertNil(try decode(ServerCapabilities.self, #"{"capabilities":{}}"#).capabilities?.requestItems)
    }

    // MARK: 카드의 한 줄

    func testCardAddsOneLineInOrder() {
        let now = base.addingTimeInterval(12 * 60 + 5)
        let left = request(total: 4, done: 3, left: ["속도 조절"])
        XCTAssertEqual(RequestCardText.statusLine(left, now: now), "4가지 중 3 끝 · 화면 담당이 일하는 중 · 12분째")
        XCTAssertEqual(left.itemsLine, .left(names: ["속도 조절"], more: 0))
        // 셋이 겹치면 다른 곳 → 못 한 것 → 남은 것.
        var all = request(total: 4, done: 1, notDone: 1, notes: ["심사 자료가 아직 없음"], left: ["가", "나"], diffs: 2)
        XCTAssertEqual(all.itemsLine.map(RequestItemsText.line), "보내신 글과 두 곳 달라요")
        all.textDiffs = 0
        XCTAssertEqual(all.itemsLine.map(RequestItemsText.line), "1가지는 못 했어요: 심사 자료가 아직 없음")
        all.itemCounts = RequestItemCounts(total: 8, done: 1, notDone: 0, open: 7); all.openItemNames = ["가", "나", "다"]
        XCTAssertEqual(all.itemsLine.map(RequestItemsText.line), "남은 것: 가, 나, 다 외 4")
        // 아직 하나도 끝나지 않았으면 셈만, 다 끝났으면 덧줄이 없다. 취소한 요청에도 없다.
        XCTAssertNil(request(total: 3, done: 0, left: ["가", "나", "다"]).itemsLine)
        XCTAssertNil(request(.done, total: 3, done: 3).itemsLine)
        XCTAssertNil(request(.dropped, total: 3, done: 1, notDone: 1, diffs: 1).itemsLine)
        // 끝난 카드의 못 한 것.
        let closed = request(.done, total: 3, done: 2, notDone: 1, notes: ["심사 자료가 아직 없음"])
        XCTAssertEqual(RequestCardText.statusLine(closed, now: now), "3가지 중 2 끝 · 끝났어요 · 1시간 걸림")
        XCTAssertEqual(closed.itemsLine.map(RequestItemsText.line), "1가지는 못 했어요: 심사 자료가 아직 없음")
    }

    func testSingleItemAndOldServersKeepTheOldCard() {
        let now = base.addingTimeInterval(12 * 60 + 5)
        let plain = request(total: 1, done: 1).withoutItems
        XCTAssertEqual(plain.itemCounts, nil)
        let single = request(total: 1, done: 0, left: ["하나"])
        XCTAssertEqual(RequestCardText.statusLine(single, now: now), RequestCardText.statusLine(plain, now: now))
        XCTAssertEqual(RequestBoardText.accessibility(single, now: now), RequestBoardText.accessibility(plain, now: now))
        XCTAssertNil(single.itemsLine)
        // 하나뿐이어도 못 했으면 까닭은 보인다(말없이 빠지지 않게).
        XCTAssertEqual(request(.done, total: 1, done: 0, notDone: 1, notes: ["권한이 없음"]).itemsLine.map(RequestItemsText.line), "1가지는 못 했어요: 권한이 없음")
        // 표지가 없는 서버면 칸이 와도 없는 것으로 다룬다.
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let full = request(total: 4, done: 2, diffs: 1)
        store.serverRequestItems = false
        XCTAssertEqual(store.shownRequest(full), full.withoutItems)
        store.serverRequestItems = true
        XCTAssertEqual(store.shownRequest(full), full)
    }

    func testVoiceOverReadsCountsAndRows() {
        let now = base.addingTimeInterval(12 * 60 + 5)
        let value = request(total: 4, done: 3, left: ["속도 조절"])
        XCTAssertEqual(RequestBoardText.accessibility(value, now: now), "요청: 버튼 고치기. 진행 중. 네 가지 중 세 가지 끝. 화면 담당 · 12분째. 남은 것: 속도 조절")
        XCTAssertEqual(RequestCardText.itemsAccessibility(value), "네 가지 중 세 가지 끝, 남은 것: 속도 조절")
        XCTAssertEqual(RequestItemsText.spokenCount(total: 3, done: 0), "세 가지 중 끝난 것 없음")
        XCTAssertEqual(RequestItemsText.spokenCount(total: 12, done: 10), "12 가지 중 열 가지 끝")
        // 목록 줄은 '이름, 상태, 까닭'.
        let not = RequestItem(id: "a", text: "영어 답장", state: .notDone, note: "말투를 정하지 못함", members: ["답장 문구"])
        XCTAssertEqual(RequestItemsText.accessibility(not), "영어 답장, 못 함 · 답장 문구, 말투를 정하지 못함")
        XCTAssertNil(RequestItemsText.resultText(not), "까닭은 결과가 아니다")
        let checked = RequestItem(id: "b", text: "그림", state: .done, ref: "안내 화면", via: "pm", members: ["답장 문구"])
        XCTAssertEqual(RequestItemsText.accessibility(checked), "그림, 완료 · PM이 확인")
        XCTAssertEqual(RequestItemsText.resultText(checked), "안내 화면")
        XCTAssertEqual(RequestItemsText.accessibility(RequestItem(id: "c", text: "속도", state: .open, via: "pm")), "속도, 대기")
        XCTAssertEqual(RequestItemsText.resultText(RequestItem(id: "d", text: "몇 건?", state: .answered, note: "12건이에요")), "12건이에요")
    }

    /// 서버가 지은 이름과 까닭만 화면 언어로 바꾸고, 팀이 붙인 이름은 그대로 둔다(한국어에서는 어느 쪽이든 같은 글이다).
    func testServerMadeNames() {
        for name in ["첨부한 그림 1", "첨부한 파일 12", "첨부한 그림 크기", "환불 버튼"] { XCTAssertEqual(RequestItemsText.itemName(name), name) }
        XCTAssertEqual(RequestItemsText.name(RequestItem(id: "a", text: "첨부한 그림 2", state: .open)), "첨부한 그림 2")
        XCTAssertEqual(RequestItemsText.line(.left(names: ["첨부한 파일 1", "속도"], more: 0)), "남은 것: 첨부한 파일 1, 속도")
        XCTAssertEqual(RequestItemsText.skippedNote("요청을 취소함"), "요청을 취소함")
        XCTAssertEqual(RequestItemsText.skippedNote("인사말"), "인사말")
    }

    func testComparisonWords() {
        XCTAssertEqual(RequestItemsText.fileName(title: "답장 초안", answer: "f1", file: "f1"), "답장 초안")
        XCTAssertEqual(RequestItemsText.fileName(title: nil, answer: "f1", file: "f1"), "자료 보기", "자료 id 를 보이지 않는다")
        XCTAssertEqual(RequestItemsText.fileName(title: nil, answer: "새 초안", file: "f1"), "새 초안")
        XCTAssertEqual(RequestItemsText.differs(1), "보내신 글과 한 곳 달라요")
        XCTAssertEqual(RequestItemsText.differs(3), "보내신 글과 세 곳 달라요")
        XCTAssertEqual(RequestItemsText.differs(11), "보내신 글과 11 곳 달라요")
        XCTAssertEqual(RequestItemsText.verdict(RequestTextCheck(compared: .same)), "같아요")
        XCTAssertEqual(RequestItemsText.verdict(RequestTextCheck(compared: .unknown, reason: "few_letters")), "장표는 글자를 못 견줬어요")
        XCTAssertEqual(RequestItemsText.verdict(RequestTextCheck(compared: .unknown, reason: "old_tools")), "글자를 못 견줬어요")
        // 바꾸라고 하신 곳은 다른 곳으로 세지 않는다.
        let check = RequestTextCheck(compared: .different, diffs: [.init(was: "가", now: "나"), .init(was: "다", now: "라", ownerWords: "라로 바꿔 줘")])
        XCTAssertEqual(RequestItemsText.verdict(check), "보내신 글과 한 곳 달라요")
        XCTAssertEqual(RequestItemsContent.webURL("https://example.com/a")?.host, "example.com")
        XCTAssertNil(RequestItemsContent.webURL("javascript:alert(1)"))
        XCTAssertNil(RequestItemsContent.webURL("설정 화면"))
    }

    func testEnglishLines() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("Resources/Shared/Localizable.xcstrings")))
        let strings = try XCTUnwrap((object as? [String: Any])?["strings"] as? [String: [String: Any]])
        func english(_ key: String) throws -> String {
            let localizations = try XCTUnwrap(strings[key]?["localizations"] as? [String: Any], key)
            return try XCTUnwrap(((localizations["en"] as? [String: Any])?["stringUnit"] as? [String: Any])?["value"] as? String, key)
        }
        XCTAssertEqual(String(format: try english("%lld가지 중 %lld 끝"), 4, 3), "3 of 4 done")
        XCTAssertEqual(String(format: try english("%@ 가지 중 %@ 가지 끝"), "4", "3"), "3 of 4 done")
        XCTAssertEqual(String(format: try english("%lld가지는 못 했어요: %@"), 1, "no access"), "1 not done: no access")
        XCTAssertEqual(String(format: try english("보내신 글과 %@ 곳 달라요"), "2") + " · " + (try english("보기")), "2 places differ from your text · View")
        XCTAssertEqual(try english("보내신 글과 한 곳 달라요"), "1 place differs from your text")
        XCTAssertEqual(String(format: try english("넘어간 말 %lld"), 1), "Skipped 1")
        XCTAssertEqual(try english("request.item.done"), "Done"); XCTAssertEqual(try english("request.item.open"), "Pending")
        XCTAssertEqual(try english("결재하기"), "Review"); XCTAssertEqual(try english("로그인하기"), "Sign in")
        XCTAssertEqual(String(format: try english("첨부한 그림 %lld"), 1), "Attached picture 1")
        XCTAssertEqual(String(format: try english("첨부한 파일 %lld"), 2), "Attached file 2")
        XCTAssertEqual(try english("요청을 취소함"), "Request canceled")
    }

    // MARK: 견본과 목록 읽기

    /// 견본에는 항목 넷(끝·못 함·아직·그림)인 요청과 글이 다른 결재가 있다. 켜지 않은 견본에는 새 칸이 하나도 없다.
    func testSampleCarriesTheItemsOnlyWhenAsked() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let server = try XCTUnwrap(store.sampleServer)
        let project = SampleSecretaryWorkspace.projectID
        server.seedSecretaryProject()
        try await waitWhile({ store.api == nil }, timeout: .seconds(15))
        let api = try XCTUnwrap(store.api)
        let plain: OwnerRequestList = try await api.request("/api/projects/\(project)/requests")
        XCTAssertTrue((plain.open + plain.closed).allSatisfy { !$0.hasItemList && $0 == $0.withoutItems })
        let panel = RequestItemsPanel()
        await panel.load(api, projectID: project, requestID: "rq_sample2")
        XCTAssertNil(panel.result)
        XCTAssertNotNil(panel.error)

        server.seedSecretaryProject(items: true)
        let capabilities: ServerCapabilities = try await api.request("/api/capabilities")
        XCTAssertEqual(capabilities.capabilities?.requestItems, true)
        let list: OwnerRequestList = try await api.request("/api/projects/\(project)/requests")
        func line(_ id: String) -> String? { (list.open + list.closed).first { $0.id == id }?.itemsLine.map(RequestItemsText.line) }
        XCTAssertEqual(line("rq_sample2"), "보내신 글과 두 곳 달라요")
        XCTAssertEqual(line("rq_sample3"), "남은 것: 자동 답장 켜기, 주말에도 똑같이")
        XCTAssertEqual(line("rq_sample1"), "1가지는 못 했어요: 금액이 적히지 않은 문의가 4건 있어요")
        await panel.load(api, projectID: project, requestID: "rq_sample2")
        XCTAssertNil(panel.error)
        let result = try XCTUnwrap(panel.result)
        XCTAssertEqual(result.items.map(\.state), [.done, .open, .notDone, .done])
        XCTAssertNotNil(result.items.last?.attachmentId)
        XCTAssertNil(result.items.last?.quote)
        XCTAssertEqual(result.texts.map(\.compared), [.different, .unknown])
        XCTAssertEqual(result.texts.first?.unasked, 2)
        // 하신 말은 모두 대표 글에서 자른 것이다.
        let words = try XCTUnwrap(list.open.first { $0.id == "rq_sample2" }?.quote)
        for quote in result.items.compactMap(\.quote) + result.skipped.map(\.quote) { XCTAssertTrue(words.contains(quote), quote) }
        let file: FileDoc = try await api.request("/api/files/\(SampleSecretaryWorkspace.itemsFileID)")
        XCTAssertEqual(file.title, "환불 답장 초안")
        await store.selectProject(id: project)
        try await waitWhile({ store.decision(id: SampleSecretaryWorkspace.openDecisionID)?.textCheck == nil }, timeout: .seconds(15))
        XCTAssertEqual(store.decision(id: SampleSecretaryWorkspace.openDecisionID)?.textCheck?.requestId, "rq_sample2")
        // 다시 읽기에 실패하면 마지막 목록을 두고, 다른 요청으로 바꾸면 비운다.
        await panel.load(api, projectID: project, requestID: "rq_none")
        XCTAssertNil(panel.result)
        XCTAssertNotNil(panel.error)
    }

    func testOpeningTheListUsesASheetOnlyOnIPhone() {
        let phone = Router(destination: .chat, usesPhoneNavigation: true)
        phone.openRequestItems(projectID: "p", requestID: "rq")
        XCTAssertEqual(phone.requestItems, RequestItemsSelection(projectID: "p", requestID: "rq"))
        XCTAssertFalse(phone.requestBoardSheet)
        phone.pendingDecisions = true
        phone.leaveRequestItems(); phone.openFile("f")
        XCTAssertNil(phone.requestItems); XCTAssertFalse(phone.pendingDecisions, "시트가 다 닫혀야 자료 화면이 보인다")
        phone.openRequestItems(projectID: "p", requestID: "rq")
        phone.resetForProjectChange()
        XCTAssertNil(phone.requestItems)
        let mac = Router(destination: .chat, usesPhoneNavigation: false)
        mac.openRequestItems(projectID: "p", requestID: "rq")
        XCTAssertNil(mac.requestItems)
        XCTAssertTrue(mac.requestBoardSheet, "옛 화면의 Mac 은 요청판 시트")
        XCTAssertEqual(mac.requestBoardFocusID, "rq")
        // 0.4.0: 요청판 칸은 세 칸 화면의 비서 칸이 되었다.
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let desk = DeskFixture.router(store)
        desk.showPanel(.files); desk.openRequestItems(projectID: "p", requestID: "rq")
        XCTAssertNil(desk.requestItems); XCTAssertFalse(desk.requestBoardSheet)
        XCTAssertEqual(desk.panel, .aing); XCTAssertEqual(desk.requestBoardFocusID, "rq")
    }

    // MARK: 그리기

    #if os(macOS)
    /// 창 없이 그려 높이를 잰다. 좁은 요청판 칸(펼친 줄 안쪽 244)과 큰 글자에서도 글이 잘리지 않고 아래로 늘어난다.
    func testListGrowsWithItsTextAndCardAddsOneLine() async throws {
        func height<V: View>(_ view: V, width: CGFloat) -> CGFloat { NSHostingView(rootView: view.frame(width: width)).fittingSize.height }
        let item = RequestItem(id: "a", n: 1, text: "답장 맨 위에 문의 번호 넣기", quote: "문의 번호를 답장 맨 위에 넣고", sourceKind: "message", sourceId: "m", state: .done, ref: "답장 화면")
        func content(_ items: [RequestItem], texts: [RequestTextCheck] = []) -> some View {
            RequestItemsContent(result: RequestItemsResult(items: items, texts: texts), onGo: { _ in })
        }
        let one = height(content([item]), width: 244)
        XCTAssertGreaterThan(one, 40)
        var long = item; long.text = "답장 맨 위에 문의 번호와 접수한 날짜를 함께 넣고 줄을 나누기"
        XCTAssertGreaterThan(height(content([long]), width: 244), one, "긴 이름은 아래로 늘어난다")
        XCTAssertGreaterThan(height(content([item], texts: [RequestTextCheck(compared: .different, diffs: [.init(was: "가나다", now: nil)])]), width: 244), one + 40)
        XCTAssertGreaterThan(height(content([item]).environment(\.dynamicTypeSize, .accessibility3), width: 244), one, "큰 글자는 이름표를 글 위에 둔다")

        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        func card(_ request: OwnerRequest) -> CGFloat {
            height(RequestProgressCard(request: request).environment(store).environment(Router(destination: .chat)), width: 620)
        }
        let full = request(total: 4, done: 3, left: ["속도 조절"])
        let plain = card(full.withoutItems)
        XCTAssertEqual(card(request(total: 1, done: 0)), plain, "항목 하나인 요청은 옛 모습")
        XCTAssertEqual(card(request(total: 4, done: 0)), plain, "셈은 상태 줄 앞에 붙어 높이가 같다")
        let added = card(full) - plain
        XCTAssertGreaterThan(added, 12); XCTAssertLessThan(added, 28, "줄은 하나만 더한다")
        XCTAssertEqual(card(request(total: 4, done: 1, notDone: 1, notes: ["가"], left: ["나"], diffs: 2)) - plain, added, accuracy: 1, "셋이 겹쳐도 한 줄")
    }
    #endif
}
