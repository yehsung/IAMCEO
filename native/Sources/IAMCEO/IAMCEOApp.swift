import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Launch arguments: `--demo` (sample workspace on the in-app sample server; with `--tour` it opens on the assistant project,
/// the way '샘플로 둘러보기' does), `--screen <destination>` and, in demo only, `--open <id>`.
enum LaunchOptions {
    static let arguments = ProcessInfo.processInfo.arguments
    static let demo = arguments.contains("--demo")
    static let sampleOpening: SampleServer.Opening = arguments.contains("--tour") ? .assistant : .classic
    /// Review hook (DEBUG): the sample workspace lets the iPhone composer take the keyboard, so screenshots can show it.
    #if DEBUG
    static let reviewTyping = arguments.contains("--typing")
    /// 화면 사진용: 샘플 안내 띠를 뺀다.
    static let plainSample = arguments.contains("--plain")
    /// `--stage-hold 0.5`: 아잉이 화면이 퍼지는 중간을 멈춰 화면 사진을 찍는다. `--stage-cycle 20`: 열고 닫기를 되풀이하며 잰다(AingStageMeter).
    static let stageHold = value(after: "--stage-hold").flatMap(Double.init).map { CGFloat($0) }
    static let stageCycle = value(after: "--stage-cycle").flatMap(Int.init)
    /// `--stage-stall 150`: 그때마다 도중에 주 스레드를 그만큼(ms) 붙든다.
    static let stageStall = value(after: "--stage-stall").flatMap(Double.init)
    /// `--project hq`: 샘플을 그 프로젝트로 연다.
    static let sampleProject = value(after: "--project")
    /// Mac 세 칸: 사람이 왼쪽 목록을 접어 둔 채로 연다.
    static let sidebarHidden = demo && value(after: "--sidebar") == "hidden"
    /// Mac 세 칸: `--window 1280x800`.
    static let windowSize: CGSize? = {
        guard demo, let parts = value(after: "--window")?.split(separator: "x").compactMap({ Double($0) }), parts.count == 2 else { return nil }
        return CGSize(width: parts[0], height: parts[1])
    }()
    /// Mac 세 칸: `--chat-scroll-cycle 6` 은 대화를 그 수만큼 위아래로 넘기며 잰다.
    static let chatScrollCycle = value(after: "--chat-scroll-cycle").flatMap(Int.init)
    /// 촬영용 견본(`--demo --tour --promo <때>`)을 열었는가. 샘플이 숨기는 '변경'·'지난 지시'·'GitHub'를 그때만 보인다.
    static var promo: Bool { PromoSample.launch != nil }
    #else
    static let sidebarHidden = false
    static let promo = false
    static let reviewTyping = false
    static let plainSample = false
    static let sampleProject: String? = nil
    #endif

    static func value(after flag: String) -> String? {
        guard let index = arguments.firstIndex(of: flag), arguments.indices.contains(index + 1) else { return nil }
        return arguments[index + 1]
    }

    #if DEBUG && os(macOS)
    /// 세 칸 견본: `--panel aing|inbox|team|files|status|closed`, `--open <id>`, `--now-route schedules`.
    /// `--panel` 이 없고 `--screen` 을 실제로 준 때는 그 화면의 칸을 연다.
    @MainActor private static func aimPanel(_ router: Router) {
        let named = value(after: "--panel")
        let fromScreen = value(after: "--screen").flatMap(Destination.init(rawValue:)).flatMap { SidePanel($0) }
        guard let panel = (named == "aing" ? .aing : named.flatMap(SidePanel.init(rawValue:))) ?? fromScreen ?? (named == "closed" ? .aing : nil) else { return }
        if named != nil, let id = value(after: "--open") {
            switch panel {
            case .aing: router.requestBoardFocusID = id
            case .inbox: router.decisionID = id
            case .files: router.fileID = id
            case .team: router.memberID = id
            case .status: break
            }
        }
        if value(after: "--now-route") == "schedules" { router.nowRoute = .schedules(focus: nil) }
        router.restorePanel(panel, open: named != "closed")
    }

    /// 칸의 움직임 재기: `--panel-cycle 20` 은 8초 뒤 0.6초마다, `--panel-cycle-fast 20` 은 0.09초마다 칸을 바꾼다.
    @MainActor private static func cyclePanels(_ router: Router) {
        let fast = value(after: "--panel-cycle-fast").flatMap(Int.init)
        if let count = fast ?? value(after: "--panel-cycle").flatMap(Int.init) {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(8))
                // 창이 쓰지 않는 여분의 Router(MainWindow.windowRouter)도 여기를 지난다. 그것까지 돌면 두 번이 겹쳐 재진다.
                guard let router, router.store != nil else { return }
                guard router.panels else {
                    NSLog("[MOTION] no side panel here, cycling tabs instead")
                    await MotionMeter.cycleTabs(router, count: count, every: .milliseconds(fast == nil ? 600 : 90))
                    return
                }
                for turn in 0..<count {
                    switch turn % (fast == nil ? 6 : 4) {
                    case 0: router.showPanel(.aing)
                    case 1: router.showPanel(.inbox)
                    case 2: router.showPanel(.files)
                    case 3: router.showPanel(.status)
                    case 4: router.closePanel()
                    default: router.togglePanel()
                    }
                    try? await Task.sleep(for: .milliseconds(fast == nil ? 600 : 90))
                }
                try? await Task.sleep(for: .seconds(1))
                NSLog("[MOTION] done panel=%@ open=%d", router.panel.rawValue, router.panelOpen ? 1 : 0)
            }
        }
        // `--panel-read <자료 id>`: 8초 뒤 그 자료를 열고 닫고, 넓어지는 도중에 다른 칸으로 갔다 온다. 끝에는 자료가 열려 있다.
        if let file = value(after: "--panel-read") {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(8))
                guard let router, router.store != nil, router.panels else { return }
                for turn in 0..<8 {
                    for pause in turn % 2 == 0 ? [450, 450, 450, 450] : [90, 120, 60, 150] {
                        switch (router.panel, router.panelReading) {
                        case (.files, false): router.openFile(file)
                        case (.files, true) where pause > 100: router.leavePanelDetail()
                        case (.files, true): router.showPanel(.inbox)
                        default: router.showPanel(.files)
                        }
                        try? await Task.sleep(for: .milliseconds(pause))
                    }
                }
                router.openFile(file)
                try? await Task.sleep(for: .seconds(1))
                NSLog("[MOTION] read done panel=%@ reading=%d", router.panel.rawValue, router.panelReading ? 1 : 0)
            }
        }
        if let count = chatScrollCycle {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(8))
                guard router?.store != nil else { return }
                await MotionMeter.cycleChat(count)
            }
        }
    }
    #endif

    @MainActor static func makeRouter() -> Router {
        let initial = value(after: "--screen").flatMap(Destination.init(rawValue:)) ?? .home
        let router = Router(destination: initial)
        // Screenshot/review hooks for the read-only sample workspace only.
        if demo, let value = value(after: "--open") {
            switch initial {
            case .inbox: router.decisionID = value
            case .team: router.showMember(value)
            case .files: router.showFile(value)
            case .chat: router.chatTarget = value
            case .home: break
            }
        }
        #if DEBUG && os(macOS)
        if demo {
            aimPanel(router)
            router.sampleOpening = { [weak router] in if let router { aimPanel(router) } }
            cyclePanels(router)
        }
        #endif
        #if DEBUG
        // 화면 견본: `--message <글 id>` 는 대화를 그 글에서 연다(시뮬레이터에서는 손으로 굴릴 수 없다).
        if demo, initial == .chat, let id = value(after: "--message") {
            Task { @MainActor [weak router] in try? await Task.sleep(for: .seconds(3)); router?.chatMessageID = id }
        }
        if demo, initial == .chat, let target = value(after: "--open-later") {
            Task { @MainActor [weak router] in try? await Task.sleep(for: .seconds(3)); if router?.store?.roomsHidden == true { router?.openChat(target) } else { router?.chatTarget = target } }
        }
        // 아잉이 화면의 움직임 재기: 8초 뒤(그 사이 긴 대화를 넘겨 둘 수 있다) 그 수만큼 열고 닫는다.
        if demo, let count = stageCycle {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(8))
                for _ in 0..<count {
                    router?.openAingStage()
                    try? await Task.sleep(for: .milliseconds(1200))
                    router?.closeAingStage()
                    try? await Task.sleep(for: .milliseconds(1000))
                }
                NSLog("[STAGE] done")
            }
        }
        // 왼쪽 메뉴의 움직임 찍기: `--menu-cycle 3` 은 5초 뒤 그 수만큼 열고 닫는다.
        if demo, initial == .chat, let count = value(after: "--menu-cycle").flatMap(Int.init) {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(5))
                for _ in 0..<count {
                    router?.secretaryMenu = true
                    try? await Task.sleep(for: .milliseconds(1400))
                    router?.secretaryMenu = false
                    try? await Task.sleep(for: .milliseconds(1000))
                }
            }
        }
        // `--request-steps <working|open|blocked|done>`: 3초 뒤 그 견본 요청의 과정을 연다(SampleRequestSteps).
        if let launch = SampleRequestSteps.launch {
            Task { @MainActor [weak router] in try? await Task.sleep(for: .seconds(3)); router?.openRequestSteps(projectID: SampleSecretaryWorkspace.projectID, requestID: launch.requestID) }
        }
        // `--show <aing·progress(진척을 펼친 채)·aing-open·aing-back·aing-tour·todos·schedules·aing-profile·menu·decisions·requests·items·characters·inbox·team·files·home>`: 3초 뒤 비서 첫 화면에서 그 화면을 연다. `--edit-schedule <예약 id>` 를 함께 주면 그 예약의 고치기까지 연다. `--say <글>` 은 그 글을 보낸다(ChatView). `--doze-after <초>` 는 아잉이가 조는 때를 당긴다.
        if demo, initial == .chat, let shown = value(after: "--show") {
            Task { @MainActor [weak router] in
                try? await Task.sleep(for: .seconds(3))
                guard let router else { return }
                switch shown {
                case "aing", "progress": router.openAingStage()
                case "todos": router.openTodos()
                case "schedules": router.openSchedules()
                case "aing-profile":
                    router.openAingStage()
                    try? await Task.sleep(for: .milliseconds(900))
                    router.secretaryCharacter = SecretaryCharacterSelection(projectID: value(after: "--project") ?? SampleSecretaryWorkspace.projectID)
                case "aing-open":
                    // 한 번 눌러 끝까지 펼치고 닫기를 두 번.
                    for _ in 0..<2 { router.openAingStage(); try? await Task.sleep(for: .seconds(3)); router.closeAingStage(); try? await Task.sleep(for: .seconds(1.5)) }
                case "aing-back":
                    // 여는 중에 닫고 도로 열기.
                    let steps: [(Int, @MainActor () -> Void)] = [(0, { router.openAingStage() }), (180, { router.closeAingStage() }), (150, { router.openAingStage() }), (3000, { router.closeAingStage() })]
                    for (wait, step) in steps { try? await Task.sleep(for: .milliseconds(wait)); step() }
                case "aing-tour":
                    // 손으로 하듯 이어서: 열기 → 고치는 화면 → 고르기 → 돌아오기 → 닫기.
                    let steps: [(Int, @MainActor () async -> Void)] = [
                        (0, { router.openAingStage() }),
                        (1600, { router.secretaryCharacter = SecretaryCharacterSelection(projectID: SampleSecretaryWorkspace.projectID) }),
                        (1500, { _ = await router.store?.pickSecretaryCharacter(.busan, projectID: SampleSecretaryWorkspace.projectID) }),
                        (1500, { router.secretaryCharacter = nil }), (1500, { router.closeAingStage() })]
                    for (wait, step) in steps { try? await Task.sleep(for: .milliseconds(wait)); await step() }
                case "manage": router.projectManagement = ProjectManagementSelection(projectID: SampleSecretaryWorkspace.projectID, mode: .settings)
                case "menu": router.secretaryMenu = true
                case "decisions": router.pendingDecisions = true
                case "requests": router.openRequestBoard()
                case "characters": router.secretaryCharacter = SecretaryCharacterSelection(projectID: value(after: "--project") ?? SampleSecretaryWorkspace.projectID)
                case "settings": router.showSettings = true
                case "items": router.openRequestItems(projectID: SampleSecretaryWorkspace.projectID, requestID: "rq_sample2")
                case "live": router.chatMessageID = "sa-a2"
                case "card1": router.chatMessageID = "sa-p1"
                case "card3": router.chatMessageID = "sa-p3"
                default: if let tab = Destination(rawValue: shown) { router.go(tab) }
                }
            }
        }
        // 0.3.1 빈 화면 재현: `--chat-probe-cycle <초>` 는 대화 → 홈 → 대화를 그 간격으로 되풀이한다(손가락 없이 '다른 탭에 있다가 돌아오기').
        if let seconds = value(after: "--chat-probe-cycle").flatMap(Double.init), seconds > 0 {
            Task { @MainActor [weak router] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(seconds))
                    guard let router else { return }
                    // 세 칸에서는 대화가 늘 보인다: 칸을 닫고 연다.
                    if router.panels { router.togglePanel(); continue }
                    router.destination = router.destination == .chat ? .home : .chat
                    NSLog("[CHATPROBE] cycle destination=%@", router.destination.rawValue)
                }
            }
        }
        #endif
        return router
    }
}

