import XCTest
@testable import IAMCEO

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
