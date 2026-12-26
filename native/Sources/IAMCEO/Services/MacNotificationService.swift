import Foundation
import Observation

struct MacNotificationEvent: Sendable, Equatable {
    let kind: String
    let sourceID: String
    let target: PushTarget
    /// 0.3.4: 비서가 전하는 결재. 먼저 뜬 그 결재 알림 자리에 이 알림이 들어간다(같은 일이 알림 센터에 두 장 쌓이지 않게).
    var decisionID: String? = nil
    /// 0.5.0: 비서가 쓰는 AI 가 바뀌었다는 글. 한 번의 한도에 알림 자리가 하나라, 돌아왔다는 알림이 바뀌었다는 알림을 대신한다.
    var ai: MessageSecretaryAi? = nil
    var quiet: Bool { ai?.alert == .quiet }
    var identifier: String { ai.map { "secretary_ai:\($0.episode)" } ?? decisionID.map { "decision:\($0)" } ?? "\(kind):\(sourceID)" }
    var title: String {
        switch kind {
        case "decision": String(localized: "새 결재가 있습니다")
        case "approval_wait": String(localized: "팀원이 승인·선택을 기다립니다")
        case "report_complete": String(localized: "완료 보고가 도착했습니다")
        case "report_blocked": String(localized: "막힘 보고가 도착했습니다")
        case "secretary_reply": String(localized: "비서 아잉이가 메시지를 보냈어요")
        default: String(localized: "대표님이 할 일이 있습니다")
        }
    }
    /// 비서의 글일 수 있는 알림이면 그 글. 결재·승인 대기·할 일은 nil(앞부분을 묻지 않는다).
    var previewMessageID: String? {
        guard ["secretary_reply", "report_complete", "report_blocked"].contains(kind), case .chat(_, _, let id, _) = target else { return nil }
        return id
    }
    /// 알림에 보일 제목과 본문. 프로젝트 이름을 알면 제목이 이름이다(iPhone 의 ProjectNotice 와 같은 규칙). preview: 켠 사람에게 보일 비서 글의 앞부분.
    func text(project: String?, owner: String? = nil, preview: String? = nil) -> (title: String, body: String) {
        let title = OwnerName.calling(self.title, owner)
        if let preview { return (project.flatMap { $0.isEmpty ? nil : ProjectNotice.secretaryTitle($0) } ?? title, preview) }
        let notice = ai.flatMap(SecretaryAiSwitchText.notice)
        guard let project, !project.isEmpty else { return (title, notice ?? String(localized: "IAMCEO에서 확인해 주세요.")) }
        guard kind == "secretary_reply" else { return (project, title) }
        return (ProjectNotice.secretaryTitle(project), notice ?? String(localized: "메시지를 보냈어요"))
    }
    var projectID: String? {
        switch target {
        case .projectHome(let project), .inbox(let project, _), .team(let project, _), .chat(let project, _, _, _): project
        case .home, .unknown: nil
        }
    }
}

/// Only new events notify. Initial snapshots, repeated changes and our own messages stay quiet.
struct MacNotificationTracker {
    private var decisions: [String: String] = [:]
    private var members: [String: String] = [:]
    private var todos: Set<String> = []
    private var reports: Set<String> = []
    private var reportOrder: [String] = []
    private var held: Set<String> = []
    /// 기준을 잡은 프로젝트. 연결된 뒤에 나타난 프로젝트(보관에서 꺼냄, 새로 만듦)는 여기 없다.
    private var baselined: Set<String> = []
    private var latestMessageAt: [String: String] = [:]
    /// 0.3.1(A12): 비서(kind secretary)인 직원(프로젝트:id). 비서가 대표 대화에 쓴 답도 알린다.
    private var secretaries: Set<String> = []
    /// 본 적 있는 직원(프로젝트:id). 명부에서 빠진 앞 비서의 글은 서버가 붙인 이름으로 안다.
    private var knownMembers: Set<String> = []
    /// 0.5.0: 비서가 AI 전환 글로 이미 알린 사용 한도 카드(프로젝트:결재) → 그 비서.
    private var announced: [String: String] = [:]

    mutating func seed(_ state: ProjectState) {
        let project = state.project.id
        for message in state.messages { noteAnnounced(message, project: project) }
        for decision in state.decisions { decisions[key(project, decision.id)] = decision.status }
        for member in state.members { members[key(project, member.id)] = approvalState(member); noteKind(member, project: project) }
        for todo in state.todos { todos.insert(key(project, todo.id)) }
        for message in state.messages { rememberReport(key(project, message.id)); sawMessage(project, at: message.at) }
        held.remove(project); baselined.insert(project)
    }

    /// 기준 상태를 읽지 못한 프로젝트. 다시 읽을 때까지 그 프로젝트의 이벤트는 기록만 하고 알리지 않는다(이미 있던 것을 새것으로 알리지 않게).
    mutating func hold(projectID: String) { held.insert(projectID) }
    func isHeld(_ projectID: String) -> Bool { held.contains(projectID) }

