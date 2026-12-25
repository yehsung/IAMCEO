import SwiftUI

// 설정 › AI 모델 › 실행 환경의 줄(DoctorModels.swift 의 DoctorSummary·DoctorCheck).
// 0.4.0: 할 일이 있는 문제만 앞에 보인다: 무엇이 안 되는지(headline) → 왜·어떻게(fix) → 단추. 폴더 경로·PATH·설정 이름은 '자세히' 안에 둔다.
//        나머지는 한 줄로 접는다. 참고할 것이나 확인하지 못한 것이 있으면 '모두 정상'이라고 하지 않고, 펴면 그것들이 맨 위에 온다.
// 0.2.13: 단추 두 가지(DoctorAction).
// - IAMCEO 가 git 훅을 꺼 둔 프로젝트마다 '다시 켜기' → 확인 창 → POST /api/devtools/git-hooks.
// - 터미널에만 있는 도구 폴더 '팀장도 Java 쓰게 하기'(여럿이면 '팀장이 쓸 도구 고르기') → 확인 창 → POST /api/devtools/service-path. 적용은 서버를 다시 시작한 뒤다.
//   이 앱이 관리하는 서버면 확인 창에서 다시 시작까지 이어 한다(LocalHostService.canRestartServer). 아니면 더해 두기만 한다.
// 옛 서버는 problem·more·label·actions 를 보내지 않는다. 그때는 항목 이름과 받은 글을 그대로 보인다. Mac·iPhone 이 같은 뷰를 쓴다.

// MARK: - Rows

/// 앞에 보이는 문제 하나.
struct DoctorProblemRow<Footer: View>: View {
    let check: DoctorCheck
    /// 서버의 안내 대신 보일 글. 할 일이 바로 아래 단추에 있으면 긴 안내(어디로 가서, 터미널에서 …)가 필요 없다.
    let advice: String?
    /// 글 아래에 붙는 단추들.
    let footer: Footer
    init(check: DoctorCheck, advice: String? = nil, @ViewBuilder footer: () -> Footer) { self.check = check; self.advice = advice; self.footer = footer() }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: check.state == "fail" ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                .font(SetupFont.row).foregroundStyle(check.tone.color)
                .accessibilityLabel(check.stateLabel)
            VStack(alignment: .leading, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(check.headline).font(SetupFont.row).foregroundStyle(CE.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    // 옛 서버(problem 없음)는 찾은 것도 앞에 둔다: 제목이 항목 이름뿐이라 그것만으로는 무엇이 안 되는지 모른다.
                    if check.problem?.isEmpty ?? true, let detail = check.detail, !detail.isEmpty { DoctorText(detail) }
                    if let fix = advice ?? check.fix, !fix.isEmpty { DoctorText(fix) }
                }
                .accessibilityElement(children: .combine)
                footer
                if let technical = check.technical(asProblem: true) { DoctorDetails(text: technical) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 14)
    }
}

/// 접힌 묶음을 폈을 때의 한 항목.
struct DoctorRestRow<Footer: View>: View {
    let check: DoctorCheck
    let footer: Footer
    init(check: DoctorCheck, @ViewBuilder footer: () -> Footer) { self.check = check; self.footer = footer() }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(check.title).font(SetupFont.row).foregroundStyle(CE.ink)
                    if let detail = check.detail, !detail.isEmpty { DoctorText(detail) }
                    if let fix = check.fix, !fix.isEmpty { DoctorText(fix) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                // 접힌 줄이 센 것과 같은 말로 적는다. 참고 알림은 확인 필요 색으로 재촉하지 않는다.
                switch check.standing {
                case .note: DotValue(tone: .neutral, text: String(localized: "참고"))
                case .restart: DotValue(tone: .neutral, text: String(localized: "다시 시작 필요"))
                case .unused: DotValue(tone: .neutral, text: String(localized: "쓰지 않음"))
                case .unchecked, .fine: DotValue(tone: check.tone, text: check.stateLabel)
                }
            }
            .accessibilityElement(children: .combine)
            footer
            if let technical = check.technical(asProblem: false) { DoctorDetails(text: technical) }
        }
        .padding(.vertical, 12)
    }
}

