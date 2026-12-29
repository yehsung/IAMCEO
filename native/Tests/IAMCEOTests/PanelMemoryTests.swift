import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 칸 기억: 프로젝트마다 마지막 칸과 열림. 옛 화면의 탭 기억은 건드리지 않는다.
@MainActor final class PanelMemoryTests: XCTestCase {
    private var suite = "", defaults: UserDefaults!, stores: [AppStore] = []
    override func setUp() async throws { suite = "panel-\(UUID().uuidString)"; defaults = UserDefaults(suiteName: suite) }
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = []; defaults.removePersistentDomain(forName: suite) }
    private func store() -> AppStore { let store = DeskFixture.store(defaults: defaults); stores.append(store); return store }
    private var saved: [String: Any] { defaults.dictionary(forKey: "iamceo.navigation.v1.server") ?? [:] }

    func testRemembersPanelAndOpenStatePerProject() {
        let first = store(), router = DeskFixture.router(first)
        XCTAssertTrue(first.rememberedPanel(for: "p") == (.aing, true), "처음에는 비서 칸이 열려 있다")
        router.showPanel(.files)
        DeskFixture.choose("q", in: first); router.resetForProjectChange(); router.showPanel(.inbox); router.closePanel()
        let next = store()
        XCTAssertTrue(next.rememberedPanel(for: "p") == (.files, true)); XCTAssertTrue(next.rememberedPanel(for: "q") == (.inbox, false))
        // 목록에서 사라진 프로젝트의 값은 저장할 때 지운다.
        next.bootstrap = Bootstrap(projects: [ProjectSummary(id: "p", secretaryMode: true)])
        next.saveNavigation(panel: .aing, panelOpen: true)
        XCTAssertNil(saved["panel.q"]); XCTAssertEqual(saved["panel.p"] as? String, "now", "앞 판에서 '지금' 칸으로 적어 둔 값이 그대로 비서 칸을 연다")
    }

    func testOldSavedScreenBecomesAPanel() {
        for (tab, panel) in [("home", SidePanel.aing), ("inbox", .inbox), ("team", .team), ("files", .files), ("chat", .aing)] {
            defaults.set(["projectID": "p", "destination": tab], forKey: "iamceo.navigation.v1.server")
            let store = self.store()
            XCTAssertTrue(store.rememberedPanel(for: "p") == (panel, true), tab); XCTAssertTrue(store.rememberedPanel(for: "q") == (.aing, true), "그때 보던 프로젝트만")
            // 다른 프로젝트로 먼저 옮겨 저장해도 옛 탭에서 정한 값을 잃지 않는다.
            store.selectedProjectID = "q"; store.saveNavigation()
            XCTAssertTrue(store.rememberedPanel(for: "p") == (panel, true), tab)
        }
    }

    func testOldTabIsKeptForPlainProjects() {
        let store = self.store(), router = Router(destination: .home, usesPhoneNavigation: false)
        DeskFixture.choose("plain", in: store); store.registerRouter(router)
        router.go(.files)
        DeskFixture.choose("p", in: store); router.settleDesk(); router.showPanel(.inbox)
        XCTAssertEqual(saved["destination"] as? String, "files"); XCTAssertEqual(saved["panel.p"] as? String, "inbox")
    }

    func testMovingInTheDeskDoesNotOverwriteTheOldTab() {
        defaults.set(["projectID": "p", "destination": "files"], forKey: "iamceo.navigation.v1.server")
        let router = DeskFixture.router(store())
        router.go(.inbox); router.openChat(nil); router.go(.home); router.closePanel()
        XCTAssertEqual(saved["destination"] as? String, "files"); XCTAssertEqual(saved["panel.p"] as? String, "now.closed")
    }

    func testSampleDoesNotSave() {
        let sample = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false); stores.append(sample)
        XCTAssertNil(sample.navigationDefaults); XCTAssertEqual(sample.rememberedPanelDesk, true, "둘러보기는 비서 프로젝트로 열린다")
    }

    /// 켜는 중이라 프로젝트를 아직 모르면 마지막 화면대로 그린다.
    func testLaunchUsesTheRememberedShell() {
        let first = store()
        first.saveNavigation(panel: .aing, panelOpen: true)
        let next = AppStore(persistCredentials: false, navigationDefaults: defaults, restoreCredentials: false); stores.append(next)
        next.allowsPanels = true; next.writeNamespace = "server"
        XCTAssertTrue(next.panelDesk)
        next.bootstrap = Bootstrap(projects: [ProjectSummary(id: "plain")]); DeskFixture.choose("plain", in: next)
        XCTAssertFalse(next.panelDesk)
        next.saveNavigation(destination: .home)
        let plain = AppStore(persistCredentials: false, navigationDefaults: defaults, restoreCredentials: false); stores.append(plain)
        plain.allowsPanels = true
        XCTAssertFalse(plain.panelDesk)
    }

    /// 연결된 직후 저장한 탭을 되살려도 세 칸은 대화를 떠나지 않는다.
    func testConnectingKeepsTheDeskOnChat() {
        let store = self.store(), router = DeskFixture.router(store)
        router.restoreDestination(.files)
        XCTAssertEqual(router.destination, .chat)
        DeskFixture.choose("plain", in: store); router.settleDesk()
        XCTAssertEqual(router.destination, .files, "그 탭은 옛 화면에서 쓴다")
    }
}
