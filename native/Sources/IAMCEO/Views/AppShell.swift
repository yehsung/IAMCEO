import SwiftUI
#if os(macOS)
import AppKit
#endif

/// App frame, after the web shell the owner likes: Mac = glass rail (projects) + title + centred glass tabs + docked
/// composer; iPhone = project title menu + tab bar with badges + compose access. On Mac the member detail is a glass
/// drawer inside the window (a sibling of the rail), not a system sheet.
struct AppShell: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.scenePhase) private var scenePhase
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// The pairing request whose confirmation is on screen. It follows `store.pairingRequest`, but only once every
    /// sheet is gone: an alert cannot open over a sheet, or while one is still closing.
    @State private var pairingAlert: PairingRequest?
    #endif
    #if DEBUG
    /// `--sheet localfile:md|code|code-line|image|other`: the chat file-path preview with sample content (review hook).
    @State private var localFileSample: LocalFileSample?
    #endif
    #if DEBUG && os(iOS)
    /// `--sheet keybar`: the terminal key bar over the keyboard (review hook, sample data only).
    @State private var keyBarPreview = false
    #endif
    #if os(macOS)
    @State private var attachmentIntake = MacAttachmentIntake()
    @Environment(\.openSettings) private var openSettings
    @Environment(\.openWindow) private var openWindow
    /// 창 배경 그림 한 장(왼쪽 목록 뒤, 가운데, 오른쪽 칸이 함께 쓴다).
    @State private var backdrop = WindowBackdrop()
    /// 왼쪽 목록을 접고 펴는 일과 세 칸의 폭 셈.
    @State private var keeper = DeskSidebarKeeper(hidden: LaunchOptions.sidebarHidden)
    #endif
    #if os(iOS)
    @Environment(\.appSession) private var appSession
    #endif
    private var needsConnection: Bool { store.bootstrap == nil && !store.isDemo }

    var body: some View {
        @Bindable var router = router
        ZStack {
            #if os(macOS)
            GeometryReader { geo in
                Color.clear.onChange(of: geo.size, initial: true) { _, size in backdrop.measure(size) }
            }
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            if needsConnection { AmbientBackground() } else { BackdropSlice().ignoresSafeArea() }
            #else
            AmbientBackground()
            #endif
            if needsConnection {
                #if os(iOS)
                // 저장된 접속 코드를 읽는 동안에는 곧 버릴 연결 화면을 만들지 않는다(늦어지면 .slow 가 되어 나온다).
                if store.credentialRestore != .reading || !LaunchArt.ahead { ConnectionView() }
                #else
                ConnectionView()
                #endif
            } else {
                #if os(macOS)
                desk
                #else
                phone.environment(\.ceWide, sizeClass == .regular)
                    .modifier(SecretaryCharacterPush())
                    // 다른 기기에서 비서 모드를 끄면 비서 뼈대가 사라진다. 그 위에 떠 있던 시트의 표시도 지운다(남으면 다른 시트가 열리지 않는다).
                    .onChange(of: store.chatFirst) { _, on in if !on { router.pendingDecisions = false; router.secretaryMenu = false } }
                    .onChange(of: sizeClass, initial: true) { _, size in router.usesPhoneNavigation = size != .regular }
                #endif
            }
        }
        #if os(macOS)
        .environment(backdrop)
        .onChange(of: CE.style.key) { _, _ in backdrop.themeChanged() }
        #endif
        .foregroundStyle(CE.ink)
        .projectManagementSheets(enabled: !router.showSettings && !router.showArchive && !router.pendingDecisions)
        .sheet(isPresented: $router.showArchive) {
            #if os(iOS)
            ArchiveLibraryView().ceSheetStatusStrips()
            #else
            ArchiveLibraryView()
            #endif
        }
        #if DEBUG && os(iOS)
        .sheet(isPresented: $keyBarPreview) { TerminalKeyBarPreview() }
        #endif
        #if DEBUG
        .sheet(item: $localFileSample) { sample in
            LocalFileView(path: sample.path, projectID: store.selectedProjectID ?? "", line: sample.line, sample: sample.preview)
        }
        #endif
        .sheet(isPresented: $router.showNewProject) { NewProjectView() }
        .sheet(isPresented: $router.showNewMember) { NewMemberView() }
        // First connection to a newly installed server, from any device: how sessions run commands is chosen once,
        // before anything is handed to them. (A new project asks the same thing first while it is still unchosen.)
        .sheet(isPresented: $router.showPermissionChoice) { PermissionChoiceSheet() }
        .task(id: wantsPermissionOffer) {
            guard wantsPermissionOffer else { return }
            #if os(iOS)
            // Not over another sheet or a dialog that is still up (the notification invitation, a pairing confirmation).
            guard await PresentedSheets.waitUntilNone(), wantsPermissionOffer else { return }
            #endif
            if store.takePermissionChoiceOffer() { router.showPermissionChoice = true }
        }
        #if os(iOS)
        .sheet(item: rootTerminal) { TerminalSessionContent(member: $0).ceSheetStatusStrips() }
        #endif
        #if os(macOS)
        // Mac: a terminal is its own window (A-54), so two members can sit side by side and the screen behind stays
        // usable. Every entry point (홈, 대화, 결재함, the drawer) only sets terminalMemberID; it opens here.
        .onChange(of: router.terminalMemberID) { _, id in
            guard let id else { return }
            router.terminalMemberID = nil
            guard !store.isArchive, store.members.contains(where: { $0.id == id }) else { return }
            openWindow(id: "terminal", value: id)
        }
        // Settings is its own window on Mac.
        .onChange(of: router.showSettings, initial: true) { _, show in
            guard show else { return }
            router.showSettings = false
            openSettings()
        }
        .sheet(isPresented: $router.showPairing) { MacPairingSheet() }
        // "지시" from the member drawer: close it so the docked composer can take focus.
        // 세 칸에서는 상세를 연 채로 쓴다(덮은 칸만 SecretaryDesk 가 닫는다).
        .onChange(of: router.focusComposer) { _, _ in if !router.panels { router.memberID = nil } }
        // The tabs and ⌘1…⌘5 stay usable while the drawer is open: going to another screen closes it. (`--open` sets
        // both values at launch, so this never fires for it; on Mac `openMember` never changes the destination.)
        // 세 칸을 들고 나며 바뀌는 것은 화면을 옮긴 것이 아니다.
        .onChange(of: router.destination) { _, _ in
            guard !router.panels else { return }
            NSApp.keyWindow?.makeFirstResponder(nil)
            router.tabMoved()
        }
        #else
        .sheet(isPresented: $router.showSettings) { SettingsView().ceSheetStatusStrips() }
        #endif
        // 0.2.8: 사용 한도 카드의 '다른 계정으로 로그인'. 카드가 닫혀도(로그인에 성공해 팀장이 풀렸다) 시트가 남게 바탕에서 띄운다.
        .sheet(item: Binding(get: { store.cliAccounts.requestedLogin }, set: { store.cliAccounts.requestedLogin = $0 })) { target in
            CLILoginSheet(cli: target.cli)
        }
        #if DEBUG && os(iOS)
        // Development hook (simulator has no camera and cannot tap the system "open in IAMCEO?" prompt):
        // `--pair <iamceo://pair?…>` runs the same pairing path as a scanned QR.
        .task {
            let args = ProcessInfo.processInfo.arguments
            guard let i = args.firstIndex(of: "--pair"), args.indices.contains(i + 1),
                  let url = URL(string: args[i + 1]), let link = PairingLink(url: url) else { return }
            await store.pair(with: link, device: UIDevice.current.name)
        }
        #endif
        // A pairing QR read by the system camera, or any link tapped outside the app, opens iamceo://pair?… Nothing is
        // sent to its address until the owner has seen where it leads and said yes (a link must not be able to move the
        // app to another server by itself).
        .onOpenURL { url in
            // 샘플을 둘러보는 중에는 위젯과 알림의 링크를 받지 않는다. 연결 링크는 받는다(샘플을 끝내고 연결할지 묻는다).
            if let glance = GlanceDestination(url: url) { if !store.isDemo { store.pendingGlance = glance }; return }
            if let notification = NotificationLink(url: url) {
                if !store.isDemo { NotificationInbox.shared.receive(notification, tapped: true) }
                return
            }
            guard PairingLink.isPairingURL(url) else { return }
            #if os(iOS)
            guard let link = PairingLink(url: url) else { store.errorMessage = PairingLink.rejectedMessage; return }
            Task { await store.receivePairingLink(link, device: UIDevice.current.name, external: true) }
            #else
            store.errorMessage = PairingLink.phoneOnlyMessage
            #endif
        }
        #if os(iOS)
        // The confirmation opens over the bare screen: sheets the shell owns are closed first, and it waits for them
        // (and for anything else on top, such as a preview or a dialog) to be gone. A newer link, a cancelled or an
        // expired request restarts this, so the dialog never shows a request the store no longer holds.
        .task(id: store.pairingRequest?.id) {
            pairingAlert = nil
            guard let request = store.pairingRequest else { return }
            closeSheetsForPairing()
            guard await PresentedSheets.waitUntilNone(), store.pairingRequest?.id == request.id else { return }
            pairingAlert = request
        }
        .alert(pairingAlert?.title ?? "",
               isPresented: Binding(get: { pairingAlert != nil }, set: { shown in
                   guard !shown, let request = pairingAlert else { return }
                   pairingAlert = nil; store.cancelPairing(request)
               }),
               presenting: pairingAlert) { request in
            // The request is captured: the alert clears the pending one as it closes, before this runs.
            Button(request.confirmTitle) {
                Task {
                    if request.endsSample, let appSession { await appSession.connectToMac(with: request) }
                    else { await store.confirmPairing(request) }
                }
            }
            Button("취소", role: .cancel) { store.cancelPairing(request) }
        } message: { request in
            Text(request.message)
        }
        #endif
        .onChange(of: "\(scenePhase == .active):\(store.connectionStatus.rawValue):\(store.isRevalidating):\(store.serverID ?? ""):\(NotificationInbox.shared.refreshRevision):\(NotificationInbox.shared.pending.count)", initial: true) { _, _ in
            store.registerRouter(router)
            guard scenePhase == .active else { router.leaveForeground(); return }
            // Consuming a tap changes the mailbox. It must not cancel its own validation request.
            Task { await store.processNotifications(router: router) }
        }
        // 0.3.4: 위젯을 눌러 들어온 화면. 연결되고 프로젝트가 열릴 때까지 들고 있는다.
        .onChange(of: "\(store.pendingGlance?.rawValue ?? ""):\(store.connectionStatus.rawValue):\(store.stateProjectID ?? "")", initial: true) { _, _ in
            guard store.pendingGlance != nil else { return }
            Task { await store.openPendingGlance(router: router) }
        }
        #if os(iOS)
        .onChange(of: store.glanceSignature) { _, signature in store.glance?.workChanged(signature) }
        #endif
        // Foreground/background polling is driven by the App's aggregate scene phase (IAMCEOApp).
        // 0.3.4: iPhone 의 비서 모드 프로젝트는 비서 대화에서 시작한다(Mac 은 보던 탭 그대로. 화면 견본이 실행 인자로 고른 화면은 지킨다).
        .onChange(of: "\(store.selectedProjectID ?? ""):\(store.isArchive)") { _, _ in
            router.resetForProjectChange(chatFirst: !isMac && store.chatFirst && !(store.isDemo && LaunchOptions.value(after: "--screen") != nil))
        }
        #if os(iOS)
        // 0.4.0: 보고 있던 프로젝트에 비서가 생겼다(기기에 남은 옛 상태로 먼저 뜬 뒤 새 서버에 이어졌을 때). 고른 프로젝트는 그대로라 위에서는 모른다.
        .onChange(of: store.chatFirst) { was, now in
            if !was, now, !(store.isDemo && LaunchOptions.value(after: "--screen") != nil) { router.meetSecretary() }
        }
        #endif
        // 비서 틀과 옛 틀을 오간다(프로젝트 바꾸기, 비서 모드 켜고 끄기, 보관함).
        .onChange(of: store.panelDesk, initial: true) { _, _ in router.settleDesk() }
        // The store is shared by every window: a window that appears later (a second Mac window, or one reopened
        // after ⌘W) must not tear down a live or in-progress connection.
        // 저장한 접속 코드를 읽으면(restoredCredentials) 그때 시작한다.
        .task(id: store.restoredCredentials) {
            // F1: 마지막으로 본 상태를 띄운 채 시작했어도(bootstrap 이 그 상태) 연결은 평소대로 시작한다.
            guard !store.isDemo, store.bootstrap == nil || (store.lastSeen != nil && store.api == nil),
                  store.connectionStatus != .connecting,
                  !store.endpoint.isEmpty, !store.accessCode.isEmpty else { return }
            await store.connect()
        }
        #if DEBUG
        // Review hook for the read-only sample workspace: `--sheet archive|pairing|new-project|new-member|settings|
        // rename|rules|terminal:<memberID>` opens that popup at launch (screenshots of sheets).
        .task {
            guard store.isDemo, let sheet = LaunchOptions.value(after: "--sheet") else { return }
            try? await Task.sleep(for: .milliseconds(SampleAiSwitch.launch == nil ? 400 : 2500))
            switch sheet {
            case "archive": router.showArchive = true
            case "pairing": router.showPairing = true
            case "new-project", "folder-picker", "github-clone": router.showNewProject = true
            case "new-member": router.showNewMember = true
            case "settings": router.showSettings = true
            case "compose": router.focusComposer &+= 1
            case "rename": if let id = store.selectedProjectID { router.manageProject(id: id, mode: .rename) }
            case "rules": if let id = store.selectedProjectID { router.showProjectRules(id: id) }
            #if os(iOS)
            case "keybar": keyBarPreview = true
            #endif
            default:
                if sheet.hasPrefix("localfile:") { localFileSample = LocalFileSample(kind: String(sheet.dropFirst("localfile:".count))); return }
                if sheet.hasPrefix("terminal:") { router.terminalMemberID = String(sheet.dropFirst("terminal:".count)) }
            }
        }
        // Review hook (0.2.11, sample only): `--theme-switch <theme id>:<light|dark>` changes the theme 4 s after launch
        // without saving it, so a screenshot shows the screens redrawn in place (no relaunch).
        .task {
            guard store.isDemo, let value = LaunchOptions.value(after: "--theme-switch") else { return }
            let parts = value.split(separator: ":").map(String.init)
            guard let id = parts.first.flatMap(ThemeID.init(rawValue:)) else { return }
            try? await Task.sleep(for: .seconds(4))
            ThemeStore.shared.preview(id, dark: parts.count < 2 || parts[1] != "light")
        }
        // Review hook (0.2.6): `--send <text>` [`--send-delay <seconds>`, default 2] writes <text> into the open chat's
        // composer and sends it the way the send button does, so screenshots can catch the reply line after a send.
        .task {
            guard store.isDemo, let text = LaunchOptions.value(after: "--send") else { return }
            let delay = Double(LaunchOptions.value(after: "--send-delay") ?? "") ?? 2
            try? await Task.sleep(for: .seconds(delay))
            let target = store.roomsHidden && isMac ? router.directTarget : router.chatTarget
            store.drafts.setText(text, for: DraftStore.key(project: store.selectedProjectID, target: target))
            await ComposerBar.submit(in: store, targetMemberID: target)
        }
        #endif
        #if DEBUG && os(macOS)
        // The window is clear until the loop below has moved it, so it never flashes on the display at launch.
        .background { if store.isDemo, LaunchOptions.arguments.contains("--peek") { PeekVeil() } }
        // Review hook: `--peek` keeps every window of the sample app on the current Space (also over a full-screen app)
        // with all but its last 2pt column left of the display, so `screencapture -l` can read it without showing it
        // to the person at the Mac.
        .task {
            guard store.isDemo, LaunchOptions.arguments.contains("--peek") else { return }
            for _ in 0..<160 {
                for window in NSApp.windows where window.sheetParent == nil && window.isVisible {
                    window.collectionBehavior.insert([.canJoinAllSpaces, .fullScreenAuxiliary])
                    let target = NSPoint(x: -(window.frame.width - 2), y: 0)
                    if window.frame.origin != target { window.setFrameOrigin(target); window.orderFrontRegardless() }
                    if window.alphaValue == 0 { window.alphaValue = 1 }
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
        // Review hook: `--snapshot <dir>` draws every window of the sample app into <dir>/window-<n>.png after the
        // screen settles, then quits (AppKit cacheDisplay: layout is right, materials draw grey).
        .task {
            guard store.isDemo, let dir = LaunchOptions.value(after: "--snapshot") else { return }
            let delay = Double(LaunchOptions.value(after: "--snapshot-delay") ?? "") ?? 3
            try? await Task.sleep(for: .seconds(delay))
            var index = 0
            for window in NSApp.windows where window.isVisible && window.frame.width >= 200 {
                guard let view = window.contentView?.superview ?? window.contentView,
                      let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
                view.cacheDisplay(in: view.bounds, to: rep)
                index += 1
                let kind = window.sheetParent != nil ? "sheet" : (window.identifier?.rawValue.contains("Settings") == true ? "settings" : "window")
                try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(kind)-\(index).png"))
            }
            exit(0)
        }
        #endif
    }

    /// Asked right after connecting while the server says nobody has chosen, unless a pairing confirmation is pending
    /// (that one goes first; the choice comes back when it is answered).
    private var wantsPermissionOffer: Bool {
        store.needsPermissionChoice && store.connectionStatus == .connected && store.pairingRequest == nil
    }

    #if os(iOS)
    /// Sheets presented from this shell. What was typed in the composer or a decision memo lives in DraftStore and
    /// stays. A half-filled 새 프로젝트/새 팀장 form and unsaved settings edits go with their sheet (as they already do
    /// when a tapped notification closes settings).
    private func closeSheetsForPairing() {
        if router.closeSheets() { store.returnPermissionChoiceOffer() }
        #if DEBUG
        localFileSample = nil; keyBarPreview = false
        #endif
    }
    #endif

    /// Terminal sheet from the window root, on both platforms. The Mac member drawer lives inside the window, so the
    /// terminal it opens is presented here too and stays open if the drawer closes.
    private var rootTerminal: Binding<Member?> {
        Binding(get: { terminalMember }, set: { router.terminalMemberID = $0?.id })
    }

    private var terminalMember: Member? {
        guard !store.isArchive else { return nil }
        return router.terminalMemberID.flatMap { id in store.members.first { $0.id == id } }
    }

    // MARK: Mac desk

    #if os(macOS)
    /// 왼쪽 목록은 하나로 두고 가운데만 가른다: 비서 틀은 세 칸, 그 밖(비서 모드가 아닌 프로젝트, 옛 서버의 본사, 보관함)은 옛 화면.
    private var desk: some View {
        NavigationSplitView(columnVisibility: Binding(get: { keeper.columns }, set: { keeper.choose($0) })) {
            ProjectSidebar(folded: keeper.columns == .detailOnly)
                .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { keeper.measureSidebar($0) }
                // Every split column gets fixed minimums: wrapped text must never make a column's minimum size
                // depend on its own width (AppKit re-enters constraint updates and terminates the app).
                .frame(minWidth: 220, maxWidth: .infinity, minHeight: 300, maxHeight: .infinity)
                .navigationSplitViewColumnWidth(min: 220, ideal: 232, max: 320)
        } detail: {
            Group {
                if store.panelDesk { SecretaryDesk(keeper: keeper) } else { PlainDesk() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            // The window's aurora and stage lights at the window's size and position: a copy laid out in this column's
            // own frame put its blobs elsewhere and left a seam at the rail's edge.
            .background { BackdropSlice().ignoresSafeArea() }
            // Sidebar max 320 + detail 560 stays inside the window minimum (1040).
            .frame(minWidth: 560, maxWidth: .infinity, minHeight: 420, maxHeight: .infinity)
            // Kept for the Window menu and Mission Control; the toolbar shows its own head instead (macOS 15+).
            .navigationTitle(store.currentProjectName)
            .modifier(DeskTitle(subtitle: ""))
            .overlay { AttachmentDropLayer(intake: attachmentIntake, keeper: keeper) }
        }
        .environment(attachmentIntake)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { keeper.measureWindow($0) }
    }

    // ⌘1…⌘5, ⌘R and the other shortcuts are menu bar commands (IAMCEOApp MacCommands).
    #endif

    // MARK: iPhone (iPad is not supported: the iOS app is iPhone-only)

    #if os(iOS)
    /// 0.3.4: 비서 모드 프로젝트는 비서 대화가 메인이다(대표 12-23). 아래 막대는 아잉이(대화)·결재함·팀·자료·상태이고, 왼쪽 위 메뉴에서 프로젝트를
    /// 바꾼다.
    @ViewBuilder private var phone: some View {
        if store.chatFirst { secretaryPhone } else { tabbedPhone }
    }

    /// 시트가 펼쳐지는 단추를 잇는다.
    @Namespace private var sheetSpace
    /// 탭을 바꿀 때의 옆 미끄러짐과 왼쪽 끝 밀기.
    @State private var tabDriver = SecretaryTabDriver()
    /// 고정된 머리의 높이. 화면마다 이만큼 비워 둔다.
    @State private var secretaryTopHeight: CGFloat = 101
    /// 머리 아잉이의 자리. 아잉이 화면이 여기서 퍼지고 여기로 오므라든다.
    @State private var stageAnchor = AingStageAnchor()

    private var secretaryPhone: some View {
        @Bindable var router = router
        let tabs = Router.secretaryTabs(hq: store.isHqFront(project: store.selectedProjectID))
        return TabView(selection: router.secretaryTab) {
            secretaryChat
                .modifier(TabVisibleUntilGone(selected: router.destination == .chat))
                .tabItem {
                    if let icon = store.shownCharacter.menuIcon { Image(uiImage: icon) } else { Image(systemName: Destination.chat.icon) }
                    Text(SecretaryCharacter.name)
                }
                .tag(Destination.chat)
            ForEach(tabs.filter { $0 != .chat }) { tab in
                NavigationStack(path: router.path(for: tab)) {
                    PlainDestinationView(tab: tab)
                        .modifier(SecretaryComposerDock(tab: tab, route: nil))
                        .modifier(underSecretaryTop)
                        .navigationDestination(for: PhoneRoute.self) { phoneRoute($0, on: tab) }
                        .navigationTitle(store.currentProjectName)
                        .navigationBarTitleDisplayMode(.inline)
                }
                .environment(\.ceTabVisible, router.destination == tab)
                .tabItem { Label(tab == .home ? SecretaryHomeText.statusTitle : tab.title, systemImage: tab == .home ? "gauge.with.dots.needle.50percent" : tab.icon) }
                .badge(store.secretaryBadge(for: tab))
                .tag(tab)
            }
        }
        // 본사에는 팀 탭이 없다. 지난번 자리나 다른 화면의 단추가 그리로 보내면 대화로 연다.
        .onChange(of: tabs.contains(router.destination), initial: true) { _, shown in if !shown { router.restoreDestination(.chat) } }
        .sensoryFeedback(.selection, trigger: router.secretaryTab.wrappedValue)
        // 다른 화면의 '지시': 그 화면의 입력칸이 같은 사람에게 보내면 거기서 쓰고, 아니면 대화를 열어 입력칸에 커서를 둔다.
        .onChange(of: router.focusComposer) { _, _ in
            guard router.destination != .chat || router.phonePaths[.chat]?.isEmpty == false else { return }
            if SecretaryComposerDock.writes(to: router.chatTarget, router: router, store: store) { router.dockFocus &+= 1; return }
            router.openChat(router.chatTarget)
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(450))
                if router.destination == .chat { router.focusComposer &+= 1 }
            }
        }
        .sheet(isPresented: $router.pendingDecisions) {
            PendingDecisionsSheet().projectManagementSheets()
                // 아잉이 화면 위에 뜬다. 붙은 자리(덮인 뒤 화면)의 값을 물려받으면 카드의 점과 커서가 멈춘다.
                .environment(\.ceCovered, false)
                .opens(router.aingStage == nil ? "pending-decisions" : AingStageDecisions.source, from: sheetSpace)
        }
        .background { SecretaryStatusKeeper() }
        // 머리는 탭 밖에 하나만 있고, 탭을 바꾸면 그 아래만 옆으로 미끄러진다.
        .overlay(alignment: .top) { secretaryTop }
        .modifier(SecretaryDrawer(driver: tabDriver, back: { secretaryLeading?.back }, openArchive: { router.showArchive = true }))
        .modifier(AingStageHost(anchor: stageAnchor, space: sheetSpace))
    }

    /// 머리 자리를 비우고 그 아래에 그리는 화면(다섯 탭의 첫 화면).
    private var underSecretaryTop: UnderSecretaryTop { UnderSecretaryTop(height: secretaryTopHeight, driver: tabDriver) }

    /// 지금 화면의 머리 왼쪽. 팀장·자료 하나를 연 화면은 시스템 막대를 쓰므로 nil(머리를 감춘다).
    private var secretaryLeading: SecretaryHeaderLeading? {
        if router.secretaryDetailOpen { return nil }
        switch router.destination {
        case .chat:
            // 아직 상태를 받지 못했으면 비서를 모른다. 그때 돌아가기를 보이면 켤 때마다 화살표가 스쳐 간다.
            return !store.hasState || store.isSecretaryThread(router.chatTarget) ? .menu : .back(chatTitle) { router.leaveThread() }
        default: return .menu
        }
    }

    /// 팀장·자료 상세를 연 동안에는 머리를 아예 뺀다(투명하게만 두면 읽어 주기가 가려진 단추를 읽는다).
    private var secretaryTop: some View {
        let leading = secretaryLeading
        return ZStack(alignment: .top) {
            if let leading { secretaryTopContent(leading).transition(.opacity) }
        }
        .animation(.easeOut(duration: 0.18), value: leading == nil)
    }

    private func secretaryTopContent(_ leading: SecretaryHeaderLeading) -> some View {
        VStack(spacing: 0) {
            StatusStrips()
            secretaryHeader(leading)
        }
        // 글은 화면 맨 위까지 옅게 이어지며 사라진다.
        .background(alignment: .top) {
            SecretaryTopFade()
                .padding(.bottom, -26)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { secretaryTopHeight = $0 }
        .accessibilityElement(children: .contain)
    }

    private func phoneRoute(_ route: PhoneRoute, on tab: Destination) -> some View {
        Group {
            switch route {
            case .member(let id): MemberDetailView(memberID: id).id(id).ceStatusStrips()
            case .file(let id): FilesView.phoneDetail(fileID: id)
            }
        }
        .modifier(SecretaryComposerDock(tab: tab, route: route))
    }

    private var secretaryChat: some View {
        NavigationStack(path: router.path(for: .chat)) {
            ChatView()
                .modifier(underSecretaryTop)
                .navigationDestination(for: PhoneRoute.self) { phoneRoute($0, on: .chat) }
                .navigationTitle(store.currentProjectName)
                .navigationBarTitleDisplayMode(.inline)
        }
    }

    /// 팀 소식·팀장 칸은 지금 어느 칸인지가 이름표다.
    private var chatTitle: String {
        store.isTeamTarget(router.chatTarget) ? SecretaryText.teamNews : store.members.first { $0.id == router.chatTarget }?.name ?? store.currentProjectName
    }

    /// 머리의 왼쪽: 메뉴이거나, 팀 소식·팀장 칸이면 그 이름표와 들어온 곳으로 돌아가기.
    private enum SecretaryHeaderLeading {
        case menu
        case back(String, () -> Void)
        var back: (() -> Void)? { if case .back(_, let action) = self { action } else { nil } }
    }

    /// 0.3.4: 가운데에 큰 아잉이와 그 아래 지금 하는 일(어느 탭에서든 맡긴 일이 어떻게 되고 있는지 보인다),
    /// 왼쪽에 프로젝트 목록, 오른쪽 결재.
    /// 다섯 탭이 모두 이 머리 하나를 쓴다.
    private func secretaryHeader(_ leading: SecretaryHeaderLeading) -> some View {
        let thread: String? = if case .back(let title, _) = leading { title } else { nil }
        return ZStack(alignment: .top) {
            HStack(alignment: .top) {
                SecretaryLeadingButton(back: leading.back, others: otherProjectsNeeds.count)
                .font(.system(size: 17, weight: .medium)).foregroundStyle(CE.ink)
                .buttonStyle(SecretaryRoundButtonStyle())
                Spacer(minLength: 0)
                // 팀 화면의 '팀장 추가'(시스템 막대가 있을 때는 그 막대의 '+').
                if router.destination == .team, let project = store.stateProject, !project.isHq, teamCanAddMember(store, project) {
                    Button { router.showNewMember = true } label: { Image(systemName: "plus") }
                        .font(.system(size: 17, weight: .medium)).foregroundStyle(CE.ink)
                        .buttonStyle(SecretaryRoundButtonStyle())
                        .accessibilityLabel("팀장 추가")
                        .accessibilityHint(teamAddMemberHelp(store, project))
                        .transition(.scale(scale: 0.6, anchor: .trailing).combined(with: .opacity))
                }
                // 하나뿐이면 대화 속 카드와 아래 막대의 배지로 충분하다. 둘 이상이면 여기서 모아 답한다. 결재함에서는 이미 그 목록이다.
                if store.openDecisions.count > 1, router.destination != .inbox {
                    PendingDecisionsButton().buttonStyle(SecretaryRoundButtonStyle())
                        .modifier(SheetSource(id: "pending-decisions", space: sheetSpace))
                        .transition(.scale(scale: 0.6, anchor: .trailing).combined(with: .opacity))
                }
            }
            // 비서와 하는 대화가 아니므로 아잉이를 두지 않는다.
            if let thread { SecretaryThreadHeader(title: thread, project: store.currentProjectName) }
            else { SecretaryStatusHeader(anchor: stageAnchor) }
        }
        .padding(.horizontal, 16).padding(.bottom, 6)
        .animation(.snappy(duration: 0.3), value: store.openDecisions.count)
        .animation(.snappy(duration: 0.3), value: router.destination)
        .layoutProbe("secretary.header")
    }

    private var tabbedPhone: some View {
        @Bindable var router = router
        return TabView(selection: $router.destination) {
            ForEach(Destination.allCases) { tab in
                NavigationStack(path: router.path(for: tab)) {
                    PlainDestinationView(tab: tab)
                        .navigationDestination(for: PhoneRoute.self) { route in
                            switch route {
                            case .member(let id): MemberDetailView(memberID: id).id(id).ceStatusStrips()
                            case .file(let id): FilesView.phoneDetail(fileID: id)
                            }
                        }
                        .ceStatusStrips()
                        .background { AmbientBackground() }
                        .navigationTitle(store.currentProjectName)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button { router.showSettings = true } label: { Image(systemName: "gearshape") }
                                    .accessibilityLabel("설정, \(connectionLabel)")
                            }
                            projectSwitcher(tab)
                        }
                }
                // The same composer sits above the tab bar on every tab and rises with the keyboard where it is
                // (대화 has its own, under the recipient chips).
                .modifier(PhoneComposerDock(tab: tab))
                .tabItem { Label(tab.title, systemImage: tab.icon) }
                .badge(store.navBadge(for: tab))
                .tag(tab)
            }
        }
    }

    private var connectionLabel: String {
        if store.isDemo { return String(localized: "샘플 작업 공간") }
        if let notice = store.connectionNotice { return notice }
        if store.lastSeen != nil { return String(localized: "마지막으로 본 상태 · 읽기 전용") }
        return store.showsOffline ? String(localized: "서버 끊김") : store.connectionStatus == .connected ? String(localized: "서버 연결됨") : String(localized: "잠시 연결을 확인하는 중")
    }

    /// Title = project switcher (web phone header). What waits in the *other* projects (which the tab badges, selected
    /// project only, cannot show) is a small dot on the chevron, not a number next to this project's name: a number
    /// there read as this project's count. The counts themselves are on each row of the menu.
    @ToolbarContentBuilder private func projectSwitcher(_ tab: Destination) -> some ToolbarContent {
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: .principal) { projectSwitcherLabel(tab) }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .principal) { projectSwitcherLabel(tab) }
        }
    }

    /// '나를 기다리는 것' in the other projects (the same count as each project's rail badge), danger when one has
    /// an error.
    private var otherProjectsNeeds: (count: Int, blocked: Bool) {
        let others = store.projects.filter { $0.id != store.selectedProjectID }
        return (others.map { store.projectNeedsCount($0) }.reduce(0, +), others.contains { store.projectNeedsDanger($0) })
    }

    private func projectSwitcherLabel(_ tab: Destination) -> some View {
        let name = store.currentProjectName
        let others = otherProjectsNeeds
        // 0.3.1(A6): 대화 탭의 비서 칸이면 제목 아래 부제('요청 2건 진행 중 · 막힘 1 · 결재 1'). 옛 서버·모드 꺼짐은 없다.
        // 제목(프로젝트 바꾸기)과 부제(요청판)를 따로 누르게 하면 내비 막대 44pt 안에서 둘 다 24·18pt 로 작아져, 부제를 누르려다 프로젝트
        // 메뉴가 열리기 쉬웠다(검토 app-ui-12). 그래서 둘을 한 메뉴(누를 자리 44)로 묶고, 부제가 있으면 메뉴 맨 위에 '요청판'을 둔다.
        let headline = tab == .chat && store.isSecretaryThread(router.chatTarget) ? store.secretaryHeadline : nil
        let character = headline != nil || (tab == .chat && store.isSecretaryThread(router.chatTarget)) ? store.secretaryCharacter : nil
        return Menu { projectMenuItems(headline: headline) } label: {
          HStack(spacing: 7) {
            // 0.3.4: 이 프로젝트의 아잉이. 비서가 답을 만드는 동안 움직인다.
            if let character {
                let look = store.secretaryLook
                SecretaryAvatar(character: character, mood: look.mood, size: 38, lively: look.lively)
            }
            VStack(alignment: character == nil ? .center : .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Text(name).font(.headline).foregroundStyle(CE.ink).lineLimit(1)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(CE.ink2)
                        .overlay(alignment: .topTrailing) {
                            if others.count > 0 {
                                Circle().fill(others.blocked ? CE.danger : CE.accent)
                                    .frame(width: 7, height: 7)
                                    .overlay { Circle().strokeBorder(CE.bg, lineWidth: 1.5) }
                                    .offset(x: 5, y: -4)
                            }
                        }
                }
                if let headline {
                    Text(headline).font(.caption).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(1).truncationMode(.tail)
                }
            }
          }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("프로젝트 \(name). 바꾸기")
        .accessibilityValue([headline, others.count > 0 ? String(localized: "다른 프로젝트에 확인할 일 \(others.count)건") : nil]
            .compactMap { $0 }.joined(separator: ". "))
    }

    @ViewBuilder private func projectMenuItems(headline: String?) -> some View {
        // 0.3.1(A6): 비서 칸 머리 부제의 갈 곳. 메뉴 맨 위에 부제 그대로 보인다.
        if let headline {
            Button { router.openRequestBoard() } label: {
                Label {
                    Text(RequestBoardText.title)
                    Text(headline)
                } icon: { Image(systemName: "list.bullet.rectangle.portrait") }
            }
            Divider()
        }
        ForEach(store.projects.filter(\.isHq) + store.projects.filter { !$0.isHq }) { project in
            #if os(iOS)
            // 0.3.4: 고른 표시(체크)와 아잉이를 함께 보인다. 메뉴 그림은 원래 크기로 그려져 작은 판을 쓴다.
            Toggle(isOn: Binding(get: { project.id == store.selectedProjectID }, set: { _ in Task { await store.selectProject(id: project.id) } })) {
                Text(project.name)
                Text(projectMenuLine(project))
                if let icon = store.secretaryCharacter(of: project)?.menuIcon { Image(uiImage: icon) }
            }
            #endif
        }
        Divider()
        if let id = store.selectedProjectID {
            Button("이름 바꾸기…") { router.manageProject(id: id, mode: .rename) }
                .disabled(store.isDemo || store.connectionStatus != .connected)
            if store.isArchive {
                Button("꺼내기…") { router.manageProject(id: id, mode: .restore) }
                    .disabled(store.isDemo || store.connectionStatus != .connected)
            } else {
                // 0.2.13: 대화로 남긴 상시 규칙 보기·빼기. 0.3.1: 비서 모드(새 서버)면 '결정 기록…'.
                Button(store.decisionRecordMode(id) ? ProjectRulesText.recordMenu : ProjectRulesText.rulesMenu) { router.showProjectRules(id: id) }
                    .disabled(!store.isDemo && store.connectionStatus != .connected)
                // 0.3.1(A8): 비서 모드면 요청판(머리 부제가 없을 때도 지난 요청을 볼 수 있게). 부제가 있으면 맨 위에 이미 있다.
                if store.projectSecretary != nil && headline == nil {
                    Button(RequestBoardText.menu) { router.openRequestBoard() }
                }
                if id != "hq", store.projectIsHq != true {
                    Button("보관…") { router.manageProject(id: id, mode: .archive) }.disabled(!store.canWrite)
                }
            }
        }
        Button { router.showArchive = true } label: { Label("보관함", systemImage: "archivebox") }
        Button { router.showNewProject = true } label: { Label("새 프로젝트", systemImage: "plus") }
            .disabled(!store.canWrite)
        Button { router.showSettings = true } label: { Label("설정", systemImage: "gearshape") }
    }

    /// What waits on the CEO first (the rail's badge, spelled out because a menu has no badge), then the web
    /// projectLine.
    private func projectMenuLine(_ project: ProjectSummary) -> String {
        let needs = store.projectNeedsCount(project)
        return (needs > 0 ? [String(localized: "내 차례 \(needs)건")] : []).appending(projectRailLine(project)).joined(separator: " · ")
    }
    #endif

}

