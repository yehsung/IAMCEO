#if DEBUG
import Foundation

/// 0.5.1 화면 견본: 한 번에 여러 일을 시킨 요청이 많이 쌓인 목록. 열린 요청 17개(대부분 2~8가지, 둘은 하나씩)에 막힘과 보류의 여러 모양이 섞여 있고, 끝난 요청 둘은 답 없이 끝난 것과 일부만 끝난 채 취소한 것이다.
/// `--demo --tour --plain --screen chat --show aing --many-tasks`(iPhone), `--demo --tour --plain --panel aing --many-tasks`(Mac 비서 칸)
/// `--many-tasks mixed` 는 끝남·막힘·보류·하는 중이 하나씩 섞인 요청 하나만, `--many-tasks plain` 은 자세한 목록(GET …/items)이 없는 서버처럼, `--many-tasks old` 는 일을 나눠 싣지 않는 옛 서버처럼 보인다.
/// 글은 모두 지어낸 작은 꽃집 이야기다.
enum SampleManyTasks: String {
    typealias Object = [String: Any]
    case full, mixed, plain, old

    static let launch: SampleManyTasks? = {
        guard LaunchOptions.demo, LaunchOptions.arguments.contains("--many-tasks") else { return nil }
        return LaunchOptions.value(after: "--many-tasks").flatMap(Self.init(rawValue:)) ?? .full
    }()

    static let mixedID = "rq_many_mixed", looseID = "rq_many_loose", toldID = "rq_many_told", droppedID = "rq_many_dropped"
    static func requestID(_ index: Int) -> String { "rq_many\(index)" }
    static func itemID(_ request: String, _ n: Int) -> String { "ri_\(request)_\(n)" }
    /// 견본에서 아직 보지 않은 것으로 두는 일. 나머지 끝난 일은 본 것이다.
    static let freshIDs: Set<String> = [itemID(mixedID, 1), itemID(toldID, 1), itemID(toldID, 2)]

    /// 보류의 까닭. `days` 는 며칠 뒤, `dated` 면 날짜만 안다.
    struct Hold { var by = "owner", ko: String? = nil, en: String? = nil, after: String? = nil, days: Double? = nil, dated = false, doing: String? = nil, blocked: (ko: String, en: String)? = nil }
    enum State {
        /// 아직 맡기지 않았거나 요청의 단계 그대로다.
        case open
        case assigned(String), working(String), wrapping(String), doing(String)
        case done(_ ko: String? = nil, _ en: String? = nil), failed(String, String), blocked(String, String, String), held(Hold)
        var name: String { switch self { case .done: "done"; case .failed: "not_done"; default: "open" } }
        var who: String? {
            switch self {
            case .assigned(let who), .working(let who), .wrapping(let who), .doing(let who), .blocked(let who, _, _): who
            case .held(let hold): hold.doing
            case .open, .done, .failed: nil
            }
        }
    }
    typealias Task = (ko: String, en: String, state: State)
    private static let reply = "m-reply", triage = "m-triage", faq = "m-faq"

