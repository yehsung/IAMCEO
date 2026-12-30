import Foundation
import Observation

// 0.3.0 '메인 컴퓨터' 상태 카드(GET /api/host, capabilities.hostStatus). 명세: .pumasi/secretary/SPEC-host-status-0.3.0.md
// 서버는 숫자만 주고 사람이 읽는 글은 앱이 만든다(HostStatusText). 홈 맨 위 카드(iPhone 은 한 줄 요약)와 자세히 보기 시트가 같은 값을 쓴다.
// 옛 서버(capabilities 에 hostStatus 가 없거나 /api/host 가 404)와 샘플 작업 공간에서는 카드가 없다(홈은 0.2.14 그대로).
// 지원은 AppStore 가 기능 조회 때 정한다(serverHostStatus). 주는 서버면 값이 오기 전에도 같은 높이의 빈 자리를 먼저 그린다(늦게 끼어들어
// 아래 결재 카드를 밀지 않게).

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

/// 0.5.0: 서버 Mac 의 인터넷 연결(server/network-guard.ts). 지켜보지 않는 서버와 켜진 직후에는 오지 않는다.
struct HostLink: Decodable, Sendable, Equatable {
    /// good · bad(공유기까지 자주 끊긴다) · offline · upstream(공유기는 멀쩡하고 인터넷만 안 된다).
    var state: String
    var wifi: Bool
    /// 서버가 스스로 껐다 켤 수 있고 설정도 켜져 있다.
    var autoReconnect: Bool
    var lastReconnectAt: String?

    enum CodingKeys: String, CodingKey { case state, kind, autoReconnect, lastReconnectAt }
    init(state: String, wifi: Bool = true, autoReconnect: Bool = true, lastReconnectAt: String? = nil) {
        self.state = state; self.wifi = wifi; self.autoReconnect = autoReconnect; self.lastReconnectAt = lastReconnectAt
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = try c.decode(String.self, forKey: .state)
        wifi = c.lenient(String.self, forKey: .kind) == "wifi"
        autoReconnect = c.lenient(Bool.self, forKey: .autoReconnect) ?? false
        lastReconnectAt = c.lenient(String.self, forKey: .lastReconnectAt)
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
    /// 서버의 limitWindows(초기화된 창도 있다). 그 칸이 없는 옛 서버면 limits.
    var limits: [UsageLimitWindow]
    var accounts: [HostAccount]
    var link: HostLink?

    enum CodingKeys: String, CodingKey { case observedAt, hostName, uptimeSec, cpu, memory, disk, battery, server, limits, limitWindows, accounts, link }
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
        limits = (c.lenientArray(UsageLimitWindow.self, forKey: .limitWindows) ?? c.lenientArray(UsageLimitWindow.self, forKey: .limits) ?? []).filter { $0.usedPct.isFinite }
        accounts = c.lenientArray(HostAccount.self, forKey: .accounts) ?? []
        link = c.lenient(HostLink.self, forKey: .link)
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
    /// 창 길이마다 하나(짧은 창부터). 많이 쓴 차례로 바꾸지 않는다.
    let windows: [UsageLimitWindow]
    var id: String { cli }
}

/// 화면 글자와 고르기. 시험이 같은 함수를 부른다.
enum HostStatusText {
    /// 마지막으로 받은 뒤 이만큼 지나면 머리에 '…기준'을 붙인다(10초마다 읽으니 두 번 넘게 놓친 것).
    static let staleAfter: TimeInterval = 30

    /// 묵은 값의 머리: 받은 시각으로 "14:20 기준"(오늘이 아니면 날짜도). '방금 기준'처럼 상대 시간으로 적지 않는다(30~59초 묵은 값이 '방금'이 된다).
    static func staleText(_ receivedAt: Date, now: Date = Date()) -> String {
        let when = Calendar.current.isDate(receivedAt, inSameDayAs: now) ? koTime(receivedAt) : "\(appFormatted(receivedAt, ko: "M월 d일", en: "MMMd")) \(koTime(receivedAt))"
        return String(localized: "\(when) 기준")
    }

