import XCTest
@testable import IAMCEO

private actor FakeNotes: ProjectNoteService {
    private var lists: [String: [ProjectNote]]
    private var failure: APIError?
    private(set) var deleted: [String] = []
    private(set) var patches: [ProjectNotePatchRequest] = []
    init(_ lists: [String: [ProjectNote]]) { self.lists = lists }
    func fail(_ error: APIError?) { failure = error }
    func drop(_ id: String) { for key in lists.keys { lists[key]?.removeAll { $0.id == id } } }

    func projectNotes(projectID: String) async throws -> ProjectNoteList { ProjectNoteList(notes: lists[projectID] ?? []) }
    func patchProjectNote(projectID: String, id: String, request: ProjectNotePatchRequest) async throws -> ProjectNoteResult {
        patches.append(request)
        if let failure { self.failure = nil; throw failure }
        guard let index = lists[projectID]?.firstIndex(where: { $0.id == id }), var note = lists[projectID]?[index] else { throw APIError(status: 404, message: "없습니다", code: "memory_not_found") }
        note.text = request.text; note.revision += 1; note.editedByOwner = true
        lists[projectID]?[index] = note
        return ProjectNoteResult(note: note)
    }
    func deleteProjectNote(projectID: String, id: String) async throws -> ProjectNoteResult {
        deleted.append("\(projectID)/\(id)")
        if let failure { self.failure = nil; throw failure }
        lists[projectID]?.removeAll { $0.id == id }
        return ProjectNoteResult(note: ProjectNote(id: id, revision: 2))
    }
}

/// 서버와 함께 읽는 사례(tests/fixtures/recall.json).
enum RecallFixture {
    static func part<T: Decodable>(_ key: String, as type: T.Type) throws -> T {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../tests/fixtures/recall.json").standardizedFileURL
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        return try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(all[key])))
    }
}

/// 0.4.0 이 프로젝트에서 알아 둘 것: 읽기, 지우기, 비서 글의 표시. 기한이 있는 기억도 여기서 본다.
@MainActor final class ProjectNotesTests: XCTestCase {
    private let printer = ProjectNote(id: "a", text: "인쇄소 담당자는 김 과장"), poster = ProjectNote(id: "b", text: "포스터는 200장")