    /// 요청마다 맡긴 지 몇 분, 단계, 시킨 일. 앞의 것이 새것이다.
    static let requests: [(ago: Double, stage: String, tasks: [Task])] = [
        (3, "accepted", [("장미 묶음 사진 바꾸기", "Replace the rose bundle photos", .open), ("화분 가격표 고치기", "Fix the potted plant price list", .open)]),
        (17, "in_progress", [
            ("첫 화면 배너를 겨울 꽃으로 바꾸기", "Switch the home banner to winter flowers", .done()), ("배너 글자 크게 하기", "Make the banner text larger", .done()),
            ("이번 주 꽃 소개 글 쓰기", "Write this week's flower story", .doing(faq)), ("꽃 이름 옆에 꽃말 넣기", "Show flower meanings next to the names", .open),
            ("품절된 꽃 맨 뒤로 보내기", "Move sold-out flowers to the end", .open), ("꽃 검색에서 오타도 찾아 주기", "Find flowers even with typos", .open),
            ("단골 할인 안내 넣기", "Add a note about the regulars' discount", .open),
            ("가게 전경 사진 새로 올리기", "Upload a new storefront photo", .failed("새로 찍은 사진이 아직 없어요", "There is no new photo yet"))]),
        (26, "in_progress", [("영수증에 사업자 번호 넣기", "Put the business number on receipts", .doing(triage))]),
        (41, "in_progress", [("화환 주문 받는 화면 만들기", "Build a wreath order page", .doing(reply)), ("화환 리본 글 미리 보기", "Preview the wreath ribbon text", .assigned(reply))]),
        (55, "assigned", [("졸업식 꽃다발 묶음 만들기", "Make a graduation bouquet set", .open), ("졸업식 날짜별 예약 받기", "Take bookings by graduation date", .held(Hold(by: "after", after: reply))), ("예약 확인 글 다듬기", "Polish the booking confirmation", .open)]),
        (74, "in_progress", [
            ("꽃 관리법 글 다섯 편 쓰기", "Write five flower care guides", .doing(faq)), ("관리법에 물 주는 날 표 넣기", "Add a watering table to the guides", .held(Hold(ko: "사진부터 고르고", en: "After the photos are picked", doing: faq))),
            ("관리법을 주문 완료 화면에 잇기", "Link the guides from the order page", .open), ("관리법 글 사진 고르기", "Pick photos for the guides", .done()), ("관리법 글 맞춤법 보기", "Proofread the guides", .open)]),
        (98, "in_progress", [("지난달 매출 표로 정리하기", "Put last month's sales in a table", .done()), ("많이 팔린 꽃 열 가지 뽑기", "List the ten best sellers", .doing(triage))]),
        (130, "reported", [("배달 지역에 옆 동네 더하기", "Add the next neighborhood to deliveries", .done()), ("먼 지역 배달비 고치기", "Correct the long-distance delivery fee", .done()), ("배달 지도 색 바꾸기", "Change the delivery map colors", .wrapping(triage))]),
        (185, "in_progress", [
            ("회원 가입 단계 줄이기", "Shorten sign-up", .done()), ("비밀번호 찾기 글 쉽게 쓰기", "Simplify the password help text", .done()), ("생일 꽃 알림 넣기", "Add birthday flower reminders", .working(reply)),
            ("적립금 화면 숫자 맞추기", "Fix the numbers on the points page", .doing(reply)), ("탈퇴한 회원 정보 지우기", "Delete data of closed accounts", .done()),
            ("회원 등급 이름 다시 짓기", "Rename the member levels", .failed("새 이름을 아직 정하지 않으셨어요", "You haven't chosen the new names yet"))]),
        (240, "in_progress", [("꽃병 상품 설명 채우기", "Fill in the vase descriptions", .held(Hold(ko: "새 꽃병이 들어온 뒤에", en: "After the new vases arrive")))]),
        (310, "in_progress", [("문의 답장 말투 맞추기", "Match the tone of support replies", .done()), ("자주 묻는 질문 순서 바꾸기", "Reorder the common questions", .open)]),
        (420, "in_progress", [
            ("꽃 구독 안내 화면 만들기", "Build a flower subscription page", .done()), ("구독 쉬기 단추 넣기", "Add a pause button to subscriptions", .held(Hold())),
            ("구독 요일 바꾸기", "Let people change the subscription day", .open), ("구독 결제 실패 알리기", "Tell people when a subscription payment fails", .open)]),
        (560, "in_progress", [("가게 여는 시간 고치기", "Correct the opening hours", .done()), ("쉬는 날 달력에 표시하기", "Mark days off on the calendar", .held(Hold(by: "until", ko: "내년 쉬는 날이 정해지면", en: "Once next year's days off are set", days: 5, dated: true))), ("명절 배달 마감 알리기", "Announce the holiday delivery cutoff", .held(Hold(by: "until", ko: "배달 회사 공지를 보고", en: "After the courier posts its notice", days: 2)))]),
        (720, "in_progress", [
            ("어린이 꽃꽂이 수업 안내하기", "Announce the kids' flower class", .done()), ("수업 신청 받기", "Take class sign-ups", .done()), ("준비물 목록 쓰기", "Write the supply list", .done()),
            ("수업 사진 모아 보기", "Make a class photo page", .open), ("수업 후기 받기", "Collect class reviews", .held(Hold(by: "wait", ko: "첫 수업이 끝나야 받을 수 있어요", en: "The first class has to finish first"))), ("대기 인원 받기", "Take a waiting list", .open),
            ("선생님 소개 쓰기", "Write the teacher's introduction", .done())]),
        (1500, "in_progress", [("영어 주문 화면 만들기", "Make the order page in English", .doing(triage)), ("해외 카드 결제 확인하기", "Check payments with foreign cards", .held(Hold(ko: "영어 화면부터", en: "English page first", blocked: ("시험해 볼 해외 카드가 없어요", "There is no foreign card to test with"))))]),
    ]
    static let mix: [Task] = [
        ("카드 문구 글자 수 늘리기", "Allow longer card messages", .done("마흔 자까지 들어가요", "Up to 40 characters now fit")),
        ("픽업 알림 문자 보내기", "Send pickup text messages", .blocked(triage, "문자 보내는 계정이 아직 없어요", "There is no texting account yet")),
        ("배달 시간 안내 다시 쓰기", "Rewrite the delivery time note", .held(Hold(ko: "명절 지나고", en: "After the holidays"))),
        ("주문서에 리본 색 넣기", "Add ribbon colors to the order form", .doing(reply))]
    /// 막혔다는 보고에 어느 일인지 적혀 있지 않다.
    static let loose: [Task] = [
        ("꽃 시장 새벽 시세 가져오기", "Fetch early market prices", .working(faq)), ("시세가 오르면 알려 주기", "Alert me when prices rise", .working(faq)), ("시세 표 모양 잡기", "Lay out the price table", .done())]
    /// PM 이 일마다의 답 없이 끝낸 요청.
    static let told: [Task] = [("포장지 재고 세기", "Count the wrapping paper", .open), ("리본 새로 주문하기", "Order new ribbons", .open), ("포장대 정리하기", "Tidy the wrapping table", .open)]
    /// 일부가 끝난 채 취소한 요청.
    static let dropped: [Task] = [
        ("꽃말 달력 글 모으기", "Collect the flower meanings", .done("열두 달 치를 모았어요", "All twelve months collected")), ("꽃말 달력 만들기", "Make the flower meaning calendar", .open), ("달력 인쇄 맡기기", "Send the calendar to print", .open)]