    /// 카드 머리(iPhone 은 요약 끝)의 조용한 글. 값이 있으면 묵었을 때만 '…기준'. 값이 오기 전의 자리면 값이 오지 않는 까닭을
    /// 앱에 있는 문구로 적는다: 서버에 닿지 못하면 '연결 끊김', 연결은 되는데 읽기가 실패했으면 '확인하지 못함'(프로젝트 규칙 줄과 같은 말).
    /// 아직 읽는 중이면 nil(자리는 '—' 만).
    static func note(hasValue: Bool, staleSince: Date?, failed: Bool, offline: Bool, now: Date = Date()) -> String? {
        if hasValue { return staleSince.map { staleText($0, now: now) } }
        if offline { return String(localized: "연결 끊김") }
        return failed ? String(localized: "확인하지 못함") : nil
    }

    /// 값이 오기 전의 자리에 '연결 끊김'을 적을 연결: 붙지 못했거나(연결 실패: 밖에서 앱을 켬·서버 꺼짐) 붙은 뒤 끊겼다(showsOffline).
    /// 앱을 켠 직후·처음 붙는 중은 아니다. 다시 붙는 중이라도 앞선 실패의 까닭이 남아 있으면(자동 재시도) 끊김으로 둔다:
    /// 재시도마다 글이 '—' 와 오가지 않게.
    static func offline(_ connection: ConnectionStatus, showsOffline: Bool, connectionIssue: Bool) -> Bool {
        switch connection {
        case .connected, .demo: false
        case .failed: true
        case .disconnected, .connecting: showsOffline || connectionIssue
        }
    }

    /// iPhone 한 줄 요약에 싣는 한도 하나: 로그인된 CLI 의 중요한 창 가운데 가장 많이 쓴 것(80% 를 넘은 한도가 있으면 그것이다).
    /// 같으면 카드의 차례(Claude → Codex → Gemini, 짧은 창부터)에서 앞의 것. 초기화된 창은 견주지 않는다. 한도가 없으면 nil.
    static func summaryLimit(_ status: HostStatus, now: Date = Date()) -> UsageLimitWindow? {
        var best: UsageLimitWindow?
        for window in limitRows(status, now: now).flatMap(\.windows).filter({ !$0.isReset(at: now) }) where best.map({ window.usedPct > $0.usedPct }) ?? true { best = window }
        return best
    }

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

