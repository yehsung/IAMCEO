import XCTest
@testable import IAMCEO

/// 0.4.0 의 새 모델(shared/v040.ts)과 길: 서버가 보내는 모양을 그대로 읽고, 옛 서버와 모르는 값에도 화면이 성립하는지.
final class FlowModelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func object<T: Encodable>(_ value: T) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? NSDictionary)
    }

    /// 옛 서버: 새 칸은 모두 없고, 틀린 모양이어도 나머지를 읽는다.
    func testNewFieldsAreOptional() throws {
        let project = try decode(Project.self, #"{"id":"p","name":"가"}"#)
        XCTAssertNil(project.flow)
        let member = try decode(Member.self, #"{"id":"m","buildWait":"x"}"#)
        XCTAssertNil(member.buildWait)
        let card = try decode(Decision.self, #"{"id":"d","title":"가","change":3,"provisional":[]}"#)
        XCTAssertNil(card.change); XCTAssertNil(card.provisional); XCTAssertEqual(card.title, "가")
        XCTAssertEqual(ServerFeatures(try decode(CapabilityFlags.self, #"{"schedules":true}"#)), ServerFeatures(), "옛 서버는 모두 꺼짐")
        XCTAssertEqual(ServerFeatures(nil), ServerFeatures())
    }

    func testCapabilitiesTurnOnOnlyWhatTheServerSays() throws {
        let flags = try decode(CapabilityFlags.self, #"{"interject":true,"provisionalDecisions":false,"buildQueue":true,"changes":true,"mergeCards":true,"checkpoints":true,"github":true,"programs":true,"preview":true,"leftovers":true}"#)
        var all = ServerFeatures(interject: true, provisionalDecisions: true, buildQueue: true, changes: true, mergeCards: true,
                                 checkpoints: true, github: true, programs: true, preview: true, leftovers: true)
        XCTAssertNotEqual(ServerFeatures(flags), all)
        all.provisionalDecisions = false
        XCTAssertEqual(ServerFeatures(flags), all)
    }

    func testFlowSettingSendsOnlyWhatChanged() throws {
        let result = try decode(ProjectFlowResult.self, #"{"flow":{"interject":true,"provisional":false,"provisionalWaitMinutes":45,"checkpoints":false,"github":true,"githubRepo":"owner/name","programs":false},"project":{"id":"p","flow":{"interject":true}}}"#)
        XCTAssertEqual(result.flow, ProjectFlow(interject: true, provisionalWaitMinutes: 45, github: true, githubRepo: "owner/name"))
        XCTAssertEqual(result.project.flow?.interject, true); XCTAssertEqual(result.project.flow?.provisionalWaitMinutes, 30)
        var edited = result.flow
        XCTAssertEqual(ProjectFlowPatch(from: result.flow, to: edited), ProjectFlowPatch())
        edited.interject = false; edited.provisionalWaitMinutes = 60
        XCTAssertEqual(try object(ProjectFlowPatch(from: result.flow, to: edited)), ["interject": false, "provisionalWaitMinutes": 60] as NSDictionary)
    }

    func testDecisionReadsProvisionalAndChange() throws {
        let card = try decode(Decision.self, #"""
        {"id":"d","change":{"kind":"merge","source":"wt1","key":"merge:aa-bb.cc","files":12,"risks":["database","moon"],"state":"asked"},
         "provisional":{"state":"running","choice":"a","itemIds":["i1"],"undo":"되돌리는 법","startsAt":"2026-01-01T00:00:00Z","startedAt":"2026-01-01T00:30:00Z"}}
        """#)
        XCTAssertEqual(card.change?.kind, .merge); XCTAssertEqual(card.change?.risks, [.database, .unknown])
        XCTAssertEqual(card.change?.scope, ChangeScope(rawValue: "merge:aa-bb")); XCTAssertEqual(card.change?.scope?.isMerge, true)
        XCTAssertEqual(DecisionChange(key: "unpushed.cc").scope, .unpushed)
        XCTAssertNil(DecisionChange(key: "").scope); XCTAssertNil(DecisionChange(key: "nodot").scope)
        XCTAssertEqual(card.provisional?.state, .running); XCTAssertEqual(card.provisional?.itemIds, ["i1"])
        XCTAssertEqual(try decode(DecisionProvisional.self, #"{"state":"later","choice":"a"}"#).state, .unknown)
    }

    func testBuildQueueAndWait() throws {
        let queue = try decode(BuildQueueState.self, #"{"enabled":true,"slots":2,"running":[{"ticket":"t1","memberId":"m1","label":"swift build","since":"x"}],"waiting":[{"ticket":"t2","memberId":"m2","label":"xcodebuild","since":"y","ahead":1},{"label":"표 없음"}]}"#)
        XCTAssertEqual(queue.running.map(\.id), ["t1"]); XCTAssertNil(queue.running[0].ahead)
        XCTAssertEqual(queue.waiting.map(\.id), ["t2"]); XCTAssertEqual(queue.waiting[0].ahead, 1)
        XCTAssertThrowsError(try decode(BuildQueueState.self, #"{"error":"x"}"#))
        XCTAssertEqual(try object(BuildQueuePatch(slots: 3)), ["slots": 3] as NSDictionary)
        XCTAssertEqual(try object(BuildQueuePatch(auto: true)), ["auto": true] as NSDictionary)
        XCTAssertNil(queue.auto); XCTAssertEqual(try decode(BuildQueueState.self, #"{"enabled":true,"slots":2,"auto":true}"#).auto, true)
        XCTAssertEqual(try decode(MemberBuildWait.self, #"{"since":"x","ahead":0,"label":"a","reason":"memory"}"#).reason, .memory)
        XCTAssertNil(try decode(MemberBuildWait.self, #"{"since":"x","ahead":0,"label":"a","reason":"later"}"#).reason)
        XCTAssertEqual(try decode(Member.self, #"{"id":"m","buildWait":{"since":"x","ahead":2,"label":"swift build"}}"#).buildWait,
                       MemberBuildWait(since: "x", ahead: 2, label: "swift build"))
    }

    /// 모르는 검사 값은 되돌려 보내지 않는다: 줄을 그리지 않는다.
    func testCheckSettings() throws {
        XCTAssertNil(try decode(Settings.self, "{}").checks)
        XCTAssertEqual(try decode(Settings.self, #"{"checks":{"items":"watch","text":"on"}}"#).checks, CheckSettings(items: .watch, text: .on))
        XCTAssertNil(try decode(Settings.self, #"{"checks":{"items":"strict","text":"on"}}"#).checks)
        XCTAssertNil(try object(Settings())["checks"], "옛 서버에 통째로 되돌려 보내는 저장에 새 칸이 없다")
    }

    func testChangeSet() throws {
        let set = try decode(ChangeSet.self, #"""
        {"source":{"id":"project","kind":"shared","memberId":null,"title":"가","scopes":["open","turn:t1","all"],"branch":"main","base":null,"workingMembers":["나"],
                   "overlaps":[{"with":"다","files":["a.ts"],"conflict":true}]},
         "scope":"open","key":"open.k","total":3,"added":10,"removed":2,"truncated":false,
         "files":[{"path":"a.ts","status":"modified","added":10,"removed":2,"kind":"text","risks":["env"],"uncommitted":true},
                  {"path":"b.png","status":"added","added":null,"removed":null,"kind":"image","risks":[],"newBytes":1200},
                  {"status":"added"},{"path":"c","status":"copied","kind":"stream","risks":[]}],
         "commits":[{"sha":"s","subject":"글","at":"x"}],
         "reviews":[{"path":"a.ts","side":"new","line":3,"text":"의견","messageId":"m","at":"x","state":"changed"}]}
        """#)
        XCTAssertEqual(set.source.scopes, [.open, ChangeScope(rawValue: "turn:t1"), .all]); XCTAssertTrue(set.source.scopes[1].isTurn)
        XCTAssertEqual(set.source.overlaps?.first?.conflict, true)
        XCTAssertEqual(set.files.map(\.path), ["a.ts", "b.png", "c"]); XCTAssertNil(set.files[1].added)
        XCTAssertEqual(set.files[2].status, .unknown); XCTAssertEqual(set.files[2].kind, .unknown)
        XCTAssertEqual(set.reviews.first?.state, .changed)
        XCTAssertThrowsError(try decode(ChangeSet.self, #"{"source":{"id":"p"},"scope":"open","key":"k"}"#), "읽지 못한 것을 '바뀐 것이 없다'로 보이지 않는다")
        XCTAssertThrowsError(try decode(ChangeSourceList.self, "{}"))
    }

    /// 읽지 못한 줄을 말없이 빼면 바뀐 것을 보지 못하고 넘어간다.
    func testFileDiffNeverDropsLines() throws {
        let diff = try decode(FileDiff.self, #"{"path":"a","key":"k","hunks":[{"header":"@@","lines":[{"t":" ","o":1,"n":1,"s":"가"},{"t":"-","o":2,"s":"나"},{"t":"+","n":2,"s":"다","cut":true}]}],"next":200,"masked":1}"#)
        XCTAssertEqual(diff.hunks[0].lines.map(\.t), [.same, .removed, .added]); XCTAssertEqual(diff.hunks[0].lines[2].cut, true)
        XCTAssertEqual(diff.next, 200); XCTAssertNil(diff.truncated)
        XCTAssertThrowsError(try decode(FileDiff.self, #"{"path":"a","key":"k","hunks":[{"header":"@@","lines":[{"t":"+","n":2}]}],"next":null,"masked":0}"#))
    }

    func testReviewRequestBody() throws {
        let body = try object(ReviewRequest(id: "r1", source: "project", scope: .open, key: "open.k", items: [ReviewItem(path: "a", side: .new, line: 3, text: "의견")]))
        let item: [String: Any] = ["path": "a", "side": "new", "line": 3, "text": "의견"]
        XCTAssertEqual(body, ["id": "r1", "source": "project", "scope": "open", "key": "open.k", "items": [item]] as NSDictionary,
                       "없는 칸은 싣지 않는다(서버는 모르는 칸을 거절한다)")
    }

    func testRestoreGitHubAndPrograms() throws {
        let points = try decode([CheckpointItem].self, #"[{"id":"c","label":"가","startedAt":"x","endedAt":"y","files":3,"canRestore":false,"why":"changed_later"}]"#)
        XCTAssertEqual(points[0].why, .changedLater)
        let plan = try decode(RestorePlan.self, #"{"key":"k","restore":[{"path":"a","status":"modified","added":1,"removed":1,"kind":"text","risks":[]}],"keep":[{"path":"b","why":"together"}],"merged":false,"committed":true,"busy":["가"]}"#)
        XCTAssertEqual(plan.keep, [RestoreKeep(path: "b", why: .together)]); XCTAssertTrue(plan.committed)
        let hub = try decode(GitHubStatus.self, #"{"enabled":true,"repo":"o/n","public":false,"problem":"signed_out","targets":[{"id":"t","kind":"pr","branch":"b","number":3,"state":"failed","failed":[{"name":"시험","url":null}],"threads":2,"updatedAt":"x","canSyncBase":true}]}"#)
        XCTAssertEqual(hub.isPublic, false); XCTAssertEqual(hub.problem, .signedOut)
        XCTAssertEqual(hub.targets[0].failed, [GitHubFailedCheck(name: "시험")]); XCTAssertEqual(hub.targets[0].canSyncBase, true)
        let runs = try decode(ProgramRunList.self, #"{"runs":[{"id":"r","projectId":"p","memberId":null,"memberName":"가","name":"웹","screen":true,"port":3000,"state":"stopped","stopReason":"worktree_removed","startedAt":null,"bytes":null,"command":"c"}]}"#).runs
        XCTAssertEqual(runs[0].stopReason, .worktreeRemoved); XCTAssertNil(runs[0].memberId)
        let ticket = try decode(PreviewTicket.self, #"{"host":"a.localhost","port":3000,"proxyPort":9000,"username":"u","password":"w","expiresAt":"x"}"#)
        XCTAssertNil(ticket.address)
        let left = try decode(LeftoverList.self, #"{"observedAt":"x","items":[{"id":"l","kind":"dev_server","label":"가","projectId":"p","memberId":null,"startedAt":"x","processes":2,"bytes":null,"ports":[3000],"command":"c"}]}"#)
        XCTAssertEqual(left.items[0].kind, .devServer); XCTAssertNil(left.items[0].bytes)
        XCTAssertThrowsError(try decode(ProgramRunList.self, "{}")); XCTAssertThrowsError(try decode(LeftoverList.self, "{}"))
    }

    // MARK: 부르는 길

    func testRoutes() async throws {
        let queue = #"{"enabled":true,"slots":1,"running":[],"waiting":[]}"#
        let change = #"{"source":{"id":"wt/1"},"scope":"open","key":"k","files":[]}"#
        let net = try IsolatedTestNetwork { request in
            let path = request.url?.path ?? ""
            let text: String
            if path.hasSuffix("/flow") { text = #"{"flow":{},"project":{"id":"p"}}"# }
            else if path.hasPrefix("/api/build-queue") { text = queue }
            else if path.hasSuffix("/file") { text = #"{"path":"a","key":"k","hunks":[],"next":null,"masked":0}"# }
            else if path.contains("/changes/") && !path.hasSuffix("/review") { text = change }
            else { text = #"{"id":"x"}"# }
            return IsolatedTestHTTPReply(data: Data(text.utf8))
        }
        let api = net.makeAPIClient()
        _ = try await api.projectFlow(projectID: "p/1")
        _ = try await api.setProjectFlow(projectID: "p/1", patch: ProjectFlowPatch(programs: true))
        _ = try await api.interruptForMessage(id: "m")
        _ = try await api.provisional(decisionID: "d", action: .startNow)
        _ = try await api.setBuildQueue(BuildQueuePatch(enabled: false))
        _ = try await api.skipBuildQueue(ticket: "t")
        _ = try await api.changes(projectID: "p", source: "wt/1", scope: nil)
        _ = try await api.changes(projectID: "p", source: "wt/1", scope: ChangeScope(rawValue: "merge:a-b"))
        _ = try await api.changedFile(projectID: "p", source: "wt/1", key: "open.k", path: "가 나/a&b?.ts", from: 40)
        _ = try await api.sendReview(projectID: "p", request: ReviewRequest(id: "r", source: "project", scope: .open, key: "k", items: []))
        let sent = net.requests.map { request in
            let url = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
            return "\(request.httpMethod ?? "") \(url.percentEncodedPath)" + (url.percentEncodedQuery.map { "?\($0)" } ?? "")
        }
        XCTAssertEqual(sent, ["GET /api/projects/p%2F1/flow", "PUT /api/projects/p%2F1/flow", "POST /api/messages/m/interrupt", "POST /api/decisions/d/provisional",
                              "PUT /api/build-queue", "POST /api/build-queue/t/skip", "GET /api/projects/p/changes/wt%2F1",
                              "GET /api/projects/p/changes/wt%2F1?scope=merge%3Aa-b",
                              "GET /api/projects/p/changes/wt%2F1/file?key=open%2Ek&path=%EA%B0%80%20%EB%82%98%2Fa%26b%3F%2Ets&from=40",
                              "POST /api/projects/p/changes/review"])
        await net.close()
    }
}
