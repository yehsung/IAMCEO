import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0: 비서 없이 쓰던 사람이 새 판에서 처음 만나는 것들(안내 카드, 비서가 답할 수 없을 때의 할 일, 옛 서버에 붙었을 때의 안내).
/// 새 모양은 서버가 capabilities.secretaryAlways 를 답했을 때만 보인다.
@MainActor final class SecretaryArrivalTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

    private func secretary(_ setup: SecretarySetup? = nil, cli: String = "claude") -> ProjectSecretary {
        ProjectSecretary(enabled: true, cli: cli, memberId: setup == nil ? "s" : nil, pmId: "pm", setup: setup)
    }
    private func makeStore(secretary: ProjectSecretary?, always: Bool = true, network: IsolatedTestNetwork? = nil, pm: (inout Member) -> Void = { _ in }) throws -> AppStore {
        let store = AppStore(session: try (network ?? IsolatedTestNetwork()).session, persistCredentials: false, navigationDefaults: nil)
        store.selectedProjectID = "p"
        store.serverSecretaryAlways = always; store.serverSecretaryMode = true; store.serverSecretaryChat = true; store.serverCapabilitiesAnswered = true
        var lead = Member(id: "pm", projectId: "p", name: "총괄", kind: "conductor", cli: "claude", backend: "core")
        pm(&lead)
        let members = [lead] + (secretary?.memberId == nil ? [] : [Member(id: "s", projectId: "p", name: "비서", kind: "secretary", cli: secretary?.cli ?? "claude")])
        store.state = ProjectState(project: Project(id: "p", secretary: secretary), members: members, messages: [Message(id: "m1", projectId: "p", at: "1", mine: true, body: "지난 글")])
        return store
    }
    private func intro(_ store: AppStore) throws { store.bootstrap = try decode(Bootstrap.self, #"{"version":"0.4.0","secretaryIntro":true,"projects":[]}"#) }
    private let needsAI = SecretarySetup(state: .needsAI, cli: "claude", reason: .loginNeeded, used: ["codex"], offer: ["gemini"])

    // MARK: 서버의 답 읽기

    func testReadsTheSetupAndIgnoresWhatItDoesNotKnow() throws {
        let project = try decode(Project.self, #"{"id":"p","secretary":{"enabled":true,"cli":"claude","setup":{"state":"needs_ai","cli":"claude","reason":"login_needed","used":["codex"],"offer":["gemini"]}}}"#)
        XCTAssertEqual(project.secretary?.setup, needsAI)
        XCTAssertEqual(project.secretary?.modeOnly.setup, needsAI, "대화 화면이 보는 값에도 남는다")
        let later = try decode(ProjectSecretary.self, #"{"enabled":true,"cli":"claude","setup":{"state":"napping","reason":7}}"#)
        XCTAssertEqual(later.setup?.state, .unknown)
        XCTAssertNil(try makeStore(secretary: later).secretarySetup, "모르는 상태는 알리지 않는다")
        XCTAssertNil(try decode(ProjectSecretary.self, #"{"enabled":true,"cli":"claude"}"#).setup)
        XCTAssertEqual(try decode(SecretarySetup.self, #"{"state":"failed","cli":"codex","error":"까닭"}"#).error, "까닭")
    }

    func testReadsTheIntroFlagAndTheCommitChoice() throws {
        XCTAssertEqual(try decode(Bootstrap.self, #"{"version":"0.4.0","secretaryIntro":true,"projects":[]}"#).secretaryIntro, true)
        XCTAssertNil(try decode(Bootstrap.self, #"{"version":"0.3.4","projects":[]}"#).secretaryIntro)
        XCTAssertNil(try decode(Bootstrap.self, #"{"version":"0.4.0","secretaryIntro":true,"projects":[]}"#).secretaryIntroLeadRules)
        XCTAssertEqual(try decode(Bootstrap.self, #"{"version":"0.4.0","secretaryIntro":true,"secretaryIntroLeadRules":true,"projects":[]}"#).secretaryIntroLeadRules, true, "직접 고친 총괄 규칙이 옮겨지지 않았다는 줄")
        XCTAssertTrue(try decode(ProjectFlow.self, "{}").commitWithoutAsking, "칸이 없으면 묻지 않는다")
        let asks = try decode(ProjectFlow.self, #"{"commitWithoutAsking":false}"#)
        XCTAssertFalse(asks.commitWithoutAsking)
        let patch = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ProjectFlowPatch(from: asks, to: ProjectFlow()))) as? [String: Any]
        XCTAssertEqual(patch?["commitWithoutAsking"] as? Bool, true)
        XCTAssertEqual(patch?.count, 1, "바뀐 칸만 보낸다")
    }

    // MARK: 안내 카드

    func testIntroShowsOnlyWithAReadySecretaryOnANewServer() throws {
        let store = try makeStore(secretary: secretary())
        XCTAssertFalse(store.showsSecretaryIntro)
        try intro(store)
        XCTAssertTrue(store.showsSecretaryIntro)

        let old = try makeStore(secretary: secretary(), always: false); try intro(old)
        XCTAssertFalse(old.showsSecretaryIntro, "옛 서버의 화면은 그대로다")
        let blocked = try makeStore(secretary: secretary(needsAI)); try intro(blocked)
        XCTAssertFalse(blocked.showsSecretaryIntro, "할 일 카드가 먼저다. 카드는 한 번에 하나")
        let starting = try makeStore(secretary: secretary(SecretarySetup(state: .starting))); try intro(starting)
        XCTAssertTrue(starting.showsSecretaryIntro)
        let missing = try makeStore(secretary: nil); try intro(missing)
        XCTAssertFalse(missing.showsSecretaryIntro)
        let empty = try makeStore(secretary: secretary()); try intro(empty)
        empty.state = ProjectState(project: Project(id: "p", secretary: secretary()))
        XCTAssertFalse(empty.showsSecretaryIntro, "빈 대화에는 첫 만남 화면이 있다")
    }

    func testClosingTheIntroStaysClosedAndTellsTheServer() async throws {
        let store = try makeStore(secretary: secretary()); try intro(store)
        await store.closeSecretaryIntro()
        XCTAssertFalse(store.showsSecretaryIntro)
        try intro(store)
        XCTAssertFalse(store.showsSecretaryIntro, "늦게 온 옛 상태가 다시 띄우지 않는다")

        let network = try IsolatedTestNetwork { _ in IsolatedTestHTTPReply(data: Data(#"{"ok":true}"#.utf8)) }
        try await network.makeAPIClient().seeSecretaryIntro()
        XCTAssertEqual(network.requests.last?.httpMethod, "POST"); XCTAssertEqual(network.requests.last?.url?.path, "/api/secretary-intro/seen")
        await network.close()
    }

    func testIntroSaysWhichAIAndDoesNotSpeakForOtherProjects() {
        XCTAssertEqual(SecretaryIntroText.ai("claude", several: false), "비서는 지금 쓰고 계신 Claude로 일해요.")
        XCTAssertEqual(SecretaryIntroText.ai("codex", several: true), "이 프로젝트의 비서는 Codex로 일해요.")
        for text in [SecretaryIntroText.title, SecretaryIntroText.body, SecretaryIntroText.kept, SecretaryServerNotice.text] { XCTAssertFalse(text.contains("비서 모드")) }
    }

    /// 실제 서버의 GET /api/runtime 모양: Gemini 의 login 은 늘 unknown 이고, 바로 쓸 수 있는지는 ready 가 말한다.
    func testGeminiIsTheFirstChoiceOnlyWhenTheServerHasReadTheAccount() async throws {
        let store = try await sample(.intro)
        defer { store.prepareForReplacement() }
        await store.refreshModels()
        XCTAssertTrue(store.offeredCLIs.contains(.gemini))
        func answers(_ gemini: String) throws {
            store.runtime = try decode(RuntimeDiagnostics.self, #"{"backend":"core","core":{"installed":true,"available":true},"providers":{"claude":{"installed":true,"login":"yes"},"codex":{"installed":true,"login":"yes"},"gemini":\#(gemini)}}"#)
        }
        try answers(#"{"installed":true,"login":"unknown","ready":"ready"}"#)
        XCTAssertEqual(store.startingSecretaryCLI(pm: "claude"), "gemini"); XCTAssertNil(store.startingSecretaryNote(pm: "claude"))
        try answers(#"{"installed":true,"login":"unknown"}"#)
        XCTAssertEqual(store.startingSecretaryCLI(pm: "codex"), "codex"); XCTAssertNil(store.startingSecretaryNote(pm: "codex"), "모르면 까닭을 지어내지 않는다")
        XCTAssertFalse(store.offersGeminiSecretary)
        try answers(#"{"installed":true,"login":"unknown","ready":"login_needed"}"#)
        XCTAssertEqual(store.startingSecretaryCLI(pm: "claude"), "claude"); XCTAssertEqual(store.startingSecretaryNote(pm: "claude"), SecretarySetupText.geminiSignedOut)
        XCTAssertFalse(store.offersGeminiSecretary); XCTAssertTrue(CLIInstall.signedOut("gemini", runtime: store.runtime))
    }

    // MARK: 비서의 형편과 할 일

    func testSetupBecomesOneStatusLine() {
        func line(_ setup: SecretarySetup) -> SecretaryStatus { .resolve(setup: setup, preparing: true, reply: nil, members: []) }
        XCTAssertEqual(line(SecretarySetup(state: .starting)).kind, .working)
        XCTAssertEqual(line(SecretarySetup(state: .starting)).text, "비서를 부르는 중이에요")
        XCTAssertEqual(line(needsAI).kind, .waitsForMe)
        XCTAssertEqual(line(needsAI).text, "비서가 쓸 AI가 필요해요")
        XCTAssertEqual(line(SecretarySetup(state: .failed)).kind, .stuck)
        XCTAssertEqual(SecretaryStatus.resolve(offline: true, setup: needsAI, reply: nil, members: []), SecretaryStatus.resolve(offline: true, reply: nil, members: []), "연결이 끊긴 동안에는 연결을 먼저 말한다")
    }

    func testBlockedSecretaryIsNotCalledPreparing() throws {
        XCTAssertTrue(try makeStore(secretary: secretary(SecretarySetup(state: .starting))).secretaryPreparing)
        XCTAssertFalse(try makeStore(secretary: secretary(needsAI)).secretaryPreparing)
        XCTAssertFalse(try makeStore(secretary: secretary(SecretarySetup(state: .failed))).secretaryPreparing)
        XCTAssertNil(try makeStore(secretary: secretary(needsAI), always: false).secretarySetup)
    }

    func testDetailSaysWhatToDoAndThatTheMessageIsKept() {
        XCTAssertEqual(SecretarySetupText.detail(needsAI), "Mac에서 Claude에 로그인하면 비서가 곧 시작해요. 보내신 글은 그때 전해 드려요.")
        XCTAssertTrue(SecretarySetupText.detail(SecretarySetup(state: .needsAI, cli: "gemini", reason: .notInstalled)).contains("설치하면"))
        for error in [nil, "CLI가 켜지자마자 꺼졌습니다"] {
            let detail = SecretarySetupText.detail(SecretarySetup(state: .failed, error: error))
            XCTAssertTrue(detail.hasSuffix("보내신 글은 그대로 있고, 저절로 다시 해 봐요."), "까닭이 있어도 보낸 글이 어떻게 되는지 말한다")
            if let error { XCTAssertTrue(detail.contains(error)) }
        }
    }

    func testChoicesSeparateFamiliarAIFromAINeverUsedHere() {
        let resolve = { (setup: SecretarySetup, team: Set<String>) in
            SecretaryAIChoices.resolve(setup, offered: ["claude", "codex", "gemini"], team: team, missing: { $0 == "codex" }, signedOut: { _ in false })
        }
        XCTAssertEqual(resolve(needsAI, ["claude"]), SecretaryAIChoices(familiar: ["codex"], fresh: ["gemini"]), "로그인이 필요할 때는 서버가 확인한 것만")
        XCTAssertEqual(resolve(SecretarySetup(state: .failed, cli: "claude"), ["claude"]), SecretaryAIChoices(fresh: ["gemini"]), "깔려 있지 않은 AI 는 빼고, 쓴 적 없는 AI 는 먼저 묻는다")
        XCTAssertEqual(resolve(SecretarySetup(state: .failed, cli: "claude"), ["claude", "gemini"]), SecretaryAIChoices(familiar: ["gemini"]))
        XCTAssertTrue(resolve(SecretarySetup(state: .starting), []).isEmpty)
        for cli in ["claude", "codex", "gemini"] { XCTAssertNotEqual(SecretarySetupText.consent(cli), SecretarySetupText.consent("other")) }
    }

    func testTalkingToThePMIsOfferedOnlyWhenThePMCanAnswer() throws {
        XCTAssertEqual(try makeStore(secretary: secretary()).directPM?.id, "pm")
        XCTAssertNil(try makeStore(secretary: secretary(needsAI)).directPM, "PM 도 같은 AI 를 쓴다")
        XCTAssertEqual(try makeStore(secretary: secretary(needsAI), pm: { $0.cli = "codex" }).directPM?.id, "pm")
        XCTAssertEqual(try makeStore(secretary: secretary(SecretarySetup(state: .failed, cli: "claude"))).directPM?.id, "pm", "시작하지 못한 것은 PM 의 AI 와 상관없다")
    }

    func testSpeakingToThePMOpensTheRightComposer() throws {
        let store = try makeStore(secretary: secretary())
        let phone = Router(destination: .chat, usesPhoneNavigation: true); store.registerRouter(phone)
        phone.speakToPM()
        XCTAssertEqual(phone.chatTarget, "pm"); XCTAssertTrue(phone.teamComposerOpen)
        let hidden = try makeStore(secretary: secretary()); hidden.serverFeatures = ServerFeatures(recall: true)
        let mac = Router(destination: .chat, usesPhoneNavigation: false); hidden.registerRouter(mac)
        mac.speakToPM()
        XCTAssertNil(mac.chatTarget, "대화방이 없으면 비서 대화를 보며 받는 이만 바꾼다"); XCTAssertEqual(mac.directTarget, "pm")
    }

    func testChangingTheAISendsOnlyTheAIAndNeverTurnsTheSecretaryOff() async throws {
        let network = try IsolatedTestNetwork { _ in
            IsolatedTestHTTPReply(data: Data(#"{"mode":{"enabled":true,"cli":"codex"},"project":{"id":"p","secretary":{"enabled":true,"cli":"codex"}}}"#.utf8))
        }
        _ = try await network.makeAPIClient().setSecretaryAI(projectID: "p", cli: "codex")
        XCTAssertEqual(network.requests.last?.httpMethod, "PUT"); XCTAssertEqual(network.requests.last?.url?.path, "/api/projects/p/secretary")
        await network.close()
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(SecretaryModeRequest(cli: nil)), as: UTF8.self), #"{"enabled":true}"#)
    }

    /// 409 secretary_always_on: 붙어 있는 동안 서버가 새 버전으로 바뀐 것이다. 다른 거절은 손대지 않는다.
    func testAlwaysOnRefusalIsExplainedAndOthersAreNot() async throws {
        let store = try makeStore(secretary: secretary())
        let told = await store.settleSecretaryRefusal(APIError(status: 409, message: "x", code: "secretary_always_on"))
        XCTAssertTrue(told?.contains("서버가 새 버전으로") == true)
        let other = await store.settleSecretaryRefusal(APIError(status: 409, message: "x", code: "secretary_mode_busy"))
        XCTAssertNil(other)
    }

    func testProjectsTheServerCouldNotMoveAndPMsLeftOnTheOldRunner() throws {
        XCTAssertTrue(try makeStore(secretary: nil).secretaryNotArrived)
        XCTAssertFalse(try makeStore(secretary: nil, always: false).secretaryNotArrived)
        XCTAssertFalse(try makeStore(secretary: secretary()).secretaryNotArrived)
        XCTAssertNil(try makeStore(secretary: secretary()).stalledPM)
        let legacy = try makeStore(secretary: secretary(), pm: { $0.backend = "herdr"; $0.sessionId = "old" })
        XCTAssertEqual(legacy.stalledPM?.id, "pm")
        let archived = try makeStore(secretary: nil)
        archived.state?.project.archived = true
        XCTAssertFalse(archived.secretaryNotArrived, "보관함은 옛 모양 그대로 읽는다")
    }

    /// 기기에 남은 옛 상태(비서 없음)로 먼저 뜬 뒤 새 서버에 이어지면, 보던 홈 대신 비서 대화로 간다. 고른 화면은 지킨다.
    func testASecretaryArrivingInTheOpenProjectBringsThePhoneToItsChat() throws {
        let store = try makeStore(secretary: nil)
        let router = Router(destination: .home, usesPhoneNavigation: true); store.registerRouter(router)
        XCTAssertFalse(store.chatFirst)
        store.state?.project.secretary = secretary()
        XCTAssertTrue(store.chatFirst); XCTAssertFalse(store.secretaryNotArrived)
        XCTAssertEqual(store.messages.map(\.id), ["m1"], "지난 대화는 그대로다")
        router.meetSecretary()
        XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.chatTarget)
        router.go(.files); router.meetSecretary()
        XCTAssertEqual(router.destination, .files)
    }

    // MARK: 옛 서버

    func testOldServerNoticeWaitsForAnAnswerAndRemembersClosingPerAppVersion() throws {
        let name = "iamceo.arrival.\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = try makeStore(secretary: nil, always: false)
        store.connectionStatus = .connected
        let notice = SecretaryServerNotice(defaults: defaults)
        XCTAssertTrue(notice.shows(store, version: "0.4.0"))
        store.serverCapabilitiesAnswered = false
        XCTAssertFalse(notice.shows(store, version: "0.4.0"), "답을 받기 전에는 옛 서버라고 말하지 않는다")
        store.serverCapabilitiesAnswered = true
        notice.close(version: "0.4.0")
        XCTAssertFalse(notice.shows(store, version: "0.4.0"))
        XCTAssertFalse(SecretaryServerNotice(defaults: defaults).shows(store, version: "0.4.0"), "앱을 다시 켜도 그대로다")
        XCTAssertTrue(notice.shows(store, version: "0.5.0"))
        store.serverSecretaryAlways = true
        XCTAssertFalse(notice.shows(store, version: "0.5.0"))

        let using = try makeStore(secretary: secretary(), always: false); using.connectionStatus = .connected
        XCTAssertFalse(SecretaryServerNotice(defaults: nil).shows(using, version: "0.4.0"), "옛 서버에서 비서를 이미 쓰면 말하지 않는다")
        XCTAssertFalse(notice.shows(AppStore(demo: true), version: "0.5.0"))
    }

    // MARK: 견본

    private func sample(_ arrival: SampleArrival) async throws -> AppStore {
        let store = AppStore(demo: true)
        store.sampleServer?.arrive(arrival)
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
        await store.discoverCapabilities(force: true)
        await store.refresh()
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ store.state?.project.id != SampleSecretaryWorkspace.projectID || !store.canWrite }, timeout: .seconds(15))
        return store
    }

    func testEverySampleArrivalOpensInItsState() async throws {
        for arrival in SampleArrival.allCases {
            let store = try await sample(arrival)
            defer { store.prepareForReplacement() }
            XCTAssertEqual(store.serverSecretaryAlways, arrival.alwaysSecretary, arrival.rawValue)
            XCTAssertEqual(store.projectSecretary == nil, arrival.withoutSecretary, arrival.rawValue)
            XCTAssertEqual(store.showsSecretaryIntro, arrival.showsIntro, arrival.rawValue)
            XCTAssertEqual(store.bootstrap?.secretaryIntroLeadRules == true, arrival == .introRules, arrival.rawValue)
            XCTAssertEqual(store.stateProject?.runnerEnabled == false, arrival == .runnerOff, arrival.rawValue)
            XCTAssertEqual(store.secretaryNotArrived, arrival == .missing || arrival == .retryFails, arrival.rawValue)
            XCTAssertEqual(store.stalledPM != nil, arrival == .legacyPM, arrival.rawValue)
            let state: SecretarySetup.State? = switch arrival {
            case .starting: .starting
            case .needsAI, .needsAIOffer, .notInstalled, .manyAIs: .needsAI
            case .failed: .failed
            case .intro, .introRules, .missing, .retryFails, .runnerOff, .legacyPM, .oldServer: nil
            }
            XCTAssertEqual(store.secretarySetup?.state, state, arrival.rawValue)
        }
    }

    func testSampleDeadEndsBehaveLikeTheServer() async throws {
        let fails = try await sample(.retryFails)
        defer { fails.prepareForReplacement() }
        let retried = await fails.changeSecretaryAI(to: nil)
        XCTAssertFalse(retried); XCTAssertTrue(fails.secretaryNotArrived)
        XCTAssertTrue(fails.errorMessage?.contains("실행 환경") == true, "까닭을 볼 화면을 앱의 이름으로 알려 준다")

        let many = try await sample(.manyAIs)
        defer { many.prepareForReplacement() }
        XCTAssertEqual(many.secretaryAIChoices(try XCTUnwrap(many.secretarySetup)).familiar, ["claude", "codex"])

        let off = try await sample(.runnerOff)
        defer { off.prepareForReplacement() }
        let started = await off.startConductor()
        XCTAssertTrue(started)
        try await waitWhile({ off.stateProject?.runnerEnabled != true }, timeout: .seconds(15))
    }

    func testSampleSecretaryStartsAfterChoosingAnAI() async throws {
        let store = try await sample(.needsAIOffer)
        defer { store.prepareForReplacement() }
        let setup = try XCTUnwrap(store.secretarySetup)
        XCTAssertEqual(store.secretaryAIChoices(setup).fresh, ["gemini"])
        let changed = await store.changeSecretaryAI(to: "gemini")
        XCTAssertTrue(changed)
        try await waitWhile({ store.secretarySetup != nil || store.secretaryMember == nil }, timeout: .seconds(15))
        XCTAssertEqual(store.projectSecretary?.cli, "gemini")
    }
}
