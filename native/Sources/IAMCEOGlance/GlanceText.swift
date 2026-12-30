import Foundation

/// 위젯과 실시간 표시의 글. 앱이 고른 화면 언어를 확장도 그대로 쓴다: 확장은 앱의 언어 설정을 물려받지 않으므로
/// 앱이 접속 정보와 함께 넘겨준 언어의 표(ko.lproj·en.lproj)를 직접 연다. 표가 없는 곳(시험)은 한국어 원문이다.
struct GlanceText: Sendable {
    enum Language: String, Codable, Sendable { case ko, en }
    let language: Language
    private let path: String?
    private var bundle: Bundle { path.flatMap(Bundle.init(path:)) ?? .main }

    /// `language` 가 nil 이면 이 번들이 고른 언어(앱 안의 미리 보기).
    init(_ language: Language? = nil, in bundle: Bundle = .main) {
        if let language {
            self.language = language
            path = bundle.path(forResource: language.rawValue, ofType: "lproj")
        } else {
            self.language = bundle.localizedString(forKey: "app.language", value: "ko", table: nil) == "en" ? .en : .ko
            path = nil
        }
    }

    // MARK: 재는 값

    /// 세 글자로 맞춘다: 고정폭 줄에서 자리가 흔들리지 않는다.
    func title(_ metric: GlanceMetric) -> String {
        switch metric {
        case .cpu: "CPU"
        case .memory: "RAM"
        case .disk: "SSD"
        case .working: working
        case .claude, .codex, .gemini: metric.cli?.name ?? ""
        }
    }
    func percent(_ reading: GlanceReading) -> String { reading.percent.map { "\($0)%" } ?? "—" }
    /// "32GB", "1.2TB"(Finder 처럼 1000 단위). 좁은 자리라 띄우지 않는다.
    static func bytes(_ value: Double) -> String {
        let units = ["B", "KB", "MB", "GB", "TB", "PB"]
        var amount = max(value, 0), index = 0
        while amount >= 1000 && index < units.count - 1 { amount /= 1000; index += 1 }
        let short = amount < 10 && index >= 4 ? String(format: "%.1f", amount) : String(Int(amount.rounded(.down)))
        return short + units[index]
    }
    func diskFree(_ host: GlanceHost) -> String {
        guard host.diskTotalBytes > 0, let free = host.diskFreeBytes else { return "—" }
        return String(localized: "\(Self.bytes(free)) 남음", bundle: bundle)
    }

    // MARK: 일

    var working: String { String(localized: "일하는 중", bundle: bundle) }
    var idle: String { String(localized: "쉬는 중", bundle: bundle) }
    func waiting(_ count: Int) -> String { String(localized: "결재 \(count)", bundle: bundle) }
    func blocked(_ count: Int) -> String { String(localized: "막힘 \(count)", bundle: bundle) }
    /// 가장 앞에 적는 한 마디: 일하는 사람 → 답할 것 → 막힘 → 쉬는 중.
    func lead(_ work: GlanceWork) -> String {
        if work.working > 0 { return String(localized: "일하는 중 \(work.working)", bundle: bundle) }
        return work.waiting > 0 ? waiting(work.waiting) : work.blocked > 0 ? blocked(work.blocked) : idle
    }
    /// 앞의 한 마디에 이어 적을 것(답할 것이 먼저, 없으면 막힘).
    func follow(_ work: GlanceWork) -> String? {
        guard work.working > 0 else { return work.waiting > 0 && work.blocked > 0 ? blocked(work.blocked) : nil }
        return work.waiting > 0 ? waiting(work.waiting) : work.blocked > 0 ? blocked(work.blocked) : nil
    }
    /// 잠금화면 네모의 첫 줄: "일하는 중 3 · 결재 1".
    func workLine(_ work: GlanceWork) -> String { [lead(work), follow(work)].compactMap(\.self).joined(separator: " · ") }
    /// 하는 일 한 줄. 서버가 모르면(빈 글) 상태 이름.
    func doing(_ item: GlanceItem) -> String {
        guard item.doing.isEmpty else { return item.doing }
        switch item.state {
        case .waiting: return String(localized: "답을 기다리는 중", bundle: bundle)
        case .blocked: return String(localized: "막힘", bundle: bundle)
        case .working: return working
        }
    }
    /// 끝의 '+3' 을 읽어 주는 글.
    func leftMore(_ count: Int) -> String { String(localized: "남은 일 \(count)개 더", bundle: bundle) }
    /// 하는 일이 하나도 없을 때.
    var quiet: String { String(localized: "지금은 맡은 일이 없습니다", bundle: bundle) }
    /// 시계 옆 한 줄: "일 3 · 결재 1 · CPU 42%".
    /// 긴 것부터: 자리가 모자라면(영어) 답할 것이 있을 때 일하는 수를 뺀다.
    func inline(_ moment: GlanceMoment) -> [String] {
        guard let glance = moment.glance else { return [trouble(moment.trouble ?? .unreachable, short: true)] }
        let work = glance.work
        var parts = work.working > 0 ? [String(localized: "일 \(work.working)", bundle: bundle)] : []
        if work.waiting > 0 { parts.append(waiting(work.waiting)) } else if work.blocked > 0 { parts.append(blocked(work.blocked)) }
        if parts.isEmpty { parts = [idle] }
        if moment.isDim || moment.isLate { parts.append(asOf(moment)) } else { parts.append("CPU \(percent(glance.host.cpu))") }
        return (parts.count > 2 ? [parts, Array(parts.dropFirst())] : [parts]).map { $0.joined(separator: " · ") }
    }
    /// 재는 값 한 줄. 좁으면 뒤의 것을 쓴다.
    func hostLines(_ host: GlanceHost) -> [String] {
        let head = "CPU \(percent(host.cpu)) · RAM \(percent(host.memory))"
        let free = host.diskTotalBytes > 0 ? host.diskFreeBytes.map(Self.bytes) ?? "—" : "—"
        return ["\(head) · \(diskFree(host))", "\(head) · SSD \(free)", "\(head) · \(free)"]
    }

