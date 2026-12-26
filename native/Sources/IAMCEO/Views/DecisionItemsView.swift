import SwiftUI

// 0.3.5 목록 결재의 화면: 항목마다 한 줄(고르기·메모), '추천대로 모두 고르기', '보내기 n/전체'. 결재함·대화 안 카드(Mac)·답 시트가 같이 쓴다.
// 고른 것은 DraftStore 의 메모 자리에 적어 두고, '보내기'를 눌러야 서버로 간다. 상태와 보낼 몸은 Models/DecisionItemModels.swift.

enum DecisionItemsText {
    static func progress(_ decision: Decision) -> String { String(localized: "\(decision.items.count)개 중 \(decision.answeredItemCount)개 답함") }
    static func choose(_ decision: Decision) -> String { String(localized: "항목 \(decision.items.count - decision.answeredItemCount)개 고르기") }
    static func send(_ count: Int, of total: Int) -> String { String(localized: "보내기 \(count)/\(total)") }
}

/// 목록 결재 한 장을 답하는 동안의 상태. 답 시트는 고르는 자리와 보내기 줄이 떨어져 있어 둘이 같이 본다. 고른 것 자체는 DraftStore 에 있다.
@Observable @MainActor final class DecisionItemsSession {
    var busy = false
    var error: String?
    /// 메모칸을 연 항목.
    var noting: Set<String> = []
    /// 방금 '메모 남기기'를 누른 항목. 칸이 그려지면 바로 쓸 수 있게 한다.
    var focusNext: String?
    /// '다르게 답하기'를 누른 항목.
    var changing: Set<String> = []

    func picks(_ decision: Decision, _ drafts: DraftStore) -> DecisionItemPicks {
        DecisionItemPicks(items: decision.items, stored: drafts.memo(for: DecisionItemPicks.draftKey(decision.id)), changing: changing)
    }
    func edit(_ decision: Decision, _ drafts: DraftStore, _ change: (inout DecisionItemPicks) -> Void) {
        var next = picks(decision, drafts)
        change(&next)
        drafts.setMemo(next.stored, for: DecisionItemPicks.draftKey(decision.id))
        error = nil
    }
}

