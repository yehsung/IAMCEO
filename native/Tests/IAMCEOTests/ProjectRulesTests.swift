import Foundation
import XCTest
@testable import IAMCEO

/// 0.2.13: 상시 규칙 보기·빼기(GET /api/projects/:id/rules, DELETE /api/projects/:id/rules/:rule).
/// 목록은 관대하게 읽고, 옛 서버(경로 없음 404)면 오류가 아니라 '지원 안 함'으로 두며, 하나를 뺀 뒤 목록을 다시 읽는다.
@MainActor final class ProjectRulesTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    nonisolated private static let list = #"""
    {"rules":[{"id":"r_aaa","text":"브라우저는 헤드리스로만 쓴다","quote":"앞으로 브라우저는 헤드리스로만 써","sourceId":"m_1","sourceAt":"2026-12-09T03:00:00.000Z","addedBy":"결제 총괄","createdAt":"2026-12-09T03:01:00.000Z"},
              {"id":"r_bbb","text":"소리를 내지 않는다","quote":"소리 나는 건 앞으로 절대 틀지 마","sourceId":null,"sourceAt":null,"addedBy":"결제 총괄","createdAt":"2026-12-11T02:00:00.000Z"}],
     "limit":30}
    """#
    nonisolated private static let withoutA = #"""
    {"rules":[{"id":"r_bbb","text":"소리를 내지 않는다","quote":"소리 나는 건 앞으로 절대 틀지 마","sourceId":null,"sourceAt":null,"addedBy":"결제 총괄","createdAt":"2026-12-11T02:00:00.000Z"}],"limit":30}
    """#

    func testListDecodesLenientlyAndReadsInPlainKorean() throws {
        let decoded = try decode(OwnerRuleList.self, Self.list)
        XCTAssertEqual(decoded.rules.map(\.id), ["r_aaa", "r_bbb"])
        XCTAssertEqual(decoded.limit, 30)
        XCTAssertFalse(decoded.isFull)
        let now = ISO8601DateFormatter().date(from: "2026-12-11T03:00:00Z")!
        // 때는 대표가 말한 때, 없으면 남긴 때.
        XCTAssertEqual(ProjectRulesText.meta(decoded.rules[1], now: now), "결제 총괄 남김 · 1시간 전")
        XCTAssertTrue(ProjectRulesText.meta(decoded.rules[0], now: now).hasPrefix("결제 총괄 남김 · "))
        XCTAssertEqual(ProjectRulesText.quoteLine(decoded.rules[0]), "대표 원문 “앞으로 브라우저는 헤드리스로만 써”")
        XCTAssertEqual(ProjectRulesText.count(0), "없음")
        XCTAssertEqual(ProjectRulesText.count(2), "규칙 2개")
        XCTAssertEqual(ProjectRulesText.emptyDetail(isHq: false), "대화에서 \"앞으로는 늘 ~해\"라고 하면 여기에 남습니다.")
        XCTAssertEqual(ProjectRulesText.emptyDetail(isHq: true), "대화에서 \"앞으로는 늘 ~해\"라고 하면 본사 AI가 여기에 남깁니다.")
        XCTAssertTrue(ProjectRulesText.confirmMessage(decoded.rules[1]).hasPrefix("“소리를 내지 않는다”\n팀은 다음 일부터 이 규칙을 따르지 않습니다."))

        // 모르는 칸·어긋난 원소는 그 원소만 버리고, 부가 정보가 어긋나도 읽는다. 규칙 목록이 없으면 이 경로의 답이 아니다.
        let odd = try decode(OwnerRuleList.self, #"{"rules":[{"id":"r_x","text":"x","extra":1,"quote":7},{"text":"id 없음"},{"id":"r_y"}],"limit":"many"}"#)
        XCTAssertEqual(odd.rules.map(\.id), ["r_x"])
        XCTAssertEqual(odd.rules[0].quote, "")
        XCTAssertEqual(ProjectRulesText.quoteLine(odd.rules[0]), "")
        XCTAssertEqual(ProjectRulesText.meta(odd.rules[0]), "")
        XCTAssertNil(odd.limit)
        XCTAssertFalse(odd.isFull)
        XCTAssertThrowsError(try decode(OwnerRuleList.self, #"{"limit":30}"#))
        // 한도까지 차면 알린다.
        XCTAssertTrue(OwnerRuleList(rules: (1...30).map { OwnerRule(id: "r_\($0)", text: "규칙 \($0)") }, limit: 30).isFull)
        XCTAssertEqual(ProjectRulesText.full(limit: 30), "상시 규칙이 30개로 가득 찼습니다. 새 규칙을 남기려면 낡은 규칙을 먼저 빼세요.")
    }

    func testOnlyAServerWithoutTheRouteCountsAsUnsupported() {
        // 옛 서버: 없는 경로(코드 있음·없음), 메서드 없음, 지원 안 함.
        XCTAssertTrue(ProjectRulesPanel.isUnsupported(APIError(status: 404, message: "없는 경로입니다", code: "route_not_found")))
        XCTAssertTrue(ProjectRulesPanel.isUnsupported(APIError(status: 404, message: "Not Found")))
        XCTAssertTrue(ProjectRulesPanel.isUnsupported(APIError(status: 405, message: "허용되지 않는 메서드입니다", code: "method_not_allowed")))
        XCTAssertTrue(ProjectRulesPanel.isUnsupported(APIError(status: 501, message: "Not Implemented")))
        // 이 경로가 있는 서버의 404 는 오류다.
        XCTAssertFalse(ProjectRulesPanel.isUnsupported(APIError(status: 404, message: "프로젝트를 찾을 수 없습니다", code: "project_not_found")))
        XCTAssertFalse(ProjectRulesPanel.isUnsupported(APIError(status: 404, message: "프로젝트를 찾을 수 없습니다", code: "project_archived")))
        XCTAssertFalse(ProjectRulesPanel.isUnsupported(APIError(status: 404, message: "상시 규칙을 찾을 수 없습니다", code: "rule_not_found")))
        XCTAssertFalse(ProjectRulesPanel.isUnsupported(APIError(status: 500, message: "서버 오류", code: "internal_error")))
        // 샘플은 빼기를 받지 않는다: 옛 서버가 아니라 까닭을 보일 오류다.
        XCTAssertFalse(ProjectRulesPanel.isUnsupported(APIError(status: 501, message: "샘플에서는 할 수 없는 동작입니다", code: "sample_unsupported")))
    }

    func testLoadRemoveAndHideOnAnOlderServer() async throws {
        let box = RulesReplyBox(status: 200, body: Self.list)
        let network = try IsolatedTestNetwork { request in
            if request.httpMethod == "DELETE" {
                box.deleted(request.url?.path ?? "")
                let (status, body) = box.deleteReply
                return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
            }
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/projects/sample-pay/rules")
            let (status, body) = box.reply
            return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let panel = ProjectRulesPanel()
        await panel.attach(api, projectID: "sample-pay")
        XCTAssertEqual(panel.list?.rules.count, 2)
        XCTAssertFalse(panel.unsupported)
        XCTAssertNil(panel.error)

        // 빼고 나면 다시 읽는다(서버는 이제 하나만 돌려준다).
        let rule = try XCTUnwrap(panel.list?.rules.first)
        box.set(200, Self.withoutA)
        box.setDelete(200, #"{"removed":{"id":"r_aaa","text":"브라우저는 헤드리스로만 쓴다","quote":"앞으로 브라우저는 헤드리스로만 써","sourceId":"m_1","sourceAt":null,"addedBy":"결제 총괄","createdAt":"2026-12-09T03:01:00.000Z"},"notified":2,"asleep":1}"#)
        let removed = await panel.remove(rule, api: api, projectID: "sample-pay")
        XCTAssertTrue(removed)
        XCTAssertEqual(box.deletes, ["/api/projects/sample-pay/rules/r_aaa"])
        XCTAssertEqual(panel.list?.rules.map(\.id), ["r_bbb"])
        XCTAssertNil(panel.removing)
        XCTAssertNil(panel.removeError)
        XCTAssertEqual(panel.notice, ProjectRulesText.removed)

        // 다른 기기나 총괄이 먼저 뺐다(404 rule_not_found): 목록만 맞추고 오류로 보이지 않는다.
        box.setDelete(404, #"{"error":"이 프로젝트의 상시 규칙을 찾을 수 없습니다","code":"rule_not_found"}"#)
        let gone = await panel.remove(rule, api: api, projectID: "sample-pay")
        XCTAssertTrue(gone)
        XCTAssertNil(panel.removeError)
        XCTAssertEqual(panel.notice, ProjectRulesText.alreadyRemoved)

        // 빼다 실패하면 목록은 두고 까닭만 보인다.
        let other = try XCTUnwrap(panel.list?.rules.first)
        box.setDelete(500, #"{"error":"서버 오류","code":"internal_error"}"#)
        let failed = await panel.remove(other, api: api, projectID: "sample-pay")
        XCTAssertFalse(failed)
        XCTAssertEqual(box.deletes.last, "/api/projects/sample-pay/rules/r_bbb")
        XCTAssertEqual(panel.removeError, "서버 오류")
        XCTAssertEqual(panel.list?.rules.map(\.id), ["r_bbb"])
        XCTAssertNil(panel.notice)

        // 다시 읽다 실패하면 마지막 목록은 두고 까닭만 보인다.
        box.set(500, #"{"error":"서버 오류","code":"internal_error"}"#)
        await panel.load(api, projectID: "sample-pay")
        XCTAssertEqual(panel.list?.rules.count, 1)
        XCTAssertEqual(panel.error, "서버 오류")

        // 옛 서버는 경로를 모른다(404 route_not_found): 오류가 아니라 '지원 안 함'.
        box.set(404, #"{"error":"없는 경로입니다","code":"route_not_found"}"#)
        await panel.load(api, projectID: "sample-pay")
        XCTAssertNil(panel.list)
        XCTAssertTrue(panel.unsupported)
        XCTAssertNil(panel.error)
    }

    func testAMissingProjectIsAnErrorAndAnotherServerStartsOver() async throws {
        let network = try IsolatedTestNetwork { _ in
            IsolatedTestHTTPReply(status: 404, data: Data(#"{"error":"프로젝트를 찾을 수 없습니다","code":"project_not_found"}"#.utf8))
        }
        defer { Task { await network.close() } }
        let panel = ProjectRulesPanel()
        await panel.attach(network.makeAPIClient(), projectID: "p_gone")
        XCTAssertNil(panel.list)
        XCTAssertFalse(panel.unsupported)
        XCTAssertEqual(panel.error, "프로젝트를 찾을 수 없습니다")

        // 다른 서버(다른 연결)로 바뀌면 앞 서버의 상태를 먼저 지운다.
        let next = try IsolatedTestNetwork { _ in IsolatedTestHTTPReply(status: 200, data: Data(Self.withoutA.utf8)) }
        defer { Task { await next.close() } }
        await panel.attach(next.makeAPIClient(), projectID: "p_gone")
        XCTAssertNil(panel.error)
        XCTAssertEqual(panel.list?.rules.map(\.id), ["r_bbb"])
    }

    /// 메뉴로 연 창은 다른 창을 닫거나 연결이 바뀌면 함께 닫힌다(다른 서버의 프로젝트 id 로 남지 않게).
    func testTheRulesWindowClosesWithTheOtherSheets() {
        let router = Router()
        router.showProjectRules(id: "p_1")
        XCTAssertEqual(router.projectRules?.projectID, "p_1")
        router.closeSheets()
        XCTAssertNil(router.projectRules)
        router.showProjectRules(id: "p_1")
        router.resetForConnectionChange()
        XCTAssertNil(router.projectRules)
    }

    /// 샘플(둘러보기)도 같은 길로 읽는다: 결제 프로젝트에 견본 둘, 다른 프로젝트는 비었고, 빼기는 받지 않는다.
    func testTheSampleServerShowsRulesButRefusesToRemoveThem() async throws {
        let server = SampleServer(language: .ko)
        defer { server.shutdown() }
        let api = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true)
        let panel = ProjectRulesPanel()
        await panel.attach(api, projectID: "sample-pay")
        XCTAssertEqual(panel.list?.rules.count, 2)
        XCTAssertEqual(panel.list?.rules.first?.addedBy, "결제 총괄")
        XCTAssertFalse(panel.unsupported)
        let first = try XCTUnwrap(panel.list?.rules.first)
        let removed = await panel.remove(first, api: api, projectID: "sample-pay")
        XCTAssertFalse(removed)
        XCTAssertFalse(panel.unsupported)
        XCTAssertNotNil(panel.removeError)
        XCTAssertEqual(panel.list?.rules.count, 2)
        await panel.attach(api, projectID: "sample-ir")
        XCTAssertEqual(panel.list?.rules, [])

        let english = SampleServer(language: .en)
        defer { english.shutdown() }
        let englishAPI = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: english.session, liteStateEnabled: true)
        let list: OwnerRuleList = try await englishAPI.request("/api/projects/sample-pay/rules")
        XCTAssertEqual(list.rules.first?.addedBy, "Checkout Lead")
        XCTAssertFalse(list.rules.contains { SourceLiterals.hasHangul($0.text + $0.quote) })
    }
}

private final class RulesReplyBox: @unchecked Sendable {
    private let lock = NSLock()
    private var status: Int
    private var body: String
    private var deleteStatus = 200
    private var deleteBody = #"{"notified":0,"asleep":0}"#
    private var deletePaths: [String] = []
    init(status: Int, body: String) { self.status = status; self.body = body }
    var reply: (Int, String) { lock.withLock { (status, body) } }
    var deleteReply: (Int, String) { lock.withLock { (deleteStatus, deleteBody) } }
    var deletes: [String] { lock.withLock { deletePaths } }
    func set(_ status: Int, _ body: String) { lock.withLock { self.status = status; self.body = body } }
    func setDelete(_ status: Int, _ body: String) { lock.withLock { deleteStatus = status; deleteBody = body } }
    func deleted(_ path: String) { lock.withLock { deletePaths.append(path) } }
}
