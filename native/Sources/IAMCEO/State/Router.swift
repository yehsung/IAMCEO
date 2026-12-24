import SwiftUI
import Observation

enum Destination: String, CaseIterable, Identifiable {
    case home, inbox, team, chat, files
    var id: String { rawValue }
    var title: String { switch self { case .home: String(localized: "홈"); case .inbox: String(localized: "결재함"); case .team: String(localized: "팀"); case .chat: String(localized: "대화"); case .files: String(localized: "tab.files", defaultValue: "자료") } }
    var icon: String { switch self { case .home: "square.grid.2x2"; case .inbox: "tray"; case .team: "person.2"; case .chat: "bubble.left.and.bubble.right"; case .files: "folder" } }
}

enum PhoneRoute: Hashable {
    case member(String), file(String)
}

enum ProjectManagementMode: String { case rename, archive, restore, settings }
struct ProjectManagementSelection: Identifiable {
    let projectID: String
    let mode: ProjectManagementMode
    var id: String { "\(projectID):\(mode.rawValue)" }
}
/// 0.2.13: 상시 규칙 창(ProjectRulesView)을 연 프로젝트.
struct ProjectRulesSelection: Identifiable, Equatable {
    let projectID: String
    var id: String { projectID }
}

/// 0.3.5: 요청 항목 시트(iPhone). 시키신 일의 목록과 보내신 글과의 비교.
struct RequestItemsSelection: Identifiable, Equatable {
    let projectID: String
    let requestID: String
    var id: String { "\(projectID):\(requestID)" }
}

/// 0.3.1(A4): 결재 답 시트. answer = 대화 안 결재 카드의 '메모로 답하기', reanswer = 비서가 답한 결재의 '다르게 답하기'(R4).
enum DecisionSheetMode: String, Sendable { case answer, reanswer }
struct DecisionSheetSelection: Identifiable, Equatable {
    /// 연 때의 카드(지금 값은 store 에서 다시 찾는다. 결재됨의 더 불러온 카드처럼 store 에 없을 수도 있다).
    let decision: Decision
    let mode: DecisionSheetMode
    /// 대화 안 승인 카드에서 전체 글을 보러 왔다. 글을 다 펼쳐서, 대화에서 고른 것이 있으면 고른 채로 연다.
    var showsAll = false
    var choice: String? = nil
    var id: String { "\(decision.id):\(mode.rawValue)" }
}

/// 0.4.0: 머리의 아잉이를 누르면 그 자리에서 퍼져 화면 전체를 덮는 화면(iPhone 비서 틀). 시트가 아니라 위에 얹은 화면이다(AingStageHost).
struct AingStage: Equatable {
    enum Tab: Hashable { case now, schedules }
    /// 원이 퍼지며 열림 / 짧게 흐려지며 나타남(머리가 없을 때).
    enum Entry { case grow, fade }
    /// 닫는 모습. auto 는 위에 시트가 있으면 흐려지고 없으면 머리로 오므라든다. now 는 움직임이 없다.
    enum Exit { case auto, now }
    /// 전환을 그리는 쪽이 따라가는 상태.
    enum Phase { case closed, open, shrinking, fading }
    var tab: Tab = .now
    /// '지금 일'에서 펼칠 요청.
    var requestID: String? = nil
    /// '예약'에서 보일 예약.
    var scheduleID: String? = nil
    var entry: Entry = .grow
}

/// 0.4.0: 팀 소식·팀장 대화를 열기 전에 보던 곳. 돌아가기가 그리로 간다.
private struct ChatOrigin {
    let destination: Destination
    /// 비서 대화 위에 팀장·자료 상세를 열어 둔 채 왔으면 그 길. 다른 탭의 길은 그 탭에 그대로 남아 있다.
    var chatPath: [PhoneRoute] = []
    var stage: AingStage? = nil
}

struct NotificationRoute {
    let target: PushTarget
    var chatTarget: String? = nil
    var chatMessageID: String? = nil
    var notice: String? = nil
    /// 0.2.11: CLI 새 판 알림(cli_update). 첫 화면으로 간 뒤 설정 › 실행 환경을 연다.
    var openRuntime = false
    /// 0.3.4 비서 모드: 결재 알림은 결재함이 아니라 비서 대화에서 연다. 그 결재를 전한 비서 글이 있으면 그 글(chatMessageID)로,
    /// 아직 없으면(결재가 먼저 알려지고 비서 글은 조금 뒤에 온다) 대화 위에 답 시트(decision)를 띄운다.
    var decisionInChat = false
    var decision: Decision? = nil
    /// 0.4.0 비서 틀의 본사: 팀 탭이 없으므로 본사 AI 의 승인·오류 알림은 대화 위에 그 상세를 연다.
    var memberInChat = false
    /// 0.3.4: 위젯을 눌렀을 때. 항목이 아니라 화면만 연다(target 은 쓰지 않는다).
    var screen: Destination? = nil
    /// 그 알림의 CLI. 있으면 그 CLI 의 확인 창까지 띄운다(올릴 수 있을 때).
    var updateCLI: String? = nil
}

