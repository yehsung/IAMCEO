import SwiftUI

// 0.4.0 줄 의견: 줄 아래에 여는 입력칸, 보낸 의견, 한 번에 보내는 줄.

/// 줄 아래의 의견 한 칸. 적는 대로 초안에 남으므로 닫아도, 앱을 껐다 켜도 남는다. 초안에 적지 못했으면 닫지 않고 알린다.
struct ReviewComposer: View {
    let text: String
    /// 초안에 적었으면 true.
    let onChange: (String) -> Bool
    let onDone: () -> Void
    @State private var draft = ""
    @State private var unsaved = false
    @FocusState private var focused: Bool
    private var blank: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("이 줄에 남길 의견", text: $draft, axis: .vertical)
                .lineLimit(2...8).lineSpacing(CELeading.spacing(15, 1.5))
                .focused($focused).ceField(focused: focused)
                .accessibilityLabel("이 줄에 남길 의견")
                .onChange(of: draft) { _, value in
                    let kept = ReviewDraft.clamped(value)
                    if kept != value { draft = kept } else { unsaved = !onChange(kept) }
                }
            if unsaved { ErrorLine(text: String(localized: "이 의견을 저장하지 못했어요. 글을 복사해 두고 새로 고친 뒤 다시 남겨 주세요.")) }
            HStack(spacing: 8) {
                if !draft.isEmpty { Button("지우기") { if onChange("") { draft = ""; onDone() } else { unsaved = true } }.ceGhostButton().controlSize(.small) }
                Spacer(minLength: 0)
                Button(blank ? String(localized: "닫기") : String(localized: "의견 남기기")) {
                    // 빈 칸은 잃을 글이 없어 늘 닫는다.
                    if onChange(blank ? "" : ReviewDraft.clamped(draft)) || blank { onDone() } else { unsaved = true }
                }
                .ceSecondaryButton().controlSize(.small)
            }
        }
        .onAppear { draft = text; focused = true }
    }
}

/// 줄에 달린 의견 하나. 아직 보내지 않은 것은 눌러 고친다.
struct ReviewNoteBubble: View {
    let text: String
    /// 이미 보낸 의견이면 그 줄의 지금 상태('그대로'·'바뀜'·'없음')와 함께.
    var sent: ReviewItemState.State? = nil
    var onEdit: (() -> Void)? = nil

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        let label = VStack(alignment: .leading, spacing: 3) {
            Text(text).font(CEFont.body).foregroundStyle(CE.ink).lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
            Text(sent.map { ([String(localized: "보냄")] + [ChangeText.state($0)].compactMap { $0 }).joined(separator: " · ") } ?? String(localized: "아직 보내지 않음")).font(CEFont.meta).foregroundStyle(CE.ink2)
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(sent == nil ? CE.accent.opacity(CE.style.dark ? 0.18 : 0.1) : CE.wash.opacity(0.06), in: shape)
        if let onEdit {
            Button(action: onEdit) { label.contentShape(shape) }.buttonStyle(.plain).accessibilityHint("의견 고치기")
        } else { label.accessibilityElement(children: .combine) }
    }
}

/// 쓰던 의견을 지금 줄에 맞추지 못했을 때. 눌러 다시 맞춘다.
struct ReviewUnplacedNotice: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    let model: ChangesModel
    var body: some View {
        InlineNotice(title: String(localized: "의견의 위치를 확인하지 못했어요"), detail: String(localized: "쓴 의견은 그대로 있어요. 위치를 확인하면 이어서 쓰고 보낼 수 있어요."),
                     actionTitle: String(localized: "다시 확인"), action: { Task { await model.reload(store.api, drafts: drafts) } },
                     actionDisabled: model.loading || model.sending, wrapsAction: true)
    }
}

/// 받는 이와 '의견 n개 보내기', 보내지 못한 이유. 셋 다 없으면 그리지 않는다(shows).
struct ReviewSendBar: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    let model: ChangesModel
    /// 그 프로젝트의 팀원. 같이 쓰는 폴더의 의견은 받을 팀장을 고른다.
    let members: [Member]

    static func shows(_ model: ChangesModel, drafts: DraftStore) -> Bool {
        model.notice != nil || model.unplaced(drafts) || (model.draftKey.flatMap { drafts.review(for: $0) }.map { !$0.sendable.isEmpty } ?? false)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = model.notice {
                InlineNotice(title: notice, actionTitle: String(localized: "다시 확인"), action: { Task { await model.reload(store.api, drafts: drafts) } },
                             actionDisabled: model.loading || model.sending, wrapsAction: true)
            }
            if model.unplaced(drafts) { ReviewUnplacedNotice(model: model) }
            else if let changes = model.changes, let key = model.draftKey, let draft = drafts.review(for: key), !draft.sendable.isEmpty {
                let count = draft.sendable.count
                HStack(spacing: 10) {
                    recipient(changes.source, draft: draft, key: key)
                    Spacer(minLength: 0)
                    Button { Task { await send(changes.source, to: draft.to) } } label: {
                        if model.sending { ProgressView().controlSize(.small) } else { Text("의견 \(count)개 보내기") }
                    }
                    .ceProminentButton()
                    .disabled(model.sending || model.loading || !store.uiCanWrite || store.isArchive)
                }
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var chief: String { rankName("conductor", pm: members.contains { $0.kind == "secretary" }) }
    private var leads: [Member] { members.filter { $0.kind == "worker" } }
    @ViewBuilder private func recipient(_ source: ChangeSource, draft: ReviewDraft, key: String) -> some View {
        if source.kind == .worktree {
            let name = source.memberId == nil ? chief : source.title
            Text("\(name)에게").font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1)
        } else {
            let chosen = leads.first { $0.id == draft.to }
            Menu {
                Toggle(chief, isOn: menuCheck(chosen == nil) { choose(nil, key: key) })
                ForEach(leads) { member in
                    Toggle(member.name, isOn: menuCheck(chosen?.id == member.id) { choose(member.id, key: key) })
                }
            } label: {
                HStack(spacing: 4) {
                    Text("\(chosen?.name ?? chief)에게").lineLimit(1)
                    Image(systemName: "chevron.down").font(.ceSystem(size: 9, weight: .bold)).accessibilityHidden(true)
                }
                .font(CEFont.note.weight(.semibold)).foregroundStyle(CE.ink)
                .frame(minHeight: isMac ? 32 : 44).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .disabled(model.sending)
            .accessibilityLabel("의견 받는 이")
            .accessibilityValue(chosen?.name ?? chief)
        }
    }
    private func choose(_ member: String?, key: String) {
        guard var draft = drafts.review(for: key) else { return }
        draft.send(to: member)
        drafts.setReview(draft, for: key)
    }

    private func send(_ source: ChangeSource, to chosen: String?) async {
        let project = model.target.projectID, to = source.kind == .shared ? leads.first { $0.id == chosen }?.id : nil
        await model.send(store.api, drafts: drafts, to: to) { request in
            let result = await store.perform("review:\(project)") { api in try await api.sendReview(projectID: project, request: request) }
            if result.value != nil { return .sent }
            if (result.error as? APIError)?.code == "changes_stale" { return .stale }
            return .failed(store.errorMessage.map(friendlyError) ?? String(localized: "보낸 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요."))
        }
    }
}
