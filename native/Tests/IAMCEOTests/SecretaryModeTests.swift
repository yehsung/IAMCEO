import Foundation
import XCTest
@testable import IAMCEO

/// 0.3.0 비서 모드(앱 최소 A1~A7). 모드는 Project.secretary(켜졌을 때만 서버가 싣는다) 하나로 가르고, 꺼졌거나 옛 서버면 모든 것이 지금 그대로다.
final class SecretaryModeTests: XCTestCase {
    private let mode = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")
    private let roster = [Member(id: "pm", kind: "conductor"), Member(id: "s", kind: "secretary"), Member(id: "w", kind: "worker")]

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    // MARK: A1 모델

    func testProjectSecretaryIsReadLenientlyAndOnlyAnEnabledModeCounts() throws {
        let on = try decode(Project.self, #"{"id":"p","secretary":{"enabled":true,"cli":"codex","memberId":"s","pmId":"pm"}}"#)
        XCTAssertEqual(on.secretaryMode, ProjectSecretary(enabled: true, cli: "codex", memberId: "s", pmId: "pm"))
        // 옛 서버(칸 없음)·꺼진 모드·어긋난 모양은 모두 '모드 없음'이고, 프로젝트는 그대로 읽힌다.
        XCTAssertNil(try decode(Project.self, #"{"id":"p","name":"학습 웹"}"#).secretaryMode)
        XCTAssertNil(try decode(Project.self, #"{"id":"p","secretary":{"enabled":false,"cli":"gemini","memberId":null,"pmId":"pm"}}"#).secretaryMode)
        let broken = try decode(Project.self, #"{"id":"p","name":"학습 웹","secretary":"yes"}"#)
        XCTAssertNil(broken.secretary)
        XCTAssertEqual(broken.name, "학습 웹")
        // 빠진 칸은 기본값(서버 기본 AI 는 gemini, 아직 띄우지 않은 비서는 null).
        XCTAssertEqual(try decode(ProjectSecretary.self, #"{"enabled":true}"#), ProjectSecretary(enabled: true, cli: "gemini", memberId: nil, pmId: nil))
    }

    func testMessageChannelAndSecretaryAnswerAreOptionalExtras() throws {
        XCTAssertTrue(try decode(Message.self, #"{"id":"m","channel":"team"}"#).isTeamChannel)
        XCTAssertFalse(try decode(Message.self, #"{"id":"m"}"#).isTeamChannel)
        // 모양이 어긋난 채널은 없는 것으로 읽는다(글은 그대로 보인다).
        let odd = try decode(Message.self, #"{"id":"m","body":"안녕","channel":5}"#)
        XCTAssertNil(odd.channel)
        XCTAssertEqual(odd.body, "안녕")
        let answered = try decode(Decision.self, #"{"id":"d","status":"answered","answeredBy":"secretary","answerSourceMessageId":"msg_1"}"#)
        XCTAssertTrue(answered.answeredBySecretary)
        XCTAssertEqual(answered.answerSourceMessageId, "msg_1")
        XCTAssertFalse(try decode(Decision.self, #"{"id":"d","status":"answered"}"#).answeredBySecretary)
        XCTAssertFalse(try decode(Decision.self, #"{"id":"d","status":"answered","answeredBy":"owner"}"#).answeredBySecretary)
    }

    func testOwnerAndTeamScopesRoundTripAndStayDistinct() throws {
        XCTAssertEqual(try decode(MessageScope.self, #"{"kind":"owner"}"#), .owner)
        XCTAssertEqual(try decode(MessageScope.self, #"{"kind":"team"}"#), .team)
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(MessageScope.team), as: UTF8.self), #"{"kind":"team"}"#)
        let page = try decode(MessagePage.self, #"{"projectId":"p","scope":{"kind":"owner"},"items":[],"nextCursor":null,"hasOlder":false}"#)
        XCTAssertEqual(page.scope, .owner)
        let bytes: [MessageScope] = [.project, .owner, .team, .member(memberId: ""), .unknown("")]
        XCTAssertEqual(Set(bytes.map(ChatHistoryKey.scopeBytes)).count, bytes.count)
    }

    func testRankNamesForTheSecretaryAndThePM() {
        XCTAssertEqual(rankName("secretary"), "비서")
        XCTAssertEqual(rankName("conductor", pm: true), "PM")
        XCTAssertEqual(rankName("conductor", pm: false), "총괄")
        XCTAssertEqual(rankName("worker", pm: true), "팀장")
        // 비서의 이름은 맡은 일 그대로다('비서 비서'가 되지 않는다).
        XCTAssertEqual(chatLeadLabel(Member(name: "비서", kind: "secretary")), "비서")
        XCTAssertEqual(chatLeadLabel(Member(name: "Assistant", kind: "secretary")), "Assistant")
        XCTAssertEqual(chatReplyName(Member(name: "비서", kind: "secretary")), "비서")
    }

    // MARK: A2 대화 범위

    func testScopeRuleIsUnchangedWithoutTheModeAndSplitsOwnerAndTeamWithIt() {
        // 모드 없음: 지금 그대로(총괄 = 프로젝트 대화, 그 밖 = 그 직원).
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: nil, members: roster), .project)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "pm", members: roster), .project)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "w", members: roster), .member(memberId: "w"))
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "s", members: roster), .member(memberId: "s"))
        // 모드: 받는 이 없음·비서 = 대표 대화, PM = 팀 소식, 팀장은 그대로.
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: nil, members: roster, secretary: mode), .owner)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "s", members: roster, secretary: mode), .owner)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "pm", members: roster, secretary: mode), .team)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "w", members: roster, secretary: mode), .member(memberId: "w"))
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "gone", members: roster, secretary: mode), .member(memberId: "gone"))
        // 서버가 pmId 를 비워 보내도(총괄이 막 바뀌는 중 등) 명부의 총괄이 PM 이다. 아직 띄우지 않은 비서도 kind 로 안다.
        let bare = ProjectSecretary(enabled: true)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "pm", members: roster, secretary: bare), .team)
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "s", members: roster, secretary: bare), .owner)
    }

