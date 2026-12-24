import Foundation
import Observation

// 0.4.0 예약 목록의 상태(G2 3-3). RequestBoardPanel 과 같은 방식이다: 서버·프로젝트가 맞을 때만 보이고, 요약 열쇠가 바뀌면 다시 읽고,
// 다시 읽는 동안 마지막 목록은 그대로 둔다. 아잉이 화면(한 프로젝트)과 Mac 설정(모든 프로젝트)이 저마다 하나씩 쓴다.
// 차례는 서버가 준 그대로다(놓친 것, 다음 시각이 가까운 것, 멈춘 것).

@MainActor @Observable final class SchedulePanel {
    /// 고치기의 끝. changed 는 다른 곳에서 먼저 바뀐 지금의 예약이다.
    enum Outcome: Equatable { case done, past, changed(Schedule), failed(String) }

    private(set) var list: [Schedule]?
    private(set) var error: String?
    /// 줄마다의 실패 까닭. 문제 줄 자리에 보인다.
    private(set) var issues: [String: String] = [:]
    /// 목록 위의 한 줄. 켜고 끄거나 고치려던 예약이 그 사이 시작했거나 지워지면 줄이 사라지므로 까닭을 여기 남긴다.
    private(set) var note: String?
    private(set) var owner: String?
    /// '멈춘 예약' 절에 있는 것. 켜고 끈 줄이 그 자리에서 튀지 않게 새로 읽을 때만 옮긴다.
    private var resting: Set<String> = []
    /// 눌렀지만 답을 아직 못 받은 켜고 끄기.
    private var wanted: [String: ScheduleState] = [:]
    /// 지운 것. 앞서 떠난 읽기가 늦게 와도 되살아나지 않게 지운 뒤에도 둔다.
    private var removed: Set<String> = []
    /// 화면을 열고 나서 켜고 끈 줄이 있다. 스스로 일으킨 다시 읽기로는 차례를 바꾸지 않는다.
    @ObservationIgnored private var holds = false
    @ObservationIgnored private var token = 0
    @ObservationIgnored private var syncedKey: String?

    // MARK: 보이기

    private var shown: [Schedule] {
        (list ?? []).filter { !removed.contains($0.id) && [.active, .paused, .missed].contains($0.state) }
    }
    /// 놓친 것과 켜진 것(서버 차례).
    var live: [Schedule] { shown.filter { !resting.contains($0.id) } }
    var paused: [Schedule] { shown.filter { resting.contains($0.id) } }
    /// 켜고 끄기의 지금 모습. 놓친 예약처럼 켜고 끌 것이 없으면 nil.
    func isOn(_ schedule: Schedule) -> Bool? {
        switch wanted[schedule.id] ?? schedule.state {
        case .active: true
        case .paused: false
        default: nil
        }
    }
    func row(_ id: String) -> Schedule? { list?.first { $0.id == id } }

    static func ownerKey(_ api: APIClient?, projectID: String?) -> String? { api.map { "\(ObjectIdentifier($0).hashValue)|\(projectID ?? "*")" } }
    /// 이 목록이 그 서버·프로젝트의 것인가. 프로젝트를 바꾼 직후에는 앞 프로젝트의 목록이 남아 있다.
    func showsList(for api: APIClient?, projectID: String?) -> Bool {
        list != nil && owner != nil && owner == Self.ownerKey(api, projectID: projectID)
    }

    // MARK: 읽기

    func reset() {
        token &+= 1
        list = nil; error = nil; issues = [:]; note = nil; resting = []; wanted = [:]; removed = []; holds = false; syncedKey = nil
    }

    /// projectID 가 nil 이면 모든 프로젝트의 목록이다. fresh 는 화면을 새로 열거나 당겨서 새로 고칠 때: 차례와 절을 서버의 것으로 맞춘다.
    func sync(_ api: APIClient?, projectID: String?, key: String, fresh: Bool = false) async {
        guard let api else { return }
        let next = Self.ownerKey(api, projectID: projectID)
        if next != owner { reset(); owner = next }
        guard fresh || key != syncedKey else { return }
        syncedKey = key
        token &+= 1
        let mine = token
        do {
            let result: ScheduleList
            if let projectID { result = try await api.schedules(projectID: projectID) } else { result = try await api.allSchedules() }
            guard mine == token else { return }
            settle(result.schedules, fresh: fresh)
            error = nil
        } catch let error where RequestBoardPanel.isCancellation(error) {
            if mine == token { syncedKey = nil }
        } catch {
            guard mine == token else { return }
            syncedKey = nil
            self.error = Self.reason(error) ?? ScheduleText.loadFailed
        }
    }

