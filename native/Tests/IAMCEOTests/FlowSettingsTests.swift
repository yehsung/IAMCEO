import XCTest
@testable import IAMCEO

/// 0.4.0 일 흐름의 설정: 빌드 줄의 말, 프로젝트마다 고르는 기능, 자동 검사 스위치.
@MainActor final class FlowSettingsTests: XCTestCase {
    func testBuildWaitLine() {
        let now = Date(timeIntervalSince1970: 1_900_000_000), since = SampleWorkspace.format(now.addingTimeInterval(-185))
        XCTAssertEqual(BuildQueueText.waiting(ahead: 1, since: since, now: now), "빌드 차례 기다리는 중 · 앞에 1개 · 3분째")
        XCTAssertEqual(BuildQueueText.waiting(ahead: 0, since: since, now: now), "빌드 차례 기다리는 중 · 3분째")
        XCTAssertEqual(BuildQueueText.waiting(ahead: 2, since: "", now: now), "빌드 차례 기다리는 중 · 앞에 2개")
        XCTAssertEqual(BuildQueueText.waiting(ahead: 1, since: since, reason: .busy, now: now), "Mac이 바빠 잠시 기다리는 중 · 3분째")
    }
    func testOnlyBuildsBehindTheFirstCanGoAhead() {
        let first = BuildQueueEntry(ticket: "a", ahead: 1), second = BuildQueueEntry(ticket: "b", ahead: 2)
        let queue = BuildQueueState(enabled: true, slots: 1, running: [BuildQueueEntry(ticket: "r")], waiting: [first, second])
        XCTAssertFalse(BuildQueueText.canSkip(first, in: queue)); XCTAssertTrue(BuildQueueText.canSkip(second, in: queue))
        XCTAssertFalse(BuildQueueText.canSkip(first, in: BuildQueueState(enabled: true)))
    }

    func testProjectSwitchesAppearOnlyWhenTheServerHasTheFeature() {
        XCTAssertFalse(ProjectFlowField.offered(ServerFeatures()))
        var features = ServerFeatures()
        features.changes = true; features.buildQueue = true
        XCTAssertFalse(ProjectFlowField.offered(features), "프로젝트마다 고르는 기능이 아니다")
        let keys: [WritableKeyPath<ServerFeatures, Bool>] = [\.interject, \.provisionalDecisions, \.checkpoints, \.programs, \.github]
        for key in keys {
            var one = ServerFeatures(); one[keyPath: key] = true
            XCTAssertTrue(ProjectFlowField.offered(one))
        }
        XCTAssertEqual(ProjectFlowField.waitChoices(45), [10, 30, 45, 60, 120, 240])
        XCTAssertEqual([10, 60, 90].map(ProjectFlowField.waitLabel), ["10분", "1시간", "90분"])
    }

    /// 화면이 '바뀜'으로 세는 칸은 모두 서버로 간다. 하나라도 빠지면 저장했다고 알리고 값은 되돌아간다.
    /// signature 에 칸을 더하면 여기에도 더한다.
    func testEveryFieldTheSettingsScreenComparesIsSent() throws {
        var base = Settings()
        base.reportLanguage = "ko"; base.notifyCliUpdates = true; base.idleSleepHours = 24; base.checks = CheckSettings(items: .watch, text: .watch)
        base.geminiRanks = [:]
        let edits: [(String, (inout Settings) -> Void)] = [
            ("permissionMode", { $0.permissionMode = "bypassPermissions" }), ("maxConcurrentTurns", { $0.maxConcurrentTurns += 1 }),
            ("compactAtPct", { $0.compactAtPct += 5 }), ("maxAwakeWorkers", { $0.maxAwakeWorkers += 1 }), ("notifyMac", { $0.notifyMac.toggle() }),
            ("boardTidyHours", { $0.boardTidyHours += 1 }), ("reportLanguage", { $0.reportLanguage = "en" }), ("notifyCliUpdates", { $0.notifyCliUpdates = false }),
            ("idleSleepHours", { $0.idleSleepHours = 0 }), ("ownerAddress", { $0.ownerAddress = "사장님" }),
            ("checks", { $0.checks?.items = .on }), ("ranks", { $0.ranks["lead"] = RankConfig(model: "opus") }),
            ("codexRanks", { $0.codexRanks["lead"] = RankConfig(model: "gpt-6-astra") }), ("geminiRanks", { $0.geminiRanks?["lead"] = RankConfig(model: "gemini-4-neon") }),
        ]
        for (key, edit) in edits {
            var draft = base; edit(&draft)
            XCTAssertNotEqual(SettingsView.signature(draft), SettingsView.signature(base), key)
            let patch = try JSONSerialization.jsonObject(with: JSONEncoder().encode(AppStore.settingsPatch(base: base, draft: draft))) as? [String: Any]
            XCTAssertEqual(patch.map { Array($0.keys) }, [key])
        }
        // 이 칸을 모르는 옛 서버에는 싣지 않는다.
        var old = base; old.notifyCliUpdates = nil
        XCTAssertNil(AppStore.settingsPatch(base: old, draft: base).notifyCliUpdates)
    }

    /// 자동 검사는 달라진 칸만, 이 칸을 주는 서버에만 싣는다.
    func testCheckSettingsPatch() throws {
        var base = Settings(), draft = Settings()
        func patch() throws -> NSDictionary? {
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(AppStore.settingsPatch(base: base, draft: draft))) as? NSDictionary
        }
        draft.checks = CheckSettings(items: .on, text: .on)
        XCTAssertEqual(try patch(), [:] as NSDictionary, "옛 서버에는 싣지 않는다")
        base.checks = CheckSettings(items: .watch, text: .watch)
        XCTAssertEqual(try patch(), ["checks": ["items": "on", "text": "on"]] as NSDictionary)
        draft.checks = CheckSettings(items: .watch, text: .off)
        XCTAssertEqual(try patch(), ["checks": ["text": "off"]] as NSDictionary)
        XCTAssertNotEqual(SettingsView.signature(base), SettingsView.signature(draft))
        XCTAssertTrue(SettingsView.generalEdited(draft, base))
        XCTAssertEqual(CheckMode.allCases.map(SettingsView.checkLabel), ["끔", "지켜보기", "켬"])
        draft.checks = base.checks
        XCTAssertEqual(try patch(), [:] as NSDictionary); XCTAssertFalse(SettingsView.generalEdited(draft, base))
    }
}