    func testServerShapes() throws {
        let list = try RecallFixture.part("notes", as: ProjectNoteList.self)
        XCTAssertEqual(list.limit, 100); XCTAssertEqual(list.notes.map(\.id), ["pn_demo2", "pn_demo1"])
        XCTAssertEqual(list.notes[0].messageId, "msg_demo2"); XCTAssertTrue(list.notes[0].quote.contains("기억해 줘"))
        let removed = try RecallFixture.part("removed", as: ProjectNoteResult.self).note
        XCTAssertEqual(removed.text, ""); XCTAssertEqual(removed.quote, ""); XCTAssertNil(removed.messageId); XCTAssertEqual(removed.revision, 2)
        let memory = try XCTUnwrap(try RecallFixture.part("ownerMemories", as: OwnerMemoryList.self).memories.first)
        XCTAssertEqual(memory.until, "2026-12-23"); XCTAssertEqual(memory.ended, true)
        XCTAssertThrowsError(try JSONDecoder().decode(ProjectNoteList.self, from: Data(#"{"limit":100}"#.utf8)), "목록이 없으면 이 경로의 답이 아니다")
    }

    func testMarks() throws {
        let marks = try RecallFixture.part("marks", as: [MessageOwnerMemory].self)
        XCTAssertTrue(marks.allSatisfy(\.isProjectNote))
        XCTAssertEqual(marks.compactMap(OwnerMemoryText.mark).map(\.title), ["알아 둠: 인쇄소 담당자는 김 과장, 02-0000-0100", "알아 둘 것에서 지움"])
        XCTAssertNil(OwnerMemoryText.mark(MessageOwnerMemory(id: "a", change: .added, about: "project")), "글이 빠진 것은 그리지 않는다")
        XCTAssertEqual(OwnerMemoryText.mark(MessageOwnerMemory(id: "a", change: .added, text: "보고는 짧게"))?.title, "기억함: 보고는 짧게", "대표에 대한 기억은 예전 그대로")
    }

    func testUntil() {
        XCTAssertNil(OwnerMemoryText.until(OwnerMemory(id: "a", text: "가")))
        XCTAssertNil(OwnerMemoryText.until(OwnerMemory(id: "a", text: "가", until: "곧")))
        XCTAssertEqual(OwnerMemoryText.until(OwnerMemory(id: "a", text: "가", until: "2026-12-23")), "12월 23일까지")
        XCTAssertEqual(OwnerMemoryText.until(OwnerMemory(id: "a", text: "가", until: "2026-12-23", ended: true)), "12월 23일까지였어요")
    }

    func testRemoving() async {
        let server = FakeNotes(["p": [printer, poster]]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        XCTAssertEqual(model.notes?.map(\.id), ["a", "b"])
        await server.fail(APIError(status: 500, message: "지우지 못했습니다"))
        await model.remove(printer, server)
        XCTAssertEqual(model.failure, "지우지 못했습니다"); XCTAssertEqual(model.notes?.count, 2); XCTAssertTrue(model.removing.isEmpty)
        await model.remove(printer, server)
        XCTAssertNil(model.failure); XCTAssertEqual(model.notes?.map(\.id), ["b"])
        // 다른 기기에서 먼저 지운 줄은 오류가 아니라 목록에서 빠진다.
        await server.drop("b"); await server.fail(APIError(status: 404, message: "없습니다", code: "memory_not_found"))
        await model.remove(poster, server)
        XCTAssertNil(model.failure); XCTAssertEqual(model.notes, [])
        let sent = await server.deleted
        XCTAssertEqual(sent, ["p/a", "p/a", "p/b"])
        await model.remove(poster, nil)
        XCTAssertEqual(model.failure, OwnerMemoryText.offline)
    }

    private func changed(_ id: String, _ text: String, revision: Int) -> APIError {
        APIError(status: 409, message: "바뀌었습니다", code: "memory_changed", body: Data(#"{"error":"","code":"memory_changed","note":{"id":"\#(id)","text":"\#(text)","revision":\#(revision)}}"#.utf8))
    }

    func testEditing() async {
        let server = FakeNotes(["p": [printer, poster]]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        let done = await model.save(" 인쇄소 담당자는\n박 대리 ", of: printer, server)
        XCTAssertEqual(done, .done); XCTAssertEqual(model.notes?.first?.text, "인쇄소 담당자는 박 대리"); XCTAssertEqual(model.notes?.first?.editedByOwner, true)
        let sent = await server.patches
        XCTAssertEqual(sent, [ProjectNotePatchRequest(expectedRevision: 0, text: "인쇄소 담당자는 박 대리")])
        await server.fail(APIError(status: 400, message: "너무 깁니다"))
        let refused = await model.save("포스터는 300장", of: poster, server)
        XCTAssertEqual(refused, .failed("너무 깁니다")); XCTAssertNil(model.failure, "까닭은 고치기 화면에만 보인다")
        await server.drop("b")
        let gone = await model.save("포스터는 300장", of: poster, server)
        XCTAssertEqual(gone, .gone); XCTAssertEqual(model.notes?.map(\.id), ["a"])
        let offline = await model.save("가", of: printer, nil)
        XCTAssertEqual(offline, .failed(OwnerMemoryText.offline))
    }

    /// 다른 기기에서 먼저 고쳤거나, 비서가 새 줄로 바꿨다.
    func testSomeoneElseChangedItFirst() async {
        let server = FakeNotes(["p": [printer, poster]]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        await server.fail(changed("a", "담당자는 이 부장", revision: 4))
        let other = await model.save("담당자는 박 대리", of: printer, server)
        XCTAssertEqual(other, .changed(ProjectNote(id: "a", text: "담당자는 이 부장", revision: 4))); XCTAssertEqual(model.notes?.first?.text, "담당자는 이 부장")
        await server.fail(changed("c", "포스터는 500장", revision: 1))
        let next = await model.save("포스터는 300장", of: poster, server)
        XCTAssertEqual(next, .changed(ProjectNote(id: "c", text: "포스터는 500장", revision: 1))); XCTAssertEqual(model.notes?.map(\.id), ["a", "c"], "옛 줄 자리에 새 줄이 온다")
        await server.fail(changed("a", "담당자는 박 대리", revision: 5))
        let lost = await model.save("담당자는 박 대리", of: printer, server)
        XCTAssertEqual(lost, .done, "앞서 저장됐는데 답만 잃었다")
        XCTAssertNil(APIError(status: 400, message: "", code: "note_too_long").changedNote)
    }

    /// 고치기를 연 채 다른 프로젝트로 갔다(Mac 의 설정 창). 그 줄의 프로젝트에 저장하고 지우며, 지금 목록은 건드리지 않는다.
    func testTheNoteStaysInItsOwnProject() async {
        let other = ProjectNote(id: "z", text: "다른 곳의 줄")
        let server = FakeNotes(["p": [printer, poster], "q": [other]]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        let opened = model.projectID
        await model.load(projectID: "q", server)
        let saved = await model.save("담당자는 박 대리", of: printer, in: opened, server)
        XCTAssertEqual(saved, .done)
        await server.fail(APIError(status: 500, message: "지우지 못했습니다"))
        let refused = await model.delete(poster, in: opened, server)
        XCTAssertEqual(refused, .failed("지우지 못했습니다"), "지우지 못했는데 지운 것처럼 닫지 않는다")
        let deleted = await model.delete(poster, in: opened, server)
        XCTAssertEqual(deleted, .done)
        let sent = await server.deleted, left = try? await server.projectNotes(projectID: "p").notes.map(\.text)
        XCTAssertEqual(sent, ["p/b", "p/b"]); XCTAssertEqual(left, ["담당자는 박 대리"])
        XCTAssertEqual(model.notes, [other]); XCTAssertNil(model.failure)
    }

    /// 지우려는 줄을 그 사이 비서가 새 줄로 바꿨다. 옛 줄만 지우고 끝난 척하지 않는다.
    func testDeletingAReplacedNoteShowsTheNewOne() async {
        let server = FakeNotes(["p": [printer, poster]]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        await server.fail(changed("c", "포스터는 500장", revision: 1))
        let outcome = await model.delete(poster, server)
        XCTAssertEqual(outcome, .changed(ProjectNote(id: "c", text: "포스터는 500장", revision: 1))); XCTAssertEqual(model.notes?.map(\.id), ["a", "c"])
        await server.fail(changed("d", "담당자는 이 부장", revision: 1))
        await model.remove(printer, server)
        XCTAssertEqual(model.failure, ProjectNotesText.changed); XCTAssertEqual(model.notes?.map(\.id), ["d", "c"])
    }

    func testWhatCanBeSaved() {
        XCTAssertFalse(ProjectNotesModel.canSave(" ", of: printer)); XCTAssertFalse(ProjectNotesModel.canSave(" 인쇄소  담당자는 김 과장", of: printer))
        XCTAssertTrue(ProjectNotesModel.canSave(String(repeating: "가", count: 120), of: printer)); XCTAssertFalse(ProjectNotesModel.canSave(String(repeating: "가", count: 121), of: printer))
        XCTAssertEqual(ProjectNotesModel.left("👩‍👩‍👧"), 115, "서버처럼 코드 포인트로 센다")
    }

    func testEditedAndReplacedNotes() throws {
        let note = try JSONDecoder().decode(ProjectNote.self, from: Data(#"{"id":"a","text":"가","quote":"나","revision":2,"createdAt":"2026-12-20T01:00:00.000Z","editedByOwner":true,"replacedBy":"b"}"#.utf8))
        XCTAssertTrue(note.editedByOwner); XCTAssertEqual(note.replacedBy, "b"); XCTAssertEqual(ProjectNotesText.meta(note), "2026년 12월 20일 · 직접 고치셨어요")
        XCTAssertFalse(printer.editedByOwner); XCTAssertNil(printer.replacedBy)
    }

    func testAnotherProjectNeverShowsTheseNotes() async {
        let server = FakeNotes(["p": [printer], "q": []]), model = ProjectNotesModel()
        await model.load(projectID: "p", server)
        await model.load(projectID: "q", nil)
        XCTAssertNil(model.notes, "새 목록을 받기 전에도 앞 프로젝트의 줄이 남지 않는다")
        await model.load(projectID: "q", server); XCTAssertEqual(model.notes, [])
        await model.load(projectID: nil, server); XCTAssertNil(model.notes)
    }

    func testOnlyServersThatKnowIt() throws {
        let decoder = JSONDecoder()
        let off = ServerFeatures(try decoder.decode(CapabilityFlags.self, from: Data(#"{"ownerMemory":true}"#.utf8)))
        XCTAssertFalse(off.recall); XCTAssertFalse(off.projectMemory)
        let on = ServerFeatures(try decoder.decode(CapabilityFlags.self, from: Data(#"{"recall":true,"projectMemory":true}"#.utf8)))
        XCTAssertEqual(on, ServerFeatures(recall: true, projectMemory: true))
        let store = AppStore(persistCredentials: false)
        XCTAssertNil(store.projectNotesID); store.serverFeatures = on
        XCTAssertNil(store.projectNotesID, "비서 모드 프로젝트가 아니면 없다")
    }
}
