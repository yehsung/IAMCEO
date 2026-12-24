import SwiftUI

// 0.4.0 줄 의견: 줄 아래에 여는 입력칸, 보낸 의견, 한 번에 보내는 줄.

/// 줄 아래의 의견 한 칸. 적는 대로 초안에 남으므로 닫아도, 앱을 껐다 켜도 남는다.
struct ReviewComposer: View {
    let text: String
    let onChange: (String) -> Void
    let onDone: () -> Void
    @State private var draft = ""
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
                    if kept != value { draft = kept } else { onChange(kept) }
                }
            HStack(spacing: 8) {
                if !draft.isEmpty { Button("지우기") { draft = ""; onChange(""); onDone() }.ceGhostButton().controlSize(.small) }
                Spacer(minLength: 0)
                Button(blank ? String(localized: "닫기") : String(localized: "의견 남기기")) {
                    if blank { onChange("") }
                    onDone()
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

/// 받는 이와 '의견 n개 보내기'. 의견이 있을 때만 보인다.
struct ReviewSendBar: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    let model: ChangesModel
    /// 그 프로젝트의 팀원. 같이 쓰는 폴더의 의견은 받을 팀장을 고른다.
    let members: [Member]
    @State private var sending = false
    @State private var error: String?

    var body: some View {
        if let changes = model.changes, let key = model.draftKey, let draft = drafts.review(for: key), !draft.sendable.isEmpty {
            let count = draft.sendable.count
            VStack(alignment: .leading, spacing: 8) {
                if let error { ErrorLine(text: error) }
                HStack(spacing: 10) {
                    recipient(changes.source, draft: draft, key: key)
                    Spacer(minLength: 0)
                    Button { Task { await send(changes, key: key) } } label: {
                        if sending { ProgressView().controlSize(.small) } else { Text("의견 \(count)개 보내기") }
                    }
                    .ceProminentButton()
                    .disabled(sending || model.loading || !store.uiCanWrite || store.isArchive)
                }
            }
            .frame(maxWidth: .infinity)
        }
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
            .disabled(sending)
            .accessibilityLabel("의견 받는 이")
            .accessibilityValue(chosen?.name ?? chief)
        }
    }
    private func choose(_ member: String?, key: String) {
        guard var draft = drafts.review(for: key) else { return }
        draft.send(to: member)
        drafts.setReview(draft, for: key)
    }

    private func send(_ changes: ChangeSet, key: String) async {
        guard !sending, let draft = drafts.review(for: key) else { return }
        // 줄을 다시 맞추지 못한 채로는 보내지 않는다(다른 줄에 달린다).
        guard draft.key == changes.key else {
            error = String(localized: "파일이 바뀌어 의견의 위치를 확인하고 있어요. 새로 고친 뒤 다시 보내 주세요.")
            return
        }
        sending = true; error = nil
        defer { sending = false }
        let notes = draft.sendable, project = model.target.projectID, namespace = drafts.namespace
        let to = changes.source.kind == .shared ? leads.first { $0.id == draft.to }?.id : nil
        let request = ReviewRequest(id: draft.id, source: changes.source.id, scope: changes.scope, key: changes.key, to: to,
                                    items: notes.map { ReviewItem(path: $0.path, side: $0.side, line: $0.line, text: $0.trimmed) })
        let result = await store.perform("review:\(project)") { api in try await api.sendReview(projectID: project, request: request) }
        guard namespace == drafts.namespace else { return }
        if result.value != nil {
            if var latest = drafts.review(for: key) { latest.consume(notes); drafts.setReview(latest, for: key) }
            await model.reload(store.api, drafts: drafts)
        } else if (result.error as? APIError)?.code == "changes_stale" {
            await model.reload(store.api, drafts: drafts)
            error = String(localized: "그사이 파일이 바뀌어 보내지 않았어요. 의견의 위치를 보고 다시 보내 주세요.")
        } else {
            error = store.errorMessage.map(friendlyError) ?? String(localized: "보낸 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.")
        }
    }
}