/// The entry point. W(0.2.5): the app's display language is settled before anything reads a localized string
/// (`AppLanguageLaunch`: the owner's choice in Settings, the system per-app language, or — on a first launch — the App
/// Store country on iPhone and the device language on Mac). The bundle picks its string table once per launch.
@main
enum IAMCEOLauncher {
    @MainActor static func main() {
        AppLanguageLaunch.prepare()
        #if os(iOS)
        LaunchClock.start()
        LaunchArt.warm()
        #if DEBUG
        LaunchMeter.mark("main")
        #endif
        #endif
        IAMCEOApp.main()
    }
}

struct IAMCEOApp: App {
    /// App-level scene phase includes the settings window and every main window.
    @Environment(\.scenePhase) private var scenePhase
    #if os(iOS)
    @UIApplicationDelegateAdaptor(NotificationAppDelegate.self) private var notificationDelegate
    #endif
    @State private var session: AppSession
    private var store: AppStore { session.store }
    private var drafts: DraftStore { session.store.drafts }
    @State private var lifecycle = ApplicationLifecycle()
    #if os(macOS)
    private var sharedRouter: Router { session.router }
    #endif
    init() {
        #if os(macOS)
        UserDefaults.standard.register(defaults: ["NSApplicationCrashOnExceptions": true])
        #endif
        #if DEBUG
        // 화면 견본(F1): `--last-seen-preview` 는 마지막으로 본 상태와 연결되면 보낼 글을 띄운다. 연결·파일을 쓰지 않는다.
        let store = AppStore.launchProbe() ?? (LaunchOptions.arguments.contains("--last-seen-preview") ? AppStore.lastSeenPreview()
            : AppStore(demo: LaunchOptions.demo, sampleOpening: LaunchOptions.sampleOpening, persistCredentials: !LaunchOptions.demo))
        #else
        let store = AppStore(demo: LaunchOptions.demo, sampleOpening: LaunchOptions.sampleOpening, persistCredentials: !LaunchOptions.demo)
        #endif
        #if DEBUG
        PromoDirector.start(store)
        #endif
        let router = LaunchOptions.makeRouter()
        #if os(macOS)
        router.bringMainWindow = { MainWindowOpener.shared.show() }
        #endif
        _session = State(initialValue: AppSession(store: store, router: router))
        // 지난 실행이 임시 폴더에 남긴 첨부 캐시를 치운다. 화면 준비를 기다리게 하지 않는다.
        Task.detached(priority: .utility) { TemporaryFiles.sweepStale() }
    }
    var body: some Scene {
        // A fixed id keeps the scene identity stable across builds (the default id is derived from the root view type).
        WindowGroup(id: "main") {
            #if os(macOS)
            MainWindow(store: store, drafts: drafts, sharedRouter: sharedRouter)
                .modifier(ApplicationLifecycleHooks(lifecycle: lifecycle, store: store))
                // The app's own notifications and Dock badge (A-82, A-101): started once with the first window, kept
                // for the app's life (it only posts when the owner turned Mac notifications on in 설정).
                .task { MacNotificationService.shared.start(store: store, router: sharedRouter) }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in drafts.flush() }
                // D6 새 버전 확인(하루 한 번)과 D1 '옛 버전 서버를 새 버전으로 다시 시작' 질문(앱 빌드마다 한 번).
                .modifier(VersionWatchHooks(store: store))
            #else
            MainWindow(store: store, drafts: drafts, sharedRouter: session.router)
                .environment(\.appSession, session)
                .id(ObjectIdentifier(store))
                .modifier(ApplicationLifecycleHooks(lifecycle: lifecycle, store: store))
                // 화면이 멈추는지 지켜보고, 지난번이 멈춘 채 끝났으면 보던 자리로 돌려놓는다.
                .task(id: ObjectIdentifier(store)) { StuckWatch.shared.start(store: store, router: session.router) }
            #endif
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase != .active { drafts.flush() }
            lifecycle.active = ApplicationLifecycle.syncs(in: phase)
            lifecycle.apply(to: store)
            #if os(iOS)
            // 적던 사이트 비밀번호·인증번호는 앱이 뒤로 가면 메모리에 두지 않는다.
            if phase == .background { store.siteLogins.leftApp() }
            if phase != .inactive { store.glance?.phaseChanged(active: phase == .active) }
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1440, height: 920)
        .windowToolbarStyle(.unified)
        .commands { MacCommands(store: store, router: sharedRouter) }
        #endif
        #if os(macOS)
        WindowGroup(id: "terminal", for: String.self) { $memberID in
            TerminalWindowContent(memberID: memberID).environment(store).environment(sharedRouter).environment(drafts)
        }
        .defaultSize(width: 1040, height: 700)
        SwiftUI.Settings {
            SettingsWindow(store: store, drafts: drafts, router: sharedRouter)
                .modifier(ApplicationLifecycleHooks(lifecycle: lifecycle, store: store))
        }
        #endif
    }
}

