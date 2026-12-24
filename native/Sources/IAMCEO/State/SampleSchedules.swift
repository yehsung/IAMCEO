import Foundation

/// 0.4.0(G2 7절): 샘플의 예약. 시각은 늘 '지금'에서 셈하고, 켜고 끄기·시각·지우기는 기억만 바꾼다(SampleServer 가 부른다).
/// 샘플에서 비서에게 말해도 새 예약은 생기지 않는다. 비서의 답도 예약했다고 말하지 않는다.
enum SampleSchedules {
    typealias Object = [String: Any]
    static let hqID = "hq"

    /// `--schedules none|many|missed`(화면 견본). 없으면 보통이다.
    enum Kind: String { case none, normal, many, missed }

    static func rows(now: Date, language: AppLanguage, kind: Kind, assistant: Bool, promises: Bool = false, zone: TimeZone = .current) -> [Object] {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        let day: TimeInterval = 86_400
        func date(_ ago: TimeInterval) -> String {
            let parts = Calendar.schedule(zone).dateComponents([.year, .month, .day], from: now.addingTimeInterval(-ago))
            return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
        }
        func row(_ id: String, _ project: String, _ when: ScheduleWhen, title: String, quote: String, state: String = "active", ago: TimeInterval = 2 * 86_400) -> Object {
            var value: Object = [
                "id": id, "projectId": project, "title": title, "quote": quote, "sourceMessageId": "sa-a1", "timeZone": zone.identifier, "state": state,
                "revision": 1, "createdAt": SampleServer.timestamp(now.addingTimeInterval(-ago)), "updatedAt": SampleServer.timestamp(now.addingTimeInterval(-ago)),
            ]
            write(when, to: &value)
            // 멈춘 것은 서버처럼 멈출 때의 다음 시각을 그대로 둔다(지난 날짜일 수 있다).
            value["nextAt"] = state == "missed" ? NSNull() : next(when, zone: zone, now: state == "paused" ? now.addingTimeInterval(-ago) : now)
            return value
        }
        guard kind != .none else { return [] }
        var rows = [row("sch-hq", hqID, ScheduleWhen(repeat: .daily, time: "09:00"), title: t("AI 소식", "AI news"),
                        quote: t("매일 아침 9시에 AI 소식 세 가지 찾아 줘", "Every day at 9 AM, find three AI news stories"))]
        guard assistant else { return rows }
        let project = SampleSecretaryWorkspace.projectID
        rows += [
            row("sch-once", project, ScheduleWhen(repeat: .once, date: date(-day), time: "09:00"), title: t("남은 일 정리", "What's left"),
                quote: t("내일 아침 9시에 남은 일 정리해 줘", "Tomorrow at 9 AM, sum up what's left"), ago: 3600),
            row("sch-week", project, ScheduleWhen(repeat: .weekly, weekdays: [1], time: "10:00"), title: t("지난주 한 일", "Last week"),
                quote: t("매주 월요일 10시에 지난주 한 일 알려 줘", "Every Monday at 10, tell me what got done last week")),
            row("sch-evening", project, ScheduleWhen(repeat: .daily, time: "19:00"), title: t("오늘 끝난 일", "Finished today"),
                quote: t("매일 저녁 7시에 오늘 끝난 일 알려 줘", "Every day at 7 PM, tell me what was finished today"), state: "paused"),
        ]
        if promises {
            var reminder = row("sch-promise", project, ScheduleWhen(repeat: .once, date: date(-3 * day), time: "09:00"), title: t("환불 안내문 확인", "Check the refund notice"),
                               quote: t("환불 안내문은 내가 사흘 뒤까지 확인할게", "I'll check the refund notice within three days"), ago: 1800)
            reminder["reminder"] = true
            rows.append(reminder)
        }
        if kind == .missed {
            var missed = row("sch-missed", project, ScheduleWhen(repeat: .once, date: date(day), time: "08:00"), title: t("환불 문의 정리", "Refund tickets"),
                             quote: t("내일 아침 8시에 환불 문의 정리해 줘", "Tomorrow at 8 AM, sort the refund tickets"), state: "missed")
            missed["lastRun"] = ["dueAt": next(ScheduleWhen(repeat: .once, date: date(day), time: "08:00"), zone: zone, now: .distantPast), "at": SampleServer.timestamp(now), "outcome": "missed"] as Object
            rows.append(missed)
        }
        if kind == .many {
            for index in 1...12 {
                rows.append(row("sch-many\(index)", project, ScheduleWhen(repeat: .monthly, monthDay: index * 2, time: String(format: "%02d:30", 7 + index)), title: t("월 점검", "Monthly check"),
                                quote: t("매달 \(index * 2)일에 문의가 가장 많았던 주제와 그 까닭을 표로 모으고, 지난달과 달라진 점을 함께 알려 줘",
                                         "On day \(index * 2) of each month, put the busiest ticket topics in a table and tell me what changed from last month")))
            }
        }
        return rows
    }

