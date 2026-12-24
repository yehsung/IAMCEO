import CoreGraphics
import ImageIO
import XCTest
@testable import IAMCEO

/// 켜 둔 프로그램·미리 보기·남은 프로그램을 답하는 가짜 서버.
private actor FakePrograms: ProgramsService, PreviewService, LeftoversService {
    private var list: [ProgramRun]
    private var left: [LeftoverProgram]
    private var failure: APIError?
    private var tickets: [Result<PreviewTicket, APIError>]
    /// 켠 뒤 물을 때마다 차례로 되는 상태. 비면 켜자마자 켜진다.
    private var boot: [ProgramRun.State] = []
    private(set) var ticketCalls = 0
    private(set) var stopCalls: [[String]] = []

    init(_ list: [ProgramRun] = [], left: [LeftoverProgram] = [], tickets: [Result<PreviewTicket, APIError>] = []) {
        self.list = list; self.left = left; self.tickets = tickets
    }
    func fail(_ error: APIError?) { failure = error }
    func become(_ list: [ProgramRun]) { self.list = list }
    func boots(_ states: [ProgramRun.State]) { boot = states }

    func runs(projectID: String) async throws -> ProgramRunList {
        if let failure { throw failure }
        if !boot.isEmpty, !list.isEmpty { list[0].state = boot.removeFirst() }
        var result = try JSONDecoder().decode(ProgramRunList.self, from: Data(#"{"runs":[]}"#.utf8))
        result.runs = list
        return result
    }
    func startRun(id: String) async throws -> ProgramRun { try set(id, boot.isEmpty ? .running : boot.removeFirst()) }
    func stopRun(id: String) async throws -> ProgramRun { try set(id, .stopped) }
    private func set(_ id: String, _ state: ProgramRun.State) throws -> ProgramRun {
        if let failure { throw failure }
        guard let at = list.firstIndex(where: { $0.id == id }) else { throw APIError(status: 404, message: "없는 항목입니다") }
        list[at].state = state
        return list[at]
    }
    func previewTicket(runID: String) async throws -> PreviewTicket {
        ticketCalls += 1
        guard !tickets.isEmpty else { throw APIError(status: 500, message: "") }
        return try (tickets.count > 1 ? tickets.removeFirst() : tickets[0]).get()
    }
    func leftovers() async throws -> LeftoverList {
        if let failure { throw failure }
        var result = try JSONDecoder().decode(LeftoverList.self, from: Data(#"{"observedAt":"","items":[]}"#.utf8))
        result.items = left
        return result
    }
    func stopLeftovers(ids: [String]) async throws -> LeftoverStopResult {
        stopCalls.append(ids)
        if let failure { throw failure }
        let stopped = ids.filter { $0 != "stuck" }
        left.removeAll { stopped.contains($0.id) }
        return LeftoverStopResult(stopped: stopped, skipped: ids.filter { $0 == "stuck" })
    }
}

/// 미리 보기가 웹 화면에 열라고 한 것.
@MainActor private final class Shown {
    var hosts: [String] = [], passwords: [String] = [], paths: [String] = []
    func listen(to model: PreviewModel) {
        model.show = { route, path in self.hosts.append(route.host); self.passwords.append(route.ticket.password); self.paths.append(path) }
    }
}

/// 0.4.0 켜 둔 프로그램, 미리 보기의 길, 남은 프로그램.
@MainActor final class ProgramsTests: XCTestCase {
    private func run(_ id: String = "r1", state: ProgramRun.State = .running, screen: Bool = true) -> ProgramRun {
        ProgramRun(id: id, projectId: "p", memberId: "m", memberName: "화면", name: "가게 화면", screen: screen, port: 43_007, state: state, command: "npm run dev")
    }
    private func ticket(address: String? = "10.1.2.3", password: String = "one") -> PreviewTicket {
        PreviewTicket(host: "r0011.localhost", address: address, port: 43_007, proxyPort: 7879, username: "u", password: password, expiresAt: "")
    }
    private func route(address: Bool = false) -> PreviewRoute { PreviewRoute(ticket: ticket(), proxyHost: "mac.ts.net", usesAddress: address) }
    private func url(_ text: String) throws -> URL { try XCTUnwrap(URL(string: text)) }

    // MARK: 이동

    func testPageStaysInsideItsOwnAddress() throws {
        let inside = route()
        XCTAssertEqual(PreviewNavigation.decide(try url("http://r0011.localhost:43007/cart?x=1#top"), route: inside, mainFrame: true), .allow)
        XCTAssertEqual(PreviewNavigation.decide(try url("http://localhost:43007/cart?x=1#top"), route: inside, mainFrame: true), .move("/cart?x=1#top"))
        XCTAssertEqual(PreviewNavigation.decide(try url("http://127.0.0.1:43007"), route: inside, mainFrame: true), .move("/"))
        // 다른 포트의 이 기기 주소(IAMCEO 서버 포함)와 다른 프로그램의 이름은 열지 않는다.
        for text in ["http://localhost:7878/", "http://localhost/", "https://localhost:43007/", "http://10.1.2.3:43007/", "http://r0011.localhost:43008/"] {
            XCTAssertEqual(PreviewNavigation.decide(try url(text), route: inside, mainFrame: true), .block, text)
        }
        XCTAssertEqual(PreviewNavigation.decide(try url("http://10.1.2.3:43007/a"), route: route(address: true), mainFrame: true), .allow)
        XCTAssertEqual(PreviewNavigation.decide(nil, route: inside, mainFrame: true), .block)
    }

    func testOutsideLinksAskAndOtherAppsAreBlocked() throws {
        let away = try url("https://example.com/pay")
        XCTAssertEqual(PreviewNavigation.decide(away, route: route(), mainFrame: true), .ask(away))
        // 페이지 안의 작은 틀은 바깥 웹 주소를 그대로 쓴다.
        XCTAssertEqual(PreviewNavigation.decide(away, route: route(), mainFrame: false), .allow)
        for text in ["iamceo://open", "tel:01000000000", "file:///etc/hosts", "javascript:alert(1)", "https://user:pw@example.com/"] {
            XCTAssertEqual(PreviewNavigation.decide(try url(text), route: route(), mainFrame: true), .block, text)
        }
        XCTAssertEqual(PreviewNavigation.decide(try url("tel:01000000000"), route: route(), mainFrame: false), .block)
    }

    func testOnlyLocalLinksOpenThePreview() throws {
        let link = try XCTUnwrap(PreviewLink(try url("http://localhost:43007/cart?id=3")))
        XCTAssertEqual(link.port, 43_007); XCTAssertEqual(link.path, "/cart?id=3")
        for text in ["https://localhost:43007/", "http://localhost/", "http://example.com:43007/", "http://u:p@localhost:43007/", "mailto:a@example.com"] {
            XCTAssertNil(PreviewLink(try url(text)), text)
        }
    }

    // MARK: 표

    private func model(_ server: FakePrograms, path: String = "/") -> PreviewModel {
        let model = PreviewModel(run: run(), path: path) { (server, "mac.ts.net") }
        model.pause = {}
        return model
    }

    func testExpiredTicketIsRenewedOnlyOnceAtTheSamePlace() async throws {
        let server = FakePrograms([run()], tickets: [.success(ticket()), .success(ticket(password: "two"))])
        let model = model(server, path: "/cart")
        let shown = Shown()
        shown.listen(to: model)
        await model.open(); model.finished()
        XCTAssertEqual(model.phase, .ready)
        model.path = "/pay"
        await model.failed(.refused)
        XCTAssertEqual(shown.passwords, ["one", "two"]); XCTAssertEqual(shown.paths, ["/cart", "/pay"])
        // 새 표도 거절되면 되풀이하지 않고 멈춘다.
        await model.failed(.refused)
        let calls = await server.ticketCalls
        XCTAssertEqual(calls, 2); XCTAssertEqual(shown.hosts.count, 2)
        guard case .failed = model.phase else { return XCTFail("멈추지 않음") }
    }

    func testDeviceThatDoesNotReachTheNameUsesTheAddress() async {
        let server = FakePrograms([run()], tickets: [.success(ticket())])
        let model = model(server)
        let shown = Shown()
        shown.listen(to: model)
        await model.open()
        await model.failed(.unreachable)
        XCTAssertEqual(shown.hosts, ["r0011.localhost", "10.1.2.3"])
        let calls = await server.ticketCalls
        XCTAssertEqual(calls, 1)
    }

    func testStoppedProgramOffersToTurnOn() async {
        let refusal = APIError(status: 409, message: "", code: "preview_unavailable")
        let server = FakePrograms([run(state: .stopped)], tickets: [.failure(refusal), .success(ticket())])
        let model = model(server)
        await model.open()
        XCTAssertEqual(model.phase, .off)
        let shown = Shown()
        shown.listen(to: model)
        await model.turnOn()
        XCTAssertEqual(shown.hosts.count, 1); XCTAssertEqual(model.run.state, .running); XCTAssertEqual(model.phase, .opening)
    }

    /// 서버는 켜기에 바로 답하고 화면은 몇 초 뒤에 열린다. 그동안 표를 청하지 않고 기다렸다가 연다.
    func testTurningOnWaitsUntilTheScreenIsUp() async {
        let refusal = APIError(status: 409, message: "", code: "preview_unavailable")
        let server = FakePrograms([run(state: .stopped)], tickets: [.failure(refusal), .success(ticket())])
        let model = model(server), shown = Shown()
        shown.listen(to: model)
        await model.open()
        await server.boots([.starting, .starting, .starting, .running])
        await model.turnOn()
        let calls = await server.ticketCalls
        XCTAssertEqual(calls, 2); XCTAssertEqual(shown.hosts.count, 1); XCTAssertEqual(model.phase, .opening); XCTAssertFalse(model.starting)
    }

    func testOpeningAProgramThatIsStillStartingWaitsToo() async {
        let refusal = APIError(status: 409, message: "", code: "preview_unavailable")
        let server = FakePrograms([run()], tickets: [.failure(refusal), .success(ticket())])
        await server.boots([.starting, .starting, .running])
        let model = model(server), shown = Shown()
        shown.listen(to: model)
        await model.open()
        XCTAssertEqual(shown.hosts.count, 1); XCTAssertEqual(model.phase, .opening)
    }

    func testWaitingForTheScreenEnds() async {
        let refusal = APIError(status: 409, message: "", code: "preview_unavailable")
        let server = FakePrograms([run(state: .stopped)], tickets: [.failure(refusal)])
        let model = model(server)
        await model.open()
        await server.boots(Array(repeating: .starting, count: PreviewModel.looks + 1))
        await model.turnOn()
        guard case .failed = model.phase else { return XCTFail("끝나지 않음") }
        // 켜다가 멈춘 것은 이유와 함께 꺼짐으로 돌아온다.
        await server.become([run(state: .stopped)]); await model.open()
        await server.boots([.starting, .failed])
        await model.turnOn()
        XCTAssertEqual(model.phase, .off); XCTAssertEqual(model.startIssue, "켜지 못했어요")
    }

    func testCommandThatNeedsApprovalSaysSo() async {
        let refusal = APIError(status: 409, message: "", code: "preview_unavailable")
        let server = FakePrograms([run(state: .stopped)], tickets: [.failure(refusal), .failure(refusal), .success(ticket())])
        let model = model(server), shown = Shown()
        shown.listen(to: model)
        await model.open()
        await server.boots([.waiting])
        await model.turnOn()
        XCTAssertEqual(model.phase, .approval)
        await model.open()
        XCTAssertEqual(model.phase, .approval); XCTAssertTrue(shown.hosts.isEmpty)
        // 결재함에서 승인해 켜진 뒤.
        await server.become([run()]); await model.open()
        XCTAssertEqual(shown.hosts.count, 1)
    }

    func testCancelledMovesAreNotFailures() {
        XCTAssertNil(PreviewRecovery.failure(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
        XCTAssertNil(PreviewRecovery.failure(NSError(domain: "WebKitErrorDomain", code: 102)))
        XCTAssertEqual(PreviewRecovery.failure(NSError(domain: "kCFErrorDomainCFNetwork", code: 310)), .refused)
        XCTAssertEqual(PreviewRecovery.failure(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotFindHost)), .unreachable)
    }

    // MARK: 의견

    func testFeedbackTextLeavesOutLoginValues() {
        XCTAssertEqual(PreviewFeedback.place("/cart?token=abc#part"), "/cart")
        XCTAssertEqual(PreviewFeedback.place("/#/cart?token=abc"), "/#/cart")
        XCTAssertEqual(PreviewFeedback.place("/?token=abc#/cart"), "/#/cart")
        XCTAssertEqual(PreviewFeedback.place("/#access_token=abc"), "/")
        let text = PreviewFeedback.text(comment: " 버튼을 키워 주세요 ", name: "가게 화면", port: 43_007, path: "/cart?token=abc")
        XCTAssertTrue(text.hasPrefix("버튼을 키워 주세요\n\n"), text)
        XCTAssertTrue(text.hasSuffix("http://localhost:43007/cart"), text)
    }

    func testFeedbackResultSaysWhereTheTextIs() {
        typealias Result = AppStore.PreviewFeedbackResult
        XCTAssertEqual(Result.after(sent: true, text: "가", draft: ""), .sent)
        XCTAssertEqual(Result.after(sent: false, text: "가", draft: "가"), .unsent)
        // 답을 잃은 메시지는 입력창으로 돌아오지 않는다.
        XCTAssertEqual(Result.after(sent: false, text: "가", draft: ""), .unconfirmed)
        XCTAssertEqual(Set([Result.sent, .kept, .unsent, .unconfirmed].map(\.notice)).count, 4)
    }

    func testStrokeIsDrawnWhereItWasPut() throws {
        let context = try XCTUnwrap(CGContext(data: nil, width: 200, height: 100, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); context.fill(CGRect(x: 0, y: 0, width: 200, height: 100))
        // 위쪽 4분의 1 높이의 가로선.
        let data = try XCTUnwrap(PreviewFeedback.render(try XCTUnwrap(context.makeImage()), strokes: [[CGPoint(x: 0.1, y: 0.25), CGPoint(x: 0.9, y: 0.25)]]))
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.width, 200); XCTAssertEqual(image.height, 100)
        context.draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 100))
        let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        func green(_ x: Int, _ y: Int) -> UInt8 { pixels[y * context.bytesPerRow + x * 4 + 1] }
        XCTAssertLessThan(green(100, 25), 120); XCTAssertGreaterThan(green(100, 75), 230)
    }

    // MARK: 목록

    func testAnotherProjectNeverShowsTheOldList() async {
        let model = ProgramsModel()
        await model.load(FakePrograms([run()]), projectID: "p")
        XCTAssertEqual(model.screens(in: "p").map(\.id), ["r1"]); XCTAssertEqual(model.list(in: "p", memberID: "m").count, 1)
        XCTAssertTrue(model.list(in: "q").isEmpty); XCTAssertTrue(model.list(in: nil).isEmpty)
        XCTAssertTrue(model.list(in: "p", memberID: "다른 팀장").isEmpty)
    }

    func testFailedSwitchKeepsTheRowAndSaysWhy() async {
        let server = FakePrograms([run()]), model = ProgramsModel()
        await model.load(server, projectID: "p")
        await server.fail(APIError(status: 409, message: "지금은 끌 수 없어요"))
        await model.setOn(false, id: "r1", service: server)
        XCTAssertEqual(model.runs.first?.state, .running); XCTAssertEqual(model.issues["r1"], "지금은 끌 수 없어요"); XCTAssertTrue(model.busy.isEmpty)
        await server.fail(nil)
        await model.setOn(false, id: "r1", service: server)
        XCTAssertEqual(model.runs.first?.state, .stopped); XCTAssertNil(model.issues["r1"]); XCTAssertTrue(model.screens(in: "p").isEmpty)
    }

    /// 켜는 중 → 켜짐, 스스로 꺼짐은 그 프로젝트의 사건으로만 온다. 목록을 보이는 화면이 따라 읽게 알린다.
    func testProjectEventsAskTheListToBeReadAgainOnce() async throws {
        let helper = RealtimeNetworkTests()
        let server = CoordinatorServer(), clock = CoordinatorClock(), factory = CoordinatorSockets()
        let network = try IsolatedTestNetwork { request in
            guard request.url?.path == "/api/capabilities" else { return try server.handle(request) }
            return IsolatedTestHTTPReply(data: try JSONEncoder().encode(ServerCapabilities(contractVersion: 2, capabilities: CapabilityFlags(realtime: true, programs: true))))
        }
        guard let store = try await helper.connected(server, network, clock, factory) else { return }
        defer { store.disconnect() }
        guard let socket = await factory.sockets.first else { return XCTFail("소켓 없음") }
        func event(_ seq: Int, _ project: String) async throws {
            server.change { $0.seq = seq }
            try await helper.frame(socket, #"{"type":"project","epoch":"E","seq":\#(seq),"project":{"id":"\#(project)"}}"#)
            await helper.eventually { store.receivedCursor?.seq == seq }
        }
        if store.programsPulse != nil { await settleAndAdvance(clock, .milliseconds(500)); await helper.eventually { store.programsPulse == nil } }
        let before = store.programsRevision
        try await event(1, "q")
        XCTAssertNil(store.programsPulse, "다른 프로젝트의 일")
        try await event(2, "p"); try await event(3, "p")
        XCTAssertEqual(store.programsRevision, before, "잠깐 모은다")
        await settleAndAdvance(clock, .milliseconds(500))
        await helper.eventually { store.programsRevision == before + 1 && store.programsPulse == nil }
        // 순번이 건너뛰면 그 사이에 프로그램의 일이 있었을 수 있다.
        try await event(9, "q")
        XCTAssertNotNil(store.programsPulse)
        await settleAndAdvance(clock, .milliseconds(500))
        await helper.eventually { store.programsRevision == before + 2 }
    }

    func testServersWithoutProgramsAreNotAskedAgain() {
        let store = AppStore(persistCredentials: false)
        store.noteProgramsChanged()
        XCTAssertNil(store.programsPulse)
    }

    func testProgramStatesReadPlainly() {
        XCTAssertEqual(ProgramText.state(run()), "켜짐")
        var stopped = run(state: .stopped); stopped.stopReason = .idle
        XCTAssertEqual(ProgramText.state(stopped), "24시간 동안 쓰지 않아 껐어요")
        XCTAssertEqual(ProgramText.summary([run(), stopped]), "1개 켜짐"); XCTAssertEqual(ProgramText.summary([stopped]), "켜진 것 없음")
        XCTAssertFalse(run(screen: false).canPreview)
    }

    // MARK: 남은 프로그램

    func testStoppingLeftoversGoesInBatchesAndReportsWhatStayed() async {
        let items = (0..<230).map { LeftoverProgram(id: $0 == 0 ? "stuck" : "x\($0)", kind: .browser, bytes: 1_000) }
        let server = FakePrograms(left: items), model = LeftoversModel()
        await model.load(server)
        XCTAssertEqual(model.bytes, 230_000)
        await model.stop(items.map(\.id), service: server)
        let sizes = await server.stopCalls.map(\.count)
        XCTAssertEqual(sizes, [200, 30]); XCTAssertEqual(model.items.map(\.id), ["stuck"])
        XCTAssertEqual(model.note, "프로그램 229개를 껐어요. 나머지는 그사이 끝났거나 끌 수 없었어요."); XCTAssertTrue(model.stopping.isEmpty)
    }

    func testNothingStoppedIsNotCounted() async {
        let server = FakePrograms(left: [LeftoverProgram(id: "stuck", kind: .browser)]), model = LeftoversModel()
        await model.load(server)
        await model.stop(["stuck"], service: server)
        XCTAssertEqual(model.note, "그사이 끝났거나 끌 수 없는 프로그램이에요.")
    }

    func testLeftoverSummary() {
        XCTAssertEqual(LeftoverText.summary(count: 0, bytes: nil), "없음"); XCTAssertEqual(LeftoverText.summary(count: 2, bytes: nil), "2개")
        XCTAssertEqual(LeftoverText.summary(count: 9, bytes: 11_274_289_152), "9개 · 10.5 GB")
    }

    // MARK: 능력 값

    func testOldServersShowNothing() {
        let store = AppStore(persistCredentials: false)
        XCTAssertFalse(store.usesPrograms); XCTAssertTrue(store.previewScreens.isEmpty)
        XCTAssertNil(store.previewLink(URL(string: "http://localhost:43007/")!))
    }
}
