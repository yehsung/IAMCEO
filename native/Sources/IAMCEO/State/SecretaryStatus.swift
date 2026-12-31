import Foundation

/// 0.3.4(대표 12-23): 머리의 아잉이 밑 한 줄. 어느 탭에서든 시킨 일이 지금 어떻게 되고 있는지 보인다.
/// 서버가 아는 사실(비서의 답 상태·팀장이 적은 '지금 하는 일'·결재·요청 수)만 옮긴다.
struct SecretaryStatus: Equatable {
    enum Kind: Equatable { case working, waitsForMe, stuck, idle }
    var kind: Kind
    var text: String
    /// 함께 일하는 다른 팀원 수('+2'). `countsTasks` 면 이 글에 없는 남은 일의 수다.
    var others = 0
    /// 0.5.1: 시킨 일이 여럿이라 팀원이 아니라 남은 일을 센다.
    var countsTasks = false
    /// 일하는 팀원의 이름(읽어 주기에만 쓴다).
    var who: String? = nil
    /// '읽는 중'·'쉬는 중'처럼 뜻이 넓은 글. 잠깐 스쳐 가지 않게 화면이 1초 늦게 바꾼다.
    var generic = false

    /// 읽어 주는 글: '결제 화면, 결제 오류 고치기, 남은 일 3개 더'.
    var spoken: String {
        [who, text, countsTasks && others > 0 ? RequestTaskText.leftMore(others) : nil].compactMap { $0 }.joined(separator: ", ")
    }

    /// 비서가 쓸 AI 가 없거나 시작하지 못했으면 그것이 먼저다(0.4.0 `setup`). 그다음은 비서가 내 글에 하는 일 → 일하는 팀원 → 나를 기다리는 결재 → 문제 → 막힌 일 → 남은 일 → 쉬는 중.
    /// 0.4.0 `hq`: 비서 틀의 본사 AI. 스스로 일도 하므로 팀원으로 세지 않고, 일하는 중이면 적어 둔 '지금 하는 일'을 그 아잉이의 일로 보인다.
    /// 0.5.1 `tasks`: 시킨 일이 여럿이면 하는 일의 이름과 남은 일의 수를 보인다. 아무도 손대지 않은 일을 지금 하는 일로 적지 않는다. 보류한 일은 남은 일이 아니다.
    static func resolve(offline: Bool = false, setup: SecretarySetup? = nil, preparing: Bool = false, reply: ChatReplyStatus? = nil, hq: Member? = nil, members: [Member] = [],
                        decisions: Int = 0, requests: OwnerRequestSummary? = nil, tasks: RequestTasksAhead? = nil, ai: SecretaryAiSwitch? = nil) -> SecretaryStatus {
        if offline { return SecretaryStatus(kind: .stuck, text: String(localized: "연결 끊김")) }
        if let setup {
            switch setup.state {
            case .needsAI: return SecretaryStatus(kind: .waitsForMe, text: SecretarySetupText.title(setup))
            case .failed: return SecretaryStatus(kind: .stuck, text: SecretarySetupText.title(setup))
            case .starting: return SecretaryStatus(kind: .working, text: SecretarySetupText.title(setup), generic: true)
            case .unknown: break
            }
        }
        if preparing { return SecretaryStatus(kind: .working, text: String(localized: "준비하는 중"), generic: true) }
        if let reply {
            if reply.canStop { return SecretaryStatus(kind: .waitsForMe, text: String(localized: "오래 걸리고 있어요")) }
            let calm = [.neutral, .live].contains(reply.tone)
            return SecretaryStatus(kind: calm ? .working : reply.tone == .danger ? .stuck : .waitsForMe, text: reply.label, generic: calm && (reply.holdsPrevious || !reply.typing))
        }
        if let hq, hq.presentedStatus == "working" {
            let doing = hq.status == "working" ? plainOneLine(hq.now) : ""
            return SecretaryStatus(kind: .working, text: doing.isEmpty ? String(localized: "일하는 중") : doing, generic: doing.isEmpty)
        }
        let busy = members.filter { $0.id != hq?.id && isBusy($0) }
            .sorted { ($0.nowAt ?? "", $0.id) > ($1.nowAt ?? "", $1.id) }
        if let newest = busy.first {
            // 시킨 일을 하고 있는 팀원이 먼저다. 그런 팀원을 모르면(PM 이 살피는 중 등) 가장 최근에 움직인 팀원.
            let onTask = tasks.flatMap { tasks in busy.first { tasks.names[$0.id] != nil || tasks.solo.contains($0.id) } }
            let lead = onTask ?? newest
            let others = tasks.map { max(0, $0.left - (onTask == nil ? 0 : 1)) } ?? busy.count - 1
            if let name = tasks?.names[lead.id] { return SecretaryStatus(kind: .working, text: name, others: others, countsTasks: true, who: lead.name) }
            // 턴이 끝나고 서브에이전트만 일하면 적어 둔 글은 지난 일이다.
            let doing = lead.presentedStatus == "working" ? plainOneLine(lead.now) : ""
            return SecretaryStatus(kind: .working, text: doing.isEmpty ? String(localized: "\(lead.name) 일하는 중") : doing, others: others, countsTasks: tasks != nil, who: lead.name)
        }
        if decisions > 0 { return SecretaryStatus(kind: .waitsForMe, text: String(localized: "결재 \(decisions)건 기다리는 중")) }
        // 한도에 걸린 비서는 명부에서 오류로 온다. 고장이 아니라 기다리는 중이라고 말한다.
        if let ai, [.asking, .waiting].contains(ai.state) { return SecretaryStatus(kind: .waitsForMe, text: SecretaryAiSwitchText.waiting) }
        if let halted = hq.flatMap({ Self.stopped($0) }) { return halted }
        if let broken = members.first(where: { $0.status == "error" }) { return SecretaryStatus(kind: .stuck, text: String(localized: "\(broken.name) 오류"), who: broken.name) }
        if let blocked = requests?.blockedText { return SecretaryStatus(kind: .stuck, text: blocked) }
        // 다른 AI 로 답하는 동안은 쉴 때의 글 뒤에 그 이름을 붙인다.
        func calm(_ text: String) -> String { ai?.borrowed.map { SecretaryAiSwitchText.status(text, with: $0) } ?? text }
        let left = tasks?.left ?? requests?.lines?.going ?? 0, open = requests?.open ?? 0
        if left > 0 { return SecretaryStatus(kind: .idle, text: calm(RequestTaskText.left(left))) }
        // 줄의 수를 아는 서버에서 남은 일이 없으면 보류한 일뿐이다.
        if requests?.lines == nil, open > 0 { return SecretaryStatus(kind: .idle, text: calm(String(localized: "진행 중인 요청 \(open)건"))) }
        return SecretaryStatus(kind: .idle, text: calm(String(localized: "쉬는 중")), generic: true)
    }

