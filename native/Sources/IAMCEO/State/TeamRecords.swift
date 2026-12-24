import Foundation

// 팀 소식 칸과 팀장마다의 대화방을 없앤 화면(서버가 지난 기록 찾기 capabilities.recall 을 켠 비서 모드 프로젝트).
// 대화 탭에는 비서 대화만 남고, 팀의 글은 한 장(RecordSourceSheet)과 팀장 상세의 '최근 보고'로 본다. 글은 하나도 지우지 않는다.
// 모든 화면은 AppStore.roomsHidden 하나만 본다. 꺼져 있으면 모든 화면과 동작이 앞 판 그대로다.
// 그때 Router.chatTarget(보는 칸)은 늘 nil(비서)이고, Mac 입력칸이 직접 보낼 사람은 Router.directTarget 이 따로 든다.
enum RoomsHidden {
    /// 숨기는 조건 한곳. 보관함과 본사(비서 모드 값이 없다)는 앞 판 그대로다.
    static func applies(secretaryMode: Bool, recall: Bool, archive: Bool) -> Bool { secretaryMode && recall && !archive }

    /// 화면이 믿을 recall 값: 이번 연결에서 답을 받았으면 그 답, 아니면 같은 서버가 마지막에 한 답(없으면 꺼짐).
    static func recall(answered: Bool?, remembered: Bool?) -> Bool { answered ?? remembered ?? false }

    /// 글 하나를 여는 자리.
    enum Place: Equatable {
        /// 비서 대화(글이 있으면 그 글로).
        case secretary(messageID: String?)
        /// 지금 화면 위의 한 장.
        case record(messageID: String)
        /// 팀장·PM 상세.
        case member(String)
        /// 명부에 없는 사람이고 글도 모른다.
        case team
    }
    /// 앞 판의 대화 칸(받는 이와 글)이 이제 어디인가. `inTeam` 은 그 글이 팀의 글인지(받아 두지 않아 모르면 nil).
    static func place(target: String?, messageID: String?, inTeam: Bool?, targetIsSecretary: Bool, onRoster: Bool) -> Place {
        if let messageID, inTeam == true { return .record(messageID: messageID) }
        guard let target, !targetIsSecretary else { return .secretary(messageID: messageID) }
        if let messageID { return inTeam == false ? .secretary(messageID: messageID) : .record(messageID: messageID) }
        return onRoster ? .member(target) : .team
    }
}

extension AppStore {
    /// 팀 소식 칸과 팀장 대화방을 없앤 화면인가.
    var roomsHidden: Bool { RoomsHidden.applies(secretaryMode: projectSecretary != nil, recall: serverFeatures.recall || recallMemory, archive: isArchive) }

    /// 비서 대화가 아닌 칸의 글인가(팀장이 쓰거나 받은 글, PM 의 팀 소식 글, 운영 시스템 글). 비서 모드가 아니면 늘 false.
    func isTeamRecord(_ message: Message) -> Bool {
        guard let mode = projectSecretary else { return false }
        return ChatHistoryKey.scope(for: message, members: members, secretary: mode) != .owner
    }
    func receivedMessage(_ id: String) -> Message? { messages.last { $0.id.utf8.elementsEqual(id.utf8) } }

    /// 대표가 비서를 거치지 않고 쓸 수 있는 사람인가(팀장과 PM).
    func takesDirectWords(_ id: String) -> Bool {
        isTeamTarget(id) && members.contains { $0.id == id } || members.contains { $0.id == id && $0.kind == "worker" }
    }

    /// 직접 보낸 말 가운데 전달하지 못했거나("failed") 보류된("held") 것이 있는 사람. 팀 소식 칸과 대화방의 표시를 팀 화면이 잇는다.
    var directWordProblems: [String: String] {
        var map: [String: String] = [:]
        for message in heldDeliveries { if let id = message.targetMemberId, takesDirectWords(id) { map[id] = "held" } }
        for message in failedDeliveries { if let id = message.targetMemberId, takesDirectWords(id) { map[id] = "failed" } }
        return map
    }
    /// 사람마다 받아 둔 가장 최근 보고(시스템 글과 대표 대화의 글은 뺀다).
    var lastReports: [String: Message] {
        var map: [String: Message] = [:]
        for message in messages where !message.mine && message.kind != "시스템" {
            if let id = message.memberId, isTeamRecord(message) { map[id] = message }
        }
        return map
    }

    // MARK: 서버별 기억

    private static let recallMemoryPrefix = "iamceo.recall.v1."
    private var recallMemoryKey: String? { writeNamespace == "unassigned" ? nil : Self.recallMemoryPrefix + writeNamespace }

