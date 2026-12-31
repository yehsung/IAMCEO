import Foundation

// 0.3.0 비서 모드(앱 최소, 명세 4장 A1~A7). 켠 프로젝트에서 대표 글은 비서가 받고(받는 이 없이 보낸다), 총괄은 PM 이 되어
// '팀 소식' 칸(Message.channel 'team')에 쓴다. 대표가 PM·팀장을 골라 보낸 글(비상구)도 서버가 'team' 으로 적어 팀 소식 칸에 보인다.
// 대화 탭은 '비서'(기본 칸, scope owner)·'팀 소식'(scope team, 입력칸은 접어 두는 비상구)·팀장 칩(지금 그대로, 비상구) 셋이다. 모드는 AppStore.projectSecretary(= state.project.secretaryMode) 하나로 가른다.
// nil 이면(모드 꺼짐·옛 서버) 모든 화면과 동작이 지금 그대로다.
/// 0.4.0: 비서 틀(아잉이 대화가 첫 화면)로 보이는 상대. 비서 모드 프로젝트의 비서이거나, 비서처럼 쓰는 본사의 AI 다.
/// PM·팀 소식·요청 기록이 있는지는 이 값이 아니라 projectSecretary 로 가른다(본사에는 없다).
struct SecretaryFront: Equatable {
    let memberID: String?
    let character: SecretaryCharacter
    let isHq: Bool
}

