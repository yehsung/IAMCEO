import SwiftUI
import Observation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

@MainActor @Observable
final class SettingsNavigation {
    static let shared = SettingsNavigation()
    var pendingRuntime = false
    private(set) var revision = 0
    /// 0.2.11: 실행 환경을 연 뒤 확인 창을 바로 띄울 CLI(새 판 띠의 '업데이트', CLI 새 판 알림). 그 줄이 보이면 한 번 꺼내 쓴다.
    private(set) var pendingUpdate: (cli: String, at: Date)?
    /// 0.4.0: 이번에 열 자리가 버전과 업데이트가 있는 'AI 계정' 묶음인가(아니면 실행 환경).
    private(set) var opensAccounts = false
    func requestRuntime() { opensAccounts = false; pendingRuntime = true; revision &+= 1 }
    /// 새 판 알림에서 온 길. `cli` 가 있으면 그 CLI 의 확인 창까지, 없으면(새 판이 여럿이거나 직접 올려야 할 때) 묶음만 연다.
    func requestUpdate(cli: String?) { pendingUpdate = cli.map { ($0, Date()) }; requestRuntime(); opensAccounts = true }
    /// 그 CLI 의 요청이 30초 안에 있었으면 꺼내며 true. 늦게 나타난 줄이 오래된 요청으로 확인 창을 띄우지 않게 한다.
    func takeUpdate(cli: String, now: Date = Date()) -> Bool {
        guard let pending = pendingUpdate, pending.cli == cli else { return false }
        pendingUpdate = nil
        return now.timeIntervalSince(pending.at) < 30
    }
}

enum SettingsCloseAction: Equatable {
    case close, confirm, wait
    static func resolve(dirty: Bool, saving: Bool) -> Self {
        saving ? .wait : dirty ? .confirm : .close
    }
}

#if os(macOS)
/// Intercepts the title-bar close and Command-W without changing the app's other windows.
private struct SettingsCloseGuard: NSViewRepresentable {
    let dirty: Bool
    let saving: Bool
    let onWindow: (NSWindow) -> Void
    let onClose: () -> Void

    final class HostView: NSView {
        var installed: ((NSWindow) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { installed?(window) }
        }
    }
    @MainActor final class Coordinator: NSObject, NSWindowDelegate {
        var owner: SettingsCloseGuard
        weak var window: NSWindow?
        // NSObject's forwarding hooks are nonisolated; they only read this weak reference.
        nonisolated(unsafe) weak var previous: (any NSWindowDelegate)?
        init(_ owner: SettingsCloseGuard) { self.owner = owner }
        func attach(_ window: NSWindow) {
            guard self.window !== window || window.delegate !== self else { return }
            if self.window !== window { restore() }
            self.window = window; previous = window.delegate; window.delegate = self
            Task { @MainActor in owner.onWindow(window) }
        }
        func windowShouldClose(_ sender: NSWindow) -> Bool {
            switch SettingsCloseAction.resolve(dirty: owner.dirty, saving: owner.saving) {
            case .wait: return false
            case .confirm: owner.onClose(); return false
            case .close: return previous?.windowShouldClose?(sender) ?? true
            }
        }
        nonisolated override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || previous?.responds(to: selector) == true
        }
        nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
            previous?.responds(to: selector) == true ? previous : super.forwardingTarget(for: selector)
        }
        func restore() {
            if let window, window.delegate === self { window.delegate = previous }
            window = nil; previous = nil
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> HostView {
        let view = HostView()
        view.installed = { [weak coordinator = context.coordinator] in coordinator?.attach($0) }
        return view
    }
    func updateNSView(_ view: HostView, context: Context) {
        context.coordinator.owner = self
        if let window = view.window {
            context.coordinator.attach(window)
            window.isDocumentEdited = dirty
        }
    }
    static func dismantleNSView(_ view: HostView, coordinator: Coordinator) { coordinator.restore() }
}
#endif

// MARK: - Settings (macOS Settings window / iOS sheet)

/// The four parts of settings. Mac: a sidebar inside the settings window; iPhone: a list that pushes each part.
private enum SettingsSection: String, CaseIterable, Identifiable, Hashable {
    case general, ai, notifications
    #if os(iOS)
    /// 0.3.4: 위젯과 실시간 표시(iPhone 에만 있다).
    case widgets
    #endif
    case connection
    var id: String { rawValue }
    var title: String {
        switch self {
        case .general: String(localized: "일반")
        case .ai: String(localized: "AI 모델")
        case .notifications: String(localized: "settings.tab.notifications", defaultValue: "알림")
        #if os(iOS)
        case .widgets: String(localized: "위젯과 잠금화면")
        #endif
        case .connection: String(localized: "settings.tab.connection", defaultValue: "연결")
        }
    }
    /// 서버 설정을 보이는 묶음인가(연결 전에는 빈 안내).
    var needsServer: Bool {
        #if os(iOS)
        self != .connection && self != .widgets
        #else
        self != .connection
        #endif
    }
    var icon: String {
        switch self {
        case .general: "gearshape"
        case .ai: "cpu"
        case .notifications: "bell"
        #if os(iOS)
        case .widgets: "rectangle.on.rectangle"
        #endif
        case .connection: "network"
        }
    }
}

struct SettingsView: View {
    /// What the server does at this percentage: the bar on 팀 marks it, and a member past it is compacted by the
    /// server before its next piece of work (orchestrator `autoCompact`).
    static let compactAtHint = String(localized: "모델 전체 창 대비 비율이며(1M 창에서 40은 40만 토큰), 넘은 팀장은 하던 일이 끝나 쉴 때 압축합니다.")
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Mac: 이 창의 'QR 보기'.
    @State private var showsPairing = false
    /// What the screen edits. `base` is the server value the edits are measured against.
    @State private var draft = Settings()
    @State private var base = Settings()
    @State private var loaded = false
    /// Ranks switched to "직접 입력"; kept apart so an emptied field stays open (web `custom`).
    @State private var customRanks: Set<String> = []
    @State private var saveError: String?
    @State private var savedNotice = false
    /// 방금 저장한 것에 모델·생각 깊이가 들어 있었는가(팀장 세션이 다시 열린다).
    @State private var savedRanks = false
    @State private var noticeTask: Task<Void, Never>?
    @State private var busy: Busy?
    @State private var syncError: String?
    @State private var runtimeError: String?
    @State private var confirmLeave = false
    @State private var confirmDiscard = false
    @State private var editedNamespace = ""
    @State private var macAlerts = false
    @State private var baseMacAlerts = false
    @State private var savingLocal = false
    /// 다른 화면에서 이 묶음을 가리켜 열었다: 잠깐 표시하고 그 자리로 옮긴다.
    @State private var highlighted: AIGroup?
    /// 0.4.0: 실행 환경의 괜찮은 항목들을 폈는가(처음에는 접혀 있다).
    @State private var checksOpen = false
    /// B3·D8: the runtime check list and the diagnostics file of the connected server.
    @State private var doctor = DoctorPanel()
    /// 0.2.11: 점검표의 CLI 줄에 붙는 새 판·업데이트(CLIUpdateModels.swift).
    @State private var cliUpdates = CLIUpdatesPanel()
    #if os(macOS)
    @State private var settingsWindow: NSWindow?
    #endif

    /// Call before opening Settings; also works when its Mac window is already open.
    static func showRuntime() { SettingsNavigation.shared.requestRuntime() }
    /// The number field being typed in (its well gets the focus ring).
    @FocusState private var numberFocus: String?
    #if os(macOS)
    @State private var section: SettingsSection = SettingsView.launchSection ?? .general
    #else
    @State private var path: [SettingsSection] = SettingsView.launchSection.map { [$0] } ?? []
    #endif

    private enum Busy { case sync, runtime }
    /// AI 모델 화면에서 다른 화면이 가리켜 여는 묶음.
    private enum AIGroup: String { case runtime, accounts }

    /// The same three choices the first-run sheet offers (`PermissionModeChoice`).
    private typealias PermissionChoice = PermissionModeChoice
    private static let permissionChoices = PermissionModeChoice.settings

    private struct RankRow: Identifiable {
        let key: String
        let title: String
        let scope: String
        let cli: RankSettingsCLI
        var id: String { "\(cli.rawValue).\(key)" }
        /// Codex·Gemini 서브에이전트는 effort 를 따로 받지 않는다(Gemini 는 단계에 묶여 있다).
        var showsEffort: Bool {
            switch cli {
            case .claude: true
            case .codex, .gemini: key != "staff"
            }
        }
        /// 이 줄에서 모델 대신 고르는 단계(Gemini 서브에이전트). nil 이면 모델 목록이다.
        var tiers: [String]? { key == "staff" ? cli.subagentTiers : nil }
    }
    private static let rankRows = RankSettingsCLI.allCases.flatMap { cli in [
        RankRow(key: "manager", title: String(localized: "총괄"), scope: String(localized: "일을 나눠 맡기는 AI · 본사 AI도 같음"), cli: cli),
        RankRow(key: "lead", title: String(localized: "팀장"), scope: String(localized: "총괄이 일을 맡기는 팀원"), cli: cli),
        RankRow(key: "staff", title: String(localized: "서브에이전트"),
                scope: cli.subagentTiers == nil ? String(localized: "팀장이 나눠 맡기는 일") : String(localized: "팀장이 나눠 맡기는 일의 단계 · 실제 모델은 Antigravity가 정함"), cli: cli)
    ].filter { cli.editableRanks.contains($0.key) } }
    /// 0.4.0: 모든 프로젝트에 비서가 있는 서버에서는 '총괄' 줄이 PM 이다(직급표의 열쇠는 그대로 manager).
    private var namedRankRows: [RankRow] {
        guard store.serverSecretaryAlways else { return Self.rankRows }
        return Self.rankRows.map { row in
            switch row.key {
            case "manager": RankRow(key: row.key, title: "PM", scope: row.scope, cli: row.cli)
            case "lead": RankRow(key: row.key, title: row.title, scope: String(localized: "PM이 일을 맡기는 팀원"), cli: row.cli)
            default: row
            }
        }
    }
    /// 직급 설정을 보일 CLI. Gemini 는 서버가 알고(모델 목록에 gemini) 설정에 그 직급표가 실려 올 때만 보인다(0.2.9 까지의 서버에는 없다).
    private var rankCLIs: [RankSettingsCLI] { store.offeredCLIs.filter { $0 != .gemini || draft.geminiRanks != nil } }
    /// 화면에 보이는 직급 줄. 보이지 않는 줄(이 서버가 모르는 CLI)은 저장을 막지 않는다.
    private var shownRankRows: [RankRow] { let shown = rankCLIs; return namedRankRows.filter { shown.contains($0.cli) } }
    private static let tidyChoices = [0, 3, 6, 12, 24]
    /// B1: languages the lead and staff can write to the owner in (server `Settings.reportLanguage`).
    static let reportLanguages = ["ko", "en"]
    static let reportLanguageHint = String(localized: "총괄·팀장이 보고·결재 카드·할 일을 쓰는 언어입니다. 새 세션부터 적용됩니다.")
    /// Each language in its own name, so a reader of either language finds theirs.
    static func reportLanguageLabel(_ code: String) -> String { code == "ko" ? "한국어" : code == "en" ? "English" : code }
    /// Mac rank rows: the model and effort columns (the group caption lines up with them).
    private static let modelWidth: CGFloat = 176
    private static let effortWidth: CGFloat = 116

