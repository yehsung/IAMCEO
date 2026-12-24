import XCTest
@testable import IAMCEO

/// 0.4.0: 결재함에서 붙인 첨부는 대화 안 카드와 답 시트로 답해도 함께 가고, 바뀐 카드로 갈 때 메모와 함께 옮겨진다.
@MainActor final class DecisionAnswerFilesTests: XCTestCase {
    private func file(_ id: String) -> Attachment { Attachment(id: id, name: "가.png", mime: "image/png", size: 3, url: "/u/\(id)", isImage: true) }
    private func store(revisions: Bool = true) -> AppStore {
        let store = AppStore(persistCredentials: false); store.serverTakesRevisions = revisions; return store
    }

    func testSavedFilesGoWithTheAnswerWhereverItIsGiven() {
        let drafts = DraftStore(persist: false), decision = Decision(id: "d"), key = DecisionAnswerDraft.key("d")
        drafts.addFile(file("a_1"), for: key); drafts.addFile(file("a_2"), for: key)
        let files = DecisionAnswerFiles(decision, store: store(), drafts: drafts)
        XCTAssertEqual(files.ids, ["a_1", "a_2"]); XCTAssertFalse(files.uploading)
        XCTAssertEqual(files.hint(memo: false, needsNote: false, picked: true), "첨부 2개도 함께 보냅니다")
        XCTAssertEqual(files.hint(memo: true, needsNote: false, picked: true), "메모와 첨부 2개도 함께 보냅니다")
        XCTAssertEqual(files.hint(memo: false, needsNote: true, picked: true), "첨부 2개도 함께 보냅니다", "메모가 필요한 선택지는 첨부로도 채워진다")
        // 옛 서버와 도구 승인 카드는 첨부를 받지 않는다.
        XCTAssertEqual(DecisionAnswerFiles(decision, store: store(revisions: false), drafts: drafts).ids, [])
        var permission = decision; permission.kind = "tool_permission"
        XCTAssertEqual(DecisionAnswerFiles(permission, store: store(), drafts: drafts).ids, [])
    }

    func testHintsWithoutFilesStayAsTheyWere() {
        let files = DecisionAnswerFiles(Decision(id: "d"), store: store(revisions: false), drafts: DraftStore(persist: false))
        XCTAssertNil(files.hint(memo: false, needsNote: false, picked: true))
        XCTAssertEqual(files.hint(memo: true, needsNote: false, picked: true), "메모도 함께 보냅니다")
        XCTAssertNil(files.hint(memo: true, needsNote: false, picked: false), "메모만 보낼 때는 따로 말하지 않는다")
        XCTAssertEqual(files.hint(memo: false, needsNote: true, picked: true), "이 선택지는 메모를 적어야 보낼 수 있습니다")
    }

    func testOnlyTheSentFilesAreCleared() {
        let drafts = DraftStore(persist: false), key = DecisionAnswerDraft.key("d")
        drafts.addFile(file("a_1"), for: key)
        let sent = DecisionAnswerFiles(Decision(id: "d"), store: store(), drafts: drafts)
        drafts.addFile(file("a_2"), for: key)
        sent.clearSent("d", drafts: drafts)
        XCTAssertEqual(drafts.files(for: key).map(\.id), ["a_1", "a_2"], "보내는 사이 붙인 것이 있으면 그대로 둔다")
        DecisionAnswerFiles(Decision(id: "d"), store: store(), drafts: drafts).clearSent("d", drafts: drafts)
        XCTAssertEqual(drafts.files(for: key), [])
    }

    func testMemoAndFilesMoveToTheReplacementCard() {
        let drafts = DraftStore(persist: false), uploads = store().composerUploads
        let old = DecisionAnswerDraft.key("old"), new = DecisionAnswerDraft.key("new")
        drafts.setMemo("이 색으로 해 주세요", for: "old"); drafts.setMemo("먼저 쓴 말", for: "new"); drafts.addFile(file("a_1"), for: old)
        drafts.carryAnswer(from: "old", to: "new", uploads: uploads)
        XCTAssertEqual(drafts.memo(for: "new"), "먼저 쓴 말\n\n이 색으로 해 주세요")
        XCTAssertEqual(drafts.memo(for: "old") ?? "", "")
        XCTAssertEqual(drafts.files(for: new).map(\.id), ["a_1"]); XCTAssertEqual(drafts.files(for: old), [])
        // 두 번 눌러도 같은 글이 겹치지 않는다.
        drafts.setMemo("이 색으로 해 주세요", for: "old")
        drafts.carryAnswer(from: "old", to: "new", uploads: uploads)
        XCTAssertEqual(drafts.memo(for: "new"), "먼저 쓴 말\n\n이 색으로 해 주세요")
    }
}
