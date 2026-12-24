import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0: 알림에 비서 글의 앞부분을 보이기. 확장이 무엇을 언제 묻는지(NoticePreview), 이 iPhone 의 열쇠를 만들고 맡기고 지우는 일(NoticePreviewService), Mac 알림의 글.
private final class MemoryVault: @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?
    var bytes: Data? { lock.withLock { data } }
    var vault: NoticePreviewVault { NoticePreviewVault(load: { self.bytes }, store: { next in self.lock.withLock { self.data = next } }) }
}
private actor FakeKeys: NoticePreviewKeys {
    private(set) var calls: [String] = []
    private(set) var keys: [String] = []
    var status: Int?
    func fail(_ status: Int?) { self.status = status }
    func setPreviewKey(deviceID: String, key: String) throws {
        calls.append("set"); keys.append(key)
        if let status { throw APIError(status: status, message: "실패") }
    }
    func clearPreviewKey(deviceID: String) throws {
        calls.append("clear")
        if let status { throw APIError(status: status, message: "실패") }
    }
}

@MainActor final class NoticePreviewTests: XCTestCase {
    private let server = "277551bf-cf60-4ecd-a450-1fd3e695a8d8", device = "11111111-2222-4333-8444-555555555555", event = "32c3c71b-2e9b-4f02-9edc-d23d372d418f"
    private let labels = ["p": ProjectLabel(name: "가게", secretary: true), "q": ProjectLabel(name: "블로그", secretary: false)]
    private func access(_ endpoint: String = "http://mac.example.ts.net:7878") -> NoticePreviewAccess { NoticePreviewAccess(endpoint: endpoint, device: device, secret: "secret") }

    private func ask(_ kind: String = "secretary_reply", project: String = "p", event: String? = nil, access: [String: NoticePreviewAccess]? = nil, tailnet: Bool = true) -> URLRequest? {
        let payload: [AnyHashable: Any] = ["iamceo": ["v": 1, "serverId": server.uppercased(), "eventId": event ?? self.event, "kind": kind,
                                                      "target": ["screen": "chat", "projectId": project, "messageId": "m"]] as [String: Any]]
        let labels = labels
        return NoticePreview.request(payload: payload, access: access ?? [server: self.access()], labels: { _ in labels }, tailnetConnected: { tailnet })
    }

    func testTheExtensionAsksOnlyForTheSecretarysMessagesWithItsOwnKey() throws {
        let request = try XCTUnwrap(ask())
        XCTAssertEqual(request.url?.absoluteString, "http://mac.example.ts.net:7878/api/push/preview/\(event)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer nk1.\(device).secret")
        XCTAssertEqual(request.timeoutInterval, NoticePreview.limit)
        for kind in ["report_complete", "report_blocked"] {
            XCTAssertNotNil(ask(kind)); XCTAssertNil(ask(kind, project: "q"), "비서 모드가 아닌 프로젝트의 보고는 비서의 말이 아니다")
        }
        for kind in ["decision", "approval_wait", "member_error", "todo_created", "test", "cli_update"] { XCTAssertNil(ask(kind), kind) }
    }

    func testNothingIsSentWhenItIsOffOrNotSafe() {
        XCTAssertNil(ask(access: [:]), "켜지 않았으면 묻지 않는다")
        XCTAssertNil(ask(access: ["32c3c71b-2e9b-4f02-9edc-d23d372d418f": access()]), "다른 서버의 열쇠는 쓰지 않는다")
        XCTAssertNil(ask(tailnet: false), "Tailscale 이 꺼져 있으면 평문으로 보내지 않는다")
        XCTAssertNotNil(ask(access: [server: access("https://mac.example.ts.net")], tailnet: false))
        XCTAssertNil(ask(event: "../bootstrap"))
        XCTAssertNil(ask(access: [server: access("file:///tmp")]))
        XCTAssertNil(NoticePreview.request(payload: [:], access: [server: access()], labels: { _ in [:] }, tailnetConnected: { true }))
    }