/// 한 탭의 화면. 보관함이면 읽기 전용 화면이다.
struct PlainDestinationView: View {
    @Environment(AppStore.self) private var store
    let tab: Destination
    var body: some View {
        if store.isArchive { ArchiveView(destination: tab) } else {
            switch tab {
            case .home: HomeView()
            case .inbox: InboxView()
            case .team: TeamView()
            case .chat: ChatView()
            case .files: FilesView()
            }
        }
    }
}

/// Web `projectLine`: one sub-line per project, the state the CEO has to resolve first.
func projectRailLine(_ project: ProjectSummary) -> String {
    if project.blockedCount > 0 { return String(localized: "승인 창 앞 \(project.blockedCount)명") }
    if project.errorCount > 0 { return String(localized: "오류 \(project.errorCount)명") }
    if project.presentedWorkingCount > 0 { return String(localized: "\(project.presentedWorkingCount)명 일하는 중") }
    if !project.isHq && !project.runnerEnabled { return String(localized: "시작 전") }
    // "N명 대기" read as N people waiting on the CEO; idle members are simply resting (the status label's wording).
    if project.memberCount > 0 { return String(localized: "모두 쉬는 중") }
    return String(localized: "아직 팀원 없음")
}

/// 왼쪽 목록의 상태 글(Mac): 급한 것 하나만. 결재 → 막힌 일·오류 → 일하는 중 → 쉬는 중.
/// `blockedRequests` 는 고른 프로젝트만 안다(목록의 값에는 없다).
func projectUrgentLine(_ project: ProjectSummary, blockedRequests: Int = 0) -> String {
    if project.decisionCount > 0 { return String(localized: "결재 \(project.decisionCount)건") }
    if project.blockedCount > 0 { return String(localized: "승인 창 앞 \(project.blockedCount)명") }
    if project.errorCount > 0 { return String(localized: "오류 \(project.errorCount)명") }
    if blockedRequests > 0 { return String(localized: "막힌 요청 \(blockedRequests)건") }
    if project.presentedWorkingCount > 0 { return String(localized: "\(project.presentedWorkingCount)명 일하는 중") }
    if !project.isHq && !project.runnerEnabled { return String(localized: "시작 전") }
    return project.memberCount > 0 ? String(localized: "쉬는 중") : String(localized: "아직 팀원 없음")
}
/// 글이 이미 결재 수를 말하고 그것이 확인할 일의 전부면 배지를 두지 않는다(같은 수를 두 번 적지 않는다).
func projectBadgeShows(_ project: ProjectSummary, count: Int, danger: Bool) -> Bool {
    count > 0 && (danger || count != project.decisionCount)
}
/// 그 글이 막힘을 말하는가(색을 달리한다).
func projectLineIsStuck(_ project: ProjectSummary, blockedRequests: Int = 0) -> Bool {
    project.decisionCount == 0 && (project.blockedCount > 0 || project.errorCount > 0 || blockedRequests > 0)
}

