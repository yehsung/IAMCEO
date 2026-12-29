import SwiftUI
import Observation

/// App-scoped result survives dismissal of the sheet and never replays a creation request.
@MainActor @Observable
final class ProjectCreationNotice {
    enum Outcome: Sendable, Equatable {
        case created(String), partial(String, String), failed(String), hostChanged
    }
    static let shared = ProjectCreationNotice()
    private(set) var id: UUID?
    private(set) var namespace = ""
    private(set) var projectID: String?
    private(set) var message: String?
    private(set) var running = false
    private(set) var failed = false

    func begin(id: UUID, namespace: String) {
        self.id = id; self.namespace = namespace; projectID = nil
        message = String(localized: "프로젝트를 만드는 중입니다. 창을 닫아도 계속됩니다."); running = true; failed = false
    }
    func finish(id: UUID? = nil, projectID: String?, message: String, failed: Bool = false) {
        guard id == nil || id == self.id else { return }
        self.projectID = projectID; self.message = message; self.failed = failed; running = false
    }
    func clear() { message = nil }

    static func scope(_ store: AppStore) -> String { store.writeNamespace + ":" + (store.serverID ?? "") }

    func create(store: AppStore, name: String, cwd: String, provider: String?, trustFolder: Bool = false, secretaryCLI: String? = nil) async -> Outcome {
        guard !running, !store.pendingActions.contains("create-project") else { return .failed(String(localized: "이미 프로젝트를 만드는 중입니다.")) }
        let namespace = Self.scope(store), id = UUID(), before = Set(store.projects.map(\.id))
        begin(id: id, namespace: namespace)
        let accepted = await store.createProject(name: name, cwd: cwd, goal: "", provider: provider, trustFolder: trustFolder, secretaryCLI: secretaryCLI)
        guard namespace == Self.scope(store) else {
            finish(id: id, projectID: nil, message: String(localized: "연결이 바뀌었습니다. 원래 Mac에 연결해 만들기 결과를 확인해 주세요."), failed: true)
            return .hostChanged
        }
        if accepted, let project = store.selectedProjectID {
            finish(id: id, projectID: project, message: store.serverSecretaryAlways ? String(localized: "프로젝트를 만들었습니다. 비서에게 첫 일을 맡겨 보세요.")
                                                                                     : String(localized: "프로젝트를 만들었습니다. 총괄에게 첫 일을 맡겨 보세요."))
            return .created(project)
        }
        let message = store.errorMessage.map(friendlyError) ?? String(localized: "프로젝트를 만들지 못했습니다.")
        await store.refresh()
        guard namespace == Self.scope(store) else {
            finish(id: id, projectID: nil, message: String(localized: "연결이 바뀌었습니다. 원래 Mac에 연결해 만들기 결과를 확인해 주세요."), failed: true)
            return .hostChanged
        }
        // The server canonicalizes ~ and symlinks; the returned cwd need not equal the typed path.
        let matches = store.projects.filter { !before.contains($0.id) && $0.name == name }
        if matches.count == 1, let project = matches.first {
            finish(id: id, projectID: project.id, message: message, failed: true)
            return .partial(project.id, message)
        }
        finish(id: id, projectID: nil, message: message, failed: true)
        return .failed(message)
    }

    @discardableResult static func openProject(_ id: String, store: AppStore, router: Router) async -> Bool {
        let namespace = scope(store), navigation = router.navigationRevision
        if store.selectedProjectID != id { await store.selectProject(id: id) }
        guard namespace == scope(store), router.navigationRevision == navigation else { return false }
        guard store.selectedProjectID == id, store.stateProjectID == id else {
            router.navigationNotice = String(localized: "프로젝트를 열지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.")
            return false
        }
        router.move { router.openChat(nil); router.focusComposer &+= 1 }
        if shared.projectID == id && shared.namespace == namespace { shared.clear() }
        return true
    }
}

/// Every entry point uses the same store mutation, including its persisted uncertain-result guard.
struct ProjectManageView: View {
    let selection: ProjectManagementSelection
    var onOpen: (() -> Void)? = nil
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: ProjectState?
    @State private var name = ""
    @State private var cwd = ""
    @State private var loaded = false
    @State private var loading = false
    @State private var working = false
    @State private var error: String?
    /// 0.5.0: 메인 컴퓨터가 GitHub 에 로그인되어 있지 않아 'GitHub 연결'을 켜지 못했다.
    @State private var needsGitHub = false
    /// 로그인이 없어 일하는 방식을 저장하지 못한 까닭. 다른 까닭(error)과 따로 두어, 연결하면 이것만 지운다.
    @State private var gitHubError: String?
    @State private var gitHubConnected = false
    @State private var succeeded = false
    @State private var namespace = ""
    @State private var showFolderPicker = false
    @State private var showManualPath = false
    /// 0.2.13: AI 팀에 싣는 개인 도구. 불러온 값(base)과 고친 값. 옛 서버면 둘 다 nil 이다.
    @State private var toolsBase: MemberTools?
    @State private var tools: MemberTools?
    /// 비서 설정. 불러온 값(base)과 고친 값. 본사이거나 비서가 없는 옛 서버면 둘 다 nil 이다.
    @State private var secretaryBase: SecretaryModeSetting?
    @State private var secretaryAI: SecretaryAIPick?
    @State private var secretary: SecretaryModeSetting?
    /// 0.4.0: 대표가 'AI' 칸을 직접 눌렀는가. 아니면 칸의 값은 서버가 고르거나 자리만 채운 것이다.
    @State private var secretaryAIChosen = false
    /// 0.4.0: 비서 설정을 읽는 중. 고른 적이 없으면 서버가 AI 로그인을 확인하느라 몇 초 걸릴 수 있어, 다른 칸과 저장은 막지 않고 이 줄만 기다린다.
    @State private var loadingSecretary = false
    @State private var pickingCharacter = false
    @State private var loginTarget: CLILoginTarget?
    /// 팀장별 작업 폴더의 상태(Project.worktrees·worktreesOff). 나누지 않는 프로젝트·옛 서버·본사·샘플이면 nil 이다.
    @State private var worktreeInfo: ProjectWorktrees?
    @State private var worktreesOff: WorktreesOff?
    /// 예전에 켜 둔 '묻지 않고 합치기'의 고친 값. 켜져 있지 않으면 nil 이다(줄이 없다).
    @State private var mergesFreely: Bool?
    /// 작업본 목록(A3)의 상태와 보관하고 치우기.
    @State private var worktreeList = WorktreeListModel()
    /// 0.4.0 프로젝트마다 고르는 기능. 불러온 값(base)과 고친 값. 서버가 아는 기능이 없거나 본사·샘플이면 둘 다 nil 이다(묶음이 없다).
    @State private var flowBase: ProjectFlow?
    @State private var flow: ProjectFlow?
    @State private var changes = ChangesSummary()
    @FocusState private var nameFocused: Bool
    @FocusState private var cwdFocused: Bool

