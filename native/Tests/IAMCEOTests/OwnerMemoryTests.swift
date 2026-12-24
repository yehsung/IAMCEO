import XCTest
@testable import IAMCEO

private actor FakeMemories: OwnerMemoryService {
    private var list: [OwnerMemory]
    private var failures: [APIError?] = []
    private(set) var patches: [OwnerMemoryPatchRequest] = []
    private(set) var deleted: [String] = []
    init(_ list: [OwnerMemory]) { self.list = list }
    func fail(_ list: [APIError?]) { failures = list }
    private func next() throws { if !failures.isEmpty, let failure = failures.removeFirst() { throw failure } }

    func ownerMemories() async throws -> OwnerMemoryList { OwnerMemoryList(memories: list) }
    func patchOwnerMemory(id: String, request: OwnerMemoryPatchRequest) async throws -> OwnerMemoryResult {
        patches.append(request); try next()
        guard let index = list.firstIndex(where: { $0.id == id }) else { throw APIError(status: 404, message: "없습니다", code: "memory_not_found") }
        list[index].text = request.text; list[index].revision += 1; list[index].editedByOwner = true
        return OwnerMemoryResult(memory: list[index])
    }
    func deleteOwnerMemory(id: String) async throws -> OwnerMemoryResult {
        deleted.append(id); try next()
        let memory = list.first { $0.id == id } ?? OwnerMemory(id: id)
        list.removeAll { $0.id == id }
        return OwnerMemoryResult(memory: memory)
    }
}

