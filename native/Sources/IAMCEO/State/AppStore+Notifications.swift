import Foundation

// AppStore 의 알림 이동: 창(장면)마다의 Router 등록, 이 서버의 알림 연결(serverId·푸시 호스트), 알림을 눌렀을 때
// 그 서버·프로젝트·항목이 아직 맞는지 확인한 뒤 화면을 옮기는 일. 한 알림은 먼저 꺼낸 창 하나만 연다.

@MainActor final class WeakRouter {
    weak var value: Router?
    init(_ value: Router) { self.value = value }
}

extension AppStore {
    /// Scene owners register their local Router; the AppStore and mailbox remain app-scoped.
    func registerRouter(_ router: Router) {
        routers.removeAll { $0.value == nil }
        router.store = self
        NotificationInbox.shared.showsBanner = { [weak self] in self?.showsForegroundBanner($0) ?? false }
        if !routers.contains(where: { $0.value === router }) {
            routers.append(WeakRouter(router))
            router.destinationChanged = { [weak self] destination in self?.saveNavigation(destination: destination) }
            router.panelChanged = { [weak self] panel, open in self?.saveNavigation(panel: panel, panelOpen: open) }
            if bootstrap != nil, !isDemo {
                let saved = navigationDefaults?.dictionary(forKey: navigationKey)?["destination"] as? String
                if let saved = saved.flatMap(Destination.init(rawValue:)) { router.restoreDestination(saved) }
                restorePanel(of: router, project: selectedProjectID)
            }
        }
    }

    /// 0.3.4: 앱을 켜 둔 동안 온 비서의 글 알림을 배너로 보일지. 그 비서 대화를 보고 있으면 화면에 글이 바로 뜨므로 보이지 않는다.
    /// 비서 모드 프로젝트(와 비서처럼 쓰는 본사)에서 대화로 가는 알림은 비서의 글뿐이다(팀 소식은 서버가 알리지 않는다). 그 밖의 알림은 예전처럼 조용히 새로 고치기만 한다.
    func showsForegroundBanner(_ link: NotificationLink) -> Bool {
        guard link.serverID == serverID, case .chat(let project, _, _, _) = link.target else { return false }
        guard link.kind == "secretary_reply" || projects.first(where: { $0.id == project }).map({ opensInChat($0) }) == true else { return false }
        return !(foreground && project == selectedProjectID && !isArchive && historyVisible && isSecretaryThread(historyTarget))
    }

    func clearHostNavigation() {
        serverID = nil; pushConnectionError = nil; pendingNotification = nil; notificationNotice = nil
        leaveNotificationAnchor()
        for router in routers { router.value?.resetForConnectionChange() }
    }

    func leaveNotificationAnchor() {
        notificationMessages = []; notificationMessageID = nil; notificationScope = nil
    }

    func beginPushLogout() {
        guard let pushNotifications, pushSettings.host != nil, pushLogoutTask == nil else {
            if pushNotifications == nil { pushSettings.setHost(nil) }
            return
        }
        // Keep the old client only for this revocation. Its persisted failure marker survives logout.
        pushLogoutTask = Task {
            await pushNotifications.revoke()
            pushNotifications.setHost(nil)
        }
    }

