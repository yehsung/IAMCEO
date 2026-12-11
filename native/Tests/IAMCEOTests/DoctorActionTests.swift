import Foundation
import XCTest
@testable import IAMCEO

/// 0.2.13(앱): 점검표 '개발 도구' 줄의 단추. 옛 모양(actions 없음)도, 모르는 단추도 점검표를 깨지 않고,
/// 되돌리기·서비스 PATH 에 더하기는 서버에 보낸 뒤 점검표를 다시 읽는다. 시험은 IsolatedTestNetwork 로만 한다.
@MainActor final class DoctorActionTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private static let devtools = #"""
    {"checkedAt":"2026-12-11T03:00:00.000Z","serverVersion":"0.2.13","checks":[
      {"id":"disk","state":"ok","title":"저장 공간","detail":"남은 공간 120GB"},
      {"id":"devtools","state":"warn","title":"개발 도구","detail":"git 2.54.0 · GitHub CLI 2.83.0 로그인됨\nIAMCEO가 git 훅을 꺼 둔 프로젝트: 결제 연동",
       "fix":"…","actions":[
        {"kind":"git_hooks_restore","projectId":"p1","project":"결제 연동","reinstall":[".husky"]},
        {"kind":"service_path_add","dir":"/Users/me/.cargo/bin","commands":["cargo","rustc"],"pending":false},
        {"kind":"service_path_add","dir":"/opt/homebrew/opt/openjdk@21/bin","commands":["jshell"],"pending":true},
        {"kind":"future_button","dir":"/x"},
        {"kind":"git_hooks_restore","project":"id 없음"},
        {"kind":"service_path_add","dir":"relative/bin"},
        {"kind":"service_path_add","dir":"/odd","commands":"cargo","pending":"yes"}
      ]}
    ]}
    """#

    func testActionsDecodeLenientlyAndOldShapesStillRead() throws {
        let report = try decode(DoctorReport.self, Self.devtools)
        XCTAssertEqual(report.checks.map(\.id), ["disk", "devtools"])
        XCTAssertEqual(report.checks[0].actions, [])
        let actions = report.checks[1].actions
        // 모르는 종류, 누를 대상이 없거나 상대 경로인 단추만 빠진다. 곁 칸이 어긋나면 비운 채 읽는다.
        XCTAssertEqual(actions.map(\.id), ["hooks:p1", "path:/Users/me/.cargo/bin", "path:/opt/homebrew/opt/openjdk@21/bin", "path:/odd"])
        XCTAssertEqual(actions[0], DoctorAction(kind: .gitHooksRestore, projectId: "p1", project: "결제 연동", reinstall: [".husky"]))
        XCTAssertEqual(actions[1].commands, ["cargo", "rustc"])
        XCTAssertFalse(actions[1].pending)
        XCTAssertTrue(actions[2].pending)
        XCTAssertEqual(actions[3].commands, [])
        XCTAssertFalse(actions[3].pending)
        XCTAssertEqual(report.checks[1].detail?.split(separator: "\n").count, 2)
        // actions 가 배열이 아니면 단추만 없다(줄은 그대로).
        let odd = try decode(DoctorReport.self, #"{"checks":[{"id":"devtools","state":"ok","title":"개발 도구","actions":{"kind":"x"}}]}"#)
        XCTAssertEqual(odd.checks.map(\.id), ["devtools"])
        XCTAssertEqual(odd.checks[0].actions, [])
        // 이름이 없으면 id 로 보인다.
        XCTAssertEqual(DoctorAction(kind: .gitHooksRestore, projectId: "p9").projectName, "p9")
    }

    /// 확인 창 글: 무엇이 어디서 바뀌는지, 언제 적용되는지.
    func testConfirmationSaysWhatChangesAndWhen() {
        let hooks = DoctorAction(kind: .gitHooksRestore, projectId: "p1", project: "결제 연동", reinstall: [".husky", "lefthook.yml"])
        XCTAssertEqual(DoctorActionText.confirmTitle(hooks), "결제 연동의 git 훅을 다시 켤까요?")
        let message = DoctorActionText.confirmMessage(hooks)
        XCTAssertTrue(message.contains("core.hooksPath=/dev/null"))
        XCTAssertTrue(message.contains("protocol.file.allow=never"))
        XCTAssertTrue(message.hasSuffix("되돌린 뒤 훅을 다시 설치해야 할 수 있습니다(.husky, lefthook.yml)"))
        XCTAssertEqual(DoctorActionText.button(hooks), "되돌리기")
        let path = DoctorAction(kind: .servicePathAdd, dir: "/Users/me/.cargo/bin", commands: ["cargo"])
        XCTAssertEqual(DoctorActionText.button(path), "서비스 PATH에 더하기")
        XCTAssertTrue(DoctorActionText.confirmMessage(path).hasPrefix("/Users/me/.cargo/bin\n\n"))
        XCTAssertTrue(DoctorActionText.confirmMessage(path).contains("적용은 다음 서버 재시작부터"))
        XCTAssertTrue(DoctorActionText.confirmMessage(path).contains("서버가 이미 찾는 명령은 바뀌지 않습니다"))
    }

    func testRestoreAndAddPostThenReloadTheList() async throws {
        let sent = DoctorSentBox()
        let report = Self.devtools
        let network = try IsolatedTestNetwork { request in
            let path = request.url?.path ?? ""
            sent.add(request.httpMethod ?? "", path, doctorRequestBody(request))
            switch path {
            case "/api/devtools/git-hooks": return IsolatedTestHTTPReply(data: Data(#"{"ok":true,"reinstall":[".husky"]}"#.utf8))
            case "/api/devtools/service-path": return IsolatedTestHTTPReply(data: Data(#"{"ok":true,"extraPath":["/Users/me/.cargo/bin"],"appliesAfterRestart":true}"#.utf8))
            default: return IsolatedTestHTTPReply(data: Data(report.utf8))
            }
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let panel = DoctorPanel()
        await panel.attach(api)
        let actions = try XCTUnwrap(panel.report?.checks.last?.actions)

        await panel.restoreGitHooks(actions[0], checkID: "devtools", api: api)
        await panel.addServicePath(actions[1], checkID: "devtools", api: api)
        XCTAssertEqual(sent.calls.map(\.path), ["/api/doctor", "/api/devtools/git-hooks", "/api/doctor", "/api/devtools/service-path", "/api/doctor"])
        XCTAssertEqual(sent.calls[1].method, "POST")
        XCTAssertEqual(sent.calls[1].body, ["projectId": "p1"])
        XCTAssertEqual(sent.calls[3].body, ["dir": "/Users/me/.cargo/bin"])
        // 되돌린 프로젝트는 다시 읽은 점검표에서 빠지므로 결과는 따로 남긴다(PATH 더하기는 줄의 '적용 전'이 대신한다).
        XCTAssertEqual(panel.actionNotes["devtools"], ["결제 연동: git 훅을 다시 켰습니다. 훅을 다시 설치해야 할 수 있습니다(.husky)."])
        XCTAssertTrue(panel.acting.isEmpty)
        XCTAssertTrue(panel.actionErrors.isEmpty)

        // 연결이 바뀌면 앞 서버의 결과는 지운다.
        panel.reset()
        XCTAssertNil(panel.actionNotes["devtools"])
    }

    func testRefusalShowsUnderTheButtonAndReloadsWhenStale() async throws {
        let sent = DoctorSentBox()
        let reply = DoctorActionReplyBox(status: 409, body: #"{"error":"이 프로젝트에는 IAMCEO가 꺼 둔 git 훅 설정이 없습니다","code":"git_hooks_not_off"}"#)
        let report = Self.devtools
        let network = try IsolatedTestNetwork { request in
            let path = request.url?.path ?? ""
            sent.add(request.httpMethod ?? "", path, nil)
            if path == "/api/doctor" { return IsolatedTestHTTPReply(data: Data(report.utf8)) }
            let (status, body) = reply.reply
            return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let panel = DoctorPanel()
        await panel.attach(api)
        let actions = try XCTUnwrap(panel.report?.checks.last?.actions)

        await panel.restoreGitHooks(actions[0], checkID: "devtools", api: api)
        XCTAssertEqual(panel.actionErrors["hooks:p1"], "이 프로젝트에는 IAMCEO가 꺼 둔 git 훅 설정이 없습니다")
        XCTAssertEqual(sent.calls.map(\.path), ["/api/doctor", "/api/devtools/git-hooks", "/api/doctor"], "낡은 단추면 점검표를 다시 읽는다")
        XCTAssertNil(panel.actionNotes["devtools"])

        reply.set(400, #"{"error":"다른 사용자도 쓸 수 있는 폴더라 서비스 PATH에 더하지 않았습니다","code":"service_path_unsafe"}"#)
        await panel.addServicePath(actions[1], checkID: "devtools", api: api)
        XCTAssertEqual(panel.actionErrors["path:/Users/me/.cargo/bin"], "다른 사용자도 쓸 수 있는 폴더라 서비스 PATH에 더하지 않았습니다")
        XCTAssertEqual(sent.calls.count, 4, "다시 읽을 까닭이 없는 거절은 그대로 둔다")
        // 다시 누르면 앞 거절은 지운다.
        reply.set(200, #"{"ok":true,"extraPath":[],"appliesAfterRestart":true}"#)
        await panel.addServicePath(actions[1], checkID: "devtools", api: api)
        XCTAssertNil(panel.actionErrors["path:/Users/me/.cargo/bin"])
        // 다른 종류의 단추를 잘못 넘기면 보내지 않는다.
        let before = sent.calls.count
        await panel.addServicePath(actions[0], checkID: "devtools", api: api)
        await panel.restoreGitHooks(actions[1], checkID: "devtools", api: api)
        XCTAssertEqual(sent.calls.count, before)
    }
}

/// 시험 서버가 받은 요청. URLProtocol 은 다른 스레드에서 쓴다.
private final class DoctorSentBox: @unchecked Sendable {
    struct Call { let method: String; let path: String; let body: [String: String]? }
    private let lock = NSLock()
    private var items: [Call] = []
    func add(_ method: String, _ path: String, _ body: [String: String]?) { lock.withLock { items.append(Call(method: method, path: path, body: body)) } }
    var calls: [Call] { lock.withLock { items } }
}

private final class DoctorActionReplyBox: @unchecked Sendable {
    private let lock = NSLock()
    private var status: Int
    private var body: String
    init(status: Int, body: String) { self.status = status; self.body = body }
    var reply: (Int, String) { lock.withLock { (status, body) } }
    func set(_ status: Int, _ body: String) { lock.withLock { self.status = status; self.body = body } }
}

/// 요청 본문(JSON 객체, 글자 값만).
private func doctorRequestBody(_ request: URLRequest) -> [String: String]? {
    var data = request.httpBody
    if data == nil, let stream = request.httpBodyStream {
        stream.open(); defer { stream.close() }
        var value = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            value.append(buffer, count: count)
        }
        data = value
    }
    guard let data, !data.isEmpty else { return nil }
    return try? JSONSerialization.jsonObject(with: data) as? [String: String]
}