    /// Review hook for the read-only sample workspace (DEBUG): `--settings-section general|ai|notifications|connection`
    /// opens that part of settings (screenshots of each part).
    private static var launchSection: SettingsSection? {
        #if DEBUG
        guard LaunchOptions.demo, let raw = LaunchOptions.value(after: "--settings-section") else { return nil }
        return SettingsSection(rawValue: raw)
        #else
        return nil
        #endif
    }

    // MARK: State

    private var editable: Bool { store.canWrite && store.bootstrap != nil }
    private var saving: Bool { savingLocal || store.pendingActions.contains("settings") }
    /// A rank switched to "직접 입력" with nothing typed yet counts as an unsaved (and invalid) change, as on the web.
    private var pendingEmptyCustom: Bool { shownRankRows.contains { customRanks.contains($0.id) && model(of: $0).isEmpty } }
    private var isDirty: Bool { loaded && (Self.signature(draft) != Self.signature(base) || pendingEmptyCustom || macAlerts != baseMacAlerts) }
    private var firstModelError: String? { shownRankRows.lazy.compactMap { modelError(for: $0) }.first }
    private var canSave: Bool { editable && isDirty && firstModelError == nil && ownerNameValid && !saving && store.settingsConflict == nil }
    private var serverSignature: String { store.bootstrap.map { Self.signature($0.settings) } ?? "" }

    /// Which part holds unsaved edits (the dot on its sidebar item / list row). Together they cover `signature`.
    private func hasEdits(in section: SettingsSection) -> Bool {
        guard loaded else { return false }
        switch section {
        case .general: return Self.generalEdited(draft, base)
        case .ai: return RankSettingsEditing.signature(draft) != RankSettingsEditing.signature(base) || pendingEmptyCustom
            || draft.secretaryAutoSwitch?.on != base.secretaryAutoSwitch?.on
        case .notifications: return draft.notifyMac != base.notifyMac || draft.notifyCliUpdates != base.notifyCliUpdates || macAlerts != baseMacAlerts
        #if os(iOS)
        case .widgets: return false
        #endif
        case .connection: return false
        }
    }

    private var lockNotice: (title: String, detail: String)? {
        if store.connectionStatus != .connected { return (String(localized: "서버에 연결되지 않았습니다"), String(localized: "보이는 값은 마지막 동기화 기준이며 지금은 바꿀 수 없습니다.")) }
        return nil
    }

    var body: some View {
        container
            // Mac 의 설정은 본 창과 같은 Router 를 보는 따로 뜬 창이다. 본 창에서 연 시트가 여기에도 붙지 않게, 여기서 여는 것만 받는다.
            .projectManagementSheets(scope: isMac ? .settingsWindow : .all)
            .task { await store.refreshModels() }
            .onAppear {
                editedNamespace = store.writeNamespace; syncFromStore()
                #if os(macOS)
                macAlerts = MacNotificationService.shared.enabled; baseMacAlerts = macAlerts
                #endif
                if SettingsNavigation.shared.pendingRuntime { revealRuntime() }
                #if os(macOS)
                if store.bootstrap == nil, !store.isDemo, Self.launchSection == nil { section = .connection }
                #endif
                #if DEBUG
                // Review hook (sample only, never saved): `--settings-dirty` makes two unsaved edits, one of them invalid,
                // so the save bar and the section dots can be screenshotted.
                if store.isDemo, loaded, LaunchOptions.arguments.contains("--settings-dirty"), let lead = Self.rankRows.first(where: { $0.cli == .claude && $0.key == "lead" }) {
                    draft.maxConcurrentTurns += 1
                    // 비서 AI 자동 전환을 끄려는 때의 안내.
                    if draft.secretaryAutoSwitch?.on == true { draft.secretaryAutoSwitch?.on = false }
                    customRanks.insert(lead.id)
                    setModel("opus 1m", for: lead)
                }
                #endif
            }
            .onChange(of: SettingsNavigation.shared.revision) { _, _ in revealRuntime() }
            .onChange(of: serverSignature) { _, _ in syncFromStore() }
            // 이 화면이 견주지 않는 칸(대표님에 대한 기억 등)이 다른 기기에서 바뀌어도 판 번호는 오른다. 고친 것이 없으면 새 번호에서 시작한다.
            .onChange(of: store.writeRevisions?.settings) { _, _ in syncFromStore() }
            .onChange(of: Self.signature(draft)) { _, _ in
                saveError = nil
                if loaded { store.setSettingsDraft(draft) }
            }
            .onChange(of: store.writeNamespace) { _, namespace in
                editedNamespace = namespace; loaded = false; customRanks = []; saveError = nil; syncFromStore()
            }
            #if os(macOS)
            // 주 창의 QR 창(router.showPairing)과 따로 둔다. 하나를 함께 쓰면 두 창에 같이 뜬다.
            .sheet(isPresented: $showsPairing) { MacPairingSheet() }
            .background(SettingsCloseGuard(dirty: isDirty, saving: saving, onWindow: { settingsWindow = $0 }, onClose: { confirmDiscard = true }))
            #endif
            .confirmationDialog("저장하지 않은 변경이 있습니다", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("저장하고 닫기") { Task { await saveAndClose() } }.disabled(!canSave)
                Button("버리고 닫기", role: .destructive) { revert(); finishClosing() }.disabled(saving)
                Button("취소", role: .cancel) {}
            }
    }

    // MARK: Frame

    #if os(macOS)
    /// System Settings: the four parts in a sidebar, the chosen part on the right, the save bar pinned under it.
    private var container: some View {
        HStack(spacing: 0) {
            sidebar
            page(section)
                .id(section)
                .modifier(SaveBarDock(bar: saveBarHost))
        }
        // 깔끔: 역할 이름 아래 설명('본사 AI도 같음')이 낱말 가운데서 끊기지 않는 폭.
        .frame(width: CE.macClean ? 812 : 780, height: 700)
        .background { AmbientBackground() }
        .modifier(SettingsTitleBand())
        .navigationTitle(section.title)
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(SettingsSection.allCases) { item in sidebarItem(item) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 12)
        .frame(width: 196)
        .frame(maxHeight: .infinity, alignment: .top)
        .background {
            (CE.isStandard ? Color.black.opacity(0.24) : CE.macClean ? CE.railFill : CE.palette.sidebar)
                .overlay(alignment: .trailing) { if !CE.macClean { Rectangle().fill(CE.line).frame(width: CE.borderWidth) } }
                .ignoresSafeArea()
        }
    }

    private func sidebarItem(_ item: SettingsSection) -> some View {
        let selected = section == item
        let dirty = hasEdits(in: item)
        // web .pj--foot: 40 tall, 14/500, radius 13, padding 7/12.
        return Button { section = item } label: {
            HStack(spacing: 10) {
                sectionIcon(item, size: 24)
                Text(item.title).font(.ceSystem(size: 14, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? CE.ink : CE.ink2).lineLimit(1)
                Spacer(minLength: 4)
                if dirty { unsavedDot(item) }
            }
            .padding(.horizontal, 10)
            .frame(height: 40)
        }
        .buttonStyle(SettingsNavStyle(selected: selected))
        .accessibilityLabel(dirty ? "\(item.title), \(unsavedLabel(item))" : item.title)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
    #else
    /// iPhone: the four parts as a list; each pushes its page. The save bar stays pinned under every page.
    private var container: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    notices
                    SettingsGroup {
                        ForEach(Array(SettingsSection.allCases.enumerated()), id: \.element) { index, item in
                            if index > 0 { RowDivider(inset: 40) }
                            NavigationLink(value: item) { sectionLink(item) }
                                .buttonStyle(.plain)
                        }
                    }
                }
                .padding(16)
            }
            .scrollBounceBehavior(.basedOnSize)
            .background { AmbientBackground() }
            .navigationTitle("설정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { phoneSettingsActions }
            .navigationDestination(for: SettingsSection.self) { item in
                page(item)
                    .background { AmbientBackground() }
                    .navigationTitle(item.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { phoneSettingsActions }
            }
        }
        .ceBar(.bottom) { saveBarHost }
        .interactiveDismissDisabled(isDirty)
        .holdsForNotification(isDirty || saving)
    }