#if os(macOS)
// MARK: - 옛 틀(비서 모드가 아닌 프로젝트, 보관함)

/// 탭 다섯 개와 아래의 입력칸 하나, 팀원 상세 서랍.
private struct PlainDesk: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// The column's width, for the headline's share of the toolbar.
    @State private var detailWidth: CGFloat = 1176
    /// Window width (this column's trailing edge in the window), for the member drawer and the tab cells.
    @State private var windowWidth: CGFloat = 1440

    var body: some View {
        ZStack {
            // Instantiate a tab on first visit, then preserve its local state and scroll views.
            // Disabled inactive controls cannot receive focus or invoke keyboard shortcuts.
            ForEach(Destination.allCases.filter { router.visitedDestinations.contains($0) }) { tab in
                PlainDestinationView(tab: tab)
                    .opacity(router.destination == tab ? 1 : 0)
                    .allowsHitTesting(router.destination == tab)
                    .disabled(router.destination != tab)
                    .accessibilityHidden(router.destination != tab)
                    .zIndex(router.destination == tab ? 1 : 0)
                    .environment(\.ceTabVisible, router.destination == tab)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // One look under the toolbar on every tab. macOS shows the window's aurora under the toolbar only
        // where a scroll view reaches it (홈, 결재함, 팀); over a fixed layout (대화, 자료) it paints a dark band,
        // which in full screen runs across the whole top of the screen.
        .modifier(ScrollPocketUnderToolbar(enabled: router.destination == .chat || router.destination == .files))
        .ceStatusStrips()
        .ceBar(.bottom) { dockedComposer }
        .environment(\.composerCovered, router.memberID != nil)
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { detailWidth = $0 }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxX.rounded() } action: { windowWidth = $0 }
        // Member detail: a glass drawer over this column on every destination; the rail stays undimmed.
        .overlay { if !store.isArchive { MemberDrawerHost(windowWidth: windowWidth) } }
        .toolbar {
            if #available(macOS 26.0, *) {
                ToolbarItem(placement: .navigation) { headline }
                    .sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .principal) { DestinationSwitcher(compact: compactTabs) }
                    .sharedBackgroundVisibility(.hidden)
            } else if #available(macOS 15.0, *) {
                ToolbarItem(placement: .navigation) { headline }
                ToolbarItem(placement: .principal) { DestinationSwitcher(compact: compactTabs) }
            } else {
                ToolbarItem(placement: .principal) { DestinationSwitcher(compact: compactTabs) }
            }
        }
    }

    /// Web: 108pt tab cells from a 1280pt window up, 92 below (the headline keeps its room).
    private var compactTabs: Bool { windowWidth < 1280 }

    /// Room left of the centred tab pill: half of what the pill leaves, less the toolbar's edge and a gap.
    private var headlineWidth: CGFloat {
        let pill = CGFloat(Destination.allCases.count) * DestinationSwitcher.tabWidth(compact: compactTabs) + 8
        return min(440, max(96, (detailWidth - pill) / 2 - 56))
    }

    /// The project name alone (17/650). The owner asked for no summary line under it on any tab: the current
    /// situation lives on 홈.
    private var headline: some View {
        let name = store.currentProjectName
        return Text(name).font(.ceSystem(size: 17, weight: .semibold)).tracking(-0.25)
            .foregroundStyle(CE.ink).lineLimit(1).truncationMode(.tail)
        .frame(width: headlineWidth, alignment: .leading)
        .help(name)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    /// Web composer: centred under the content column (832 = 880 column − 2×24 padding).
    /// While the member drawer is open the composer gives up keyboard focus (disabled; the draft stays in DraftStore),
    /// so keystrokes and Return never reach a field the drawer covers. 지시 closes the drawer first, then focuses it.
    @ViewBuilder private var dockedComposer: some View {
        @Bindable var router = router
        // On 대화 the composer belongs to the thread it sends to, not under the recipients column
        // (ChatView wide layout: 230pt column + 1pt divider).
        let hidden = store.roomsHidden
        let leading: CGFloat = router.destination == .chat && store.hasState ? RequestBoardLayout.leading(roomsHidden: hidden) : 0
        // 0.3.0 비서 모드: 대화 탭의 팀 소식 칸은 입력칸을 접어 둔다('PM에게 직접 말하기', 비상구). 다른 탭의 입력칸은 팀 소식 칸이
        // 골라져 있어도 비서에게 보낸다(store.dockTarget). 모드가 꺼졌으면 둘 다 지금 그대로다.
        let onChat = router.destination == .chat
        let team = onChat && store.isTeamTarget(router.chatTarget)
        // 팀 칸을 없앤 화면: 받는 이는 보는 칸과 따로다(router.directTarget). 직접 보낸 뒤에는 비서로 돌아온다.
        let target = hidden ? $router.directTarget : onChat ? $router.chatTarget : Binding(get: { store.dockTarget(router.chatTarget) }, set: { router.chatTarget = $0 })
        if !store.isArchive {
            Group {
                if team && !router.teamComposerOpen {
                    ChatTeamComposerFold()
                } else {
                    // 팀 소식 칸에서 PM 에게 보낸 글은 그 칸에 바로 보인다(서버: 모드에서 PM·팀장을 고른 대표 글은 channel 'team').
                    // 그래서 보낸 뒤의 동작은 다른 칸과 같다. 펼친 입력칸은 다른 칸으로 갈 때 접힌다(Router.chatTarget).
                    ComposerBar(target: target, autoFocus: team, onSent: hidden ? { router.directTarget = nil } : nil, onOpenChat: onChat ? nil : { router.go(.chat) })
                }
            }
            .onChange(of: router.focusComposer) { _, _ in
                // '답하기'·'지시'가 PM 을 고르면 접힌 입력칸을 편다.
                if router.destination == .chat, store.isTeamTarget(router.chatTarget) { router.teamComposerOpen = true }
            }
            .disabled(router.memberID != nil)
            .frame(maxWidth: 832)
            .padding(.horizontal, 24).padding(.top, 6).padding(.bottom, 14)
            .frame(maxWidth: .infinity)
            .padding(.leading, leading)
            .background {
                // Violet light behind the glass (web .shell__bottom::after): an ellipse min(760, 110%) wide from the
                // bar's top to 30pt below the window, violet .3 → .12 at 55% → 0, brightest behind the panel's middle.
                // The default theme's light; the other themes fade the content out under the bar instead.
                if CE.isStandard { GeometryReader { geo in
                    let width = geo.size.width - leading
                    EllipticalGradient(stops: [
                        .init(color: CE.violet.opacity(0.3), location: 0),
                        .init(color: CE.violet.opacity(0.12), location: 0.55),
                        .init(color: CE.violet.opacity(0), location: 1),
                    ])
                    .frame(width: min(760, width * 1.1), height: geo.size.height + 30)
                    .position(x: leading + width / 2, y: (geo.size.height + 30) / 2)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true) } else {
                    LinearGradient(stops: [.init(color: CE.bg.opacity(0), location: 0), .init(color: CE.bg.opacity(0.9), location: 0.55)],
                                   startPoint: .top, endPoint: .bottom)
                        .padding(.top, -16)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            // Under the light (web ::before under ::after): a dark fade before macOS 26, where there is no
            // scroll-edge effect under the bar.
            .background(alignment: .bottom) {
                if #available(macOS 26.0, *) {} else {
                    LinearGradient(colors: [CE.bg.opacity(0), CE.bg.opacity(0.85)], startPoint: .top, endPoint: .bottom)
                        .allowsHitTesting(false)
                }
            }
        }
    }
}

/// 창 어디에 놓아도 지금 받는 이에게 첨부한다. 끌어 온 동안 그 말을 띄운다.
private struct AttachmentDropLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let intake: MacAttachmentIntake
    let keeper: DeskSidebarKeeper

    var body: some View {
        let policy = self.policy
        ZStack {
            MacAttachmentDropSurface(intake: intake, policy: policy)
            if intake.targeted {
                let shape = RoundedRectangle(cornerRadius: CERadius.r(22))
                VStack(spacing: 12) {
                    Image(systemName: policy.canAccept ? "paperclip.circle" : "lock.circle")
                        .font(.ceSystem(size: 32))
                    Text(policy.reason ?? (intake.receive == nil
                        ? String(localized: "입력칸을 준비 중입니다. 잠시 뒤 다시 놓아 주세요")
                        : String(localized: "여기에 놓으면 \(recipient)에게 보낼 첨부로 올립니다")))
                        .font(.ceSystem(size: 15, weight: .semibold))
                        .multilineTextAlignment(.center)
                }
                .foregroundStyle(CE.accent)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(CE.violet.opacity(0.14), in: shape)
                .overlay { shape.strokeBorder(CE.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4])) }
                .padding(8)
                .allowsHitTesting(false)
            }
        }
    }

    private var recipient: String {
        // 0.3.0: 대화 탭 밖의 입력칸은 팀 소식 칸이 골라져 있어도 비서에게 보낸다(dockedComposer 와 같은 받는 이).
        if store.roomsHidden { return router.directTarget.flatMap { id in store.members.first { $0.id == id } }.map { store.displayName($0) } ?? store.leadRankName }
        let target = store.panelDesk || router.destination == .chat ? router.chatTarget : store.dockTarget(router.chatTarget)
        return target.flatMap { id in store.members.first { $0.id == id }?.name } ?? store.leadRankName
    }

    private var policy: MacAttachmentPolicy {
        let target = store.roomsHidden ? router.directTarget : router.chatTarget
        let desk = store.panelDesk
        return MacAttachmentPolicy(archived: store.isArchive || store.projectArchived == true,
                                   connected: store.connectionStatus == .connected,
                                   writable: store.uiCanWrite && store.selectedProjectID != nil,
                                   missingTarget: target != nil && !store.members.contains { $0.id == target },
                                   composerCovered: !desk && router.memberID != nil,
                                   panelCovers: desk && keeper.layout.mode == .over)
    }
}
#endif

