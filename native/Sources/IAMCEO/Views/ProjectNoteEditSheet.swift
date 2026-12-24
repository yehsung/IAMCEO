import SwiftUI

/// 0.4.0 이 프로젝트에서 알아 둘 것 하나를 고치고 지운다. 대표에 대한 기억의 고치기와 같은 모양이고, 처음 한 말은 고친 뒤에도 보인다.
struct ProjectNoteEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: ProjectNotesModel
    @State private var note: ProjectNote
    @State private var text: String
    @State private var working = false
    @State private var asking = false
    @State private var notice: String?
    @State private var gone = false
    @FocusState private var focused: Bool

    init(note: ProjectNote, model: ProjectNotesModel) {
        self.model = model
        _note = State(initialValue: note); _text = State(initialValue: note.text)
    }

    var body: some View {
        let left = ProjectNotesModel.left(text), connected = store.connectionStatus == .connected
        CESheet(String(localized: "알아 둘 것 고치기"), width: 420) {
            VStack(alignment: .leading, spacing: 16) {
                if let notice { InlineNotice(tone: .attention, title: notice) }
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
        .interactiveDismissDisabled(working)
    }

    private func save() {
        guard !working else { return }
        working = true; notice = nil
        Task {
            switch await model.save(text, of: note, store.api) {
            case .done: dismiss()
            case .changed(let now): note = now; text = now.text; notice = String(localized: "방금 다른 곳에서 바뀌었어요")
            case .gone: gone = true; notice = String(localized: "이미 지운 내용이에요")
            case .failed(let reason): notice = reason
            }
            working = false
        }
    }
    private func remove() {
        guard !working else { return }
        working = true; notice = nil
        Task {
            notice = await model.delete(note, store.api)
            working = false
            if notice == nil { dismiss() }
        }
    }
}