/// Replacing the workspace also discards its navigation, sheets and in-memory drafts.
/// No mode preference is persisted; normal launches still use the real connection flow.
@MainActor @Observable
final class AppSession {
    private(set) var store: AppStore
    private(set) var router: Router
    @ObservationIgnored private let makeConnectionStore: () -> AppStore

    init(store: AppStore, router: Router = Router(),
         makeConnectionStore: @escaping () -> AppStore = { AppStore(restoreCredentials: false) }) {
        self.store = store
        self.router = router
        // 첫 화면이 옛 모양으로 한 번 비치지 않게, 창이 뜨기 전에 잇는다.
        router.store = store
        self.makeConnectionStore = makeConnectionStore
    }

    func browseSample() {
        guard !store.isDemo else { return }
        // 처음 둘러보는 사람에게는 비서 모드 프로젝트가 먼저 열린다. 결제 프로젝트(비서 모드 꺼짐)는 그다음에 있다.
        replaceStore(AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false))
    }

    func connectToMac() {
        guard store.isDemo else { return }
        replaceStore(makeConnectionStore())
    }

    /// 샘플을 둘러보다 연 연결 링크. 어디로 연결할지 보고 좋다고 한 뒤에만 부른다.
    func connectToMac(with request: PairingRequest) async {
        guard store.isDemo else { return }
        // 지난 코드로는 연결되지 않는다. 샘플을 끝내지 않고 알린다.
        guard !request.isExpired() else { await store.confirmPairing(request); return }
        connectToMac()
        await store.confirmPairing(request)
    }

    private func replaceStore(_ next: AppStore) {
        store.prepareForReplacement()
        router.cancelPendingNavigation()
        let bringMainWindow = router.bringMainWindow
        router = Router()
        router.bringMainWindow = bringMainWindow
        router.store = next
        store = next
    }
}

