import SwiftUI

// 0.4.0 예약(G2 3-3): 비서에게 말해 둔 '언제 무엇을 할지'. iPhone 은 아잉이 화면의 '예약' 칸, Mac 은 '지금' 칸의 '예약'과 설정의 '예약' 절이 같은 줄과 같은 고치기를 쓴다.
// 새 예약은 대화에서만 생긴다. 여기서는 켜고 끄고, 시각을 고치고, 지운다.

// MARK: - 글

enum ScheduleText {
    static var loading: String { String(localized: "예약을 불러오는 중") }
    static var loadFailed: String { String(localized: "예약을 불러오지 못했어요") }
    static var saveFailed: String { String(localized: "바꾸지 못했어요. 잠시 뒤 다시 해 주세요") }
    static var removeFailed: String { String(localized: "지우지 못했어요. 잠시 뒤 다시 해 주세요") }
    static var changedElsewhere: String { String(localized: "방금 다른 곳에서 바뀌었어요") }
    /// 더 고칠 수 없는 예약이면 그 까닭. 한 번 예약은 시작하면 끝난 것이다.
    static func ended(_ schedule: Schedule) -> String? {
        switch schedule.state {
        case .done: String(localized: "이미 시작한 예약이에요")
        case .removed: String(localized: "이미 지운 예약이에요")
        case .active, .paused, .missed, .unknown: nil
        }
    }
    static var pausedSection: String { String(localized: "멈춘 예약") }
    static var more: String { String(localized: "대화에서 말하면 예약이 더 생겨요") }
    static var edit: String { String(localized: "예약 고치기") }
    static var remove: String { String(localized: "예약 지우기") }
    static var confirmRemove: String { String(localized: "이 예약을 지울까요?") }
    static var keptDraft: String { String(localized: "쓰던 글이 있어 그대로 두었어요") }

    /// 빈 화면의 예문. 누르면 보내지 않고 입력칸에 넣는다.
    static func examples(hq: Bool) -> [String] {
        hq ? [String(localized: "매일 아침 9시에 AI 소식 세 가지 찾아 줘")]
           : [String(localized: "내일 아침 9시에 남은 일 정리해 줘"), String(localized: "매주 월요일 10시에 지난주 한 일 알려 줘"),
              String(localized: "매일 저녁 7시에 오늘 끝난 일 알려 줘")]
    }
    /// '내용 바꾸기'가 입력칸에 넣는 글.
    static func rewrite(_ quote: String) -> String {
        let line = plainOneLine(quote), short = line.count > 40 ? String(line.prefix(40)) + "…" : line
        return String(localized: "'\(short)' 예약을 이렇게 바꿔 줘: ")
    }

    // MARK: 시각

