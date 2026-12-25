import Foundation
import Observation

// T(F6): 설정 → AI 모델의 '사용량'(GET /api/usage). 팀원·프로젝트·날짜별로 CLI 가 보고한 값을 그대로 보인다.
// 0.4.0: 토큰은 네 갈래(새 입력·캐시 쓰기·캐시 읽기·출력)로 오고, 날짜마다 AI 별 몫이 있다. 갈래가 없는 옛 서버의 토큰은 실제보다 훨씬 적다.
// 비용은 Claude Code 가(Gemini 팀장은 Antigravity CLI 가) 보고한 금액이고 Codex 는 토큰만 보고한다. 앱은 아무것도 계산해 채우지 않는다(없으면 없다고 보인다).
// 옛 서버는 경로를 모른다(404): 그때 이 묶음은 보이지 않는다.

/// 0.4.0: 토큰의 네 갈래. 합계는 네 값의 합이다.
struct UsageTokens: Decodable, Sendable, Equatable {
    /// 캐시에 없어 새로 읽은 입력.
    var input = 0
    /// 다음에 다시 읽으려고 저장한 입력.
    var cacheWrite = 0
    /// 앞의 대화를 다시 읽은 몫. 보통 가장 크고 값이 싸다.
    var cacheRead = 0
    var output = 0

    var total: Int { input + cacheWrite + cacheRead + output }

    private enum Keys: String, CodingKey { case input, cacheWrite, cacheRead, output }
    init(input: Int = 0, cacheWrite: Int = 0, cacheRead: Int = 0, output: Int = 0) {
        self.input = input; self.cacheWrite = cacheWrite; self.cacheRead = cacheRead; self.output = output
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        func count(_ key: Keys) throws -> Int { max(0, try c.decode(Int.self, forKey: key)) }
        input = try count(.input); cacheWrite = try count(.cacheWrite); cacheRead = try count(.cacheRead); output = try count(.output)
    }
}

/// CLI 가 보고한 값의 합. 그 범위에서 보고한 기록이 없으면 nil(0 과 다르다).
struct UsageAmounts: Sendable, Equatable {
    var costUsd: Double?
    var inputTokens: Int?
    var outputTokens: Int?
    /// 0.4.0 서버의 네 갈래. 옛 서버이거나 토큰을 보고한 기록이 없으면 nil.
    var split: UsageTokens?

    init(costUsd: Double? = nil, inputTokens: Int? = nil, outputTokens: Int? = nil, split: UsageTokens? = nil) {
        self.costUsd = costUsd; self.inputTokens = inputTokens; self.outputTokens = outputTokens; self.split = split
    }

    fileprivate enum Keys: String, CodingKey { case costUsd, inputTokens, outputTokens, tokens }
    fileprivate init(_ decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        costUsd = c.lenient(Double.self, forKey: .costUsd).flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
        inputTokens = c.lenient(Int.self, forKey: .inputTokens).flatMap { $0 >= 0 ? $0 : nil }
        outputTokens = c.lenient(Int.self, forKey: .outputTokens).flatMap { $0 >= 0 ? $0 : nil }
        split = c.lenient(UsageTokens.self, forKey: .tokens)
    }

    /// 두 몫의 합. 한쪽에만 있는 값은 그 값, 둘 다 없으면 없다.
    static func + (a: UsageAmounts, b: UsageAmounts) -> UsageAmounts {
        func sum<T: AdditiveArithmetic>(_ x: T?, _ y: T?) -> T? { x == nil && y == nil ? nil : (x ?? .zero) + (y ?? .zero) }
        let split = a.split.map { x in b.split.map { UsageTokens(input: x.input + $0.input, cacheWrite: x.cacheWrite + $0.cacheWrite, cacheRead: x.cacheRead + $0.cacheRead, output: x.output + $0.output) } ?? x } ?? b.split
        return UsageAmounts(costUsd: sum(a.costUsd, b.costUsd), inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), split: split)
    }

    /// 토큰의 합. 보고한 것이 없으면 nil.
    var tokens: Int? { split?.total ?? legacyTokens }
    private var legacyTokens: Int? { inputTokens == nil && outputTokens == nil ? nil : (inputTokens ?? 0) + (outputTokens ?? 0) }
}

