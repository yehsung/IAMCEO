import Foundation

// 0.3.4: 위젯과 잠금화면 실시간 표시가 한 번에 읽는 값(GET /api/glance, shared/glance.ts, capabilities.glance).
// 이 폴더(IAMCEOGlance)는 앱과 위젯 확장이 함께 컴파일한다: 값·글·그림이 한 벌이라 설정의 미리 보기와 실제 위젯이 어긋나지 않는다.
// 앱의 다른 파일을 부르지 않는다(확장에는 없다). 서버는 숫자와 이름만 주고 글은 여기서 만든다(GlanceText).

/// 관대하게 읽는다: 칸 하나를 읽지 못하면 그 칸만 비운다. `observedAt`·`host`·`work` 가 없으면 이 경로의 답이 아니다.
struct Glance: Codable, Sendable, Equatable {
    var observedAt: String
    var host: GlanceHost
    var work: GlanceWork
    /// AI 계정 한도. 옛 서버의 답에는 없다(빈 목록).
    var limits: [GlanceCLILimits]

    enum CodingKeys: String, CodingKey { case observedAt, host, work, limits }
    init(observedAt: String, host: GlanceHost, work: GlanceWork, limits: [GlanceCLILimits] = []) {
        self.observedAt = observedAt; self.host = host; self.work = work; self.limits = limits
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        observedAt = try c.decode(String.self, forKey: .observedAt)
        host = try c.decode(GlanceHost.self, forKey: .host)
        work = try c.decode(GlanceWork.self, forKey: .work)
        // 모르는 CLI 와 두 창이 다 없는 줄은 뺀다.
        limits = (c.glance([GlanceLossy<GlanceCLILimits>].self, .limits) ?? []).compactMap(\.value).filter { $0.five != nil || $0.week != nil }
    }
}

struct GlanceBattery: Codable, Sendable, Hashable {
    var percent: Double
    var charging: Bool
}

struct GlanceHost: Codable, Sendable, Equatable {
    var name: String = ""
    var cpuPct: Double?
    var memUsedBytes: Double?
    var memTotalBytes: Double = 0
    /// normal · warn · critical. 읽지 못하면 nil.
    var memPressure: String?
    var diskFreeBytes: Double?
    var diskTotalBytes: Double = 0
    var battery: GlanceBattery?

    enum CodingKeys: String, CodingKey { case name, cpuPct, memUsedBytes, memTotalBytes, memPressure, diskFreeBytes, diskTotalBytes, battery }
    init(name: String = "", cpuPct: Double? = nil, memUsedBytes: Double? = nil, memTotalBytes: Double = 0, memPressure: String? = nil,
         diskFreeBytes: Double? = nil, diskTotalBytes: Double = 0, battery: GlanceBattery? = nil) {
        self.name = name; self.cpuPct = cpuPct; self.memUsedBytes = memUsedBytes; self.memTotalBytes = memTotalBytes
        self.memPressure = memPressure; self.diskFreeBytes = diskFreeBytes; self.diskTotalBytes = diskTotalBytes; self.battery = battery
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.glance(String.self, .name) ?? ""
        cpuPct = c.glance(Double.self, .cpuPct).flatMap(Self.percent)
        memUsedBytes = c.glance(Double.self, .memUsedBytes).flatMap(Self.amount)
        memTotalBytes = c.glance(Double.self, .memTotalBytes).flatMap(Self.amount) ?? 0
        memPressure = c.glance(String.self, .memPressure)
        diskFreeBytes = c.glance(Double.self, .diskFreeBytes).flatMap(Self.amount)
        diskTotalBytes = c.glance(Double.self, .diskTotalBytes).flatMap(Self.amount) ?? 0
        battery = c.glance(GlanceBattery.self, .battery)
    }

    static func percent(_ value: Double) -> Double? { value.isFinite ? min(max(value, 0), 100) : nil }
    static func amount(_ value: Double) -> Double? { value.isFinite && value >= 0 ? value : nil }
}

enum GlanceWorkState: String, Codable, Sendable, Hashable { case working, waiting, blocked }

