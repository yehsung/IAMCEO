import Foundation

// 0.3.4: AI 계정 한도(GET /api/glance 의 limits, shared/glance.ts). 쓴 만큼(%)을 보인다. 계정 메일·요금제는 오지 않는다.

/// 화면의 차례이기도 하다: Claude → Codex → Gemini.
enum GlanceCLI: String, Codable, Sendable, CaseIterable {
    case claude, codex, gemini
    var name: String { switch self { case .claude: "Claude"; case .codex: "Codex"; case .gemini: "Gemini" } }
}

/// 한도의 창 하나.
struct GlanceLimit: Codable, Sendable, Equatable {
    /// 읽지 못하면 nil('—'). 그 창이 아예 없는 것('없음')과 다르다.
    var usedPct: Double?
    var resetsAt: String?
    var observedAt: String

    enum CodingKeys: String, CodingKey { case usedPct, resetsAt, observedAt }
    init(usedPct: Double?, resetsAt: String? = nil, observedAt: String = "") { self.usedPct = usedPct; self.resetsAt = resetsAt; self.observedAt = observedAt }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        usedPct = c.glance(Double.self, .usedPct).flatMap(GlanceHost.percent)
        resetsAt = c.glance(String.self, .resetsAt)
        observedAt = c.glance(String.self, .observedAt) ?? ""
    }
}

enum GlanceLimitWindow: Sendable, CaseIterable { case five, week }

/// 색을 고르는 단계. 화면에 적는 정수로 가른다(95% 라고 적고 94.6 으로 셈하지 않는다).
enum GlanceLimitLevel: Sendable, Equatable {
    case calm, high, full
    init(_ percent: Int) { self = percent >= 95 ? .full : percent >= 80 ? .high : .calm }
}

/// 어느 순간에 그 창을 어떻게 보일지.
enum GlanceLimitReading: Sendable, Equatable {
    /// 그 창이 없는 계정(또는 그 CLI).
    case absent
    case unreadable
    /// 초기화 시각이 지났다: 옛 %는 지금 값이 아니다.
    case reset
    case used(Int, resetsAt: Date?)

    var percent: Int? { if case .used(let percent, _) = self { percent } else { nil } }
    var level: GlanceLimitLevel { percent.map(GlanceLimitLevel.init) ?? .calm }
    var fraction: Double? { percent.map { Double($0) / 100 } }
}

struct GlanceCLILimits: Codable, Sendable, Equatable, Identifiable {
    var cli: GlanceCLI
    var five: GlanceLimit?
    var week: GlanceLimit?
    var id: GlanceCLI { cli }

    enum CodingKeys: String, CodingKey { case cli, five, week }
    init(_ cli: GlanceCLI, five: GlanceLimit? = nil, week: GlanceLimit? = nil) { self.cli = cli; self.five = five; self.week = week }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cli = try c.decode(GlanceCLI.self, forKey: .cli)
        five = c.glance(GlanceLimit.self, .five); week = c.glance(GlanceLimit.self, .week)
    }

    subscript(window: GlanceLimitWindow) -> GlanceLimit? { window == .five ? five : week }

    func reading(_ window: GlanceLimitWindow, at now: Date) -> GlanceLimitReading {
        guard let limit = self[window] else { return .absent }
        let resets = limit.resetsAt.flatMap(GlanceDate.parse)
        if let resets, resets <= now { return .reset }
        return limit.usedPct.map { .used(Int($0.rounded()), resetsAt: resets) } ?? .unreadable
    }

    /// 더 찬 창. 초기화된 창은 견주지 않고, 쓸 수 있는 값이 하나도 없으면 있는 창의 상태를 돌려준다.
    func fullest(at now: Date) -> (window: GlanceLimitWindow, reading: GlanceLimitReading) {
        let all = GlanceLimitWindow.allCases.map { (window: $0, reading: reading($0, at: now)) }
        let used = all.filter { $0.reading.percent != nil }
        if let first = used.first { return used.dropFirst().reduce(first) { $1.reading.percent! > $0.reading.percent! ? $1 : $0 } }
        return all.first { $0.reading == .reset } ?? all.first { $0.reading == .unreadable } ?? all[1]
    }

    /// 지금 보이는 값 가운데 가장 오래된 것을 본 때.
    func observedAt(_ now: Date) -> Date? {
        GlanceLimitWindow.allCases.filter { reading($0, at: now).percent != nil }.compactMap { self[$0].flatMap { GlanceDate.parse($0.observedAt) } }.min()
    }
}

extension GlanceMoment {
    /// 이만큼 새로 재지 않은 한도에는 나이를 붙인다(그 CLI 가 돌지 않아 새 값이 없다).
    static let limitOldAfter: TimeInterval = 30 * 60

    /// 그 CLI 의 값이 묵었으면 그 나이. 이 기기가 받은 것 자체가 오래됐으면 그 시각은 따로 보이므로, 받을 때 이미 묵어 있던 것만 가린다.
    func limitAge(_ limits: GlanceCLILimits) -> TimeInterval? {
        guard let observed = limits.observedAt(now) else { return nil }
        let reference = isLate || trouble != nil ? receivedAt ?? now : now
        return reference.timeIntervalSince(observed) > Self.limitOldAfter ? now.timeIntervalSince(observed) : nil
    }

    /// 새 값을 받지 못해도 그림이 달라져야 하는 때. 타임라인에 칸을 하나씩 넣는다.
    /// - 받은 지 오래되어 시각을 보이고(lateAfter) 흐려지는 때(oldAfter)
    /// - 한도를 보이면 초기화되는 때. `countdown` 은 남은 시간을 글로 적는 위젯: 그 글도 따라 줄어들게 한다.
    func changes(limits: Bool = false, countdown: Bool = false) -> [Date] {
        guard let glance, let receivedAt else { return [] }
        var dates = trouble == nil ? [Self.lateAfter, Self.oldAfter].map { receivedAt.addingTimeInterval($0) } : []
        if limits {
            dates += glance.limits.flatMap { [$0.five, $0.week] }.compactMap { $0?.resetsAt.flatMap(GlanceDate.parse) }
            if countdown {
                dates += (1...4).map { now.addingTimeInterval(Double($0) * 15 * 60) } + (2...12).map { now.addingTimeInterval(Double($0) * 3600) }
            }
        }
        return Set(dates.filter { $0 > now }).sorted()
    }
}
