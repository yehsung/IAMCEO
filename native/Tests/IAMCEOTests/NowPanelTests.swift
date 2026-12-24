import XCTest
@testable import IAMCEO

#if os(macOS)
/// 0.4.1 '지금' 칸: 무엇이 어느 차례로 나오고, 빈 묶음은 빠지며, 누르려던 줄이 바뀌지 않는다.
@MainActor final class NowPanelTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk() -> (AppStore, Router) {
        let store = DeskFixture.store()
        stores.append(store)
        return (store, DeskFixture.router(store))
    }

    func testEveryHomeItemHasAPlace() {
        XCTAssertEqual(NowContents.Section.allCases, [.turn, .working, .schedules, .files, .todos, .previews, .github])
        let full = NowContents(missingReports: 0, turn: 2, working: 1, schedules: 1, files: 3, todos: 1, previews: 1, github: 1, finished: 4)
        XCTAssertEqual(full.sections, NowContents.Section.allCases)
    }

    func testEmptySectionsDisappear() {
        XCTAssertTrue(NowContents().isClear)
        XCTAssertTrue(NowContents(finished: 12).isClear, "끝난 요청만 있으면 하실 일이 없는 것이다")
        XCTAssertEqual(NowContents(working: 2, files: 1).sections, [.working, .files])
        XCTAssertEqual(NowContents(missingReports: 1).sections, [.turn], "빠진 결과 보고도 내 차례다")
    }

    func testContentsFollowTheState() throws {
        let (store, _) = desk()
        XCTAssertTrue(NowContents(store).isClear)
        var state = try XCTUnwrap(store.state)
        state.decisions = [Decision(id: "d", projectId: "p", status: "open")]
        state.files = (0..<5).map { FileDoc(id: "f\($0)", projectId: "p", createdAt: "2026-01-0\($0 + 1)T00:00:00Z") }
        store.state = state
        let now = NowContents(store)
        XCTAssertEqual(now.turn, 1); XCTAssertEqual(now.files, NowContents.recentFiles)
        XCTAssertEqual(now.sections, [.turn, .files])
    }

    func testFinishedRequestOpensItsLayer() {
        let (_, router) = desk()
        router.showPanel(.now); router.nowRoute = .finished
        XCTAssertEqual(NowPanel.key(router.nowRoute), "finished")
        router.leavePanelDetail()
        XCTAssertNil(router.nowRoute); XCTAssertEqual(router.panel, .now)
    }

    func testScheduleFocusOpensTheList() {
        let (_, router) = desk()
        router.showPanel(.files); router.openSchedules(focus: "s1")
        XCTAssertEqual(router.panel, .now); XCTAssertEqual(router.nowRoute, .schedules(focus: "s1"))
        // 그 줄로 옮긴 뒤 찾던 것만 비워도 같은 한 겹이라 화면이 다시 밀리지 않는다.
        XCTAssertEqual(NowPanel.key(.schedules(focus: "s1")), NowPanel.key(.schedules(focus: nil)))
    }

    func testHqShowsItsOwnWork() {
        let done = [Message(id: "m1", kind: "완료", title: "정리")]
        XCTAssertEqual(HqNow.finished(done).map(\.id), ["m1"])
        XCTAssertNil(HqNow.doing(Member(id: "s", status: "idle")))
        XCTAssertEqual(HqNow.doing(Member(id: "s", status: "working", now: "소식 찾기"))?.text, "소식 찾기")
    }

    func testBlockedRequestsComeFirst() {
        let open = [OwnerRequest(id: "a", projectId: "p", summary: "가", stage: .inProgress), OwnerRequest(id: "b", projectId: "p", summary: "나", stage: .blocked),
                    OwnerRequest(id: "c", projectId: "p", summary: "다", stage: .done)]
        XCTAssertEqual(NowRequests.working(OwnerRequestList(open: open, closed: [])).map(\.id), ["b", "a"], "막힌 것이 위, 끝난 것은 뺀다")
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