/// 문제가 아닌 것 전부를 접은 한 줄. 줄 어디를 눌러도 펴고 접는다.
struct DoctorSummaryRow: View {
    let summary: DoctorSummary
    @Binding var isExpanded: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button {
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { isExpanded.toggle() }
        } label: {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: "checkmark.circle.fill").font(SetupFont.row).foregroundStyle(summary.allFine ? CE.success : CE.ink3)
                VStack(alignment: .leading, spacing: 3) {
                    Text(summary.title).font(SetupFont.row).foregroundStyle(CE.ink)
                    Text(summary.hint).font(SetupFont.hint).foregroundStyle(CE.ink2)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.down").font(.ceSystem(size: 10.5, weight: .bold)).foregroundStyle(CE.ink2)
                    .rotationEffect(.degrees(isExpanded ? 180 : 0))
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 12)
            .frame(minHeight: isMac ? 56 : 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityValue(isExpanded ? Text("펼침") : Text("접힘"))
    }
}

/// 기술 정보를 접어 두는 '자세히'.
private struct DoctorDetails: View {
    let text: String
    @State private var isExpanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { isExpanded.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Text("자세히").font(SetupFont.hint)
                    Image(systemName: "chevron.down").font(.ceSystem(size: 8.5, weight: .bold)).rotationEffect(.degrees(isExpanded ? 180 : 0))
                }
                .foregroundStyle(CE.ink2)
                .frame(minHeight: isMac ? 22 : 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(isExpanded ? Text("펼침") : Text("접힘"))
            if isExpanded {
                Text(text).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(CE.setupWell(), in: RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
            }
        }
    }
}

/// 끝난 일의 알림. 고친 항목은 점검표에서 빠지므로 접힌 줄 위에 따로 보인다.
struct DoctorNotes: View {
    let notes: [String]
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(notes.enumerated()), id: \.offset) { _, note in DoctorText(note, tone: CE.success) }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 점검 줄의 작은 글(SetupFont.hint).
private struct DoctorText: View {
    let text: String
    let tone: Color
    init(_ text: String, tone: Color = CE.ink2) { self.text = text; self.tone = tone }
    var body: some View {
        Text(text).font(SetupFont.hint).foregroundStyle(tone)
            .lineSpacing(SetupFont.hintLeading)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}

// MARK: - Actions

/// 로그인하지 않은 AI 도구의 문제 줄에 붙는 '로그인'. AI 계정 묶음의 단추와 같은 시트를 연다. 계정을 모르는 옛 서버면 그리지 않는다.
struct DoctorSignInButton: View {
    let check: DoctorCheck
    /// 로그인 시트를 닫은 뒤(점검표를 다시 읽는다).
    let onClose: () async -> Void
    @Environment(AppStore.self) private var store
    @State private var target: CLILoginTarget?

    /// 이 문제를 로그인으로 풀 수 있으면 그 계정.
    static func account(for check: DoctorCheck, in accounts: CLIAccountsPanel) -> CLIAccount? {
        guard check.isProblem, check.actions.isEmpty, let account = accounts.account(check.id), account.installed, account.loggedIn == false else { return nil }
        return account
    }
    /// 단추 위에 둘 짧은 글. 단추가 없으면 nil(서버의 긴 안내를 보인다).
    static func advice(for check: DoctorCheck, in accounts: CLIAccountsPanel) -> String? {
        account(for: check, in: accounts).map { String(localized: "로그인하면 \(CLIAccountText.name($0.cli))를 쓰는 팀장이 일할 수 있습니다.") }
    }

    var body: some View {
        if let account = Self.account(for: check, in: store.cliAccounts) {
            Button("로그인") { target = CLILoginTarget(cli: account.cli) }
                .ceSecondaryButton().controlSize(.small)
                .disabled(store.connectionStatus != .connected)
                .accessibilityLabel("\(CLIAccountText.name(account.cli)) \(String(localized: "로그인"))")
                .sheet(item: $target, onDismiss: { Task { await store.cliAccounts.load(store.api, refresh: true); await onClose() } }) { target in
                    CLILoginSheet(cli: target.cli)
                }
        }
    }
}

struct DoctorActionsFooter: View {
    let check: DoctorCheck
    let panel: DoctorPanel
    @Environment(AppStore.self) private var store
    @State private var confirming: DoctorConfirmation?
    /// 이 앱이 서버를 다시 시작할 수 있다(이 앱이 관리하는 같은 빌드의 서버). iPhone 은 늘 false.
    @State private var canRestart = false
    @State private var confirmingRestart = false
    @State private var restarting = false
    @State private var restartError: String?

