import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0 세 칸 화면의 폭 셈. 화면 없이 숫자만 본다.
final class DeskLayoutTests: XCTestCase {
    private func resolve(_ window: CGFloat, _ sidebar: CGFloat, _ panel: SidePanel?, hand: Bool = false, kept: Bool = false, was: Bool = false) -> DeskLayout {
        DeskLayout.resolve(window: window, sidebar: sidebar, panel: panel?.width, hiddenByHand: hand, keptByHand: kept, wasHidden: was)
    }
    /// 목록 / 대화 / 칸.
    private func widths(_ window: CGFloat, _ sidebar: CGFloat, _ panel: SidePanel?) -> [CGFloat] {
        let layout = resolve(window, sidebar, panel)
        let list = layout.hidesSidebar ? 0 : sidebar, side = layout.mode == .side ? panel?.width ?? 0 : 0
        return [list, window - list - side, side]
    }

    func testWidthsAtFiveWindowSizes() {
        let windows: [CGFloat] = [1040, 1200, 1280, 1440, 1920]
        let table: [(sidebar: CGFloat, panel: SidePanel?, rows: [[CGFloat]])] = [
            (232, nil, [[232, 808, 0], [232, 968, 0], [232, 1048, 0], [232, 1208, 0], [232, 1688, 0]]),
            (232, .now, [[0, 692, 348], [232, 620, 348], [232, 700, 348], [232, 860, 348], [232, 1340, 348]]),
            (232, .inbox, [[0, 512, 528], [0, 672, 528], [232, 520, 528], [232, 680, 528], [232, 1160, 528]]),
            (264, .now, [[0, 692, 348], [264, 588, 348], [264, 668, 348], [264, 828, 348], [264, 1308, 348]]),
            (264, .files, [[0, 512, 528], [0, 672, 528], [0, 752, 528], [264, 648, 528], [264, 1128, 528]]),
            (320, .now, [[0, 692, 348], [320, 532, 348], [320, 612, 348], [320, 772, 348], [320, 1252, 348]]),
            (320, .status, [[0, 512, 528], [0, 672, 528], [0, 752, 528], [320, 592, 528], [320, 1072, 528]]),
        ]
        for (sidebar, panel, rows) in table {
            for (window, row) in zip(windows, rows) { XCTAssertEqual(widths(window, sidebar, panel), row, "\(window) \(sidebar) \(panel?.rawValue ?? "닫힘")") }
        }
        XCTAssertFalse(resolve(1200, .now).roomy); XCTAssertTrue(resolve(1280, .now).roomy); XCTAssertFalse(resolve(1280, .inbox).roomy)
        XCTAssertTrue(resolve(1200, .inbox).roomy, "목록이 접힌 만큼 대화가 넓다")
    }

    func testFoldsBelowTheFloorAndReturnsLater() {
        XCTAssertTrue(resolve(1091, .now).hidesSidebar, "대화 511")
        XCTAssertFalse(resolve(1092, .now).hidesSidebar, "대화 512")
        XCTAssertTrue(resolve(1115, .now, was: true).hidesSidebar, "대화 535: 접힌 채")
        XCTAssertFalse(resolve(1116, .now, was: true).hidesSidebar, "대화 536: 되돌린다")
    }

    func testPanelWidthsAreFixed() {
        XCTAssertEqual(SidePanel.allCases, [.now, .inbox, .files, .status])
        XCTAssertEqual(SidePanel.allCases.map(\.width), [348, 528, 528, 528])
        XCTAssertEqual(SidePanel.allCases.map(\.destination), [.home, .inbox, .files, .team])
        XCTAssertNil(SidePanel(Destination.chat), "대화는 칸이 아니다")
    }

    private func resolve(_ window: CGFloat, _ panel: SidePanel?, was: Bool = false) -> DeskLayout { resolve(window, 232, panel, was: was) }