/// 하는 일 한 줄. 답할 것 → 막힘 → 일하는 중 차례로 서버가 준다(많아야 6).
struct GlanceItem: Codable, Sendable, Equatable, Identifiable {
    var id: String
    var name: String
    var project: String
    var doing: String
    var state: GlanceWorkState
    var since: String?

    enum CodingKeys: String, CodingKey { case id, name, project, doing, state, since }
    init(id: String, name: String, project: String = "", doing: String = "", state: GlanceWorkState = .working, since: String? = nil) {
        self.id = id; self.name = name; self.project = project; self.doing = doing; self.state = state; self.since = since
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.glance(String.self, .name) ?? ""
        project = c.glance(String.self, .project) ?? ""
        doing = (c.glance(String.self, .doing) ?? "").split(whereSeparator: \.isNewline).joined(separator: " ")
        // 이 앱이 모르는 상태는 일하는 중으로 둔다(색으로 겁주지 않는다).
        state = c.glance(String.self, .state).flatMap(GlanceWorkState.init(rawValue:)) ?? .working
        since = c.glance(String.self, .since)
    }
}

struct GlanceWork: Codable, Sendable, Equatable {
    var working: Int
    /// 대표가 답할 것: 열린 결재 + 승인 대기.
    var waiting: Int
    var blocked: Int
    var resting: Int
    /// 가장 최근에 움직인 프로젝트의 지금 상황 한 줄.
    var headline: String?
    var items: [GlanceItem]
    /// 0.5.1: 앞의 두 줄에 없는 남은 일의 수. 하나만 시켰거나 옛 서버면 nil.
    var more: Int?

    enum CodingKeys: String, CodingKey { case working, waiting, blocked, resting, headline, items, more }
    init(working: Int = 0, waiting: Int = 0, blocked: Int = 0, resting: Int = 0, headline: String? = nil, items: [GlanceItem] = [], more: Int? = nil) {
        self.working = working; self.waiting = waiting; self.blocked = blocked; self.resting = resting; self.headline = headline; self.items = items; self.more = more
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        working = max(0, try c.decode(Int.self, forKey: .working))
        waiting = max(0, c.glance(Int.self, .waiting) ?? 0)
        blocked = max(0, c.glance(Int.self, .blocked) ?? 0)
        resting = max(0, c.glance(Int.self, .resting) ?? 0)
        headline = c.glance(String.self, .headline).map { $0.split(whereSeparator: \.isNewline).joined(separator: " ") }.flatMap { $0.isEmpty ? nil : $0 }
        // 한 줄을 읽지 못하면 그 줄만 뺀다.
        items = (c.glance([GlanceLossy<GlanceItem>].self, .items) ?? []).compactMap(\.value)
        more = c.glance(Int.self, .more).flatMap { $0 > 0 ? $0 : nil }
    }
}

private struct GlanceLossy<Value: Codable & Sendable>: Codable, Sendable {
    let value: Value?
    init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
    func encode(to encoder: Encoder) throws { try value?.encode(to: encoder) }
}
extension KeyedDecodingContainer {
    /// 읽지 못하면 그 칸만 비운다.
    func glance<T: Decodable>(_ type: T.Type, _ key: Key) -> T? { (try? decodeIfPresent(type, forKey: key)) ?? nil }
}

/// 재는 값 하나. 잠금화면 원형 위젯이 고르는 것이기도 하다.
enum GlanceMetric: String, Codable, Sendable, CaseIterable {
    case cpu, memory, disk, working, claude, codex, gemini
    /// 한도를 보이는 것이면 그 CLI.
    var cli: GlanceCLI? { GlanceCLI(rawValue: rawValue) }
}

/// 화면에 그릴 재는 값: 눈금(0~1)과 주의할 값인지. CPU 는 높아도 주의가 아니다(일하면 오르는 값이다).
struct GlanceReading: Sendable, Equatable {
    var fraction: Double?
    var alert = false
    var percent: Int? { fraction.map { Int(($0 * 100).rounded()) } }
}

