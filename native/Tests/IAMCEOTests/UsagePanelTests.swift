import Foundation
import XCTest
@testable import IAMCEO

/// T(F6)(앱): 설정 → AI 모델의 '사용량'(GET /api/usage). 관대하게 읽고, CLI 가 보고하지 않은 값은 채우지 않으며,
/// 옛 서버(404)면 묶음을 숨긴다.
@MainActor final class UsagePanelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    /// 서버 tests/usage.test.ts 의 GET /api/usage 모양.
    private static let report = #"""
    {"generatedAt":"2026-11-13T03:00:00.000Z","timeZone":"Asia/Seoul","days":7,"from":"2026-11-07","to":"2026-11-13","projectId":null,"retentionDays":90,
     "totals":{"costUsd":5.75,"inputTokens":6000,"outputTokens":800},
     "members":[
      {"memberId":"m1","projectId":"p1","name":"결제 연동","kind":"worker","providers":["claude"],"removed":false,"lastAt":"2026-11-13T02:59:00.000Z","costUsd":5.5,"inputTokens":1000,"outputTokens":100},
      {"memberId":"m2","projectId":"p2","name":"화면 정리","kind":"worker","providers":["claude"],"removed":true,"lastAt":"2026-11-13T02:59:30.000Z","costUsd":0.25,"inputTokens":null,"outputTokens":null},
      {"memberId":"m3","projectId":"p1","name":"정산 검토","kind":"conductor","providers":["codex"],"removed":false,"lastAt":"2026-11-13T02:59:50.000Z","costUsd":null,"inputTokens":5000,"outputTokens":700}],
     "projects":[
      {"projectId":"p1","name":"결제 앱","archived":false,"members":2,"costUsd":5.5,"inputTokens":6000,"outputTokens":800},
      {"projectId":"p2","name":"홈페이지","archived":true,"members":1,"costUsd":0.25,"inputTokens":null,"outputTokens":null}],
     "daily":[{"day":"2026-11-10","costUsd":4,"inputTokens":null,"outputTokens":null},{"day":"2026-11-13","costUsd":1.75,"inputTokens":6000,"outputTokens":800}],
     "limits":[{"provider":"claude","window":"five_hour","windowMinutes":300,"usedPct":22.4,"resetsAt":"2026-11-13T04:00:00.000Z","observedAt":"2026-11-13T02:59:00.000Z"},
               {"provider":"claude","window":"seven_day_opus","windowMinutes":10080,"usedPct":81,"resetsAt":null,"observedAt":"2026-11-13T02:58:00.000Z"},
               {"provider":"codex","window":"primary","windowMinutes":300,"usedPct":18,"resetsAt":null,"observedAt":"2026-11-13T02:59:50.000Z"},
               {"provider":"codex","window":"odd","windowMinutes":null,"usedPct":5,"resetsAt":null,"observedAt":"2026-11-13T02:59:50.000Z"}]}
    """#

    func testReportDecodesLenientlyAndKeepsMissingValuesMissing() throws {
        let decoded = try decode(UsageReport.self, Self.report)
        XCTAssertEqual(decoded.days, 7)
        XCTAssertEqual(decoded.retentionDays, 90)
        XCTAssertEqual(decoded.totals, UsageAmounts(costUsd: 5.75, inputTokens: 6000, outputTokens: 800))
        XCTAssertEqual(decoded.members.map(\.name), ["결제 연동", "화면 정리", "정산 검토"])
        // Codex 는 비용을 보고하지 않는다: 0 이 아니라 없음이다.
        XCTAssertNil(decoded.members[2].amounts.costUsd)
        XCTAssertEqual(decoded.members[2].amounts.tokens, 5700)
        XCTAssertNil(decoded.members[1].amounts.tokens)
        XCTAssertTrue(decoded.members[1].removed)
        XCTAssertEqual(decoded.projects.map(\.members), [2, 1])
        XCTAssertEqual(decoded.daily.map(\.day), ["2026-11-10", "2026-11-13"])
        XCTAssertEqual(decoded.limits.count, 4)
        // 읽지 못한 줄은 그 줄만 버리고, 모르는 필드는 건너뛴다.
        let odd = try decode(UsageReport.self, #"{"members":[{"memberId":"a","name":"가","costUsd":"x","extra":1},{"name":"id 없음"}],"totals":"bad","limits":[{"provider":"claude"}]}"#)
        XCTAssertEqual(odd.members.map(\.memberId), ["a"])
        XCTAssertNil(odd.members[0].amounts.costUsd)
        XCTAssertEqual(odd.totals, UsageAmounts())
        XCTAssertEqual(odd.limits, [])
        XCTAssertThrowsError(try decode(UsageReport.self, #"{"days":7}"#), "members 가 없으면 사용량 보고가 아니다")
    }

    func testTextShowsWhatTheCLIReported() throws {
        let en = Locale(identifier: "en_US")
        XCTAssertEqual(UsageText.cost(12.3456, locale: en), "$12.35")
        XCTAssertEqual(UsageText.cost(1234.5, locale: en), "$1,234.50")
        XCTAssertEqual(UsageText.cost(0.001, locale: en), "<$0.01")
        XCTAssertEqual(UsageText.cost(0, locale: en), "$0.00")
        XCTAssertEqual(UsageText.tokenCount(1_234_567, locale: en), "1.23M")
        XCTAssertEqual(UsageText.tokenCount(3_453_826_087, locale: en), "3.45B")
        XCTAssertEqual(UsageText.tokenCount(950, locale: en), "950")
        let ko = Locale(identifier: "ko_KR")
        let counts = [57_000: "5.7만", 1_234_567: "123만", 21_863_514: "2,186만", 99_999_999: "1억", 126_279_759: "1.26억", 3_453_826_087: "34.5억", 34_538_260_870: "345억"]
        for (count, text) in counts.sorted(by: { $0.key < $1.key }) { XCTAssertEqual(UsageText.tokenCount(count, locale: ko), text) }
        // 고른 단위의 값. Codex 는 비용을 보고하지 않는다: 0 이 아니라 없음이다.
        XCTAssertEqual(UsageText.value(UsageAmounts(costUsd: 5.5, inputTokens: 1000, outputTokens: 100), .cost, locale: en), "$5.50")
        XCTAssertEqual(UsageText.value(UsageAmounts(costUsd: 5.5, inputTokens: 1000, outputTokens: 100), .tokens, locale: en), "1.1K")
        XCTAssertEqual(UsageText.value(UsageAmounts(inputTokens: 5000, outputTokens: 700), .cost, locale: en), "—")
        XCTAssertEqual(UsageText.value(UsageAmounts(), .tokens), "—")
        // 몫: 100% 가 아닌 것을 100% 로, 있는 것을 0% 로 적지 않는다.
        XCTAssertEqual(UsageText.share(3_305, of: 3_453, locale: en), "95.7%")
        XCTAssertEqual(UsageText.share(99_999, of: 100_000, locale: en), "99.9%")
        XCTAssertEqual(UsageText.share(1, of: 100_000, locale: en), "<0.1%")
        XCTAssertEqual(UsageText.share(0, of: 100, locale: en), "0%")
        XCTAssertEqual(UsageText.share(5, of: 5, locale: en), "100%")

        let report = try decode(UsageReport.self, Self.report)
        // 아는 창이 있는 CLI 만. 모델이 붙은 Claude 창은 그 이름을 붙인다.
        let groups = UsageText.limitGroups(report.limits)
        XCTAssertEqual(groups.map(\.provider), ["claude", "codex"])
        let now = try XCTUnwrap(parseISODate("2026-11-13T03:00:00.000Z"))
        XCTAssertEqual(groups[0].limits.map { UsageText.shortLabel($0) }, ["5시간", "주간 Opus"])
        XCTAssertEqual(groups[0].limits.map { UsageText.used($0, now: now) }, ["22%", "81%"])
        XCTAssertEqual(groups[0].limits.map { UsageText.used($0, now: now.addingTimeInterval(7_200)) }, ["초기화됨", "81%"])
        XCTAssertNil(UsageText.windowLabel(UsageLimitWindow(provider: "codex", window: "odd", windowMinutes: nil, usedPct: 1)))
        XCTAssertEqual(UsageText.windowLabel(UsageLimitWindow(provider: "codex", window: "secondary", windowMinutes: 10_080, usedPct: 1)), "주간")
        XCTAssertEqual(UsageText.windowLabel(UsageLimitWindow(provider: "codex", window: "x", windowMinutes: 120, usedPct: 1)), "2시간")

        // 토큰으로 보면 토큰이 많은 순서이고, 값이 없는 줄은 끝에 남는다.
        XCTAssertEqual(UsageText.lines(report, by: .members, metric: .tokens, now: now).map(\.id), ["m3", "m1", "m2"])
        XCTAssertEqual(UsageText.lines(report, by: .members, metric: .tokens, now: now).map { $0.shares.map(\.provider) }, [["codex"], ["claude"], ["claude"]], "하나만 쓴 팀원의 막대는 그 AI 의 색 하나다")
        XCTAssertEqual(UsageText.projectShares("p1", report).map(\.provider), ["claude", "codex"], "프로젝트의 몫은 팀원들의 합이다")
        XCTAssertEqual(UsageText.projectShares("p1", report).map(\.amounts.costUsd), [5.5, nil])
        // 나눠 보기: 팀원(큰 것부터, 프로젝트 이름·직급·CLI·닫음), 프로젝트, 날짜(새 날부터).
        let members = UsageText.lines(report, by: .members, metric: .cost, now: now)
        XCTAssertEqual(members.map(\.title), ["결제 연동", "화면 정리", "정산 검토"])
        XCTAssertEqual(members.map(\.hint), ["결제 앱 · 팀장 · Claude", "홈페이지 · 팀장 · Claude · 닫음", "결제 앱 · 총괄 · Codex"])
        XCTAssertEqual(UsageText.lines(report, by: .members, metric: .cost, pmProjects: ["p1"], now: now).last?.hint, "결제 앱 · PM · Codex", "비서가 있는 프로젝트의 총괄은 PM 이다")
        XCTAssertEqual(UsageText.lines(report, by: .projects, metric: .cost, now: now).map(\.hint), ["2명", "1명 · 보관됨"])
        let calendar = Calendar.current
        let today = calendar.dateComponents([.year, .month, .day], from: Date())
        let todayKey = String(format: "%04d-%02d-%02d", today.year!, today.month!, today.day!)
        XCTAssertEqual(UsageText.dayLabel(todayKey), "오늘")
        // 합계 줄: 하루면 그날만, 여러 날이면 첫날 – 끝날.
        XCTAssertEqual(UsageText.totalHint(UsageReport(days: 1, from: todayKey, to: todayKey)), "오늘")
        XCTAssertTrue(UsageText.totalHint(UsageReport(days: 7, from: "2026-11-07", to: todayKey)).hasSuffix(" – 오늘"))
        XCTAssertEqual(UsageText.lines(report, by: .days, metric: .cost, now: now).map(\.id), ["2026-11-13", "2026-11-10"])
        XCTAssertEqual(UsageText.dayLabel("not-a-day"), "not-a-day")
    }

    // MARK: 0.4.0 그래프

    /// 0.4.0 서버의 모양: 토큰 네 갈래, 날짜마다 AI 별 몫, 다시 세는 중 표시.
    private static let split = #"""
    {"days":7,"from":"2026-12-19","to":"2026-12-25","retentionDays":90,"tokensFrom":"2026-12-21","tokensPending":true,
     "totals":{"costUsd":30,"inputTokens":9900,"outputTokens":100,"tokens":{"input":100,"cacheWrite":300,"cacheRead":9500,"output":100}},
     "members":[{"memberId":"a","projectId":"p","name":"가","kind":"worker","providers":["claude","codex"],"costUsd":30,"inputTokens":9900,"outputTokens":100,"tokens":{"input":100,"cacheWrite":300,"cacheRead":9500,"output":100}}],
     "projects":[{"projectId":"p","name":"결제 앱","members":1,"costUsd":30,"inputTokens":9900,"outputTokens":100}],
     "daily":[{"day":"2026-12-20","costUsd":10,"inputTokens":3900,"outputTokens":100,"tokens":{"input":0,"cacheWrite":0,"cacheRead":3900,"output":100},
               "providers":[{"provider":"claude","costUsd":10,"inputTokens":3900,"outputTokens":100,"tokens":{"input":0,"cacheWrite":0,"cacheRead":3900,"output":100}}]},
              {"day":"2026-12-25","costUsd":20,"inputTokens":6000,"outputTokens":0,"tokens":{"input":100,"cacheWrite":300,"cacheRead":5600,"output":0},
               "providers":[{"provider":"codex","costUsd":null,"inputTokens":2000,"outputTokens":0,"tokens":{"input":0,"cacheWrite":0,"cacheRead":2000,"output":0}},
                            {"provider":"claude","costUsd":20,"inputTokens":4000,"outputTokens":0,"tokens":{"input":100,"cacheWrite":300,"cacheRead":3600,"output":0}}]}],
     "limits":[]}
    """#

    func testChartStacksEachDayByAIAndKeepsEmptyDays() throws {
        let report = try decode(UsageReport.self, Self.split)
        XCTAssertEqual(report.totals.split, UsageTokens(input: 100, cacheWrite: 300, cacheRead: 9500, output: 100))
        XCTAssertEqual(report.totals.tokens, 10_000, "캐시 읽기도 합계에 든다")
        XCTAssertTrue(report.tokensPending); XCTAssertTrue(report.tokensReliable)
        let chart = UsageChart(report, metric: .tokens)
        XCTAssertEqual(chart.days.map(\.day), ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"], "쓰지 않은 날도 자리가 있다")
        XCTAssertEqual(chart.days.map(\.total), [0, 4000, 0, 0, 0, 0, 6000])
        XCTAssertEqual(chart.days[6].parts.map(\.provider), ["claude", "codex"], "서버의 순서와 상관없이 늘 같은 차례")
        XCTAssertEqual(chart.totals, [.init(provider: "claude", value: 8000), .init(provider: "codex", value: 2000)])
        XCTAssertEqual(chart.marks, [0, 2000, 4000, 6000])
        let segments = chart.segments(gap: 0.01)
        XCTAssertEqual(segments.map(\.start), [0, 0, 4060]); XCTAssertEqual(segments.map(\.end), [4000, 4000, 6000])
        XCTAssertEqual(segments.map(\.top), [true, false, true])
        XCTAssertEqual(chart.uncounted, 1, "토큰을 세기 전의 날은 쓰지 않은 날과 다르다")
        XCTAssertEqual(chart.days.map(chart.isUncounted), [true, false, false, false, false, false, false])
        XCTAssertEqual([chart.spoken(chart.days[0]), chart.spoken(chart.days[3])], ["토큰 기록 없음", "기록 없음"])
        XCTAssertEqual(UsageChart(report, metric: .cost).uncounted, 0)
        XCTAssertTrue(chart.averageText.hasPrefix("사용한 날 평균"), "쉰 날을 빼고 나눴으면 그렇게 적는다")
        XCTAssertTrue(chart.spoken(chart.days[6]).contains("Claude") && chart.spoken(chart.days[6]).contains("Codex"))
        // 비용으로 보면 비용을 보고하지 않는 Codex 는 빠진다. 0 으로 그리지 않는다.
        XCTAssertEqual(UsageChart(report, metric: .cost).totals, [.init(provider: "claude", value: 30)])
        XCTAssertEqual(UsageMetric.choices(report), [.tokens, .cost])
        XCTAssertEqual(UsageBreakdown.choices(report), [.members, .days], "프로젝트가 하나뿐이면 나눌 것이 없다")
        let now = try XCTUnwrap(parseISODate("2026-12-25T03:00:00.000Z"))
        XCTAssertEqual(UsageText.lines(report, by: .members, metric: .tokens, now: now).first?.hint, "팀장 · Claude·Codex")
        XCTAssertEqual(UsageText.lines(report, by: .members, metric: .tokens, now: now).first?.shares, [], "AI 별 몫을 모르면 한 AI 의 색으로 칠하지 않는다")
        XCTAssertEqual(UsageText.projectShares("p", report), [], "나누지 못하는 팀원이 있으면 프로젝트도 나누지 않는다")
        XCTAssertEqual(UsageText.lines(report, by: .days, metric: .tokens, now: now).first?.shares.count, 2)
        let shared = try decode(UsageMemberRow.self, #"{"memberId":"a","projectId":"p","name":"가","providers":["claude","codex"],"costUsd":3,"shares":[{"provider":"claude","costUsd":3},{"provider":"codex","costUsd":null,"inputTokens":5,"outputTokens":1}]}"#)
        XCTAssertEqual(shared.byProvider?.map(\.provider), ["claude", "codex"])
        XCTAssertEqual(try decode(UsageMemberRow.self, #"{"memberId":"a","projectId":"p","name":"가","shares":7}"#).shares, [], "모양이 어긋나면 그 칸만 비운다")
        XCTAssertEqual(UsageText.tokensNote(report, now: now), "토큰은 12월 21일 (월)부터 셌습니다. 그 전은 비용으로만 볼 수 있습니다.")
        XCTAssertTrue(UsageTokenBreakdown.zooms(try XCTUnwrap(report.totals.split)), "캐시 읽기가 95%면 나머지를 넓혀 보인다")
        XCTAssertFalse(UsageTokenBreakdown.zooms(UsageTokens(input: 50, cacheRead: 50)))
        XCTAssertFalse(UsageTokenBreakdown.zooms(UsageTokens(cacheRead: 50)), "나머지가 없으면 넓힐 것도 없다")
    }

    /// 토큰 갈래가 없는 옛 서버: 토큰이 실제보다 적으니 비용으로만 보이고 까닭을 알린다. 비용이 아예 없으면(Codex 만) 토큰을 보인다.
    func testOlderServerShowsCostsInsteadOfItsLowTokenCounts() throws {
        let old = try decode(UsageReport.self, Self.report)
        XCTAssertFalse(old.tokensReliable); XCTAssertFalse(old.tokensPending)
        XCTAssertEqual(UsageMetric.choices(old), [.cost])
        XCTAssertNotNil(UsageText.tokensNote(old))
        let chart = UsageChart(old, metric: .cost)
        XCTAssertEqual(chart.days.count, 7)
        XCTAssertEqual(chart.totals, [.init(provider: nil, value: 5.75)], "AI 별 몫을 모르면 합계 하나로 그린다")
        XCTAssertEqual(UsageMetric.choices(UsageReport(totals: UsageAmounts(inputTokens: 5, outputTokens: 1))), [.tokens])
        // 새 서버에서 토큰을 보고한 기록이 없는 기간은 옛 서버로 보지 않는다.
        XCTAssertTrue(UsageReport(totals: UsageAmounts(costUsd: 1)).tokensReliable)
        XCTAssertNil(UsageText.tokensNote(UsageReport(from: "2026-12-19", to: "2026-12-25", totals: UsageAmounts(split: UsageTokens(output: 1)))))
        XCTAssertNil(try decode(UsageReport.self, #"{"members":[],"totals":{"tokens":{"input":1}}}"#).totals.split, "갈래가 모자라면 읽지 않는다")
    }

    func testChartScaleAndLabelsStayReadable() {
        XCTAssertEqual(UsageChart.marks(max: 3_453_826_087), [0, 2e9, 4e9])
        XCTAssertEqual(UsageChart.marks(max: 0), [0])
        for max in [0.3, 1, 7, 42, 999, 1_000, 123_456, 9.9e9] {
            let marks = UsageChart.marks(max: max)
            XCTAssertGreaterThanOrEqual(marks.last ?? 0, max * 0.999); XCTAssertTrue((2...5).contains(marks.count), "\(max): \(marks)")
        }
        let month = UsageChart(UsageReport(days: 30, from: "2026-11-26", to: "2026-12-25"), metric: .tokens)
        XCTAssertEqual(month.days.count, 30); XCTAssertTrue(month.isEmpty)
        XCTAssertEqual(month.labelledDays(), ["2026-11-27", "2026-12-04", "2026-12-11", "2026-12-18", "2026-12-25"])
        XCTAssertEqual(month.labelledDays(sparse: true), ["2026-11-26", "2026-12-25"])
        XCTAssertEqual(UsageText.days(from: "bad", to: "2026-12-25"), [])
        // 띠: 작은 몫도 보이고, 폭의 합은 띠를 넘지 않는다.
        let widths = UsageBandMath.widths([95.7, 3.7, 0.001, 0.6], width: 300)
        XCTAssertEqual(widths.reduce(0, +) + 6, 300, accuracy: 0.01)
        XCTAssertTrue(widths.allSatisfy { $0 >= 3 })
        XCTAssertEqual(UsageBandMath.widths([1, 0], width: 100), [100, 0])
        XCTAssertEqual(UsageBandMath.widths([1, 1], width: 0), [0, 0])
    }

    /// 4차 리뷰 lang-2: 영어 화면의 날짜는 영어 달 이름이다(예전에는 ko_KR 고정이라 "11월 7일 (토)"였다).
    /// 문구 표가 없는 시험에서는 '기준'·'초기화' 같은 문구가 한국어로 남으므로 날짜 조각만 본다.
    func testUsageDatesFollowTheAppLanguage() throws {
        let now = try XCTUnwrap(parseISODate("2026-11-13T03:00:00.000Z"))
        let limits = [UsageLimitWindow(provider: "claude", window: "five_hour", windowMinutes: 300, usedPct: 22,
                                       resetsAt: "2026-11-16T12:00:00.000Z", observedAt: "2026-11-13T02:59:00.000Z")]
        XCTAssertEqual(UsageText.dayLabel("2026-11-07", now: now), "11월 7일 (토)", "한국어 화면은 예전 그대로")
        XCTAssertTrue(try XCTUnwrap(HostStatusText.limitHint(limits[0], now: now)).contains("11월 16일"))
        try AppLanguage.withOverride(.en) {
            let day = UsageText.dayLabel("2026-11-07", now: now)
            XCTAssertFalse(SourceLiterals.hasHangul(day), day)
            XCTAssertTrue(day.contains("Nov") && day.contains("7") && day.contains("Sat"), day)
            XCTAssertFalse(UsageText.totalHint(UsageReport(days: 7, from: "2026-11-07", to: "2026-11-10"), now: now).contains("월"))
            let hint = try XCTUnwrap(HostStatusText.limitHint(limits[0], now: now))
            XCTAssertTrue(hint.contains("Nov 16") || hint.contains("16 Nov"), hint)
            XCTAssertFalse(hint.contains("11월"), hint)
        }
    }

    func testLoadAsksForThePeriodAndHidesOnAnOlderServer() async throws {
        let state = UsageReplyBox(status: 200, body: Self.report)
        let paths = UsagePathLog()
        let network = try IsolatedTestNetwork { request in
            XCTAssertEqual(request.httpMethod, "GET")
            paths.append(request.url.map { "\($0.path)?\($0.query ?? "")" } ?? "")
            let (status, body) = state.reply
            return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let panel = UsagePanel()
        await panel.attach(api)
        XCTAssertEqual(panel.report?.members.count, 3)
        XCTAssertFalse(panel.unsupported)
        XCTAssertNil(panel.error)
        XCTAssertFalse(panel.loading)

        panel.days = 30
        await panel.load(api)
        XCTAssertEqual(paths.all, ["/api/usage?days=7", "/api/usage?days=30"])

        // 다시 읽다 실패하면 마지막 값은 두고 까닭만 보인다.
        state.set(500, #"{"error":"서버 오류"}"#)
        await panel.load(api)
        XCTAssertEqual(panel.report?.members.count, 3)
        XCTAssertEqual(panel.error, "서버 오류")
        // 4차 리뷰 ui-7: 영어 화면은 코드의 영어 문장(서버의 한국어 대표 문장을 그대로 보이지 않는다).
        state.set(500, #"{"error":"서버 오류가 났습니다","code":"internal_error"}"#)
        await AppLanguage.withOverrideAsync(.en) { await panel.load(api) }
        XCTAssertEqual(panel.error, "Something went wrong on the server")
        await panel.load(api)
        XCTAssertEqual(panel.error, "서버 오류가 났습니다", "한국어 화면은 받은 문장 그대로")

        // 옛 서버는 경로를 모른다(404): 묶음을 숨긴다.
        state.set(404, #"{"error":"없는 경로입니다","code":"route_not_found"}"#)
        await panel.load(api)
        XCTAssertNil(panel.report)
        XCTAssertTrue(panel.unsupported)
        XCTAssertNil(panel.error)

        // 다른 연결로 바뀌면 앞 서버의 값을 먼저 지운다.
        state.set(200, Self.report)
        await panel.attach(api)
        XCTAssertNotNil(panel.report)
        let other = try IsolatedTestNetwork { _ in IsolatedTestHTTPReply(status: 503, data: Data(#"{"error":"서버를 시작하는 중입니다","code":"STARTING"}"#.utf8)) }
        defer { Task { await other.close() } }
        await panel.attach(other.makeAPIClient())
        XCTAssertNil(panel.report)
        XCTAssertFalse(panel.unsupported)
        XCTAssertEqual(panel.error, "서버를 시작하는 중입니다")
    }
}

private final class UsageReplyBox: @unchecked Sendable {
    private let lock = NSLock()
    private var status: Int
    private var body: String
    init(status: Int, body: String) { self.status = status; self.body = body }
    var reply: (Int, String) { lock.withLock { (status, body) } }
    func set(_ status: Int, _ body: String) { lock.withLock { self.status = status; self.body = body } }
}

private final class UsagePathLog: @unchecked Sendable {
    private let lock = NSLock()
    private var paths: [String] = []
    func append(_ path: String) { lock.withLock { paths.append(path) } }
    var all: [String] { lock.withLock { paths } }
}