/// Cross-screen navigation shared by every view: which screen is shown and which item is open in it.
/// Mac shows the member detail as a sheet over any screen; iPhone pushes it on the current tab.
@MainActor @Observable
final class Router {
    var destination: Destination {
        didSet {
            visitedDestinations.insert(destination)
            if destination != oldValue { cancelPendingNavigation() }
            if oldValue == .chat, destination != .chat { dropThreadAfterSlide() }
            if destination != .home { hostDetailRequested = false }
            if !restoringDestination { destinationChanged?(destination) }
        }
    }
    private(set) var visitedDestinations: Set<Destination>
    var phonePaths: [Destination: [PhoneRoute]] = [:]
    /// 0.3.4: 대화 탭을 다시 눌렀다(맨 아래로 가 달라는 표시). 늘기만 한다.
    var latestChatRequest = 0
    /// 0.3.4: 홈의 '메인 컴퓨터' 자세히 보기를 열어 달라는 표시(한도 위젯을 눌렀다). 홈이 값을 받으면 열고 지운다. 다른 화면으로 가면 없던 일이다.
    var hostDetailRequested = false
    var usesPhoneNavigation = !isMac
    /// 보관함 시트(메뉴 막대·왼쪽 목록·iPhone 메뉴가 함께 쓴다).
    var showArchive = false
    @ObservationIgnored var destinationChanged: ((Destination) -> Void)?
    @ObservationIgnored private var restoringDestination = false
    /// A settings-window link requests activation even when its destination was already selected.
    private(set) var mainWindowRequest = 0
    private(set) var isOpeningNotification = false
    @ObservationIgnored private var notificationOpeningID: UUID?
    var inboxReview = InboxReviewState()
    var decisionID: String?
    var memberID: String?
    var fileID: String?
    /// Composer / chat recipient. nil = 총괄 (project conversation).
    /// 0.3.0 비서 모드: nil = 비서(대표 대화), PM 의 id = 팀 소식 칸.
    var chatTarget: String? {
        didSet {
            if chatTarget.map({ Data($0.utf8) }) != oldValue.map({ Data($0.utf8) }) { chatMessageID = nil; teamComposerOpen = false }
            if chatTarget == nil { chatOrigin = nil }
        }
    }
    /// 0.4.0 비서 틀: 팀 소식·팀장 대화를 openChat 으로 열었으면 그 전에 보던 곳. 비서 대화를 보고 있으면 nil 이다.
    @ObservationIgnored private var chatOrigin: ChatOrigin?
    @ObservationIgnored private var threadDrop: Task<Void, Never>?
    /// 0.3.0 비서 모드: 팀 소식 칸의 접힌 입력칸('PM에게 직접 말하기', 비상구)을 폈다. 받는 이가 바뀌면(다른 칸으로 가면) 다시 접는다.
    var teamComposerOpen = false
    /// 팀장 대화방을 없앤 화면(AppStore.roomsHidden)에서 Mac 입력칸이 비서 대신 직접 보낼 사람(팀장·PM). nil 이면 비서.
    /// 대화 탭이 보여 주는 칸(chatTarget)과 따로다: 누구에게 쓰든 대화에는 늘 비서 대화가 보인다. 보내면 비서로 돌아온다.
    var directTarget: String?
    /// 이 창의 저장소(AppStore.registerRouter). 없앤 칸으로 가던 길을 새 자리로 잇는 데만 쓴다.
    @ObservationIgnored weak var store: AppStore?
    var chatMessageID: String?
    var navigationNotice: String?
    var projectManagement: ProjectManagementSelection?
    var projectRules: ProjectRulesSelection?
    /// 0.3.4: 아잉이 고르기 시트.
    var secretaryCharacter: SecretaryCharacterSelection?
    /// 0.4.0: 비서가 대표에 대해 기억하는 것(비서 글의 표시가 연다).
    var ownerMemory = false
    /// 0.4.0: 비서 답의 '원래 기록' 한 장. 뒤 화면은 그대로 둔다.
    var recordSource: RecordSourceSelection?
    /// 0.3.1(A8): Mac 대화 오른쪽의 요청판 칸이 펼쳐져 있다. 처음에는 접혀 있다(대화 폭이 웹 기준 밑으로 줄지 않게, critic A13).
    /// 칸이 들어갈 폭이 아니면 펼쳐 있어도 그리지 않는다(넓히면 다시 보인다). iPhone 은 쓰지 않는다.
    var requestBoardOpen = false
    /// 0.3.1(A8): 요청판 시트(iPhone, 좁은 Mac 창). 머리 상태 줄·요청 카드·프로젝트 메뉴가 연다.
    var requestBoardSheet = false
    /// 0.3.1(A3·A8): 요청판에서 펼칠 요청 id(대화 안 요청 카드를 누르면). 요청판이 그 줄을 펼친 뒤 지운다.
    var requestBoardFocusID: String?
    /// 0.3.5: 요청 항목 시트(iPhone). 요청 카드의 '4가지 중 3 끝'과 결재 카드의 '보기'가 연다.
    var requestItems: RequestItemsSelection?
    /// 0.3.1(A8): Mac 에서 지금 대화 옆에 요청판 칸이 들어갈 폭인가(AppShell 이 폭이 바뀔 때 적는다).
    @ObservationIgnored var requestColumnFits = false
    /// 0.3.1(A4): 결재 답 시트(대화 안 결재 카드의 메모로 답하기·다르게 답하기, 결재함의 다르게 답하기).
    var decisionSheet: DecisionSheetSelection?
    /// 0.3.4: 기다리는 결재를 모아 답하는 시트(iPhone 비서 대화 오른쪽 위 '결재 N').
    var pendingDecisions = false
    /// 0.3.4: 비서 모드 화면의 왼쪽 위 메뉴(프로젝트 목록·새 프로젝트·보관함·설정).
    var secretaryMenu = false
    /// 0.4.0: 아잉이 화면. nil 이면 닫혀 있다. 여는 길은 openAingStage, 닫는 길은 closeAingStage 하나다(밖에서 nil 을 직접 쓰지 않는다).
    var aingStage: AingStage?
    /// 닫히는 중이면 그 모습. 다 닫히면 aingStage 와 함께 nil 이 된다.
    private var aingStageExit: AingStage.Phase?
    var aingStagePhase: AingStage.Phase { aingStage == nil ? .closed : aingStageExit ?? .open }
    /// 전환을 그리는 뷰(AingStageHost)가 붙어 있다. 없으면 움직임을 기다리지 않고 바로 닫는다.
    @ObservationIgnored var aingStageAttached = false
    /// 다 닫힌 뒤 할 일(옮겨 가기). 하나만 간직하고, 그 사이 다른 곳으로 옮겼으면(navigationRevision 이 다르면) 하지 않는다.
    @ObservationIgnored private var afterAingStage: (revision: Int, step: () -> Void)?
    @ObservationIgnored private var aingStageWatch: Task<Void, Never>?
    /// 옮겨 가지 않고 그냥 닫혀 앞 화면으로 돌아온 횟수. 읽어 주기의 초점을 머리로 돌려놓는 때다(옮겨 갔으면 새 화면에 둔다).
    private(set) var aingStageReturns = 0
    /// 머리와 아잉이 화면이 함께 보이는 상태 글(SecretaryStatusKeeper 가 적는다).
    var secretaryStatusHold: SecretaryStatusHold?
    private(set) var navigationRevision = 0
    private(set) var projectResetRevision = 0
    @ObservationIgnored private var pendingRoute: NotificationRoute?
    /// 화면이 스스로 띄운 시트가 닫히기를 기다리는 원래 기록 한 장(presentRecord). 다른 곳으로 옮기거나 프로젝트가 바뀌면 없던 일이다.
    @ObservationIgnored private var recordWait: Task<Void, Never>?
    /// 지금 앱 위에 시트나 알림창이 떠 있는가. iPhone 에서만 묻는다(시험은 바꿔 넣는다).
    @ObservationIgnored var coveredBySheet: @MainActor () -> Bool = {
        #if os(iOS)
        !PresentedSheets.isEmpty
        #else
        false
        #endif
    }
    /// 알림이나 위젯이 화면을 옮기려 한다. 화면이 스스로 띄운 시트(파일 미리보기, 바뀐 파일 등)는 이 값이 바뀌면 스스로 닫힌다. 늘기만 한다.
    private(set) var coverDismissal = 0
    /// 적던 것이 있는 시트들. 말없이 닫지 않고 먼저 묻는다.
    @ObservationIgnored private var heldSheets: Set<UUID> = []
    /// 적던 시트 위에서 알림을 열지 묻는다. 물을 수 없으면 nil(시험은 바꿔 넣는다).
    @ObservationIgnored var askToLeaveSheet: @MainActor () async -> Bool? = {
        #if os(iOS)
        return await SystemPushAuthorizationProvider.shared.confirmLeavingSheet()
        #else
        return nil
        #endif
    }
    /// Member whose terminal sheet is open.
    var terminalMemberID: String?
    var showSettings = false
    var showNewProject = false
    /// The first-run choice of how sessions run commands (right after connecting to a server nobody has chosen on).
    var showPermissionChoice = false
    var showNewMember = false
    /// Mac: the QR sheet for connecting an iPhone.
    var showPairing = false
    /// Bumped to move keyboard focus into the docked composer (Mac).
    var focusComposer = 0
    /// 0.4.0: iPhone 비서 모드의 다른 화면에 있는 입력칸(SecretaryComposerDock)에 커서를 두라는 요청. 대화의 받는 이(chatTarget)를 건드리지 않는다.
    var dockFocus = 0
    /// iPhone: a field inside the content (a decision card's answer or memo) has the keyboard. The docked composer
    /// steps aside meanwhile, so one field rides the keyboard and an answer cannot land in the wrong box.
    var inlineFieldFocused = false