extension AppStore {
    /// 비서 틀로 보일 상대. 비서 모드가 꺼진 프로젝트, 옛 서버의 본사는 nil 이고 그 화면은 지금 그대로다.
    var secretaryFront: SecretaryFront? {
        if let mode = projectSecretary { return SecretaryFront(memberID: mode.memberId, character: SecretaryCharacter(server: mode.character), isHq: false) }
        guard showsHqFront, let hq = projectHqSecretary else { return nil }
        return SecretaryFront(memberID: hq.memberId, character: SecretaryCharacter(server: hq.character), isHq: true)
    }
    /// 비서 틀의 본사인가. 팀 탭·팀 소식이 없고 결재와 진행을 모두 본사 대화에서 본다.
    var isHqFront: Bool { secretaryFront?.isHq == true }
    /// 그 프로젝트가 비서 틀의 본사인가. 상태를 받기 전에는 목록의 값으로 안다(바꾸는 동안 탭이 다섯에서 넷으로 깜박이지 않게).
    func isHqFront(project id: String?) -> Bool {
        guard let id else { return false }
        return stateProjectID == id ? isHqFront : showsHqFront && projects.first { $0.id == id }?.hqSecretary != nil
    }
    /// 비서 틀에서 말하는 직원의 종류: 본사는 본사 AI, 나머지는 비서.
    private var frontKind: String { isHqFront ? "root" : "secretary" }
    /// 비서 틀에서 말하는 직원. 서버가 준 memberId 가 먼저다. 비서 틀이 아니면 nil.
    var secretaryMember: Member? {
        guard let front = secretaryFront else { return nil }
        if let id = front.memberID, let member = members.first(where: { $0.id == id }) { return member }
        let kind = frontKind
        return members.first { $0.kind == kind }
    }
    /// 비서 모드의 PM(팀 소식 칸의 받는 이) id. 모드가 꺼졌으면 nil.
    var secretaryPMID: String? { projectSecretary.flatMap { ChatHistoryKey.secretaryPM($0, members: members) } }
    /// 받는 이를 고르지 않은 글을 받는 직원: 모드에서는 비서, 아니면 총괄(본사 AI).
    var frontMember: Member? {
        if secretaryFront != nil { return secretaryMember }
        return members.first { $0.kind == "conductor" || $0.kind == "root" }
    }
    /// 이 받는 이가 팀 소식 칸(PM 에게 직접 말하기, 비상구)인가. 모드가 꺼졌으면 늘 false.
    func isTeamTarget(_ target: String?) -> Bool {
        guard let target, let pm = secretaryPMID else { return false }
        return target.utf8.elementsEqual(pm.utf8)
    }
    /// 대화 탭 밖의 입력칸이 쓸 받는 이. 대화 탭에 팀 소식 칸이 골라져 있어도 다른 탭의 입력칸은 비서에게 보낸다
    /// (PM 에게 직접 말하기는 팀 소식 칸에서 펼쳐야 열린다). 모드가 꺼졌으면 그대로다.
    func dockTarget(_ chatTarget: String?) -> String? { isTeamTarget(chatTarget) ? nil : chatTarget }
    /// 직원의 대화를 열 때의 받는 이: 팀장은 그 팀장, 모드의 PM 은 팀 소식 칸, 그 밖(총괄·본사 AI·비서)은 기본 칸(nil).
    func chatTarget(forMember member: Member?) -> String? {
        guard let member else { return nil }
        if member.kind == "worker" { return member.id }
        return isTeamTarget(member.id) ? member.id : nil
    }
    /// 0.3.4: 비서 대화를 메인으로 두는가(비서 모드 프로젝트와 0.4.0 비서처럼 쓰는 본사, 보관함 아님). 프로젝트를 바꾸는 동안에는 목록의 표시를 따라 뼈대가 깜박이지 않게 한다.
    var chatFirst: Bool {
        guard !isArchive, let id = selectedProjectID else { return false }
        if stateProjectID == id { return secretaryFront != nil }
        return projects.first { $0.id == id }.map { opensInChat($0) } ?? false
    }
    /// 목록의 한 프로젝트가 비서 틀로 열리는가.
    func opensInChat(_ project: ProjectSummary) -> Bool {
        project.secretaryMode == true || showsHqFront && project.hqSecretary != nil
    }
    /// 비서 틀(iPhone 과 Mac 의 세 칸): 대표의 할 일이 결재함에 결재와 함께 있는가. 옛 화면에서는 홈이다.
    var todosInInbox: Bool { chatFirst }
    /// 목록의 한 프로젝트의 할 일이 있는 화면(고르기 전에 이름을 적을 때).
    func todoPlace(in projectID: String) -> Destination {
        projects.contains { $0.id == projectID && opensInChat($0) } ? .inbox : .home
    }
    /// 결재 말고 대표를 기다리는 것이 있는가(결재함의 '할 일' 묶음에 접힌 것 말고 보일 것이 있다).
    var hasOwnerTodos: Bool { statusBadge > 0 || deliveryNotices?.reportNotices?.isEmpty == false }
    /// '팀 화면으로' 단추의 이름과 가는 곳. 본사의 비서 틀에는 팀 탭이 없어, 본사 AI 의 상세로 가는 줄이 있는 상태로 보낸다.
    /// Mac 의 세 칸에서는 본사든 아니든 팀 칸이다. iPhone 비서 틀에서는 .home 이 상태이고, 세 칸에서는 .home 이 비서 칸이다.
    var teamLink: (title: String, destination: Destination) {
        if panelDesk { return (String(localized: "팀으로"), .team) }
        return isHqFront ? (String(localized: "상태로"), .home) : (String(localized: "팀 화면으로"), .team)
    }
    /// 0.3.4: 기다리는 결재(오래된 것부터).
    var openDecisions: [Decision] {
        decisions.filter { $0.status == "open" }.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }
    /// 0.3.4: 그 결재를 대표에게 전한 가장 최근 비서 글(비서 대화의 글만).
    /// `hq` 면 본사 AI 의 글에서 찾는다.
    nonisolated static func decisionMessage(_ id: String, in messages: [Message], members: [Member], hq: Bool = false) -> Message? {
        let secretaries = Set(members.filter { $0.kind == (hq ? "root" : "secretary") }.map(\.id))
        return messages.last { $0.decisionId == id && !$0.isTeamChannel && isSecretaryMessage($0, secretaryIDs: secretaries, members: members) }
    }