    /// 다시 연결한 뒤 읽은 상태를 기준과 견줘, 끊긴 동안 새로 생긴 것만 돌려준다. 기준이 없던 프로젝트는 기준만 잡고,
    /// 마지막으로 서버의 말을 들은 때(`heardUntil`)보다 뒤에 생긴 것만 알린다: 보관에서 꺼낸 프로젝트의 옛 일을 새 일로 알리지 않는다.
    mutating func reconcile(_ state: ProjectState, heardUntil: Date? = nil) -> [MacNotificationEvent] {
        let project = state.project.id
        guard !held.contains(project) else { seed(state); return [] }
        guard baselined.contains(project) else {
            func recent(_ at: String) -> Bool { heardUntil.map { heard in parseISODate(at).map { $0 > heard } ?? false } ?? false }
            var fresh: [MacNotificationEvent] = []
            for member in state.members { noteKind(member, project: project) }
            for message in state.messages { noteAnnounced(message, project: project) }
            for decision in state.decisions where recent(decision.createdAt) { if let event = note(decision, project: project) { fresh.append(event) } }
            for member in state.members where recent(member.updatedAt) { if let event = note(member, project: project) { fresh.append(event) } }
            for todo in state.todos where recent(todo.createdAt) { if let event = note(todo, project: project) { fresh.append(event) } }
            for message in state.messages where recent(message.at) { if let event = note(message, project: project) { fresh.append(event) } }
            seed(state)
            return fresh
        }
        var found: [MacNotificationEvent] = []
        for member in state.members { noteKind(member, project: project) }
        for message in state.messages { noteAnnounced(message, project: project) }
        for decision in state.decisions { if let event = note(decision, project: project) { found.append(event) } }
        for member in state.members { if let event = note(member, project: project) { found.append(event) } }
        for todo in state.todos { if let event = note(todo, project: project) { found.append(event) } }
        // 기억하는 보고 수에는 상한이 있다. 이미 본 시각보다 뒤의 글만 알려 옛 보고가 한꺼번에 다시 뜨지 않게 한다.
        let seenUntil = latestMessageAt[project] ?? ""
        for message in state.messages {
            if let event = note(message, project: project), message.at > seenUntil { found.append(event) }
        }
        return found
    }

    mutating func event(_ event: RealtimeEvent) -> MacNotificationEvent? {
        if let decision = event.decision, let found = note(decision, project: decision.projectId) {
            return held.contains(decision.projectId) ? nil : found
        }
        if let member = event.member, let found = note(member, project: member.projectId) {
            return held.contains(member.projectId) ? nil : found
        }
        if let todo = event.todo, let found = note(todo, project: todo.projectId) {
            return held.contains(todo.projectId) ? nil : found
        }
        if let message = event.message {
            let found = note(message, project: message.projectId)
            return held.contains(message.projectId) ? nil : found
        }
        return nil
    }

    private mutating func note(_ decision: Decision, project: String) -> MacNotificationEvent? {
        let id = key(project, decision.id), previous = decisions[id]
        decisions[id] = decision.status
        guard decision.status == "open", previous != "open" else { return nil }
        // 비서만 걸린 한도 카드는 비서의 글이 이미 알렸다. 팀원도 걸린 카드면 따로 알린다.
        if let secretary = announced[id], decision.usageLimit?.memberIds.allSatisfy({ $0 == secretary }) == true { return nil }
        return MacNotificationEvent(kind: "decision", sourceID: decision.id, target: .inbox(projectId: project, decisionId: decision.id))
    }
    private mutating func note(_ member: Member, project: String) -> MacNotificationEvent? {
        noteKind(member, project: project)
        let id = key(project, member.id), current = approvalState(member), previous = members[id]
        members[id] = current
        guard !current.isEmpty, previous != current else { return nil }
        return MacNotificationEvent(kind: "approval_wait", sourceID: member.id, target: .team(projectId: project, memberId: member.id))
    }
    private mutating func note(_ todo: Todo, project: String) -> MacNotificationEvent? {
        guard todos.insert(key(project, todo.id)).inserted, !todo.done else { return nil }
        return MacNotificationEvent(kind: "todo_created", sourceID: todo.id, target: .projectHome(projectId: project))
    }
    private mutating func note(_ message: Message, project: String) -> MacNotificationEvent? {
        let id = key(project, message.id)
        guard !reports.contains(id) else { return nil }
        rememberReport(id); sawMessage(project, at: message.at); noteAnnounced(message, project: project)
        // 0.3.0 비서 모드: 팀 소식 칸의 글(PM·팀장의 보고)은 알리지 않는다. 대표에게 갈 일은 비서가 대표 대화로 전한다(서버 푸시도 같다).
        guard !message.mine, !message.isTeamChannel else { return nil }
        let target = PushTarget.chat(projectId: project, memberId: message.memberId, messageId: message.id)
        // 0.5.0: AI 전환 글은 서버가 정한 대로만 알린다.
        if let ai = message.secretaryAi {
            guard ai.alert != .silent, SecretaryAiSwitchText.notice(ai) != nil else { return nil }
            return MacNotificationEvent(kind: "secretary_reply", sourceID: message.id, target: target, ai: ai)
        }
        if ["완료", "막힘"].contains(message.kind) {
            return MacNotificationEvent(kind: message.kind == "완료" ? "report_complete" : "report_blocked", sourceID: message.id, target: target)
        }
        // 0.3.1(A12): 비서가 대표 대화에 쓴 답(완료·막힘이 아닌 대화 답도). 그 비서 칸을 보고 있으면 띄우지 않는다(isVisible).
        guard message.kind != "시스템", isSecretary(message, project: project) else { return nil }
        return MacNotificationEvent(kind: "secretary_reply", sourceID: message.id, target: target, decisionID: message.decisionId)
    }
    private mutating func noteAnnounced(_ message: Message, project: String) {
        if message.secretaryAi != nil, let decision = message.decisionId, let member = message.memberId { announced[key(project, decision)] = member }
    }
    private mutating func noteKind(_ member: Member, project: String) {
        let id = key(project, member.id)
        knownMembers.insert(id)
        if member.kind == "secretary" { secretaries.insert(id) } else { secretaries.remove(id) }
    }
    /// 비서의 글인가: 명부의 비서이거나, 명부에서 빠진 앞 비서(SecretaryName).
    private func isSecretary(_ message: Message, project: String) -> Bool {
        guard let member = message.memberId else { return false }
        let id = key(project, member)
        if secretaries.contains(id) { return true }
        return !knownMembers.contains(id) && SecretaryName.isGiven(message.who)
    }