    #if os(macOS)
    @MainActor func testHandFoldedSidebarStaysFolded() {
        let keeper = DeskSidebarKeeper(window: 1440)
        keeper.place(.now)
        XCTAssertEqual(keeper.columns, .all); XCTAssertEqual(keeper.seat, 348)
        keeper.choose(.detailOnly)
        XCTAssertEqual(keeper.columns, .detailOnly); XCTAssertFalse(keeper.layout.hidesSidebar, "우리가 접은 것이 아니다")
        keeper.place(nil)
        XCTAssertEqual(keeper.columns, .detailOnly, "칸을 닫아도 접힌 채다"); XCTAssertEqual(keeper.seat, 0)
        keeper.measureWindow(1920)
        XCTAssertEqual(keeper.columns, .detailOnly)
        keeper.choose(.all)
        XCTAssertEqual(keeper.columns, .all)
    }

    @MainActor func testAutoFoldedSidebarReturns() {
        let keeper = DeskSidebarKeeper(window: 1200)
        keeper.place(.inbox)
        XCTAssertEqual(keeper.columns, .detailOnly); XCTAssertEqual(keeper.layout.mode, .side)
        keeper.choose(.detailOnly)
        keeper.place(nil)
        XCTAssertEqual(keeper.columns, .all, "저절로 접은 것은 칸을 닫으면 되돌린다")
        keeper.place(.inbox); keeper.measureWindow(1296)
        XCTAssertEqual(keeper.columns, .all, "넓어지면 되돌린다")
    }

    @MainActor func testReopenedSidebarPutsThePanelOver() {
        let keeper = DeskSidebarKeeper(window: 1200)
        keeper.place(.inbox)
        keeper.choose(.all)
        XCTAssertEqual(keeper.layout.mode, .over); XCTAssertEqual(keeper.columns, .all)
        XCTAssertEqual(keeper.seat, 0, "덮는 동안 대화 폭은 줄지 않는다")
        keeper.measureWindow(1440)
        XCTAssertEqual(keeper.layout.mode, .side)
        keeper.measureWindow(1200)
        XCTAssertEqual(keeper.columns, .detailOnly, "나란히 놓였으면 편 것은 잊는다")
    }

    @MainActor func testChangingThePanelMeasuresAgain() {
        let keeper = DeskSidebarKeeper(window: 1440)
        keeper.place(.inbox); keeper.measureWindow(1260)
        XCTAssertEqual(keeper.columns, .detailOnly)
        keeper.measureWindow(1280)
        XCTAssertEqual(keeper.columns, .detailOnly, "같은 칸이면 1296 부터 되돌린다")
        keeper.place(.files)
        XCTAssertEqual(keeper.columns, .all, "칸을 바꾸면 새로 셈한다")
        keeper.place(.now)
        XCTAssertEqual(keeper.seat, 348)
    }

    @MainActor func testDraggingTheSidebarWiderFoldsIt() async {
        let keeper = DeskSidebarKeeper(window: 1280)
        keeper.mouseDown = { false }
        keeper.place(.status)
        XCTAssertEqual(keeper.columns, .all)
        keeper.measureSidebar(290); keeper.measureSidebar(320); keeper.measureSidebar(150)
        XCTAssertEqual(keeper.columns, .all, "끄는 동안에는 접지 않는다")
        await pollUntil("멈춘 뒤 한 번 셈한다") { keeper.columns == .detailOnly }
        XCTAssertEqual(keeper.seat, 528)
    }

    @MainActor private final class HeldMouse { var down = true }
    @MainActor func testHoldingTheSidebarEdgeStillDoesNotFoldIt() async {
        let keeper = DeskSidebarKeeper(window: 1280)
        let mouse = HeldMouse()
        keeper.mouseDown = { mouse.down }
        keeper.place(.status); keeper.measureSidebar(320)
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(keeper.columns, .all, "누른 채 멈춰 있는 동안에는 접지 않는다")
        mouse.down = false
        await pollUntil("놓은 뒤 셈한다") { keeper.columns == .detailOnly }
    }
    #endif
}