    @ToolbarContentBuilder private var phoneSettingsActions: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) { Button("취소") { close() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
            Button("저장") { Task { await saveAndClose() } }.disabled(isDirty && !canSave || saving)
        }
    }

    private func sectionLink(_ item: SettingsSection) -> some View {
        let dirty = hasEdits(in: item)
        return HStack(spacing: 12) {
            sectionIcon(item, size: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).font(SetupFont.row).foregroundStyle(CE.ink)
                Text(summary(item)).font(SetupFont.hint).foregroundStyle(CE.ink2).lineLimit(1)
            }
            Spacer(minLength: 8)
            if dirty { unsavedDot(item) }
            Image(systemName: "chevron.right").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(dirty ? unsavedLabel(item) : "")
    }

    /// One line under each part on the iPhone list: its current value at a glance (nothing made up before the first load).
    private func summary(_ item: SettingsSection) -> String {
        if item.needsServer && !loaded { return String(localized: "연결 후 표시") }
        switch item {
        case .general:
            return String(localized: "\(permissionChoice.title) · 동시 실행 \(draft.maxConcurrentTurns)개")
        case .ai:
            func name(_ rank: String) -> String {
                let value = settingsTrim(draft.rankConfig(rank, cli: .claude)?.model ?? "")
                return value.isEmpty ? String(localized: "기본값") : value
            }
            return store.serverSecretaryAlways ? String(localized: "PM \(name("manager")) · 팀장 \(name("lead"))")
                                                 : String(localized: "총괄 \(name("manager")) · 팀장 \(name("lead"))")
        case .notifications:
            var parts = ["Mac \(draft.notifyMac ? String(localized: "켬") : String(localized: "끔"))"]
            if let service = store.pushNotifications {
                // The same rule as the switch on the 알림 page. This phone's own state comes first.
                let on = PhonePushSwitch.isOn(service.state, device: store.pushSettings.device(id: service.installationID))
                parts.insert("iPhone \(on ? String(localized: "켬") : String(localized: "끔"))", at: 0)
            }
            return parts.joined(separator: " · ")
        case .widgets:
            return store.glance?.isLive == true ? String(localized: "실시간 표시 켬") : String(localized: "CPU·메모리·저장공간·작업 상태·AI 한도")
        case .connection:
            return connectionSummary().text
        }
    }
    #endif

    private func sectionIcon(_ item: SettingsSection, size: CGFloat) -> some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        // 깔끔: 타일 없이 선 아이콘만.
        return Image(systemName: item.icon)
            .font(.ceSystem(size: size * (CE.borderless ? 0.64 : 0.46), weight: CE.borderless ? .regular : .semibold))
            .foregroundStyle(CE.accent)
            .frame(width: size, height: size)
            .background(CE.borderless ? .clear : CE.violet.opacity(0.16), in: tile)
            .overlay { if !CE.borderless { tile.strokeBorder(CE.violet.opacity(0.3)) } }
            .accessibilityHidden(true)
    }

    /// Unsaved edits in that part; red when one of them cannot be saved as is.
    private func unsavedDot(_ item: SettingsSection) -> some View {
        let invalid = hasInvalidEdit(item)
        return Circle().fill(invalid ? CE.danger : CE.accent).frame(width: 7, height: 7)
            .shadow(color: CE.setupRim((invalid ? CE.danger : CE.violet).opacity(0.7)), radius: 4)
            .help(invalid ? "고쳐야 저장할 수 있는 변경이 있습니다" : "저장하지 않은 변경이 있습니다")
            .accessibilityHidden(true)
    }

    private func hasInvalidEdit(_ item: SettingsSection) -> Bool { item == .ai && firstModelError != nil }

    /// What the dot says to VoiceOver.
    private func unsavedLabel(_ item: SettingsSection) -> String {
        hasInvalidEdit(item) ? String(localized: "고쳐야 저장할 수 있는 변경 있음") : String(localized: "저장하지 않은 변경 있음")
    }

    /// One part of settings, scrolling under the save bar.
    private func page(_ item: SettingsSection) -> some View {
        ScrollViewReader { scroll in
          ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                notices
                sectionContent(item)
            }
            .padding(.horizontal, isMac ? 24 : 16)
            .padding(.top, isMac ? 20 : 12)
            .padding(.bottom, isMac ? 28 : 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task(id: "\(SettingsNavigation.shared.revision):\(highlighted?.rawValue ?? "")") {
            guard let target = highlighted, item == .ai else { return }
            await Task.yield()
            // The checklist and the accounts load after the screen opens and change the heights: scroll again as they arrive
            // (11-25 smoke: one scroll landed below the new-version rows).
            for wait in [0, 250, 350, 600] {
                if wait > 0 { try? await Task.sleep(for: .milliseconds(wait)) }
                guard !Task.isCancelled, highlighted == target else { return }
                scroll.scrollTo(target.rawValue, anchor: .top)
            }
        }
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        #endif
        }
    }

    /// Read-only and conflict notices, at the top of every part.
    @ViewBuilder private var notices: some View {
        if store.bootstrap != nil {
            if let lockNotice {
                InlineNotice(tone: .attention, icon: "wifi.slash", title: lockNotice.title, detail: lockNotice.detail)
            }
            if store.settingsConflict != nil {
                VStack(alignment: .leading, spacing: 8) {
                    InlineNotice(title: String(localized: "다른 기기에서 설정이 바뀌었습니다"), detail: String(localized: "적은 내용은 남아 있습니다. 새 설정을 확인한 뒤 저장해 주세요."))
                    HStack(spacing: 8) {
                        Button("새 설정 불러오기") { revert() }.ceSecondaryButton().controlSize(.small)
                        Button("내 변경 다시 검토") { reviewChanges() }.ceSecondaryButton().controlSize(.small)
                    }.disabled(saving)
                }
            }
        }
    }

    @ViewBuilder private func sectionContent(_ item: SettingsSection) -> some View {
        if store.bootstrap == nil && item.needsServer {
            // W(0.2.5, 리뷰 lang-1): 앱 화면 언어는 이 기기의 설정이라 연결 전에도 바꾼다(서버 설정은 연결한 뒤에).
            if item == .general { appLanguageGroup }
            // web .empty: 16/600 title, 14 ink-2 line, generous room; no tile, the page itself is the surface.
            EmptyTile(icon: "wifi.slash", title: String(localized: "서버에 연결하면 볼 수 있습니다"),
                      detail: isMac ? String(localized: "메인 창에서 서버에 연결하세요.") : String(localized: "서버에 연결하면 설정을 볼 수 있습니다."), framed: false)
                .padding(.vertical, 16)
        } else {
            switch item {
            case .general: generalSection
            case .ai: aiSection
            case .notifications: notificationsSection
            #if os(iOS)
            case .widgets: WidgetSettingsView()
            #endif
            case .connection: connectionSection
            }
        }
        if item == .general {
            SettingsGroup {
                Link("개인정보 처리방침", destination: URL(string: "https://github.com/yehsung/IAMCEO/blob/main/PRIVACY.md")!)
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, minHeight: isMac ? 56 : 52, alignment: .leading)
            }
        }
    }

    // MARK: 일반

    private var permissionChoice: PermissionChoice {
        Self.permissionChoices.first { $0.id == draft.permissionMode }
            ?? PermissionChoice(id: draft.permissionMode, title: draft.permissionMode, detail: "")
    }

    private var generalSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            // W(0.2.5): 이 기기의 앱 화면 언어. 서버 설정이 아니라 연결 없이도, 샘플에서도 바꾼다.
            appLanguageGroup
            SettingsGroup(String(localized: "운영"), footnote: String(localized: "세션은 샌드박스 없이 실행됩니다. 권한은 새 세션부터 적용됩니다.")) {
                // web .st-perms: three explained choices, the server default marked 기본.
                SettingsRow(String(localized: "권한"), stacked: true) {
                    SettingsChoiceTiles(options: permissionOptions, selection: draft.permissionMode, label: String(localized: "권한")) { draft.permissionMode = $0 }
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "동시 실행"), hint: String(localized: "넘치면 차례를 기다립니다"), hintBelowOnPhone: true) {
                    numberControl(String(localized: "동시 실행"), unit: String(localized: "개"), value: $draft.maxConcurrentTurns, range: 1...64)
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "팀장 수 경보"), hint: store.serverSecretaryAlways ? String(localized: "넘으면 PM에게 잠재울 후보를 알립니다") : String(localized: "넘으면 총괄에게 잠재울 후보를 알립니다"), hintBelowOnPhone: true) {
                    numberControl(String(localized: "팀장 수 경보"), unit: String(localized: "명"), value: $draft.maxAwakeWorkers, range: 1...256)
                }
                RowDivider(inset: 0)
                if let hours = draft.idleSleepHours {
                    SettingsRow(String(localized: "쉬는 팀장 재우기"), hint: String(localized: "메모리를 비웁니다. 일을 맡기면 대화를 이어서 엽니다"), hintBelowOnPhone: true) { idleSleepMenu(hours) }
                    RowDivider(inset: 0)
                }
                SettingsRow(String(localized: "문맥 기준"), hint: Self.compactAtHint, hintBelowOnPhone: true) {
                    numberControl(String(localized: "문맥 기준"), unit: "%", value: $draft.compactAtPct, range: 1...100, step: 5)
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "판 정리 주기"), hint: store.serverSecretaryAlways ? String(localized: "PM이 쉬고 바뀐 게 있을 때만 판을 맞춥니다") : String(localized: "총괄이 쉬고 바뀐 게 있을 때만 판을 맞춥니다"), hintBelowOnPhone: true) { tidyMenu }
                // B1: only on a server that reports the setting; an older server would refuse the key.
                if showsReportLanguage {
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "보고 언어"), hint: store.serverSecretaryAlways ? String(localized: "비서·PM·팀장이 글과 보고, 결재 카드를 쓰는 언어입니다. 새 세션부터 적용됩니다.") : Self.reportLanguageHint, hintBelowOnPhone: true) { reportLanguageMenu }
                }
                // 0.4.0: 이름을 받는 서버에만.
                if store.serverOwnerAddress {
                    RowDivider(inset: 0)
                    SettingsRow(OwnerNameText.label, hint: ownerNameValid ? OwnerNameText.note : OwnerNameText.invalid, hintTone: ownerNameValid ? CE.ink2 : CE.danger,
                                hintBelowOnPhone: true) { ownerNameField }
                }
                if isMac, store.serverFeatures.ownerMemory, !store.isDemo {
                    RowDivider(inset: 0)
                    SettingsRow(store.calling(OwnerMemoryText.title), hint: OwnerMemoryText.shared) { OwnerMemoryButton() }
                }
            }
            .disabled(!editable || saving)
            #if os(macOS)
            ScheduleSettingsGroup()
            #endif
            if showsChecks { checksGroup.disabled(!editable || saving) }
            WebBrowserGroup(editable: editable)
            BuildQueueGroup(editable: editable)
            SettingsProjectsGroup(editable: editable)
        }
    }

    /// 비서 모드를 켠 프로젝트에서만 도는 검사라, 그런 프로젝트가 없으면 설정이 예전과 같게 숨긴다.
    private var showsChecks: Bool { draft.checks != nil && store.projects.contains { $0.secretaryMode == true } }
    /// 0.4.0 자동 검사(A-6). 칸을 주는 서버에만 있다. 빠짐 확인을 끄면 서버는 글 확인도 돌리지 않으므로 흐리게 둔다.
    private var checksGroup: some View {
        SettingsGroup(String(localized: "자동 검사"), footnote: String(localized: "지켜보기는 돌려보내지 않고 기록만 해요.")) {
            SettingsRow(String(localized: "시킨 일 빠짐 확인"), hint: store.calling(String(localized: "대표님이 시킨 일을 하나씩 나눠, 빠진 채 완료하면 돌려보내요.")), stacksOnPhone: true) {
                checkSegments(String(localized: "시킨 일 빠짐 확인"), \.items)
            }
            RowDivider(inset: 0)
            SettingsRow(String(localized: "보낸 글 그대로 확인"), hint: String(localized: "“이 글 그대로”라고 준 글이 바뀌면 돌려보내요."), stacksOnPhone: true) {
                checkSegments(String(localized: "보낸 글 그대로 확인"), \.text)
            }
            .disabled(draft.checks?.items == .off)
            .opacity(draft.checks?.items == .off ? 0.45 : 1)
        }
    }
    private func checkSegments(_ label: String, _ key: WritableKeyPath<CheckSettings, CheckMode>) -> some View {
        SettingsSegments(options: CheckMode.allCases.map { SettingsSegments.Option(id: $0.rawValue, title: Self.checkLabel($0)) },
                         selection: (draft.checks?[keyPath: key] ?? .watch).rawValue, label: label, fill: !isMac) { picked in
            if let mode = CheckMode(rawValue: picked) { draft.checks?[keyPath: key] = mode }
        }
        .fixedSize(horizontal: isMac, vertical: false)
    }
    static func checkLabel(_ mode: CheckMode) -> String {
        switch mode {
        case .off: String(localized: "끔")
        case .watch: String(localized: "지켜보기")
        case .on: String(localized: "켬")
        }
    }

    /// The three known modes, plus a mode the server holds that this app does not know (shown, not replaced).
    private var permissionOptions: [SettingsChoiceTiles.Option] {
        var options = Self.permissionChoices.map { SettingsChoiceTiles.Option(id: $0.id, title: $0.title, detail: $0.detail, badge: $0.badge) }
        if !Self.permissionChoices.contains(where: { $0.id == draft.permissionMode }) {
            options.append(SettingsChoiceTiles.Option(id: draft.permissionMode, title: draft.permissionMode, detail: String(localized: "서버에 저장된 값입니다")))
        }
        return options
    }

    private func idleSleepMenu(_ current: Int) -> some View {
        SetupMenu(Self.idleSleepLabel(current), compact: true, label: String(localized: "쉬는 팀장 재우기")) {
            ForEach(Array(Set([0, 12, 24, 72, 168, base.idleSleepHours ?? 24, current])).sorted(), id: \.self) { hours in
                Toggle(Self.idleSleepLabel(hours), isOn: menuCheck(current == hours) { draft.idleSleepHours = hours })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }
    static func idleSleepLabel(_ hours: Int) -> String {
        hours == 0 ? String(localized: "끔") : hours % 24 == 0 ? String(localized: "\(hours / 24)일 뒤") : String(localized: "\(hours)시간 뒤")
    }

    private var tidyMenu: some View {
        let current = Int(draft.boardTidyHours.rounded())
        return SetupMenu(tidyLabel(current), compact: true, label: String(localized: "판 정리 주기")) {
            ForEach(tidyOptions, id: \.self) { hours in
                Toggle(tidyLabel(hours), isOn: menuCheck(current == hours) { draft.boardTidyHours = Double(hours) })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }

    /// Fixed choices plus any custom value the server holds, so it is shown instead of silently replaced.
    private var tidyOptions: [Int] {
        Array(Set(Self.tidyChoices + [Int(base.boardTidyHours.rounded()), Int(draft.boardTidyHours.rounded())])).sorted()
    }

    private func tidyLabel(_ hours: Int) -> String { hours == 0 ? String(localized: "끔") : hours == 24 ? String(localized: "매일") : String(localized: "settings.hours", defaultValue: "\(hours)시간") }

    /// B1: shown when the server reports the value (older servers send nothing), and in the sample.
    private var showsReportLanguage: Bool { base.reportLanguage != nil }

    private var reportLanguageMenu: some View {
        let current = draft.reportLanguage ?? "ko"
        // A value the server holds that this app does not know is shown, not silently replaced.
        let options = Self.reportLanguages + (Self.reportLanguages.contains(current) ? [] : [current])
        return SetupMenu(Self.reportLanguageLabel(current), compact: true, label: String(localized: "보고 언어")) {
            ForEach(options, id: \.self) { code in
                Toggle(Self.reportLanguageLabel(code), isOn: menuCheck(current == code) { draft.reportLanguage = code })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }

    private var ownerNameValid: Bool { OwnerName.saved(draft.ownerAddress ?? "") != nil }
    private var ownerNameField: some View {
        TextField(OwnerNameText.label, text: Binding(get: { draft.ownerAddress ?? "" }, set: { draft.ownerAddress = $0 }), prompt: Text(OwnerNameText.placeholder).foregroundStyle(CE.ink3))
            .labelsHidden().font(SetupFont.input).autocorrectionDisabled()
            .focused($numberFocus, equals: OwnerNameText.label)
            .onSubmit { Task { await save() } }
            .frame(width: isMac ? 180 : 150)
            .settingsWell(focused: numberFocus == OwnerNameText.label)
    }

    /// A typed number with its unit and a stepper, at the right of a row.
    private func numberControl(_ title: String, unit: String, value: Binding<Int>, range: ClosedRange<Int>, step: Int = 1) -> some View {
        let clamped = Binding<Int>(get: { value.wrappedValue }, set: { value.wrappedValue = min(max($0, range.lowerBound), range.upperBound) })
        // web .st-number: 15 tabular digits in an input well, unit 14 ink-2. Wide enough for three digits (up to 256).
        return HStack(spacing: 8) {
            TextField(title, value: clamped, format: .number)
                .labelsHidden()
                .font(SetupFont.input)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .focused($numberFocus, equals: title)
                .onSubmit { Task { await save() } }
                .frame(width: isMac ? 34 : 38)
                .settingsWell(focused: numberFocus == title)
            Text(unit).font(SetupFont.value).foregroundStyle(CE.ink2)
                .frame(minWidth: 16, alignment: .leading)
            Stepper(title, value: clamped, in: range, step: step).labelsHidden()
        }
        .fixedSize()
    }

    // MARK: AI 모델

    /// 위에서 아래로: 지금 손볼 것이 있는가(없으면 한 줄) → AI 도구마다 계정·버전·업데이트 → 역할마다 쓰는 모델 → 사용량.
    private var aiSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            runtimeGroup
                .id(AIGroup.runtime.rawValue)
                .overlay { highlight(.runtime) }
            // 0.2.8: 이 Mac 의 CLI 가 쓰는 계정과 로그인(Views/CLIAccountsView.swift). 옛 서버면 그리지 않는다.
            // 0.4.0: 버전·새 판·업데이트도 그 도구의 줄에 붙는다(예전에는 아래 점검표에 따로 있었다).
            CLIAccountsGroup(updating: shownCLIUpdates.map(\.cli)) { cli in
                if let info = cliUpdate(for: cli) { CLIUpdateLine(info: info, panel: cliUpdates) }
            }
            .id(AIGroup.accounts.rawValue)
            .overlay { highlight(.accounts) }
            SecretaryAutoSwitchGroup(draft: $draft.secretaryAutoSwitch, saved: base.secretaryAutoSwitch, enabled: editable && !saving)
            ranksGroup
            // T(F6): 팀원·프로젝트·날짜별 사용량(Views/UsageView.swift). 옛 서버면 그리지 않는다.
            UsageGroup()
        }
    }

    @ViewBuilder private func highlight(_ group: AIGroup) -> some View {
        if highlighted == group {
            let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
            // 깔끔: 테두리 대신 잠깐 옅은 파랑을 덮는다.
            if CE.borderless { shape.fill(CE.live.opacity(0.08)).allowsHitTesting(false) }
            else { RoundedRectangle(cornerRadius: CERadius.control).stroke(CE.accent, lineWidth: 2).allowsHitTesting(false) }
        }
    }

    /// B3: the server's check list (GET /api/doctor). 0.4.0: only what needs doing is spelled out; everything that is fine
    /// is one folded line. An older server does not know the list: `DoctorReport.fallback` says what
    /// /api/runtime knows in the same shape. The sample has nothing to check.
    private var runtimeGroup: some View {
        let served = store.isDemo ? nil : doctor.report.flatMap { $0.checks.isEmpty ? nil : $0.checks }
        let checking = served == nil && !store.isDemo && !doctor.unsupported && doctor.error == nil, connected = store.connectionStatus == .connected
        // 점검표를 모르는 옛 서버만 아는 것으로 대신한다. 확인하는 중이거나 읽지 못했으면(샘플도) 정상이라고 말하지 않는다.
        let summary = DoctorSummary(served ?? (doctor.unsupported && !store.isDemo ? DoctorReport.fallback(store.runtime) : []))
        let empty = summary.problems.isEmpty && summary.rest.isEmpty
        let footnote: String? = !checksOpen || empty ? nil
            : served != nil ? String(localized: "\(store.serverIsThisMac ? String(localized: "place.this_mac", defaultValue: "이 Mac") : String(localized: "연결된 Mac"))의 서버가 확인한 결과입니다. 로그인은 CLI가 남긴 기록으로 봅니다.")
            : String(localized: "로그인은 세션을 열 때 확인합니다.")
        return VStack(alignment: .leading, spacing: 10) {
            SettingsGroup(String(localized: "실행 환경"), footnote: footnote, accessory: {
                if !store.isDemo {
                    SettingsRefreshButton(label: String(localized: "실행 환경 다시 확인"), busy: busy == .runtime || doctor.loading) { Task { await refresh(.runtime) } }
                        .disabled(store.connectionStatus != .connected || store.isLoading || busy != nil)
                }
            }) {
                if empty {
                    SettingsRow(store.isDemo ? String(localized: "샘플에는 연결된 실행 환경이 없습니다.") : checking && !connected ? String(localized: "연결되면 불러옵니다") : checking ? String(localized: "확인하는 중입니다") : String(localized: "아직 확인하지 못했습니다")) {
                        if checking, connected { ProgressView().controlSize(.small) }
                    }
                }
                ForEach(Array(summary.problems.enumerated()), id: \.element.id) { index, check in
                    if index > 0 { RowDivider(inset: 0) }
                    DoctorProblemRow(check: check, advice: store.isDemo ? nil : DoctorSignInButton.advice(for: check, in: store.cliAccounts)) { checkFooter(check) }
                }
                if !doctor.actionNotes.isEmpty {
                    if !summary.problems.isEmpty { RowDivider(inset: 0) }
                    DoctorNotes(notes: doctor.actionNotes)
                }
                if !summary.rest.isEmpty {
                    if !summary.problems.isEmpty || !doctor.actionNotes.isEmpty { RowDivider(inset: 0) }
                    DoctorSummaryRow(summary: summary, isExpanded: $checksOpen)
                    if checksOpen {
                        ForEach(summary.rest) { check in
                            RowDivider(inset: 0)
                            DoctorRestRow(check: check) { checkFooter(check) }
                        }
                    }
                }
                // 문제를 알릴 때 쓰는 파일이라, 문제가 있거나 편 때만 보인다.
                if showsDiagnostics, checksOpen || !summary.problems.isEmpty || empty {
                    RowDivider(inset: 0)
                    diagnosticsRow
                }
            }
            if let runtimeError { SetupError(runtimeError).padding(.horizontal, SetupMetrics.groupInset) }
            else if !store.isDemo, let error = doctor.error { SetupError(String(localized: "점검표를 읽지 못했습니다. \(error)")).padding(.horizontal, SetupMetrics.groupInset) }
        }
        // A new connection reads its own list; coming back to this part keeps the last one while it re-reads.
        .task(id: store.isDemo ? nil : store.api.map { ObjectIdentifier($0) }) {
            guard !store.isDemo else { return }
            cliUpdates.attach(store.api)
            await doctor.attach(store.api)
        }
        // 0.2.11: 서버 스냅샷이 따라잡은 이 기기 값은 버린다. 업데이트가 끝나면(끝·실패) 점검표를 다시 읽는다(판·'새 판' 글이 바뀐다).
        .onChange(of: store.bootstrap?.cliUpdates) { _, updates in cliUpdates.noteServer(updates) }
        .onChange(of: cliUpdateEndings) { _, _ in Task { await doctor.load(store.api) } }
        // 도는 업데이트가 있는 동안은 실시간 소식이 늦어도 진행이 보이게 몇 초마다 읽는다(옛 서버면 읽지 않는다).
        .task(id: cliUpdateActive) {
            guard cliUpdateActive else { return }
            for _ in 0..<600 {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                await cliUpdates.load(store.api)
                if !cliUpdateActive { return }
            }
        }
    }

    /// 점검 줄 아래에 붙는 단추(DoctorActionsView.swift). 샘플에는 없다.
    @ViewBuilder private func checkFooter(_ check: DoctorCheck) -> some View {
        if !store.isDemo {
            DoctorSignInButton(check: check) { await doctor.load(store.api) }
            if !check.actions.isEmpty { DoctorActionsFooter(check: check, panel: doctor) }
        }
    }

    /// 0.2.11: 점검표 id(claude·codex·gemini)의 CLI 새 판 상태. 샘플·옛 서버(칸 없음)는 nil.
    private func cliUpdate(for checkID: String) -> CLIUpdateInfo? {
        guard !store.isDemo, ["claude", "codex", "gemini"].contains(checkID), let updates = store.bootstrap?.cliUpdates else { return nil }
        return cliUpdates.shown(checkID, server: updates)
    }
    private var shownCLIUpdates: [CLIUpdateInfo] {
        ["claude", "codex", "gemini"].compactMap(cliUpdate(for:))
    }
    /// 끝난 업데이트들의 표시. 바뀌면(새로 끝남) 점검표를 다시 읽는다.
    private var cliUpdateEndings: String {
        shownCLIUpdates.compactMap { info in info.run.flatMap { $0.active ? nil : "\($0.id):\($0.phase)" } }.joined(separator: ",")
    }
    private var cliUpdateActive: Bool { shownCLIUpdates.contains { $0.run?.active == true } }

    /// D8: only the Mac app on the server's own Mac makes the file (the server takes the request from this Mac only).
    private var showsDiagnostics: Bool {
        #if os(macOS)
        !store.isDemo && store.serverIsThisMac && store.api != nil && !doctor.unsupported
        #else
        false
        #endif
    }

    private var diagnosticsHint: String {
        if let error = doctor.diagnoseError { return error }
        if let file = doctor.diagnostics { return "\(file.path) · \(file.sizeText)" }
        return String(localized: "문제를 알릴 때 보낼 파일을 만듭니다. 버전·상태·로그 끝부분을 담고, 대화 내용과 접속 코드는 넣지 않습니다.")
    }

    @ViewBuilder private var diagnosticsRow: some View {
        #if os(macOS)
        let file = doctor.diagnostics
        SettingsRow(String(localized: "진단 파일"), hint: diagnosticsHint, hintTone: doctor.diagnoseError != nil ? CE.danger : CE.ink2,
                    monoHint: doctor.diagnoseError == nil && file != nil) {
            HStack(spacing: 8) {
                if let file {
                    Button("Finder에서 보기") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: file.path)]) }
                        .ceSecondaryButton().controlSize(.small)
                }
                Button(doctor.diagnosing ? "만드는 중" : file == nil ? "진단 파일 만들기" : "다시 만들기") { Task { await doctor.makeDiagnostics(store.api) } }
                    .ceSecondaryButton().controlSize(.small)
                    .disabled(doctor.diagnosing || store.connectionStatus != .connected)
            }
        }
        #endif
    }

    /// 역할(직급)마다 쓰는 모델과 생각 깊이. 한 카드 안에서 AI 도구마다 작은 제목으로 나눈다.
    private var ranksGroup: some View {
        let clis = rankCLIs
        var notes = [String(localized: "'기본값'은 그 AI 도구가 정한 모델을 그대로 씁니다. 추론 강도가 높을수록 꼼꼼하지만 오래 걸리고 사용량이 늘어납니다.")]
        if store.serverSecretaryAlways { notes.append(String(localized: "비서가 쓸 AI는 프로젝트마다 프로젝트 설정에서 고릅니다.")) }
        notes.append(String(localized: "팀원별로 지정한 값이 먼저입니다. 저장하면 쉬는 팀장은 같은 대화로 차례로 다시 열리고, 일하는 팀장은 턴이 끝난 뒤, 잠든 팀장은 깨울 때 바뀝니다."))
        return SettingsGroup(String(localized: "역할별 모델"), footnote: notes.joined(separator: "\n")) {
            ForEach(Array(clis.enumerated()), id: \.element) { index, cli in
                if index > 0 { RowDivider(inset: 0) }
                rankHeader(cli)
                ForEach(Array(namedRankRows.filter { $0.cli == cli }.enumerated()), id: \.element.id) { row, rank in
                    if row > 0 { RowDivider(inset: 0) }
                    rankRow(rank)
                }
                .disabled(!editable || saving)
            }
        }
    }

    /// 카드 안의 작은 제목: AI 이름과 오른쪽 두 칸의 이름.
    private func rankHeader(_ cli: RankSettingsCLI) -> some View {
        HStack(spacing: 16) {
            Text(cli.title).font(SetupFont.label).foregroundStyle(CE.ink)
                .accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
            // web .st-ranks thead th: 13/600 ink-2, over the value in each select.
            #if os(macOS)
            HStack(spacing: 8) {
                Text("모델").padding(.leading, 11).frame(width: Self.modelWidth, alignment: .leading)
                Text("생각 깊이").padding(.leading, 11).frame(width: Self.effortWidth, alignment: .leading)
            }
            .font(SetupFont.label).foregroundStyle(CE.ink2)
            .accessibilityHidden(true)
            #else
            Text("모델 · 생각 깊이").font(SetupFont.label).foregroundStyle(CE.ink2).accessibilityHidden(true)
            #endif
        }
        .padding(.top, 14).padding(.bottom, 2)
    }

    private func rankRow(_ rank: RankRow) -> some View {
        let overrides = rank.cli == .claude && rank.key != "staff" ? (store.bootstrap?.rankOverrides[rank.key] ?? 0) : 0
        let invalid = modelError(for: rank)
        let scope = overrides > 0 ? String(localized: "\(rank.scope) · 팀원별 지정 \(overrides)명") : rank.scope
        #if os(macOS)
        // web .st-ranks: 8 above and below a 44pt line (min-height 60); the rank 14.5/620, its scope 12.5 ink-2.
        return HStack(alignment: invalid != nil ? .top : .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text(rank.title).font(SetupFont.row).foregroundStyle(CE.ink)
                Text(scope).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    modelColumn(rank).frame(width: Self.modelWidth)
                    Group {
                        if rank.showsEffort { effortMenu(rank) }
                        else {
                            Text("기본값").font(SetupFont.select).foregroundStyle(CE.ink3)
                                .padding(.leading, 11).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(width: Self.effortWidth)
                }
                if let invalid {
                    Text(invalid).font(SetupFont.hint).foregroundStyle(CE.danger)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(width: Self.modelWidth + 8 + Self.effortWidth)
        }
        .padding(.vertical, 12)
        .frame(minHeight: 60)
        #else
        return VStack(alignment: .leading, spacing: 8) {
            // 설명이 한 줄에 들어가지 않으면(큰 글자, 긴 설명, 영어) 자르지 않고 이름 아래로 내린다.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(rank.title).font(SetupFont.row).foregroundStyle(CE.ink)
                    Text(scope).font(SetupFont.hint).foregroundStyle(CE.ink2).fixedSize()
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(rank.title).font(SetupFont.row).foregroundStyle(CE.ink)
                    Text(scope).font(SetupFont.hint).foregroundStyle(CE.ink2)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // 큰 글자면 두 메뉴를 한 줄에 두지 않는다: 'medi…', 'Gemini 4 N…'처럼 고른 값이 잘린다.
            if typeSize.isAccessibilitySize {
                modelColumn(rank)
                if rank.showsEffort { effortMenu(rank) }
            } else {
                HStack(spacing: 8) {
                    modelColumn(rank)
                    if rank.showsEffort { effortMenu(rank).frame(width: 124) }
                }
            }
            if let invalid {
                Text(invalid).font(SetupFont.hint).foregroundStyle(CE.danger)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 12)
        #endif
    }

    private func model(of rank: RankRow) -> String { settingsTrim(draft.rankConfig(rank.key, cli: rank.cli)?.model ?? "") }

    /// 모델 칸: Gemini 서브에이전트 줄은 단계 메뉴, 그 밖은 모델 메뉴.
    @ViewBuilder private func modelColumn(_ rank: RankRow) -> some View {
        if let tiers = rank.tiers { tierMenu(rank, tiers: tiers) } else { modelMenu(rank) }
    }

    /// Gemini 서브에이전트의 단계. '기본값'은 팀장 모델 그대로다(서버가 invoke_subagent 를 건드리지 않는다).
    /// 단계가 아닌 값(0.2.10 이전 미출시 빌드가 저장한 모델 이름)은 서버가 기본값으로 다루므로 기본값으로 보인다.
    private func tierMenu(_ rank: RankRow, tiers: [String]) -> some View {
        let value = model(of: rank)
        let defaultLabel = String(localized: "기본값")
        let chosen = tiers.contains(value) ? value : nil
        return SetupMenu(chosen.map(SubagentTier.label) ?? defaultLabel, compact: true, label: String(localized: "\(rank.title) 단계")) {
            Toggle(defaultLabel, isOn: menuCheck(chosen == nil) { setModel(nil, for: rank) })
            Divider()
            ForEach(tiers, id: \.self) { tier in
                Toggle(SubagentTier.label(tier), isOn: menuCheck(chosen == tier) { setModel(tier, for: rank) })
            }
        }
    }

    private func modelMenu(_ rank: RankRow) -> some View {
        let value = model(of: rank)
        let list = store.modelCatalog.list(for: rank.cli)
        let selected = list.option(for: value)
        let defaultLabel = String(localized: "기본값")
        let label = list.unknownCurrent(value) ?? selected?.label ?? defaultLabel
        // Sans like the web select, so 'CLI 기본' and a model name sit at the same size in the column.
        return SetupMenu(label, compact: true, label: String(localized: "\(rank.title) 모델")) {
            Toggle(defaultLabel, isOn: menuCheck(value.isEmpty) { customRanks.remove(rank.id); setModel(nil, for: rank) })
            Divider()
            ForEach(list.models) { option in
                Toggle(option.label, isOn: menuCheck(selected?.value == option.value) { customRanks.remove(rank.id); setModel(option.value, for: rank) })
            }
            if let unknown = list.unknownCurrent(value) { Text(unknown).disabled(true) }
        }
    }

    private func effortMenu(_ rank: RankRow) -> some View {
        let current = draft.rankConfig(rank.key, cli: rank.cli)?.effort
        let options = store.modelCatalog.list(for: rank.cli).efforts(for: model(of: rank), cli: rank.cli)
        let defaultLabel = String(localized: "기본값")
        // 고를 값이 없을 때(모델을 정하지 않은 Gemini, effort 가 없는 모델)는 '기본값' 한 줄만 둔다: 아래가 빈 구분선을 그리지 않는다.
        let stale = current.flatMap { options.contains($0) ? nil : $0 }
        return SetupMenu(current ?? defaultLabel, compact: true, label: String(localized: "\(rank.title) 생각 깊이")) {
            Toggle(defaultLabel, isOn: menuCheck(current == nil) { setEffort(nil, for: rank) })
            if !options.isEmpty || stale != nil { Divider() }
            ForEach(options, id: \.self) { effort in
                Toggle(effort, isOn: menuCheck(current == effort) { setEffort(effort, for: rank) })
            }
            if let stale { Text("현재: \(stale)").disabled(true) }
        }
    }

    private func setModel(_ value: String?, for rank: RankRow) {
        // Gemini 는 모델을 기본값으로 되돌리면 고른 effort 도 기본값으로 되돌린다(Settings.setRankModel). Claude·Codex 는 모델만 바뀐다.
        draft.setRankModel(value, rank: rank.key, cli: rank.cli)
    }

    private func setEffort(_ value: String?, for rank: RankRow) {
        var config = draft.rankConfig(rank.key, cli: rank.cli) ?? RankConfig()
        config.effort = value
        draft[keyPath: rank.cli.ranksKeyPath][rank.key] = config
    }

    /// Same rule as the daemon: the name goes straight after `--model`, so no flags or spaces.
    private func modelError(for rank: RankRow) -> String? {
        // 단계 메뉴는 고르기만 한다(글로 넣지 않는다).
        if rank.tiers != nil { return nil }
        // 고치지 않은 직급은 저장된 모델이 목록에서 빠졌어도 막지 않는다(권한·언어 같은 다른 칸의 저장까지 막혔다).
        if !customRanks.contains(rank.id), model(of: rank) == settingsTrim(base.rankConfig(rank.key, cli: rank.cli)?.model ?? "") { return nil }
        if store.modelCatalog.list(for: rank.cli).unknownCurrent(model(of: rank)) != nil {
            return "\(rank.cli.title) " + String(localized: "\(rank.title): 목록에서 모델을 선택해 주세요")
        }
        return RankSettingsEditing.modelError(model(of: rank), custom: customRanks.contains(rank.id), title: rank.title)
    }

    // MARK: 알림

    /// The iPhone hears about its own notifications first; the Mac about its own banner first.
    private var notificationsSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            #if os(iOS)
            PushSettingsView()
            macNotifyGroup
            #else
            macNotifyGroup
            PushSettingsView()
            #endif
            cliUpdateNotifyGroup
        }
    }

    /// 0.2.11: 'AI 도구 새 판 알림'(서버 설정이라 이 서버에 붙은 모든 기기에 같다). 이 칸을 모르는 옛 서버(nil)에서는 그리지 않는다.
    @ViewBuilder private var cliUpdateNotifyGroup: some View {
        if draft.notifyCliUpdates != nil {
            SettingsGroup(isMac ? String(localized: "AI 도구") : nil) {
                SettingsRow(String(localized: "AI 도구 새 판 알림"),
                            hint: String(localized: "Claude Code·Codex·Antigravity CLI에 새 판이 나오면 iPhone 알림, Mac 알림, 앱 위쪽 띠로 알립니다. 꺼도 설정 › AI 모델의 새 판 표시와 업데이트 단추는 그대로 있습니다.")) {
                    Toggle("AI 도구 새 판 알림", isOn: Binding(get: { draft.notifyCliUpdates ?? true },
                                                          set: { draft.notifyCliUpdates = $0 }))
                        .labelsHidden().settingsSwitch()
                }
            }
            .disabled(!editable || saving)
        }
    }

    #if os(macOS)
    /// 0.4.0: 이 Mac 만의 설정이라 '저장'을 기다리지 않는다.
    private var macPreviewRow: some View {
        let service = MacNotificationService.shared, outdated = store.capabilitiesLoaded && !store.capabilityProbeFailed && !store.serverNoticePreview
        return Group {
            RowDivider(inset: 0)
            SettingsRow(NoticePreviewText.title, hint: outdated ? NoticePreviewText.outdated : service.showsPreview ? NoticePreviewText.on : NoticePreviewText.off) {
                Toggle(NoticePreviewText.title, isOn: Binding(get: { service.showsPreview }, set: { service.setShowsPreview($0) }))
                    .labelsHidden().settingsSwitch()
                    .disabled(!service.showsPreview && !store.serverNoticePreview)
            }
        }
    }
    #endif

    @ViewBuilder private var macNotifyGroup: some View {
        #if os(macOS)
        SettingsGroup("Mac") {
            SettingsRow(String(localized: "Mac 알림"), hint: String(localized: "새 결재, 승인·선택 대기, 완료·막힘 보고, 대표 할 일을 알립니다")) {
                Toggle("Mac 알림", isOn: $macAlerts).labelsHidden().settingsSwitch()
            }
            if let message = MacNotificationService.shared.permissionNotice { MetaText([message]) }
            if macAlerts { macPreviewRow }
        }
        .disabled(!editable || saving)
        #else
        // iPhone: 누를 것이 없는 안내 한 줄이라 카드를 만들지 않는다.
        Text("Mac 알림은 Mac의 IAMCEO 설정에서 켜거나 끌 수 있습니다.")
            .font(SetupFont.hint).foregroundStyle(CE.ink2)
            .lineSpacing(SetupFont.hintLeading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, SetupMetrics.groupInset)
        #endif
    }

    // MARK: 연결

    private var connectionSection: some View {
        let summary = connectionSummary()
        let online = store.bootstrap != nil && (!store.isDemo || Self.connectionSample)
        let notConnected: String? = store.bootstrap == nil && !store.isDemo
            ? (isMac ? String(localized: "메인 창에서 서버에 연결하세요.") : String(localized: "서버에 연결하면 설정을 볼 수 있습니다.")) : nil
        let urls = online ? (store.bootstrap?.urls ?? []) : []
        return VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 10) {
                SettingsGroup(String(localized: "settings.server", defaultValue: "서버"), footnote: notConnected) {
                    SettingsRow(String(localized: "상태"), hint: store.lastHeartbeatAt.map { String(localized: "마지막 연결 신호 \(koDateTime($0))") }) {
                        DotValue(tone: summary.tone, text: summary.text)
                    }
                    if online {
                        RowDivider(inset: 0)
                        // F1: 마지막 상태를 보는 동안은 이번 실행에 확인한 때가 없다. 그 상태를 서버가 확인해 준 때를 보인다(4차 리뷰 ui-5).
                        SettingsRow(String(localized: "동기화"), hint: store.lastDataCheckAt.map { String(localized: "마지막 데이터 확인 \(koDateTime($0))") }) {
                            Button { Task { await refresh(.sync) } } label: {
                                HStack(spacing: 6) {
                                    if busy == .sync { ProgressView().controlSize(.small) }
                                    Text("지금 동기화")
                                }
                            }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.connectionStatus != .connected || store.isLoading || busy != nil)
                        }
                        RowDivider(inset: 0)
                        SettingsRow(String(localized: "서버 주소"), stacksOnPhone: true) { addressText(store.endpoint) }
                        if !urls.isEmpty {
                            RowDivider(inset: 0)
                            SettingsRow(String(localized: "밖에서 접속할 주소"), stacksOnPhone: true) {
                                VStack(alignment: isMac ? .trailing : .leading, spacing: 4) {
                                    ForEach(urls, id: \.self) { addressText($0) }
                                }
                            }
                        }
                        if let version = store.bootstrap?.version, !version.isEmpty {
                            RowDivider(inset: 0)
                            SettingsRow(String(localized: "서버 버전")) { Text(version).font(SetupFont.code).foregroundStyle(CE.ink).textSelection(.enabled) }
                        }
                        serverUpgradeRow
                        WifiReconnectRow()
                    } else if let date = store.lastDataCheckAt {
                        // F1: 연결 전 마지막 상태를 보는 중이면 그 상태를 서버가 확인해 준 때.
                        RowDivider(inset: 0)
                        SettingsRow(String(localized: "마지막 데이터 확인")) { Text(koDateTime(date)).font(SetupFont.value).foregroundStyle(CE.ink) }
                    }
                }
                // web: how phones reach the server, under the facts (.su-hint with the command as a code chip).
                if !urls.isEmpty {
                    Text(reachHint)
                        .font(SetupFont.hint).foregroundStyle(CE.ink2)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .padding(.horizontal, SetupMetrics.groupInset)
                }
                if let syncError { SetupError(syncError).padding(.horizontal, SetupMetrics.groupInset) }
            }
            appVersionGroup
            #if os(macOS)
            if !store.isDemo || Self.connectionSample {
                SettingsGroup {
                    SettingsRow(String(localized: "iPhone 연결"), hint: String(localized: "iPhone으로 QR을 찍으면 Tailscale로 연결됩니다")) {
                        Button { showsPairing = true } label: { Label("QR 보기", systemImage: "qrcode") }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.connectionStatus != .connected)
                    }
                    // N(C8): 대표가 고를 때만 켜는 HTTPS 주소(tailscale serve). 이 Mac 의 서버이고 새 서버일 때만 줄이 생긴다.
                    TailnetHttpsRow()
                }
            }
            #endif
            // G(C3): 연결된 기기(QR로 받은 기기별 열쇠·공용 접속 코드)와 최근 실패한 시도. 옛 서버(404)면 그리지 않는다.
            if online && !store.isDemo { ConnectedDevicesGroup(pairing: showsPairing) }
            if canLeave || Self.connectionSample {
                SettingsGroup {
                    SettingsRow(String(localized: "이 기기에서 나가기"), hint: String(localized: "키체인에 저장한 접속 코드를 지웁니다")) {
                        Button { confirmLeave = true } label: { Text("나가기").foregroundStyle(store.isDemo ? CE.ink3 : CE.danger) }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.isDemo)
                    }
                }
            }
            #if os(macOS)
            // B 묶음: 이 Mac에서 완전히 멈추기(앱에 든 iamceo uninstall). 앱 묶음 안에 서버가 있을 때만 보인다.
            if !store.isDemo && FullStopRunner.available { FullStopGroup(onDataDeleted: { leave() }, onLeave: { confirmLeave = true }) }
            #endif
        }
        .confirmationDialog("이 기기에서 나갈까요?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("나가기", role: .destructive) { leave() }
            Button("취소", role: .cancel) {}
        } message: {
            Text(leaveMessage)
        }
    }

    /// web .st-facts dd: the address itself is the value, so it reads at full ink.
    private func addressText(_ value: String) -> some View {
        Text(value).font(SetupFont.code).foregroundStyle(CE.ink)
            .textSelection(.enabled)
            .lineLimit(1).truncationMode(.middle)
            .help(value)
            .frame(maxWidth: isMac ? 320 : .infinity, alignment: isMac ? .trailing : .leading)
    }

    /// "폰에서는 Tailscale 주소(100.으로 시작)로 …": the command as a code chip (mono on a faint white fill).
    private var reachHint: AttributedString {
        var command = AttributedString("\u{00A0}iamceo setup --hosts lan\u{00A0}")
        command.font = SetupFont.code
        command.foregroundColor = CE.ink
        command.backgroundColor = CE.wash.opacity(0.08)
        return AttributedString(String(localized: "폰에서는 Tailscale 주소(100.으로 시작)로 들어옵니다. 같은 망의 기기까지 열려면 서버 컴퓨터에서 "))
            + command + AttributedString(String(localized: " 뒤 서버를 다시 켭니다."))
    }

    /// Review hook (DEBUG, sample only): `--connection-sample` lays out the rows a connected Mac shows (all disabled).
    private static var connectionSample: Bool {
        #if DEBUG
        return LaunchOptions.demo && LaunchOptions.arguments.contains("--connection-sample")
        #else
        return false
        #endif
    }

    private var canLeave: Bool { !store.isDemo && (store.bootstrap != nil || !store.accessCode.isEmpty || drafts.pendingCount > 0) }

    private var leaveMessage: String {
        let count = drafts.pendingCount
        let what = count > 0 ? String(localized: "접속 코드와 쓰던 초안·메모 \(count)건을") : String(localized: "접속 코드를")
        let message = String(localized: "이 기기의 \(what) 지웁니다. 다시 들어오려면 서버 컴퓨터에서 iamceo\u{00A0}open 으로 코드를 확인해야 합니다.")
        // F1: 이 서버에 보내려던 대기열도 함께 지운다. 그 수를 미리 알린다.
        // V: 이 서버의 글만 센다(다른 서버에 보내려던 글은 나가도 남는다).
        let queued = store.queuedForThisServerCount
        return queued > 0 ? message + " " + String(localized: "연결되면 보내려던 글 \(queued)개도 지웁니다.") : message
    }

    private func connectionSummary() -> (tone: Tone, text: String) {
        if store.isDemo { return (.accent, String(localized: "샘플 작업 공간")) }
        // F1: 연결하지 못해 기기에 남긴 마지막 상태를 보는 중.
        if store.lastSeen != nil, store.connectionStatus == .failed || store.connectionStatus == .disconnected {
            return (.attention, String(localized: "마지막으로 본 상태"))
        }
        switch store.connectionStatus {
        case .connecting: return (.live, String(localized: "연결하는 중"))
        case .connected:
            return (store.realtimeStatus == .fallback || store.realtimeStatus == .blocked ? .attention : .success, store.localizedSyncDescription)
        case .failed: return (.danger, String(localized: "연결 실패"))
        case .disconnected, .demo: return (.danger, String(localized: "연결 끊김"))
        }
    }

    // MARK: Save bar (sticky glass, only when there is something to say)

    private var saveBarHost: some View {
        VStack(spacing: 0) { saveBar }
            .animation(.snappy(duration: 0.24), value: isDirty || savedNotice)
    }

    @ViewBuilder private var saveBar: some View {
        if isDirty || savedNotice {
            // web .st-bar: 60 tall, padding 8 8 8 18, gap 10, text 13.5 at 1.4 ink-2, buttons .gbtn--m (44).
            // 접근성 글자 크기에서는 두 단추를 글 아래에 둔다.
            let large = typeSize.isAccessibilitySize
            let row = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
            row {
                if isDirty {
                    VStack(alignment: .leading, spacing: 2) {
                        // iPhone: the short form fits beside 되돌리기 and 저장.
                        Text(isMac ? "저장하지 않은 변경이 있습니다" : "저장하지 않은 변경").font(CEFont.note.weight(.medium)).foregroundStyle(CE.ink2).lineLimit(1)
                        if let problem = saveError ?? firstModelError {
                            UnfoldingText(problem, limit: 2).font(CEFont.caption).foregroundStyle(CE.danger)
                                .ceLineHeight(12, 1.4)
                                .help(problem)
                        } else if let lockNotice {
                            UnfoldingText(lockNotice.title, limit: 1).font(CEFont.caption).foregroundStyle(CE.ink3)
                                .help(lockNotice.title)
                        }
                    }
                    if !large { Spacer(minLength: CESpace.s) }
                    Button("되돌리기") { revert() }
                        .ceSecondaryButton()
                        .controlSize(.regular)
                        .disabled(saving)
                        .fixedSize()
                    Button { Task { await save() } } label: {
                        HStack(spacing: 6) {
                            if saving { CEButtonSpinner().controlSize(.small) }
                            Text(saving ? "저장하는 중" : "저장")
                        }
                    }
                    .ceProminentButton()
                    .controlSize(.regular)
                    .keyboardShortcut("s", modifiers: .command)
                    .disabled(!canSave)
                    .fixedSize()
                } else {
                    Image(systemName: "checkmark.circle.fill").font(.ceSystem(size: 15)).foregroundStyle(CE.success)
                    Text(savedRanks ? "저장했습니다. 쉬는 팀장부터 같은 대화로 차례로 다시 엽니다." : "저장했습니다.")
                        .font(CEFont.note).foregroundStyle(CE.success).lineLimit(2)
                        .ceLineHeight(13.5, 1.4)
                    if !large { Spacer(minLength: 0) }
                }
            }
            // 세로로 쌓으면 Spacer 가 없어 판이 글 너비로 줄어든다. 너비를 그대로 채운다.
            .frame(maxWidth: large ? .infinity : nil, alignment: .leading)
            .padding(.leading, isMac ? 18 : 14).padding(.trailing, 8).padding(.vertical, 8)
            .frame(minHeight: isMac ? 60 : 56)
            .modifier(SaveBarSurface())
            .frame(maxWidth: 880)
            .padding(.horizontal, isMac ? 24 : 16).padding(.top, CESpace.s).padding(.bottom, CESpace.m)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    // MARK: Actions

    /// Keep the reviewed baseline pinned while the person edits.
    private func syncFromStore() {
        guard let server = store.bootstrap?.settings else { return }
        guard !loaded || !isDirty else { return }
        let edit = store.beginSettingsEditing()
        draft = edit?.draft ?? server
        base = edit?.base ?? server
        loaded = true
    }

    private func revert() {
        let edit = store.beginSettingsEditing()
        base = edit?.base ?? store.bootstrap?.settings ?? base
        draft = base
        store.setSettingsDraft(base)
        customRanks = []
        saveError = nil
        macAlerts = baseMacAlerts
    }

    /// Rebase only fields this screen changed, after the owner explicitly chooses to review them.
    private func reviewChanges() {
        let previous = base, mine = draft
        guard let edit = store.beginSettingsEditing() else { return }
        var next = edit.base
        if mine.permissionMode != previous.permissionMode { next.permissionMode = mine.permissionMode }
        if mine.maxConcurrentTurns != previous.maxConcurrentTurns { next.maxConcurrentTurns = mine.maxConcurrentTurns }
        if mine.compactAtPct != previous.compactAtPct { next.compactAtPct = mine.compactAtPct }
        if mine.maxAwakeWorkers != previous.maxAwakeWorkers { next.maxAwakeWorkers = mine.maxAwakeWorkers }
        if mine.notifyMac != previous.notifyMac { next.notifyMac = mine.notifyMac }
        // 0.2.11: 새 서버만 이 칸을 안다(옛 서버의 값은 nil 이라 고칠 것이 없다).
        if mine.notifyCliUpdates != previous.notifyCliUpdates, next.notifyCliUpdates != nil { next.notifyCliUpdates = mine.notifyCliUpdates }
        if mine.boardTidyHours != previous.boardTidyHours { next.boardTidyHours = mine.boardTidyHours }
        if mine.reportLanguage != previous.reportLanguage { next.reportLanguage = mine.reportLanguage }
        if mine.idleSleepHours != previous.idleSleepHours, next.idleSleepHours != nil { next.idleSleepHours = mine.idleSleepHours }
        if (mine.ownerAddress ?? "") != (previous.ownerAddress ?? "") { next.ownerAddress = mine.ownerAddress }
        if let edited = mine.checks, let before = previous.checks, next.checks != nil {
            if edited.items != before.items { next.checks?.items = edited.items }
            if edited.text != before.text { next.checks?.text = edited.text }
        }
        if let edited = mine.secretaryAutoSwitch, edited.on != previous.secretaryAutoSwitch?.on, next.secretaryAutoSwitch != nil { next.secretaryAutoSwitch?.on = edited.on }
        next = RankSettingsEditing.rebase(previous: previous, mine: mine, onto: next)
        base = edit.base; draft = next; store.setSettingsDraft(next)
        saveError = String(localized: "새 설정과 내 변경을 확인한 뒤 저장해 주세요.")
    }

    private func save() async {
        guard canSave else { return }
        savingLocal = true
        defer { savingLocal = false }
        saveError = nil
        var next = draft
        // This screen never chooses the runner. Omitting the key leaves the daemon's value untouched.
        next.backend = nil
        if store.serverOwnerAddress { next.ownerAddress = OwnerName.saved(next.ownerAddress ?? "") }
        for cli in RankSettingsCLI.allCases {
            for (key, config) in next[keyPath: cli.ranksKeyPath] {
                var cleaned = config
                let model = settingsTrim(config.model ?? "")
                cleaned.model = model.isEmpty ? nil : model
                next[keyPath: cli.ranksKeyPath][key] = cleaned
            }
        }
        let namespace = editedNamespace
        let accepted = await store.updateSettings(next)
        guard namespace == store.writeNamespace else { return }
        if accepted {
            #if os(macOS)
            if macAlerts != baseMacAlerts || macAlerts && store.bootstrap?.settings.macScriptNotifications != false {
                let configured = await MacNotificationService.shared.setEnabled(macAlerts, api: store.api)
                guard namespace == store.writeNamespace else { return }
                if !configured {
                    saveError = MacNotificationService.shared.permissionNotice ?? String(localized: "Mac 알림 설정을 저장하지 못했습니다.")
                    base = store.bootstrap?.settings ?? next; draft = base
                    return
                }
                await store.refresh()
                guard namespace == store.writeNamespace else { return }
            }
            baseMacAlerts = macAlerts
            #endif
            let saved = store.bootstrap?.settings ?? next
            savedRanks = Self.rankRows.contains { let old = base.rankConfig($0.key, cli: $0.cli), new = saved.rankConfig($0.key, cli: $0.cli)
                return old?.model != new?.model || old?.effort != new?.effort }
            base = saved
            draft = saved
            customRanks = []
            noticeTask?.cancel()
            savedNotice = true
            noticeTask = Task {
                try? await Task.sleep(for: .seconds(6))
                if !Task.isCancelled { savedNotice = false }
            }
        } else {
            saveError = store.errorMessage.map(friendlyError) ?? String(localized: "저장하지 못했습니다.")
        }
    }

    /// Both buttons re-read bootstrap, which carries the runtime diagnostics.
    private func refresh(_ kind: Busy) async {
        busy = kind
        if kind == .sync { syncError = nil } else { runtimeError = nil }
        defer { busy = nil }
        let before = store.lastUpdated
        if kind == .runtime {
            // 같은 때에 난 다른 일의 실패(errorMessage)를 여기 까닭으로 읽지 않게, 이 읽기의 결과만 본다.
            // B3: the check list is read beside the runtime diagnostics; its own failure shows under the card.
            async let checks: Void = doctor.load(store.api)
            // 0.2.11: CLI 최신 판도 다시 읽는다(옛 서버의 404 는 조용히 넘어간다).
            async let updates: Void = cliUpdates.load(store.isDemo ? nil : store.api, refresh: true)
            let failure = await store.readDiagnostics()
            await checks
            await updates
            runtimeError = failure.map { friendlyLoadError($0, what: "실행 환경", verb: "확인하지") }
            return
        }
        await store.refresh()
        guard store.lastUpdated == before, let error = store.errorMessage else { return }
        syncError = friendlyError(error)
    }

    private func leave() {
        drafts.removeAll()
        store.disconnect()
        dismiss()
    }

    #if os(iOS)
    private func close() {
        switch SettingsCloseAction.resolve(dirty: isDirty, saving: saving) {
        case .close: dismiss()
        case .confirm: confirmDiscard = true
        case .wait: break
        }
    }
    #endif

    private func saveAndClose() async {
        if !isDirty { finishClosing(); return }
        await save()
        if !isDirty && !saving { finishClosing() }
    }

    private func finishClosing() {
        #if os(macOS)
        settingsWindow?.close()
        #else
        dismiss()
        #endif
    }

    private func revealRuntime() {
        guard SettingsNavigation.shared.pendingRuntime else { return }
        SettingsNavigation.shared.pendingRuntime = false
        #if os(macOS)
        section = .ai
        #else
        path = [.ai]
        #endif
        highlighted = SettingsNavigation.shared.opensAccounts ? .accounts : .runtime
        let revision = SettingsNavigation.shared.revision
        Task {
            try? await Task.sleep(for: .seconds(3))
            if revision == SettingsNavigation.shared.revision { highlighted = nil }
        }
    }

    /// Compares only what this screen edits, with model names normalized the way they are saved.
    /// B1: the report language is part of it, so changing only the language can be saved and another device's change shows up here.
    static func signature(_ settings: Settings) -> String {
        var parts = [settings.permissionMode, "\(settings.maxConcurrentTurns)", "\(settings.compactAtPct)", "\(settings.maxAwakeWorkers)", "\(settings.notifyMac)", "\(Int(settings.boardTidyHours.rounded()))", settings.reportLanguage ?? "",
                     settings.notifyCliUpdates.map { "\($0)" } ?? "", settings.idleSleepHours.map { "\($0)" } ?? "", settings.ownerAddress ?? "",
                     settings.checks.map { "\($0.items.rawValue)/\($0.text.rawValue)" } ?? ""]
        if let on = settings.secretaryAutoSwitch?.on { parts.append("secretary-ai:\(on)") }
        parts += RankSettingsEditing.signature(settings)
        return parts.joined(separator: "|")
    }

    /// The 일반 part of `signature` (the dot on its sidebar item / list row).
    static func generalEdited(_ draft: Settings, _ base: Settings) -> Bool {
        draft.permissionMode != base.permissionMode || draft.maxConcurrentTurns != base.maxConcurrentTurns
            || draft.maxAwakeWorkers != base.maxAwakeWorkers || draft.compactAtPct != base.compactAtPct
            || Int(draft.boardTidyHours.rounded()) != Int(base.boardTidyHours.rounded())
            || (draft.reportLanguage ?? "") != (base.reportLanguage ?? "") || draft.idleSleepHours != base.idleSleepHours
            || (draft.ownerAddress ?? "") != (base.ownerAddress ?? "") || draft.checks != base.checks
    }
}

#if os(macOS)
/// The settings sidebar item: the main window rail's row (hover tint, violet gradient when chosen).
private struct SettingsNavStyle: ButtonStyle {
    var selected = false
    func makeBody(configuration: Configuration) -> some View { NavBody(configuration: configuration, selected: selected) }
    private struct NavBody: View {
        let configuration: ButtonStyleConfiguration
        let selected: Bool
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(shape)
                .background {
                    if selected && CE.borderless {
                        ThemedSelection(shape: shape)
                    } else if selected {
                        shape.fill(LinearGradient(colors: [CE.violet.opacity(0.32), CE.violet.opacity(0.2)], startPoint: .top, endPoint: .bottom))
                            .overlay {
                                shape.strokeBorder(LinearGradient(colors: [CE.wash.opacity(0.32), CE.wash.opacity(0.05)], startPoint: .top, endPoint: .bottom), lineWidth: 1)
                            }
                    } else if configuration.isPressed {
                        shape.fill(CE.wash.opacity(0.09))
                    } else if hovering {
                        shape.fill(CE.wash.opacity(0.06))
                    }
                }
                .onHover { hovering = $0 }
        }
    }
}
#endif

