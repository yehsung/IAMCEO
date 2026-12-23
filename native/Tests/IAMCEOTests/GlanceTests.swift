import XCTest
@testable import IAMCEO

/// 0.3.4: 위젯과 잠금화면 실시간 표시. 서버 약속은 shared/glance.ts 와 같은 이름이어야 한다.
final class GlanceTests: XCTestCase {
    private static let answer = Data(#"""
    {"observedAt":"2026-12-23T08:30:12.345Z",
     "host":{"name":"Mac-mini","cpuPct":42.3,"memUsedBytes":24400000000,"memTotalBytes":34359738368,"memPressure":"normal",
             "diskFreeBytes":32000000000,"diskTotalBytes":494384795648,"battery":{"percent":85,"charging":false}},
     "work":{"working":3,"waiting":1,"blocked":0,"resting":2,"headline":"결제 화면 시험을 마치고 배포를 준비하는 중",
             "items":[{"id":"d_abc","name":"결제 연동","project":"예시 상점","doing":"환불 규칙을 정해 주세요","state":"waiting","since":"2026-12-23T08:20:00.000Z"},
                      {"id":"m_def","name":"화면","project":"예시 상점","doing":"주문 목록을 고치는 중","state":"working","since":null}]}}
    """#.utf8)
    private func sample() throws -> Glance { try JSONDecoder().decode(Glance.self, from: Self.answer) }
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func access(_ endpoint: String = "https://mac.example.ts.net", push: Bool = false) -> GlanceAccess {
        GlanceAccess(endpoint: endpoint, code: "code", language: .ko, push: push ? GlancePushIdentity(installationID: "11111111-2222-4333-8444-555555555555", environment: "sandbox") : nil)
    }

    // MARK: 값 읽기

    func testTheServerExampleIsReadWithTheSameNames() throws {
        let glance = try sample()
        XCTAssertEqual(glance.host.cpu.percent, 42)
        XCTAssertEqual(glance.host.memory.percent, 71)
        XCTAssertFalse(glance.host.memory.alert)
        XCTAssertTrue(glance.host.disk.alert, "10% 미만으로 남으면 주의")
        XCTAssertEqual([glance.work.working, glance.work.waiting, glance.work.blocked, glance.work.resting], [3, 1, 0, 2])
        XCTAssertEqual(glance.work.items.map(\.state), [.waiting, .working])
        XCTAssertEqual(glance.work.items.first?.doing, "환불 규칙을 정해 주세요")
    }

    func testMissingAndUnknownValuesDoNotLoseTheRest() throws {
        let glance = try JSONDecoder().decode(Glance.self, from: Data(#"""
        {"observedAt":"2026-12-23T08:30:12.345Z","host":{"name":"Mac","memTotalBytes":100},
         "work":{"working":1,"waiting":0,"blocked":0,"resting":0,"items":[{"id":"a","name":"이름","project":"프로젝트","doing":"","state":"새 상태"}]}}
        """#.utf8))
        XCTAssertNil(glance.host.cpu.percent)
        XCTAssertNil(glance.host.disk.percent)
        XCTAssertEqual(glance.work.items.first?.state, .working, "모르는 상태는 일하는 중")
        XCTAssertEqual(GlanceText().doing(try XCTUnwrap(glance.work.items.first)), GlanceText().working, "빈 글은 상태 이름으로")
        XCTAssertEqual(GlanceText().percent(glance.host.cpu), "—")
    }

    func testBytesAreShort() {
        XCTAssertEqual(GlanceText.bytes(32_000_000_000), "32GB")
        XCTAssertEqual(GlanceText.bytes(1_240_000_000_000), "1.2TB")
        XCTAssertEqual(GlanceText.bytes(0), "0B")
    }

    // MARK: 끊김·옛 서버

    func testFailuresNameTheirReason() {
        func trouble(_ status: Int, _ body: String = "{}") -> GlanceTrouble? {
            if case .failure(let failure) = GlanceClient.result(status: status, data: Data(body.utf8)) { return failure.trouble }
            return nil
        }
        XCTAssertEqual(trouble(404), .outdated, "옛 서버")
        XCTAssertEqual(trouble(401), .refused)
        XCTAssertEqual(trouble(503), .unreadable)
        XCTAssertEqual(trouble(200, "<html>"), .unreadable)
        if case .failure = GlanceClient.result(status: 200, data: Self.answer) { XCTFail("서버의 예를 읽지 못했다") }
    }

    func testTheLastValueStaysDimWhenTheMacIsUnreachable() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "glance-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = GlanceCache(file: folder.appending(path: "glance.json")), glance = try sample(), access = access()
        let vault = GlanceMemoryVault(.found(access))
        let first = await GlanceLoader(vault: vault, cache: cache, fetch: { _ in .success(glance) }).load(now: now)
        XCTAssertFalse(first.moment.isDim)
        XCTAssertEqual(first.language, .ko)

        let later = now.addingTimeInterval(600)
        let offline = GlanceLoader(vault: vault, cache: cache, fetch: { _ in .failure(GlanceFailure(.unreachable)) })
        let second = await offline.load(now: later).moment
        XCTAssertEqual(second.glance, glance)
        XCTAssertEqual(second.receivedAt, now, "받은 때는 그대로")
        XCTAssertTrue(second.isDim)

        // 다른 Mac 의 값은 보이지 않는다.
        await vault.set(.found(self.access("https://other.example.ts.net")))
        let other = await offline.load(now: later).moment
        XCTAssertNil(other.glance)
        // 잠겨 있으면 값을 지우지 않고 잠금만 알리고, 연결을 끊었으면 남은 값도 지운다.
        await vault.set(.locked)
        let locked = await offline.load(now: later).moment
        XCTAssertEqual(locked.trouble, .locked)
        XCTAssertNotNil(cache.read(for: access.endpoint))
        await vault.set(.missing)
        let gone = await offline.load(now: later).moment
        XCTAssertEqual(gone.trouble, .unlinked)
        XCTAssertNil(cache.read(for: access.endpoint))
    }

    func testLimitsAreReadAndAnOldServerHasNone() throws {
        XCTAssertEqual(try sample().limits, [], "옛 서버의 답에는 limits 가 없다")
        let glance = try JSONDecoder().decode(Glance.self, from: Data(#"""
        {"observedAt":"2026-12-23T08:30:12.345Z","host":{"name":"Mac","memTotalBytes":100},"work":{"working":0},
         "limits":[{"cli":"claude","five":null,"week":{"usedPct":22.6,"resetsAt":"2026-12-27T00:00:00.000Z","observedAt":"2026-12-23T08:29:00.000Z"}},
                   {"cli":"새 도구","five":null,"week":{"usedPct":1,"resetsAt":null,"observedAt":"2026-12-23T08:29:00.000Z"}},
                   {"cli":"codex","five":null,"week":null},
                   {"cli":"gemini","five":{"usedPct":"?","resetsAt":null,"observedAt":"2026-12-23T08:29:00.000Z"},"week":null}]}
        """#.utf8))
        XCTAssertEqual(glance.limits.map(\.cli), [.claude, .gemini], "모르는 CLI 와 두 창이 다 없는 줄은 뺀다")
        let at = try XCTUnwrap(GlanceDate.parse("2026-12-23T08:30:12.345Z"))
        XCTAssertEqual(glance.limits[0].reading(.five, at: at), .absent)
        XCTAssertEqual(glance.limits[0].reading(.week, at: at).percent, 23)
        XCTAssertEqual(glance.limits[1].reading(.five, at: at), .unreadable, "없음과 못 읽음은 다르다")
        XCTAssertEqual([GlanceLimitReading.absent, .unreadable, .reset].map(GlanceText().used), ["없음", "—", "초기화됨"])
        // 앱이 남긴 마지막 값에도 실린다.
        XCTAssertEqual(try JSONDecoder().decode(Glance.self, from: JSONEncoder().encode(glance)), glance)
    }

    private func limit(_ percent: Double?, resets: TimeInterval? = nil, seen: TimeInterval = 0) -> GlanceLimit {
        GlanceLimit(usedPct: percent, resetsAt: resets.map { now.addingTimeInterval($0).formatted(.iso8601) }, observedAt: now.addingTimeInterval(-seen).formatted(.iso8601))
    }
    private func moment(_ limits: [GlanceCLILimits], trouble: GlanceTrouble? = nil) throws -> GlanceMoment {
        var glance = try sample(); glance.limits = limits
        return GlanceMoment(glance: glance, receivedAt: now, trouble: trouble, now: now)
    }

    func testTheFullerWindowWinsAndAPassedResetDropsTheOldPercent() throws {
        let row = GlanceCLILimits(.claude, five: limit(88, resets: 3600), week: limit(23, resets: 90_000))
        XCTAssertEqual(row.fullest(at: now).window, .five)
        XCTAssertEqual(row.fullest(at: now).reading.percent, 88)
        let after = now.addingTimeInterval(3600)
        XCTAssertEqual(row.reading(.five, at: after), .reset, "초기화된 때부터")
        XCTAssertEqual(row.fullest(at: after).window, .week)
        XCTAssertEqual(GlanceCLILimits(.codex, five: limit(50, resets: -1)).fullest(at: now).reading, .reset)
        XCTAssertEqual([79, 80, 94, 95, 100].map(GlanceLimitLevel.init), [.calm, .high, .high, .full, .full])

        let text = GlanceText(), limits = try moment([row, GlanceCLILimits(.gemini, five: limit(4, resets: 7200), week: limit(71, resets: 90_000))])
        XCTAssertEqual(text.windows(row, now: now), "5시간 88% · 주간 23%")
        XCTAssertEqual(text.inlineLimits(limits), ["Claude 88% · Gemini 71%", "Claude 88%"])
        XCTAssertEqual(text.windows(row, now: after), "5시간 초기화됨 · 주간 23%")
        XCTAssertEqual(text.untilReset(row.reading(.five, at: now.addingTimeInterval(-3600)), now: now.addingTimeInterval(-3600)), "2시간 뒤 초기화")
        // 타임라인: 오래된 때 둘과 초기화되는 때들. 끊긴 동안에도 초기화는 지나간다.
        XCTAssertEqual(limits.changes(), [1200, 3600].map(now.addingTimeInterval))
        XCTAssertEqual(limits.changes(limits: true), [1200, 3600, 7200, 90_000].map(now.addingTimeInterval))
        XCTAssertEqual(try moment([row], trouble: .unreachable).changes(limits: true), [3600, 90_000].map(now.addingTimeInterval))
        XCTAssertLessThan(limits.changes(limits: true, countdown: true).count, 24)
    }

    func testALimitNobodyRefreshedShowsItsAge() throws {
        let fresh = GlanceCLILimits(.claude, week: limit(23, resets: 90_000, seen: 60)), old = GlanceCLILimits(.gemini, five: limit(4, resets: 7200, seen: 3 * 3600 + 60), week: limit(71, seen: 60))
        let moment = try moment([fresh, old])
        XCTAssertNil(moment.limitAge(fresh))
        XCTAssertEqual(moment.limitAge(old).map(GlanceText().age), "3시간 전", "그 줄에서 가장 오래된 것")
        XCTAssertEqual(GlanceText().inlineLimits(moment).first, "Claude 23% · Gemini 71% (3시간 전)", "잠금화면 한 줄에도 묵은 값의 나이")
        // 이 기기가 받은 것이 오래됐을 뿐이면 시각은 따로 보인다: 줄마다 되풀이하지 않는다.
        XCTAssertNil(moment.at(now.addingTimeInterval(3000)).limitAge(fresh))
        XCTAssertNotNil(moment.at(now.addingTimeInterval(3000)).limitAge(old))
    }

    func testNarrowWidgetsTellTheTimeAfterTwentyMinutes() throws {
        let fresh = GlanceMoment(glance: try sample(), receivedAt: now, now: now), text = GlanceText()
        XCTAssertEqual(text.inline(fresh), ["일 3 · 결재 1 · CPU 42%", "결재 1 · CPU 42%"])
        let late = fresh.at(now.addingTimeInterval(21 * 60))
        XCTAssertFalse(late.isDim)
        XCTAssertTrue(text.inline(late).allSatisfy { $0.hasSuffix("기준") }, "\(text.inline(late))")
        XCTAssertTrue(text.spoken(late).hasSuffix("기준"))
    }

    func testAnHourOldValueIsDim() throws {
        let fresh = GlanceMoment(glance: try sample(), receivedAt: now, now: now)
        XCTAssertFalse(fresh.at(now.addingTimeInterval(59 * 60)).isDim)
        XCTAssertTrue(fresh.at(now.addingTimeInterval(61 * 60)).isDim)
    }

    // MARK: 보내는 요청

    func testTheCodeGoesOnlyInTheHeaderAndNeverOverPlainTailnetWhenOff() throws {
        let request = try GlanceClient(access: access(), tailnetConnected: { false }).request("/api/glance")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.example.ts.net/api/glance")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer code")
        let plain = GlanceClient(access: access("http://100.70.1.2:7878"), tailnetConnected: { false })
        XCTAssertThrowsError(try plain.request("/api/glance")) { XCTAssertTrue(Tailnet.isOffError($0)) }
        XCTAssertThrowsError(try GlanceClient(access: access()).request("https://evil.example/api/glance"), "다른 곳으로는 보내지 않는다")
    }

    func testPushRegistrationMatchesTheContract() throws {
        XCTAssertNil(GlancePushClient(access()), "푸시를 못 보내는 서버에는 토큰을 올리지 않는다")
        XCTAssertEqual(GlancePushClient.hex(Data([0x0A, 0xFF])), "0aff")
        let body = GlancePushRegistration(deviceId: "d", kind: .activityStart, token: "0aff", environment: "production")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: String])
        XCTAssertEqual(json, ["deviceId": "d", "kind": "activity_start", "token": "0aff", "environment": "production"], "활동의 칸은 활동일 때만")
        XCTAssertEqual(GlancePushClient.outcome(status: 200, data: Data(#"{"state":"superseded"}"#.utf8)), .superseded)
        XCTAssertEqual(GlancePushClient.outcome(status: 200, data: Data(#"{"state":"registered"}"#.utf8)), .registered)
        XCTAssertEqual(GlancePushClient.outcome(status: 409, data: Data()), .unavailable)
        XCTAssertEqual(GlancePushClient.outcome(status: 500, data: Data()), .failed)
        XCTAssertEqual([200, 401, 404, 500, 0].map(GlancePushClient.isGone), [true, true, false, false, false], "거절된 접속 코드의 등록은 서버가 이미 지웠다")
        XCTAssertEqual(GlancePushClient.removalPath(deviceID: "d", kind: "live"), "/api/glance/push?deviceId=d&kind=live")
        XCTAssertEqual(GlancePushClient.removalPath(deviceID: "d", kind: nil), "/api/glance/push?deviceId=d")
    }

    @MainActor func testPushIdentityNeedsTheServerAndAKnownEnvironment() {
        func made(_ push: Bool, _ environment: PushEnvironment) -> GlancePushIdentity? {
            AppStore.glanceAccess(endpoint: "https://a", code: "c", language: .en, glancePush: push, installationID: "id", environment: environment).push
        }
        XCTAssertEqual(made(true, .production), GlancePushIdentity(installationID: "id", environment: "production"))
        XCTAssertNil(made(false, .production))
        XCTAssertNil(made(true, .unknown))
    }

    // MARK: 실시간 표시

    func testContentStateUsesTheServerNamesAndUnixSeconds() throws {
        let state = GlanceActivityAttributes.ContentState(try sample())
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(state)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["observedAt", "cpuPct", "memPct", "memPressure", "diskFreeBytes", "diskTotalBytes", "working", "waiting", "blocked", "resting", "headline", "items"])
        XCTAssertEqual(json["observedAt"] as? Int, 1_798_014_612)
        XCTAssertEqual(json["cpuPct"] as? Int, 42)
        XCTAssertEqual(json["memPct"] as? Int, 71)
        let item = try XCTUnwrap((json["items"] as? [[String: Any]])?.first)
        XCTAssertEqual(item["state"] as? String, "waiting")
        XCTAssertEqual(item["since"] as? Int, 1_798_014_000)
        XCTAssertLessThan(try JSONEncoder().encode(state).count, 4096)
        // 서버가 빠뜨리거나 null 로 준 칸도 읽힌다.
        let pushed = Data(#"{"observedAt":1798014612,"cpuPct":null,"working":1,"waiting":0,"blocked":0,"resting":0,"items":[]}"#.utf8)
        XCTAssertNil(try JSONDecoder().decode(GlanceActivityAttributes.ContentState.self, from: pushed).cpuPct)
        let attributes = GlanceActivityAttributes(serverId: "s", host: "Mac", startedAt: 1)
        let names = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(attributes)) as? [String: Any]).keys
        XCTAssertEqual(Set(names), ["serverId", "host", "startedAt"])
    }

    func testAStaleActivityIsDimAndKeepsItsValues() throws {
        let state = GlanceActivityAttributes.ContentState(try sample())
        XCTAssertFalse(state.moment(stale: false, now: Date(timeIntervalSince1970: 1_798_014_700)).isDim)
        let stale = state.moment(stale: true, now: Date(timeIntervalSince1970: 1_798_015_700))
        XCTAssertTrue(stale.isDim)
        XCTAssertEqual(stale.glance?.host.memory.percent, 71)
        XCTAssertEqual(stale.glance?.host.disk.alert, true)
    }

    func testWhenTheAppOpensOrRenewsTheActivity() {
        func step(_ started: TimeInterval?, _ dismissed: TimeInterval?, work: Bool = true) -> GlanceService.LiveStep {
            GlanceService.liveStep(startedAt: started.map { now.addingTimeInterval(-$0) }, dismissedAt: dismissed.map { now.addingTimeInterval(-$0) }, hasWork: work, now: now)
        }
        XCTAssertEqual(step(nil, nil), .open)
        XCTAssertEqual(step(nil, nil, work: false), .none)
        XCTAssertEqual(step(3600, nil), .none)
        XCTAssertEqual(step(4.1 * 3600, nil), .renew)
        XCTAssertEqual(step(nil, 3600), .none, "밀어 없앤 뒤에는 쉰다")
        XCTAssertEqual(step(nil, 5 * 3600), .open)
        XCTAssertEqual(GlanceService.reloadDelay(since: now.addingTimeInterval(-10), now: now), 50)
        XCTAssertEqual(GlanceService.reloadDelay(since: .distantPast, now: now), 3)
    }

    func testActivitiesThatShouldNotBeThereAreEnded() {
        XCTAssertTrue(GlanceService.keeps(serverID: "a", expected: nil, connectedTo: nil), "아직 모르면 그대로 둔다")
        XCTAssertFalse(GlanceService.keeps(serverID: "a", expected: false, connectedTo: "a"), "꺼졌거나 연결이 없다")
        XCTAssertTrue(GlanceService.keeps(serverID: "A", expected: true, connectedTo: "a"))
        XCTAssertFalse(GlanceService.keeps(serverID: "b", expected: true, connectedTo: "a"), "바꾸기 전의 Mac 이 연 것")
        XCTAssertTrue(GlanceService.keeps(serverID: "", expected: true, connectedTo: "a"))
    }

    // MARK: 두 언어의 너비

    #if os(iOS)
    /// 가장 작은 화면(375x667: 네모 153, 한 줄 225, 작은 칸 안쪽 116, 중간 칸 안쪽 289)에서도 가장 긴 글이 잘리지 않는다.
    /// 시험 앱에는 문구 표가 없어 표에서 두 언어의 묶음을 만들어 잰다.
    func testTheLongestTextsFitTheSmallestScreensInBothLanguages() throws {
        struct Catalog: Decodable {
            struct Entry: Decodable { struct One: Decodable { struct Unit: Decodable { let value: String }; let stringUnit: Unit? }; let localizations: [String: One]? }
            let strings: [String: Entry]
        }
        let native = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let catalog = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: native.appendingPathComponent("Resources/Shared/Localizable.xcstrings")))
        let folder = FileManager.default.temporaryDirectory.appending(path: "glance-text-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        for code in ["ko", "en"] {
            let table = catalog.strings.compactMapValues { $0.localizations?[code]?.stringUnit?.value }, at = folder.appending(path: "\(code).lproj")
            try FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)
            try PropertyListSerialization.data(fromPropertyList: table, format: .binary, options: 0).write(to: at.appending(path: "Localizable.strings"))
        }
        let bundle = try XCTUnwrap(Bundle(path: folder.path))
        func width(_ text: String, _ size: CGFloat, _ weight: UIFont.Weight = .regular) -> CGFloat {
            (text as NSString).size(withAttributes: [.font: UIFont.monospacedDigitSystemFont(ofSize: size, weight: weight)]).width
        }
        func fits(_ text: String, _ size: CGFloat, _ weight: UIFont.Weight = .regular, scale: CGFloat = 1, in room: CGFloat, line: UInt = #line) {
            XCTAssertLessThanOrEqual(width(text, size, weight) * scale, room, text, line: line)
        }
        let evening = try XCTUnwrap(Calendar.current.date(bySettingHour: 22, minute: 48, second: 0, of: now))
        var glance = try sample(); glance.work.working = 12; glance.work.waiting = 3; glance.host.diskFreeBytes = 182_000_000_000
        func limit(_ percent: Double, _ hours: Double) -> GlanceLimit { GlanceLimit(usedPct: percent, resetsAt: evening.addingTimeInterval(hours * 3600).formatted(.iso8601), observedAt: evening.addingTimeInterval(-23 * 3600).formatted(.iso8601)) }
        glance.limits = [GlanceCLILimits(.claude, five: limit(97, 4.5), week: limit(88, 160)), GlanceCLILimits(.codex, five: limit(100, 0.8), week: limit(84, 22.6)), GlanceCLILimits(.gemini, five: limit(41, 3), week: limit(71, 122))]
        let fresh = GlanceMoment(glance: glance, receivedAt: evening, now: evening)
        for language in [GlanceText.Language.ko, .en] {
            let text = GlanceText(language, in: bundle)
            XCTAssertEqual(text.working, language == .ko ? "일하는 중" : "Working")
            // 네모
            let clock = text.shortClock(evening)
            XCTAssertFalse(clock.contains("M"), clock)
            fits("\(text.lead(glance.work)) ·  3", 14, .semibold, in: 153 - 4 - 14 - width(clock, 11))
            fits(try XCTUnwrap(text.hostLines(glance.host).last), 11.5, .medium, scale: 0.85, in: 153)
            for row in glance.limits {
                let age = try XCTUnwrap(fresh.limitAge(row))
                fits(text.used(row.fullest(at: evening).reading), 12, .heavy, in: 153 - 5 - 13 - width(row.cli.name, 12, .semibold) - width(" \(text.age(age))", 11))
            }
            // 한 줄(왼쪽 그림 24)
            for moment in [fresh, fresh.at(evening.addingTimeInterval(25 * 60))] {
                fits(try XCTUnwrap(text.inline(moment).last), 15, .medium, in: 201)
                fits(try XCTUnwrap(text.inlineLimits(moment).last), 15, .medium, in: 201)
            }
            // 작은 칸
            fits(text.limitsTitle, 13, .semibold, in: 116 - 26 - 12 - width(clock, 11))
            fits(text.clock(evening, now: evening), 11, in: 116 - 26 - 6 - 12)
            for (window, hours) in [(GlanceLimitWindow.five, 4.5), (.five, 0.8), (.week, 22.6), (.week, 160)] {
                let reading = GlanceLimitReading.used(50, resetsAt: evening.addingTimeInterval(hours * 3600))
                fits("\(text.window(window)) · \(try XCTUnwrap(text.untilReset(reading, now: evening, short: true)))", 11, scale: 0.85, in: 116 - 42 - 6)
                fits(try XCTUnwrap(text.untilReset(reading, now: evening)), 11, scale: 0.85, in: (289 - 62 - 32) / 2)
                fits("\(text.window(window, long: true)) · \(try XCTUnwrap(text.untilReset(reading, now: evening)))", 11, scale: 0.85, in: 116)
            }
            fits("\(text.window(.week)) · \(text.age(23 * 3600))", 11, scale: 0.85, in: 116 - 42 - 6)
        }
    }
    #endif

    // MARK: 누를 때

    func testTappingGoesToTheInboxOnlyWhenSomethingWaits() throws {
        var glance = try sample()
        XCTAssertEqual(GlanceMoment(glance: glance, receivedAt: now, now: now).destination, .inbox)
        glance.work.waiting = 0
        XCTAssertEqual(GlanceMoment(glance: glance, receivedAt: now, now: now).destination, .chat)
        for destination in GlanceDestination.allCases { XCTAssertEqual(GlanceDestination(url: destination.url), destination) }
        XCTAssertNil(GlanceDestination(url: try XCTUnwrap(URL(string: "iamceo://pair?x=1"))))
        XCTAssertNil(GlanceDestination(url: try XCTUnwrap(URL(string: "https://glance/inbox"))))
    }

    @MainActor func testTheRouterOpensTheScreenItself() {
        let router = Router()
        router.showSettings = true
        var route = NotificationRoute(target: .home); route.screen = .inbox
        router.applyNotification(route, afterProjectChange: false, resetRevision: router.projectResetRevision)
        XCTAssertEqual(router.destination, .inbox)
        route.screen = .chat
        router.applyNotification(route, afterProjectChange: false, resetRevision: router.projectResetRevision)
        XCTAssertEqual(router.destination, .chat)
    }

    // MARK: 키체인

    @MainActor func testSamplesAndTestsNeverTouchTheKeychain() {
        XCTAssertFalse(GlanceService.isAvailable(bundleID: "com.iamceo.native.ios.testhost", demo: false))
        XCTAssertFalse(GlanceService.isAvailable(bundleID: "com.yehsung.iamceo", demo: true))
        XCTAssertNil(GlanceService.shared)
        XCTAssertNil(AppStore(demo: true).glance)
        XCTAssertNil(AppStore(persistCredentials: false).glance)
    }
}

actor GlanceMemoryVault: GlanceAccessVault {
    private var reading: GlanceAccessReading
    private(set) var records: [GlanceServer] = []
    init(_ reading: GlanceAccessReading) { self.reading = reading }
    func servers() async -> [GlanceServer]? { reading == .locked ? nil : records }
    func save(servers: [GlanceServer]) async { records = servers }
    func set(_ value: GlanceAccessReading) { reading = value }
    func read() async -> GlanceAccessReading { reading }
    func save(_ access: GlanceAccess) async { reading = .found(access) }
    func remove() async { reading = .missing }
}