    func testOnlyAGoodAnswerReplacesTheFixedSentence() throws {
        let url = try XCTUnwrap(URL(string: "http://127.0.0.1/"))
        func text(_ body: String, _ status: Int = 200) -> String? {
            NoticePreview.text(Data(body.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        }
        XCTAssertEqual(text(#"{"text":" 로그인 화면을 고쳤어요. "}"#), "로그인 화면을 고쳤어요.")
        XCTAssertNil(text("", 204)); XCTAssertNil(text(#"{"text":"글"}"#, 401)); XCTAssertNil(text(#"{"text":null}"#)); XCTAssertNil(text(#"{"text":"  "}"#)); XCTAssertNil(text("<html>"))
        XCTAssertNil(NoticePreview.text(nil, nil), "닿지 못하면 정해진 문구")
    }

    private func makeRig(on: Bool = false) throws -> (service: NoticePreviewService, memory: MemoryVault, keys: FakeKeys, defaults: UserDefaults, suite: String) {
        let suite = "iamceo-notice-preview-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: suite)), memory = MemoryVault()
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: suite) }
        defaults.set(on, forKey: NoticePreviewService.key)
        return (NoticePreviewService(vault: memory.vault, defaults: defaults), memory, FakeKeys(), defaults, suite)
    }
    private func link(_ keys: FakeKeys, endpoint: String = "http://mac.example.ts.net:7878") -> NoticePreviewService.Link {
        NoticePreviewService.Link(serverID: server.uppercased(), endpoint: endpoint, device: device, keys: keys)
    }

    func testItStartsOffAndTurningItOnHandsOverOneKey() async throws {
        let rig = try makeRig()
        XCTAssertFalse(rig.service.isOn)
        await rig.service.settle(link(rig.keys), supported: true)
        XCTAssertNil(rig.memory.bytes, "켜기 전에는 열쇠가 없다")
        await rig.service.setOn(true, link: link(rig.keys), supported: true)
        let first = try XCTUnwrap(rig.memory.vault.read()[server])
        XCTAssertEqual(first.secret.count, 43)
        // 다시 붙거나 주소가 바뀌어도 같은 열쇠를 다시 맡긴다.
        await rig.service.settle(link(rig.keys, endpoint: "http://other.example.ts.net:7878"), supported: true)
        XCTAssertEqual(rig.memory.vault.read()[server], NoticePreviewAccess(endpoint: "http://other.example.ts.net:7878", device: device, secret: first.secret))
        let sent = await rig.keys.keys
        XCTAssertEqual(sent, [first.secret, first.secret])
        XCTAssertTrue(NoticePreviewService(vault: rig.memory.vault, defaults: rig.defaults).isOn, "앱을 다시 열어도 켜져 있다")
    }

    func testTurningItOffRemovesTheKeyEvenWhenTheMacIsAway() async throws {
        let rig = try makeRig()
        await rig.service.setOn(true, link: link(rig.keys), supported: true)
        await rig.keys.fail(500)
        await rig.service.setOn(false, link: link(rig.keys), supported: true)
        XCTAssertNil(rig.memory.bytes); XCTAssertFalse(rig.service.isOn); XCTAssertFalse(rig.service.failed)
        let calls = await rig.keys.calls
        XCTAssertEqual(calls, ["set", "clear"])
    }

    func testFailuresAreShownExceptBeforeRegistration() async throws {
        let rig = try makeRig()
        await rig.keys.fail(404)
        await rig.service.setOn(true, link: link(rig.keys), supported: true)
        XCTAssertFalse(rig.service.failed, "알림 등록이 끝나면 다시 맞춘다")
        await rig.keys.fail(500)
        await rig.service.settle(link(rig.keys), supported: true)
        XCTAssertTrue(rig.service.failed)
        await rig.keys.fail(nil)
        await rig.service.settle(link(rig.keys), supported: true)
        XCTAssertFalse(rig.service.failed)
    }

    func testOldServersForgottenServersAndAReinstalledAppKeepNoKey() async throws {
        let rig = try makeRig()
        await rig.service.setOn(true, link: link(rig.keys), supported: true)
        await rig.service.settle(link(rig.keys), supported: false)
        XCTAssertNil(rig.memory.bytes, "옛 서버에는 물을 것이 없다")
        await rig.service.settle(link(rig.keys), supported: true)
        XCTAssertNotNil(rig.memory.bytes)
        rig.service.forget(serverID: server)
        XCTAssertNil(rig.memory.bytes)
        await rig.service.settle(link(rig.keys), supported: true)
        rig.defaults.removeObject(forKey: NoticePreviewService.key)
        XCTAssertFalse(NoticePreviewService(vault: rig.memory.vault, defaults: rig.defaults).isOn)
        XCTAssertNil(rig.memory.bytes, "키체인에 남은 옛 열쇠를 지운다")
    }

    #if os(macOS)
    func testMacNotificationsShowThePreviewOnlyWhenGiven() {
        let chat = PushTarget.chat(projectId: "p", memberId: "s", messageId: "m")
        let reply = MacNotificationEvent(kind: "secretary_reply", sourceID: "m", target: chat)
        XCTAssertEqual(reply.previewMessageID, "m")
        XCTAssertEqual(reply.text(project: "가게").body, "메시지를 보냈어요")
        let shown = reply.text(project: "가게", preview: "로그인 화면을 고쳤어요.")
        XCTAssertEqual([shown.title, shown.body], ["가게 비서", "로그인 화면을 고쳤어요."])
        XCTAssertNil(MacNotificationEvent(kind: "decision", sourceID: "d", target: .inbox(projectId: "p", decisionId: "d")).previewMessageID)
        XCTAssertNil(MacNotificationEvent(kind: "approval_wait", sourceID: "t", target: .team(projectId: "p", memberId: "t")).previewMessageID)
    }
    func testTheMacSettingStartsOffAndIsKept() throws {
        let suite = "iamceo-mac-preview-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        let service = MacNotificationService(defaults: defaults)
        XCTAssertFalse(service.showsPreview)
        service.setShowsPreview(true)
        XCTAssertTrue(MacNotificationService(defaults: defaults).showsPreview)
    }
    #endif
}
