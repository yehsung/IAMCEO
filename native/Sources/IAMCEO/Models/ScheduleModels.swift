import Foundation

// 0.4.0 예약의 모델. 서버 shared/v040.ts 의 Schedule·ScheduleList·ScheduleResult·ProjectSchedules·MessageScheduled 와 같은 모양이다.
// 목록은 줄마다 너그럽게 읽는다: id 가 없는 줄만 버리고, 모르는 칸과 값은 나머지 줄에 번지지 않는다. 옛 서버는 이 칸들이 없다.

private struct ScheduleKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 되풀이. 모르는 규칙이면 화면은 다음 시각만 보이고 시각을 고치지 못한다.
enum ScheduleRepeat: String, SafeStringEnum {
    case once, daily, weekdays, weekly, monthly, unknown
}
/// 모르는 상태의 줄은 그리지 않는다.
enum ScheduleState: String, SafeStringEnum {
    case active, paused, missed, done, removed, unknown
}
/// 켜져 있지만 지금은 돌지 않는 까닭.
enum ScheduleWaiting: String, SafeStringEnum {
    case archived, unknown
    case runnerOff = "runner_off"
    case secretaryOff = "secretary_off"
}
enum ScheduleOutcome: String, SafeStringEnum {
    case sent, missed, skipped, unknown
}

/// 마지막으로 돈 것.
struct ScheduleRun: Codable, Sendable, Equatable {
    var dueAt = ""
    var at = ""
    var outcome = ScheduleOutcome.unknown
    var messageId: String? = nil
}
extension ScheduleRun {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        dueAt = c.lenient(String.self, forKey: ScheduleKey("dueAt")) ?? ""
        at = c.lenient(String.self, forKey: ScheduleKey("at")) ?? ""
        outcome = c.lenient(ScheduleOutcome.self, forKey: ScheduleKey("outcome")) ?? .unknown
        messageId = c.lenient(String.self, forKey: ScheduleKey("messageId"))
    }
}

struct Schedule: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var projectId = ""
    /// AI 가 붙인 짧은 이름. 화면에는 쓰지 않는다.
    var title = ""
    /// 대표가 한 말 그대로. 화면은 이것을 보인다.
    var quote = ""
    var sourceMessageId = ""
    var `repeat` = ScheduleRepeat.unknown
    /// once: YYYY-MM-DD
    var date: String? = nil
    /// weekly: 1~7, 월요일이 1.
    var weekdays: [Int]? = nil
    /// monthly: 1~31. 그 날이 없는 달은 마지막 날이다.
    var monthDay: Int? = nil
    /// 예약한 시간대(timeZone)의 HH:MM.
    var time = ""
    var timeZone = ""
    /// 다음 시각(ISO). 놓쳤거나 끝났거나 지웠으면 nil.
    var nextAt: String? = nil
    var state = ScheduleState.unknown
    var revision = 0
    var waiting: ScheduleWaiting? = nil
    var lastRun: ScheduleRun? = nil
    /// 대표가 스스로 하겠다고 한 일을 알리기만 하는 예약이다. 때가 되어도 일을 시키지 않는다.
    var reminder = false
    var createdAt = ""
    var updatedAt = ""
}
extension Schedule {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        id = try c.decode(String.self, forKey: ScheduleKey("id"))
        projectId = c.lenient(String.self, forKey: ScheduleKey("projectId")) ?? ""
        title = c.lenient(String.self, forKey: ScheduleKey("title")) ?? ""
        quote = c.lenient(String.self, forKey: ScheduleKey("quote")) ?? ""
        sourceMessageId = c.lenient(String.self, forKey: ScheduleKey("sourceMessageId")) ?? ""
        `repeat` = c.lenient(ScheduleRepeat.self, forKey: ScheduleKey("repeat")) ?? .unknown
        date = c.lenient(String.self, forKey: ScheduleKey("date"))
        weekdays = c.lenient([Int].self, forKey: ScheduleKey("weekdays"))
        monthDay = c.lenient(Int.self, forKey: ScheduleKey("monthDay"))
        time = c.lenient(String.self, forKey: ScheduleKey("time")) ?? ""
        timeZone = c.lenient(String.self, forKey: ScheduleKey("timeZone")) ?? ""
        nextAt = c.lenient(String.self, forKey: ScheduleKey("nextAt"))
        state = c.lenient(ScheduleState.self, forKey: ScheduleKey("state")) ?? .unknown
        revision = c.lenient(Int.self, forKey: ScheduleKey("revision")) ?? 0
        waiting = c.lenient(ScheduleWaiting.self, forKey: ScheduleKey("waiting"))
        lastRun = c.lenient(ScheduleRun.self, forKey: ScheduleKey("lastRun"))
        reminder = c.lenient(Bool.self, forKey: ScheduleKey("reminder")) ?? false
        createdAt = c.lenient(String.self, forKey: ScheduleKey("createdAt")) ?? ""
        updatedAt = c.lenient(String.self, forKey: ScheduleKey("updatedAt")) ?? ""
    }
}

