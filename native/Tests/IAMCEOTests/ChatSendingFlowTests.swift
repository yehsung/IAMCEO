import Foundation
import XCTest
@testable import IAMCEO

/// 보내기와 연결의 한 흐름: 답을 못 받은 글은 '확인 중'으로 남고, 다음 글은 그 뒤에 서고, 서버에 없다고 밝혀지면 같은 ID 로 한 번만 다시 간다.
@MainActor final class ChatSendingFlowTests: XCTestCase {
    private let key = DraftStore.key(project: "p", target: nil)

    private final class Switches: @unchecked Sendable {
        private let lock = NSLock()
        private var _refuse = false, _hold: (@Sendable () async -> Void)?
        var refuse: Bool { get { lock.withLock { _refuse } } set { lock.withLock { _refuse = newValue } } }
        /// 있으면 보내기의 답을 이 일이 끝날 때까지 붙잡는다.
        var hold: (@Sendable () async -> Void)? { get { lock.withLock { _hold } } set { lock.withLock { _hold = newValue } } }
    }
    private actor Gate {
        private var open = false, waiters: [CheckedContinuation<Void, Never>] = []
        func wait() async { if !open { await withCheckedContinuation { waiters.append($0) } } }
        func release() { open = true; waiters.forEach { $0.resume() }; waiters = [] }
    }

