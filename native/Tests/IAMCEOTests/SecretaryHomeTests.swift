import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.3.4: 비서 대화가 메인(길·알림·프로젝트 바꾸기), 프로젝트마다의 아잉이, 새 글이 떠오르는 움직임의 규칙.
@MainActor
final class SecretaryHomeTests: XCTestCase {
    private func message(_ id: String, mine: Bool = false, member: String? = nil, decision: String? = nil, channel: String? = nil) -> Message {
        var value = Message(id: id); value.mine = mine; value.memberId = member; value.decisionId = decision; value.channel = channel
        return value
    }

    // MARK: 길

    /// 대화가 첫 탭, 홈 자리는 맨 오른쪽 '상태'다.
    func testTabsKeepTheChatFirstAndStatusLast() {
        XCTAssertEqual(Router.secretaryTabs, [.chat, .inbox, .team, .files, .home])
        XCTAssertLessThanOrEqual(Router.secretaryTabs.count, 5, "여섯부터는 시스템이 '더 보기'로 접는다")
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.go(.files); router.openFile("f1")
        XCTAssertEqual(router.secretaryTab.wrappedValue, .files); XCTAssertTrue(router.secretaryDetailOpen)
        XCTAssertEqual(router.path(for: .files).wrappedValue, [.file("f1")]); XCTAssertEqual(router.path(for: .chat).wrappedValue, [], "대화의 길은 그대로")
        router.go(.home)
        XCTAssertEqual(router.secretaryTab.wrappedValue, .home); XCTAssertFalse(router.secretaryDetailOpen)
        router.secretaryTab.wrappedValue = .chat
        XCTAssertEqual(router.destination, .chat); XCTAssertEqual(router.latestChatRequest, 0)
        router.openDecision("d1")
        XCTAssertEqual(router.secretaryTab.wrappedValue, .inbox); XCTAssertEqual(router.decisionID, "d1")
    }

    // MARK: 아잉이 밑의 지금 하는 일

    private func worker(_ id: String, _ status: String, now: String = "", at: String? = nil) -> Member {
        var value = Member(id: id); value.name = "\(id) 담당"; value.kind = "worker"; value.status = status; value.now = now; value.nowAt = at
        return value
    }
    private func reply(_ state: String, doing: String? = nil, slow: Bool = false, reason: String? = nil) -> ChatReplyStatus {
        ChatReplyBoard.status("m", reply: MessageReply(state: state, memberId: "s", since: "2026-12-23T03:00:00.000Z", reason: reason, doing: doing, slow: slow),
                              name: "아잉이", now: .distantPast, secretary: true)
    }

    func testStatusSaysWhatTheSecretaryDoesFirstThenTheTeam() {
        let members = [worker("a", "working", now: "표를 만드는 중", at: "2026-12-23T03:00:00.000Z"),
                       worker("b", "working", now: "문구를 다듬는 중", at: "2026-12-23T03:05:00.000Z"), worker("c", "idle", now: "지난 일")]
        let checking = SecretaryStatus.resolve(reply: reply("working", doing: "checking"), members: members)
        XCTAssertEqual(checking.text, String(localized: "진행판을 보는 중") + "…"); XCTAssertFalse(checking.generic); XCTAssertEqual(checking.kind, .working)
        XCTAssertTrue(SecretaryStatus.resolve(reply: reply("working")).generic, "'읽는 중'은 늦게 바꾼다")
        XCTAssertEqual(SecretaryStatus.resolve(reply: reply("working", slow: true)).kind, .waitsForMe)
        let team = SecretaryStatus.resolve(members: members, decisions: 2)
        XCTAssertEqual(team.text, "문구를 다듬는 중"); XCTAssertEqual(team.others, 1); XCTAssertEqual(team.who, "b 담당")
    }

    /// 머리와 아잉이 화면이 함께 읽는 글: 뜻이 넓은 글로 바뀔 때만 같은 프로젝트의 앞 글을 붙든다.
    func testHeldStatusCoversOnlyGenericTextOfTheSameProject() {
        func hold(_ project: String, _ text: String, generic: Bool = false) -> SecretaryStatusHold {
            SecretaryStatusHold(projectID: project, status: SecretaryStatus(kind: .working, text: text, generic: generic))
        }
        let before = hold("p", "표를 만드는 중")
        XCTAssertEqual(SecretaryStatusHold.shown(hold("p", "읽는 중", generic: true), held: before).text, "표를 만드는 중")
        XCTAssertEqual(SecretaryStatusHold.shown(hold("p", "문구를 다듬는 중"), held: before).text, "문구를 다듬는 중")
        XCTAssertEqual(SecretaryStatusHold.shown(hold("q", "읽는 중", generic: true), held: before).text, "읽는 중")
        XCTAssertEqual(SecretaryStatusHold.shown(hold("p", "읽는 중", generic: true), held: nil).text, "읽는 중")
    }