// MARK: - Mac rail

#if os(macOS)
/// Web left rail: brand, 본사, "프로젝트", project rows (name / state line / count badge), 새 프로젝트, then 설정 and the
/// connection mark. The split view's sidebar column supplies the floating glass on macOS 26.
struct ProjectSidebar: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// 목록을 접었다. 막대에는 펴는 단추만 남긴다.
    var folded = false
    /// 전체 화면에서는 창 단추가 숨은 자리에 로고를 올리고 목록을 바로 그 아래에서 시작한다.
    @State private var fullScreen = false
    private var hq: [ProjectSummary] { store.projects.filter(\.isHq) }
    private var others: [ProjectSummary] { store.projects.filter { !$0.isHq } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                if !fullScreen { brand.padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 12) }
                ForEach(hq) { row($0) }
                if store.isArchive, let project = store.stateProject {
                    // Same type and insets as a project row (name 14.5/600, sub 12 ink-2, 3pt apart, 7/12).
                    VStack(alignment: .leading, spacing: 3) {
                        Label(project.name, systemImage: "archivebox").font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                        Text("보관함 · 읽기 전용").font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .contextMenu {
                        Button("이름 바꾸기…") { router.manageProject(id: project.id, mode: .rename) }
                            .disabled(store.isDemo || store.connectionStatus != .connected)
                        Button("꺼내기…") { router.manageProject(id: project.id, mode: .restore) }
                            .disabled(store.isDemo || store.connectionStatus != .connected)
                    }
                }
                if !others.isEmpty {
                    Text(SecretaryHomeText.projects)
                        .font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3)
                        .padding(.horizontal, 12).padding(.top, 14).padding(.bottom, 6)
                        .accessibilityAddTraits(.isHeader)
                }
                ForEach(others) { row($0) }
                // web .pj--add: 42 tall, 14/500 ink-2, ink-1 on hover.
                Button { router.showNewProject = true } label: { quietRow(String(localized: "새 프로젝트"), icon: "plus", minHeight: 42) }
                    .buttonStyle(RailRowStyle(quiet: true))
                    .padding(.top, 6)
                    .disabled(!store.canWrite)
            }
            .padding(.horizontal, 8).padding(.bottom, 8)
        }
        .scrollIndicators(.never)
        .modifier(RailFooterDock(footer: footer))
        .modifier(RailHeadCover(shown: fullScreen))
        .background { SidebarSurface() }
        .background { WindowFullScreenReader(fullScreen: $fullScreen) }
        .toolbar {
            if fullScreen, !folded {
                if #available(macOS 26.0, *) {
                    ToolbarItem { headBrand }.sharedBackgroundVisibility(.hidden)
                    ToolbarSpacer(.flexible)
                } else {
                    ToolbarItem { headBrand }
                    ToolbarItem { Spacer() }
                }
            }
        }
    }

    /// 로고가 막대에 있는 동안 올려 민 목록이 로고 뒤로 비치지 않게 같은 바탕색으로 덮고, 그 아래에서 스러지게 한다.
    private struct RailHeadCover: ViewModifier {
        let shown: Bool
        func body(content: Content) -> some View {
            content.overlay(alignment: .top) {
                if shown, CE.macClean {
                    VStack(spacing: 0) {
                        Color.clear.frame(height: 0).background(CE.railFill, ignoresSafeAreaEdges: .top)
                        LinearGradient(colors: [CE.railFill, CE.railFill.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 10)
                    }
                    .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
        }
    }

    /// 목록 아래에 붙는 줄. 시스템 막대는 목록과의 사이에 선을 긋는다. Mac 깔끔은 선 없이 목록이 바탕색 속으로 스러지게 한다.
    private struct RailFooterDock<Footer: View>: ViewModifier {
        let footer: Footer
        func body(content: Content) -> some View {
            if CE.macClean {
                content.safeAreaInset(edge: .bottom, spacing: 0) {
                    footer.background {
                        CE.railFill.overlay(alignment: .top) {
                            LinearGradient(colors: [CE.railFill.opacity(0), CE.railFill], startPoint: .top, endPoint: .bottom).frame(height: 16).offset(y: -16)
                        }
                        .allowsHitTesting(false)
                    }
                }
            } else {
                content.ceBar(.bottom) { footer }
            }
        }
    }

    /// 막대의 로고. 아래 목록과 같은 세로줄에 선다(그림의 가운데 32, 글자의 왼쪽 58).
    private var headBrand: some View { mark(spacing: 15).padding(.leading, -5) }
    private var brand: some View { mark(spacing: 9) }

    private func mark(spacing: CGFloat) -> some View {
        HStack(spacing: spacing) {
            BrandMark(size: 22)
            Text("IAMCEO").font(.ceSystem(size: 13.5, weight: .bold)).tracking(0.8).foregroundStyle(CE.ink)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func row(_ project: ProjectSummary) -> some View {
        let selected = project.id == store.selectedProjectID
        let count = store.projectNeedsCount(project)
        let blocked = selected && store.stateProjectID == project.id ? store.requestSummary?.blocked ?? 0 : 0
        let line = projectUrgentLine(project, blockedRequests: blocked)
        let danger = store.projectNeedsDanger(project), badge = projectBadgeShows(project, count: count, danger: danger)
        return Button {
            guard !selected else { return }
            Task { await store.selectProject(id: project.id) }
        } label: {
            HStack(spacing: 10) {
                // 0.3.4: 비서 모드 프로젝트는 그 비서(아잉이)로 구분한다.
                if let character = store.secretaryCharacter(of: project) { SecretaryAvatar(character: character, size: 32).padding(.leading, -4) }
                // Mac 깔끔: 아잉이가 없는 프로젝트도 같은 자리에 폴더를 두어 이름이 한 줄로 시작한다(iPhone 메뉴와 같다).
                else if CE.macClean {
                    Image(systemName: "folder").font(.ceSystem(size: 15)).foregroundStyle(CE.ink2).frame(width: 32, height: 32).padding(.leading, -4).accessibilityHidden(true)
                }
                // web .pj__main: name 14.5/600 and sub 12, both at line-height 1.3, 1px apart (≈ 3pt here).
                VStack(alignment: .leading, spacing: 3) {
                    Text(project.name).font(.ceSystem(size: 14.5, weight: .semibold)).tracking(-0.15)
                        .foregroundStyle(CE.ink).lineLimit(1)
                    Text(line).font(CEFont.caption).lineLimit(1)
                        .foregroundStyle(projectLineIsStuck(project, blockedRequests: blocked) ? CE.danger : CE.ink2)
                }
                Spacer(minLength: 4)
                RailBadge(count: badge ? count : 0, danger: danger)
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(minHeight: 48)
        }
        .buttonStyle(RailRowStyle(selected: selected))
        .contextMenu {
            Button("이름 바꾸기…") { router.manageProject(id: project.id, mode: .rename) }
                .disabled(store.isDemo || store.connectionStatus != .connected)
            // 0.2.13: 대화로 남긴 상시 규칙 보기·빼기. 0.3.1: 비서 모드(새 서버)면 '결정 기록…'.
            Button(store.decisionRecordMode(project.id) ? ProjectRulesText.recordMenu : ProjectRulesText.rulesMenu) { router.showProjectRules(id: project.id) }
                .disabled(!store.isDemo && store.connectionStatus != .connected)
            if store.serverSecretaryCharacters, store.secretaryCharacter(of: project) != nil {
                Button("캐릭터 고르기…") { router.secretaryCharacter = SecretaryCharacterSelection(projectID: project.id) }
                    .disabled(!store.isDemo && store.connectionStatus != .connected)
            }
            if selected, store.projectSecretary != nil, !store.isArchive {
                Button(DeskText.showNow) { router.openRequestBoard() }
            }
            if !project.isHq && project.id != "hq" {
                Button("보관…") { router.manageProject(id: project.id, mode: .archive) }.disabled(!store.canWrite)
            }
        }
        .help(badge ? "\(projectStatusLine(project)) · \(String(localized: "확인할 일 \(count)건"))" : projectStatusLine(project))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(project.name), \(line)\(badge ? String(localized: ", 확인할 일 \(count)건") : "")")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    /// web .pj--foot / .pj--add: icon column 16, label 14/500; ink-2, ink-1 on hover (RailRowStyle quiet).
    private func quietRow(_ title: String, icon: String, minHeight: CGFloat = 40) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).font(.ceSystem(size: 13, weight: .medium)).frame(width: 16)
            Text(title).font(.ceSystem(size: 14, weight: .medium)).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).frame(minHeight: minHeight)
        .contentShape(Rectangle())
    }

    /// 한 줄: 왼쪽 연결 상태(누르면 동기화), 오른쪽 아이콘 셋. 같은 일은 메뉴 막대에도 있다.
    private var footer: some View {
        VStack(spacing: 0) {
            if !CE.macClean { Rectangle().fill(CE.line).frame(height: 1).padding(.horizontal, 4) }
            HStack(spacing: 2) {
                connectionMark.frame(maxWidth: .infinity, alignment: .leading)
                Button { router.showArchive = true } label: { footerIcon("archivebox") }
                    .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
                    .help("보관함").accessibilityLabel("보관함")
                Button { router.showPairing = true } label: { footerIcon("iphone") }
                    .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
                    .help("QR로 iPhone을 이 Mac에 연결합니다").accessibilityLabel("iPhone 연결")
                SettingsLink { footerIcon("gearshape") }
                    .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
                    .help("설정 (⌘,)").accessibilityLabel("설정")
            }
            .frame(minHeight: 48)
        }
        .padding(.horizontal, 8)
    }

    private func footerIcon(_ name: String) -> some View {
        Image(systemName: name).font(.ceSystem(size: 14, weight: .medium)).foregroundStyle(CE.ink2)
            .frame(width: 32, height: 30)
    }

    /// Web ConnectionMark. Clicking it syncs now (or reconnects); the last sync time is in the tooltip.
    private var connectionMark: some View {
        let state = connectionState
        return Button {
            Task { if store.connectionStatus == .connected { await store.refresh() } else { await store.connect() } }
        } label: {
            HStack(spacing: 7) {
                Circle().fill(state.color).frame(width: 7, height: 7)
                    .shadow(color: state.glow && !CE.macClean ? state.color.opacity(0.7) : .clear, radius: 4)
                Text(state.text).font(.ceSystem(size: 12.5)).foregroundStyle(state.danger ? CE.danger : CE.ink2).lineLimit(1)
                Spacer(minLength: 4)
                if store.isLoading { ProgressView().controlSize(.mini) }
            }
            .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(connectionHelp)
        .accessibilityLabel(state.text)
        .accessibilityHint(store.connectionStatus == .connected ? "지금 동기화" : "다시 연결")
    }

    private var connectionState: (text: String, color: Color, glow: Bool, danger: Bool) {
        if store.isDemo { return (String(localized: "샘플 작업 공간"), CE.accent, true, false) }
        if let notice = store.connectionNotice { return (notice, CE.ink2, false, false) }
        if store.showsOffline { return (String(localized: "서버 끊김"), CE.danger, false, true) }
        // F1: 연결하지 못해 기기에 남긴 마지막 상태를 보는 중.
        if store.lastSeen != nil, store.connectionStatus != .connecting, store.connectionStatus != .connected {
            return (String(localized: "마지막으로 본 상태"), CE.attention, false, false)
        }
        switch store.connectionStatus {
        case .connected: return (store.localizedSyncDescription, store.realtimeStatus == .fallback ? CE.attention : CE.success, store.realtimeStatus == .live, false)
        case .connecting: return (String(localized: "서버 연결 중"), CE.warn, false, false)
        default: return (String(localized: "잠시 연결을 확인하는 중"), CE.ink2, false, false)
        }
    }

    private var connectionHelp: String {
        if store.isDemo { return String(localized: "샘플은 실제 서버에 연결하지 않습니다. 바꾼 내용은 이 기기 안에서만 반영되고 샘플을 나가면 처음으로 돌아갑니다.") }
        guard store.connectionStatus == .connected else { return String(localized: "눌러서 다시 연결") + (store.connectionIssue.map { " · \($0)" } ?? "") }
        return String(localized: "눌러서 지금 동기화 (⌘R)") + (store.lastUpdated.map { String(localized: " · 마지막 \(koTime($0, seconds: true))") } ?? "")
    }
}

/// Web rail badge: violet with white digits, or danger digits on a dark base when someone is at an approval prompt.
private struct RailBadge: View {
    let count: Int
    let danger: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        if count > 0 {
            Text("\(count)").font(.ceSystem(size: 12, weight: .semibold)).monospacedDigit()
                .ceRoll(count)
                .animation(reduceMotion ? nil : CEMotion.change, value: count)
                .foregroundStyle(danger ? CE.danger : CE.onAccent)
                .padding(.horizontal, 7).frame(minWidth: 20, minHeight: 20)
                .background {
                    if danger {
                        CECapsule().fill(CE.isStandard ? CE.bg.opacity(0.72) : CE.surface).overlay { CECapsule().fill(CE.danger.opacity(CE.isStandard ? 0.16 : 0.12)) }
                    } else {
                        CECapsule().fill(CE.accentFill)
                    }
                }
                .fixedSize()
        }
    }
}

/// Web `.pj` row: hover tint, violet gradient when current, dimmed when disabled. `quiet` rows (web .pj--add,
/// .pj--foot) draw their label in ink-2 and brighten it to ink-1 on hover or press.
private struct RailRowStyle: ButtonStyle {
    var selected = false
    var quiet = false
    func makeBody(configuration: Configuration) -> some View { RailRowBody(configuration: configuration, selected: selected, quiet: quiet) }
    private struct RailRowBody: View {
        let configuration: ButtonStyleConfiguration
        let selected: Bool
        let quiet: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CE.macClean ? CERadius.control : CERadius.row, style: .continuous)
            let lit = isEnabled && (hovering || configuration.isPressed)
            let themedSelection = selected && !CE.isStandard
            configuration.label
                .foregroundStyle(quiet && !lit && !selected ? CE.ink2 : CE.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(shape)
                .background {
                    if themedSelection {
                        ThemedSelection(shape: shape)
                    } else if selected {
                        shape.fill(CE.violet.opacity(0.26))
                    } else if configuration.isPressed {
                        shape.fill(CE.wash.opacity(0.09))
                    } else if hovering && isEnabled {
                        shape.fill(CE.wash.opacity(0.06))
                    }
                }
                .opacity(isEnabled ? 1 : 0.5)
                .ceHover($hovering)
        }
    }
}

/// The sidebar column's own surface in the themes other than the default (whose sidebar is the system's floating glass
/// over the aurora): 서리 유리 leaves the glass clear over its faint lights, 말랑 tints it with its pink, 작업대·또렷 paint
/// it a solid colour with a line at its trailing edge. Reduce Transparency: solid in every theme.
private struct SidebarSurface: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    var body: some View {
        let style = CE.style
        Group {
            if style.isStandard {
                Color.clear
            } else if CE.macClean {
                // 대화보다 한 층 떠 있는 면과 가는 선 하나. 오른쪽 칸도 같다(SidePanelFrame).
                CE.railFill.overlay(alignment: .trailing) { Rectangle().fill(contrast == .increased ? CE.lineStrong : CE.line).frame(width: 1) }
            } else if style.sidebar == .solid || reduceTransparency {
                CE.palette.sidebar
                    .overlay(alignment: .trailing) { Rectangle().fill(CE.line).frame(width: style.borderWidth) }
            } else if style.sidebar == .tinted {
                CE.palette.sidebar.opacity(0.88)
            } else {
                CE.palette.sidebar.opacity(style.dark ? 0.35 : 0.3)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Web GlassTabs: one dark glass capsule with count bubbles (홈 = open todos, 결재함 = open decisions + blocked
/// members); the selected tab is a violet glowing drop that slides. Card surface, not Liquid Glass (see `cardPill`).
struct DestinationSwitcher: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Narrow window: 92pt cells instead of 104 (web: 108 incl. pill padding from 1280 up, 92 below).
    var compact = false
    @State private var hovered: Destination?
    @State private var slide = Slide()

    /// web --tab-h is 40 (pill 48); 36 keeps the 44pt pill inside the 52pt unified toolbar.
    static let tabHeight: CGFloat = 36
    static func tabWidth(compact: Bool) -> CGFloat { compact ? 92 : 104 }

    private struct Slide: Equatable { var count = 0; var distance = 1 }
    private struct Squash { var x: CGFloat = 1; var y: CGFloat = 1 }

    private var tabs: [Destination] { Destination.allCases }
    private var tabWidth: CGFloat { Self.tabWidth(compact: compact) }
    private var index: Int { tabs.firstIndex(of: router.destination) ?? 0 }

    var body: some View {
        segments
            // The selected tab's glowing violet drop, behind the labels; it slides from tab to tab.
            .background(alignment: .leading) { drop }
            .padding(4)
            // A little darker than a card: content scrolls under the toolbar.
            .cardPill(tint: 0.62)
            // web .gtabs-glow: a violet light behind the pill that follows the selected tab (the default theme's light).
            .background(alignment: .leading) { if CE.isStandard { glow } }
            .animation(reduceMotion ? nil : .spring(response: 0.45, dampingFraction: 0.78), value: router.destination)
            .fixedSize()
            .onChange(of: router.destination) { old, new in
                let from = tabs.firstIndex(of: old) ?? 0, to = tabs.firstIndex(of: new) ?? 0
                slide = Slide(count: slide.count + 1, distance: max(1, min(abs(to - from), 3)))
            }
    }

    private var segments: some View {
        HStack(spacing: 0) {
            ForEach(Array(tabs.enumerated()), id: \.element) { position, tab in segment(tab, position: position) }
        }
    }

    private func segment(_ tab: Destination, position: Int) -> some View {
        let selected = router.destination == tab
        let count = store.navBadge(for: tab)
        let detail = store.navBadgeHelp(for: tab)
        // web .gtabs__link: 14.5/600 on every tab (selection changes only the colour, so labels never shift);
        // ink-2, ink-1 on hover.
        return Button { router.go(tab) } label: {
            HStack(spacing: 6) {
                Text(tab.title).font(.ceSystem(size: 14.5, weight: .semibold)).tracking(-0.15)
                CountBadge(count: count, tone: store.navBadgeDanger(for: tab) ? .danger : .accent)
            }
            .foregroundStyle(selected ? CE.onSelection : hovered == tab ? CE.ink : CE.ink2)
            .animation(.linear(duration: 0.2), value: hovered)
            .frame(width: tabWidth, height: Self.tabHeight)
            .contentShape(CECapsule())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { hovered = tab } else if hovered == tab { hovered = nil }
        }
        .help("\(tab.title)\(detail.map { " · \($0)" } ?? "") (⌘\(position + 1))")
        .accessibilityLabel(count > 0 ? "\(tab.title), \(detail ?? String(localized: "\(count)건"))" : tab.title)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    /// One drop for the whole pill, moved by offset: it slides with the spring and, like the web drop, stretches
    /// sideways and flattens while it travels (more for a longer jump). Reduce Motion: no stretch, no slide.
    private var drop: some View {
        let stretch: CGFloat = reduceMotion ? 1 : 1 + 0.16 * CGFloat(slide.distance)
        let flatten: CGFloat = reduceMotion ? 1 : 0.84
        return TabDrop()
            .frame(width: tabWidth, height: Self.tabHeight)
            .keyframeAnimator(initialValue: Squash(), trigger: slide) { content, value in
                content.scaleEffect(x: value.x, y: value.y)
            } keyframes: { _ in
                KeyframeTrack(\.x) {
                    CubicKeyframe(stretch, duration: 0.22)
                    CubicKeyframe(reduceMotion ? 1 : 1.02, duration: 0.21)
                    CubicKeyframe(1, duration: 0.19)
                }
                KeyframeTrack(\.y) {
                    CubicKeyframe(flatten, duration: 0.22)
                    CubicKeyframe(reduceMotion ? 1 : 0.98, duration: 0.21)
                    CubicKeyframe(1, duration: 0.19)
                }
            }
            .offset(x: CGFloat(index) * tabWidth)
    }

    /// web: radial violet .56 → .22 at 48% → 0, 2/n of the pill + 90 wide, 3.1 tab heights tall, centred on the tab.
    /// The toolbar may cut it at its edge; it is faint there.
    private var glow: some View {
        let pill = CGFloat(tabs.count) * tabWidth + 8
        let width = 2 * pill / CGFloat(tabs.count) + 90
        return EllipticalGradient(stops: [
            .init(color: CE.violet.opacity(0.56), location: 0),
            .init(color: CE.violet.opacity(0.22), location: 0.48),
            .init(color: CE.violet.opacity(0), location: 1),
        ])
        .frame(width: width, height: Self.tabHeight * 3.1)
        .offset(x: 4 + (CGFloat(index) + 0.5) * tabWidth - width / 2)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

// MARK: - Mac member drawer

/// Member detail on Mac: a drawer floating at the trailing edge of the content column, inset like the rail and in the
/// rail's dark violet, over a light scrim. Driven by `router.memberID` (home rows, office desks, chat, files, inbox,
/// `--open`). The scrim, Esc, the close button and switching screens all clear it.
private struct MemberDrawerHost: View {
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let windowWidth: CGFloat

    private var width: CGFloat { min(max(windowWidth * 0.4, 440), 560) }

    var body: some View {
        let open = router.memberID != nil
        ZStack(alignment: .trailing) {
            if open {
                // A light veil only: clicks go through to the screen, so another member's row (팀, 사무실, 홈) switches
                // the drawer to that member in one click (A-64) instead of closing it. Esc, 닫기 or a tab closes it.
                // Stops at the toolbar: the tabs stay live (switching screens closes the drawer), so they stay undimmed.
                Color.black.opacity(CE.isStandard ? 0.08 : CE.style.dark ? 0.16 : 0.06)
                    .allowsHitTesting(false)
                    .transition(.opacity)
                    .accessibilityHidden(true)
            }
            if let id = router.memberID {
                MemberDrawer(memberID: id, width: width, onClose: close)
                    .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: open)
    }

    private func close() { router.memberID = nil }
}

private struct MemberDrawer: View {
    let memberID: String
    let width: CGFloat
    let onClose: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous)
        // Fresh state per member: switching member in place must not show the previous one's activity.
        MemberDetailView(memberID: memberID, onClose: onClose)
            .id(memberID)
            .environment(\.ceInsideGlass, true)
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .clipShape(shape)
            .modifier(DrawerSurface(shape: shape))
            .contentShape(shape)
            .onExitCommand(perform: onClose)
            // Esc also works while the focus sits outside the drawer (the docked composer, nothing at all).
            .background {
                Button("닫기", action: onClose)
                    .keyboardShortcut(.cancelAction)
                    .opacity(0).frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.isModal)
            .padding(10)
    }
}

/// The drawer's surface: the rail's dark violet, a quiet white rim and a soft, wide shadow, so it reads as the rail's
/// sibling in the same window. It is a reading panel, so it is opaque on every path: nothing behind it (office cards,
/// the work list, the content column's edge) ever shows through its text. On macOS 26 a lightly tinted clear glass
/// sits on the opaque backing only for the glass edge light the rail has; it shades the colour, never reveals.
private struct DrawerSurface<S: InsettableShape>: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let shape: S

    /// What the empty drawer shows: the rail's dark violet (on screen both sample ≈ rgb 30 29 45; plates one step up).
    /// Used as is when there is no glass (before macOS 26, Reduce Transparency).
    static var surface: Color { Color(hex: 0x201F34) }
    /// macOS 26 backing under the glass. The tinted clear glass darkens and greys what it sits on (measured on screen:
    /// ≈ 17 + 0.42 × backing per channel), so the backing is a little bluer than `surface` and lands on the same colour.
    /// `.regular` glass is not used: it lifts every backing by ≈ +35 into a neutral grey, lighter than the rail.
    static var glassBacking: Color { Color(hex: 0x21203C) }

    func body(content: Content) -> some View {
        if !CE.isStandard {
            // Other themes: the theme's opaque surface, its line and a soft shadow (a reading panel; nothing shows through).
            content
                .background { shape.fill(CE.surface).shadow(color: CE.shadow.opacity(CE.style.dark ? 0.5 : 0.18), radius: 24, y: 10) }
                .overlay { shape.strokeBorder(CE.line, lineWidth: CE.borderWidth).allowsHitTesting(false) }
        } else if #available(macOS 26.0, *), !reduceTransparency {
            content
                .glassEffect(.clear.tint(CE.glassTint.opacity(0.4)), in: shape)
                .background { backing(Self.glassBacking) }
                .overlay { rim }
        } else {
            content
                .background { backing(Self.surface) }
                .overlay { rim }
        }
    }

    /// The shadow belongs to the panel outline only: on the whole drawer every line of text and every button would
    /// cast its own smudge onto the surface.
    private func backing(_ color: Color) -> some View {
        shape.fill(color).shadow(color: Color.black.opacity(0.35), radius: 30, y: 12)
    }

    private var rim: some View {
        shape.strokeBorder(CE.wash.opacity(0.08)).allowsHitTesting(false)
    }
}

// MARK: - Mac window title and backdrop

/// macOS 15+: the system title leaves the toolbar (the window keeps it for the Window menu), and the custom headline
/// takes its place. macOS 14 keeps the system title and shows the now line as its subtitle.
private struct DeskTitle: ViewModifier {
    let subtitle: String
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.toolbar(removing: .title)
        } else {
            content.navigationSubtitle(subtitle)
        }
    }
}

#endif

// MARK: - Status strips shared by both platforms

extension View {
    /// Global strips (lost connection, last error; sample mode on iPhone). Attach to every destination root and to
    /// every screen pushed on iPhone, so read-only mode, a lost connection and a failed write stay visible everywhere.
    func ceStatusStrips() -> some View { ceBar(.top) { StatusStrips() } }

    #if os(iOS)
    /// 시트용: 띠를 화면 위에 차례로 쌓는다. 시트 안에 제 막대(NavigationStack)가 있으면 ceBar 로 붙인 띠가 그 막대를 밀지 않고 덮어
    /// '취소'·'저장'을 가린다(12-23, 샘플 띠·연결 끊김 띠).
    func ceSheetStatusStrips() -> some View {
        VStack(spacing: 0) { StatusStrips(); self }.background { AmbientBackground() }
    }
    #endif
}

/// Thin rounded strips inside the content column (web OfflineBand / notice band). On Mac the text stays on one line
/// (full text in the tooltip): wrapped text in a bar outside a scroll view must not size the split view.
struct StatusStrips: View {
    @Environment(AppStore.self) private var store
    @Environment(\.appSession) private var appSession
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    /// The realtime socket drops and comes back within a second on every return to the app or Wi-Fi change, and
    /// REST keeps the screen current meanwhile (nothing for the CEO to do): only a fallback that lasts 10 s shows.
    @State private var fallbackShown = false
    /// Mac 의 세 칸: 급한 것 하나만 보이고 나머지는 '외 n건'으로 접는다.
    var folded = false
    /// 띠의 좌우 여백.
    var gutter: CGFloat = isMac ? 24 : 14
    @State private var showsAll = false

    init(folded: Bool = false, gutter: CGFloat = isMac ? 24 : 14) { self.folded = folded; self.gutter = gutter }

    /// 급한 차례: 오류 → 볼 것 → 새 소식 → 그 밖. 같으면 있던 차례.
    static func urgency(_ tone: Tone) -> Int {
        switch tone {
        case .danger: 0
        case .approval, .attention: 1
        case .accent: 2
        default: 3
        }
    }

    private var offline: Bool { store.showsOffline }
    private var fallback: Bool { store.connectionStatus == .connected && store.realtimeStatus == .fallback }

    private struct Strip: Identifiable {
        let id: String
        let tone: Tone
        let icon: String
        let text: String
        var detail: String? = nil
        var actionTitle: String? = nil
        var action: (() -> Void)? = nil
        /// A small spinner in place of the icon (work in progress, nothing to press).
        var busy = false
        /// 단추 옆의 닫기(×). 할 일과 닫기가 함께 있는 띠에만 둔다.
        var dismiss: (() -> Void)? = nil
        /// iPhone line limit (Mac strips stay one line, full text in the tooltip).
        var lines = 2
    }

    /// F1: '마지막으로 본 상태 · 12분 전'. 연결하는 동안은 돌림표만, 연결하지 못했으면 읽기 전용임과 다시 연결.
    /// 연결 줄(offline)과 같은 따뜻한 판을 쓴다. 'n분 전'은 1분마다 다시 읽는다.
    private var lastSeenStrip: Strip? {
        guard store.lastSeen != nil, store.lastSeenAnnounced, let age = store.lastSeenAgeText else { return nil }
        _ = MinuteClock.shared.minute
        // 앞선 실패의 까닭이 남아 있으면(자동 재시도 중) 판을 바꾸지 않는다. 대표가 '다시 연결'을 누르면 까닭을 비우고 이 판이 된다.
        if (store.connectionStatus == .connecting || store.connectionStatus == .connected) && store.connectionIssue == nil {
            return Strip(id: "last-seen", tone: .neutral, icon: "clock.arrow.circlepath",
                         text: String(localized: "마지막으로 본 상태 · \(age) · 최신 상태를 받는 중입니다"), busy: true)
        }
        // 0.2.10: 기기에 최근 것만 남겨 둔 상태면(크기 상한) 그렇다고 덧붙인다. 오래된 기록은 연결되면 다시 보인다.
        let partial = store.lastSeen?.partial == true ? String(localized: "기기에는 최근 것만 남겨 두었습니다.") : nil
        return Strip(id: "last-seen", tone: .attention, icon: "clock.arrow.circlepath",
                     text: isMac ? String(localized: "마지막으로 본 상태 · \(age). 지금과 다를 수 있어 읽기만 됩니다.")
                                 : String(localized: "마지막으로 본 상태 · \(age). 지금과 다를 수 있어 읽기만 됩니다. Wi-Fi·Tailscale과 Mac의 IAMCEO를 확인해 주세요."),
                     detail: Self.joinedDetail(partial, store.connectionIssue.map(ConnectionRecovery.reason)), actionTitle: String(localized: "다시 연결"),
                     action: { Task { await store.reconnectFromLastSeen() } }, lines: 3)
    }

    private static func joinedDetail(_ parts: String?...) -> String? {
        let text = parts.compactMap { $0 }.joined(separator: " ")
        return text.isEmpty ? nil : text
    }

    private var strips: [Strip] {
        var items: [Strip] = []
        // Mac shows sample mode in the rail's connection mark and on the composer, so no strip there.
        if store.isDemo && !isMac && !LaunchOptions.plainSample {
            items.append(Strip(id: "demo", tone: .neutral, icon: "eye", text: String(localized: "샘플 둘러보기 · 바꾼 내용은 이 기기에만 남습니다"),
                               actionTitle: String(localized: "Mac과 연결"), action: { appSession?.connectToMac() }))
        }
        if offline && !store.isRestarting {
            // A-90: what to check, not the system's raw error (that stays in the Mac tooltip). The iPhone usually
            // reaches the Mac over Wi-Fi or Tailscale, so say which two things to look at.
            items.append(Strip(id: "offline", tone: .attention, icon: "wifi.slash",
                               text: isMac ? String(localized: "서버와 연결이 끊겼습니다. 다시 잇는 중입니다.")
                                           : String(localized: "Mac과 연결이 끊겼습니다. Wi-Fi·Tailscale과 Mac의 IAMCEO가 켜져 있는지 확인해 주세요."),
                               detail: store.connectionIssue.map(ConnectionRecovery.reason), actionTitle: String(localized: "다시 연결"),
                               action: { Task { await store.restartRealtime() } }, lines: 3))
        }
        // F1: 기기에 남긴 마지막 상태를 보는 중. 지금 상태로 오해하지 않게 언제 것인지와 읽기 전용임을 함께 말한다.
        if let lastSeen = lastSeenStrip { items.append(lastSeen) }
        if let outage = APIOutageInfo(store.apiOutage, showsOffline: offline) {
            items.append(Strip(id: "api-outage", tone: outage.tone, icon: "wifi.exclamationmark", text: outage.text, lines: 3))
        }
        // The server answers but the engine that runs the sessions does not (or is another version). While the
        // server itself is out of reach the last word about the engine is stale, so the connection strip speaks alone.
        if !offline, !store.isRestarting, store.connectionStatus == .connected, let engine = EngineNotice(store.bootstrap?.engine) {
            items.append(Strip(id: "engine", tone: .attention, icon: "exclamationmark.triangle", text: engine.text, lines: 3))
        }
        // Tailscale is off on this Mac: the app here still reaches the server, the iPhone does not. Mac only
        // (TailnetNotice), and like the engine line only while the server's word is current.
        if !offline, !store.isRestarting, store.connectionStatus == .connected,
           let tailnet = TailnetNotice(store.bootstrap?.tailnet, onThisMac: store.serverIsThisMac) {
            items.append(Strip(id: "tailnet", tone: .attention, icon: "iphone.slash", text: tailnet.text, lines: 3))
        }
        // D5: 앱과 서버가 실제로 맞지 않을 때만(서버가 compat 을 실었거나, 머리글을 모르는 옛 서버가 이 앱의 단계보다 낮을 때).
        // '앱을 업데이트하세요'와 '서버가 옛 버전입니다'를 나눠 말한다. 서버의 말이 지금 것일 때만 보인다.
        if !offline, !store.isRestarting, store.connectionStatus == .connected,
           let compat = CompatNotice(store.bootstrap, onThisMac: store.serverIsThisMac) {
            items.append(Strip(id: "compat", tone: .attention, icon: "arrow.up.circle", text: compat.text, lines: 3))
        }
        // 0.2.11: AI 도구(CLI) 새 판. 이 기기에서 '보기'를 누른 판은 다시 띄우지 않는다. 서버의 말이 지금 것일 때만.
        if !store.isDemo, !offline, !store.isRestarting, store.connectionStatus == .connected {
            let server = store.serverID ?? store.writeNamespace
            // 설정 › 알림의 'AI 도구 새 판 알림'을 꺼 두었으면 띠를 내지 않는다(실행 환경의 새 판 표시·업데이트 단추는 그대로).
            let fresh = CLIUpdateSeen.shared.strip(server: server, store.bootstrap?.cliUpdates, settings: store.bootstrap?.settings)
            if !fresh.isEmpty {
                // 새 판이 하나이고 서버가 올릴 수 있으면 '업데이트': AI 계정 묶음을 열고 그 CLI 의 확인 창을 바로 띄운다. 그 밖은 '보기'(같은 묶음만 연다).
                let one = CLIUpdateText.oneClickTarget(fresh)
                items.append(Strip(id: "cli-update", tone: .accent, icon: "arrow.down.circle", text: CLIUpdateText.available(fresh),
                                   actionTitle: one == nil ? String(localized: "보기") : String(localized: "업데이트"), action: {
                    CLIUpdateSeen.shared.markSeen(server: server, fresh)
                    SettingsNavigation.shared.requestUpdate(cli: one?.cli)
                    router.showSettings = true
                }, lines: 2))
            }
        }
        items += secretaryStrips
        if let notice = store.connectionNotice {
            items.append(Strip(id: "connection-check", tone: .neutral, icon: "arrow.triangle.2.circlepath", text: notice, busy: true))
        }
        if store.isArchive {
            items.append(Strip(id: "archive", tone: .neutral, icon: "archivebox", text: String(localized: "보관한 프로젝트 · 읽기 전용"),
                               actionTitle: String(localized: "관리"), action: {
                if let id = store.selectedProjectID { router.manageProject(id: id, mode: .restore) }
            }))
        }
        if fallback && fallbackShown && !offline && store.connectionNotice == nil {
            items.append(Strip(id: "fallback", tone: .neutral, icon: "arrow.triangle.2.circlepath",
                               text: String(localized: "실시간 연결을 다시 잇는 중입니다. 그동안 몇 초마다 새 소식을 확인합니다."),
                               actionTitle: String(localized: "다시 연결"), action: { Task { await store.restartRealtime() } }))
        }
        if router.isOpeningNotification {
            items.append(Strip(id: "notification-opening", tone: .neutral, icon: "bell", text: String(localized: "알림을 여는 중입니다…"), busy: true))
        }
        if let notice = router.navigationNotice ?? store.notificationNotice ?? store.projectNotice {
            // Closing clears the notice itself, so it is gone on every tab and pushed screen (each has its own strips).
            items.append(Strip(id: "notice", tone: .neutral, icon: "info.circle", text: notice,
                               actionTitle: String(localized: "닫기"), action: { router.navigationNotice = nil; store.dismissNotices() }))
        }
        if let error = store.errorMessage {
            items.append(Strip(id: "error", tone: .danger, icon: "exclamationmark.circle", text: error,
                               actionTitle: String(localized: "닫기"), action: { store.errorMessage = nil }))
        }
        return items
    }

    /// 0.4.0: 비서와 이야기하려면 할 일이 있을 때의 줄. 옛 서버면 업데이트, 비서로 바꾸지 못했으면 다시 시도, PM 이 옛 실행기에 남아 있으면 새 세션.
    private var secretaryStrips: [Strip] {
        if SecretaryServerNotice.shared.shows(store) {
            // 서버가 옛 버전이라고 이미 말하고 있으면 겹쳐 말하지 않는다.
            guard CompatNotice(store.bootstrap, onThisMac: store.serverIsThisMac) == nil else { return [] }
            let watch = ServerUpgradeWatch.shared
            let local = store.serverIsThisMac && watch.offer != nil
            return [Strip(id: "secretary-server", tone: .accent, icon: "arrow.up.circle", text: SecretaryServerNotice.text,
                          actionTitle: local ? String(localized: "지금 다시 시작") : String(localized: "업데이트 방법"), action: {
                guard local else { openURL(SecretaryServerNotice.guide); return }
                Task {
                    await watch.restart(store: store)
                    if let error = watch.error { store.errorMessage = error }
                }
            }, busy: watch.isRestarting, dismiss: { SecretaryServerNotice.shared.close() }, lines: 3)]
        }
        if store.secretaryNotArrived {
            return [Strip(id: "secretary-missing", tone: .attention, icon: "exclamationmark.circle", text: String(localized: "비서로 바꾸지 못했어요. 지금은 총괄이 답해요."),
                          actionTitle: String(localized: "다시 시도"), action: { Task { await store.changeSecretaryAI(to: nil) } }, busy: store.changingSecretaryAI)]
        }
        if let pm = store.stalledPM {
            return [Strip(id: "legacy-pm", tone: .attention, icon: "arrow.triangle.2.circlepath", text: String(localized: "PM을 새 세션으로 바꿔야 일을 시작할 수 있어요."),
                          actionTitle: String(localized: "바꾸기"), action: { Task { await store.freshSession(pm) } }, busy: store.pendingActions.contains("member:\(pm.id)"))]
        }
        return []
    }

    var body: some View {
        let all = strips
        let first = folded ? all.enumerated().min { (Self.urgency($0.element.tone), $0.offset) < (Self.urgency($1.element.tone), $1.offset) }?.element : nil
        let items = first.map { top in showsAll ? [top] + all.filter { $0.id != top.id } : [top] } ?? all
        // Always present (zero height when empty), so strips slide in and out instead of making the content jump.
        // Padding before the cap: the strips are as wide as the 832pt content column and the docked composer.
        VStack(spacing: 6) {
            ForEach(items) { item in
                strip(item).transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
            if folded, all.count > 1 {
                Button(showsAll ? String(localized: "접기") : String(localized: "외 \(all.count - 1)건")) { showsAll.toggle() }
                    .ceGhostButton().controlSize(.mini)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.horizontal, gutter)
        .padding(.top, items.isEmpty ? 0 : 4).padding(.bottom, items.isEmpty ? 0 : 6)
        .frame(maxWidth: 880)
        .frame(maxWidth: .infinity)
        .animation(isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .easeOut(duration: 0.2), value: items.map(\.id))
        .task(id: fallback) {
            guard fallback else { fallbackShown = false; return }
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { fallbackShown = true }
        }
    }

    /// web .offline-band: an opaque dark plate (not glass), readable over any light. The connection strips use the
    /// web's warm plate; the others the app's dark plate tinted by their tone.
    private struct Palette {
        let warm: Bool
        let tone: Tone
        var text: Color { warm && CE.isStandard ? Color(hex: 0xFFE3BC) : CE.ink }
        var action: Color { warm && CE.isStandard ? Color(hex: 0xFFF3E2) : CE.ink }
        var ring: Color { warm ? (CE.isStandard ? CE.warn : CE.attention).opacity(CE.isStandard ? 0.34 : 0.5) : tone.color.opacity(CE.isStandard ? 0.34 : 0.45) }
    }

    private func strip(_ item: Strip) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        let full = item.detail.map { "\(item.text) (\($0))" } ?? item.text
        let palette = Palette(warm: item.tone == .attention, tone: item.tone)
        let hasAction = item.actionTitle != nil && item.action != nil
        // 접근성 글자 크기에서는 단추를 글 아래에 둔다(글이 단추 옆 좁은 칸에서 한두 자씩 꺾이지 않게).
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 12))
        return row {
            HStack(spacing: 8) {
                if item.busy {
                    ProgressView().controlSize(.small).tint(item.tone.color).frame(width: 14, height: 14)
                } else {
                    Image(systemName: item.icon).font(.ceSystem(size: 12.5, weight: .semibold)).foregroundStyle(item.tone.color)
                }
                // web 13.5px at line-height 1.35.
                UnfoldingText(item.text, limit: isMac ? 1 : item.lines)
                    .font(CEFont.note).foregroundStyle(item.id == "connection-check" ? CE.ink2 : palette.text)
                    .lineSpacing(CELeading.spacing(13.5, 1.35))
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(full)
            if !typeSize.isAccessibilitySize { Spacer(minLength: 6) }
            if let title = item.actionTitle, let action = item.action {
                Button(title, action: action)
                    .buttonStyle(StripActionStyle(color: palette.action))
                    .fixedSize()
                    .disabled(item.busy)
                    .accessibilityLabel(title)
            }
            if let dismiss = item.dismiss {
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(palette.action.opacity(0.7))
                        .frame(width: 24, height: 32).frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).padding(.leading, -6)
                .accessibilityLabel("닫기")
            }
        }
        // 세로로 쌓으면 Spacer 가 없어 띠가 글 너비로 줄어든다. 너비를 그대로 채운다.
        .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : nil, alignment: .leading)
        // web: padding 8 8 8 14 around a 32pt button. iPhone: the button's 44pt hit area sets the height.
        .padding(.leading, 14).padding(.trailing, hasAction ? 8 : 14)
        .padding(.vertical, hasAction && !isMac ? 2 : 8)
        .background {
            ZStack {
                if palette.warm {
                    shape.fill(CE.palette.warmFill)
                } else if CE.isStandard {
                    shape.fill(CE.bg.opacity(0.9))
                    shape.fill(item.tone.color.opacity(0.13))
                } else {
                    // Opaque in the other themes: the surface, lightly tinted by the strip's tone.
                    shape.fill(CE.surface)
                    if !CE.borderless || item.tone == .danger { shape.fill(item.tone.color.opacity(0.08)) }
                }
            }
            // web 0 8px 24px −12px rgb(4 2 14 / .8): lifts the plate off the content passing under it.
            .shadow(color: CE.shadow.opacity(CE.borderless ? 0 : CE.isStandard ? 0.55 : CE.style.dark ? 0.45 : 0.12), radius: 10, y: 8)
        }
        .overlay { if !CE.borderless { shape.strokeBorder(palette.ring, lineWidth: CE.borderWidth) } }
        .help(full)
        .accessibilityElement(children: .contain)
    }
}

/// web .offline-band__retry: 32pt capsule, 13/600, white .10 → .17 on hover.
private struct StripActionStyle: ButtonStyle {
    let color: Color
    func makeBody(configuration: Configuration) -> some View { StripActionBody(configuration: configuration, color: color) }
    private struct StripActionBody: View {
        let configuration: ButtonStyleConfiguration
        let color: Color
        @State private var hovering = false
        var body: some View {
            configuration.label
                .font(isMac ? .ceSystem(size: 13, weight: .semibold) : CEFont.secondary.weight(.semibold))
                .foregroundStyle(color)
                .lineLimit(1)
                .padding(.horizontal, 12).frame(minHeight: 32).frame(height: isMac ? 32 : nil)
                .background(CE.wash.opacity(configuration.isPressed ? 0.22 : hovering ? 0.17 : 0.1), in: CECapsule())
                .animation(.linear(duration: 0.12), value: hovering)
                .frame(minHeight: isMac ? nil : 44)
                .contentShape(Rectangle())
                .onHover { hovering = $0 }
        }
    }
}

// MARK: - iPhone composer dock

#if os(iOS)
/// iPhone: one composer above the tab bar on 홈 · 결재함 · 팀 · 자료, the same panel 대화 shows under its chips. Tapping it
/// types in place: the keyboard comes up and the panel rides on top of it (no separate sheet).
private struct PhoneComposerDock: ViewModifier {
    @Environment(AppStore.self) private var store
    let tab: Destination
    func body(content: Content) -> some View {
        if tab == .chat || store.isArchive {
            content
        } else {
            content.ceBar(.bottom) { PhoneDockedComposer(tab: tab) }
        }
    }
}

private struct PhoneDockedComposer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let tab: Destination
    /// The folded dock was opened (tap on its pill); folds again when the screen changes or the panel is swiped down.
    @State private var expanded = false

    /// A worker's page on 팀 addresses that worker (the lead's page, the lead); elsewhere the shared chat target.
    private var pinned: String?? {
        let pushed: String? = if case .member(let id) = router.phonePaths[tab]?.last { id } else { router.memberID }
        guard tab == .team, let id = pushed, let member = store.members.first(where: { $0.id == id }) else { return nil }
        return .some(member.kind == "worker" ? member.id : nil)
    }

    /// Screens for reading and deciding start with the composer folded to one small pill: 결재함 (every card has its
    /// own answer field, so a second open box invites an answer in the wrong place) and a file opened on 자료.
    private var folds: Bool {
        if tab == .inbox { return true }
        // A file read on 자료 (its own detail) or pushed over another tab.
        if tab == .files && router.fileID != nil { return true }
        if case .file = router.phonePaths[tab]?.last { return true }
        return false
    }

    var body: some View {
        let pinned = pinned
        // 0.3.0 비서 모드: 대화 탭에 팀 소식 칸이 골라져 있어도 다른 탭의 입력칸은 비서에게 보낸다(store.dockTarget, 모드가 꺼졌으면 그대로).
        let target = Binding<String?>(get: { pinned ?? store.dockTarget(router.chatTarget) }, set: { router.chatTarget = $0 })
        Group {
            if router.inlineFieldFocused && router.destination == tab {
                // A card's own field has the keyboard: one field rides it, not two.
                Color.clear.frame(height: 0)
            } else if folds && !expanded {
                pill(target: target.wrappedValue)
            } else {
                ComposerBar(target: target, showsTargetPicker: false, targetPickerOnFocus: pinned == nil, namesLead: true,
                            respondsToFocusRequests: router.destination == tab, autoFocus: folds,
                            onSent: folds ? { expanded = false } : nil,
                            onOpenChat: { router.go(.chat) },
                            onSwipeDown: folds ? { expanded = false } : nil)
                    .padding(.horizontal, CESpace.m).padding(.top, 6).padding(.bottom, CESpace.s)
                    .background { ComposerFloor() }
            }
        }
        .animation(.easeOut(duration: 0.18), value: expanded)
        .animation(.easeOut(duration: 0.18), value: router.inlineFieldFocused)
        .onChange(of: folds) { _, _ in expanded = false }
        // "지시" from elsewhere (member page, report card) opens the folded dock and types in it.
        .onChange(of: router.focusComposer) { _, _ in if folds && router.destination == tab { expanded = true } }
    }

    /// Folded dock: a 40pt glass pill at the trailing edge, "총괄에게 말하기" (or the recipient's name), with a dot when a
    /// draft is waiting in it. Tapping opens the full composer in place with the keyboard up.
    private func pill(target: String?) -> some View {
        ComposerPill(name: target.flatMap { id in store.members.first { $0.id == id }?.name } ?? store.leadRankName,
                     draftKey: DraftStore.key(project: store.selectedProjectID, target: target)) { expanded = true }
            .padding(.horizontal, CESpace.m).padding(.top, 2).padding(.bottom, CESpace.s)
    }
}