    private static func next(_ when: ScheduleWhen, zone: TimeZone, now: Date) -> Any { when.next(after: now, zone: zone).map { SampleServer.timestamp($0) } ?? NSNull() }
    private static func write(_ when: ScheduleWhen, to row: inout Object) {
        row["repeat"] = when.repeat.rawValue; row["time"] = when.time
        row["date"] = when.date; row["weekdays"] = when.weekdays; row["monthDay"] = when.monthDay
    }
    private static func when(_ row: Object) -> ScheduleWhen {
        ScheduleWhen(repeat: (row["repeat"] as? String).flatMap(ScheduleRepeat.init(rawValue:)) ?? .unknown, date: row["date"] as? String,
                     weekdays: row["weekdays"] as? [Int], monthDay: row["monthDay"] as? Int, time: row["time"] as? String ?? "")
    }

    /// 서버의 차례: 놓친 것, 다음 시각이 가까운 것, 멈춘 것. 끝났거나 지운 것은 뺀다.
    static func list(_ rows: [Object], projectID: String? = nil) -> [Object] {
        let order = ["missed": 0, "active": 1, "paused": 2]
        func key(_ row: Object) -> (Int, String) { (order[row["state"] as? String ?? ""] ?? 3, row["nextAt"] as? String ?? "") }
        return rows.filter { key($0).0 < 3 && (projectID == nil || $0["projectId"] as? String == projectID) }.sorted { key($0) < key($1) }
    }
    /// Project.schedules. 예약을 만든 적이 없으면 nil.
    static func summary(_ rows: [Object], projectID: String) -> Object? {
        let own = rows.filter { $0["projectId"] as? String == projectID }
        guard !own.isEmpty else { return nil }
        func count(_ state: String) -> [Object] { own.filter { $0["state"] as? String == state } }
        return ["active": count("active").count, "missed": count("missed").count, "nextAt": count("active").compactMap { $0["nextAt"] as? String }.min() ?? NSNull(),
                "revision": own.reduce(0) { $0 + ($1["revision"] as? Int ?? 0) }]
    }

    /// PATCH /api/schedules/:id. 서버와 같은 규칙이다. 거절이면 그 코드를 돌려준다.
    static func patch(_ row: inout Object, input: Object, now: Date) -> String? {
        let before = row["state"] as? String ?? ""
        guard row["revision"] as? Int == input["expectedRevision"] as? Int, ["active", "paused", "missed"].contains(before) else { return "schedule_changed" }
        let state = input["state"] as? String ?? (before == "paused" ? "paused" : "active")
        let zone = (row["timeZone"] as? String).flatMap(TimeZone.init(identifier:)) ?? .current
        let time = (input["when"] as? Object).map(when)
        if time == nil, before == "missed" { return "schedule_past" }
        // 멈출 때는 다음 시각을 그대로 둔다.
        if time != nil || state == "active" {
            let following = next(time ?? when(row), zone: zone, now: now)
            if following is NSNull { return "schedule_past" }
            row["nextAt"] = following
        }
        if let time { write(time, to: &row) }
        row["state"] = state; row["revision"] = (row["revision"] as? Int ?? 0) + 1; row["updatedAt"] = SampleServer.timestamp(now)
        return nil
    }
}
