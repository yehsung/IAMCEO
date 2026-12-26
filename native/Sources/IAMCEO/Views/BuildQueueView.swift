import SwiftUI

// 0.4.0 빌드 줄: 무거운 빌드(swift build, xcodebuild, gradle 등)를 이 Mac 전체에서 차례로 돌린다.
// 팀원 상세의 한 줄과 누르면 뜨는 줄 화면, 설정 › 일반의 스위치.

enum BuildQueueText {
    /// '빌드 차례 기다리는 중 · 앞에 1개 · 3분째'
    static func waiting(ahead: Int, since: String, reason: BuildWaitReason? = nil, now: Date = Date()) -> String {
        let why: String? = switch reason {
        case .alone: String(localized: "혼자 돌려야 하는 작업이 끝나기를 기다리는 중")
        case .memory: String(localized: "Mac 메모리에 여유가 생기기를 기다리는 중")
        case .disk: String(localized: "Mac 저장 공간이 부족해 빌드 차례 기다리는 중")
        case .busy: String(localized: "Mac이 바빠 잠시 기다리는 중")
        case nil: nil
        }
        let base = why ?? (ahead > 0 ? String(localized: "빌드 차례 기다리는 중 · 앞에 \(ahead)개") : String(localized: "빌드 차례 기다리는 중"))
        return ChatReplyBoard.elapsed(base, since: since, now: now)
    }
    /// 먼저 하게 할 수 있는가: 줄에 남아 있고 맨 앞이 아니다.
    static func canSkip(_ entry: BuildQueueEntry, in queue: BuildQueueState) -> Bool {
        queue.waiting.first.map { $0.ticket != entry.ticket } ?? false
    }
}

/// 팀원 상세의 '빌드' 줄.
struct BuildWaitLine: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    let memberID: String
    let wait: MemberBuildWait
    @State private var open = false

    var body: some View {
        let _ = followRelativeTimes(store, visible: tabVisible)
        Button { open = true } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(BuildQueueText.waiting(ahead: wait.ahead, since: wait.since, reason: wait.reason)).foregroundStyle(CE.ink).monospacedDigit()
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
        }
        .buttonStyle(.plain)
        .accessibilityHint("빌드 순서 보기")
        .sheet(isPresented: $open) { BuildQueueSheet(memberID: memberID) }
    }
}

/// 지금 도는 빌드와 기다리는 빌드. 열려 있는 동안 5초마다 다시 읽는다.
struct BuildQueueSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let memberID: String
    @State private var queue: BuildQueueState?
    @State private var error: String?
    @State private var busy: String?

    var body: some View {
        CESheet(String(localized: "빌드 순서"), subtitle: String(localized: "이 Mac에서 도는 무거운 빌드"), icon: "hammer", width: 480) {
            VStack(alignment: .leading, spacing: 16) {
                if let queue {
                    if queue.running.isEmpty && queue.waiting.isEmpty {
                        Text("지금은 도는 빌드도, 기다리는 빌드도 없어요.").font(CEFont.body).foregroundStyle(CE.ink2)
                    }
                    if !queue.running.isEmpty { section(String(localized: "빌드하는 중"), queue.running, in: queue, waiting: false) }
                    if !queue.waiting.isEmpty { section(String(localized: "기다리는 중"), queue.waiting, in: queue, waiting: true) }
                } else if error == nil {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                }
                if let error { ErrorLine(text: error) }
            }
        } footer: {
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .task {
            while !Task.isCancelled {
                if busy == nil { await load() }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            }
        }
    }

    private func section(_ title: String, _ entries: [BuildQueueEntry], in queue: BuildQueueState, waiting: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(CEFont.section).foregroundStyle(CE.ink3).accessibilityAddTraits(.isHeader)
            ForEach(entries) { entry in
                BuildQueueRow(entry: entry, highlighted: entry.memberId == memberID,
                              busy: busy == entry.ticket, disabled: busy != nil || !store.uiCanWrite,
                              onSkip: waiting && BuildQueueText.canSkip(entry, in: queue) ? { skip(entry) } : nil)
            }
        }
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            let latest = try await api.buildQueue()
            if busy == nil { queue = latest; error = nil }
        } catch { if !Task.isCancelled { self.error = friendlyLoadError(error, what: "빌드 순서", verb: "확인하지") } }
    }

    private func skip(_ entry: BuildQueueEntry) {
        guard busy == nil else { return }
        busy = entry.ticket; error = nil
        Task {
            let result = await store.mutate("build-queue", refreshAfter: false) { api in try await api.skipBuildQueue(ticket: entry.ticket) }
            busy = nil
            if let result { queue = result } else {
                error = store.errorMessage.map(friendlyError) ?? String(localized: "보낸 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.")
            }
        }
    }
}

