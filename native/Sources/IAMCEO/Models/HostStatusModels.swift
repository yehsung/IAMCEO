import Foundation
import Observation

// 0.3.0 '메인 컴퓨터' 상태 카드(GET /api/host, capabilities.hostStatus). 명세: .pumasi/secretary/SPEC-host-status-0.3.0.md
// 서버는 숫자만 주고 사람이 읽는 글은 앱이 만든다(HostStatusText). 홈 맨 위 카드와 자세히 보기 시트가 같은 값을 쓴다.
// 옛 서버(capabilities 에 hostStatus 가 없거나 /api/host 가 404)와 샘플 작업 공간에서는 카드가 없다(홈은 0.2.14 그대로).

/// CPU. 사용률은 서버가 요청과 요청 사이에서 잰다. 읽지 못한 값은 nil.
struct HostCPU: Decodable, Sendable, Equatable {
    var usagePct: Double?
    var load1: Double?
    var load5: Double?
    var load15: Double?
    var cores: Int?

    enum CodingKeys: String, CodingKey { case usagePct, load1, load5, load15, cores }
    init(usagePct: Double? = nil, load1: Double? = nil, load5: Double? = nil, load15: Double? = nil, cores: Int? = nil) {
        self.usagePct = usagePct; self.load1 = load1; self.load5 = load5; self.load15 = load15; self.cores = cores
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        usagePct = c.lenient(Double.self, forKey: .usagePct).flatMap(HostStatus.percent)
        load1 = c.lenient(Double.self, forKey: .load1).flatMap(HostStatus.nonNegative)
        load5 = c.lenient(Double.self, forKey: .load5).flatMap(HostStatus.nonNegative)
        load15 = c.lenient(Double.self, forKey: .load15).flatMap(HostStatus.nonNegative)
        cores = c.lenient(Int.self, forKey: .cores).flatMap { $0 > 0 ? $0 : nil }
    }
}

/// 메모리. 바이트는 Double 로 읽는다(JSON 정수·소수 모두 받는다).
struct HostMemory: Decodable, Sendable, Equatable {
    var totalBytes: Double?
    /// Activity Monitor 의 '사용된 메모리'와 같은 셈(서버가 셈한다).
    var usedBytes: Double?
    /// normal · warn · critical. 모르는 값이나 읽지 못하면 nil.
    var pressure: String?
    var swapUsedBytes: Double?

    enum CodingKeys: String, CodingKey { case totalBytes, usedBytes, pressure, swapUsedBytes }
    init(totalBytes: Double? = nil, usedBytes: Double? = nil, pressure: String? = nil, swapUsedBytes: Double? = nil) {
        self.totalBytes = totalBytes; self.usedBytes = usedBytes; self.pressure = pressure; self.swapUsedBytes = swapUsedBytes
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        totalBytes = c.lenient(Double.self, forKey: .totalBytes).flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        usedBytes = c.lenient(Double.self, forKey: .usedBytes).flatMap(HostStatus.nonNegative)
        pressure = c.lenient(String.self, forKey: .pressure).flatMap { ["normal", "warn", "critical"].contains($0) ? $0 : nil }
        swapUsedBytes = c.lenient(Double.self, forKey: .swapUsedBytes).flatMap(HostStatus.nonNegative)
    }

    /// 사용 비율(0~100). 전체나 사용을 모르면 nil.
    var usedPct: Double? {
        guard let totalBytes, let usedBytes else { return nil }
        return min(max(usedBytes / totalBytes * 100, 0), 100)
    }
}

/// 홈 폴더가 든 볼륨. 세 값이 다 있어야 쓴다(하나라도 없으면 카드에서 SSD 를 '—' 로 보인다).
struct HostDisk: Decodable, Sendable, Equatable {
    var totalBytes: Double
    var freeBytes: Double
    var usedPct: Double

    enum CodingKeys: String, CodingKey { case totalBytes, freeBytes, usedPct }
    init(totalBytes: Double, freeBytes: Double, usedPct: Double) { self.totalBytes = totalBytes; self.freeBytes = freeBytes; self.usedPct = usedPct }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        totalBytes = try c.decode(Double.self, forKey: .totalBytes)
        freeBytes = try c.decode(Double.self, forKey: .freeBytes)
        guard totalBytes.isFinite, totalBytes > 0, freeBytes.isFinite, freeBytes >= 0,
              let used = HostStatus.percent(try c.decode(Double.self, forKey: .usedPct)) else {
            throw DecodingError.dataCorruptedError(forKey: .usedPct, in: c, debugDescription: "Invalid disk values")
        }
        usedPct = used
    }
}