// MARK: - C: 버전(D1·D6)

extension SettingsView {
    /// D1: 이 Mac 서버가 앱에 든 서버보다 옛 버전일 때만 보이는 줄. 앱이 직접 관리하는 설치판에서만 생긴다.
    @ViewBuilder var serverUpgradeRow: some View {
        #if os(macOS)
        let watch = ServerUpgradeWatch.shared
        if !store.isDemo, store.serverIsThisMac, let offer = watch.offer {
            RowDivider(inset: 0)
            SettingsRow(String(localized: "새 버전으로 다시 시작"), hint: watch.error ?? ServerUpgradeText.settingsHint(offer),
                        hintTone: watch.error == nil ? CE.ink2 : CE.danger) {
                Button { Task { await watch.restart(store: store) } } label: {
                    HStack(spacing: 6) {
                        if watch.isRestarting { ProgressView().controlSize(.small) }
                        Text(watch.isRestarting ? "다시 시작하는 중" : "다시 시작")
                    }
                }
                .ceSecondaryButton()
                .ceCompactControl()
                .fixedSize()
                .disabled(watch.isRestarting || store.connectionStatus != .connected)
            }
        }
        #endif
    }

    /// D6: 이 앱의 버전. Mac 은 하루 한 번 GitHub 의 최신 릴리스와 견줘 새 버전이 있으면 한 줄을 더한다(알리기만 한다).
    var appVersionGroup: some View {
        let version = AppVersion.version == "dev" ? String(localized: "개발 빌드") : AppVersion.version + (AppVersion.build.map { " (\($0))" } ?? "")
        #if os(macOS)
        let checker = UpdateChecker.shared
        let hint: String? = switch checker.state {
        case .current: checker.checkedAt.map { String(localized: "최신 버전입니다 · \(koDateTime($0)) 확인") } ?? String(localized: "최신 버전입니다")
        default: nil
        }
        #else
        let hint: String? = nil
        #endif
        return SettingsGroup(isMac ? String(localized: "앱") : nil) {
            SettingsRow(String(localized: "앱 버전"), hint: hint) { Text(version).font(SetupFont.code).foregroundStyle(CE.ink).textSelection(.enabled) }
            #if os(iOS)
            StuckRecordRow()
            #endif
            #if os(macOS)
            if case .available(let latest, let page) = checker.state {
                RowDivider(inset: 0)
                SettingsRow(String(localized: "새 버전 있음"), hint: String(localized: "IAMCEO \(latest) · GitHub 릴리스 페이지에서 받습니다. 자동으로 설치하지는 않습니다.")) {
                    Button { NSWorkspace.shared.open(page) } label: { Text("받기") }
                        .ceSecondaryButton()
                        .ceCompactControl()
                        .fixedSize()
                }
            }
            #endif
        }
    }
}