    init(destination: Destination = .home, usesPhoneNavigation: Bool = !isMac) {
        self.destination = destination; visitedDestinations = [destination]
        self.usesPhoneNavigation = usesPhoneNavigation
    }
    func restoreDestination(_ destination: Destination) {
        restoringDestination = true; self.destination = destination; restoringDestination = false
    }
    func showInMainWindow(_ destination: Destination) {
        go(destination); showSettings = false; mainWindowRequest &+= 1
    }
    func path(for tab: Destination) -> Binding<[PhoneRoute]> {
        Binding(get: { self.phonePaths[tab] ?? [] }, set: { self.phonePaths[tab] = $0 })
    }

    /// 0.3.4: iPhone 비서 모드의 탭. 비서 대화가 첫 탭(메인)이고, 홈 자리는 맨 오른쪽의 '현황'(컴퓨터·AI 한도·이 프로젝트)이다.
    static let secretaryTabs: [Destination] = [.chat, .inbox, .team, .files, .home]
    /// 0.4.0: 본사에는 팀이 없다.
    static func secretaryTabs(hq: Bool) -> [Destination] { hq ? secretaryTabs.filter { $0 != .team } : secretaryTabs }
    var secretaryTab: Binding<Destination> {
        Binding(get: { self.destination }, set: { tab in
            // 이미 보고 있는 대화 탭을 다시 누르면 비서 대화의 맨 아래(최신)로 간다.
            if tab == .chat, self.destination == .chat {
                self.phonePaths[.chat] = []; self.chatTarget = nil
                self.latestChatRequest &+= 1
            } else if tab == .chat, self.chatTarget != nil {
                // 비서 탭은 늘 비서 대화다. 보다 만 팀 소식·팀장 대화를 다시 펴지 않는다.
                self.phonePaths[.chat] = []; self.chatTarget = nil
            }
            self.destination = tab
        })
    }
    /// 지금 탭에서 팀장·자료 하나를 열어 둔 때. 길(phonePaths)로 연 것과 팀·자료 목록에서 바로 연 것(memberID·fileID) 둘 다 본다.
    var secretaryDetailOpen: Bool {
        if phonePaths[destination]?.isEmpty == false { return true }
        return destination == .team && memberID != nil || destination == .files && fileID != nil
    }

