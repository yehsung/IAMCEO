import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.1 답장하기: 원글의 요약 읽기, 입력칸 위의 띠, 보내기와 보관함, 메뉴 조건, 말풍선의 폭.
@MainActor final class ChatReplyTests: XCTestCase {
    private let key = DraftStore.key(project: "p", target: nil)
    private let first = DraftReply(messageID: "s1", mine: false, preview: "새 도착일도 넣을까요?")
    private let second = DraftReply(messageID: "s2", mine: false, preview: "영어 안내도 고칠까요?")

    private func secretary(_ id: String = "s1", body: String = "새 도착일도 넣을까요?") -> Message {
        var value = Message(id: id, projectId: "p", mine: false, body: body)
        value.memberId = "s"; value.kind = "답변"
        return value
    }
    private func decode(_ json: String) throws -> Message { try JSONDecoder().decode(Message.self, from: Data(json.utf8)) }

    // MARK: 읽기

    func testQuoteIsReadWhenPresentAndNeverHidesTheMessage() throws {
        let full = try decode(#"{"id":"m","projectId":"p","mine":true,"body":"응","quote":{"messageId":"s1","mine":false,"kind":"file","preview":"표.csv","gone":false}}"#)
        XCTAssertEqual(full.quote, MessageQuote(messageId: "s1", kind: .file, preview: "표.csv"))
        XCTAssertNil(try decode(#"{"id":"m","projectId":"p","mine":true,"body":"응"}"#).quote, "옛 서버")
        let broken = try decode(#"{"id":"m","projectId":"p","mine":true,"body":"응","quote":{"preview":3}}"#)
        XCTAssertNil(broken.quote); XCTAssertEqual(broken.body, "응", "모양이 틀려도 글은 보인다")
        let unknown = try decode(#"{"id":"m","projectId":"p","mine":true,"body":"응","quote":{"messageId":"s1","mine":true,"kind":"poll","preview":"무엇","gone":false}}"#)
        XCTAssertEqual(unknown.quote?.kind, .text); XCTAssertEqual(unknown.quote?.mine, true)
        let copied = try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(full))
        XCTAssertEqual(copied.quote, full.quote, "기기에 남긴 글에서도 읽힌다")
    }

    func testThreadRedrawsWhenOnlyTheQuoteChanges() {
        var plain = Message(id: "m", projectId: "p", mine: true, body: "응"); plain.at = "2026-01-02T03:04:05.000Z"
        var replied = plain; replied.quote = first.quote
        var gone = replied; gone.quote?.gone = true
        XCTAssertNotEqual(ChatThreadContent(items: [plain]), ChatThreadContent(items: [replied]))
        XCTAssertNotEqual(ChatThreadContent(items: [replied]), ChatThreadContent(items: [gone]))
    }

    /// 새 칸이 없던 판의 기록이 그대로 읽힌다.
    func testRecordsFromBeforeRepliesStillRead() throws {
        let drafts = DraftStore(persist: false)
        drafts.setText("쓰던 글", for: key)
        let snapshot = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(drafts.snapshot(for: key))) as? [String: Any])
        XCTAssertNil(snapshot["replyTo"], "답장이 아니면 칸을 적지 않는다: 이 글이 옛 판의 모양이다")
        let old = try JSONDecoder().decode(DraftSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        XCTAssertEqual(old.text, "쓰던 글"); XCTAssertNil(old.replyTo)
        let offline = OfflineStateStore(persist: false)
        let item = try offline.enqueue(namespace: "n", projectID: "p", targetMemberID: nil, targetName: nil, text: "맡긴 글")
        let stored = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(item)) as? [String: Any])
        XCTAssertNil(stored["replyTo"])
        XCTAssertNil(try JSONDecoder().decode(QueuedMessage.self, from: JSONSerialization.data(withJSONObject: stored)).replyTo)
    }

    // MARK: 띠와 초안

    func testBandStaysWithItsDraftAcrossProjectsAndRestarts() throws {
        let directory = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("iamceo-reply-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("drafts.json"), other = DraftStore.key(project: "q", target: nil)
        let drafts = DraftStore(namespace: "host-a", storageURL: url)
        drafts.setReply(first, for: key); drafts.flush()
        XCTAssertNil(drafts.reply(for: other)); XCTAssertEqual(drafts.reply(for: key), first)
        XCTAssertFalse(drafts.hasContent(for: key), "띠만으로는 쓰던 글이 아니다"); XCTAssertEqual(drafts.pendingCount, 0)
        let restored = DraftStore(namespace: "host-a", storageURL: url)
        XCTAssertNil(restored.persistenceError); XCTAssertEqual(restored.reply(for: key), first)
        restored.selectNamespace("host-b"); XCTAssertNil(restored.reply(for: key))
        restored.selectNamespace("host-a")
        restored.setReply(nil, for: key); XCTAssertNil(restored.reply(for: key))
    }

    func testSendingEmptiesTheBandAndARefusalBringsItBack() throws {
        let drafts = DraftStore(persist: false)
        drafts.setText("응", for: key); drafts.setReply(first, for: key)
        let sent = drafts.snapshot(for: key)
        XCTAssertEqual(sent.replyTo, first)
        XCTAssertTrue(try drafts.detachSubmission(sent, id: "a"))
        XCTAssertNil(drafts.reply(for: key)); XCTAssertTrue(drafts.canRestoreSubmission(sent))
        let back = try drafts.restoreSubmission(sent, id: "a")
        XCTAssertEqual(back.replyTo, first); XCTAssertEqual(drafts.reply(for: key), first); XCTAssertEqual(drafts.text(for: key), "응")
    }

    func testAnOldMessageNeverJoinsANewlyChosenReply() throws {
        let drafts = DraftStore(persist: false)
        drafts.setText("응", for: key); drafts.setReply(first, for: key)
        let sent = drafts.snapshot(for: key)
        XCTAssertTrue(try drafts.detachSubmission(sent, id: "a"))
        drafts.setReply(second, for: key)
        XCTAssertFalse(drafts.canRestoreSubmission(sent))
        // 보관함에 넣는 길도 그 사이 고른 띠를 지우지 않는다.
        let next = drafts.snapshot(for: key)
        drafts.setReply(first, for: key); drafts.consumeSent(next)
        XCTAssertEqual(drafts.reply(for: key), first)
    }

    func testMovingADraftTakesItsReplyUnlessTheOtherSideHasOne() {
        let drafts = DraftStore(persist: false), other = DraftStore.key(project: "p", target: "m")
        drafts.setReply(first, for: key); drafts.moveDraft(from: key, to: other)
        XCTAssertNil(drafts.reply(for: key)); XCTAssertEqual(drafts.reply(for: other), first)
        drafts.setReply(second, for: key); drafts.moveDraft(from: key, to: other)
        XCTAssertEqual(drafts.reply(for: other), first)
    }

    // MARK: 보내기

    private final class Switches: @unchecked Sendable {
        private let lock = NSLock()
        private var _refuses = false
        /// 답장을 실은 글을 원글을 찾지 못했다고 거절한다.
        var refuses: Bool { get { lock.withLock { _refuses } } set { lock.withLock { _refuses = newValue } } }
    }
    private func connected(_ server: WriteTestServer, _ switches: Switches = Switches()) async throws -> (AppStore, IsolatedTestNetwork) {
        let network = try IsolatedTestNetwork { request in
            if switches.refuses, request.url?.path == "/api/projects/p/messages", try WriteTestServer.body(request)["replyToMessageId"] is String {
                return IsolatedTestHTTPReply(status: 400, data: Data(#"{"error":"답장하려던 글을 찾을 수 없습니다","code":"reply_unavailable"}"#.utf8))
            }
            return try server.handle(request)
        }
        let store = AppStore(session: network.session, persistCredentials: false, drafts: DraftStore(persist: false),
                             submissions: try SubmissionStore(persist: false), offline: OfflineStateStore(persist: false))
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "test"
        await store.connect(); store.setForeground(false)
        XCTAssertTrue(store.canWrite)
        store.serverFeatures.messageReplies = true
        return (store, network)
    }
    private func sent(_ network: IsolatedTestNetwork) throws -> [[String: Any]] {
        try network.requests.filter { $0.url?.path == "/api/projects/p/messages" }.map { try WriteTestServer.body($0) }
    }

    func testReplyTravelsAsAnIDAndThePlainMessageCarriesNothing() async throws {
        let (store, network) = try await connected(WriteTestServer())
        store.drafts.setReply(first, for: key)
        let replied = await store.sendMessage(text: "응"); XCTAssertTrue(replied)
        XCTAssertNil(store.drafts.reply(for: key))
        let plain = await store.sendMessage(text: "다른 이야기"); XCTAssertTrue(plain)
        let bodies = try sent(network)
        XCTAssertEqual(bodies.map { $0["text"] as? String }, ["응", "다른 이야기"], "본문에는 원글을 붙이지 않는다")
        XCTAssertEqual(bodies.first?["replyToMessageId"] as? String, "s1")
        XCTAssertNil(bodies.last?["replyToMessageId"])
        store.disconnect(); await network.close()
    }

    func testTheWaitingBubbleShowsWhatItAnswers() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server)
        store.drafts.setReply(first, for: key)
        _ = await store.sendMessage(text: "응")
        XCTAssertEqual(store.sendingEcho(to: nil)?.quote, first.quote)
        store.disconnect(); await network.close()
    }

    func testAnUnreachableOriginalGivesTheWordsBackWithoutTheReply() async throws {
        let switches = Switches(); switches.refuses = true
        let (store, network) = try await connected(WriteTestServer(), switches)
        store.drafts.setReply(first, for: key)
        let refused = await store.sendMessage(text: "그거 해 줘"); XCTAssertFalse(refused)
        XCTAssertEqual(store.drafts.text(for: key), "그거 해 줘", "글은 지킨다")
        XCTAssertNil(store.drafts.reply(for: key), "답장만 뗀다")
        let again = await store.sendMessage(text: "그거 해 줘"); XCTAssertTrue(again)
        XCTAssertNil(try sent(network).last?["replyToMessageId"])
        store.disconnect(); await network.close()
    }

    /// 입력칸에 새 글이 있어 되돌리지 못한 글도 '다시 보내기'가 같은 까닭으로 막히지 않는다.
    func testRetryAfterAnUnreachableOriginalIsAPlainMessage() throws {
        let drafts = DraftStore(persist: false), submissions = try SubmissionStore(persist: false)
        drafts.setText("그거 해 줘", for: key); drafts.setReply(first, for: key)
        let attempt = try submissions.prepareMessage(projectID: "p", targetMemberID: nil, draft: drafts.snapshot(for: key), clearsDraft: true)
        XCTAssertEqual(try submissions.beginMessage(id: attempt.id).replyToMessageId, "s1")
        try submissions.refuseMessage(id: attempt.id, reason: "거절", dropsReply: true)
        let left = try XCTUnwrap(submissions.messageAttempt(id: attempt.id))
        XCTAssertNil(left.request.replyToMessageId); XCTAssertNil(left.handoffDraft?.replyTo); XCTAssertEqual(left.request.text, "그거 해 줘")
    }

    // MARK: 연결되면 보낼 글

    func testWaitingMessageKeepsItsReplyThroughEditingAndSending() async throws {
        let (store, network) = try await connected(WriteTestServer())
        store.isRevalidating = true; store.isCheckingConnection = true
        store.drafts.setText("응", for: key); store.drafts.setReply(first, for: key)
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        XCTAssertNil(store.drafts.reply(for: key))
        let item = try XCTUnwrap(store.queuedMessages.first)
        XCTAssertEqual(item.replyTo, first)
        let edited = try store.offline.replaceText(id: item.id, with: "응, 넣어 줘")
        XCTAssertEqual(edited.replyTo, first)
        store.isRevalidating = false; store.isCheckingConnection = false
        await store.flushOutbox()
        try await waitWhile { !store.queuedMessages.isEmpty || store.outboxFlushing }
        let body = try XCTUnwrap(sent(network).last)
        XCTAssertEqual(body["text"] as? String, "응, 넣어 줘"); XCTAssertEqual(body["replyToMessageId"] as? String, "s1")
        store.disconnect(); await network.close()
    }

    /// 앞 글의 접수를 모르는 동안에도, 말이 같은 다른 글의 답장은 따로 맡긴다.
    func testSameWordsToAnotherMessageAreNotADuplicate() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server)
        store.drafts.setReply(first, for: key)
        _ = await store.sendMessage(text: "네")
        // 같은 글에 같은 말로 다시 답장하면 앞 글일 수 있어 막는다.
        store.drafts.setText("네", for: key); store.drafts.setReply(first, for: key)
        XCTAssertNotNil(store.queueBlockReason(targetMemberID: nil))
        store.drafts.setReply(second, for: key)
        XCTAssertNil(store.queueBlockReason(targetMemberID: nil))
        store.disconnect(); await network.close()
    }

