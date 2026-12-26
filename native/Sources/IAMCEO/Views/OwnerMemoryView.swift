import SwiftUI

// 0.4.0 비서가 대표에 대해 기억하는 것(G4 5-3): 보고, 고치고, 지우고, 끈다. 새로 적는 단추는 없다. 비서에게 말하면 된다.

/// 기억의 목록. 시트 안에서 밀려 들어오거나(iPhone 아잉이 시트) OwnerMemorySheet 에 담긴다.
struct OwnerMemoryView: View {
    @Environment(AppStore.self) private var store
    let model: OwnerMemoryModel
    @State private var editing: OwnerMemory?
    @State private var notes = ProjectNotesModel()
    @State private var editingNote: ProjectNote?

    var body: some View {
        let connected = store.connectionStatus == .connected, noteProject = store.projectNotesID
        List {
            Group {
                switchRow.disabled(!connected || model.memories == nil || model.switching)
                if !connected { InlineNotice(tone: .neutral, icon: "wifi.slash", title: OwnerMemoryText.offline) }
                if let failure = model.failure { InlineNotice(title: failure) }
                if let memories = model.memories {
                    if memories.isEmpty {
                        EmptyTile(icon: "heart.text.square", title: String(localized: "아직 기억하는 것이 없어요"),
                                  detail: String(localized: "\"보고는 짧게 해 줘\"처럼 말하면 여기에 모여요"), framed: false)
                    }
                    ForEach(memories) { memory in row(memory, connected: connected) }
                } else if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44) }
                if noteProject != nil { ProjectNotesRows(model: notes, enabled: model.enabled, connected: connected, editing: $editingNote) }
            }
            .listRowInsets(EdgeInsets(top: 0, leading: isMac ? 0 : 16, bottom: 0, trailing: isMac ? 0 : 16))
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .task(id: "\(store.writeNamespace)|\(connected)") { await model.load(store.api) }
        .task(id: "\(store.writeNamespace)|\(connected)|\(noteProject ?? "")") { await notes.load(projectID: noteProject, store.api) }
        .sheet(item: $editing) { OwnerMemoryEditSheet(memory: $0, model: model) }
        .sheet(item: $editingNote) { ProjectNoteEditSheet(note: $0, model: notes) }
    }

    private var switchRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding(get: { model.enabled }, set: { on in
                let app = store
                Task { await model.setEnabled(on) { await app.saveOwnerMemory($0) } }
            })) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(store.calling(OwnerMemoryText.toggle)).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                        Text(OwnerMemoryText.shared).font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
            }
            .settingsSwitch()
            if !model.enabled { Text(OwnerMemoryText.off).font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.vertical, 10)
    }

    private func row(_ memory: OwnerMemory, connected: Bool) -> some View {
        Button { editing = memory } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: memory.text).font(CEFont.body).foregroundStyle(CE.ink).lineLimit(2).multilineTextAlignment(.leading)
                    Text([OwnerMemoryText.day(memory), OwnerMemoryText.until(memory) ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(CEFont.note).foregroundStyle(CE.ink2).monospacedDigit()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.vertical, 10).frame(minHeight: isMac ? 36 : 52).contentShape(Rectangle())
            .opacity(model.enabled && memory.ended != true ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .contextMenu {
            Button { editing = memory } label: { Label("고치기", systemImage: "pencil") }
            Button(role: .destructive) { remove(memory) } label: { Label("지우기", systemImage: "trash") }.disabled(!connected)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) { remove(memory) } label: { Label("지우기", systemImage: "trash") }.disabled(!connected)
        }
        .accessibilityAction(named: Text("지우기")) { if connected { remove(memory) } }
    }
    private func remove(_ memory: OwnerMemory) {
        let api = store.api
        Task { await model.removeFromList(memory, service: api) }
    }
}

/// 이 프로젝트에서 알아 둘 것(기억 목록의 아래). 누르면 고친다.
private struct ProjectNotesRows: View {
    @Environment(AppStore.self) private var store
    let model: ProjectNotesModel
    /// 기억하기를 끄면 비서가 이것도 보지 않는다.
    let enabled: Bool
    let connected: Bool
    @Binding var editing: ProjectNote?
    @State private var asking: ProjectNote?

