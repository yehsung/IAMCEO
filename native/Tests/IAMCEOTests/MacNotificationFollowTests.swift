#if os(macOS)
import AppKit
import XCTest
@testable import IAMCEO

/// 알림이 읽는 서버. 모든 요청은 가로채고, 소켓은 CoordinatorSockets 가 대신한다.
private final class FollowServer: @unchecked Sendable {
    static let first = "277551bf-cf60-4ecd-a450-1fd3e695a8d8", second = "32c3c71b-2e9b-4f02-9edc-d23d372d418f"
    private let lock = NSLock()
    private var id = FollowServer.first
    private var projects = [ProjectSummary(id: "p")]
    private var decisions: [Decision] = []
    private var reads: [String] = []
    private var asked = 0, answers = false
    /// 스크립트 알림을 아직 서버가 맡고 있는 서버. 끄는 요청은 처음 refusals 번 실패한다.
    private var scripted = false, refusals = 0, patches: [String?] = []
    var settingsPatches: [String?] { lock.withLock { patches } }
    func keepScriptNotifications(failing count: Int) { lock.withLock { scripted = true; refusals = count } }
    /// 앞부분을 물은 수. 답은 시험이 answerPreviews 를 부를 때까지 미룬다.
    var previewReads: Int { lock.withLock { asked } }
    func answerPreviews() { lock.withLock { answers = true } }
    /// 상태를 읽은 프로젝트(알림의 기준을 잡거나 끊긴 동안의 일을 찾을 때, 앱이 화면을 읽을 때).
    var stateReads: Int { lock.withLock { reads.count } }
    func become(_ next: String) { lock.withLock { id = next } }
    func open(_ decision: Decision) { lock.withLock { decisions.append(decision) } }
    @discardableResult func add(_ project: ProjectSummary) -> [ProjectSummary] { lock.withLock { projects.append(project); return projects } }

    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        try lock.withLock {
            func reply<Value: Encodable>(_ value: Value) throws -> IsolatedTestHTTPReply {
                IsolatedTestHTTPReply(data: try JSONEncoder().encode(value))
            }
            // 앱이 알림을 맡은 서버(스크립트 알림 꺼짐)다.
            var settings = Settings(); settings.macScriptNotifications = scripted
            let path = request.url!.path
            if path == "/api/bootstrap" { return try reply(Bootstrap(settings: settings, projects: projects)) }
            if path == "/api/capabilities" { return try reply(ServerCapabilities(contractVersion: 2, capabilities: CapabilityFlags(realtime: false, noticePreview: true))) }
            if path == "/api/runtime" { return try reply(RuntimeDiagnostics()) }
            if path == "/api/push/status" { return try reply(PushStatus(serverId: id, supported: true, providers: [])) }
            if path == "/api/settings" {
                if request.httpMethod == "PATCH" {
                    patches.append(request.value(forHTTPHeaderField: "If-Match"))
                    if refusals > 0 { refusals -= 1; return IsolatedTestHTTPReply(status: 503) }
                    scripted = false; settings.macScriptNotifications = false
                    if request.value(forHTTPHeaderField: "If-Match") != nil { return try reply(SettingsWriteResult(settings: settings, revision: 8)) }
                }
                return try reply(settings)
            }
            if path == "/api/sync" {
                return try reply(SyncSnapshot(protocolVersion: 2, cursor: SyncCursor(epoch: "E", seq: 1), requestedProjectId: nil, projectStatus: .none,
                                              bootstrap: Bootstrap(settings: settings, projects: projects), state: nil, revisions: SyncRevisions(settings: 7)))
            }
            let parts = path.split(separator: "/").map(String.init)
            if parts.count == 4, parts[1] == "projects", parts[3] == "state" {
                reads.append(parts[2])
                return try reply(ProjectState(project: Project(id: parts[2]), decisions: decisions.filter { $0.projectId == parts[2] }))
            }
            if parts.count == 4, parts[1] == "messages", parts[3] == "preview" {
                asked += 1
                return IsolatedTestHTTPReply(data: Data(#"{"text":"로그인 화면을 고쳤어요."}"#.utf8), beforeDelivery: { [self] in
                    while !lock.withLock({ answers }), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
                })
            }
            return IsolatedTestHTTPReply(status: 404)
        }
    }
}