/// 목록 결재의 답 자리. 답 시트는 보내기 줄을 아래에 붙박아 두므로(showsSend 끔) 같은 session 을 넘긴다.
struct DecisionItemsPanel: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    let decision: Decision
    var lockReason: String? = nil
    var session: DecisionItemsSession? = nil
    var showsSend = true
    /// 남은 항목을 모두 보내는 참이면 true, 그 보내기가 되지 않았으면 false(결재함이 답한 카드를 그 자리에 남기게).
    var onClosing: (Bool) -> Void = { _ in }
    @State private var own = DecisionItemsSession()
    @FocusState private var memoFocus: String?

    private var live: DecisionItemsSession { session ?? own }
    private func edit(_ change: (inout DecisionItemPicks) -> Void) { live.edit(decision, drafts, change) }

    var body: some View {
        let picks = live.picks(decision, drafts)
        VStack(alignment: .leading, spacing: 12) {
            // 목록이 길어도 처음에 보이게 위에 둔다.
            // 추천으로 채울 항목이 하나도 남지 않은 카드(되돌리기 어려운 것만 남음)에는 두지 않는다.
            if picks.offersRecommendations {
                let all = Button("추천대로 모두 고르기") { edit { $0.takeRecommendations() } }
                    .disabled(store.isArchive || !picks.canTakeRecommendations)
                if isMac { all.ceSecondaryButton().controlSize(.small) } else { all.buttonStyle(DecisionPillStyle(filled: false)) }
            }
            ForEach(decision.items) { item in
                VStack(alignment: .leading, spacing: 8) {
                    heading(item)
                    if let answer = item.answerText {
                        DecisionItemAnswerLine(item: item, text: answer)
                        if live.changing.contains(item.id), item.canReanswer() { choices(item, picks) } else if item.canReanswer() { change(item) }
                    } else { choices(item, picks) }
                }
                .layoutProbe("decision.item.\(item.id)")
                if item.id != decision.items.last?.id { if CE.macClean { Color.clear.frame(height: 4) } else { Divider().overlay(CE.line) } }
            }
            if showsSend { DecisionItemsSendBar(decision: decision, lockReason: lockReason, session: live, onClosing: onClosing) }
        }
        .disabled(live.busy)
        .sensoryFeedback(.selection, trigger: picks.picks.mapValues(\.choice))
        // 키보드가 떠 있는 동안 아래 줄을 비켜 준다(결재함의 다른 메모칸과 같다).
        .onChange(of: memoFocus) { _, now in router.inlineFieldFocused = now != nil }
        .onDisappear { if memoFocus != nil { router.inlineFieldFocused = false } }
    }

    private func heading(_ item: DecisionItem) -> some View {
        let title = Text(verbatim: "\(item.id). \(item.title)").font(CEFont.rowTitle).foregroundStyle(CE.ink)
            .lineSpacing(CELeading.spacing(14.5, 1.4))
        return VStack(alignment: .leading, spacing: 3) {
            if item.irreversible, item.answer == nil {
                // 한 줄에 함께 들어가지 않으면(긴 제목·큰 글씨) 표시를 아랫줄로 내린다.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) { title.lineLimit(1).fixedSize(); Spacer(minLength: 0); irreversibleTag }
                    VStack(alignment: .leading, spacing: 3) { title.fixedSize(horizontal: false, vertical: true); irreversibleTag }
                }
            } else {
                title.fixedSize(horizontal: false, vertical: true)
            }
            if let desc = item.desc, !desc.isEmpty {
                Text(desc).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
    @ViewBuilder private var irreversibleTag: some View {
        if isMac { Tag(String(localized: "되돌리기 어려움"), tone: .attention) } else {
            Text("되돌리기 어려움").font(CEFont.note).foregroundStyle(CE.attention).fixedSize()
        }
    }

    /// 비서가 옮긴 답을 고친다. 고르기를 비우고 시작한다(예전 초안이 되살아나지 않게).
    private func change(_ item: DecisionItem) -> some View {
        Button(InlineDecisionText.answerDifferently) {
            live.changing.insert(item.id)
            edit { $0.clear(item.id) }
        }
        .ceSecondaryButton().controlSize(.small).fixedSize()
        .disabled(store.isArchive || !store.uiCanWrite)
        .help(InlineDecisionText.remaining(until: item.answer?.reanswerableUntil) ?? "")
        .accessibilityLabel("\(item.title) 다르게 답하기")
        .layoutProbe("decision.item.\(item.id).reanswer")
    }

    @ViewBuilder private func choices(_ item: DecisionItem, _ picks: DecisionItemPicks) -> some View {
        let pick = picks.pick(item.id), required = picks.noteMissing(item), hint = String(localized: "고른 뒤 아래 보내기를 눌러야 전달됩니다")
        // 설명이 붙은 선택지는 결재함의 큰 칸으로, 이름만 있으면 Mac 에서는 한 줄 단추로(대화 안 카드와 같다).
        Group {
            if isMac, item.options.allSatisfy({ ($0.desc ?? "").isEmpty }) {
                TeamWrapLayout(spacing: 8, lineSpacing: 8) {
                    ForEach(item.options, id: \.k) { option in
                        DecisionOptionChip(option: option, recommended: option.k == item.rec, selected: option.k == pick.choice,
                                           somethingPicked: pick.choice != nil, hint: hint) { edit { $0.choose(option.k, for: item.id) } }
                    }
                }
            } else {
                VStack(spacing: 8) {
                    ForEach(item.options, id: \.k) { option in
                        OptionTile(option: option, recommended: option.k == item.rec, picked: option.k == pick.choice,
                                   somethingPicked: pick.choice != nil, wasLastChoice: option.k == (item.last?.choice ?? item.answer?.choice), hint: hint) { edit { $0.choose(option.k, for: item.id) } }
                    }
                }
            }
        }
        .disabled(store.isArchive)
        if let reason = item.recReason, !reason.isEmpty {
            Text("추천 이유: \(reason)").font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        if required || pick.note != nil || live.noting.contains(item.id) {
            memo(item, note: pick.note ?? "", required: required)
        } else {
            Button { live.noting.insert(item.id); live.focusNext = item.id } label: { Label("메모 남기기", systemImage: "square.and.pencil") }
                .ceGhostButton().controlSize(.small)
                // 폰과 Mac 깔끔: 단추 안쪽 여백(16)만큼 당겨 글이 위 줄과 같은 자리에서 시작하게 한다.
                .padding(.leading, isMac && !CE.macClean ? 0 : -16)
                .disabled(store.isArchive)
                .accessibilityLabel("\(item.title) 메모")
        }
    }

    private func memo(_ item: DecisionItem, note: String, required: Bool) -> some View {
        let prompt = required ? String(localized: "메모 (꼭 적어 주세요)") : String(localized: "메모 남기기")
        let field = TextField(prompt, text: Binding(get: { note }, set: { note in live.noting.insert(item.id); edit { $0.setNote(note, for: item.id) } }),
                              prompt: isMac ? nil : Text(prompt).foregroundStyle(CE.ink3), axis: .vertical)
            .lineLimit(1...6)
            .lineSpacing(CELeading.spacing(15, isMac ? 1.5 : 1.35))
            .focused($memoFocus, equals: item.id)
            .disabled(store.isArchive)
            .accessibilityLabel("\(item.title) 메모")
            .onAppear {
                guard live.focusNext == item.id else { return }
                live.focusNext = nil
                memoFocus = item.id
            }
        return Group {
            if isMac { field.ceField(focused: memoFocus == item.id) } else {
                field.textFieldStyle(.plain).font(CEFont.body).padding(.vertical, 15).padding(.horizontal, 14).frame(minHeight: 48)
                    .modifier(PhoneMemoWell(focused: memoFocus == item.id))
            }
        }
    }
}

/// '보내기 n/전체'와 그 까닭. 보낼 것이 없는 카드(다 답했고 고치는 것도 없음)에는 그리지 않는다.
struct DecisionItemsSendBar: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    let decision: Decision
    var lockReason: String? = nil
    let session: DecisionItemsSession
    /// 시트 아래에 붙박은 줄: Mac 은 다른 시트처럼 오른쪽에 둔다.
    var pinned = false
    var onClosing: (Bool) -> Void = { _ in }
    /// 답하지 않은 항목이 남지 않았다.
    var onDone: () -> Void = {}

    var body: some View {
        let picks = session.picks(decision, drafts), replies = picks.replies
        if picks.total > 0 {
            let edge: HorizontalAlignment = isMac && pinned ? .trailing : .leading
            VStack(alignment: edge, spacing: 8) {
                if picks.leavesIrreversible, !picks.canTakeRecommendations || !replies.isEmpty { hint(String(localized: "되돌리기 어려운 항목은 따로 골라 주세요.")) }
                if picks.hasNoteMissing { hint(String(localized: "메모가 비어 있는 항목은 보내지 않습니다.")) }
                let send = Button { Task { await submit(replies, closing: picks.closes) } } label: {
                    if session.busy, !isMac { ProgressView().tint(CE.onAccent) } else {
                        Text(session.busy ? String(localized: "보내는 중") : DecisionItemsText.send(replies.count, of: picks.total)).monospacedDigit()
                    }
                }
                .disabled(session.busy || lockReason != nil || store.isArchive || !store.uiCanWrite || replies.isEmpty)
                if isMac { send.ceProminentButton().controlSize(.regular) } else { send.buttonStyle(DecisionPillStyle(filled: true)) }
                if let lockReason { hint(lockReason) }
                if let error = session.error { ErrorLine(text: error) }
            }
            .frame(maxWidth: .infinity, alignment: Alignment(horizontal: edge, vertical: .center))
            // 시트의 아래 줄은 앞에 빈칸(Spacer)과 간격 8이 있어, 그대로 두면 폭을 반씩 나누고 왼쪽이 본문과 어긋난다.
            .padding(.leading, pinned && !isMac ? -8 : 0)
            .layoutPriority(1)
            .layoutProbe("decision.items.footer")
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta).fixedSize(horizontal: false, vertical: true)
    }

    private func submit(_ replies: [DecisionItemReply], closing: Bool) async {
        guard !session.busy, !replies.isEmpty else { return }
        session.busy = true; session.error = nil
        let namespace = drafts.namespace, key = DecisionItemPicks.draftKey(decision.id)
        if closing { onClosing(true) }
        let result = await store.answerDecisionItems(decision, replies: replies)
        session.busy = false
        guard drafts.namespace == namespace else { return }
        guard let result else {
            if closing { onClosing(false) }
            session.error = store.errorMessage.map(friendlyError) ?? String(localized: "답변 결과를 확인하지 못했습니다. 고른 것은 남겼습니다.")
            return
        }
        // 보내는 사이 다른 항목을 더 골랐을 수 있다. 보낸 것만 뺀다.
        var rest = session.picks(decision, drafts)
        rest.remove(replies)
        if result.status == "open" || !rest.picks.isEmpty { drafts.setMemo(rest.stored, for: key) } else { drafts.clearMemo(key) }
        session.noting = []
        session.changing.subtract(replies.map(\.id))
        if result.status != "open" { onDone() }
    }
}

/// iPhone 대화 안 카드: 무엇을 묻는지 항목마다 한 줄(추천이나 답). 고르기는 답 시트에서 한다.
struct DecisionItemsOutline: View {
    let decision: Decision
    static let limit = 5
    var body: some View {
        let shown = decision.items.count > Self.limit + 1 ? Array(decision.items.prefix(Self.limit)) : decision.items
        VStack(alignment: .leading, spacing: 5) {
            ForEach(shown) { item in
                (Text(verbatim: "\(item.id). \(item.title)").foregroundStyle(CE.ink) + Text(verbatim: item.outline.map { " — \($0)" } ?? "").foregroundStyle(CE.ink2)
                    + (item.irreversible && item.answer == nil ? Text(verbatim: " · ") + Text("되돌리기 어려움") : Text(verbatim: "")).foregroundStyle(CE.attention))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if shown.count < decision.items.count { Text("외 \(decision.items.count - shown.count)개").foregroundStyle(CE.ink2) }
        }
        .font(.footnote)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutProbe("decision.inline.outline")
    }
}

/// 답한 항목의 한 줄: 고른 것과 메모. 비서가 옮긴 답이면 그렇게 밝힌다.
private struct DecisionItemAnswerLine: View {
    @Environment(AppStore.self) private var store
    let item: DecisionItem
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "checkmark").font(CEFont.note.weight(.semibold))
                Text(text).font(CEFont.note).lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("답: \(text)")
            if item.answer?.answeredBy == "secretary" {
                Text([store.calling(String(localized: "비서가 대표님 말로 답함")), item.answer?.quote.map { "'\(plainOneLine($0))'" }].compactMap { $0 }.joined(separator: " · "))
                    .font(CEFont.meta).lineSpacing(CELeading.meta).fixedSize(horizontal: false, vertical: true)
            }
        }
        .foregroundStyle(CE.ink2)
    }
}