    /// 답장 '네'의 접수를 모르는 동안 띠 없이 쓴 '네'도 다른 글이다.
    func testSameWordsWithoutAReplyAreNotADuplicateOfAReply() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server)
        store.drafts.setReply(first, for: key)
        _ = await store.sendMessage(text: "네")
        store.drafts.setText("네", for: key)
        XCTAssertNil(store.queueBlockReason(targetMemberID: nil))
        store.disconnect(); await network.close()
    }

    /// 답장 '네'가 접수된 것을 확인한 뒤, 띠 없이 쓴 '네'를 이미 보낸 글로 치고 버리지 않는다. 같은 글에 단 '네'를 다시 보낸 것은 한 번만 간다.
    func testAPlainMessageIsNotSwallowedByAnAcceptedReplyWithTheSameWords() async throws {
        for (reply, count) in [(nil, 2), (first, 1)] as [(DraftReply?, Int)] {
            let server = WriteTestServer()
            server.change { $0.dropMessage = true }
            let (store, network) = try await connected(server)
            store.drafts.setReply(first, for: key)
            let unknown = await store.sendMessage(text: "네"); XCTAssertFalse(unknown)
            server.change { $0.dropMessage = false }
            store.drafts.setText("네", for: key); store.drafts.setReply(reply, for: key)
            let done = await store.sendMessage(text: "네"); XCTAssertTrue(done)
            let bodies = try sent(network)
            XCTAssertEqual(bodies.count, count)
            XCTAssertEqual(bodies.last?["replyToMessageId"] as? String, reply?.messageID)
            store.disconnect(); await network.close()
        }
    }

    // MARK: 보이는 띠와 나가는 답장

    /// 연결 없이 켜면 서버가 답장을 아는지 아직 모른다. 띠가 보이고, 맡긴 글에도 그 답장이 실린다.
    func testTheBandShowsWhileTheServerIsUnknownAndTravelsWithTheWords() async throws {
        let (store, network) = try await connected(WriteTestServer())
        store.drafts.setText("응", for: key); store.drafts.setReply(first, for: key)
        store.capabilitiesLoaded = false; store.serverFeatures = ServerFeatures()
        store.isRevalidating = true; store.isCheckingConnection = true
        XCTAssertEqual(ChatReply.shown(in: store, key: key), first)
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        XCTAssertEqual(store.queuedMessages.first?.replyTo, first)
        store.disconnect(); await network.close()
    }

    /// 답장을 모르는 서버로 확인되면 띠를 숨기고, 숨긴 답장은 싣지 않는다.
    func testAHiddenBandIsNeverSent() async throws {
        let (store, network) = try await connected(WriteTestServer())
        store.serverFeatures.messageReplies = false
        store.drafts.setReply(first, for: key)
        XCTAssertNil(ChatReply.shown(in: store, key: key))
        let sent = await store.sendMessage(text: "다른 이야기"); XCTAssertTrue(sent)
        XCTAssertNil(try self.sent(network).last?["replyToMessageId"])
        XCTAssertNil(store.drafts.reply(for: key))
        store.disconnect(); await network.close()
    }

    // MARK: 고르기

    func testOnlyMessagesTheServerHoldsCanBeAnswered() {
        XCTAssertTrue(ChatReply.accepts(secretary()))
        var mine = Message(id: "m", projectId: "p", mine: true, body: "해 줘")
        for state in ["queued", "held", "delivered", nil] { mine.delivery = state; XCTAssertTrue(ChatReply.accepts(mine), state ?? "없음") }
        for state in ["checking", "failed"] { mine.delivery = state; XCTAssertFalse(ChatReply.accepts(mine), state) }
        var system = secretary(); system.kind = "시스템"; XCTAssertFalse(ChatReply.accepts(system))
        var team = secretary(); team.channel = "team"; XCTAssertFalse(ChatReply.accepts(team))
        var nobody = secretary(); nobody.memberId = nil; XCTAssertFalse(ChatReply.accepts(nobody))
    }

    func testBandTextIsOnePlainLine() {
        XCTAssertEqual(ChatReplyText.preview(title: "끝났어요", body: "긴 설명", mine: false), "끝났어요")
        XCTAssertEqual(ChatReplyText.preview(title: "", body: "# 정리\n\n- **환불** 12건\n- 배송 `지연`\n\n| 표 | 값 |\n|---|---|\n```\n코드\n```", mine: false), "정리 · 환불 12건 · 배송 지연")
        XCTAssertEqual(ChatReplyText.preview(title: "", body: "- 첫 줄", mine: false), "첫 줄")
        XCTAssertEqual(ChatReplyText.preview(title: "", body: ItemReplyQuote.text(name: "배송 지연", body: "이것부터 해 줘"), mine: true), "이것부터 해 줘")
        let long = ChatReplyText.preview(title: "", body: String(repeating: "가", count: 200), mine: false)
        XCTAssertEqual(long.count, 80); XCTAssertTrue(long.hasSuffix("…"))
        var photo = Message(id: "m", projectId: "p", mine: true, body: "")
        photo.attachments = [Attachment(id: "a", name: "화면.png", mime: "image/png", isImage: true)]
        XCTAssertEqual(ChatReply.draft(for: photo).kind, .photo); XCTAssertEqual(ChatReply.draft(for: photo).preview, "")
        photo.attachments = [Attachment(id: "a", name: "표.csv", mime: "text/csv")]
        XCTAssertEqual(ChatReply.draft(for: photo).kind, .file); XCTAssertEqual(ChatReply.draft(for: photo).preview, "표.csv")
        XCTAssertEqual(ChatReply.line(kind: .photo, preview: ""), "사진")
        XCTAssertEqual(ChatReply.line(kind: .text, preview: "", gone: true), "지난 메시지입니다")
        XCTAssertEqual(ChatReply.title(mine: false), "\(SecretaryCharacter.name)에게 답장"); XCTAssertEqual(ChatReply.title(mine: true), "나에게 답장")
    }

    /// tests/message-reply.test.ts '앱의 띠와 같은 한 줄이다'와 같은 글과 답이다. 다르면 접수되는 순간 말풍선의 글이 바뀐다.
    func testPreviewMatchesTheServer() {
        let cases: [(title: String, body: String, choices: Bool, line: String)] = [
            ("", "내일 사진 보내기를 알려 드릴까요?\n고를 것: 알려 줘 · 괜찮아", true, "내일 사진 보내기를 알려 드릴까요?"),
            ("", "고를 것: 두 가지예요", false, "고를 것: 두 가지예요"),
            ("", "https://example.com/a/b?c=1 에 올렸어요. [안내](https://example.com/x) 도 보세요", false, "example.com 에 올렸어요. 안내 도 보세요"),
            ("(자동) 확인할 것", "본문", false, "확인할 것"),
            ("", "(자동) 시험이 멈췄어요", false, "시험이 멈췄어요"),
            ("", "앞\n```sh\na\nb\n\nc\n```\n뒤", false, "앞 뒤"),
            ("", "앞\n```\n닫지 않은 코드\n둘째 줄", false, "앞"),
            ("", "# 정리\n\n| 표 | 값 |\n|---|---|\n- [x] **환불** 12건\n- `배송` ~~지연~~\n---\n> 끝", false, "정리 · 환불 12건 · 배송 지연 끝"),
            ("", "snake_case_name 과 *강조* 와 2 * 3 * 4 는 <b>그대로</b>", false, "snake_case_name 과 강조 와 2 * 3 * 4 는 그대로"),
            ("", "낱말 사이에서 자르는지 보려고 조금 길게 쓴 글입니다, 이 글은 여든 글자를 넘기 때문에 끝까지 보이지 않고 낱말이 끝나는 곳에서 잘려야, 읽기 좋은 한 줄이 됩니다", false, "낱말 사이에서 자르는지 보려고 조금 길게 쓴 글입니다, 이 글은 여든 글자를 넘기 때문에 끝까지 보이지 않고 낱말이 끝나는 곳에서 잘려야…"),
        ]
        for one in cases {
            var message = secretary(body: one.body)
            message.title = one.title; message.choices = one.choices ? ["알려 줘", "괜찮아"] : nil
            XCTAssertEqual(ChatReply.draft(for: message).preview, one.line)
        }
    }

    /// 샘플의 비서 대화: 고르면 띠만 서고 쓰던 글은 그대로다. 다른 표시는 거두고, 빠른 답은 숨는다. 옛 서버에서는 띠가 보이지 않는다.
    func testPickingKeepsTheWordsAndClearsTheOtherMarks() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let server = try XCTUnwrap(store.sampleServer)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        store.serverFeatures.messageReplies = true
        let router = Router(destination: .chat); store.registerRouter(router)
        let key = DraftStore.key(project: store.selectedProjectID, target: nil)
        XCTAssertNotNil(ChatQuickReplies.offer(store: store, router: router, drafts: store.drafts))
        store.itemReplies.marks[key] = ItemReplies.Mark(messageID: "x", name: "항목")
        let source = try XCTUnwrap(store.messages.last { !$0.mine && ChatReply.accepts($0) })
        ChatReply.pick(source, store: store, router: router, reduceMotion: true)
        XCTAssertEqual(ChatReply.shown(in: store, key: key)?.messageID, source.id)
        XCTAssertNil(store.itemReplies.marks[key])
        XCTAssertNil(ChatQuickReplies.offer(store: store, router: router, drafts: store.drafts))
        XCTAssertNotNil(SecretaryQuickSend.blockReason(store: store, target: nil), "단추의 글이 답장으로 나가지 않는다")
        store.drafts.setText("쓰던 글", for: key)
        let other = try XCTUnwrap(store.messages.last { $0.mine && ChatReply.accepts($0) })
        ChatReply.pick(other, store: store, router: router, reduceMotion: true)
        XCTAssertEqual(store.drafts.reply(for: key)?.mine, true); XCTAssertEqual(store.drafts.text(for: key), "쓰던 글")
        // 샘플 서버도 원글의 요약을 돌려준다.
        let sent = await store.sendMessage(text: "쓰던 글"); XCTAssertTrue(sent)
        await pollUntil("답장으로 접수") { store.messages.contains { $0.body == "쓰던 글" && $0.quote?.messageId == other.id } }
        store.drafts.setReply(first, for: key)
        store.serverFeatures.messageReplies = false
        XCTAssertNil(ChatReply.shown(in: store, key: key))
    }

    // MARK: 말풍선

    func testBubbleIsAsWideAsTheLongerOfTheTwo() {
        XCTAssertEqual(ChatReplyStack.width(head: 180, content: 20, limit: 300), 180, "짧은 답, 긴 원글")
        XCTAssertEqual(ChatReplyStack.width(head: 60, content: 220, limit: 300), 220, "긴 답, 짧은 원글")
        XCTAssertEqual(ChatReplyStack.width(head: 900, content: 20, limit: 300), 300, "최대 폭을 넘지 않는다")
        XCTAssertEqual(ChatReplyStack.width(head: 180, content: 20, limit: nil), 180)
    }

    func testAMessageInViewIsNotScrolled() {
        XCTAssertTrue(ChatThreadLayout.showsWhole(CGRect(x: 0, y: 0, width: 300, height: 80), viewportHeight: 600))
        XCTAssertFalse(ChatThreadLayout.showsWhole(CGRect(x: 0, y: -40, width: 300, height: 80), viewportHeight: 600))
        XCTAssertFalse(ChatThreadLayout.showsWhole(CGRect(x: 0, y: 560, width: 300, height: 80), viewportHeight: 600))
        XCTAssertFalse(ChatThreadLayout.showsWhole(nil, viewportHeight: 600), "그려지지 않은 줄")
    }

    #if os(macOS)
    func testTheRuleFillsTheBubbleButDoesNotStretchIt() async throws {
        func frames(_ quote: MessageQuote, _ words: String) async throws -> [String: CGRect] {
            let view = ChatReplyStack {
                ChatReplyHead(quote: quote)
                ChatReplyRule()
                Text(words).layoutProbe("said")
            }
            .layoutProbe("stack").frame(maxWidth: 300, alignment: .leading).frame(width: 500, height: 400)
            return try await SecretaryProbe.frames(view, size: CGSize(width: 500, height: 400), waitFor: ["stack", "mine.reply", "mine.reply.rule", "said"])
        }
        let short = try await frames(MessageQuote(messageId: "s", preview: "네"), "응")
        let stack = try XCTUnwrap(short["stack"]), rule = try XCTUnwrap(short["mine.reply.rule"])
        XCTAssertLessThan(stack.width, 200, "한 글자 답이 최대 폭으로 늘지 않는다")
        XCTAssertEqual(rule.width, stack.width, accuracy: 1)
        let long = try await frames(MessageQuote(messageId: "s", preview: String(repeating: "긴 원글 ", count: 40)), "응")
        XCTAssertEqual(try XCTUnwrap(long["stack"]).width, 300, accuracy: 1)
        XCTAssertLessThan(try XCTUnwrap(long["mine.reply"]).height, 60, "원글은 한 줄이다")
    }
    #endif
}
