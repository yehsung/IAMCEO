import XCTest
@testable import IAMCEO

private actor FakeRecords: RecordSourceService {
    private var answers: [Result<RecordContent, APIError>]
    private(set) var asked: [String] = []
    init(_ answers: Result<RecordContent, APIError>...) { self.answers = answers }
    func record(_ source: MessageSource, projectID: String) async throws -> RecordContent {
        asked.append(source.id)
        return try answers.removeFirst().get()
    }
}

/// 0.4.0 비서 답의 원래 기록: 붙은 근거 읽기, 한 줄의 말, 한 장 안에서 오가기, 볼 수 없는 기록, 찾는 동안의 상태 글.
@MainActor final class RecordSourceTests: XCTestCase {
    private let said = MessageSource(kind: .message, id: "m1", at: "2026-11-20T03:00:00.000Z", by: .owner)
    private let file = MessageSource(kind: .file, id: "f1", at: "2026-11-22T03:00:00.000Z", title: "인쇄 견적 비교")
    private let now = parseISODate("2026-12-24T03:00:00.000Z")!

    func testServerShape() throws {
        let sources = try RecallFixture.part("sources", as: [MessageSource].self)
        XCTAssertEqual(sources.map(\.kind), [.message, .message, .decision, .rule, .file])
        XCTAssertEqual(sources.map(\.by), [.owner, .team, nil, nil, nil])
        XCTAssertEqual(sources.map(\.title), [nil, nil, "결제 수단", nil, "인쇄 견적 비교"])
        func message(_ json: String) throws -> Message { try JSONDecoder().decode(Message.self, from: Data(json.utf8)) }
        XCTAssertNil(try message(#"{"id":"a"}"#).sources, "옛 서버")
        XCTAssertNil(try message(#"{"id":"a","sources":[]}"#).sources); XCTAssertNil(try message(#"{"id":"a","sources":"x"}"#).sources)
        // 모르는 종류와 번호 없는 것만 버린다.
        let mixed = try message(#"{"id":"a","sources":[{"kind":"dream","id":"1"},{"kind":"note"},{"kind":"note","id":"pn_1","at":"2026-01-02T00:00:00.000Z","by":"cat"}]}"#)
        XCTAssertEqual(mixed.sources, [MessageSource(kind: .note, id: "pn_1", at: "2026-01-02T00:00:00.000Z")])
        XCTAssertEqual(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(mixed)).sources, mixed.sources)
        var plain = mixed; plain.sources = nil
        XCTAssertNotEqual(ChatThreadContent(items: [plain]), ChatThreadContent(items: [mixed]), "근거가 나중에 붙어도 그 글을 다시 그린다")
    }

    func testOneLine() {
        XCTAssertEqual(RecordSourceText.name(said, now: now), "대표님 말 · 11월 20일")
        XCTAssertEqual(RecordSourceText.name(file, now: now), "자료 · 인쇄 견적 비교")
        XCTAssertEqual(RecordSourceText.name(MessageSource(kind: .rule, id: "r", at: "2025-11-20T03:00:00.000Z"), now: now), "결정 · 2025년 11월 20일")
        XCTAssertEqual(RecordSourceText.name(MessageSource(kind: .request, id: "q"), now: now), "요청", "때를 모르면 종류만")
        XCTAssertEqual(RecordSourceText.line([said], now: now), "대표님 말 · 11월 20일")
        XCTAssertEqual(RecordSourceText.line([said, file, file], now: now), "대표님 말 · 11월 20일 외 2개")
        XCTAssertEqual(RecordSourceText.line([]), "")
    }

    func testShownOnlyWithTheFeature() {
        let store = AppStore(persistCredentials: false)
        var message = Message(id: "a"); message.sources = [said]
        XCTAssertEqual(RecordSourceLine.sources(message, store: store), [])
        store.serverFeatures = ServerFeatures(recall: true)
        XCTAssertEqual(RecordSourceLine.sources(message, store: store), [said])
        XCTAssertEqual(RecordSourceLine.sources(Message(id: "b"), store: store), [])
    }

    func testMovingInsideTheSheet() {
        let trail = RecordTrail(sources: [said, file])
        XCTAssertEqual(trail.current, said); XCTAssertFalse(trail.canGoBack)
        trail.open(.file, "f9"); trail.open(.decision, "d1")
        XCTAssertEqual(trail.current?.id, "d1"); XCTAssertEqual(trail.root, said)
        trail.open(.file, "f9")
        XCTAssertEqual(trail.path.map(\.id), ["m1", "f9"], "앞에서 본 것이면 그리로 돌아간다")
        trail.open(.file, ""); trail.back(); trail.back()
        XCTAssertEqual(trail.current, said, "처음 것보다 더 돌아가지 않는다")
        trail.open(.file, "f9"); trail.pick(file)
        XCTAssertEqual(trail.path, [file])
    }

    func testOtherVersionsReplaceTheFileInTheSheet() {
        let trail = RecordTrail(sources: [said, file])
        trail.open(.file, "v3")
        for version in ["v2", "v1", "v2"] { trail.replace(.file, version) }
        XCTAssertEqual(trail.path.map(\.id), [said.id, "v2"])
        // 처음 고른 기록이 자료면 그것은 남기고 한 겹만 둔다.
        trail.pick(file)
        for version in ["v2", "v1"] { trail.replace(.file, version) }
        XCTAssertEqual(trail.path.map(\.id), [file.id, "v1"])
        trail.replace(.file, file.id)
        XCTAssertEqual(trail.path, [file])
    }

    func testSheetLeavesTheScreenBehindAlone() {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.chatMessageID = "seen"
        var message = Message(id: "a")
        router.showRecordSources(of: message, projectID: "p"); XCTAssertNil(router.recordSource)
        message.sources = [said]
        let revision = router.navigationRevision
        router.showRecordSources(of: message, projectID: "p")
        let trail = RecordTrail(sources: router.recordSource?.sources ?? [])
        router.openFile("f9", in: trail)
        XCTAssertEqual(trail.current?.id, "f9")
        XCTAssertEqual(router.destination, .chat); XCTAssertEqual(router.chatMessageID, "seen"); XCTAssertEqual(router.phonePaths[.chat] ?? [], [])
        XCTAssertEqual(router.navigationRevision, revision)
        router.recordSource = nil
        XCTAssertEqual(router.chatMessageID, "seen", "닫으면 보던 자리 그대로")
        router.openFile("f9", in: nil)
        XCTAssertEqual(router.phonePaths[.chat], [.file("f9")], "그 장 밖에서는 예전 그대로")
    }

    func testSheetClosesWithTheProject() {
        var message = Message(id: "a"); message.sources = [said]
        let closers: [(Router) -> Void] = [{ $0.resetForProjectChange() }, { $0.resetForConnectionChange() }, { $0.closeSheets() }]
        for close in closers {
            let router = Router(destination: .chat, usesPhoneNavigation: true)
            router.showRecordSources(of: message, projectID: "p"); XCTAssertNotNil(router.recordSource)
            close(router); XCTAssertNil(router.recordSource)
        }
    }

    func testReadingOneRecord() async {
        let words = RecordContent.message(Message(id: "m1", projectId: "p", mine: true, body: "포스터는 200장"))
        let server = FakeRecords(.success(words), .failure(APIError(status: 500, message: "잠시 뒤")), .success(.note(ProjectNote(id: "pn", text: "김 과장"))))
        let model = RecordSourceModel()
        await model.load(said, projectID: "p", service: nil)
        XCTAssertEqual(model.phase, .failed(RecordSourceText.offline))
        await model.load(said, projectID: "p", service: server); XCTAssertEqual(model.phase, .ready(words))
        await model.load(said, projectID: "p", service: server)
        await model.load(said, projectID: "p", service: nil)
        XCTAssertEqual(model.phase, .ready(words), "연결이 끊겨도 읽던 글은 남는다")
        let note = MessageSource(kind: .note, id: "pn")
        await model.load(note, projectID: "p", service: server)
        guard case .failed = model.phase else { return XCTFail("실패는 없어진 것과 다르다") }
        await model.load(note, projectID: "p", service: server); XCTAssertEqual(model.phase, .ready(.note(ProjectNote(id: "pn", text: "김 과장"))))
        let asked = await server.asked
        XCTAssertEqual(asked, ["m1", "pn", "pn"])
    }

    func testRecordsThatCannotBeSeen() async {
        let gone: [Result<RecordContent, APIError>] = [
            .failure(APIError(status: 404, message: "없습니다", code: "message_not_found")),
            .success(.note(ProjectNote(id: "a"))),
            .success(.message(Message(id: "a", projectId: "p"))),
            .success(.message(Message(id: "a", projectId: "other", body: "다른 프로젝트의 글"))),
        ]
        for answer in gone {
            let model = RecordSourceModel()
            await model.load(said, projectID: "p", service: FakeRecords(answer))
            XCTAssertEqual(model.phase, .gone)
        }
    }

    func testAcceptingAChangedDecision() async {
        var card = Decision(); card.id = "d1"; card.projectId = "p"; card.title = "글꼴"
        let model = RecordSourceModel()
        await model.load(MessageSource(kind: .decision, id: "d1"), projectID: "p", service: FakeRecords(.success(.decision(card))))
        var other = card; other.id = "d2"
        model.accept(other); XCTAssertEqual(model.phase, .ready(.decision(card)))
        card.retiredAt = "2026-12-25T00:00:00.000Z"
        model.accept(card); XCTAssertEqual(model.phase, .ready(.decision(card)))
    }

    func testStatusWhileLookingThingsUp() {
        func label(_ doing: String, recall: Bool) -> String {
            ChatReplyBoard.status("m", reply: MessageReply(state: "working", memberId: "s", since: "2026-12-24T03:00:00.000Z", doing: doing), name: "비서",
                                  now: now.addingTimeInterval(3), secretary: true, recall: recall).label
        }
        XCTAssertEqual(label("checking", recall: true), "기록을 확인하는 중…")
        XCTAssertEqual(label("checking", recall: false), "진행판을 보는 중…", "그 기능이 없는 서버는 예전 그대로")
        XCTAssertEqual(label("handing", recall: true), label("handing", recall: false))
    }

    /// 견본의 근거는 모두 열리고, 알아 둘 것은 지울 수 있다. 넣지 않은 견본에는 아무것도 없다.
    func testSampleOpensEverySource() async throws {
        let server = SampleServer(); defer { server.shutdown() }
        server.seedSecretaryProject(records: true)
        let api = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true)
        let pid = SampleSecretaryWorkspace.projectID
        let capabilities: ServerCapabilities = try await api.request("/api/capabilities")
        let features = ServerFeatures(capabilities.capabilities)
        XCTAssertTrue(features.recall); XCTAssertTrue(features.projectMemory); XCTAssertTrue(features.ownerMemory)
        let answer = try await api.message(id: SampleSecretaryWorkspace.recalledMessageID)
        XCTAssertEqual(answer.sources?.map(\.kind), [.rule, .message, .message, .decision, .request]); XCTAssertNil(answer.memory)
        for source in answer.sources ?? [] {
            let model = RecordSourceModel()
            await model.load(source, projectID: pid, service: api)
            guard case .ready = model.phase else { XCTFail("열리지 않는다: \(source.kind)"); continue }
        }
        let notes = try await api.projectNotes(projectID: pid).notes
        XCTAssertEqual(notes.count, 2)
        let noted = try await api.message(id: SampleSecretaryWorkspace.notedMessageID)
        XCTAssertEqual(noted.ownerMemory?.id, notes[0].id); XCTAssertEqual(noted.ownerMemory?.isProjectNote, true)
        let replaced = try XCTUnwrap(noted.sources?.first)
        guard case .note(let before) = try await api.record(replaced, projectID: pid) else { return XCTFail("옛 줄") }
        XCTAssertEqual(before.replacedBy, notes[0].id, "새 줄로 바뀐 옛 줄은 목록에 없고 여기서 새 줄로 이어진다")
        let model = ProjectNotesModel()
        await model.load(projectID: pid, api)
        let edited = await model.save("고객센터 담당자는 박 대리", of: notes[0], api)
        XCTAssertEqual(edited, .done)
        guard case .changed(let now) = await model.save("다른 기기에서 쓴 글", of: notes[0], api) else { return XCTFail("옛 판으로 고치면 지금 줄을 준다") }
        XCTAssertEqual(now.text, "고객센터 담당자는 박 대리")
        let promise = try await api.schedules(projectID: pid).schedules.filter(\.reminder)
        XCTAssertEqual(promise.count, 1)
        await model.remove(now, api)
        XCTAssertNil(model.failure); XCTAssertEqual(model.notes?.map(\.id), [notes[1].id])

        let plain = SampleServer(); defer { plain.shutdown() }
        plain.seedSecretaryProject()
        let old = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: plain.session, liteStateEnabled: true)
        let flags: ServerCapabilities = try await old.request("/api/capabilities")
        XCTAssertTrue(ServerFeatures(flags.capabilities).recall, "둘러보기는 실제 서버가 켠 기능을 그대로 따른다")
    }
}