    // MARK: 한도

    var limitsTitle: String { String(localized: "glance.limits", defaultValue: "AI 한도", bundle: bundle) }
    var noLimits: String { String(localized: "아직 한도 기록이 없습니다", bundle: bundle) }
    /// 창 이름: "5시간", "주간" / 좁은 자리는 "5h", "wk", 넓으면 "5-hour", "Weekly".
    func window(_ window: GlanceLimitWindow, long: Bool = false) -> String {
        switch window {
        case .five where long: String(localized: "5시간", bundle: bundle)
        case .week where long: String(localized: "주간", bundle: bundle)
        case .five: String(localized: "glance.five", defaultValue: "5시간", bundle: bundle)
        case .week: String(localized: "glance.week", defaultValue: "주간", bundle: bundle)
        }
    }
    var wasReset: String { String(localized: "glance.reset", defaultValue: "초기화됨", bundle: bundle) }
    /// 값 한 칸: "23%", "초기화됨", "없음", "—".
    func used(_ reading: GlanceLimitReading) -> String {
        switch reading {
        case .absent: String(localized: "없음", bundle: bundle)
        case .unreadable: "—"
        case .reset: wasReset
        case .used(let percent, _): "\(percent)%"
        }
    }
    /// 초기화까지: "2시간 뒤 초기화", `short` 면 "2시간 뒤". 모르거나 이미 지났으면 nil.
    func untilReset(_ reading: GlanceLimitReading, now: Date, short: Bool = false) -> String? {
        guard case .used(_, let resets?) = reading else { return nil }
        let left = duration(resets.timeIntervalSince(now))
        return short ? String(localized: "\(left) 뒤", bundle: bundle) : String(localized: "\(left) 뒤 초기화", bundle: bundle)
    }
    /// 가장 큰 단위 하나(앱의 '메인 컴퓨터' 카드와 같은 셈). 1분이 안 되면 1분.
    private func duration(_ seconds: TimeInterval) -> String {
        let value = max(seconds, 60), formatter = DateComponentsFormatter()
        formatter.unitsStyle = .abbreviated
        formatter.maximumUnitCount = 1
        formatter.allowedUnits = value >= 86_400 ? [.day, .hour] : value >= 3_600 ? [.hour, .minute] : [.minute]
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: language == .ko ? "ko_KR" : "en_US")
        formatter.calendar = calendar
        return formatter.string(from: value) ?? ""
    }
    /// "3시간 전". 그 CLI 가 돌지 않아 새 값이 없을 때.
    func age(_ seconds: TimeInterval) -> String {
        let minutes = max(1, Int(seconds / 60))
        if minutes < 60 { return String(localized: "\(minutes)분 전", bundle: bundle) }
        return minutes < 48 * 60 ? String(localized: "\(minutes / 60)시간 전", bundle: bundle) : String(localized: "\(minutes / 1440)일 전", bundle: bundle)
    }
    /// 잠금화면 네모의 한 줄에서 이름 뒤: "5시간 4% · 주간 71%". 없는 창은 적지 않는다.
    func windows(_ limits: GlanceCLILimits, now: Date, long: Bool = false) -> String {
        GlanceLimitWindow.allCases.map { ($0, limits.reading($0, at: now)) }.filter { $0.1 != .absent }.map { "\(window($0.0, long: long)) \(used($0.1))" }.joined(separator: " · ")
    }
    func fullest(_ limits: GlanceCLILimits, now: Date) -> String {
        let top = limits.fullest(at: now)
        return "\(window(top.window, long: true)) \(used(top.reading))"
    }
    /// 시계 옆 한 줄: "Claude 23% · Gemini 71%". 긴 것부터: 자리가 모자라면 덜 찬 것을 뺀다. 값이 오래됐으면 언제 것인지 붙인다.
    func inlineLimits(_ moment: GlanceMoment) -> [String] {
        guard let glance = moment.glance else { return [trouble(moment.trouble ?? .unreachable, short: true)] }
        guard !glance.limits.isEmpty else { return [noLimits] }
        let now = moment.now, aged = moment.isDim || moment.isLate, tail = aged ? [asOf(moment)] : []
        /// 받은 것이 새것이면 묵은 CLI 에만 그 나이를 붙인다(받은 것이 오래됐으면 끝의 시각이 대신한다).
        func old(_ row: GlanceCLILimits) -> String { aged ? "" : moment.limitAge(row).map { " (\(age($0)))" } ?? "" }
        let ranked = glance.limits.sorted { ($0.fullest(at: now).reading.percent ?? -1) > ($1.fullest(at: now).reading.percent ?? -1) }
        func line(_ count: Int, _ tail: [String]) -> String {
            let kept = Set(ranked.prefix(count).map(\.cli))
            return (glance.limits.filter { kept.contains($0.cli) }.map { "\($0.cli.name) \(used($0.fullest(at: now).reading))\(old($0))" } + tail).joined(separator: " · ")
        }
        return stride(from: ranked.count, through: 1, by: -1).map { line($0, tail) } + (aged ? [line(1, moment.receivedAt.map { [shortClock($0)] } ?? [])] : [])
    }
    func spokenLimits(_ moment: GlanceMoment) -> String {
        guard let glance = moment.glance else { return trouble(moment.trouble ?? .unreachable) }
        guard !glance.limits.isEmpty else { return noLimits }
        var parts = [limitsTitle] + glance.limits.map { row in
            (["\(row.cli.name) \(windows(row, now: moment.now, long: true))"] + (moment.limitAge(row).map { [age($0)] } ?? [])).joined(separator: " ")
        }
        if moment.isDim || moment.isLate { parts.append(asOf(moment)) }
        if let reason = moment.trouble { parts.append(trouble(reason, short: true)) }
        return parts.joined(separator: ", ")
    }

    // MARK: 시각과 까닭

    /// "14:20". 오늘이 아니면 날짜를 붙인다. 영어는 기기 지역의 관례("2:20 PM").
    func clock(_ date: Date, now: Date = Date()) -> String {
        let time = format(date, ko: "HH:mm", en: "jmm")
        return Calendar.current.isDate(date, inSameDayAs: now) ? time : "\(format(date, ko: "M/d", en: "Md")) \(time)"
    }
    /// 좁은 자리의 시각: 영어의 AM·PM 을 뺀다.
    func shortClock(_ date: Date) -> String { format(date, ko: "HH:mm", en: "Jmm") }
    func asOf(_ moment: GlanceMoment) -> String {
        moment.receivedAt.map { String(localized: "\(clock($0, now: moment.now)) 기준", bundle: bundle) } ?? ""
    }
    private func format(_ date: Date, ko: String, en: String) -> String {
        let formatter = DateFormatter()
        switch language {
        case .ko: formatter.locale = Locale(identifier: "ko_KR"); formatter.dateFormat = ko
        case .en:
            formatter.locale = Locale(identifier: "en_" + (Locale.autoupdatingCurrent.region?.identifier ?? "US"))
            formatter.setLocalizedDateFormatFromTemplate(en)
        }
        return formatter.string(from: date)
    }

    /// 값을 받지 못한 까닭. `short` 는 값 옆에 붙는 몇 글자, 아니면 할 일까지 적은 한 문장.
    func trouble(_ trouble: GlanceTrouble, short: Bool = false) -> String {
        switch trouble {
        case .unlinked: short ? String(localized: "연결 없음", bundle: bundle) : String(localized: "앱에서 Mac에 연결하면 여기에 보입니다", bundle: bundle)
        case .locked: short ? String(localized: "잠금 해제 필요", bundle: bundle) : String(localized: "iPhone 잠금을 한 번 풀면 보입니다", bundle: bundle)
        case .outdated: short ? String(localized: "Mac 업데이트 필요", bundle: bundle) : String(localized: "Mac의 IAMCEO를 업데이트해 주세요", bundle: bundle)
        case .unreachable: short ? String(localized: "연결 끊김", bundle: bundle) : String(localized: "Mac에 닿지 않습니다", bundle: bundle)
        case .tailscaleOff: short ? String(localized: "Tailscale 꺼짐", bundle: bundle) : String(localized: "이 iPhone의 Tailscale을 켜 주세요", bundle: bundle)
        case .refused: short ? String(localized: "다시 연결 필요", bundle: bundle) : String(localized: "앱에서 Mac에 다시 연결해 주세요", bundle: bundle)
        case .unreadable: short ? String(localized: "확인하지 못함", bundle: bundle) : String(localized: "Mac의 답을 읽지 못했습니다", bundle: bundle)
        }
    }
    var refresh: String { String(localized: "새로 고침", bundle: bundle) }

    /// 화면을 읽어 주는 한 문장.
    func spoken(_ moment: GlanceMoment) -> String {
        guard let glance = moment.glance else { return trouble(moment.trouble ?? .unreachable) }
        var parts = [workLine(glance.work), hostLines(glance.host)[0]]
        if moment.isDim || moment.isLate { parts.append(asOf(moment)) }
        if let reason = moment.trouble { parts.append(trouble(reason, short: true)) }
        return parts.joined(separator: ", ")
    }
}
