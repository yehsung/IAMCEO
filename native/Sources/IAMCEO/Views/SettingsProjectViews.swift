import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - 프로젝트 (rename, archive, restore)

/// Common management sheets keep settings, the rail and the phone switcher on one mutation path.
struct SettingsProjectsGroup: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let editable: Bool
    @State private var showArchive = false

    var body: some View {
        SettingsGroup(SecretaryHomeText.projects, accessory: {
            Button { showArchive = true } label: {
                Label("보관함", systemImage: "archivebox")
            }
            .ceSecondaryButton()
            // The caption line's own size (26, like the ↻ of the other captions); iPhone keeps its 44pt target.
            .controlSize(.mini)
            .fixedSize()
            .help("보관한 프로젝트 보기")
        }) {
            ForEach(Array(store.projects.enumerated()), id: \.element.id) { index, project in
                if index > 0 { RowDivider(inset: 0) }
                row(project)
            }
        }
        .sheet(isPresented: $showArchive) { ArchiveLibraryView() }
    }

    /// web .st-pj: name 14.5/620 and the folder in code 12.5 ink-2 (wrapping), 고치기 and 보관 in sight. iPhone keeps
    /// them in the ⋯ menu so the row stays one line.
    private func row(_ project: ProjectSummary) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(project.name).font(SetupFont.row).foregroundStyle(CE.ink).lineLimit(1)
                Text(project.cwd).font(CEFont.mono).foregroundStyle(CE.ink2)
                    .ceLineHeight(12.5, 1.45)
                    .lineLimit(2).truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(project.cwd)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            #if os(macOS)
            HStack(spacing: 6) {
                // 0.2.13: 서버가 이 Mac 일 때만 보인다. 폴더를 여는 것은 고치기가 아니어서 editable 과 무관하다.
                FolderOpenMenu(path: project.cwd, owner: project.name, size: .small)
                Group {
                    Button("고치기") { router.manageProject(id: project.id, mode: .settings) }
                        .accessibilityLabel("\(project.name) 고치기")
                        .help("이름과 폴더 고치기")
                    if !project.isHq && project.id != "hq" {
                        Button("보관") { router.manageProject(id: project.id, mode: .archive) }
                            .accessibilityLabel("\(project.name) 보관하기")
                    }
                }
                .disabled(!editable)
            }
            .ceSecondaryButton()
            .controlSize(.small)
            .fixedSize()
            #else
            Menu {
                Button("이름 바꾸기…") { router.manageProject(id: project.id, mode: .rename) }
                Button("폴더 고치기…") { router.manageProject(id: project.id, mode: .settings) }
                // 0.2.13: 대화로 남긴 상시 규칙 보기·빼기(Mac 은 '고치기' 창의 '상시 규칙' 줄에서 연다).
                Button(store.decisionRecordMode(project.id) ? ProjectRulesText.recordMenu : ProjectRulesText.rulesMenu) { router.showProjectRules(id: project.id) }
                if !project.isHq && project.id != "hq" {
                    Button("보관…") { router.manageProject(id: project.id, mode: .archive) }
                }
            } label: {
                Image(systemName: "ellipsis").font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(editable ? CE.ink2 : CE.ink3)
                    .frame(width: 28, height: 28)
                    .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
                    .contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .disabled(!editable)
            .help("관리")
            .accessibilityLabel("\(project.name) 관리")
            #endif
        }
        .padding(.vertical, 12)
        .frame(minHeight: isMac ? 60 : 52)
    }
}

// MARK: - First-run permission choice (sheet)