struct UsageMemberRow: Decodable, Sendable, Equatable, Identifiable {
    var memberId: String
    var projectId: String
    var name: String
    /// root · conductor · worker
    var kind: String
    /// claude · codex · gemini(도중에 CLI 를 바꾸면 여럿)
    var providers: [String]
    /// 팀원을 닫아 명부에 없다.
    var removed: Bool
    var lastAt: String
    var amounts: UsageAmounts
    /// 0.4.0: AI 를 둘 이상 쓴 팀원의 AI 별 몫. 옛 서버거나 하나만 썼으면 비어 있다.
    var shares: [UsageProviderAmounts] = []
    var id: String { memberId }
    /// AI 별 몫. 하나만 썼으면 그 AI 가 전부이고, 여럿인데 몫을 모르면(옛 서버) nil.
    var byProvider: [UsageProviderAmounts]? {
        if providers.count == 1 { return [UsageProviderAmounts(provider: providers[0], amounts: amounts)] }
        return shares.isEmpty ? nil : shares
    }

    enum CodingKeys: String, CodingKey { case memberId, projectId, name, kind, providers, removed, lastAt, shares }
    init(memberId: String, projectId: String, name: String, kind: String = "worker", providers: [String] = ["claude"], removed: Bool = false, lastAt: String = "", amounts: UsageAmounts, shares: [UsageProviderAmounts] = []) {
        self.memberId = memberId; self.projectId = projectId; self.name = name; self.kind = kind; self.providers = providers; self.removed = removed; self.lastAt = lastAt; self.amounts = amounts; self.shares = shares
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        memberId = try c.decode(String.self, forKey: .memberId)
        projectId = c.lenient(String.self, forKey: .projectId) ?? ""
        name = c.lenient(String.self, forKey: .name) ?? ""
        kind = c.lenient(String.self, forKey: .kind) ?? "worker"
        providers = c.lenientArray(String.self, forKey: .providers) ?? []
        removed = c.lenient(Bool.self, forKey: .removed) ?? false
        lastAt = c.lenient(String.self, forKey: .lastAt) ?? ""
        amounts = try UsageAmounts(decoder)
        shares = c.lenientArray(UsageProviderAmounts.self, forKey: .shares) ?? []
    }
}

struct UsageProjectRow: Decodable, Sendable, Equatable, Identifiable {
    var projectId: String
    var name: String
    var archived: Bool
    /// 그 기간에 수치가 있는 팀원 수(닫은 팀원 포함).
    var members: Int
    var amounts: UsageAmounts
    var id: String { projectId }

    enum CodingKeys: String, CodingKey { case projectId, name, archived, members }
    init(projectId: String, name: String, archived: Bool = false, members: Int = 1, amounts: UsageAmounts) {
        self.projectId = projectId; self.name = name; self.archived = archived; self.members = members; self.amounts = amounts
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try c.decode(String.self, forKey: .projectId)
        name = c.lenient(String.self, forKey: .name) ?? ""
        archived = c.lenient(Bool.self, forKey: .archived) ?? false
        members = c.lenient(Int.self, forKey: .members) ?? 0
        amounts = try UsageAmounts(decoder)
    }
}

struct UsageDayRow: Decodable, Sendable, Equatable, Identifiable {
    /// 서버가 도는 Mac 의 날짜(YYYY-MM-DD).
    var day: String
    var amounts: UsageAmounts
    /// 0.4.0: 그날의 AI 별 몫. 옛 서버면 비어 있다.
    var providers: [UsageProviderAmounts]
    var id: String { day }

    enum CodingKeys: String, CodingKey { case day, providers }
    init(day: String, amounts: UsageAmounts, providers: [UsageProviderAmounts] = []) { self.day = day; self.amounts = amounts; self.providers = providers }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = try c.decode(String.self, forKey: .day)
        amounts = try UsageAmounts(decoder)
        providers = c.lenientArray(UsageProviderAmounts.self, forKey: .providers) ?? []
    }
}