#if os(macOS)
/// Mac 깔끔: 제목 띠의 덧칠과 아래 선을 뺀다. 제목은 왼쪽 목록 위에 있어 넘긴 글과 겹치지 않는다.
struct SettingsTitleBand: ViewModifier {
    func body(content: Content) -> some View {
        if CE.macClean { content.toolbarBackground(.hidden, for: .windowToolbar) } else { content }
    }
}

/// 저장 막대의 자리. 시스템 막대는 창이 뒤에 있을 때 목록과의 사이에 선과 띠를 긋는다. Mac 깔끔은 막대만 띄우고 그 아래로 글이 스러지게 한다.
private struct SaveBarDock<Bar: View>: ViewModifier {
    let bar: Bar
    func body(content: Content) -> some View {
        if CE.macClean {
            content.safeAreaInset(edge: .bottom, spacing: 0) {
                bar.background {
                    LinearGradient(colors: [CE.bg.opacity(0), CE.bg], startPoint: .top, endPoint: .center).allowsHitTesting(false)
                }
            }
        } else {
            content.ceBar(.bottom) { bar }
        }
    }
}
#endif

/// 저장 막대의 면. Mac 깔끔은 넘긴 글이 비치지 않는 단색, 다른 테마와 iPhone 은 유리.
private struct SaveBarSurface: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous)
        if CE.macClean { content.background { MacRaisedSurface(shape: shape) } } else {
            content.glassChrome(shape, tint: CE.borderless ? nil : CE.isStandard ? Color(red: 16 / 255, green: 11 / 255, blue: 38 / 255).opacity(0.86) : CE.surface.opacity(0.94))
        }
    }
}