@MainActor private final class FollowDelivery: MacNotificationDelivering {
    private(set) var identifiers: [String] = []
    private(set) var texts: [String] = []
    func requestPermission() async throws -> Bool { true }
    func deliver(identifier: String, title: String, body: String, thread: String?, metadata: Data, quiet: Bool) async throws { identifiers.append(identifier); texts.append(title + "\n" + body) }
    func deliverNotice(identifier: String, title: String, body: String) async throws { identifiers.append(identifier) }
    func clear() {}
}

/// 0.4.0(C7): 알림 점검을 0.5초 돌기에서 '바뀔 때'로 바꿨다. 놓치면 알림이 오지 않으므로, 알림이 실제로 뜨는 데까지 본다.
/// 30초 확인은 시험이 깨울 때만 돈다: 아래에서 알림이 뜨면 관찰만으로 알아챈 것이다.
@MainActor final class MacNotificationFollowTests: XCTestCase {
    @MainActor private final class Rig {
        let server = FollowServer(), sockets = CoordinatorSockets(), delivery = FollowDelivery(), router = Router()
        /// 바뀐 뒤의 짧은 기다림. asleep 이면 시험이 깨울 때까지 멈춘다.
        let settle = ManualPause(), fallback = ManualPause()
        var asleep = false
        let network: IsolatedTestNetwork, store: AppStore
        private(set) var service: MacNotificationService!