    func testStatusFallsBackToWhatWaitsAndThenRests() {
        let idle = [worker("a", "idle", now: "지난 일")]
        let waiting = SecretaryStatus.resolve(members: idle, decisions: 2, requests: OwnerRequestSummary(open: 3, blocked: 1))
        XCTAssertEqual(waiting.kind, .waitsForMe)
        XCTAssertEqual(SecretaryStatus.resolve(members: [worker("a", "error")], requests: OwnerRequestSummary(open: 3, blocked: 1)).who, "a 담당")
        XCTAssertEqual(SecretaryStatus.resolve(members: idle, requests: OwnerRequestSummary(open: 3, blocked: 1)).kind, .stuck)
        XCTAssertEqual(SecretaryStatus.resolve(members: idle, requests: OwnerRequestSummary(open: 3, blocked: 0)).kind, .idle)
        XCTAssertEqual(SecretaryStatus.resolve(members: idle).text, String(localized: "쉬는 중"))
        XCTAssertEqual(SecretaryStatus.resolve(offline: true, reply: reply("working"), members: idle).kind, .stuck)
    }

    // MARK: 할 일의 자리(0.5.0)

    /// iPhone 의 비서 프로젝트. 할 일 하나, 오류 난 팀장 하나, 기다리는 결재 하나.
    private func phoneStore(secretary: Bool = true) -> AppStore {
        let store = AppStore(persistCredentials: false)
        store.allowsPanels = false
        var summary = ProjectSummary(id: "p", name: "가게"); summary.secretaryMode = secretary ? true : nil
        var other = ProjectSummary(id: "q", name: "블로그"); other.secretaryMode = nil
        store.bootstrap = Bootstrap(projects: [summary, other]); store.selectedProjectID = "p"
        var project = Project(id: "p", name: "가게"); if secretary { project.secretary = ProjectSecretary(enabled: true, character: "aing") }
        var todo = Todo(id: "t"); todo.done = false
        var decision = Decision(id: "d"); decision.status = "open"
        var state = ProjectState(project: project, members: [worker("a", "error")], messages: [])
        state.todos = [todo]; state.decisions = [decision]
        store.state = state
        return store
    }

    /// 대표가 답하거나 할 것은 모두 결재함이 세고, 상태 탭에는 배지가 없다.
    func testTheInboxTabCountsEverythingThatWaitsAndStatusCountsNothing() {
        let store = phoneStore()
        XCTAssertTrue(store.todosInInbox); XCTAssertTrue(store.hasOwnerTodos)
        XCTAssertEqual(store.secretaryBadge(for: .inbox), 3); XCTAssertEqual(store.secretaryBadge(for: .inbox), store.navBadge(for: .home), "프로젝트 목록의 수와 같다")
        XCTAssertEqual(store.secretaryBadge(for: .home), 0)
        XCTAssertEqual(store.navBadge(for: .inbox), 1, "옛 화면의 결재함은 결재만 센다")
        store.state?.todos = []; store.state?.members = []
        XCTAssertFalse(store.hasOwnerTodos); XCTAssertEqual(store.secretaryBadge(for: .inbox), 1)
        XCTAssertEqual(SecretaryHomeText.statusTitle, "상태")
    }