    private func key(_ project: String, _ id: String) -> String { project + ":" + id }
    private func approvalState(_ member: Member) -> String {
        guard member.status == "blocked", !MemberStatusInfo.observationUnavailable(member),
              ["permission", "selection"].contains(member.blockedReason ?? "") || member.hasFolderTrustApproval else { return "" }
        return member.blockedReason ?? "folder_trust"
    }
    private mutating func rememberReport(_ id: String) {
        guard reports.insert(id).inserted else { return }
        reportOrder.append(id)
        if reportOrder.count > 2000 { reports.remove(reportOrder.removeFirst()) }
    }
    private mutating func sawMessage(_ project: String, at: String) {
        if at > latestMessageAt[project] ?? "" { latestMessageAt[project] = at }
    }
}

enum MacNotificationPolicy {
    static func badge(_ projects: [ProjectSummary]) -> String? {
        let count = projects.reduce(0) { total, project in
            sum(total, max(0, project.needsCount ?? sum(max(0, project.inboxCount), max(0, project.blockedCount))))
        }
        return count == 0 ? nil : String(count)
    }
    /// 연결 실패가 이어지면 3초에서 60초까지 늘린다. 느린 서버를 3초마다 두드리지 않는다.
    static func reconnectDelay(failures: Int) -> Duration {
        .seconds(min(60, 3 << (min(6, max(1, failures)) - 1)))
    }
    private static func sum(_ lhs: Int, _ rhs: Int) -> Int {
        let result = lhs.addingReportingOverflow(rhs)
        return result.overflow ? Int.max : result.partialValue
    }
    static func isVisible(_ target: PushTarget, frontmost: Bool, projectID: String?, destination: Destination,
                          decisionID: String?, memberID: String?, chatTarget: String?) -> Bool {
        isVisible(target, frontmost: frontmost, projectID: projectID,
                  shown: ShownPlaces(places: [destination], decisionID: decisionID, memberID: memberID, chatTarget: chatTarget, covered: memberID != nil))
    }
    /// 화면에 보이는 것. Router 의 shown… 에서만 만든다.
    struct ShownPlaces: Equatable {
        var places: Set<Destination>
        var decisionID: String?
        var memberID: String?
        var chatTarget: String?
        /// 상세가 화면을 덮는가(옛 화면의 서랍). 세 칸에서는 false.
        var covered: Bool
    }
    static func isVisible(_ target: PushTarget, frontmost: Bool, projectID: String?, shown: ShownPlaces) -> Bool {
        guard frontmost else { return false }
        switch target {
        case .home: return shown.places.contains(.home)
        case .projectHome(let project): return project == projectID && shown.places.contains(.home) && !shown.covered
        case .inbox(let project, let decision): return project == projectID && shown.places.contains(.inbox) && shown.decisionID == decision && !shown.covered
        case .team(let project, let member): return project == projectID && shown.memberID == member
        case .chat(let project, let member, _, _): return project == projectID && shown.places.contains(.chat) && shown.chatTarget == member && !shown.covered
        case .unknown: return false
        }
    }