    /// 앱의 거르기는 서버 쪽 읽기(owner = channel 없음, team = channel 'team')와 같아야 한다. 어긋나면 다음 읽기가 '기록이 바뀌었다'가 된다.
    func testHistoryFiltersFollowTheServerChannels() {
        let ownerWords = Message(id: "a", projectId: "p", mine: true)
        let toPM = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm")
        let secretaryReply = Message(id: "c", projectId: "p", memberId: "s", kind: "알림")
        var pmPost = Message(id: "d", projectId: "p", memberId: "pm", kind: "완료"); pmPost.channel = "team"
        var workerPost = Message(id: "e", projectId: "p", memberId: "w", kind: "진행"); workerPost.channel = "team"
        let all = [ownerWords, toPM, secretaryReply, pmPost, workerPost]
        XCTAssertEqual(all.filter { MessageScope.owner.includes($0) }.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(all.filter { MessageScope.team.includes($0) }.map(\.id), ["d", "e"])
        XCTAssertEqual(all.filter { MessageScope.member(memberId: "w").includes($0) }.map(\.id), ["e"])
        XCTAssertEqual(all.filter { MessageScope.project.includes($0) }.count, all.count)

        var team = ChatHistory(key: ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .team))
        let request = team.begin(.initial)!
        // 팀 소식 쪽에 대표 대화의 글이 섞여 오면 받지 않는다(서버와 거르기가 어긋난 것).
        XCTAssertFalse(team.apply(MessagePage(projectId: "p", scope: .team, items: [pmPost, ownerWords], nextCursor: nil, hasOlder: false), request: request))
        let again = team.begin(.initial)!
        XCTAssertTrue(team.apply(MessagePage(projectId: "p", scope: .team, items: [pmPost], nextCursor: nil, hasOlder: false), request: again))
        team.receive(secretaryReply)
        team.receive(workerPost)
        XCTAssertEqual(team.items.map(\.id), ["d", "e"])
    }