    /// Read-only discovery is independent of capabilities and never asks for OS permission.
    func refreshPushConnection() async {
        guard !isDemo, foreground, connectionStatus == .connected, let api, let credentials = connectedCredentials,
              let validated = try? ServerEndpoint(credentials.endpoint) else { return }
        let epoch = generation, phase = foregroundGeneration
        await pushLogoutTask?.value
        guard epoch == generation, phase == foregroundGeneration, foreground else { return }
        pushLogoutTask = nil
        do {
            let status = try await api.pushStatus()
            guard epoch == generation, phase == foregroundGeneration, foreground else { return }
            guard status.serverId.utf8.count == 36, UUID(uuidString: status.serverId) != nil else { throw SubmissionError.mismatchedResult }
            pushConnectionError = status.supported ? nil : .unsupported
            let id = status.serverId.lowercased()
            if serverID != id || pushSettings.host == nil {
                if serverID != nil, serverID != id {
                    // Another server now answers at this address: what was chosen and offered belonged to the old one.
                    permissionChosenNamespace = nil; permissionChoiceOffered = nil
                    pendingNotification = nil; leaveNotificationAnchor()
                    for router in routers { router.value?.resetForConnectionChange() }
                }
                serverID = id
                let host = PushHostContext(serverID: id, endpoint: validated, service: api)
                if let pushNotifications { pushNotifications.setHost(host) } else { pushSettings.setHost(host) }
            }
            try saveJournal {
                if $0.serverEndpoints == nil { $0.serverEndpoints = [:] }
                $0.serverEndpoints?[id] = validated.url.absoluteString
            }
            pushRetryAttempt = 0
            pushRetryTask?.cancel(); pushRetryTask = nil
            syncGlance()
            pushNotifications?.onRegistered = { [weak self] in Task { await self?.syncNoticePreview() } }
            await pushNotifications?.foreground()
            await syncNoticePreview()
        } catch {
            guard epoch == generation, phase == foregroundGeneration else { return }
            // Unsupported or unhealthy push is not a failure of the application connection.
            if (error as? APIError)?.status == 401 { handle(error) }
            else if let error = error as? APIError, [404, 501].contains(error.status) { pushConnectionError = .unsupported }
            else if error is SubmissionError || error is DecodingError { pushConnectionError = .invalidResponse }
            else {
                pushConnectionError = .requestFailed((error as? APIError)?.status ?? 0)
                schedulePushRetry(error)
            }
        }
    }

    /// 이 조회가 일시적으로 실패하면 serverID가 비어 알림 이동과 푸시 등록이 멈춘다. 몇 번만 다시 묻는다.
    private func schedulePushRetry(_ error: Error) {
        guard foreground, api != nil, pushRetryTask == nil, pushRetryAttempt < 3,
              error is URLError || ((error as? APIError)?.status ?? 0) >= 500 else { return }
        let delay: Duration = [.seconds(5), .seconds(15), .seconds(60)][pushRetryAttempt]
        pushRetryAttempt += 1
        let epoch = generation, phase = foregroundGeneration
        pushRetryTask = Task { [weak self, syncClock] in
            do { try await syncClock.sleep(for: delay) } catch { return }
            guard let self, !Task.isCancelled, epoch == generation, phase == foregroundGeneration, foreground else { return }
            pushRetryTask = nil
            await refreshPushConnection()
        }
    }

    /// 0.3.4: 알림을 확인하는 동안 먼저 보일 화면을 고른다(비서 모드 프로젝트의 결재면 결재함을 잠깐 비추지 않는다).
    private func opensDecisionInChat(_ target: PushTarget) -> Bool {
        guard case .inbox(let project, _) = target else { return false }
        return project == selectedProjectID ? chatFirst : projects.first { $0.id == project }.map { opensInChat($0) } ?? false
    }
    /// 0.4.0: 팀 탭이 없는 본사(비서 틀)의 직원 알림인가. 그 상세를 대화 위에 연다.
    private func opensMemberInChat(_ target: PushTarget) -> Bool {
        guard case .team(let project, _) = target else { return false }
        return isHqFront(project: project)
    }