/// 배터리. 데스크톱이면 서버가 null 을 준다.
struct HostBattery: Decodable, Sendable, Equatable {
    var percent: Double
    var charging: Bool
    var onAC: Bool

    enum CodingKeys: String, CodingKey { case percent, charging, onAC }
    init(percent: Double, charging: Bool, onAC: Bool) { self.percent = percent; self.charging = charging; self.onAC = onAC }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let value = HostStatus.percent(try c.decode(Double.self, forKey: .percent)) else {
            throw DecodingError.dataCorruptedError(forKey: .percent, in: c, debugDescription: "Invalid battery percent")
        }
        percent = value
        charging = c.lenient(Bool.self, forKey: .charging) ?? false
        onAC = c.lenient(Bool.self, forKey: .onAC) ?? false
    }
}

/// IAMCEO 서버 자신.
struct HostServerInfo: Decodable, Sendable, Equatable {
    var version: String
    var startedAt: String
    var rssMb: Double?
    var dbMb: Double?

    enum CodingKeys: String, CodingKey { case version, startedAt, rssMb, dbMb }
    init(version: String, startedAt: String = "", rssMb: Double? = nil, dbMb: Double? = nil) {
        self.version = version; self.startedAt = startedAt; self.rssMb = rssMb; self.dbMb = dbMb
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = c.lenient(String.self, forKey: .version) ?? ""
        startedAt = c.lenient(String.self, forKey: .startedAt) ?? ""
        rssMb = c.lenient(Double.self, forKey: .rssMb).flatMap(HostStatus.nonNegative)
        dbMb = c.lenient(Double.self, forKey: .dbMb).flatMap(HostStatus.nonNegative)
    }
}

/// 서버가 이미 읽어 둔 CLI 계정(메일 주소·조직은 오지 않는다).
struct HostAccount: Decodable, Sendable, Equatable {
    var cli: String
    /// 모르면 nil.
    var loggedIn: Bool?
    var plan: String?

    enum CodingKeys: String, CodingKey { case cli, loggedIn, plan }
    init(cli: String, loggedIn: Bool?, plan: String? = nil) { self.cli = cli; self.loggedIn = loggedIn; self.plan = plan }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cli = try c.decode(String.self, forKey: .cli)
        loggedIn = c.lenient(Bool.self, forKey: .loggedIn)
        plan = c.lenient(String.self, forKey: .plan).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }
}

/// GET /api/host 의 답(shared/types.ts HostStatus). 관대하게 읽는다: 칸 하나를 읽지 못하면 그 칸만 비운다.
/// `observedAt` 이 없으면 이 경로의 답이 아니다(그때는 읽기 실패로 본다).
struct HostStatus: Decodable, Sendable, Equatable {
    var observedAt: String
    var hostName: String
    var uptimeSec: Double?
    var cpu: HostCPU
    var memory: HostMemory
    var disk: HostDisk?
    var battery: HostBattery?
    var server: HostServerInfo?
    var limits: [UsageLimitWindow]
    var accounts: [HostAccount]

    enum CodingKeys: String, CodingKey { case observedAt, hostName, uptimeSec, cpu, memory, disk, battery, server, limits, accounts }
    init(observedAt: String, hostName: String, uptimeSec: Double? = nil, cpu: HostCPU = HostCPU(), memory: HostMemory = HostMemory(),
         disk: HostDisk? = nil, battery: HostBattery? = nil, server: HostServerInfo? = nil,
         limits: [UsageLimitWindow] = [], accounts: [HostAccount] = []) {
        self.observedAt = observedAt; self.hostName = hostName; self.uptimeSec = uptimeSec; self.cpu = cpu; self.memory = memory
        self.disk = disk; self.battery = battery; self.server = server; self.limits = limits; self.accounts = accounts
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        observedAt = try c.decode(String.self, forKey: .observedAt)
        hostName = c.lenient(String.self, forKey: .hostName)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        uptimeSec = c.lenient(Double.self, forKey: .uptimeSec).flatMap(Self.nonNegative)
        cpu = c.lenient(HostCPU.self, forKey: .cpu) ?? HostCPU()
        memory = c.lenient(HostMemory.self, forKey: .memory) ?? HostMemory()
        disk = c.lenient(HostDisk.self, forKey: .disk)
        battery = c.lenient(HostBattery.self, forKey: .battery)
        server = c.lenient(HostServerInfo.self, forKey: .server)
        limits = (c.lenientArray(UsageLimitWindow.self, forKey: .limits) ?? []).filter { $0.usedPct.isFinite }
        accounts = c.lenientArray(HostAccount.self, forKey: .accounts) ?? []
    }

