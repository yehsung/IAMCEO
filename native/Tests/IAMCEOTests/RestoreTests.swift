import XCTest
@testable import IAMCEO

private actor FakeRestores: RestoreService {
    private var plans: [RestorePlan]
    private var failures: [APIError?]
    private(set) var requests: [RestoreRequest] = []
    private(set) var undos: [String] = []
    init(plans: [RestorePlan] = [], failures: [APIError?] = []) { self.plans = plans; self.failures = failures }

    private func next() throws { if !failures.isEmpty, let failure = failures.removeFirst() { throw failure } }
    func checkpoints(memberID: String) async throws -> [CheckpointItem] { [CheckpointItem(id: "c", label: "결제 화면 고치기", files: 2, canRestore: true)] }
    func restorePlan(checkpointID: String) async throws -> RestorePlan { plans.count > 1 ? plans.removeFirst() : plans[0] }
    func restore(checkpointID: String, request body: RestoreRequest) async throws -> RestoreResult {
        requests.append(body)
        try next()
        return RestoreResult(id: body.id, restored: 2, canUndo: true)
    }
    func undoRestore(restoreID: String, id: String) async throws -> RestoreResult {
        undos.append(id)
        try next()
        return RestoreResult(id: id, restored: 2, canUndo: false)
    }
}

/// 0.4.0 되돌리기 화면의 셈: 한 번만 하기, 달라졌을 때 다시 묻기, 닫았다 열어도 취소하기.
@MainActor final class RestoreTests: XCTestCase {
    private let item = CheckpointItem(id: "c", label: "결제 화면 고치기", files: 2, canRestore: true)
    private func plan(_ key: String = "k1", files: Int = 2, busy: [String] = []) -> RestorePlan {
        RestorePlan(key: key, restore: (0..<files).map { ChangeFile(path: "a\($0)", status: .modified) }, keep: [], merged: false, committed: false, busy: busy)
    }
    private func defaults() throws -> UserDefaults {
        let name = "restore-tests-\(UUID().uuidString)", result = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        return result
    }

    func testRestoreThenUndoAfterReopening() async throws {
        let server = FakeRestores(plans: [plan()]), defaults = try defaults()
        let model = RestoreModel(memberID: "m", defaults: defaults)
        await model.pick(item, service: server)
        XCTAssertTrue(model.canRestore)
        await model.restore(server)
        XCTAssertNil(model.picked); XCTAssertEqual(model.note, "파일 2개를 되돌렸어요")
        // 화면을 닫았다 다시 열어도 취소할 수 있다. 다른 팀장에게는 보이지 않는다.
        XCTAssertNil(RestoreModel(memberID: "다른 팀장", defaults: defaults).undo)
        let again = RestoreModel(memberID: "m", defaults: defaults)
        let sent = await server.requests
        XCTAssertEqual(again.undo?.restoreID, sent.first?.id); XCTAssertEqual(again.undo?.label, "결제 화면 고치기")
        await again.cancelRestore(server)
        XCTAssertNil(again.undo); XCTAssertNil(RestoreModel(memberID: "m", defaults: defaults).undo)
    }

    func testLostAnswerRepeatsTheSameRequest() async {
        let server = FakeRestores(plans: [plan()], failures: [APIError(status: 0, message: "")])
        let model = RestoreModel(memberID: "m", defaults: nil)
        await model.pick(item, service: server)
        await model.restore(server)
        XCTAssertNotNil(model.failure); XCTAssertEqual(model.picked, item); XCTAssertTrue(model.canRestore)
        await model.restore(server)
        let sent = await server.requests
        XCTAssertEqual(sent.count, 2); XCTAssertEqual(sent[0], sent[1])
        XCTAssertNil(sent[0].id.range(of: "[^A-Za-z0-9_-]", options: .regularExpression)); XCTAssertTrue((8...64).contains(sent[0].id.count))
    }

    func testChangedFilesShowTheNewPlanAndAskAgain() async {
        let server = FakeRestores(plans: [plan("k1"), plan("k2", files: 1)], failures: [APIError(status: 409, message: "그사이 파일이 바뀌었습니다", code: "restore_changed")])
        let model = RestoreModel(memberID: "m", defaults: nil)
        await model.pick(item, service: server)
        await model.restore(server)
        XCTAssertEqual(model.plan?.key, "k2"); XCTAssertEqual(model.failure, "그사이 파일이 바뀌었습니다"); XCTAssertNotNil(model.picked)
        var sent = await server.requests
        XCTAssertEqual(sent.count, 1)
        await model.restore(server)
        sent = await server.requests
        XCTAssertEqual(sent.last?.key, "k2"); XCTAssertNotEqual(sent[0].id, sent[1].id)
    }

    func testNothingToRestoreOrBusyLocksTheButton() async {
        for locked in [plan(files: 0), plan(busy: ["결제 연동"])] {
            let model = RestoreModel(memberID: "m", defaults: nil), server = FakeRestores(plans: [locked])
            await model.pick(item, service: server)
            XCTAssertFalse(model.canRestore)
            await model.restore(server)
            let sent = await server.requests
            XCTAssertTrue(sent.isEmpty)
        }
    }

    func testExpiredUndoIsForgotten() async throws {
        let server = FakeRestores(plans: [plan()], failures: [nil, APIError(status: 409, message: "", code: "restore_changed"), APIError(status: 409, message: "", code: "restore_unavailable")])
        let model = RestoreModel(memberID: "m", defaults: try defaults())
        await model.pick(item, service: server); await model.restore(server)
        await model.cancelRestore(server)
        XCTAssertNotNil(model.undo); XCTAssertNotNil(model.failure)
        await model.cancelRestore(server)
        XCTAssertNil(model.undo)
        let ids = await server.undos
        XCTAssertEqual(ids[0], ids[1])
    }

    func testWordsSayWhatHappensToEachFile() {
        // status 는 지시가 한 일이라 되돌리기는 그 반대다.
        XCTAssertEqual(RestoreText.effect(ChangeFile(path: "a", status: .added)), "이 지시가 만든 파일이라 지워져요")
        XCTAssertEqual(RestoreText.effect(ChangeFile(path: "a", status: .deleted)), "지운 파일이 다시 생겨요")
        let groups = RestoreText.groups([RestoreKeep(path: "a", why: .together), RestoreKeep(path: "b", why: .large), RestoreKeep(path: "c", why: .together)])
        XCTAssertEqual(groups.map(\.why), [.together, .large]); XCTAssertEqual(groups[0].paths, ["a", "c"])
        XCTAssertEqual(RestoreText.blocked(CheckpointItem(id: "c", why: .missing, note: "저장 공간이 부족해요")), "저장 공간이 부족해요")
    }

    func testSpaceNoteIsRead() throws {
        let items = try JSONDecoder().decode([CheckpointItem].self, from: Data(#"[{"id":"c","label":"","startedAt":"","endedAt":"","files":0,"canRestore":false,"why":"missing","note":"가"}]"#.utf8))
        XCTAssertEqual(items.first?.note, "가"); XCTAssertEqual(items.first?.why, .missing)
    }
}