    var body: some View {
        header
        if let failure = model.failure { InlineNotice(title: failure) }
        if let notes = model.notes {
            if notes.isEmpty { EmptyTile(icon: "note.text", title: ProjectNotesText.empty, detail: ProjectNotesText.emptyDetail, framed: false) }
            ForEach(notes) { note in row(note) }
        } else if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44) }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(ProjectNotesText.title).font(CEFont.rowTitle).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
            Text(ProjectNotesText.scope(store.stateProject?.name ?? "")).font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.middle)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 22).padding(.bottom, 6)
    }

    private func row(_ note: ProjectNote) -> some View {
        Button { editing = note } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: note.text).font(CEFont.body).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                    // 고친 줄에 고치기 전의 말을 붙이면 어느 쪽이 맞는지 헷갈린다. 그 말은 고치기 화면에 있다.
                    if !note.editedByOwner, !note.quote.isEmpty, note.quote != note.text {
                        Text(verbatim: "\u{201C}\(note.quote)\u{201D}").font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(3)
                    }
                    Text(ProjectNotesText.meta(note)).font(CEFont.note).foregroundStyle(CE.ink2).monospacedDigit()
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.vertical, 10).frame(minHeight: isMac ? 36 : 52).contentShape(Rectangle())
            .opacity(enabled && !model.removing.contains(note.id) ? 1 : 0.45)
        }
        .buttonStyle(.plain).disabled(model.removing.contains(note.id))
        .accessibilityElement(children: .combine)
        .contextMenu {
            Button { editing = note } label: { Label("고치기", systemImage: "pencil") }
            Button(role: .destructive) { asking = note } label: { Label("지우기", systemImage: "trash") }.disabled(!canRemove(note))
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            // 역할을 붙이면 묻기도 전에 줄이 사라진다.
            Button { asking = note } label: { Label("지우기", systemImage: "trash") }.tint(CE.danger).disabled(!canRemove(note))
        }
        .accessibilityAction(named: Text("지우기")) { if canRemove(note) { asking = note } }
        // 대표가 한 말까지 지워져 되돌릴 수 없으므로 한 번 묻는다.
        .confirmationDialog(ProjectNotesText.confirm, isPresented: Binding(get: { asking?.id == note.id }, set: { if !$0 { asking = nil } }), titleVisibility: .visible) {
            Button("지우기", role: .destructive) { remove(note) }
        } message: { Text(ProjectNotesText.confirmDetail) }
    }
    private func canRemove(_ note: ProjectNote) -> Bool { connected && !model.removing.contains(note.id) }
    private func remove(_ note: ProjectNote) {
        let api = store.api
        Task { await model.remove(note, api) }
    }
}