    static func nonNegative(_ value: Double) -> Double? { value.isFinite && value >= 0 ? value : nil }
    /// 0~100 밖은 잘라 낸다(서버 셈이 잠깐 넘쳐도 계기가 넘치지 않게). 숫자가 아니면 nil.
    static func percent(_ value: Double) -> Double? { value.isFinite ? min(max(value, 0), 100) : nil }
}

/// 카드의 색 단계. 80% 이상은 주의, 95% 이상은 경고(앱에 있는 상태 색: 내 답 기다림 · 오류).
enum HostLevel: Int, Sendable, Comparable {
    case normal, attention, danger

    init(pct: Double?) {
        guard let pct else { self = .normal; return }
        self = pct >= 95 ? .danger : pct >= 80 ? .attention : .normal
    }
    /// 메모리 압박: warn 은 주의, critical 은 경고.
    init(pressure: String?) {
        switch pressure {
        case "critical": self = .danger
        case "warn": self = .attention
        default: self = .normal
        }
    }
    static func < (lhs: HostLevel, rhs: HostLevel) -> Bool { lhs.rawValue < rhs.rawValue }
    var tone: Tone? {
        switch self {
        case .normal: nil
        case .attention: .attention
        case .danger: .danger
        }
    }
}

/// 카드의 한도 한 줄(로그인된 CLI 하나).
struct HostLimitRow: Identifiable, Sendable, Equatable {
    let cli: String
    /// 그 CLI 에서 가장 중요한 창(짧은 창부터).
    let windows: [UsageLimitWindow]
    var id: String { cli }
}

/// 화면 글자와 고르기. 시험이 같은 함수를 부른다.
enum HostStatusText {
    /// 마지막으로 받은 뒤 이만큼 지나면 머리에 '…기준'을 붙인다(10초마다 읽으니 두 번 넘게 놓친 것).
    static let staleAfter: TimeInterval = 30

    static func percent(_ value: Double?) -> String {
        guard let value else { return "—" }
        return "\(Int(value.rounded()))%"
    }

    /// 상세의 사용률(소수 한 자리, 서버가 준 그대로).
    static func precisePercent(_ value: Double?) -> String {
        guard let value else { return "—" }
        return String(format: "%.1f%%", value)
    }

    /// "30.5 GB", "412 GB", "1.8 TB". 저장 공간은 Finder 처럼 1000 단위, 메모리는 Activity Monitor 처럼 1024 단위(`binary`).
    static func bytes(_ value: Double, binary: Bool = false) -> String {
        let unit: Double = binary ? 1024 : 1000
        let units = ["B", "KB", "MB", "GB", "TB", "PB"]
        var amount = max(value, 0), index = 0
        while amount >= unit && index < units.count - 1 { amount /= unit; index += 1 }
        if index == 0 { return "\(Int(amount)) B" }
        // 셋째 자리까지 올라가면 소수를 뺀다(412 GB). 정수로 딱 떨어지면 .0 을 뺀다(64 GB).
        if amount >= 100 || amount.rounded() == (amount * 10).rounded() / 10 { return "\(Int(amount.rounded())) \(units[index])" }
        return String(format: "%.1f %@", amount, units[index])
    }

    /// MB 로 받은 값(서버 메모리·DB).
    static func megabytes(_ value: Double) -> String { bytes(value * 1_000_000) }

