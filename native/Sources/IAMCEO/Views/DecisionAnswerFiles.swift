import SwiftUI

/// 결재 답에 함께 가는 첨부. 결재함에서 붙인 것을 대화 안 카드나 답 시트로 답할 때도 같이 보낸다.
/// 도구 승인·사용 한도 카드와 옛 서버는 첨부를 받지 않는다.
@MainActor struct DecisionAnswerFiles {
    let takes: Bool
    let ids: [String]
    let uploading: Bool

    init(_ decision: Decision, store: AppStore, drafts: DraftStore) {
        let key = DecisionAnswerDraft.key(decision.id)
        takes = decision.kind == nil && store.serverTakesRevisions
        ids = takes ? drafts.files(for: key).map(\.id) : []
        uploading = takes && !store.composerUploads.pending(for: key, drafts: drafts).isEmpty
    }

    /// 확인 줄에 적는 말. 메모가 꼭 있어야 하는 선택지는 첨부로도 채워진다(서버도 같다).
    func hint(memo: Bool, needsNote: Bool, picked: Bool) -> String? {
        if needsNote, !memo, ids.isEmpty {
            return takes ? String(localized: "이 선택지는 메모나 첨부가 있어야 보낼 수 있습니다") : String(localized: "이 선택지는 메모를 적어야 보낼 수 있습니다")
        }
        let files = ids.count
        if uploading { return String(localized: "첨부를 올리는 중입니다") }
        if picked, memo { return files > 0 ? String(localized: "메모와 첨부 \(files)개도 함께 보냅니다") : String(localized: "메모도 함께 보냅니다") }
        return files > 0 ? String(localized: "첨부 \(files)개도 함께 보냅니다") : nil
    }

    static var uploadingRefusal: String { String(localized: "첨부를 올리는 중입니다. 끝난 뒤 보내 주세요.") }

    /// 보낸 첨부를 비운다. 그 사이 새로 붙인 것이 있으면 그대로 둔다.
    func clearSent(_ decisionID: String, drafts: DraftStore) {
        let key = DecisionAnswerDraft.key(decisionID)
        if !ids.isEmpty, drafts.files(for: key).map(\.id) == ids { drafts.clear(key) }
    }
}

extension DraftStore {
    /// 팀장이 결재를 고쳐 다시 올렸다. 옛 카드에 쓰던 첨부를 새 카드로 옮긴다. 올리는 중이거나 실패한 것도 새 카드에서 끝나게 한다.
    func carryAnswerFiles(from old: String, to new: String, uploads: ComposerAttachmentUploads) {
        let oldKey = DecisionAnswerDraft.key(old), newKey = DecisionAnswerDraft.key(new)
        let files = self.files(for: oldKey)
        for file in files { addFile(file, for: newKey) }
        if uploads.pending(for: oldKey, drafts: self).isEmpty && uploadFailures(for: oldKey).isEmpty {
            if !files.isEmpty { clear(oldKey) }
        } else {
            // 옛 열쇠를 비우면 그 열쇠로 올리던 첨부가 끝나도 버려진다. 다 올린 것만 빼고, 올리는 중·실패한 것은 새 카드 열쇠로 받게 한다.
            for file in files { removeFile(file.id, for: oldKey) }
            forwardUploads(from: oldKey, to: newKey)
        }
    }

    /// 새 카드에 이미 쓴 메모가 있으면 그 아래에 붙인 글.
    static func mergedMemo(_ memo: String, into existing: String) -> String {
        existing.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? memo : existing.contains(memo) ? existing : existing + "\n\n" + memo
    }

    /// 답 시트에서 새 카드로 갈 때: 메모와 첨부를 함께 옮긴다.
    func carryAnswer(from old: String, to new: String, uploads: ComposerAttachmentUploads) {
        let memo = (self.memo(for: old) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !memo.isEmpty {
            setMemo(Self.mergedMemo(memo, into: self.memo(for: new) ?? ""), for: new)
            clearMemo(old)
        }
        carryAnswerFiles(from: old, to: new, uploads: uploads)
    }
}
