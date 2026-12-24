import SwiftUI

// 0.4.0 추천안으로 먼저 진행: 결재 카드에 붙는 한 줄과 버튼 하나. 결재함·대화 안 카드·답 시트가 같이 쓴다.
// 답이 없어도 저절로 승인되지 않는다. 카드는 열린 채 남고, 다른 것을 고르면 팀장이 되돌리고 다시 한다.

/// 카드에 보일 말과 버튼. 상태는 서버가 정한 값이고 앱은 옮기기만 한다.
struct ProvisionalNotice: Equatable {
    enum Button: Equatable {
        /// 답할 때까지 기다리게 하기, 다시 먼저 하게 하기.
        case hold, resume
        /// 추천안으로 답하기.
        case keep
        var label: String {
            switch self {
            case .hold: String(localized: "답할 때까지 기다리게 하기")
            case .resume: String(localized: "추천안으로 먼저 하게 하기")
            case .keep: String(localized: "이대로 좋아요")
            }
        }
    }
    let text: String
    let button: Button

    init?(_ provisional: DecisionProvisional?, now: Date = Date()) {
        guard let provisional else { return nil }
        // 목록 결재는 되돌릴 수 있는 항목만 먼저 한다.
        let count = provisional.itemIds?.count
        switch provisional.state {
        case .waiting:
            button = .hold
            let left = parseISODate(provisional.startsAt).map { Int(($0.timeIntervalSince(now) / 60).rounded(.up)) } ?? 0
            if left <= 0 {
                text = String(localized: "곧 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.")
            } else {
                text = Self.unanswered(left) + " " + (count.map { String(localized: "항목 \($0)개를 추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요.") }
                    ?? String(localized: "추천안으로 먼저 시작해요. 나중에 바꿀 수 있어요."))
            }
        case .running:
            button = .keep
            let base = count.map { String(localized: "항목 \($0)개를 추천안으로 먼저 하고 있어요") } ?? String(localized: "추천안으로 먼저 하고 있어요")
            text = ChatReplyBoard.elapsed(base, since: provisional.startedAt, now: now) + ". " + String(localized: "다른 것을 고르면 되돌리고 다시 해요.")
        case .done:
            button = .keep
            text = (count.map { String(localized: "항목 \($0)개를 추천안으로 해 두었어요.") } ?? String(localized: "추천안으로 해 두었어요."))
                + " " + String(localized: "아직 기준 브랜치에는 넣지 않았어요.")
        case .held:
            button = .resume
            text = String(localized: "답하실 때까지 기다려요.")
        case .confirmed, .changed, .ended, .unknown: return nil
        }
    }
    static func unanswered(_ minutes: Int) -> String {
        if minutes < 60 { return String(localized: "\(minutes)분 안에 답이 없으면") }
        return minutes % 60 == 0 ? String(localized: "\(minutes / 60)시간 안에 답이 없으면") : String(localized: "\(minutes / 60)시간 \(minutes % 60)분 안에 답이 없으면")
    }
}

extension Decision {
    /// 목록 결재에서 '이대로 좋아요'가 보낼 답: 먼저 한 항목 가운데 아직 답하지 않은 것의 추천.
    var provisionalReplies: [DecisionItemReply] {
        let ids = Set(provisional?.itemIds ?? [])
        return items.filter { ids.contains($0.id) && $0.answer == nil && $0.takesRecommendation }.map { DecisionItemReply(id: $0.id, choice: $0.rec, note: nil) }
    }
    /// 답보다 먼저 시작한 카드(결재함의 '먼저 하고 있는 것'). 답한 뒤에도 그대로라, 방금 답한 카드가 묶음 밖으로 튀지 않는다.
    var startedAhead: Bool {
        switch provisional?.state {
        case .running, .done: true
        case .confirmed, .changed: provisional?.startedAt != nil
        default: false
        }
    }
    /// 한 번에 추천대로 답해도 되는 카드인가. 목록 결재는 항목마다 고르고, 밖으로 내보내는 카드(올리기·PR)는 한 장씩 답한다.
    var takesBatchAnswer: Bool {
        guard status == "open", !hasItems, let rec, options.contains(where: { $0.k == rec }) else { return false }
        return change.map { $0.kind == .merge } ?? true
    }
}

extension AppStore {
    static func provisionalKey(_ decisionID: String) -> String { "provisional:\(decisionID)" }
    /// 기다리게 하기·다시 먼저 하게 하기. 카드의 답은 아니다.
    @discardableResult func setProvisional(_ decision: Decision, action: ProvisionalAction) async -> Bool {
        let result = await mutate(Self.provisionalKey(decision.id)) { api in try await api.provisional(decisionID: decision.id, action: action) }
        return result != nil
    }
}

struct ProvisionalLine: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.sidePanel) private var panel
    let decision: Decision
    /// 카드가 답을 보내는 중이거나 지금은 답할 수 없다.
    var locked = false
    /// 추천안으로 답한다. 카드가 쓰던 메모를 함께 보내도록 카드의 길로 보낸다. 목록 결재는 이 줄이 바로 보낸다.
    var onKeep: () -> Void
    @State private var busy = false
    @State private var showsUndo = false
    @State private var error: String?

    var body: some View {
        // '2시간째'는 카드 값이 그대로여도 1분마다 맞춘다.
        let _ = followRelativeTimes(store, visible: tabVisible && panel == nil)
        if store.serverFeatures.provisionalDecisions, decision.status == "open", let notice = ProvisionalNotice(decision.provisional) {
            VStack(alignment: .leading, spacing: 8) {
                Text(notice.text)
                    .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                if let undo = decision.provisional?.undo, !undo.isEmpty { undoLine(undo) }
                if notice.button != .keep || !decision.hasItems || !decision.provisionalReplies.isEmpty {
                    let button = Button(notice.button.label) { press(notice.button) }
                        .disabled(locked || busy || store.isArchive || !store.uiCanWrite)
                        .accessibilityHint(notice.button == .keep ? String(localized: "추천안으로 답합니다") : "")
                    if isMac { button.ceSecondaryButton().controlSize(.small).fixedSize() } else { button.buttonStyle(DecisionPillStyle(filled: false)) }
                }
                if let error { ErrorLine(text: error) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutProbe("decision.provisional")
        }
    }

    /// '이대로 좋아요'와 다른 답 사이에서 고를 때 보는 글이라 눌러서 펼친다(iPhone 에도 보이게).
    @ViewBuilder private func undoLine(_ undo: String) -> some View {
        Button { showsUndo.toggle() } label: {
            HStack(spacing: 4) {
                Text("되돌리는 방법")
                Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3)
                    .rotationEffect(.degrees(showsUndo ? 90 : 0)).accessibilityHidden(true)
            }
            .font(CEFont.note.weight(.semibold)).foregroundStyle(CE.ink2)
            .frame(minHeight: isMac ? 28 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(showsUndo ? "펼침" : "접힘")
        if showsUndo {
            Text(undo).font(CEFont.note).foregroundStyle(CE.ink).lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    private func press(_ button: ProvisionalNotice.Button) {
        guard !busy else { return }
        if button == .keep, !decision.hasItems { onKeep(); return }
        busy = true; error = nil
        Task {
            let ok: Bool
            switch button {
            case .hold: ok = await store.setProvisional(decision, action: .hold)
            case .resume: ok = await store.setProvisional(decision, action: .resume)
            case .keep: ok = await store.answerDecisionItems(decision, replies: decision.provisionalReplies) != nil
            }
            busy = false
            if !ok { error = store.errorMessage.map(friendlyError) ?? String(localized: "보낸 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.") }
        }
    }
}