    /// 기기 설정이 12시간인가.
    static var twelveHour: Bool { DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .autoupdatingCurrent)?.contains("a") == true }

    static func clock(_ date: Date, zone: TimeZone = .autoupdatingCurrent, twelve: Bool = twelveHour) -> String {
        ISODateCache.shared.zoned(date, format: !twelve ? "HH:mm" : AppLanguage.current == .ko ? "a h:mm" : "h:mm a", language: .current, zone: zone)
    }
    private static func day(_ date: Date, zone: TimeZone, year: Bool = false) -> String {
        let format = AppLanguage.current == .ko ? (year ? "yyyy년 M월 d일" : "M월 d일") : (year ? "MMM d, yyyy" : "MMM d")
        return ISODateCache.shared.zoned(date, format: format, language: .current, zone: zone)
    }

    /// '내일 09:00' · '월요일 09:00' · '1월 12일 09:00'. 예약한 시간대로 읽고, 이 기기의 시각과 다르면 어디 시각인지 붙인다.
    static func when(_ date: Date, zone: TimeZone, now: Date = Date(), twelve: Bool = twelveHour, device: TimeZone = .autoupdatingCurrent) -> String {
        let calendar = Calendar.schedule(zone), hour = clock(date, zone: zone, twelve: twelve)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        let text: String
        switch days {
        case -1: text = String(localized: "어제 \(hour)")
        case 0: text = String(localized: "오늘 \(hour)")
        case 1: text = String(localized: "내일 \(hour)")
        case 2...6: text = "\(ISODateCache.shared.zoned(date, format: "EEEE", language: .current, zone: zone)) \(hour)"
        default: text = "\(day(date, zone: zone, year: abs(days) > 330)) \(hour)"
        }
        guard zone.secondsFromGMT(for: date) != device.secondsFromGMT(for: date) else { return text }
        return String(localized: "\(text) (\(city(zone)) 시각)")
    }
    /// 'Asia/Seoul' → '서울'. UTC 처럼 도시가 없으면 그 이름 그대로.
    static func city(_ zone: TimeZone) -> String {
        guard zone.identifier.contains("/"), !zone.identifier.hasPrefix("Etc/") else { return zone.identifier }
        return ISODateCache.shared.zoned(.distantPast, format: "VVV", language: .current, zone: zone)
    }

    /// 줄에 보일 시각. 놓친 것은 하기로 했던 시각이다. 멈춘 되풀이는 지금부터 다시 셈한다: 서버는 멈출 때의 다음 시각을 그대로 두므로
    /// 오래 멈춰 두면 지난 날짜가 된다.
    static func time(_ schedule: Schedule, now: Date = Date(), twelve: Bool = twelveHour, device: TimeZone = .autoupdatingCurrent) -> String {
        let zone = TimeZone(identifier: schedule.timeZone) ?? device
        let resting = schedule.state == .paused && schedule.repeat != .once ? ScheduleWhen(schedule).next(after: now, zone: zone) : nil
        guard let date = resting ?? parseISODate(schedule.nextAt ?? schedule.lastRun?.dueAt) ?? ScheduleWhen(schedule).next(after: .distantPast, zone: zone) else { return "" }
        return when(date, zone: zone, now: now, twelve: twelve, device: device)
    }

    static let ruleChoices: [ScheduleRepeat] = [.once, .daily, .weekdays, .weekly, .monthly]
    static func rule(_ value: ScheduleRepeat) -> String {
        switch value {
        case .once: String(localized: "한 번")
        case .daily: String(localized: "매일")
        case .weekdays: String(localized: "평일")
        case .weekly: String(localized: "매주")
        case .monthly: String(localized: "매달")
        case .unknown: ""
        }
    }
    /// 요일 이름. 1 이 월요일이다.
    static func weekday(_ value: Int, short: Bool = true) -> String {
        let monday = Date(timeIntervalSince1970: 4 * 86_400), zone = TimeZone(secondsFromGMT: 0) ?? .current
        return ISODateCache.shared.zoned(monday.addingTimeInterval(Double(value - 1) * 86_400), format: short ? "EEE" : "EEEE", language: .current, zone: zone)
    }
    /// 되풀이 글. 한 번뿐이거나 모르는 규칙이면 nil.
    static func repeats(_ schedule: Schedule) -> String? {
        switch schedule.repeat {
        case .daily, .weekdays: return rule(schedule.repeat)
        case .weekly:
            let days = (schedule.weekdays ?? []).filter { (1...7).contains($0) }.sorted().map { weekday($0) }
            return days.isEmpty ? rule(.weekly) : String(localized: "매주 \(days.joined(separator: AppLanguage.current == .ko ? "·" : ", "))")
        case .monthly: return schedule.monthDay.map { String(localized: "매달 \($0)일") } ?? rule(.monthly)
        case .once, .unknown: return nil
        }
    }

    /// 줄 아래의 문제 하나. 앞의 것이 먼저다. 모르는 값이면 짐작하지 않고 적지 않는다.
    static func problem(_ schedule: Schedule) -> String? {
        if schedule.state == .missed { return String(localized: "제때 하지 못했어요. 눌러서 시각을 다시 정할 수 있어요") }
        // 스스로 멈춘 예약에는 쉬는 까닭도 지난번 일도 적지 않는다.
        guard schedule.state == .active else { return nil }
        switch schedule.waiting {
        case .runnerOff: return String(localized: "프로젝트 실행이 꺼져 있어 쉬고 있어요")
        case .secretaryOff: return String(localized: "비서가 없어 쉬고 있어요")
        case .archived: return String(localized: "보관한 프로젝트라 쉬고 있어요")
        case .unknown, nil: break
        }
        switch schedule.lastRun?.outcome {
        case .missed: return String(localized: "지난번은 제때 하지 못해 건너뛰었어요")
        case .skipped: return String(localized: "앞의 일이 안 끝나 지난번은 건너뛰었어요")
        case .sent, .unknown, nil: return nil
        }
    }

    /// 현황의 '예약' 줄 오른쪽. 놓친 것이 먼저다.
    static func summary(_ value: ProjectSchedules?, now: Date = Date(), twelve: Bool = twelveHour) -> String? {
        guard let value else { return nil }
        if value.missed > 0 { return String(localized: "놓친 예약 \(value.missed)건") }
        return parseISODate(value.nextAt).map { when($0, zone: .autoupdatingCurrent, now: now, twelve: twelve) }
    }
    /// 예약으로 들어간 글 위의 표시. 글이 들어간 날과 다른 날의 예약이면 날짜도 적는다.
    static func mark(_ scheduled: MessageScheduled, sentAt: String?, twelve: Bool = twelveHour) -> String {
        guard let due = parseISODate(scheduled.dueAt) else { return AingStageText.schedules }
        let zone = TimeZone.autoupdatingCurrent
        let sameDay = parseISODate(sentAt).map { Calendar.schedule(zone).isDate($0, inSameDayAs: due) } ?? true
        let time = (sameDay ? "" : day(due, zone: zone) + " ") + clock(due, zone: zone, twelve: twelve)
        return String(localized: "예약 · \(time)")
    }
}

// MARK: - 한 줄

