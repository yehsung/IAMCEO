#if DEBUG
import Foundation

/// 0.5.1 화면 견본: 한 번에 여러 일을 시킨 요청이 많이 쌓인 진행 중 목록. 진행 중 요청 16개(대부분 2~8가지, 둘은 하나씩)와 막힌 요청 하나다.
/// `--demo --tour --plain --screen chat --show aing --many-tasks`(iPhone), `--demo --tour --plain --panel aing --many-tasks`(Mac 비서 칸)
/// `--many-tasks plain` 은 자세한 목록(GET …/items)이 없는 서버처럼, `--many-tasks old` 는 일을 나눠 싣지 않는 옛 서버처럼 보인다.
/// 글은 모두 지어낸 작은 꽃집 이야기다.
enum SampleManyTasks: String {
    typealias Object = [String: Any]
    case full, plain, old

    static let launch: SampleManyTasks? = {
        guard LaunchOptions.demo, LaunchOptions.arguments.contains("--many-tasks") else { return nil }
        return LaunchOptions.value(after: "--many-tasks").flatMap(Self.init(rawValue:)) ?? .full
    }()

    static let blockedID = "rq_many_blocked"
    static func requestID(_ index: Int) -> String { "rq_many\(index)" }

    enum State { case open, doing(String), done, failed(String, String) }
    typealias Task = (ko: String, en: String, state: State)
    private static let reply = "m-reply", triage = "m-triage", faq = "m-faq"

    /// 요청마다 맡긴 지 몇 분, 단계, 시킨 일. 앞의 것이 새것이다.
    static let requests: [(ago: Double, stage: String, tasks: [Task])] = [
        (3, "accepted", [("장미 묶음 사진 바꾸기", "Replace the rose bundle photos", .open), ("화분 가격표 고치기", "Fix the potted plant price list", .open)]),
        (9, "in_progress", [
            ("주문서에 리본 색 고르는 칸 넣기", "Add a ribbon color choice to the order form", .doing(reply)), ("카드 문구 글자 수 늘리기", "Allow longer card messages", .done),
            ("배달 시간 안내 다시 쓰기", "Rewrite the delivery time note", .open),
            ("픽업 알림 문자 보내기", "Send pickup text messages", .failed("문자 보내는 계정이 아직 없어요", "There is no texting account yet"))]),
        (17, "in_progress", [
            ("첫 화면 배너를 겨울 꽃으로 바꾸기", "Switch the home banner to winter flowers", .done), ("배너 글자 크게 하기", "Make the banner text larger", .done),
            ("이번 주 꽃 소개 글 쓰기", "Write this week's flower story", .doing(faq)), ("꽃 이름 옆에 꽃말 넣기", "Show flower meanings next to the names", .open),
            ("품절된 꽃 맨 뒤로 보내기", "Move sold-out flowers to the end", .open), ("꽃 검색에서 오타도 찾아 주기", "Find flowers even with typos", .open),
            ("단골 할인 안내 넣기", "Add a note about the regulars' discount", .open),
            ("가게 전경 사진 새로 올리기", "Upload a new storefront photo", .failed("새로 찍은 사진이 아직 없어요", "There is no new photo yet"))]),
        (26, "in_progress", [("영수증에 사업자 번호 넣기", "Put the business number on receipts", .doing(triage))]),
        (41, "in_progress", [("화환 주문 받는 화면 만들기", "Build a wreath order page", .doing(reply)), ("화환 리본 글 미리 보기", "Preview the wreath ribbon text", .open)]),
        (55, "assigned", [("졸업식 꽃다발 묶음 만들기", "Make a graduation bouquet set", .open), ("졸업식 날짜별 예약 받기", "Take bookings by graduation date", .open), ("예약 확인 글 다듬기", "Polish the booking confirmation", .open)]),
        (74, "in_progress", [
            ("꽃 관리법 글 다섯 편 쓰기", "Write five flower care guides", .doing(faq)), ("관리법에 물 주는 날 표 넣기", "Add a watering table to the guides", .doing(faq)),
            ("관리법을 주문 완료 화면에 잇기", "Link the guides from the order page", .open), ("관리법 글 사진 고르기", "Pick photos for the guides", .done), ("관리법 글 맞춤법 보기", "Proofread the guides", .open)]),
        (98, "in_progress", [("지난달 매출 표로 정리하기", "Put last month's sales in a table", .done), ("많이 팔린 꽃 열 가지 뽑기", "List the ten best sellers", .doing(triage))]),
        (130, "reported", [("배달 지역에 옆 동네 더하기", "Add the next neighborhood to deliveries", .done), ("먼 지역 배달비 고치기", "Correct the long-distance delivery fee", .done), ("배달 지도 색 바꾸기", "Change the delivery map colors", .done)]),
        (185, "in_progress", [
            ("회원 가입 단계 줄이기", "Shorten sign-up", .done), ("비밀번호 찾기 글 쉽게 쓰기", "Simplify the password help text", .done), ("생일 꽃 알림 넣기", "Add birthday flower reminders", .open),
            ("적립금 화면 숫자 맞추기", "Fix the numbers on the points page", .doing(reply)), ("탈퇴한 회원 정보 지우기", "Delete data of closed accounts", .done),
            ("회원 등급 이름 다시 짓기", "Rename the member levels", .failed("새 이름을 아직 정하지 않으셨어요", "You haven't chosen the new names yet"))]),
        (240, "in_progress", [("꽃병 상품 설명 채우기", "Fill in the vase descriptions", .open)]),
        (310, "in_progress", [("문의 답장 말투 맞추기", "Match the tone of support replies", .done), ("자주 묻는 질문 순서 바꾸기", "Reorder the common questions", .open)]),
        (420, "in_progress", [
            ("꽃 구독 안내 화면 만들기", "Build a flower subscription page", .done), ("구독 쉬기 단추 넣기", "Add a pause button to subscriptions", .open),
            ("구독 요일 바꾸기", "Let people change the subscription day", .open), ("구독 결제 실패 알리기", "Tell people when a subscription payment fails", .open)]),
        (560, "in_progress", [("가게 여는 시간 고치기", "Correct the opening hours", .done), ("쉬는 날 달력에 표시하기", "Mark days off on the calendar", .open), ("명절 배달 마감 알리기", "Announce the holiday delivery cutoff", .open)]),
        (720, "in_progress", [
            ("어린이 꽃꽂이 수업 안내하기", "Announce the kids' flower class", .done), ("수업 신청 받기", "Take class sign-ups", .done), ("준비물 목록 쓰기", "Write the supply list", .done),
            ("수업 사진 모아 보기", "Make a class photo page", .open), ("수업 후기 받기", "Collect class reviews", .open), ("대기 인원 받기", "Take a waiting list", .open),
            ("선생님 소개 쓰기", "Write the teacher's introduction", .done)]),
        (1500, "in_progress", [("영어 주문 화면 만들기", "Make the order page in English", .doing(triage)), ("해외 카드 결제 확인하기", "Check payments with foreign cards", .open)]),
    ]
    static let blocked: [Task] = [
        ("꽃 시장 새벽 시세 가져오기", "Fetch early market prices", .open), ("시세가 오르면 알려 주기", "Alert me when prices rise", .open), ("시세 표 모양 잡기", "Lay out the price table", .done)]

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

