import XCTest
@testable import IAMCEO

#if os(macOS)
/// 비서 칸(Mac 의 첫 칸): iPhone 에서 얼굴을 누르면 나오는 화면과 같은 부품이다.
@MainActor final class NowPanelTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk() -> (AppStore, Router) {
        let store = DeskFixture.store()
        stores.append(store)
        return (store, DeskFixture.router(store))
    }

    func testTheFirstTabIsTheSecretary() {
        XCTAssertEqual(SidePanel.allCases.first, .aing); XCTAssertEqual(SidePanel.aing.title, SecretaryCharacter.name)
        XCTAssertEqual(SidePanel(rawValue: "now"), .aing, "앞 판의 '지금' 칸 기억도 여기로 온다")
    }

    func testEveryOldRoadLeadsToTheSecretaryTab() {
        let (_, router) = desk()
        let roads: [(String, () -> Void)] = [("요청 카드", { router.openRequestBoard(focus: "r") }), ("예약", { router.openSchedules(focus: nil) }), ("홈", { router.go(.home) })]
        for (name, go) in roads {
            router.showPanel(.files); go()
            XCTAssertEqual(router.panel, .aing, name); XCTAssertTrue(router.panelOpen, name)
        }
    }

    func testRequestFocusLeavesTheSchedules() {
        let (_, router) = desk()
        router.openSchedules(focus: nil); XCTAssertNotNil(router.nowRoute)
        router.openRequestBoard(focus: "r")
        XCTAssertNil(router.nowRoute, "요청을 열면 '지금 일'로 돌아온다")
    }

    func testScheduleFocusOpensTheList() {
        let (_, router) = desk()
        router.showPanel(.files); router.openSchedules(focus: "s1")
        XCTAssertEqual(router.panel, .aing); XCTAssertEqual(router.nowRoute, .schedules(focus: "s1"))
        router.leavePanelDetail()
        XCTAssertNil(router.nowRoute); XCTAssertEqual(router.panel, .aing)
    }

    /// 자료 하나를 연 자료 칸만 넓다. 팀장 화면과 목록은 그대로다.
    func testOnlyAnOpenFileWidensThePanel() {
        let (_, router) = desk()
        for panel in SidePanel.allCases { router.showPanel(panel); XCTAssertFalse(router.panelReading, panel.rawValue) }
        router.openFile("f"); XCTAssertEqual(router.panel, .files); XCTAssertTrue(router.panelReading)
        router.openMember("m"); XCTAssertEqual(router.panel, .team); XCTAssertFalse(router.panelReading)
        router.showPanel(.files); XCTAssertTrue(router.panelReading, "보던 자료로 돌아오면 다시 넓다")
        router.leavePanelDetail(); XCTAssertFalse(router.panelReading)
    }

    /// 답하거나 할 것의 수는 결재함 하나가 세고, 비서 칸에는 배지가 없다.
    func testTheInboxTabCarriesTheCount() throws {
        let (store, _) = desk()
        var state = try XCTUnwrap(store.state)
        state.decisions = [Decision(id: "d", projectId: "p", status: "open")]
        var todo = Todo(id: "t"); todo.done = false; state.todos = [todo]
        store.state = state
        XCTAssertEqual(PanelBadge(.inbox, store: store).count, 2); XCTAssertNotNil(PanelBadge(.inbox, store: store).spoken)
        for panel in [SidePanel.aing, .files, .status] { let badge = PanelBadge(panel, store: store); XCTAssertTrue(badge.count == 0 && !badge.dot && badge.spoken == nil, panel.rawValue) }
    }

    func testHqShowsItsOwnWork() {
        let done = [Message(id: "m1", kind: "완료", title: "정리")]
        XCTAssertEqual(HqNow.finished(done).map(\.id), ["m1"])
        XCTAssertNil(HqNow.doing(Member(id: "s", status: "idle")))
        XCTAssertEqual(HqNow.doing(Member(id: "s", status: "working", now: "소식 찾기"))?.text, "소식 찾기")
    }

    func testLateRowsDoNotStealATap() {
        let shift = TapShift(), start = Date()
        XCTAssertTrue(shift.allowsTap(start))
        shift.mark(start)
        XCTAssertFalse(shift.allowsTap(start.addingTimeInterval(0.2)), "방금 밀린 줄의 체크는 받지 않는다")
        XCTAssertTrue(shift.allowsTap(start.addingTimeInterval(0.5)))
    }

    func testRowsKeepTheirOrderUnderThePointer() {
        struct Row: Identifiable, Equatable { let id: String; var note = "" }
        let fresh = [Row(id: "new"), Row(id: "b", note: "바뀜"), Row(id: "a")]
        XCTAssertEqual(SteadyOrder.keep(fresh, held: nil), fresh)
        XCTAssertEqual(SteadyOrder.keep(fresh, held: ["a", "b", "gone"]), [Row(id: "a"), Row(id: "b", note: "바뀜"), Row(id: "new")], "값은 새것, 차례는 보던 대로")
    }
}
#endif
