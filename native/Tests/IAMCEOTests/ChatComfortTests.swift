import Foundation
import XCTest
@testable import IAMCEO

/// 대화 화면의 작은 불편: 쓸어내리기, 돌아왔을 때의 새 글 자리, 글 고르기, 막힌 빠른 답, 요청 카드 다시 읽기, 보이지 않는 시계, 큰 글 첨부.
@MainActor final class ChatComfortTests: XCTestCase {
    private let mode = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")
    private let key = DraftStore.key(project: "p", target: nil)
    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private func message(_ id: String, _ seconds: Double, mine: Bool = false) -> Message {
        Message(id: id, projectId: "p", at: SampleWorkspace.format(base.addingTimeInterval(seconds)), mine: mine, memberId: mine ? nil : "s", body: id)
    }

    // MARK: 입력칸을 쓸어내리기

    func testScrollingOrSelectingInsideTheEditorKeepsTheKeyboard() {
        let swipe = ComposerSwipe()
        swipe.editorFrame = CGRect(x: 0, y: 600, width: 300, height: 150)
        let inside = CGPoint(x: 100, y: 650), down = CGSize(width: 0, height: 80)
        swipe.touchedEditor(scrolled: false, selecting: false)
        XCTAssertTrue(swipe.ended(from: inside, translation: down), "맨 위에 있는 글 칸을 내려 쓸면 자판을 내린다")
        // 아래로 넘겨 둔 긴 글을 끌어내려 앞부분을 본다. 끝날 때는 맨 위에 닿아 있어도 시작한 때로 판단한다.
        swipe.touchedEditor(scrolled: true, selecting: false)
        swipe.changed(from: inside)
        swipe.touchedEditor(scrolled: false, selecting: false)
        XCTAssertFalse(swipe.ended(from: inside, translation: down))
        swipe.touchedEditor(scrolled: false, selecting: true)
        XCTAssertFalse(swipe.ended(from: CGPoint(x: 120, y: 660), translation: down), "고른 글의 손잡이를 끄는 중")
        XCTAssertTrue(swipe.ended(from: CGPoint(x: 120, y: 760), translation: down), "글 칸 밖(단추 줄)에서 시작한 끌기")
        XCTAssertFalse(swipe.ended(from: CGPoint(x: 120, y: 761), translation: CGSize(width: 70, height: 40)), "옆으로 민 끌기")
    }

    // MARK: 돌아왔을 때

    func testNewWordsWhileAwayAreMarkedWhereTheyBegin() {
        let messages = [message("m1", 0, mine: true), message("s1", 10), message("s2", 600), message("s3", 700), message("s4", 5_000)]
        let bubbles: Set<String> = ["s1", "s2", "s3", "s4"]
        let mark = ChatReadMark(messageID: "s1", returnedAt: base.addingTimeInterval(1_000))
        XCTAssertEqual(mark.firstNew(in: messages, bubbles: bubbles), "s2")
        let ids = chatThreadRows(messages, bubbles: bubbles, unread: "s2").map(\.id)
        let line = ids.firstIndex(of: "unread")
        XCTAssertNotNil(line)
        XCTAssertEqual(ids.count, Set(ids).count)
        if let line { XCTAssertEqual(ids[line + 1], chatThreadRows([messages[2]]).last?.id) }
        XCTAssertFalse(chatThreadRows(messages, bubbles: bubbles).contains { $0.id == "unread" })

        XCTAssertNil(ChatReadMark(messageID: "s2", returnedAt: base.addingTimeInterval(1_000)).firstNew(in: messages, bubbles: bubbles),
                     "하나뿐이면 맨 아래에 바로 보인다. 보고 있는 동안 온 글(s4)은 세지 않는다")
        XCTAssertNil(ChatReadMark(messageID: "gone", returnedAt: base.addingTimeInterval(1_000)).firstNew(in: messages, bubbles: bubbles))
        XCTAssertNil(mark.firstNew(in: messages, bubbles: []), "비서 칸이 아니면 없다")
        let answered = [messages[1], messages[2], messages[3], message("m2", 800, mine: true)]
        XCTAssertNil(mark.firstNew(in: answered, bubbles: bubbles), "다른 기기에서 이미 답했다")
    }

    func testReadMarkIsKeptPerServerAndProject() throws {
        let suite = "read-mark-\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        ChatReadMark.save("a", namespace: "n", projectID: "p", defaults: defaults)
        ChatReadMark.save("b", namespace: "n", projectID: "q", defaults: defaults)
        ChatReadMark.save("c", namespace: "n", projectID: "p", defaults: defaults)
        XCTAssertEqual(ChatReadMark.load(namespace: "n", projectID: "p", defaults: defaults), "c")
        XCTAssertEqual(ChatReadMark.load(namespace: "n", projectID: "q", defaults: defaults), "b")
        XCTAssertNil(ChatReadMark.load(namespace: "other", projectID: "p", defaults: defaults))
    }

    // MARK: 글 고르기

    func testSelectionJoinsTitleAndBody() {
        XCTAssertEqual(chatSelectionText(title: "끝났어요", body: "주소는 http://localhost:3000 이에요."), "끝났어요\n\n주소는 http://localhost:3000 이에요.")
        XCTAssertEqual(chatSelectionText(title: "확인했어요", body: "확인했어요. 바로 할게요."), "확인했어요. 바로 할게요.")
        XCTAssertEqual(chatSelectionText(title: " 제목 ", body: ""), "제목")
        XCTAssertEqual(chatSelectionText(title: "", body: "본문"), "본문")
    }

    // MARK: 막힌 빠른 답