    /// Called by an active scene when the app mailbox changes or its connection becomes ready.
    /// Taking the link before the first await is the multi-window consumption token.
    func processNotifications(router: Router, inbox: NotificationInbox? = nil) async {
        let inbox = inbox ?? .shared
        registerRouter(router)
        // F1: 연결 전 마지막 상태를 보는 중이면 그 화면으로만 옮긴다(알림은 남겨 두고 연결되면 평소대로 연다).
        if lastSeen != nil, api == nil { peekNotificationInLastSeen(router: router, inbox: inbox); return }
        guard !isDemo, foreground, connectionStatus == .connected || connectionLost, let api, let serverID,
              !notificationFlight else { return }
        notificationFlight = true
        defer { notificationFlight = false }
        if let owner = pendingNotificationOwner, owner.router.value == nil || owner.router.value?.navigationRevision != owner.revision {
            pendingNotification = nil; pendingNotificationOwner = nil
        }
        if pendingNotification == nil { pendingNotification = inbox.consume(serverID: serverID) }
        guard let link = pendingNotification else {
            if notificationRefreshRevision != inbox.refreshRevision {
                notificationRefreshRevision = inbox.refreshRevision
                await enqueueRefresh(.all, immediate: true)
            }
            if let first = inbox.pending.first, first.serverID != serverID { notificationNotice = String(localized: "이 알림의 호스트에 연결해 주세요.") }
            return
        }
        guard link.serverID == serverID else { pendingNotification = nil; return }
        // 지금 보는 본사에는 팀 탭이 없다. 다른 프로젝트의 직원 알림이라도 확인하는 동안에는 대화를 비춘다: 없는 탭을 고르면 화면이 대화로 되돌리며
        // 열던 알림까지 취소한다. 프로젝트를 바꾼 뒤 그 팀 탭으로 간다.
        let opening = router.beginOpeningNotification(link.target, decisionInChat: !router.panels && opensDecisionInChat(link.target),
                                                      memberInChat: !router.panels && (opensMemberInChat(link.target) || isHqFront(project: selectedProjectID)))
        defer { router.finishOpeningNotification(opening) }
        let epoch = generation, projectEpoch = projectGeneration, phase = foregroundGeneration
        let navigation = router.navigationRevision, reset = router.projectResetRevision
        pendingNotificationOwner = (WeakRouter(router), navigation)
        func valid() -> Bool {
            !Task.isCancelled && epoch == generation && phase == foregroundGeneration && foreground
                && self.serverID == serverID && router.navigationRevision == navigation
        }
        do {
            async let hintedContext = api.notificationContext(target: link.target)
            let target: PushTarget
            if let eventID = link.eventID {
                let result = try await api.pushTarget(eventID: eventID)
                guard valid(), projectEpoch == projectGeneration else { pendingNotification = nil; return }
                guard result.serverId.lowercased() == serverID, result.eventId.lowercased() == eventID else { throw SubmissionError.mismatchedResult }
                target = result.target
            } else { target = link.target }
            var route = NotificationRoute(target: target)
            route.openRuntime = link.kind == "cli_update"
            route.updateCLI = link.kind == "cli_update" ? link.updateCLI : nil
            let projectID: String?
            switch target {
            case .home: projectID = nil
            case .projectHome(let project): projectID = project
            case .inbox(let project, _), .team(let project, _), .chat(let project, _, _, _): projectID = project
            case .unknown: throw SubmissionError.mismatchedResult
            }
            let context: NotificationContext
            if target == link.target { context = try await hintedContext }
            else {
                _ = try? await hintedContext
                context = try await api.notificationContext(target: target)
            }
            guard valid(), projectEpoch == projectGeneration else { pendingNotification = nil; return }
            let snapshot = context.state
            if let projectID {
                guard snapshot?.project.id == projectID, snapshot?.project.archived == false else {
                    throw APIError(status: 404, message: String(localized: "보관되었거나 없는 프로젝트입니다."))
                }
            }
            switch target {
            case .inbox(let project, let id):
                guard let decision = context.decision, decision.id == id, decision.projectId == project else { throw SubmissionError.mismatchedResult }
                if decision.status != "open" { route.notice = String(localized: "이미 처리된 결재입니다.") }
                // 0.3.4 비서 모드: 결재함으로 옮기지 않고 비서 대화에서 연다. 답하는 길이 다른 결재(사용 한도·도구 승인)는 결재함 그대로다.
                let hq = showsHqFront && snapshot?.project.hqSecretary != nil
                if let snapshot, snapshot.project.secretaryMode != nil || hq, decision.kind == nil {
                    route.chatMessageID = Self.decisionMessage(id, in: snapshot.messages, members: snapshot.members, hq: hq)?.id
                    route.decision = decision.status == "open" ? decision : nil
                    // 이미 답했고 전한 글도 없으면 대화에서 보일 것이 없다: 결재함의 기록으로.
                    route.decisionInChat = route.chatMessageID != nil || route.decision != nil
                }
            case .team(let project, let id):
                guard snapshot?.members.contains(where: { $0.id == id && $0.projectId == project }) == true else {
                    throw APIError(status: 404, message: String(localized: "팀원을 찾을 수 없습니다."))
                }
                route.memberInChat = showsHqFront && snapshot?.project.hqSecretary != nil
            case .chat(let project, _, let id, _):
                if context.missingReport { route.notice = String(localized: "보고를 찾을 수 없습니다.") }
                else {
                    guard context.messages.allSatisfy({ $0.projectId == project }), let anchor = context.messages.first(where: { $0.id == id }) else {
                        throw SubmissionError.mismatchedResult
                    }
                    let members = snapshot?.members ?? []
                    if let secretary = snapshot?.project.secretaryMode {
                        // 0.3.0 비서 모드: 그 글이 있는 칸(팀장 대화·팀 소식·비서 칸)으로 연다.
                        let scope = ChatHistoryKey.scope(for: anchor, members: members, secretary: secretary)
                        route.chatTarget = ChatHistoryKey.chatTarget(for: scope, members: members, secretary: secretary)
                    } else {
                        let targetID = anchor.targetMemberId ?? anchor.memberId
                        if case .member(let memberID) = ChatHistoryKey.normalizedScope(targetMemberID: targetID, members: members) {
                            route.chatTarget = memberID
                        }
                    }
                    route.chatMessageID = id
                }
            case .home, .projectHome, .unknown: break
            }
            guard valid(), projectEpoch == projectGeneration else { pendingNotification = nil; return }
            let changed = projectID != nil && (selectedProjectID != projectID || isArchive || state?.project.id != projectID)
            let selectedEpoch = changed ? UUID() : projectEpoch
            if changed, let projectID { await selectProject(id: projectID, archived: false, navigationToken: selectedEpoch) }
            guard valid(), selectedEpoch == projectGeneration,
                  projectID == nil || (selectedProjectID == projectID && !isArchive && state?.project.id == projectID && state?.project.archived == false) else {
                if !valid() { pendingNotification = nil }
                return
            }
            // 팀 칸이 없는 화면에서는 팀의 글을 한 장으로 연다. 그 앞뒤 글은 대화에 넣지 않는다.
            if case .chat = target, let id = route.chatMessageID, !(roomsHidden && route.chatTarget != nil) {
                notificationScope = ChatHistoryKey.normalizedScope(targetMemberID: route.chatTarget, members: snapshot?.members ?? [],
                                                                   secretary: snapshot?.project.secretaryMode)
                let scope = notificationScope ?? .project
                notificationMessages = context.messages.filter { scope.includes($0) }.sorted(by: ChatHistory.ordered)
                notificationMessageID = id
            }
            guard valid(), selectedEpoch == projectGeneration else { pendingNotification = nil; return }
            pendingNotification = nil; notificationNotice = route.notice
            router.applyNotification(route, afterProjectChange: changed, resetRevision: reset)
        } catch {
            guard epoch == generation else { return }
            if !valid() || projectEpoch != projectGeneration { pendingNotification = nil; return }
            if error is SubmissionError || error is DecodingError {
                pendingNotification = nil; notificationNotice = String(localized: "지원하지 않거나 올바르지 않은 알림 목적지입니다.")
            } else if let error = error as? APIError, [400, 401, 403, 404, 410, 422, 501].contains(error.status) {
                pendingNotification = nil
                notificationNotice = error.status == 404 ? String(localized: "알림의 항목이 없거나 프로젝트가 보관되었습니다.") : String(localized: "알림의 목적지를 열 수 없습니다.")
                if error.status == 401 { inbox.discardPending(); handle(error) }
            } else {
                notificationNotice = String(localized: "알림의 최신 상태를 확인하지 못했습니다. 연결 후 다시 확인합니다.")
            }
        }
    }
}