    private func connected(_ server: WriteTestServer, _ switches: Switches = Switches()) async throws -> (AppStore, IsolatedTestNetwork) {
        let network = try IsolatedTestNetwork { request in
            if switches.refuse, request.url?.path == "/api/projects/p/messages" {
                return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"받는 사람이 없습니다"}"#.utf8))
            }
            if let hold = switches.hold, request.url?.path == "/api/projects/p/messages" {
                let reply = try server.handle(request)
                return IsolatedTestHTTPReply(status: reply.status, data: reply.data, beforeDelivery: hold)
            }
            return try server.handle(request)
        }
        let store = AppStore(session: network.session, persistCredentials: false, drafts: DraftStore(persist: false),
                             submissions: try SubmissionStore(persist: false), offline: OfflineStateStore(persist: false))
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "test"
        await store.connect()
        // 저절로 도는 확인(2·5·15·30초)이 끼어들지 않게 하고, 확인은 시험이 부른다.
        store.setForeground(false)
        XCTAssertTrue(store.canWrite)
        return (store, network)
    }

    private func bodies(_ server: WriteTestServer) -> [String] {
        server.read { server in server.sentIDs.map { server.messages[$0]?.body ?? "" } }
    }

    // MARK: 확인 중인 글과 그 다음 글

    func testUnconfirmedMessageStaysOnScreenAndTheNextOneWaitsBehindIt() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server)
        store.drafts.setText("첫 글", for: key)
        let first = await store.sendMessage(text: "첫 글")
        XCTAssertFalse(first)
        let echo = try XCTUnwrap(store.sendingEcho(to: nil), "답을 못 받아도 보낸 글은 대화에서 사라지지 않는다")
        XCTAssertEqual(echo.body, "첫 글")
        XCTAssertEqual(echo.delivery, "checking")
        XCTAssertEqual(server.read { $0.sentIDs }, [echo.id])

        store.drafts.setText("첫 글", for: key)
        XCTAssertNotNil(store.queueBlockReason(targetMemberID: nil), "같은 글은 두 번 나갈 수 있어 세우지 않는다")
        store.drafts.setText("둘째 글", for: key)
        XCTAssertNil(store.queueBlockReason(targetMemberID: nil), "다른 글은 확인을 기다리지 않고 맡길 수 있다")
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        XCTAssertEqual(store.drafts.text(for: key), "")
        XCTAssertEqual(store.queuedMessages.map(\.text), ["둘째 글"])
        XCTAssertEqual(server.read { $0.sentIDs.count }, 1, "앞 글의 결과를 알기 전에는 나가지 않는다")

        server.change { $0.dropMessage = false; $0.messageLookupStatus = nil }
        await store.refresh()
        await store.confirmReceipts()
        try await waitWhile { !store.queuedMessages.isEmpty || store.outboxFlushing }
        XCTAssertEqual(bodies(server), ["첫 글", "둘째 글"], "차례대로 한 번씩")
        XCTAssertNil(store.sendingEcho(to: nil))
        store.disconnect(); await network.close()
    }

    /// 앞 글이 거절되면 뒤에 세운 글이 앞질러 나가지 않는다.
    func testRefusedMessageHoldsWhatWasQueuedBehindIt() async throws {
        let server = WriteTestServer(), switches = Switches()
        server.change { $0.dropMessage = true; $0.storeMessage = false; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server, switches)
        store.drafts.setText("첫 글", for: key)
        _ = await store.sendMessage(text: "첫 글")
        store.drafts.setText("둘째 글", for: key)
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        switches.refuse = true
        server.change { $0.dropMessage = false; $0.storeMessage = true; $0.messageLookupStatus = nil }
        await store.refresh()
        await store.confirmReceipts()
        try await waitWhile { store.outboxPausedReason == nil }
        switches.refuse = false
        await store.confirmReceipts()
        XCTAssertEqual(store.queuedMessages.map(\.text), ["둘째 글"])
        XCTAssertFalse(bodies(server).contains("둘째 글"))
        XCTAssertEqual(store.drafts.text(for: key), "첫 글", "거절된 글은 입력칸으로 돌아온다")
        store.disconnect(); await network.close()
    }

    /// '보내지 못한 글'을 다시 보냈는데 답을 못 받았다. 그 결과가 정해지기 전에는 뒤에 맡긴 글이 나가지 않는다.
    private func retriedWithoutAnswer(_ server: WriteTestServer, _ switches: Switches) async throws -> (AppStore, IsolatedTestNetwork, String) {
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server, switches)
        store.drafts.setText("앞 글", for: key)
        _ = await store.sendMessage(text: "앞 글")
        store.drafts.setText("새로 쓰는 글", for: key)
        await store.recoverWrites()
        let failed = try XCTUnwrap(store.submissions?.failureNotices(namespace: store.writeNamespace, key: key, drafts: store.drafts).first)
        XCTAssertEqual(failed.failureDisposition, .retained)
        XCTAssertFalse(store.waitsForReceipt(targetMemberID: nil), "접수되지 않은 것으로 정해진 글은 기다리지 않는다")
        server.change { $0.messageLookupStatus = 503 }
        let retried = await store.retryFailedMessage(id: failed.id)
        XCTAssertFalse(retried)
        let attempt = try XCTUnwrap(store.submissions?.messageAttempt(id: failed.id))
        XCTAssertEqual(attempt.status, .checking)
        XCTAssertEqual(attempt.failureDisposition, .retained)
        return (store, network, failed.id)
    }

    func testNothingOvertakesAFailedMessageThatWasSentAgainWithoutAnAnswer() async throws {
        let server = WriteTestServer()
        let (store, network, id) = try await retriedWithoutAnswer(server, Switches())
        XCTAssertEqual(store.errorMessage, AppStore.checkingReceiptText, "원래 오류 대신 확인 중이라고 말한다")
        XCTAssertTrue(store.waitsForReceipt(targetMemberID: nil))
        XCTAssertNil(store.queueBlockReason(targetMemberID: nil))
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        await store.confirmReceipts()
        await store.flushOutbox()
        XCTAssertEqual(store.queuedMessages.map(\.text), ["새로 쓰는 글"])
        XCTAssertFalse(bodies(server).contains("새로 쓰는 글"), "앞 글의 결과를 모르는 채 나가지 않는다")

        store.drafts.setText("앞 글", for: key)
        XCTAssertNotNil(store.queueBlockReason(targetMemberID: nil), "같은 글은 세우지 않는다")
        store.drafts.setText("", for: key)
        server.change {
            $0.dropMessage = false; $0.storeMessage = true; $0.messageLookupStatus = nil
            $0.messages[id] = Message(id: id, projectId: "p", mine: true, body: "앞 글")
        }
        await store.refresh()
        await store.confirmReceipts()
        try await waitWhile { !store.queuedMessages.isEmpty || store.outboxFlushing }
        XCTAssertEqual(bodies(server).last, "새로 쓰는 글")
        XCTAssertEqual(server.read { $0.sentIDs.filter { $0 == id }.count }, 2, "앞 글은 더 나가지 않는다")
        XCTAssertNil(store.errorMessage)
        store.disconnect(); await network.close()
    }

    /// 다시 보낸 글이 끝내 없다고 밝혀지면 뒤의 글은 멈춘다.
    func testMessagesBehindAFailedRetryArePaused() async throws {
        let server = WriteTestServer()
        let (store, network, id) = try await retriedWithoutAnswer(server, Switches())
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        server.change { $0.dropMessage = false; $0.storeMessage = true; $0.messageLookupStatus = nil }
        await store.refresh()
        await store.confirmReceipts()
        try await waitWhile { store.outboxPausedReason == nil }
        await store.flushOutbox()
        XCTAssertEqual(store.submissions?.messageAttempt(id: id)?.status, .notAccepted)
        XCTAssertEqual(store.queuedMessages.map(\.text), ["새로 쓰는 글"])
        XCTAssertFalse(bodies(server).contains("새로 쓰는 글"))
        store.disconnect(); await network.close()
    }

    /// 연결돼 있는데 앞 글의 확인만 기다리는 때에는 '연결된 뒤에'라고 하지 않는다.
    func testAttachmentWaitsForThePreviousMessageNotForTheConnection() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.messageLookupStatus = 503 }
        let (store, network) = try await connected(server)
        store.drafts.setText("첫 글", for: key)
        _ = await store.sendMessage(text: "첫 글")
        store.drafts.setText("그림과 함께", for: key)
        store.drafts.addFile(Attachment(id: "a", name: "그림.png", mime: "image/png", size: 1), for: key)
        XCTAssertFalse(store.waitsForConnection)
        XCTAssertEqual(store.queueBlockReason(targetMemberID: nil), String(localized: "첨부가 있는 글은 앞 글을 확인한 뒤에 보내 주세요."))
        store.isRevalidating = true; store.isCheckingConnection = true
        XCTAssertTrue(store.waitsForConnection)
        XCTAssertEqual(store.queueBlockReason(targetMemberID: nil), String(localized: "첨부가 있는 글은 연결된 뒤에 보내 주세요."))
        store.disconnect(); await network.close()
    }

    // MARK: 서버에 없다고 밝혀진 글

    /// 저절로 다시 보내는 동안에도 다음 글을 맡길 수 있고, 글은 '확인 중'인 채로 있다. 또 답을 못 받으면 원래 오류를 남기지 않는다.
    func testNextMessageCanBeQueuedWhileTheResendIsOnItsWay() async throws {
        let server = WriteTestServer(), switches = Switches(), gate = Gate()
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server, switches)
        store.drafts.setText("닿지 않은 글", for: key)
        _ = await store.sendMessage(text: "닿지 않은 글")
        let id = try XCTUnwrap(server.read { $0.sentIDs.first })
        server.change { $0.dropMessage = false; $0.storeMessage = true }
        switches.hold = { await gate.wait() }
        let recovery = Task { await store.confirmReceipts() }
        try await waitWhile { server.read { $0.sentIDs.count } < 2 }
        XCTAssertTrue(store.isSending(projectID: "p", targetMemberID: nil))
        XCTAssertEqual(store.sendingEcho(to: nil)?.id, id)
        XCTAssertEqual(store.sendingEcho(to: nil)?.delivery, "checking", "말풍선이 '보내는 중'으로 바뀌었다 돌아오지 않는다")
        store.drafts.setText("다음 글", for: key)
        XCTAssertTrue(store.waitsForReceipt(targetMemberID: nil))
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        await store.flushOutbox()
        XCTAssertEqual(server.read { $0.sentIDs }, [id, id], "앞 글이 가는 동안에는 나가지 않는다")
        switches.hold = nil
        await gate.release(); await recovery.value
        try await waitWhile { !store.queuedMessages.isEmpty || store.outboxFlushing }
        XCTAssertEqual(bodies(server), ["닿지 않은 글", "닿지 않은 글", "다음 글"])
        store.disconnect(); await network.close()
    }

    /// 처음 보내는 동안은 예전처럼 끝나기를 기다린다.
    func testFirstSendStillHoldsTheComposer() async throws {
        let server = WriteTestServer(), switches = Switches(), gate = Gate()
        let (store, network) = try await connected(server, switches)
        switches.hold = { await gate.wait() }
        store.drafts.setText("첫 글", for: key)
        let sending = Task { await store.sendMessage(text: "첫 글") }
        try await waitWhile { server.read { $0.sentIDs.isEmpty } }
        XCTAssertFalse(store.waitsForReceipt(targetMemberID: nil))
        switches.hold = nil
        await gate.release()
        let sent = await sending.value
        XCTAssertTrue(sent)
        store.disconnect(); await network.close()
    }

    func testUnansweredResendLeavesNoRawErrorBehind() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server)
        store.drafts.setText("닿지 않은 글", for: key)
        _ = await store.sendMessage(text: "닿지 않은 글")
        let id = try XCTUnwrap(server.read { $0.sentIDs.first })
        await store.recoverWrites()
        XCTAssertEqual(server.read { $0.sentIDs.count }, 2)
        XCTAssertEqual(store.submissions?.messageAttempt(id: id)?.status, .checking)
        XCTAssertEqual(store.errorMessage, AppStore.checkingReceiptText)
        // 두 번째 요청은 사실 닿아 있었다.
        server.change { $0.dropMessage = false; $0.messages[id] = Message(id: id, projectId: "p", mine: true, body: "닿지 않은 글") }
        await store.recoverWrites()
        XCTAssertEqual(store.submissions?.messageAttempt(id: id)?.status, .accepted)
        XCTAssertNil(store.errorMessage, "글이 들어갔으면 오류 줄도 사라진다")
        store.disconnect(); await network.close()
    }

    func testAbsentMessageGoesOutOnceMoreWithTheSameID() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server)
        store.drafts.setText("닿지 않은 글", for: key)
        _ = await store.sendMessage(text: "닿지 않은 글")
        let id = try XCTUnwrap(server.read { $0.sentIDs.first })
        server.change { $0.dropMessage = false; $0.storeMessage = true }
        await store.recoverWrites()
        XCTAssertEqual(server.read { $0.sentIDs }, [id, id], "같은 ID 로 다시 보내 서버가 한 번만 받게 한다")
        XCTAssertEqual(store.submissions?.messageAttempt(id: id)?.status, .accepted)
        XCTAssertEqual(store.drafts.text(for: key), "")
        XCTAssertNil(store.sendingEcho(to: nil))
        await store.recoverWrites()
        XCTAssertEqual(server.read { $0.sentIDs.count }, 2)
        store.disconnect(); await network.close()
    }

    /// 두 번째도 닿지 않았으면 더 보내지 않고 글을 입력칸으로 돌려준다.
    func testSecondAbsenceGivesTheTextBack() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server)
        store.drafts.setText("닿지 않은 글", for: key)
        _ = await store.sendMessage(text: "닿지 않은 글")
        for _ in 0..<4 { await store.refresh(); await store.recoverWrites() }
        XCTAssertEqual(server.read { $0.sentIDs.count }, 2)
        XCTAssertEqual(store.drafts.text(for: key), "닿지 않은 글")
        store.disconnect(); await network.close()
    }

    /// 그사이 새로 쓰던 글이 있으면 저절로 보내지 않고, 앞 글은 '보내지 못한 글'로 남긴다.
    func testAbsentMessageIsNotResentOverANewDraft() async throws {
        let server = WriteTestServer()
        server.change { $0.dropMessage = true; $0.storeMessage = false }
        let (store, network) = try await connected(server)
        store.drafts.setText("앞 글", for: key)
        _ = await store.sendMessage(text: "앞 글")
        store.drafts.setText("새로 쓰는 글", for: key)
        server.change { $0.dropMessage = false; $0.storeMessage = true }
        await store.recoverWrites()
        XCTAssertEqual(server.read { $0.sentIDs.count }, 1)
        XCTAssertEqual(store.drafts.text(for: key), "새로 쓰는 글")
        XCTAssertEqual(store.submissions?.failureNotices(namespace: store.writeNamespace, key: key, drafts: store.drafts).map(\.draft.text), ["앞 글"])
        store.disconnect(); await network.close()
    }

    func testOnlyRecentUnrepeatedMessagesAreResent() throws {
        let submissions = try SubmissionStore(persist: false), drafts = DraftStore(persist: false)
        drafts.selectNamespace("fixture"); drafts.setText("글", for: key)
        let prepared = try submissions.prepareMessage(projectID: "p", targetMemberID: nil, draft: drafts.snapshot(for: key))
        let now = Date()
        _ = try submissions.beginMessage(id: prepared.id, now: now)
        var attempt = try XCTUnwrap(submissions.messageAttempt(id: prepared.id))
        XCTAssertFalse(attempt.resendsWhenAbsent(now: now), "결과를 모르는 동안에는 보내지 않는다")
        attempt.status = .notAccepted
        XCTAssertTrue(attempt.resendsWhenAbsent(now: now.addingTimeInterval(60)))
        XCTAssertFalse(attempt.resendsWhenAbsent(now: now.addingTimeInterval(MessageSubmission.resendWindow + 1)), "오래된 글은 상황이 바뀌었을 수 있다")
        XCTAssertFalse(attempt.resendsWhenAbsent(now: now.addingTimeInterval(-3_600)), "시계가 뒤로 갔으면 나이를 믿지 않는다")
        attempt.resentAt = now
        XCTAssertFalse(attempt.resendsWhenAbsent(now: now), "한 번뿐이다")
        attempt.resentAt = nil; attempt.sentAt = nil
        XCTAssertFalse(attempt.resendsWhenAbsent(now: now), "언제 보냈는지 모르는 옛 기록")
    }

    // MARK: 답이 오지 않는 연결

    func testMessageCanBeLeftWhileTheConnectionIsStillBeingChecked() async throws {
        let (store, network) = try await connected(WriteTestServer())
        XCTAssertFalse(store.waitsForConnection)
        // 답이 아예 오지 않는 망: 아직 끊김으로 정해지지 않았고 확인하는 중이다.
        store.isRevalidating = true; store.isCheckingConnection = true
        XCTAssertFalse(store.canWrite)
        XCTAssertTrue(store.waitsForConnection, "끊김으로 정해질 때까지 1분쯤 입력칸이 막히지 않는다")
        store.drafts.setText("맡길 글", for: key)
        XCTAssertTrue(store.queueMessage(targetMemberID: nil))
        XCTAssertEqual(store.queuedMessages.map(\.text), ["맡길 글"])
        store.disconnect(); await network.close()
    }

    // MARK: 앱을 닫은 뒤

    func testLeftMessagesAreRemindedHalfAnHourLaterAndNoLongerOnceSent() throws {
        let offline = OfflineStateStore(persist: false)
        var plans: [OutboxReminder.Plan?] = []
        offline.remind = { plans.append($0) }
        let item = try offline.enqueue(namespace: "n", projectID: "p", targetMemberID: nil, targetName: nil, text: "맡긴 글")
        XCTAssertEqual(plans.last??.count, 1)
        let now = Date()
        offline.refreshReminder(now: now)
        XCTAssertEqual(plans.last??.at, now.addingTimeInterval(30 * 60))
        offline.refreshReminder(now: now.addingTimeInterval(3 * 86_400))
        XCTAssertEqual(plans.count, 3)
        XCTAssertNil(plans[2], "하루가 넘은 글은 열어도 저절로 나가지 않으므로 되풀이해 알리지 않는다")
        try offline.remove(id: item.id)
        XCTAssertEqual(plans.count, 4)
        XCTAssertNil(plans[3], "보냈거나 지웠으면 알림도 지운다")
    }

    /// 앱을 열어도 저절로 나가지 않을 글이 있으면 '이어서 보냅니다'라고 하지 않고, 여기서 보낼 수 없는 글은 세지 않는다.
    func testReminderOnlyPromisesWhatOpeningTheAppWillSend() async throws {
        let server = WriteTestServer()
        server.change { $0.bootstrap.projects.append(ProjectSummary(id: "q")) }
        let (store, network) = try await connected(server)
        var plans: [OutboxReminder.Plan?] = []
        store.offline.remind = { plans.append($0) }
        let here = store.writeNamespace, now = Date()
        func add(_ project: String, _ namespace: String, _ text: String, age: TimeInterval = 0) throws -> QueuedMessage {
            try store.offline.enqueue(namespace: namespace, projectID: project, targetMemberID: nil, targetName: nil, text: text, now: now.addingTimeInterval(-age))
        }
        _ = try add("gone", here, "지운 프로젝트의 글")
        _ = try add("p", "http://192.0.2.9:7878", "다른 서버의 글")
        XCTAssertNil(try XCTUnwrap(plans.last), "보낼 곳이 없는 글과 다른 서버의 글만 있으면 알리지 않는다")
        _ = try add("p", here, "보낼 글")
        XCTAssertEqual(store.outboxReminderCount(now: now), OutboxReminder.Count(ready: 1))
        XCTAssertEqual(plans.last??.needsCheck, false)

        try store.offline.pause(namespace: here, serverID: store.currentServerID, reason: "멈춤")
        XCTAssertEqual(plans.last??.needsCheck, true, "멈추면 그 자리에서 문구가 바뀐다")
        XCTAssertEqual(plans.last??.count, 1)
        try store.offline.resume(namespace: here, serverID: store.currentServerID)
        XCTAssertEqual(plans.last??.needsCheck, false)

        let other = try add("q", here, "다른 프로젝트의 글")
        XCTAssertEqual(store.outboxReminderCount(now: now), OutboxReminder.Count(ready: 1, held: 1))
        try store.offline.remove(id: other.id)
        _ = try add("p", here, "하루가 넘은 글", age: 2 * 86_400)
        _ = try add("p", here, "그 뒤의 글")
        XCTAssertEqual(store.outboxReminderCount(now: now), OutboxReminder.Count(ready: 1, held: 1), "하루가 넘은 글 뒤에 선 글은 저절로 나가지 않는다")

        // 어느 서버인지 모르는 동안에는 잡아 둔 알림을 건드리지 않는다.
        store.disconnect()
        let settled = plans.count
        XCTAssertNil(store.outboxReminderCount())
        XCTAssertEqual(store.offline.outbox.items.map(\.text), ["다른 서버의 글"])
        store.offline.refreshReminder()
        XCTAssertEqual(plans.count, settled)
        await network.close()
    }
}