/// 0.4.0: 비서 모드(iPhone)의 다른 화면에도 있는 입력칸. 대화를 열지 않고 지금 보는 화면에서 비서에게 쓴다. 팀장 화면에서는 그 팀장에게 쓴다.
/// 결재함에서는 작은 단추로 접혀 있다(카드마다 답하는 칸이 따로 있다). 화면마다 하나씩 둔다: 대화에서 연 자료에도 있고, 옆으로 미끄러질 때 그 화면과 함께 움직인다.
struct SecretaryComposerDock: ViewModifier {
    @Environment(AppStore.self) private var store
    let tab: Destination
    /// 이 화면이 탭의 첫 화면이면 nil.
    let route: PhoneRoute?
    func body(content: Content) -> some View {
        if store.isArchive { content } else { content.ceBar(.bottom) { SecretaryDockedComposer(tab: tab, route: route) } }
    }

    /// 이 화면의 입력칸이 보내는 사람. 대화에서 고른 사람이 따라오지 않는다: 팀장 화면이면 그 팀장, 나머지는 모두 비서(nil).
    /// 팀 칸을 없앤 화면에서는 PM 화면의 입력칸도 PM 에게 간다('PM에게 직접 말하기').
    /// 쓰는 사이 그 팀장이 명부에서 빠져도 그대로 둔다: 입력칸이 '명부에서 빠진 대상'이라고 알리고 쓰던 글을 지킨다.
    @MainActor static func target(route: PhoneRoute?, store: AppStore) -> String? {
        guard case .member(let id) = route else { return nil }
        guard let member = store.members.first(where: { $0.id == id }) else { return id }
        if store.roomsHidden { return store.takesDirectWords(id) ? id : nil }
        if member.kind != "worker" { return nil }
        return id
    }

