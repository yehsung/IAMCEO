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

    /// 서버는 끝내지 못한 요청의 id 를 다시 받지 않는다. 일부만 바뀐 채 멈춘 뒤에는 보던 계획 그대로 새 id 로 보내야 원래대로 돌려놓고 다시 한다.
    func testStoppedRestoreIsSentAgainAsANewRequest() async {
        let server = FakeRestores(plans: [plan("k1"), plan("k2", files: 0)], failures: [APIError(status: 409, message: "일부 파일만 바꾼 채 멈췄습니다", code: "restore_stopped")])
        let model = RestoreModel(memberID: "m", defaults: nil)
        await model.pick(item, service: server)
        await model.restore(server)
        XCTAssertEqual(model.failure, "일부 파일만 바꾼 채 멈췄습니다"); XCTAssertNil(model.pending); XCTAssertTrue(model.canRestore)
        await model.restore(server)
        let sent = await server.requests
        XCTAssertEqual(sent.map(\.key), ["k1", "k1"]); XCTAssertNotEqual(sent[0].id, sent[1].id)
        XCTAssertEqual(model.undo?.restoreID, sent[1].id); XCTAssertNil(model.failure)
    }

    func testAnyRefusalReadsThePlanAgain() async {
        let server = FakeRestores(plans: [plan("k1"), plan("k2")], failures: [APIError(status: 409, message: "저장하지 못했습니다", code: "restore_save_failed")])
        let model = RestoreModel(memberID: "m", defaults: nil)
        await model.pick(item, service: server)
        await model.restore(server)
        XCTAssertEqual(model.plan?.key, "k2"); XCTAssertEqual(model.failure, "저장하지 못했습니다")
        await model.restore(server)
        let sent = await server.requests
        XCTAssertNotEqual(sent[0].id, sent[1].id)
    }

    /// 답을 잃은 뒤 접속이나 프로젝트 때문에 막힌 답은 앞의 되돌리기가 끝났는지 말해 주지 않는다. 같은 id 를 지킨다.
    func testBlockedRetryKeepsTheLostRequest() async {
        let server = FakeRestores(plans: [plan()], failures: [APIError(status: 0, message: ""), APIError(status: 401, message: "접속 코드가 바뀌었습니다", code: "auth_changed"), APIError(status: 409, message: "", code: "restore_unavailable")])
        let model = RestoreModel(memberID: "m", defaults: nil)
        await model.pick(item, service: server)
        for _ in 0..<2 { await model.restore(server); XCTAssertNotNil(model.pending) }
        // 앞의 것이 끝나지 않았다는 답을 받으면 새 요청이 된다.
        await model.restore(server)
        XCTAssertNil(model.pending); XCTAssertNotNil(model.failure); XCTAssertNotNil(model.plan)
        await model.restore(server)
        let ids = await server.requests.map(\.id)
        XCTAssertEqual(Set(ids[0...2]).count, 1); XCTAssertNotEqual(ids[3], ids[0])
    }

    func testLostRestoreCanBeConfirmedAndUndoneAfterReopening() async throws {
        let server = FakeRestores(plans: [plan()], failures: [APIError(status: 0, message: ""), APIError(status: 0, message: "")]), defaults = try defaults()
        let first = RestoreModel(memberID: "m", defaults: defaults)
        await first.pick(item, service: server); await first.restore(server); first.back()
        XCTAssertNil(first.undo)
        let again = RestoreModel(memberID: "m", defaults: defaults)
        XCTAssertEqual(again.pending?.label, "결제 화면 고치기")
        // 결과를 알기 전에는 다른 지시를 고르지 않는다.
        await again.pick(item, service: server)
        XCTAssertNil(again.picked)
        await again.confirm(server)
        XCTAssertNotNil(again.pending); XCTAssertNotNil(again.failure)
        await again.confirm(server)
        let sent = await server.requests
        XCTAssertEqual(Set(sent.map(\.id)).count, 1)
        // 묻기만 하는 요청은 계획의 key 를 싣지 않는다. 서버가 처음 받는 것이라도 파일을 바꾸지 않는다.
        XCTAssertEqual(sent.map(\.key), ["k1", RestoreModel.askOnly, RestoreModel.askOnly])
        XCTAssertNil(again.pending); XCTAssertEqual(again.undo?.restoreID, sent[0].id); XCTAssertEqual(again.note, "파일 2개를 되돌렸어요")
        let last = RestoreModel(memberID: "m", defaults: defaults)
        XCTAssertNil(last.pending); XCTAssertEqual(last.undo?.restoreID, sent[0].id)
    }

    func testLostRestoreThatNeverHappenedIsDropped() async throws {
        let server = FakeRestores(plans: [plan()], failures: [APIError(status: 0, message: ""), APIError(status: 409, message: "", code: "restore_changed")]), defaults = try defaults()
        let model = RestoreModel(memberID: "m", defaults: defaults)
        await model.pick(item, service: server); await model.restore(server); model.back()
        await model.confirm(server)
        XCTAssertNil(model.pending); XCTAssertNil(model.undo); XCTAssertNotNil(model.failure)
        XCTAssertNil(RestoreModel(memberID: "m", defaults: defaults).pending)
    }

    /// 거절당한 취소는 새 id 로 다시 보내고, 답을 잃은 취소는 같은 id 로 다시 보낸다. 기록은 저절로 지우지 않는다.
    func testRefusedUndoIsKeptAndSentAgainAsANewRequest() async throws {
        let refusals = ["restore_stopped", "restore_changed", "restore_unavailable"].map { APIError(status: 409, message: "", code: $0) }
        let server = FakeRestores(plans: [plan()], failures: [nil, refusals[0], refusals[1], refusals[2], APIError(status: 0, message: "")]), defaults = try defaults()
        let model = RestoreModel(memberID: "m", defaults: defaults)
        await model.pick(item, service: server); await model.restore(server)
        for refusal in refusals {
            await model.cancelRestore(server)
            XCTAssertNotNil(model.undo); XCTAssertNotNil(model.failure); XCTAssertEqual(model.canForget, refusal.code == "restore_unavailable")
        }
        await model.cancelRestore(server)
        XCTAssertFalse(model.canForget)
        await model.cancelRestore(server)
        XCTAssertNil(model.undo); XCTAssertNil(model.failure)
        let ids = await server.undos
        XCTAssertEqual(ids.count, 5); XCTAssertEqual(Set(ids).count, 4); XCTAssertEqual(ids[3], ids[4])
    }

    func testOwnerCanForgetAnUndoThatNoLongerWorks() async throws {
        let server = FakeRestores(plans: [plan()], failures: [nil, APIError(status: 409, message: "", code: "restore_unavailable")]), defaults = try defaults()
        let model = RestoreModel(memberID: "m", defaults: defaults)
        await model.pick(item, service: server); await model.restore(server); await model.cancelRestore(server)
        XCTAssertNotNil(RestoreModel(memberID: "m", defaults: defaults).undo)
        model.forgetUndo()
        XCTAssertNil(model.undo); XCTAssertNil(model.failure); XCTAssertFalse(model.canForget); XCTAssertNil(RestoreModel(memberID: "m", defaults: defaults).undo)
    }

    func testUndoOlderThanTheServerKeepsIsNotOffered() throws {
        let defaults = try defaults()
        for (days, shown) in [(13.0, true), (15.0, false)] {
            let undo = RestoreUndo(restoreID: "r", label: "가", files: 1, at: Date.now.addingTimeInterval(-days * 86_400))
            defaults.set(try JSONEncoder().encode(undo), forKey: "iamceo.restoreUndo.v1.m")
            XCTAssertEqual(RestoreModel(memberID: "m", defaults: defaults).undo != nil, shown)
        }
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
