import Foundation

// 0.3.4: 위젯과 실시간 표시에 넘길 것, 그리고 그것을 눌렀을 때 갈 화면.

extension AppStore {
    /// 확장이 읽을 접속 정보. 푸시는 서버가 직접 보낼 수 있고(glancePush) 이 앱의 환경을 알 때만 싣는다.
    static func glanceAccess(endpoint: String, code: String, language: AppLanguage, glancePush: Bool, installationID: String?, environment: PushEnvironment) -> GlanceAccess {
        let push = glancePush && [.sandbox, .production].contains(environment)
            ? installationID.map { GlancePushIdentity(installationID: $0, environment: environment.rawValue) } : nil
        return GlanceAccess(endpoint: endpoint, code: code, language: language == .en ? .en : .ko, push: push)
    }

    /// 연결됐거나 서버가 할 수 있는 일을 알게 됐다.
    func syncGlance() {
        guard let glance, !isDemo else { return }
        ProjectNameKeeper.shared?.follow(self)
        guard api != nil, capabilitiesLoaded, !capabilityProbeFailed, let credentials = connectedCredentials else { return }
        glance.connected(Self.glanceAccess(endpoint: credentials.endpoint, code: credentials.code, language: .current, glancePush: serverGlancePush,
                                           installationID: pushNotifications?.installationID, environment: glanceEnvironment),
                         serverID: serverID, supported: serverGlance)
    }
    /// 이 주소의 연결을 지웠다. 알림 확장이 읽던 그 서버의 프로젝트 이름도 지운다.
    func forgetProjectNames(for endpoint: String, keeper: ProjectNameKeeper? = ProjectNameKeeper.shared) {
        guard let keeper, !isDemo, let address = (try? ServerEndpoint(endpoint))?.url.absoluteString else { return }
        for (serverID, known) in knownServerEndpoints where known == address { keeper.forget(serverID: serverID); noticePreview?.forget(serverID: serverID) }
    }

    /// 0.4.0: 알림에 비서 글의 앞부분을 보이는 설정이 쓸 연결. 아직 붙지 않았으면 nil.
    var noticePreviewLink: NoticePreviewService.Link? {
        guard let api, let serverID, let credentials = connectedCredentials, let device = pushNotifications?.installationID else { return nil }
        return NoticePreviewService.Link(serverID: serverID, endpoint: credentials.endpoint, device: device, keys: api)
    }
    /// 켠 iPhone 이면 이 서버에 열쇠를 맞춰 둔다. 서버가 무엇을 할 수 있는지 모르는 동안에는 건드리지 않는다.
    func syncNoticePreview() async {
        guard let noticePreview, noticePreview.isOn, !isDemo, capabilitiesLoaded, !capabilityProbeFailed else { return }
        await noticePreview.settle(noticePreviewLink, supported: serverNoticePreview)
    }
    private var glanceEnvironment: PushEnvironment {
        PushNotificationService.environment(infoValue: Bundle.main.object(forInfoDictionaryKey: "IAMCEOPushEnvironment") as? String)
    }

    /// 위젯을 다시 읽힐 만한 일 상태(숫자만. 이름이나 글은 보지 않는다).
    var glanceSignature: String {
        projects.map { "\($0.id):\($0.workingCount):\($0.subagentWorkingCount):\($0.decisionCount):\($0.blockedCount):\($0.errorCount)" }.joined(separator: "|")
    }

    /// 답할 것이 있는 프로젝트: 보던 프로젝트가 먼저, 아니면 목록에서 처음 나오는 것. 없으면 nil(보던 결재함을 그대로 연다).
    static func glanceInboxProject(_ projects: [ProjectSummary], selected: String?) -> String? {
        let waiting = projects.filter { $0.decisionCount > 0 }
        let needing = waiting.isEmpty ? projects.filter { InboxHomePolicy.projectCount($0) > 0 } : waiting
        return needing.first { $0.id == selected }?.id ?? needing.first?.id
    }

    /// 위젯을 눌렀다. 연결 전이면 화면만 먼저 옮기고, 연결되어 프로젝트가 열리면 한 번 더 맞춘다(연결이 지난 화면을 되살린다).
    func openPendingGlance(router: Router) async {
        guard let destination = pendingGlance, !isDemo else { return }
        guard api != nil, connectionStatus == .connected, let selected = selectedProjectID, state?.project.id == selected else {
            // 적던 시트가 있으면 연결된 뒤에 묻고 옮긴다.
            if bootstrap != nil, !router.holdsSheet { router.closeSheets(); router.go(destination.screen(panels: router.panels)) }
            return
        }
        pendingGlance = nil
        guard await router.clearCover(), api != nil, let selected = selectedProjectID else { return }
        let reset = router.projectResetRevision
        let project = destination == .inbox ? Self.glanceInboxProject(projects, selected: selected) : nil
        let changes = project.map { $0 != selected || isArchive } ?? false
        router.closeSheets()
        if changes, let project { await selectProject(id: project) }
        var route = NotificationRoute(target: .home)
        route.screen = destination.screen(panels: panelDesk && !router.usesPhoneNavigation)
        router.applyNotification(route, afterProjectChange: changes, resetRevision: reset)
        if destination == .host { router.hostDetailRequested = hostStatusSupported == true }
    }
}

private extension GlanceDestination {
    /// 한도와 Mac 의 값은 홈의 '메인 컴퓨터'에, Mac 의 세 칸에서는 현황 칸에 있다.
    func screen(panels: Bool) -> Destination { switch self { case .inbox: .inbox; case .chat: .chat; case .host: panels ? .team : .home } }
}