/// Shown once on a newly installed server, on whichever device connects first: how sessions run commands, before
/// anything is handed to them. The three
/// choices and their names are the ones in Settings › 일반 › 권한, with 묻지 않기 picked to begin with. Closing it without
/// choosing leaves the server as it was; starting a new project asks again.
struct PermissionChoiceSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// false inside 새 프로젝트: there the form takes this sheet's place once the choice is saved.
    var closesWhenChosen = true
    @State private var mode = PermissionModeChoice.bypass
    @State private var working = false
    @State private var error: String?

    var body: some View {
        CESheet(PermissionModeChoice.firstRunTitle, icon: "hand.raised", width: 520, onClose: { dismiss() }) {
            VStack(alignment: .leading, spacing: 16) {
                Text(PermissionModeChoice.firstRunLead(onThisMac: store.serverIsThisMac, gemini: GeminiText.usable(in: store))).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                SettingsChoiceTiles(options: PermissionModeChoice.firstRun.map {
                    SettingsChoiceTiles.Option(id: $0.id, title: $0.title, detail: $0.detail, badge: $0.badge)
                }, selection: mode, label: String(localized: "권한"), stacked: true) { mode = $0 }
                    .disabled(working)
                // Only a real loss of connection is said out loud: right after connecting, writes open a moment later.
                if store.showsOffline || store.connectionStatus != .connected {
                    InlineNotice(tone: .attention, icon: "wifi.slash", title: String(localized: "서버에 연결되지 않았습니다"), detail: String(localized: "연결된 뒤에 고를 수 있습니다."))
                }
                if let error { SetupError(error) }
            }
        } footer: {
            Button { Task { await confirm() } } label: {
                HStack(spacing: 6) {
                    if working { CEButtonSpinner().controlSize(.small) }
                    Text(PermissionModeChoice.firstRunConfirm)
                }
            }
            .ceProminentButton()
            .keyboardShortcut(.defaultAction)
            .disabled(working || !store.canWrite)
        }
        .interactiveDismissDisabled(working)
        // Chosen here, or meanwhile on another device: nothing left to ask.
        .onChange(of: store.needsPermissionChoice) { _, needed in
            if !needed, closesWhenChosen { dismiss() }
        }
    }

    private func confirm() async {
        guard !working else { return }
        working = true; error = nil
        defer { working = false }
        if await store.acknowledgePermission(mode: mode) { return }
        if store.needsPermissionChoice {
            error = store.errorMessage.map(friendlyError) ?? String(localized: "선택을 저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.")
        }
    }
}

// MARK: - New project (sheet)

/// 고른 AI 가 깔려 있지 않다는 안내 아래에 붙는 두 가지: 설치 방법과, 설치한 뒤 이 창을 닫지 않고 다시 확인하기.
struct MissingCLIHelp: View {
    @Environment(AppStore.self) private var store
    /// nil 이면 셋의 설치 안내를 함께 둔다(쓸 수 있는 AI 가 하나도 없을 때).
    let cli: String?
    @State private var checking = false
    var body: some View {
        HStack(spacing: 10) {
            if let cli {
                if let guide = CLIInstall.guide(cli) { Link("설치 방법 보기", destination: guide).ceSecondaryButton() }
            } else {
                Menu("설치 방법 보기") {
                    ForEach(RankSettingsCLI.allCases, id: \.rawValue) { one in
                        if let guide = CLIInstall.guide(one.rawValue) { Link(providerFullName(one.rawValue), destination: guide) }
                    }
                }
                .ceSecondaryButton().fixedSize()
            }
            Button(checking ? "확인하는 중" : "다시 확인") {
                checking = true
                Task { await store.readDiagnostics(); await store.refreshModels(); checking = false }
            }
            .ceSecondaryButton().disabled(checking || store.connectionStatus != .connected)
        }
        .controlSize(.small)
    }
}