extension GlanceHost {
    /// 저장공간이 이만큼(비율) 밑으로 남으면 주의.
    static let lowDisk = 0.10
    var cpu: GlanceReading { GlanceReading(fraction: cpuPct.map { $0 / 100 }) }
    var memory: GlanceReading {
        GlanceReading(fraction: memTotalBytes > 0 ? memUsedBytes.map { min($0 / memTotalBytes, 1) } : nil, alert: memPressure == "critical")
    }
    var disk: GlanceReading {
        guard diskTotalBytes > 0, let free = diskFreeBytes else { return GlanceReading() }
        let left = min(free / diskTotalBytes, 1)
        return GlanceReading(fraction: 1 - left, alert: left < Self.lowDisk)
    }
}

// MARK: - 지금 보일 것

/// 새 값을 받지 못한 까닭.
enum GlanceTrouble: String, Codable, Sendable, CaseIterable {
    /// 앱이 Mac 에 연결된 적이 없거나 연결을 끊었다.
    case unlinked
    /// 다시 켠 뒤 아직 한 번도 잠금을 풀지 않아 접속 코드를 읽을 수 없다('연결 없음'과 다르다).
    case locked
    /// 이 주소를 모르는 옛 서버(404).
    case outdated
    case unreachable, tailscaleOff
    /// 접속 코드가 바뀌었거나 이 기기의 연결이 끊겼다(401·403).
    case refused
    /// 서버는 답했는데 읽지 못했다(5xx, 모르는 모양).
    case unreadable

    /// 옛 값도 보일 수 없는 것. 연결이 없으면 앞서 받은 값은 남의 것일 수 있다.
    var hidesValues: Bool { self == .unlinked || self == .refused || self == .outdated }
}

/// 위젯 하나가 그리는 순간. 값이 있어도 까닭(trouble)이 있거나 묵었으면 흐리게 그린다(지금 값처럼 보이지 않게).
struct GlanceMoment: Sendable, Equatable {
    var glance: Glance?
    /// 이 기기가 그 값을 받은 시각.
    var receivedAt: Date?
    var trouble: GlanceTrouble?
    var now: Date

    /// 이보다 오래된 값은 까닭이 없어도 흐리게. 시스템은 위젯을 대략 15~60분에 한 번 다시 읽힌다.
    static let oldAfter: TimeInterval = 60 * 60
    /// 이만큼 지나면 자리가 좁아 평소에는 시각이 없는 위젯(원형·한 줄)도 언제 값인지 보인다.
    static let lateAfter: TimeInterval = 20 * 60

    init(glance: Glance?, receivedAt: Date?, trouble: GlanceTrouble? = nil, now: Date = Date()) {
        let hides = trouble?.hidesValues == true
        self.glance = hides ? nil : glance; self.receivedAt = hides ? nil : receivedAt; self.trouble = trouble; self.now = now
    }
    var isOld: Bool { receivedAt.map { now.timeIntervalSince($0) >= Self.oldAfter } ?? false }
    var isLate: Bool { receivedAt.map { now.timeIntervalSince($0) >= Self.lateAfter } ?? false }
    /// 지금 값이 아니다.
    var isDim: Bool { glance != nil && (trouble != nil || isOld) }
    func at(_ date: Date) -> GlanceMoment { var next = self; next.now = date; return next }

    /// 누르면 갈 곳: 답할 것이 있으면 결재함, 아니면 아잉이 대화.
    var destination: GlanceDestination { (glance?.work.waiting ?? 0) > 0 ? .inbox : .chat }
}

/// 위젯과 실시간 표시를 누르면 여는 화면. 링크에는 화면 이름만 있다(주소·코드·프로젝트는 싣지 않는다).
enum GlanceDestination: String, Sendable, CaseIterable {
    case inbox, chat
    /// 홈의 '메인 컴퓨터'(한도와 Mac 의 값).
    case host
    var url: URL { URL(string: "iamceo://glance/\(rawValue)")! }
    init?(url: URL) {
        guard url.scheme == "iamceo", url.host == "glance", url.query == nil, url.fragment == nil, url.user == nil, url.port == nil,
              url.pathComponents.count == 2, let value = Self(rawValue: url.pathComponents[1]) else { return nil }
        self = value
    }
}
