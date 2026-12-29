import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 세 칸의 머리: 이름 옆 메뉴, 돌아가기, 대화 위 한 줄, ⌘1~5.
@MainActor final class DeskHeadTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk(recall: Bool = false) -> (AppStore, Router) {
        let store = DeskFixture.store(recall: recall); stores.append(store)
        return (store, DeskFixture.router(store))
    }

    func testRoomsMenuOnlyWhenRoomsExist() {
        let (store, router) = desk()
        XCTAssertEqual(DeskRooms.list(store: store, router: router, drafts: store.drafts).map(\.id), ["pm", "w"])
        XCTAssertEqual(DeskRooms.list(store: store, router: router, drafts: store.drafts).map(\.title), [SecretaryText.teamNews, "화면"])
        let (hidden, other) = desk(recall: true)
        XCTAssertTrue(hidden.roomsHidden); XCTAssertEqual(DeskRooms.list(store: hidden, router: other, drafts: hidden.drafts), [])
    }

    func testRoomHasAWayBack() {
        let (store, router) = desk()
        XCTAssertFalse(DeskRooms.inside(store: store, router: router))
        for id in ["pm", "w"] {
            router.openChat(id)
            XCTAssertTrue(DeskRooms.inside(store: store, router: router), id)
            XCTAssertEqual(DeskRooms.list(store: store, router: router, drafts: store.drafts).filter(\.selected).map(\.id), [id])
            router.showSecretaryChat(messageID: nil)
            XCTAssertFalse(DeskRooms.inside(store: store, router: router))
        }
        router.openChat("w"); DeskFixture.choose("q", in: store); router.resetForProjectChange()
        XCTAssertFalse(DeskRooms.inside(store: store, router: router), "프로젝트를 바꾸면 아잉이로 돌아온다")
    }

    func testRoomsArrowShowsAProblemBeforeOpening() {
        let (store, router) = desk()
        XCTAssertFalse(store.teamThreadsNeedLook(router: router, drafts: store.drafts))
        let key = DraftStore.key(project: "p", target: "w")
        store.drafts.setText("쓰던 글", for: key)
        defer { store.drafts.setText("", for: key) }
        XCTAssertTrue(store.teamThreadsNeedLook(router: router, drafts: store.drafts))
        XCTAssertTrue(DeskRooms.list(store: store, router: router, drafts: store.drafts).last?.detail.contains("쓰던 글 있음") == true)
    }

    /// 대화 위 한 줄에는 비서 상세로 가는 단추가 붙는다(머리에 따로 단추가 없다).
    func testTroubleLineOpensTheDetail() {
        let (store, router) = desk()
        let scope = ChatScope(store: store, router: router)
        for member in [Member(id: "s", kind: "secretary", status: "error"), Member(id: "s", kind: "secretary", backend: "herdr", status: "idle")] {
            let note = scope.note(for: member, wide: false)
            XCTAssertNotNil(note?.actionTitle); note?.action?()
            XCTAssertEqual(router.panel, .status); XCTAssertEqual(router.memberID, "s")
            router.showPanel(.now)
        }
    }

    func testGateLineCoversEveryReason() {
        XCTAssertNil(ProjectGate(ProjectConnection(ok: true)))
        let expected: [(String?, ProjectGate.Action)] = [("runner_off", .startLead), ("backend_down", .openRuntime), ("archived", .manageArchive), ("other", .none), (nil, .none)]
        for (reason, action) in expected {
            let gate = ProjectGate(ProjectConnection(ok: false, reason: reason))
            XCTAssertEqual(gate?.action, action, reason ?? "-"); XCTAssertFalse(gate?.text.isEmpty ?? true)
        }
        XCTAssertEqual(ProjectGate(ProjectConnection(ok: false, reason: "runner_off", detail: "까닭"))?.text, "까닭")
    }

    #if os(macOS)
    func testMenuFollowsTheShell() {
        XCTAssertEqual(MacMove.items(panels: true), [.panel(.now), .panel(.inbox), .panel(.team), .panel(.files), .panel(.status), .composer])
        XCTAssertEqual(MacMove.items(panels: false), Destination.allCases.map(MacMove.tab))
        let (_, router) = desk()
        router.showPanel(.inbox); MacMove.panel(.inbox).run(router)
        XCTAssertTrue(router.panelOpen, "열려 있는 칸을 다시 눌러도 닫지 않는다")
        let focus = router.focusComposer
        MacMove.composer.run(router)
        XCTAssertEqual(router.focusComposer, focus + 1); XCTAssertEqual(router.panel, .inbox)
    }

    /// 켤 때 커서를 두는 것은 다른 것을 열러 오지 않았을 때만이다.
    func testWritingStartsOnlyWhenNothingElseIsOpen() {
        let (store, router) = desk()
        XCTAssertTrue(DeskHeadTests.starts(store, router)); XCTAssertFalse(DeskHeadTests.starts(store, router, covered: true))
        router.beginOpeningNotification(.inbox(projectId: "p", decisionId: "d")); XCTAssertFalse(DeskHeadTests.starts(store, router))
        router.cancelPendingNavigation(); router.showNewProject = true; XCTAssertFalse(DeskHeadTests.starts(store, router))
        router.showNewProject = false; store.pendingGlance = .inbox; XCTAssertFalse(DeskHeadTests.starts(store, router))
        store.pendingGlance = nil; DeskFixture.choose("plain", in: store); XCTAssertFalse(DeskHeadTests.starts(store, router))
    }
    private static func starts(_ store: AppStore, _ router: Router, covered: Bool = false) -> Bool {
        DeskComposer.startsWriting(store: store, router: router, covered: covered)
    }
    #endif
}