    private func settle(_ next: [Schedule], fresh: Bool) {
        // 고치는 사이에 떠난 읽기의 옛 값은 받지 않는다.
        let known = Dictionary((list ?? []).map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        let merged = next.map { row in known[row.id].flatMap { $0.revision > row.revision ? $0 : nil } ?? row }
        if fresh { holds = false; issues = [:]; note = nil }
        if holds, Set(known.keys) == Set(merged.map(\.id)) {
            let byID = Dictionary(merged.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            let kept = (list ?? []).compactMap { byID[$0.id] }
            if kept != list { list = kept }
            return
        }
        holds = false
        resting = Set(merged.filter { $0.state == .paused }.map(\.id))
        if merged != list { list = merged }
    }

    // MARK: 고치기

    /// 바로 바뀌어 보이고, 실패하면 되돌아가며 까닭이 줄에 남는다.
    func setOn(_ on: Bool, id: String, api: APIClient?) async -> Outcome {
        let state: ScheduleState = on ? .active : .paused
        guard wanted[id] == nil, let row = row(id), row.state != state else { return .done }
        wanted[id] = state; issues[id] = nil; note = nil
        let result = await patch(row, state: state, when: nil, api: api)
        wanted[id] = nil
        switch result {
        case .done: holds = true
        case .past: break
        case .changed(let now):
            if let ended = ScheduleText.ended(now) { note = ended } else if now.state != state { issues[id] = ScheduleText.changedElsewhere }
        case .failed(let reason): issues[id] = reason
        }
        return result
    }

    /// 시각을 통째로 바꾼다. 켜려다 온 고치기면 함께 켠다. 시각이 바뀌면 차례도 바뀌므로 다음 읽기가 줄을 옮긴다.
    func save(_ when: ScheduleWhen, for schedule: Schedule, resumes: Bool, api: APIClient?) async -> Outcome {
        let result = await patch(schedule, state: resumes ? .active : nil, when: when, api: api)
        if result == .done { holds = false; issues[schedule.id] = nil; note = nil }
        return result
    }

    /// 줄이 사라지며 고치기 창도 함께 닫히는 Mac 에서, 저장하지 못한 까닭을 목록 위에 남긴다.
    func leave(_ note: String) { self.note = note }

    private func patch(_ schedule: Schedule, state: ScheduleState?, when: ScheduleWhen?, api: APIClient?) async -> Outcome {
        guard let api else { return .failed(ScheduleText.saveFailed) }
        let mine = owner
        func accept(_ row: Schedule) {
            guard mine == owner, let index = list?.firstIndex(where: { $0.id == row.id }), let old = list?[index], old.revision <= row.revision else { return }
            list?[index] = row
        }
        do {
            accept(try await api.patchSchedule(id: schedule.id, request: SchedulePatchRequest(expectedRevision: schedule.revision, state: state, when: when)).schedule)
            return .done
        } catch {
            if let failure = error as? APIError {
                if let now = failure.changedSchedule { accept(now); return .changed(now) }
                if failure.code == "schedule_past" { return .past }
            }
            return .failed(Self.reason(error) ?? ScheduleText.saveFailed)
        }
    }

    /// 줄은 바로 사라지고, 지우지 못하면 까닭과 함께 돌아온다.
    @discardableResult func remove(_ id: String, api: APIClient?) -> Task<Bool, Never> {
        removed.insert(id); issues[id] = nil; note = nil
        let mine = owner
        return Task {
            var reason = ScheduleText.removeFailed
            do {
                if let api {
                    // 그 사이 시작한 예약은 지워지지 않는다. 지운 줄 알지 않게 말한다.
                    let row = try await api.deleteSchedule(id: id).schedule
                    if mine == owner, row.state == .done { note = ScheduleText.ended(row) }
                    return true
                }
            } catch { reason = Self.reason(error) ?? reason }
            if mine == owner { removed.remove(id); issues[id] = reason }
            return false
        }
    }

    /// 서버가 말한 까닭이나 연결 문제. 모르면 nil.
    private static func reason(_ error: Error) -> String? {
        if let failure = error as? APIError, !failure.message.isEmpty { return friendlyError(failure.message, code: failure.code) }
        return error is URLError ? String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") : nil
    }
}

extension AppStore {
    /// 예약 목록을 다시 읽을 때. 실행을 끄거나 비서 모드를 끄면 요약은 그대로여도 줄의 '쉬고 있어요'가 바뀐다.
    var scheduleReloadKey: String? {
        guard serverSchedules, let project = selectedProjectID, stateProjectID == project, let api else { return nil }
        return "\(ObjectIdentifier(api).hashValue)|\(project)|\(projectSchedules?.revision ?? 0)|\(projectRunnerEnabled == true)|\(projectSecretary != nil)"
    }
    func syncSchedules(fresh: Bool = false) async {
        guard let key = scheduleReloadKey, connectionStatus == .connected else { return }
        await schedules.sync(api, projectID: selectedProjectID, key: key, fresh: fresh)
    }
    /// 대화 기본 칸의 입력칸에 글을 적어 둔다(보내지 않는다). 쓰던 글이나 첨부가 있으면 덮지 않는다.
    func writeInChat(_ text: String, router: Router) {
        let key = DraftStore.key(project: selectedProjectID, target: nil)
        router.openChat(nil)
        if drafts.hasContent(for: key) { router.navigationNotice = ScheduleText.keptDraft } else { drafts.setText(text, for: key) }
        router.focusComposer &+= 1
    }
}

// MARK: - 시각 셈

extension ScheduleWhen {
    /// 지금 예약의 시각 그대로.
    init(_ schedule: Schedule) {
        self.init(repeat: schedule.repeat, date: schedule.repeat == .once ? schedule.date : nil,
                  weekdays: schedule.repeat == .weekly ? schedule.weekdays?.sorted() : nil,
                  monthDay: schedule.repeat == .monthly ? schedule.monthDay : nil, time: schedule.time)
    }

    /// now 뒤의 첫 시각. 저장하기 전의 미리 보기에만 쓴다(저장 뒤에는 서버가 준 시각을 보인다). 규칙은 server/schedule-time.ts 와 같다:
    /// 서머타임으로 없어진 시각은 민 만큼 뒤, 두 번 있는 시각은 앞의 것, 없는 날의 매달은 마지막 날.
    func next(after now: Date, zone: TimeZone) -> Date? {
        let calendar = Calendar.schedule(zone), clock = time.split(separator: ":").compactMap { Int($0) }
        guard clock.count == 2 else { return nil }
        func at(_ day: DateComponents) -> Date? {
            calendar.date(from: DateComponents(year: day.year, month: day.month, day: day.day, hour: clock[0], minute: clock[1]))
        }
        if `repeat` == .once {
            let parts = (date ?? "").split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3, let found = at(DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return nil }
            return found > now ? found : nil
        }
        for offset in -1...64 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: now) else { continue }
            let parts = calendar.dateComponents([.year, .month, .day, .weekday], from: day), weekday = Self.weekday(parts.weekday)
            let falls: Bool
            switch `repeat` {
            case .daily: falls = true
            case .weekdays: falls = weekday <= 5
            case .weekly: falls = weekdays?.contains(weekday) == true
            case .monthly: falls = parts.day == min(monthDay ?? 0, calendar.range(of: .day, in: .month, for: day)?.count ?? 31)
            case .once, .unknown: falls = false
            }
            if falls, let found = at(parts), found > now { return found }
        }
        return nil
    }
    /// 달력의 요일(일요일이 1)을 서버의 요일(월요일이 1)로.
    static func weekday(_ value: Int?) -> Int { ((value ?? 2) + 5) % 7 + 1 }
}