/// 한 AI 의 몫.
struct UsageProviderAmounts: Decodable, Sendable, Equatable {
    var provider: String
    var amounts: UsageAmounts

    enum CodingKeys: String, CodingKey { case provider }
    init(provider: String, amounts: UsageAmounts) { self.provider = provider; self.amounts = amounts }
    init(from decoder: Decoder) throws {
        provider = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .provider)
        amounts = try UsageAmounts(decoder)
    }
}

/// 계정 한도의 마지막 사용률(계정 전체 값이라 팀원별로 나누지 않는다).
struct UsageLimitWindow: Decodable, Sendable, Equatable, Identifiable {
    var provider: String
    /// Claude: five_hour · seven_day(_opus 등), Codex: primary · secondary, Gemini: 한도 묶음의 이름 그대로
    var window: String
    var windowMinutes: Int?
    var usedPct: Double
    var resetsAt: String?
    var observedAt: String
    var id: String { "\(provider).\(window)" }

    enum CodingKeys: String, CodingKey { case provider, window, windowMinutes, usedPct, resetsAt, observedAt }
    init(provider: String, window: String, windowMinutes: Int?, usedPct: Double, resetsAt: String? = nil, observedAt: String = "") {
        self.provider = provider; self.window = window; self.windowMinutes = windowMinutes; self.usedPct = usedPct; self.resetsAt = resetsAt; self.observedAt = observedAt
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.decode(String.self, forKey: .provider)
        window = try c.decode(String.self, forKey: .window)
        usedPct = try c.decode(Double.self, forKey: .usedPct)
        windowMinutes = c.lenient(Int.self, forKey: .windowMinutes)
        resetsAt = c.lenient(String.self, forKey: .resetsAt)
        observedAt = c.lenient(String.self, forKey: .observedAt) ?? ""
    }
}

extension UsageLimitWindow {
    /// Gemini 한도 묶음의 뜻. Antigravity CLI 는 창의 길이도, 어느 모델의 한도인지도 따로 알려 주지 않아 묶음 ID 로 안다(server/gemini-quota.ts 와 같은 이름).
    private var bucket: (models: String?, minutes: Int)? {
        guard provider == RankSettingsCLI.gemini.rawValue else { return nil }
        let id = window.lowercased()
        guard let minutes = id.hasSuffix("-5h") ? 300 : id.hasSuffix("-weekly") ? 10_080 : nil else { return nil }
        if id == "gemini-5h" || id == "gemini-weekly" { return (nil, minutes) }
        if id.hasPrefix("3p-") { return ("Antigravity Claude·GPT", minutes) }
        return id.hasPrefix("gemini-argon") ? ("Gemini 4 Argon", minutes) : nil
    }
    /// 창의 길이(분). 모르면 nil.
    var minutes: Int? { windowMinutes ?? bucket?.minutes }
    /// 그 AI 의 기본 한도가 아니라 따로 세는 모델들의 한도이면 그 이름(Antigravity 안의 Claude·GPT, Gemini 4 Argon). 요약에는 싣지 않는다.
    var separateModels: String? { bucket?.models }
    /// 초기화 시각이 지났는데 새 값을 아직 읽지 못했다: usedPct 는 지금 값이 아니다.
    func isReset(at now: Date) -> Bool { parseISODate(resetsAt).map { $0 <= now } ?? false }
    /// 지금 값으로 보일 사용률. 초기화된 창이면 nil.
    func used(at now: Date) -> Double? { isReset(at: now) ? nil : usedPct }
}

struct UsageReport: Decodable, Sendable, Equatable {
    var generatedAt: String
    var days: Int
    var from: String
    var to: String
    var retentionDays: Int
    var totals: UsageAmounts
    var members: [UsageMemberRow]
    var projects: [UsageProjectRow]
    var daily: [UsageDayRow]
    /// 서버의 limitWindows(초기화된 창도 있다). 그 칸이 없는 옛 서버면 limits.
    var limits: [UsageLimitWindow]
    /// 0.4.0: 이 날짜부터 토큰을 센다. 그 앞의 날은 비용만 있다. 이 기간에 그런 날이 없으면 nil.
    var tokensFrom: String?
    /// 0.4.0: 지난 기록의 토큰을 다시 세는 중이다.
    var tokensPending: Bool

