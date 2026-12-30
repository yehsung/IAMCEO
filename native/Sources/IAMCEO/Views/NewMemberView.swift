import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import Observation

// MARK: - New member

/// App lifetime state; dismissing the form never cancels or replays the creation request.
@MainActor @Observable
final class MemberCreationNotice {
    enum Outcome: Sendable, Equatable {
        case created(String), partial(String?, String), failed(String), refused(String), hostChanged
    }
    static let shared = MemberCreationNotice()
    private(set) var namespace = ""
    private(set) var projectID: String?
    private(set) var memberID: String?
    private(set) var message: String?
    private(set) var running = false
    private(set) var failed = false

    func clear() { message = nil }

    func create(store: AppStore, name: String, role: String, provider: String, model: String?) async -> Outcome {
        guard !running, store.canWrite, !store.pendingActions.contains("create-member"),
              let client = store.api, let project = store.stateProject,
              !project.isHq, project.runnerEnabled else { return .failed(String(localized: "지금은 팀장을 추가할 수 없습니다.")) }
        namespace = ProjectCreationNotice.scope(store)
        projectID = project.id; memberID = nil; failed = false; running = true
        message = String(localized: "팀장을 만드는 중입니다. 창을 닫아도 계속됩니다.")
        defer { running = false }
        let before = Set(store.members.map(\.id))
        let sameHost = { self.namespace == ProjectCreationNotice.scope(store) && store.stillCurrent(client) }
        func hostChanged() -> Outcome {
            failed = true
            message = String(localized: "연결이 바뀌었습니다. 원래 Mac에 연결해 팀장 만들기 결과를 확인해 주세요.")
            return .hostChanged
        }
        do {
            let member: Member = try await client.send("/api/projects/\(APIClient.segment(project.id))/members",
                body: CreateMemberRequest(name: name, role: role, cli: provider, modelOverride: model), timeout: 150)
            guard sameHost() else { return hostChanged() }
            guard member.projectId == project.id, !member.id.isEmpty else { throw URLError(.badServerResponse) }
            memberID = member.id
            message = String(localized: "팀장을 만들었습니다. 이 팀장에게 첫 일을 맡겨 보세요.")
            await store.refresh()
            guard sameHost() else { memberID = nil; return hostChanged() }
            return .created(member.id)
        } catch {
            guard sameHost() else { return hostChanged() }
            failed = true
            // 서버가 분명히 거절했다(이름·모델 오류, 충돌). 만들어지지 않았으니 고쳐서 다시 누를 수 있다.
            if let status = (error as? APIError)?.status, (400..<500).contains(status), status != 408 {
                message = friendlyLoadError(error, what: "팀장", verb: "만들지")
                return .refused(message!)
            }
            let detail = friendlyLoadError(error, what: "팀장 만들기 결과", verb: "확인하지")
            // Read the original project even if the user switched projects while waiting.
            let snapshot: ProjectState? = try? await client.request("/api/projects/\(APIClient.segment(project.id))/state")
            guard sameHost() else { return hostChanged() }
            let matches = snapshot?.project.id == project.id
                ? snapshot?.members.filter { !before.contains($0.id) && $0.name == name && $0.cli == provider } ?? [] : []
            if matches.count == 1, let member = matches.first {
                memberID = member.id
                message = String(localized: "팀장은 등록됐습니다. 준비 상태를 확인해 주세요. \(detail)")
                await store.refresh()
                guard sameHost() else { memberID = nil; return hostChanged() }
                return .partial(member.id, message!)
            }
            message = String(localized: "\(detail) 팀에서 등록 여부를 확인해 주세요. 자동으로 다시 요청하지 않습니다.")
            return .failed(message!)
        }
    }

    @discardableResult func openMember(store: AppStore, router: Router) async -> Bool {
        guard namespace == ProjectCreationNotice.scope(store), let projectID, let memberID,
              let client = store.api else { return false }
        let navigation = router.navigationRevision
        if store.selectedProjectID != projectID { await store.selectProject(id: projectID) }
        guard namespace == ProjectCreationNotice.scope(store), store.stillCurrent(client),
              router.navigationRevision == navigation else { return false }
        guard store.stateProjectID == projectID, store.members.contains(where: { $0.id == memberID }) else {
            router.navigationNotice = String(localized: "팀장을 열지 못했습니다. 팀에서 준비 상태를 확인해 주세요.")
            return false
        }
        // 대화방을 없앤 화면에서는 새 팀장에게 바로 쓰는 입력칸을 연다.
        if store.roomsHidden { router.move { router.writeDirectly(to: memberID) } }
        else { router.move { router.openChat(memberID); router.focusComposer &+= 1 } }
        clear()
        return true
    }
}

