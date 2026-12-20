import Foundation

// 0.3.0 비서 모드(앱 최소, 명세 4장 A1~A7). 켠 프로젝트에서 대표 글은 비서가 받고(받는 이 없이 보낸다), 총괄은 PM 이 되어
// '팀 소식' 칸(Message.channel 'team')에 쓴다. 대표가 PM·팀장을 골라 보낸 글(비상구)도 서버가 'team' 으로 적어 팀 소식 칸에 보인다.
// 대화 탭은 '비서'(기본 칸, scope owner)·'팀 소식'(scope team, 입력칸은 접어 두는 비상구)·팀장 칩(지금 그대로, 비상구) 셋이다. 모드는 AppStore.projectSecretary(= state.project.secretaryMode) 하나로 가른다.
// nil 이면(모드 꺼짐·옛 서버) 모든 화면과 동작이 지금 그대로다.
extension AppStore {
    /// 비서(kind secretary). 서버가 준 memberId 가 먼저다. 모드가 꺼졌으면 nil.
    var secretaryMember: Member? {
        guard let mode = projectSecretary else { return nil }
        if let id = mode.memberId, let member = members.first(where: { $0.id == id }) { return member }
        return members.first { $0.kind == "secretary" }
    }
    /// 비서 모드의 PM(팀 소식 칸의 받는 이) id. 모드가 꺼졌으면 nil.
    var secretaryPMID: String? { projectSecretary.flatMap { ChatHistoryKey.secretaryPM($0, members: members) } }
    /// 받는 이를 고르지 않은 글을 받는 직원: 모드에서는 비서, 아니면 총괄(본사 AI).
    var frontMember: Member? {
        if projectSecretary != nil { return secretaryMember }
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

/// 팀 소식 칸의 접힌 입력칸을 펼 때 쓰는 문구 한곳.
enum SecretaryText {
    /// 'PM에게 직접 말하기'(비상구).
    static var pmDirect: String { String(localized: "PM에게 직접 말하기") }
    /// 대화 탭의 '팀 소식' 칸 이름.
    static var teamNews: String { String(localized: "팀 소식") }
}