    /// URL links deliberately have no server event ID: these events were observed by this app.
    static func link(serverID: String, target: PushTarget) -> NotificationLink? {
        let project: String, section: String, id: String
        switch target {
        case .inbox(let p, let d): (project, section, id) = (p, "decisions", d)
        case .team(let p, let m): (project, section, id) = (p, "members", m)
        case .chat(let p, _, let m, _): (project, section, id) = (p, "chat", m)
        default: return nil
        }
        guard let url = URL(string: "iamceo://open/\(serverID)/projects/\(APIClient.segment(project))/\(section)/\(APIClient.segment(id))") else { return nil }
        return NotificationLink(url: url)
    }
}

#if os(macOS)
import AppKit
import UserNotifications

@MainActor protocol MacNotificationDelivering {
    func requestPermission() async throws -> Bool
    /// thread: 알림 센터에서 묶이는 이름(프로젝트마다). nil 이면 묶지 않는다. quiet: 소리와 배너 없이 알림 센터에만 남긴다.
    func deliver(identifier: String, title: String, body: String, thread: String?, metadata: Data, quiet: Bool) async throws
    /// An operating notice with its own fixed text (Tailscale is off). It opens nothing in particular.
    func deliverNotice(identifier: String, title: String, body: String) async throws
    func clear()
}

@MainActor private final class SystemMacNotifications: MacNotificationDelivering {
    func requestPermission() async throws -> Bool {
        try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
    }
    func deliver(identifier: String, title: String, body: String, thread: String?, metadata: Data, quiet: Bool) async throws {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        if let thread { content.threadIdentifier = thread }
        if quiet { content.interruptionLevel = .passive } else { content.sound = .default }
        // Fixed copy and the project name only, plus the start of the assistant's message when the owner asked for it: no paths, credentials or terminal contents.
        content.userInfo = ["iamceoMac": metadata]
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
    }
    func deliverNotice(identifier: String, title: String, body: String) async throws {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = [MacNotificationService.noticeKey: identifier]
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
    }
    func clear() {
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }
}

private struct MacNotificationEnvelope: Codable, Sendable {
    let serverID: String
    let target: PushTarget
}

/// Attach once at app startup with `MacNotificationService.shared.start(store: store, router: sharedRouter)`.
/// No connection, permission request, preference write or notification occurs merely by initializing this service.
@MainActor @Observable
final class MacNotificationService: NSObject, UNUserNotificationCenterDelegate {
    static let shared = MacNotificationService()
    private(set) var enabled: Bool
    /// 0.4.0: 비서 글의 앞부분을 알림에 보인다(이 Mac 만, 처음은 꺼짐). 잠금 화면에서 가리는 것은 macOS 의 '미리 보기 표시'를 따른다.
    private(set) var showsPreview: Bool
    private(set) var permissionNotice: String?
    @ObservationIgnored private let defaults: UserDefaults?
    @ObservationIgnored private let delivery: any MacNotificationDelivering
    @ObservationIgnored private let monitor: ObservedCheck
    @ObservationIgnored private let makeRealtime: @MainActor () -> RealtimeClient
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private var realtime: RealtimeClient?
    @ObservationIgnored private weak var store: AppStore?
    @ObservationIgnored private weak var router: Router?
    @ObservationIgnored private var tracker = MacNotificationTracker()
    @ObservationIgnored private var hostKey: String?
    @ObservationIgnored private var storeBadgeSignature = ""
    @ObservationIgnored private var hostGeneration = UUID()
    @ObservationIgnored private var preferenceGeneration = UUID()
    @ObservationIgnored private var pendingHome: MacNotificationEnvelope?
    @ObservationIgnored private var openingHome = false
    @ObservationIgnored private var foreignHomeNoticeShown = false
    @ObservationIgnored private var tailnetOff = TailnetOffTracker()
    @ObservationIgnored private var cliUpdateNotices = CLIUpdateNoticeTracker(defaults: nil)
    private static let enabledKey = "iamceo.macNotifications.enabled.v1"
    private static let previewKey = "iamceo.macNotifications.preview.v1"
    /// userInfo key of an operating notice (not tied to a decision, report or member).
    nonisolated static let noticeKey = "iamceoNotice"

    /// monitor·makeRealtime 은 시험이 시계와 소켓을 바꿔 넣는 자리다.
    init(defaults: UserDefaults? = .standard, delivery: (any MacNotificationDelivering)? = nil,
         monitor: ObservedCheck? = nil, makeRealtime: @escaping @MainActor () -> RealtimeClient = { RealtimeClient() }) {
        self.defaults = defaults; self.delivery = delivery ?? SystemMacNotifications()
        self.monitor = monitor ?? ObservedCheck(); self.makeRealtime = makeRealtime
        enabled = defaults?.bool(forKey: Self.enabledKey) ?? false
        showsPreview = defaults?.bool(forKey: Self.previewKey) ?? false
        cliUpdateNotices = CLIUpdateNoticeTracker(defaults: defaults)
        super.init()
    }