    /// "2시간 12분" / "2h 12m". `units` 는 보일 단위 수(카드는 1). 1분이 안 되면 1분으로 적는다.
    static func duration(_ seconds: TimeInterval, units: Int = 2) -> String {
        let value = max(seconds, 60)
        let formatter = DateComponentsFormatter()
        formatter.unitsStyle = .abbreviated
        formatter.maximumUnitCount = units
        formatter.zeroFormattingBehavior = .dropAll
        formatter.allowedUnits = value >= 86_400 ? [.day, .hour] : value >= 3_600 ? [.hour, .minute] : [.minute]
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current == .ko ? Locale(identifier: "ko_KR") : AppLanguage.en.dateLocale
        formatter.calendar = calendar
        return formatter.string(from: value) ?? ""
    }

    static func load(_ value: Double?) -> String { value.map { String(format: "%.2f", $0) } ?? "—" }

    /// 카드 첫 줄: "Mac-mini · 켜진 지 3일 4시간". 배터리로 돌고 있으면 "· 배터리 45%" 를 붙인다.
    static func hostLine(_ status: HostStatus) -> String {
        var parts: [String] = []
        if !status.hostName.isEmpty { parts.append(status.hostName) }
        if let uptime = status.uptimeSec { parts.append(String(localized: "켜진 지 \(duration(uptime))")) }
        if let battery = status.battery, !battery.onAC { parts.append(String(localized: "배터리 \(percent(battery.percent))")) }
        return parts.joined(separator: " · ")
    }

    /// CPU 계기 아래 글: "부하 3.21".
    static func cpuDetail(_ status: HostStatus) -> String? {
        status.cpu.load1.map { String(localized: "부하 \(load($0))") }
    }

    /// 램 계기의 단계: 사용 비율과 메모리 압박 가운데 높은 쪽.
    static func memoryLevel(_ status: HostStatus) -> HostLevel {
        max(HostLevel(pct: status.memory.usedPct), HostLevel(pressure: status.memory.pressure))
    }

    /// 램 계기 아래 글: 압박이 높으면 그것을, 아니면 "39.4 / 64 GB".
    static func memoryDetail(_ status: HostStatus) -> String? {
        switch status.memory.pressure {
        case "critical": return String(localized: "압박 심각")
        case "warn": return String(localized: "압박 높음")
        default: break
        }
        guard let total = status.memory.totalBytes, let used = status.memory.usedBytes else { return nil }
        let whole = bytes(total, binary: true)
        let unit = whole.split(separator: " ").last.map(String.init) ?? ""
        let usedText = bytes(used, binary: true)
        // 같은 단위면 앞쪽 단위를 뺀다("39.4 / 64 GB").
        let head = usedText.hasSuffix(" \(unit)") ? String(usedText.dropLast(unit.count + 1)) : usedText
        return "\(head) / \(whole)"
    }

    /// 압박 단계의 이름(상세).
    static func pressureName(_ pressure: String?) -> String {
        switch pressure {
        case "critical": String(localized: "심각")
        case "warn": String(localized: "높음")
        case "normal": String(localized: "보통")
        default: "—"
        }
    }

    /// SSD 계기 아래 글: "30.5 GB 남음".
    static func diskDetail(_ status: HostStatus) -> String? {
        status.disk.map { String(localized: "\(bytes($0.freeBytes)) 남음") }
    }

    /// 한 CLI 에서 가장 중요한 창. Claude·Codex 는 창 길이(5시간·주간)마다 가장 많이 쓴 창 하나씩(모델별 주간 한도가 더 차 있으면
    /// 그것: 막히는 쪽이 중요하다), 짧은 창부터. Gemini 는 가장 많이 쓴 한도 묶음 하나. 이름을 모르는 창은 뺀다(UsageText 와 같다).
    static func keyWindows(_ cli: RankSettingsCLI, _ limits: [UsageLimitWindow]) -> [UsageLimitWindow] {
        let mine = limits.filter { $0.provider == cli.rawValue && UsageText.windowLabel($0) != nil }
        switch cli {
        case .claude, .codex:
            let lengths = Set(mine.compactMap(\.windowMinutes)).sorted()
            return lengths.compactMap { minutes in
                mine.filter { $0.windowMinutes == minutes }.max { lhs, rhs in
                    lhs.usedPct != rhs.usedPct ? lhs.usedPct < rhs.usedPct : lhs.window.count > rhs.window.count
                }
            }
        case .gemini:
            return mine.max { $0.usedPct < $1.usedPct }.map { [$0] } ?? []
        }
    }

