import Foundation
import XCTest
@testable import IAMCEO

/// 0.5.0 비서 AI 자동 전환: 서버가 알려 준 상태를 그대로 그리고(대화의 버튼, 한도 카드의 줄, 상태 글, 설정), 알림은 서버가 정한 대로만 낸다.
/// 이 기능을 모르는 서버에서는 아무것도 달라지지 않는다.
@MainActor final class SecretaryAiSwitchTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }
    private func object(_ value: some Encodable) throws -> NSDictionary? { try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? NSDictionary }
    private let seoul = TimeZone(identifier: "Asia/Seoul")!
    private let resetsAt = "2026-12-31T18:02:00.000Z"

    private func ai(_ state: SecretaryAiSwitch.State, to: String? = nil) -> SecretaryAiSwitch {
        SecretaryAiSwitch(state: state, episode: "as_1", from: "gemini", to: to, resetsAt: resetsAt, messageId: "m1", choices: state == .asking ? ["claude"] : [])
    }
    private func makeStore(_ value: SecretaryAiSwitch?, knows: Bool = true, setup: SecretarySetup? = nil) throws -> AppStore {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false, navigationDefaults: nil)
        store.selectedProjectID = "p"
        store.serverSecretaryAlways = true; store.serverSecretaryMode = true; store.serverSecretaryChat = true; store.serverCapabilitiesAnswered = true
        store.serverFeatures = ServerFeatures(CapabilityFlags(secretaryAutoSwitch: knows))
        let secretary = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm", setup: setup, aiSwitch: value)
        store.state = ProjectState(project: Project(id: "p", secretary: secretary),
                                   members: [Member(id: "s", projectId: "p", name: "아잉이", kind: "secretary", cli: value?.to ?? "gemini"), Member(id: "pm", projectId: "p", name: "총괄", kind: "conductor")],
                                   messages: [Message(id: "m0", projectId: "p", at: "1", mine: true, body: "지난 글")])
        return store
    }

    // MARK: 서버의 답 읽기

    func testReadsTheStateAndIgnoresWhatItDoesNotKnow() throws {
        let project = try decode(Project.self, #"{"id":"p","secretary":{"enabled":true,"cli":"gemini","aiSwitch":{"state":"switched","episode":"as_7f3a","from":"gemini","to":"claude","window":"weekly","resetsAt":"2026-12-31T18:02:00.000Z","since":"2026-12-28T04:10:22.000Z","messageId":"msg_91"}}}"#)
        let value = try XCTUnwrap(project.secretary?.modeOnly.aiSwitch, "대화 화면이 보는 값에도 남는다")
        XCTAssertEqual([value.episode, value.from, value.to, value.messageId], ["as_7f3a", "gemini", "claude", "msg_91"])
        XCTAssertEqual(value.borrowed, "claude"); XCTAssertTrue(value.known)
        XCTAssertFalse(try decode(SecretaryAiSwitch.self, #"{"state":"napping","episode":"e","from":"gemini"}"#).known, "모르는 상태는 없는 것으로 본다")
        XCTAssertFalse(try decode(SecretaryAiSwitch.self, #"{"state":"switched","episode":"e","from":"gemini","to":null}"#).known)
        XCTAssertEqual(try decode(SecretaryAiSwitch.self, #"{"state":"asking","episode":"e","from":"gemini","choices":["claude","codex"]}"#).choices, ["claude", "codex"])
        XCTAssertEqual(try decode(Project.self, #"{"id":"p","secretary":{"enabled":true,"cli":"gemini","aiSwitch":7}}"#).secretary?.cli, "gemini", "모양이 어긋나도 나머지는 읽는다")

        let message = try decode(Message.self, #"{"id":"m","secretaryAi":{"event":"returned","episode":"e","from":"gemini","to":"claude","alert":"quiet"}}"#)
        XCTAssertEqual(message.secretaryAi, MessageSecretaryAi(event: .returned, episode: "e", from: "gemini", to: "claude", alert: .quiet))
        XCTAssertEqual(try decode(MessageSecretaryAi.self, #"{"event":"switched","episode":"e","from":"gemini","to":"claude","alert":"siren"}"#).alert, .silent, "모르는 값이면 알리지 않는다")
        XCTAssertNil(try decode(Message.self, #"{"id":"m"}"#).secretaryAi)
        XCTAssertEqual(try decode(ProjectSummary.self, #"{"id":"p","secretaryAiSwitch":{"from":"gemini","to":"claude","resetsAt":null}}"#).secretaryAiSwitch, SecretaryAiSwitchSummary(from: "gemini", to: "claude"))
    }

    /// 새 앱과 옛 서버: 값이 어쩌다 실려 와도 능력 값이 없으면 아무것도 보이지 않는다.
    func testAServerWithoutTheFeatureShowsNothing() throws {
        let store = try makeStore(ai(.switched, to: "claude"), knows: false)
        XCTAssertNil(store.secretaryAiSwitch); XCTAssertFalse(store.offersAiSwitchActions)
        XCTAssertEqual(store.secretaryStatus.text, String(localized: "쉬는 중"))
        XCTAssertNil(SecretaryAiMessageButtons.state(store, messageID: "m1"))
        store.bootstrap = try decode(Bootstrap.self, #"{"projects":[{"id":"p","secretaryAiSwitch":{"from":"gemini","to":"claude"}}]}"#)
        XCTAssertEqual(store.switchedSecretaries, [])
        XCTAssertNil(try decode(Settings.self, "{}").secretaryAutoSwitch)
        XCTAssertFalse(ServerFeatures(nil).secretaryAutoSwitch)
    }

    // MARK: 상태 글과 버튼

    func testStatusNamesTheBorrowedAIOnlyWhileIdle() throws {
        func text(_ value: SecretaryAiSwitch?, decisions: Int = 0, open: Int = 0, members: [Member] = []) -> SecretaryStatus {
            .resolve(members: members, decisions: decisions, requests: OwnerRequestSummary(open: open, blocked: 0), ai: value)
        }
        XCTAssertEqual(text(ai(.switched, to: "claude")).text, "쉬는 중 · 지금은 Claude")
        XCTAssertEqual(text(ai(.returning, to: "claude"), open: 2).text, "진행 중인 요청 2건 · 지금은 Claude")
        XCTAssertEqual(text(ai(.switched, to: "claude"), decisions: 1).text, "결재 1건 기다리는 중", "기다리는 글에는 붙이지 않는다")
        let busy = Member(id: "w", name: "문구", kind: "worker", status: "working", now: "표를 만드는 중")
        XCTAssertEqual(text(ai(.switched, to: "claude"), members: [busy]).text, "표를 만드는 중")
        XCTAssertEqual(text(nil).text, "쉬는 중")
        // 한도에 걸린 비서는 명부에서 오류로 온다. 고장난 것처럼 말하지 않는다.
        let limited = Member(id: "s", name: "아잉이", kind: "secretary", status: "error")
        for state in [SecretaryAiSwitch.State.asking, .waiting] {
            let status = text(ai(state), members: [limited])
            XCTAssertEqual(status.text, "사용 한도가 풀리기를 기다리는 중"); XCTAssertEqual(status.kind, .waitsForMe)
            XCTAssertEqual(text(ai(state), decisions: 1, members: [limited]).text, "결재 1건 기다리는 중")
        }
        XCTAssertEqual(text(nil, members: [limited]).text, "아잉이 오류")
    }

    func testButtonsBelongToOneMessageAndYieldToTheSetupCard() throws {
        let store = try makeStore(ai(.switched, to: "claude"))
        XCTAssertEqual(SecretaryAiMessageButtons.state(store, messageID: "m1")?.state, .switched)
        XCTAssertNil(SecretaryAiMessageButtons.state(store, messageID: "m0"))
        for state in [SecretaryAiSwitch.State.returning, .waiting] {
            XCTAssertNil(SecretaryAiMessageButtons.state(try makeStore(ai(state, to: "claude")), messageID: "m1"), state.rawValue)
        }
        XCTAssertEqual(SecretaryAiMessageButtons.state(try makeStore(ai(.asking)), messageID: "m1")?.choices, ["claude"])
        let blocked = try makeStore(ai(.switched, to: "claude"), setup: SecretarySetup(state: .needsAI, cli: "gemini", reason: .loginNeeded))
        XCTAssertNil(SecretaryAiMessageButtons.state(blocked, messageID: "m1"), "로그인하라는 카드가 먼저다")
    }

    /// 한 번에 하나만 묻는다: AI 를 고르라는 동안 빠른 답은 물러나고, 까닭을 말한 글이 있으면 입력칸 위 띠를 겹치지 않는다.
    func testAskingStandsAlone() throws {
        func store(_ value: SecretaryAiSwitch?) throws -> AppStore {
            let store = try makeStore(value)
            var asked = Message(id: "q", projectId: "p", at: "2", memberId: "s", body: "어느 쪽을 고칠까요?"); asked.choices = ["결제 화면"]
            store.state?.messages.append(asked)
            store.state?.members[0].status = "error"
            return store
        }
        let router = Router(), drafts = DraftStore(persist: false, namespace: "ai-switch")
        func offered(_ store: AppStore) -> Bool { ChatQuickReplies.offer(store: store, router: router, drafts: drafts) != nil }
        XCTAssertTrue(offered(try store(ai(.switched, to: "claude")))); XCTAssertFalse(offered(try store(ai(.asking))))
        XCTAssertTrue(ai(.asking).explainedInChat); XCTAssertTrue(ai(.waiting).explainedInChat); XCTAssertFalse(ai(.switched, to: "claude").explainedInChat)
        XCTAssertEqual(try store(ai(.asking)).secretaryLook.mood, .calm, "한도를 기다리는 것은 고장이 아니라 걱정하는 얼굴을 하지 않는다")
        XCTAssertEqual(try store(nil).secretaryLook.mood, .worried)
        var silent = ai(.waiting); silent.messageId = nil
        XCTAssertFalse(silent.explainedInChat, "글이 없으면 지금의 띠가 말한다")
    }

    func testGoingBackAsksOnlyWhileTheLimitStillHolds() throws {
        let value = ai(.switched, to: "claude"), reset = try XCTUnwrap(parseISODate(resetsAt))
        XCTAssertTrue(value.stillLimited(now: reset.addingTimeInterval(-60)))
        XCTAssertFalse(value.stillLimited(now: reset.addingTimeInterval(60)))
        var unknown = value; unknown.resetsAt = nil
        XCTAssertTrue(unknown.stillLimited(), "때를 모르면 묻는다")
        XCTAssertEqual(SecretaryAiSwitchText.confirmBody(resetsAt, timeZone: seoul), "사용 한도가 1월 1일 오전 3시 2분에 풀려요. 그때까지 비서가 답하지 못해요.")
        XCTAssertTrue(SecretaryAiSwitchText.confirmBody(nil).hasPrefix("아직 사용 한도가 풀리지 않았을 수 있어요."))
        let english = AppLanguage.withOverride(.en) { SecretaryAiSwitchText.moment(reset, timeZone: self.seoul) }
        XCTAssertTrue(english.hasPrefix("Jan 1") && english.contains("3:02"), english)
    }

    /// 전환을 알리는 글은 답이 아니다. 그 앞에서 비서가 물은 빠른 답이 사라지면 안 된다.
    func testASwitchNoticeDoesNotHideTheQuickReplies() {
        var asked = Message(id: "a", memberId: "s"); asked.choices = ["결제 화면", "알아서 해 줘"]
        var notice = Message(id: "b", memberId: "s"); notice.secretaryAi = MessageSecretaryAi(event: .switched, episode: "e", from: "gemini", to: "claude")
        XCTAssertEqual(SecretaryQuickReplies.choices([asked, notice]) { $0.memberId == "s" }?.messageID, "a")
        XCTAssertNil(SecretaryQuickReplies.choices([asked, Message(id: "c", memberId: "s")]) { $0.memberId == "s" }, "보통 답이 오면 지금처럼 사라진다")
    }

    /// 사용 한도 카드의 새 선택지는 모델이 아니라 비서의 AI 다. '다른 모델을 고르세요'라고 하지 않는다.
    func testUsageCardKeepsTheAssistantChoicesAsButtons() throws {
        let card = try decode(Decision.self, #"{"id":"d","kind":"usage_limit","options":[{"k":"model:@claude","label":"비서는 Claude로 답하기"},{"k":"model:@wait","label":"풀릴 때까지 기다리기"},{"k":"resume","label":"이어가기"}],"usageLimit":{"cli":"gemini","memberIds":["s"],"stillLimited":true}}"#)
        XCTAssertEqual(UsageLimitInfo.buttons(card).map(\.choice), ["model:@claude", "model:@wait", "resume"])
        XCTAssertEqual(UsageLimitInfo(card, members: []).warning, UsageLimitInfo.stillLimitedWaitText)
    }

    // MARK: 설정

    func testTheSwitchSendsOnlyWhatChanged() throws {
        func settings(_ on: Bool?) -> Settings { Settings(secretaryAutoSwitch: SecretaryAutoSwitch(on: on, ais: on == true ? ["gemini", "claude"] : [])) }
        func patch(_ from: Settings, _ to: Bool) throws -> NSDictionary? {
            var draft = from; draft.secretaryAutoSwitch?.on = SecretaryAutoSwitch.edited(to, base: from.secretaryAutoSwitch)
            XCTAssertEqual(SettingsView.signature(draft) != SettingsView.signature(from), draft.secretaryAutoSwitch?.on != from.secretaryAutoSwitch?.on, "저장 버튼이 같은 것을 본다")
            return try object(AppStore.settingsPatch(base: from, draft: draft))
        }
        XCTAssertEqual(try patch(settings(nil), true), ["secretaryAutoSwitch": ["on": true]], "허락한 AI 목록은 서버가 채운다")
        XCTAssertEqual(try patch(settings(true), false), ["secretaryAutoSwitch": ["on": false]])
        XCTAssertEqual(try patch(settings(nil), false), [:], "켰다가 다시 끄면 바꾼 것이 없다")
        XCTAssertEqual(try patch(settings(false), false), [:])
        XCTAssertEqual(try patch(settings(true), true), [:])
        var draft = Settings(); draft.secretaryAutoSwitch = SecretaryAutoSwitch(on: true)
        XCTAssertEqual(try object(AppStore.settingsPatch(base: Settings(), draft: draft)), [:], "이 칸을 모르는 서버에는 보내지 않는다")
    }

    func testTheSettingExplainsItsState() {
        func hint(_ saved: Bool?, on: Bool, others: Bool = true) -> String {
            SecretaryAiSwitchText.hint(saved: SecretaryAutoSwitch(on: saved, ais: saved == true ? ["gemini", "claude"] : []), on: on, others: others)
        }
        XCTAssertTrue(hint(nil, on: false).hasSuffix("비서가 물어봅니다."))
        XCTAssertTrue(hint(true, on: true).hasSuffix("사용하는 AI: Gemini, Claude"))
        for (saved, on) in [(false, false), (nil, true), (true, false), (false, true)] as [(Bool?, Bool)] {
            XCTAssertTrue(hint(saved, on: on).hasSuffix("함께 씁니다."), "\(String(describing: saved)) \(on)")
        }
        XCTAssertTrue(hint(nil, on: false, others: false).hasPrefix("전환할 다른 AI가 없습니다."))
        XCTAssertFalse(hint(true, on: true, others: false).hasPrefix("전환할 다른 AI가 없습니다."), "켜져 있으면 무엇을 끄는지 보인다")
    }

    func testTurningItOffSaysWhatHappensToTheBorrowingAssistants() {
        func one(_ from: String, _ at: String?) -> SecretaryAiSwitchSummary { SecretaryAiSwitchSummary(from: from, to: "claude", resetsAt: at) }
        XCTAssertNil(SecretaryAiSwitchText.offWarning([]))
        XCTAssertEqual(SecretaryAiSwitchText.offWarning([one("gemini", resetsAt), one("gemini", "2026-12-30T18:02:00.000Z")], timeZone: seoul),
                       "저장하면 비서가 바로 Gemini로 돌아가고, 사용 한도가 풀리는 1월 1일 오전 3시 2분까지 답하지 못합니다.")
        XCTAssertEqual(SecretaryAiSwitchText.offWarning([one("gemini", resetsAt), one("gemini", nil)]), "저장하면 비서가 바로 Gemini로 돌아가고, 사용 한도가 풀릴 때까지 답하지 못합니다.")
        XCTAssertTrue(SecretaryAiSwitchText.offWarning([one("gemini", nil), one("codex", nil)])?.contains("원래 AI로") == true)
    }

    // MARK: Mac 알림

    private func notice(_ id: String, _ event: MessageSecretaryAi.Event, _ alert: MessageSecretaryAi.Alert, decision: String? = nil, project: String = "p") -> Message {
        var value = Message(id: id, projectId: project, at: "2026-12-28T04:10:22.000Z", memberId: "s", who: "아잉이", kind: "알림", body: "글")
        value.decisionId = decision
        value.secretaryAi = MessageSecretaryAi(event: event, episode: "as_1", from: "gemini", to: "claude", alert: alert)
        return value
    }
    private func card(_ members: [String]) -> Decision {
        var value = Decision(id: "d", projectId: "p", kind: "usage_limit"); value.status = "open"
        value.usageLimit = UsageLimit(cli: "gemini", memberIds: members)
        return value
    }
    private func tracker() -> MacNotificationTracker {
        var value = MacNotificationTracker()
        value.seed(ProjectState(project: Project(id: "p"), members: [Member(id: "s", projectId: "p", kind: "secretary")]))
        return value
    }

    func testMacFollowsTheServersAlert() throws {
        var tracker = tracker()
        let ring = try XCTUnwrap(tracker.event(event(notice("a", .switched, .ring))))
        XCTAssertFalse(ring.quiet); XCTAssertEqual(ring.identifier, "secretary_ai:as_1")
        XCTAssertEqual(ring.text(project: "가게").title, "가게 비서"); XCTAssertEqual(ring.text(project: "가게").body, "Gemini 사용 한도가 차서 비서가 Claude로 답하고 있어요.")
        XCTAssertNil(tracker.event(event(notice("b", .switched, .silent))), "두 번째 비서의 전환은 이미 알렸다")
        XCTAssertNil(tracker.event(event(notice("c", .note, .silent))))
        let back = try XCTUnwrap(tracker.event(event(notice("d", .returned, .quiet))))
        XCTAssertTrue(back.quiet); XCTAssertEqual(back.identifier, ring.identifier, "돌아왔다는 알림이 바뀌었다는 알림을 대신한다")
        XCTAssertEqual(back.text(project: "가게").body, "비서가 다시 Gemini로 답하고 있어요.")
        XCTAssertEqual(tracker.event(event(notice("e", .ask, .ring)))?.text(project: nil).body, "Gemini 사용 한도가 찼어요. 비서가 다른 AI로 답할지 골라 주세요.")
        XCTAssertEqual(tracker.event(event(Message(id: "f", projectId: "p", at: "2", memberId: "s", kind: "답변")))?.identifier, "secretary_reply:f", "보통 글은 지금과 같다")
    }

    func testTheSameQuestionRingsOnce() throws {
        var live = tracker()
        XCTAssertNotNil(live.event(event(notice("a", .ask, .ring, decision: "d"))))
        XCTAssertNil(live.event(event(card(["s"]))), "글로 알린 카드는 다시 울리지 않는다")
        // 다시 연결해 한꺼번에 읽을 때도 하나다.
        var again = tracker()
        let found = again.reconcile(ProjectState(project: Project(id: "p"), members: [Member(id: "s", projectId: "p", kind: "secretary")],
                                                 decisions: [card(["s"])], messages: [notice("a", .ask, .ring, decision: "d")]))
        XCTAssertEqual(found.map(\.identifier), ["secretary_ai:as_1"])
        var team = tracker()
        XCTAssertNotNil(team.event(event(notice("a", .ask, .ring, decision: "d"))))
        XCTAssertEqual(team.event(event(card(["s", "pm"])))?.kind, "decision", "팀원도 걸린 카드는 따로 알린다")
        var plain = tracker()
        XCTAssertEqual(plain.event(event(card(["s"])))?.kind, "decision", "글이 없으면 지금처럼 카드가 울린다")
    }

    private func event(_ message: Message) -> RealtimeEvent { try! decode(RealtimeEvent.self, #"{"type":"message","message":\#(json(message))}"#) }
    private func event(_ decision: Decision) -> RealtimeEvent { try! decode(RealtimeEvent.self, #"{"type":"decision","decision":\#(json(decision))}"#) }
    private func json(_ value: some Encodable) -> String { String(decoding: try! JSONEncoder().encode(value), as: UTF8.self) }

    // MARK: iPhone 알림의 본문

    func testPhoneNoticeKeepsTheServersSwitchText() throws {
        let server = "11111111-2222-4333-8444-555555555555"
        func body(_ text: String) -> String? {
            let payload: [AnyHashable: Any] = ["iamceo": ["v": 1, "serverId": server, "eventId": "e", "kind": "secretary_reply", "target": ["screen": "chat", "projectId": "p"]] as [String: Any]]
            return ProjectNotice(payload: payload, body: text) { _ in ["p": ProjectLabel(name: "가게", secretary: true)] }?.body
        }
        XCTAssertEqual(body("비서 아잉이가 메시지를 보냈어요."), "메시지를 보냈어요.")
        XCTAssertEqual(body("Your assistant Aing sent you a message."), "메시지를 보냈어요.", "고정 문구만 화면 언어로 바꾼다")
        XCTAssertEqual(body("비서가 다시 Gemini로 답하고 있어요."), "비서가 다시 Gemini로 답하고 있어요.")
        XCTAssertEqual(body("Your assistant is answering with Gemini again."), "Your assistant is answering with Gemini again.")
    }

    // MARK: 견본으로 끝까지

    private func sample(_ value: SampleAiSwitch) async throws -> AppStore {
        let store = AppStore(demo: true)
        store.sampleServer?.showAiSwitch(value)
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
        await store.discoverCapabilities(force: true)
        await store.refresh()
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ store.state?.project.id != SampleSecretaryWorkspace.projectID || !store.canWrite }, timeout: .seconds(15))
        return store
    }

    func testEverySampleOpensInItsState() async throws {
        for value in SampleAiSwitch.allCases {
            let store = try await sample(value); defer { store.prepareForReplacement() }
            let state: SecretaryAiSwitch.State? = switch value {
            case .switched, .quiet: .switched
            case .asking, .askingMany: .asking
            case .returning: .returning
            case .waiting, .off: .waiting
            case .unset, .on, .onlyOne: nil
            }
            XCTAssertEqual(store.secretaryAiSwitch?.state, state, value.rawValue)
            XCTAssertEqual(store.projectSecretary?.cli, "gemini", "설정한 AI 는 그대로다: \(value.rawValue)")
            XCTAssertEqual(store.switchedSecretaries.count, [.switched, .quiet, .returning].contains(value) ? 1 : 0, value.rawValue)
            XCTAssertEqual(store.hasOtherSecretaryAI, value != .onlyOne, value.rawValue)
            XCTAssertEqual(SecretaryAiMessageButtons.state(store, messageID: SampleAiSwitch.messageID) != nil, [.switched, .quiet, .asking, .askingMany].contains(value), value.rawValue)
            XCTAssertNotNil(store.bootstrap?.settings.secretaryAutoSwitch, value.rawValue)
            if value == .quiet { XCTAssertTrue(store.secretaryStatus.text.hasSuffix(" · 지금은 Claude"), store.secretaryStatus.text) }
        }
    }

    func testAnsweringTheQuestionSwitchesAndTurnsItOn() async throws {
        let store = try await sample(.asking); defer { store.prepareForReplacement() }
        let episode = try XCTUnwrap(store.secretaryAiSwitch?.episode)
        let pressed = await store.pressAiSwitch(.use, cli: "claude", episode: episode)
        XCTAssertTrue(pressed)
        XCTAssertEqual(store.secretaryAiSwitch?.borrowed, "claude")
        XCTAssertEqual(store.bootstrap?.settings.secretaryAutoSwitch, SecretaryAutoSwitch(on: true, ais: ["gemini", "claude"]))
        XCTAssertFalse(store.openDecisions.contains { $0.id == SampleAiSwitch.decisionID }, "같은 물음의 카드도 닫힌다")
        // 다른 기기에 남아 있던 '기다리기'는 거절되고 스위치는 켜진 채다.
        let late = await store.pressAiSwitch(.wait, episode: episode)
        XCTAssertFalse(late); XCTAssertEqual(store.secretaryAiSwitch?.state, .switched)
        XCTAssertEqual(store.bootstrap?.settings.secretaryAutoSwitch?.on, true)
    }

    func testKeepingAndGoingBack() async throws {
        let keeping = try await sample(.switched); defer { keeping.prepareForReplacement() }
        let kept = await keeping.pressAiSwitch(.keep, episode: SampleAiSwitch.episode)
        XCTAssertTrue(kept); XCTAssertNil(keeping.secretaryAiSwitch); XCTAssertEqual(keeping.projectSecretary?.cli, "claude")

        let back = try await sample(.switched); defer { back.prepareForReplacement() }
        let returned = await back.pressAiSwitch(.goBack, episode: SampleAiSwitch.episode)
        XCTAssertTrue(returned)
        try await waitWhile({ back.secretaryAiSwitch?.state != .waiting }, timeout: .seconds(15))
        let stale = await back.pressAiSwitch(.goBack, episode: "다른 한도")
        XCTAssertFalse(stale, "지금 한도의 버튼만 보낸다")
    }

    func testSavingTheSwitchKeepsOtherSettings() async throws {
        let store = try await sample(.unset); defer { store.prepareForReplacement() }
        var draft = try XCTUnwrap(store.beginSettingsEditing()?.draft)
        XCTAssertNil(draft.secretaryAutoSwitch?.on)
        draft.secretaryAutoSwitch?.on = true; draft.maxConcurrentTurns += 1
        let turns = draft.maxConcurrentTurns
        let saved = await store.updateSettings(draft)
        XCTAssertTrue(saved)
        XCTAssertEqual(store.bootstrap?.settings.secretaryAutoSwitch, SecretaryAutoSwitch(on: true, ais: ["gemini", "claude"]))
        XCTAssertEqual(store.bootstrap?.settings.maxConcurrentTurns, turns)
    }
}