/// 기억 하나를 고치고 지운다. 지난 대화의 글은 바뀌지 않는다.
private struct OwnerMemoryEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: OwnerMemoryModel
    @State private var memory: OwnerMemory
    @State private var text: String
    @State private var working = false
    @State private var notice: String?
    @State private var gone = false
    /// 다른 곳에서 먼저 바뀌었다. 지금 내용은 memory 에 있다.
    @State private var overtaken = false
    @FocusState private var focused: Bool

    private var dirty: Bool { OwnerMemoryModel.cleaned(text) != memory.text }

    init(memory: OwnerMemory, model: OwnerMemoryModel) {
        self.model = model
        _memory = State(initialValue: memory); _text = State(initialValue: memory.text)
    }

    var body: some View {
        let left = OwnerMemoryModel.maxLength - OwnerMemoryModel.cleaned(text).count, connected = store.connectionStatus == .connected
        CESheet(String(localized: "기억 고치기"), width: 420, escapeCloses: !working && (gone || !dirty)) {
            VStack(alignment: .leading, spacing: 16) {
                if overtaken {
                    InlineNotice(tone: .attention, title: String(localized: "방금 다른 곳에서 바뀌었어요"), detail: String(localized: "지금 내용: \(memory.text)"),
                                 actionTitle: dirty ? String(localized: "지금 내용 쓰기") : nil, action: { text = memory.text }, actionDisabled: working, wrapsAction: true)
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
                        TextField("기억할 내용", text: $text, axis: .vertical).lineLimit(1...3).focused($focused).ceField(focused: focused).disabled(working)
                        Text("\(left)자 남음").font(CEFont.note).monospacedDigit().foregroundStyle(left < 0 ? CE.danger : CE.ink2)
                    }
                    if memory.editedByOwner == true {
                        Text("직접 고치셨어요").font(CEFont.note).foregroundStyle(CE.ink2)
                    } else if !memory.quote.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("이렇게 말씀하셨어요").font(CEFont.note).foregroundStyle(CE.ink2)
                            Text(verbatim: memory.quote).font(CEFont.body).foregroundStyle(CE.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    VStack(spacing: isMac ? 8 : 12) {
                        Button { save() } label: {
                            Group { if working { ProgressView().controlSize(.small) } else { Text("저장") } }.frame(maxWidth: .infinity)
                        }
                        .ceProminentButton().disabled(working || !connected || !OwnerMemoryModel.canSave(text, of: memory))
                        Button(role: .destructive) { remove() } label: {
                            Text("지우기").font(CEFont.body).foregroundStyle(CE.danger).frame(maxWidth: .infinity, minHeight: isMac ? 28 : 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(working || !connected)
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
            switch await model.save(text, of: memory, service: store.api) {
            case .done: dismiss()
            case .changed(let now):
                // 쓰던 글은 남기고 판만 지금 줄로 바꾼다. 손대지 않은 글이면 지금 내용을 보인다.
                if !dirty { text = now.text }
                memory = now; overtaken = true
            case .gone: gone = true; overtaken = false; notice = String(localized: "이미 지운 기억이에요")
            case .failed(let reason): notice = reason
            }
            working = false
        }
    }
    private func remove() {
        guard !working else { return }
        working = true; notice = nil
        Task {
            notice = await model.remove(memory, service: store.api)
            working = false
            if notice == nil { dismiss() }
        }
    }
}

/// 따로 여는 기억 화면(비서 글의 표시, Mac 설정).
struct OwnerMemorySheet: View {
    @Environment(AppStore.self) private var store
    @State private var model = OwnerMemoryModel()
    var body: some View {
        CESheet(store.calling(OwnerMemoryText.title), width: 420, scrolls: false) {
            #if os(macOS)
            OwnerMemoryView(model: model).frame(height: 420)
            #else
            // 시트 틀의 옆 여백을 목록이 스스로 갖는다.
            OwnerMemoryView(model: model).padding(.horizontal, -16)
            #endif
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
    }
}

#if os(iOS)
/// 아잉이 시트의 '대표님에 대한 기억' 줄. 누르면 시트 안에서 넘어간다.
struct OwnerMemoryLink: View {
    @Environment(AppStore.self) private var store
    @State private var model = OwnerMemoryModel()
    @State private var open = false
    var body: some View {
        Button { open = true } label: {
            HStack(spacing: 8) {
                Text(store.calling(OwnerMemoryText.title)).font(CEFont.rowTitle).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if let memories = model.memories {
                    Text(model.enabled ? String(localized: "\(memories.count)개") : String(localized: "꺼짐")).font(CEFont.note).foregroundStyle(CE.ink2).monospacedDigit()
                }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.horizontal, 14).frame(minHeight: 52)
            .background(CE.style.dark ? CE.controlFill : CE.plateSolid, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .task(id: store.connectionStatus == .connected) { await model.load(store.api) }
        .navigationDestination(isPresented: $open) {
            OwnerMemoryView(model: model)
                .background { if CE.borderless { CESheetBackground() } }
                .navigationTitle(store.calling(OwnerMemoryText.title)).navigationBarTitleDisplayMode(.inline)
        }
    }
}
#endif

/// Mac 설정의 `보기…`.
struct OwnerMemoryButton: View {
    @State private var open = false
    var body: some View {
        Button("보기…") { open = true }.ceSecondaryButton().sheet(isPresented: $open) { OwnerMemorySheet() }
    }
}
