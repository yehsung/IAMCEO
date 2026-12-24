import SwiftUI

/// 0.4.0: 보고 있는 자료로 답을 기다리는 결재. 자료를 보며 쓴 글은 그냥 두면 대화이고, 대표가 '결재 답으로 보내기'를 켜고 보낸 글만
/// 결재함에서 메모로 답한 것과 같이 처리한다. 글만 보고 답으로 짐작하지 않는다(잘못 닫히면 물은 직원이 틀린 답으로 일한다).
enum ViewedDecision {
    /// 이 자료(이전·새 버전 포함)로 답을 기다리는 결재, 오래된 것부터. 메모로 답할 수 없는 카드(도구 승인·사용 한도, 항목마다 고르는 카드)는 뺀다.
    /// 글자를 칠 때마다 부르므로 자료 목록을 훑지 않는다: 열린 결재를 먼저 추리고, 버전은 아는 것만 따라간다.
    static func open(on file: FileDoc?, decisions: [Decision], lookup: (String) -> FileDoc?) -> [Decision] {
        guard let file else { return [] }
        let waiting = decisions.filter { $0.status == "open" && $0.kind == nil && $0.fileId != nil && !$0.hasItems }
        guard !waiting.isEmpty else { return [] }
        let versions = chain(of: file, lookup: lookup)
        return waiting.filter { decision in
            guard let id = decision.fileId else { return false }
            // 목록에는 최신 버전만 있어, 옛 버전에서 따라가다 끊기면 결재의 자료에서 거꾸로도 따라간다.
            return versions.contains(id) || lookup(id).map { !chain(of: $0, lookup: lookup).isDisjoint(with: versions) } == true
        }.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    /// 0.4.1: 결재함에서 펼쳐 둔 결재에 글로 답할 수 있으면 그 결재. 되돌릴 수 없는 결재는 결재함에서 확인하고 답해야 하므로 뺀다.
    static func open(expanded id: String?, decisions: [Decision]) -> Decision? {
        guard let id, let decision = decisions.first(where: { $0.id.utf8.elementsEqual(id.utf8) }) else { return nil }
        guard decision.status == "open", decision.kind == nil, !decision.hasItems, !DecisionRisk.irreversible(decision) else { return nil }
        return decision
    }

    /// 이 자료와 이어진 버전의 id. 받아 두지 않은 버전도 그 id 까지는 안다.
    private static func chain(of file: FileDoc, lookup: (String) -> FileDoc?) -> Set<String> {
        var ids: Set<String> = [file.id]
        for step in [\FileDoc.replacedBy, \FileDoc.replaces] {
            var at: FileDoc? = file
            while let next = at?[keyPath: step], ids.insert(next).inserted { at = lookup(next) }
        }
        return ids
    }
}

/// 쓰는 글(초안)마다의 결재 답 상태. 같은 초안을 여러 화면의 입력칸이 함께 쓰므로 화면이 아니라 여기에 둔다: 보내는 동안 다른 화면에서
/// 같은 글을 또 보내지 못하고, 화면을 떠나도 실패한 까닭이 남는다.
@MainActor @Observable final class DecisionReplies {
    /// 켠 결재와 그때의 판. 그 사이 카드가 바뀌거나 닫히면 답으로 보내지 않는다(대표가 읽지 않은 내용에 답하지 않게).
    struct Pick: Equatable {
        /// fileID 가 nil 이면 결재함에서 펼쳐 둔 결재다.
        let id: String, version: String, fileID: String?
        init(_ decision: Decision, fileID: String?) { id = decision.id; version = decision.updatedAt; self.fileID = fileID }
        func matches(_ decision: Decision) -> Bool { decision.id == id && decision.updatedAt == version }
    }
    var picks: [String: Pick] = [:]
    var busy: Set<String> = []
    var errors: [String: String] = [:]
    /// 방금 답한 초안('결재에 답했습니다'를 잠깐 보인다).
    var answered: Set<String> = []
    static var busyReason: String { String(localized: "결재 답을 보내는 중입니다. 끝난 뒤 다시 보내 주세요.") }
}

extension AppStore {
    /// 이 사람에게 쓰던 글을 결재의 답으로 보낸다(결재함의 '메모만 보내기'와 같은 길). 대화에는 남기지 않는다.
    func sendDecisionReply(_ decision: Decision, targetMemberID: String?) async -> Bool {
        let key = DraftStore.key(project: selectedProjectID, target: targetMemberID), replies = decisionReplies
        if let reason = ComposerBar.sendBlockReason(in: self, targetMemberID: targetMemberID) {
            explainMessageSendBlock(reason, targetMemberID: targetMemberID)
            return false
        }
        let snapshot = drafts.snapshot(for: key), epoch = generation
        if !snapshot.attachments.isEmpty && !serverTakesRevisions {
            replies.errors[key] = String(localized: "이 서버에서는 결재 답에 첨부를 보낼 수 없습니다. 첨부를 빼고 보내 주세요.")
            return false
        }
        let text = OwnerText.clean(snapshot.text.trimmingCharacters(in: .whitespacesAndNewlines))
        let request = AnswerRequest(choice: nil, note: text.isEmpty ? nil : text, batch: false, expectedVersion: decision.updatedAt,
                                    fileIds: snapshot.attachments.isEmpty ? nil : snapshot.attachments.map(\.id))
        replies.errors[key] = nil; replies.answered.remove(key); replies.busy.insert(key)
        let outcome: (value: Decision?, error: Error?) = await perform("decision:\(decision.id)", refreshAfter: false) { api in
            try await api.send("/api/decisions/\(APIClient.segment(decision.id))/answer", body: request, contractVersion: strictWriteContract ? 2 : nil)
        }
        if outcome.value == nil, outcome.error != nil, !Self.definiteRefusal(outcome.error) { await refresh() }
        defer { replies.busy.remove(key) }
        // 응답이 끊겼어도 서버가 이 글을 답으로 받았으면 답한 것이다. 같은 글을 다시 보내게 하지 않는다.
        let now = self.decision(id: decision.id)
        let landed = outcome.value != nil || now.map { ["answered", "delivered"].contains($0.status) && $0.answeredBy == nil && $0.choice == nil && ($0.note ?? "") == text } == true
        guard landed else {
            guard epoch == generation else { return false }
            replies.errors[key] = now.map { $0.status != "open" } == true
                ? String(localized: "이미 처리된 결재라 답으로 보내지 못했습니다. 쓴 글은 남겼습니다.")
                : outcome.error.map { friendlyError($0.localizedDescription) } ?? String(localized: "답변 결과를 확인하지 못했습니다. 쓴 글은 남겼습니다.")
            return false
        }
        drafts.consumeSent(snapshot)
        replies.picks[key] = nil; replies.answered.insert(key)
        Task {
            if epoch == generation { await refresh() }
            try? await Task.sleep(for: .seconds(5))
            replies.answered.remove(key)
        }
        return true
    }
}

/// 입력칸 위의 '결재 답으로 보내기'. 기본은 꺼짐이고, 한 번 보내면 다시 꺼진다.
struct ViewedDecisionToggle: View {
    let decisions: [Decision]
    let picked: Decision?
    let locked: Bool
    let onPick: (Decision?) -> Void