    private var hooks: [DoctorAction] { check.actions.filter { $0.kind == .gitHooksRestore } }
    private var addable: [DoctorAction] { check.actions.filter { $0.kind == .servicePathAdd && !$0.pending } }
    private var added: [DoctorAction] { check.actions.filter { $0.kind == .servicePathAdd && $0.pending } }
    private var busy: Bool { check.actions.contains { panel.acting.contains($0.id) } }
    private var locked: Bool { busy || restarting || store.connectionStatus != .connected }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(hooks) { action in hooksRow(action) }
            if !added.isEmpty { addedRow }
            if !addable.isEmpty { addButton }
            ForEach(check.actions.filter { panel.actionErrors[$0.id] != nil }) { action in
                DoctorText("\(action.kind == .gitHooksRestore ? action.projectName : action.toolName): \(panel.actionErrors[action.id] ?? "")", tone: CE.danger)
            }
            if let restartError { DoctorText(restartError, tone: CE.danger) }
        }
        #if os(macOS)
        .task(id: "\(addable.isEmpty && added.isEmpty)|\(store.serverIsThisMac)|\(store.endpoint)") {
            guard !(addable.isEmpty && added.isEmpty), !store.isDemo, store.serverIsThisMac else { canRestart = false; return }
            canRestart = await LocalHostService.canRestartServer(endpoint: store.endpoint)
        }
        #endif
        .confirmationDialog(confirming.map(DoctorActionText.confirmTitle) ?? "",
                            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { target in
            switch target {
            case .hooks(let action):
                Button("다시 켜기") { Task { await panel.restoreGitHooks(action, api: store.api) } }
            case .tools(let actions):
                if canRestart { Button("추가하고 지금 다시 시작") { Task { await add(actions, restart: true) } } }
                Button(canRestart ? "추가만 하기" : "추가") { Task { await add(actions, restart: false) } }
            }
            Button("취소", role: .cancel) {}
        } message: { target in
            Text(DoctorActionText.confirmMessage(target, canRestart: canRestart))
        }
    }

    private func hooksRow(_ action: DoctorAction) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Text(action.projectName).font(SetupFont.value).foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { confirming = .hooks(action) } label: { label(String(localized: "다시 켜기"), busy: panel.acting.contains(action.id)) }
                .ceSecondaryButton().controlSize(.small).fixedSize()
                .disabled(locked)
                .accessibilityLabel("\(action.projectName) \(String(localized: "다시 켜기"))")
        }
    }

    /// 하나면 바로 누르는 단추, 여럿이면 골라서 더하는 메뉴(모두 또는 하나). 폴더마다 단추를 늘어놓지 않는다.
    @ViewBuilder private var addButton: some View {
        if addable.count == 1 {
            Button { confirming = .tools(addable) } label: { label(DoctorActionText.addTitle(addable[0]), busy: busy) }
                .ceSecondaryButton().controlSize(.small)
                .disabled(locked)
        } else {
            let tools = addable
            Menu {
                Button("모두 추가") { confirming = .tools(tools) }
                Divider()
                ForEach(tools) { action in
                    Button(DoctorActionText.menuTitle(action, among: tools)) { confirming = .tools([action]) }
                }
            } label: {
                label(String(localized: "팀장이 쓸 도구 고르기"), busy: busy, chevron: true)
            }
            .menuStyle(.button).menuIndicator(.hidden)
            .ceSecondaryButton().controlSize(.small).fixedSize()
            .disabled(locked)
        }
    }

    private var addedRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            DoctorText(DoctorActionText.added(added), tone: CE.ink)
            #if os(macOS)
            if canRestart {
                Button { confirmingRestart = true } label: { label(restarting ? String(localized: "다시 시작하는 중") : String(localized: "지금 다시 시작"), busy: restarting) }
                    .ceSecondaryButton().controlSize(.small)
                    .disabled(locked)
                    .confirmationDialog("서버를 지금 다시 시작할까요?", isPresented: $confirmingRestart, titleVisibility: .visible) {
                        Button("다시 시작") { Task { await restartServer() } }
                        Button("취소", role: .cancel) {}
                    } message: {
                        Text(DoctorActionText.restartEffect)
                    }
            }
            #endif
        }
    }

    private func label(_ title: String, busy: Bool, chevron: Bool = false) -> some View {
        HStack(spacing: 6) {
            if busy { ProgressView().controlSize(.small) }
            Text(title)
            if chevron { Image(systemName: "chevron.down").font(.ceSystem(size: 8.5, weight: .bold)) }
        }
    }

    /// 더한 뒤 그 자리에서 다시 시작까지. 하나라도 거절되면 다시 시작하지 않고 까닭을 보인다('지금 다시 시작'은 남는다).
    private func add(_ actions: [DoctorAction], restart: Bool) async {
        restartError = nil
        let done = await panel.addServicePaths(actions, api: store.api)
        if done, restart { await restartServer() }
    }

    private func restartServer() async {
        #if os(macOS)
        guard !restarting else { return }
        restarting = true; restartError = nil
        defer { restarting = false }
        do {
            try await LocalHostService().restartServer(endpoint: store.endpoint)
            await store.restartRealtime()
            await panel.load(store.api)
        } catch { restartError = error.localizedDescription }
        #endif
    }
}