        init() throws {
            _ = NSApplication.shared
            network = try IsolatedTestNetwork(handler: server.handle)
            store = AppStore(session: network.session, persistCredentials: false, lowPowerMode: false)
            let monitor = ObservedCheck(pause: { [weak self] duration in
                guard let self else { throw CancellationError() }
                if duration >= .seconds(30) { try await self.fallback.pause(duration) }
                else if self.asleep { try await self.settle.pause(duration) }
                else { try await Task.sleep(for: .milliseconds(5)) }
            })
            let sockets = self.sockets
            service = MacNotificationService(defaults: nil, delivery: delivery, monitor: monitor,
                                             makeRealtime: { RealtimeClient(factory: sockets) })
        }
        func connect() async {
            store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture"
            await store.connect()
        }
        func socketCount() async -> Int { await sockets.sockets.count }
        /// n 번째(1부터) 알림 소켓이 붙기를 기다려 인사를 보낸다.
        func greet(_ n: Int, file: StaticString = #filePath, line: UInt = #line) async throws {
            await pollUntil("알림 소켓 \(n)", file: file, line: line) { await self.socketCount() >= n }
            let last = await sockets.sockets.last
            let socket = try XCTUnwrap(last, file: file, line: line)
            try await socket.enqueue(.success(Data(#"{"type":"hello","protocol":2,"epoch":"E","seq":0,"heartbeatMs":15000,"staleAfterMs":45000}"#.utf8)))
        }
        func send(_ decision: Decision, seq: Int = 1) async throws { try await send("decision", decision, seq: seq) }
        func send(_ type: String, _ item: some Encodable, seq: Int = 1) async throws {
            let value = try JSONSerialization.jsonObject(with: JSONEncoder().encode(item))
            let frame = try JSONSerialization.data(withJSONObject: ["type": type, "epoch": "E", "seq": seq, type: value])
            try await sockets.sockets.last?.enqueue(.success(frame))
        }
        func close() async {
            service.stop(); store.disconnect()
            await network.close()
        }
    }
    private func quiet() async { try? await Task.sleep(for: .milliseconds(150)) }
    private func decision(_ id: String, _ project: String = "p") -> Decision { Decision(id: id, projectId: project, status: "open") }

    /// 0.4.0 세 칸: 화면에 펼쳐 둔 결재와 늘 보이는 비서 대화는 조용히, 그 밖은 결재함이 열려 있어도 알린다.
    private func shown(_ router: Router, front: String = "s") -> MacNotificationPolicy.ShownPlaces {
        MacNotificationPolicy.ShownPlaces(places: Set(Destination.allCases.filter { router.shows($0) }), decisionID: router.shownDecisionID,
                                          memberID: router.shownMemberID, chatTarget: router.chatTarget ?? front, covered: false)
    }
    private func hides(_ target: PushTarget, _ router: Router, project: String = "p") -> Bool {
        MacNotificationPolicy.isVisible(target, frontmost: true, projectID: project, shown: shown(router))
    }

    func testExpandedDecisionAndOpenChatStayQuiet() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        router.showPanel(.inbox); router.inboxReview.expandedID = "d1"
        XCTAssertTrue(hides(.inbox(projectId: "p", decisionId: "d1"), router))
        XCTAssertTrue(hides(.chat(projectId: "p", memberId: "s", messageId: "m"), router), "칸이 열려 있어도 대화는 보인다")
        router.openMember("w")
        XCTAssertTrue(hides(.team(projectId: "p", memberId: "w"), router)); XCTAssertTrue(hides(.chat(projectId: "p", memberId: "s", messageId: "m"), router))
        XCTAssertFalse(hides(.chat(projectId: "p", memberId: "s", messageId: "m"), router, project: "q"))
    }

    func testOtherDecisionStillNotifies() {
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let router = DeskFixture.router(store)
        router.showPanel(.inbox); router.inboxReview.expandedID = "d1"
        XCTAssertFalse(hides(.inbox(projectId: "p", decisionId: "d2"), router))
        router.closePanel()
        XCTAssertFalse(hides(.inbox(projectId: "p", decisionId: "d1"), router), "칸을 닫으면 펼친 것도 보이지 않는다")
        router.openMember("w"); router.showPanel(.files)
        XCTAssertFalse(hides(.team(projectId: "p", memberId: "w"), router))
    }

    func testAnotherConnectionMovesTheSocketAndItsNotifications() async throws {
        let rig = try Rig()
        await rig.service.setEnabled(true)
        rig.service.follow(store: rig.store, router: rig.router)
        await quiet()
        let none = await rig.socketCount()
        XCTAssertEqual(none, 0, "연결하기 전에는 소켓이 없다")
        await rig.connect()
        XCTAssertEqual(rig.store.serverID, FollowServer.first)
        try await rig.greet(1)
        try await rig.send(decision("d1"))
        await pollUntil("첫 서버의 알림") { rig.delivery.identifiers == ["\(FollowServer.first):decision:d1"] }
        let firstSocket = await rig.sockets.sockets.first
        let old = try XCTUnwrap(firstSocket)

        rig.server.become(FollowServer.second)
        rig.store.disconnect()
        await rig.connect()
        XCTAssertEqual(rig.store.serverID, FollowServer.second)
        try await rig.greet(2)
        await pollUntil("앞 연결의 소켓은 닫는다") { await old.closeCount == 1 }
        try await rig.send(decision("d2"))
        await pollUntil("새 서버의 알림") { rig.delivery.identifiers.count == 2 }
        XCTAssertEqual(rig.delivery.identifiers.last, "\(FollowServer.second):decision:d2")

        rig.store.disconnect()
        let lastSocket = await rig.sockets.sockets.last
        let current = try XCTUnwrap(lastSocket)
        await pollUntil("연결을 끊으면 소켓도 닫는다") { await current.closeCount == 1 }
        let count = await rig.socketCount()
        XCTAssertEqual(count, 2)
        await rig.close()
    }

    func testAnAddedProjectReachesTheDockBadgeAndNotifies() async throws {
        let rig = try Rig()
        await rig.service.setEnabled(true)
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        try await rig.greet(1)
        await pollUntil("할 일이 없으면 배지도 없다") { NSApp.dockTile.badgeLabel == nil }
        rig.store.bootstrap?.projects = rig.server.add(ProjectSummary(id: "q", needsCount: 3))
        await pollUntil("더한 프로젝트의 수") { NSApp.dockTile.badgeLabel == "3" }
        try await rig.send(decision("d1", "q"))
        await pollUntil("더한 프로젝트의 알림") { rig.delivery.identifiers == ["\(FollowServer.first):decision:d1"] }
        let count = await rig.socketCount()
        XCTAssertEqual(count, 1, "목록이 바뀌어도 소켓은 그대로다")
        await rig.close()
        XCTAssertNil(NSApp.dockTile.badgeLabel)
    }

    func testTurningNotificationsOnReadsTheBaselineAndTurningThemOffStaysQuiet() async throws {
        let rig = try Rig()
        rig.server.open(decision("old"))
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        try await rig.greet(1)
        try await rig.send(decision("off"))
        await quiet()
        XCTAssertEqual(rig.delivery.identifiers, [], "꺼 두면 알리지 않는다")
        let before = rig.server.stateReads

        await rig.service.setEnabled(true)
        try await rig.greet(2)
        await pollUntil("켜면 기준부터 읽는다") { rig.server.stateReads > before }
        try await rig.send(decision("old"))
        try await rig.send(decision("new"), seq: 2)
        await pollUntil("켠 뒤의 알림") { !rig.delivery.identifiers.isEmpty }
        XCTAssertEqual(rig.delivery.identifiers, ["\(FollowServer.first):decision:new"], "켜기 전부터 있던 것은 새것이 아니다")

        await rig.service.setEnabled(false)
        try await rig.send(decision("later"), seq: 3)
        await quiet()
        XCTAssertEqual(rig.delivery.identifiers.count, 1)
        // 다시 켜면 새 소켓으로 다시 잇는다.
        await rig.service.setEnabled(true)
        try await rig.greet(3)
        try await rig.send(decision("again"))
        await pollUntil("다시 켠 뒤의 알림") { rig.delivery.identifiers.last == "\(FollowServer.first):decision:again" }
        await rig.close()
    }

    /// 서버의 스크립트 알림을 끄는 요청이 한 번 실패해도, 서버의 지금 값을 읽고 다시 맡아 알림이 온다.
    func testTakingOverNotificationsRecoversFromOneFailure() async throws {
        let rig = try Rig()
        await rig.service.setEnabled(true)
        rig.server.keepScriptNotifications(failing: 1)
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        await pollUntil("실패한 까닭") { rig.service.permissionNotice != nil }
        await pollUntil("다시 맡음", timeout: .seconds(20)) { rig.server.settingsPatches.count == 2 }
        XCTAssertEqual(rig.server.settingsPatches, [nil, "\"7\""], "두 번째는 방금 읽은 판 번호로 보낸다")
        try await rig.greet(1)
        await pollUntil("까닭을 지운다") { rig.service.permissionNotice == nil }
        try await rig.send(decision("d1"))
        await pollUntil("알림") { rig.delivery.identifiers == ["\(FollowServer.first):decision:d1"] }
        await rig.close()
    }

    func testReconnectingBringsNotificationsBack() async throws {
        let rig = try Rig()
        await rig.service.setEnabled(true)
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        try await rig.greet(1)
        try await rig.send(decision("d1"))
        await pollUntil("첫 알림") { rig.delivery.identifiers.count == 1 }
        // 소켓만 끊김: 끊긴 동안 생긴 결재를 다시 붙을 때(3초 뒤) 알린다.
        rig.server.open(decision("d1")); rig.server.open(decision("missed"))
        try await rig.sockets.sockets.last?.enqueue(.failure(URLError(.networkConnectionLost)))
        await pollUntil("끊긴 동안의 알림", timeout: .seconds(20)) { rig.delivery.identifiers.count == 2 }
        XCTAssertEqual(rig.delivery.identifiers.last, "\(FollowServer.first):decision:missed")
        // 앱이 같은 서버에 새로 연결함: 새 연결로 소켓을 옮긴다.
        rig.store.disconnect()
        await rig.connect()
        try await rig.greet(3)
        try await rig.send(decision("d3"))
        await pollUntil("다시 연결한 뒤의 알림") { rig.delivery.identifiers.last == "\(FollowServer.first):decision:d3" }
        await rig.close()
    }

    /// 0.4.0: 앞부분을 기다리는 사이 연결이 새로 맺어지면 그 알림을 버리지 않고 정해진 문구로 띄운다. 새 연결은 그 글을 기준으로만 잡는다.
    func testAConnectionReplacedWhileWaitingForThePreviewStillNotifies() async throws {
        let rig = try Rig()
        rig.server.add(ProjectSummary(id: "s", name: "가게", secretaryMode: true))
        rig.service.setShowsPreview(true)
        await rig.service.setEnabled(true)
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        try await rig.greet(1)
        await pollUntil("서버의 기능") { rig.store.serverNoticePreview }
        func report(_ id: String) -> Message { Message(id: id, projectId: "s", at: "2026-01-01T00:00:00.000Z", memberId: "m", who: "비서", kind: "완료") }
        try await rig.send("message", report("m1"))
        await pollUntil("앞부분을 묻는다") { rig.server.previewReads == 1 }
        XCTAssertEqual(rig.delivery.identifiers, [])
        rig.store.disconnect()
        await rig.connect()
        try await rig.greet(2)
        await pollUntil("기다리던 알림") { rig.delivery.identifiers == ["\(FollowServer.first):report_complete:m1"] }
        XCTAssertEqual(rig.delivery.texts, ["가게\n" + String(localized: "완료 보고가 도착했습니다")], "앞부분 없이 정해진 문구다")

        // 연결이 그대로면 앞부분이 보인다.
        rig.server.answerPreviews()
        await pollUntil("다시 붙은 서버의 기능") { rig.store.serverNoticePreview }
        try await rig.send("message", report("m2"))
        await pollUntil("앞부분이 든 알림") { rig.delivery.texts.count == 2 }
        XCTAssertEqual(rig.delivery.texts.last?.hasSuffix("\n로그인 화면을 고쳤어요."), true)
        await rig.close()
    }

    /// 앱이 잠든 동안(타이머가 멈춘 동안) 연결이 바뀌었다가, 깨어나 기다림이 끝나는 순간 새 연결을 따라간다.
    func testWakingUpFollowsWhatChangedWhileAsleep() async throws {
        let rig = try Rig()
        await rig.service.setEnabled(true)
        rig.service.follow(store: rig.store, router: rig.router)
        await rig.connect()
        try await rig.greet(1)
        await pollUntil("30초 기다림") { rig.fallback.waiting == 1 }
        await quiet()

        rig.asleep = true
        rig.server.become(FollowServer.second)
        rig.store.disconnect()
        await rig.connect()
        await quiet()
        let during = await rig.socketCount()
        XCTAssertEqual(during, 1, "잠든 동안에는 확인하지 않는다")
        // 깨어남: 30초 기다림이 먼저 끝난다. 짧은 기다림은 아직 멈춰 있어도 새 연결을 따라간다.
        rig.fallback.fire()
        try await rig.greet(2)
        try await rig.send(decision("d2"))
        await pollUntil("깨어난 뒤의 알림") { rig.delivery.identifiers == ["\(FollowServer.second):decision:d2"] }
        // 짧은 기다림이 뒤늦게 끝나도 같은 연결이면 소켓을 다시 만들지 않는다.
        rig.asleep = false
        rig.settle.fire()
        await quiet()
        let after = await rig.socketCount()
        XCTAssertEqual(after, 2)
        await rig.close()
    }
}
#endif
