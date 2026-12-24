#if os(macOS)
import XCTest
@testable import IAMCEO

/// 0.4.0 자료 칸: 대화 옆에서 목록 → 자료 → 뒤로. 커서와 여는 일이 따로이고, 보이는 자료만 대화에 붙는다.
@MainActor final class FilesPanelTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk() -> Router {
        let store = DeskFixture.store()
        stores.append(store)
        return DeskFixture.router(store)
    }
    private func file(_ id: String, project: String = "p", replaces: String? = nil) -> FileDoc {
        var value = FileDoc(id: id, kind: "document", projectId: project, title: id)
        value.replaces = replaces
        return value
    }

    // MARK: 목록과 읽기

    func testArrowsMoveTheCursorWithoutOpening() {
        let router = desk(), cursor = FileListCursor(), ids = ["a", "b", "c"]
        router.showPanel(.files)
        cursor.go(to: FileListCursor.step(1, from: cursor.id, in: ids)); XCTAssertEqual(cursor.id, "a")
        cursor.go(to: FileListCursor.step(1, from: cursor.id, in: ids)); XCTAssertEqual(cursor.id, "b")
        XCTAssertNil(router.fileID, "커서만 움직이고 자료는 열리지 않는다")
        XCTAssertEqual(FileListCursor.step(1, from: "c", in: ids), "c")
        XCTAssertEqual(FileListCursor.step(-1, from: "a", in: ids), "a")
        XCTAssertEqual(FileListCursor.step(-1, from: nil, in: ids), "c")
        XCTAssertEqual(FileListCursor.step(1, from: "gone", in: ids), "a", "목록에서 빠진 자료에서는 처음부터")
        XCTAssertNil(FileListCursor.step(1, from: "a", in: []))
    }

    func testStartsWithTheList() {
        let router = desk()
        router.showPanel(.files)
        XCTAssertNil(router.fileID, "첫 자료가 저절로 열리지 않는다")
        router.showFile("f"); XCTAssertEqual(router.fileID, "f")
        router.tapPanel(.files); XCTAssertNil(router.fileID, "열린 칸의 단추를 다시 누르면 목록")
    }

    func testBackReturnsToWhereItWasOpened() {
        let router = desk()
        router.openFile("f", from: .inbox)
        XCTAssertEqual(router.panel, .files); XCTAssertEqual(router.panelOrigins[.files], .inbox)
        // 자료 안에서 이전 버전으로 옮겨도 온 곳은 그대로다.
        router.openFile("older", in: nil, panel: .files)
        XCTAssertEqual(router.fileID, "older"); XCTAssertEqual(router.panelOrigins[.files], .inbox)
        router.leavePanelDetail()
        XCTAssertEqual(router.panel, .inbox)
        // 목록에서 연 자료는 목록으로.
        router.showPanel(.files); router.showFile("f"); router.leavePanelDetail()
        XCTAssertEqual(router.panel, .files); XCTAssertNil(router.fileID)
        // 대화에서 연 자료도 목록으로.
        router.openFile("f", in: nil, panel: nil); router.leavePanelDetail()
        XCTAssertEqual(router.panel, .files); XCTAssertNil(router.fileID)
    }

    // MARK: 보던 자료

    func testViewedFileFollowsThePanel() {
        let router = desk()
        router.openFile("f"); XCTAssertEqual(FileLinks.viewedFileID(router: router), "f")
        router.showPanel(.inbox); XCTAssertNil(FileLinks.viewedFileID(router: router), "다른 칸을 보는 동안에는 붙이지 않는다")
        router.showPanel(.files); XCTAssertEqual(FileLinks.viewedFileID(router: router), "f")
        router.leavePanelDetail(); XCTAssertNil(FileLinks.viewedFileID(router: router))
    }

    func testClosedPanelSendsNoFile() {
        let router = desk()
        router.openFile("f"); router.closePanel()
        XCTAssertNil(FileLinks.viewedFileID(router: router))
        router.togglePanel()
        XCTAssertEqual(FileLinks.viewedFileID(router: router), "f", "다시 열면 읽던 자료가 그대로다")
    }

    // MARK: 읽던 자리

    func testReadingPlacesAreKeptPerFile() {
        let places = ReadingPlaces(limit: 2)
        places.keep(320, for: "a"); places.keep(40, for: "b")
        XCTAssertEqual(places["a"], 320); XCTAssertEqual(places["b"], 40)
        places.keep(0, for: "b"); XCTAssertNil(places["b"], "맨 위는 적어 두지 않는다")
        places.keep(10, for: "b"); places.keep(330, for: "a"); places.keep(5, for: "c")
        XCTAssertNil(places["b"], "가장 오래 안 본 것부터 잊는다"); XCTAssertEqual(places["a"], 330); XCTAssertEqual(places["c"], 5)
    }

    func testReturningWaitsForTheBody() {
        let back = ReadingReturn(target: 900)
        let early = back.step(document: 500, viewport: 400)
        XCTAssertEqual(early.y, 100); XCTAssertFalse(early.arrived, "본문이 아직 짧으면 더 기다린다")
        let late = back.step(document: 3000, viewport: 400)
        XCTAssertEqual(late.y, 900); XCTAssertTrue(late.arrived)
        XCTAssertEqual(back.step(document: 100, viewport: 400).y, 0)
    }

    func testViewportOnlyChangesInSteps() {
        XCTAssertEqual(readerViewportStep(700), 680); XCTAssertEqual(readerViewportStep(719), 680); XCTAssertEqual(readerViewportStep(720), 720)
        XCTAssertEqual(readerViewportStep(0), 0)
    }

    // MARK: 새 자료

    func testNewFilesWaitWhileTheListIsBeingRead() {
        var hold = FileListHold()
        let old = [file("b"), file("a")]
        hold.update(old, holding: true)
        XCTAssertEqual(hold.rows(old).map(\.id), ["b", "a"], "처음 온 목록은 붙들지 않는다")
        let more = [file("c")] + old
        hold.update(more, holding: true)
        XCTAssertEqual(hold.ids, ["c"]); XCTAssertEqual(hold.rows(more).map(\.id), ["b", "a"])
        hold.release(); XCTAssertEqual(hold.rows(more).map(\.id), ["c", "b", "a"])
        let idle = [file("d")] + more
        hold.update(idle, holding: false); XCTAssertEqual(hold.rows(idle).count, 4, "보고 있지 않으면 바로 보인다")
    }

    func testNewVersionsAndOtherProjectsAreNotHeld() {
        var hold = FileListHold()
        hold.update([file("b"), file("a")], holding: true)
        let newer = [file("a2", replaces: "a"), file("b")]
        hold.update(newer, holding: true)
        XCTAssertEqual(hold.rows(newer).map(\.id), ["a2", "b"], "새 버전이 빠지면 자료가 없어진 것처럼 보인다")
        let other = [file("x", project: "q"), file("y", project: "q")]
        hold.update(other, holding: true)
        XCTAssertEqual(hold.rows(other).map(\.id), ["x", "y"])
    }

    // MARK: 관련 글

    func testRelatedMessagesAreRemembered() {
        let memory = FileRelatedMessages()
        var messages = (0..<5).map { Message(id: "m\($0)", memberId: "w", fileIds: $0 == 2 ? [] : ["f"]) }
        XCTAssertEqual(memory.of("f", in: messages).map(\.id), ["m4", "m3", "m1"])
        _ = memory.of("f", in: messages); XCTAssertEqual(memory.builds, 1, "글 목록이 그대로면 다시 훑지 않는다")
        messages.append(Message(id: "m5", memberId: "w", fileIds: ["f"]))
        XCTAssertEqual(memory.of("f", in: messages).map(\.id), ["m5", "m4", "m3"]); XCTAssertEqual(memory.builds, 2)
        XCTAssertTrue(memory.of("other", in: messages).isEmpty)
    }

    // MARK: 들어오는 동안

    func testLateBodyWaitsForThePanel() async {
        let ready = ContinuousClock.now + .milliseconds(80)
        var landed: ContinuousClock.Instant?
        await ReaderEntrance.put(ready) { landed = ContinuousClock.now }
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(landed), ready)
        var plain = false
        await ReaderEntrance.put(nil) { plain = true }
        XCTAssertTrue(plain)
    }

    // MARK: 문서 글

    func testDocumentTextKeepsTheTitleOnce() {
        var doc = file("보고")
        doc.body = "본문"
        XCTAssertEqual(FileDocumentText.whole(doc), "# 보고\n\n본문")
        doc.body = "# 보고\n\n본문"
        XCTAssertEqual(FileDocumentText.whole(doc), doc.body); XCTAssertEqual(FileDocumentText.body(doc), "본문")
        doc.title = "7/8 보고"; XCTAssertEqual(FileDocumentText.fileName(doc), "7 8 보고.md")
    }
}
#endif