    func add(to seed: inout SampleSecretaryWorkspace.Seed, now: Date, language: AppLanguage) {
        let en = language == .en
        func at(_ minutesAgo: Double) -> String { SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60)) }
        func t(_ ko: String, _ english: String) -> String { en ? english : ko }

        // '하는 중'은 그 팀원이 지금 일할 때만 보인다.
        var members = seed.state["members"] as? [Object] ?? []
        let busy = Set([Self.reply, Self.triage, Self.faq]), names = Dictionary(members.map { ($0["id"] as? String ?? "", $0["name"] as? String ?? "") }, uniquingKeysWith: { first, _ in first })
        for index in members.indices where busy.contains(members[index]["id"] as? String ?? "") {
            members[index]["status"] = "working"
            members[index]["now"] = t("맡은 일을 하나씩 고치는 중", "Working through the list")
            members[index]["nowAt"] = at(Double(index))
        }
        seed.state["members"] = members

        var lines = (blocked: 0, going: 0, held: 0)
        func request(_ id: String, ago: Double, stage: String, tasks: [Task], closeNote: String? = nil) -> Object {
            let words = tasks.map { t($0.ko, $0.en) }, closed = ["done", "dropped"].contains(stage)
            var doers: [String] = []
            for who in tasks.compactMap(\.state.who) where !doers.contains(who) { doers.append(who) }
            if doers.isEmpty, stage != "accepted" { doers = [Self.faq] }
            func person(_ id: String) -> Object { ["id": id, "name": names[id] ?? id] }
            func block(_ why: String, by who: String, minutes: Double) -> Object { ["why": why, "at": at(minutes), "by": names[who] ?? who] }
            func hold(_ value: Hold, minutes: Double) -> Object {
                var row: Object = ["by": value.by, "since": at(minutes)]
                if let ko = value.ko, let english = value.en { row["text"] = t(ko, english) }
                if let after = value.after { row["after"] = names[after] ?? after }
                if let days = value.days { row["until"] = value.dated ? String(at(-days * 24 * 60).prefix(10)) : at(-days * 24 * 60) }
                if let why = value.blocked { row["blocked"] = block(t(why.ko, why.en), by: Self.triage, minutes: minutes + 20) }
                return row
            }
            var value: Object = [
                "id": id, "projectId": SampleSecretaryWorkspace.projectID, "sourceMessageIds": [String](), "secretaryId": SampleSecretaryWorkspace.secretaryID, "pmId": SampleSecretaryWorkspace.pmID,
                "summary": words.joined(separator: t(" 및 ", " and ")), "quote": words.joined(separator: ". "), "note": NSNull(), "stage": stage, "stageAt": at(ago * 0.8), "createdAt": at(ago),
                "updatedAt": at(min(ago, 2)), "closedAt": closed ? at(ago * 0.8) : NSNull(), "closeNote": closeNote ?? NSNull(), "recordMessageId": NSNull(),
                "links": doers.map { ["deliveryId": "dl_\(id)_\($0)", "memberId": $0, "memberName": names[$0] ?? $0, "createdAt": at(ago * 0.8), "delivered": stage != "assigned",
                                      "reportedKind": NSNull(), "reportedAt": NSNull(), "reportMessageId": NSNull()] as Object },
            ]
            if !closed {
                if id == Self.looseID { lines.blocked += 1 }
                for task in tasks { switch task.state { case .blocked, .failed: lines.blocked += 1; case .held: lines.held += 1; case .done: break; default: lines.going += 1 } }
            }
            guard tasks.count > 1 else {
                if self != .old, case .held(let why) = tasks[0].state { value["hold"] = hold(why, minutes: ago * 0.2) }
                return value
            }
            if self != .old {
                value["tasks"] = tasks.enumerated().map { index, task -> Object in
                    var row: Object = ["id": Self.itemID(id, index + 1), "n": index + 1, "text": words[index], "state": task.state.name, "askedAt": at(ago)]
                    let ended = closed ? ago * 0.8 : ago * 0.1 + Double(index)
                    if let who = task.state.who { row["members"] = [person(who)] }
                    switch task.state {
                    case .open: row["step"] = stage == "in_progress" ? "accepted" : stage
                        if stage == "assigned" { row["members"] = [person(doers[0])] }
                    case .assigned: row["step"] = "assigned"
                    case .working: row["step"] = "in_progress"
                    case .wrapping: row["step"] = "reported"
                    case .doing(let who): row["step"] = "in_progress"; row["doing"] = [person(who)]
                    case .done(let ko, let english):
                        row["endedAt"] = at(ended); row["members"] = [person(doers[0])]
                        if let ko, let english { row["note"] = t(ko, english) }
                    case .failed(let ko, let english): row["endedAt"] = at(ended); row["members"] = [person(doers[0])]; row["why"] = t(ko, english)
                        row["blocked"] = block(t(ko, english), by: doers[0], minutes: ended)
                    case .blocked(let who, let ko, let english): row["step"] = "in_progress"; row["blocked"] = block(t(ko, english), by: who, minutes: ago * 0.2)
                    case .held(let why): row["step"] = "accepted"; row["hold"] = hold(why, minutes: ago * 0.25)
                        if let who = why.doing { row["doing"] = [person(who)] }
                    }
                    if closed, task.state.name == "open" { row["step"] = nil; row["endedAt"] = at(ended); if stage == "dropped" { row["cancelled"] = true } }
                    return row
                }
                if id == Self.looseID, let closeNote {
                    var row = block(closeNote, by: Self.faq, minutes: ago * 0.3)
                    row["taskIds"] = tasks.indices.filter { tasks[$0].state.name == "open" }.map { Self.itemID(id, $0 + 1) }
                    value["looseBlocks"] = [row]
                }
            }
            guard self != .plain else { return value }
            let states = tasks.map(\.state.name)
            value["itemCounts"] = ["total": tasks.count, "done": states.filter { $0 == "done" }.count, "notDone": states.filter { $0 == "not_done" }.count, "open": states.filter { $0 == "open" }.count] as Object
            value["openItemNames"] = Array(zip(words, states).filter { $0.1 == "open" }.map(\.0).prefix(3))
            var failed: [Object] = []
            let items = tasks.enumerated().map { index, task -> Object in
                var row: Object = ["id": Self.itemID(id, index + 1), "n": index + 1, "text": words[index], "quote": words[index], "sourceKind": "message", "sourceId": "", "state": states[index],
                                   "members": [(task.state.who ?? doers.first).flatMap { names[$0] } ?? ""]]
                if case .failed(let ko, let english) = task.state { row["note"] = t(ko, english); failed.append(["text": words[index], "note": t(ko, english)]) }
                if case .done(.some(let ko), .some(let english)) = task.state { row["note"] = t(ko, english) }
                if states[index] != "open" { row["via"] = "worker" }
                return row
            }
            value["notDoneItems"] = failed
            seed.requestItems[id] = ["items": items, "skipped": [Any](), "texts": [Any]()]
            return value
        }
        var open = [request(Self.mixedID, ago: 31, stage: "in_progress", tasks: Self.mix)], closed: [Object] = []
        if self != .mixed {
            open += Self.requests.enumerated().map { request(Self.requestID($0.offset + 1), ago: $0.element.ago, stage: $0.element.stage, tasks: $0.element.tasks) }
            open.append(request(Self.looseID, ago: 88, stage: "blocked", tasks: Self.loose,
                                closeNote: t("꽃 시장 사이트에 로그인해야 시세를 볼 수 있어요. 계정을 만들어 주세요", "The market site only shows prices after signing in. Please create an account")))
            closed = [request(Self.toldID, ago: 20, stage: "done", tasks: Self.told, closeNote: t("포장 자리를 모두 정리했어요", "The wrapping area is all set")),
                      request(Self.droppedID, ago: 300, stage: "dropped", tasks: Self.dropped, closeNote: t("올해는 달력을 만들지 않기로 했어요", "No calendar this year"))]
        }
        seed.requests = ["open": open, "closed": closed]
        if var record = seed.state["project"] as? Object, var secretary = record["secretary"] as? Object {
            var summary: Object = ["open": open.count, "blocked": open.filter { $0["stage"] as? String == "blocked" }.count, "updatedAt": at(2)]
            if self != .old { summary["lines"] = ["blocked": lines.blocked, "going": lines.going, "held": lines.held] as Object }
            secretary["requests"] = summary
            record["secretary"] = secretary
            seed.state["project"] = record
        }
    }
}
#endif