    /// 직급 이름. 모드의 총괄은 'PM', 비서는 '비서'다.
    func rankTitle(_ member: Member) -> String { rankName(member.kind, pm: projectSecretary != nil) }

    /// 같은 프로젝트의 상태가 바뀐 뒤 부른다. 팀 소식 칸(받는 이 = 앞의 PM `old`)에 있던 창은
    /// 모드가 꺼졌으면(Project.secretary 가 빠지거나 enabled false) 프로젝트 대화(nil)로, PM 이 바뀌었으면 새 PM 의 팀 소식 칸으로 옮긴다.
    /// 그대로 두면 입력칸이 앞의 PM id 로 보내, 모드가 꺼진 서버는 그 글을 '[대표 직접]' 총괄 글로 처리한다.
    /// 모드가 켜진 채 PM 이 잠시 명부에서 빠진 때(앞 PM 이 닫히고 새 PM 을 띄우는 중)는 옮기지 않고 앞 PM 을 기억해 둔다(parkedTeamPM):
    /// 다음 갱신의 `old` 가 그것이라, 새 PM 이 보이면 그 칸을 새 PM 으로 옮긴다(PM 이 없는 사이를 지나도 칸이 앞 PM id 에 남지 않는다).
    func retargetTeamThread(from old: String) {
        let next: String?
        if projectSecretary == nil { next = nil }
        else if let pm = secretaryPMID { next = pm }
        else {
            parkedTeamPM = stateProjectID.map { (projectID: $0, pmID: old) }
            return
        }
        parkedTeamPM = nil
        guard next.map({ $0.utf8.elementsEqual(old.utf8) }) != true else { return }
        for item in routers {
            guard let router = item.value, router.chatTarget.map({ $0.utf8.elementsEqual(old.utf8) }) == true else { continue }
            // 받는 이가 바뀌면 Router 가 펼친 'PM에게 직접 말하기' 입력칸도 접는다(chatTarget didSet).
            router.chatTarget = next
        }
    }
}

// MARK: - 0.3.1 비서 대화 경험(명세 §5 A1·A5·A6·A13)
extension AppStore {
    /// 비서 모드의 PM(총괄)인가. 모드가 꺼졌으면 늘 false.
    func isSecretaryPM(_ member: Member) -> Bool {
        guard let pm = secretaryPMID else { return false }
        return member.id.utf8.elementsEqual(pm.utf8)
    }
    /// A13: 화면에 보일 직원 이름. 비서 모드의 PM 은 'PM'(저장된 이름 '학습 웹 총괄'은 그대로 두고 화면에서만), 비서는 '아잉이', 그 밖은 저장된 이름.
    func displayName(_ member: Member) -> String {
        if secretaryFront != nil, member.kind == frontKind { return SecretaryCharacter.name }
        return isSecretaryPM(member) ? rankTitle(member) : member.name
    }
    /// A13: 대화 카드의 보낸 이. 비서 모드의 팀 소식 칸(channel 'team')에 PM 이 쓴 글만 'PM'. 모드를 켜기 전의 총괄 글(채널 없음)은 그 이름 그대로다. 비서가 쓴 글은 '아잉이'.
    func senderName(_ message: Message) -> String {
        if secretaryFront != nil, Self.isSecretaryMessage(message, secretaryIDs: secretaryMemberIDs, members: members) { return SecretaryCharacter.name }
        guard projectSecretary != nil, message.isTeamChannel, let id = message.memberId, let pm = secretaryPMID,
              id.utf8.elementsEqual(pm.utf8) else { return message.who }
        return rankName("conductor", pm: true)
    }
    /// A13: 결재 카드의 물은 이. 비서 모드에서 PM 이 물은 결재는 'PM'. 사이트 로그인과 GitHub 연결은 누가 요청했는지 보이지 않고 그 자리에 무엇인지를 적는다.
    func askerName(_ decision: Decision) -> String {
        if decision.siteLogin != nil { return String(localized: "사이트 로그인") }
        if decision.githubConnect != nil { return String(localized: "GitHub 연결") }
        guard projectSecretary != nil, let id = decision.memberId, let pm = secretaryPMID, id.utf8.elementsEqual(pm.utf8) else { return decision.who }
        return rankName("conductor", pm: true)
    }
    /// 답을 받는 이를 말하는 글('…의 CLI가 받았습니다')에 쓰는 이름.
    func answerReceiver(_ decision: Decision) -> String {
        let name = decision.isSignIn ? "" : askerName(decision)
        return name.isEmpty ? String(localized: "담당자") : name
    }
    /// 대화 맨 아래 답 줄의 받는 이 이름(chatReplyName). 비서 모드의 PM 은 'PM'('PM이 답을 쓰는 중…').
    func replyName(_ member: Member) -> String {
        if secretaryFront != nil, member.kind == frontKind { return SecretaryCharacter.name }
        return isSecretaryPM(member) ? rankTitle(member) : chatReplyName(member)
    }