    enum CodingKeys: String, CodingKey { case generatedAt, days, from, to, retentionDays, totals, members, projects, daily, limits, limitWindows, tokensFrom, tokensPending }
    private struct Totals: Decodable { let value: UsageAmounts; init(from decoder: Decoder) throws { value = try UsageAmounts(decoder) } }

    init(generatedAt: String = "", days: Int = 7, from: String = "", to: String = "", retentionDays: Int = 90, totals: UsageAmounts = UsageAmounts(),
         members: [UsageMemberRow] = [], projects: [UsageProjectRow] = [], daily: [UsageDayRow] = [], limits: [UsageLimitWindow] = [],
         tokensFrom: String? = nil, tokensPending: Bool = false) {
        self.generatedAt = generatedAt; self.days = days; self.from = from; self.to = to; self.retentionDays = retentionDays
        self.totals = totals; self.members = members; self.projects = projects; self.daily = daily; self.limits = limits
        self.tokensFrom = tokensFrom; self.tokensPending = tokensPending
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // 팀원 목록이 없으면 이 경로의 답이 아니다. 읽지 못한 줄 하나는 그 줄만 버린다.
        members = try c.requiredLossyArray(UsageMemberRow.self, forKey: .members)
        generatedAt = c.lenient(String.self, forKey: .generatedAt) ?? ""
        days = c.lenient(Int.self, forKey: .days) ?? 7
        from = c.lenient(String.self, forKey: .from) ?? ""
        to = c.lenient(String.self, forKey: .to) ?? ""
        retentionDays = c.lenient(Int.self, forKey: .retentionDays) ?? 90
        totals = c.lenient(Totals.self, forKey: .totals)?.value ?? UsageAmounts()
        projects = c.lenientArray(UsageProjectRow.self, forKey: .projects) ?? []
        daily = c.lenientArray(UsageDayRow.self, forKey: .daily) ?? []
        limits = c.lenientArray(UsageLimitWindow.self, forKey: .limitWindows) ?? c.lenientArray(UsageLimitWindow.self, forKey: .limits) ?? []
        tokensFrom = c.lenient(String.self, forKey: .tokensFrom)
        tokensPending = c.lenient(Bool.self, forKey: .tokensPending) ?? false
    }

    /// 토큰이 믿을 만한가: 갈래가 오는 서버이거나, 이 기간에 토큰을 보고한 기록이 아예 없다. 옛 서버의 토큰은 실제보다 훨씬 적어 크게 보이지 않는다.
    var tokensReliable: Bool { totals.split != nil || totals.tokens == nil }
}

/// 무엇으로 볼지.
enum UsageMetric: String, CaseIterable, Hashable, Sendable {
    case tokens, cost
    var title: String {
        switch self {
        case .tokens: String(localized: "토큰")
        case .cost: String(localized: "비용")
        }
    }
    static var items: [(value: UsageMetric, title: String)] { allCases.map { ($0, $0.title) } }
    var other: UsageMetric { self == .tokens ? .cost : .tokens }

    func number(_ amounts: UsageAmounts) -> Double? {
        switch self {
        case .tokens: amounts.tokens.map(Double.init)
        case .cost: amounts.costUsd
        }
    }

    /// 이 보고를 볼 수 있는 단위. 옛 서버의 토큰은 바르지 않아 비용이 있으면 비용만, 비용을 보고한 AI 가 없으면 토큰만이다.
    static func choices(_ report: UsageReport) -> [UsageMetric] {
        if report.totals.costUsd == nil { return [.tokens] }
        return report.tokensReliable && report.totals.tokens != nil ? [.tokens, .cost] : [.cost]
    }
}

/// 화면 글자. 시험이 같은 함수를 부른다.
enum UsageText {
    static let periods: [(value: Int, title: String)] = [(1, String(localized: "오늘")), (7, String(localized: "\(7)일")), (30, String(localized: "\(30)일"))]