extension Calendar {
    static func schedule(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }
}

/// 고치기 화면이 만지는 값. 날짜와 시각은 예약의 시간대에서 읽고 쓴다.
struct ScheduleDraft: Equatable {
    var rule: ScheduleRepeat
    var at: Date
    var weekdays: Set<Int>
    var monthDay: Int
    let zone: TimeZone

    init(_ schedule: Schedule, now: Date = Date()) {
        zone = TimeZone(identifier: schedule.timeZone) ?? .autoupdatingCurrent
        rule = schedule.repeat
        let time = schedule.time.isEmpty ? "09:00" : schedule.time
        // 지난 한 번 예약은 같은 시각의 다음 날부터 고르게 한다.
        let once = schedule.repeat == .once ? ScheduleWhen(schedule).next(after: now, zone: zone) : nil
        at = once ?? ScheduleWhen(repeat: .daily, time: time).next(after: now, zone: zone) ?? now
        let parts = Calendar.schedule(zone).dateComponents([.weekday, .day], from: at)
        weekdays = Set(schedule.weekdays ?? [ScheduleWhen.weekday(parts.weekday)])
        monthDay = schedule.monthDay ?? parts.day ?? 1
    }

    var when: ScheduleWhen {
        let parts = Calendar.schedule(zone).dateComponents([.year, .month, .day, .hour, .minute], from: at)
        func text(_ value: Int?, _ width: Int = 2) -> String { let digits = String(value ?? 0); return String(repeating: "0", count: max(0, width - digits.count)) + digits }
        return ScheduleWhen(repeat: rule, date: rule == .once ? "\(text(parts.year, 4))-\(text(parts.month))-\(text(parts.day))" : nil,
                            weekdays: rule == .weekly ? weekdays.sorted() : nil, monthDay: rule == .monthly ? monthDay : nil,
                            time: "\(text(parts.hour)):\(text(parts.minute))")
    }
    func next(after now: Date = Date()) -> Date? { when.next(after: now, zone: zone) }
    /// 요일 하나는 늘 골라져 있다.
    mutating func toggle(weekday: Int) {
        if weekdays.contains(weekday) { if weekdays.count > 1 { weekdays.remove(weekday) } } else { weekdays.insert(weekday) }
    }
}