    private var project: Project? {
        store.archivedProjects.first { $0.id == selection.projectID } ?? snapshot?.project
    }
    private var checking: Bool { store.projectResults[selection.projectID] == .checking }
    private var editable: Bool {
        !store.isDemo && store.connectionStatus == .connected && !store.isRevalidating
            && store.writeNamespace == namespace && !working && !loading && !checking && loaded
            && !store.pendingActions.contains("project:\(selection.projectID)")
    }
    private var blockers: [(String, String, Destination)] {
        guard let snapshot else { return [] }
        var rows: [(String, String, Destination)] = []
        // 0.2.7: 서브에이전트만 일하는 팀장도 일하는 팀원이다(서버도 그 작업을 죽이는 보관을 거절한다).
        let working = snapshot.members.filter { $0.presentedStatus == "working" }
        let blocked = snapshot.members.filter { $0.status == "blocked" }
        let decisions = snapshot.decisions.filter { $0.status == "open" }
        let todos = snapshot.todos.filter { !$0.done }
        if !working.isEmpty { rows.append((String(localized: "일하는 팀원 \(working.count)명"), working.map(\.name).joined(separator: ", "), .team)) }
        if !blocked.isEmpty { rows.append((String(localized: "승인을 기다리는 팀원 \(blocked.count)명"), blocked.map(\.name).joined(separator: ", "), .team)) }
        if !decisions.isEmpty { rows.append((String(localized: "열린 결재 \(decisions.count)건"), decisions.map(\.title).joined(separator: ", "), .inbox)) }
        if !todos.isEmpty { rows.append((String(localized: "미완료 할 일 \(todos.count)건"), todos.map(\.title).joined(separator: ", "), .home)) }
        return rows
    }
    private var title: String {
        switch selection.mode {
        case .rename: String(localized: "프로젝트 이름 바꾸기")
        case .settings: String(localized: "프로젝트 설정")
        case .archive: String(localized: "프로젝트를 보관할까요?")
        case .restore: String(localized: "프로젝트 꺼내기")
        }
    }
    private var icon: String {
        switch selection.mode {
        case .rename: "pencil"
        case .settings: "slider.horizontal.3"
        case .archive: "archivebox"
        case .restore: "tray.and.arrow.up"
        }
    }
    /// Which project, under the title (the name field already shows it while renaming or editing settings).
    private var subtitle: String? {
        guard selection.mode == .archive || selection.mode == .restore else { return nil }
        let current = project?.name ?? name
        return current.isEmpty ? nil : current
    }
    private var actionTitle: String {
        switch selection.mode {
        case .rename, .settings: working ? String(localized: "저장하는 중…") : String(localized: "저장")
        case .archive: working ? String(localized: "보관하는 중…") : String(localized: "보관")
        case .restore: working ? String(localized: "꺼내는 중…") : String(localized: "꺼내기")
        }
    }
    private var canSubmit: Bool {
        guard editable, !succeeded else { return false }
        if selection.mode == .archive { return snapshot != nil && blockers.isEmpty && project?.isHq != true && selection.projectID != "hq" }
        if selection.mode == .restore { return project?.archived == true }
        return !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && (selection.mode != .settings || !cwd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        // While a change is being sent the sheet stays: the round close (and Esc) does nothing, as 취소 is disabled.
        CESheet(title, subtitle: subtitle, icon: icon, width: 500, onClose: { if !working { dismiss() } }) {
            VStack(alignment: .leading, spacing: 14) {
                if loading {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("확인하는 중입니다").font(CEFont.note).foregroundStyle(CE.ink2)
                    }
                }
                if store.isDemo { InlineNotice(tone: .accent, icon: "eye", title: String(localized: "샘플에서는 프로젝트 이름을 바꾸거나 보관할 수 없습니다")) }
                switch selection.mode {
                case .rename: form
                case .settings: form; changesField; ProgramsField(projectID: selection.projectID); GitHubField(projectID: selection.projectID)
                case .archive: archiveBody
                case .restore:
                    explanation(String(localized: "프로젝트 목록에 다시 표시합니다. 보관 때문에 멈춘 전달이 있으면 기존 지시가 이어질 수 있습니다.")
                                + (store.serverSecretaryAlways ? " " + String(localized: "꺼내면 비서가 함께 준비돼요.") : ""))
                }
                if let error {
                    // Archive: a failed check (or a refused archive) is retried right here; the footer stays 취소 + 보관.
                    if selection.mode == .archive && blockers.isEmpty {
                        InlineNotice(tone: .danger, title: error, actionTitle: String(localized: "다시 확인"), action: recheck,
                                     actionDisabled: !canRecheck)
                    } else {
                        InlineNotice(tone: .danger, title: error)
                    }
                }
                if let gitHubError { InlineNotice(tone: .danger, title: gitHubError) }
                if needsGitHub, store.offersGitHubConnect {
                    GitHubConnectBox(place: "settings.flow", showsTitle: true) { gitHubError = nil; gitHubConnected = true }
                    if gitHubConnected { InlineNotice(icon: "square.and.arrow.down", title: String(localized: "설정은 아직 저장되지 않았어요. ‘저장’을 다시 눌러 주세요.")) }
                }
                if checking {
                    InlineNotice(title: String(localized: "변경 결과를 확인 중입니다"), detail: String(localized: "같은 요청은 다시 보내지 않습니다."), actionTitle: String(localized: "결과 확인"), action: {
                        Task { await store.recheckProject(id: selection.projectID) }
                    })
                    // 응답을 잃은 변경이 끝내 반영되지 않았을 때 직접 푸는 출구. 5분이 지나면 저절로도 풀린다.
                    Button("확인을 그만두고 지금 서버 상태로 계속하기") { store.discardProjectChange(id: selection.projectID) }
                        .ceGhostButton().controlSize(.small)
                }
                if succeeded {
                    InlineNotice(tone: .success, icon: "checkmark.circle", title: selection.mode == .restore ? String(localized: "프로젝트를 보관함에서 꺼냈습니다") : String(localized: "저장했습니다"))
                }
            }
        } footer: {
            Button(succeeded ? "닫기" : "취소") { dismiss() }.ceSecondaryButton().disabled(working)
            if succeeded && selection.mode == .restore {
                Button("프로젝트 열기") { openRestored() }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
            } else {
                Button(actionTitle) { Task { await submit() } }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSubmit)
            }
        }
        .interactiveDismissDisabled(working)
        .sheet(isPresented: $showFolderPicker) {
            FolderPickerView(initialPath: cwd.isEmpty ? nil : cwd) { cwd = $0 }
        }
        .task {
            namespace = store.writeNamespace
            await load()
            if selection.mode == .settings, loaded { await changes.load(store, target: ChangesTarget(projectID: selection.projectID)) }
        }
        .task(id: loaded) { if loaded { await loadSecretary() } }
        // 작업 폴더 목록은 쓰는 중인 프로젝트에서만 읽는다(서버가 git 을 불러 몇 초 걸릴 수 있다).
        .task(id: worktreeInfo != nil) {
            guard selection.mode == .settings, worktreeInfo != nil else { return }
            await worktreeList.load(store.api, projectID: selection.projectID)
        }
        .onChange(of: loaded) { _, ready in
            if ready && selection.mode == .rename { nameFocused = true }
        }
        .onChange(of: store.writeNamespace) { _, _ in dismiss() }
    }

    // MARK: Pieces

    /// 이름 (and 폴더 in settings), straight on the sheet: no card inside a popup. The same labelled fields as the
    /// new-project sheet (web .field / .input, accent ring on the focused one).
    private var form: some View {
        VStack(alignment: .leading, spacing: 14) {
            SetupField(String(localized: "이름")) {
                TextField("프로젝트 이름", text: $name)
                    .labelsHidden()
                    .font(SetupFont.input)
                    .focused($nameFocused)
                    .onSubmit { Task { await submit() } }
                    .ceField(focused: nameFocused)
            }
            if selection.mode == .settings {
                SetupField(String(localized: "폴더"), hint: String(localized: "새로 뜨는 세션부터 적용됩니다.")) {
                    HStack {
                        Text(cwd).font(CEFont.mono).lineLimit(2).textSelection(.enabled)
                        Spacer()
                        Button("폴더 고르기…") { showFolderPicker = true }.ceSecondaryButton()
                    }
                    DisclosureGroup("경로 직접 입력", isExpanded: $showManualPath) {
                    TextField("폴더", text: $cwd)
                        .labelsHidden()
                        .font(SetupFont.codeInput)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .focused($cwdFocused)
                        .ceField(focused: cwdFocused)
                    }
                }
                // 비서가 쓸 AI 와 모습(본사면 줄이 없다). 비서가 없는 옛 서버면 그 자리에 할 일 한 줄.
                if secretary != nil { secretaryField } else if loadingSecretary { secretaryLoadingField } else if needsServerUpdate { secretaryUpdateField }
                // 팀장별 작업 폴더: 0.4.0 부터 저절로 나누므로 상태만 보인다. 불러오기 전·보관함·본사·옛 서버면 줄이 없다.
                if loaded, snapshot?.project.isHq == false {
                    WorktreeStatusField(info: worktreeInfo, off: worktreesOff, always: store.serverFeatures.worktreesAlways,
                                        mergesFreely: mergesFreely.map { value in Binding(get: { value }, set: { mergesFreely = $0 }) },
                                        asksToCommit: flow?.commitWithoutAsking == false)
                }
                if let worktreeInfo {
                    WorktreeListSection(model: worktreeList, projectID: selection.projectID, members: snapshot?.members ?? [],
                                        canAct: editable && !succeeded, writable: worktreeInfo.writable)
                }
                if flow != nil, ProjectFlowField.offered(store.serverFeatures) { ProjectFlowField(flow: Binding(get: { flow ?? ProjectFlow() }, set: { flow = $0 })) }
                // 0.2.13: 대화로 남긴 상시 규칙(몇 개인지와 보기). 옛 서버면 줄이 없다.
                if !store.isDemo { ProjectRulesField(projectID: selection.projectID) }
                if tools != nil { memberToolsField }
            }
        }
        .disabled(!editable || succeeded)
    }

    /// 0.4.0: 이 프로젝트의 바뀐 파일. 보기만 하는 줄이라 설정이 잠겨도 열린다. git 저장소가 아니거나 옛 서버면 없다.
    @ViewBuilder private var changesField: some View {
        if store.serverFeatures.changes, let text = changes.text {
            SetupField(String(localized: "바뀐 파일")) {
                ChangesSummaryLink(text: text, target: ChangesTarget(projectID: selection.projectID), members: snapshot?.members ?? []).font(CEFont.body)
            }
        }
    }

    /// 0.2.13: Claude 총괄·팀장이 매 호출 읽는 도구 목록을 줄인다(12-11 실측: 개인 도구가 호출마다 2~3만 토큰). 저장하면 쉬는 Claude 세션부터 같은 대화로 다시 연다.
    private var memberToolsField: some View {
        SetupField(String(localized: "AI 팀에 싣는 개인 도구"),
                   hint: store.serverSecretaryAlways || secretary?.enabled ?? (project?.secretaryMode != nil)
                       ? String(localized: "끄면 PM·팀장이 매번 읽는 도구 목록이 줄어 토큰을 아낍니다. 저장하면 쉬는 Claude 세션부터 같은 대화로 다시 엽니다.")
                       : String(localized: "끄면 총괄·팀장이 매번 읽는 도구 목록이 줄어 토큰을 아낍니다. 저장하면 쉬는 Claude 세션부터 같은 대화로 다시 엽니다.")) {
            VStack(alignment: .leading, spacing: 10) {
                toolToggle(String(localized: "claude.ai 커넥터"), detail: String(localized: "Gmail·캘린더·Drive·Higgsfield 등"), on: \.connectors)
                toolToggle(String(localized: "MCP 플러그인"), detail: String(localized: "Vercel 등 MCP 서버를 띄우는 Claude 플러그인"), on: \.plugins)
            }
        }
    }

    /// 비서 설정을 보일 프로젝트인가. 새 서버면 모든 프로젝트이고, 옛 서버면 비서를 이미 쓰던 프로젝트뿐이다.
    private var hasSecretary: Bool {
        guard let project, !project.isHq, store.serverSecretaryMode else { return false }
        return store.serverSecretaryAlways || project.secretaryMode != nil
    }
    /// 비서가 없는 옛 서버의 프로젝트: 켜는 스위치 대신 할 일을 한 줄로 알린다.
    private var needsServerUpdate: Bool {
        guard let project, !project.isHq else { return false }
        return SecretaryServerNotice.old(store) && project.secretaryMode == nil
    }
    private var secretaryUpdateField: some View {
        SetupField(String(localized: "비서")) {
            VStack(alignment: .leading, spacing: 8) {
                Text(SecretaryServerNotice.text).font(SetupFont.hint).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                Link("업데이트 방법", destination: SecretaryServerNotice.guide).font(CEFont.note.weight(.semibold)).tint(CE.accent)
                    .frame(minHeight: isMac ? nil : 44)
            }
        }
    }

    private var secretaryLoadingField: some View {
        SetupField(String(localized: "비서")) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("확인하는 중입니다").font(SetupFont.hint).foregroundStyle(CE.ink2)
            }
        }
    }

    /// 비서의 모습, 쓰는 AI, 먼저 말 걸기, 커밋 묻기. 비서는 늘 있으므로 켜고 끄는 스위치는 없다(0.4.0).
    private var secretaryField: some View {
        let cli = secretary?.cli ?? RankSettingsCLI.gemini.rawValue
        let offered = store.offeredCLIs.map(\.rawValue)
        let choices = offered.contains(cli) ? offered : offered + [cli]
        let flowBinding = Binding(get: { flow ?? ProjectFlow() }, set: { flow = $0 })
        return SetupField(String(localized: "비서")) {
            VStack(alignment: .leading, spacing: 12) {
                if store.serverSecretaryCharacters, let summary = store.projects.first(where: { $0.id == selection.projectID }),
                   let character = store.secretaryCharacter(of: summary) {
                    HStack(spacing: 12) {
                        SecretaryAvatar(character: character, size: 44)
                        Text(character.title).font(SetupFont.value).foregroundStyle(CE.ink)
                        Spacer(minLength: 0)
                        Button("캐릭터 고르기…") { pickingCharacter = true }.ceSecondaryButton().controlSize(.small)
                    }
                    #if os(iOS)
                    .navigationDestination(isPresented: $pickingCharacter) { SecretaryCharacterPage(projectID: selection.projectID) }
                    #if DEBUG
                    .task { if LaunchOptions.demo, CommandLine.arguments.contains("--pick-character") { try? await Task.sleep(for: .seconds(1)); pickingCharacter = true } }
                    #endif
                    #else
                    .sheet(isPresented: $pickingCharacter) { SecretaryCharacterSheet(projectID: selection.projectID) }
                    #endif
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("비서가 쓸 AI").font(SetupFont.label).foregroundStyle(CE.ink2)
                    // 새 프로젝트 창의 'PM이 쓸 AI'와 같은 칸. 칸에는 짧은 이름만 둔다.
                    SettingsSegments(options: choices.map { SettingsSegments.Option(id: $0, title: providerName($0)) },
                                     selection: cli, label: String(localized: "비서가 쓸 AI"), fill: true) { secretary?.cli = $0; secretaryAIChosen = true }
                    if store.cliMissing(cli) {
                        secretaryHint(SecretarySaveText.missingCLI(cli), CE.attention)
                    } else if store.serverSecretaryAlways, CLIInstall.signedOut(cli, runtime: store.runtime) {
                        // 저장을 눌러 거절당하기 전에 알리고, 그 자리에서 로그인하게 한다(새 프로젝트 창과 같은 글).
                        secretaryHint(SecretarySaveText.signedOut(cli), CE.attention)
                        Button("로그인") { loginTarget = CLILoginTarget(cli: cli) }.ceSecondaryButton().controlSize(.small)
                            .disabled(store.connectionStatus != .connected)
                    } else if let setup = snapshot?.project.secretary?.setup, store.serverSecretaryAlways, setup.blocks, setup.cli == cli {
                        // 비서가 답할 수 없는 까닭. 할 일은 비서 대화의 카드에 있다.
                        secretaryHint(SecretarySetupText.title(setup), CE.attention)
                    } else if store.serverFeatures.secretaryAutoSwitch, let ai = snapshot?.project.secretary?.aiSwitch, ai.known, ai.from == cli, let to = ai.borrowed {
                        // 0.5.0: 고른 것은 원래 AI 인데 지금은 다른 AI 가 답한다.
                        secretaryHint(SecretaryAiSwitchText.settingsHint(from: ai.from, to: to), CE.ink2)
                    } else if let note = secretaryAI?.note(selected: cli) {
                        // 아직 고르지 않은 프로젝트면 왜 이 AI 가 골라져 있는지, 쓸 수 있는 AI 가 없으면 무엇을 할지.
                        secretaryHint(note, secretaryAI?.cli == nil ? CE.attention : CE.ink2)
                    }
                    // 바꾸려는 AI: 저장하기 전에 대화가 어디로 가는지 알린다.
                    if cli != secretaryBase?.cli { secretaryHint(SecretarySetupText.sends(cli), CE.ink2) }
                }
                .sheet(item: $loginTarget, onDismiss: { Task { await store.readDiagnostics() } }) { CLILoginSheet(cli: $0.cli) }
                if flow != nil, FirstTalkRows.offered(store.serverFeatures) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(FirstTalkRows.title).font(SetupFont.label).foregroundStyle(CE.ink2)
                        FirstTalkRows(flow: flowBinding, settings: true)
                    }
                }
                if flow != nil, store.serverSecretaryAlways {
                    Toggle(isOn: flowBinding.commitWithoutAsking) {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("묻지 않고 커밋하기").font(SetupFont.value).foregroundStyle(CE.ink)
                                // 끄면 끝난 일을 합칠 때도 늘 묻는다. 예전에 켜 둔 '묻지 않고 합치기'가 살아 있으면 합치기는 그쪽을 따른다.
                                secretaryHint(mergesFreely == true ? String(localized: "끄면 커밋하기 전에 먼저 물어봐요. 자기 작업 폴더에서 일하는 팀장은 묻지 않아요.")
                                    : String(localized: "끄면 커밋할 때와 끝난 일을 프로젝트에 합칠 때 늘 먼저 물어봐요. 자기 작업 폴더 안에서는 묻지 않고 커밋해요."), CE.ink2)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                    .settingsSwitch()
                }
            }
        }
    }
    private func secretaryHint(_ text: String, _ color: Color) -> some View {
        Text(text).font(SetupFont.hint).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }

    /// '묻지 않고 합치기'를 껐을 때만 보낸다. 같은 값을 다시 보내도 결과가 같아 응답을 잃었을 때 다시 눌러도 된다.
    /// 성공이면 nil, 실패면 서버가 준 까닭(쓰기 서버가 아님 등, 없으면 빈 글)이다.
    private func saveMergeAsking() async -> String? {
        guard mergesFreely == false, let info = worktreeInfo, info.pmMayMerge else { return nil }
        guard let api = store.api else { return "" }
        do {
            worktreeInfo = try await api.setWorktreeMode(projectID: selection.projectID, mode: WorktreeModeRequest(enabled: info.enabled, pmMayMerge: false)).project.worktrees
            return nil
        } catch let failure as APIError where failure.status != 0 {
            return friendlyError(failure.message, code: failure.code)
        } catch { return "" }
    }

    /// 0.4.0: 바뀐 칸만 보낸다. 성공이면 nil, 실패면 서버가 준 까닭(GitHub 에 연결할 수 없음 등, 없으면 빈 글)이다.
    private func saveFlow() async -> String? {
        guard let flow, let flowBase, flow != flowBase else { return nil }
        guard let api = store.api else { return "" }
        do {
            let saved = try await api.setProjectFlow(projectID: selection.projectID, patch: ProjectFlowPatch(from: flowBase, to: flow)).flow
            self.flowBase = saved; self.flow = saved
            return nil
        } catch let failure as APIError where failure.status != 0 {
            // 켜지 못한 까닭이 로그인이면 바로 연결할 수 있게 한다. 저장소 권한이나 origin 이 까닭이면 목록은 보이므로 여기 걸리지 않는다.
            if failure.code == "github_not_ready", store.offersGitHubConnect, let list = try? await api.githubRepositories() { needsGitHub = list.problem == .signedOut }
            return friendlyError(failure.message, code: failure.code)
        } catch { return "" }
    }

    /// 바꾼 것이 있을 때만 보낸다. 같은 값을 다시 보내도 결과가 같아 응답을 잃었을 때 다시 눌러도 된다.
    /// 성공이면 nil, 실패면 서버가 준 까닭(비서가 일하는 중 등, 없으면 빈 글)이다.
    private func saveSecretary() async -> (reason: String, code: String?)? {
        guard let secretary, let secretaryBase, secretary != secretaryBase else { return nil }
        guard let api = store.api else { return ("", nil) }
        do {
            let result = try await api.setSecretaryAI(projectID: selection.projectID, cli: SecretaryAIPick.requested(secretary.cli, pick: secretaryAI, chosen: secretaryAIChosen))
            self.secretaryBase = result.mode; self.secretary = result.mode; self.secretaryAI = result.ai; secretaryAIChosen = false
            return nil
        } catch let failure as APIError where failure.status != 0 {
            // 쓸 수 있는 AI 가 없다고 거절됐거나, 그사이 서버가 새 버전으로 바뀌었다. 지금 상태를 다시 읽어 안내를 맞춘다.
            let upgraded = await store.settleSecretaryRefusal(failure)
            if failure.code == "secretary_no_ai" || upgraded != nil, let current = try? await api.secretaryMode(projectID: selection.projectID),
               namespace == store.writeNamespace, current.project.id == selection.projectID {
                self.secretaryBase = current.mode; self.secretaryAI = current.ai
                self.secretary = SecretaryAIPick.refreshed(secretary, with: current.mode, chosen: secretaryAIChosen)
            }
            // 서버가 방금 계정을 읽고 거절했다. 그 답을 받아 와야 비서 칸에 로그인 단추가 뜬다.
            if failure.code == SecretarySaveText.notReady { await store.readDiagnostics() }
            return (upgraded ?? friendlyError(failure.message, code: failure.code), failure.code)
        } catch { return ("", nil) }
    }

    private func toolToggle(_ title: String, detail: String, on key: WritableKeyPath<MemberTools, Bool>) -> some View {
        // Mac 의 스위치는 이름 바로 뒤에 붙는다: 이름 쪽을 늘려 스위치를 오른쪽 끝(폴더 고르기·보기 단추 줄)에 맞춘다.
        Toggle(isOn: Binding(get: { tools?[keyPath: key] ?? false }, set: { tools?[keyPath: key] = $0 })) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(SetupFont.value).foregroundStyle(CE.ink)
                    Text(detail).font(SetupFont.hint).foregroundStyle(CE.ink2)
                }
                Spacer(minLength: 0)
            }
        }
        .settingsSwitch()
    }

    private struct MemberToolsResult: Decodable, Sendable { var memberTools: MemberTools }

    /// 바꾼 것이 있을 때만 보낸다. 같은 값을 다시 보내도 결과가 같아 응답을 잃었을 때 다시 눌러도 된다.
    private func saveTools() async -> Bool {
        guard let tools, let toolsBase, tools != toolsBase else { return true }
        guard let api = store.api else { return false }
        do {
            let result: MemberToolsResult = try await api.send("/api/projects/\(APIClient.segment(selection.projectID))/member-tools", method: "PUT", body: tools)
            self.toolsBase = result.memberTools; self.tools = result.memberTools
            return true
        } catch { return false }
    }

    /// What archiving does, then anything that stops it: one amber box, a row per reason, each with a quiet link to the
    /// screen where it is settled (instead of a stack of separate warning boxes).
    @ViewBuilder private var archiveBody: some View {
        explanation(String(localized: "목록에서 숨기고 IAMCEO가 관리하는 세션을 잠재웁니다. 기록은 남으며 보관함에서 꺼낼 수 있습니다. 직접 실행한 CLI는 종료하지 않습니다."))
        let rows = blockers
        if !rows.isEmpty {
            let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.circle").foregroundStyle(CE.attention)
                        Text("먼저 정리해야 보관할 수 있습니다").foregroundStyle(CE.ink)
                    }
                    .font(CEFont.rowTitle)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    // Settled it on another screen? Check again here (quiet, next to the list it refreshes).
                    quietLink(String(localized: "다시 확인"), icon: "arrow.clockwise", action: recheck)
                        .disabled(!canRecheck)
                        .help("정리한 뒤 다시 확인합니다")
                }
                .padding(.horizontal, 16).padding(.top, 13).padding(.bottom, 3)
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Rectangle().fill(CE.attention.opacity(0.14)).frame(height: 1).padding(.leading, 16) }
                    blockerRow(row)
                }
            }
            .padding(.bottom, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(CE.attention.opacity(0.07), in: shape)
            .overlay { shape.strokeBorder(CE.attention.opacity(0.22)) }
        }
    }

    private func blockerRow(_ row: (String, String, Destination)) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.0).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.ink)
                // Mac keeps two lines (the rest on hover); iPhone has no hover, so it shows every name.
                Text(row.1).font(CEFont.meta).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.meta)
                    .lineLimit(isMac ? 2 : nil).fixedSize(horizontal: false, vertical: true)
                    .help(row.1)
            }
            Spacer(minLength: 8)
            let todos = row.2 == .home, place = todos ? store.todoPlace(in: selection.projectID) : row.2
            quietLink(String(localized: "\(place.title)에서 확인"), trailingChevron: true) {
                Task {
                    await store.selectProject(id: selection.projectID)
                    router.showInMainWindow(todos ? router.todoPlace : row.2)
                    if todos, router.todoPlace == .inbox { router.openTodos() }
                    dismiss()
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
    }

    /// Small accent text link (no button chrome) for actions inside the amber box. Icons are decoration only, so
    /// VoiceOver reads just the title.
    private func quietLink(_ title: String, icon: String? = nil, trailingChevron: Bool = false,
                           action: @escaping () -> Void) -> some View {
        Button(action: action) {
            QuietLinkLabel(title: title, icon: icon, trailingChevron: trailingChevron)
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityLabel(title)
    }

    private var canRecheck: Bool { !loading && !working && !store.isDemo }
    private func recheck() { Task { await load() } }

    /// web .st-confirm: 14.5 at 1.6, ink-1, a little inset.
    private func explanation(_ text: String) -> some View {
        Text(text).font(CEFont.body).foregroundStyle(CE.ink).ceLineHeight(14.5, 1.6)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, isMac ? 2 : 0).padding(.bottom, 4)
    }

    private func openRestored() {
        Task {
            await store.selectProject(id: selection.projectID)
            guard store.selectedProjectID == selection.projectID, !store.isArchive else { return }
            // 새 서버면 비서 대화에서 이어 간다.
            router.showInMainWindow(store.serverSecretaryAlways ? .chat : .home); dismiss(); onOpen?()
        }
    }

    private func load() async {
        guard !working, !loading else { return }
        loading = true; error = nil; loaded = false
        defer { loading = false }
        if selection.mode == .restore || store.archivedProjects.contains(where: { $0.id == selection.projectID }) {
            await store.loadArchivedProjects()
            guard !Task.isCancelled, namespace == store.writeNamespace else { return }
            if let project = project { name = project.name; cwd = project.cwd; loaded = true }
            else { error = store.archiveError ?? String(localized: "프로젝트를 찾을 수 없습니다") }
            return
        }
        if store.isDemo {
            if store.state?.project.id == selection.projectID { snapshot = store.state; name = project?.name ?? ""; cwd = project?.cwd ?? "" }
            // 샘플에서도 비서 칸의 모양은 보인다(고칠 수는 없다).
            if selection.mode == .settings, let mode = snapshot?.project.secretaryMode {
                let setting = SecretaryModeSetting(enabled: true, cli: mode.cli)
                secretaryBase = setting; secretary = setting; flowBase = ProjectFlow(); flow = ProjectFlow()
            }
            return
        }
        guard let api = store.api else { error = String(localized: "서버에 연결해 주세요"); return }
        do {
            let result: ProjectState = try await api.request("/api/projects/\(APIClient.segment(selection.projectID))/state")
            guard !Task.isCancelled, namespace == store.writeNamespace, result.project.id == selection.projectID else { return }
            snapshot = result; name = result.project.name; cwd = result.project.cwd; loaded = true
            toolsBase = result.project.memberTools; tools = result.project.memberTools
            // 팀장별 작업 폴더: 서버가 프로젝트에 실어 준 상태를 그대로 보인다(본사에는 없다).
            worktreeInfo = result.project.worktrees; worktreesOff = result.project.worktreesOff
            mergesFreely = worktreeInfo?.pmMayMerge == true ? true : nil
            // 0.4.0: 꺼진 프로젝트의 응답에는 flow 가 없어 저장된 값을 따로 읽는다. 읽지 못하면 묶음을 두지 않는다.
            flowBase = nil; flow = nil
            if selection.mode == .settings, ProjectFlowField.offered(store.serverFeatures) || FirstTalkRows.offered(store.serverFeatures) || store.serverSecretaryAlways, !result.project.isHq,
               let current = try? await api.projectFlow(projectID: selection.projectID) {
                guard !Task.isCancelled, namespace == store.writeNamespace, current.project.id == selection.projectID else { return }
                flowBase = current.flow; flow = current.flow
            }
        } catch {
            guard !Task.isCancelled, namespace == store.writeNamespace else { return }
            snapshot = nil; self.error = friendlyLoadError(error, what: "프로젝트 상태", verb: "확인하지")
            if (error as? APIError)?.status == 401 { await store.refresh() }
        }
    }

    /// 비서가 쓸 AI 와 고를 수 있는 AI 를 따로 읽는다. 읽지 못하면 줄을 두지 않는다.
    /// 0.4.0: 설정 창에서만, 나머지를 먼저 쓸 수 있게 한 뒤에 읽는다(loadingSecretary).
    private func loadSecretary() async {
        guard selection.mode == .settings, snapshot != nil, hasSecretary, let api = store.api else { return }
        secretaryBase = nil; secretary = nil; secretaryAI = nil; secretaryAIChosen = false
        loadingSecretary = true
        defer { loadingSecretary = false }
        guard let mode = try? await api.secretaryMode(projectID: selection.projectID),
              !Task.isCancelled, namespace == store.writeNamespace, mode.project.id == selection.projectID else { return }
        secretaryBase = mode.mode; secretary = mode.mode; secretaryAI = mode.ai
    }

    private func submit() async {
        guard canSubmit else { return }
        let selected = store.selectedProjectID == selection.projectID
        let request: PatchProjectRequest
        switch selection.mode {
        case .rename: request = PatchProjectRequest(name: name.trimmingCharacters(in: .whitespacesAndNewlines))
        case .settings: request = PatchProjectRequest(name: name.trimmingCharacters(in: .whitespacesAndNewlines), cwd: cwd.trimmingCharacters(in: .whitespacesAndNewlines))
        case .archive: request = PatchProjectRequest(archived: true)
        case .restore: request = PatchProjectRequest(archived: false)
        }
        working = true; error = nil; needsGitHub = false; gitHubError = nil; gitHubConnected = false
        defer { working = false }
        if await store.patchProject(id: selection.projectID, request: request) {
            guard namespace == store.writeNamespace else { return }
            if selection.mode == .settings, !(await saveTools()) {
                guard namespace == store.writeNamespace else { return }
                error = String(localized: "이름·폴더는 저장했지만 개인 도구 설정은 저장하지 못했습니다. 다시 저장해 주세요."); return
            }
            // 비서 AI 를 바꾸지 못해도 나머지 설정은 저장한다(비서를 띄우는 일은 로그인·설치에 걸릴 수 있다).
            var missed: [String] = []
            if selection.mode == .settings, let failure = await saveSecretary() {
                guard namespace == store.writeNamespace else { return }
                missed.append(SecretarySaveText.failure(failure.reason, code: failure.code, missingCLI: secretary.flatMap { store.cliMissing($0.cli) ? $0.cli : nil }))
            }
            if selection.mode == .settings, let failure = await saveMergeAsking() {
                guard namespace == store.writeNamespace else { return }
                missed.append([String(localized: "이름·폴더는 저장했지만 ‘묻지 않고 합치기’는 끄지 못했습니다."), failure]
                    .filter { !$0.isEmpty }.joined(separator: " "))
            }
            if selection.mode == .settings, let failure = await saveFlow() {
                guard namespace == store.writeNamespace else { return }
                let text = [String(localized: "이름·폴더는 저장했지만 일하는 방식은 바꾸지 못했습니다."), failure].filter { !$0.isEmpty }.joined(separator: " ")
                if needsGitHub { gitHubError = text } else { missed.append(text) }
            }
            if !missed.isEmpty { error = missed.joined(separator: "\n") }
            if error != nil || gitHubError != nil { return }
            if selection.mode == .archive {
                if selected { router.resetForProjectChange(); router.go(.home) }
                dismiss()
            } else if selection.mode == .restore { succeeded = true }
            else { dismiss() }
        } else {
            guard namespace == store.writeNamespace else { return }
            error = store.errorMessage.map(friendlyError) ?? String(localized: "변경하지 못했습니다. 다시 확인해 주세요.")
            if selection.mode == .archive { loaded = false }
        }
    }
}