    var body: some View {
        Group {
            if decisions.count > 1, picked == nil {
                Menu {
                    ForEach(decisions) { decision in Button(plainOneLine(decision.title)) { onPick(decision) } }
                } label: { label }
                    .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain)
                    .accessibilityHint("어느 결재의 답인지 고릅니다")
            } else {
                Button { onPick(picked == nil ? decisions.first : nil) } label: { label }.buttonStyle(.plain)
                    .accessibilityAddTraits(picked == nil ? [] : .isSelected)
            }
        }
        .disabled(locked)
        .help(picked == nil ? String(localized: "켜고 보내면 이 글이 결재의 답이 됩니다. 끄면 대화로 보냅니다") : String(localized: "누르면 대화로 보냅니다"))
        .layoutProbe("composer.decision")
    }

    private var label: some View {
        HStack(spacing: 6) {
            Image(systemName: picked == nil ? "circle" : "checkmark.circle.fill").font(.ceSystem(size: 14, weight: .semibold))
                .foregroundStyle(picked == nil ? CE.ink2 : CE.accent)
            if let picked {
                Text("‘\(plainOneLine(picked.title))’의 답으로 보냅니다").foregroundStyle(CE.ink)
            } else {
                Text("결재 답으로 보내기").foregroundStyle(CE.ink2)
            }
        }
        .font(CEFont.meta.weight(.semibold)).lineLimit(1).truncationMode(.middle)
        .padding(.horizontal, 8)
        .frame(minHeight: isMac ? 28 : 44)
        .contentShape(Rectangle())
    }
}