    /// "$12.34". 0보다 크지만 1센트가 안 되면 "<$0.01".
    static func cost(_ usd: Double, locale: Locale = .current) -> String {
        if usd > 0 && usd < 0.005 { return "<$0.01" }
        return "$" + usd.formatted(.number.precision(.fractionLength(2)).locale(locale))
    }

    /// 큰 수를 읽기 쉽게: 한국어 "34.5억"·"2,186만", 영어 "3.45B"·"21.9M".
    static func tokenCount(_ count: Int, locale: Locale = .current) -> String {
        guard locale.language.languageCode == .korean, count >= 10_000 else {
            return count.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)).locale(locale))
        }
        let (value, unit) = count < 100_000_000 ? (Double(count) / 10_000, "만") : (Double(count) / 100_000_000, "억")
        // 100 이 안 되면 소수 한 자리, 억이 한 자릿수면 두 자리(1.26억).
        let digits = value >= 100 ? 0 : unit == "억" && value < 10 ? 2 : 1
        // 9,999.7만은 반올림하면 10,000만이다: 그때는 1억으로 적는다.
        if unit == "만", value.rounded() >= 10_000 { return "1억" }
        return value.formatted(.number.precision(.fractionLength(0...digits)).locale(locale)) + unit
    }

    static func tokens(_ count: Int, locale: Locale = .current) -> String { String(localized: "토큰 \(tokenCount(count, locale: locale))") }

    /// 고른 단위의 값: "34.5억", "$5.50". 보고한 것이 없으면 "—".
    static func value(_ amounts: UsageAmounts, _ metric: UsageMetric, locale: Locale = .current) -> String {
        switch metric {
        case .tokens: amounts.tokens.map { tokenCount($0, locale: locale) } ?? "—"
        case .cost: amounts.costUsd.map { cost($0, locale: locale) } ?? "—"
        }
    }
    static func value(_ number: Double, _ metric: UsageMetric, locale: Locale = .current) -> String {
        metric == .cost ? cost(number, locale: locale) : tokenCount(Int(number), locale: locale)
    }

    /// 전체에서 차지하는 몫: "95.7%", 아주 작으면 "<0.1%".
    static func share(_ part: Double, of whole: Double, locale: Locale = .current) -> String {
        guard whole > 0, part > 0 else { return "0%" }
        let percent = part / whole * 100
        if percent < 0.05 { return "<0.1%" }
        // 100% 가 아닌데 100% 로 적지 않는다.
        let shown = part < whole ? min(percent, 99.9) : percent
        return shown.formatted(.number.precision(.fractionLength(0...1)).locale(locale)) + "%"
    }

    /// 창 길이의 이름: "5시간", "주간", "2시간". 모르는 길이면 nil.
    static func lengthName(_ minutes: Int?) -> String? {
        switch minutes {
        case 300: String(localized: "5시간")
        case 10_080: String(localized: "주간")
        case let minutes? where minutes > 0 && minutes % 60 == 0: String(localized: "\(minutes / 60)시간")
        default: nil
        }
    }

    /// 한도 창의 이름. 모르는 창이면 nil(그 창은 보이지 않는다).
    /// Gemini 의 기본 한도는 다른 AI 처럼 "5시간"·"주간", 따로 세는 모델의 한도는 "Gemini 4 Argon 주간". 모르는 묶음은 이름을 그대로 쓴다.
    static func windowLabel(_ limit: UsageLimitWindow) -> String? {
        if limit.provider == RankSettingsCLI.gemini.rawValue {
            if let length = lengthName(limit.minutes) { return limit.separateModels.map { "\($0) \(length)" } ?? length }
            let name = limit.window.trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? nil : name
        }
        let model: String? = {
            guard limit.provider == "claude", let range = limit.window.range(of: #"^(five_hour|seven_day)_"#, options: .regularExpression) else { return nil }
            let rest = limit.window[range.upperBound...]
            return rest.isEmpty ? nil : rest.prefix(1).uppercased() + rest.dropFirst()
        }()
        guard let base = lengthName(limit.windowMinutes) else { return nil }
        return model.map { "\(base) \($0)" } ?? base
    }

    static func percent(_ value: Double) -> String { "\(Int(value.rounded()))%" }

    /// 창 하나의 값: "23%", 초기화된 창은 위젯과 같은 말로 "초기화됨".
    static func used(_ limit: UsageLimitWindow, now: Date = Date()) -> String {
        limit.used(at: now).map(percent) ?? String(localized: "glance.reset", defaultValue: "초기화됨")
    }
    /// 초기화된 창에 붙이는 설명.
    static var resetNote: String { String(localized: "초기화된 뒤 새 값을 아직 읽지 못했습니다") }

    /// 지금 값으로 보이는 것 가운데 가장 오래된 것을 본 때(위젯과 같다). 모두 초기화됐으면 nil.
    static func observedAt(_ limits: [UsageLimitWindow], now: Date) -> String? {
        limits.filter { !$0.isReset(at: now) && parseISODate($0.observedAt) != nil }
            .min { parseISODate($0.observedAt)! < parseISODate($1.observedAt)! }?.observedAt
    }

    /// 줄 제목이 모델 이름을 이미 적은 자리의 창 이름(길이만).
    static func shortLabel(_ limit: UsageLimitWindow) -> String? {
        limit.separateModels == nil ? windowLabel(limit) : lengthName(limit.minutes)
    }

    /// 날짜 줄 이름: 오늘 · 어제 · 11월 12일 (목).
    static func dayLabel(_ day: String, now: Date = Date()) -> String {
        guard let date = noon(day) else { return day }
        if Calendar.current.isDate(date, inSameDayAs: now) { return String(localized: "오늘") }
        if let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: now), Calendar.current.isDate(date, inSameDayAs: yesterday) { return String(localized: "어제") }
        return appFormatted(date, ko: "M월 d일 (E)", en: "EEEMMMd")
    }

    /// 그래프 아래의 짧은 날짜: 오늘 · 12/19.
    static func axisDay(_ day: String, now: Date = Date()) -> String {
        guard let date = noon(day) else { return day }
        return Calendar.current.isDate(date, inSameDayAs: now) ? String(localized: "오늘") : appFormatted(date, ko: "M/d", en: "Md")
    }

    private static let gregorian = Calendar(identifier: .gregorian)
    /// "YYYY-MM-DD" 의 한낮(이 기기 시간). 날짜 글자를 만드는 데만 쓴다.
    private static func noon(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }

    /// 첫날부터 끝날까지 하루도 빠짐없이. 쓰지 않은 날도 그래프에 자리가 있다.
    static func days(from: String, to: String) -> [String] {
        guard let first = noon(from), let last = noon(to), first <= last else { return [] }
        var days: [String] = [], at = first
        while at <= last, days.count < 400 {
            let part = gregorian.dateComponents([.year, .month, .day], from: at)
            days.append(String(format: "%04d-%02d-%02d", part.year ?? 0, part.month ?? 0, part.day ?? 0))
            guard let next = gregorian.date(byAdding: .day, value: 1, to: at) else { break }
            at = next
        }
        return days
    }

    /// `pm`: 그 프로젝트에 비서가 있어 총괄이 PM 인가.
    static func memberHint(_ row: UsageMemberRow, projectName: String?, pm: Bool = false) -> String {
        var parts: [String] = []
        if let projectName, !projectName.isEmpty { parts.append(projectName) }
        parts.append(rankName(row.kind, pm: pm))
        if !row.providers.isEmpty { parts.append(row.providers.map(providerName).joined(separator: "·")) }
        if row.removed { parts.append(String(localized: "닫음")) }
        return parts.joined(separator: " · ")
    }

    static func projectHint(_ row: UsageProjectRow) -> String {
        var parts = [String(localized: "\(row.members)명")]
        if row.archived { parts.append(String(localized: "보관됨")) }
        return parts.joined(separator: " · ")
    }

    /// 합계 줄의 기간: "11월 7일 (토) – 오늘". 하루면 그날만.
    static func totalHint(_ report: UsageReport, now: Date = Date()) -> String {
        report.from.isEmpty || report.from == report.to ? dayLabel(report.to, now: now) : "\(dayLabel(report.from, now: now)) – \(dayLabel(report.to, now: now))"
    }

    /// 묶음 아래 설명. 다른 앱의 숫자와 다를 수 있는 까닭이 먼저다. `gemini`: 이 보고에 Gemini 의 수치가 있을 때만 Antigravity CLI 를 함께 적는다.
    static func footnote(retentionDays: Int, gemini: Bool = false) -> String {
        let scope = String(localized: "IAMCEO에서 일한 AI가 쓴 양만 셉니다. 터미널이나 다른 앱에서 쓴 양까지 세는 앱과는 숫자가 다를 수 있습니다.")
        let cost = gemini
            ? String(localized: "비용은 Claude Code와 Antigravity CLI(Gemini)가 보고한 금액이며, 구독 요금제라면 실제로 내는 돈과 다릅니다. Codex는 비용을 알려 주지 않습니다.")
            : String(localized: "비용은 Claude Code가 보고한 금액이며, 구독 요금제라면 실제로 내는 돈과 다릅니다. Codex는 비용을 알려 주지 않습니다.")
        return "\(scope) \(cost) \(String(localized: "기록은 \(retentionDays)일 동안 보관합니다."))"
    }

    /// 토큰이 없거나 바르지 않은 날이 이 기간에 있으면 그 설명.
    static func tokensNote(_ report: UsageReport, now: Date = Date()) -> String? {
        if !report.tokensReliable { return String(localized: "연결된 Mac의 IAMCEO가 옛 버전이라 토큰을 실제보다 적게 셉니다. 업데이트하면 정확한 토큰 수가 보입니다.") }
        return report.tokensFrom.map { String(localized: "토큰은 \(dayLabel($0, now: now))부터 셌습니다. 그 전은 비용으로만 볼 수 있습니다.") }
    }

    /// 이 보고에 Gemini 의 수치(팀원 줄이나 한도)가 있는가.
    static func reportsGemini(_ report: UsageReport) -> Bool {
        let gemini = RankSettingsCLI.gemini.rawValue
        return report.members.contains { $0.providers.contains(gemini) } || report.limits.contains { $0.provider == gemini }
    }
}