/// 확인 창이 묻는 것.
enum DoctorConfirmation: Equatable {
    case hooks(DoctorAction)
    case tools([DoctorAction])
}

/// 단추·확인 창 문구. 확인 창은 누르면 무엇이 달라지는지와 언제부터인지, 달라지지 않는 것을 적는다.
enum DoctorActionText {
    /// 도구가 하나일 때의 단추. 무엇을 쓰게 하는지가 단추에 있다.
    static func addTitle(_ action: DoctorAction) -> String { String(localized: "팀장도 \(action.toolName) 쓰게 하기") }

    static func confirmTitle(_ target: DoctorConfirmation) -> String {
        switch target {
        case .hooks(let action): String(localized: "\(action.projectName)의 자동 검사를 다시 켤까요?")
        case .tools: String(localized: "팀장도 이 도구를 쓰게 할까요?")
        }
    }

    static func confirmMessage(_ target: DoctorConfirmation, canRestart: Bool) -> String {
        switch target {
        case .hooks(let action):
            let base = String(localized: "커밋할 때 이 프로젝트에 정해 둔 검사(git 훅)가 다시 돕니다. 파일과 커밋 기록은 바뀌지 않습니다.")
            return action.reinstall.isEmpty ? base : base + "\n\n" + String(localized: "이 프로젝트는 검사 도구(\(action.reinstall.joined(separator: ", ")))를 다시 설치해야 할 수 있습니다.")
        case .tools(let actions):
            let when = canRestart ? restartEffect : String(localized: "IAMCEO 서버를 다시 시작한 뒤 새로 여는 대화부터 쓸 수 있습니다.")
            return names(actions) + "\n\n" + String(localized: "지금 쓰는 도구는 바뀌지 않습니다.") + " " + when
        }
    }

    static var restartEffect: String {
        String(localized: "다시 시작하는 몇 초 동안 연결이 끊기지만 팀장의 대화는 그대로 이어집니다. 추가한 도구는 그 뒤 새로 여는 대화부터 쓸 수 있습니다.")
    }

    /// 더해 두고 아직 적용되지 않은 도구.
    static func added(_ actions: [DoctorAction]) -> String {
        String(localized: "추가했습니다: \(names(actions)) · 서버를 다시 시작하면 적용됩니다")
    }

    /// 같은 이름은 한 번만.
    static func names(_ actions: [DoctorAction]) -> String {
        var seen = Set<String>()
        return actions.map(\.toolName).filter { seen.insert($0).inserted }.joined(separator: ", ")
    }

    /// 메뉴의 이름. 이름이 겹치면 폴더를 붙여 가른다.
    static func menuTitle(_ action: DoctorAction, among actions: [DoctorAction]) -> String {
        actions.filter { $0.toolName == action.toolName }.count > 1 ? "\(action.toolName) (\(action.dir ?? ""))" : action.toolName
    }
}
