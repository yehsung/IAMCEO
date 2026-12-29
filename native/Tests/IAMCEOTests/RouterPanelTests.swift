import Foundation
import XCTest
@testable import IAMCEO

/// 세 칸으로 그릴 저장소와 라우터. 비서 모드 프로젝트 둘(p, q)과 보통 프로젝트 하나(plain).
@MainActor enum DeskFixture {
    static let mode = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")
    static let roster = [Member(id: "s", projectId: "p", name: "비서", kind: "secretary"), Member(id: "pm", projectId: "p", name: "총괄", kind: "conductor"),
                         Member(id: "w", projectId: "p", name: "화면", kind: "worker")]

    static func store(recall: Bool = false, defaults: UserDefaults? = nil) -> AppStore {
        let store = AppStore(persistCredentials: false, navigationDefaults: defaults, restoreCredentials: false)
        store.allowsPanels = true
        store.serverFeatures = ServerFeatures(recall: recall)
        store.bootstrap = Bootstrap(projects: [ProjectSummary(id: "p", secretaryMode: true), ProjectSummary(id: "q", secretaryMode: true), ProjectSummary(id: "plain")])
        if defaults != nil { store.writeNamespace = "server" }
        choose("p", in: store)
        return store
    }
    static func choose(_ id: String, in store: AppStore) {
        store.selectedProjectID = id
        store.state = ProjectState(project: Project(id: id, secretary: id == "plain" ? nil : mode), members: roster)
    }
    static func router(_ store: AppStore, destination: Destination = .home) -> Router {
        let router = Router(destination: destination, usesPhoneNavigation: false)
        store.registerRouter(router)
        router.settleDesk()
        return router
    }
}