    /// 카드의 한도 줄: 로그인된 CLI(로그인 안 됨으로 확인된 CLI 는 뺀다. 서버가 계정을 아직 읽지 않았으면 한도가 있는 CLI)마다 한 줄.
    static func limitRows(_ status: HostStatus) -> [HostLimitRow] {
        RankSettingsCLI.allCases.compactMap { cli in
            if status.accounts.first(where: { $0.cli == cli.rawValue })?.loggedIn == false { return nil }
            let windows = keyWindows(cli, status.limits)
            return windows.isEmpty ? nil : HostLimitRow(cli: cli.rawValue, windows: windows)
        }
    }

    /// 초기화까지 남은 시간. 초기화 시각을 모르거나 지났으면 nil.
    static func untilReset(_ window: UsageLimitWindow, now: Date = Date()) -> TimeInterval? {
        guard let at = parseISODate(window.resetsAt), at > now else { return nil }
        return at.timeIntervalSince(now)
    }

    /// 카드의 한 창: 짧게는 "2시간 뒤", 길게는 "2시간 뒤 초기화". 남은 시간을 모르면 nil.
    static func resetText(_ window: UsageLimitWindow, long: Bool, now: Date = Date()) -> String? {
        guard let left = untilReset(window, now: now) else { return nil }
        let span = duration(left, units: 1)
        return long ? String(localized: "\(span) 뒤 초기화") : String(localized: "\(span) 뒤")
    }

    /// 상세의 한 창: "14:20 초기화 · 2시간 12분 뒤" (오늘이 아니면 날짜도).
    static func resetHint(_ window: UsageLimitWindow, now: Date = Date()) -> String? {
        guard let at = parseISODate(window.resetsAt), at > now else { return nil }
        let when = Calendar.current.isDate(at, inSameDayAs: now) ? koTime(at) : "\(appFormatted(at, ko: "M월 d일", en: "MMMd")) \(koTime(at))"
        return "\(String(localized: "\(when) 초기화")) · \(String(localized: "\(duration(at.timeIntervalSince(now))) 뒤"))"
    }

    /// 상세의 한도 줄 이름: "Claude 5시간", "Gemini <묶음 이름>".
    static func windowTitle(_ window: UsageLimitWindow) -> String {
        "\(providerName(window.provider)) \(UsageText.windowLabel(window) ?? window.window)"
    }

    /// 상세의 모든 창: Claude → Codex → Gemini, CLI 안에서는 짧은 창부터(같으면 이름 순). 이름을 모르는 창은 뺀다.
    static func allWindows(_ status: HostStatus) -> [UsageLimitWindow] {
        RankSettingsCLI.allCases.flatMap { cli in
            status.limits.filter { $0.provider == cli.rawValue && UsageText.windowLabel($0) != nil }.sorted {
                ($0.windowMinutes ?? .max, $0.window) < ($1.windowMinutes ?? .max, $1.window)
            }
        }
    }

    /// 상세의 계정 줄 아래 글(설정 › AI 계정과 같은 문장).
    static func accountState(_ account: HostAccount) -> String {
        switch account.loggedIn {
        case true?: String(localized: "로그인되어 있습니다")
        case false?: String(localized: "로그인되어 있지 않습니다")
        case nil: String(localized: "계정을 확인하지 못했습니다")
        }
    }

    /// 상세의 배터리 줄 아래 글.
    static func batteryState(_ battery: HostBattery) -> String {
        if battery.charging { return String(localized: "충전 중") }
        return battery.onAC ? String(localized: "전원 연결됨") : String(localized: "배터리 사용 중")
    }

    /// 한도를 마지막으로 본 때(가장 새 것). 없으면 nil.
    static func limitsObservedAt(_ status: HostStatus) -> String? {
        status.limits.max { (parseISODate($0.observedAt) ?? .distantPast) < (parseISODate($1.observedAt) ?? .distantPast) }?.observedAt
    }