private struct AppSessionKey: EnvironmentKey {
    static let defaultValue: AppSession? = nil
}

extension EnvironmentValues {
    var appSession: AppSession? {
        get { self[AppSessionKey.self] }
        set { self[AppSessionKey.self] = newValue }
    }
}

@MainActor @Observable
final class ApplicationLifecycle {
    var active = false
    var sleeping = false
    var protectedDataAvailable = true
    /// Mac은 다른 앱을 쓰는 동안에도 창이 옆에 떠 있다. 맨 앞 앱이 아니라고(.inactive) 동기화를 멈추면
    /// 화면이 얼고 돌아올 때마다 전체를 다시 읽는다. 창이 모두 사라졌을 때(.background)와 잠자기에서만 쉰다.
    nonisolated static func syncs(in phase: ScenePhase) -> Bool {
        #if os(macOS)
        phase != .background
        #else
        phase == .active
        #endif
    }
    func apply(to store: AppStore) { store.setForeground(active && !sleeping && protectedDataAvailable) }
}

private struct ApplicationLifecycleHooks: ViewModifier {
    let lifecycle: ApplicationLifecycle
    let store: AppStore
    func body(content: Content) -> some View {
        content
            #if os(macOS)
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
                lifecycle.sleeping = true; lifecycle.apply(to: store)
            }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)) { _ in
                lifecycle.sleeping = false; lifecycle.apply(to: store)
            }
            #else
            .onAppear {
                lifecycle.protectedDataAvailable = UIApplication.shared.isProtectedDataAvailable
                lifecycle.apply(to: store)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
                lifecycle.protectedDataAvailable = false; lifecycle.apply(to: store)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
                lifecycle.protectedDataAvailable = true; lifecycle.apply(to: store)
            }
            #endif
    }
}