    /// 다른 화면으로 옮기는 길은 모두 여기를 지난다. 아잉이 화면이 열려 있으면 먼저 닫고(그 위의 시트까지) 옮긴다: 뒤에서만 바뀌고 그 화면이
    /// 남으면 눌러도 안 가는 것처럼 보인다. 닫혀 있으면 부른 자리에서 바로 한다. 옮긴 뒤 이어서 할 일(입력칸에 커서)이 있으면 함께 넘긴다.
    func move(_ step: @escaping () -> Void) {
        cancelPendingNavigation()
        closeAingStage(then: step)
    }
    func go(_ destination: Destination) { move { self.destination = destination } }
    func openDecision(_ id: String) {
        move { self.pendingDecisions = false; self.phonePaths[.inbox] = []; self.decisionID = id; self.destination = .inbox }
    }
    /// Mac: the shell's member sheet opens over the current screen. iPhone: 팀 pushes the detail.
    /// 지금 탭의 목록에서 하나를 연다. iPhone 은 모두 같은 길(phonePaths)로 쌓아, 어디서 열었든 그 화면의 입력칸이 무엇을 보고 있는지 안다.
    func showMember(_ id: String) { if usesPhoneNavigation { push(.member(id)) } else { memberID = id } }
    func showFile(_ id: String) { if usesPhoneNavigation { push(.file(id)) } else { fileID = id } }
    /// 명부에서 뺀 팀원의 상세를 닫는다. 목록에서 연 것(memberID)과 탭마다 쌓인 길(phonePaths) 어느 쪽으로 열었든 닫힌다.
    func closeMember(_ id: String) {
        if memberID == id { memberID = nil }
        for (tab, path) in phonePaths where path.contains(.member(id)) { phonePaths[tab] = path.filter { $0 != .member(id) } }
    }
    private func push(_ route: PhoneRoute) {
        guard phonePaths[destination]?.last != route else { return }
        phonePaths[destination, default: []].append(route)
    }
    func openMember(_ id: String) {
        move {
            if self.usesPhoneNavigation { self.push(.member(id)) }
            else { self.memberID = id; if !isMac { self.destination = .team } }
        }
    }
    func openFile(_ id: String) {
        move {
            if self.usesPhoneNavigation { self.push(.file(id)) }
            else { self.fileID = id; self.destination = .files }
        }
    }
    /// 보던 자료의 다른 판. 한 겹 더 쌓지 않고 지금 화면을 바꿔 끼운다: 몇 번을 견주어도 뒤로 가기는 한 번이다.
    func openFileVersion(_ id: String) {
        guard usesPhoneNavigation, let path = phonePaths[destination], case .file? = path.last else { openFile(id); return }
        cancelPendingNavigation()
        phonePaths[destination] = path.dropLast() + [.file(id)]
    }
    /// `messageID`: 그 글로 간다.
    func openChat(_ target: String?, messageID: String? = nil) {
        if let store, store.roomsHidden { openHiddenRoom(target, messageID: messageID, store: store); return }
        openThread(target, messageID: messageID)
    }
    func showSecretaryChat(messageID: String?) { openThread(nil, messageID: messageID) }
    private func openThread(_ target: String?, messageID: String?) {
        threadDrop?.cancel()
        let origin = target == nil ? nil : originOfThread
        move {
            self.phonePaths[.chat] = []; self.chatTarget = target; self.chatMessageID = messageID; self.destination = .chat
            self.chatOrigin = origin
        }
    }
    /// 지금 보는 곳. 팀 소식·팀장 대화 안에서 그 상세나 다른 대화로 옮기면 처음 온 곳을 지킨다(상세와 대화를 오가도 돌아가기가 쌓이지 않는다).
    private var originOfThread: ChatOrigin? {
        guard aingStageAttached else { return nil }
        if let stage = aingStage { return ChatOrigin(destination: destination, chatPath: phonePaths[.chat] ?? [], stage: stage) }
        if destination == .chat, let chatOrigin { return chatOrigin }
        return ChatOrigin(destination: destination, chatPath: destination == .chat ? phonePaths[.chat] ?? [] : [])
    }
    /// 0.4.0: 팀 소식·팀장 대화에서 돌아가기. 들어오기 전에 보던 곳으로 간다(알림으로 바로 왔으면 비서 대화).
    func leaveThread() {
        cancelPendingNavigation()
        guard let origin = chatOrigin, origin.destination != .chat || origin.stage != nil || !origin.chatPath.isEmpty else { chatTarget = nil; return }
        if origin.destination == .chat { chatTarget = nil; phonePaths[.chat] = origin.chatPath }
        else { destination = origin.destination }
        if let stage = origin.stage { openAingStage(stage.tab, requestID: stage.requestID, scheduleID: stage.scheduleID) }
    }
    /// 다른 탭으로 가면 다음에는 비서 대화가 보인다. 미끄러져 나가는 동안에 바꾸면 떠나는 화면이 번쩍이므로 다 나간 뒤에 바꾼다.
    private func dropThreadAfterSlide() {
        threadDrop?.cancel()
        guard aingStageAttached, let leaving = chatTarget else { return }
        threadDrop = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            guard let self, self.destination != .chat, self.chatTarget == leaving else { return }
            self.phonePaths[.chat] = []; self.chatTarget = nil
        }
    }
    func openTerminal(_ memberID: String) { cancelPendingNavigation(); terminalMemberID = memberID }
    func openTerminal(_ member: Member, store: AppStore) {
        Task {
            let current = store.members.first { $0.id == member.id } ?? member
            guard store.canOpenTerminal(current) else { return }
            guard TerminalAvailability.needsWake(current) else { openTerminal(current.id); return }
            cancelPendingNavigation()
            let revision = navigationRevision, projectRevision = projectResetRevision
            if await store.wakeTerminal(current), navigationRevision == revision, projectResetRevision == projectRevision {
                openTerminal(current.id)
            }
        }
    }
    func manageProject(id: String, mode: ProjectManagementMode) {
        projectManagement = ProjectManagementSelection(projectID: id, mode: mode)
    }
    func showProjectRules(id: String) {
        projectRules = ProjectRulesSelection(projectID: id)
    }
    func showOwnerMemory() { ownerMemory = true }
    func showRecordSources(of message: Message, projectID: String) {
        guard let sources = message.sources, !sources.isEmpty else { return }
        recordSource = RecordSourceSelection(messageID: message.id, projectID: projectID, sources: sources)
    }
    /// 원래 기록 한 장을 띄운다. 요청판과 '결재 모아 보기' 위에는 그대로 겹쳐 뜨고(그 시트가 스스로 띄운다), 다른 시트가 떠 있으면
    /// 먼저 내린 뒤에 띄운다: iPhone 은 시트가 내려가는 중에 다른 시트를 띄우면 뜨지 않는다. 화면이 스스로 띄운 시트(보낼 글 목록, 계정·사용량)는
    /// 여기서 내릴 수 없으므로 대표가 닫을 때까지 기다렸다가 띄운다. 연결 확인 창이 기다리고 있으면 그 창이 먼저다.
    func presentRecord(_ selection: RecordSourceSelection) {
        recordWait?.cancel(); recordWait = nil
        if !requestBoardSheet, !pendingDecisions, coveredBySheet() {
            projectRules = nil; projectManagement = nil; secretaryCharacter = nil; ownerMemory = false; requestItems = nil; decisionSheet = nil
            terminalMemberID = nil; showSettings = false; secretaryMenu = false; recordSource = nil
            recordWait = Task { [weak self] in
                while let self, self.coveredBySheet() || self.store?.pairingRequest != nil {
                    do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                }
                guard let self, !Task.isCancelled else { return }
                self.recordWait = nil
                self.recordSource = selection
            }
            return
        }
        recordSource = selection
    }
    /// 0.3.1: 요청판 열기(그 요청을 펼칠 수 있다). Mac 은 칸이 들어갈 폭이면 대화 오른쪽 칸을 펼치고, 아니면(좁은 창) 시트.
    /// 0.4.0: iPhone 비서 틀에서는 아잉이 화면의 '지금 일'이 같은 목록이다.
    func openRequestBoard(focus requestID: String? = nil) {
        if aingStageAttached { openAingStage(.now, requestID: requestID); return }
        requestBoardFocusID = requestID
        if !usesPhoneNavigation && requestColumnFits && destination == .chat { requestBoardOpen = true }
        else { requestBoardSheet = true }
    }
    /// 0.3.5: 요청 하나의 항목 목록 열기. iPhone 은 시트, Mac 은 요청판에서 그 요청 줄을 펼친 자리.
    func openRequestItems(projectID: String, requestID: String) {
        if usesPhoneNavigation { requestItems = RequestItemsSelection(projectID: projectID, requestID: requestID) }
        else { openRequestBoard(focus: requestID) }
    }
    /// 0.3.5: 항목 목록에서 글·자료·결재로 갈 때 그 목록이 든 시트를 닫는다(시트가 가리면 옮겨 간 화면이 보이지 않는다).
    func leaveRequestItems() { requestItems = nil; requestBoardSheet = false; pendingDecisions = false }
    /// 0.3.1: Mac 대화 머리의 '요청판' 단추. 칸이 들어갈 폭이면 칸을 여닫고, 아니면 시트.
    func toggleRequestBoard() {
        if !usesPhoneNavigation && requestColumnFits { requestBoardOpen.toggle(); if !requestBoardOpen { requestBoardFocusID = nil } }
        else { requestBoardSheet = true }
    }

    // MARK: 아잉이 화면(0.4.0)

    /// 예약 열기(그 예약의 줄을 보일 수 있다). iPhone 비서 틀에만 있는 화면이다. Mac 의 예약은 설정에 있다.
    func openSchedules(focus scheduleID: String? = nil) {
        guard aingStageAttached else { return }
        openAingStage(.schedules, scheduleID: scheduleID)
    }

    /// 다른 시트가 떠 있으면 먼저 다 내린다: 시트가 덮은 채로 뒤에서 퍼지면 보이지 않는다.
    func openAingStage(_ tab: AingStage.Tab = .now, requestID: String? = nil, scheduleID: String? = nil) {
        // 팀장·자료 상세를 연 동안에는 머리의 아잉이가 없다.
        let stage = AingStage(tab: tab, requestID: requestID, scheduleID: scheduleID, entry: secretaryDetailOpen ? .fade : .grow)
        secretaryMenu = false
        #if os(iOS)
        guard PresentedSheets.isEmpty else {
            closeSheets()
            let revision = navigationRevision, started = ContinuousClock.now
            Task {
                guard await PresentedSheets.waitUntilNone(), navigationRevision == revision,
                      ContinuousClock.now - started < .seconds(2) else { return }
                present(stage)
            }
            return
        }
        #endif
        present(stage)
    }

    private func present(_ stage: AingStage) {
        aingStageWatch?.cancel(); aingStageWatch = nil
        afterAingStage = nil; aingStageExit = nil
        requestBoardFocusID = stage.requestID
        aingStage = stage
    }

    /// `then` 은 다 닫힌 뒤에 한다. 옮겨 갈 화면의 배치가 닫히는 움직임과 겹치지 않는다. 닫혀 있으면 바로 한다.
    func closeAingStage(_ how: AingStage.Exit = .auto, then: (() -> Void)? = nil) {
        guard aingStage != nil else { then?(); return }
        if how == .now { afterAingStage = nil; endAingStage(returned: false); return }
        if let then { afterAingStage = (navigationRevision, then) }
        // 시트가 내려가는 뒤에서 오므라들면 보이지 않으므로 흐려진다. 터미널은 스스로 닫힌다.
        var covered = terminalMemberID != nil || pendingDecisions || requestItems != nil || decisionSheet != nil || secretaryCharacter != nil || ownerMemory || recordSource != nil || projectRules != nil
        #if os(iOS)
        covered = covered || !PresentedSheets.isEmpty
        #endif
        pendingDecisions = false; requestItems = nil; decisionSheet = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil; projectRules = nil
        guard aingStageAttached else { finishAingStage(); return }
        guard aingStageExit == nil else { return }
        aingStageExit = covered ? .fading : .shrinking
        // 움직임이 끝났다는 말이 오지 않아도 닫히고 옮겨 간다.
        aingStageWatch = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            self?.finishAingStage()
        }
    }

    /// 다 닫혔다(AingStageHost 가 움직임이 끝난 프레임에 부른다).
    func finishAingStage() { endAingStage(returned: true) }

    private func endAingStage(returned: Bool) {
        guard aingStage != nil else { return }
        aingStageWatch?.cancel(); aingStageWatch = nil
        aingStage = nil; aingStageExit = nil; requestBoardFocusID = nil
        let after = afterAingStage
        afterAingStage = nil
        if let after { if after.revision == navigationRevision { after.step() } }
        else if returned { aingStageReturns &+= 1 }
    }

    /// 앱이 앞에서 물러났다(알림 센터·전화·앱 바꾸기). 열던 알림은 버리지만, 아잉이 화면이 닫히는 사이에 물러났으면 누른 이동은 바로 끝낸다:
    /// 버리면 화면만 닫히고 누른 곳으로 가지 않는다. 시트가 닫히기를 기다리는 기록 한 장도 그대로 둔다(알림은 이미 열었다).
    func leaveForeground() {
        if afterAingStage?.revision == navigationRevision { finishAingStage() }
        let waiting = recordWait
        recordWait = nil
        cancelPendingNavigation()
        recordWait = waiting
    }

    func cancelPendingNavigation() {
        navigationRevision &+= 1; pendingRoute = nil
        recordWait?.cancel(); recordWait = nil
        notificationOpeningID = nil; isOpeningNotification = false
    }
    @discardableResult func beginOpeningNotification(_ target: PushTarget, decisionInChat: Bool = false, memberInChat: Bool = false) -> UUID {
        cancelPendingNavigation()
        closeAingStage(.now)
        switch target {
        case .home, .projectHome: destination = .home
        case .inbox: destination = decisionInChat ? .chat : .inbox
        case .team: destination = memberInChat ? .chat : .team
        case .chat: destination = .chat
        case .unknown: break
        }
        phonePaths[destination] = []
        if case .team = target { memberID = nil }
        let id = UUID(); notificationOpeningID = id; isOpeningNotification = true
        return id
    }
    func finishOpeningNotification(_ id: UUID) {
        guard notificationOpeningID == id else { return }
        notificationOpeningID = nil; isOpeningNotification = false
    }

    /// Selection may finish before SwiftUI delivers onChange. That reset owns the final application.
    func applyNotification(_ route: NotificationRoute, afterProjectChange: Bool, resetRevision: Int) {
        if afterProjectChange, projectResetRevision == resetRevision { pendingRoute = route }
        else { apply(route) }
    }

    private func apply(_ route: NotificationRoute) {
        pendingRoute = nil
        closeAingStage(.now)
        decisionID = nil; memberID = nil; fileID = nil; chatTarget = nil; terminalMemberID = nil; chatMessageID = nil
        showNewMember = false; showSettings = false; showPairing = false; projectManagement = nil; projectRules = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil
        requestBoardSheet = false; requestItems = nil; decisionSheet = nil; pendingDecisions = false; secretaryMenu = false
        if let screen = route.screen {
            if screen == .chat { openChat(nil) } else { phonePaths[screen] = []; go(screen) }
            navigationNotice = route.notice
            return
        }
        switch route.target {
        case .home, .projectHome: destination = .home
        case .inbox(_, let id):
            if route.decisionInChat {
                openChat(nil, messageID: route.chatMessageID)
                if route.chatMessageID == nil, let decision = route.decision { decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }
            } else { openDecision(id) }
        case .team(_, let id):
            if route.memberInChat {
                destination = .chat; phonePaths[.chat] = [.member(id)]
                break
            }
            destination = .team
            if usesPhoneNavigation { phonePaths[.team] = [.member(id)] }
            else { openMember(id) }
        case .chat:
            if let store, store.roomsHidden, route.chatTarget != nil {
                // 옛 알림의 팀 글: 비서 대화를 열고 그 위에 그 글 한 장. 지워진 글이면 비서 대화만(까닭은 안내 줄).
                showSecretaryChat(messageID: nil)
                if let id = route.chatMessageID { showRecord(messageID: id) }
            } else { openChat(route.chatTarget, messageID: route.chatMessageID) }
        case .unknown: return
        }
        navigationNotice = route.notice
        if route.openRuntime {
            if let cli = route.updateCLI { SettingsNavigation.shared.requestUpdate(cli: cli) } else { SettingsNavigation.shared.requestRuntime() }
            showSettings = true
        }
    }

    /// Closes every sheet the shell presents, so a confirmation can open: an alert cannot open over a sheet. The
    /// screen underneath, its selections and the composer stay as they are. True when the first-run permission
    /// choice was one of them (it was not answered, so it may be offered again).
    @discardableResult func closeSheets() -> Bool {
        let wasChoosingPermission = showPermissionChoice
        closeAingStage(.now)
        terminalMemberID = nil; projectManagement = nil; projectRules = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil; requestBoardSheet = false; requestItems = nil; decisionSheet = nil
        pendingDecisions = false; secretaryMenu = false
        showSettings = false; showNewProject = false; showNewMember = false; showPermissionChoice = false; showPairing = false
        showArchive = false
        return wasChoosingPermission
    }

    /// 적던 것이 있는 시트가 스스로 알린다(HoldsForNotification). 닫히거나 비우면 푼다.
    func holdSheet(_ id: UUID, _ holding: Bool) {
        if holding { heldSheets.insert(id) } else { heldSheets.remove(id) }
    }
    var holdsSheet: Bool { !heldSheets.isEmpty }

    /// 알림이나 위젯이 내려야 할 시트가 위에 떠 있다(clearCover).
    var isCovered: Bool { usesPhoneNavigation && coveredBySheet() }

    /// 알림이나 위젯이 화면을 옮기기 전에 위에 떠 있는 것을 모두 내린다. 남겨 두면 뒤에서만 바뀌어 눌러도 안 먹은 것처럼 보인다.
    /// 적던 것이 있으면 먼저 묻고, 그대로 두겠다고 하면 false. 시스템 알림창처럼 사람이 답해야 닫히는 것은 조금 기다리다 그대로 옮긴다.
    func clearCover() async -> Bool {
        guard isCovered else { return true }
        if holdsSheet {
            guard let leave = await askToLeaveSheet() else { return true }
            if !leave { return false }
        }
        if closeSheets() { store?.returnPermissionChoiceOffer() }
        // 겹친 시트가 한 번에 다 내려가지 않는 일이 있어, 남은 것에 다시 알린다.
        for _ in 0..<4 {
            coverDismissal &+= 1
            for _ in 0..<5 {
                guard coveredBySheet() else { return true }
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return true }
            }
        }
        return true
    }

    func resetForConnectionChange() {
        cancelPendingNavigation(); resetForProjectChange()
        projectManagement = nil; projectRules = nil; secretaryCharacter = nil; ownerMemory = false; showSettings = false; showPairing = false; showNewProject = false; showPermissionChoice = false; showArchive = false
    }
    /// Selections belong to one project; never carry them into another.
    /// 0.3.4 `chatFirst`: 비서 모드 프로젝트는 늘 비서 대화에서 시작한다(열려던 알림이 있으면 그 알림이 정한다).
    func resetForProjectChange(chatFirst: Bool = false) {
        recordWait?.cancel(); recordWait = nil
        inboxReview = InboxReviewState()
        inlineFieldFocused = false
        closeAingStage(.now)
        decisionID = nil; memberID = nil; fileID = nil; chatTarget = nil; directTarget = nil; terminalMemberID = nil
        phonePaths = [:]
        chatMessageID = nil; showNewMember = false; navigationNotice = nil
        requestBoardFocusID = nil; requestBoardSheet = false; requestItems = nil; decisionSheet = nil; recordSource = nil
        pendingDecisions = false; secretaryMenu = false
        if chatFirst, pendingRoute == nil, !isOpeningNotification { restoreDestination(.chat) }
        projectResetRevision &+= 1
        if let route = pendingRoute { apply(route) }
    }
}