    /// 카드 전체를 읽는 글(VoiceOver).
    static func accessibilitySummary(_ status: HostStatus, now: Date = Date()) -> String {
        var parts = [hostLine(status)]
        parts.append("CPU \(percent(status.cpu.usagePct))")
        parts.append([String(localized: "램"), percent(status.memory.usedPct), memoryDetail(status) ?? ""].filter { !$0.isEmpty }.joined(separator: " "))
        parts.append(["SSD", percent(status.disk?.usedPct), diskDetail(status) ?? ""].filter { !$0.isEmpty }.joined(separator: " "))
        for row in limitRows(status) {
            let windows = row.windows.map { window in
                [UsageText.windowLabel(window) ?? "", percent(window.usedPct), resetText(window, long: true, now: now) ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
            }
            parts.append("\(providerName(row.cli)) " + windows.joined(separator: ", "))
        }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// 홈이 쥐는 '메인 컴퓨터' 상태. 홈이 보이고 앱이 앞에 있는 동안만 10초마다 읽는다(`run` 을 부르는 .task 가 화면을 떠나거나
/// 앱이 뒤로 가면 끊는다). 연결이 바뀌면 앞 서버의 값과 지원 여부를 지운다.
@MainActor @Observable final class HostStatusPanel {
    static let interval: Duration = .seconds(10)

    /// 마지막으로 받은 값. 읽기가 실패해도 지우지 않는다(머리에 언제 값인지 보인다).
    private(set) var status: HostStatus?
    /// 마지막으로 값을 받은 때(이 기기의 시계: 서버 시계가 어긋나도 오래됨을 맞게 가른다).
    private(set) var receivedAt: Date?
    /// 이 서버가 /api/host 를 준다(capabilities.hostStatus). nil 은 아직 확인하지 못함.
    private(set) var supported: Bool?
    /// 마지막 읽기가 실패했다.
    private(set) var failed = false
    /// 자세히 보기 시트.
    var detailOpen = false

    @ObservationIgnored private var owner: ObjectIdentifier?
    @ObservationIgnored private weak var ownerAPI: APIClient?
    @ObservationIgnored private let pause: @MainActor (Duration) async throws -> Void

    init(pause: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.pause = pause
    }

    /// 카드를 그릴 값. 샘플·옛 서버·아직 받은 값이 없으면 nil(카드 없음).
    func visibleStatus(isDemo: Bool) -> HostStatus? {
        guard !isDemo, supported == true else { return nil }
        return status
    }

    /// 받은 지 오래된 값이면 그때(머리에 '…기준'으로 보인다). 새 값이면 nil.
    func staleSince(now: Date = Date()) -> Date? {
        guard let receivedAt, now.timeIntervalSince(receivedAt) >= HostStatusText.staleAfter else { return nil }
        return receivedAt
    }

    /// 연결(APIClient)이 바뀌면 앞 서버의 값을 지운다. 같은 연결이면 그대로 둔다.
    func attach(_ api: APIClient?) {
        let id = api.map { ObjectIdentifier($0) }
        if id == owner, api == nil || ownerAPI === api { return }
        owner = id; ownerAPI = api
        status = nil; receivedAt = nil; supported = nil; failed = false; detailOpen = false
    }

    /// `active` 인 동안 지원을 확인하고 곧바로 한 번, 그 뒤 10초마다 읽는다. 끊으면(.task 취소) 멈춘다.
    /// 옛 서버(지원 없음·404)면 더 읽지 않는다.
    func run(_ api: APIClient?, active: Bool) async {
        attach(api)
        guard active, let api else { return }
        while !Task.isCancelled {
            if supported == nil { await probe(api) }
            guard !Task.isCancelled, supported != false else { return }
            if supported == true { await load(api) }
            guard !Task.isCancelled, supported != false else { return }
            do { try await pause(Self.interval) } catch { return }
        }
    }

    /// capabilities.hostStatus 를 본다. 조회가 실패하면 모르는 채로 두고 다음 차례에 다시 본다.
    func probe(_ api: APIClient) async {
        do {
            let capabilities = try await api.capabilities()
            guard !Task.isCancelled, ownerAPI === api else { return }
            supported = capabilities.capabilities?.hostStatus == true
        } catch { /* 다음 차례에 다시 본다 */ }
    }

    func load(_ api: APIClient) async {
        do {
            let value: HostStatus = try await api.request("/api/host")
            guard !Task.isCancelled, ownerAPI === api else { return }
            status = value; receivedAt = Date(); failed = false
        } catch let failure as APIError where [404, 405, 501].contains(failure.status) {
            // 되돌린 옛 서버: 이 연결에서는 카드를 거둔다.
            guard ownerAPI === api else { return }
            supported = false; status = nil; receivedAt = nil; detailOpen = false
        } catch {
            guard !Task.isCancelled, ownerAPI === api else { return }
            failed = true
        }
    }
}