/// GET /api/projects/:id/schedules 와 GET /api/schedules. 차례는 서버가 정한 그대로다.
struct ScheduleList: Decodable, Sendable, Equatable {
    var schedules: [Schedule]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        // 목록 칸이 아예 없으면 '예약이 없다'가 아니라 읽지 못한 것이다.
        schedules = try c.requiredLossyArray(Schedule.self, forKey: ScheduleKey("schedules"))
    }
}
/// PATCH·DELETE /api/schedules/:id 의 답. 409 schedule_changed 의 몸에도 지금 예약이 이 모양으로 온다.
struct ScheduleResult: Decodable, Sendable, Equatable {
    var schedule: Schedule
}
extension APIError {
    /// 409 schedule_changed: 다른 곳에서 먼저 바뀐 지금의 예약.
    var changedSchedule: Schedule? {
        guard code == "schedule_changed", let body else { return nil }
        return (try? JSONDecoder().decode(ScheduleResult.self, from: body))?.schedule
    }
}

/// 시각을 통째로 바꾼다. 시간대는 바뀌지 않는다.
struct ScheduleWhen: Encodable, Sendable, Equatable {
    var `repeat`: ScheduleRepeat
    var date: String? = nil
    var weekdays: [Int]? = nil
    var monthDay: Int? = nil
    var time: String
}
/// PATCH /api/schedules/:id 몸. state 는 active 와 paused 만 받는다.
struct SchedulePatchRequest: Encodable, Sendable, Equatable {
    var expectedRevision: Int
    var state: ScheduleState? = nil
    var when: ScheduleWhen? = nil
}

/// Project.schedules: 예약을 한 번이라도 만든 프로젝트에만 있다. revision 이 바뀌면 목록을 다시 읽는다.
struct ProjectSchedules: Codable, Sendable, Equatable {
    var active = 0
    var missed = 0
    var nextAt: String? = nil
    var revision = 0
}
extension ProjectSchedules {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        active = c.lenient(Int.self, forKey: ScheduleKey("active")) ?? 0
        missed = c.lenient(Int.self, forKey: ScheduleKey("missed")) ?? 0
        nextAt = c.lenient(String.self, forKey: ScheduleKey("nextAt"))
        revision = c.lenient(Int.self, forKey: ScheduleKey("revision")) ?? 0
    }
}
/// Message.scheduled: 예약한 시각에 서버가 넣은 대표 글에만 있다.
struct MessageScheduled: Codable, Sendable, Equatable {
    var scheduleId = ""
    var title = ""
    var dueAt = ""
}
extension MessageScheduled {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        scheduleId = try c.decode(String.self, forKey: ScheduleKey("scheduleId"))
        title = c.lenient(String.self, forKey: ScheduleKey("title")) ?? ""
        dueAt = c.lenient(String.self, forKey: ScheduleKey("dueAt")) ?? ""
    }
}
/// Project.hqSecretary·ProjectSummary.hqSecretary: 비서처럼 쓰는 본사에만 있다. 본사 AI 가 아직 없으면 memberId 가 없다.
struct HqSecretary: Codable, Sendable, Equatable {
    var memberId: String? = nil
    var character: String? = nil
}
extension HqSecretary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ScheduleKey.self)
        memberId = c.lenient(String.self, forKey: ScheduleKey("memberId"))
        character = c.lenient(String.self, forKey: ScheduleKey("character"))
    }
}