    /// 일하는 팀원인가. 비서는 세지 않는다.
    static func isBusy(_ member: Member) -> Bool { member.kind != "secretary" && (member.presentedStatus == "working" || member.subagentsAtWorkLine != nil) }

    /// 본사 AI 가 승인·선택 창 앞이나 오류로 멈춘 상태. 멈추지 않았으면 nil. 본사에는 팀 탭이 없어 여기서 말하지 않으면 쉬는 줄 안다.
    static func stopped(_ hq: Member) -> SecretaryStatus? {
        guard ["blocked", "error"].contains(hq.status) else { return nil }
        let info = MemberStatusInfo(hq)
        switch info.tone {
        case .approval:
            return SecretaryStatus(kind: .waitsForMe, text: hq.blockedReason == "selection" ? String(localized: "선택을 기다리는 중") : String(localized: "승인을 기다리는 중"))
        case .danger: return SecretaryStatus(kind: .stuck, text: String(localized: "오류가 났어요"))
        default: return SecretaryStatus(kind: .stuck, text: info.label)
        }
    }
}

/// 화면에 보이는 상태 글. 뜻이 넓은 글로 바뀔 때만 앞 글을 잠깐 붙들어 둔다: 진행판을 보다가 잠깐 생각하는 사이에 글이 깜박이지 않는다.
/// 머리와 아잉이 화면이 이 값 하나를 함께 읽어 두 곳의 글이 어긋나지 않는다.
struct SecretaryStatusHold: Equatable {
    var projectID: String?
    var status: SecretaryStatus

    /// 지금 보일 글. 다른 프로젝트에서 붙들어 둔 글은 쓰지 않는다.
    static func shown(_ live: SecretaryStatusHold, held: SecretaryStatusHold?) -> SecretaryStatus {
        waits(live, held: held) ? held?.status ?? live.status : live.status
    }
    /// 앞 글을 1초 붙들었다가 바꿀지.
    static func waits(_ live: SecretaryStatusHold, held: SecretaryStatusHold?) -> Bool {
        live.status.generic && held != nil && held?.projectID == live.projectID
    }
}

extension AppStore {
    var liveSecretaryStatus: SecretaryStatusHold { SecretaryStatusHold(projectID: selectedProjectID, status: secretaryStatus) }

    /// 팀이 일하는 중인가. 본사에서는 그 AI 가 스스로 일한다. 비서가 답을 쓰는 것은 세지 않는다.
    var teamWorks: Bool {
        guard !showsOffline else { return false }
        return isHqFront ? secretaryMember?.presentedStatus == "working" : members.contains(where: SecretaryStatus.isBusy)
    }

    var secretaryStatus: SecretaryStatus {
        var reply: ChatReplyStatus?
        if let secretary = secretaryMember {
            // 경과 시간은 뺀다: 초를 세면 머리가 계속 흔들린다(대화 안 답 줄은 오래 걸리면 멈추기를 단다).
            reply = ChatReplyBoard.statuses(Array(messages.suffix(80)), names: [secretary.id: replyName(secretary)], now: .distantPast, secretary: true,
                                              recall: serverFeatures.recall)
                .last { $0.memberID == secretary.id }
        }
        return .resolve(offline: showsOffline, setup: secretarySetup, preparing: secretaryPreparing, reply: reply, hq: isHqFront ? secretaryMember : nil, members: members,
                        decisions: openDecisions.count, requests: requestSummary, tasks: tasksAhead, ai: secretaryAiSwitch)
    }
}
