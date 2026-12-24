import Foundation
import XCTest
@testable import IAMCEO

private actor FakePages: MemberRecordService {
    private var pages: [Result<MessagePage, APIError>]
    private(set) var asked: [String?] = []
    init(_ pages: Result<MessagePage, APIError>...) { self.pages = pages }
    func messagePage(projectID: String, scope: MessageScope, cursor: String?, limit: Int) async throws -> MessagePage {
        asked.append(cursor)
        return try pages.removeFirst().get()
    }
}

/// 앱 위에 떠 있는 시트.
@MainActor private final class Cover { var up = true }

/// 0.4.1: 지난 기록 찾기(capabilities.recall)를 켠 비서 모드에서 팀 소식 칸과 팀장 대화방을 없앤다. 꺼진 서버는 앞 판과 같다.
@MainActor final class RoomsHiddenTests: XCTestCase {
    private let mode = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")
    private let roster = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor"),
                          Member(id: "s", projectId: "p", name: "비서", kind: "secretary"),
                          Member(id: "w", projectId: "p", name: "화면", kind: "worker")]

    private func team(_ id: String, by member: String? = nil, to target: String? = nil, kind: String = "완료", at: String = "1", delivery: String? = nil) -> Message {
        var message = Message(id: id, projectId: "p", at: at, mine: member == nil, memberId: member, kind: member == nil ? "나" : kind, body: "본문 \(id)", targetMemberId: target)
        message.channel = "team"; message.delivery = delivery
        return message
    }
    private var messages: [Message] {
        [Message(id: "own", projectId: "p", at: "1", mine: true, body: "맡길게요"), Message(id: "ans", projectId: "p", at: "2", memberId: "s", kind: "답변", body: "네"),
         team("pm1", by: "pm", at: "3"), team("w1", by: "w", at: "4"), team("old", by: "gone", at: "5"), team("w2", by: "w", at: "6")]
    }
    private func makeStore(recall: Bool = true, secretary: ProjectSecretary?, defaults: UserDefaults? = nil) throws -> AppStore {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false, navigationDefaults: defaults)
        store.selectedProjectID = "p"
        store.serverFeatures = ServerFeatures(recall: recall)
        store.state = ProjectState(project: Project(id: "p", secretary: secretary), members: roster, messages: messages)
        return store
    }
    private func phone(_ store: AppStore) -> Router {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        store.registerRouter(router)
        return router
    }
    private func mac(_ store: AppStore) -> Router {
        let router = Router(destination: .chat, usesPhoneNavigation: false)
        store.registerRouter(router)
        return router
    }

    // MARK: 조건

    func testOnlyASecretaryProjectOnAServerThatRecalls() throws {
        for secretary in [true, false] { for recall in [true, false] { for archive in [true, false] {
            XCTAssertEqual(RoomsHidden.applies(secretaryMode: secretary, recall: recall, archive: archive), secretary && recall && !archive)
        } } }
        XCTAssertTrue(RoomsHidden.recall(answered: true, remembered: false)); XCTAssertFalse(RoomsHidden.recall(answered: false, remembered: true))
        XCTAssertTrue(RoomsHidden.recall(answered: nil, remembered: true)); XCTAssertFalse(RoomsHidden.recall(answered: nil, remembered: nil))
        let on = try makeStore(secretary: mode), off = try makeStore(recall: false, secretary: mode), plain = try makeStore(secretary: nil)
        defer { for store in [on, off, plain] { store.prepareForReplacement() } }
        XCTAssertTrue(on.roomsHidden); XCTAssertFalse(off.roomsHidden); XCTAssertFalse(plain.roomsHidden)
        on.state?.project.secretary = nil
        XCTAssertFalse(on.roomsHidden, "비서 모드를 끄면 앞 판으로 돌아간다")
    }

    /// 다시 붙는 동안에는 같은 서버의 마지막 답을 쓴다. 다른 서버의 답은 섞이지 않는다.
    func testRemembersTheAnswerPerServer() throws {
        let name = "iamceo.rooms.\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = try makeStore(recall: false, secretary: mode, defaults: defaults)
        defer { store.prepareForReplacement() }
        store.writeNamespace = "one"
        store.settleRecall(answer: nil); XCTAssertFalse(store.roomsHidden, "물어본 적이 없으면 앞 판")
        store.settleRecall(answer: true); XCTAssertTrue(store.roomsHidden)
        store.settleRecall(answer: nil); XCTAssertTrue(store.roomsHidden)
        store.recallMemory = false; store.writeNamespace = "two"
        store.settleRecall(answer: nil); XCTAssertFalse(store.roomsHidden)
        store.writeNamespace = "one"
        store.settleRecall(answer: nil); XCTAssertTrue(store.roomsHidden)
        store.settleRecall(answer: false); XCTAssertFalse(store.roomsHidden)
        store.settleRecall(answer: nil); XCTAssertFalse(store.roomsHidden, "꺼졌다는 답도 기억한다")
        store.settleRecall(answer: true); store.forgetRecall()
        store.settleRecall(answer: nil); XCTAssertFalse(store.roomsHidden, "연결을 지우면 잊는다")
    }

    func testSettlesOpenWindowsWhenTheSwitchMoves() throws {
        let store = try makeStore(recall: false, secretary: mode); defer { store.prepareForReplacement() }
        let window = mac(store), draft = DraftStore.key(project: "p", target: "w")
        window.chatTarget = "w"; store.drafts.setText("쓰던 글", for: draft)
        store.settleRooms()
        XCTAssertEqual(window.chatTarget, "w", "꺼진 서버에서는 보던 칸 그대로")
        store.serverFeatures = ServerFeatures(recall: true); store.settleRooms()
        XCTAssertNil(window.chatTarget)
        XCTAssertTrue(store.drafts.hasContent(for: draft), "쓰던 글은 남는다")
        window.directTarget = "pm"
        var next = try XCTUnwrap(store.state)
        next.members = [Member(id: "pm2", projectId: "p", kind: "conductor")] + roster.dropFirst()
        next.project.secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm2")
        store.state = next
        XCTAssertNil(window.directTarget, "바뀐 앞 PM 에게 보내지 않는다")
        window.directTarget = "w"; store.serverFeatures = ServerFeatures(); store.settleRooms()
        XCTAssertNil(window.directTarget)
    }

    // MARK: 가던 길

    func testPlaces() {
        func place(_ target: String?, _ message: String?, _ inTeam: Bool?, secretary: Bool = false, roster: Bool = true) -> RoomsHidden.Place {
            RoomsHidden.place(target: target, messageID: message, inTeam: inTeam, targetIsSecretary: secretary, onRoster: roster)
        }
        XCTAssertEqual(place(nil, nil, nil, secretary: true), .secretary(messageID: nil))
        XCTAssertEqual(place(nil, "m", nil, secretary: true), .secretary(messageID: "m"))
        XCTAssertEqual(place(nil, "m", true, secretary: true), .record(messageID: "m"), "비서 대화로 부른 팀 글도 막다른 곳이 되지 않는다")
        XCTAssertEqual(place("s", "m", false, secretary: true), .secretary(messageID: "m"))
        XCTAssertEqual(place("w", nil, nil), .member("w")); XCTAssertEqual(place("w", "m", true), .record(messageID: "m"))
        XCTAssertEqual(place("w", "m", nil), .record(messageID: "m"), "받아 두지 않은 글은 한 장이 서버에서 읽는다")
        XCTAssertEqual(place("pm", "m", false), .secretary(messageID: "m"), "모드를 켜기 전 총괄의 글은 비서 대화에 있다")
        XCTAssertEqual(place("gone", "m", nil, roster: false), .record(messageID: "m")); XCTAssertEqual(place("gone", nil, nil, roster: false), .team)
    }

    func testServerWithoutRecallKeepsTheRooms() throws {
        let store = try makeStore(recall: false, secretary: mode); defer { store.prepareForReplacement() }
        for router in [phone(store), mac(store)] {
            for target in ["w", "pm"] {
                router.openChat(target, messageID: "\(target)1")
                XCTAssertEqual(router.chatTarget, target); XCTAssertEqual(router.chatMessageID, "\(target)1"); XCTAssertNil(router.recordSource)
            }
        }
        #if os(iOS)
        XCTAssertNil(SecretaryComposerDock.target(route: .member("pm"), store: store))
        #endif
        XCTAssertEqual(store.navBadge(for: .team), 0); XCTAssertFalse(store.opensAsRecord(.result("w1")))
    }

    func testOldRoadsLeadToTheNewPlaces() throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        for id in ["w1", "pm1", "old"] {
            let router = phone(store)
            router.go(.home); router.openChat("w", messageID: id)
            XCTAssertEqual(router.recordSource?.sources.map(\.id), [id]); XCTAssertEqual(router.recordSource?.single, true)
            XCTAssertEqual(router.destination, .home, "뒤 화면은 그대로다"); XCTAssertNil(router.chatTarget)
        }
        let person = phone(store); person.openChat("w")
        XCTAssertEqual(person.phonePaths[.chat], [.member("w")]); XCTAssertNil(person.chatTarget)
        let desk = mac(store); desk.openChat("pm")
        XCTAssertEqual(desk.memberID, "pm"); XCTAssertNil(desk.chatTarget)
        let secretary = phone(store); secretary.go(.home); secretary.openChat("s", messageID: "ans")
        XCTAssertEqual(secretary.destination, .chat); XCTAssertEqual(secretary.chatMessageID, "ans"); XCTAssertNil(secretary.chatTarget); XCTAssertNil(secretary.recordSource)
        let nobody = phone(store); nobody.openChat("gone"); XCTAssertEqual(nobody.destination, .team)
        // 비서 대화가 찾던 글이 팀 글이었다: 찾기를 끝내고 한 장으로.
        let seeking = phone(store); seeking.chatMessageID = "w1"; seeking.openChat(nil, messageID: "w1")
        XCTAssertNil(seeking.chatMessageID); XCTAssertEqual(seeking.recordSource?.messageID, "w1")
        let correction = phone(store); correction.openCorrection("w2"); XCTAssertEqual(correction.recordSource?.messageID, "w2")
        correction.recordSource = nil; correction.openCorrection("ans"); XCTAssertEqual(correction.chatMessageID, "ans"); XCTAssertNil(correction.recordSource)
        let last = phone(store); last.openLastReport(of: "w"); XCTAssertEqual(last.recordSource?.messageID, "w2")
    }

    func testOldNotificationOpensOverTheSecretaryChat() throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        func tap(_ target: String?, _ message: String?, notice: String? = nil) -> Router {
            let router = phone(store); router.go(.home)
            router.applyNotification(NotificationRoute(target: .chat(projectId: "p", memberId: target, messageId: message ?? "x"), chatTarget: target, chatMessageID: message, notice: notice),
                                     afterProjectChange: false, resetRevision: router.projectResetRevision)
            XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.chatTarget)
            return router
        }
        for target in ["w", "pm"] { XCTAssertEqual(tap(target, "\(target)1").recordSource?.messageID, "\(target)1") }
        let answer = tap(nil, "ans"); XCTAssertNil(answer.recordSource); XCTAssertEqual(answer.chatMessageID, "ans")
        let gone = tap(nil, nil, notice: "보고를 찾을 수 없습니다."); XCTAssertNil(gone.recordSource); XCTAssertEqual(gone.navigationNotice, "보고를 찾을 수 없습니다.")
    }

    /// 화면이 스스로 띄운 시트(보낼 글 목록, 계정·사용량) 위에서 누른 알림: 얼마 뒤에 닫든 그 글이 열린다.
    func testRecordWaitsUntilTheSheetOnTopIsClosed() async throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        func tap(_ message: String) -> (Router, Cover) {
            let router = phone(store), cover = Cover()
            router.coveredBySheet = { cover.up }
            router.applyNotification(NotificationRoute(target: .chat(projectId: "p", memberId: "w", messageId: message), chatTarget: "w", chatMessageID: message),
                                     afterProjectChange: false, resetRevision: router.projectResetRevision)
            XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.recordSource)
            return (router, cover)
        }
        let (router, cover) = tap("w1")
        try await Task.sleep(for: .milliseconds(2300))
        XCTAssertNil(router.recordSource, "시트가 덮은 동안에는 띄우지 않는다")
        router.leaveForeground()
        cover.up = false
        await pollUntil("닫은 뒤 그 글") { router.recordSource?.messageID == "w1" }
        // 기다리는 동안 다른 글을 열면 나중 것만 뜬다.
        let (twice, lid) = tap("w1")
        twice.showRecord(messageID: "w2"); lid.up = false
        await pollUntil("나중 것") { twice.recordSource != nil }
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(twice.recordSource?.messageID, "w2")
        // 다른 곳으로 옮겼거나 프로젝트가 바뀌었으면 뜨지 않는다.
        let leavers: [(Router) -> Void] = [{ $0.go(.files) }, { $0.resetForProjectChange() }, { $0.resetForConnectionChange() }]
        for leave in leavers {
            let (gone, top) = tap("w1")
            leave(gone); top.up = false
            try await Task.sleep(for: .milliseconds(250))
            XCTAssertNil(gone.recordSource)
        }
    }

    /// 팀장 상세에서 연 터미널의 '최근 보고 보기', 상세 위에 연 아잉이 화면의 직접 쓰기: 같은 상세를 한 겹 더 쌓지 않는다.
    func testAnOpenDetailIsNotPushedTwice() throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        let terminal = phone(store)
        terminal.showMember("w"); terminal.openChat("w")
        XCTAssertEqual(terminal.phonePaths[.chat], [.member("w")])
        terminal.openChat("pm"); XCTAssertEqual(terminal.phonePaths[.chat], [.member("w"), .member("pm")], "다른 사람은 그 위에 연다")
        let stage = phone(store)
        stage.showMember("w"); stage.openAingStage(); stage.writeDirectly(to: "w")
        XCTAssertNil(stage.aingStage); XCTAssertEqual(stage.phonePaths[.chat], [.member("w")])
    }

    /// iPhone 팀 탭의 '목록': 자도 위에 남는 PM 과, 쓰던 글이나 보류된 말이 있는 팀장이 잠든 사람들 사이에 또 나오지 않는다.
    func testSleepersKeptOnTopAreListedOnce() throws {
        var people = roster + [Member(id: "held", projectId: "p", name: "자료", kind: "worker"), Member(id: "zz", projectId: "p", name: "시험", kind: "worker")]
        for i in people.indices { people[i].status = "asleep" }
        for recall in [true, false] {
            let store = try makeStore(recall: recall, secretary: mode); defer { store.prepareForReplacement() }
            store.state?.members = people
            store.state?.messages = messages + [team("x", to: "held", at: "7", delivery: "held")]
            store.drafts.setText("쓰던 글", for: DraftStore.key(project: "p", target: "w"))
            let stays: (Member) -> Bool = { OfficeRoomText.staysListed($0, store: store) }
            XCTAssertEqual(OfficeView.nowList(people, staysListed: stays).map(\.id), recall ? ["pm", "w", "held"] : [])
            XCTAssertEqual(OfficeView.wholeList(people, staysListed: stays).map(\.id), recall ? ["pm", "w", "held", "s", "zz"] : ["pm", "s", "w", "held", "zz"])
        }
    }

    func testRequestBoardJumps() throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        XCTAssertTrue(store.opensAsRecord(.result("w1"))); XCTAssertTrue(store.opensAsRecord(.teamRecord("unknown")))
        XCTAssertFalse(store.opensAsRecord(.ownerMessage("own"))); XCTAssertFalse(store.opensAsRecord(.ownerMessage("unknown")))
        let router = phone(store); router.requestBoardSheet = true
        store.openRequestJump(.result("w1"), router: router)
        XCTAssertTrue(router.requestBoardSheet, "요청판은 그대로 두고 그 위에 연다"); XCTAssertEqual(router.recordSource?.messageID, "w1")
    }

    // MARK: 직접 쓰기

    func testWritesDirectlyToStaffAndThePM() async throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        let desk = mac(store), before = desk.focusComposer
        desk.writeDirectly(to: "pm")
        XCTAssertEqual(desk.directTarget, "pm"); XCTAssertNil(desk.chatTarget, "보는 대화는 비서 대화 그대로"); XCTAssertNotEqual(desk.focusComposer, before)
        desk.writeDirectly(to: "s"); desk.writeDirectly(to: "gone")
        XCTAssertEqual(desk.directTarget, "pm", "비서와 명부에 없는 사람은 직접 쓰는 이가 아니다")
        let hand = phone(store), focus = hand.dockFocus
        hand.recordSource = RecordSourceSelection(messageID: "w1", projectID: "p", sources: [], single: true)
        hand.writeDirectly(to: "w")
        XCTAssertNil(hand.recordSource); XCTAssertEqual(hand.phonePaths[.chat], [.member("w")]); XCTAssertNil(hand.directTarget)
        for _ in 0..<60 where hand.dockFocus == focus { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNotEqual(hand.dockFocus, focus, "상세가 열린 뒤 커서를 놓는다")
        #if os(iOS)
        XCTAssertEqual(SecretaryComposerDock.target(route: .member("w"), store: store), "w"); XCTAssertEqual(SecretaryComposerDock.target(route: .member("pm"), store: store), "pm")
        XCTAssertNil(SecretaryComposerDock.target(route: .member("s"), store: store)); XCTAssertNil(SecretaryComposerDock.target(route: nil, store: store))
        #endif
    }

    func testUndeliveredWordsShowOnTheTeamTab() throws {
        let store = try makeStore(secretary: mode); defer { store.prepareForReplacement() }
        XCTAssertEqual(store.navBadge(for: .team), 0)
        store.state?.messages = messages + [team("x1", to: "w", at: "7", delivery: "failed"), team("x2", to: "pm", at: "8", delivery: "held"),
                                            Message(id: "x3", projectId: "p", at: "9", mine: true, delivery: "failed")]
        XCTAssertEqual(store.directWordProblems, ["w": "failed", "pm": "held"], "비서에게 한 말은 비서 대화에 있다")
        XCTAssertEqual(store.navBadge(for: .team), 2); XCTAssertTrue(store.navBadgeDanger(for: .team))
        XCTAssertEqual(store.lastReports.mapValues(\.id), ["w": "w2", "pm": "pm1", "gone": "old"])
    }

    // MARK: 최근 보고

    func testRecordsJoinPagesWithoutGapsOrRepeats() async {
        func page(_ items: [Message], next: String?) -> Result<MessagePage, APIError> {
            .success(MessagePage(projectId: "p", scope: .team, items: items, nextCursor: next, hasOlder: next != nil))
        }
        let server = FakePages(page([team("w2", by: "w", at: "6"), team("pm1", by: "pm", at: "3")], next: "a"),
                               .failure(APIError(status: 500, message: "잠시 뒤")),
                               page([team("w0", by: "w", at: "2")], next: "b"), page([team("pm0", by: "pm", at: "1")], next: nil))
        let model = MemberRecordsModel(), live = [team("pm1", by: "pm", at: "3"), team("w2", by: "w", at: "6")]
        let byPM: (Message) -> Bool = { MemberRecordFilter.report($0, by: "pm", everyone: false) }
        await model.loadOlder(projectID: "p", scope: .team, service: nil, live: live, matches: byPM); XCTAssertTrue(model.failed)
        await model.loadOlder(projectID: "p", scope: .team, service: server, live: live, matches: byPM)
        XCTAssertTrue(model.failed, "두 번째 쪽에서 끊겼다"); XCTAssertTrue(model.hasOlder); XCTAssertEqual(model.rows(live: live, matches: byPM).map(\.id), ["pm1"])
        await model.loadOlder(projectID: "p", scope: .team, service: server, live: live, matches: byPM)
        XCTAssertFalse(model.failed); XCTAssertFalse(model.hasOlder); XCTAssertFalse(model.loading)
        XCTAssertEqual(model.rows(live: live, matches: byPM).map(\.id), ["pm1", "pm0"])
        XCTAssertEqual(model.rows(live: live) { MemberRecordFilter.report($0, by: "pm", everyone: true) }.map(\.id), ["w2", "pm1", "w0", "pm0"])
        await model.loadOlder(projectID: "p", scope: .team, service: server, live: live, matches: byPM)
        let asked = await server.asked
        XCTAssertEqual(asked, [nil, "a", "a", "b"], "실패한 쪽부터 잇고, 끝난 뒤에는 묻지 않는다")
    }

    func testRecordFilters() {
        let mine = team("a", to: "w"), report = team("b", by: "w")
        XCTAssertTrue(MemberRecordFilter.direct(mine, to: "w")); XCTAssertFalse(MemberRecordFilter.direct(mine, to: "pm")); XCTAssertFalse(MemberRecordFilter.direct(report, to: "w"))
        XCTAssertTrue(MemberRecordFilter.report(report, by: "w", everyone: false)); XCTAssertFalse(MemberRecordFilter.report(mine, by: "w", everyone: false))
        XCTAssertEqual(MemberRecordFilter.scope(member: roster[0], isPM: true), .team); XCTAssertEqual(MemberRecordFilter.scope(member: roster[2], isPM: false), .member(memberId: "w"))
    }

    func testHeldRecordNeedsNoServer() async {
        let source = MessageSource(kind: .message, id: "w1", by: .team), held = team("w1", by: "w"), model = RecordSourceModel()
        await model.load(source, projectID: "p", held: held, service: nil)
        XCTAssertEqual(model.phase, .ready(.message(held)))
        XCTAssertEqual(RecordSourceText.heading(single: true, record: held), "보고")
        for record in [team("m", to: "w"), team("n", by: "w", kind: "시스템")] { XCTAssertEqual(RecordSourceText.heading(single: true, record: record), "원래 기록") }
        XCTAssertEqual(RecordSourceText.heading(single: false, record: held), "원래 기록", "비서 답의 근거로 연 장은 그대로")
    }

    // MARK: Mac 배치

    func testLayoutWithoutTheRecipientList() {
        XCTAssertEqual(RequestBoardLayout.leading(roomsHidden: false), 231); XCTAssertEqual(RequestBoardLayout.leading(roomsHidden: true), 0)
        XCTAssertFalse(RequestBoardLayout.fits(detailWidth: 1131)); XCTAssertTrue(RequestBoardLayout.fits(detailWidth: 1132))
        XCTAssertFalse(RequestBoardLayout.fits(detailWidth: 900, roomsHidden: true)); XCTAssertTrue(RequestBoardLayout.fits(detailWidth: 901, roomsHidden: true))
    }
}
