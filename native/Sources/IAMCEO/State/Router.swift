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
    /// 0.2.11: CLI 새 판 알림(cli_update). 첫 화면으로 간 뒤 설정 › AI 모델의 AI 계정을 연다.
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
            // 세 칸을 들고 날 때의 대입은 아래 일을 하나도 하지 않는다(열던 알림이 취소되거나 옛 탭 기억이 덮인다).
            if destination != oldValue { memberArrival = nil }
            guard !crossingDesk else { return }
            visitedDestinations.insert(destination)
            if destination != oldValue { cancelPendingNavigation() }
            if oldValue == .chat, destination != .chat { dropThreadAfterSlide() }
            if destination != .home { hostDetailRequested = false }
            if destination != .inbox { todosRequested = false }
            if !restoringDestination { heldDestination = nil; destinationChanged?(destination) }
        }
    }
    private(set) var visitedDestinations: Set<Destination>
    var phonePaths: [Destination: [PhoneRoute]] = [:]
    /// 0.3.4: 대화 탭을 다시 눌렀다(맨 아래로 가 달라는 표시). 늘기만 한다.
    var latestChatRequest = 0
    /// 0.3.4: 홈의 '메인 컴퓨터' 자세히 보기를 열어 달라는 표시(한도 위젯을 눌렀다). 홈이 값을 받으면 열고 지운다. 다른 화면으로 가면 없던 일이다.
    var hostDetailRequested = false
    /// 0.5.0: 결재함의 '할 일'까지 내려가 달라는 표시(할 일 알림을 눌렀다). 결재함이 그 자리를 보인 뒤 지운다. 다른 화면으로 가면 없던 일이다.
    var todosRequested = false
    var usesPhoneNavigation = !isMac
    @ObservationIgnored var destinationChanged: ((Destination) -> Void)?
    @ObservationIgnored private var restoringDestination = false

    // 세 칸 화면(Mac 비서 틀). destination 은 늘 .chat 이고 오른쪽 칸은 아래 값이다.
    private(set) var panel: SidePanel = .now
    private(set) var panelOpen = true
    /// 밀림 없이 놓은 횟수(켤 때, 프로젝트를 바꿀 때). 화면은 이 수가 바뀌면 칸을 제자리에 바로 그린다.
    private(set) var panelJumps = 0
    /// 그 칸에 연 한 겹(상세)이 어느 칸에서 왔는가. 뒤로가 그리로 간다. 없으면 그 칸의 목록.
    private(set) var panelOrigins: [SidePanel: SidePanel] = [:]
    var nowRoute: NowRoute?
    /// 덮은 칸을 닫아 달라는 표시(대화로 가기). 늘기만 한다.
    private(set) var deskChatRequest = 0
    @ObservationIgnored var panelChanged: ((SidePanel, Bool) -> Void)?
    /// 칸을 그리는 뷰가 붙어 있다. 없으면 나가는 움직임을 기다리지 않는다.
    @ObservationIgnored var panelsAttached = false
    /// 뒤로 나가는 중인 칸. 다 나간 뒤에 그 상세를 비운다.
    @ObservationIgnored private var leavingPanel: SidePanel?
    @ObservationIgnored private var onDesk = false
    @ObservationIgnored private var crossingDesk = false
    /// 세 칸에 들어오기 전 옛 화면에서 보던 탭.
    @ObservationIgnored private var heldDestination: Destination?
    /// 알림이 옛 화면으로 옮기며 팀원 상세까지 연 탭. 그 옮김은 사람이 탭을 고른 것이 아니라 상세를 닫지 않는다.
    @ObservationIgnored private var memberArrival: Destination?
    /// 보관함 시트(메뉴 막대·왼쪽 목록·iPhone 메뉴가 함께 쓴다).
    var showArchive = false
    #if DEBUG
    /// 견본 인자가 고른 것. 첫 프로젝트가 열리며 비워진 뒤 한 번 다시 놓는다.
    @ObservationIgnored var sampleOpening: (() -> Void)?
    #endif

    /// A settings-window link requests activation even when its destination was already selected.
    private(set) var mainWindowRequest = 0
    /// Mac: 주 창을 앞으로 부른다(닫혔으면 연다). 앱이 넣는다.
    @ObservationIgnored var bringMainWindow: (() -> Void)?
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
    @ObservationIgnored weak var store: AppStore? { didSet { if store !== oldValue { storeLinks &+= 1 } } }
    /// 저장소가 이어지면 panels 를 읽은 화면이 다시 그려진다.
    private var storeLinks = 0
    var chatMessageID: String?
    var navigationNotice: String?
    var projectManagement: ProjectManagementSelection?
    var projectRules: ProjectRulesSelection?
    /// 0.3.4: 아잉이 고르기. Mac 은 시트, iPhone 은 옆으로 넘어가는 화면이다(SecretaryCharacterPush).
    var secretaryCharacter: SecretaryCharacterSelection?
    /// 0.4.0: 비서가 대표에 대해 기억하는 것(비서 글의 표시가 연다).
    var ownerMemory = false
    /// 0.4.0: 비서 답의 '원래 기록' 한 장. 뒤 화면은 그대로 둔다.
    var recordSource: RecordSourceSelection?
    /// 0.3.1(A8): 요청판 시트(iPhone, 옛 화면의 Mac). 머리 상태 줄·요청 카드·프로젝트 메뉴가 연다.
    var requestBoardSheet = false
    /// 0.3.1(A3·A8): 요청판에서 펼칠 요청 id(대화 안 요청 카드를 누르면). 요청판이 그 줄을 펼친 뒤 지운다.
    var requestBoardFocusID: String?
    /// 0.3.5: 요청 항목 시트(iPhone). 요청 카드의 '4가지 중 3 끝'과 결재 카드의 '보기'가 연다.
    var requestItems: RequestItemsSelection?
    /// 0.5.0: 요청 하나의 과정 시트(iPhone, 세 칸이 아닌 Mac 화면).
    var requestSteps: RequestItemsSelection?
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
        if panels { enterDesk(); heldDestination = destination; return }
        restoringDestination = true; self.destination = destination; restoringDestination = false
    }
    /// 옛 첫 화면(홈)을 그냥 보고 있었으면 비서 대화로 옮긴다. 다른 화면을 골랐거나 무엇을 열어 두었거나 알림을 여는 중이면 그대로 둔다.
    func meetSecretary() {
        guard usesPhoneNavigation, destination == .home, phonePaths[.home]?.isEmpty != false, pendingRoute == nil, !isOpeningNotification else { return }
        restoreDestination(.chat)
    }
    func showInMainWindow(_ destination: Destination) {
        go(destination); showSettings = false; mainWindowRequest &+= 1; bringMainWindow?()
    }
    /// 목적지 없이 창만 앞으로. 세 칸에서 덮은 칸을 닫지 않는다.
    func showMainWindow() {
        guard panels else { showInMainWindow(destination); return }
        cancelPendingNavigation(); showSettings = false; mainWindowRequest &+= 1; bringMainWindow?()
    }

    // MARK: 세 칸(0.4.0)

    /// 지금 세 칸 화면인가.
    var panels: Bool {
        _ = storeLinks
        return !usesPhoneNavigation && store?.panelDesk == true
    }

    /// 화면을 옮기는 길은 모두 이것을 지난다. 세 칸이 아니면 탭을, 세 칸이면 칸을 바꾼다.
    func land(_ place: Destination) {
        guard panels else { destination = place; return }
        enterDesk()
        guard let next = SidePanel(place) else { deskChatRequest &+= 1; return }
        reveal(next)
    }

    /// 사람이 칸을 골랐다. 열고 고른다.
    func showPanel(_ next: SidePanel) {
        cancelOpening()
        markPress()
        if leavingPanel == next { finishLeavingDetail() }
        reveal(next)
    }
    /// 구분 단추. 이미 그 칸이면 한 겹을 닫아 목록으로.
    func tapPanel(_ next: SidePanel) {
        let again = panelOpen && panel == next
        panelOrigins[next] = nil
        showPanel(next)
        if again { clearDetail(next) }
    }
    func closePanel() { cancelOpening(); markPress(); setPanel(panel, open: false) }
    func togglePanel() { panelOpen ? closePanel() : showPanel(panel) }
    /// 누른 때를 재는 장치에 알린다(견본에서만).
    private func markPress() {
        #if DEBUG && os(macOS)
        MotionMeter.shared.pressed()
        #endif
    }
    /// 대화로 가며 덮은 칸을 접는다. 열던 알림은 그대로 둔다.
    func foldPanelForChat() { setPanel(panel, open: false) }

    /// 한 겹에서 뒤로. 다른 칸에서 왔으면 그 칸으로 돌아가고, 떠나는 칸의 상세는 다 나간 뒤에 비운다.
    func leavePanelDetail() {
        cancelOpening()
        let from = panel
        guard let origin = panelOrigins.removeValue(forKey: from), origin != from else { clearDetail(from); return }
        finishLeavingDetail()
        leavingPanel = from
        reveal(origin)
        if !panelsAttached { finishLeavingDetail() }
    }
    /// 나가는 움직임이 끝났다(SidePanelFrame 이 부른다).
    func finishLeavingDetail() {
        guard let left = leavingPanel else { return }
        leavingPanel = nil
        clearDetail(left)
    }

    /// 저장하지 않고 놓는다. `anew`: 다른 프로젝트라 같은 칸이어도 안의 것까지 새로 놓는다.
    func restorePanel(_ panel: SidePanel, open: Bool, anew: Bool = false) {
        enterDesk()
        if anew || self.panel != panel || panelOpen != open { panelJumps &+= 1 }
        self.panel = panel; panelOpen = open
    }

    /// panelDesk 가 바뀌었다(AppShell 이 부른다). 두 번 불려도 같다.
    func settleDesk() {
        if panels { enterDesk(); return }
        guard onDesk else { return }
        onDesk = false
        if let held = heldDestination { cross(to: held) }
        visitedDestinations.insert(destination)
        heldDestination = nil
    }
    /// 세 칸으로 들어가기. 옮기는 길이 먼저 부르므로 프로젝트가 바뀐 알림이 어느 차례로 와도 옛 탭을 잃지 않는다.
    private func enterDesk() {
        guard !onDesk, panels else { return }
        onDesk = true
        heldDestination = destination
        cross(to: .chat)
    }
    private func cross(to place: Destination) { crossingDesk = true; destination = place; crossingDesk = false }

    private func reveal(_ next: SidePanel) {
        if next != .status { hostDetailRequested = false }
        setPanel(next, open: true)
    }
    private func setPanel(_ next: SidePanel, open: Bool) {
        guard panel != next || panelOpen != open else { return }
        if panel != next { panel = next }
        if panelOpen != open { panelOpen = open }
        panelChanged?(next, open)
    }
    /// 사람이 칸을 고르면 열던 알림은 없던 일이다. 여는 중이 아니면 부르지 않는다(글로 가던 길까지 버려진다).
    private func cancelOpening() { if isOpeningNotification || pendingRoute != nil { cancelPendingNavigation() } }
    private func clearDetail(_ panel: SidePanel) {
        switch panel {
        case .now: if nowRoute != nil { nowRoute = nil }
        case .inbox: break
        case .files: if fileID != nil { fileID = nil }
        case .team: if memberID != nil { memberID = nil }
        case .status: break
        }
    }
    /// 그 칸에 새 상세를 놓기 직전. 나가던 칸이면 나중에 비우지 않게 한다.
    private func arrive(_ panel: SidePanel, from: SidePanel?) {
        if leavingPanel == panel { leavingPanel = nil }
        panelOrigins[panel] = from == panel ? nil : from
    }

    /// 옛 화면의 탭이 바뀌었다(AppShell 이 부른다). 사람이 옮긴 것이면 팀원 상세를 닫는다.
    func tabMoved() { if memberArrival != destination { memberID = nil } }

    // 무엇이 보이는가: 묻는 곳은 이 여섯뿐이다.
    func shows(_ place: Destination) -> Bool {
        guard panels else { return destination == place }
        return place == .chat || panelOpen && panel.destination == place
    }
    var shownMemberID: String? { !panels || shows(.team) ? memberID : nil }
    var shownFileID: String? { !panels || shows(.files) ? fileID : nil }
    var shownDecisionID: String? {
        guard shows(.inbox) else { return nil }
        return panels ? inboxReview.expandedID : decisionID
    }
    /// 결재함 칸이 보이면 대화 속 결재 카드를 한 줄로 줄인다.
    var foldsInlineDecisions: Bool { panels && shows(.inbox) }
    /// 결재함 '방문'이 보는 자리(InboxReviewState.visitEnds).
    var reviewPlace: Destination { panels ? panelOpen ? panel.destination : .chat : destination }
    var canOpenSchedules: Bool { aingStageAttached || panels }

    func path(for tab: Destination) -> Binding<[PhoneRoute]> {
        Binding(get: { self.phonePaths[tab] ?? [] }, set: { self.phonePaths[tab] = $0 })
    }

    /// 0.3.4: iPhone 비서 모드의 탭. 비서 대화가 첫 탭(메인)이고, 홈 자리는 맨 오른쪽의 '상태'(AI 한도·컴퓨터)이다.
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
    func go(_ destination: Destination) { move { self.land(destination) } }
    /// 대표의 할 일이 있는 화면. iPhone 비서 틀은 결재함, 그 밖에는 홈(세 칸에서는 '지금').
    var todoPlace: Destination { store?.todosInInbox == true ? .inbox : .home }
    func openTodos() { move { self.landOnTodos() } }
    private func landOnTodos() {
        let place = todoPlace
        if place == .inbox { phonePaths[.inbox] = []; decisionID = nil; inboxReview.segment = .open }
        land(place)
        if place == .inbox { todosRequested = true }
    }
    func openDecision(_ id: String) {
        move { self.pendingDecisions = false; self.phonePaths[.inbox] = []; self.decisionID = id; self.land(.inbox) }
    }
    /// Mac: the shell's member sheet opens over the current screen. iPhone: 팀 pushes the detail.
    /// 지금 탭의 목록에서 하나를 연다. iPhone 은 모두 같은 길(phonePaths)로 쌓아, 어디서 열었든 그 화면의 입력칸이 무엇을 보고 있는지 안다.
    func showMember(_ id: String) {
        if usesPhoneNavigation { push(.member(id)); return }
        if panels { arrive(.team, from: nil); memberID = id; land(.team) } else { memberID = id }
    }
    func showFile(_ id: String) {
        if usesPhoneNavigation { push(.file(id)); return }
        if panels { arrive(.files, from: nil); fileID = id; land(.files) } else { fileID = id }
    }
    /// 명부에서 뺀 팀원의 상세를 닫는다. 목록에서 연 것(memberID)과 탭마다 쌓인 길(phonePaths) 어느 쪽으로 열었든 닫힌다.
    func closeMember(_ id: String) {
        if memberID == id { memberID = nil }
        for (tab, path) in phonePaths where path.contains(.member(id)) { phonePaths[tab] = path.filter { $0 != .member(id) } }
    }
    private func push(_ route: PhoneRoute) {
        guard phonePaths[destination]?.last != route else { return }
        phonePaths[destination, default: []].append(route)
    }
    /// `from`: 누른 칸. 뒤로가 그 칸으로 간다. 세 칸이 아니면 쓰지 않는다.
    func openMember(_ id: String, from: SidePanel? = nil) {
        move {
            if self.usesPhoneNavigation { self.push(.member(id)) }
            else if self.panels { self.arrive(.team, from: from); self.memberID = id; self.land(.team) }
            else { self.memberID = id; if !isMac { self.destination = .team } }
        }
    }
    func openFile(_ id: String, from: SidePanel? = nil) {
        move {
            if self.usesPhoneNavigation { self.push(.file(id)) }
            else if self.panels { self.arrive(.files, from: from); self.fileID = id; self.land(.files) }
            else { self.fileID = id; self.destination = .files }
        }
    }
    /// 보던 자료의 다른 판. 한 겹 더 쌓지 않고 지금 화면을 바꿔 끼운다: 몇 번을 견주어도 뒤로 가기는 한 번이다.
    func openFileVersion(_ id: String, from: SidePanel? = nil) {
        guard usesPhoneNavigation, let path = phonePaths[destination], case .file? = path.last else { openFile(id, from: from); return }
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
            self.phonePaths[.chat] = []; self.chatTarget = target; self.chatMessageID = messageID; self.land(.chat)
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
        if !requestBoardSheet, !pendingDecisions, requestSteps == nil, coveredBySheet() {
            projectRules = nil; projectManagement = nil; secretaryCharacter = nil; ownerMemory = false; requestItems = nil; requestSteps = nil; decisionSheet = nil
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
    /// 0.3.1: 요청판 열기(그 요청을 펼칠 수 있다). Mac 의 세 칸에서는 '지금' 칸이 같은 목록이고, 옛 화면은 시트.
    /// 0.4.0: iPhone 비서 틀에서는 아잉이 화면의 '지금 일'이 같은 목록이다.
    func openRequestBoard(focus requestID: String? = nil) {
        if aingStageAttached { openAingStage(.now, requestID: requestID); return }
        requestBoardFocusID = requestID
        guard panels else { requestBoardSheet = true; return }
        cancelOpening()
        arrive(.now, from: nil)
        let focused = requestID.flatMap { store?.requestBoard.request($0) }
        nowRoute = focused?.stage == .done || focused?.stage == .dropped ? .finished : nil
        land(.home)
    }
    /// 0.3.5: 요청 하나의 항목 목록 열기. iPhone 은 시트, Mac 은 요청판에서 그 요청 줄을 펼친 자리.
    func openRequestItems(projectID: String, requestID: String) {
        if usesPhoneNavigation { requestItems = RequestItemsSelection(projectID: projectID, requestID: requestID) }
        else { openRequestBoard(focus: requestID) }
    }
    /// 0.5.0: 요청 하나의 과정 열기(대화의 진행 카드). iPhone 은 시트, Mac 의 세 칸은 '지금' 칸의 한 겹. 과정을 모르는 서버에서는 요청판을 연다.
    func openRequestSteps(projectID: String, requestID: String) {
        guard store?.serverFeatures.requestSteps == true else { openRequestBoard(focus: requestID); return }
        guard panels else { requestSteps = RequestItemsSelection(projectID: projectID, requestID: requestID); return }
        cancelOpening()
        arrive(.now, from: nil)
        nowRoute = .steps(requestID: requestID)
        land(.home)
    }
    /// 0.3.5: 항목 목록에서 글·자료·결재로 갈 때 그 목록이 든 시트를 닫는다(시트가 가리면 옮겨 간 화면이 보이지 않는다).
    func leaveRequestItems() { requestItems = nil; requestSteps = nil; requestBoardSheet = false; pendingDecisions = false }

    // MARK: 아잉이 화면(0.4.0)

    /// 첫 화면이 여는 시트가 위에 떠 있다. 가려진 아잉이는 움직이지 않는다.
    var sheetOverPhone: Bool {
        pendingDecisions || showSettings || showArchive || showNewProject || showNewMember || showPermissionChoice || terminalMemberID != nil || projectManagement != nil
            || projectRules != nil || ownerMemory || recordSource != nil || requestItems != nil || requestSteps != nil || decisionSheet != nil || requestBoardSheet
    }

    /// 예약 열기(그 예약의 줄을 보일 수 있다). iPhone 비서 틀은 아잉이 화면, Mac 의 세 칸은 '지금' 칸 안. 옛 화면의 예약은 설정에 있다.
    func openSchedules(focus scheduleID: String? = nil) {
        if panels {
            cancelOpening()
            arrive(.now, from: nil)
            nowRoute = .schedules(focus: scheduleID)
            land(.home)
            return
        }
        guard aingStageAttached else { return }
        openAingStage(.schedules, scheduleID: scheduleID)
    }

    /// 다른 시트가 떠 있으면 먼저 다 내린다: 시트가 덮은 채로 뒤에서 퍼지면 보이지 않는다.
    func openAingStage(_ tab: AingStage.Tab = .now, requestID: String? = nil, scheduleID: String? = nil) {
        // 팀장·자료 상세를 연 동안에는 머리의 아잉이가 없다.
        let stage = AingStage(tab: tab, requestID: requestID, scheduleID: scheduleID, entry: secretaryDetailOpen ? .fade : .grow)
        secretaryMenu = false; secretaryCharacter = nil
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
        var covered = terminalMemberID != nil || pendingDecisions || requestItems != nil || requestSteps != nil || decisionSheet != nil || secretaryCharacter != nil || ownerMemory || recordSource != nil || projectRules != nil
        #if os(iOS)
        covered = covered || !PresentedSheets.isEmpty
        #endif
        pendingDecisions = false; requestItems = nil; requestSteps = nil; decisionSheet = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil; projectRules = nil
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
        if panels { previewPanel(for: target) } else { previewTab(for: target, decisionInChat: decisionInChat, memberInChat: memberInChat) }
        let id = UUID(); notificationOpeningID = id; isOpeningNotification = true
        return id
    }
    /// 확인하는 동안 갈 칸을 먼저 비춘다. 다른 프로젝트의 알림이면 칸을 미리 바꾸지 않는다.
    private func previewPanel(for target: PushTarget) {
        let project: String?
        switch target {
        case .home: project = nil
        case .projectHome(let id), .inbox(let id, _), .team(let id, _), .chat(let id, _, _, _): project = id
        case .unknown: return
        }
        guard project == nil || project == store?.selectedProjectID else { return }
        land(target.place)
    }
    private func previewTab(for target: PushTarget, decisionInChat: Bool, memberInChat: Bool) {
        switch target {
        case .home: destination = .home
        case .projectHome: destination = todoPlace
        case .inbox: destination = decisionInChat ? .chat : .inbox
        case .team: destination = memberInChat ? .chat : .team
        case .chat: destination = .chat
        case .unknown: break
        }
        phonePaths[destination] = []
        if case .team = target { memberID = nil }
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
        let desk = panels
        if desk {
            // 알림이 가는 칸의 것만 비운다. 다른 칸에서 읽던 자료와 상세는 그대로 둔다.
            enterDesk()
            finishLeavingDetail()
            switch route.screen ?? route.target.place {
            case .home: nowRoute = nil
            case .inbox: decisionID = nil
            case .team: memberID = nil
            case .files: fileID = nil
            case .chat: break
            }
        } else { decisionID = nil; memberID = nil; fileID = nil }
        chatTarget = nil; terminalMemberID = nil; chatMessageID = nil
        showNewMember = false; showSettings = false; showPairing = false; projectManagement = nil; projectRules = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil
        requestBoardSheet = false; requestItems = nil; requestSteps = nil; decisionSheet = nil; pendingDecisions = false; secretaryMenu = false
        if let screen = route.screen {
            if screen == .chat { openChat(nil) } else { phonePaths[screen] = []; go(screen) }
            navigationNotice = route.notice
            return
        }
        switch route.target {
        case .home: land(.home)
        // 프로젝트까지만 적힌 알림은 '할 일이 생겼습니다' 하나다.
        case .projectHome: landOnTodos()
        case .inbox(_, let id):
            if route.decisionInChat, !desk {
                openChat(nil, messageID: route.chatMessageID)
                if route.chatMessageID == nil, let decision = route.decision { decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }
            } else { openDecision(id) }
        case .team(_, let id):
            if route.memberInChat, !desk {
                destination = .chat; phonePaths[.chat] = [.member(id)]
                break
            }
            land(.team)
            if usesPhoneNavigation { phonePaths[.team] = [.member(id)] }
            else { openMember(id); if !desk { memberArrival = destination } }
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
            // 설정을 여는 알림은 AI 도구의 새 판뿐이다: 버전과 업데이트가 있는 AI 계정 묶음으로 간다.
            SettingsNavigation.shared.requestUpdate(cli: route.updateCLI)
            showSettings = true
        }
    }

    /// Closes every sheet the shell presents, so a confirmation can open: an alert cannot open over a sheet. The
    /// screen underneath, its selections and the composer stay as they are. True when the first-run permission
    /// choice was one of them (it was not answered, so it may be offered again).
    @discardableResult func closeSheets() -> Bool {
        let wasChoosingPermission = showPermissionChoice
        closeAingStage(.now)
        terminalMemberID = nil; projectManagement = nil; projectRules = nil; secretaryCharacter = nil; ownerMemory = false; recordSource = nil; requestBoardSheet = false; requestItems = nil; requestSteps = nil; decisionSheet = nil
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
        requestBoardFocusID = nil; requestBoardSheet = false; requestItems = nil; requestSteps = nil; decisionSheet = nil; recordSource = nil
        pendingDecisions = false; secretaryMenu = false
        nowRoute = nil; panelOrigins = [:]; leavingPanel = nil
        // 칸은 그 프로젝트에서 마지막으로 둔 대로. 열던 알림이 있으면 아래 apply 가 그 칸으로 옮긴다.
        if panels, let store, !store.isDemo, let id = store.selectedProjectID {
            let last = store.rememberedPanel(for: id)
            restorePanel(last.panel, open: last.open, anew: true)
        } else if panels { restorePanel(panel, open: panelOpen, anew: true) }
        if chatFirst, pendingRoute == nil, !isOpeningNotification { restoreDestination(.chat) }
        projectResetRevision &+= 1
        if let route = pendingRoute { apply(route) }
        #if DEBUG
        if let sampleOpening, store?.selectedProjectID != nil { self.sampleOpening = nil; sampleOpening() }
        #endif
    }
}

extension PushTarget {
    /// 그 알림이 여는 화면.
    var place: Destination {
        switch self {
        case .home, .projectHome, .unknown: .home
        case .inbox: .inbox
        case .team: .team
        case .chat: .chat
        }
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
    /// 결재함 칸에서 펼쳐 둔 결재 하나.
    var expandedID: String?
    /// 숫자·Return 키의 빗장. 대화에 쓰려던 글이면 멈춘다.
    var keyGate = ApprovalKeyGate()
    /// 목록 결재를 답하는 동안의 상태. 대화 카드와 결재함 카드가 같은 것을 본다(접었다 펴도 고치던 항목과 보내기 결과가 남는다).
    @ObservationIgnored private var itemSessions: [String: DecisionItemsSession] = [:]
    /// 승인 창 줄을 접었다 펴도 고른 답과 보낸 결과가 남게 한다. 프로젝트의 팀원마다 하나.
    @ObservationIgnored private var approvals: [String: CLIApprovalSession] = [:]

    func items(_ id: String) -> DecisionItemsSession {
        if let known = itemSessions[id] { return known }
        let made = DecisionItemsSession()
        itemSessions[id] = made
        return made
    }
    func approval(_ key: String) -> CLIApprovalSession {
        if let known = approvals[key] { return known }
        let made = CLIApprovalSession()
        approvals[key] = made
        return made
    }
    /// 방문이 끝났다: 끝난 결재와 이미 보낸 승인 창의 것은 잊는다. 보내는 중인 것은 둔다.
    func forgetSettled(open: Set<String>?) {
        if let open { itemSessions = itemSessions.filter { open.contains($0.key) || $0.value.busy || !$0.value.changing.isEmpty } }
        approvals = approvals.filter { $0.value.busy || !$0.value.sent }
    }

    @discardableResult func beginSubmission(_ id: String) -> Bool {
        guard !inFlight.contains(id) else { return false }
        inFlight.insert(id)
        return true
    }
}
