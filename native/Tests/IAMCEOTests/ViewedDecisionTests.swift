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
        XCTAssertEqual(ViewedDecision.open(on: files[1], decisions: decisions, files: files).map(\.id), ["d1", "d2"])
        XCTAssertEqual(ViewedDecision.open(on: files[0], decisions: decisions, files: files).map(\.id), ["d1", "d2"])
        XCTAssertEqual(ViewedDecision.open(on: files[2], decisions: decisions, files: files).map(\.id), ["d3"])
        XCTAssertTrue(ViewedDecision.open(on: nil, decisions: decisions, files: files).isEmpty)
    }

    func testPickTurnsOffWhenTheDecisionChangesOrCloses() {
        let first = decision("d1", file: "f1")
        let pick = ViewedDecisionPick(first)
        XCTAssertEqual(pick.current(in: [first])?.id, "d1")
        XCTAssertNil(pick.current(in: [decision("d1", file: "f1", updated: "2")]))
        XCTAssertNil(pick.current(in: []))
    }

    #if os(iOS)
    func testDockWritesToTheSecretaryExceptOnALeadersPage() throws {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        let worker = try XCTUnwrap(store.members.first { $0.kind == "worker" })
        XCTAssertNil(SecretaryComposerDock.target(route: nil, store: store))
        XCTAssertNil(SecretaryComposerDock.target(route: .file("f1"), store: store))
        XCTAssertEqual(SecretaryComposerDock.target(route: .member(worker.id), store: store), worker.id)
    }

    func testDockTakesFocusOnlyForItsOwnRecipient() throws {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        let worker = try XCTUnwrap(store.members.first { $0.kind == "worker" })
        let router = Router()
        router.destination = .files; router.chatTarget = nil
        XCTAssertTrue(SecretaryComposerDock.takesFocus(router: router, store: store))
        router.chatTarget = worker.id
        XCTAssertFalse(SecretaryComposerDock.takesFocus(router: router, store: store))
        router.phonePaths[.files] = [.member(worker.id)]
        XCTAssertTrue(SecretaryComposerDock.takesFocus(router: router, store: store))
        router.destination = .chat; router.chatTarget = nil
        XCTAssertFalse(SecretaryComposerDock.takesFocus(router: router, store: store))
    }
    #endif
}
