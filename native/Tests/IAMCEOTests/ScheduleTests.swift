import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 예약 화면의 글과 셈, 목록의 상태.
@MainActor
final class ScheduleTests: XCTestCase {
    private let seoul = TimeZone(identifier: "Asia/Seoul")!, newYork = TimeZone(identifier: "America/New_York")!
    private func date(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }
    /// 서울 12월 24일 목요일 14:10
    private var now: Date { date("2026-12-24T05:10:00Z") }
    private func schedule(_ change: (inout Schedule) -> Void = { _ in }) -> Schedule {
        var value = Schedule(id: "a", projectId: "p", title: "정리", quote: "정리해 줘", repeat: .daily, time: "09:00", timeZone: "Asia/Seoul",
                             nextAt: "2026-12-25T00:00:00.000Z", state: .active, revision: 1)
        change(&value)
        return value
    }

    // MARK: 시각 글

    func testTimeSaysTheDayThenTheClock() {
        func text(_ iso: String, twelve: Bool = false, device: TimeZone? = nil) -> String {
            ScheduleText.when(date(iso), zone: seoul, now: now, twelve: twelve, device: device ?? seoul)
        }
        XCTAssertEqual(text("2026-12-24T09:00:00Z"), "오늘 18:00")
        XCTAssertEqual(text("2026-12-24T14:59:00Z"), "오늘 23:59")
        XCTAssertEqual(text("2026-12-24T15:00:00Z"), "내일 00:00", "자정부터 내일이다")
        XCTAssertEqual(text("2026-12-28T00:00:00Z"), "월요일 09:00")
        XCTAssertEqual(text("2026-12-30T00:00:00Z"), "수요일 09:00")
        XCTAssertEqual(text("2026-12-31T00:00:00Z"), "12월 31일 09:00", "이레 뒤는 오늘과 같은 요일이라 날짜로 적는다")
        XCTAssertEqual(text("2027-01-12T00:00:00Z"), "1월 12일 09:00")
        XCTAssertEqual(text("2027-12-20T00:00:00Z"), "2027년 12월 20일 09:00", "거의 1년 뒤면 해도 적는다")
        XCTAssertEqual(text("2026-12-22T23:00:00Z"), "어제 08:00")
        XCTAssertEqual(text("2026-12-24T09:00:00Z", twelve: true), "오늘 오후 6:00")
        XCTAssertEqual(text("2026-12-24T09:00:00Z", device: newYork), "오늘 18:00 (서울 시각)")
        XCTAssertEqual(text("2026-12-24T09:00:00Z", device: TimeZone(identifier: "Asia/Tokyo")), "오늘 18:00", "시각이 같으면 어디인지 적지 않는다")
        XCTAssertTrue(["UTC", "GMT"].contains(ScheduleText.city(TimeZone(identifier: "UTC")!)), "macOS 판에 따라 이름이 다르다")
    }

