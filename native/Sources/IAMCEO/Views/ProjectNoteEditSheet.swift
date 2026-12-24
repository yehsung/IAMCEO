import SwiftUI

/// 0.4.0 이 프로젝트에서 알아 둘 것 하나를 고치고 지운다. 처음 한 말은 고친 뒤에도 보인다. 다른 곳에서 먼저 바뀌었거나 지워져도 쓰던 글은 남긴다.
struct ProjectNoteEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: ProjectNotesModel
    /// 이 줄을 연 프로젝트. Mac 은 고치는 사이 주 창에서 다른 프로젝트로 갈 수 있다.
    @State private var project: String?
    @State private var note: ProjectNote
    @State private var text: String
    @State private var working = false
    @State private var asking = false
    @State private var notice: String?
    @State private var gone = false
    /// 다른 곳에서 먼저 바뀌었다. 지금 내용은 note 에 있다.
    @State private var overtaken = false
    @FocusState private var focused: Bool

    init(note: ProjectNote, model: ProjectNotesModel) {
        self.model = model
        _project = State(initialValue: model.projectID); _note = State(initialValue: note); _text = State(initialValue: note.text)
    }

    private var dirty: Bool { OwnerMemoryModel.cleaned(text) != note.text }

    var body: some View {
        let left = ProjectNotesModel.left(text), connected = store.connectionStatus == .connected
        CESheet(String(localized: "알아 둘 것 고치기"), width: 420, escapeCloses: !working && (gone || !dirty)) {
            VStack(alignment: .leading, spacing: 16) {
                if overtaken {
                    InlineNotice(tone: .attention, title: ProjectNotesText.changed, detail: String(localized: "지금 내용: \(note.text)"),
                                 actionTitle: dirty ? String(localized: "지금 내용 쓰기") : nil, action: { text = note.text }, actionDisabled: working, wrapsAction: true)
                }
                if let notice { InlineNotice(tone: .attention, title: notice) }
                if gone, dirty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("쓰시던 글").font(CEFont.note).foregroundStyle(CE.ink2)
                        Text(verbatim: text).font(CEFont.body).foregroundStyle(CE.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !gone {
                    VStack(alignment: .leading, spacing: 6) {
                        TextField("알아 둘 내용", text: $text, axis: .vertical).lineLimit(1...5).focused($focused).ceField(focused: focused).disabled(working)
                        Text("\(left)자 남음").font(CEFont.note).monospacedDigit().foregroundStyle(left < 0 ? CE.danger : CE.ink2)
                    }
                    if !note.quote.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(note.editedByOwner ? ProjectNotesText.firstWords : String(localized: "이렇게 말씀하셨어요")).font(CEFont.note).foregroundStyle(CE.ink2)
                            Text(verbatim: note.quote).font(CEFont.body).foregroundStyle(CE.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    VStack(spacing: isMac ? 8 : 12) {
                        Button { save() } label: {
                            Group { if working { ProgressView().controlSize(.small) } else { Text("저장") } }.frame(maxWidth: .infinity)
                        }
                        .ceProminentButton().disabled(working || !connected || !ProjectNotesModel.canSave(text, of: note))
                        Button(role: .destructive) { asking = true } label: {
                            Text("지우기").font(CEFont.body).foregroundStyle(CE.danger).frame(maxWidth: .infinity, minHeight: isMac ? 28 : 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(working || !connected)
                        .confirmationDialog(ProjectNotesText.confirm, isPresented: $asking, titleVisibility: .visible) {
                            Button("지우기", role: .destructive) { remove() }
                        } message: { Text(ProjectNotesText.confirmDetail) }
                        Text("지난 대화의 글은 그대로 남아요").font(CEFont.note).foregroundStyle(CE.ink2)
                    }
                }
            }
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        .interactiveDismissDisabled(working || !gone && dirty)
        .holdsForNotification(working || !gone && dirty)
    }

    private func save() {
        guard !working else { return }
        working = true; notice = nil
        Task {
            settle(await model.save(text, of: note, in: project, store.api))
        }
    }
    private func remove() {
        guard !working else { return }
        working = true; notice = nil
        Task {
            settle(await model.delete(note, in: project, store.api))
        }
    }
    private func settle(_ outcome: ProjectNotesModel.Outcome) {
        working = false
        switch outcome {
        case .done: dismiss()
        case .changed(let now):
            // 판만 지금 줄로 바꾼다. 손대지 않은 글이면 지금 내용을 보인다.
            if !dirty { text = now.text }
            note = now; overtaken = true
        case .gone: gone = true; overtaken = false; notice = String(localized: "이미 지운 내용이에요")
        case .failed(let reason): notice = reason
        }
    }
}