    @discardableResult
    func setEnabled(_ value: Bool, api: APIClient? = nil) async -> Bool {
        let id = UUID(); preferenceGeneration = id
        permissionNotice = nil
        do {
            let allowed = value ? try await delivery.requestPermission() : true
            guard preferenceGeneration == id else { return false }
            // T2's narrow API leaves every other server setting and its review revision intact.
            if let api { try await api.setMacScriptNotifications(false) }
            guard preferenceGeneration == id else { return false }
            enabled = value; defaults?.set(value, forKey: Self.enabledKey)
            if !value { delivery.clear() }
            else if monitor.isRunning { hostKey = nil; monitor.again() } // hostKey 는 관찰하지 않는다.
            if !allowed {
                permissionNotice = String(localized: "Mac의 시스템 설정 → 알림에서 IAMCEO 알림을 허용해 주세요.")
            }
            return true
        } catch {
            if preferenceGeneration == id { permissionNotice = friendlyLoadError(error, what: "Mac 알림 설정", verb: "저장하지") }
            return false
        }
    }

    func setShowsPreview(_ value: Bool) {
        showsPreview = value
        defaults?.set(value, forKey: Self.previewKey)
    }

    func start(store: AppStore, router: Router) {
        guard !monitor.isRunning, !store.isDemo else { return }
        UNUserNotificationCenter.current().delegate = self
        follow(store: store, router: router)
    }

    /// 연결·프로젝트 목록·서버의 말이 바뀔 때 맞춘다(reconcile 이 읽는 값을 관찰한다). 시험은 시스템 알림 센터 없이 여기서 시작한다.
    func follow(store: AppStore, router: Router) {
        guard !monitor.isRunning, !store.isDemo else { return }
        self.store = store; self.router = router
        monitor.start { [weak self] in self?.reconcile(store: store) }
    }

    func stop() {
        monitor.stop(); listener?.cancel(); listener = nil
        let old = realtime; realtime = nil
        Task { await old?.disconnect() }
        hostKey = nil; hostGeneration = UUID(); tracker = MacNotificationTracker()
        storeBadgeSignature = ""; pendingHome = nil
        NSApp.dockTile.badgeLabel = nil
    }

    /// Tailscale went off on this Mac. The server posts the notification itself while script notifications are on
    /// (and then says so with `macNotified`); once this app owns Mac notifications (`macScriptNotifications` is
    /// false) it posts the same words here, once per off period. Returns the delivery when one was started.
    @discardableResult
    func noteTailnet(_ tailnet: TailnetState?, serverID: String, appOwnsNotifications: Bool) -> Task<Void, Never>? {
        guard tailnetOff.shouldNotify(tailnet, serverID: serverID, appOwnsNotifications: enabled && appOwnsNotifications) else { return nil }
        return Task { [weak self] in
            guard let self else { return }
            do {
                try await self.delivery.deliverNotice(identifier: "\(serverID):tailnet_off", title: TailnetNotice.notificationTitle,
                                                      body: TailnetNotice.notificationBody)
            } catch { self.permissionNotice = friendlyLoadError(error, what: "Mac 알림", verb: "띄우지") }
        }
    }

    /// 0.2.11: CLI 새 판. 서버는 스크립트 알림을 맡는 동안(macScriptNotifications 가 false 가 아님) 자기 알림을 낸다. 이 앱이 Mac 알림을
    /// 맡으면 같은 글을 여기서 판마다 한 번 띄운다. 맡지 않는 동안 본 판은 처리한 것으로 적어, 나중에 맡아도 옛 판을 다시 알리지 않는다.
    /// notify: 설정 › 알림의 'AI 도구 새 판 알림'(꺼 두면 띄우지 않고, 그 판은 처리한 것으로 적는다).
    @discardableResult
    func noteCLIUpdates(_ updates: [CLIUpdateInfo]?, serverID: String, appOwnsNotifications: Bool, notify: Bool = true) -> Task<Void, Never>? {
        let fresh = cliUpdateNotices.take(updates, serverID: serverID, appOwnsNotifications: enabled && appOwnsNotifications && notify)
        guard !fresh.isEmpty else { return nil }
        return Task { [weak self] in
            guard let self else { return }
            for info in fresh {
                do {
                    try await self.delivery.deliverNotice(identifier: CLIUpdateNoticeTracker.identifier(server: serverID, info: info),
                                                          title: CLIUpdateText.available([info]), body: CLIUpdateText.macNotificationBody)
                } catch { self.permissionNotice = friendlyLoadError(error, what: "Mac 알림", verb: "띄우지") }
            }
        }
    }

    /// The main window is in front, so its status strips are being read.
    private var mainWindowInFront: Bool {
        NSApp.isActive && NSApp.keyWindow?.identifier?.rawValue == "IAMCEO.MainWindow"
    }