/// Shared banner for the form and the app's notice host.
struct MemberCreationBanner: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var onOpen: (() -> Void)? = nil
    var body: some View {
        let notice = MemberCreationNotice.shared
        if notice.namespace == ProjectCreationNotice.scope(store), let message = notice.message {
            InlineNotice(tone: notice.failed ? .attention : notice.running ? .neutral : .success,
                         title: notice.running ? String(localized: "팀장 준비 중") : String(localized: "팀장 만들기 결과"), detail: message,
                         actionTitle: notice.memberID == nil || notice.running ? String(localized: "닫기") : String(localized: "이 팀장에게 첫 일 맡기기")) {
                if notice.memberID != nil, !notice.running {
                    Task { if await notice.openMember(store: store, router: router) { onOpen?() } }
                } else { notice.clear() }
            }
        }
    }
}

struct NewMemberView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var role = ""
    @State private var selection = NewMemberModelSelection()
    /// 처음 뜰 때 한 번만 총괄의 CLI 로 맞춘다. 그 뒤 고른 값은 건드리지 않는다.
    @State private var providerDefaulted = false
    /// 사용자가 CLI 칸을 직접 골랐다. 고르기 전에는 고르는 칸이 바뀔 때(모델 목록이 늦게 와 Gemini 칸이 생길 때) 처음 값을 다시 맞춘다.
    @State private var providerPicked = false
    @State private var failure: String?
    @State private var submitted = false
    @State private var presented = false
    @State private var backgroundMessage: String?
    @FocusState private var focus: NewMemberField?

    init() {}

    private var busy: Bool { MemberCreationNotice.shared.running || store.pendingActions.contains("create-member") }
    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var blockReason: String? {
        if store.isDemo { return String(localized: "샘플에서는 팀장을 추가할 수 없습니다. 실제 Mac에 연결하면 추가할 수 있습니다.") }
        if !store.canWrite { return String(localized: "서버에 연결되지 않아 추가할 수 없습니다.") }
        guard let project = store.stateProject else { return String(localized: "프로젝트를 불러온 뒤 추가할 수 있습니다.") }
        if project.isHq { return String(localized: "본사에는 팀장을 추가하지 않습니다.") }
        if !project.runnerEnabled { return String(localized: "이 프로젝트는 실행이 꺼져 있습니다. 팀 화면에서 먼저 시작하세요.") }
        return nil
    }

    /// The shared popup frame: what it does in the header, the form, 취소 / 추가 in the footer band.
    var body: some View {
        // One line; the wait hint only while the session is being prepared.
        CESheet(String(localized: "팀장 추가"), subtitle: busy ? String(localized: "세션을 준비하는 중입니다. 잠시 걸릴 수 있습니다.") : String(localized: "새 CLI 세션을 띄워 팀장으로 등록합니다."),
                icon: "person.badge.plus", width: 520, onClose: { dismiss() }) {
            form
        } footer: {
            Button("취소") { dismiss() }.ceSecondaryButton().controlSize(.regular)
            addButton.controlSize(.regular).keyboardShortcut(.defaultAction)
        }
        .scrollDismissesKeyboard(.interactively)
        .holdsForNotification(!submitted && !(trimmedName.isEmpty && role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
        .task { await store.refreshModels() }
        .overlay(alignment: .top) { MemberCreationBanner(onOpen: { dismiss() }).padding() }
        .onAppear {
            presented = true
            if !providerDefaulted { providerDefaulted = true; selection.provider = DefaultProvider.choice(in: store) }
        }
        .onChange(of: store.offeredCLIs) { _, _ in
            // 모델을 골랐으면 CLI 도 고른 것으로 본다(칸이 바뀌면 고른 모델이 지워진다). 추가를 누른 뒤에도 건드리지 않는다.
            let next = DefaultProvider.followed(current: selection.provider, picked: providerPicked || !selection.model.isEmpty || submitted,
                                                choice: DefaultProvider.choice(in: store))
            if next != selection.provider { selection.provider = next }
        }
        .onDisappear {
            presented = false
            if submitted, busy, router.navigationNotice == nil,
               let message = MemberCreationNotice.shared.message {
                backgroundMessage = message
                router.navigationNotice = message
            }
        }
        #if os(macOS)
        .onAppear { if store.canWrite { focus = .name } }
        #endif
    }

    private var addButton: some View {
        Button { Task { await add() } } label: {
            HStack(spacing: 6) {
                if busy { CEButtonSpinner().controlSize(.small) }
                Text(busy ? "추가하는 중" : "추가")
            }
        }
        .ceProminentButton()
        .disabled(trimmedName.isEmpty || busy || submitted || blockReason != nil)
    }

    /// Web form: 14 between fields, 6 between a label (13/600 ink-2) and its 44pt input; errors 13.5 danger.
    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let failure {
                InlineNotice(tone: .danger, icon: "exclamationmark.triangle", title: friendlyError(failure))
            } else if let blockReason {
                // Mac 깔끔: 샘플이라 안 되는 것은 조심할 일이 아니다('새 프로젝트'의 안내와 같은 회색).
                InlineNotice(tone: CE.macClean && store.isDemo ? .neutral : .attention, icon: "info.circle", title: blockReason)
            }
            field(String(localized: "이름"), text: $name, prompt: String(localized: "개발 담당"), plain: false, id: .name)
            field(String(localized: "역할 · 선택"), text: $role, prompt: String(localized: "결제 화면 구현"), plain: false, id: .role)
            SetupField(String(localized: "팀장이 쓸 AI"), hint: store.missingCLINote(store.offeredCLIs.map(\.rawValue))) {
                // 칸에는 짧은 이름만 둔다(세 칸이 iPhone 폭에 들어가게). 깔려 있지 않은 CLI 는 칸 아래 줄에 적는다.
                if CE.macClean {
                    // '새 프로젝트' 창의 'PM이 쓸 AI'와 같은 칸.
                    SettingsSegments(options: store.offeredCLIs.map { SettingsSegments.Option(id: $0.rawValue, title: $0.title) },
                                     selection: selection.provider, label: String(localized: "팀장이 쓸 AI"), fill: true) { selection.provider = $0; providerPicked = true }
                } else {
                    Picker("AI CLI", selection: Binding(get: { selection.provider }, set: { selection.provider = $0; providerPicked = true })) {
                        ForEach(store.offeredCLIs, id: \.self) { Text($0.title).tag($0.rawValue) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    #if os(macOS)
                    .controlSize(.large)
                    #endif
                    .frame(maxWidth: .infinity)
                }
            }
            SetupField(String(localized: "모델")) {
                let cli = selection.cli
                let models = cli.map { store.modelCatalog.list(for: $0).models } ?? []
                let defaultModel = cli.flatMap { store.bootstrap?.settings.rankConfig("lead", cli: $0)?.model }
                let picker = Picker("모델", selection: $selection.model) {
                    Text(defaultModel.map { "직급 기본값 (\($0))" } ?? "직급 기본값").tag("")
                    ForEach(models) { option in Text(option.label).tag(option.id) }
                }.labelsHidden()
                if CE.macClean {
                    // 다른 칸과 같은 높이와 폭. 고르는 목록은 시스템 메뉴 그대로다.
                    let base = defaultModel.map { String(localized: "직급 기본값 (\($0))") } ?? String(localized: "직급 기본값")
                    SetupMenu(models.first { $0.id == selection.model }?.label ?? base, label: String(localized: "모델")) { picker.pickerStyle(.inline) }
                } else { picker
                #if os(iOS)
                // The same field as the ones above (the menu's own label starts 12 in).
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background { if CE.borderless { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).fill(CE.wash.opacity(0.05)) } }
                #endif
                }
            }
            if store.cliMissing(selection.provider) {
                InlineNotice(tone: .attention, icon: "exclamationmark.triangle", title: String(localized: "\(providerFullName(selection.provider))가 설치돼 있지 않습니다"),
                             detail: String(localized: "설정의 실행 환경을 확인하세요."))
                MissingCLIHelp(cli: selection.provider)
            } else if selection.cli == .gemini {
                InlineNotice(tone: .accent, icon: "info.circle", title: GeminiText.firstUseTitle, detail: GeminiText.firstUseDetail)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func field(_ label: String, text: Binding<String>, prompt: String, plain: Bool, id: NewMemberField) -> some View {
        SetupField(label) {
            // Name and optional role use the shared setup field.
            Group {
                if plain {
                    TextField(label, text: text, prompt: Text(prompt).foregroundStyle(CE.ink3)).font(Self.codeFont)
                } else {
                    TextField(label, text: text, prompt: Text(prompt).foregroundStyle(CE.ink3))
                }
            }
                .focused($focus, equals: id)
                .ceField(focused: focus == id)
                .autocorrectionDisabled(plain)
                #if os(iOS)
                .textInputAutocapitalization(plain ? .never : .sentences)
                #endif
        }
    }

    #if os(macOS)
    private static var codeFont: Font { .ceSystem(size: 14, design: .monospaced) }
    #else
    private static var codeFont: Font { .system(.subheadline, design: .monospaced) }
    #endif

    private func add() async {
        guard !trimmedName.isEmpty else { failure = String(localized: "팀장 이름을 넣어 주세요"); return }
        guard blockReason == nil, !busy else { return }
        failure = nil
        guard selection.isValid(in: store.modelCatalog) else {
            failure = String(localized: "모델 목록이 바뀌었습니다. 사용할 모델을 다시 골라 주세요.")
            return
        }
        let trimmedModel = selection.model
        submitted = true
        let result = await MemberCreationNotice.shared.create(store: store, name: trimmedName,
            role: role.trimmingCharacters(in: .whitespacesAndNewlines), provider: selection.provider,
            model: trimmedModel.isEmpty ? nil : trimmedModel)
        if case .refused = result { submitted = false }
        let notice = MemberCreationNotice.shared
        if !presented, router.navigationNotice == nil || router.navigationNotice == backgroundMessage,
           notice.namespace == ProjectCreationNotice.scope(store) || result == .hostChanged {
            router.navigationNotice = notice.message
        }
    }
}

private enum NewMemberField: Hashable { case name, role, model }

/// 0.2.9: 새 팀장·새 프로젝트 화면이 처음 고르는 CLI. 지금 보는 프로젝트의 총괄(본사는 본사 AI)이 쓰는 CLI 를 따른다. 총괄이 없으면
/// 설치된 쪽을 고른다(Codex 만 설치한 Mac 은 Codex). 둘 다 있거나 아직 모르면 Claude Code 다. 예전에는 늘 Claude Code 였다.
/// Gemini 는 고를 수 있을 때만(`gemini`: 서버가 Gemini 를 안다) 고른다: 총괄이 Gemini 이고 Antigravity CLI 가 없다고 알려지지 않았으면
/// 따르고, 총괄이 없는데 Claude Code·Codex 가 둘 다 없고 Antigravity CLI 만 있으면 Gemini 다. 그 밖에는 위 규칙 그대로다.
/// 0.5.0: 총괄이 없거나 총괄의 CLI 를 지금 쓸 수 없으면 서버가 고른 것(GET /api/runtime 의 leadCli)이다. 옛 서버에서는 위 규칙 그대로다.
enum DefaultProvider {
    /// installed: 아는 것만 넣는다(모르면 키가 없다).
    static func choice(lead: String?, installed: [String: Bool], gemini: Bool = false) -> String {
        if let lead, lead == "claude" || lead == "codex" { return lead }
        if gemini, lead == "gemini", installed["gemini"] != false { return "gemini" }
        if gemini, installed["claude"] == false, installed["codex"] == false, installed["gemini"] == true { return "gemini" }
        if installed["claude"] == false, installed["codex"] == true { return "codex" }
        return "claude"
    }
    @MainActor static func choice(in store: AppStore) -> String {
        let lead = store.members.first { $0.kind == "conductor" || $0.kind == "root" }?.cli
        var installed: [String: Bool] = [:]
        for cli in ["claude", "codex"] { if let known = store.runtime?.providers[cli]?.installed { installed[cli] = known } }
        // 서버는 Antigravity CLI 가 깔려 있을 때만 그 줄을 보낸다: 실행 환경을 읽었는데 줄이 없으면 깔려 있지 않은 것이다.
        if store.runtime != nil { installed["gemini"] = !store.cliMissing("gemini") }
        let gemini = store.offeredCLIs.contains(.gemini), usable = lead.map { !CLIInstall.missing($0, runtime: store.runtime) && !CLIInstall.signedOut($0, runtime: store.runtime) } ?? false
        if !usable, let picked = store.runtime?.leadCli, let cli = RankSettingsCLI(cli: picked), cli != .gemini || gemini { return picked }
        return choice(lead: lead, installed: installed, gemini: gemini)
    }
    /// 0.5.0: 고르지 않은 새 프로젝트에서 이 Mac 에 AI 가 하나도 없는가. 이때는 무엇을 설치하든 그 AI 로 시작한다.
    static func nothingInstalled(picked: Bool, runtime: RuntimeDiagnostics?) -> Bool { !picked && runtime?.picksLead == true && runtime?.leadCli == nil }
    /// 새 프로젝트를 만들며 보낼 AI. 직접 고르지 않았고 화면의 값이 서버가 고를 값과 같으면 보내지 않는다: 서버가 이 Mac 의 사정에 맞춰 시작하고,
    /// 나중에 설치하거나 로그인한 AI 로도 시작한다.
    static func sent(_ shown: String, picked: Bool, runtime: RuntimeDiagnostics?) -> String? {
        picked || runtime?.picksLead != true || (runtime?.leadCli ?? shown) != shown ? shown : nil
    }
    /// 함께 보낼 비서의 AI. 둘 다 직접 고르지 않았고 PM 과 같은 AI 로 보였으면 보내지 않는다: PM 이 다른 AI 로 시작하면 비서도 따라간다.
    /// 보내면 고른 것이 되어, 나중에 다른 AI 에 로그인했을 때 PM 만 바뀌고 비서는 'AI 가 필요해요'에 남는다.
    static func sentSecretary(_ shown: String, picked: Bool, lead: String?, shownLead: String) -> String? {
        picked || lead != nil || shown != shownLead ? shown : nil
    }
    /// 열려 있는 시트의 CLI 칸을 다시 맞춘 값. 시트가 모델 목록(Gemini 포함)을 받기 전에 열리면 고르는 칸에 Gemini 가 없어, 총괄이 Gemini 여도
    /// Claude 로 정해진다. 목록이 와서 고르는 칸이 바뀌면 그때의 처음 값(`choice`)으로 다시 맞춘다.
    /// 사용자가 칸을 직접 고른 뒤(`picked`)에는 건드리지 않는다.
    static func followed(current: String, picked: Bool, choice: String) -> String { picked ? current : choice }
}

struct NewMemberModelSelection {
    var provider = "claude" {
        didSet { if provider != oldValue { model = "" } }
    }
    var model = ""
    /// 이 앱이 모르는 값이면 nil(다른 CLI 의 목록으로 읽지 않는다).
    var cli: RankSettingsCLI? { RankSettingsCLI(cli: provider) }
    func isValid(in catalog: ModelCatalog) -> Bool {
        guard !model.isEmpty else { return true }
        guard let cli else { return false }
        return catalog.list(for: cli).models.contains { $0.value == model }
    }
}

/// Gemini(Antigravity CLI) 팀장에만 있는 안내 글.
enum GeminiText {
    /// Gemini 를 고를 때의 안내: 로그인과 첫 설정은 그 Mac 의 터미널에서 대표가 직접 한다(IAMCEO 가 대신 하지 못한다).
    static var firstUseTitle: String { String(localized: "Gemini는 Antigravity CLI(agy)로 일합니다") }
    static var firstUseDetail: String { String(localized: "처음 쓴다면 서버 컴퓨터의 터미널에서 agy를 한 번 실행해 로그인과 첫 설정을 끝내 주세요.") }
    /// 같은 안내를 한 줄 글로(팀장 실행 설정의 주석 줄).
    static var firstUse: String { "\(firstUseTitle). \(firstUseDetail)" }
    /// 서버가 Gemini 를 알고 Antigravity CLI 가 깔려 있다(Gemini 팀장을 바로 쓸 수 있다).
    @MainActor static func usable(in store: AppStore) -> Bool {
        store.offeredCLIs.contains(.gemini) && store.runtime?.providers["gemini"]?.installed == true
    }
}
