import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 본사 비서: iPhone 과 Mac 의 본사가 다른 프로젝트의 비서와 같은 틀로 보이고, 옛 서버의 본사는 예전 그대로다.
/// iPhone 갈래(showsHqFront)를 켜서 Mac 시험에서도 본다.
@MainActor
final class HqFrontTests: XCTestCase {
    private func root(_ status: String = "idle", now: String = "") -> Member {
        var value = Member(id: "r", projectId: "hq"); value.kind = "root"; value.name = "본사 AI"; value.status = status; value.now = now
        return value
    }
    private func makeStore(phone: Bool = true, hq: HqSecretary? = HqSecretary(memberId: "r", character: "aing_gold"), members: [Member]? = nil, messages: [Message] = []) -> AppStore {
        let store = AppStore(persistCredentials: false)
        // iPhone 갈래만 본다. Mac 의 세 칸(allowsPanels)은 RouterPanelTests 가 본다.
        store.showsHqFront = phone; store.allowsPanels = false
        var summary = ProjectSummary(id: "hq", name: "본사"); summary.isHq = true; summary.hqSecretary = hq
        store.bootstrap = Bootstrap(projects: [summary])
        store.selectedProjectID = "hq"
        var project = Project(id: "hq", name: "본사"); project.isHq = true; project.hqSecretary = hq
        store.state = ProjectState(project: project, members: members ?? [root()], messages: messages)
        return store
    }
    private func message(_ id: String, kind: String = "답변", mine: Bool = false, title: String = "", decision: String? = nil) -> Message {
        var value = Message(id: id, projectId: "hq"); value.mine = mine; value.kind = kind; value.title = title; value.decisionId = decision
        value.memberId = mine ? nil : "r"; value.who = "본사 AI"
        return value
    }

    func testHqLooksLikeTheSecretaryOnThePhone() {
        let store = makeStore()
        XCTAssertEqual(store.secretaryFront, SecretaryFront(memberID: "r", character: .gold, isHq: true))
        XCTAssertTrue(store.chatFirst); XCTAssertEqual(store.frontMember?.id, "r")
        XCTAssertEqual(store.replyName(store.members[0]), SecretaryCharacter.name)
        XCTAssertTrue(store.isSecretaryThread(nil)); XCTAssertTrue(store.isSecretaryThread("r")); XCTAssertFalse(store.isSecretaryThread("someone"))
        XCTAssertEqual(store.secretaryMemberIDs, ["r"])
        XCTAssertTrue(AppStore.isSecretaryMessage(message("m1"), secretaryIDs: store.secretaryMemberIDs, members: store.members))
        XCTAssertFalse(AppStore.isSecretaryMessage(message("m2", kind: "시스템"), secretaryIDs: store.secretaryMemberIDs, members: store.members))
        XCTAssertEqual(store.teamLink.destination, .home); XCTAssertEqual(store.teamLink.title, "상태로")
        XCTAssertTrue(store.todosInInbox, "본사의 할 일도 결재함에 있다")
    }

    /// 본사에는 PM·팀 소식·요청 기록이 없다.
    func testHqHasNoTeamSide() {
        let store = makeStore()
        XCTAssertNil(store.projectSecretary); XCTAssertNil(store.secretaryPMID); XCTAssertNil(store.requestBoardReloadKey); XCTAssertNil(store.secretaryHeadline)
        XCTAssertFalse(store.isTeamTarget("r"))
        XCTAssertEqual(Router.secretaryTabs(hq: true), [.chat, .inbox, .files, .home])
        XCTAssertEqual(Router.secretaryTabs(hq: false), Router.secretaryTabs)
    }

    func testWithoutTheSecretaryFrontAndOldServersKeepTheHqScreen() {
        for store in [makeStore(phone: false), makeStore(hq: nil)] {
            XCTAssertNil(store.secretaryFront); XCTAssertFalse(store.chatFirst); XCTAssertFalse(store.isSecretaryThread(nil))
            XCTAssertNil(store.secretaryCharacter); XCTAssertNil(store.secretaryCharacter(of: store.projects[0]))
            XCTAssertEqual(store.frontMember?.id, "r"); XCTAssertEqual(store.replyName(store.members[0]), chatReplyName(store.members[0]))
            XCTAssertEqual(store.teamLink.destination, .team); XCTAssertFalse(store.isHqFront(project: "hq"))
        }
    }

    /// 고르는 동안(상태가 아직 앞 프로젝트의 것)에는 목록의 값으로 안다.
    func testListKnowsHqBeforeItsStateArrives() {
        let store = makeStore()
        store.state = ProjectState(project: Project(id: "p"))
        XCTAssertFalse(store.isHqFront); XCTAssertTrue(store.isHqFront(project: "hq")); XCTAssertTrue(store.chatFirst)
        XCTAssertEqual(store.secretaryCharacter(of: store.projects[0]), .gold)
    }