        func request(_ id: String, ago: Double, stage: String, tasks: [Task], closeNote: String? = nil) -> Object {
            let words = tasks.map { t($0.ko, $0.en) }
            var doers: [String] = []
            for case .doing(let who) in tasks.map(\.state) where !doers.contains(who) { doers.append(who) }
            if doers.isEmpty, stage != "accepted" { doers = [Self.faq] }
            var value: Object = [
                "id": id, "projectId": SampleSecretaryWorkspace.projectID, "sourceMessageIds": [String](), "secretaryId": SampleSecretaryWorkspace.secretaryID, "pmId": SampleSecretaryWorkspace.pmID,
                "summary": words.joined(separator: t(" 및 ", " and ")), "quote": words.joined(separator: ". "), "note": NSNull(), "stage": stage, "stageAt": at(ago * 0.8), "createdAt": at(ago),
                "updatedAt": at(min(ago, 2)), "closedAt": NSNull(), "closeNote": closeNote ?? NSNull(), "recordMessageId": NSNull(),
                "links": doers.map { ["deliveryId": "dl_\(id)_\($0)", "memberId": $0, "memberName": names[$0] ?? $0, "createdAt": at(ago * 0.8), "delivered": stage != "assigned",
                                      "reportedKind": NSNull(), "reportedAt": NSNull(), "reportMessageId": NSNull()] as Object },
            ]
            guard tasks.count > 1 else { return value }
            func itemID(_ index: Int) -> String { "ri_\(id)_\(index + 1)" }
            if self != .old {
                value["tasks"] = tasks.enumerated().map { index, task -> Object in
                    var row: Object = ["id": itemID(index), "n": index + 1, "text": words[index], "state": Self.name(task.state)]
                    if case .doing(let who) = task.state { row["doing"] = [["id": who, "name": names[who] ?? who]] }
                    if case .failed(let ko, let english) = task.state { row["why"] = t(ko, english) }
                    return row
                }
            }
            guard self != .plain else { return value }
            let states = tasks.map { Self.name($0.state) }
            value["itemCounts"] = ["total": tasks.count, "done": states.filter { $0 == "done" }.count, "notDone": states.filter { $0 == "not_done" }.count, "open": states.filter { $0 == "open" }.count] as Object
            value["openItemNames"] = Array(zip(words, states).filter { $0.1 == "open" }.map(\.0).prefix(3))
            var failed: [Object] = []
            let items = tasks.enumerated().map { index, task -> Object in
                var row: Object = ["id": itemID(index), "n": index + 1, "text": words[index], "quote": words[index], "sourceKind": "message", "sourceId": "", "state": states[index],
                                   "members": [doers.first.flatMap { names[$0] } ?? ""]]
                if case .failed(let ko, let english) = task.state { row["note"] = t(ko, english); failed.append(["text": words[index], "note": t(ko, english)]) }
                if states[index] != "open" { row["via"] = "worker" }
                return row
            }
            value["notDoneItems"] = failed
            seed.requestItems[id] = ["items": items, "skipped": [Any](), "texts": [Any]()]
            return value
        }
        var open = Self.requests.enumerated().map { request(Self.requestID($0.offset + 1), ago: $0.element.ago, stage: $0.element.stage, tasks: $0.element.tasks) }
        open.append(request(Self.blockedID, ago: 88, stage: "blocked", tasks: Self.blocked,
                            closeNote: t("꽃 시장 사이트에 로그인해야 시세를 볼 수 있어요. 계정을 만들어 주세요", "The market site only shows prices after signing in. Please create an account")))
        seed.requests["open"] = open
        if var record = seed.state["project"] as? Object, var secretary = record["secretary"] as? Object {
            secretary["requests"] = ["open": open.count, "blocked": 1, "updatedAt": at(2)] as Object
            record["secretary"] = secretary
            seed.state["project"] = record
        }
    }

    private static func name(_ state: State) -> String {
        switch state { case .open, .doing: "open"; case .done: "done"; case .failed: "not_done" }
    }
}
#endif
