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
            (232, .aing, [[0, 584, 456], [232, 512, 456], [232, 592, 456], [232, 752, 456], [232, 1232, 456]]),
            (232, .inbox, [[0, 584, 456], [232, 512, 456], [232, 592, 456], [232, 752, 456], [232, 1232, 456]]),
            (264, .aing, [[0, 584, 456], [0, 744, 456], [264, 560, 456], [264, 720, 456], [264, 1200, 456]]),
            (264, .files, [[0, 584, 456], [0, 744, 456], [264, 560, 456], [264, 720, 456], [264, 1200, 456]]),
            (320, .aing, [[0, 584, 456], [0, 744, 456], [0, 824, 456], [320, 664, 456], [320, 1144, 456]]),
            (320, .status, [[0, 584, 456], [0, 744, 456], [0, 824, 456], [320, 664, 456], [320, 1144, 456]]),
        ]
        for (sidebar, panel, rows) in table {
            for (window, row) in zip(windows, rows) { XCTAssertEqual(widths(window, sidebar, panel), row, "\(window) \(sidebar) \(panel?.rawValue ?? "닫힘")") }
        }
        XCTAssertFalse(resolve(1280, .aing).roomy); XCTAssertTrue(resolve(1440, .aing).roomy)
        XCTAssertTrue(resolve(1190, .inbox).roomy, "목록이 접힌 만큼 대화가 넓다")
        XCTAssertTrue(resolve(1030, nil).tight); XCTAssertFalse(resolve(1040, nil).tight); XCTAssertFalse(resolve(1190, .aing).tight, "목록이 접히면 막대가 넓다")
    }

    func testFoldsBelowTheFloorAndReturnsLater() {
        XCTAssertTrue(resolve(1199, .aing).hidesSidebar, "대화 511")
        XCTAssertFalse(resolve(1200, .aing).hidesSidebar, "대화 512")
        XCTAssertTrue(resolve(1223, .aing, was: true).hidesSidebar, "대화 535: 접힌 채")
        XCTAssertFalse(resolve(1224, .aing, was: true).hidesSidebar, "대화 536: 되돌린다")
    }

    /// 자료 하나를 열면 오른쪽이 넓어진다. 폭은 창 크기로만 정하고, 대화는 늘 읽을 수 있는 폭을 남긴다.
    func testReadingAFileWidensThePanel() {
        func reading(_ window: CGFloat, hand: Bool = false, kept: Bool = false, was: Bool = false) -> DeskLayout {
            DeskLayout.resolve(window: window, sidebar: 232, panel: SidePanel.seat, reading: true, hiddenByHand: hand, keptByHand: kept, wasHidden: was)
        }
        let windows: [CGFloat] = [1040, 1200, 1280, 1440, 1920]
        XCTAssertEqual(windows.map { reading($0).wide }, [528, 672, 768, 696, 1032])
        XCTAssertEqual(windows.map { reading($0).hidesSidebar }, [true, true, true, false, false], "모자라면 왼쪽 목록을 접는다")
        for window in stride(from: CGFloat(968), through: 2400, by: 1) {
            for (hand, kept, was) in [(false, false, false), (true, false, false), (false, false, true)] {
                let layout = reading(window, hand: hand, kept: kept, was: was)
                let list: CGFloat = layout.hidesSidebar || hand ? 0 : 232
                XCTAssertEqual(layout.mode, .side)
                XCTAssertGreaterThanOrEqual(window - list - layout.wide, DeskLayout.chatFloor, "\(window)")
                XCTAssertTrue((SidePanel.seat...DeskLayout.wideMax).contains(layout.wide), "\(window)")
            }
        }
        XCTAssertTrue(reading(1430, was: true).hidesSidebar); XCTAssertFalse(reading(1430).hidesSidebar, "경계에서 떨리지 않게 접는 문턱과 펴는 문턱이 다르다")
        XCTAssertEqual(resolve(1440, .files).wide, reading(1440).wide, "열기 전에 셈해 둔 폭과 같다")
        XCTAssertEqual(reading(1100, kept: true).mode, .over, "사람이 다시 편 목록은 접지 않고 위에 덮는다")
    }

    func testStatusLineUsesTheRoomOverTheChat() {
        XCTAssertEqual([760, 900, 1040, 1200, 1440, 1920].map { resolve($0, .aing).head }, [280, 280, 360, 460, 460, 460])
        XCTAssertEqual(resolve(1440, nil).head, 460, "칸을 닫아도 폭이 그대로다")
    }

    func testPanelWidthsAreFixed() {
        XCTAssertEqual(SidePanel.allCases, [.aing, .inbox, .team, .files, .status], "iPhone 의 탭과 같은 차례")
        XCTAssertEqual(Set(SidePanel.allCases.map(\.width)), [456], "칸을 바꿔도 대화가 밀리지 않는다")
        XCTAssertEqual(SidePanel.allCases.map(\.destination), [.home, .inbox, .team, .files, .home])
        XCTAssertEqual(SidePanel(.home), .aing); XCTAssertEqual(SidePanel(.team), .team)
        XCTAssertNil(SidePanel(Destination.chat), "대화는 칸이 아니다")
    }

    private func resolve(_ window: CGFloat, _ panel: SidePanel?, was: Bool = false) -> DeskLayout { resolve(window, 232, panel, was: was) }

    #if os(macOS)
    @MainActor func testHandFoldedSidebarStaysFolded() {
        let keeper = DeskSidebarKeeper(window: 1440)
        keeper.place(.aing)
        XCTAssertEqual(keeper.columns, .all); XCTAssertEqual(keeper.seat, 456)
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
        let keeper = DeskSidebarKeeper(window: 1128)
        keeper.place(.inbox)
        XCTAssertEqual(keeper.columns, .detailOnly); XCTAssertEqual(keeper.layout.mode, .side)
        keeper.choose(.detailOnly)
        keeper.place(nil)
        XCTAssertEqual(keeper.columns, .all, "저절로 접은 것은 칸을 닫으면 되돌린다")
        keeper.place(.inbox); keeper.measureWindow(1224)
        XCTAssertEqual(keeper.columns, .all, "넓어지면 되돌린다")
    }

    @MainActor func testReopenedSidebarPutsThePanelOver() {
        let keeper = DeskSidebarKeeper(window: 1128)
        keeper.place(.inbox)
        keeper.choose(.all)
        XCTAssertEqual(keeper.layout.mode, .over); XCTAssertEqual(keeper.columns, .all)
        XCTAssertEqual(keeper.seat, 0, "덮는 동안 대화 폭은 줄지 않는다")
        keeper.measureWindow(1440)
        XCTAssertEqual(keeper.layout.mode, .side)
        keeper.measureWindow(1128)
        XCTAssertEqual(keeper.columns, .detailOnly, "나란히 놓였으면 편 것은 잊는다")
    }

    @MainActor func testChangingThePanelMeasuresAgain() {
        let keeper = DeskSidebarKeeper(window: 1440)
        keeper.place(.inbox); keeper.measureWindow(1188)
        XCTAssertEqual(keeper.columns, .detailOnly)
        keeper.measureWindow(1208)
        XCTAssertEqual(keeper.columns, .detailOnly, "같은 칸이면 1224 부터 되돌린다")
        keeper.place(.files)
        XCTAssertEqual(keeper.columns, .all, "칸을 바꾸면 새로 셈한다")
        keeper.place(.aing)
        XCTAssertEqual(keeper.seat, 456)
    }

    @MainActor func testOpeningAFileWidensAndGoesBack() {
        let keeper = DeskSidebarKeeper(window: 1440)
        keeper.place(.files); XCTAssertEqual(keeper.width, 456)
        keeper.place(.files, reading: true)
        XCTAssertEqual(keeper.width, 696); XCTAssertEqual(keeper.seat, 696); XCTAssertEqual(keeper.columns, .all)
        keeper.place(.files)
        XCTAssertEqual(keeper.width, 456); XCTAssertEqual(keeper.seat, 456)
        keeper.measureWindow(1280)
        keeper.place(.files, reading: true)
        XCTAssertEqual(keeper.columns, .detailOnly, "모자라면 목록을 접고"); XCTAssertEqual(keeper.width, 768)
        keeper.place(.files)
        XCTAssertEqual(keeper.columns, .all, "목록으로 돌아오면 되돌린다")
    }

    @MainActor func testDraggingTheSidebarWiderFoldsIt() async {
        let keeper = DeskSidebarKeeper(window: 1280)
        keeper.mouseDown = { false }
        keeper.place(.status)
        XCTAssertEqual(keeper.columns, .all)
        keeper.measureSidebar(290); keeper.measureSidebar(320); keeper.measureSidebar(150)
        XCTAssertEqual(keeper.columns, .all, "끄는 동안에는 접지 않는다")
        await pollUntil("멈춘 뒤 한 번 셈한다") { keeper.columns == .detailOnly }
        XCTAssertEqual(keeper.seat, 456)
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
