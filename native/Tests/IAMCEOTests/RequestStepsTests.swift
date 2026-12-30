import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0 요청 하나의 과정: 답 읽기, 쪽 잇기, 문구와 시간, 읽던 자리 셈, 여는 길(새 서버와 옛 서버), 견본.
@MainActor
final class RequestStepsTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }

    private func iso(_ seconds: Double) -> String { SampleWorkspace.format(base.addingTimeInterval(seconds)) }
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func step(_ id: String, _ kind: RequestStepKind = .news) -> RequestStep { RequestStep(id: id, kind: kind, at: iso(0)) }

    // MARK: 읽기

    func testStepsReadLenientlyAndSkipUnknownKinds() throws {
        let result = try decode(RequestStepsResult.self, #"""
        {"steps":[{"id":"handed","kind":"handed","at":"2027-01-01T00:00:00.000Z"},{"id":"x","kind":"teleported","at":"2027-01-01T00:01:00.000Z"},
          {"id":"work_r_0","kind":"work","at":"2027-01-01T00:02:00.000Z","memberId":"w","memberName":"결제","count":3,"until":null}],
         "earlier":4,"total":null,"doing":[{"memberId":"w","memberName":"결제","since":"2027-01-01T00:02:00.000Z","last":{"id":"a","at":"","kind":"juggle"}}],"later":1}
        """#)
        XCTAssertEqual(result.steps.map(\.kind), [.handed, .unknown, .work])
        XCTAssertNil(RequestStepsText.line(result.steps[1]), "모르는 마디는 그리지 않는다")
        XCTAssertTrue(result.steps[2].isLive); XCTAssertEqual(result.steps[2].count, 3)
        XCTAssertEqual(result.earlier, 4); XCTAssertNil(result.total)
        XCTAssertEqual(result.doing.first?.last.map(RequestStepsText.work), "도구를 썼어요")
        XCTAssertThrowsError(try decode(RequestStepsResult.self, #"{"total":3}"#), "마디가 없는 답은 과정이 아니다")
        let work = try decode(RequestWorkResult.self, #"{"steps":[{"id":"a","at":"","kind":"read","count":2},{"id":"b","at":"","kind":"run","text":"시험 돌리기"}],"next":2}"#)
        XCTAssertEqual(work.steps.map(RequestStepsText.work), ["파일을 읽었어요 · 2번", "시험 돌리기"]); XCTAssertEqual(work.next, 2)
    }

    /// 앞쪽을 더 읽어 둔 채로 마지막 쪽을 다시 읽으면 이어 붙고, 이어지는 자리가 없으면 마지막 쪽만 남는다.
    func testLastPageJoinsWhatWasReadBefore() {
        let old = ["a", "b", "c", "d"].map { step($0) }
        let next = RequestStepsResult(steps: ["c", "d", "e"].map { step($0) }, earlier: 7, total: 10)
        let joined = RequestStepsResult.joined(old, with: next)
        XCTAssertEqual(joined.steps.map(\.id), ["a", "b", "c", "d", "e"]); XCTAssertEqual(joined.earlier, 5)
        let gap = RequestStepsResult.joined(old, with: RequestStepsResult(steps: [step("x")], earlier: 90))
        XCTAssertEqual(gap.steps.map(\.id), ["x"]); XCTAssertEqual(gap.earlier, 90)
        XCTAssertEqual(RequestStepsResult.joined([], with: next).steps.count, 3)
    }

    // MARK: 문구와 시간

    func testClockRunsInSecondsThenHours() {
        var value = OwnerRequest(id: "rq", projectId: "p", summary: "하나", stage: .inProgress, stageAt: iso(0), createdAt: iso(0))
        func status(_ seconds: Double) -> String { RequestStepsText.status(value, now: base.addingTimeInterval(seconds)) }
        XCTAssertEqual(status(166), "진행 중 · 2:46"); XCTAssertEqual(status(5), "진행 중 · 0:05"); XCTAssertEqual(status(3599), "진행 중 · 59:59")
        XCTAssertEqual(status(2 * 3600 + 60), "진행 중 · 2시간째"); XCTAssertFalse(RequestStepsText.ticks(value, now: base.addingTimeInterval(3600)))
        value.stage = .accepted
        XCTAssertEqual(status(61), "PM 확인 · 1:01")
        value.stage = .blocked; value.stageAt = iso(3600)
        XCTAssertEqual(status(3600 + 300), "막힘 · 5분째", "맡긴 때가 아니라 막힌 때부터"); XCTAssertFalse(RequestStepsText.ticks(value, now: base))
        XCTAssertEqual(RequestBoardText.elapsed(value, now: base.addingTimeInterval(3600 + 300)), "5분째", "목록과 대화 카드도 같은 때부터 센다")
        value.stageAt = "?"
        XCTAssertEqual(RequestBoardText.elapsed(value, now: base.addingTimeInterval(3600 + 300)), "1시간째", "막힌 때를 모르면 맡긴 때부터")
        value.stage = .done; value.closedAt = iso(34 * 60)
        XCTAssertEqual(status(99_999), "끝남 · 34분 걸림")
    }

    func testMilestoneWords() {
        func line(_ kind: RequestStepKind, pm: Bool = false, again: Bool = false, text: String? = nil, named: Bool = true) -> String? {
            let value = RequestStepsText.line(RequestStep(id: "s", kind: kind, at: "", memberId: "w", memberName: "결제", pm: pm, again: again, text: text), named: named)
            return value.map { [$0.title, $0.detail].compactMap { $0 }.joined(separator: " / ") }
        }
        XCTAssertEqual(line(.handed), "PM에게 넘겼어요"); XCTAssertEqual(line(.assigned), "결제 팀장에게 맡겼어요"); XCTAssertEqual(line(.assigned, again: true), "결제 팀장에게 다시 맡겼어요")
        XCTAssertEqual(line(.started), "결제 팀장이 시작했어요"); XCTAssertEqual(line(.started, pm: true), "PM이 시작했어요")
        XCTAssertEqual(line(.news, text: "**초안**을 올렸습니다"), "초안을 올렸습니다 / 결제"); XCTAssertEqual(line(.news, text: "초안", named: false), "초안")
        XCTAssertNil(line(.news), "글이 없는 소식은 그리지 않는다")
        XCTAssertEqual(line(.blocked, text: "비밀번호 필요"), "막혔어요 / 비밀번호 필요"); XCTAssertEqual(line(.unblocked), "막힌 일이 풀렸어요")
        XCTAssertEqual(line(.reported, text: "12건 정리"), "결제 팀장이 마쳤어요 / 12건 정리"); XCTAssertEqual(line(.done), "끝났어요"); XCTAssertEqual(line(.dropped), "취소했어요")
        XCTAssertNil(line(.work))
        // 닫혀서 이름을 모르는 팀장. '닫힌 팀장 팀장에게'가 되지 않는다.
        func closed(_ kind: RequestStepKind, again: Bool = false) -> String? { RequestStepsText.line(RequestStep(id: "s", kind: kind, at: "", memberId: "w", again: again))?.title }
        XCTAssertEqual(closed(.assigned), "팀장에게 맡겼어요"); XCTAssertEqual(closed(.assigned, again: true), "팀장에게 다시 맡겼어요")
        XCTAssertEqual(closed(.started), "팀장이 시작했어요"); XCTAssertEqual(closed(.reported), "팀장이 마쳤어요")
    }

    // MARK: 읽던 자리

    /// 줄의 자리는 내용 안의 좌표이고, 보이는 자리는 거기에 내용의 맨 위를 더한 것이다. 위에 새 줄이 끼어들면 그만큼만 옮기면 된다.
    func testReadingPlaceFollowsTheRowOnScreen() {
        let rows = ["m:head": CGRect(x: 0, y: 0, width: 300, height: 20), "m:a": CGRect(x: 0, y: 100, width: 300, height: 40), "m:b": CGRect(x: 0, y: 140, width: 300, height: 40)]
        func first(_ top: CGFloat) -> ChatVisibleAnchor? { ChatScrollAnchor.firstVisible(frames: RequestStepsPlace.onScreen(rows, top: top), viewportHeight: 200) }
        XCTAssertEqual(first(0), ChatVisibleAnchor(messageID: "m:head", top: 0), "맨 위에서는 머리가 기준이라 아무것도 옮기지 않는다")
        XCTAssertEqual(first(-150), ChatVisibleAnchor(messageID: "m:b", top: -10))
        let place = RequestStepsPlace()
        var changed = 0
        place.insert { changed += 1 }
        XCTAssertEqual(changed, 1, "맞출 스크롤이 없어도 새 내용은 들어간다")
    }

    // MARK: 여는 길

    func testCardOpensTheStepsLayerOnTheDesk() {
        let store = DeskFixture.store(); stores.append(store)
        let router = DeskFixture.router(store)
        router.openRequestSteps(projectID: "p", requestID: "rq")
        XCTAssertNil(router.nowRoute, "과정을 모르는 서버에서는 요청판"); XCTAssertEqual(router.requestBoardFocusID, "rq")
        router.requestBoardFocusID = nil
        store.serverFeatures.requestSteps = true
        router.showPanel(.files); router.closePanel()
        router.openRequestSteps(projectID: "p", requestID: "rq")
        XCTAssertEqual(router.panel, .aing); XCTAssertTrue(router.panelOpen); XCTAssertEqual(router.nowRoute, .steps(requestID: "rq"))
        XCTAssertNil(router.requestSteps); XCTAssertNil(router.requestBoardFocusID)
        #if os(macOS)
        XCTAssertEqual(NowPanel.stepsRequest(router.nowRoute), "rq")
        XCTAssertNil(NowPanel.stepsRequest(.schedules(focus: nil)), "예약은 한 겹이 아니라 옆 쪽이다"); XCTAssertNil(NowPanel.stepsRequest(nil))
        #endif
        router.leavePanelDetail()
        XCTAssertNil(router.nowRoute); XCTAssertEqual(router.panel, .aing)
    }

    func testPhoneOpensASheetAndLeavesItWithTheOthers() {
        let store = DeskFixture.store(); stores.append(store)
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        store.registerRouter(router)
        let wanted = RequestItemsSelection(projectID: "p", requestID: "rq")
        router.openRequestSteps(projectID: "p", requestID: "rq")
        XCTAssertNil(router.requestSteps); XCTAssertTrue(router.requestBoardSheet)
        router.requestBoardSheet = false
        store.serverFeatures.requestSteps = true
        router.openRequestSteps(projectID: "p", requestID: "rq")
        XCTAssertEqual(router.requestSteps, wanted); XCTAssertFalse(router.requestBoardSheet); XCTAssertTrue(router.sheetOverPhone)
        router.closeSheets(); XCTAssertNil(router.requestSteps)
        router.requestSteps = wanted; router.leaveRequestItems(); XCTAssertNil(router.requestSteps)
        router.requestSteps = wanted; router.resetForProjectChange(); XCTAssertNil(router.requestSteps)
    }

    func testServerFlag() throws {
        let on = try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{"requestSteps":true}}"#), off = try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{}}"#)
        XCTAssertTrue(ServerFeatures(on.capabilities).requestSteps); XCTAssertFalse(ServerFeatures(off.capabilities).requestSteps)
    }

    // MARK: 견본

    /// 견본 세 요청이 하는 중·막힘·끝을 모두 보이고, 묶음의 수와 펼친 줄의 수가 같다. 화면이 읽는 길을 그대로 쓴다.
    func testSampleShowsEveryState() async throws {
        let store = AppStore(demo: true); stores.append(store)
        let server = try XCTUnwrap(store.sampleServer), project = SampleSecretaryWorkspace.projectID
        server.seedSecretaryProject()
        try await waitWhile({ store.api == nil }, timeout: .seconds(15))
        let api = try XCTUnwrap(store.api), panel = RequestStepsPanel()
        await panel.load(api, projectID: project, requestID: "rq_sample2")
        XCTAssertNil(panel.error); XCTAssertTrue(panel.loaded)
        XCTAssertEqual(panel.steps.prefix(3).map(\.kind), [.handed, .assigned, .started]); XCTAssertTrue(panel.steps.contains { $0.isLive })
        XCTAssertEqual(panel.doing.count, 1); XCTAssertNotNil(panel.doing.first?.last)
        XCTAssertEqual(panel.pause(closed: false), .seconds(4))
        let group = try XCTUnwrap(panel.steps.first { $0.kind == .work })
        await panel.toggle(group, api, projectID: project, requestID: "rq_sample2")
        XCTAssertEqual(panel.work[group.id]?.steps.count, group.count)
        XCTAssertEqual(panel.total, panel.steps.reduce(0) { $0 + ($1.kind == .work ? $1.count : 1) })
        // 펼쳐 둔 묶음은 다시 읽어도 그대로 이어지고, 접으면 접힌다.
        await panel.load(api, projectID: project, requestID: "rq_sample2")
        XCTAssertEqual(panel.work[group.id]?.steps.count, group.count); XCTAssertTrue(panel.opened.contains(group.id))
        XCTAssertFalse(panel.flip(group)); XCTAssertFalse(panel.opened.contains(group.id))

        await panel.load(api, projectID: project, requestID: "rq_sample3")
        XCTAssertEqual(panel.steps.last?.kind, .blocked); XCTAssertEqual(panel.doing, []); XCTAssertEqual(panel.opened, [])
        await panel.load(api, projectID: project, requestID: "rq_sample1")
        XCTAssertEqual(panel.steps.last?.kind, .done); XCTAssertFalse(panel.steps.contains { $0.isLive }); XCTAssertNil(panel.pause(closed: true), "끝난 일은 한 번만 읽는다")
        await panel.load(api, projectID: project, requestID: "rq_none")
        XCTAssertNotNil(panel.error); XCTAssertEqual(panel.steps, [])
    }

    // MARK: 0.5.1 막힌 일을 바로 푸는 자리

    func testUnblockIsReadLooselyAndOldServersHaveNone() throws {
        func read(_ extra: String) throws -> OwnerRequest {
            try JSONDecoder().decode(OwnerRequest.self, from: Data(#"{"id":"rq","stage":"blocked","summary":"하나"\#(extra)}"#.utf8))
        }
        XCTAssertNil(try read("").unblock, "옛 서버")
        XCTAssertEqual(try read(#","unblock":{"kind":"site_login","decisionId":"d1"}"#).unblock, RequestUnblock(kind: .siteLogin, decisionId: "d1"))
        XCTAssertEqual(try read(#","unblock":{"kind":"later_kind","decisionId":"d1"}"#).unblock, RequestUnblock(kind: .decision, decisionId: "d1"), "모르는 갈래는 결재로")
        XCTAssertNil(try read(#","unblock":{"kind":"decision"}"#).unblock, "갈 곳이 없으면 단추도 없다"); XCTAssertNil(try read(#","unblock":null"#).unblock)
        XCTAssertEqual(RequestBoardText.unblock(.decision), "결재하기"); XCTAssertEqual(RequestBoardText.unblock(.siteLogin), "로그인하기")
    }

    /// 막힌 요청이고 그 카드가 아직 열려 있을 때만 단추가 있다. 누르면 요청 시트를 닫고 그 카드를 연다.
    func testUnblockLeadsOnlyToAnOpenCard() throws {
        let store = AppStore(persistCredentials: false); stores.append(store)
        store.selectedProjectID = "p"
        var card = Decision(id: "d1", projectId: "p", memberId: "w", who: "메일", title: "계정"); card.status = "open"
        store.state = ProjectState(project: Project(id: "p"), members: [], decisions: [card])
        var value = OwnerRequest(id: "rq", projectId: "p", summary: "하나", stage: .blocked, stageAt: iso(0), createdAt: iso(0))
        XCTAssertNil(store.unblocking(value))
        value.unblock = RequestUnblock(decisionId: "d1")
        XCTAssertEqual(store.unblocking(value)?.decisionId, "d1")
        value.stage = .inProgress; XCTAssertNil(store.unblocking(value), "풀린 일에는 없다"); value.stage = .blocked
        value.unblock = RequestUnblock(decisionId: "gone"); XCTAssertNil(store.unblocking(value), "모르는 카드로 보내지 않는다")
        value.unblock = RequestUnblock(decisionId: "d1")
        card.status = "answered"; store.state = ProjectState(project: Project(id: "p"), members: [], decisions: [card])
        XCTAssertNil(store.unblocking(value), "이미 답했다")

        let router = Router(destination: .chat, usesPhoneNavigation: true); store.registerRouter(router)
        router.requestSteps = RequestItemsSelection(projectID: "p", requestID: "rq"); router.requestBoardSheet = true
        router.unblock(RequestUnblock(decisionId: "d1"))
        XCTAssertNil(router.requestSteps); XCTAssertFalse(router.requestBoardSheet)
        XCTAssertEqual(router.destination, .inbox); XCTAssertEqual(router.decisionID, "d1")
    }

    func testSampleCanShowTheUnblockButton() throws {
        let server = SampleServer(language: .ko, opening: .classic), project = SampleSecretaryWorkspace.projectID
        defer { server.shutdown() }
        server.seedSecretaryProject()
        func board() throws -> OwnerRequestList {
            var call = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + "/api/projects/\(project)/requests")))
            call.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
            return try JSONDecoder().decode(OwnerRequestList.self, from: server.reply(to: call, body: nil).body)
        }
        XCTAssertTrue(try board().open.allSatisfy { $0.unblock == nil })
        server.setUnblock(RequestUnblock(kind: .siteLogin, decisionId: "d1"))
        XCTAssertEqual(try board().open.compactMap(\.unblock), [RequestUnblock(kind: .siteLogin, decisionId: "d1")])
    }

    /// 영어 둘러보기의 과정에 한국어가 섞이지 않는다.
    func testEnglishTourStepsAreInEnglish() throws {
        let server = SampleServer(language: .en, opening: .assistant)
        defer { server.shutdown() }
        func read(_ path: String) throws -> Data {
            var request = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + "/api/projects/\(SampleSecretaryWorkspace.projectID)/requests/" + path)))
            request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
            return server.reply(to: request, body: nil).body
        }
        for id in ["rq_sample1", "rq_sample2", "rq_sample3", "rq_sample4"] {
            let body = try read("\(id)/steps"), result = try JSONDecoder().decode(RequestStepsResult.self, from: body)
            XCTAssertGreaterThan(result.steps.count, 3, id)
            XCTAssertFalse(SourceLiterals.hasHangul(String(decoding: body, as: UTF8.self)), id)
            for step in result.steps where step.kind == .work { XCTAssertFalse(SourceLiterals.hasHangul(String(decoding: try read("\(id)/steps/\(step.id)"), as: UTF8.self)), step.id) }
        }
    }

    /// 긴 과정은 끝의 몇 마디만 먼저 보이고, 더 보기를 누르면 읽어 둔 것부터 나온다.
    func testLongRequestStartsWithTheLastFew() async throws {
        let store = AppStore(demo: true); stores.append(store)
        let server = try XCTUnwrap(store.sampleServer), project = SampleSecretaryWorkspace.projectID
        server.seedSecretaryProject()
        try await waitWhile({ store.api == nil }, timeout: .seconds(15))
        let api = try XCTUnwrap(store.api), panel = RequestStepsPanel()
        await panel.load(api, projectID: project, requestID: "rq_sample2")
        XCTAssertEqual(panel.shown.count, min(panel.steps.count, RequestStepsPanel.firstCount)); XCTAssertEqual(panel.hidden, panel.steps.count - panel.shown.count)
        await panel.loadEarlier(api, projectID: project, requestID: "rq_sample2")
        XCTAssertEqual(panel.shown.count, panel.steps.count); XCTAssertEqual(panel.hidden, 0)
    }
}