/// One window. The store and drafts are shared; navigation (tab, selection, open sheets) belongs to the window, so a
/// second window neither mirrors nor resets the first. (Only Mac opens more than one: the iOS app is iPhone-only.)
private struct MainWindow: View {
    let store: AppStore
    let drafts: DraftStore
    var sharedRouter: Router? = nil
    @State private var windowRouter = LaunchOptions.makeRouter()
    private var router: Router { sharedRouter ?? windowRouter }
    var body: some View {
        #if DEBUG && os(iOS)
        // 화면 견본(0.3.4): 위젯의 모든 크기.
        if WidgetGallery.isShown { WidgetGallery() } else { shell }
        #else
        shell
        #endif
    }
    private var shell: some View {
        AppShell()
            #if os(iOS)
            .modifier(LaunchIntroHost())
            #if DEBUG
            .modifier(LaunchMeterHooks())
            #endif
            #endif
            .environment(store)
            .environment(router)
            .environment(drafts)
            // The theme's colour scheme, accent and type (the default theme: dark and violet, as in 0.2.10).
            .themeRoot()
            #if os(macOS)
            // Sidebar ≤320 + detail ≥560 fit inside this minimum (see AppShell.desk).
            .frame(minWidth: 1040, minHeight: 680)
            .background { AppWindowReader { window in
                window?.identifier = MainWindowOpener.identifier
                if let window { MainWindowOpener.shared.adopt(window) }
                #if DEBUG
                if let window, let size = LaunchOptions.windowSize {
                    window.setFrame(NSRect(x: window.frame.minX, y: window.frame.maxY - size.height, width: size.width, height: size.height), display: true)
                }
                #endif
            } }
            #endif
    }
}