struct NewProjectView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var cwd = ""
    @State private var showFolderPicker = false
    @State private var showGitHubClone = false
    @State private var loginTarget: CLILoginTarget?
    /// Set when the folder came from "GitHub에서 가져오기", so the chosen-folder tile can say where it came from.
    @State private var clonedRepository: String?
    @State private var legacyFolderInput = false
    @State private var provider = "claude"
    @State private var providerDefaulted = false
    /// 사용자가 CLI 칸을 직접 골랐다. 고르기 전에는 고르는 칸이 바뀔 때(모델 목록이 늦게 와 Gemini 칸이 생길 때) 처음 값을 다시 맞춘다.
    @State private var providerPicked = false
    /// 비서가 쓸 AI. 직접 고르기 전에는 처음 값(startingSecretaryCLI)을 따른다. 모든 프로젝트에 비서가 있는 서버에서만 보인다.
    @State private var pickedSecretaryCLI: String?
    /// "이 폴더를 신뢰하고…": on to begin with. The server then answers the CLI's own folder-trust window itself.
    @State private var trustFolder = true
    @State private var working = false
    @State private var error: String?
    /// The daemon keeps a project whose conductor failed to start; retrying "만들기" would make a second one.
    @State private var partial: Partial?
    @State private var createdID: String?
    @FocusState private var focus: Field?

    private enum Field: Hashable { case name, cwd }
    private struct Partial { let id: String; var detail: String }

    private var canCreate: Bool {
        !store.isDemo && store.canWrite && !working && !ProjectCreationNotice.shared.running && partial == nil && createdID == nil && !store.pendingActions.contains("create-project") && !settingsTrim(name).isEmpty && !settingsTrim(cwd).isEmpty
    }
    private var lockNotice: (title: String, detail: String)? {
        if store.isDemo { return (String(localized: "샘플에서는 새 프로젝트를 만들 수 없습니다"), String(localized: "실제 Mac에 연결하면 프로젝트를 만들 수 있습니다.")) }
        if !store.canWrite { return (String(localized: "서버에 연결되지 않았습니다"), String(localized: "연결된 뒤에 만들 수 있습니다. 적은 내용은 이 창을 닫기 전까지 남아 있습니다.")) }
        return nil
    }
    /// 새 프로젝트에도 비서가 함께 생기는 서버인가. 아니면 화면은 예전 그대로다.
    private var withSecretary: Bool { store.serverSecretaryAlways }
    private var secretaryCLI: String { pickedSecretaryCLI ?? store.startingSecretaryCLI(pm: provider) }
    private var noAI: Bool { DefaultProvider.nothingInstalled(picked: providerPicked, runtime: store.runtime) }
    private var coreUnavailable: CoreRuntime? {
        guard let core = store.runtime?.core, !core.available else { return nil }
        return core
    }

    static let trustFolderLabel = String(localized: "이 폴더를 신뢰하고 AI가 이 안에서 명령을 실행하게 합니다")
    /// Servers that know the folder-trust field are the ones that also report the permission choice; an older
    /// server would ignore the switch, so it is not shown there. The sample shows it (nothing is sent).
    private var showsFolderTrust: Bool { store.bootstrap?.settings.permissionAcknowledged != nil }

    var body: some View {
        // How sessions run commands is chosen once before the first project, on whichever device makes it.
        if store.needsPermissionChoice {
            PermissionChoiceSheet(closesWhenChosen: false)
        } else {
            projectSheet
        }
    }

    private var projectSheet: some View {
        CESheet(String(localized: "새 프로젝트"), subtitle: withSecretary ? String(localized: "작업 폴더를 고르면 비서와 PM이 바로 준비됩니다.") : String(localized: "작업 폴더를 고르면 총괄이 바로 일을 시작합니다."), icon: "folder.badge.plus", width: 520,
                onClose: { dismiss() }) {
            form
        } footer: {
            Button(working ? "뒤에서 계속 만들기" : partial == nil && createdID == nil ? "취소" : "닫기") { dismiss() }
                .ceSecondaryButton()
            if let createdID {
                Button(withSecretary ? "비서에게 첫 일 맡기기" : "총괄에게 첫 일 맡기기") { Task { await openCreated(createdID) } }.ceProminentButton()
            } else if partial != nil {
                Button { Task { await retryConductor() } } label: { busyLabel(working ? String(localized: "띄우는 중") : String(localized: "다시 시도")) }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || !store.canWrite)
            } else {
                Button { Task { await create() } } label: { busyLabel(working ? String(localized: "만드는 중") : String(localized: "만들기")) }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canCreate)
            }
        }
        #if os(iOS)
        // Flows through the environment to CESheet's ScrollView: a swipe puts the keyboard away.
        .scrollDismissesKeyboard(.interactively)
        #endif
        .sheet(item: $loginTarget, onDismiss: { Task { await store.readDiagnostics() } }) { CLILoginSheet(cli: $0.cli) }
        .holdsForNotification(!working && createdID == nil && partial == nil && !(settingsTrim(name).isEmpty && settingsTrim(cwd).isEmpty))
        .sheet(isPresented: $showFolderPicker) { FolderPickerView(initialPath: cwd.isEmpty ? nil : cwd) { cwd = $0; clonedRepository = nil } }
        .sheet(isPresented: $showGitHubClone) {
            GitHubCloneView { path, repositoryName in
                cwd = path
                clonedRepository = repositoryName
                if settingsTrim(name).isEmpty { name = repositoryName }
            }
        }
        .onAppear {
            // 0.2.9: 처음 뜰 때 한 번만 지금 프로젝트의 총괄(본사는 본사 AI)이 쓰는 CLI 로 맞춘다.
            if !providerDefaulted { providerDefaulted = true; provider = DefaultProvider.choice(in: store) }
        }
        .onChange(of: [store.offeredCLIs.map(\.rawValue), [store.runtime?.leadCli ?? ""]]) { _, _ in
            // 만들기를 누른 뒤(칸이 잠긴 동안)에는 건드리지 않는다: 보낸 값과 화면의 값이 달라지지 않게.
            let next = DefaultProvider.followed(current: provider, picked: providerPicked || working || partial != nil || createdID != nil,
                                                choice: DefaultProvider.choice(in: store))
            if next != provider { provider = next }
        }
        // 고르는 칸의 Gemini 는 모델 목록에서 온다. 연결 때의 첫 읽기가 실패했어도 이 시트를 열면 다시 읽는다(새 팀장 시트와 같다).
        .task { await store.refreshModels() }
        // 0.4.0: 비서 AI 의 처음 값은 Gemini 를 바로 쓸 수 있는지에 달렸다. 서버가 계정을 읽어 본 답을 받아 온다.
        .task { await store.learnGeminiReadiness() }
        .task {
            if let browser = try? await store.folderBrowser(), case .legacy = browser { legacyFolderInput = true }
            #if DEBUG
            if store.isDemo {
                showFolderPicker = LaunchOptions.value(after: "--sheet") == "folder-picker"
                showGitHubClone = LaunchOptions.value(after: "--sheet") == "github-clone"
            }
            #endif
        }
        #if os(macOS)
        .onAppear { if store.canWrite { focus = .name } }
        #endif
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let lockNotice {
                InlineNotice(tone: store.isDemo ? .accent : .attention, icon: store.isDemo ? "eye" : "wifi.slash", title: lockNotice.title, detail: lockNotice.detail)
            }
            Group {
                SetupField(String(localized: "이름")) {
                    TextField("이름", text: $name, prompt: Text("랜딩 리뉴얼").foregroundStyle(CE.ink3))
                        .labelsHidden()
                        .font(SetupFont.input)
                        .focused($focus, equals: .name)
                        .onSubmit { if legacyFolderInput { focus = .cwd } }
                        .ceField(focused: focus == .name)
                }
                SetupField(String(localized: "폴더")) {
                    if legacyFolderInput {
                        TextField("폴더", text: $cwd, prompt: Text(verbatim: "~/code/landing").foregroundStyle(CE.ink3))
                            .labelsHidden().font(SetupFont.codeInput).focused($focus, equals: .cwd).autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .onSubmit { Task { await create() } }.ceField(focused: focus == .cwd)
                    } else if cwd.isEmpty {
                        // Two ways in, side by side: an existing/new server folder, or a GitHub repository cloned for it.
                        HStack(spacing: 10) {
                            FolderSourceTile(icon: "folder", title: String(localized: "폴더 고르기"), detail: String(localized: "서버 컴퓨터의 폴더를 고르거나 새로 만듭니다")) { showFolderPicker = true }
                            FolderSourceTile(icon: "arrow.down.circle", title: String(localized: "GitHub에서 가져오기"), detail: String(localized: "내 저장소를 내려받아 프로젝트 폴더로 씁니다")) { showGitHubClone = true }
                        }
                    } else {
                        chosenFolder
                    }
                    // One line for every way a folder gets here (picked, newly made, cloned from GitHub).
                    if showsFolderTrust { folderTrustRow }
                }
                if withSecretary { secretaryAIField }
            }
            .disabled(partial != nil || createdID != nil || working)
            // 프로젝트는 생겼는데 고른 AI 를 띄우지 못했으면(partial) 다른 AI 로 바꿔 다시 시도할 수 있다.
            Group {
                SetupField(leadAITitle, hint: store.missingCLINote(store.offeredCLIs.map(\.rawValue))) {
                    // 칸에는 짧은 이름만 둔다(세 칸이 iPhone 폭에 들어가게). 깔려 있지 않은 CLI 는 칸 아래 줄에 적는다.
                    SettingsSegments(options: store.offeredCLIs.map { SettingsSegments.Option(id: $0.rawValue, title: $0.title) },
                                     selection: provider, label: leadAITitle, fill: true) { provider = $0; providerPicked = true }
                }
                // 새 팀장 시트와 같은 안내: 고른 CLI 가 깔려 있지 않으면 알리고, Gemini 면 첫 설정을 알린다.
                if noAI {
                    InlineNotice(tone: .attention, icon: "exclamationmark.triangle", title: String(localized: "서버 Mac에 쓸 수 있는 AI가 없습니다"),
                                 detail: String(localized: "Claude Code, Codex CLI, Antigravity CLI(Gemini) 중 하나만 설치하고 로그인하면 됩니다. 먼저 만들어 두어도 설치한 AI로 시작합니다."),
                                 actionTitle: String(localized: "실행 환경 보기"), action: {
                        SettingsView.showRuntime(); dismiss(); router.showSettings = true
                    })
                    MissingCLIHelp(cli: nil)
                } else if store.cliMissing(provider) {
                    InlineNotice(tone: .attention, icon: "exclamationmark.triangle", title: String(localized: "\(providerFullName(provider))가 설치돼 있지 않습니다"),
                                 detail: String(localized: "서버 Mac에 설치한 뒤 다시 확인해 주세요. 이미 설치했다면 실행 환경에서 이유를 볼 수 있습니다."),
                                 actionTitle: String(localized: "실행 환경 보기"), action: {
                        SettingsView.showRuntime(); dismiss(); router.showSettings = true
                    })
                    MissingCLIHelp(cli: provider)
                } else if CLIInstall.signedOut(provider, runtime: store.runtime) {
                    InlineNotice(tone: .attention, icon: "person.crop.circle.badge.exclamationmark", title: String(localized: "\(providerFullName(provider)) 로그인이 필요할 수 있습니다"),
                                 detail: withSecretary
                                    ? String(localized: "서버 Mac에서 로그인 기록을 찾지 못했습니다. 로그인하지 않았다면 PM이 일을 시작하지 못합니다. API 키 등 다른 방법으로 쓰고 있다면 그대로 만들어도 됩니다.")
                                    : String(localized: "서버 Mac에서 로그인 기록을 찾지 못했습니다. 로그인하지 않았다면 총괄이 일을 시작하지 못합니다. API 키 등 다른 방법으로 쓰고 있다면 그대로 만들어도 됩니다."),
                                 actionTitle: String(localized: "로그인"), action: { loginTarget = CLILoginTarget(cli: provider) },
                                 actionDisabled: store.connectionStatus != .connected)
                } else if provider == RankSettingsCLI.gemini.rawValue {
                    InlineNotice(tone: .accent, icon: "info.circle", title: GeminiText.firstUseTitle, detail: GeminiText.firstUseDetail)
                }
            }
            .disabled(createdID != nil || working)
            if working {
                InlineNotice(title: String(localized: "프로젝트를 만드는 중입니다"), detail: String(localized: "이 창을 닫아도 만들기는 계속됩니다. 결과는 안내 띠로 알려 드립니다."))
            }
            if createdID != nil {
                InlineNotice(tone: .success, title: String(localized: "프로젝트를 만들었습니다"), detail: withSecretary ? String(localized: "비서에게 첫 일을 맡겨 보세요.") : String(localized: "총괄에게 첫 일을 맡겨 보세요."))
            }
            if let core = coreUnavailable, partial == nil {
                InlineNotice(tone: .attention, icon: "exclamationmark.triangle",
                             title: core.installed ? String(localized: "실행 엔진을 쓸 수 없습니다") : String(localized: "실행 엔진(herdr-core)이 설치되지 않았습니다"),
                             detail: [core.detail, withSecretary ? String(localized: "지금 만들면 프로젝트만 생기고 비서와 PM은 뜨지 않을 수 있습니다. 설정 › AI 모델의 실행 환경을 확인하세요.")
                                                                 : String(localized: "지금 만들면 프로젝트만 생기고 총괄은 뜨지 않을 수 있습니다. 설정 › AI 모델의 실행 환경을 확인하세요.")].compactMap { $0 }.joined(separator: " "),
                             actionTitle: String(localized: "실행 환경 보기"), action: {
                    SettingsView.showRuntime(); dismiss(); router.showSettings = true
                })
            }
            if let partial {
                InlineNotice(tone: .danger, icon: "exclamationmark.triangle", title: withSecretary ? String(localized: "프로젝트는 만들었지만 PM을 띄우지 못했습니다") : String(localized: "프로젝트는 만들었지만 총괄을 띄우지 못했습니다"),
                             detail: partial.detail + String(localized: " 위에서 다른 AI를 골라도 됩니다.") + (withSecretary ? String(localized: " 다시 시도하면 같은 프로젝트에 PM만 다시 띄웁니다.") : String(localized: " 다시 시도하면 같은 프로젝트에 총괄만 다시 띄웁니다.")),
                             actionTitle: String(localized: "프로젝트로 가기"), action: { Task { await openPartial() } }, actionDisabled: working)
            }
            if let error { SetupError(error) }
        }
    }

    private var leadAITitle: String { withSecretary ? String(localized: "PM이 쓸 AI") : String(localized: "총괄이 쓸 AI") }
    /// 비서가 쓸 AI. 칸 아래에는 대화가 어디로 가는지, 바로 쓸 수 없으면 무엇을 해야 하는지 적는다.
    private var secretaryAIField: some View {
        let cli = secretaryCLI
        return SetupField(String(localized: "비서가 쓸 AI")) {
            VStack(alignment: .leading, spacing: 6) {
                SettingsSegments(options: store.offeredCLIs.map { SettingsSegments.Option(id: $0.rawValue, title: $0.title) },
                                 selection: cli, label: String(localized: "비서가 쓸 AI"), fill: true) { pickedSecretaryCLI = $0 }
                let blocked = store.cliMissing(cli) ? SecretarySaveText.missingCLI(cli) : CLIInstall.signedOut(cli, runtime: store.runtime) ? SecretarySaveText.signedOut(cli) : nil
                Text(blocked ?? SecretarySetupText.sends(cli)).font(SetupFont.hint).foregroundStyle(blocked == nil ? CE.ink2 : CE.attention)
                    .fixedSize(horizontal: false, vertical: true)
                if pickedSecretaryCLI == nil, let note = store.startingSecretaryNote(pm: provider) {
                    Text(note).font(SetupFont.hint).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// The folder-trust line under the folder: the sentence in the note face, the settings switch at the right.
    private var folderTrustRow: some View {
        HStack(alignment: .center, spacing: 16) {
            // The switch carries the same sentence as its (hidden) label, so the text is not read twice.
            Text(Self.trustFolderLabel).font(CEFont.note).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
            Toggle(Self.trustFolderLabel, isOn: $trustFolder).labelsHidden().settingsSwitch()
        }
        .frame(minHeight: isMac ? nil : 44)
        .padding(.top, 4)
    }

    /// The chosen folder as one quiet tile: where the project will live, where it came from, and a way to change it.
    private var chosenFolder: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
        return HStack(spacing: 12) {
            Image(systemName: clonedRepository == nil ? "folder.fill" : "arrow.down.circle.fill")
                .font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.accent)
                .setupIconTile(size: 32, radius: 9)
            VStack(alignment: .leading, spacing: 3) {
                Text(cwd).font(SetupFont.codeInput).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                    .help(cwd)
                Text(clonedRepository.map { "GitHub 저장소 \($0)에서 받은 폴더" } ?? "서버 컴퓨터의 폴더")
                    .font(SetupFont.hint).foregroundStyle(CE.ink2).lineLimit(1)
            }
            Spacer(minLength: 8)
            Menu {
                Button { showFolderPicker = true } label: { Label("다른 폴더 고르기…", systemImage: "folder") }
                Button { showGitHubClone = true } label: { Label("GitHub에서 가져오기…", systemImage: "arrow.down.circle") }
            } label: {
                QuietMenuLabel(title: String(localized: "바꾸기"))
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .fixedSize()
            .accessibilityLabel("폴더 바꾸기")
        }
        .padding(.leading, 12).padding(.trailing, 10).padding(.vertical, 10)
        .background(CE.sheetFill(CE.wash.opacity(CE.borderless ? 0.05 : 0.04)), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.1))) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(String(localized: "선택한 폴더: ") + cwd)
    }

    private func busyLabel(_ text: String) -> some View {
        HStack(spacing: 6) {
            if working { CEButtonSpinner().controlSize(.small) }
            Text(text)
        }
    }

    private func create() async {
        guard canCreate else { return }
        error = nil
        working = true
        defer { working = false }
        let lead = DefaultProvider.sent(provider, picked: providerPicked, runtime: store.runtime)
        let secretary = withSecretary ? DefaultProvider.sentSecretary(secretaryCLI, picked: pickedSecretaryCLI != nil, lead: lead, shownLead: provider) : nil
        let result = await ProjectCreationNotice.shared.create(store: store, name: settingsTrim(name), cwd: settingsTrim(cwd), provider: lead,
                                                                trustFolder: showsFolderTrust && trustFolder, secretaryCLI: secretary)
        switch result {
        case .created(let id): createdID = id
        case .partial(let id, let detail): partial = Partial(id: id, detail: detail)
        case .failed(let detail): error = detail
        case .hostChanged: error = String(localized: "연결이 바뀌었습니다. 원래 Mac에서 만들기 결과를 확인해 주세요.")
        }
    }

    private func retryConductor() async {
        guard let target = partial else { return }
        let namespace = store.writeNamespace
        working = true
        defer { working = false }
        if store.selectedProjectID != target.id { await store.selectProject(id: target.id) }
        guard namespace == store.writeNamespace, store.selectedProjectID == target.id else { return }
        if await store.startConductor(cli: DefaultProvider.sent(provider, picked: providerPicked, runtime: store.runtime)) {
            guard namespace == store.writeNamespace else { return }
            createdID = target.id; partial = nil
            ProjectCreationNotice.shared.finish(projectID: target.id, message: withSecretary ? String(localized: "비서와 PM이 준비되었습니다. 첫 일을 맡겨 보세요.") : String(localized: "총괄이 준비되었습니다. 첫 일을 맡겨 보세요."))
        } else {
            partial?.detail = store.errorMessage.map(friendlyError) ?? (withSecretary ? String(localized: "PM을 띄우지 못했습니다.") : String(localized: "총괄을 띄우지 못했습니다."))
        }
    }

    private func openCreated(_ id: String) async {
        if await ProjectCreationNotice.openProject(id, store: store, router: router) { dismiss() }
    }

    private func openPartial() async {
        guard let target = partial else { return }
        if store.selectedProjectID != target.id { await store.selectProject(id: target.id) }
        router.go(.team)
        dismiss()
    }
}

