import XCTest
@testable import IAMCEO

/// 0.4.0: 알림을 누르면 위에 떠 있던 것이 내려가고, 앱을 보는 동안의 배너와 끝난 일의 알림 정리.
@MainActor final class NotificationCoverTests: XCTestCase {
    private let server = ManagementNavigationServer.serverID
    private func link(_ kind: String, _ target: PushTarget, event: String = UUID().uuidString, server: String? = nil) throws -> NotificationLink {
        try XCTUnwrap(NotificationLink.parse(metadata: JSONEncoder().encode(PushNotificationMetadata(
            v: 1, serverId: server ?? self.server, eventId: event, kind: kind, target: target))))
    }
    private func connect(_ network: IsolatedTestNetwork) async -> AppStore {
        let store = AppStore(session: network.session, persistCredentials: false)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture"
        await store.connect()
        await store.selectProject(id: "p")
        return store
    }
    /// 위에 시트가 `layers` 겹 떠 있다. 닫으라는 신호 한 번에 한 겹씩 내려간다.
    private func covered(_ router: Router, layers: Int = 1) {
        let start = router.coverDismissal
        router.coveredBySheet = { [weak router] in (router?.coverDismissal ?? 0) - start < layers }
    }

    // MARK: 10 떠 있는 시트

    func testNotificationClearsWhateverIsOnTopBeforeMoving() async throws {
        let backend = ManagementNavigationServer()
        backend.change { $0.target = .chat(projectId: "q", memberId: "m", messageId: "old") }
        let network = try IsolatedTestNetwork(handler: backend.handle), store = await connect(network)
        defer { store.disconnect() }
        let router = Router(destination: .chat, usesPhoneNavigation: true), inbox = NotificationInbox()
        router.showArchive = true; router.showNewProject = true; covered(router, layers: 2)
        inbox.receive(try link("report_blocked", .chat(projectId: "q", memberId: "m", messageId: "old")), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertFalse(router.showArchive); XCTAssertFalse(router.showNewProject)
        XCTAssertEqual(router.coverDismissal, 2, "겹친 시트가 다 내려갈 때까지만 알린다")
        XCTAssertEqual(store.selectedProjectID, "q")
        await network.close()
    }

    func testNothingIsClosedWhenNothingCoversTheScreen() async {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.holdSheet(UUID(), true)
        router.askToLeaveSheet = { XCTFail("물을 것이 없다"); return false }
        let phone = await router.clearCover()
        XCTAssertTrue(phone); XCTAssertEqual(router.coverDismissal, 0)
        // Mac 의 시트는 창마다 따로라 예전 그대로 둔다.
        let mac = Router(destination: .chat, usesPhoneNavigation: false)
        mac.coveredBySheet = { true }; mac.showArchive = true
        let clear = await mac.clearCover()
        XCTAssertTrue(clear); XCTAssertTrue(mac.showArchive); XCTAssertEqual(mac.coverDismissal, 0)
    }

    func testUnfinishedWritingIsAskedAboutFirst() async throws {
        let backend = ManagementNavigationServer()
        let network = try IsolatedTestNetwork(handler: backend.handle), store = await connect(network)
        defer { store.disconnect() }
        let router = Router(destination: .chat, usesPhoneNavigation: true), inbox = NotificationInbox()
        router.showNewProject = true; covered(router)
        let sheet = UUID(); router.holdSheet(sheet, true)
        var asked = 0
        router.askToLeaveSheet = { asked += 1; return false }
        inbox.receive(try link("error", .team(projectId: "q", memberId: "m")), tapped: true)
        inbox.receive(try link("error", .team(projectId: "q", memberId: "m")), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertEqual(asked, 1)
        XCTAssertTrue(router.showNewProject, "계속 적기를 고르면 그 창이 그대로 남는다")
        XCTAssertEqual(router.coverDismissal, 0); XCTAssertEqual(store.selectedProjectID, "p"); XCTAssertEqual(router.destination, .chat)
        XCTAssertTrue(inbox.pending.isEmpty, "나중에 불쑥 열리지 않는다")
        // 닫고 이동을 고르면 옮긴다.
        router.askToLeaveSheet = { true }
        let left = await router.clearCover()
        XCTAssertTrue(left); XCTAssertFalse(router.showNewProject); XCTAssertEqual(router.coverDismissal, 1)
        router.holdSheet(sheet, false); XCTAssertFalse(router.holdsSheet)
        await network.close()
    }

    func testWritingStaysWhenTheNotificationLeadsNowhere() async throws {
        let backend = ManagementNavigationServer()
        backend.change { $0.targetStatus = 404 }
        let network = try IsolatedTestNetwork(handler: backend.handle), store = await connect(network)
        defer { store.disconnect() }
        let router = Router(destination: .chat, usesPhoneNavigation: true), inbox = NotificationInbox()
        router.showNewProject = true; covered(router); router.holdSheet(UUID(), true)
        router.askToLeaveSheet = { XCTFail("갈 곳이 없으면 묻지 않는다"); return true }
        inbox.receive(try link("decision", .inbox(projectId: "q", decisionId: "d")), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertTrue(router.showNewProject); XCTAssertEqual(router.coverDismissal, 0)
        XCTAssertEqual(router.destination, .chat); XCTAssertEqual(store.selectedProjectID, "p")
        XCTAssertNotNil(store.notificationNotice); XCTAssertNil(store.pendingNotification)
        await network.close()
    }

    func testCheckingAgainDoesNotCloseWhatWasOpenedMeanwhile() async throws {
        let backend = ManagementNavigationServer()
        backend.change { $0.targetStatus = 500 }
        let network = try IsolatedTestNetwork(handler: backend.handle), store = await connect(network)
        defer { store.disconnect() }
        let router = Router(destination: .chat, usesPhoneNavigation: true), inbox = NotificationInbox()
        inbox.receive(try link("decision", .inbox(projectId: "q", decisionId: "d")), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertNotNil(store.pendingNotification, "망 오류면 다시 확인하려고 남겨 둔다")
        // 그 사이 파일 미리보기를 열었다.
        covered(router)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertEqual(router.coverDismissal, 0)
        backend.change { $0.targetStatus = 200 }
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertEqual(router.coverDismissal, 1, "정말 옮길 때 내린다")
        XCTAssertEqual(store.selectedProjectID, "q"); XCTAssertNil(store.pendingNotification)
        await network.close()
    }

    func testLeavingTheWritingOpensTheCheckedNotification() async throws {
        let network = try IsolatedTestNetwork(handler: ManagementNavigationServer().handle), store = await connect(network)
        defer { store.disconnect() }
        let router = Router(destination: .chat, usesPhoneNavigation: true), inbox = NotificationInbox()
        router.showNewProject = true; covered(router); router.holdSheet(UUID(), true)
        var asked = 0
        router.askToLeaveSheet = { asked += 1; return true }
        inbox.receive(try link("decision", .inbox(projectId: "q", decisionId: "d")), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertEqual(asked, 1); XCTAssertFalse(router.showNewProject)
        XCTAssertEqual(store.selectedProjectID, "q"); XCTAssertEqual(router.destination, .inbox)
        XCTAssertFalse(router.isOpeningNotification)
        await network.close()
    }

    func testAnotherServerClosesTheArchiveToo() {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.showArchive = true
        router.resetForConnectionChange()
        XCTAssertFalse(router.showArchive)
    }

    func testAnAlertThatStaysDoesNotBlockTheMoveForever() async {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.coveredBySheet = { true }
        let start = ContinuousClock.now
        let clear = await router.clearCover()
        XCTAssertTrue(clear); XCTAssertLessThan(ContinuousClock.now - start, .seconds(6))
    }

    // MARK: 12·17 앱을 보는 동안의 배너

    func testWaitingItemsOfOtherProjectsShowABanner() async throws {
        let network = try IsolatedTestNetwork(handler: ManagementNavigationServer().handle), store = await connect(network)
        defer { store.disconnect() }
        let waiting: [(String, (String) -> PushTarget)] = [("decision", { .inbox(projectId: $0, decisionId: "d") }),
            ("approval_wait", { .team(projectId: $0, memberId: "m") }), ("error", { .team(projectId: $0, memberId: "m") })]
        for (kind, target) in waiting {
            XCTAssertTrue(store.showsForegroundBanner(try link(kind, target("q"))), "\(kind): 다른 프로젝트의 것은 화면 어디에도 나오지 않는다")
            XCTAssertFalse(store.showsForegroundBanner(try link(kind, target("p"))), "\(kind): 보는 프로젝트의 것은 예전처럼 조용하다")
            XCTAssertFalse(store.showsForegroundBanner(try link(kind, target("gone"))))
            XCTAssertFalse(store.showsForegroundBanner(try link(kind, target("q"), server: "33333333-3333-4333-8333-333333333333")))
        }
        // 답할 것이 아닌 소식은 다른 프로젝트의 것이라도 조용하다.
        XCTAssertFalse(store.showsForegroundBanner(try link("todo_created", .projectHome(projectId: "q"))))
        XCTAssertFalse(store.showsForegroundBanner(try link("report_complete", .chat(projectId: "q", memberId: "m", messageId: "x"))))
        XCTAssertTrue(store.showsForegroundBanner(try link("tailnet_off", .home)))
        await network.close()
    }

    func testManyWaitingItemsOfOneProjectRingOnce() throws {
        let inbox = NotificationInbox(), start = Date(timeIntervalSince1970: 1_000)
        inbox.showsBanner = { _ in true }
        func item(_ project: String) throws -> NotificationLink { try link("decision", .inbox(projectId: project, decisionId: "d")) }
        XCTAssertEqual(inbox.presentation(for: try item("q"), now: start), .banner)
        XCTAssertEqual(inbox.presentation(for: try item("q"), now: start + 20), .list, "잇달아 온 것은 소리 없이 목록에만 남는다")
        XCTAssertEqual(inbox.presentation(for: try item("r"), now: start + 21), .banner, "다른 프로젝트는 따로 센다")
        XCTAssertEqual(inbox.presentation(for: try item("q"), now: start + 61), .banner)
        // 비서의 글은 예전처럼 하나하나 보인다.
        let reply = try link("secretary_reply", .chat(projectId: "q", memberId: "s", messageId: "x"))
        XCTAssertEqual(inbox.presentation(for: reply, now: start), .banner); XCTAssertEqual(inbox.presentation(for: reply, now: start + 1), .banner)
        inbox.showsBanner = { _ in false }
        XCTAssertEqual(inbox.presentation(for: try item("z"), now: start), .none)
    }

    func testTailscaleNotificationExplainsItselfWithoutAConnection() async throws {
        let store = AppStore(persistCredentials: false), router = Router(destination: .files, usesPhoneNavigation: true), inbox = NotificationInbox()
        inbox.receive(try link("tailnet_off", .home), tapped: true)
        await store.processNotifications(router: router, inbox: inbox)
        XCTAssertEqual(router.navigationNotice, "서버 Mac의 Tailscale이 꺼져 있었습니다. 연결되지 않으면 Mac에서 Tailscale을 켜 주세요.")
        XCTAssertTrue(inbox.pending.isEmpty); XCTAssertEqual(router.destination, .files, "보던 화면은 옮기지 않는다")
    }

    // MARK: 11 끝난 일의 알림

    func testOnlyFinishedItemsOfTheReadProjectAreSettled() throws {
        func settled(_ link: NotificationLink, _ decisions: [Decision] = [], _ members: [Member] = [], project: String = "p") -> Bool {
            link.isSettled(serverID: server.uppercased(), projectID: project, decisions: decisions, members: members)
        }
        func decision(_ status: String) -> [Decision] { [Decision(id: "d", projectId: "p", status: status)] }
        func member(_ status: String, _ error: String? = nil) -> [Member] {
            var member = Member(id: "m", projectId: "p", kind: "worker", status: status); member.lastError = error; return [member]
        }
        let asked = try link("decision", .inbox(projectId: "p", decisionId: "d"))
        XCTAssertFalse(settled(asked, decision("open")))
        for status in ["answered", "delivered", "closed"] { XCTAssertTrue(settled(asked, decision(status)), status) }
        XCTAssertFalse(settled(asked), "받은 상태에 없으면 아직 들어오지 않은 것일 수 있다")
        XCTAssertFalse(settled(asked, decision("answered"), project: "q"))
        XCTAssertFalse(settled(try link("decision", .inbox(projectId: "p", decisionId: "d"), server: "33333333-3333-4333-8333-333333333333"), decision("answered")))
        let approval = try link("approval_wait", .team(projectId: "p", memberId: "m"))
        XCTAssertFalse(settled(approval, [], member("blocked"))); XCTAssertTrue(settled(approval, [], member("working"))); XCTAssertFalse(settled(approval))
        let failed = try link("error", .team(projectId: "p", memberId: "m"))
        XCTAssertFalse(settled(failed, [], member("error"))); XCTAssertFalse(settled(failed, [], member("idle", "실패"))); XCTAssertTrue(settled(failed, [], member("idle")))
        XCTAssertFalse(settled(try link("report_complete", .chat(projectId: "p", memberId: "m", messageId: "x")), decision("answered"), member("idle")), "보고는 여기서 지우지 않는다")
    }

    func testDeliveredNoticesAreSweptAfterAReadAndNotOnEveryRead() async throws {
        let network = try IsolatedTestNetwork(handler: ManagementNavigationServer().handle), store = await connect(network)
        defer { store.disconnect() }
        var sweeps: [(project: String, before: Date)] = []
        store.clearSettledNotices = { _, project, _, _, before in sweeps.append((project, before)) }
        store.settledNoticeKey = nil
        let start = Date()
        await store.refresh()
        XCTAssertEqual(sweeps.map(\.project), ["p"])
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(sweeps.first).before, start)
        XCTAssertLessThanOrEqual(try XCTUnwrap(sweeps.first).before, Date())
        await store.refresh()
        XCTAssertEqual(sweeps.count, 1, "기다리는 일이 그대로면 다시 훑지 않는다")
        await network.close()
    }
}