/// 다음 시각, 되풀이, 대표가 한 말, 문제 하나, 켜고 끄기. AI 가 붙인 title 은 쓰지 않는다. 바탕은 부르는 쪽이 정한다.
struct ScheduleRow: View {
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.dynamicTypeSize) private var typeSize
    let schedule: Schedule
    let isOn: Bool?
    var issue: String? = nil
    /// 서버에 닿지 않으면 고칠 수 없다.
    var enabled = true
    var padding = EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
    let open: () -> Void
    let setOn: (Bool) -> Void

    var body: some View {
        // 자정이 지나면 '내일'이 '오늘'이 된다. 1분마다 줄이 스스로 맞춘다.
        let _ = followRelativeTimes(nil, visible: tabVisible)
        let problem = issue ?? ScheduleText.problem(schedule)
        HStack(alignment: .center, spacing: 0) {
            Button(action: open) {
                VStack(alignment: .leading, spacing: 4) {
                    let head = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
                    head {
                        Text(ScheduleText.time(schedule)).font(CEFont.rowTitle.monospacedDigit())
                            .foregroundStyle(isOn == nil ? CE.attention : isOn == false ? CE.ink3 : CE.ink)
                        if let text = ScheduleText.repeats(schedule) {
                            HStack(spacing: 3) {
                                Image(systemName: "repeat").font(.ceSystem(size: 10, weight: .semibold)).accessibilityHidden(true)
                                Text(text).font(CEFont.meta)
                            }
                            .foregroundStyle(CE.ink2)
                        }
                        if schedule.reminder {
                            HStack(spacing: 3) {
                                Image(systemName: "bell").font(.ceSystem(size: 10, weight: .semibold)).accessibilityHidden(true)
                                Text("알려 드리기만 해요").font(CEFont.meta)
                            }
                            .foregroundStyle(CE.ink2)
                        }
                    }
                    Text(plainOneLine(schedule.quote)).font(CEFont.body).foregroundStyle(CE.ink2).lineLimit(2)
                    if let problem {
                        Text(problem).font(CEFont.meta).foregroundStyle(CE.attention).padding(.top, 2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .multilineTextAlignment(.leading)
                .padding(.leading, padding.leading).padding(.top, padding.top).padding(.bottom, padding.bottom)
                .padding(.trailing, isOn == nil ? padding.trailing : 12)
                .frame(maxWidth: .infinity, minHeight: isMac ? nil : 66, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("시각을 고칩니다")
            if let isOn {
                Toggle(isOn: Binding(get: { isOn }, set: { setOn($0) })) { Text(plainOneLine(schedule.quote)) }
                    .labelsHidden().toggleStyle(.switch).tint(CE.switchOn)
                    .controlSize(isMac ? .small : .regular)
                    .disabled(!enabled)
                    .padding(.trailing, padding.trailing)
            }
        }
    }
}

/// 고치기. 켜려다 시각이 지나 열린 것이면 저장할 때 함께 켠다.
struct ScheduleEditing: Identifiable, Equatable {
    let schedule: Schedule
    var resumes = false
    var id: String { schedule.id }
}

/// 지우기 전에 한 번 묻는다. 앱에는 되돌리기도 새로 만드는 화면도 없다. 밀어서 지우기는 두 번 누르므로 묻지 않는다.
struct ScheduleRemoval: ViewModifier {
    @Binding var target: Schedule?
    let remove: (Schedule) -> Void
    func body(content: Content) -> some View {
        content.confirmationDialog(ScheduleText.confirmRemove, isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
                                   titleVisibility: .visible, presenting: target) { schedule in
            Button("지우기", role: .destructive) { remove(schedule) }
            Button("취소", role: .cancel) {}
        } message: { schedule in
            Text(plainOneLine(schedule.quote))
        }
    }
}

// MARK: - 고치기

/// 되풀이와 시각을 고친다. 할 말은 대표가 한 말이라 여기서 고치지 않고 대화로 보낸다. iPhone 은 시트, Mac 은 말풍선 창 안에 든다.
struct ScheduleEditor: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    /// 되풀이·날짜 메뉴의 폭. 글자가 커지면 함께 넓어지고, 아주 큰 글자에서는 한 줄을 다 쓴다.
    @ScaledMetric(relativeTo: .body) private var scaledMenuWidth: CGFloat = 128
    let panel: SchedulePanel
    let resumes: Bool
    /// 대화에서 바꾼다. Mac 설정에서는 대화로 갈 수 없어 nil 이다.
    let rewrite: ((Schedule) -> Void)?
    let close: () -> Void
    @State private var current: Schedule
    @State private var draft: ScheduleDraft
    @State private var saving = false
    @State private var notice: String?
    @State private var removing: Schedule?

    init(_ editing: ScheduleEditing, panel: SchedulePanel, rewrite: ((Schedule) -> Void)? = nil, close: @escaping () -> Void) {
        self.panel = panel; self.resumes = editing.resumes; self.rewrite = rewrite; self.close = close
        _current = State(initialValue: editing.schedule)
        _draft = State(initialValue: ScheduleDraft(editing.schedule))
    }

    /// 앱이 모르는 되풀이는 시각을 고치지 않는다(저장이 규칙을 통째로 바꾼다).
    private var known: Bool { current.repeat != .unknown }
    private var changed: Bool { resumes || draft.when != ScheduleWhen(current) }

    var body: some View {
        let _ = followRelativeTimes(nil)
        let next = draft.next(), ended = ScheduleText.ended(current)
        VStack(alignment: .leading, spacing: isMac ? 12 : 16) {
            VStack(alignment: .leading, spacing: 8) {
                Text(current.quote).font(CEFont.body).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(ListRowPlate())
                if let rewrite, ended == nil {
                    Button("내용 바꾸기") { rewrite(current) }.ceGhostButton().controlSize(.regular)
                        .accessibilityHint("대화 입력칸에 바꿀 말을 적습니다")
                }
            }
            if let line = ended ?? notice { InlineNotice(tone: .attention, title: line) }
            // 이미 시작했거나 지운 것이면 고르던 시각과 단추를 거둔다. 닫기만 하면 저장한 줄 안다.
            if ended == nil { controls(next: next) }
        }
        .holdsForNotification(saving || draft.when != ScheduleWhen(current))
    }

    @ViewBuilder private func controls(next: Date?) -> some View {
        if known {
            rulePicker
            if draft.rule == .weekly { weekdayButtons }
            if draft.rule == .monthly { monthDayPicker }
            timePicker
            Text(next.map { String(localized: "다음: \(preview($0))") } ?? String(localized: "지난 시각이에요"))
                .font(CEFont.note).monospacedDigit().foregroundStyle(next == nil ? CE.danger : CE.ink2)
        } else {
            Text("이 예약의 시각은 대화에서 바꿀 수 있어요").font(CEFont.note).foregroundStyle(CE.ink2)
        }
        VStack(spacing: isMac ? 10 : 18) {
            if known {
                Button { save() } label: {
                    Group { if saving { ProgressView().controlSize(.small) } else { Text("저장") } }.frame(maxWidth: .infinity)
                }
                .ceProminentButton().disabled(!changed || next == nil || saving || store.connectionStatus != .connected)
            }
            Button(role: .destructive) { removing = current } label: {
                Text(ScheduleText.remove).font(CEFont.body).foregroundStyle(CE.danger)
                    .frame(maxWidth: .infinity, minHeight: isMac ? 28 : 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(saving || store.connectionStatus != .connected)
            .modifier(ScheduleRemoval(target: $removing) { _ in remove() })
        }
        .padding(.top, 4)
    }

    /// '12월 28일 월요일 09:00'
    private func preview(_ date: Date) -> String {
        let day = ISODateCache.shared.zoned(date, format: AppLanguage.current == .ko ? "M월 d일 EEEE" : "EEEE, MMM d", language: .current, zone: draft.zone)
        let text = "\(day) \(ScheduleText.clock(date, zone: draft.zone))"
        return draft.zone.secondsFromGMT(for: date) == TimeZone.current.secondsFromGMT(for: date) ? text : String(localized: "\(text) (\(ScheduleText.city(draft.zone)) 시각)")
    }

    /// 아주 큰 글자. 이름표 아래에 고르는 칸을 두고, 고른 것이 잘리지 않게 폭을 다 쓴다.
    private var large: Bool { typeSize.isAccessibilitySize }
    private var menuWidth: CGFloat? { large ? nil : max(128, scaledMenuWidth) }

    private func field<Control: View>(_ title: String, @ViewBuilder _ control: () -> Control) -> some View {
        let layout = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
            if !large { Spacer(minLength: 8) }
            control()
        }
        .frame(maxWidth: .infinity, minHeight: isMac ? 28 : 44, alignment: .leading)
    }

    private var rulePicker: some View {
        field(String(localized: "되풀이")) {
            SetupMenu(ScheduleText.rule(draft.rule), compact: true, label: String(localized: "되풀이")) {
                ForEach(ScheduleText.ruleChoices, id: \.self) { rule in
                    Toggle(ScheduleText.rule(rule), isOn: menuCheck(draft.rule == rule) { draft.rule = rule })
                }
            }
            .frame(width: menuWidth)
        }
    }

    @ViewBuilder private var weekdayButtons: some View {
        if large { weekdayRows } else { weekdayCircles }
    }
    /// 아주 큰 글자에서는 동그라미에 요일이 들어가지 않는다. 이름 전체를 줄마다 적고 고른 것에 체크를 둔다.
    private var weekdayRows: some View {
        VStack(spacing: 0) {
            ForEach(1...7, id: \.self) { day in
                let on = draft.weekdays.contains(day)
                Button { draft.toggle(weekday: day) } label: {
                    HStack(spacing: 12) {
                        Text(ScheduleText.weekday(day, short: false)).font(CEFont.body).foregroundStyle(CE.ink)
                        Spacer(minLength: 8)
                        Image(systemName: on ? "checkmark.circle.fill" : "circle").font(CEFont.body)
                            .foregroundStyle(on ? CE.accent : CE.ink3).accessibilityHidden(true)
                    }
                    .padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
    private var weekdayCircles: some View {
        HStack(spacing: 6) {
            ForEach(1...7, id: \.self) { day in
                let on = draft.weekdays.contains(day)
                Button { draft.toggle(weekday: day) } label: {
                    Text(ScheduleText.weekday(day)).font(CEFont.meta.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                        .foregroundStyle(on ? CE.onAccent : CE.ink)
                        .frame(maxWidth: 38).frame(height: 38)
                        .background(on ? CE.accentFill : CE.controlFill, in: Circle())
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(ScheduleText.weekday(day, short: false))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func monthDay(_ day: Int) -> String { AppLanguage.current == .ko ? "\(day)일" : "\(day)" }
    @ViewBuilder private var monthDayPicker: some View {
        field(String(localized: "날짜")) {
            SetupMenu(monthDay(draft.monthDay), compact: true, label: String(localized: "날짜")) {
                ForEach(1...31, id: \.self) { day in
                    Toggle(monthDay(day), isOn: menuCheck(draft.monthDay == day) { draft.monthDay = day })
                }
            }
            .frame(width: menuWidth)
        }
        if draft.monthDay > 28 {
            Text("그 날이 없는 달은 마지막 날에 해요").font(CEFont.note).foregroundStyle(CE.ink2)
        }
    }

    /// 한 번이면 날짜와 시각, 되풀이면 시각만. 예약한 시간대로 읽고 쓴다.
    @ViewBuilder private var timePicker: some View {
        Group {
            if draft.rule == .once, large {
                // 날짜와 시각을 한 칸에 두면 화면 폭을 넘는다.
                field(String(localized: "날짜")) {
                    DatePicker("날짜", selection: $draft.at, in: days, displayedComponents: .date).datePickerStyle(.compact).labelsHidden()
                }
                field(String(localized: "시각")) {
                    DatePicker("시각", selection: $draft.at, in: days, displayedComponents: .hourAndMinute).datePickerStyle(.compact).labelsHidden()
                }
            } else if draft.rule == .once {
                field(String(localized: "시각")) {
                    DatePicker("시각", selection: $draft.at, in: days, displayedComponents: [.date, .hourAndMinute])
                        .datePickerStyle(.compact).labelsHidden()
                }
            } else {
                #if os(iOS)
                DatePicker("시각", selection: $draft.at, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.wheel).labelsHidden()
                    .frame(maxWidth: .infinity).frame(height: 160).clipped()
                #else
                field(String(localized: "시각")) {
                    DatePicker("시각", selection: $draft.at, displayedComponents: .hourAndMinute).datePickerStyle(.compact).labelsHidden()
                }
                #endif
            }
        }
        .environment(\.timeZone, draft.zone)
        .environment(\.calendar, .schedule(draft.zone))
    }
    /// 오늘부터 1년. 서버가 그보다 먼 날은 받지 않는다.
    private var days: ClosedRange<Date> {
        let calendar = Calendar.schedule(draft.zone), today = calendar.startOfDay(for: Date())
        return today...(calendar.date(byAdding: .year, value: 1, to: today) ?? today.addingTimeInterval(365 * 86_400))
    }

    private func save() {
        guard !saving else { return }
        saving = true; notice = nil
        Task {
            let result = await panel.save(draft.when, for: current, resumes: resumes, api: store.api)
            switch result {
            case .done: close()
            case .past: notice = String(localized: "지난 시각이에요")
            case .failed(let reason): notice = reason
            case .changed(let now):
                current = now; draft = ScheduleDraft(now); notice = ScheduleText.changedElsewhere
                // Mac 의 고치기 창은 줄에 붙어 있어 줄과 함께 사라진다. 까닭은 목록 위에 남긴다.
                if isMac, let ended = ScheduleText.ended(now) { panel.leave(ended); close() }
            }
            saving = false
        }
    }

    private func remove() {
        close()
        panel.remove(current.id, api: store.api)
    }
}

// MARK: - 대화 속 표시

/// 예약으로 들어간 내 글 위의 '예약 · 09:00'. 대표가 보내지 않은 글이 내 말풍선으로 나타난 까닭을 말한다.
struct ScheduledMark: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let message: Message
    let scheduled: MessageScheduled

    var body: some View {
        let mark = HStack(spacing: 4) {
            Image(systemName: "clock").font(.ceSystem(size: 10)).accessibilityHidden(true)
            Text(ScheduleText.mark(scheduled, sentAt: message.at)).monospacedDigit()
        }
        .font(CEFont.caption).foregroundStyle(CE.ink3)
        .padding(.trailing, 4)
        if store.serverSchedules, store.secretaryFront != nil, !store.isArchive, !isMac || router.canOpenSchedules {
            Button { router.openSchedules(focus: scheduled.scheduleId) } label: { mark.padding(.vertical, 6).contentShape(Rectangle()) }
                .buttonStyle(.plain).padding(.vertical, -4)
                .accessibilityHint("이 예약을 봅니다")
        } else {
            mark
        }
    }
}

// MARK: - iPhone 목록

#if os(iOS)
/// 아잉이 화면의 '예약' 칸. 밀어서 지우기가 시스템의 것이어야 자연스러워 List 다. head 는 큰 글자에서 함께 넘길 머리다.
struct ScheduleListView<Head: View>: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let bottom: CGFloat
    @ViewBuilder let head: Head
    @State private var editing: ScheduleEditing?
    @State private var flashID: String?
    @State private var firstTalk = FirstTalkModel()

    private var panel: SchedulePanel { store.schedules }
    private var current: Bool { panel.showsList(for: store.api, projectID: store.selectedProjectID) }

    var body: some View {
        let live = current ? panel.live : [], paused = current ? panel.paused : []
        ScrollViewReader { proxy in
            List {
                Group {
                    head.listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 14, trailing: 0))
                    if store.usesFirstTalk { FirstTalkCard(model: firstTalk).listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 18, trailing: 16)) }
                    notices
                    ForEach(live) { row($0) }
                    if !paused.isEmpty {
                        Text(ScheduleText.pausedSection).font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                            .listRowInsets(EdgeInsets(top: live.isEmpty ? 4 : 18, leading: 16, bottom: 6, trailing: 16))
                        ForEach(paused) { row($0) }
                    }
                    footer(empty: live.isEmpty && paused.isEmpty)
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 0)
            .contentMargins(.bottom, bottom, for: .scrollContent)
            .modifier(SoftScrollEdges())
            .refreshable { await store.syncSchedules(fresh: true) }
            .onChange(of: router.aingStage?.scheduleID, initial: true) { _, _ in focus(proxy) }
            .onChange(of: panel.list) { _, _ in focus(proxy) }
        }
        .modifier(FirstTalkLoading(model: firstTalk))
        // 화면을 새로 열면 차례와 절을 서버의 것으로 맞추고, 그 뒤로는 요약이 바뀔 때만 읽는다.
        .task {
            await store.syncSchedules(fresh: true)
            #if DEBUG
            // 화면 견본: `--edit-schedule <예약 id>` 는 그 예약의 고치기를 연다(--show schedules 와 함께).
            if store.isDemo, let row = LaunchOptions.value(after: "--edit-schedule").flatMap({ panel.row($0) }) { editing = ScheduleEditing(schedule: row) }
            #endif
        }
        .task(id: "\(store.scheduleReloadKey ?? "-")|\(store.connectionStatus == .connected)") { await store.syncSchedules() }
        .sheet(item: $editing) { item in ScheduleEditSheet(editing: item, rewrite: rewrite) }
    }

    @ViewBuilder private var notices: some View {
        Group {
            if store.connectionStatus != .connected {
                InlineNotice(tone: .neutral, icon: "wifi.slash", title: String(localized: "서버에 연결되면 고칠 수 있어요"))
            } else if let error = panel.error {
                InlineNotice(tone: .attention, title: ScheduleText.loadFailed, detail: error == ScheduleText.loadFailed ? nil : error,
                             actionTitle: String(localized: "다시 시도"), action: { Task { await store.syncSchedules(fresh: true) } }, wrapsAction: true)
            }
            if let note = panel.note { InlineNotice(tone: .attention, title: note) }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 8, trailing: 16))
    }

    private func row(_ schedule: Schedule) -> some View {
        ScheduleRow(schedule: schedule, isOn: panel.isOn(schedule), issue: panel.issues[schedule.id], enabled: store.connectionStatus == .connected,
                    open: { editing = ScheduleEditing(schedule: schedule) },
                    setOn: { on in
                        Task { if await panel.setOn(on, id: schedule.id, api: store.api) == .past { editing = ScheduleEditing(schedule: panel.row(schedule.id) ?? schedule, resumes: true) } }
                    })
            .modifier(ListRowPlate(flash: flashID == schedule.id))
            .contextMenu {
                Button { editing = ScheduleEditing(schedule: schedule) } label: { Label(ScheduleText.edit, systemImage: "pencil") }
                Button(role: .destructive) { remove(schedule) } label: { Label("지우기", systemImage: "trash") }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button(role: .destructive) { remove(schedule) } label: { Label("지우기", systemImage: "trash") }
            }
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .id(schedule.id)
    }

    @ViewBuilder private func footer(empty: Bool) -> some View {
        Group {
            if !empty {
                Text(ScheduleText.more).font(CEFont.caption).foregroundStyle(CE.ink3).frame(maxWidth: .infinity).padding(.top, 8)
            } else if current {
                VStack(spacing: 8) {
                    EmptyTile(icon: "calendar.badge.clock", title: AingStageText.noSchedules, detail: AingStageText.scheduleHint, framed: false)
                    ForEach(ScheduleText.examples(hq: store.isHqFront), id: \.self) { text in
                        Button { write(text) } label: {
                            Text(text).font(CEFont.body).foregroundStyle(CE.ink).multilineTextAlignment(.leading)
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .background(CE.controlFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("대화 입력칸에 넣습니다")
                    }
                }
            } else if panel.error == nil, store.connectionStatus == .connected {
                EmptyTile(loading: true, title: ScheduleText.loading)
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
    }

    private func remove(_ schedule: Schedule) {
        guard store.connectionStatus == .connected else { return }
        withAnimation { _ = panel.remove(schedule.id, api: store.api) }
    }
    private func rewrite(_ schedule: Schedule) { editing = nil; write(ScheduleText.rewrite(schedule.quote)) }
    /// 보내지는 않는다: 화면이 닫히고 대화의 입력칸에 글이 들어간다.
    private func write(_ text: String) { router.move { store.writeInChat(text, router: router) } }

    private func focus(_ proxy: ScrollViewProxy) {
        guard current, let id = router.aingStage?.scheduleID else { return }
        router.aingStage?.scheduleID = nil
        guard (panel.live + panel.paused).contains(where: { $0.id == id }) else { return }
        flashID = id
        Task {
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            try? await Task.sleep(for: .seconds(1.6))
            if flashID == id { withAnimation(.easeOut(duration: 0.35)) { flashID = nil } }
        }
    }
}

private struct ScheduleEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let editing: ScheduleEditing
    let rewrite: (Schedule) -> Void

    var body: some View {
        CESheet(AingStageText.schedules) {
            ScheduleEditor(editing, panel: store.schedules, rewrite: rewrite) { dismiss() }
        }
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
#endif

// MARK: - Mac '지금' 칸의 목록

#if os(macOS)
/// 예약 카드의 속(Mac 깔끔). `ScheduleRow` 와 같은 글을 좁은 칸에 맞춰 놓는다: 스위치와 메뉴는 첫 줄 끝에 있고 말은 그 아래로 이어진다.
private struct ScheduleCardRow<Trailing: View>: View {
    @Environment(\.ceTabVisible) private var tabVisible
    let schedule: Schedule
    let isOn: Bool?
    let issue: String?
    let enabled: Bool
    let open: () -> Void
    let setOn: (Bool) -> Void
    @ViewBuilder let menu: Trailing

    var body: some View {
        let _ = followRelativeTimes(nil, visible: tabVisible)
        Button(action: open) {
            VStack(alignment: .leading, spacing: 5) {
                // 스위치와 메뉴가 설 자리를 비운다.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) { time; tags }
                    VStack(alignment: .leading, spacing: 3) { time; HStack(spacing: 8) { tags } }
                }
                .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
                .padding(.trailing, isOn == nil ? 26 : 70)
                Text(plainOneLine(schedule.quote)).font(CEFont.body).foregroundStyle(CE.ink2).lineLimit(2)
                if let problem = issue ?? ScheduleText.problem(schedule) {
                    Text(problem).font(CEFont.meta).foregroundStyle(CE.attention).padding(.top, 1).fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 13)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(RowButtonStyle(radius: CERadius.card))
        .accessibilityHint("시각을 고칩니다")
        .overlay(alignment: .topTrailing) {
            HStack(spacing: 4) {
                if let isOn {
                    Toggle(isOn: Binding(get: { isOn }, set: { setOn($0) })) { Text(plainOneLine(schedule.quote)) }
                        .labelsHidden().toggleStyle(.switch).tint(CE.switchOn).controlSize(.small).disabled(!enabled)
                }
                menu
            }
            // 점 셋이 카드 속 글의 오른쪽 끝에 맞는다.
            .frame(height: 28).padding(.top, 7).padding(.trailing, 7)
        }
    }

    private var time: some View {
        Text(ScheduleText.time(schedule)).font(CEFont.rowTitle.monospacedDigit()).lineLimit(1)
            .foregroundStyle(isOn == nil ? CE.attention : isOn == false ? CE.ink3 : CE.ink)
    }

    @ViewBuilder private var tags: some View {
        if let text = ScheduleText.repeats(schedule) { tag("repeat") { Text(text) } }
        if schedule.reminder { tag("bell") { Text("알려 드리기만 해요") } }
    }

    private func tag(_ icon: String, @ViewBuilder _ text: () -> Text) -> some View {
        HStack(spacing: 3) {
            Image(systemName: icon).font(.ceSystem(size: 10, weight: .semibold)).accessibilityHidden(true)
            text().font(CEFont.meta).lineLimit(1)
        }
        .foregroundStyle(CE.ink2)
    }
}

/// 이 프로젝트의 예약. 하는 일은 iPhone 의 예약 화면과 같고, 밀어서 지우기 대신 줄 끝 메뉴와 우클릭이 있다.
struct SchedulePanelList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var editing: ScheduleEditing?
    @State private var removing: Schedule?
    @State private var flashID: String?
    @State private var firstTalk = FirstTalkModel()

    private var panel: SchedulePanel { store.schedules }
    private var current: Bool { panel.showsList(for: store.api, projectID: store.selectedProjectID) }
    private var online: Bool { store.connectionStatus == .connected }

    var body: some View {
        let live = current ? panel.live : [], paused = current ? panel.paused : []
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if store.usesFirstTalk { FirstTalkCard(model: firstTalk).padding(.top, 12).padding(.bottom, 8) }
                    notices
                    ForEach(live) { row($0) }
                    if !paused.isEmpty { SidePanelSection(ScheduleText.pausedSection, count: paused.count, boxed: false) { ForEach(paused) { row($0) } } }
                    footer(empty: live.isEmpty && paused.isEmpty)
                }
                .panelEdge().padding(.bottom, 24)
            }
            .refreshable { await store.syncSchedules(fresh: true) }
            .onChange(of: router.nowRoute, initial: true) { _, _ in focus(proxy) }
            .onChange(of: panel.list) { _, _ in focus(proxy) }
        }
        .modifier(FirstTalkLoading(model: firstTalk))
        .modifier(ScheduleRemoval(target: $removing) { remove($0) })
        .task { await store.syncSchedules(fresh: true) }
        .task(id: "\(store.scheduleReloadKey ?? "-")|\(online)") { await store.syncSchedules() }
    }

    @ViewBuilder private var notices: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !online {
                InlineNotice(tone: .neutral, icon: "wifi.slash", title: String(localized: "서버에 연결되면 고칠 수 있어요"))
            } else if let error = panel.error {
                InlineNotice(tone: .attention, title: ScheduleText.loadFailed, detail: error == ScheduleText.loadFailed ? nil : error,
                             actionTitle: String(localized: "다시 시도"), action: { Task { await store.syncSchedules(fresh: true) } }, wrapsAction: true)
            }
            if let note = panel.note { InlineNotice(tone: .attention, title: note) }
        }
        .padding(.top, 8)
    }

    @ViewBuilder private func row(_ schedule: Schedule) -> some View {
        Group { if CE.macClean { card(schedule) } else { lined(schedule) } }
            .contextMenu { commands(schedule).disabled(!online) }
            .popover(isPresented: Binding(get: { editing?.id == schedule.id }, set: { if !$0 { editing = nil } }), arrowEdge: .leading) {
                if let editing {
                    ScheduleEditor(editing, panel: panel, rewrite: { rewrite($0) }, close: { self.editing = nil })
                        .padding(16).frame(width: 320)
                        .foregroundStyle(CE.ink).background { CESheetBackground() }
                }
            }
            .id(schedule.id)
    }

    private func setOn(_ on: Bool, _ schedule: Schedule) {
        Task { if await panel.setOn(on, id: schedule.id, api: store.api) == .past { editing = ScheduleEditing(schedule: panel.row(schedule.id) ?? schedule, resumes: true) } }
    }

    private func menu(_ schedule: Schedule) -> some View {
        Menu { commands(schedule) } label: {
            Image(systemName: "ellipsis").font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(CE.ink2)
                .frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .disabled(!online)
        .help("관리")
        .accessibilityLabel("예약 관리")
    }

    /// Mac 깔끔: 예약 하나가 카드 하나. 첫 줄에 때와 스위치, 그 아래 하신 말이 카드 폭을 다 쓴다.
    private func card(_ schedule: Schedule) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)
        return ScheduleCardRow(schedule: schedule, isOn: panel.isOn(schedule), issue: panel.issues[schedule.id], enabled: online,
                               open: { editing = ScheduleEditing(schedule: schedule) }, setOn: { setOn($0, schedule) }) { menu(schedule) }
            .background { if flashID == schedule.id { shape.fill(CE.selectionFill) } }
            .background { MacCardFill(shape: shape) }
            .padding(.vertical, 4)
    }

    private func lined(_ schedule: Schedule) -> some View {
        HStack(spacing: 8) {
            ScheduleRow(schedule: schedule, isOn: panel.isOn(schedule), issue: panel.issues[schedule.id], enabled: online,
                        padding: EdgeInsets(top: 10, leading: 8, bottom: 10, trailing: 0),
                        open: { editing = ScheduleEditing(schedule: schedule) },
                        setOn: { setOn($0, schedule) })
            menu(schedule)
        }
        .frame(minHeight: 54)
        .background { if flashID == schedule.id { RoundedRectangle(cornerRadius: CERadius.row, style: .continuous).fill(CE.selectionFill) } }
        .padding(.horizontal, -8)
        .overlay(alignment: .bottom) { Rectangle().fill(CE.line).frame(height: 1) }
    }

    @ViewBuilder private func commands(_ schedule: Schedule) -> some View {
        Button("고치기") { editing = ScheduleEditing(schedule: schedule) }
        Button("지우기", role: .destructive) { removing = schedule }
    }

    @ViewBuilder private func footer(empty: Bool) -> some View {
        if !empty {
            Text(ScheduleText.more).font(CEFont.caption).foregroundStyle(CE.ink3).frame(maxWidth: .infinity).padding(.top, 14)
        } else if current {
            VStack(spacing: 8) {
                EmptyTile(icon: "calendar.badge.clock", title: AingStageText.noSchedules, detail: AingStageText.scheduleHint, framed: false)
                ForEach(ScheduleText.examples(hq: store.isHqFront), id: \.self) { text in
                    Button { store.writeInChat(text, router: router) } label: {
                        Text(text).font(CEFont.body).foregroundStyle(CE.ink).multilineTextAlignment(.leading)
                            .padding(.horizontal, 14).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }
                    .buttonStyle(RowButtonStyle(radius: CERadius.control))
                    .background(CE.controlFill, in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
                    .accessibilityHint("대화 입력칸에 넣습니다")
                }
            }
            .padding(.top, 12)
        } else if panel.error == nil, online {
            ForEach(0..<2, id: \.self) { _ in NowRowPlaceholder(height: 66).panelCard().padding(.vertical, CE.macClean ? 4 : 0) }
        }
    }

    private func remove(_ schedule: Schedule) {
        guard online else { return }
        withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { _ = panel.remove(schedule.id, api: store.api) }
    }
    private func rewrite(_ schedule: Schedule) {
        editing = nil
        store.writeInChat(ScheduleText.rewrite(schedule.quote), router: router)
    }

    /// 찾아온 예약으로 한 번만 옮긴다. 목록이 늦게 오면 그때 옮긴다.
    private func focus(_ proxy: ScrollViewProxy) {
        guard current, case .schedules(let target) = router.nowRoute, let id = target else { return }
        router.nowRoute = .schedules(focus: nil)
        guard (panel.live + panel.paused).contains(where: { $0.id == id }) else { return }
        flashID = id
        Task {
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { proxy.scrollTo(id, anchor: .center) }
            try? await Task.sleep(for: .seconds(1.6))
            if flashID == id { withAnimation(CEMotion.fade) { flashID = nil } }
        }
    }
}
#endif