/// 설정 화면이 쥐는 사용량 상태. 연결이 바뀌면 앞 서버의 값을 지운다.
@MainActor @Observable final class UsagePanel {
    private(set) var report: UsageReport?
    /// 서버가 사용량을 모른다(옛 서버). 이때 묶음을 보이지 않는다.
    private(set) var unsupported = false
    private(set) var loading = false
    private(set) var error: String?
    /// 고른 기간(1·7·30일). 바꾸면 화면이 다시 읽는다.
    var days = 7
    private var token = 0
    private var owner: ObjectIdentifier?

    func attach(_ api: APIClient?) async {
        let id = api.map { ObjectIdentifier($0) }
        if id != owner { reset(); owner = id }
        await load(api)
    }

    func reset() {
        token &+= 1
        report = nil; unsupported = false; loading = false; error = nil
    }

    /// 다시 읽는 동안에도 마지막 값은 그대로 둔다(기간을 바꿔도 빈 칸으로 깜빡이지 않는다).
    func load(_ api: APIClient?) async {
        guard let api else { return }
        token &+= 1
        let mine = token
        loading = true
        defer { if mine == token { loading = false } }
        do {
            let result: UsageReport = try await api.request("/api/usage?days=\(days)")
            guard mine == token else { return }
            report = result; unsupported = false; error = nil
        } catch let failure as APIError where [404, 405, 501].contains(failure.status) {
            guard mine == token else { return }
            report = nil; unsupported = true; error = nil
        } catch is CancellationError {
        } catch {
            guard mine == token, !Task.isCancelled else { return }
            // 화면 언어의 문장(영어 화면은 코드의 영어 문장). 4차 리뷰 ui-7.
            if let failure = error as? APIError, !failure.message.isEmpty { self.error = failure.localizedDescription }
            else if error is URLError { self.error = String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
            else { self.error = String(localized: "사용량을 읽지 못했습니다.") }
        }
    }
}