    private func reconcile(store: AppStore) {
        processPendingHome(store: store)
        if let serverID = store.serverID {
            // Only the app on the server's own Mac, and only while the server's word is current.
            noteTailnet(store.bootstrap?.tailnet, serverID: serverID,
                        appOwnsNotifications: store.serverIsThisMac && store.connectionStatus == .connected && !store.showsOffline
                            && !store.isRestarting && store.bootstrap?.settings.macScriptNotifications == false)
            // 0.2.11: 서버의 말이 지금 것일 때만(연결됨) 본다. 다른 Mac 의 서버는 그 Mac 의 앱이 알린다.
            if store.serverIsThisMac, store.connectionStatus == .connected, !store.showsOffline, !store.isRestarting {
                noteCLIUpdates(store.bootstrap?.cliUpdates, serverID: serverID,
                               appOwnsNotifications: store.bootstrap?.settings.macScriptNotifications == false,
                               notify: CLIUpdateNotify.enabled(store.bootstrap?.settings))
            }
        }
        let badgeSignature = store.projects.map { "\($0.id):\($0.needsCount ?? -1):\($0.inboxCount):\($0.blockedCount)" }.joined(separator: ",")
        if badgeSignature != storeBadgeSignature {
            storeBadgeSignature = badgeSignature
            NSApp.dockTile.badgeLabel = MacNotificationPolicy.badge(store.projects)
        }
        let key = store.api.flatMap { api in store.serverID.map { store.writeNamespace + ":" + $0 + ":\(ObjectIdentifier(api))" } }
        guard key != hostKey else { return }
        listener?.cancel()
        let old = realtime
        Task { await old?.disconnect() }
        realtime = nil; hostKey = key; hostGeneration = UUID(); tracker = MacNotificationTracker()
        guard key != nil, let api = store.api, let serverID = store.serverID else { return }
        let id = hostGeneration, client = makeRealtime()
        realtime = client
        listener = Task { [weak self] in
            if self?.enabled == true, store.bootstrap?.settings.macScriptNotifications != false {
                guard let taken = await self?.takeOverScriptNotifications(api: api, generation: id), taken else { return }
            }
            // 알림을 꺼 두면 기준 상태를 읽지 않는다. 이 소켓은 앱이 뒤에 있을 때의 Dock 배지만 맡는다.
            var seeded = false, failures = 0
            var unread: Set<String> = []
            var retryUnreadAt = ContinuousClock.now
            var lastHeard: Date?
            while !Task.isCancelled {
                var greeted = false
                let heardUntil = lastHeard
                do {
                    let stream = try await client.connect(api: api)
                    if self?.enabled == true {
                        // 처음에는 기준만 잡고, 다시 연결한 뒤에는 끊긴 동안 생긴 것을 알린다.
                        guard let read = await self?.readStates(store.projects.map(\.id), baseline: !seeded, heardUntil: heardUntil, api: api, serverID: serverID, generation: id) else { return }
                        unread = read; seeded = true
                        retryUnreadAt = ContinuousClock.now + .seconds(60)
                    }
                    for try await event in stream {
                        guard let self, self.hostGeneration == id, !Task.isCancelled else { return }
                        greeted = true; lastHeard = Date()
                        if let projects = event.projects { NSApp.dockTile.badgeLabel = MacNotificationPolicy.badge(projects) }
                        guard self.enabled, seeded else { continue }
                        if let notice = self.tracker.event(event) { await self.post(notice, serverID: serverID, generation: id) }
                        if !unread.isEmpty, ContinuousClock.now >= retryUnreadAt {
                            // 읽지 못한 프로젝트만 가끔 다시 읽는다. 실패 하나가 전체 재연결로 번지지 않는다.
                            guard let read = await self.readStates(unread.sorted(), baseline: false, heardUntil: heardUntil, api: api, serverID: serverID, generation: id) else { return }
                            unread = read
                            retryUnreadAt = ContinuousClock.now + .seconds(60)
                        }
                    }
                } catch { if Task.isCancelled { return } }
                await client.disconnect()
                failures = greeted ? 0 : failures + 1
                do { try await Task.sleep(for: store.isRestarting ? .milliseconds(500) : MacNotificationPolicy.reconnectDelay(failures: failures)) } catch { return }
            }
        }
    }

    /// 서버의 스크립트 알림을 끄고 이 앱이 알림을 맡는다. 결과를 모르는 요청을 그대로 되풀이하지 않는다: 잠시 뒤 서버의 지금 값을 읽어
    /// 이미 꺼졌으면 넘어가고, 아직 켜져 있으면 읽은 판 번호로 한 번 더 보낸다. 연결이 바뀌었거나 서버가 분명히 거절하면 false.
    private func takeOverScriptNotifications(api: APIClient, generation: UUID) async -> Bool {
        var failures = 0, notice: String?
        while true {
            do {
                if failures == 0 { try await api.setMacScriptNotifications(false) }
                else {
                    let now = try await api.sync(projectID: nil)
                    guard hostGeneration == generation, !Task.isCancelled else { return false }
                    if now.bootstrap.settings.macScriptNotifications != false, enabled {
                        guard let revision = now.revisions?.settings else { return false }
                        try await api.setMacScriptNotifications(false, revision: revision)
                    }
                }
                guard hostGeneration == generation, !Task.isCancelled else { return false }
                if let notice, permissionNotice == notice { permissionNotice = nil }
                return true
            } catch {
                guard hostGeneration == generation, !Task.isCancelled else { return false }
                notice = friendlyLoadError(error, what: "이전 서버 알림 설정", verb: "바꾸지"); permissionNotice = notice
                if let status = (error as? APIError)?.status, (400..<500).contains(status), status != 409 { return false }
                failures += 1
                do { try await Task.sleep(for: MacNotificationPolicy.reconnectDelay(failures: failures)) } catch { return false }
            }
        }
    }