    /// 명부에서 빠진 팀장에게 쓰던 글을 비서에게 보내기로 바꾼다: 글과 첨부를 비서 초안으로 옮기고 비서 대화를 연다(보내지는 않는다).
    @MainActor static func handToSecretary(from id: String, router: Router, store: AppStore) {
        store.drafts.moveDraft(from: DraftStore.key(project: store.selectedProjectID, target: id), to: DraftStore.key(project: store.selectedProjectID, target: nil))
        router.openChat(nil)
    }

    /// 펼친 입력칸을 접을 때: 다른 화면으로 갔거나, 접히는 화면(결재함)에서 카드 안의 칸에 쓰기 시작했다.
    /// 펼친 채 두면 카드의 메모를 마친 뒤 입력칸이 새로 그려지며 자판과 커서를 가져간다.
    static func foldsAway(shown: Bool, folds: Bool, inlineFieldFocused: Bool) -> Bool { !shown || folds && inlineFieldFocused }

    /// 지금 보이는 화면에 입력칸이 있고 그 칸이 이 사람에게 보내는가.
    @MainActor static func writes(to wanted: String?, router: Router, store: AppStore) -> Bool {
        let route = router.phonePaths[router.destination]?.last
        if router.destination == .chat && route == nil { return false }
        return (store.isSecretaryThread(wanted) ? nil : wanted) == target(route: route, store: store)
    }
}

