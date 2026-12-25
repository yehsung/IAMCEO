import XCTest
@testable import IAMCEO

/// 0.4.0: 자료를 보며 쓰는 입력칸. 어느 결재가 걸렸는지, 켠 결재가 바뀌면 꺼지는지, 화면마다 누구에게 보내는지.
@MainActor
final class ViewedDecisionTests: XCTestCase {
    private func file(_ id: String, replaces: String? = nil, replacedBy: String? = nil) -> FileDoc {
        var value = FileDoc(id: id, kind: "doc", projectId: "p", title: id)
        value.replaces = replaces; value.replacedBy = replacedBy
        return value
    }
    private func decision(_ id: String, file: String?, status: String = "open", kind: String? = nil, updated: String = "1") -> Decision {
        Decision(id: id, projectId: "p", kind: kind, title: id, fileId: file, status: status, createdAt: id, updatedAt: updated)
    }

    func testFindsOpenDecisionsOnTheFileAndItsVersions() {
        let files = [file("f1", replacedBy: "f2"), file("f2", replaces: "f1"), file("other")]
        let decisions = [decision("d2", file: "f2"), decision("d1", file: "f1"), decision("d3", file: "other"), decision("d4", file: nil),
                         decision("d5", file: "f2", status: "answered"), decision("d6", file: "f2", kind: "tool_permission"), decision("d7", file: "f2", kind: "usage_limit")]
        let lookup = { (id: String) in files.first { $0.id == id } }
        XCTAssertEqual(ViewedDecision.open(on: files[1], decisions: decisions, lookup: lookup).map(\.id), ["d1", "d2"])
        XCTAssertEqual(ViewedDecision.open(on: files[0], decisions: decisions, lookup: lookup).map(\.id), ["d1", "d2"])
        XCTAssertEqual(ViewedDecision.open(on: files[2], decisions: decisions, lookup: lookup).map(\.id), ["d3"])
        XCTAssertTrue(ViewedDecision.open(on: nil, decisions: decisions, lookup: lookup).isEmpty)
    }

    /// 서버 목록에는 최신 버전만 있다. 가운데 버전을 받지 못했어도 이어진 것을 안다.
    func testFollowsVersionsThroughAGapInTheList() {
        let old = file("f1", replacedBy: "f2"), latest = file("f3", replaces: "f2")
        let known = [old, latest]
        XCTAssertEqual(ViewedDecision.open(on: old, decisions: [decision("d", file: "f3")]) { id in known.first { $0.id == id } }.map(\.id), ["d"])
    }

    func testPickTurnsOffWhenTheDecisionChangesOrCloses() {
        let first = decision("d1", file: "f1")
        let pick = DecisionReplies.Pick(first, fileID: "f1")
        XCTAssertTrue(pick.matches(first))
        XCTAssertFalse(pick.matches(decision("d1", file: "f1", updated: "2")))
        XCTAssertFalse(pick.matches(decision("d2", file: "f1")))
    }

    /// 같은 글을 쓰는 다른 입력칸에서도, 결재 답이 가는 동안에는 보내지 못한다.
    func testComposerWaitsWhileTheAnswerIsOnItsWay() {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        let key = DraftStore.key(project: store.selectedProjectID, target: nil)
        store.drafts.setText("파란 쪽", for: key)
        store.decisionReplies.busy.insert(key)
        XCTAssertNotNil(ComposerBar.sendBlockReason(in: store, targetMemberID: nil))
    }

    func testQueuedMessageKeepsTheViewedFile() throws {
        let item = QueuedMessage(id: UUID().uuidString, namespace: "n", projectID: "p", targetMemberID: nil, targetName: nil, text: "글", createdAt: Date(), contextFileID: "f1")
        XCTAssertEqual(try JSONDecoder().decode(QueuedMessage.self, from: JSONEncoder().encode(item)).contextFileID, "f1")
        XCTAssertEqual(item.moved(to: "m").contextFileID, "f1")
    }

    /// 목록에서 연 화면도 같은 길에 쌓여, 그 화면의 입력칸이 무엇을 보고 있는지 안다.
    func testPhoneListsOpenOnThePath() {
        let router = Router(destination: .files, usesPhoneNavigation: true)
        router.showFile("f1"); router.showFile("f1")
        XCTAssertEqual(router.phonePaths[.files], [.file("f1")])
        XCTAssertEqual(FileLinks.viewedFileID(router: router), "f1")
        let mac = Router(destination: .files, usesPhoneNavigation: false)
        mac.showFile("f1")
        XCTAssertEqual(mac.fileID, "f1")
    }