    /// 할 일 알림, 끊긴 동안의 알림, 다른 화면의 길이 모두 결재함의 할 일로 간다. 비서 틀이 아니면 예전처럼 홈이다.
    func testTodosOpenInTheInboxOnlyInTheSecretaryFrame() {
        for secretary in [true, false] {
            let store = phoneStore(secretary: secretary), place: Destination = secretary ? .inbox : .home
            XCTAssertEqual(store.todoPlace(in: "p"), place); XCTAssertEqual(store.todoPlace(in: "q"), .home, "비서가 없는 프로젝트")
            let opened: [(String, (Router) -> Void)] = [
                ("길", { $0.openTodos() }),
                ("알림", { $0.applyNotification(NotificationRoute(target: .projectHome(projectId: "p")), afterProjectChange: false, resetRevision: $0.projectResetRevision) }),
            ]
            for (name, open) in opened {
                let router = Router(destination: .files, usesPhoneNavigation: true); router.store = store
                router.inboxReview.segment = .done; router.phonePaths[.inbox] = [.member("a")]
                open(router)
                XCTAssertEqual(router.destination, place, name); XCTAssertEqual(router.todosRequested, secretary, name)
                if secretary { XCTAssertEqual(router.inboxReview.segment, .open, name); XCTAssertEqual(router.phonePaths[.inbox], [], name) }
                router.go(.files)
                XCTAssertFalse(router.todosRequested, "\(name): 다른 화면으로 가면 없던 일이다")
            }
            // 알림을 확인하는 동안에도 갈 화면을 비춘다.
            let router = Router(destination: .files, usesPhoneNavigation: true); router.store = store
            router.beginOpeningNotification(.projectHome(projectId: "p"))
            XCTAssertEqual(router.destination, place)
            // 프로젝트가 없는 알림(서버, AI 새 버전)과 한도 위젯은 상태로 간다.
            router.applyNotification(NotificationRoute(target: .home), afterProjectChange: false, resetRevision: router.projectResetRevision)
            XCTAssertEqual(router.destination, .home); XCTAssertFalse(router.todosRequested)
        }
    }

    /// 상태 탭의 배지였던 수는 결재함이 세는 결재를 빼고 센다.
    func testStatusBadgeLeavesOutWhatTheInboxCounts() {
        var todo = Todo(id: "t"); todo.done = false
        var blocked = worker("a", "blocked"); blocked.blockedReason = "permission"
        let members = [blocked, worker("b", "error")]
        var decision = Decision(id: "d"); decision.status = "open"
        XCTAssertEqual(InboxHomePolicy.besidesInboxCount(todos: [todo], members: members, notices: nil), 2)
        XCTAssertEqual(InboxHomePolicy.needsCount(decisions: [decision], todos: [todo], members: members, notices: nil), 4)
    }

    /// 보고 있는 대화 탭을 다시 누르면 비서 대화의 맨 아래로 간다. 다른 탭에서 돌아올 때는 보다 만 팀장 대화가 아니라 비서 대화가 보이고, 읽던 자리는 지킨다.
    func testTappingTheChatTabAgainAsksForTheLatestMessage() {
        let router = Router(destination: .files, usesPhoneNavigation: true)
        router.chatTarget = "pm"
        router.secretaryTab.wrappedValue = .chat
        XCTAssertEqual(router.latestChatRequest, 0); XCTAssertNil(router.chatTarget)
        router.chatTarget = "pm"
        router.secretaryTab.wrappedValue = .chat
        XCTAssertEqual(router.latestChatRequest, 1); XCTAssertNil(router.chatTarget); XCTAssertEqual(router.destination, .chat)
    }

    // MARK: 일하는 중 카드의 줄

    func testLiveStepsUseOnlyWhatTheServerKnows() {
        var lead = Member(); lead.id = "m1"; lead.name = "답장 문구"; lead.status = "working"
        lead.now = "환불 답장 초안 다듬는 중"; lead.nowAt = "2026-12-23T03:10:00.000Z"
        var working = OwnerRequest(id: "r1", projectId: "p", summary: "환불 답장", stage: .inProgress)
        working.links = [OwnerRequestLink(deliveryId: "d1", memberId: "m1", memberName: "답장 문구", createdAt: "2026-12-23T03:00:00.000Z")]
        let steps = RequestLiveSteps.steps(working, members: [lead])
        XCTAssertEqual(steps.last?.text, "환불 답장 초안 다듬는 중"); XCTAssertEqual(steps.filter(\.now).count, 1)
        XCTAssertLessThanOrEqual(steps.count, 3)
        // 이 일을 맡기기 전에 적어 둔 '지금 하는 일'은 다른 일이다.
        lead.nowAt = "2026-12-23T02:00:00.000Z"
        XCTAssertFalse(RequestLiveSteps.steps(working, members: [lead]).contains { $0.text.contains("초안") })
        let received = OwnerRequest(id: "r2", projectId: "p", summary: "환불 답장", stage: .received)
        XCTAssertEqual(RequestLiveSteps.steps(received, members: []).map(\.now), [false, true])
    }