/// 0.4.0 세 칸 화면에서 옮겨 가기. 화면을 바꾸던 모든 길이 제 칸에 놓이고, 대화와 다른 칸의 것은 남는다.
@MainActor final class RouterPanelTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk(recall: Bool = false) -> (AppStore, Router) {
        let store = DeskFixture.store(recall: recall)
        stores.append(store)
        return (store, DeskFixture.router(store))
    }
    private func apply(_ route: NotificationRoute, _ router: Router) {
        router.applyNotification(route, afterProjectChange: false, resetRevision: router.projectResetRevision)
    }

    func testStartsOnTheChatWithNowOpen() {
        let (_, router) = desk()
        XCTAssertTrue(router.panels); XCTAssertEqual(router.destination, .chat); XCTAssertEqual(router.panel, .aing); XCTAssertTrue(router.panelOpen)
    }

    func testEveryRoadLandsInItsPanel() {
        let roads: [(String, (Router) -> Void, SidePanel, (Router) -> Bool)] = [
            ("홈", { $0.go(.home) }, .aing, { _ in true }),
            ("결재함", { $0.go(.inbox) }, .inbox, { _ in true }),
            ("팀", { $0.go(.team) }, .team, { _ in true }),
            ("자료", { $0.go(.files) }, .files, { _ in true }),
            ("결재 하나", { $0.openDecision("d") }, .inbox, { $0.decisionID == "d" }),
            ("자료 하나", { $0.openFile("f") }, .files, { $0.fileID == "f" }),
            ("팀원 하나", { $0.openMember("w") }, .team, { $0.memberID == "w" }),
            ("요청판", { $0.openRequestBoard(focus: "rq") }, .aing, { $0.requestBoardFocusID == "rq" && !$0.requestBoardSheet }),
            ("요청 항목", { $0.openRequestItems(projectID: "p", requestID: "rq") }, .aing, { $0.requestBoardFocusID == "rq" && $0.requestItems == nil }),
            ("예약", { $0.openSchedules(focus: "s1") }, .aing, { $0.nowRoute == .schedules(focus: "s1") }),
        ]
        for (name, road, panel, holds) in roads {
            let (_, router) = desk()
            router.showPanel(panel == .files ? .inbox : .files); router.closePanel()
            road(router)
            XCTAssertEqual(router.panel, panel, name); XCTAssertTrue(router.panelOpen, name); XCTAssertEqual(router.destination, .chat, name); XCTAssertTrue(holds(router), name)
        }
    }

    func testChatRequestsKeepThePanel() {
        let (_, router) = desk()
        router.showPanel(.files)
        let asked = router.deskChatRequest
        router.openChat("w"); XCTAssertEqual(router.chatTarget, "w")
        router.showSecretaryChat(messageID: "m"); XCTAssertNil(router.chatTarget); XCTAssertEqual(router.chatMessageID, "m")
        XCTAssertEqual(router.panel, .files); XCTAssertTrue(router.panelOpen); XCTAssertEqual(router.deskChatRequest, asked + 2, "덮은 칸만 이 표시로 닫는다")
    }

    func testShowsAnswersForPanelsAndTabs() {
        let (_, router) = desk()
        router.openFile("f")
        XCTAssertTrue(router.shows(.chat)); XCTAssertTrue(router.shows(.files)); XCTAssertFalse(router.shows(.inbox))
        XCTAssertEqual(router.shownFileID, "f"); XCTAssertEqual(router.reviewPlace, .files); XCTAssertFalse(router.foldsInlineDecisions)
        router.showPanel(.inbox); router.inboxReview.expandedID = "d"
        XCTAssertNil(router.shownFileID, "다른 칸 뒤의 자료는 보이지 않는다"); XCTAssertEqual(router.shownDecisionID, "d"); XCTAssertTrue(router.foldsInlineDecisions)
        router.closePanel()
        XCTAssertFalse(router.shows(.inbox)); XCTAssertNil(router.shownDecisionID); XCTAssertEqual(router.reviewPlace, .chat); XCTAssertFalse(router.foldsInlineDecisions)
        let plain = Router(destination: .files, usesPhoneNavigation: false); plain.fileID = "f"; plain.memberID = "w"
        XCTAssertTrue(plain.shows(.files)); XCTAssertFalse(plain.shows(.chat)); XCTAssertEqual(plain.shownFileID, "f"); XCTAssertEqual(plain.shownMemberID, "w")
    }

    func testBackReturnsToWhereTheDetailWasOpened() {
        let (_, router) = desk()
        router.showPanel(.inbox); router.openFile("f", from: .inbox)
        XCTAssertEqual(router.panel, .files); XCTAssertEqual(router.panelOrigins[.files], .inbox)
        router.leavePanelDetail()
        XCTAssertEqual(router.panel, .inbox); XCTAssertNil(router.fileID)
        router.openFile("f"); router.leavePanelDetail()
        XCTAssertEqual(router.panel, .files, "대화에서 열었으면 그 칸의 목록으로"); XCTAssertNil(router.fileID)
        // 나가는 움직임을 그리는 동안에는 상세를 남겨 둔다.
        router.panelsAttached = true
        router.showPanel(.aing); router.openMember("w", from: .aing); router.leavePanelDetail()
        XCTAssertEqual(router.panel, .aing); XCTAssertEqual(router.memberID, "w")
        router.finishLeavingDetail(); XCTAssertNil(router.memberID)
        // 나가던 칸에 새 상세를 열면 그것은 지우지 않는다.
        router.openMember("w", from: .aing); router.leavePanelDetail(); router.openMember("pm"); router.finishLeavingDetail()
        XCTAssertEqual(router.memberID, "pm")
    }

    func testTappingTheOpenPanelReturnsToItsList() {
        let (_, router) = desk()
        router.openFile("f"); router.tapPanel(.files); XCTAssertNil(router.fileID); XCTAssertEqual(router.panel, .files)
        router.openFile("f"); router.tapPanel(.inbox); router.tapPanel(.files); XCTAssertEqual(router.fileID, "f", "다른 칸에 갔다 오면 읽던 것이 남는다")
        router.openSchedules(); router.tapPanel(.aing); XCTAssertNil(router.nowRoute)
        router.closePanel(); router.togglePanel(); XCTAssertTrue(router.panelOpen); XCTAssertEqual(router.panel, .aing)
    }

    func testProjectChangeRestoresItsOwnPanelAndDropsSelections() throws {
        let name = "desk-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = DeskFixture.store(defaults: defaults); stores.append(store)
        let router = DeskFixture.router(store)
        router.openFile("f"); router.chatTarget = "w"
        DeskFixture.choose("q", in: store); router.resetForProjectChange()
        XCTAssertEqual(router.panel, .aing); XCTAssertTrue(router.panelOpen, "처음 여는 프로젝트는 지금이 열려 있다"); XCTAssertNil(router.fileID); XCTAssertNil(router.chatTarget)
        router.showPanel(.status); router.closePanel()
        let jumps = router.panelJumps
        DeskFixture.choose("p", in: store); router.resetForProjectChange()
        XCTAssertEqual(router.panel, .files); XCTAssertTrue(router.panelOpen); XCTAssertEqual(router.panelJumps, jumps + 1, "밀림 없이 놓는다")
        DeskFixture.choose("q", in: store); router.resetForProjectChange()
        XCTAssertEqual(router.panel, .status); XCTAssertFalse(router.panelOpen)
    }

    /// 두 프로젝트의 칸이 같아도 앞 프로젝트의 상세를 밀어내지 않고 바로 바꾼다.
    func testSamePanelInAnotherProjectIsPlacedAnew() throws {
        let name = "desk-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = DeskFixture.store(defaults: defaults); stores.append(store)
        let router = DeskFixture.router(store)
        router.showPanel(.files)
        DeskFixture.choose("q", in: store); router.resetForProjectChange(); router.showPanel(.files); router.openFile("f")
        let jumps = router.panelJumps
        DeskFixture.choose("p", in: store); router.resetForProjectChange()
        XCTAssertEqual(router.panel, .files); XCTAssertNil(router.fileID); XCTAssertEqual(router.panelJumps, jumps + 1)
        router.openFile("f"); XCTAssertEqual(router.panelJumps, jumps + 1, "사람이 여는 것은 민다")
    }

    /// 비서 칸이나 팀의 상세에서 연 자료는 뒤로 가면 누른 칸으로 돌아온다.
    func testFileOpenedFromAPanelGoesBackThere() {
        let (_, router) = desk()
        router.showPanel(.aing); router.openFile("f", from: .aing); router.leavePanelDetail(); XCTAssertEqual(router.panel, .aing)
        router.openMember("w"); router.openFile("f", from: .team); router.leavePanelDetail()
        XCTAssertEqual(router.panel, .team); XCTAssertEqual(router.memberID, "w", "보던 팀원 상세로 돌아온다")
    }

    func testNotificationsAndWidgetsLandInPanels() {
        let (_, router) = desk()
        apply(NotificationRoute(target: .inbox(projectId: "p", decisionId: "d")), router)
        XCTAssertEqual(router.panel, .inbox); XCTAssertEqual(router.decisionID, "d"); XCTAssertNil(router.decisionSheet)
        apply(NotificationRoute(target: .team(projectId: "p", memberId: "w")), router)
        XCTAssertEqual(router.panel, .team); XCTAssertEqual(router.memberID, "w")
        apply(NotificationRoute(target: .team(projectId: "p", memberId: "s"), memberInChat: true), router)
        XCTAssertEqual(router.panel, .team, "본사도 팀 칸에서 연다"); XCTAssertEqual(router.memberID, "s")
        apply(NotificationRoute(target: .projectHome(projectId: "p")), router)
        XCTAssertEqual(router.panel, .inbox, "할 일 알림은 iPhone 처럼 결재함에서 연다"); XCTAssertTrue(router.todosRequested, "할 일까지 내려간다")
        var widget = NotificationRoute(target: .home); widget.screen = .inbox
        apply(widget, router); XCTAssertEqual(router.panel, .inbox)
        widget.screen = .chat; apply(widget, router); XCTAssertEqual(router.panel, .inbox); XCTAssertEqual(router.destination, .chat)
    }

    func testNotificationForAnotherProjectDoesNotMoveThePanelFirst() {
        let (_, router) = desk()
        router.showPanel(.files)
        router.beginOpeningNotification(.inbox(projectId: "q", decisionId: "d")); XCTAssertEqual(router.panel, .files)
        router.beginOpeningNotification(.inbox(projectId: "p", decisionId: "d")); XCTAssertEqual(router.panel, .inbox)
    }

    func testChatNotificationKeepsTheOpenFile() {
        let (_, router) = desk()
        router.openFile("f")
        apply(NotificationRoute(target: .chat(projectId: "p", memberId: "s", messageId: "m"), chatMessageID: "m"), router)
        XCTAssertEqual(router.fileID, "f"); XCTAssertEqual(router.panel, .files); XCTAssertEqual(router.chatMessageID, "m")
        apply(NotificationRoute(target: .inbox(projectId: "p", decisionId: "d")), router)
        XCTAssertEqual(router.fileID, "f", "결재 알림도 읽던 자료를 닫지 않는다")
    }

    /// 프로젝트가 바뀐 알림: 화면이 두 바뀜(프로젝트, 뼈대)을 어느 차례로 알려도 알림이 제 칸에 놓이고 옛 탭도 남는다.
    func testNotificationSurvivesEnteringAndLeavingTheDesk() {
        for deskFirst in [true, false] {
            let store = DeskFixture.store(); stores.append(store)
            DeskFixture.choose("plain", in: store)
            let router = DeskFixture.router(store, destination: .files)
            XCTAssertEqual(router.destination, .files)
            func change(_ id: String, _ route: NotificationRoute) {
                let revision = router.projectResetRevision
                DeskFixture.choose(id, in: store)
                router.applyNotification(route, afterProjectChange: true, resetRevision: revision)
                if deskFirst { router.settleDesk(); router.resetForProjectChange() } else { router.resetForProjectChange(); router.settleDesk() }
            }
            change("p", NotificationRoute(target: .inbox(projectId: "p", decisionId: "d")))
            XCTAssertEqual(router.panel, .inbox, "\(deskFirst)"); XCTAssertEqual(router.decisionID, "d"); XCTAssertEqual(router.destination, .chat)
            change("plain", NotificationRoute(target: .team(projectId: "plain", memberId: "w")))
            XCTAssertEqual(router.memberID, "w", "\(deskFirst)"); XCTAssertFalse(router.panels)
            // 화면(AppShell)이 탭이 바뀐 것을 알린다. 알림이 옮긴 것이면 상세가 남고, 사람이 옮기면 닫힌다.
            router.tabMoved(); XCTAssertEqual(router.memberID, "w", "\(deskFirst)")
            router.go(.files); router.tabMoved(); XCTAssertNil(router.memberID)
            router.openMember("w"); router.go(.team); router.tabMoved(); XCTAssertNil(router.memberID, "사람이 간 팀 탭")
        }
    }

    func testPlainProjectsAndArchiveKeepTabs() {
        let store = DeskFixture.store(); stores.append(store)
        DeskFixture.choose("plain", in: store)
        let router = DeskFixture.router(store, destination: .team)
        XCTAssertFalse(router.panels)
        router.openFile("f"); XCTAssertEqual(router.destination, .files)
        router.openRequestBoard(); XCTAssertTrue(router.requestBoardSheet)
        router.openSchedules(); XCTAssertNil(router.nowRoute); XCTAssertFalse(router.canOpenSchedules)
        // 세 칸에 갔다 와도 보던 탭이 그대로다.
        DeskFixture.choose("p", in: store); router.settleDesk(); router.settleDesk()
        XCTAssertEqual(router.destination, .chat); router.showPanel(.inbox)
        DeskFixture.choose("plain", in: store); router.settleDesk()
        XCTAssertEqual(router.destination, .files)
    }

    /// 보관함은 먼저 '홈으로'를 부르고, 화면의 바뀜은 그 뒤에 온다.
    func testArchiveOpenedFromPanelsShowsItsHome() {
        let store = DeskFixture.store(); stores.append(store)
        DeskFixture.choose("plain", in: store)
        let router = DeskFixture.router(store, destination: .files)
        DeskFixture.choose("p", in: store); router.settleDesk()
        // 보관함은 서버를 읽어야 열린다. 세 칸이 꺼지는 것만 흉내 낸다.
        store.allowsPanels = false
        XCTAssertFalse(router.panels)
        router.showInMainWindow(.home); router.settleDesk()
        XCTAssertEqual(router.destination, .home)
    }

    func testNewWorkNeverMovesThePanel() {
        let (store, router) = desk()
        router.showPanel(.files)
        store.state?.decisions = [Decision(id: "d", projectId: "p", status: "open")]
        store.state?.messages = [Message(id: "m", projectId: "p", at: "1", memberId: "s", kind: "완료")]
        router.settleDesk()
        XCTAssertEqual(router.panel, .files); XCTAssertNil(router.decisionID)
    }

    func testChoosingAPanelCancelsAnOpeningNotification() {
        for choose in [{ $0.showPanel(.files) }, { $0.tapPanel(.files) }, { $0.closePanel() }] as [(Router) -> Void] {
            let (_, router) = desk()
            router.beginOpeningNotification(.inbox(projectId: "p", decisionId: "d"))
            choose(router)
            XCTAssertFalse(router.isOpeningNotification)
        }
    }

    func testChoosingAPanelKeepsAPendingMessageJump() {
        let (_, router) = desk()
        router.showSecretaryChat(messageID: "m")
        let revision = router.navigationRevision
        router.tapPanel(.inbox); router.closePanel(); router.togglePanel()
        XCTAssertEqual(router.navigationRevision, revision); XCTAssertEqual(router.chatMessageID, "m")
    }

    func testBringingTheWindowForwardKeepsAnOverlaidPanel() {
        let (_, router) = desk()
        router.showPanel(.inbox)
        let asked = router.deskChatRequest, windows = router.mainWindowRequest
        router.showMainWindow()
        XCTAssertEqual(router.deskChatRequest, asked); XCTAssertEqual(router.mainWindowRequest, windows + 1); XCTAssertTrue(router.panelOpen)
    }
}