    /// 이 서버가 지난 기록 찾기를 켰는지 정하고 기억한다. 서버가 정해진 뒤와 기능 조회가 끝날 때마다 부른다.
    /// 다시 붙는 동안 없앤 칸이 잠깐 나타났다 사라지지 않게, 답을 받기 전에는 같은 서버의 마지막 답을 쓴다.
    /// `answer` 는 이번 연결의 답(모르면 nil).
    func settleRecall(answer: Bool?) {
        guard let key = recallMemoryKey else { return }
        if let answer, let navigationDefaults, navigationDefaults.object(forKey: key) as? Bool != answer { navigationDefaults.set(answer, forKey: key) }
        let held = RoomsHidden.recall(answered: answer, remembered: navigationDefaults?.object(forKey: key) as? Bool ?? recallMemory)
        if recallMemory != held { recallMemory = held }
        settleRooms()
    }
    func forgetRecall() {
        if let key = recallMemoryKey { navigationDefaults?.removeObject(forKey: key) }
        recallMemory = false
    }

    /// 칸이 없어지거나 돌아온 순간, 그리고 명부가 바뀐 뒤에 창마다의 자리를 맞춘다.
    /// 없앤 화면에서는 팀 칸을 보던 창을 비서 대화로 돌리고, 직접 쓸 수 없게 된 사람(명부에서 빠짐, 바뀐 앞 PM)을 받는 이에서 뺀다.
    /// 쓰던 글은 받는 이마다 DraftStore 에 그대로 남는다.
    func settleRooms() {
        let hidden = roomsHidden
        for router in routers.compactMap({ $0.value }) {
            if hidden {
                if router.chatTarget != nil { router.chatTarget = nil }
                if let id = router.directTarget, !takesDirectWords(id) { router.directTarget = nil }
            } else if router.directTarget != nil { router.directTarget = nil }
        }
    }
}

extension Router {
    /// 팀장·PM 에게 직접 쓰기(없앤 화면). iPhone 은 그 상세를 열고 그 화면의 입력칸에, Mac 은 아래 입력칸의 받는 이로 두고 커서를 놓는다.
    func writeDirectly(to id: String) {
        guard let store, store.takesDirectWords(id) else { return }
        recordSource = nil; leaveRequestItems()
        guard usesPhoneNavigation else {
            // 세 칸에서 덮은 칸이면 커서 요청이 그 칸을 닫는다(SecretaryDesk). 나란히 있으면 상세는 그대로다.
            directTarget = id
            focusComposer &+= 1
            return
        }
        if phonePaths[destination]?.last == .member(id), aingStage == nil { dockFocus &+= 1; return }
        openPerson(id)
        let revision = projectResetRevision
        Task { [weak self] in
            // 상세가 밀려 들어온 뒤에야 그 화면의 입력칸이 있다. 아잉이 화면이 닫히는 동안에는 조금 더 기다린다.
            for _ in 0..<4 {
                do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
                guard let self, self.projectResetRevision == revision else { return }
                if self.phonePaths[self.destination]?.last == .member(id) { self.dockFocus &+= 1; return }
            }
        }
    }

    /// 팀장·PM 상세로. iPhone 에서 이미 그 상세를 보고 있으면(그 위의 터미널이나 아잉이 화면에서 왔다) 같은 화면을 한 겹 더 쌓지 않는다.
    private func openPerson(_ id: String) {
        if usesPhoneNavigation { move { self.showMember(id) } } else { openMember(id) }
    }

    /// 앞 판의 대화 칸으로 가던 길을 새 자리로 잇는다(openChat 이 부른다).
    func openHiddenRoom(_ target: String?, messageID: String?, store: AppStore) {
        let known = messageID.flatMap { store.receivedMessage($0) }
        let place = RoomsHidden.place(target: target, messageID: messageID, inTeam: known.map { store.isTeamRecord($0) },
                                      targetIsSecretary: store.isSecretaryThread(target), onRoster: target.map { id in store.members.contains { $0.id == id } } ?? false)
        switch place {
        case .secretary(let id): showSecretaryChat(messageID: id)
        case .record(let id):
            // 대화가 그 글을 찾다가 팀의 글임을 알았으면 찾기를 끝내고 읽던 자리로 둔다.
            if chatMessageID.map({ $0.utf8.elementsEqual(id.utf8) }) == true { chatMessageID = nil }
            showRecord(messageID: id)
        case .member(let id): openPerson(id)
        case .team: go(.team)
        }
    }

    /// 정정된 보고로 가기. 대화에서 그 글을 찾아가되, 받아 둔 팀 글이면 바로 한 장으로 연다.
    func openCorrection(_ id: String) {
        if let store, store.roomsHidden, let message = store.receivedMessage(id), store.isTeamRecord(message) { showRecord(messageID: id) }
        else { chatMessageID = id }
    }

    /// 팀 화면의 '최근 보고 보기': 받아 둔 보고가 있으면 그 보고, 없으면 그 사람의 상세.
    func openLastReport(of id: String) {
        if let report = store?.lastReports[id] { showRecord(messageID: report.id) } else { showMember(id) }
    }

    /// 글 하나를 지금 화면 위의 한 장으로 연다. 뒤 화면은 옮기지 않는다.
    func showRecord(messageID: String) {
        guard let project = store?.selectedProjectID, !messageID.isEmpty else { return }
        presentRecord(RecordSourceSelection(messageID: messageID, projectID: project, sources: [MessageSource(kind: .message, id: messageID, by: .team)], single: true))
    }
}