private struct SecretaryDockedComposer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let tab: Destination
    let route: PhoneRoute?
    @State private var expanded = false

    private var shown: Bool { router.destination == tab && router.phonePaths[tab]?.last == route }
    private var folds: Bool { tab == .inbox && route == nil }
    private var fileID: String? { if case .file(let id) = route { id } else { nil } }

    var body: some View {
        let target = SecretaryComposerDock.target(route: route, store: store)
        // 받는 이는 화면이 정한다. 바꿀 수 있는 것은 명부에서 빠진 팀장 대신 비서에게 보내기로 하는 단추뿐이다.
        let recipient = Binding<String?>(get: { target }, set: { next in
            if next == nil, let target { SecretaryComposerDock.handToSecretary(from: target, router: router, store: store) }
        })
        Group {
            if router.inlineFieldFocused && shown {
                // 카드 안의 답 칸에 쓰는 동안에는 자판 위에 칸이 둘 겹치지 않게 비운다.
                Color.clear.frame(height: 0)
            } else if folds && !expanded {
                ComposerPill(name: SecretaryCharacter.name, draftKey: DraftStore.key(project: store.selectedProjectID, target: target)) { expanded = true }
                    .padding(.horizontal, 16).padding(.top, 2).padding(.bottom, CESpace.s)
            } else {
                ComposerBar(target: recipient, showsTargetPicker: false, namesLead: true,
                            respondsToFocusRequests: shown, autoFocus: folds,
                            onSent: folds ? { expanded = false } : nil,
                            onOpenChat: { router.go(.chat) },
                            onSwipeDown: folds ? { expanded = false } : nil,
                            docked: true, viewing: fileID.map(ComposerViewing.file) ?? .nothing)
                    .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, CESpace.s)
                    // 비서에게 쓰는 칸은 유리라 바닥을 깔지 않는다(대화와 같다).
                    .background { if target != nil { ComposerFloor() } }
            }
        }
        .animation(.easeOut(duration: 0.18), value: expanded)
        .animation(.easeOut(duration: 0.18), value: router.inlineFieldFocused)
        .onChange(of: SecretaryComposerDock.foldsAway(shown: shown, folds: folds, inlineFieldFocused: router.inlineFieldFocused)) { _, away in if away { expanded = false } }
        .onChange(of: router.dockFocus) { _, _ in if folds, shown { expanded = true } }
        .layoutProbe("secretary.dock")
    }
}