    func testAMessageOpensInTheThreadThatShowsIt() {
        var pmPost = Message(id: "d", projectId: "p", memberId: "pm", kind: "완료"); pmPost.channel = "team"
        var workerPost = Message(id: "e", projectId: "p", memberId: "w", kind: "진행"); workerPost.channel = "team"
        var teamNotice = Message(id: "f", projectId: "p", kind: "시스템"); teamNotice.channel = "team"
        let cases: [(Message, MessageScope)] = [
            (Message(id: "a", projectId: "p", mine: true), .owner),
            (Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm"), .owner),
            (Message(id: "c", projectId: "p", memberId: "s"), .owner),
            (Message(id: "g", projectId: "p", mine: true, targetMemberId: "w"), .member(memberId: "w")),
            (pmPost, .team), (workerPost, .member(memberId: "w")), (teamNotice, .team),
        ]
        for (message, scope) in cases {
            XCTAssertEqual(ChatHistoryKey.scope(for: message, members: roster, secretary: mode), scope, message.id)
            // 그 글이 정말 그 칸에 보인다.
            XCTAssertTrue(scope.includes(message), message.id)
        }
        XCTAssertEqual(ChatHistoryKey.chatTarget(for: .team, members: roster, secretary: mode), "pm")
        XCTAssertNil(ChatHistoryKey.chatTarget(for: .owner, members: roster, secretary: mode))
        XCTAssertEqual(ChatHistoryKey.chatTarget(for: .member(memberId: "w"), members: roster, secretary: mode), "w")
    }

    /// 팀 소식 칸에서 'PM에게 직접' 보낸 글은 대표 대화에 남는다(서버: 대표 글은 채널 없음). 그 글을 찾아 열면 비서 칸으로 넘어간다.
    @MainActor func testFocusingAnOwnerMessageFromTeamNewsMovesToTheSecretaryThread() async {
        let focus = ChatMessageFocus()
        let key = ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .team)
        let sent = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm")
        let destination = await focus.open("b", key: key, available: [], members: roster, secretary: mode) { return [sent] }
        XCTAssertEqual(destination, .owner)
        // 모드가 꺼졌으면 예전 그대로 프로젝트 대화다.
        let legacy = await ChatMessageFocus().open("b", key: ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p",
                                                                                   scope: .member(memberId: "w")),
                                                   available: [], members: roster) { return [sent] }
        XCTAssertEqual(legacy, .project)
    }

    func testPagePathsAndTheModeRequest() async throws {
        let network = try IsolatedTestNetwork { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/messages/page") {
                let scope = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "scope" }?.value ?? ""
                return IsolatedTestHTTPReply(data: Data(#"{"projectId":"p","scope":{"kind":"\#(scope)"},"items":[],"nextCursor":null,"hasOlder":false}"#.utf8))
            }
            if path.hasSuffix("/secretary") {
                return IsolatedTestHTTPReply(data: Data(#"{"mode":{"enabled":true,"cli":"claude"},"project":{"id":"p","secretary":{"enabled":true,"cli":"claude","memberId":"s","pmId":"pm"}}}"#.utf8))
            }
            throw URLError(.resourceUnavailable)
        }
        let api = network.makeAPIClient()
        let owner = try await api.messagePage(projectID: "p", scope: .owner, cursor: nil, limit: 200)
        let team = try await api.messagePage(projectID: "p", scope: .team, cursor: "c1", limit: 100)
        XCTAssertEqual([owner.scope, team.scope], [.owner, .team])
        let queries = network.requests.prefix(2).map { URLComponents(url: $0.url!, resolvingAgainstBaseURL: false)?.query ?? "" }
        XCTAssertEqual(queries, ["limit=200&scope=owner", "limit=100&scope=team&cursor=c1"])

        let read = try await api.secretaryMode(projectID: "p")
        XCTAssertEqual(read.mode, SecretaryModeSetting(enabled: true, cli: "claude"))
        XCTAssertEqual(read.project.secretaryMode?.memberId, "s")
        let written = try await api.setSecretaryMode(projectID: "p", enabled: true, cli: "claude")
        XCTAssertEqual(written.project.secretaryMode?.pmId, "pm")
        let put = try XCTUnwrap(network.requests.last)
        XCTAssertEqual(put.httpMethod, "PUT")
        XCTAssertEqual(put.url?.path, "/api/projects/p/secretary")
        // 비서를 띄우는 데 걸리는 시간을 기다린다(쓰기 기본 20초보다 길게).
        XCTAssertEqual(put.timeoutInterval, 160)
        await network.close()

        // 서버는 모르는 칸·null 을 거절한다: cli 를 고르지 않으면 칸을 빼고 보낸다.
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(SecretaryModeRequest(enabled: false, cli: nil)), as: UTF8.self), #"{"enabled":false}"#)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SecretaryModeRequest(enabled: true, cli: "gemini"))) as? [String: Any]
        XCTAssertEqual(body?.count, 2)
        XCTAssertEqual(body?["enabled"] as? Bool, true)
        XCTAssertEqual(body?["cli"] as? String, "gemini")
    }

    // MARK: AppStore

    @MainActor func testStoreFollowsTheProjectModeAndKeepsOldBehaviourWithoutIt() throws {
        let network = try IsolatedTestNetwork()
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        let members = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor"),
                       Member(id: "s", projectId: "p", name: "비서", kind: "secretary"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker")]
        store.state = ProjectState(project: Project(id: "p"), members: members)
        // 모드 없음: 지금 그대로.
        XCTAssertNil(store.projectSecretary)
        XCTAssertEqual(store.leadRankName, "총괄")
        XCTAssertEqual(store.frontMember?.id, "pm")
        XCTAssertEqual(store.sendActionKey(projectID: "p", targetMemberID: "pm"), store.sendActionKey(projectID: "p", targetMemberID: nil))
        XCTAssertFalse(store.isTeamTarget("pm"))
        XCTAssertEqual(store.dockTarget("pm"), "pm")
        XCTAssertNil(store.chatTarget(forMember: members[0]))
        XCTAssertEqual(store.chatTarget(forMember: members[2]), "w")
        XCTAssertEqual(store.rankTitle(members[0]), "총괄")

        store.state?.project.secretary = mode
        XCTAssertEqual(store.projectSecretary, mode)
        XCTAssertEqual(store.leadRankName, "비서")
        XCTAssertEqual(store.frontMember?.id, "s")
        XCTAssertEqual(store.secretaryPMID, "pm")
        // 비서 칸과 팀 소식 칸(PM 에게 직접)은 보내는 중 잠금이 따로다. 비서 id 로 골라도 비서 칸이다.
        XCTAssertNotEqual(store.sendActionKey(projectID: "p", targetMemberID: "pm"), store.sendActionKey(projectID: "p", targetMemberID: nil))
        XCTAssertEqual(store.sendActionKey(projectID: "p", targetMemberID: "s"), store.sendActionKey(projectID: "p", targetMemberID: nil))
        XCTAssertTrue(store.isTeamTarget("pm"))
        // 다른 탭의 입력칸은 팀 소식 칸이 골라져 있어도 비서에게 보낸다. 팀장은 그대로.
        XCTAssertNil(store.dockTarget("pm"))
        XCTAssertEqual(store.dockTarget("w"), "w")
        XCTAssertEqual(store.chatTarget(forMember: members[0]), "pm")
        XCTAssertNil(store.chatTarget(forMember: members[1]))
        XCTAssertEqual(store.rankTitle(members[0]), "PM")
        XCTAssertEqual(store.rankTitle(members[1]), "비서")

        // 끄면(서버가 칸을 빼거나 enabled false) 다시 지금 그대로다.
        store.state?.project.secretary = ProjectSecretary(enabled: false, cli: "gemini", memberId: "s", pmId: "pm")
        XCTAssertNil(store.projectSecretary)
        XCTAssertEqual(store.leadRankName, "총괄")
        XCTAssertFalse(store.isTeamTarget("pm"))
    }

    // MARK: A5 Mac 알림

    func testTeamNewsDoesNotRaiseMacNotifications() throws {
        func event(_ message: Message) throws -> RealtimeEvent {
            let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(message))
            return try JSONDecoder().decode(RealtimeEvent.self, from: JSONSerialization.data(withJSONObject: ["type": "message", "message": object]))
        }
        var tracker = MacNotificationTracker()
        tracker.seed(ProjectState(project: Project(id: "p")))
        var teamDone = Message(id: "t1", projectId: "p", at: "2026-12-20T01:00:00.000Z", memberId: "pm", kind: "완료")
        teamDone.channel = "team"
        XCTAssertNil(tracker.event(try event(teamDone)))
        // 비서가 대표 대화에 쓴 완료·막힘은 지금처럼 알린다.
        let secretaryDone = Message(id: "s1", projectId: "p", at: "2026-12-20T01:01:00.000Z", memberId: "s", kind: "완료")
        XCTAssertEqual(tracker.event(try event(secretaryDone))?.kind, "report_complete")
        var teamBlocked = Message(id: "t2", projectId: "p", at: "2026-12-20T01:02:00.000Z", memberId: "w", kind: "막힘")
        teamBlocked.channel = "team"
        // 다시 연결한 뒤 맞춰 볼 때도 팀 소식은 새것으로 치지 않는다.
        XCTAssertTrue(tracker.reconcile(ProjectState(project: Project(id: "p"), messages: [teamBlocked])).isEmpty)
    }
}