    func testMissingHqMemberIsNotStillPreparing() {
        let store = makeStore(hq: HqSecretary(character: "aing"), members: [])
        XCTAssertFalse(store.secretaryPreparing, "본사 AI 는 첫 글을 보낼 때 만들어진다")
        XCTAssertEqual(store.secretaryStatus.kind, .idle)
    }

    /// 본사 AI 의 일은 남의 일처럼 '○○ 일하는 중'이라 하지 않는다.
    func testHqSaysItsOwnWork() {
        XCTAssertEqual(makeStore(members: [root("working", now: "새 폴더를 만드는 중")]).secretaryStatus.text, "새 폴더를 만드는 중")
        let quiet = makeStore(members: [root("working")]).secretaryStatus
        XCTAssertEqual(quiet.text, String(localized: "일하는 중")); XCTAssertEqual(quiet.others, 0); XCTAssertTrue(quiet.generic)
        XCTAssertEqual(makeStore(members: [root("error")]).secretaryStatus.kind, .stuck)
        XCTAssertEqual(makeStore(members: [root("idle", now: "지난 일")]).secretaryStatus.kind, .idle)
    }

    /// 결재 카드 없이 창 앞에서 멈춰도 쉬는 것처럼 보이지 않는다.
    func testStoppedHqSaysWhy() {
        func blocked(_ reason: String?, code: String? = nil) -> Member { var value = root("blocked", now: "지난 일"); value.blockedReason = reason; value.blockedCode = code; return value }
        func status(_ member: Member) -> SecretaryStatus { makeStore(members: [member]).secretaryStatus }
        let approval = status(blocked("permission"))
        XCTAssertEqual(approval.kind, .waitsForMe); XCTAssertEqual(approval.text, String(localized: "승인을 기다리는 중"))
        XCTAssertEqual(status(blocked("selection")).text, String(localized: "선택을 기다리는 중"))
        for member in [blocked("setup"), blocked("status_unknown"), blocked(nil), blocked("setup", code: "start_not_ready")] {
            XCTAssertEqual(status(member).kind, .stuck); XCTAssertEqual(status(member).text, MemberStatusInfo(member).label)
        }
        // 받았다는 답을 이미 했어도 멈춘 것이 보인다.
        var mine = message("m1", mine: true); mine.reply = MessageReply(state: "replied", memberId: "r", replyId: "m2")
        XCTAssertEqual(makeStore(members: [blocked("permission")], messages: [mine, message("m2")]).secretaryStatus.kind, .waitsForMe)
        // 기다리는 결재가 있으면 그것이 먼저다.
        XCTAssertEqual(SecretaryStatus.resolve(hq: blocked("permission"), decisions: 1).text, String(localized: "결재 \(1)건 기다리는 중"))
        // '하고 있는 일'도 머리와 같은 말로 까닭을 보인다.
        XCTAssertNil(HqNow.doing(blocked("permission"))); XCTAssertNil(HqNow.stopped(root())); XCTAssertNil(HqNow.stopped(root("working"))); XCTAssertNil(HqNow.stopped(nil))
        XCTAssertEqual(HqNow.stopped(blocked("permission"))?.status, approval)
        XCTAssertEqual(HqNow.stopped(blocked("permission"))?.reason, MemberStatusInfo(blocked("permission")).explanation)
        XCTAssertEqual(HqNow.stopped(root("error"))?.status.text, String(localized: "오류가 났어요"))
    }

    func testNowListShowsCurrentWorkAndLatestResults() {
        XCTAssertNil(HqNow.doing(root("idle", now: "지난 일"))); XCTAssertNil(HqNow.doing(nil))
        XCTAssertEqual(HqNow.doing(root("working", now: "**표**를 만드는 중"))?.text, "표를 만드는 중")
        let rows = (1...7).map { message("m\($0)", kind: "완료", title: "일 \($0)") } + [message("x", kind: "알림"), message("y", kind: "완료", mine: true)]
        XCTAssertEqual(HqNow.finished(rows).map(\.id), ["m7", "m6", "m5", "m4", "m3"])
        var untitled = message("z", kind: "완료"); untitled.body = "# 끝냈어요\n자세한 글"
        XCTAssertEqual(HqNow.title(untitled), "끝냈어요 자세한 글")
    }

    // MARK: 알림

    /// 팀 탭이 없으니 승인 대기·오류 알림은 대화 위에 그 상세를 연다.
    func testMemberNotificationOpensOverTheChat() {
        var route = NotificationRoute(target: .team(projectId: "hq", memberId: "r"))
        route.memberInChat = true
        let router = Router(destination: .files, usesPhoneNavigation: true)
        _ = router.beginOpeningNotification(route.target, memberInChat: true)
        XCTAssertEqual(router.destination, .chat, "확인하는 동안 빈 팀 탭을 비추지 않는다")
        router.applyNotification(route, afterProjectChange: false, resetRevision: router.projectResetRevision)
        XCTAssertEqual(router.destination, .chat); XCTAssertEqual(router.phonePaths[.chat], [.member("r")])
        let team = Router(destination: .files, usesPhoneNavigation: true)
        team.applyNotification(NotificationRoute(target: .team(projectId: "p", memberId: "r")), afterProjectChange: false, resetRevision: team.projectResetRevision)
        XCTAssertEqual(team.destination, .team); XCTAssertEqual(team.phonePaths[.team], [.member("r")])
    }

