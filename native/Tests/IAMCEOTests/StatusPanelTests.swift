import SwiftUI
import XCTest
@testable import IAMCEO

#if os(macOS)
/// 0.4.1 '현황' 칸: 보일 때만 읽고 그리며, 팀원 상세는 칸 안에서 열고 돌아온다.
@MainActor final class StatusPanelTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk() -> (AppStore, Router) {
        let store = DeskFixture.store()
        stores.append(store)
        return (store, DeskFixture.router(store))
    }

    func testHostPollingFollowsThePanel() {
        func reads(_ shown: Bool) -> Bool { HostStatusPolling.reads(demo: false, supported: true, tabVisible: shown, phase: .active, connected: true, settingsCover: false) }
        XCTAssertTrue(reads(true)); XCTAssertFalse(reads(false), "칸이 닫혔거나 다른 칸이면 읽지 않는다")
        let (_, router) = desk()
        router.showPanel(.status); XCTAssertTrue(router.shows(.team))
        router.showPanel(.now); XCTAssertFalse(router.shows(.team))
    }

    func testOfficeRestsWhenHiddenMovingOrIdle() {
        func rests(visible: Bool = true, tab: Bool = true, active: Bool = true, moving: Bool = false, still: Bool = false) -> Bool {
            OfficeView.rests(visible: visible, tabVisible: tab, active: active, panelMoving: moving, still: still)
        }
        XCTAssertFalse(rests())
        XCTAssertTrue(rests(visible: false)); XCTAssertTrue(rests(tab: false)); XCTAssertTrue(rests(active: false)); XCTAssertTrue(rests(still: true))
        XCTAssertTrue(rests(moving: true), "칸이 밀리는 동안에는 그리지 않는다")
        // 걷는 사람이 없으면 1초에 두 번, 걷는 동안만 30번.
        let start = Date()
        var cadence = OfficeCadence()
        cadence.slow = OfficeView.restingStep(inPanel: true)
        var idle = cadence.entries(from: start, mode: .normal)
        _ = idle.next()
        XCTAssertEqual(idle.next()?.timeIntervalSince(start) ?? 0, 0.5, accuracy: 0.001)
        let now = start.timeIntervalSinceReferenceDate
        cadence.walks = [now...(now + 1)]
        var walking = cadence.entries(from: start, mode: .normal)
        _ = walking.next()
        XCTAssertEqual(walking.next()?.timeIntervalSince(start) ?? 0, 1.0 / 30, accuracy: 0.001)
        XCTAssertEqual(OfficeView.restingStep(inPanel: false), OfficeCadence().slow, "옛 팀 화면의 박자는 그대로다")
    }

    func testMemberDetailOpensInsideAndReturns() {
        let (_, router) = desk()
        router.showPanel(.status); router.showMember("w")
        XCTAssertEqual(router.panel, .status); XCTAssertEqual(router.memberID, "w"); XCTAssertEqual(router.destination, .chat)
        router.leavePanelDetail()
        XCTAssertEqual(router.panel, .status); XCTAssertNil(router.memberID)
        router.showPanel(.now); router.openMember("w", from: .now)
        XCTAssertEqual(router.panel, .status)
        router.leavePanelDetail()
        XCTAssertEqual(router.panel, .now, "지금 칸에서 열었으면 그리로 돌아간다")
    }

    /// 비서의 상세로 가는 줄은 현황 칸에 늘 하나다: 평소에는 맨 위, 문제가 있으면 팀 목록.
    func testSecretaryHasExactlyOneRow() {
        for status in ["idle", "working", "asleep", "error", "blocked", "waiting"] {
            let member = Member(id: "s", kind: "secretary", status: status)
            XCTAssertNotEqual(StatusHqCard.shows(member, isHq: false, inPanel: true), OfficeView.listsSecretary(member), status)
            XCTAssertFalse(StatusHqCard.shows(member, isHq: false, inPanel: false), "iPhone 의 프로젝트 화면은 그대로다")
            XCTAssertTrue(StatusHqCard.shows(member, isHq: true, inPanel: false))
        }
    }

    /// 값이 오기 전의 줄 수는 지난번에 그린 한도 줄 수와 같다.
    func testPlaceholderKeepsItsHeight() {
        let rows = StatusLimits.rows(.sample, remembered: nil)
        XCTAssertEqual(StatusLimits.rows(nil, remembered: rows.map(\.cli)).map(\.id), rows.map(\.id))
        XCTAssertTrue(StatusLimits.rows(nil, remembered: nil).isEmpty)
        let window = UsageLimitWindow(provider: "codex", window: "secondary", windowMinutes: 10_080, usedPct: 84, resetsAt: nil, observedAt: "")
        let short = UsageLimitWindow(provider: "codex", window: "primary", windowMinutes: 300, usedPct: 12, resetsAt: nil, observedAt: "")
        let row = HostLimitRow(cli: "codex", windows: [short, window])
        XCTAssertEqual(row.fullest, window, "한 CLI 는 창이 몇이든 한 줄이다")
        XCTAssertNil(HostLimitRow(cli: "codex", windows: []).fullest); XCTAssertNil(StatusLimits.detail(HostLimitRow(cli: "codex", windows: [])))
        XCTAssertEqual(StatusLimits.detail(row)?.components(separatedBy: " · ").count, 2)
    }

    func testOnlyANearlyFullLimitIsAnnounced() {
        var status = HostStatus.sample
        XCTAssertEqual(StatusLimits.alert(status)?.usedPct, 84)
        status.limits = status.limits.filter { $0.usedPct < 80 }
        XCTAssertNil(StatusLimits.alert(status)); XCTAssertNil(StatusLimits.alert(nil))
    }

    /// 칸(480)에서 이름이 두 줄이 되어도 위아래 띠의 이름표가 닿지 않는다.
    func testNameplatesOfTwoBandsNeverMeet() {
        let twoLines: CGFloat = 34
        for count in 1...16 {
            let team = (0..<count).map { Member(id: "w\($0)", name: "w\($0)", kind: "worker") }
            let map = OfficeMap.build(OfficeLayoutInput(members: team, placeholder: false, width: 480, displayScale: 2, wide: true,
                                                        decor: OfficeDecor(desks: Dictionary(uniqueKeysWithValues: team.map { ($0.id, OfficeDeskDecor()) })),
                                                        aisle: OfficeMap.panelAisle))
            let above = Set(map.desks.filter(\.plate.above).map(\.plate.y)).sorted(), below = Set(map.desks.filter { !$0.plate.above }.map(\.plate.y)).sorted()
            for bottom in below {
                guard let next = above.first(where: { $0 > bottom }) else { continue }
                XCTAssertGreaterThanOrEqual((next - bottom) * map.pixel, twoLines * 2, "팀장 \(count)")
            }
            XCTAssertLessThanOrEqual(map.size.width * map.pixel, 480.5)
        }
    }
}
#endif
