import Foundation
import XCTest
@testable import IAMCEO

/// 0.3.4: 알림에 어느 프로젝트의 것인지 보인다. iPhone 확장의 규칙(ProjectNotice), 이름을 남기고 지우는 일(ProjectNames·ProjectNameKeeper), 비서의 이름.
@MainActor final class ProjectNoticeTests: XCTestCase {
    private let server = ManagementNavigationServer.serverID
    private let folder = FileManager.default.temporaryDirectory.appending(path: "iamceo-names-\(UUID().uuidString)")
    private func clean() { try? FileManager.default.removeItem(at: folder) }
    /// 키체인 대신 폴더를 끼운다.
    private var names: ProjectNames {
        let folder = folder
        return ProjectNames(load: { try? Data(contentsOf: folder.appending(path: $0 + ".json")) }, store: { name, data in
            let file = folder.appending(path: name + ".json")
            guard let data else { try? FileManager.default.removeItem(at: file); return }
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: file)
        })
    }

    private func notice(_ kind: String, _ target: [String: Any], body: String = "새 결재가 도착했습니다.") -> ProjectNotice? {
        let payload: [AnyHashable: Any] = ["aps": ["alert": ["title": "IAMCEO", "body": body]],
                                           "iamceo": ["v": 1, "serverId": server, "eventId": UUID().uuidString, "kind": kind, "target": target] as [String: Any]]
        return ProjectNotice(payload: payload, body: body) { $0 == server ? ["p": ProjectLabel(name: "가게", secretary: true), "q": ProjectLabel(name: "블로그", secretary: false)] : [:] }
    }

    func testTheTitleNamesTheProjectAndEachProjectIsItsOwnGroup() throws {
        let reply = try XCTUnwrap(notice("secretary_reply", ["screen": "chat", "projectId": "p", "memberId": "s", "messageId": "m"], body: "비서 아잉이가 메시지를 보냈어요."))
        XCTAssertEqual([reply.title, reply.body], ["가게 비서", "메시지를 보냈어요."])
        let decision = try XCTUnwrap(notice("decision", ["screen": "inbox", "projectId": "q", "decisionId": "d"]))
        XCTAssertEqual([decision.title, decision.body], ["블로그", "새 결재가 도착했습니다."], "본문은 받은 그대로")
        XCTAssertEqual(decision.thread, "iamceo:\(server):q")
        XCTAssertNotEqual(reply.thread, decision.thread)
    }

    func testUnknownProjectsAndOtherNoticesStayAsReceived() {
        XCTAssertNil(notice("decision", ["screen": "inbox", "projectId": "새것", "decisionId": "d"]))
        XCTAssertNil(notice("test", ["screen": "home"]))
        XCTAssertNil(ProjectNotice(payload: ["aps": [:] as [String: Any]], body: "") { _ in ["p": ProjectLabel(name: "가게", secretary: true)] })
        XCTAssertEqual(ProjectNotice.language(of: "비서 아잉이가 메시지를 보냈어요."), "ko")
        XCTAssertEqual(ProjectNotice.language(of: "Your assistant Aing sent you a message."), "en")
    }

    func testNamesAreKeptPerServerAndOnlyUnderAServerID() {
        defer { clean() }
        let names = names, other = "11111111-2222-4333-8444-555555555555"
        XCTAssertEqual(names.read(serverID: server), [:])
        names.write(["p": ProjectLabel(name: "가게", secretary: true)], serverID: server)
        names.write(["p": ProjectLabel(name: "블로그", secretary: false)], serverID: other)
        XCTAssertEqual(names.read(serverID: server.uppercased())["p"]?.name, "가게")
        names.remove(serverID: server)
        XCTAssertEqual(names.read(serverID: server), [:])
        XCTAssertEqual(names.read(serverID: other)["p"]?.name, "블로그")
        names.write(["p": ProjectLabel(name: "가게", secretary: true)], serverID: "../outside")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["\(other).json"])
    }

    func testTheKeeperFollowsTheListAndForgetsWithTheConnection() async throws {
        defer { clean() }
        let fixture = ManagementNavigationServer()
        let network = try IsolatedTestNetwork(handler: fixture.handle)
        let store = AppStore(session: network.session, persistCredentials: false)
        let names = names, keeper = ProjectNameKeeper(names: names)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture"
        keeper.follow(store)
        await store.connect()
        await pollUntil("이름을 남긴다") { names.read(serverID: server)["p"]?.name == "Project" }
        XCTAssertEqual(names.read(serverID: server)["q"], ProjectLabel(name: "Other", secretary: false))

        // 이름이 바뀌면 다시 쓰고, 다른 것만 바뀌면 파일을 건드리지 않는다.
        let file = folder.appending(path: "\(server).json")
        try FileManager.default.removeItem(at: file)
        await store.refresh()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), "같은 이름은 다시 쓰지 않는다")
        fixture.change { $0.projects["p"]?.name = "가게" }
        await store.refresh()
        await pollUntil("새 이름을 남긴다") { names.read(serverID: server)["p"]?.name == "가게" }

        let endpoint = store.endpoint
        store.disconnect()
        store.forgetProjectNames(for: endpoint, keeper: keeper)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(names.read(serverID: server), [:], "연결을 지우면 이름도 지운다")
        await network.close()
    }

    func testTheServersSecretaryNamesAreRecognised() {
        for name in ["비서", "Assistant", "비서 2", "Assistant 3"] { XCTAssertTrue(SecretaryName.isGiven(name), name) }
        for name in ["", "가게 총괄", "비서실", "비서 화면", "2", "일정 비서", "Research Assistant", "가게 비서 2"] { XCTAssertFalse(SecretaryName.isGiven(name), name) }
        let gone = Message(id: "a", projectId: "p", memberId: "s-old", who: "비서", kind: "답변")
        XCTAssertTrue(AppStore.isSecretaryMessage(gone, secretaryIDs: ["s"], members: [Member(id: "s", projectId: "p", kind: "secretary")]))
    }
}