    func testSecretaryProjectsStartInChatUnlessANotificationIsOpening() {
        let router = Router(destination: .files)
        router.resetForProjectChange(chatFirst: false)
        XCTAssertEqual(router.destination, .files, "비서 모드가 아니면 보던 탭 그대로다")
        router.secretaryMenu = true; router.pendingDecisions = true
        router.resetForProjectChange(chatFirst: true)
        XCTAssertEqual(router.destination, .chat)
        XCTAssertFalse(router.secretaryMenu); XCTAssertFalse(router.pendingDecisions)
    }

    #if os(iOS)
    /// 왼쪽 메뉴: 손가락을 따라가고, 가던 쪽으로 반을 넘겼을 때만 열리고 닫힌다.
    func testDrawerFollowsTheFingerAndSettlesByWhereItWasGoing() {
        let width = SecretaryDrawerMath.width(screen: 390)
        XCTAssertEqual(width, 285); XCTAssertEqual(SecretaryDrawerMath.width(screen: 320), 234); XCTAssertEqual(SecretaryDrawerMath.width(screen: 440), 300)
        XCTAssertEqual(SecretaryDrawerMath.progress(from: 0, moved: width / 2, width: width), 0.5)
        XCTAssertEqual(SecretaryDrawerMath.progress(from: 0, moved: 900, width: width), 1)
        XCTAssertEqual(SecretaryDrawerMath.progress(from: 1, moved: 50, width: width), 1, "오른쪽으로 더 밀어도 떨어져 나오지 않는다")
        XCTAssertEqual(SecretaryDrawerMath.progress(from: 1, moved: -900, width: width), 0)
        XCTAssertTrue(SecretaryDrawerMath.opens(from: 0, projected: 200, width: width)); XCTAssertFalse(SecretaryDrawerMath.opens(from: 0, projected: 60, width: width))
        XCTAssertFalse(SecretaryDrawerMath.opens(from: 1, projected: -200, width: width)); XCTAssertTrue(SecretaryDrawerMath.opens(from: 1, projected: -60, width: width))
        XCTAssertFalse(SecretaryDrawerMath.opens(from: 0, projected: 60, width: 0), "화면 너비를 아직 모를 때")
        XCTAssertEqual(SecretaryDrawerMath.panelOffset(0, width: width), -(width + SecretaryDrawerMath.fade), "닫히면 스러지는 끝도 화면 밖에 있다")
        XCTAssertEqual(SecretaryDrawerMath.panelOffset(1, width: width), 0)
        XCTAssertEqual(SecretaryDrawerMath.backScale(0), 1); XCTAssertEqual(SecretaryDrawerMath.backShift(0), 0, "닫혀 있으면 화면은 그대로다")
        XCTAssertEqual(SecretaryDrawerMath.backScale(1), 0.92, accuracy: 0.0001)
    }
    #endif

