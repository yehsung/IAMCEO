import XCTest
@testable import IAMCEO

private actor FakeFlow: ProjectFlowService {
    private var flow: ProjectFlow
    private var failures: [APIError?] = []
    private var gate: CheckedContinuation<Void, Never>?
    private var holds = false
    private(set) var patches: [ProjectFlowPatch] = []
    init(_ flow: ProjectFlow) { self.flow = flow }
    func fail(_ list: [APIError?]) { failures = list }
    func become(_ next: ProjectFlow) { flow = next }
    func hold() { holds = true }
    func release() { holds = false; gate?.resume(); gate = nil }
    var isWaiting: Bool { gate != nil }

    private func result() -> ProjectFlowResult { ProjectFlowResult(flow: flow, project: Project(id: "p")) }
    func projectFlow(projectID: String) async throws -> ProjectFlowResult { result() }
    func setProjectFlow(projectID: String, patch: ProjectFlowPatch) async throws -> ProjectFlowResult {
        patches.append(patch)
        if holds { await withCheckedContinuation { gate = $0 } }
        if !failures.isEmpty, let failure = failures.removeFirst() { throw failure }
        if let value = patch.briefing { flow.briefing = value }
        if let value = patch.briefingTime { flow.briefingTime = value }
        if let value = patch.suggestions { flow.suggestions = value }
        return result()
    }
}

/// 0.4.0 비서가 먼저 말 걸기: 바로 저장, 실패하면 되돌리기, 능력 값에 따른 줄.
@MainActor final class FirstTalkTests: XCTestCase {
    private let on = ProjectFlow(interject: true, briefing: true, suggestions: true)

    func testShapes() throws {
        let decoder = JSONDecoder()
        let old = try decoder.decode(ProjectFlow.self, from: Data(#"{"interject":true}"#.utf8))
        XCTAssertFalse(old.briefing); XCTAssertFalse(old.suggestions); XCTAssertEqual(old.briefingTime, "10:00")
        let now = try decoder.decode(ProjectFlow.self, from: Data(#"{"briefing":true,"briefingTime":"07:30","suggestions":true}"#.utf8))
        XCTAssertTrue(now.briefing); XCTAssertEqual(now.briefingTime, "07:30"); XCTAssertTrue(now.suggestions)
        XCTAssertEqual(try decoder.decode(ProjectFlow.self, from: Data(#"{"briefingTime":"25:00"}"#.utf8)).briefingTime, "10:00")
        var edited = now; edited.briefingTime = "08:00"
        XCTAssertEqual(ProjectFlowPatch(from: now, to: edited), ProjectFlowPatch(briefingTime: "08:00"))
        let flags = try decoder.decode(CapabilityFlags.self, from: Data(#"{"briefing":true,"suggestions":true,"ownerMemory":true}"#.utf8))
        XCTAssertEqual(ServerFeatures(flags), ServerFeatures(briefing: true, suggestions: true, ownerMemory: true))
    }

    func testTimeTextGoesBothWays() {
        for text in ["00:00", "07:05", "10:00", "23:59"] { XCTAssertEqual(FirstTalkTime.date(text).map(FirstTalkTime.text), text) }
        for text in ["", "9:00", "24:00", "10:60", "10", "10:00:00", "aa:bb"] { XCTAssertNil(FirstTalkTime.date(text), text) }
    }

    func testRowsAppearOnlyWithTheFeature() {
        XCTAssertFalse(FirstTalkRows.offered(ServerFeatures(programs: true, ownerMemory: true)))
        XCTAssertTrue(FirstTalkRows.offered(ServerFeatures(briefing: true))); XCTAssertTrue(FirstTalkRows.offered(ServerFeatures(suggestions: true)))
        XCTAssertFalse(ProjectFlowField.offered(ServerFeatures(briefing: true, suggestions: true)), "일하는 방식 묶음은 따로다")
        XCTAssertFalse(AppStore(persistCredentials: false).usesFirstTalk, "비서 모드가 아니면 없다")
    }

    func testFailedSwitchComesBack() async {
        let server = FakeFlow(on), model = FirstTalkModel()
        await model.load(server, projectID: "p")
        XCTAssertNil(model.current(in: "q"))
        await server.fail([APIError(status: 500, message: "저장하지 못했습니다")])
        var edited = on; edited.briefing = false
        await model.set(edited, service: server)
        XCTAssertEqual(model.current(in: "p"), on); XCTAssertEqual(model.failure, "저장하지 못했습니다")
        await model.set(edited, service: server)
        XCTAssertEqual(model.current(in: "p"), edited); XCTAssertNil(model.failure)
        let sent = await server.patches
        XCTAssertEqual(sent, [ProjectFlowPatch(briefing: false), ProjectFlowPatch(briefing: false)])
    }

    /// 저장하는 사이 다른 곳에서 바뀐 칸은 되돌리지 않고, 또 누른 것은 마지막 값만 이어 보낸다.
    func testQuickChangesSendTheLastValueOnly() async {
        let server = FakeFlow(on), model = FirstTalkModel()
        await model.load(server, projectID: "p")
        await server.hold()
        var edited = on; edited.briefingTime = "09:00"
        let first = edited
        let task = Task { await model.set(first, service: server) }
        while await !server.isWaiting { await Task.yield() }
        var remote = on; remote.interject = false
        await server.become(remote)
        for time in ["08:00", "07:00"] { var next = first; next.briefingTime = time; await model.set(next, service: server) }
        await server.release()
        await task.value
        let sent = await server.patches
        XCTAssertEqual(sent, [ProjectFlowPatch(briefingTime: "09:00"), ProjectFlowPatch(briefingTime: "07:00")])
        XCTAssertEqual(model.current(in: "p")?.briefingTime, "07:00"); XCTAssertEqual(model.current(in: "p")?.interject, false)
    }
}