    /// 본사를 보다가 다른 프로젝트 팀원의 알림을 누르면, 확인하는 동안 본사에 없는 팀 탭을 고르지 않고 끝까지 연다.
    /// 없는 탭을 고르면 화면(AppShell.secretaryPhone)이 대화로 되돌리면서 열던 알림이 취소된다.
    func testMemberNotificationOfAnotherProjectOpensFromTheHq() async throws {
        let server = ManagementNavigationServer(), target = PushTarget.team(projectId: "q", memberId: "m")
        server.change { $0.projects["hq"]?.hqSecretary = HqSecretary(memberId: "r", character: "aing_gold"); $0.target = target }
        let network = try IsolatedTestNetwork { try server.handle($0) }
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.disconnect() }
        store.showsHqFront = true; store.allowsPanels = false
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture"
        await store.connect()
        await store.selectProject(id: "hq")
        XCTAssertTrue(store.isHqFront)
        let link = try XCTUnwrap(NotificationLink.parse(metadata: JSONEncoder().encode(PushNotificationMetadata(
            v: 1, serverId: ManagementNavigationServer.serverID, eventId: UUID().uuidString, kind: "error", target: target))))
        let inbox = NotificationInbox(), router = Router(destination: .files, usesPhoneNavigation: true)
        inbox.receive(link, tapped: true)
        let entered = expectation(description: "알림을 확인하는 중"), gate = DispatchSemaphore(value: 0)
        server.change { $0.blockedPath = "/api/push/events/\(link.eventID!)/target"; $0.gate = gate; $0.entered = entered }
        let opening = Task { await store.processNotifications(router: router, inbox: inbox) }
        await fulfillment(of: [entered], timeout: 3)
        XCTAssertTrue(router.isOpeningNotification)
        XCTAssertTrue(Router.secretaryTabs(hq: true).contains(router.destination), "본사에 있는 탭만 비춘다")
        let navigation = router.navigationRevision
        gate.signal(); await opening.value
        XCTAssertEqual(router.navigationRevision, navigation, "열던 알림이 취소되지 않았다")
        router.resetForProjectChange(chatFirst: false)
        XCTAssertEqual(store.selectedProjectID, "q"); XCTAssertEqual(router.destination, .team)
        XCTAssertEqual(router.phonePaths[.team], [.member("m")]); XCTAssertTrue(inbox.pending.isEmpty)
        await network.close()
    }

    func testHqDecisionIsFoundInTheHqMessages() {
        let messages = [message("m1", decision: "d"), message("m2", decision: "d")]
        XCTAssertEqual(AppStore.decisionMessage("d", in: messages, members: [root()], hq: true)?.id, "m2")
        XCTAssertNil(AppStore.decisionMessage("d", in: messages, members: [root()]))
    }

    func testBannerForHqMessagesFollowsTheScreen() throws {
        let server = "11111111-1111-4111-8111-111111111111"
        let payload = "{\"v\":1,\"serverId\":\"\(server)\",\"eventId\":\"22222222-2222-4222-8222-222222222222\",\"kind\":\"report_complete\",\"target\":{\"screen\":\"chat\",\"projectId\":\"hq\",\"memberId\":\"r\",\"messageId\":\"m1\"}}"
        let link = try XCTUnwrap(NotificationLink.parse(metadata: Data(payload.utf8)))
        let phone = makeStore(); phone.serverID = server
        XCTAssertTrue(phone.showsForegroundBanner(link))
        let mac = makeStore(phone: false); mac.serverID = server
        XCTAssertFalse(mac.showsForegroundBanner(link))
    }

    // MARK: 글과 캐릭터

    func testHqWords() {
        func text(_ hq: Bool, _ secretary: Bool) -> String {
            ComposerBar.placeholder(missingTarget: false, hq: hq, secretaryThread: secretary, recipientName: nil, namesLead: false, leadName: "본사 AI", projectName: nil).text
        }
        XCTAssertEqual(text(true, true), String(localized: "새 프로젝트나 다른 일을 말해 주세요"))
        XCTAssertEqual(text(true, false), String(localized: "본사 AI에게 — 새 프로젝트 만들기 등"))
        XCTAssertEqual(ChatBubbleMetrics.welcomeSuggestions(hq: true).count, 2)
    }

    func testPickerCountsHqToo() {
        var hq = ProjectSummary(id: "hq", name: "본사"); hq.isHq = true; hq.hqSecretary = HqSecretary(character: "aing_gold")
        var shop = ProjectSummary(id: "p", name: "가게"); shop.secretaryMode = true; shop.secretaryCharacter = "aing"
        XCTAssertEqual(SecretaryCharacterPicking.users([hq, shop], except: "p"), [.gold: "본사"])
        XCTAssertEqual(SecretaryCharacterPicking.users([hq, shop], except: "hq"), [.aing: "가게"])
    }
}