    func testEnglishClockAndDays() {
        AppLanguage.withOverride(.en) {
            XCTAssertEqual(ScheduleText.clock(date("2026-12-24T09:00:00Z"), zone: seoul, twelve: true), "6:00 PM")
            XCTAssertEqual(ScheduleText.when(date("2027-01-12T00:00:00Z"), zone: seoul, now: now, twelve: false, device: seoul), "Jan 12 09:00")
            XCTAssertEqual(ScheduleText.when(date("2026-12-28T00:00:00Z"), zone: seoul, now: now, twelve: true, device: seoul), "Monday 9:00 AM")
            XCTAssertEqual((1...7).map { ScheduleText.weekday($0) }, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
        }
        XCTAssertEqual((1...7).map { ScheduleText.weekday($0) }, ["월", "화", "수", "목", "금", "토", "일"])
        XCTAssertEqual(ScheduleText.weekday(1, short: false), "월요일")
    }

    func testRowTimeOfMissedAndPlacesWithoutNextTime() {
        let missed = schedule { $0.repeat = .once; $0.date = "2026-12-24"; $0.time = "08:00"; $0.nextAt = nil; $0.state = .missed }
        XCTAssertEqual(ScheduleText.time(missed, now: now, twelve: false, device: seoul), "오늘 08:00", "놓친 것은 하기로 했던 시각이다")
        XCTAssertEqual(ScheduleText.time(schedule { $0.repeat = .unknown; $0.nextAt = nil }, now: now, twelve: false, device: seoul), "")
    }

    /// 서버는 멈출 때의 다음 시각을 그대로 둔다. 오래 멈춰 둔 줄에 지난 날짜가 나오면 지난번 일이나 고장처럼 읽힌다.
    func testPausedRepeatCountsFromNow() {
        func time(_ change: (inout Schedule) -> Void) -> String {
            ScheduleText.time(schedule { $0.state = .paused; $0.nextAt = "2026-12-10T10:00:00.000Z"; $0.time = "19:00"; change(&$0) }, now: now, twelve: false, device: seoul)
        }
        XCTAssertEqual(time { _ in }, "오늘 19:00")
        XCTAssertEqual(time { $0.time = "09:00" }, "내일 09:00")
        XCTAssertEqual(time { $0.repeat = .weekly; $0.weekdays = [1] }, "월요일 19:00")
        XCTAssertEqual(time { $0.repeat = .monthly; $0.monthDay = 10 }, "1월 10일 19:00")
        XCTAssertEqual(time { $0.repeat = .once; $0.date = "2026-12-10" }, "12월 10일 19:00", "한 번 예약은 정한 시각 그대로다")
        XCTAssertEqual(time { $0.state = .active; $0.nextAt = "2026-12-25T10:00:00.000Z" }, "내일 19:00", "켜진 것은 서버가 준 시각이다")
    }

    func testRepeats() {
        XCTAssertEqual(ScheduleText.repeats(schedule()), "매일")
        XCTAssertEqual(ScheduleText.repeats(schedule { $0.repeat = .weekdays }), "평일")
        XCTAssertEqual(ScheduleText.repeats(schedule { $0.repeat = .weekly; $0.weekdays = [3, 1] }), "매주 월·수")
        XCTAssertEqual(ScheduleText.repeats(schedule { $0.repeat = .monthly; $0.monthDay = 1 }), "매달 1일")
        XCTAssertNil(ScheduleText.repeats(schedule { $0.repeat = .once }))
        XCTAssertNil(ScheduleText.repeats(schedule { $0.repeat = .unknown }), "모르는 규칙이면 다음 시각만 보인다")
    }

    // MARK: 문제 줄

    func testOneProblemAndTheMostUrgentFirst() {
        let late = ScheduleRun(outcome: .missed)
        XCTAssertNil(ScheduleText.problem(schedule { $0.lastRun = ScheduleRun(outcome: .sent) }))
        XCTAssertEqual(ScheduleText.problem(schedule { $0.state = .missed; $0.waiting = .runnerOff; $0.lastRun = late }), "제때 하지 못했어요. 눌러서 시각을 다시 정할 수 있어요")
        XCTAssertEqual(ScheduleText.problem(schedule { $0.waiting = .runnerOff; $0.lastRun = late }), "프로젝트 실행이 꺼져 있어 쉬고 있어요")
        XCTAssertEqual(ScheduleText.problem(schedule { $0.waiting = .secretaryOff }), "비서 모드가 꺼져 있어 쉬고 있어요")
        XCTAssertEqual(ScheduleText.problem(schedule { $0.waiting = .archived }), "보관한 프로젝트라 쉬고 있어요")
        XCTAssertEqual(ScheduleText.problem(schedule { $0.lastRun = late }), "지난번은 제때 하지 못해 건너뛰었어요")
        XCTAssertEqual(ScheduleText.problem(schedule { $0.lastRun = ScheduleRun(outcome: .skipped) }), "앞의 일이 안 끝나 지난번은 건너뛰었어요")
        XCTAssertNil(ScheduleText.problem(schedule { $0.waiting = .unknown; $0.lastRun = ScheduleRun(outcome: .unknown) }), "모르는 값이면 짐작하지 않는다")
        XCTAssertNil(ScheduleText.problem(schedule { $0.state = .paused; $0.waiting = .runnerOff; $0.lastRun = late }), "스스로 멈춘 것에는 적지 않는다")
    }

    func testStatusLineAndTheMarkInTheChat() {
        XCTAssertNil(ScheduleText.summary(nil)); XCTAssertNil(ScheduleText.summary(ProjectSchedules(revision: 3)))
        XCTAssertEqual(ScheduleText.summary(ProjectSchedules(active: 2, missed: 1, nextAt: "2026-12-25T00:00:00Z")), "놓친 예약 1건")
        XCTAssertNotNil(ScheduleText.summary(ProjectSchedules(active: 1, nextAt: "2026-12-25T00:00:00Z"), now: now))
        let due = "2026-12-23T09:30:00.000Z", scheduled = MessageScheduled(scheduleId: "a", title: "정리", dueAt: due)
        let clock = ScheduleText.clock(parseISODate(due)!, twelve: false)
        XCTAssertEqual(ScheduleText.mark(scheduled, sentAt: "2026-12-23T09:30:12.000Z", twelve: false), "예약 · \(clock)")
        let later = ScheduleText.mark(scheduled, sentAt: "2026-12-26T09:30:00.000Z", twelve: false)
        XCTAssertTrue(later.hasPrefix("예약 · 12월 ") && later.hasSuffix(clock), later)
        XCTAssertEqual(ScheduleText.mark(MessageScheduled(scheduleId: "a"), sentAt: nil), "예약")
        XCTAssertEqual(ScheduleText.rewrite("**지난주** 일\n알려 줘"), "'지난주 일 알려 줘' 예약을 이렇게 바꿔 줘: ")
        XCTAssertEqual(ScheduleText.rewrite(String(repeating: "가", count: 60)), "'\(String(repeating: "가", count: 40))…' 예약을 이렇게 바꿔 줘: ")
        XCTAssertEqual(ScheduleText.examples(hq: false).count, 3); XCTAssertEqual(ScheduleText.examples(hq: true).count, 1)
    }

    // MARK: 다음 시각

    func testNextTimeFollowsTheServerRules() {
        func next(_ when: ScheduleWhen, _ zone: TimeZone? = nil, after: String? = nil) -> Date? { when.next(after: after.map(date) ?? now, zone: zone ?? seoul) }
        XCTAssertEqual(next(ScheduleWhen(repeat: .once, date: "2026-12-28", time: "09:00")), date("2026-12-28T00:00:00Z"))
        XCTAssertNil(next(ScheduleWhen(repeat: .once, date: "2026-12-24", time: "14:10")), "지금은 지난 시각이다")
        XCTAssertEqual(next(ScheduleWhen(repeat: .daily, time: "14:10")), date("2026-12-25T05:10:00Z"))
        XCTAssertEqual(next(ScheduleWhen(repeat: .daily, time: "14:11")), date("2026-12-24T05:11:00Z"))
        XCTAssertEqual(next(ScheduleWhen(repeat: .weekdays, time: "09:00"), after: "2026-12-25T05:00:00Z"), date("2026-12-28T00:00:00Z"), "금요일 뒤는 월요일")
        XCTAssertEqual(next(ScheduleWhen(repeat: .weekly, weekdays: [1, 3], time: "10:00")), date("2026-12-28T01:00:00Z"))
        XCTAssertEqual(next(ScheduleWhen(repeat: .weekly, weekdays: [7], time: "10:00")), date("2026-12-27T01:00:00Z"))
        XCTAssertEqual(next(ScheduleWhen(repeat: .monthly, monthDay: 31, time: "09:00"), after: "2027-02-01T00:00:00Z"), date("2027-02-28T00:00:00Z"), "없는 날은 마지막 날")
        XCTAssertNil(next(ScheduleWhen(repeat: .weekly, weekdays: [], time: "10:00")))
        // 서머타임: 없어진 02:30 은 03:30 으로, 두 번 있는 01:30 은 앞의 것.
        XCTAssertEqual(next(ScheduleWhen(repeat: .once, date: "2027-03-14", time: "02:30"), newYork), date("2027-03-14T07:30:00Z"))
        XCTAssertEqual(next(ScheduleWhen(repeat: .once, date: "2027-11-07", time: "01:30"), newYork), date("2027-11-07T05:30:00Z"))
    }

    func testDraftSendsOnlyWhatTheRuleNeeds() {
        let daily = ScheduleDraft(schedule(), now: now)
        XCTAssertEqual(daily.when, ScheduleWhen(schedule()), "고치지 않으면 저장할 것이 없다")
        var draft = ScheduleDraft(schedule { $0.repeat = .weekly; $0.weekdays = [3, 1]; $0.time = "10:00" }, now: now)
        XCTAssertEqual(draft.when, ScheduleWhen(repeat: .weekly, weekdays: [1, 3], time: "10:00"))
        draft.toggle(weekday: 3); draft.toggle(weekday: 1)
        XCTAssertEqual(draft.weekdays, [1], "하나는 늘 골라져 있다")
        draft.rule = .monthly
        XCTAssertEqual(draft.when, ScheduleWhen(repeat: .monthly, monthDay: draft.monthDay, time: "10:00"))
        draft.rule = .once
        XCTAssertEqual(draft.when, ScheduleWhen(repeat: .once, date: "2026-12-25", time: "10:00"))
        // 놓친 한 번 예약은 지난 날짜가 아니라 같은 시각의 다음 날부터 고른다.
        let missed = schedule { $0.repeat = .once; $0.date = "2026-12-24"; $0.time = "08:00"; $0.nextAt = nil; $0.state = .missed }
        XCTAssertEqual(ScheduleDraft(missed, now: now).when, ScheduleWhen(repeat: .once, date: "2026-12-25", time: "08:00"))
        let waiting = schedule { $0.repeat = .once; $0.date = "2026-12-28" }
        XCTAssertEqual(ScheduleDraft(waiting, now: now).when, ScheduleWhen(waiting))
    }

    // MARK: 목록

    private final class Server: @unchecked Sendable {
        private let lock = NSLock()
        private var status = 200, body = ""
        func reply(_ status: Int = 200, _ body: String) { lock.withLock { self.status = status; self.body = body } }
        var answer: IsolatedTestHTTPReply { lock.withLock { IsolatedTestHTTPReply(status: status, data: Data(body.utf8)) } }
    }
    private func json(_ id: String, _ state: String, revision: Int = 1) -> String {
        "{\"id\":\"\(id)\",\"projectId\":\"p\",\"quote\":\"\(id)\",\"repeat\":\"daily\",\"time\":\"09:00\",\"timeZone\":\"Asia/Seoul\",\"nextAt\":\"2026-12-25T00:00:00.000Z\",\"state\":\"\(state)\",\"revision\":\(revision)}"
    }
    private func list(_ rows: String...) -> String { "{\"schedules\":[\(rows.joined(separator: ","))]}" }

    func testListKeepsServerOrderAndSplitsPaused() async throws {
        let server = Server(), network = try IsolatedTestNetwork { _ in server.answer }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient(), panel = SchedulePanel()
        server.reply(200, list(json("missed", "missed"), json("a", "active"), json("odd", "sleeping"), json("gone", "removed"), json("b", "active"), json("c", "paused")))
        await panel.sync(api, projectID: "p", key: "1")
        await panel.sync(api, projectID: "p", key: "1")
        XCTAssertEqual(network.requests.count, 1, "같은 열쇠는 한 번만 읽는다")
        XCTAssertEqual(panel.live.map(\.id), ["missed", "a", "b"], "놓친 것이 먼저고, 모르는 상태와 지운 것은 그리지 않는다")
        XCTAssertEqual(panel.paused.map(\.id), ["c"])
        XCTAssertEqual(panel.live.map { panel.isOn($0) }, [nil, true, true], "놓친 줄에는 켜고 끄기가 없다"); XCTAssertEqual(panel.isOn(panel.paused[0]), false)
        XCTAssertTrue(panel.showsList(for: api, projectID: "p"))
        XCTAssertFalse(panel.showsList(for: api, projectID: "q"), "프로젝트를 바꾼 직후에는 앞 프로젝트의 목록이다"); XCTAssertFalse(panel.showsList(for: api, projectID: nil))
        server.reply(500, #"{"error":"서버 오류","code":"internal_error"}"#)
        await panel.sync(api, projectID: "p", key: "2")
        XCTAssertNotNil(panel.error); XCTAssertEqual(panel.live.count, 3, "다시 읽기에 실패해도 마지막 목록은 그대로다")
        await panel.sync(api, projectID: "q", key: "3")
        XCTAssertTrue(panel.live.isEmpty)
    }

    func testToggleStaysInPlaceUntilAFreshRead() async throws {
        let server = Server(), network = try IsolatedTestNetwork { _ in server.answer }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient(), panel = SchedulePanel()
        server.reply(200, list(json("a", "active"), json("b", "active")))
        await panel.sync(api, projectID: "p", key: "1")
        server.reply(200, "{\"schedule\":\(json("a", "paused", revision: 2))}")
        let done = await panel.setOn(false, id: "a", api: api)
        XCTAssertEqual(done, .done); XCTAssertEqual(panel.live.map(\.id), ["a", "b"]); XCTAssertEqual(panel.isOn(panel.live[0]), false)
        // 스스로 일으킨 다시 읽기: 서버는 멈춘 것을 뒤에 두지만 줄은 그 자리에 있다.
        server.reply(200, list(json("b", "active"), json("a", "paused", revision: 2)))
        await panel.sync(api, projectID: "p", key: "2")
        XCTAssertEqual(panel.live.map(\.id), ["a", "b"]); XCTAssertTrue(panel.paused.isEmpty)
        await panel.sync(api, projectID: "p", key: "2", fresh: true)
        XCTAssertEqual(panel.live.map(\.id), ["b"]); XCTAssertEqual(panel.paused.map(\.id), ["a"])
    }

    func testFailedToggleGoesBackWithAReason() async throws {
        let server = Server(), network = try IsolatedTestNetwork { _ in server.answer }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient(), panel = SchedulePanel()
        server.reply(200, list(json("a", "active")))
        await panel.sync(api, projectID: "p", key: "1")
        server.reply(500, "{}")
        guard case .failed = await panel.setOn(false, id: "a", api: api) else { return XCTFail("실패해야 한다") }
        XCTAssertEqual(panel.isOn(panel.live[0]), true); XCTAssertNotNil(panel.issues["a"])
        // 다른 곳에서 먼저 바뀌었다: 답에 실린 지금 예약으로 바꾸고 그렇게 말한다.
        server.reply(409, "{\"error\":\"바뀜\",\"code\":\"schedule_changed\",\"schedule\":\(json("a", "active", revision: 5))}")
        guard case .changed(let now) = await panel.setOn(false, id: "a", api: api) else { return XCTFail("바뀐 예약을 받아야 한다") }
        XCTAssertEqual(now.revision, 5); XCTAssertEqual(panel.row("a")?.revision, 5); XCTAssertEqual(panel.issues["a"], "방금 다른 곳에서 바뀌었어요")
        server.reply(409, #"{"error":"지난 시각","code":"schedule_past"}"#)
        let past = await panel.save(ScheduleWhen(repeat: .once, date: "2026-12-01", time: "09:00"), for: now, resumes: true, api: api)
        XCTAssertEqual(past, .past)
        let sent = network.requests.last
        XCTAssertEqual(sent?.httpMethod, "PATCH"); XCTAssertEqual(sent?.url?.path, "/api/schedules/a")
    }

    /// 고치거나 끄는 사이에 예약이 시작했거나 지워졌으면 저장된 것처럼 넘어가지 않고 그렇게 말한다.
    func testEndedScheduleIsNotReportedAsSaved() async throws {
        XCTAssertNil(ScheduleText.ended(schedule())); XCTAssertNil(ScheduleText.ended(schedule { $0.state = .missed })); XCTAssertNil(ScheduleText.ended(schedule { $0.state = .unknown }))
        for (state, text) in [("done", "이미 시작한 예약이에요"), ("removed", "이미 지운 예약이에요")] {
            let server = Server(), network = try IsolatedTestNetwork { _ in server.answer }
            let api = network.makeAPIClient(), panel = SchedulePanel()
            server.reply(200, list(json("a", "active"), json("b", "active")))
            await panel.sync(api, projectID: "p", key: "1")
            server.reply(409, "{\"error\":\"바뀜\",\"code\":\"schedule_changed\",\"schedule\":\(json("a", state, revision: 2))}")
            let row = try XCTUnwrap(panel.row("a"))
            guard case .changed(let now) = await panel.save(ScheduleWhen(repeat: .daily, time: "10:00"), for: row, resumes: false, api: api) else { return XCTFail("바뀐 예약을 받아야 한다") }
            XCTAssertEqual(ScheduleText.ended(now), text); XCTAssertEqual(panel.live.map(\.id), ["b"])
            // 끄려던 것이면 줄이 사라진 까닭이 목록 위에 남고, 새로 읽으면 지워진다.
            server.reply(409, "{\"error\":\"바뀜\",\"code\":\"schedule_changed\",\"schedule\":\(json("b", state, revision: 2))}")
            _ = await panel.setOn(false, id: "b", api: api)
            XCTAssertEqual(panel.note, text); XCTAssertTrue(panel.live.isEmpty); XCTAssertNil(panel.issues["b"])
            server.reply(200, list())
            await panel.sync(api, projectID: "p", key: "2", fresh: true)
            XCTAssertNil(panel.note)
            // 지우려던 것이 이미 시작했으면 서버는 그 예약을 그대로 준다.
            server.reply(200, "{\"schedule\":\(json("a", state, revision: 3))}")
            _ = await panel.remove("a", api: api).value
            XCTAssertEqual(panel.note, state == "done" ? text : nil)
            await network.close()
        }
    }

    func testRemoveHidesAtOnceAndComesBackOnlyOnFailure() async throws {
        let server = Server(), network = try IsolatedTestNetwork { _ in server.answer }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient(), panel = SchedulePanel()
        server.reply(200, list(json("a", "active"), json("b", "active")))
        await panel.sync(api, projectID: "p", key: "1")
        server.reply(500, "{}")
        let failing = panel.remove("a", api: api)
        XCTAssertEqual(panel.live.map(\.id), ["b"], "바로 사라진다")
        let failed = await failing.value
        XCTAssertFalse(failed); XCTAssertEqual(panel.live.map(\.id), ["a", "b"]); XCTAssertNotNil(panel.issues["a"])
        server.reply(200, "{\"schedule\":\(json("a", "removed", revision: 2))}")
        let removed = await panel.remove("a", api: api).value
        XCTAssertTrue(removed)
        // 지우기 전에 떠난 읽기가 늦게 와도 되살아나지 않는다.
        server.reply(200, list(json("a", "active"), json("b", "active")))
        await panel.sync(api, projectID: "p", key: "2")
        XCTAssertEqual(panel.live.map(\.id), ["b"])
    }

    // MARK: 옮겨 가기

    func testExampleGoesToTheComposerWithoutSending() throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false), router = Router(destination: .files, usesPhoneNavigation: true)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"; router.chatTarget = "w"
        let key = DraftStore.key(project: "p", target: nil)
        store.writeInChat("매일 정리해 줘", router: router)
        XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.chatTarget)
        XCTAssertEqual(store.drafts.text(for: key), "매일 정리해 줘"); XCTAssertNil(router.navigationNotice)
        store.writeInChat("다른 예문", router: router)
        XCTAssertEqual(store.drafts.text(for: key), "매일 정리해 줘", "쓰던 글은 덮지 않는다"); XCTAssertEqual(router.navigationNotice, "쓰던 글이 있어 그대로 두었어요")
        store.drafts.setText("", for: key)
    }

    func testSchedulesOpenOnlyWhereTheScreenIs() {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.openSchedules(focus: "a")
        XCTAssertNil(router.aingStage, "비서 틀이 아닌 iPhone 에는 이 화면이 없다")
        router.aingStageAttached = true
        router.openSchedules(focus: "a")
        XCTAssertEqual(router.aingStage?.tab, .schedules); XCTAssertEqual(router.aingStage?.scheduleID, "a")
        // 0.4.1: Mac 의 세 칸에서는 '지금' 칸 안에서 연다.
        let store = DeskFixture.store(); defer { store.prepareForReplacement() }
        let desk = DeskFixture.router(store)
        desk.closePanel(); desk.openSchedules(focus: "a")
        XCTAssertNil(desk.aingStage); XCTAssertEqual(desk.nowRoute, .schedules(focus: "a")); XCTAssertTrue(desk.shows(.home))
    }

    func testNothingIsReadWithoutTheServer() throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p"))
        XCTAssertNil(store.scheduleReloadKey, "옛 서버이거나 연결이 없으면 읽지 않는다")
    }
}