#if os(macOS)
/// 메뉴 '이동'의 ⌘1…⌘6. 세 칸이면 구분 단추 차례와 대화 입력칸, 옛 화면이면 다섯 화면.
enum MacMove: Equatable, Identifiable {
    case panel(SidePanel), composer, tab(Destination)
    static func items(panels: Bool) -> [MacMove] {
        panels ? SidePanel.allCases.map(MacMove.panel) + [.composer] : Destination.allCases.map(MacMove.tab)
    }
    var id: String {
        switch self {
        case .panel(let panel): "panel-\(panel.rawValue)"
        case .composer: "composer"
        case .tab(let tab): "tab-\(tab.rawValue)"
        }
    }
    var title: String {
        switch self {
        case .panel(let panel): panel.title
        case .composer: Destination.chat.title
        case .tab(let tab): tab.title
        }
    }
    @MainActor func run(_ router: Router) {
        switch self {
        case .panel(let panel): router.showMainWindow(); router.showPanel(panel)
        case .composer: router.showMainWindow(); router.focusComposer &+= 1
        case .tab(let tab): router.showInMainWindow(tab)
        }
    }
}

/// The menu bar (Mac): 파일 holds 새 프로젝트 and 팀장 추가, 이동 holds the five screens, the project before and after
/// this one in the rail's order, the composer and 지금 동기화. These are the app's only keyboard shortcuts for them,
/// so a key and its menu item can never drift apart. Each acts on the main window, bringing it to the front when
/// the settings window has the focus.
private struct MacCommands: Commands {
    let store: AppStore
    let router: Router
    @Environment(\.openWindow) private var openWindow

