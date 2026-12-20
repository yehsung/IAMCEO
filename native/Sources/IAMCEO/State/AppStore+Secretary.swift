import Foundation

// 0.3.0 비서 모드(앱 최소, 명세 4장 A1~A7). 켠 프로젝트에서 대표 글은 비서가 받고(받는 이 없이 보낸다), 총괄은 PM 이 되어
// '팀 소식' 칸(Message.channel 'team')에 쓴다. 대화 탭은 '비서'(기본 칸, scope owner)·'팀 소식'(scope team, 입력칸은 접어 두는 비상구)·
// 팀장 칩(지금 그대로, 비상구) 셋이다. 모드는 AppStore.projectSecretary(= state.project.secretaryMode) 하나로 가른다.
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
}

/// 팀 소식 칸의 접힌 입력칸을 펼 때 쓰는 문구 한곳.
enum SecretaryText {
    /// 'PM에게 직접 말하기'(비상구).
    static var pmDirect: String { String(localized: "PM에게 직접 말하기") }
    /// 대화 탭의 '팀 소식' 칸 이름.
    static var teamNews: String { String(localized: "팀 소식") }
}
