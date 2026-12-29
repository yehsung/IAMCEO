import XCTest
@testable import IAMCEO

/// 0.5.0 GitHub 계정 연결: 카드의 단계, 끝난 결과를 보일 화면, 열어도 되는 주소, 견본 서버. 진짜 gh 와 브라우저는 쓰지 않는다.
@MainActor final class GitHubConnectTests: XCTestCase {
    private func login(_ phase: GitHubLogin.Phase, id: String = "g1", account: String? = nil, error: String? = nil, url: String? = GitHubLogin.deviceURL) -> GitHubLogin {
        GitHubLogin(id: id, phase: phase, code: phase == .waiting ? "AB12-CD34" : nil, url: phase == .waiting ? url : nil, account: account, error: error)
    }
    private func decision(_ extra: String, status: String = "open", choice: String? = nil) throws -> Decision {
        let picked = choice.map { "\"\($0)\"" } ?? "null"
        return try JSONDecoder().decode(Decision.self, from: Data("""
        {"id":"d1","projectId":"p1","memberId":"m1","who":"담당","title":"GitHub 연결이 필요해요","status":"\(status)","choice":\(picked),
         "options":[{"k":"done","label":"연결했어요"},{"k":"skip","label":"연결하지 않기"}],"createdAt":"2026-12-29T00:00:00Z","updatedAt":"2026-12-29T00:00:00Z"\(extra)}
        """.utf8))
    }

    // MARK: 모양