    /// 비서(kind secretary)의 id. 모드를 켜고 끄며 바뀐 앞 비서도 명부에 있으면 들어간다.
    /// 본사의 비서 틀에서는 본사 AI 의 id 다.
    var secretaryMemberIDs: Set<String> {
        let kind = frontKind
        return Set(members.filter { $0.kind == kind }.map(\.id))
    }
    /// A1: 비서 칸에서 받은 말풍선으로 그릴 글인가(비서가 쓴 글). 내 글·서버 시스템 글·모드 전 총괄 보고는 아니다.
    /// 명부에서 빠진 앞 비서의 글은 서버가 붙인 이름(SecretaryName)으로 안다.
    nonisolated static func isSecretaryMessage(_ message: Message, secretaryIDs: Set<String>, members: [Member]) -> Bool {
        guard !message.mine, message.kind != "시스템", let id = message.memberId else { return false }
        if secretaryIDs.contains(id) { return true }
        guard !members.contains(where: { $0.id.utf8.elementsEqual(id.utf8) }) else { return false }
        return SecretaryName.isGiven(message.who)
    }

    /// A6: 비서가 아직 준비 중인가(띄우기 전이거나 세션을 여는 중).
    var secretaryPreparing: Bool {
        guard let front = secretaryFront else { return false }
        // 0.4.0: 서버가 형편을 알려 주면 그 말이 먼저다. 로그인이 필요하거나 시작하지 못한 것은 준비 중이 아니다.
        if let setup = secretarySetup { return setup.state == .starting }
        // 본사 AI 는 첫 글을 보낼 때 만들어진다: 아직 없는 것은 준비 중이 아니다.
        guard let secretary = secretaryMember else { return !front.isHq }
        return ["starting", "starting_unknown", "reconnecting"].contains(secretary.lifecycleState?.phase ?? "")
    }
    /// A6: 비서 칸 머리의 상태 줄('요청 2건 진행 중 · 막힘 1 · 결재 1' / '대기 중' / '비서 준비 중').
    /// 모드가 꺼졌거나, 옛 서버(capabilities.secretaryChat 없음)거나, 보관한 대화면 nil(줄이 없다).
    var secretaryHeadline: String? {
        guard serverSecretaryChat, projectSecretary != nil, !isArchive else { return nil }
        if let setup = secretarySetup, setup.blocks { return SecretarySetupText.title(setup) }
        // iPhone 은 바로 옆에 '결재 N' 단추가 있어 상태 줄에서는 뺀다(같은 말을 두 번 하지 않는다).
        let open = isMac ? decisions.filter { $0.status == "open" }.count : 0
        return SecretaryHeadline.text(summary: requestSummary, openDecisions: open, preparing: secretaryPreparing)
    }
    /// 0.3.4: 비서 칸 머리의 아잉이 표정과 움직임. 비서가 답을 만드는 동안 숨 쉬고, 멈췄거나 막혔으면 걱정하는 얼굴이다.
    var secretaryLook: (mood: SecretaryCharacter.Mood, lively: Bool) {
        if secretarySetup?.blocks == true { return (.worried, false) }
        // 0.5.0: 사용 한도에 걸린 비서는 명부에서 오류로 온다. 고장이 아니라 기다리는 중이라, 상태 글과 같이 걱정하는 얼굴을 하지 않는다.
        if let ai = secretaryAiSwitch, [.asking, .waiting].contains(ai.state) { return (.calm, false) }
        guard let secretary = secretaryMember else { return (.calm, false) }
        return (["error", "blocked"].contains(secretary.status) ? .worried : .calm, secretary.status == "working")
    }
    /// 그 받는 이(대화 탭의 chatTarget)가 비서 칸(대표 대화)인가. 비서 틀이 아니면 false.
    /// 본사의 쪽 기록 범위는 지금처럼 프로젝트 대화(.project)이고 그리는 모양만 비서 칸이다.
    func isSecretaryThread(_ target: String?) -> Bool {
        guard let front = secretaryFront else { return false }
        return ChatHistoryKey.normalizedScope(targetMemberID: target, members: members, secretary: projectSecretary) == (front.isHq ? .project : .owner)
    }
}