    private func secretaryStore(_ server: WriteTestServer, handler: (@Sendable (URLRequest) throws -> IsolatedTestHTTPReply?)? = nil) async throws -> (AppStore, IsolatedTestNetwork) {
        let mode = mode
        server.change {
            $0.state.project.secretary = mode
            $0.state.members = [Member(id: "pm", projectId: "p", name: "총괄", kind: "conductor"), Member(id: "s", projectId: "p", name: "비서", kind: "secretary")]
        }
        let network = try IsolatedTestNetwork { try handler?($0) ?? server.handle($0) }
        let store = AppStore(session: network.session, persistCredentials: false, drafts: DraftStore(persist: false),
                             submissions: try SubmissionStore(persist: false), offline: OfflineStateStore(persist: false))
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "test"
        await store.connect(); store.setForeground(false)
        return (store, network)
    }

    func testQuickReplyWaitsForTheConnectionInsteadOfDoingNothing() async throws {
        let server = WriteTestServer()
        let (store, network) = try await secretaryStore(server)
        store.isRevalidating = true; store.isCheckingConnection = true
        XCTAssertNil(SecretaryQuickSend.blockReason(store: store, target: nil), "연결을 기다리는 동안에는 맡길 수 있다")
        let left = await SecretaryQuickSend.send("네, 진행해 주세요", store: store, target: nil)
        XCTAssertTrue(left)
        let again = await SecretaryQuickSend.send("네, 진행해 주세요", store: store, target: nil)
        XCTAssertFalse(again)
        XCTAssertEqual(store.queuedMessages.map(\.text), ["네, 진행해 주세요"], "거듭 눌러도 한 번만 맡는다")
        XCTAssertEqual(store.drafts.text(for: key), "")
        XCTAssertTrue(server.read { $0.sentIDs.isEmpty })
        store.disconnect(); await network.close()
    }

    func testBlockedQuickReplySaysWhy() async throws {
        let server = WriteTestServer()
        let (store, network) = try await secretaryStore(server)
        store.drafts.setText("쓰던 글", for: key)
        let sent = await SecretaryQuickSend.send("네", store: store, target: nil)
        XCTAssertFalse(sent)
        XCTAssertEqual(store.messageSendNotice(targetMemberID: nil), "입력칸에 쓰던 글이 있습니다. 그 글을 보내거나 지운 뒤 누르세요.")
        XCTAssertEqual(store.drafts.text(for: key), "쓰던 글")
        XCTAssertTrue(server.read { $0.sentIDs.isEmpty })
        store.disconnect(); await network.close()
    }

    // MARK: 요청 카드

    func testFailedRequestListIsReadAgainWithTheNextState() async throws {
        final class Requests: @unchecked Sendable {
            private let lock = NSLock()
            private var _fails = true, _count = 0
            var fails: Bool { get { lock.withLock { _fails } } set { lock.withLock { _fails = newValue } } }
            var count: Int { lock.withLock { _count } }
            func answer() -> IsolatedTestHTTPReply {
                lock.withLock { _count += 1; return _fails ? IsolatedTestHTTPReply(status: 503) : IsolatedTestHTTPReply(data: Data(#"{"open":[],"closed":[]}"#.utf8)) }
            }
        }
        let requests = Requests()
        let (store, network) = try await secretaryStore(WriteTestServer()) { $0.url?.path == "/api/projects/p/requests" ? requests.answer() : nil }
        // 화면이 하는 일(.task(id:))과 같게: id 가 바뀌면 한 번 읽는다.
        var last: String?
        func screen() async {
            guard let id = store.requestBoardTaskID, id != last, let key = store.requestBoardReloadKey else { return }
            last = id
            await store.requestBoard.sync(store.api, projectID: "p", key: key)
        }
        await screen()
        XCTAssertEqual(requests.count, 1)
        XCTAssertNotNil(store.requestBoard.error)
        await screen(); await screen(); await screen()
        XCTAssertLessThanOrEqual(requests.count, 2, "상태를 새로 받지 않는 동안에는 되풀이하지 않는다")
        requests.fails = false
        await store.refresh()
        await screen()
        XCTAssertNil(store.requestBoard.error)
        XCTAssertNotNil(store.requestBoard.list, "요약이 그대로여도 다음 상태와 함께 다시 읽는다")
        let settled = requests.count
        for _ in 0..<3 { await store.refresh(); await screen() }
        XCTAssertEqual(requests.count, settled, "읽었으면 요약이 바뀔 때까지 다시 읽지 않는다")
        store.disconnect(); await network.close()
    }

    // MARK: 시계와 큰 글

    func testReplyClockSlowsDownWhenNobodyCanSeeIt() {
        XCTAssertEqual(ChatReplyIndicators.interval(secretaryThread: true, moves: true), 1)
        XCTAssertEqual(ChatReplyIndicators.interval(secretaryThread: true, moves: false), 30)
        XCTAssertEqual(ChatReplyIndicators.interval(secretaryThread: false, moves: true), 30)
    }

    func testLargeTextAttachmentIsDrawnInPieces() {
        let lines = (1...6_000).map { "줄 \($0)" }
        let pieces = AttachmentText.chunks(Data(lines.joined(separator: "\n").utf8))
        XCTAssertEqual(pieces.count, 30, "200줄씩")
        XCTAssertEqual(pieces.joined(separator: "\n"), lines.joined(separator: "\n"), "빠지는 줄이 없다")
        let single = AttachmentText.chunks(Data(String(repeating: "가", count: 300_000).utf8))
        XCTAssertEqual(single.map(\.count).reduce(0, +), AttachmentText.limit)
        XCTAssertTrue(single.allSatisfy { $0.count <= AttachmentText.chunkLimit }, "줄바꿈 없는 글도 한 덩어리로 그리지 않는다")
        XCTAssertEqual(AttachmentText.chunks(Data("a\r\nb".utf8)), ["a\nb"])
    }
}