    func testReadsWhatTheServerSends() throws {
        let waiting = try JSONDecoder().decode(GitHubLogin.self, from: Data("""
        {"id":"g1","phase":"waiting","code":"AB12-CD34","url":"https://github.com/login/device","expiresAt":"2026-12-29T00:15:00Z","account":null,"error":null}
        """.utf8))
        XCTAssertEqual(waiting.phase, .waiting); XCTAssertEqual(waiting.code, "AB12-CD34"); XCTAssertTrue(waiting.isActive); XCTAssertNil(waiting.account)
        XCTAssertNil(try JSONDecoder().decode(GitHubLogin?.self, from: Data("null".utf8)), "시작한 적이 없으면 null 이다")
        let later = try JSONDecoder().decode(GitHubLogin.self, from: Data(#"{"id":"g1","phase":"new_step"}"#.utf8))
        XCTAssertEqual(later.phase, .unknown); XCTAssertTrue(later.isActive, "모르는 단계를 끝난 것으로 보지 않는다")
    }

    func testOnlyTheDevicePageOpens() {
        XCTAssertEqual(login(.waiting).page?.absoluteString, "https://github.com/login/device")
        for other in ["http://github.com/login/device", "https://github.com/login/device/", "https://github.com.example.com/login/device", "https://github.com/login/device?x=1", ""] {
            XCTAssertNil(login(.waiting, url: other).page, other)
        }
    }

    func testOldServersKeepTheOldGuide() {
        XCTAssertFalse(ServerFeatures(nil).githubConnect); XCTAssertFalse(ServerFeatures(CapabilityFlags(github: true)).githubConnect)
        XCTAssertTrue(ServerFeatures(CapabilityFlags(githubConnect: true)).githubConnect)
        XCTAssertTrue(GitHubText.problem(.signedOut).contains("gh auth login"))
    }

    func testFinishedCardsStayAndSkippedOnesFold() throws {
        let open = try decision(#","githubConnect":{"state":"open","account":null}"#)
        XCTAssertTrue(open.isSignIn); XCTAssertFalse(open.signedIn); XCTAssertTrue(open.answersInChat)
        let done = try decision(#","githubConnect":{"state":"done","account":"sample-team"}"#, status: "delivered", choice: "done")
        XCTAssertTrue(done.signedIn); XCTAssertEqual(done.githubConnect?.account, "sample-team")
        XCTAssertFalse(try decision(#","githubConnect":{"state":"closed","account":null}"#, status: "delivered", choice: "skip").signedIn)
        XCTAssertFalse(try decision(#","githubConnect":{"state":"closed","account":null}"#, status: "closed").signedIn, "서버가 거둔 카드")
        XCTAssertTrue(try decision(#","githubConnect":{"state":"open","account":null}"#, status: "answered", choice: "done").signedIn, "서버가 확인하는 짧은 동안")
        XCTAssertFalse(try decision("").isSignIn)

        let site = #","siteLogin":{"origin":"https://go.example.kr","host":"go.example.kr","domain":"example.kr","reason":"","newSite":false,"fields":{"id":true,"password":true},"state":"STATE"}"#
        XCTAssertTrue(try decision(site.replacingOccurrences(of: "STATE", with: "done"), status: "delivered", choice: "done").signedIn)
        XCTAssertFalse(try decision(site.replacingOccurrences(of: "STATE", with: "closed"), status: "delivered", choice: "skip").signedIn)
        XCTAssertFalse(InboxPanelRules.takesKeys(open), "숫자 키로 답하지 않는다")
    }

    // MARK: 단계

    func testOneButtonGoesFromCodeToConnected() async {
        let server = FakeGitHubLogin(), model = GitHubConnectModel()
        await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .ready); XCTAssertNil(model.pollSeconds, "도는 것이 없으면 계속 묻지 않는다")
        await server.answer(.success(login(.starting)))
        await model.start(server, place: "card")
        XCTAssertEqual(model.stage("card"), .starting); XCTAssertNotNil(model.pollSeconds)
        await server.set(login(.waiting)); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .code); XCTAssertNil(model.line("card"))
        await model.start(server, place: "card")
        await server.set(login(.verifying)); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .checking)
        await server.set(login(.succeeded, account: "sample-team")); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .done); XCTAssertEqual(model.login?.account, "sample-team"); XCTAssertNil(model.pollSeconds)
        let starts = await server.starts
        XCTAssertEqual(starts, 1, "도는 동안 다시 시작하지 않는다")
    }

    /// 어제 끝난 연결이 새로 온 카드에 '연결됨'으로 보이지 않는다.
    func testAnotherCardDoesNotShowAnOldResult() async {
        let server = FakeGitHubLogin(login(.waiting)), model = GitHubConnectModel()
        await model.refresh(server); model.note("first")
        await server.set(login(.succeeded, account: "sample-team")); await model.refresh(server)
        XCTAssertEqual(model.stage("first"), .done); XCTAssertEqual(model.stage("second"), .ready)
        model.note("second")
        XCTAssertEqual(model.stage("second"), .ready)
        model.forget("first")
        XCTAssertEqual(model.stage("first"), .ready, "카드가 다시 열리면 다시 연결할 수 있다")
        // 이미 연결돼 있으면 시작하자마자 끝날 수 있다.
        await server.answer(.success(login(.succeeded, id: "g2", account: "sample-team")))
        await model.start(server, place: "second")
        XCTAssertEqual(model.stage("second"), .done)
    }

    func testFailuresComeBackToTheSameButton() async {
        for (phase, fallback) in [(GitHubLogin.Phase.failed, GitHubConnectText.failed), (GitHubLogin.Phase.expired, GitHubConnectText.expired)] {
            let server = FakeGitHubLogin(login(.waiting)), model = GitHubConnectModel()
            await model.refresh(server); model.note("card")
            await server.set(login(phase)); await model.refresh(server)
            XCTAssertEqual(model.stage("card"), .ready); XCTAssertEqual(model.line("card")?.text, fallback); XCTAssertNil(model.line("other"))
            await server.set(login(phase, error: "서버가 준 까닭이에요")); await model.refresh(server)
            XCTAssertEqual(model.line("card")?.text, "서버가 준 까닭이에요")
            await server.answer(.success(login(.starting, id: "g2")))
            await model.start(server, place: "card")
            XCTAssertEqual(model.stage("card"), .starting); XCTAssertNil(model.line("card"))
        }
    }

    func testCancelDropsTheCode() async {
        let server = FakeGitHubLogin(login(.waiting)), model = GitHubConnectModel()
        await model.refresh(server); model.note("card")
        await model.cancel(server, place: "card")
        XCTAssertEqual(model.stage("card"), .ready); XCTAssertNil(model.login?.code); XCTAssertNil(model.line("card"), "스스로 그만둔 것은 탓하지 않는다")
        let cancels = await server.cancels
        XCTAssertEqual(cancels, 1)
    }

    func testLostAnswersAreSaidOnTheScreenThatAsked() async {
        let server = FakeGitHubLogin(), model = GitHubConnectModel()
        await server.answer(.failure(URLError(.networkConnectionLost)))
        await model.start(server, place: "card")
        XCTAssertEqual(model.stage("card"), .ready); XCTAssertEqual(model.line("card")?.text, SiteLoginText.offline); XCTAssertNil(model.line("other"))
        // 서버는 받았다: 다시 물어 도는 로그인을 보면 이어서 보인다.
        await server.set(login(.waiting)); await model.refresh(server); model.note("card")
        XCTAssertEqual(model.stage("card"), .code); XCTAssertNil(model.line("card"))
        await server.fail(); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .code, "끊겨도 코드는 그대로 보인다"); XCTAssertEqual(model.line("card")?.text, GitHubConnectText.unreachable)
        model.reset()
        XCTAssertNil(model.login); XCTAssertEqual(model.stage("card"), .ready)
    }

    /// 그만두기가 한 번 실패한 말은 연결이 돌아오거나 다음 단계로 가면 남지 않는다.
    func testAFailedCancelDoesNotStay() async {
        let server = FakeGitHubLogin(login(.waiting)), model = GitHubConnectModel()
        await model.refresh(server); model.note("card")
        await server.fail(); await model.cancel(server, place: "card")
        XCTAssertEqual(model.line("card")?.text, SiteLoginText.offline)
        await model.refresh(server)
        XCTAssertEqual(model.line("card")?.text, SiteLoginText.offline)
        await server.set(login(.waiting)); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .code); XCTAssertNil(model.line("card"), "연결이 돌아오면 코드를 그대로 쓸 수 있다")
        await server.fail(); await model.cancel(server, place: "card")
        XCTAssertNotNil(model.line("card"))
        await server.set(login(.succeeded, account: "sample-team")); await model.refresh(server)
        XCTAssertEqual(model.stage("card"), .done); XCTAssertNil(model.line("card"), "연결됨 위에 오류가 남지 않는다")
    }

    func testOnlyAMissingSignInOffersToConnect() throws {
        func problem(_ json: String) throws -> GitHubRepositories.Problem? { try JSONDecoder().decode(GitHubRepositories.self, from: Data(json.utf8)).problem }
        XCTAssertEqual(try problem(#"{"available":false,"problem":"signed_out","reason":"login","repos":[]}"#), .signedOut)
        XCTAssertEqual(try problem(#"{"available":false,"problem":"not_installed"}"#), .notInstalled)
        XCTAssertEqual(try problem(#"{"available":false,"problem":"failed"}"#), .failed)
        XCTAssertNil(try problem(#"{"available":false,"problem":"later"}"#)); XCTAssertNil(try problem(#"{"available":false,"reason":"login"}"#), "옛 서버")
    }

    /// 결재함은 끝난 카드를 다른 뷰로 갈아 끼운다. 바깥에서 '아직 → 끝남'일 때만 알린다.
    func testAnnouncesOnlyWhenTheSignInFinishes() throws {
        XCTAssertNil(SignInAnnouncer.done(nil)); XCTAssertNil(SignInAnnouncer.done(try decision("")))
        XCTAssertEqual(SignInAnnouncer.done(try decision(#","githubConnect":{"state":"open","account":null}"#)), false)
        XCTAssertEqual(SignInAnnouncer.done(try decision(#","githubConnect":{"state":"done","account":"sample-team"}"#, status: "delivered", choice: "done")), true)
        XCTAssertEqual(SignInAnnouncer.done(try decision(#","githubConnect":{"state":"closed","account":null}"#, status: "delivered", choice: "skip")), false)
    }

    func testAnotherAddressIsNotOpened() async {
        let server = FakeGitHubLogin(login(.waiting, url: "https://example.com/login/device")), model = GitHubConnectModel()
        await model.refresh(server)
        XCTAssertNil(model.login?.page); XCTAssertEqual(model.line("card")?.text, GitHubConnectText.otherPage)
    }

    // MARK: 견본 서버

    private func sample(_ kind: SampleGitHubConnect.Kind?) throws -> (SampleServer, APIClient) {
        let server = SampleServer(language: .ko)
        server.githubConnectKind = kind
        server.seedSecretaryProject()
        return (server, APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true))
    }
    private func state(_ api: APIClient) async throws -> ProjectState { try await api.request("/api/projects/\(SampleSecretaryWorkspace.projectID)/state") }

    func testSampleShowsEveryState() async throws {
        for kind in SampleGitHubConnect.Kind.allCases {
            let (server, api) = try sample(kind)
            defer { server.shutdown() }
            let found = try await state(api).decisions.first { $0.id == SampleGitHubConnect.decisionID }
            let decision = try XCTUnwrap(found)
            XCTAssertEqual(decision.signedIn, kind == .done); XCTAssertEqual(decision.status == "open", kind != .done && kind != .skipped, kind.rawValue)
            let model = GitHubConnectModel()
            for _ in 0..<3 { await model.refresh(api); model.note(decision.id) }
            let wanted: GitHubConnectStage = kind == .code ? .code : kind == .checking ? .checking : .ready
            XCTAssertEqual(model.stage(decision.id), wanted, kind.rawValue)
            XCTAssertEqual(model.line(decision.id) != nil, kind == .failed || kind == .expired, kind.rawValue)
        }
    }

    func testSampleConnectsAndFinishesTheCard() async throws {
        let (server, api) = try sample(.ready)
        defer { server.shutdown() }
        let model = GitHubConnectModel(), id = SampleGitHubConnect.decisionID
        await model.start(api, place: id)
        for _ in 0..<10 where model.stage(id) != .done { await model.refresh(api) }
        XCTAssertEqual(model.stage(id), .done)
        let project = try await state(api), decision = try XCTUnwrap(project.decisions.first { $0.id == id })
        XCTAssertTrue(decision.signedIn); XCTAssertEqual(decision.githubConnect?.account, SampleGitHubConnect.account)
    }
}

private actor FakeGitHubLogin: GitHubLoginService {
    private var now: GitHubLogin?
    private var next: Result<GitHubLogin, Error>?
    private var down = false
    private(set) var starts = 0
    private(set) var cancels = 0
    init(_ now: GitHubLogin? = nil) { self.now = now }
    func set(_ login: GitHubLogin?) { now = login; down = false }
    func answer(_ result: Result<GitHubLogin, Error>) { next = result }
    func fail() { down = true }

    func startGitHubLogin() async throws -> GitHubLogin {
        starts += 1
        guard let next else { throw URLError(.badServerResponse) }
        let login = try next.get()
        now = login
        return login
    }
    func gitHubLogin() async throws -> GitHubLogin? {
        if down { throw URLError(.networkConnectionLost) }
        return now
    }
    func cancelGitHubLogin() async throws -> GitHubLogin? {
        cancels += 1
        if down { throw URLError(.networkConnectionLost) }
        now?.phase = .cancelled; now?.code = nil; now?.url = nil
        return now
    }
}