/// 비서 설정을 저장할 때의 안내.
enum SecretarySaveText {
    static func missingCLI(_ cli: String) -> String {
        String(localized: "\(providerFullName(cli))가 설치돼 있지 않습니다. 서버가 도는 Mac에 설치하거나 다른 AI를 골라 주세요.")
    }
    static func signedOut(_ cli: String) -> String { String(localized: "\(providerName(cli)) 로그인이 필요합니다. 설정의 'AI 계정'에서 로그인하세요") }
    /// 고른 AI 가 설치돼 있지 않거나 로그인돼 있지 않다는 거절(409).
    static let notReady = "secretary_ai_not_ready"
    /// 이름·폴더는 저장됐고 비서 설정만 실패했다. 고른 AI 가 깔려 있지 않거나 로그인이 빠졌으면 기다려도 늘 같으므로 할 일만 말한다.
    static func failure(_ reason: String, code: String? = nil, missingCLI cli: String?) -> String {
        if let cli { return String(localized: "이름·폴더는 저장했지만 비서 설정은 바꾸지 못했습니다.") + " " + missingCLI(cli) }
        if code == notReady, !reason.isEmpty { return String(localized: "이름·폴더는 저장했지만 비서 설정은 바꾸지 못했습니다.") + " " + reason }
        return [String(localized: "이름·폴더는 저장했지만 비서 설정은 바꾸지 못했습니다. 잠시 뒤 다시 저장해 주세요."), reason]
            .filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// Label of the quiet accent links in the archive popup; greyed while its button is disabled.
private struct QuietLinkLabel: View {
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false
    let title: String
    let icon: String?
    let trailingChevron: Bool
    var body: some View {
        HStack(spacing: 4) {
            if let icon { Image(systemName: icon).font(.ceSystem(size: 9.5, weight: .bold)).accessibilityHidden(true) }
            Text(title)
            if trailingChevron {
                Image(systemName: "chevron.right").font(.ceSystem(size: 8, weight: .bold)).accessibilityHidden(true)
            }
        }
        .font(CEFont.meta.weight(.semibold))
        .foregroundStyle(isEnabled ? (hovering ? CE.ink : CE.accent) : CE.ink3)
        .frame(minHeight: isMac ? 26 : 44)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}

/// 이 자리가 받는 시트. Mac 설정 창은 거기서 여는 프로젝트 관리와 상시 규칙만 받는다(나머지는 본 창에서 열고 본 창에 붙는다).
enum ProjectSheetScope {
    case all, settingsWindow
    /// 원래 기록, 요청판, 결재 답처럼 본 창의 화면에서 여는 시트를 받는가.
    var takesWorkSheets: Bool { self == .all }
}

private struct ProjectManagementSheets: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let enabled: Bool
    let scope: ProjectSheetScope
    func body(content: Content) -> some View {
        let work = enabled && scope.takesWorkSheets
        content.sheet(item: Binding(get: { enabled ? router.projectManagement : nil }, set: {
            if enabled { router.projectManagement = $0 }
        })) { ProjectManageView(selection: Self.reviewed($0)).id($0.id) }
        // 0.2.13: 상시 규칙 창(프로젝트 메뉴·설정의 ⋯ 메뉴에서 연다).
        .sheet(item: Binding(get: { enabled ? router.projectRules : nil }, set: {
            if enabled { router.projectRules = $0 }
        })) { ProjectRulesView(projectID: $0.projectID).id($0.id) }
        #if os(macOS)
        // 0.3.4: 아잉이 고르기. iPhone 은 화면으로 넘어간다(SecretaryCharacterPush).
        .sheet(item: Binding(get: { work ? router.secretaryCharacter : nil }, set: {
            if work { router.secretaryCharacter = $0 }
        })) { SecretaryCharacterSheet(projectID: $0.projectID).id($0.id) }
        #endif
        // 0.4.0: 비서가 대표에 대해 기억하는 것.
        .sheet(isPresented: Binding(get: { work && router.ownerMemory }, set: { if work { router.ownerMemory = $0 } })) { OwnerMemorySheet() }
        // 0.4.0: 비서 답의 원래 기록.
        // 요청판·과정 시트가 떠 있으면 그 시트가 스스로 띄운다(RequestBoardSheet, RequestStepsSheet). 두 곳이 함께 띄우면 요청판이 내려간다.
        .sheet(item: Binding(get: { work && !router.requestBoardSheet && router.requestSteps == nil ? router.recordSource : nil }, set: {
            if work, !router.requestBoardSheet, router.requestSteps == nil { router.recordSource = $0 }
        })) { RecordSourceSheet(selection: $0).id($0.id) }
        // 0.3.1(A8): 요청판 시트(iPhone·좁은 Mac 창).
        .sheet(isPresented: Binding(get: { work && router.requestBoardSheet }, set: {
            if work { router.requestBoardSheet = $0; if !$0 { router.requestBoardFocusID = nil } }
        })) { RequestBoardSheet() }
        // 0.3.5: 요청 항목 시트(iPhone).
        .sheet(item: Binding(get: { work ? router.requestItems : nil }, set: {
            if work { router.requestItems = $0 }
        })) { RequestItemsSheet(selection: $0).id($0.id) }
        // 0.5.0: 요청 하나의 과정 시트.
        .sheet(item: Binding(get: { work ? router.requestSteps : nil }, set: {
            if work { router.requestSteps = $0 }
        })) { RequestStepsSheet(selection: $0).id($0.id) }
        // 0.3.1(A4): 결재 답 시트(대화 안 결재 카드의 메모로 답하기, 비서가 답한 결재의 다르게 답하기).
        .sheet(item: Binding(get: { work ? router.decisionSheet : nil }, set: {
            if work { router.decisionSheet = $0 }
        })) { DecisionAnswerSheet(selection: $0).id($0.id) }
        // Results of a project or member made after its window was closed (C-09): one stack at the top of the window,
        // as wide as a reading column, so the next step ("첫 일 맡기기") is one tap away wherever the CEO is.
        .overlay(alignment: .top) {
            if enabled {
                VStack(spacing: 8) {
                    let notice = ProjectCreationNotice.shared
                    if notice.namespace == ProjectCreationNotice.scope(store), let message = notice.message {
                        InlineNotice(tone: notice.failed ? .attention : notice.running ? .neutral : .success,
                                     title: notice.running ? String(localized: "프로젝트 준비 중") : notice.failed ? String(localized: "프로젝트 만들기 결과") : String(localized: "프로젝트를 만들었습니다"),
                                     detail: message,
                                     actionTitle: notice.projectID == nil ? String(localized: "닫기") : notice.failed ? String(localized: "프로젝트 확인") : store.serverSecretaryAlways ? String(localized: "비서에게 첫 일 맡기기") : String(localized: "총괄에게 첫 일 맡기기")) {
                            if let id = notice.projectID {
                                Task { await ProjectCreationNotice.openProject(id, store: store, router: router) }
                            } else { notice.clear() }
                        }
                    }
                    MemberCreationBanner()
                }
                .frame(maxWidth: 560)
                .padding(.horizontal, 16).padding(.top, 8)
                .animation(.easeOut(duration: 0.2), value: ProjectCreationNotice.shared.message)
            }
        }
    }

    /// Review hook for the read-only sample (DEBUG only): `--manage-mode archive|settings|restore` opens the popup that
    /// `--sheet rename` asks for in that mode instead, so every mode can be screenshotted.
    private static func reviewed(_ selection: ProjectManagementSelection) -> ProjectManagementSelection {
        #if DEBUG
        if LaunchOptions.demo, let mode = LaunchOptions.value(after: "--manage-mode").flatMap(ProjectManagementMode.init(rawValue:)) {
            return ProjectManagementSelection(projectID: selection.projectID, mode: mode)
        }
        #endif
        return selection
    }
}
extension View {
    func projectManagementSheets(enabled: Bool = true, scope: ProjectSheetScope = .all) -> some View { modifier(ProjectManagementSheets(enabled: enabled, scope: scope)) }
}