/// A6: 머리 상태 줄 문구. 서버 요약(Project.secretary.requests: 절마다의 줄 수, 옛 서버면 열린 요청·막힌 요청의 수)과 열린 결재 수로 만든다. 앱은 다시 세지 않는다.
enum SecretaryHeadline {
    static func text(summary: OwnerRequestSummary?, openDecisions: Int, preparing: Bool) -> String {
        if preparing { return String(localized: "비서 준비 중") }
        let blocked = summary?.blockedLines ?? 0, going = summary?.lines?.going
        // 열린 수에는 막힌 요청도 들어 있다(서버 OwnerRequestSummary).
        let working = max(0, going ?? (summary?.open ?? 0) - blocked)
        var parts: [String] = []
        if working > 0 { parts.append(going == nil ? String(localized: "요청 \(working)건 진행 중") : String(localized: "진행 중 \(working)")) }
        if blocked > 0 { parts.append(working > 0 || going != nil ? String(localized: "막힘 \(blocked)") : String(localized: "요청 막힘 \(blocked)")) }
        if openDecisions > 0 { parts.append(String(localized: "결재 \(openDecisions)")) }
        return parts.isEmpty ? String(localized: "대기 중") : parts.joined(separator: " · ")
    }
}

/// A5: 빠른 답 단추. 가장 최근 비서 글에 choices 가 있고 그 뒤 대표 글이 없을 때만(시스템 글은 건너뛴다). 2~3개, 빈 것은 뺀다.
enum SecretaryQuickReplies {
    static let limit = 3
    static func choices(_ messages: [Message], isSecretary: (Message) -> Bool) -> (messageID: String, choices: [String])? {
        for message in messages.reversed() {
            if message.mine { return nil }
            // AI 가 바뀌었다는 글은 답이 아니다: 그 앞에서 물은 빠른 답을 가리지 않는다.
            guard isSecretary(message), message.secretaryAi == nil else { continue }
            let picks = (message.choices ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            guard !picks.isEmpty else { return nil }
            var seen = Set<String>()
            return (message.id, Array(picks.filter { seen.insert($0).inserted }.prefix(limit)))
        }
        return nil
    }
}

/// 팀 소식 칸의 접힌 입력칸을 펼 때 쓰는 문구 한곳.
enum SecretaryText {
    /// 'PM에게 직접 말하기'(비상구).
    static var pmDirect: String { String(localized: "PM에게 직접 말하기") }
    /// 대화 탭의 '팀 소식' 칸 이름.
    static var teamNews: String { String(localized: "팀 소식") }
}