    /// 인터넷 연결이 나쁠 때만 있는 한 줄. 모르는 상태와 좋을 때는 nil.
    static func linkNote(_ status: HostStatus) -> String? {
        guard let link = status.link else { return nil }
        let text: String
        switch link.state {
        case "bad": text = link.wifi ? String(localized: "Wi-Fi 연결이 불안정합니다") : String(localized: "인터넷 연결이 불안정합니다")
        case "offline": text = String(localized: "인터넷에 연결되지 않습니다")
        case "upstream": return String(localized: "Wi-Fi는 정상이지만 인터넷이 되지 않습니다")
        default: return nil
        }
        return link.wifi && link.autoReconnect ? text + " · " + String(localized: "자동으로 다시 연결합니다") : text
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

    /// 한 CLI 의 요약에 보일 창: 창 길이(5시간·주간)마다 하나씩, 짧은 창부터. 세 AI 가 같고 위젯(server/glance.ts glanceLimits)과도 같은 규칙이다.
    /// 길이가 같은 창이 여럿이면(모델별 주간 한도) 아직 지금 것인 창이 먼저, 그다음 가장 많이 쓴 것이다: 막히는 쪽이 중요하다.
    /// 길이를 모르는 창과 따로 세는 모델의 한도(Antigravity 의 Claude·GPT, Argon)는 뺀다. 자세히 보기에는 있다.
    static func keyWindows(_ cli: RankSettingsCLI, _ limits: [UsageLimitWindow], now: Date = Date()) -> [UsageLimitWindow] {
        let mine = limits.filter { $0.provider == cli.rawValue && $0.separateModels == nil && UsageText.lengthName($0.minutes) != nil }
        return Set(mine.compactMap(\.minutes)).sorted().compactMap { minutes in
            mine.filter { $0.minutes == minutes }.max { lhs, rhs in
                let over = (lhs.isReset(at: now), rhs.isReset(at: now))
                if over.0 != over.1 { return over.0 }
                return lhs.usedPct != rhs.usedPct ? lhs.usedPct < rhs.usedPct : lhs.window.count > rhs.window.count
            }
        }
    }

    /// 카드의 한도 줄: 로그인된 CLI(로그인 안 됨으로 확인된 CLI 는 뺀다. 서버가 계정을 아직 읽지 않았으면 한도가 있는 CLI)마다 한 줄.
    static func limitRows(_ status: HostStatus, now: Date = Date()) -> [HostLimitRow] {
        RankSettingsCLI.allCases.compactMap { cli in
            if status.accounts.first(where: { $0.cli == cli.rawValue })?.loggedIn == false { return nil }
            let windows = keyWindows(cli, status.limits, now: now)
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

    /// 한도 줄을 눌렀을 때 보이는 정확한 초기화 시각. 자리에 들어가는 것을 고르도록 긴 것부터 준다. 모르거나 지났으면 빈 줄.
    /// "12월 28일(월) 낮 12:00 초기화" → "28일(월) 낮 12:00 초기화" → "28일(월) 낮 12:00". 오늘·내일이면 "오늘 밤 9:33 초기화".
    static func resetMoments(_ window: UsageLimitWindow, now: Date = Date()) -> [String] {
        guard let at = parseISODate(window.resetsAt), at > now else { return [] }
        let days = resetDays(at, now: now)
        // 영어는 남은 시간("resets in 2h")과 같은 자리에 보이므로 첫 글자도 맞춘다.
        func inPlace(_ text: String) -> String { text.hasPrefix("Resets ") ? "r" + text.dropFirst() : text }
        return days.map { inPlace(String(localized: "\($0.inside) 초기화")) } + days.map(\.alone)
    }

    /// 읽어 주기에는 처음부터 정확한 시각을 준다.
    static func resetSpoken(_ window: UsageLimitWindow, now: Date = Date()) -> String? { resetMoments(window, now: now).first }

    /// 그 시각을 사람이 말하는 대로. 긴 것부터. 날짜는 이 기기의 시간대로 센다. 영어의 today 는 문장 안에서 소문자다(`inside`).
    private static func resetDays(_ at: Date, now: Date) -> [(alone: String, inside: String)] {
        let calendar = Calendar.current, hour = calendar.component(.hour, from: at), format = resetClock(hour)
        let clock = appFormatted(at, ko: format, en: "jmm")
        func near(_ text: String) -> [(alone: String, inside: String)] {
            [(text, AppLanguage.current == .en ? text.prefix(1).lowercased() + text.dropFirst() : text)]
        }
        if calendar.isDate(at, inSameDayAs: now) {
            return near(AppLanguage.current == .en && hour >= 18 ? "Tonight \(clock)" : String(localized: "오늘 \(clock)"))
        }
        if let next = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(at, inSameDayAs: next) { return near(String(localized: "내일 \(clock)")) }
        var days = [appFormatted(at, ko: "M월 d일(E) \(format)", en: "EEEMMMdjmm")]
        // 한 달 안이면 달을 빼도 헷갈리지 않는다. 영어는 날 없이 요일만 남기므로, 같은 요일이 되기 전인 엿새 안에서만 그렇게 줄인다.
        let left = at.timeIntervalSince(now)
        if left < 27 * 86_400 { days.append(appFormatted(at, ko: "d일(E) \(format)", en: left < 6 * 86_400 ? "EEEjmm" : "MMMdjmm")) }
        return days.map { ($0, $0) }
    }

    /// 하루의 어느 때인지 붙인 열두 시간 시각. 밤 12시는 어느 날인지 헷갈려 "새벽 0:30"으로 적는다.
    private static func resetClock(_ hour: Int) -> String {
        switch hour {
        case ..<6: "'새벽' H:mm"
        case ..<9: "'아침' H:mm"
        case ..<12: "'오전' H:mm"
        case 12: "'낮' h:mm"
        case ..<18: "'오후' h:mm"
        case ..<21: "'저녁' h:mm"
        default: "'밤' h:mm"
        }
    }

    /// 상세의 한 창: "14:20 초기화 · 2시간 12분 뒤" (오늘이 아니면 날짜도).
    static func resetHint(_ window: UsageLimitWindow, now: Date = Date()) -> String? {
        guard let at = parseISODate(window.resetsAt), at > now else { return nil }
        let when = Calendar.current.isDate(at, inSameDayAs: now) ? koTime(at) : "\(appFormatted(at, ko: "M월 d일", en: "MMMd")) \(koTime(at))"
        return "\(String(localized: "\(when) 초기화")) · \(String(localized: "\(duration(at.timeIntervalSince(now))) 뒤"))"
    }

    /// 이만큼 지난 한도 값에는 언제 것인지 붙인다. 위젯은 몇 분 묵은 값이 보통이라 30분을 따로 쓴다(GlanceMoment.limitOldAfter).
    static let limitOldAfter: TimeInterval = 5 * 60

    /// 값 옆에 붙는 "12분 전". 새 값이 오거나 보일 값이 모두 초기화됐으면 nil.
    static func limitAge(_ windows: [UsageLimitWindow], now: Date = Date()) -> String? {
        guard let observed = UsageText.observedAt(windows, now: now), let at = parseISODate(observed),
              now.timeIntervalSince(at) > limitOldAfter else { return nil }
        return relativeTime(observed, now: now)
    }
    /// 다른 시각과 한 줄에 서거나 읽어 줄 때: "12분 전 기준".
    static func limitAsOf(_ windows: [UsageLimitWindow], now: Date = Date()) -> String? {
        limitAge(windows, now: now).map { String(localized: "\($0) 기준") }
    }

    /// 상세의 한 창 아래 글: 초기화 시각과, 묵은 값이면 언제 본 것인지. 초기화된 창은 그 설명.
    static func limitHint(_ window: UsageLimitWindow, now: Date = Date()) -> String? {
        if window.isReset(at: now) { return UsageText.resetNote }
        let parts = [resetHint(window, now: now), limitAsOf([window], now: now)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// 상세의 한도 줄 이름: "Claude 5시간", "Gemini 주간", "Antigravity Claude·GPT 주간", 모르는 묶음은 "Gemini <묶음 이름>".
    static func windowTitle(_ window: UsageLimitWindow) -> String {
        let label = UsageText.windowLabel(window) ?? window.window
        return window.separateModels == nil ? "\(providerName(window.provider)) \(label)" : label
    }

    /// 상세의 모든 창: Claude → Codex → Gemini, CLI 안에서는 짧은 창부터(같으면 이름 순). 따로 세는 모델의 한도는 그 뒤, 이름을 모르는 창은 뺀다.
    static func allWindows(_ status: HostStatus) -> [UsageLimitWindow] {
        RankSettingsCLI.allCases.flatMap { cli in
            status.limits.filter { $0.provider == cli.rawValue && UsageText.windowLabel($0) != nil }.sorted {
                ($0.separateModels ?? "", $0.minutes ?? .max, $0.window) < ($1.separateModels ?? "", $1.minutes ?? .max, $1.window)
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
        for row in limitRows(status, now: now) {
            let windows = row.windows.map { window in
                [UsageText.windowLabel(window) ?? "", UsageText.used(window, now: now), resetSpoken(window, now: now) ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
            }
            parts.append("\(providerName(row.cli)) " + (windows + [limitAsOf(row.windows, now: now)].compactMap { $0 }).joined(separator: ", "))
        }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// 홈이 쥐는 '메인 컴퓨터' 상태. 홈이 보이고 앱이 맨 앞에 있는 동안만 10초마다 읽는다(`run` 을 부르는 .task 가 화면을 떠나거나
/// 앱이 뒤로 가면 끊는다). 이 서버가 주는지는 묻지 않고 AppStore 의 기능 조회 값을 받는다(`supported`).
/// 다른 서버로 바뀌면 앞 서버의 값을 지운다. 같은 주소로 다시 붙거나 연결이 잠시 없는 동안은 마지막 값을 둔다(머리에 '…기준').
@MainActor @Observable final class HostStatusPanel {
    static let interval: Duration = .seconds(10)

    /// 마지막으로 받은 값. 읽기가 실패해도 지우지 않는다(머리에 언제 값인지 보인다).
    private(set) var status: HostStatus?
    /// 마지막으로 값을 받은 때(이 기기의 시계: 서버 시계가 어긋나도 오래됨을 맞게 가른다).
    private(set) var receivedAt: Date?
    /// 이 연결에서 /api/host 가 404·405·501 로 거절했다(알린 뒤 되돌린 옛 서버). 그 연결에서는 카드를 거둔다.
    private(set) var refused = false
    /// 마지막 읽기가 실패했다.
    private(set) var failed = false
    /// 자세히 보기 시트.
    var detailOpen = false

    @ObservationIgnored private var owner: ObjectIdentifier?
    @ObservationIgnored private weak var ownerAPI: APIClient?
    /// 값의 주인인 서버 주소(같은 주소로 다시 붙으면 값을 둔다).
    @ObservationIgnored private var ownerNamespace: String?
    @ObservationIgnored private let pause: @MainActor (Duration) async throws -> Void

    init(pause: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.pause = pause
    }

    /// 카드(또는 그 자리)를 그리는가: 샘플이 아니고, 서버가 준다고 알렸고(`supported`: AppStore.hostStatusSupported),
    /// 이 연결에서 거절당하지 않았다. 값이 아직 없어도 그린다(같은 높이의 빈 자리).
    func showsCard(supported: Bool?, isDemo: Bool) -> Bool {
        !isDemo && supported == true && !refused
    }

    /// 카드에 그릴 값. 카드가 없거나 아직 받은 값이 없으면 nil.
    func visibleStatus(supported: Bool?, isDemo: Bool) -> HostStatus? {
        showsCard(supported: supported, isDemo: isDemo) ? status : nil
    }

    /// 받은 지 오래된 값이면 그때(머리에 '…기준'으로 보인다). 새 값이면 nil.
    func staleSince(now: Date = Date()) -> Date? {
        guard let receivedAt, now.timeIntervalSince(receivedAt) >= HostStatusText.staleAfter else { return nil }
        return receivedAt
    }

    /// 자세히 보기를 연다(받은 값이 있을 때만: 빈 자리의 단추는 꺼져 있지만, 혹시 눌려도 빈 시트가 뜨지 않게).
    func openDetail() {
        if status != nil { detailOpen = true }
    }

    /// 연결(APIClient)이 바뀌면 거절 표시를 풀고, 다른 서버면 앞 서버의 값을 지운다. 같은 연결이거나 연결이 없는 동안(nil)은 그대로 둔다.
    func attach(_ api: APIClient?) {
        guard let api else { return }
        let id = ObjectIdentifier(api)
        if id == owner, ownerAPI === api { return }
        let namespace = DraftStore.endpointNamespace(api.endpoint)
        let sameServer = namespace == ownerNamespace
        owner = id; ownerAPI = api; ownerNamespace = namespace
        refused = false; failed = false
        guard !sameServer else { return }
        status = nil; receivedAt = nil; detailOpen = false
    }

    /// `active` 인 동안 곧바로 한 번, 그 뒤 10초마다 읽는다. 끊으면(.task 취소) 멈춘다. 지원 여부는 부르는 쪽이 `active` 에 담는다.
    /// /api/host 가 거절하면(되돌린 옛 서버) 더 읽지 않는다.
    func run(_ api: APIClient?, active: Bool) async {
        attach(api)
        guard active, let api, !refused else { return }
        while !Task.isCancelled {
            await load(api)
            guard !Task.isCancelled, !refused else { return }
            do { try await pause(Self.interval) } catch { return }
        }
    }

    func load(_ api: APIClient) async {
        do {
            let value: HostStatus = try await api.request("/api/host")
            guard !Task.isCancelled, ownerAPI === api else { return }
            status = value; receivedAt = Date(); failed = false
        } catch let failure as APIError where [404, 405, 501].contains(failure.status) {
            // 되돌린 옛 서버: 이 연결에서는 카드를 거둔다.
            guard ownerAPI === api else { return }
            refused = true; status = nil; receivedAt = nil; detailOpen = false
        } catch {
            guard !Task.isCancelled, ownerAPI === api else { return }
            failed = true
        }
    }
}