    /// 프로젝트 상태를 읽어 기준을 잡거나(baseline) 끊긴 동안 생긴 것을 알린다. 읽지 못한 프로젝트 ID를 돌려주고, 연결이 바뀌었으면 nil.
    private func readStates(_ projectIDs: [String], baseline: Bool, heardUntil: Date?, api: APIClient, serverID: String, generation: UUID) async -> Set<String>? {
        var unread: Set<String> = []
        for projectID in projectIDs {
            do {
                let snapshot: ProjectState = try await api.request("/api/projects/\(APIClient.segment(projectID))/state")
                guard hostGeneration == generation, !Task.isCancelled else { return nil }
                if baseline { tracker.seed(snapshot) }
                else { for notice in tracker.reconcile(snapshot, heardUntil: heardUntil) { await post(notice, serverID: serverID, generation: generation) } }
            } catch {
                guard hostGeneration == generation, !Task.isCancelled else { return nil }
                if let failure = error as? APIError, failure.status == 404 { continue } // 지워졌거나 보관된 프로젝트
                unread.insert(projectID)
                if baseline { tracker.hold(projectID: projectID) }
            }
        }
        return unread
    }

    /// 이 연결에서 이미 본 일을 알린다. 앞부분을 기다리는 사이 연결이 새로 맺어지면 새 연결은 이 일을 기준으로만 잡아 다시 알리지 않는다.
    /// 그래서 버리지 않고, 앞부분 없이 정해진 문구로 띄운다. 앱이 멈췄거나 알림을 끈 때만 버린다.
    private func post(_ event: MacNotificationEvent, serverID: String, generation: UUID) async {
        guard monitor.isRunning else { return }
        let project = store?.projects.first { $0.id == event.projectID }, owner = store?.ownerName
        var preview: String?
        // 무엇을 보여도 되는지는 서버가 정한다(iPhone 과 같은 규칙). 제때 답하지 않으면 정해진 문구로 띄운다.
        if enabled, showsPreview, isCurrent(serverID, generation), let store, store.serverNoticePreview, project?.secretaryMode == true,
           let id = event.previewMessageID, let api = store.api, !isTargetVisible(event.target) {
            preview = await api.messagePreview(id: id)
            guard monitor.isRunning else { return }
            if !showsPreview || !isCurrent(serverID, generation) { preview = nil }
        }
        await notify(event, serverID: serverID, project: project?.name, owner: owner, preview: preview, visible: isTargetVisible(event.target))
    }
    private func isCurrent(_ serverID: String, _ generation: UUID) -> Bool { hostGeneration == generation && store?.serverID == serverID }

    private func isTargetVisible(_ target: PushTarget) -> Bool {
        guard let store, let router else { return false }
        let frontmost = NSApp.isActive && NSApp.keyWindow?.identifier?.rawValue == "IAMCEO.MainWindow"
            && NSApp.keyWindow?.attachedSheet == nil && !router.showSettings
        // 받는 이 없음 = 기본 칸의 직원(총괄, 0.3.0 비서 모드면 비서). 그 직원의 글 알림은 기본 칸을 보는 동안 띄우지 않는다.
        let chatTarget: String? = router.chatTarget ?? store.frontMember?.id
        let member = router.shownMemberID ?? router.terminalMemberID
        let shown = MacNotificationPolicy.ShownPlaces(places: Set(Destination.allCases.filter { router.shows($0) }), decisionID: router.shownDecisionID,
                                                      memberID: member, chatTarget: chatTarget, covered: !router.panels && member != nil)
        return MacNotificationPolicy.isVisible(target, frontmost: frontmost, projectID: store.selectedProjectID, shown: shown)
    }

    func notify(_ event: MacNotificationEvent, serverID: String, project: String? = nil, owner: String? = nil, preview: String? = nil, visible: Bool) async {
        guard enabled, !visible,
              let metadata = try? JSONEncoder().encode(MacNotificationEnvelope(serverID: serverID, target: event.target)) else { return }
        let text = event.text(project: project, owner: owner, preview: preview)
        let thread = project?.isEmpty != false ? nil : event.projectID.map { ProjectNotice.thread(serverID: serverID, projectID: $0) }
        do {
            try await delivery.deliver(identifier: "\(serverID):\(event.identifier)", title: text.title, body: text.body, thread: thread, metadata: metadata, quiet: event.quiet)
        } catch { permissionNotice = friendlyLoadError(error, what: "Mac 알림", verb: "띄우지") }
    }

