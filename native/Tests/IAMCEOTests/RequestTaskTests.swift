import Foundation
import XCTest
@testable import IAMCEO

/// 0.5.1 시킨 일마다 한 줄(새 결과 → 막힘 → 보류 → 진행 중 → 끝난 일), 아잉이 아래 줄의 이름과 '+n', 잠금 화면의 남은 일.
/// 일이 하나인 요청과 `tasks` 를 싣지 않는 서버에서는 줄이 전과 똑같다.
@MainActor
final class RequestTaskTests: XCTestCase {
    private typealias Lines = OwnerRequestSummary.Lines
    private let now = parseISODate("2026-12-31T02:00:00.000Z")!
    /// 몇 분 전.
    private func at(_ minutes: Double) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-minutes * 60)) }
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func task(_ n: Int, _ state: RequestItemState = .open, by: [String] = [], step: OwnerRequestStage? = nil, _ change: (inout RequestTask) -> Void = { _ in }) -> RequestTask {
        var value = RequestTask(id: "ri\(n)", n: n, text: "일 \(n)", state: state, doing: by.map { RequestTask.Doer(id: $0, name: "옛 이름") }, askedAt: at(60), step: step)
        if !value.isLeft { value.endedAt = at(Double(n)) }
        change(&value)
        return value
    }
    private func blocked(_ n: Int, _ minutes: Double = 5, why: String = "계정이 없어요") -> RequestTask {
        task(n, step: .inProgress) { $0.blocked = RequestBlock(why: why, at: self.at(minutes), messageId: "msg\(n)", by: "나 담당"); $0.members = [.init(id: "b", name: "나 담당")] }
    }
    private func held(_ n: Int, _ minutes: Double = 8, _ hold: RequestHold = RequestHold(by: .owner, text: "명절 지나고")) -> RequestTask {
        task(n, step: .accepted) { $0.hold = hold; $0.hold?.since = self.at(minutes) }
    }
    private func request(_ tasks: [RequestTask]?, id: String = "rq", stage: OwnerRequestStage = .inProgress, rest: Int = 0, links: [String] = [], ago: Double = 60, closeNote: String? = nil) -> OwnerRequest {
        var value = OwnerRequest(id: id, projectId: "p", summary: "이것 및 저것", stage: stage, links: links.map { OwnerRequestLink(deliveryId: "d-\($0)", memberId: $0, memberName: "\($0) 담당", delivered: true) })
        value.tasks = tasks; value.tasksRest = rest; value.createdAt = at(ago); value.stageAt = at(ago / 2); value.closeNote = closeNote
        if stage.isClosed { value.closedAt = at(1) }
        return value
    }
    private func lines(_ requests: [OwnerRequest], crew: [String: String] = [:], seen: Set<String>? = nil) -> [RequestBoardLine] {
        RequestBoardLine.lines(OwnerRequestList(open: requests.filter { !$0.stage.isClosed }, closed: requests.filter(\.stage.isClosed)), crew: crew, seen: seen)
    }
    private func ids(_ lines: [RequestBoardLine], _ section: RequestBoardLine.Section) -> [String] { lines.filter { $0.section == section }.map(\.id) }
    private func worker(_ id: String, _ status: String = "working", now: String = "", at: String? = nil) -> Member {
        var value = Member(id: id); value.name = "\(id) 담당"; value.kind = "worker"; value.status = status; value.now = now; value.nowAt = at
        return value
    }
    /// 끝 1, 막힘 1, 보류 1, 하는 중 1.
    private var mixed: OwnerRequest {
        request([task(1, .done) { $0.note = "마흔 자까지 들어가요"; $0.members = [.init(id: "a", name: "가 담당")] }, blocked(2), held(3), task(4, by: ["a"], step: .inProgress) { $0.members = [.init(id: "a", name: "가 담당")] }], links: ["a", "b"])
    }

    // MARK: 읽기

    /// shared/types.ts 의 모양 그대로.
    func testTheContractIsRead() throws {
        let value = try decode(OwnerRequest.self, #"""
        {"id":"rq_a1","stage":"in_progress","summary":"주문서 손보기","createdAt":"2026-12-31T01:00:00.000Z","tasksRest":2,
         "looseBlocks":[{"why":"로그인해야 해요","at":"2026-12-31T01:30:00.000Z","messageId":"msg_9","by":"질문 정리","taskIds":["ri_3","ri_4"]}],
         "tasks":[
          {"id":"ri_2","n":2,"text":"알림 문자","state":"open","step":"in_progress","askedAt":"2026-12-31T01:00:00.000Z","members":[{"id":"m2","name":"문의 분류"}],"blocked":{"why":"계정이 없어요","at":"2026-12-31T01:25:00.000Z","messageId":"msg_8","by":"문의 분류"}},
          {"id":"ri_1","n":1,"text":"카드 문구","state":"done","endedAt":"2026-12-31T01:20:00.000Z","members":[{"id":"m1","name":"답장 문구"}],"note":"마흔 자까지 들어가요","reportMessageId":"msg_7"},
          {"id":"ri_3","n":3,"text":"배달 안내","state":"open","step":"accepted","hold":{"by":"owner","text":"명절 지나고","since":"2026-12-31T01:22:00.000Z"}},
          {"id":"ri_4","n":4,"text":"리본 색","state":"open","step":"later","hold":{"by":"someday","since":"2026-12-31T01:22:00.000Z"}},
          {"id":"ri_5","n":5,"text":"포장","state":"later","step":"done","cancelled":true}]}
        """#)
        let tasks = try XCTUnwrap(value.tasks)
        XCTAssertEqual(tasks.map(\.id), ["ri_1", "ri_2", "ri_3", "ri_4", "ri_5"], "시킨 차례"); XCTAssertEqual(value.tasksRest, 2)
        XCTAssertEqual(tasks[0].note, "마흔 자까지 들어가요"); XCTAssertEqual(tasks[0].reportMessageId, "msg_7"); XCTAssertEqual(tasks[0].endedAt, "2026-12-31T01:20:00.000Z")
        XCTAssertEqual(tasks[1].blocked, RequestBlock(why: "계정이 없어요", at: "2026-12-31T01:25:00.000Z", messageId: "msg_8", by: "문의 분류")); XCTAssertEqual(tasks[1].step, .inProgress)
        XCTAssertEqual(tasks[2].hold?.by, .owner); XCTAssertEqual(tasks[3].hold?.by, .wait, "모르는 까닭은 기다림이다")
        XCTAssertEqual(tasks[3].step, .unknown); XCTAssertEqual(tasks[4].step, .unknown); XCTAssertEqual(tasks[4].state, .unknown); XCTAssertTrue(tasks[4].cancelled)
        XCTAssertEqual(value.looseBlocks.first?.taskIds, ["ri_3", "ri_4"])
        let single = try decode(OwnerRequest.self, #"{"id":"rq_b2","stage":"in_progress","summary":"포장 안내","askedAt":"2026-12-31T01:10:00.000Z","hold":{"by":"after","after":"포장 화면","since":"2026-12-31T01:22:00.000Z"},"looseBlocks":[{"why":"x","at":"y"}]}"#)
        XCTAssertEqual(single.hold?.after, "포장 화면"); XCTAssertEqual(single.askedAt, "2026-12-31T01:10:00.000Z"); XCTAssertEqual(single.looseBlocks, [])
        let summary = try decode(OwnerRequestSummary.self, #"{"open":1,"blocked":0,"lines":{"blocked":1,"going":2,"held":3}}"#)
        XCTAssertEqual(summary.lines, Lines(blocked: 1, going: 2, held: 3)); XCTAssertEqual(summary.blockedLines, 1)
        XCTAssertNil(try decode(OwnerRequestSummary.self, #"{"open":1,"blocked":1,"lines":{"blocked":1}}"#).lines, "셋이 다 있어야 셈이다")
        XCTAssertTrue(ServerFeatures(try decode(CapabilityFlags.self, #"{"requestHolds":true}"#)).requestHolds); XCTAssertFalse(ServerFeatures(nil).requestHolds)
    }

    /// 칸이 없거나, 하나뿐이거나, 하나라도 읽지 못하면 요청이 한 줄이다. 글·시간·'+n'은 전과 같다.
    func testOldServersAndSingleTasksKeepTheOldRow() throws {
        for json in [#"{"id":"rq","stage":"in_progress","summary":"하나"}"#, #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":[{"id":"a","n":1,"text":"하나","state":"open"}]}"#,
                     #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":[{"id":"a","n":1,"text":"하나","state":"open"},{"n":2}]}"#, #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":3,"tasksRest":"x"}"#] {
            let value = try decode(OwnerRequest.self, json)
            XCTAssertEqual(value, OwnerRequest(id: "rq", summary: "하나", stage: .inProgress), json)
            XCTAssertEqual(lines([value]).map(\.id), ["rq"])
        }
        for stage in [OwnerRequestStage.received, .accepted, .assigned, .inProgress, .reported, .blocked, .done, .dropped] {
            let value = request(nil, stage: stage, links: ["a"], closeNote: "한 줄"), line = try XCTUnwrap(lines([value]).first)
            XCTAssertEqual(line.section, stage == .blocked ? .blocked : stage.isClosed ? .finished : .going)
            XCTAssertEqual(StatusMarkKind.of(line), .of(value)); XCTAssertEqual(RequestTaskText.name(line), value.summary)
            XCTAssertEqual(RequestTaskText.note(line, doing: "쓰는 중"), RequestBoardText.line(value, doing: "쓰는 중")); XCTAssertEqual(RequestTaskText.age(line, now: now), RequestBoardText.age(value, now: now))
            XCTAssertEqual(RequestTaskText.spoken(line, now: now), RequestBoardText.accessibility(value, now: now)); XCTAssertEqual(line.jumpTargets, value.jumpTargets); XCTAssertEqual(line.links, value.links)
            XCTAssertEqual(RequestBoardText.tag(line), RequestBoardText.stage(stage)); XCTAssertEqual(RequestTaskText.reason(line), stage == .blocked ? "한 줄" : nil)
        }
        var full = request([task(1), task(2)], rest: 1); full.looseBlocks = [RequestBlock(why: "x")]
        let plain = full.withoutItems
        XCTAssertNil(plain.tasks); XCTAssertEqual(plain.tasksRest, 0); XCTAssertEqual(plain.looseBlocks, [])
    }

    /// 대화 안 카드가 읽는 셈과 덧줄은 `tasks` 가 와도 그대로다.
    func testTheChatCardDoesNotReadTasks() {
        let several = request([task(1, .done), task(2)]), plain = request(nil)
        XCTAssertNil(several.shownItemCounts); XCTAssertNil(several.itemsLine); XCTAssertFalse(several.hasItemList)
        XCTAssertEqual(RequestCardText.statusLine(several, now: now), RequestCardText.statusLine(plain, now: now))
        XCTAssertEqual(RequestBoardText.accessibility(several, now: now), RequestBoardText.accessibility(plain, now: now))
    }

    // MARK: 절과 차례

    func testMixedTasksStandInTheirOwnSections() {
        let all = lines([mixed], crew: ["a": "가 담당"], seen: [])
        XCTAssertEqual(all.map(\.section), [.fresh, .blocked, .held, .going]); XCTAssertEqual(all.map(\.id), ["ri1", "ri2", "ri3", "ri4"])
        XCTAssertEqual(all.map(\.status), [.done, .blocked, .held, .doing])
        XCTAssertEqual(all.map { StatusMarkKind.of($0) }, [.fresh, .blocked, .held, .progress(0.75)])
        XCTAssertEqual(all.map { RequestTaskText.note($0) }, ["가 담당 · 마흔 자까지 들어가요", "나 담당", "명절 지나고 · 나중에 하기로 했어요", "가 담당"])
        XCTAssertEqual(all.map { RequestTaskText.age($0, now: now) }, ["1분 전", "5분째", "8분째", "1시간째"], "시간은 저마다 다른 때부터 센다")
        XCTAssertEqual(all.map { RequestTaskText.reason($0) }, [nil, "계정이 없어요", nil, nil])
        XCTAssertEqual(RequestTasksAhead(all, crew: ["a": "가 담당"])?.left, 2, "막힘과 진행 중. 보류와 끝난 일은 남은 일이 아니다")
        XCTAssertTrue(all[1].onlyBlock)
        XCTAssertEqual(RequestBoardLine.Section.allCases, [.fresh, .blocked, .held, .going, .finished])
    }

    func testEachSectionHasItsOwnOrder() {
        let one = request([task(1, .done), blocked(2, 3), held(3, 9), task(4), task(5)], id: "one", ago: 90)
        var two = request([task(6, .done), blocked(7, 30), held(8, 2), task(9), held(10, 2)], id: "two", ago: 20)
        two.tasks?[0].endedAt = at(0.5)
        let all = lines([one, two, request(nil, id: "solo", stage: .blocked, ago: 20)], seen: [])
        XCTAssertEqual(ids(all, .fresh), ["ri6", "ri1"], "끝난 때가 새것부터"); XCTAssertEqual(ids(all, .blocked), ["ri7", "solo", "ri2"], "막힌 지 오래된 것부터")
        XCTAssertEqual(ids(all, .held), ["ri8", "ri10", "ri3"], "미룬 때가 새것부터, 같으면 시킨 차례"); XCTAssertEqual(ids(all, .going), ["ri9", "ri4", "ri5"], "새 요청부터, 그 안에서는 시킨 차례")
    }

    /// 여덟을 한꺼번에 시켜도 접지 않는다.
    func testEveryTaskHasItsOwnRow() {
        let all = lines([request((1...8).map { task($0, step: .accepted) })])
        XCTAssertEqual(all.map(\.id), (1...8).map { "ri\($0)" }); XCTAssertEqual(Set(all.map(\.section)), [.going])
    }

    func testDoingNeedsBothTheServerAndTheRoster() {
        let value = request([task(1, by: ["a", "b"], step: .inProgress), task(2, by: ["gone"], step: .inProgress)])
        let all = lines([value], crew: ["a": "가 담당", "b": "나 담당"])
        XCTAssertEqual(all.map(\.status), [.doing, .step(.inProgress)]); XCTAssertEqual(RequestTaskText.note(all[0]), "가 담당 외 1"); XCTAssertEqual(RequestTaskText.note(all[1]), "진행 중", "누구의 일인지 모른다")
        XCTAssertEqual(lines([value]).map(\.status), [.step(.inProgress), .step(.inProgress)], "그 직원이 지금 일하지 않는다")
        XCTAssertNil(all[0].solo, "둘이 함께 하면 누구의 글을 보일지 모른다")
        XCTAssertEqual(lines([request([task(1, by: ["a"]), task(2)])], crew: ["a": "가 담당"])[0].solo, "a")
        XCTAssertNil(lines([request([task(1, by: ["a"]), task(2, by: ["a"])])], crew: ["a": "가 담당"])[0].solo, "여럿을 들고 있으면 어느 일의 글인지 모른다")
        XCTAssertNil(lines([request([task(1, by: ["a"]), task(2)]), request(nil, id: "other", links: ["a"])], crew: ["a": "가 담당"]).first { $0.id == "ri1" }?.solo, "하나짜리 요청도 센다")
        XCTAssertEqual(RequestTaskText.note(all[0], doing: "사진을 고르는 중"), "가 담당 외 1 · 사진을 고르는 중")
    }

    /// 단계가 같으면 하나만 시킨 요청과 그림도 글도 같다.
    func testStepsLookLikeTheSingleRow() throws {
        for step in [OwnerRequestStage.received, .accepted, .assigned, .inProgress, .reported] {
            let one = task(1, step: step) { if ![.received, .accepted].contains(step) { $0.members = [.init(id: "a", name: "a 담당")] } }
            let line = try XCTUnwrap(lines([request([one, task(2)])]).first), single = request(nil, stage: step, links: [.received, .accepted].contains(step) ? [] : ["a"])
            XCTAssertEqual(StatusMarkKind.of(line), .of(single)); XCTAssertEqual(RequestTaskText.note(line), RequestBoardText.line(single)); XCTAssertEqual(RequestBoardText.tag(line), RequestBoardText.stage(step))
        }
        let unknown = lines([request([task(1), task(2)])])[0]
        XCTAssertEqual(RequestTaskText.note(unknown), "진행 중"); XCTAssertEqual(unknown.section, .going)
        var closedLead = task(1, step: .assigned); closedLead.members = [.init(id: "x", name: "")]
        XCTAssertEqual(RequestTaskText.note(lines([request([closedLead, task(2)])])[0]), "배정 · \(RequestBoardText.closedLead)")
    }

    func testLeftoverWordsAreNotReadAsAllDone() {
        let done = [task(1, .done), task(2, .done)]
        let rest = lines([request(done, rest: 1)])
        XCTAssertEqual(ids(rest, .going), ["rq:rest"]); XCTAssertEqual(RequestTaskText.note(rest[0]), "더 확인할 말이 남았어요"); XCTAssertEqual(RequestTasksAhead(rest, crew: [:])?.left, 1)
        XCTAssertEqual(ids(lines([request(done + [task(3)], rest: 1)]), .going), ["ri3"]); XCTAssertEqual(ids(lines([request(done, stage: .done, rest: 1)]), .going), [])
        XCTAssertEqual(RequestTasksAhead(lines([request(done)]), crew: [:])?.left, 0)
        // 남은 일을 모두 미뤘어도 나누지 않은 말은 진행 중에 있다. 머리 글·잠금 화면이 하나로 센다.
        let put = lines([request([task(1, .done), held(2)], rest: 1)])
        XCTAssertEqual(ids(put, .going), ["rq:rest"]); XCTAssertEqual(ids(put, .held), ["ri2"]); XCTAssertEqual(RequestTasksAhead(put, crew: [:], holds: true)?.left, 1)
        XCTAssertEqual(ids(lines([request([held(1), blocked(2)], rest: 1)]), .going), [], "막힌 일은 남은 일이다")
    }

    // MARK: 막힘

    func testANotDoneTaskWaitsInBlockedUntilTheRequestEnds() {
        let failed = task(1, .notDone) { $0.why = "사진이 없어요"; $0.members = [.init(id: "a", name: "가 담당")]; $0.blocked = RequestBlock(why: "새 사진이 없어요", at: self.at(12)) }
        let open = lines([request([failed, task(2)])], seen: [])
        XCTAssertEqual(open[0].section, .blocked); XCTAssertEqual(RequestTaskText.note(open[0]), "못 함 · 가 담당"); XCTAssertEqual(RequestTaskText.reason(open[0]), "새 사진이 없어요"); XCTAssertEqual(RequestTaskText.age(open[0], now: now), "12분째")
        XCTAssertFalse(RequestSeen.ended(open).contains("ri1"), "막힘에 있는 동안은 본 것으로 적지 않는다")
        var after = failed; after.blocked = nil
        let closed = lines([request([after, task(2, .done)], stage: .done)], seen: ["ri2"])
        XCTAssertEqual(ids(closed, .fresh), ["ri1"], "요청이 끝날 때 한 번 나온다"); XCTAssertEqual(StatusMarkKind.of(closed[0]), .blocked); XCTAssertEqual(RequestTaskText.reason(closed[0]), "사진이 없어요")
    }

    func testABlockNobodyNamedStandsBesideItsTasks() {
        func loose(_ taskIds: [String], tasks: [RequestTask]? = nil) -> [RequestBoardLine] {
            var value = request(tasks ?? [task(1, step: .inProgress), task(2, step: .inProgress), task(3, step: .inProgress)], stage: .blocked)
            value.looseBlocks = [RequestBlock(why: "로그인해야 해요", at: at(4), messageId: "m9", by: "질문 정리", taskIds: taskIds)]
            return lines([value])
        }
        let two = loose(["ri1", "ri2"])
        XCTAssertEqual(two.map(\.id), ["rq:block:m9", "ri1", "ri2", "ri3"]); XCTAssertEqual(RequestTaskText.name(two[0]), "일 1, 일 2"); XCTAssertEqual(RequestTaskText.note(two[0]), "이 중 하나가 막혔어요 · 질문 정리")
        XCTAssertEqual(RequestTaskText.reason(two[0]), "로그인해야 해요"); XCTAssertEqual(RequestTaskText.age(two[0], now: now), "4분째"); XCTAssertEqual(StatusMarkKind.of(two[0]), .blocked)
        XCTAssertEqual(RequestTasksAhead(two, crew: [:])?.left, 3, "그 일들이 이미 진행 중에 있다"); XCTAssertTrue(two[0].onlyBlock)
        XCTAssertEqual(RequestTaskText.name(loose(["ri1", "ri2", "ri3"])[0]), "일 1, 일 2 외 1")
        XCTAssertEqual(RequestTaskText.name(loose(["ri2"])[0]), "일 2"); XCTAssertEqual(RequestTaskText.note(loose(["ri2"])[0]), "이 일이 막혔을 수 있어요 · 질문 정리")
        XCTAssertEqual(RequestTaskText.name(loose([])[0]), "이것 및 저것"); XCTAssertEqual(RequestTaskText.note(loose([])[0]), "어느 일이 막혔는지 아직 몰라요 · 질문 정리")
        XCTAssertEqual(RequestTasksAhead(loose([], tasks: [task(1, .done), task(2, .done)]), crew: [:])?.left, 1, "셀 일이 없으면 막힘 줄이 하나다")
        XCTAssertEqual(loose(["ri1"], tasks: [task(1), blocked(2)]).filter { $0.section == .blocked }.map(\.onlyBlock), [false, false], "막힘이 둘이면 푸는 단추를 줄에 두지 않는다")
    }

    // MARK: 보류

    func testHoldsSayWhy() {
        let day = "2027-01-02", time = "2027-01-02T00:00:00.000Z"
        func words(_ hold: RequestHold, doers: [String] = []) -> String { RequestTaskText.hold(hold, doers: doers) }
        XCTAssertEqual(words(RequestHold(by: .owner, text: "명절 지나고")), "명절 지나고 · 나중에 하기로 했어요"); XCTAssertEqual(words(RequestHold(by: .owner)), "나중에 하기로 했어요")
        XCTAssertEqual(words(RequestHold(by: .after, after: "포장 화면")), "포장 화면의 일이 끝나면 시작해요"); XCTAssertEqual(words(RequestHold(by: .after)), "기다리는 중", "누구인지 모른다")
        XCTAssertEqual(words(RequestHold(by: .until, text: "공지를 보고", until: day)), "공지를 보고 · \(appFormatted(parseLocalDay(2027, 1, 2), ko: "M월 d일", en: "MMMd"))까지 기다려요")
        XCTAssertTrue(words(RequestHold(by: .until, until: time)).hasSuffix("에 시작해요")); XCTAssertEqual(words(RequestHold(by: .until, until: "곧")), "기다리는 중")
        XCTAssertEqual(words(RequestHold(by: .wait, text: "답장을 받아야 해요")), "답장을 받아야 해요 · 기다리는 중"); XCTAssertEqual(words(RequestHold(by: .wait, text: " \n")), "기다리는 중")
        XCTAssertEqual(words(RequestHold(by: .owner, text: "명절 지나고"), doers: ["답장 문구"]), "명절 지나고 · 아직 하던 일이 안 멈췄어요 · 답장 문구", "이유는 지우지 않는다")
        let running = lines([request([held(1), task(2)].map { var one = $0; if one.hold != nil { one.doing = [.init(id: "a", name: "")] }; return one })], crew: ["a": "가 담당"])[0]
        XCTAssertEqual(running.section, .held); XCTAssertEqual(RequestTaskText.note(running), "명절 지나고 · 아직 하던 일이 안 멈췄어요 · 가 담당"); XCTAssertNil(running.solo)
        // 막힌 채 미뤘으면 까닭도 보인다.
        let stuck = lines([request([held(1, 8, RequestHold(by: .owner, blocked: RequestBlock(why: "카드가 없어요"))), task(2)])])[0]
        XCTAssertEqual(stuck.section, .held); XCTAssertEqual(RequestTaskText.reason(stuck), "카드가 없어요")
    }
    private func parseLocalDay(_ year: Int, _ month: Int, _ day: Int) -> Date { Calendar(identifier: .gregorian).date(from: DateComponents(year: year, month: month, day: day)) ?? now }

    func testASingleRequestCanBePutOffAndStartedAgain() throws {
        var value = request(nil, stage: .blocked, links: ["a"], closeNote: "계정이 없어요")
        value.hold = RequestHold(by: .owner, text: "명절 지나고", since: at(3), blocked: RequestBlock(why: "계정이 없어요"))
        let line = try XCTUnwrap(lines([value]).first)
        XCTAssertEqual(line.section, .held, "막힌 채 미뤘으면 보류다"); XCTAssertEqual(line.id, "rq"); XCTAssertEqual(StatusMarkKind.of(line), .held)
        XCTAssertEqual(RequestTaskText.note(line), "명절 지나고 · 나중에 하기로 했어요"); XCTAssertEqual(RequestTaskText.age(line, now: now), "3분째"); XCTAssertEqual(RequestTaskText.reason(line), "계정이 없어요"); XCTAssertEqual(RequestBoardText.tag(line), "보류")
        let ahead = RequestTasksAhead([line], crew: [:], holds: true)
        XCTAssertEqual(ahead?.left, 0)
        XCTAssertEqual(SecretaryStatus.resolve(requests: OwnerRequestSummary(open: 1, blocked: 1, lines: Lines(held: 1)), tasks: ahead).text, "쉬는 중", "보류뿐이면 할 일이 없다")
        // 맡은 팀장이 아직 그 일을 하고 있으면 그렇다고 말한다. 이미 보고했거나, 받지 않았거나, 다른 일도 들고 있으면 말하지 않는다.
        let still = "명절 지나고 · 아직 하던 일이 안 멈췄어요 · 가 담당", put = "명절 지나고 · 나중에 하기로 했어요", crew = ["a": "가 담당"]
        func note(_ others: [OwnerRequest] = [], _ change: (inout OwnerRequest) -> Void = { _ in }) -> String? {
            var one = value; change(&one)
            return lines([one] + others, crew: crew).first { $0.id == "rq" }.map { RequestTaskText.note($0) }
        }
        XCTAssertEqual(note(), still); XCTAssertEqual(note { $0.links.append($0.links[0]) }, still, "지시가 둘이어도 이름은 하나")
        XCTAssertEqual(note { $0.links[0].reportedKind = "완료" }, put); XCTAssertEqual(note { $0.links[0].delivered = false }, put)
        XCTAssertEqual(note([request(nil, id: "other", links: ["a"])]), put)
        XCTAssertEqual(note { $0.hold?.by = .wait }, "명절 지나고 · 기다리는 중", "기다리는 일의 팀장이 일하면 다른 일이다")
        XCTAssertEqual(line.steady(["가 담당"]).doers, ["가 담당"], "턴 사이에 잠깐 쉬어도 글이 들썩이지 않는다")
        XCTAssertEqual(RequestTasksAhead(lines([value], crew: crew), crew: crew, holds: true)?.solo, [], "보류한 일을 지금 하는 일로 세지 않는다")
        // 다시 시작하면 진행 중이고, 시간은 그때부터다.
        value.hold = nil; value.stage = .accepted; value.askedAt = at(2)
        let again = try XCTUnwrap(lines([value]).first)
        XCTAssertEqual(again.section, .going); XCTAssertEqual(RequestTaskText.age(again, now: now), "2분째")
    }

    // MARK: 끝난 일과 봤음

    func testSeenWorkDoesNotComeBack() {
        let open = lines([mixed], seen: [])
        XCTAssertEqual(RequestSeen.ended(open), ["ri1"])
        var done = mixed; done.stage = .done; done.closedAt = at(1); done.tasks = [mixed.tasks![0], task(2, .done), task(3, .done), task(4, .done)]
        XCTAssertEqual(ids(lines([done], seen: ["ri1"]), .finished), ["ri1"], "요청이 끝나도 본 일은 다시 뜨지 않는다"); XCTAssertEqual(ids(lines([done], seen: ["ri1"]), .fresh), ["ri2", "ri3", "ri4"])
        XCTAssertEqual(ids(lines([done], seen: ["rq"]), .fresh), [], "업데이트 전에 본 요청"); XCTAssertEqual(ids(lines([mixed], seen: ["rq"]), .fresh), ["ri1"], "다시 열린 요청의 새 결과는 가리지 않는다")
        XCTAssertEqual(ids(lines([done]), .fresh), [], "기록을 읽기 전에는 새 결과라고 하지 않는다")
    }

    func testUpdatingDoesNotFloodNewResults() {
        let several = request([task(1, .done), task(2)], id: "several"), single = request(nil, id: "single", stage: .done), old = request([task(3, .done), task(4, .done)], id: "old", stage: .done)
        let all = lines([several, single, old])
        // 요청의 id 만 적던 기록: 여럿 시킨 요청의 끝난 일은 본 것으로 치고, 아직 못 본 하나짜리 결과는 남는다.
        let known = RequestSeen.opening(["old"], lines: all, holds: true)
        XCTAssertEqual(known, ["old", "ri1", "ri3", "ri4", RequestSeen.tasksMark]); XCTAssertEqual(ids(lines([several, single, old], seen: known), .fresh), ["single"])
        // 옛 서버에서는 표시를 남기지 않는다.
        XCTAssertEqual(RequestSeen.opening(["old"], lines: lines([single]), holds: false), ["old"]); XCTAssertEqual(RequestSeen.opening(nil, lines: lines([single]), holds: false), ["single"])
        XCTAssertEqual(RequestSeen.opening(nil, lines: all, holds: true), ["single", "ri1", "ri3", "ri4", RequestSeen.tasksMark], "처음 여는 프로젝트의 지난 일은 새 결과가 아니다")
        // 표시가 있으면 그대로 쓰고, 닫을 때도 남긴다.
        XCTAssertEqual(RequestSeen.opening([RequestSeen.tasksMark], lines: all, holds: true), [RequestSeen.tasksMark])
        XCTAssertEqual(RequestSeen.closing(["ri1"], seen: [RequestSeen.tasksMark, "gone"]), ["ri1", RequestSeen.tasksMark]); XCTAssertEqual(RequestSeen.closing(["single"], seen: []), ["single"])
    }

    /// 서버를 옛 판으로 되돌리면 줄의 id 가 요청의 id 다. 이미 본 결과가 한꺼번에 뜨지 않는다.
    func testGoingBackToAnOldServerDoesNotFloodNewResults() {
        let old = [request(nil, id: "one", stage: .done), request(nil, id: "two", stage: .done)], kept: Set<String> = ["ri1", "ri2", RequestSeen.tasksMark]
        let back = RequestSeen.opening(kept, lines: lines(old), holds: false)
        XCTAssertEqual(back, ["one", "two", "ri1", "ri2"]); XCTAssertEqual(ids(lines(old, seen: back), .fresh), [])
        XCTAssertFalse(RequestSeen.needsOpening(back, holds: false), "한 번만 한다")
        XCTAssertEqual(ids(lines(old + [request(nil, id: "three", stage: .done)], seen: back), .fresh), ["three"], "그 뒤에 끝난 일은 새 결과다")
        // 다시 새 서버가 되면 처음 한 번의 규칙이 막아 준다.
        let again = [request([task(1, .done), task(2, .done)], id: "one", stage: .done)]
        XCTAssertEqual(ids(lines(again, seen: RequestSeen.opening(RequestSeen.closing(["one", "two"], seen: back), lines: lines(again), holds: true)), .fresh), [])
        // 서버의 기능을 아직 모르면 기록을 바꾸지 않는다.
        XCTAssertEqual(RequestSeen.opening(kept, lines: lines(old), holds: nil), kept); XCTAssertFalse(RequestSeen.needsOpening(kept, holds: nil)); XCTAssertFalse(RequestSeen.needsOpening(["one"], holds: nil))
    }

    func testACanceledRequestKeepsWhatWasDone() {
        let left = task(2) { $0.cancelled = true }
        let all = lines([request([task(1, .done), left, task(3)], stage: .dropped, closeNote: "올해는 하지 않아요")], seen: [])
        XCTAssertEqual(ids(all, .fresh), ["ri1"]); XCTAssertEqual(ids(all, .finished), ["ri2", "ri3"], "취소는 새 결과가 아니다")
        XCTAssertEqual(RequestTaskText.note(all[1]), "취소됨 · 올해는 하지 않아요"); XCTAssertEqual(StatusMarkKind.of(all[1]), .dropped)
        XCTAssertEqual(lines([request(nil, stage: .dropped)], seen: []).map(\.section), [.finished])
    }

    /// PM 이 일마다의 답 없이 끝냈다. 결과라고 지어내지 않는다.
    func testWorkThePMClosedSaysWhoSaidSo() {
        let told = lines([request([task(1), task(2), task(3)], stage: .done, closeNote: "모두\n정리했어요")], seen: [])
        XCTAssertEqual(told.map(\.section), [.fresh, .fresh, .fresh]); XCTAssertEqual(RequestTaskText.note(told[0]), "PM이 끝났다고 했어요 · 모두 정리했어요"); XCTAssertEqual(StatusMarkKind.of(told[0]), .fresh)
        XCTAssertEqual(RequestTaskText.age(told[0], now: now), "1분 전")
        let silent = lines([request([task(1), task(2)], stage: .done)], seen: [])
        XCTAssertEqual(RequestTaskText.note(silent[0]), "확인된 결과가 없어요"); XCTAssertEqual(StatusMarkKind.of(silent[0]), .waiting)
    }

    // MARK: 줄의 글과 갈 곳

    func testRowsAreReadAloudWithEverything() {
        let all = lines([mixed], crew: ["a": "가 담당"], seen: [])
        XCTAssertEqual(all.map { RequestTaskText.spoken($0, now: now) }, [
            "새 결과, 일 1, \(RequestBoardText.stage(.done)), 가 담당, 1분 전, 마흔 자까지 들어가요", "일 2, 막힘, 나 담당, 5분째, 계정이 없어요", "일 3, 보류, 8분째, 명절 지나고 · 나중에 하기로 했어요", "일 4, 하는 중, 가 담당, 1시간째"])
        XCTAssertEqual(all.map { RequestTaskText.state($0) }, [RequestBoardText.stage(.done), "막힘", "보류", "하는 중 · 가 담당"])
        XCTAssertEqual(all.map { RequestBoardText.tag($0) }, [RequestBoardText.stage(.done), "막힘", "보류", "진행 중"]); XCTAssertEqual(RequestBoardText.tone(all[2]), .attention)
    }

    func testARowOnlyKnowsItsOwnPeopleAndReport() {
        var value = mixed; value.sourceMessageIds = ["m1"]; value.resultMessageId = "다른 일의 막힘"
        value.tasks?[0].reportMessageId = "rep1"
        let all = lines([value], seen: [])
        XCTAssertEqual(all.map { $0.links.map(\.memberId) }, [["a"], ["b"], [], ["a"]], "맡은 이를 모르면 담당 줄이 없다")
        XCTAssertEqual(all.map(\.jumpTargets), [[.ownerMessage("m1"), .result("rep1")], [.ownerMessage("m1"), .result("msg2")], [.ownerMessage("m1")], [.ownerMessage("m1")]])
        XCTAssertFalse(RequestBoardText.times(value, stages: false).isEmpty); XCTAssertNotEqual(RequestBoardText.times(value, stages: false), RequestBoardText.times(value), "'지금 단계 …부터'는 요청의 것이다")
    }

    func testACardLandsOnTheRowThatMattersMost() {
        let all = lines([mixed], seen: [])
        XCTAssertEqual(RequestBoardLine.landing("rq", in: all)?.id, "ri2", "막힘이 먼저"); XCTAssertEqual(RequestBoardLine.landing("ri3", in: all)?.id, "ri3"); XCTAssertNil(RequestBoardLine.landing("rq_none", in: all))
        XCTAssertEqual(RequestBoardLine.landing("rq", in: all.filter { $0.section != .blocked })?.id, "ri4"); XCTAssertEqual(RequestBoardLine.landing("rq", in: all.filter { ![.blocked, .going].contains($0.section) })?.id, "ri3")
        XCTAssertEqual(RequestBoardLine.landing("rq", in: all.filter { $0.section == .fresh })?.id, "ri1"); XCTAssertEqual(RequestBoardLine.landing("rq:block:m9", in: all)?.id, "ri2", "풀린 막힘은 그 요청의 다른 줄로 간다")
    }

    /// 펼친 목록은 줄과 같은 일을 담는다: 나누지 않은 일도 남고, 받은 말은 그대로다.
    func testTheOpenedListKeepsEveryTask() {
        let result = RequestItemsResult(items: [RequestItem(id: "ri2", n: 2, text: "일 2", quote: "둘째를 해 줘", state: .open), RequestItem(id: "ri3", n: 3, text: "일 3", state: .done)])
        let tasks = [task(1, .notDone) { $0.why = "계정이 없어요" }, task(2), task(3, .done)], merged = result.adding(tasks)
        XCTAssertEqual(merged.items.map(\.id), ["ri1", "ri2", "ri3"]); XCTAssertEqual(merged.items[0].state, .notDone); XCTAssertEqual(merged.items[0].note, "계정이 없어요"); XCTAssertEqual(merged.items[1].quote, "둘째를 해 줘")
        XCTAssertEqual(result.adding([]), result); XCTAssertEqual(result.adding(Array(tasks.dropFirst())), result, "다 있으면 받은 그대로")
    }

    /// 못 한 채 미룬 일은 펼친 목록에서도 '보류'다. 줄에서 잘린 까닭은 전문이 펼친 안에 있다.
    func testTheOpenedListAgreesWithTheRowAndKeepsTheFullReason() {
        let put = task(1, .notDone) { $0.hold = RequestHold(by: .owner, blocked: RequestBlock(why: "계정이 없어요")) }, failed = task(2, .notDone) { $0.why = "사진이 없어요" }
        let all = lines([request([put, failed, task(3)])]), item = { (n: Int, state: RequestItemState) in RequestItem(id: "ri\(n)", text: "일 \(n)", state: state) }
        XCTAssertEqual(RequestItemsContent.open(item(1, .notDone), in: all).map(RequestTaskText.state), "보류"); XCTAssertNil(RequestItemsContent.open(item(2, .notDone), in: all)); XCTAssertEqual(RequestItemsContent.open(item(3, .open), in: all)?.id, "ri3")
        XCTAssertNil(RequestItemsContent.open(item(1, .done), in: all), "그사이 끝났으면 끝난 것이다")
        let long = String(repeating: "긴 까닭\n", count: 30), cut = String(plainOneLine(long).prefix(79)) + "…"
        func full(_ note: String, _ shown: String?) -> String? { RequestItemsText.fullWhy(RequestItem(id: "x", text: "일", state: .notDone, note: note), shown: shown) }
        XCTAssertEqual(full(long, cut), long.trimmingCharacters(in: .whitespacesAndNewlines)); XCTAssertNil(full("사진이\n없어요", "사진이 없어요"), "줄에 다 보였으면 되풀이하지 않는다"); XCTAssertEqual(full("사진이 없어요", nil), "사진이 없어요")
        XCTAssertNil(RequestItemsText.fullWhy(RequestItem(id: "x", text: "일", state: .done, note: "다 했어요"), shown: nil))
    }

    /// 직원이 턴 사이에 잠깐 쉴 때 둘째 줄이 바뀌었다 돌아오지 않는다. 끝남과 막힘은 바로 보인다.
    func testRowsHoldStillThroughAShortPause() {
        let resting = lines([request([task(1, step: .inProgress), task(2, step: .reported), blocked(3), task(4, .done)])], seen: [])
        let one = resting.first { $0.id == "ri1" }!, steady = one.steady(["가 담당"])
        XCTAssertEqual(steady.status, .doing); XCTAssertEqual(steady.doers, ["가 담당"]); XCTAssertEqual(steady.id, one.id); XCTAssertEqual(one.steady([]), one)
        for other in resting where other.id != "ri1" { XCTAssertEqual(other.steady(["가 담당"]), other, other.id) }
        let paused = lines([request([held(1), task(2)])])[0].steady(["가 담당"])
        XCTAssertEqual(paused.status, .held); XCTAssertEqual(RequestTaskText.note(paused), "명절 지나고 · 아직 하던 일이 안 멈췄어요 · 가 담당")
    }

    func testRowsAreMadeOnlyWhenSomethingChanged() {
        let memo = RequestLineMemo(), list = OwnerRequestList(open: [mixed])
        for _ in 0..<5 { XCTAssertEqual(memo.lines(.init(list: list, crew: ["a": "가"], seen: [])).count, 4) }
        XCTAssertEqual(memo.builds, 1)
        _ = memo.lines(.init(list: list, crew: [:], seen: [])); XCTAssertEqual(memo.builds, 2)
        _ = memo.lines(.init(list: list, crew: [:], seen: ["ri1"])); XCTAssertEqual(memo.builds, 3)
    }

    // MARK: 아잉이 아래 줄

    private func status(_ requests: [OwnerRequest], _ members: [Member], holds: Bool = false) -> SecretaryStatus {
        let crew = Dictionary(uniqueKeysWithValues: members.filter(SecretaryStatus.isBusy).map { ($0.id, $0.name) })
        return .resolve(members: members, requests: OwnerRequestSummary(open: requests.count), tasks: RequestTasksAhead(lines(requests, crew: crew), crew: crew, holds: holds))
    }

    func testTheLineNamesTheTaskAndCountsWhatIsLeft() {
        let lead = worker("a", now: "결제 창을 다시 그리는 중")
        for (total, done, others) in [(2, 0, 1), (4, 1, 2), (8, 3, 4)] {
            let tasks = (1...total).map { $0 <= done ? task($0, .done) : $0 == done + 1 ? task($0, by: ["a"]) : task($0) }
            let shown = status([request(tasks)], [lead])
            XCTAssertEqual(shown.text, "일 \(done + 1)"); XCTAssertEqual(shown.others, others); XCTAssertEqual(shown.who, "a 담당")
            XCTAssertEqual(shown.spoken, "a 담당, 일 \(done + 1), 남은 일 \(others)개 더")
        }
        // 한 직원이 여럿을 들고 있으면 먼저 시킨 일이다.
        XCTAssertEqual(status([request([task(5, by: ["a"]), task(6)], id: "new", ago: 5), request([task(1), task(2, by: ["a"])], id: "old", ago: 50)], [lead]).text, "일 2")
    }

    func testTheLineIsUnchangedWithoutSeveralTasks() {
        let members = [worker("a", now: "결제 창을 다시 그리는 중", at: "2026-12-30T03:05:00.000Z"), worker("b", now: "글을 쓰는 중", at: "2026-12-30T03:00:00.000Z")]
        let requests = [request(nil, id: "r1", links: ["a"]), request(nil, id: "r2", links: ["b"]), request(nil, id: "r3")]
        XCTAssertNil(RequestTasksAhead(lines(requests), crew: ["a": "a 담당"]))
        let shown = status(requests, members)
        XCTAssertEqual(shown, .resolve(members: members, requests: OwnerRequestSummary(open: 3)))
        XCTAssertEqual(shown.text, "결제 창을 다시 그리는 중"); XCTAssertEqual(shown.others, 1); XCTAssertEqual(shown.spoken, "a 담당, 결제 창을 다시 그리는 중")
        XCTAssertNil(RequestTasksAhead(lines([request([task(1), task(2)], stage: .done)]), crew: [:], holds: true), "끝난 요청은 세지 않는다")
        // 보류를 아는 서버면 하나씩만 시켰어도 일을 센다: 하나를 미루거나 나눴다고 '+n'의 뜻이 바뀌지 않는다.
        XCTAssertEqual(RequestTasksAhead(lines(requests), crew: ["a": "a 담당"], holds: true)?.left, 3)
        let counted = status(requests, members, holds: true)
        XCTAssertEqual(counted.text, "결제 창을 다시 그리는 중"); XCTAssertEqual(counted.others, 2); XCTAssertTrue(counted.countsTasks)
    }

    func testNobodyIsSaidToWorkOnAnUntouchedTask() {
        // 막혔다고 한 일을 든 팀장이 아직 돌고 있다. 잠금 화면처럼 그 일의 이름을 보이고 나머지를 센다.
        var stuck = blocked(1); stuck.doing = [.init(id: "b", name: "")]
        let holding = status([request([stuck, task(2)])], [worker("b", now: "까닭을 적는 중")], holds: true)
        XCTAssertEqual(holding.text, "일 1"); XCTAssertEqual(holding.others, 1)
        // PM 만 살피는 중: 글은 PM 이 적은 것, 수는 남은 일 전부.
        let looking = status([request([task(1), task(2), task(3)])], [worker("pm", now: "누구에게 맡길지 정하는 중")])
        XCTAssertEqual(looking.text, "누구에게 맡길지 정하는 중"); XCTAssertEqual(looking.others, 3)
        // 아무도 일하지 않는다.
        let idle = status([request([task(1, by: ["a"]), task(2), task(3)])], [worker("a", "idle")])
        XCTAssertEqual(idle.kind, .idle); XCTAssertEqual(idle.text, "남은 일 3개")
        // 하나만 시킨 요청을 하는 팀원: 적어 둔 글을 보이고 그 일을 뺀 나머지를 센다.
        let solo = status([request([task(1), task(2)], id: "r1"), request(nil, id: "r2", links: ["b"])], [worker("b", now: "사진을 고르는 중")])
        XCTAssertEqual(solo.text, "사진을 고르는 중"); XCTAssertEqual(solo.others, 2)
        // 시킨 일을 하는 팀원이 더 최근에 움직인 다른 팀원보다 먼저다.
        let both = status([request([task(1, by: ["a"]), task(2)])], [worker("a", at: "2026-12-30T03:00:00.000Z"), worker("pm", now: "살피는 중", at: "2026-12-30T03:05:00.000Z")])
        XCTAssertEqual(both.text, "일 1"); XCTAssertEqual(both.others, 1)
    }

    /// 목록 밖의 수는 서버가 센 줄 수다. 요청의 단계가 바뀌어도 막힌 일이 사라지지 않고, 미룬 일은 막힘이 아니다.
    func testPlacesOutsideTheListReadTheSameCounts() {
        let stuck = OwnerRequestSummary(open: 1, lines: Lines(blocked: 1, going: 2)), calm = OwnerRequestSummary(open: 1, blocked: 1, lines: Lines(held: 1)), old = OwnerRequestSummary(open: 3, blocked: 1)
        let project = ProjectSummary(id: "p", runnerEnabled: true, memberCount: 2)
        XCTAssertEqual([stuck, calm, old].map(\.blockedLines), [1, 0, 1]); XCTAssertEqual(OwnerRequestSummary(open: 1, blocked: 3).blockedLines, 1)
        XCTAssertEqual([stuck, calm, old].map { projectUrgentLine(project, requests: $0) }, ["막힌 일 1개", "쉬는 중", "막힌 요청 1건"]); XCTAssertEqual([stuck, calm, old].map { projectLineIsStuck(project, requests: $0) }, [true, false, true])
        XCTAssertEqual([stuck, calm, old].map { SecretaryStatus.resolve(requests: $0).text }, ["막힌 일 1개", "쉬는 중", "막힌 요청 1건"])
        XCTAssertEqual(SecretaryStatus.resolve(requests: OwnerRequestSummary(open: 2, lines: Lines(going: 3))).text, "남은 일 3개", "목록을 읽기 전")
        XCTAssertEqual([stuck, calm, old].map { SecretaryHeadline.text(summary: $0, openDecisions: 0, preparing: false) }, ["진행 중 2 · 막힘 1", "대기 중", "요청 2건 진행 중 · 막힘 1"])
    }

    // MARK: 잠금 화면

    func testTheLockScreenReadsWhatIsLeftAndOldValuesStillDecode() throws {
        let work = #""working":1,"waiting":0,"blocked":0,"resting":0,"items":[]"#
        XCTAssertNil(try decode(GlanceWork.self, "{\(work)}").more); XCTAssertNil(try decode(GlanceWork.self, "{\(work),\"more\":0}").more); XCTAssertNil(try decode(GlanceWork.self, "{\(work),\"more\":\"셋\"}").more)
        XCTAssertEqual(try decode(GlanceWork.self, "{\(work),\"more\":3}").more, 3)
        let old = try decode(GlanceActivityAttributes.ContentState.self, "{\"observedAt\":1,\(work)}")
        XCTAssertNil(old.more); XCTAssertNil(old.moment(stale: false).glance?.work.more)
        let new = try decode(GlanceActivityAttributes.ContentState.self, "{\"observedAt\":1,\(work),\"more\":3}")
        XCTAssertEqual(new.moment(stale: false).glance?.work.more, 3)
        let glance = Glance(observedAt: "2026-12-30T08:30:12.345Z", host: GlanceHost(), work: GlanceWork(working: 1, more: 2))
        XCTAssertEqual(GlanceActivityAttributes.ContentState(glance).more, 2)
        XCTAssertEqual(GlanceText().leftMore(2), "남은 일 2개 더")
    }

    // MARK: 견본

    private func board(_ kind: SampleManyTasks, _ language: AppLanguage = .ko) throws -> OwnerRequestList {
        let server = SampleServer(language: language, opening: .assistant)
        defer { server.shutdown() }
        server.seedManyTasks(kind)
        var call = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + "/api/projects/\(SampleSecretaryWorkspace.projectID)/requests")))
        call.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        return try JSONDecoder().decode(OwnerRequestList.self, from: server.reply(to: call, body: nil).body)
    }

    func testTheSampleShowsEveryKindOfRow() throws {
        let list = try board(.full), crew = ["m-reply": "답장 문구", "m-triage": "문의 분류", "m-faq": "자주 묻는 질문"]
        XCTAssertEqual(list.open.count, 17); XCTAssertEqual(list.closed.map(\.id), [SampleManyTasks.toldID, SampleManyTasks.droppedID])
        let counts = list.open.compactMap { $0.tasks?.count }
        XCTAssertEqual(counts.count, 15); XCTAssertTrue(counts.allSatisfy { (2...8).contains($0) }); XCTAssertEqual(counts.max(), 8)
        let ended = RequestSeen.ended(RequestBoardLine.lines(list, crew: crew)), all = RequestBoardLine.lines(list, crew: crew, seen: ended.subtracting(SampleManyTasks.freshIDs))
        XCTAssertEqual(Set(ids(all, .fresh)), SampleManyTasks.freshIDs); XCTAssertEqual(Set(all.map(\.section)), Set(RequestBoardLine.Section.allCases)); XCTAssertEqual(Set(all.map(\.id)).count, all.count)
        for status in [RequestBoardLine.Status.doing, .blocked, .failed, .held, .done, .toldDone, .cancelled, .step(.accepted), .step(.assigned), .step(.inProgress), .step(.reported)] { XCTAssertTrue(all.contains { $0.status == status }, "\(status)") }
        XCTAssertEqual(Set(all.compactMap { $0.hold?.by }), [.owner, .after, .until, .wait]); XCTAssertTrue(all.contains { $0.section == .held && !$0.isPart }); XCTAssertTrue(all.contains { $0.section == .held && !$0.doers.isEmpty })
        XCTAssertTrue(all.contains { $0.hold?.blocked != nil }); XCTAssertEqual(all.filter { $0.looseBlock != nil }.map(\.looseBlock?.taskIds.count), [2])
        for kind in [SampleManyTasks.full, .mixed, .plain, .old] {
            let rows = RequestBoardLine.lines(try board(kind), crew: crew), said = try summary(kind).lines
            let counted = Lines(blocked: ids(rows, .blocked).count, going: ids(rows, .going).count, held: ids(rows, .held).count)
            XCTAssertEqual(said, kind == .old ? nil : counted, "요약의 수는 절의 줄 수다")
        }
        let mixed = RequestBoardLine.lines(try board(.mixed), crew: crew, seen: [])
        XCTAssertEqual(mixed.map(\.section), [.fresh, .blocked, .held, .going])
        XCTAssertTrue(try board(.plain).open.allSatisfy { !$0.hasItemList }); XCTAssertTrue(try board(.old).open.allSatisfy { $0.tasks == nil && $0.hold == nil && $0.looseBlocks.isEmpty })
        let english = try board(.full, .en)
        for request in english.open + english.closed {
            var words: [String?] = [request.summary, request.closeNote, request.hold?.text]
            for block in request.looseBlocks { words += [block.why, block.by] }
            for task in request.tasks ?? [] { words += [task.text, task.why, task.note, task.blocked?.why, task.hold?.text, task.hold?.after, task.hold?.blocked?.why] }
            XCTAssertFalse(words.compactMap { $0 }.contains { SourceLiterals.hasHangul($0) }, request.id)
        }
    }

    private func summary(_ kind: SampleManyTasks) throws -> OwnerRequestSummary {
        let server = SampleServer(language: .ko, opening: .assistant)
        defer { server.shutdown() }
        server.seedManyTasks(kind)
        var call = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + "/api/projects/\(SampleSecretaryWorkspace.projectID)/state")))
        call.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: server.reply(to: call, body: nil).body) as? [String: Any])
        let project = try XCTUnwrap(state["project"] as? [String: Any]), secretary = try XCTUnwrap(project["secretary"] as? [String: Any])
        return try JSONDecoder().decode(OwnerRequestSummary.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(secretary["requests"])))
    }
}