    #if os(iOS)
    /// 샘플의 팀원 명부가 온 뒤의 상태.
    private func openedSample() async throws -> AppStore {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        try await waitWhile { !(store.connectionStatus == .connected && store.members.contains { $0.kind == "worker" }) }
        return store
    }

    func testDockWritesToTheSecretaryExceptOnALeadersPage() async throws {
        let store = try await openedSample()
        let worker = try XCTUnwrap(store.members.first { $0.kind == "worker" })
        XCTAssertNil(SecretaryComposerDock.target(route: nil, store: store))
        XCTAssertNil(SecretaryComposerDock.target(route: .file("f1"), store: store))
        XCTAssertEqual(SecretaryComposerDock.target(route: .member(worker.id), store: store), worker.id)
    }

    /// 쓰는 사이 그 팀장이 명부에서 빠졌다: 받는 이가 말없이 비서로 바뀌지 않고, 쓰던 글을 비서에게 넘길 수 있다.
    func testDraftOfARemovedLeaderStaysAndCanGoToTheSecretary() async throws {
        let store = try await openedSample()
        let worker = try XCTUnwrap(store.members.first { $0.kind == "worker" }), front = try XCTUnwrap(store.members.first { $0.kind != "worker" })
        let router = Router(destination: .team, usesPhoneNavigation: true), route = PhoneRoute.member(worker.id)
        router.phonePaths[.team] = [route]
        let mine = DraftStore.key(project: store.selectedProjectID, target: worker.id), secretary = DraftStore.key(project: store.selectedProjectID, target: nil)
        store.drafts.setText("글자를 키워 주세요", for: mine); store.drafts.setText("먼저 쓰던 글", for: secretary)
        store.state?.members.removeAll { $0.id == worker.id }
        XCTAssertEqual(SecretaryComposerDock.target(route: route, store: store), worker.id)
        XCTAssertNil(SecretaryComposerDock.target(route: .member(front.id), store: store))
        XCTAssertNotNil(ComposerBar.sendBlockReason(in: store, targetMemberID: worker.id))
        SecretaryComposerDock.handToSecretary(from: worker.id, router: router, store: store)
        XCTAssertEqual(store.drafts.text(for: secretary), "먼저 쓰던 글\n\n글자를 키워 주세요"); XCTAssertEqual(store.drafts.text(for: mine), "")
        XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.chatTarget)
    }

    /// 카드의 메모를 쓰기 시작하면 펼친 비서 입력칸을 접는다. 메모를 마친 뒤 자판을 가져가지 않는다.
    func testOpenDockFoldsWhenACardFieldTakesTheKeyboard() {
        XCTAssertTrue(SecretaryComposerDock.foldsAway(shown: true, folds: true, inlineFieldFocused: true))
        XCTAssertFalse(SecretaryComposerDock.foldsAway(shown: true, folds: true, inlineFieldFocused: false))
        XCTAssertFalse(SecretaryComposerDock.foldsAway(shown: true, folds: false, inlineFieldFocused: true))
        XCTAssertTrue(SecretaryComposerDock.foldsAway(shown: false, folds: false, inlineFieldFocused: false))
    }

    func testDockWritesOnlyToItsOwnRecipient() async throws {
        let store = try await openedSample()
        let worker = try XCTUnwrap(store.members.first { $0.kind == "worker" })
        let router = Router()
        router.destination = .files
        XCTAssertTrue(SecretaryComposerDock.writes(to: nil, router: router, store: store))
        XCTAssertFalse(SecretaryComposerDock.writes(to: worker.id, router: router, store: store))
        router.phonePaths[.files] = [.member(worker.id)]
        XCTAssertTrue(SecretaryComposerDock.writes(to: worker.id, router: router, store: store))
        XCTAssertFalse(SecretaryComposerDock.writes(to: nil, router: router, store: store))
        router.destination = .chat
        XCTAssertFalse(SecretaryComposerDock.writes(to: nil, router: router, store: store))
    }
    #endif
}