    /// The rail's order: 본사 first, then the projects.
    private var projects: [ProjectSummary] { store.projects.filter(\.isHq) + store.projects.filter { !$0.isHq } }

    private func neighbour(_ step: Int) -> ProjectSummary? {
        let list = projects
        guard list.count > 1,
              let index = list.firstIndex(where: { $0.id == store.selectedProjectID }) else { return nil }
        let next = index + step
        return list.indices.contains(next) ? list[next] : nil
    }

    private func switchTo(_ project: ProjectSummary?) {
        guard let project else { return }
        router.showMainWindow()
        Task { await store.selectProject(id: project.id) }
    }

    var body: some Commands {
        let _ = MainWindowOpener.shared.install { openWindow(id: "main") }
        CommandGroup(replacing: .newItem) {
            Button("새 프로젝트…") { router.showMainWindow(); router.showNewProject = true }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(store.isDemo || !store.canWrite)
            Button("팀장 추가…") { router.showMainWindow(); router.showNewMember = true }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .disabled(store.isDemo || !store.uiCanWrite || store.isArchive || store.selectedProjectID == nil)
            Divider()
            // 왼쪽 아래에는 아이콘만 있다.
            Button("보관함…") { router.showMainWindow(); router.showArchive = true }
                .disabled(store.bootstrap == nil)
            Button("iPhone 연결…") { router.showMainWindow(); router.showPairing = true }
                .disabled(store.bootstrap == nil)
        }
        CommandMenu("이동") {
            ForEach(Array(MacMove.items(panels: router.panels).enumerated()), id: \.element.id) { index, item in
                Button(item.title) { item.run(router) }
                    .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: .command)
                    .disabled(store.bootstrap == nil)
            }
            if router.panels {
                Button(DeskText.toggle(open: router.panelOpen)) { router.showMainWindow(); router.togglePanel() }
                    .keyboardShortcut("0", modifiers: [.command, .option])
            }
            Divider()
            Button("이전 프로젝트") { switchTo(neighbour(-1)) }
                .keyboardShortcut(.upArrow, modifiers: [.command, .control])
                .disabled(neighbour(-1) == nil)
            Button("다음 프로젝트") { switchTo(neighbour(1)) }
                .keyboardShortcut(.downArrow, modifiers: [.command, .control])
                .disabled(neighbour(1) == nil)
            Divider()
            Button("입력칸으로") { router.showMainWindow(); router.focusComposer &+= 1 }
                .keyboardShortcut("l", modifiers: .command)
                .disabled(store.isArchive || store.bootstrap == nil)
            Button("지금 동기화") { Task { await store.refresh() } }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(store.bootstrap == nil)
        }
    }
}

private struct SettingsWindow: View {
    let store: AppStore
    let drafts: DraftStore
    let router: Router
    @State private var settingsWindow: NSWindow?
    var body: some View {
        SettingsView()
            .environment(store)
            .environment(router)
            .environment(drafts)
            .themeRoot()
            .background { AppWindowReader { settingsWindow = $0 } }
            // 주 창은 MainWindowOpener 가 앞으로 부른다. 저장하지 않은 변경이 있으면 설정 창은 그 뒤에 남겨 둔다.
            .onChange(of: router.mainWindowRequest) { _, _ in
                if settingsWindow?.isDocumentEdited != true { settingsWindow?.close() }
            }
    }
}

private struct AppWindowReader: NSViewRepresentable {
    let capture: (NSWindow?) -> Void
    func makeNSView(context: Context) -> WindowView { WindowView(capture: capture) }
    func updateNSView(_ nsView: WindowView, context: Context) {}
    final class WindowView: NSView {
        let capture: (NSWindow?) -> Void
        init(capture: @escaping (NSWindow?) -> Void) { self.capture = capture; super.init(frame: .zero) }
        required init?(coder: NSCoder) { return nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let window = window
            DispatchQueue.main.async { self.capture(window) }
        }
    }
}
#endif