/// 0.4.0 대표에 대한 기억: 읽기, 고치기, 지우기, 끄기, 비서 글의 표시.
@MainActor final class OwnerMemoryTests: XCTestCase {
    private let short = OwnerMemory(id: "a", text: "보고는 짧게", quote: "보고는 짧게 해 줘", revision: 3)
    private let night = OwnerMemory(id: "b", text: "밤에 주로 일함", revision: 1)
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }

    func testShapes() throws {
        let list = try decode(OwnerMemoryList.self, #"{"enabled":false,"limit":12,"memories":[{"id":"a","text":"보고는 짧게","quote":"q","revision":3,"createdAt":"2026-01-02T00:00:00.000Z","updatedAt":"","editedByOwner":true},{"text":"번호 없음"}]}"#)
        XCTAssertFalse(list.enabled); XCTAssertEqual(list.memories.map(\.id), ["a"]); XCTAssertEqual(list.memories[0].editedByOwner, true)
        XCTAssertNil(try decode(Settings.self, "{}").ownerMemory); XCTAssertEqual(try decode(Settings.self, #"{"ownerMemory":false}"#).ownerMemory, false)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SettingsPatchRequest(ownerMemory: true))) as? NSDictionary
        XCTAssertEqual(body, ["ownerMemory": true] as NSDictionary)
        var off = Settings(); off.ownerMemory = false
        let draft = try JSONSerialization.jsonObject(with: JSONEncoder().encode(AppStore.settingsPatch(base: Settings(), draft: off))) as? NSDictionary
        XCTAssertEqual(draft, [:] as NSDictionary, "설정 화면의 저장에는 실리지 않는다")
    }

    func testMarks() throws {
        func mark(_ json: String) throws -> OwnerMemoryText.Mark? { try decode(Message.self, json).ownerMemory.flatMap(OwnerMemoryText.mark) }
        XCTAssertEqual(try mark(#"{"id":"m","ownerMemory":{"id":"a","change":"added","text":"보고는 짧게"}}"#)?.title, "기억함: 보고는 짧게")
        XCTAssertEqual(try mark(#"{"id":"m","ownerMemory":{"id":"a","change":"updated","text":"보고는 길게"}}"#)?.title, "고쳐 기억함: 보고는 길게")
        XCTAssertEqual(try mark(#"{"id":"m","ownerMemory":{"id":"a","change":"removed"}}"#)?.title, "지운 기억")
        XCTAssertNil(try mark(#"{"id":"m","ownerMemory":{"id":"a","change":"added"}}"#), "글이 빠진 것은 그리지 않는다")
        XCTAssertNil(try mark(#"{"id":"m","ownerMemory":{"id":"a","change":"merged","text":"가"}}"#), "모르는 바뀜")
        XCTAssertNil(try mark(#"{"id":"m","ownerMemory":"x"}"#)); XCTAssertNil(try mark(#"{"id":"m"}"#))
        var before = Message(id: "m"), after = Message(id: "m")
        before.ownerMemory = MessageOwnerMemory(id: "a", change: .added, text: "가"); after.ownerMemory = MessageOwnerMemory(id: "a", change: .removed)
        XCTAssertNotEqual(ChatThreadContent(items: [before]), ChatThreadContent(items: [after]), "지우면 앞 글의 표시도 다시 그린다")
    }

    func testWhatCanBeSaved() {
        XCTAssertEqual(OwnerMemoryModel.cleaned("  보고는\n 짧게 "), "보고는 짧게")
        XCTAssertFalse(OwnerMemoryModel.canSave(" 보고는  짧게", of: short)); XCTAssertFalse(OwnerMemoryModel.canSave(" ", of: short))
        XCTAssertTrue(OwnerMemoryModel.canSave(String(repeating: "가", count: 50), of: short)); XCTAssertFalse(OwnerMemoryModel.canSave(String(repeating: "가", count: 51), of: short))
    }

    func testEditingAndConflict() async {
        let server = FakeMemories([short, night]), model = OwnerMemoryModel()
        await model.load(server)
        let body = Data(#"{"error":"바뀌었습니다","code":"memory_changed","memory":{"id":"a","text":"보고는 세 줄로","quote":"q","revision":4,"createdAt":"","updatedAt":""}}"#.utf8)
        await server.fail([APIError(status: 409, message: "바뀌었습니다", code: "memory_changed", body: body)])
        let first = await model.save("보고는 두 줄로", of: short, service: server)
        guard case .changed(let now) = first else { return XCTFail("바뀐 값을 받지 못함") }
        XCTAssertEqual(now.text, "보고는 세 줄로"); XCTAssertEqual(model.memories?.first?.text, "보고는 세 줄로")
        // 앞서 저장됐는데 답만 잃은 것은 끝난 것으로 본다.
        await server.fail([APIError(status: 409, message: "바뀌었습니다", code: "memory_changed", body: body)])
        let lost = await model.save("보고는 세 줄로", of: short, service: server)
        XCTAssertEqual(lost, .done)
        let done = await model.save("보고는  두 줄로", of: now, service: server)
        XCTAssertEqual(done, .done); XCTAssertEqual(model.memories?.first?.text, "보고는 두 줄로")
        let sent = await server.patches
        XCTAssertEqual(sent.last, OwnerMemoryPatchRequest(expectedRevision: 4, text: "보고는 두 줄로"))
        let gone = await model.save("다른 말", of: OwnerMemory(id: "z", text: "가"), service: server)
        XCTAssertEqual(gone, .gone)
    }

    func testRemoving() async {
        let server = FakeMemories([short, night]), model = OwnerMemoryModel()
        await model.load(server)
        await server.fail([APIError(status: 500, message: "지우지 못했습니다")])
        await model.removeFromList(short, service: server)
        XCTAssertEqual(model.failure, "지우지 못했습니다"); XCTAssertEqual(model.memories?.count, 2)
        await model.removeFromList(short, service: server)
        XCTAssertNil(model.failure); XCTAssertEqual(model.memories?.map(\.id), ["b"])
    }

    func testFailedSwitchComesBack() async {
        let model = OwnerMemoryModel()
        await model.setEnabled(false) { _ in "저장하지 못했습니다." }
        XCTAssertTrue(model.enabled); XCTAssertEqual(model.failure, "저장하지 못했습니다.")
        await model.setEnabled(false) { _ in nil }
        XCTAssertFalse(model.enabled); XCTAssertNil(model.failure)
    }

    /// 샘플(둘러보기)에서 열면 오류가 아니라 빈 목록이 보이고, 끈 것도 그대로 읽힌다.
    func testTheSampleServerShowsAnEmptyList() async throws {
        let server = SampleServer(language: .ko)
        defer { server.shutdown() }
        let api = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true)
        let model = OwnerMemoryModel()
        await model.load(api)
        XCTAssertNil(model.failure); XCTAssertEqual(model.memories, []); XCTAssertTrue(model.enabled)
        _ = try await api.patchSettings(request: SettingsPatchRequest(ownerMemory: false), revision: 0)
        await model.load(api)
        XCTAssertNil(model.failure); XCTAssertFalse(model.enabled)
    }

    func testTitleFollowsTheName() {
        XCTAssertEqual(OwnerName.calling(OwnerMemoryText.title, "민수"), "민수에 대한 기억")
        XCTAssertEqual(OwnerName.calling(OwnerMemoryText.toggle, "대장"), "대장에 대해 기억하기")
        XCTAssertFalse(AppStore(persistCredentials: false).serverFeatures.ownerMemory)
    }
}