/// 다 답한 목록 결재에서 비서가 옮긴 답을 고치는 길. 고르는 자리는 답 시트다.
struct DecisionItemsChangeButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let decision: Decision
    var body: some View {
        Button(InlineDecisionText.answerDifferently) { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }
            .ceSecondaryButton().controlSize(.small).fixedSize()
            .disabled(store.isArchive || !store.uiCanWrite)
            .layoutProbe("decision.items.reanswer")
    }
}

/// 끝난 목록 결재: 항목마다 무엇을 골랐는지.
struct DecisionItemsAnswered: View {
    let items: [DecisionItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(item.id). \(item.title)").font(CEFont.note).foregroundStyle(CE.ink).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                    if let text = item.answerText { DecisionItemAnswerLine(item: item, text: text) } else {
                        Text("답하지 않음").font(CEFont.note).foregroundStyle(CE.ink3)
                    }
                }
            }
        }
        .padding(.top, 2)
    }
}

/// 결재 카드의 한 줄 선택 단추(대화 안 결재 카드와 목록 결재의 항목).
struct DecisionOptionChip: View {
    let option: DecisionOption
    let recommended: Bool
    let selected: Bool
    let somethingPicked: Bool
    var hint = String(localized: "고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let clean = CE.macClean
        Button(action: action) {
            HStack(spacing: 6) {
                if selected { Image(systemName: "checkmark").font(.ceSystem(size: 11, weight: .bold)) }
                Text(option.label).lineLimit(2).multilineTextAlignment(.leading)
                if recommended, clean { RecommendedPill() } else if recommended { Text("추천").font(CEFont.caption.weight(.semibold)).foregroundStyle(selected ? CE.onSelection : CE.accent) }
            }
            .font(ChatFont.chip)
            .foregroundStyle(selected && !clean ? CE.onSelection : CE.ink)
            .padding(.horizontal, 14).padding(.vertical, 6)
            .frame(minHeight: isMac ? 32 : 44)
            .frame(maxWidth: isMac ? nil : .infinity)
            // Mac 깔끔: 추천도 같은 면이고 고른 것만 한 단계 밝다(결재함의 선택지와 같다).
            .background(clean ? selected ? CE.pickedFill : hovering ? CE.optionHover : CE.controlFill
                        : selected ? CE.violet.opacity(0.5) : recommended && !somethingPicked ? CE.violet.opacity(0.22) : CE.wash.opacity(0.07), in: shape)
            .overlay { if !clean { shape.strokeBorder(selected ? CE.accent : recommended ? CE.violet.opacity(0.8) : CE.wash.opacity(0.12), lineWidth: selected ? 2 : 1) } }
            .contentShape(shape)
        }
        .buttonStyle(OptionPressStyle())
        .onHover { if clean { hovering = $0 } }
        .help(option.desc ?? option.label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityHint(hint)
    }
}