    private func receiveTap(_ envelope: MacNotificationEnvelope) {
        NSApp.activate(ignoringOtherApps: true)
        router?.showMainWindow()
        if let link = MacNotificationPolicy.link(serverID: envelope.serverID, target: envelope.target) {
            // The existing app mailbox retains cold-start taps until connection validation finishes.
            NotificationInbox.shared.receive(link, tapped: true)
            if let store, let router { Task { await store.processNotifications(router: router) } }
        } else if case .projectHome = envelope.target, UUID(uuidString: envelope.serverID) != nil {
            pendingHome = envelope; foreignHomeNoticeShown = false
            if let store { processPendingHome(store: store) }
            monitor.again() // 아직 열 수 없으면(연결 중 등) 열 수 있게 되는 때를 지켜본다.
        }
    }

    private func processPendingHome(store: AppStore) {
        guard let envelope = pendingHome, !openingHome, let router, let serverID = store.serverID,
              store.connectionStatus == .connected, !store.isRevalidating else { return }
        guard serverID.lowercased() == envelope.serverID.lowercased() else {
            if !foreignHomeNoticeShown { router.navigationNotice = String(localized: "이 알림의 Mac에 연결해 주세요."); foreignHomeNoticeShown = true }
            return
        }
        pendingHome = nil; openingHome = true
        Task {
            defer {
                openingHome = false
                if pendingHome != nil { monitor.again() } // 여는 동안 또 누른 알림
            }
            guard case .projectHome(let project) = envelope.target, let api = store.api else { return }
            let generation = store.writeNamespace, revision = router.navigationRevision, reset = router.projectResetRevision
            do {
                let context = try await api.notificationContext(target: envelope.target)
                guard store.writeNamespace == generation, store.api === api, store.serverID?.lowercased() == envelope.serverID.lowercased(),
                      router.navigationRevision == revision else { return }
                guard context.state?.project.id == project, context.state?.project.archived == false else {
                    router.navigationNotice = String(localized: "알림의 프로젝트가 없거나 보관되었습니다."); return
                }
                let changed = store.selectedProjectID != project
                await store.selectProject(id: project)
                guard store.writeNamespace == generation, store.serverID?.lowercased() == envelope.serverID.lowercased(), store.selectedProjectID == project,
                      router.navigationRevision == revision else { return }
                router.applyNotification(NotificationRoute(target: envelope.target), afterProjectChange: changed, resetRevision: reset)
            } catch {
                if store.writeNamespace == generation, router.navigationRevision == revision {
                    router.navigationNotice = friendlyLoadError(error, what: "알림의 프로젝트", verb: "열지")
                }
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        if notification.request.content.userInfo[Self.noticeKey] != nil {
            // The strip in the main window says the same; a banner on top of it would only repeat it.
            return await MainActor.run { self.enabled && !self.mainWindowInFront ? [.banner, .sound] : [] }
        }
        let quiet = notification.request.content.interruptionLevel == .passive
        guard let data = notification.request.content.userInfo["iamceoMac"] as? Data,
              let envelope = try? JSONDecoder().decode(MacNotificationEnvelope.self, from: data) else { return [] }
        return await MainActor.run {
            guard self.enabled, self.store?.serverID == envelope.serverID else { return [] }
            return self.isTargetVisible(envelope.target) ? [] : quiet ? [.list] : [.banner, .sound]
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let envelope = (response.notification.request.content.userInfo["iamceoMac"] as? Data)
            .flatMap { try? JSONDecoder().decode(MacNotificationEnvelope.self, from: $0) }
        let notice = response.notification.request.content.userInfo[Self.noticeKey] as? String
        completionHandler()
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier, let envelope {
            Task { @MainActor in self.receiveTap(envelope) }
        } else if response.actionIdentifier == UNNotificationDefaultActionIdentifier, let notice, notice.contains(":cli_update:") {
            // 0.2.11: CLI 새 판 알림은 설정 › AI 모델의 AI 계정을 연다.
            // 알림 id(<서버>:cli_update:<cli>:<판>)의 CLI 확인 창까지 띄운다(올릴 수 있을 때).
            let parts = notice.components(separatedBy: ":")
            let cli = parts.count >= 4 ? parts[parts.count - 2] : nil
            Task { @MainActor in
                NSApp.activate(ignoringOtherApps: true)
                SettingsNavigation.shared.requestUpdate(cli: cli)
                // 설정 창은 주 창이 연다. 닫혀 있으면 주 창부터 연다.
                if MainWindowOpener.shared.window == nil { self.router?.showMainWindow() }
                self.router?.showSettings = true
            }
        }
    }
}
#endif
