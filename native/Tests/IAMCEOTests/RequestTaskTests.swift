import Foundation
import XCTest
@testable import IAMCEO

/// 0.5.1 한 번에 시킨 여러 일을 일마다 한 줄로(진행 중 목록), 아잉이 아래 줄의 이름과 '+n', 잠금 화면의 남은 일.
/// 일이 하나인 요청과 `tasks` 를 싣지 않는 서버에서는 전과 똑같다.
@MainActor
final class RequestTaskTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func task(_ n: Int, _ state: RequestItemState = .open, by: [String] = [], why: String? = nil) -> RequestTask {
        RequestTask(id: "ri\(n)", n: n, text: "일 \(n)", state: state, doing: by.map { RequestTask.Doer(id: $0, name: "옛 이름") }, why: why)
    }
    private func request(_ tasks: [RequestTask]?, id: String = "rq", stage: OwnerRequestStage = .inProgress, rest: Int = 0, links: [String] = []) -> OwnerRequest {
        var value = OwnerRequest(id: id, projectId: "p", summary: "이것 및 저것", stage: stage, links: links.map { OwnerRequestLink(deliveryId: "d-\($0)", memberId: $0, memberName: "\($0) 담당", delivered: true) })
        value.tasks = tasks; value.tasksRest = rest
        return value
    }
    private func row(_ n: Int, _ state: RequestTaskRow.State) -> RequestTaskRow { RequestTaskRow(id: "ri\(n)", name: "일 \(n)", state: state) }
    private func worker(_ id: String, _ status: String = "working", now: String = "", at: String? = nil) -> Member {
        var value = Member(id: id); value.name = "\(id) 담당"; value.kind = "worker"; value.status = status; value.now = now; value.nowAt = at
        return value
    }

    // MARK: 읽기

    func testTasksAreReadInTheOrderTheyWereAsked() throws {
        let value = try decode(OwnerRequest.self, #"""
        {"id":"rq","stage":"in_progress","summary":"하나 및 둘","tasksRest":2,"tasks":[
          {"id":"b","n":3,"text":"둘","state":"not_done","why":"계정이 없어요"},
          {"id":"a","n":2,"text":"하나","state":"open","doing":[{"id":"m","name":"결제 화면"}]},
          {"id":"c","n":4,"text":"셋","state":"later"}]}
        """#)
        XCTAssertEqual(value.tasks?.map(\.id), ["a", "b", "c"]); XCTAssertEqual(value.tasksRest, 2)
        XCTAssertEqual(value.taskRows(crew: ["m": "결제 화면"]).map(\.state), [.doing("결제 화면"), .failed("계정이 없어요"), .waiting], "모르는 상태는 '아직'이다")
        XCTAssertEqual(value.tasksLeft, 2)
    }

    /// 칸이 없거나, 하나뿐이거나, 하나라도 읽지 못하면 전과 같은 한 줄이다.
    func testOldServersAndSingleTasksKeepTheOldRow() throws {
        for json in [#"{"id":"rq","stage":"in_progress","summary":"하나"}"#, #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":[{"id":"a","n":1,"text":"하나","state":"open"}]}"#,
                     #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":[{"id":"a","n":1,"text":"하나","state":"open"},{"n":2}]}"#, #"{"id":"rq","stage":"in_progress","summary":"하나","tasks":3,"tasksRest":"x"}"#] {
            let value = try decode(OwnerRequest.self, json)
            XCTAssertEqual(value, OwnerRequest(id: "rq", summary: "하나", stage: .inProgress), json)
            XCTAssertEqual(value.taskRows(crew: ["m": "이름"]), []); XCTAssertEqual(value.tasksLeft, 1)
        }
        XCTAssertNil(request([task(1), task(2)], rest: 1).withoutItems.tasks); XCTAssertEqual(request([task(1), task(2)], rest: 1).withoutItems.tasksRest, 0)
    }

    /// 대화 안 카드가 읽는 셈과 덧줄은 `tasks` 가 와도 그대로다.
    func testTheChatCardDoesNotReadTasks() {
        let several = request([task(1, .done), task(2)]), plain = request(nil), now = Date()
        XCTAssertNil(several.shownItemCounts); XCTAssertNil(several.itemsLine); XCTAssertFalse(several.hasItemList)
        XCTAssertEqual(RequestCardText.statusLine(several, now: now), RequestCardText.statusLine(plain, now: now))
        XCTAssertEqual(RequestBoardText.accessibility(several, now: now), RequestBoardText.accessibility(plain, now: now))
    }

    // MARK: 상태와 차례

    func testDoingNeedsBothTheServerAndTheRoster() {
        let value = request([task(1, by: ["a", "b"]), task(2, by: ["gone"]), task(3, .done, by: ["a"]), task(4, .answered), task(5, .notDone)])
        XCTAssertEqual(value.taskRows(crew: ["a": "a 담당", "b": "b 담당"]).map(\.state), [.doing("a 담당 외 1"), .waiting, .done, .done, .failed(nil)])
        XCTAssertEqual(value.taskRows(crew: [:]).first?.state, .waiting, "그 직원이 지금 일하지 않는다")
        XCTAssertEqual(request([task(1), task(2)], stage: .done).taskRows(crew: [:]), [], "끝난 요청은 지금처럼 한 줄")
    }

    func testMarksReuseTheListsOwnPictures() {
        XCTAssertEqual([row(1, .waiting), row(2, .doing("가")), row(3, .done), row(4, .failed(nil))].map(\.mark), [.waiting, .progress(0.5), .fresh, .blocked])
    }

    func testUpToFourTasksStayInOrderAndMoreFoldWithTheRemainingFirst() {
        let four = [row(1, .done), row(2, .waiting), row(3, .doing("가")), row(4, .failed(nil))]
        XCTAssertEqual(RequestTaskFold.split(four).shown, four); XCTAssertEqual(RequestTaskFold.split(four).hidden, [])
        let eight = [row(1, .done), row(2, .waiting), row(3, .doing("가")), row(4, .failed(nil)), row(5, .done), row(6, .waiting), row(7, .waiting), row(8, .done)]
        let split = RequestTaskFold.split(eight)
        XCTAssertEqual(split.shown.map(\.id), ["ri4", "ri2", "ri3", "ri6"], "하는 중과 아직은 시킨 차례 그대로"); XCTAssertEqual(split.hidden.map(\.id), ["ri7", "ri1", "ri5", "ri8"])
        XCTAssertEqual(RequestTaskText.more(split.hidden, of: eight), "4개 더 보기 · 8가지 중 3 끝")
        XCTAssertEqual(RequestTaskText.more([row(5, .waiting)], of: (1...5).map { row($0, .waiting) }), "1개 더 보기", "아직 하나도 끝나지 않았다")
        XCTAssertEqual(RequestTaskFold.split(eight, all: true).shown.map(\.id), ["ri4", "ri2", "ri3", "ri6", "ri7", "ri1", "ri5", "ri8"], "펼쳐도 앞의 넷은 제자리")
        // 숨은 것이 모두 끝난 일.
        let mostlyDone = [row(1, .done), row(2, .done), row(3, .done), row(4, .waiting), row(5, .done)]
        XCTAssertEqual(RequestTaskText.more(RequestTaskFold.split(mostlyDone).hidden, of: mostlyDone), "끝난 일 1개 보기")
        // 못 한 일은 넷을 넘어도 숨기지 않는다.
        let failed = (1...5).map { row($0, .failed("까닭")) } + [row(6, .waiting)]
        XCTAssertEqual(RequestTaskFold.split(failed).shown.count, 5)
    }

    /// 여덟째 일을 하던 직원이 쉬어도 그 줄은 제자리에 남는다. 끝나면 놓아준다.
    func testAWorkingRowDoesNotSlideIntoTheFold() {
        let idle = (1...8).map { row($0, .waiting) }
        func with(_ n: Int, _ state: RequestTaskRow.State) -> [RequestTaskRow] { idle.map { $0.id == "ri\(n)" ? row(n, state) : $0 } }
        let working = with(8, .doing("가"))
        XCTAssertEqual(RequestTaskFold.split(working).shown.map(\.id), ["ri1", "ri2", "ri3", "ri4", "ri8"], "네 줄 밖의 하는 중도 보인다")
        let resting = RequestTaskRow.carry(idle, after: working)
        XCTAssertEqual(RequestTaskFold.split(resting).shown.map(\.id), ["ri1", "ri2", "ri3", "ri4", "ri8"], "쉬어도 자리가 그대로다")
        XCTAssertEqual(RequestTaskFold.split(RequestTaskRow.carry(idle, after: resting)).shown.count, 5)
        XCTAssertEqual(RequestTaskFold.split(RequestTaskRow.carry(with(8, .done), after: resting)).shown.map(\.id), ["ri1", "ri2", "ri3", "ri4"])
        // 한 직원이 여덟을 다 들고 있으면 넷만 보인다. 직원이 다르면 하나씩은 보인다.
        XCTAssertEqual(RequestTaskFold.split((1...8).map { row($0, .doing("가")) }).shown.count, 4)
        XCTAssertEqual(RequestTaskFold.split((1...6).map { row($0, .doing("가")) } + [row(7, .doing("나")), row(8, .doing("나"))]).shown.map(\.id), ["ri1", "ri2", "ri3", "ri4", "ri7"])
    }

    /// 아무도 하고 있지 않으면 단계를 한 마디 적는다: 다 끝났는데 진행 중에 남은 까닭.
    func testTheStageIsSaidOnlyWhileNobodyWorks() {
        let done = [row(1, .done), row(2, .done)]
        XCTAssertEqual(RequestTaskText.stage(request(nil, stage: .reported, links: ["a"]), rows: done), "마무리 중 · a 담당")
        XCTAssertEqual(RequestTaskText.stage(request(nil, stage: .accepted), rows: [row(1, .waiting)]), "PM 확인")
        XCTAssertNil(RequestTaskText.stage(request(nil, stage: .reported), rows: done + [row(3, .doing("가"))]))
        XCTAssertNil(RequestTaskText.stage(request(nil, stage: .inProgress), rows: done)); XCTAssertNil(RequestTaskText.stage(request(nil, stage: .blocked), rows: done))
    }

    /// 펼친 목록은 접힌 줄과 같은 말을 한다: 하는 중이 '아직'이 되지 않고, 나누지 않은 일도 남는다.
    func testTheOpenedListKeepsWhatTheRowsSaid() {
        let result = RequestItemsResult(items: [RequestItem(id: "ri2", n: 2, text: "일 2", quote: "둘째를 해 줘", state: .open), RequestItem(id: "ri3", n: 3, text: "일 3", state: .done)])
        let rows = [row(1, .failed("계정이 없어요")), row(2, .doing("가")), row(3, .done), RequestTaskRow(id: RequestTaskRow.restID, name: "남은 말", state: .waiting)]
        let merged = result.adding(rows)
        XCTAssertEqual(merged.items.map(\.id), ["ri1", "ri2", "ri3"]); XCTAssertEqual(merged.items[0].state, .notDone); XCTAssertEqual(merged.items[0].note, "계정이 없어요")
        XCTAssertEqual(merged.items[1].quote, "둘째를 해 줘"); XCTAssertEqual(rows.doers, ["ri2": "가"])
        XCTAssertEqual(result.adding([]), result); XCTAssertEqual(result.adding(Array(rows.dropFirst())), result, "다 있으면 받은 그대로")
    }

    func testLeftoverWordsAreNotReadAsAllDone() {
        let done = [task(1, .done), task(2, .done)]
        XCTAssertEqual(request(done, rest: 1).taskRows(crew: [:]).map(\.name), ["일 1", "일 2", "더 확인할 말이 남았어요"])
        XCTAssertEqual(request(done + [task(3)], rest: 1).taskRows(crew: [:]).count, 3)
        XCTAssertEqual(RequestTaskFold.split(request((1...6).map { task($0, .done) }, rest: 1).taskRows(crew: [:])).shown.first?.isRest, true)
    }

    /// 절 제목은 요청이 아니라 남은 일을 센다.
    func testSectionCountsWhatIsLeft() {
        XCTAssertEqual(request([task(1, .done), task(2), task(3, by: ["a"]), task(4, .notDone)]).tasksLeft, 2)
        XCTAssertEqual(request([task(1, .done), task(2, .done)]).tasksLeft, 0)
        XCTAssertEqual(request([task(1, .done), task(2, .done)], stage: .blocked).tasksLeft, 1, "막힌 요청은 남은 일이 있다")
        XCTAssertEqual(request([task(1, .done), task(2, .done)], rest: 2).tasksLeft, 1, "'더 확인할 말이 남았어요' 줄이 있으면 남은 일이 있다")
        XCTAssertEqual(request(nil).tasksLeft, 1); XCTAssertEqual(request(nil, stage: .done).tasksLeft, 0)
    }

    /// 직원이 턴 사이에 잠깐 쉴 때 둘째 줄이 사라졌다 생기지 않는다. 끝남과 못 함은 바로 보인다.
    func testRowsHoldStillThroughAShortPause() {
        let before = [row(1, .doing("가")), row(2, .doing("가")), row(3, .waiting)]
        XCTAssertEqual(RequestTaskRow.steady([row(1, .waiting), row(2, .done), row(3, .doing("나"))], after: before), [row(1, .doing("가")), row(2, .done), row(3, .doing("나"))])
        XCTAssertEqual(RequestTaskRow.steady([row(4, .waiting)], after: before), [row(4, .waiting)])
    }

    func testRowsAreReadAloudOneByOne() {
        XCTAssertEqual([row(1, .waiting), row(2, .doing("결제 화면")), row(3, .done), row(4, .failed("계정이 없어요")), row(5, .failed(nil))].map { RequestTaskText.spoken($0) },
                       ["일 1, 대기", "일 2, 하는 중, 결제 화면", "일 3, 완료", "일 4, 못 함, 계정이 없어요", "일 5, 못 함"])
        XCTAssertNil(RequestTaskText.note(row(1, .waiting))); XCTAssertNil(RequestTaskText.note(row(3, .done)))
        XCTAssertEqual(RequestTaskText.note(row(2, .doing("결제 화면"))), "하는 중 · 결제 화면"); XCTAssertEqual(RequestTaskText.note(row(4, .failed("계정이 없어요"))), "못 함 · 계정이 없어요")
        let value = request([task(1, .done), task(2)])
        let words = RequestTaskText.spoken(value, rows: value.taskRows(crew: [:]), now: Date())
        XCTAssertEqual(words, "진행 중. 두 가지 중 한 가지 끝. 일 1, 완료. 일 2, 대기")
    }

    // MARK: 아잉이 아래 줄

    private func status(_ requests: [OwnerRequest], _ members: [Member]) -> SecretaryStatus {
        let crew = Dictionary(uniqueKeysWithValues: members.filter(SecretaryStatus.isBusy).map { ($0.id, $0.name) })
        return .resolve(members: members, requests: OwnerRequestSummary(open: requests.count), tasks: RequestTasksAhead(requests, crew: crew))
    }

    func testTheLineNamesTheTaskAndCountsWhatIsLeft() {
        let lead = worker("a", now: "결제 창을 다시 그리는 중")
        for (total, done, others) in [(2, 0, 1), (4, 1, 2), (8, 3, 4)] {
            let tasks = (1...total).map { $0 <= done ? task($0, .done) : $0 == done + 1 ? task($0, by: ["a"]) : task($0) }
            let shown = status([request(tasks)], [lead])
            XCTAssertEqual(shown.text, "일 \(done + 1)"); XCTAssertEqual(shown.others, others); XCTAssertEqual(shown.who, "a 담당")
            XCTAssertEqual(shown.spoken, "a 담당, 일 \(done + 1), 남은 일 \(others)개 더")
        }
    }

    func testTheLineIsUnchangedWithoutSeveralTasks() {
        let members = [worker("a", now: "결제 창을 다시 그리는 중", at: "2026-12-30T03:05:00.000Z"), worker("b", now: "글을 쓰는 중", at: "2026-12-30T03:00:00.000Z")]
        let requests = [request(nil, id: "r1", links: ["a"]), request(nil, id: "r2", links: ["b"]), request(nil, id: "r3")]
        XCTAssertNil(RequestTasksAhead(requests, crew: ["a": "a 담당"]))
        let shown = status(requests, members)
        XCTAssertEqual(shown, .resolve(members: members, requests: OwnerRequestSummary(open: 3)))
        XCTAssertEqual(shown.text, "결제 창을 다시 그리는 중"); XCTAssertEqual(shown.others, 1); XCTAssertEqual(shown.spoken, "a 담당, 결제 창을 다시 그리는 중")
        XCTAssertNil(RequestTasksAhead([request([task(1), task(2)], stage: .done)], crew: [:]), "끝난 요청은 세지 않는다")
    }

    func testNobodyIsSaidToWorkOnAnUntouchedTask() {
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

    func testTheSampleHasSixteenRequestsWithEveryState() throws {
        let list = try board(.full), parts = RequestBoardSections.split(list), crew = ["m-reply": "답장 문구", "m-triage": "문의 분류", "m-faq": "자주 묻는 질문"]
        XCTAssertEqual(parts.open.count, 16); XCTAssertEqual(parts.blocked.map(\.id), [SampleManyTasks.blockedID])
        let counts = parts.open.compactMap { $0.tasks?.count }
        XCTAssertEqual(counts.count, 14); XCTAssertTrue(counts.allSatisfy { (2...8).contains($0) }); XCTAssertEqual(counts.max(), 8)
        let rows = parts.open.flatMap { $0.taskRows(crew: crew) }
        XCTAssertTrue(rows.contains { $0.state == .waiting }); XCTAssertTrue(rows.contains { $0.state == .done })
        XCTAssertTrue(rows.contains { if case .doing = $0.state { true } else { false } }); XCTAssertTrue(rows.contains { if case .failed(.some) = $0.state { true } else { false } })
        for request in parts.open + parts.blocked { XCTAssertEqual(request.itemCounts, request.taskCounts, request.id) }
        XCTAssertTrue(try board(.plain).open.allSatisfy { !$0.hasItemList }); XCTAssertTrue(try board(.old).open.allSatisfy { $0.tasks == nil })
        let english = try board(.full, .en)
        XCTAssertFalse(english.open.contains { SourceLiterals.hasHangul($0.summary + ($0.closeNote ?? "") + ($0.tasks ?? []).map { $0.text + ($0.why ?? "") }.joined()) })
    }
}
