import AVFoundation
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#endif

@MainActor final class ConnectionFixTests: XCTestCase {
    func testScanSaysWhetherTheDeviceOrThePermissionIsInTheWay() {
        XCTAssertEqual(ScanReadiness(supported: false, authorization: .denied, available: false), .unsupported)
        XCTAssertEqual(ScanReadiness(supported: true, authorization: .denied, available: false), .denied)
        XCTAssertEqual(ScanReadiness(supported: true, authorization: .restricted, available: false), .unavailable)
        XCTAssertEqual(ScanReadiness(supported: true, authorization: .authorized, available: false), .unavailable)
        XCTAssertEqual(ScanReadiness(supported: true, authorization: .authorized, available: true), .ready)
        let first = ScanReadiness(supported: true, authorization: .notDetermined, available: false)
        XCTAssertEqual(first, .ask); XCTAssertTrue(first.canStart, "아직 묻지 않았으면 눌러서 물을 수 있다")
        XCTAssertFalse(ScanReadiness.denied.canStart)
    }

    /// 실행 환경을 다시 확인한 결과는 그 읽기의 것만 본다. 그 사이 다른 일이 남긴 까닭을 섞지 않는다.
    func testRuntimeCheckReportsItsOwnFailureOnly() async throws {
        let server = WriteTestServer()
        let failing = LockedFlag()
        let network = try IsolatedTestNetwork { request in
            guard request.url?.path == "/api/runtime" else { return try server.handle(request) }
            return failing.value ? IsolatedTestHTTPReply(status: 500, data: Data(#"{"error":"boom"}"#.utf8))
                : IsolatedTestHTTPReply(data: try JSONEncoder().encode(RuntimeDiagnostics()))
        }
        let store = AppStore(session: network.session, persistCredentials: false)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect()
        failing.value = true
        store.errorMessage = nil
        let failure = await store.readDiagnostics()
        XCTAssertEqual((failure as? APIError)?.status, 500)
        XCTAssertNil(store.errorMessage)
        failing.value = false
        store.errorMessage = "다른 일의 실패"
        let fine = await store.readDiagnostics()
        XCTAssertNil(fine)
        XCTAssertEqual(store.errorMessage, "다른 일의 실패")
        store.disconnect()
        await network.close()
    }

    #if os(macOS)
    func testHealthyServerOfAnotherBuildIsAcceptedButNotAnotherSchema() {
        func problem(_ expected: String?, ready: Bool = true, schema: Int = 40, supported: Int = 40) -> String? {
            LocalHostService.healthProblem(ready: ready, buildID: "old", expectedBuildID: expected, schema: schema, supportedSchema: supported)
        }
        XCTAssertNil(problem(nil), "이미 떠 있던 건강한 서버는 빌드가 달라도 연결한다")
        XCTAssertNil(problem("old"))
        XCTAssertNotNil(problem("new"), "방금 설치한 서버는 앱에 든 것이어야 한다")
        XCTAssertNotNil(problem(nil, ready: false))
        XCTAssertNotNil(problem(nil, schema: 39))
        XCTAssertEqual(problem(nil, schema: 41), LocalHostService.schemaMismatch)
    }

    func testMainWindowComesForwardOrOpensAgainWithoutASettingsWindow() {
        let center = NotificationCenter()
        var shown: [NSWindow] = [], opened = 0
        let opener = MainWindowOpener(center: center) { shown.append($0) }
        opener.show(); XCTAssertEqual(opened, 0)
        opener.install { opened += 1 }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 80, height: 80), styleMask: .borderless, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        opener.adopt(window)
        opener.show()
        XCTAssertTrue(shown.first === window); XCTAssertEqual(opened, 0)
        center.post(name: NSWindow.willCloseNotification, object: window)
        XCTAssertNil(opener.window, "닫힌 창은 부르지 않는다")
        opener.show(); XCTAssertEqual(opened, 1)
        window.identifier = MainWindowOpener.identifier
        center.post(name: NSWindow.didBecomeMainNotification, object: window)
        opener.show(); XCTAssertEqual(shown.count, 2); XCTAssertEqual(opened, 1)
    }

    func testRouterCallsTheMainWindow() {
        let router = Router()
        var calls = 0
        router.bringMainWindow = { calls += 1 }
        router.showInMainWindow(.home)
        router.showMainWindow()
        XCTAssertGreaterThanOrEqual(calls, 2)
    }
    #endif
}

private final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var flag = false
    var value: Bool {
        get { lock.withLock { flag } }
        set { lock.withLock { flag = newValue } }
    }
}
