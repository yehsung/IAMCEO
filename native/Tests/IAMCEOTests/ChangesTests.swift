import XCTest
@testable import IAMCEO

/// 변경을 읽는 서버. 파일을 못 읽게 하거나, 읽는 사이 바뀐 것처럼 답하게 할 수 있다.
private actor FakeChanges: ChangesService {
    private var set: ChangeSet
    private var code: [String]
    private var fileFailure: Error?
    private var listFailure: Error?
    /// 파일을 처음 읽을 때 한 번만 changes_stale 로 답하고 이것으로 바뀐다.
    private var switchesTo: ChangeSet?
    private(set) var listReads = 0

    init(_ set: ChangeSet, code: [String]) { self.set = set; self.code = code }
    func become(_ set: ChangeSet, code: [String]) { self.set = set; self.code = code }
    func switchOnFirstRead(to set: ChangeSet) { switchesTo = set }
    func fail(files: Error? = nil, list: Error? = nil) { fileFailure = files; listFailure = list }

    func changeSources(projectID: String) async throws -> ChangeSourceList {
        try JSONDecoder().decode(ChangeSourceList.self, from: Data(#"{"sources":[]}"#.utf8))
    }
    func changes(projectID: String, source: String, scope: ChangeScope?) async throws -> ChangeSet {
        listReads += 1
        if let listFailure { throw listFailure }
        return set
    }
    func changedFile(projectID: String, source: String, key: String, path: String, from: Int) async throws -> FileDiff {
        if let next = switchesTo { switchesTo = nil; set = next }
        guard key == set.key else { throw APIError(status: 409, message: "", code: "changes_stale") }
        if let fileFailure { throw fileFailure }
        let lines = code.enumerated().map { DiffLine(t: .added, n: $0.offset + 1, s: $0.element) }
        return FileDiff(path: path, key: key, hunks: [DiffHunk(header: "", lines: lines)], next: nil, masked: 0, truncated: nil)
    }
}

/// 0.4.0 바뀐 파일 보기: 줄 셈, 의견 초안의 자리 옮김과 남음, 화면의 말.
final class ChangesTests: XCTestCase {
    private func same(_ o: Int, _ n: Int, _ s: String) -> DiffLine { DiffLine(t: .same, o: o, n: n, s: s) }
    private func added(_ n: Int, _ s: String) -> DiffLine { DiffLine(t: .added, n: n, s: s) }
    private func removed(_ o: Int, _ s: String) -> DiffLine { DiffLine(t: .removed, o: o, s: s) }
    private func rows(_ lines: DiffLine...) -> [DiffRow] { DiffRow.append([DiffHunk(header: "", lines: lines)], to: []) }
    private func gaps(_ rows: [DiffRow]) -> [Int] { rows.compactMap { row -> Int? in if case .gap(let count) = row.content { return count }; return nil } }

    // MARK: 줄

    func testSkippedLinesShowOnceAndPagesJoin() {
        let first = DiffRow.append([
            DiffHunk(header: "@@ -10,3 +10,3 @@", lines: [removed(10, "가"), added(10, "나"), same(11, 11, "다")]),
            DiffHunk(header: "@@ -30,2 +30,3 @@", lines: [same(30, 30, "라"), added(31, "마")]),
        ], to: [])
        XCTAssertEqual(gaps(first), [9, 18])
        XCTAssertEqual(first.map(\.id), Array(0..<first.count))
        // 같은 덩어리가 다음 쪽으로 이어지면 사이에 건너뛴 줄이 없다.
        let joined = DiffRow.append([DiffHunk(header: "@@ -30,2 +30,3 @@", lines: [same(31, 32, "바")])], to: first)
        XCTAssertEqual(gaps(joined), [9, 18]); XCTAssertEqual(joined.last?.id, first.count)
        // 빠진 줄로 끝난 쪽 뒤에도 앞에서 건너뛴 수를 기억한다.
        let cut = rows(removed(10, "가"))
        XCTAssertEqual(gaps(DiffRow.append([DiffHunk(header: "", lines: [added(10, "나")])], to: cut)), [9])
        // 새 파일과 지운 파일은 첫 줄부터다.
        XCTAssertEqual(gaps(rows(added(1, "가"), added(2, "나"))), []); XCTAssertEqual(gaps(rows(removed(1, "가"), removed(2, "나"))), [])
    }

    func testCommentAnchorsFollowTheSide() {
        let all = rows(removed(1, "가"), added(1, "나"), same(2, 2, "다"), DiffLine(t: .unknown, o: 3, n: 3, s: "라"))
        XCTAssertEqual(all.map { $0.anchor?.side }, [.old, .new, .new, nil]); XCTAssertEqual(all.map { $0.anchor?.line }, [1, 1, 2, nil])
        XCTAssertEqual(CodeColumns.count("ab\t가"), 8)
    }

    // MARK: 초안

    private func draft(_ text: String = "이름을 바꿔 주세요", line: Int = 5, code: String = "let total = 1") -> ReviewDraft {
        var draft = ReviewDraft(key: "k1")
        draft.write(text, path: "a.swift", side: .new, line: line, code: code)
        return draft
    }

    func testRequestIDChangesOnlyWhenTheDraftDoes() {
        var one = draft()
        let id = one.id
        XCTAssertNotNil(id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression))
        one.write("이름을 바꿔 주세요", path: "a.swift", side: .new, line: 5, code: "let total = 1"); one.send(to: nil)
        XCTAssertEqual(one.id, id, "바뀐 것이 없으면 다시 보내도 같은 글이다")
        one.write("이름을 count 로 바꿔 주세요", path: "a.swift", side: .new, line: 5, code: "let total = 1")
        XCTAssertNotEqual(one.id, id); XCTAssertEqual(one.notes.count, 1)
        one.write("", path: "a.swift", side: .new, line: 5, code: "let total = 1")
        XCTAssertTrue(one.notes.isEmpty)
    }

    func testDraftStaysWithinWhatTheServerTakes() {
        var one = ReviewDraft(key: "k")
        for line in 1...31 { one.write("의견", path: "a", side: .new, line: line, code: "") }
        XCTAssertEqual(one.sendable.count, 30); XCTAssertTrue(one.isFull)
        one.write(String(repeating: "가", count: 1200), path: "a", side: .new, line: 1, code: "")
        XCTAssertEqual(one.notes[0].text.utf16.count, 1000)
        XCTAssertLessThanOrEqual(ReviewDraft.clamped(String(repeating: "👍🏽", count: 600)).utf16.count, 1000)
        one.write("  \n", path: "a", side: .new, line: 2, code: "")
        XCTAssertEqual(one.sendable.count, 29, "빈 의견은 보내지 않는다")
    }

    func testCommentsFollowTheirLineWhenTheFileChanges() {
        var one = draft()
        let id = one.id
        one.relocate(key: "k1", rows: [:]); XCTAssertEqual(one.id, id, "같은 변경이면 그대로다"); XCTAssertTrue(one.lost.isEmpty)
        // 가까운 같은 줄로 옮긴다.
        one.relocate(key: "k2", rows: ["a.swift": rows(added(1, "let total = 1"), added(7, "let total = 1"), added(5, "다른 줄"))])
        XCTAssertEqual(one.notes[0].line, 7); XCTAssertEqual(one.key, "k2"); XCTAssertNotEqual(one.id, id)
        // 줄이 없어지면 보내지 않고 글은 남긴다.
        one.relocate(key: "k3", rows: ["a.swift": rows(added(7, "let count = 1"))])
        XCTAssertEqual(one.lost.map(\.text), ["이름을 바꿔 주세요"]); XCTAssertTrue(one.sendable.isEmpty)
        // 목록에서 빠진 파일도 같다.
        var gone = draft(); gone.relocate(key: "k2", rows: [:]); XCTAssertEqual(gone.lost.count, 1)
        // 흔한 줄은 제자리일 때만 그대로 둔다.
        var brace = draft(code: "}")
        brace.relocate(key: "k2", rows: ["a.swift": rows(added(5, "}"))]); XCTAssertEqual(brace.notes[0].line, 5)
        brace.relocate(key: "k3", rows: ["a.swift": rows(added(6, "}"))]); XCTAssertEqual(brace.lost.count, 1)
        // 빠진 줄의 의견은 새 파일의 같은 글로 옮기지 않는다.
        var old = ReviewDraft(key: "k1"); old.write("왜 지웠나요", path: "a.swift", side: .old, line: 5, code: "let total = 1")
        old.relocate(key: "k2", rows: ["a.swift": rows(added(5, "let total = 1"))]); XCTAssertEqual(old.lost.count, 1)
    }

    func testTwoCommentsNeverHideBehindOneLine() {
        var one = draft("하나", line: 5); one.write("둘", path: "a.swift", side: .new, line: 9, code: "let total = 1")
        one.relocate(key: "k2", rows: ["a.swift": rows(added(7, "let total = 1"))])
        XCTAssertEqual(one.sendable.map(\.text), ["하나"]); XCTAssertEqual(one.lost.map(\.text), ["둘"])
    }

    func testSendingRemovesOnlyWhatWasSent() {
        var one = draft("하나", line: 5); one.write("둘", path: "a.swift", side: .new, line: 9, code: "b")
        let sent = one.sendable
        one.write("둘 고침", path: "a.swift", side: .new, line: 9, code: "b")
        one.consume(sent)
        XCTAssertEqual(one.notes.map(\.text), ["둘 고침"])
    }

    @MainActor func testDraftSurvivesRestartAndStaysOnItsServer() throws {
        let directory = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("iamceo-w3n-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("drafts.json"), key = ReviewDraft.storeKey(project: "p", source: "w", scope: .open)
        let drafts = DraftStore(namespace: "host-a", storageURL: url)
        XCTAssertNil(drafts.review(for: key))
        drafts.setReview(draft(), for: key); drafts.flush()
        XCTAssertEqual(drafts.pendingCount, 1)
        let restored = DraftStore(namespace: "host-a", storageURL: url)
        XCTAssertNil(restored.persistenceError); XCTAssertEqual(restored.review(for: key), drafts.review(for: key))
        restored.selectNamespace("host-b"); XCTAssertNil(restored.review(for: key))
        restored.selectNamespace("host-a")
        var empty = try XCTUnwrap(restored.review(for: key)); empty.remove(empty.notes[0].id)
        restored.setReview(empty, for: key)
        XCTAssertNil(restored.review(for: key)); XCTAssertEqual(restored.pendingCount, 0)
        XCTAssertNotEqual(ReviewDraft.storeKey(project: "a|1", source: "b", scope: .open), ReviewDraft.storeKey(project: "a", source: "1|b", scope: .open))
    }

    func testOnlyAReceivedAttemptIsTakenOut() {
        var one = draft("하나", line: 5)
        one.attempt = ReviewAttempt(id: one.id, notes: one.sendable)
        let sent = one.id
        one.write("둘", path: "a.swift", side: .new, line: 9, code: "b")
        var other = one; other.settle([received("다른 글")])
        XCTAssertEqual(other, one, "그 글이 없으면 그대로다")
        one.relocate(key: "k2", rows: ["a.swift": rows(added(7, "let total = 1"), added(9, "b"))])
        one.settle([received(sent)])
        XCTAssertEqual(one.notes.map(\.text), ["둘"], "줄이 옮겨졌어도 보낸 의견을 찾는다"); XCTAssertNil(one.attempt)
    }

    func testWriteTellsWhenThereIsNoRoom() {
        var one = ReviewDraft(key: "k")
        for line in 1...ReviewDraft.noteLimit { XCTAssertTrue(one.write("의견", path: "a", side: .new, line: line, code: "")) }
        XCTAssertFalse(one.write("의견", path: "a", side: .new, line: 99, code: ""))
        XCTAssertTrue(one.write("의견", path: "a", side: .new, line: 1, code: ""), "같은 글"); XCTAssertTrue(one.write("", path: "a", side: .new, line: 99, code: ""))
    }

    // MARK: 다시 읽기와 보내기

    private func received(_ id: String) -> ReviewItemState {
        ReviewItemState(path: "a.swift", side: .new, line: 1, text: "", messageId: id, at: "", state: .same)
    }
    private func set(_ key: String, reviews: [ReviewItemState] = []) -> ChangeSet {
        ChangeSet(source: ChangeSource(id: "w", kind: .worktree, memberId: "m", title: "결제", scopes: [.open]), scope: .open, key: key,
                  files: [ChangeFile(path: "a.swift", status: .modified, kind: .text)], total: 1, reviews: reviews)
    }
    private let storeKey = ReviewDraft.storeKey(project: "p", source: "w", scope: .open)
    /// 첫 줄에 의견 하나를 쓴 화면.
    @MainActor private func opened(_ server: FakeChanges) async -> (model: ChangesModel, drafts: DraftStore) {
        let model = ChangesModel(ChangesTarget(projectID: "p", source: "w")), drafts = DraftStore(persist: false, namespace: "host")
        await model.open(server, drafts: drafts)
        XCTAssertTrue(write("하나", line: 1, code: "let one = 1", model, drafts))
        return (model, drafts)
    }
    @MainActor private func write(_ text: String, line: Int, code: String, _ model: ChangesModel, _ drafts: DraftStore) -> Bool {
        model.write(text, path: "a.swift", side: .new, line: line, code: code, shown: model.changes?.key ?? "", drafts: drafts)
    }

    /// 자리를 맞추지 못한 동안 쓴 의견은 버리지 않고 '적지 못함'을 알린다. 앞서 쓴 의견도 그대로 남는다.
    @MainActor func testWritingBeforeCommentsArePlacedIsRefusedNotDropped() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1", "let two = 2"])
        let (model, drafts) = await opened(server)
        let before = drafts.review(for: storeKey)
        await server.become(set("k2"), code: ["// 새 줄", "let one = 1", "let two = 2"]); await server.fail(files: URLError(.timedOut))
        await model.reload(server, drafts: drafts)
        XCTAssertEqual(model.changes?.key, "k2", "변경은 보인다"); XCTAssertTrue(model.unplaced(drafts)); XCTAssertNil(model.failure)
        XCTAssertFalse(write("둘", line: 3, code: "let two = 2", model, drafts))
        XCTAssertEqual(drafts.review(for: storeKey), before)
        var posted = 0
        await model.send(server, drafts: drafts, to: nil) { _ in posted += 1; return .sent }
        XCTAssertEqual(posted, 0, "자리를 모르는 의견은 보내지 않는다")
        // 다시 확인하면 새 자리로 옮기고 이어서 쓴다.
        await server.fail()
        await model.reload(server, drafts: drafts)
        XCTAssertFalse(model.unplaced(drafts)); XCTAssertEqual(drafts.review(for: storeKey)?.notes.map(\.line), [2])
        XCTAssertTrue(write("둘", line: 3, code: "let two = 2", model, drafts))
        XCTAssertEqual(drafts.review(for: storeKey)?.sendable.map(\.text), ["하나", "둘"])
        XCTAssertFalse(model.write("셋", path: "a.swift", side: .new, line: 1, code: "", shown: "k1", drafts: drafts), "앞 변경의 줄에는 적지 않는다")
    }

    /// 목록과 파일을 읽는 사이 다른 파일이 저장되면 목록부터 다시 읽어 맞춘다.
    @MainActor func testChangeDuringPlacingReadsTheListAgain() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1"])
        let (model, drafts) = await opened(server)
        await server.become(set("k2"), code: ["let one = 1"]); await server.switchOnFirstRead(to: set("k3"))
        await model.reload(server, drafts: drafts)
        XCTAssertEqual(model.changes?.key, "k3"); XCTAssertFalse(model.unplaced(drafts))
        XCTAssertEqual(drafts.review(for: storeKey)?.key, "k3"); XCTAssertEqual(drafts.review(for: storeKey)?.sendable.count, 1)
        let reads = await server.listReads
        XCTAssertEqual(reads, 3)
    }

    /// 서버는 받았는데 답을 잃었다. 그 뒤 변경이 바뀌고 의견을 더 써도 같은 의견은 다시 가지 않는다.
    @MainActor func testLostReplyNeverSendsTheSameCommentTwice() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1", "let two = 2"])
        let (model, drafts) = await opened(server)
        var posted: [ReviewRequest] = []
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .failed("모름") }
        XCTAssertEqual(model.notice, "모름"); XCTAssertEqual(drafts.review(for: storeKey)?.sendable.count, 1)
        // 고치지 않고 다시 누르면 같은 id 다(서버가 한 번만 남긴다).
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .failed("모름") }
        XCTAssertEqual(Set(posted.map(\.id)).count, 1)
        // 의견을 하나 더 쓴 뒤에는 앞 글이 갔는지부터 본다.
        XCTAssertTrue(write("둘", line: 2, code: "let two = 2", model, drafts))
        await server.become(set("k2", reviews: [received(posted[0].id)]), code: ["let one = 1", "let two = 2"])
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .sent }
        XCTAssertEqual(posted.last?.items.map(\.text), ["둘"]); XCTAssertEqual(posted.last?.key, "k2")
        XCTAssertNil(drafts.review(for: storeKey)); XCTAssertNil(model.notice)
    }

    @MainActor func testReloadTakesOutCommentsThatArrived() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1"])
        let (model, drafts) = await opened(server)
        var id = ""
        await model.send(server, drafts: drafts, to: nil) { id = $0.id; return .failed("모름") }
        await server.become(set("k2", reviews: [received(id)]), code: [])
        await model.reload(server, drafts: drafts)
        XCTAssertNil(drafts.review(for: storeKey), "이미 간 의견을 '위치가 바뀐 의견'으로 남기지 않는다"); XCTAssertNil(model.notice)
    }

    /// 확인하지 못하면 보내지 않고, 가지 않은 것을 확인하면 보낸다.
    @MainActor func testUnknownResultIsCheckedBeforeSendingAgain() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1", "let two = 2"])
        let (model, drafts) = await opened(server)
        var posted: [ReviewRequest] = []
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .failed("모름") }
        XCTAssertTrue(write("둘", line: 2, code: "let two = 2", model, drafts))
        await server.fail(list: URLError(.timedOut))
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .sent }
        XCTAssertEqual(posted.count, 1); XCTAssertNotNil(model.notice)
        await server.fail()
        await model.send(server, drafts: drafts, to: nil) { posted.append($0); return .sent }
        XCTAssertEqual(posted.count, 2); XCTAssertEqual(posted.last?.items.map(\.text), ["하나", "둘"]); XCTAssertNotEqual(posted[0].id, posted[1].id)
        XCTAssertNil(drafts.review(for: storeKey))
    }

    /// 보내다 자리를 잃어도 이유는 화면에 남는다.
    @MainActor func testReasonStaysWhenEveryCommentLosesItsLine() async {
        let server = FakeChanges(set("k1"), code: ["let one = 1"])
        let (model, drafts) = await opened(server)
        await server.become(set("k2"), code: ["let other = 1"])
        await model.send(server, drafts: drafts, to: nil) { _ in .stale }
        XCTAssertEqual(drafts.review(for: storeKey)?.lost.map(\.text), ["하나"]); XCTAssertEqual(drafts.review(for: storeKey)?.sendable.count, 0)
        XCTAssertNotNil(model.notice); XCTAssertTrue(ReviewSendBar.shows(model, drafts: drafts))
        await model.reload(server, drafts: drafts)
        XCTAssertNil(model.notice); XCTAssertFalse(ReviewSendBar.shows(model, drafts: drafts))
    }

    // MARK: 화면의 말

    private func file(_ path: String, _ status: ChangeFile.Status = .modified, kind: ChangeFile.Kind = .text, added: Int? = nil, removed: Int? = nil, risks: [ChangeRisk] = []) -> ChangeFile {
        ChangeFile(path: path, status: status, added: added, removed: removed, kind: kind, risks: risks)
    }

    func testFileRowsSayWhatToCheckFirst() {
        XCTAssertEqual(ChangeText.detail(file("a", added: 120, removed: 14)), "120줄 늘고 14줄 빠짐")
        XCTAssertEqual(ChangeText.detail(file("a", .added, added: 3, removed: 0)), "새 파일 · 3줄 늘어남")
        XCTAssertEqual(ChangeText.detail(file("a", .deleted, added: 0, removed: 9, risks: [.deleted])), "지웠어요 · 9줄 빠짐")
        XCTAssertEqual(ChangeText.detail(file("m.sql", added: 1, risks: [.unknown, .database])), "데이터베이스 구조를 바꿔요 · 1줄 늘어남", "모르는 까닭은 적지 않는다")
        var binary = file("a.zip", kind: .binary); binary.oldBytes = 2048; binary.newBytes = 4096
        XCTAssertEqual(ChangeText.unreadable(binary), "2 KB → 4 KB, 미리 볼 수 없는 파일이에요.")
        XCTAssertEqual(ChangeText.unreadable(file(".env", kind: .hidden)), "비밀 값이 있을 수 있어 내용은 숨겼어요.")
        for kind in [ChangeFile.Kind.text, .generated, .image] { XCTAssertNil(ChangeText.unreadable(file("a", kind: kind))) }
    }

    func testListPutsFilesToCheckFirstAndNextFollowsTheList() {
        let sections = ChangeSections([file("z"), file("lock", kind: .generated), file("db", risks: [.database]), file("dist", kind: .generated, risks: [.large])])
        XCTAssertEqual(sections.risky.map(\.path), ["db", "dist"]); XCTAssertEqual(sections.others.map(\.path), ["z"]); XCTAssertEqual(sections.generated.map(\.path), ["lock"])
        XCTAssertEqual(sections.next(after: "dist")?.path, "z"); XCTAssertNil(sections.next(after: "lock")); XCTAssertNil(sections.next(after: "없음"))
    }

    func testOpensTheMembersOwnWorkFirst() {
        let shared = ChangeSource(id: "project", kind: .shared), mine = ChangeSource(id: "w1", kind: .worktree, memberId: "m1", title: "결제")
        XCTAssertEqual(ChangesTarget(projectID: "p", memberID: "m1").pick(from: [shared, mine])?.id, "w1")
        XCTAssertEqual(ChangesTarget(projectID: "p", memberID: "m2").pick(from: [mine, shared])?.id, "project")
        XCTAssertEqual(ChangesTarget(projectID: "p").pick(from: [mine])?.id, "w1"); XCTAssertNil(ChangesTarget(projectID: "p").pick(from: []))
        XCTAssertEqual(ChangeText.title(mine), "결제의 변경"); XCTAssertEqual(ChangeText.title(shared), "프로젝트 전체의 변경")
    }

    func testCardSaysOnlyWhatTheServerDid() {
        func text(_ kind: DecisionChange.Kind, _ state: DecisionChange.State) -> String? { ChangeText.card(DecisionChange(kind: kind, state: state)) }
        XCTAssertNil(text(.merge, .asked)); XCTAssertNil(text(.merge, .unknown)); XCTAssertNil(text(.unknown, .done))
        XCTAssertEqual(text(.merge, .done), "반영했어요"); XCTAssertEqual(text(.push, .running), "GitHub에 올리는 중이에요"); XCTAssertEqual(text(.pr, .failed), "GitHub에 올리지 못했어요")
        for state in [ReviewItemState.State.same, .changed, .gone] { XCTAssertNotEqual(ChangeText.state(state), "반영됨") }
        XCTAssertNil(ChangeText.state(.unknown))
    }

    func testOverlapNamesTheFiles() {
        XCTAssertNil(ChangeText.overlapFiles(ChangeOverlap(with: "로그인")))
        XCTAssertEqual(ChangeText.overlapFiles(ChangeOverlap(with: "로그인", files: ["src/a.ts", "b.ts"])), "a.ts, b.ts")
        XCTAssertEqual(ChangeText.overlapFiles(ChangeOverlap(with: "로그인", files: ["a", "b", "c", "d", "e"])), "a, b, c 외 2개")
    }

    func testStaleAndSlowReadsAreToldApart() {
        XCTAssertEqual(ChangeText.failure(APIError(status: 409, message: "", code: "changes_stale")), "방금 바뀌었어요. 새로 고쳐 주세요.")
        XCTAssertEqual(ChangeText.failure(APIError(status: 504, message: "", code: "changes_timeout")), "변경을 읽는 데 오래 걸려요.")
        XCTAssertEqual(ChangeText.failure(APIError(status: 404, message: "")), "이제 볼 수 없는 변경이에요.")
    }
}