    #if os(iOS)
    /// 상태 탭: 한 AI 의 두 창은 나란히 놓여 낮다. AI 가 셋이어도 컴퓨터까지 한 화면에 든다. 큰 글자에서는 한 줄에 하나씩이고, 값이 오기 전의 자리도 높이가 같다.
    func testLimitRowsStayShortSoTheComputerFitsOnTheFirstScreen() {
        func window(_ minutes: Int, _ used: Double) -> UsageLimitWindow {
            UsageLimitWindow(provider: "claude", window: minutes == 300 ? "five_hour" : "seven_day", windowMinutes: minutes, usedPct: used,
                             resetsAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(Double(minutes) * 50)), observedAt: ISO8601DateFormatter().string(from: Date()))
        }
        func height(_ windows: [UsageLimitWindow], width: CGFloat = 330, size: DynamicTypeSize = .large) -> CGFloat {
            UIHostingController(rootView: StatusLimitRow(row: HostLimitRow(cli: "claude", windows: windows), plan: "Max").environment(\.dynamicTypeSize, size))
                .sizeThatFits(in: CGSize(width: width, height: 2_000)).height
        }
        let two = height([window(300, 42), window(10_080, 100)])
        XCTAssertLessThan(two, 92); XCTAssertEqual(height([]), two, accuracy: 1, "값이 오기 전의 자리")
        XCTAssertLessThanOrEqual(height([window(300, 42)]), two, "창이 하나인 AI")
        XCTAssertGreaterThan(height([window(300, 42), window(10_080, 100)], size: .accessibility1), two * 1.5, "큰 글자는 한 줄에 하나")
        XCTAssertLessThan(height([window(300, 42), window(10_080, 100)], width: 290), 92, "가장 좁은 화면(320)")
    }
    #endif

    func testDecisionNotificationOpensInTheChat() {
        var route = NotificationRoute(target: .inbox(projectId: "p", decisionId: "d"))
        route.decisionInChat = true; route.chatMessageID = "m9"
        let atMessage = Router(destination: .home)
        atMessage.applyNotification(route, afterProjectChange: false, resetRevision: atMessage.projectResetRevision)
        XCTAssertEqual(atMessage.destination, .chat); XCTAssertEqual(atMessage.chatMessageID, "m9"); XCTAssertNil(atMessage.decisionID)
        // 비서 글이 아직 없으면 대화 위에 답 시트.
        route.chatMessageID = nil; route.decision = Decision(id: "d")
        let sheet = Router(destination: .home)
        sheet.applyNotification(route, afterProjectChange: false, resetRevision: sheet.projectResetRevision)
        XCTAssertEqual(sheet.destination, .chat); XCTAssertEqual(sheet.decisionSheet?.decision.id, "d")
        // 비서 모드가 아니면 지금처럼 결재함.
        let inbox = Router(destination: .home)
        inbox.applyNotification(NotificationRoute(target: .inbox(projectId: "p", decisionId: "d")), afterProjectChange: false, resetRevision: inbox.projectResetRevision)
        XCTAssertEqual(inbox.destination, .inbox); XCTAssertEqual(inbox.decisionID, "d")
    }

    func testTheLatestSecretaryMessageCarriesTheDecision() {
        var secretary = Member(id: "s"); secretary.kind = "secretary"
        var pm = Member(id: "pm"); pm.kind = "conductor"
        let messages = [message("m1", member: "s", decision: "d"), message("m2", member: "s", decision: "d"),
                        message("m3", member: "pm", decision: "d", channel: "team"), message("m4", member: "s", decision: "other")]
        XCTAssertEqual(AppStore.decisionMessage("d", in: messages, members: [secretary, pm])?.id, "m2")
        XCTAssertNil(AppStore.decisionMessage("none", in: messages, members: [secretary, pm]))
    }

    // MARK: 아잉이

    func testUnknownOrMissingCharacterFallsBackToThePurpleOne() throws {
        XCTAssertEqual(SecretaryCharacter(server: nil), .aing)
        XCTAssertEqual(SecretaryCharacter(server: "aing_from_the_future"), .aing)
        XCTAssertEqual(SecretaryCharacter(server: "aing_rainbow"), .rainbow)
        let old = try JSONDecoder().decode(ProjectSummary.self, from: Data(#"{"id":"p","secretaryMode":true}"#.utf8))
        XCTAssertNil(old.secretaryCharacter, "옛 서버")
        let project = try JSONDecoder().decode(Project.self, from: Data(#"{"id":"p","secretary":{"enabled":true,"character":"aing_gold"}}"#.utf8))
        XCTAssertEqual(project.secretaryMode?.modeOnly.character, "aing_gold")
    }

    func testPickerNamesTheOtherProjectsUsingEachCharacter() {
        func project(_ id: String, _ name: String, on: Bool, _ character: String?) -> ProjectSummary {
            var value = ProjectSummary(id: id, name: name); value.secretaryMode = on ? true : nil; value.secretaryCharacter = character
            return value
        }
        let users = SecretaryCharacterPicking.users([project("a", "가게", on: true, "aing_gold"), project("b", "블로그", on: true, "aing_ruby"),
                                                   project("c", "꺼진 곳", on: false, "aing_santa")], except: "a")
        XCTAssertEqual(users, [.ruby: "블로그"])
    }

    #if os(iOS)
    func testEveryCharacterHasBothFacesInTheApp() {
        for character in SecretaryCharacter.allCases {
            XCTAssertNotNil(UIImage(named: character.image(.calm)), character.rawValue)
            XCTAssertNotNil(UIImage(named: character.image(.worried)), character.rawValue)
        }
    }
    #endif

    func testPickingACharacterIsKeptByTheServer() async throws {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        defer { store.prepareForReplacement() }
        try await waitWhile({ !(store.connectionStatus == .connected && store.canWrite) }, timeout: .seconds(15))
        let project = try XCTUnwrap(store.projects.first { $0.secretaryMode == true })
        let failure = await store.pickSecretaryCharacter(.busan, projectID: project.id)
        XCTAssertNil(failure)
        XCTAssertEqual(store.projects.first { $0.id == project.id }?.secretaryCharacter, "aing_busan")
    }

    // MARK: 움직임

    func testOnlyNewMessagesAtTheEndRise() {
        let old = [message("1"), message("2")]
        XCTAssertEqual(ChatArrivals.appended(old: old, new: old + [message("3")]), ["3"])
        XCTAssertEqual(ChatArrivals.appended(old: old, new: old), [])
        XCTAssertEqual(ChatArrivals.appended(old: old, new: [message("0")] + old), [], "이전 글을 불러온 것")
        XCTAssertEqual(ChatArrivals.appended(old: [], new: old), [], "처음 여는 대화")
        XCTAssertEqual(ChatArrivals.appended(old: old, new: old + (3...9).map { message("\($0)") }), [], "한꺼번에 많이 온 것(다시 연결)")
        let box = ChatArrivals(); box.mark(["3"])
        XCTAssertTrue(box.contains("3")); box.finish("3"); XCTAssertFalse(box.contains("3"), "한 번만 떠오른다")
    }

    func testFollowingStopsByItselfWhenTheEndIsMissed() async throws {
        let watch = ChatBlankWatch()
        XCTAssertFalse(watch.gliding)
        watch.beginGlide(); XCTAssertTrue(watch.gliding)
        watch.endGlide(); XCTAssertFalse(watch.gliding)
        watch.beginGlide()
        try await Task.sleep(for: ChatThreadLayout.glideTime + .milliseconds(200))
        XCTAssertFalse(watch.gliding, "끝내기를 놓쳐도 맨 아래 따라가기가 멈춘 채 남지 않는다")
    }
}

/// 0.3.4: 사무실에서 비서는 팀장 자리에 앉지 않는다. 맨 윗줄 총괄(PM) 옆의 제 책상에 앉는다.
@MainActor
final class SecretaryOfficeTests: XCTestCase {
    private func member(_ id: String, _ kind: String) -> Member { var value = Member(id: id); value.kind = kind; value.name = id; return value }
    private func map(_ members: [Member], width: CGFloat, wide: Bool = false) -> OfficeMap {
        OfficeMap.build(OfficeLayoutInput(members: members, placeholder: false, width: width, displayScale: wide ? 2 : 3, wide: wide,
                                          decor: OfficeDecor(desks: Dictionary(uniqueKeysWithValues: members.map { ($0.id, OfficeDeskDecor()) }))))
    }

    func testSecretarySitsBesideTheLeadAndNeverInTheTeamRows() throws {
        for (width, wide) in [(300, false), (350, false), (400, false), (620, true), (1100, true)] as [(CGFloat, Bool)] {
            for count in 0...10 {
                let team = (0..<count).map { member("w\($0)", "worker") }
                let with = map([member("pm", "conductor"), member("s", "secretary")] + team, width: width, wide: wide)
                let without = map([member("pm", "conductor")] + team, width: width, wide: wide)
                let label = "폭 \(width) 팀장 \(count)"
                let lead = try XCTUnwrap(with.desks.first { $0.id == "pm" }), seat = try XCTUnwrap(with.desks.first { $0.id == "s" })
                XCTAssertLessThan(seat.cell.maxX, lead.cell.minX, label)
                XCTAssertGreaterThanOrEqual(seat.cell.minX, 0, label)
                XCTAssertLessThanOrEqual(lead.cell.maxX, with.size.width, label)
                XCTAssertEqual(seat.origin.y + 13, lead.origin.y + 14, "두 책상 앞선이 나란하다")
                for desk in with.desks where desk.id.hasPrefix("w") { XCTAssertGreaterThan(desk.cell.minY, seat.origin.y + 13, label) }
                // 팀장 자리는 비서가 없을 때와 똑같다.
                XCTAssertEqual(with.pixel, without.pixel, label); XCTAssertEqual(with.size, without.size, label)
                XCTAssertEqual(with.desks.filter { $0.id.hasPrefix("w") }.map(\.cell), without.desks.filter { $0.id.hasPrefix("w") }.map(\.cell), label)
                // 비서 자리에서 PM·팀장 자리로 걸어갈 길이 있다.
                let from = try XCTUnwrap(with.walk.nearestOpen(to: seat.approach))
                for desk in with.desks where desk.id != "s" {
                    let to = try XCTUnwrap(with.walk.nearestOpen(to: desk.approach))
                    XCTAssertNotNil(with.walk.route(from: from, to: to), "\(label) → \(desk.id)")
                }
            }
        }
    }

    func testListPutsTheSecretaryAndTheLeadAboveTheTeam() {
        XCTAssertEqual([member("w", "worker"), member("pm", "conductor"), member("s", "secretary")].sorted { OfficeView.tier($0) < OfficeView.tier($1) }.map(\.id),
                       ["s", "pm", "w"])
    }

    #if os(iOS)
    /// 머리의 프로젝트 이름은 상태 글 아래 제 줄을 쓴다. 아무리 길어도 정한 폭을 넘지 않고, 짧으면 내용만큼만 넓다.
    func testHeaderNameKeepsItsOwnLineAndNeverGrowsPastTheCap() throws {
        func size(_ name: String) throws -> CGSize {
            let store = AppStore(persistCredentials: false)
            store.selectedProjectID = "p"
            store.state = ProjectState(project: Project(id: "p", name: name), members: [], decisions: [])
            XCTAssertEqual(store.shownProjectName, name)
            let view = CappedWidth(max: 270) { VStack(spacing: 0) { Text(verbatim: "대기 중").font(.footnote); ProjectNameLine(font: .caption2) } }.environment(store)
            return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 393, height: 800))
        }
        let short = try size("가게"), long = try size(String(repeating: "아주 긴 프로젝트 이름 ", count: 12))
        XCTAssertLessThan(short.width, 120); XCTAssertLessThanOrEqual(long.width, 270.5); XCTAssertGreaterThan(long.width, 200)
        XCTAssertEqual(short.height, long.height, accuracy: 0.5, "이름이 길어도 한 줄이다")
        XCTAssertEqual(AppStore(persistCredentials: false).shownProjectName, "", "아직 모르면 앱 이름을 프로젝트 이름처럼 보이지 않는다")
    }
    #endif

    // MARK: 비서 글마다의 알림

    private func link(_ kind: String, project: String = "p", member: String = "s", server: String = "11111111-1111-4111-8111-111111111111") -> NotificationLink? {
        let target = "{\"screen\":\"chat\",\"projectId\":\"\(project)\",\"memberId\":\"\(member)\",\"messageId\":\"m1\"}"
        return NotificationLink.parse(metadata: Data("{\"v\":1,\"serverId\":\"\(server)\",\"eventId\":\"22222222-2222-4222-8222-222222222222\",\"kind\":\"\(kind)\",\"target\":\(target)}".utf8))
    }

    func testSecretaryMessageNotificationOpensItsChat() throws {
        let value = try XCTUnwrap(link("secretary_reply"))
        XCTAssertEqual(value.target, .chat(projectId: "p", memberId: "s", messageId: "m1"))
        XCTAssertTrue(value.isChat(serverID: "11111111-1111-4111-8111-111111111111", projectID: "p", memberID: "s"))
        XCTAssertFalse(value.isChat(serverID: "11111111-1111-4111-8111-111111111111", projectID: "p", memberID: "w"))
        XCTAssertFalse(value.isChat(serverID: "11111111-1111-4111-8111-111111111111", projectID: "q", memberID: "s"))
        XCTAssertFalse(value.isChat(serverID: "33333333-3333-4333-8333-333333333333", projectID: "p", memberID: "s"))
    }

    func testForegroundBannerIsOnlyForSecretaryMessagesOfThisServer() throws {
        let store = AppStore()
        store.serverID = "11111111-1111-4111-8111-111111111111"
        XCTAssertTrue(store.showsForegroundBanner(try XCTUnwrap(link("secretary_reply"))), "대화를 보고 있지 않으면 배너가 뜬다")
        XCTAssertFalse(store.showsForegroundBanner(try XCTUnwrap(link("report_complete"))), "비서 모드가 아닌 프로젝트의 보고는 예전처럼 조용하다")
        XCTAssertFalse(store.showsForegroundBanner(try XCTUnwrap(link("secretary_reply", server: "33333333-3333-4333-8333-333333333333"))))
    }
}
