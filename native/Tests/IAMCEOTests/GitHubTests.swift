import XCTest
@testable import IAMCEO

private actor FakeGitHub: GitHubService {
    private var status: GitHubStatus
    private var threads: [GitHubThread]
    private var failures: [APIError?] = []
    private(set) var issueRequests: [GitHubIssueAssignRequest] = []
    private(set) var threadRequests: [GitHubThreadsAssignRequest] = []
    init(_ status: GitHubStatus = GitHubStatus(enabled: true), threads: [GitHubThread] = []) { self.status = status; self.threads = threads }
    func fail(_ list: [APIError?]) { failures = list }
    func become(threads: [GitHubThread]) { self.threads = threads }

    private func next() throws { if !failures.isEmpty, let failure = failures.removeFirst() { throw failure } }
    private func message() -> Message { Message(id: "m", projectId: "p", body: "가") }
    func github(projectID: String) async throws -> GitHubStatus { try next(); return status }
    func gitHubIssues(projectID: String) async throws -> GitHubIssueList {
        try JSONDecoder().decode(GitHubIssueList.self, from: Data(#"{"issues":[{"number":41,"title":"가","url":"https://github.com/o/n/issues/41","author":"a","labels":["bug"],"updatedAt":""}]}"#.utf8))
    }
    func assignGitHubIssue(projectID: String, number: Int, request body: GitHubIssueAssignRequest) async throws -> Message {
        issueRequests.append(body); try next(); return message()
    }
    func gitHubThreads(projectID: String, target: String) async throws -> GitHubThreadList {
        var list = try JSONDecoder().decode(GitHubThreadList.self, from: Data(#"{"threads":[]}"#.utf8))
        list.threads = threads
        return list
    }
    func assignGitHubThreads(projectID: String, target: String, request body: GitHubThreadsAssignRequest) async throws -> Message {
        threadRequests.append(body); try next(); return message()
    }
    func syncGitHubBase(projectID: String, target: String) async throws -> GitHubSyncResult {
        try next()
        status.targets = []
        return GitHubSyncResult(base: true, worktree: true, status: status)
    }
}

/// 0.4.0 GitHub 화면의 셈: 상태의 말, 한 번만 보내기, 고른 의견만 보내기, 맞추기.
@MainActor final class GitHubTests: XCTestCase {
    private func target(_ state: GitHubTarget.State = .watching) -> GitHubTarget {
        GitHubTarget(id: "t", kind: .pr, branch: "iamceo/pay-1", number: 212, memberId: "m", state: state, threads: 3)
    }

    func testShapesFromTheServer() throws {
        let status = try JSONDecoder().decode(GitHubStatus.self, from: Data(#"{"enabled":true,"repo":"o/n","public":true,"problem":"repo_changed","targets":[{"id":"t","kind":"push","branch":"main","state":"stopped","failed":[],"threads":0,"updatedAt":"","noChecks":true}]}"#.utf8))
        XCTAssertEqual(status.problem, .repoChanged); XCTAssertEqual(status.targets.first?.noChecks, true)
        let threads = try JSONDecoder().decode(GitHubThreadList.self, from: Data(#"{"threads":[{"id":"x","path":"a.ts","line":3,"comments":[{"author":"b","text":"나"}],"url":null,"sent":true,"outdated":true},{"id":"y","path":null,"line":null,"comments":[],"url":null}]}"#.utf8)).threads
        XCTAssertEqual(threads.map(\.sent), [true, nil]); XCTAssertEqual(threads.map(\.outdated), [true, nil]); XCTAssertEqual(threads[0].comments, [GitHubComment(author: "b", text: "나")])
        let result = try JSONDecoder().decode(GitHubSyncResult.self, from: Data(#"{"base":true,"worktree":false,"note":"까닭","status":{"enabled":true,"repo":null,"public":null,"problem":null,"targets":[]}}"#.utf8))
        XCTAssertTrue(result.base); XCTAssertFalse(result.worktree); XCTAssertEqual(result.note, "까닭")
        let body = try JSONEncoder().encode(GitHubThreadsAssignRequest(id: "i", threads: ["x"]))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? NSDictionary, ["id": "i", "threads": ["x"]] as NSDictionary)
    }

    func testLinesReadPlainly() {
        XCTAssertEqual(GitHubText.line(target(.passed)), "PR #212 · 검사 통과 · 의견 3개")
        XCTAssertEqual(GitHubText.state(target(.failed), fixer: "결제 연동"), "검사 실패, 결제 연동이 고치는 중이에요")
        XCTAssertEqual(GitHubText.state(target(.failed)), "검사 실패")
        // 검사가 없는 저장소는 '검사 중'으로 남지 않는다.
        var none = target(); none.noChecks = true
        XCTAssertEqual(GitHubText.state(none), "올렸어요"); XCTAssertFalse(none.isChecking); XCTAssertTrue(target().isChecking)
        XCTAssertFalse(target(.closed).isOpen); XCTAssertFalse(target(.merged).isOpen)
        var merged = target(.merged); merged.canSyncBase = true
        XCTAssertTrue(merged.isOpen)
        // 브랜치에 바로 올린 것은 검사를 통과하면 할 일이 없다. PR 은 합칠 때까지 남는다.
        var pushed = target(.passed); pushed.kind = .push
        XCTAssertFalse(pushed.isOpen); XCTAssertTrue(target(.passed).isOpen)
        pushed.state = .failed
        XCTAssertTrue(pushed.isOpen)
    }

    func testOnlyHttpsLinksOpen() {
        XCTAssertNotNil(GitHubLinks.url("https://github.com/o/n/pull/1"))
        for text in ["http://github.com/", "javascript:alert(1)", "iamceo://x", "https://u:p@github.com/", "", nil] { XCTAssertNil(GitHubLinks.url(text), text ?? "nil") }
    }

    func testLostAnswerNeverAssignsTwice() async {
        let server = FakeGitHub(), model = GitHubIssuesModel(projectID: "p")
        await model.load(server)
        guard let issue = model.issues?.first else { return XCTFail("이슈 없음") }
        await server.fail([APIError(status: 0, message: "")])
        await model.assign(issue, note: " 급해요 ", service: server)
        XCTAssertNotNil(model.failure); XCTAssertTrue(model.assigned.isEmpty)
        await model.assign(issue, note: "급해요", service: server)
        let sent = await server.issueRequests
        XCTAssertEqual(sent.count, 2); XCTAssertEqual(sent[0], sent[1]); XCTAssertEqual(sent[0].note, "급해요")
        XCTAssertEqual(model.assigned, [41])
    }

    func testChangedNoteIsANewMessage() {
        var request = RepeatableRequest()
        let first = request.id(for: "가")
        XCTAssertEqual(request.id(for: "가"), first)
        let second = request.id(for: "나")
        XCTAssertNotEqual(second, first)
        request.finish()
        XCTAssertNotEqual(request.id(for: "나"), second)
    }

    func testOnlyChosenCommentsGo() async {
        let all = ["x", "y", "z"].map { GitHubThread(id: $0) }
        let server = FakeGitHub(threads: all), model = GitHubThreadsModel(projectID: "p", target: target())
        await model.load(server)
        XCTAssertFalse(model.canSend); XCTAssertTrue(model.chosen.isEmpty)
        model.chosen = ["z", "x"]
        await model.send(note: "", service: server)
        var sent = await server.threadRequests
        XCTAssertEqual(sent.map(\.threads), [["x", "z"]]); XCTAssertNil(sent[0].note); XCTAssertTrue(model.chosen.isEmpty); XCTAssertEqual(model.note, "의견 2개를 보냈어요")
        // 그사이 풀린 의견은 고른 것에서 빠지고, 저절로 다시 보내지 않는다.
        model.chosen = ["x", "y"]
        await server.fail([APIError(status: 409, message: "그사이 바뀌었습니다", code: "changes_stale")])
        await server.become(threads: [GitHubThread(id: "x")])
        await model.send(note: "", service: server)
        sent = await server.threadRequests
        XCTAssertEqual(sent.count, 2); XCTAssertEqual(model.chosen, ["x"]); XCTAssertEqual(model.failure, "그사이 해결된 의견이 있어 목록을 새로 불러왔어요. 확인한 뒤 다시 보내 주세요.")
    }

    func testSyncReplacesTheStatus() async {
        var merged = target(.merged); merged.canSyncBase = true
        let server = FakeGitHub(GitHubStatus(enabled: true, targets: [merged])), model = GitHubModel()
        await model.load(server, projectID: "p")
        XCTAssertNil(model.current(in: "q")); XCTAssertEqual(model.current(in: "p")?.targets.count, 1)
        await server.fail([APIError(status: 409, message: "커밋하지 않은 변경이 있습니다", code: "github_sync_blocked")])
        await model.sync(merged, service: server)
        XCTAssertEqual(model.failure, "커밋하지 않은 변경이 있습니다"); XCTAssertNil(model.syncing)
        await model.sync(merged, service: server)
        XCTAssertNil(model.failure); XCTAssertEqual(model.note, "합쳐진 내용을 받았어요"); XCTAssertEqual(model.current(in: "p")?.targets.count, 0)
    }

    func testOldServersShowNothing() {
        let store = AppStore(persistCredentials: false)
        XCTAssertFalse(store.usesGitHub); XCTAssertFalse(store.usesCheckpoints); XCTAssertTrue(store.gitHubTargets().isEmpty)
    }
}