private struct BuildQueueRow: View {
    @Environment(AppStore.self) private var store
    let entry: BuildQueueEntry
    let highlighted: Bool
    let busy: Bool
    let disabled: Bool
    var onSkip: (() -> Void)?

    var body: some View {
        let _ = followRelativeTimes(store)
        let member = store.members.first { $0.id == entry.memberId }
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(member.map { store.displayName($0) } ?? String(localized: "다른 프로젝트의 팀원"))
                    .font(CEFont.rowTitle.weight(highlighted ? .semibold : .regular)).foregroundStyle(CE.ink).lineLimit(1)
                Text(ChatReplyBoard.elapsed(entry.label, since: entry.since, now: Date()))
                    .font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if let onSkip {
                Button(action: onSkip) { if busy { ProgressView().controlSize(.small) } else { Text("먼저 하게 하기") } }
                    .ceSecondaryButton().controlSize(.small).fixedSize().disabled(disabled)
            }
        }
        .frame(minHeight: 44)
    }
}

/// 설정 › 일반의 묶음. 누르면 바로 저장한다(다른 설정의 저장 막대와 따로). 능력 값이 없는 서버면 그리지 않는다.
struct BuildQueueGroup: View {
    @Environment(AppStore.self) private var store
    let editable: Bool
    @State private var queue: BuildQueueState?
    @State private var saving = false
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        content.task(id: store.serverFeatures.buildQueue && !store.isDemo ? store.api.map { ObjectIdentifier($0) } : nil) { await load() }
    }

    @ViewBuilder private var content: some View {
        if store.serverFeatures.buildQueue, !store.isDemo {
            SettingsGroup(store.serverIsThisMac ? String(localized: "이 Mac") : String(localized: "place.connected_mac", defaultValue: "연결된 Mac"),
                          footnote: error ?? String(localized: "여러 팀이 동시에 빌드해 Mac이 느려지고 휴대폰 연결이 끊기는 것을 막아요. 이 Mac의 모든 프로젝트에 적용돼요."),
                          footnoteTone: error == nil ? CE.ink2 : CE.danger, accessory: {
                SettingsRefreshButton(label: String(localized: "빌드 설정 다시 확인"), busy: loading) { Task { await load() } }.disabled(loading || saving)
            }) {
                rows.disabled(!editable || saving || loading || queue == nil)
            }
        }
    }
    /// 읽는 중이거나 읽지 못한 동안에는 줄만 잠근다. 다시 확인은 눌려야 한다.
    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsRow(String(localized: "무거운 빌드를 차례로 돌리기")) {
                Toggle("무거운 빌드를 차례로 돌리기", isOn: Binding(get: { queue?.enabled ?? false }, set: { save(BuildQueuePatch(enabled: $0)) }))
                    .labelsHidden().settingsSwitch()
            }
            if let queue, queue.enabled {
                RowDivider(inset: 0)
                SettingsRow(String(localized: "한꺼번에 돌릴 빌드")) {
                    SettingsSegments(options: (queue.auto == nil ? [] : [SettingsSegments.Option(id: "auto", title: String(localized: "자동"))])
                                        + (1...3).map { SettingsSegments.Option(id: "\($0)", title: String(localized: "\($0)개")) },
                                     selection: queue.auto == true ? "auto" : "\(queue.slots)", label: String(localized: "한꺼번에 돌릴 빌드")) { picked in
                        if picked == "auto" { save(BuildQueuePatch(auto: true)) }
                        else if let slots = Int(picked) { save(BuildQueuePatch(slots: slots)) }
                    }
                    .fixedSize()
                }
            }
        }
    }

    private func load() async {
        guard store.serverFeatures.buildQueue, !store.isDemo, let api = store.api else { queue = nil; return }
        loading = true
        defer { loading = false }
        do { queue = try await api.buildQueue(); error = nil }
        catch { if !Task.isCancelled { self.error = friendlyLoadError(error, what: "빌드 순서", verb: "확인하지") } }
    }

    private func save(_ patch: BuildQueuePatch) {
        guard !saving, let before = queue else { return }
        saving = true; error = nil
        if let enabled = patch.enabled { queue?.enabled = enabled }
        if let slots = patch.slots { queue?.slots = slots; if queue?.auto != nil { queue?.auto = false } }
        if let auto = patch.auto { queue?.auto = auto }
        Task {
            let result = await store.mutate("build-queue", refreshAfter: false) { api in try await api.setBuildQueue(patch) }
            saving = false
            queue = result ?? before
            if result == nil { error = store.errorMessage.map(friendlyError) ?? String(localized: "저장하지 못했습니다.") }
        }
    }
}
