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

    /// 고른 AI 가 깔려 있지 않으면 기다려도 켜지지 않는다: '잠시 뒤 다시'가 아니라 설치하거나 바꾸라고 말한다.
    func testMissingAssistantCLISaysWhatToDoInsteadOfWaiting() {
        let missing = SecretarySaveText.failure("세션을 띄우지 못했습니다: gemini executable not found: agy", missingCLI: "gemini")
        XCTAssertTrue(missing.contains("Antigravity CLI가 설치돼 있지 않습니다"))
        XCTAssertTrue(missing.contains("다른 AI를 골라"))
        XCTAssertFalse(missing.contains("잠시 뒤")); XCTAssertFalse(missing.contains("executable"))
        // 켜진 채 AI 만 바꾸다 실패해도 쓰는 글이다: 앞의 비서가 그대로 일하는데 꺼졌다고 읽히면 안 된다.
        XCTAssertTrue(missing.contains("비서 설정은 바꾸지 못했습니다.")); XCTAssertFalse(missing.contains("켜지 못"))
        let refused = SecretarySaveText.failure("로그인한 뒤 다시 골라 주세요.", code: "secretary_ai_not_ready", missingCLI: nil)
        XCTAssertFalse(refused.contains("잠시 뒤"), "기다리라는 말과 로그인하라는 말을 함께 하지 않는다"); XCTAssertTrue(refused.hasSuffix("로그인한 뒤 다시 골라 주세요."))
        let other = SecretarySaveText.failure("비서가 일하는 중입니다", missingCLI: nil)
        XCTAssertTrue(other.contains("잠시 뒤 다시 저장")); XCTAssertTrue(other.hasSuffix("비서가 일하는 중입니다"))
        XCTAssertFalse(SecretarySaveText.failure("", missingCLI: nil).hasSuffix(" "))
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
    /// 서버는 모드 켜진 프로젝트에서 대표가 PM·팀장을 골라 보낸 비상구 글을 channel 'team' 으로 적는다(대표→비서 글은 채널 없음).
    func testHistoryFiltersFollowTheServerChannels() {
        let ownerWords = Message(id: "a", projectId: "p", mine: true)
        var toPM = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm"); toPM.channel = "team"
        let secretaryReply = Message(id: "c", projectId: "p", memberId: "s", kind: "알림")
        var pmPost = Message(id: "d", projectId: "p", memberId: "pm", kind: "완료"); pmPost.channel = "team"
        var workerPost = Message(id: "e", projectId: "p", memberId: "w", kind: "진행"); workerPost.channel = "team"
        var toWorker = Message(id: "f", projectId: "p", mine: true, targetMemberId: "w"); toWorker.channel = "team"
        let all = [ownerWords, toPM, secretaryReply, pmPost, workerPost, toWorker]
        // 비서 칸에는 대표↔비서 글만, 비상구 글은 팀 소식에 보이고 팀장 칩으로 보낸 글은 지금처럼 그 팀장 칸에도 보인다.
        XCTAssertEqual(all.filter { MessageScope.owner.includes($0) }.map(\.id), ["a", "c"])
        XCTAssertEqual(all.filter { MessageScope.team.includes($0) }.map(\.id), ["b", "d", "e", "f"])
        XCTAssertEqual(all.filter { MessageScope.member(memberId: "w").includes($0) }.map(\.id), ["e", "f"])
        XCTAssertEqual(all.filter { MessageScope.project.includes($0) }.count, all.count)

        var team = ChatHistory(key: ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .team))
        let request = team.begin(.initial)!
        // 팀 소식 쪽에 대표 대화의 글이 섞여 오면 받지 않는다(서버와 거르기가 어긋난 것).
        XCTAssertFalse(team.apply(MessagePage(projectId: "p", scope: .team, items: [pmPost, ownerWords], nextCursor: nil, hasOlder: false), request: request))
        let again = team.begin(.initial)!
        XCTAssertTrue(team.apply(MessagePage(projectId: "p", scope: .team, items: [toPM, pmPost], nextCursor: nil, hasOlder: false), request: again))
        team.receive(secretaryReply)
        team.receive(workerPost)
        team.receive(toWorker)
        // 팀 소식 칸에서 PM 에게 방금 보낸 글(POST 응답·실시간)은 그 칸에 바로 놓인다. 비서에게 보낸 글은 놓이지 않는다.
        var sentToPM = Message(id: "g", projectId: "p", mine: true, targetMemberId: "pm"); sentToPM.channel = "team"
        team.receive(sentToPM)
        team.receive(Message(id: "h", projectId: "p", mine: true))
        XCTAssertEqual(team.items.map(\.id), ["b", "d", "e", "f", "g"])

        var owner = ChatHistory(key: ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .owner))
        let first = owner.begin(.initial)!
        // 비서 칸 쪽에 비상구 글이 섞여 오면 받지 않는다.
        XCTAssertFalse(owner.apply(MessagePage(projectId: "p", scope: .owner, items: [ownerWords, toPM], nextCursor: nil, hasOlder: false), request: first))
        let second = owner.begin(.initial)!
        XCTAssertTrue(owner.apply(MessagePage(projectId: "p", scope: .owner, items: [ownerWords, secretaryReply], nextCursor: nil, hasOlder: false), request: second))
        owner.receive(sentToPM)
        owner.receive(toWorker)
        XCTAssertEqual(owner.items.map(\.id), ["a", "c"])
    }

    func testAMessageOpensInTheThreadThatShowsIt() {
        var pmPost = Message(id: "d", projectId: "p", memberId: "pm", kind: "완료"); pmPost.channel = "team"
        var workerPost = Message(id: "e", projectId: "p", memberId: "w", kind: "진행"); workerPost.channel = "team"
        var teamNotice = Message(id: "f", projectId: "p", kind: "시스템"); teamNotice.channel = "team"
        // 비상구 글(대표가 PM·팀장을 고름)은 서버가 channel 'team' 으로 적는다. PM 에게 보낸 것은 팀 소식, 팀장에게 보낸 것은 그 팀장 칸이다.
        var toPM = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm"); toPM.channel = "team"
        var toWorker = Message(id: "g", projectId: "p", mine: true, targetMemberId: "w"); toWorker.channel = "team"
        let cases: [(Message, MessageScope)] = [
            (Message(id: "a", projectId: "p", mine: true), .owner),
            (toPM, .team),
            (Message(id: "c", projectId: "p", memberId: "s"), .owner),
            (toWorker, .member(memberId: "w")),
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

    /// 보낸 글을 따라 맨 아래로 가는 칸은 그 글이 놓이는 칸뿐이다. 비서 칸은 비상구 글(PM·팀장 직접)을 따라가지 않는다.
    func testASentMessageIsFollowedOnlyWhereItLands() {
        func lands(_ target: String?, _ thread: MessageScope) -> Bool {
            ChatHistoryKey.sent(to: target, shows: thread, members: roster, secretary: mode)
        }
        XCTAssertTrue(lands(nil, .owner))
        XCTAssertTrue(lands("s", .owner))
        XCTAssertFalse(lands("pm", .owner))
        XCTAssertFalse(lands("w", .owner))
        XCTAssertTrue(lands("pm", .team))
        XCTAssertTrue(lands("w", .team))
        XCTAssertFalse(lands(nil, .team))
        XCTAssertTrue(lands("w", .member(memberId: "w")))
        XCTAssertFalse(lands("pm", .member(memberId: "w")))
        XCTAssertFalse(lands(nil, .member(memberId: "w")))
    }

    /// 팀 소식 칸에서 'PM에게 직접' 보낸 글은 그 칸에 남는다(서버: 비상구 글은 channel 'team'). 그 칸에서 찾으면 칸을 옮기지 않고,
    /// 비서 칸에서 찾아 열면 팀 소식으로 넘어간다. 비서에게 보낸 글은 반대로 비서 칸이다.
    @MainActor func testFocusingAnEmergencyMessageOpensTeamNews() async {
        let sent = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm", channel: "team")
        let teamKey = ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .team)
        let ownerKey = ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p", scope: .owner)
        let here = ChatMessageFocus()
        let stays = await here.open("b", key: teamKey, available: [sent], members: roster, secretary: mode) { return [sent] }
        XCTAssertNil(stays)
        XCTAssertEqual(here.messageID, "b")
        let moved = await ChatMessageFocus().open("b", key: ownerKey, available: [], members: roster, secretary: mode) { return [sent] }
        XCTAssertEqual(moved, .team)
        let toSecretary = Message(id: "a", projectId: "p", mine: true)
        let back = await ChatMessageFocus().open("a", key: teamKey, available: [], members: roster, secretary: mode) { return [toSecretary] }
        XCTAssertEqual(back, .owner)
        // 모드가 꺼졌으면 예전 그대로 프로젝트 대화다(꺼진 프로젝트의 글에는 채널이 없다).
        let legacySent = Message(id: "b", projectId: "p", mine: true, targetMemberId: "pm")
        let legacy = await ChatMessageFocus().open("b", key: ChatHistoryKey(namespace: "host", connectionGeneration: UUID(), projectID: "p",
                                                                                   scope: .member(memberId: "w")),
                                                   available: [], members: roster) { return [legacySent] }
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
        let written = try await api.setSecretaryAI(projectID: "p", cli: "claude")
        XCTAssertEqual(written.project.secretaryMode?.pmId, "pm")
        let put = try XCTUnwrap(network.requests.last)
        XCTAssertEqual(put.httpMethod, "PUT")
        XCTAssertEqual(put.url?.path, "/api/projects/p/secretary")
        // 비서를 띄우는 데 걸리는 시간을 기다린다(쓰기 기본 20초보다 길게).
        XCTAssertEqual(put.timeoutInterval, 160)
        await network.close()

        // 서버는 모르는 칸·null 을 거절한다: cli 를 고르지 않으면 칸을 빼고 보낸다.
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(SecretaryModeRequest(cli: nil)), as: UTF8.self), #"{"enabled":true}"#)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SecretaryModeRequest(cli: "gemini"))) as? [String: Any]
        XCTAssertEqual(body?.count, 2)
        XCTAssertEqual(body?["enabled"] as? Bool, true)
        XCTAssertEqual(body?["cli"] as? String, "gemini")
    }

    /// 0.4.0: 고르지 않은 프로젝트에 서버가 고른 AI. 옛 서버의 응답에는 칸이 없다.
    func testPickedAssistantAIExplainsItself() throws {
        func result(_ ai: String) throws -> SecretaryModeResult {
            try JSONDecoder().decode(SecretaryModeResult.self, from: Data(#"{"mode":{"enabled":false,"cli":"claude"},"project":{"id":"p"}\#(ai)}"#.utf8))
        }
        XCTAssertNil(try result("").ai)
        let missing = try XCTUnwrap(try result(#","ai":{"cli":"claude","states":{"gemini":"not_installed","claude":"ready","codex":"login_needed"}}"#).ai)
        XCTAssertNotNil(missing.note(selected: "claude"))
        XCTAssertNotNil(missing.note(selected: "codex"), "로그인이 필요한 AI 를 고르면 알린다")
        let signedOut = SecretaryAIPick(cli: "claude", states: ["gemini": "login_needed", "claude": "ready"])
        XCTAssertNotEqual(signedOut.note(selected: "claude"), missing.note(selected: "claude"), "설치와 로그인을 가른다")
        XCTAssertNil(SecretaryAIPick(cli: "gemini", states: ["gemini": "ready"]).note(selected: "gemini"))
        XCTAssertNil(SecretaryAIPick(cli: "gemini", states: ["gemini": "ready"]).note(selected: "claude"))
        let none = try XCTUnwrap(try result(#","ai":{"cli":null,"states":{"gemini":"not_installed","claude":"not_installed","codex":"login_needed"}}"#).ai)
        XCTAssertNotNil(none.note(selected: "gemini"))
    }

    /// 0.4.0: 자리만 채운 값(상태를 모른 채 고른 것, 쓸 수 있는 AI 가 없던 때의 것)은 비워 보내 서버가 다시 고르게 하고, 대표가 고른 값과 아는 상태의 값은 그대로 보낸다.
    func testGuessedAssistantAIIsLeftToTheServer() {
        func sent(_ cli: String, _ pick: SecretaryAIPick?, chosen: Bool = false) -> String? {
            SecretaryAIPick.requested(cli, pick: pick, chosen: chosen)
        }
        let guessed = SecretaryAIPick(cli: "gemini", states: ["gemini": "unknown"])
        XCTAssertNil(sent("gemini", guessed))
        XCTAssertEqual(sent("gemini", guessed, chosen: true), "gemini", "직접 고른 값은 모르는 상태여도 그대로다")
        XCTAssertEqual(sent("codex", guessed, chosen: true), "codex")
        XCTAssertEqual(sent("claude", SecretaryAIPick(cli: "claude", states: ["gemini": "login_needed", "claude": "ready"])), "claude")
        XCTAssertEqual(sent("gemini", nil), "gemini")
        // 셋 다 못 쓰던 화면에서 Claude 에 로그인한 뒤 그대로 저장하기: 자리만 채운 gemini 를 고른 값으로 보내지 않는다.
        let none = SecretaryAIPick(cli: nil, states: ["gemini": "not_installed", "claude": "login_needed", "codex": "not_installed"])
        XCTAssertNil(sent("gemini", none))
        XCTAssertEqual(sent("claude", none, chosen: true), "claude")
    }

    /// 0.4.0: 거절된 뒤 다시 읽은 설정. 고르지 않은 AI 만 서버가 지금 고른 것으로 바뀐다.
    func testRefusedSaveRefreshesTheAssistantAI() {
        let edited = SecretaryModeSetting(enabled: true, cli: "gemini"), loaded = SecretaryModeSetting(enabled: true, cli: "claude")
        let untouched = SecretaryAIPick.refreshed(edited, with: loaded, chosen: false)
        XCTAssertEqual(untouched.cli, "claude")
        XCTAssertEqual(SecretaryAIPick.refreshed(edited, with: loaded, chosen: true).cli, "gemini")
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

    /// 모드를 끄면 팀 소식 칸(받는 이 = PM)에 남은 창을 프로젝트 대화(nil)로 되돌린다. 그대로 두면 입력칸이 PM(이제 총괄) id 로 보내
    /// 서버가 '[대표 직접]' 총괄 글로 처리한다. 대화 탭 밖에 있는 창(독 입력칸은 dockTarget 을 거친다)도 같다.
    @MainActor func testTurningTheModeOffLeavesTeamNewsForTheProjectConversation() throws {
        let network = try IsolatedTestNetwork()
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        let chat = Router(destination: .chat), home = Router(destination: .home), worker = Router(destination: .chat)
        for router in [chat, home, worker] { store.registerRouter(router) }
        store.selectedProjectID = "p"
        let members = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor"),
                       Member(id: "s", projectId: "p", name: "비서", kind: "secretary"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker")]
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: members)
        chat.chatTarget = "pm"; chat.teamComposerOpen = true
        home.chatTarget = "pm"
        worker.chatTarget = "w"
        XCTAssertNil(store.dockTarget(home.chatTarget))
        // 모드와 상관없는 갱신(글이 늘어남)에는 칸이 그대로다.
        store.state?.messages = [Message(id: "m1", projectId: "p", memberId: "s", kind: "알림")]
        XCTAssertEqual(chat.chatTarget, "pm")
        XCTAssertTrue(chat.teamComposerOpen)

        // 끄기 1: 서버가 enabled false 를 싣는다.
        store.state?.project.secretary = ProjectSecretary(enabled: false, cli: "gemini", memberId: "s", pmId: "pm")
        XCTAssertNil(chat.chatTarget)
        XCTAssertFalse(chat.teamComposerOpen)
        XCTAssertNil(home.chatTarget)
        XCTAssertEqual(worker.chatTarget, "w")

        // 모드가 꺼진 프로젝트에서는 지금 그대로다: 총괄 id 를 고른 창을 건드리지 않는다.
        chat.chatTarget = "pm"
        store.state?.project.secretary = nil
        store.state?.messages = []
        XCTAssertEqual(chat.chatTarget, "pm")

        // 끄기 2: 서버가 칸을 뺀다.
        store.state?.project.secretary = mode
        XCTAssertTrue(store.isTeamTarget(chat.chatTarget))
        store.state?.project.secretary = nil
        XCTAssertNil(chat.chatTarget)

        // 모드가 켜진 채 PM 이 바뀌면 새 PM 의 팀 소식 칸으로 따라간다.
        store.state?.project.secretary = mode
        chat.chatTarget = "pm"
        var next = try XCTUnwrap(store.state)
        next.members = [Member(id: "pm2", projectId: "p", kind: "conductor")] + members.dropFirst()
        next.project.secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm2")
        store.state = next
        XCTAssertEqual(chat.chatTarget, "pm2")
        XCTAssertTrue(store.isTeamTarget(chat.chatTarget))
        // 새 PM 을 띄우는 중(서버가 pmId 를 비우고 명부에도 총괄이 없다)에는 옮기지 않는다.
        next.members = Array(members.dropFirst())
        next.project.secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: nil)
        store.state = next
        XCTAssertEqual(chat.chatTarget, "pm2")

        // 다른 프로젝트로 바뀌는 때는 프로젝트 바꾸기(Router.resetForProjectChange)가 맡는다. 여기서는 건드리지 않는다.
        store.state?.project.secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm2")
        store.state?.members = [Member(id: "pm2", projectId: "p", kind: "conductor")] + members.dropFirst()
        store.state = ProjectState(project: Project(id: "q"), members: [])
        XCTAssertEqual(chat.chatTarget, "pm2")
    }

    /// PM 이 닫히고 새 PM 이 뜨는 사이(명부에 총괄이 없고 서버도 pmId 를 비운 갱신)를 지나도 팀 소식 칸은 앞 PM id 에 남지 않는다.
    /// 그 사이에는 옮길 곳이 없어 그대로 두고 앞 PM 을 기억했다가, 새 PM 이 보이면 그 팀 소식 칸으로 옮긴다. 그 사이 모드가 꺼지면 프로젝트 대화(nil)로.
    @MainActor func testTeamNewsFollowsTheNextPMAfterAGapWithoutOne() throws {
        let network = try IsolatedTestNetwork()
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        let chat = Router(destination: .chat), worker = Router(destination: .chat)
        for router in [chat, worker] { store.registerRouter(router) }
        store.selectedProjectID = "p"
        let secretary = Member(id: "s", projectId: "p", name: "비서", kind: "secretary")
        let screen = Member(id: "w", projectId: "p", name: "화면", kind: "worker")
        func gap() -> ProjectSecretary { ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: nil) }
        store.state = ProjectState(project: Project(id: "p", secretary: mode),
                                   members: [Member(id: "pm", projectId: "p", kind: "conductor"), secretary, screen])
        chat.chatTarget = "pm"; chat.teamComposerOpen = true
        worker.chatTarget = "w"

        // 앞 PM 이 닫혔다(명부에서 빠지고 서버도 pmId 를 비운다). 옮길 곳이 없어 칸은 그대로다.
        store.state = ProjectState(project: Project(id: "p", secretary: gap()), members: [secretary, screen])
        XCTAssertEqual(chat.chatTarget, "pm")
        XCTAssertEqual(store.parkedTeamPM?.pmID, "pm")
        // PM 이 없는 사이의 다른 갱신(글이 늘어남)에도 앞 PM 을 잊지 않는다.
        store.state?.messages = [Message(id: "m1", projectId: "p", memberId: "s", kind: "알림")]
        XCTAssertEqual(chat.chatTarget, "pm")
        // 새 PM 이 명부에 보이면(서버가 pmId 를 싣기 전이어도) 그 팀 소식 칸으로 옮긴다. 팀장 칸은 그대로다.
        store.state?.members = [Member(id: "pm3", projectId: "p", kind: "conductor"), secretary, screen]
        XCTAssertEqual(chat.chatTarget, "pm3")
        XCTAssertTrue(store.isTeamTarget(chat.chatTarget))
        XCTAssertFalse(chat.teamComposerOpen)
        XCTAssertEqual(worker.chatTarget, "w")
        XCTAssertNil(store.parkedTeamPM)
        store.state?.project.secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm3")
        XCTAssertEqual(chat.chatTarget, "pm3")

        // PM 이 없는 사이에 모드가 꺼지면 프로젝트 대화(nil)로 돌아간다.
        store.state?.members = [secretary, screen]
        store.state?.project.secretary = gap()
        XCTAssertEqual(chat.chatTarget, "pm3")
        store.state?.project.secretary = nil
        XCTAssertNil(chat.chatTarget)
        XCTAssertNil(store.parkedTeamPM)

        // 다른 프로젝트로 바뀌면 기억을 지운다(그 프로젝트의 칸은 프로젝트 바꾸기가 맡는다).
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: [Member(id: "pm", projectId: "p", kind: "conductor"), secretary, screen])
        chat.chatTarget = "pm"
        store.state = ProjectState(project: Project(id: "p", secretary: gap()), members: [secretary, screen])
        XCTAssertNotNil(store.parkedTeamPM)
        store.state = ProjectState(project: Project(id: "q"), members: [])
        XCTAssertNil(store.parkedTeamPM)
        XCTAssertEqual(chat.chatTarget, "pm")
    }

    /// 팀 소식 칸에서도 내 글 위에 받는 이 꼬리표('{이름}에게')를 단다: 대표가 PM·팀장을 골라 보낸 비상구 글이 한 칸에 함께 보여 누구에게 간 글인지
    /// 가려야 한다. 비서 칸은 지금처럼 달고(받는 이 없는 글에는 없다), 팀장 칸은 달지 않는다. 모드가 꺼졌으면 지금 그대로(프로젝트 대화에서만).
    @MainActor func testTeamNewsShowsWhoEachEmergencyMessageWentTo() {
        let members = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor"),
                       Member(id: "s", projectId: "p", name: "비서", kind: "secretary"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker")]
        var toPM = Message(id: "e", projectId: "p", mine: true, targetMemberId: "pm"); toPM.channel = "team"
        var toWorker = Message(id: "f", projectId: "p", mine: true, targetMemberId: "w", targetName: "화면"); toWorker.channel = "team"
        let toSecretary = Message(id: "a", projectId: "p", mine: true)
        func label(_ message: Message, in target: String?, secretary: ProjectSecretary?) -> String? {
            let scope = ChatHistoryKey.normalizedScope(targetMemberID: target, members: members, secretary: secretary)
            return ChatMineRow.targetName(message, showsTarget: ChatHistoryKey.showsTargets(in: scope), members: members)
        }
        // 모드: 팀 소식 칸(받는 이 PM)에서 PM·팀장에게 보낸 비상구 글마다 받는 이.
        XCTAssertEqual(ChatHistoryKey.normalizedScope(targetMemberID: "pm", members: members, secretary: mode), .team)
        XCTAssertEqual(label(toPM, in: "pm", secretary: mode), "학습 웹 총괄")
        XCTAssertEqual(label(toWorker, in: "pm", secretary: mode), "화면")
        // 비서 칸: 받는 이 없는 대표 글에는 꼬리표가 없다(지금 그대로).
        XCTAssertTrue(ChatHistoryKey.showsTargets(in: .owner))
        XCTAssertNil(label(toSecretary, in: nil, secretary: mode))
        // 팀장 칸: 모든 글이 그 팀장에게 간 것이라 달지 않는다.
        XCTAssertNil(label(toWorker, in: "w", secretary: mode))
        // 모드 없음: 프로젝트 대화(받는 이 없음·총괄 id)에서만 단다.
        XCTAssertEqual(label(toWorker, in: nil, secretary: nil), "화면")
        XCTAssertEqual(label(toWorker, in: "pm", secretary: nil), "화면")
        XCTAssertNil(label(toWorker, in: "w", secretary: nil))
        XCTAssertFalse(ChatHistoryKey.showsTargets(in: .unknown("x")))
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