private struct WideLayoutKey: EnvironmentKey { static let defaultValue = isMac }
extension EnvironmentValues {
    /// True on Mac: use master–detail instead of push navigation. iPad is not supported (the iOS app is iPhone-only
    /// and portrait, so it never has a regular width); the regular-width iOS branch is kept but not reached.
    var ceWide: Bool {
        get { self[WideLayoutKey.self] }
        set { self[WideLayoutKey.self] = newValue }
    }
}

/// Review snapshots and pending answers survive file navigation, but never cross project/connection resets.
@MainActor @Observable
final class InboxReviewState {
    var segment: InboxSegment = .open
    // Review state for this visit. Memos live in DraftStore and survive the visit.
    var reviews: [String: DecisionReview] = [:]
    /// Explicit memo-only review on option cards. Free answers use one final confirmation directly.
    var memoOnly: Set<String> = []
    var engaged: Set<String> = []
    var inFlight: Set<String> = []
    var answeredHere: Set<String> = []
    var cardErrors: [String: String] = [:]
    var contextID = UUID()
    var visitID = UUID()
    var memoRevisions: [String: Int] = [:]
    var expandedDetail: Set<String> = []
    var batchArmed: [String: [String]] = [:]
    var batchBusy: Set<String> = []
    var batchErrors: [String: String] = [:]
    var expandedDone: Set<String> = []
    var scrollID: String?
    var scrollLocations: [String: InboxScrollLocation] = [:]

    @discardableResult func beginSubmission(_ id: String) -> Bool {
        guard !inFlight.contains(id) else { return false }
        inFlight.insert(id)
        return true
    }
}