/// 접힌 입력칸: 오른쪽 아래의 작은 단추. 쓰던 글이 있으면 점이 있다.
private struct ComposerPill: View {
    @Environment(DraftStore.self) private var drafts
    let name: String
    let draftKey: String
    let open: () -> Void
    var body: some View {
        let hasDraft = !drafts.text(for: draftKey).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.files(for: draftKey).isEmpty
        HStack {
            Spacer(minLength: 0)
            Button(action: open) {
                HStack(spacing: 7) {
                    Image(systemName: "square.and.pencil").font(.ceSystem(size: 14, weight: .semibold))
                    Text(hasDraft ? String(localized: "\(name)에게 쓰던 글") : String(localized: "\(name)에게 말하기")).font(CEFont.secondary.weight(.semibold)).lineLimit(1)
                    if hasDraft { Circle().fill(CE.accent).frame(width: 6, height: 6) }
                }
                .foregroundStyle(CE.ink)
                .padding(.horizontal, 16).frame(minHeight: 40)
                .glassPanel(CECapsule())
                .frame(minHeight: 44)
                .contentShape(CECapsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(hasDraft ? String(localized: "\(name)에게 쓰던 글 이어 쓰기") : String(localized: "\(name)에게 지시나 질문 쓰기"))
        }
    }
}

/// The dark floor under the phone composer: content fades out above the panel and the floor runs on under the tab bar
/// to the bottom edge, so the composer and the tab bar sit on one surface (no band that stops at the panel's edge).
struct ComposerFloor: View {
    var body: some View {
        // 깔끔: iOS 26 의 시스템 가장자리 흐림이 같은 일을 한다.
        if #available(iOS 26.0, *), CE.borderless { Color.clear } else { floor }
    }
    private var floor: some View {
        LinearGradient(stops: [
            .init(color: CE.bg.opacity(0), location: 0),
            .init(color: CE.bg.opacity(CE.isStandard ? 0.82 : 0.9), location: 0.42),
            .init(color: CE.bg.opacity(CE.isStandard ? 0.9 : 0.97), location: 1),
        ], startPoint: .top, endPoint: .bottom)
        .padding(.top, -18)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
#endif

extension AppStore {
    /// Writes need a live connection and a healthy project runner connection. In-flight requests are not a global
    /// lock: each control checks its own `pendingActions` key (mutate() already de-duplicates per key), so a
    /// 150 s member respawn never blocks instructions to everyone else.
    var uiCanWrite: Bool { canWrite && projectConnectionOK == true }

    var localizedSyncDescription: String {
        if isDemo { return String(localized: "샘플 작업 공간") }
        switch realtimeStatus {
        case .paused: return String(localized: "앱이 비활성 상태여서 동기화를 쉬고 있습니다")
        case .connecting: return String(localized: "실시간 연결 중…")
        case .syncing: return String(localized: "최신 상태를 불러오는 중…")
        case .live: return String(localized: "실시간으로 연결됨")
        case .legacy: return String(localized: "연결됨 · 이전 방식으로 변경 확인")
        case .fallback: return String(localized: "실시간 연결이 끊겨 주기적으로 확인하고 있습니다")
        case .blocked: return String(localized: "서버 주소나 접근 허용 설정을 확인해 주세요")
        }
    }

    /// Rank name of the member who receives messages with no explicit target (총괄, or 본사 AI on HQ).
    /// 0.3.0: 비서 모드에서는 받는 이를 고르지 않은 글을 비서가 받는다.
    var leadRankName: String {
        if projectSecretary != nil { return rankName("secretary") }
        return members.first { $0.kind == "conductor" || $0.kind == "root" }.map { rankName($0.kind) } ?? String(localized: "총괄")
    }

    /// Counts are shared with the destination's list/header, including CLI approval filtering.
    func navBadge(for tab: Destination) -> Int {
        if isArchive { return 0 }
        return switch tab {
        case .inbox: InboxHomePolicy.inboxCount(decisions: decisions, members: members)
        case .home: InboxHomePolicy.needsCount(decisions: decisions, todos: todos, members: members, notices: deliveryNotices)
        // 팀 소식 칸과 대화방에 있던 표시(전달하지 못한 말)를 팀 탭이 잇는다.
        case .team: roomsHidden ? directWordProblems.count : 0
        default: 0
        }
    }

    /// 0.5.0 iPhone 비서 틀의 배지: 대표가 답하거나 할 것은 모두 결재함에 있고, 상태에는 없다.
    func secretaryBadge(for tab: Destination) -> Int {
        switch tab {
        case .inbox: navBadge(for: .inbox) + statusBadge
        case .home: 0
        default: navBadge(for: tab)
        }
    }

    /// 결재함이 세는 결재와 승인 말고 대표를 기다리는 것의 수.
    var statusBadge: Int { isArchive ? 0 : InboxHomePolicy.besidesInboxCount(todos: todos, members: members, notices: deliveryNotices) }

    func projectNeedsCount(_ project: ProjectSummary) -> Int {
        if project.id == selectedProjectID, stateProjectID == project.id { return navBadge(for: .home) }
        return InboxHomePolicy.projectCount(project)
    }

    func navBadgeDanger(for tab: Destination) -> Bool {
        if tab == .team { return roomsHidden && directWordProblems.values.contains("failed") }
        return tab == .home && members.contains { $0.status == "error" }
    }

    func projectNeedsDanger(_ project: ProjectSummary) -> Bool {
        if project.id == selectedProjectID, stateProjectID == project.id { return navBadgeDanger(for: .home) }
        return project.needsDanger ?? (project.errorCount > 0)
    }

    func navBadgeHelp(for tab: Destination) -> String? {
        let count = navBadge(for: tab)
        guard count > 0 else { return nil }
        switch tab {
        case .inbox: return String(localized: "결재할 항목 \(count)건")
        case .home: return String(localized: "내 차례 \(count)건")
        case .team: return String(localized: "전달되지 않은 말이 있는 사람 \(count)명")
        default: return nil
        }
    }
}

/// Puts a fixed layout (대화, 자료) inside a scroll view that exactly fits, so the toolbar treats it like a scrolled
/// page (홈): no dark toolbar band. Nothing scrolls; the panes keep their own scroll views.
private struct ScrollPocketUnderToolbar: ViewModifier {
    let enabled: Bool
    func body(content: Content) -> some View {
        #if os(macOS)
        if enabled {
            GeometryReader { geo in
                ScrollView(.vertical) {
                    content.frame(width: geo.size.width, height: geo.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollIndicators(.never)
            }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

private extension Array {
    func appending(_ element: Element) -> [Element] { self + [element] }
}

#if os(iOS)
/// What UIKit has on top of the app's windows right now: sheets, covers, dialogs and alerts, from any screen,
/// including one that is still closing.
@MainActor enum PresentedSheets {
    static var isEmpty: Bool {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            .allSatisfy { $0.rootViewController?.presentedViewController == nil }
    }

    /// Returns true once nothing is presented, false when the task is cancelled first.
    static func waitUntilNone() async -> Bool {
        while !isEmpty {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return false }
        }
        return !Task.isCancelled
    }
}
#endif

#if DEBUG && os(macOS)
/// `--peek`: 창이 처음 그려지기 전에 투명하게 둔다. 화면 밖으로 옮긴 뒤 다시 보이게 한다.
private struct PeekVeil: NSViewRepresentable {
    final class Veil: NSView {
        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if let newWindow, !newWindow.isVisible { newWindow.alphaValue = 0 }
        }
    }
    func makeNSView(context: Context) -> Veil { Veil() }
    func updateNSView(_ view: Veil, context: Context) {}
}
#endif
