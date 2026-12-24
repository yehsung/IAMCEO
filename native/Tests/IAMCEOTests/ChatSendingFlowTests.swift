import Foundation
import XCTest
@testable import IAMCEO

/// 보내기와 연결의 한 흐름: 답을 못 받은 글은 '확인 중'으로 남고, 다음 글은 그 뒤에 서고, 서버에 없다고 밝혀지면 같은 ID 로 한 번만 다시 간다.
@MainActor final class ChatSendingFlowTests: XCTestCase {
    private let key = DraftStore.key(project: "p", target: nil)

    private final class Switches: @unchecked Sendable {
        private let lock = NSLock()
        private var _refuse = false
        var refuse: Bool { get { lock.withLock { _refuse } } set { lock.withLock { _refuse = newValue } } }
    }

    private func connected(_ server: WriteTestServer, _ switches: Switches = Switches()) async throws -> (AppStore, IsolatedTestNetwork) {
        let network = try IsolatedTestNetwork { request in
            if switches.refuse, request.url?.path == "/api/projects/p/messages" {
                return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"받는 사람이 없습니다"}"#.utf8))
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

    // MARK: 서버에 없다고 밝혀진 글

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
}
