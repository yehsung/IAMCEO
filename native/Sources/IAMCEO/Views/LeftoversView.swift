import SwiftUI

// 0.4.0 팀이 남긴 프로그램: 일이 끝났는데 남아 메모리를 쓰는 브라우저·개발 서버 따위. '메인 컴퓨터' 자세히에서 열 때만 센다(카드도 알림도 없다).

enum LeftoverText {
    /// '9개 · 10.5 GB'
    static func summary(count: Int, bytes: Int?) -> String {
        guard count > 0 else { return String(localized: "없음") }
        return [String(localized: "\(count)개"), bytes.map { HostStatusText.bytes(Double($0), binary: true) }].compactMap { $0 }.joined(separator: " · ")
    }
    static func name(_ item: LeftoverProgram) -> String {
        if !item.label.isEmpty { return item.label }
        return switch item.kind {
        case .browser: String(localized: "브라우저")
        case .devServer: String(localized: "개발 서버")
        case .java: String(localized: "Java 프로그램")
        case .other, .unknown: String(localized: "프로그램")
        }
    }
    /// '2시간 전 · 프로세스 12개 · 1.2 GB'
    static func detail(_ item: LeftoverProgram, now: Date) -> String {
        [relativeTime(item.startedAt, now: now), item.processes > 1 ? String(localized: "프로세스 \(item.processes)개") : "",
         item.bytes.map { HostStatusText.bytes(Double($0), binary: true) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// '메인 컴퓨터' 자세히의 한 줄. 이 화면이 열릴 때 센다.
struct LeftoversRow: View {
    @Environment(AppStore.self) private var store
    @State private var model = LeftoversModel()
    @State private var open = false
    var body: some View {
        if store.serverFeatures.leftovers, !store.isDemo {
            SettingsGroup {
                Button { open = true } label: {
                    SettingsRow(String(localized: "팀이 남긴 프로그램"), hint: model.failure, hintTone: CE.danger) {
                        HStack(spacing: 6) {
                            if model.loading, model.items.isEmpty { ProgressView().controlSize(.small) }
                            else if model.failure == nil { Text(LeftoverText.summary(count: model.items.count, bytes: model.bytes)).font(SetupFont.value).foregroundStyle(CE.ink2).monospacedDigit() }
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
            }
            .task { await model.load(store.api) }
            .sheet(isPresented: $open) { LeftoversView(model: model) }
        }
    }
}

struct LeftoversView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: LeftoversModel
    /// 끌지 묻는 것들.
    @State private var asking: [String] = []

    var body: some View {
        CESheet(String(localized: "팀이 남긴 프로그램"), subtitle: model.items.isEmpty ? nil : LeftoverText.summary(count: model.items.count, bytes: model.bytes),
                icon: "memorychip", width: 520) {
            VStack(alignment: .leading, spacing: 12) {
                if let failure = model.failure { ErrorLine(text: failure) }
                if let note = model.note { Text(note).font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true) }
                if model.items.isEmpty, model.failure == nil {
                    EmptyTile(icon: "checkmark.circle", loading: model.loading, title: model.loading ? String(localized: "확인하는 중이에요") : String(localized: "남은 프로그램이 없어요"), framed: false)
                }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(model.items) { item in
                        if item.id != model.items.first?.id { RowDivider(inset: 0) }
                        LeftoverRow(item: item, stopping: model.stopping.contains(item.id), disabled: !model.stopping.isEmpty || !store.uiCanWrite) { asking = [item.id] }
                    }
                }
            }
        } footer: {
            Button("새로 고침") { Task { await model.load(store.api) } }.ceSecondaryButton().disabled(model.loading || !model.stopping.isEmpty)
            if model.items.count > 1 {
                Button("모두 끄기") { asking = model.items.map(\.id) }.ceSecondaryButton().disabled(!model.stopping.isEmpty || !store.uiCanWrite)
            }
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .task { await model.load(store.api) }
        .confirmationDialog(asking.count == 1 ? String(localized: "이 프로그램을 끌까요?") : String(localized: "프로그램 \(asking.count)개를 끌까요?"),
                            isPresented: Binding(get: { !asking.isEmpty }, set: { if !$0 { asking = [] } }), titleVisibility: .visible) {
            Button(asking.count == 1 ? String(localized: "program.stop", defaultValue: "끄기") : String(localized: "모두 끄기"), role: .destructive) {
                let ids = asking
                asking = []
                Task { await model.stop(ids, service: store.api) }
            }
            Button("취소", role: .cancel) { asking = [] }
        } message: {
            Text("지금 쓰고 있는 프로그램일 수도 있어요. 파일은 지워지지 않아요.")
        }
    }
}

private struct LeftoverRow: View {
    @Environment(AppStore.self) private var store
    let item: LeftoverProgram
    let stopping: Bool
    let disabled: Bool
    let onStop: () -> Void
    @State private var expanded = false
    var body: some View {
        let _ = followRelativeTimes(nil)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(LeftoverText.name(item)).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                    Text([owner, LeftoverText.detail(item, now: Date())].compactMap { $0 }.joined(separator: " · "))
                        .font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit().fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                Button(action: onStop) { if stopping { ProgressView().controlSize(.small) } else { Text(String(localized: "program.stop", defaultValue: "끄기")) } }
                    .ceSecondaryButton().controlSize(.small).fixedSize().disabled(disabled)
            }
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.command).font(CEFont.mono).foregroundStyle(CE.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    if !item.ports.isEmpty { Text("포트 \(item.ports.map(String.init).joined(separator: ", "))").font(CEFont.meta).foregroundStyle(CE.ink2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
            } label: {
                Text("자세히").font(CEFont.meta).foregroundStyle(CE.ink2).frame(minHeight: isMac ? 20 : 44, alignment: .leading)
            }
        }
        .padding(.vertical, 8)
    }
    /// 프로젝트 이름. 지금 고른 프로젝트의 팀장이면 그 이름도.
    private var owner: String? {
        let project = store.projects.first { $0.id == item.projectId }?.name
        let member = store.members.first { $0.id == item.memberId }.map { store.displayName($0) }
        let text = [project, member].compactMap { $0 }.joined(separator: " · ")
        return text.isEmpty ? nil : text
    }
}