/// The label of a menu that should look like a small quiet button (web .gbtn--glass .gbtn--s: 32 tall, 13.5/600).
/// Menus draw their own label, so the capsule is drawn here instead of through a button style.
private struct QuietMenuLabel: View {
    let title: String
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false
    var body: some View {
        Text(title)
            .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.rowTitle)
            .tracking(-0.15)
            .foregroundStyle(isEnabled ? CE.ink : CE.ink3)
            .padding(.horizontal, 14)
            .frame(minHeight: isMac ? 32 : 38)
            .background {
                // 깔끔: 조용한 단추와 같은 회색 면 하나(번짐·테두리 없음).
                if CE.borderless {
                    CECapsule().fill(CE.wash.opacity(!isEnabled ? 0 : hovering ? 0.12 : 0.07))
                } else {
                    CECapsule().fill(LinearGradient(colors: [CE.wash.opacity(hovering && isEnabled ? 0.16 : 0.10), CE.wash.opacity(hovering && isEnabled ? 0.06 : 0.03)],
                                                    startPoint: .top, endPoint: .bottom))
                }
            }
            .overlay {
                if CE.borderless { EmptyView() }
                else if isEnabled { GlassRim(shape: CECapsule()) } else { CECapsule().strokeBorder(CE.line) }
            }
            .frame(minHeight: isMac ? nil : 44)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

/// One of the two ways to give a new project its folder: icon tile, title, one short line. Equal width side by side.
private struct FolderSourceTile: View {
    let icon: String
    let title: String
    let detail: String
    let action: () -> Void
    var body: some View {
        // web .choice: radius 13, padding 11/13 (a little more here: the tile carries an icon), 14/600 title,
        // 12.5 ink-2 line at 1.4.
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Image(systemName: icon)
                    .font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.accent)
                    .setupIconTile(size: 32, radius: 9)
                    .padding(.bottom, 10)
                KeptText(title).font(SetupFont.row).foregroundStyle(CE.ink)
                    .padding(.bottom, 3)
                KeptText(detail).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .lineSpacing(SetupFont.choiceLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
            .padding(.horizontal, 14).padding(.vertical, 13)
            .contentShape(Rectangle())
        }
        .buttonStyle(FolderSourceTileStyle())
        .accessibilityLabel(title)
        .accessibilityHint(detail)
    }
}

private struct FolderSourceTileStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { TileBody(configuration: configuration) }
    private struct TileBody: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
            configuration.label
                .background(CE.wash.opacity(CE.macClean ? configuration.isPressed ? 0.08 : hovering && isEnabled ? 0.05 : 0 : configuration.isPressed ? 0.09 : hovering && isEnabled ? 0.065 : 0.04), in: shape)
                .background(CE.sheetFill(.clear), in: shape)
                .overlay { shape.strokeBorder(CE.setupRim(hovering && isEnabled ? CE.violet.opacity(0.55) : CE.wash.opacity(0.1)), lineWidth: hovering && isEnabled ? 1.25 : 1) }
                .scaleEffect(configuration.isPressed && !(isMac && reduceMotion) ? 0.985 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
                .opacity(isEnabled ? 1 : 0.5)
                .onHover { hovering = $0 }
        }
    }
}
