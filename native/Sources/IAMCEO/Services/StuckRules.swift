import Foundation

// 화면이 멈췄을 때의 판단만 모았다(화면·시각·파일을 직접 만지지 않아 시험이 그대로 돌린다). 실제로 지켜보는 쪽은 StuckWatch.

/// 메인 스레드가 헛돌고 있는지 본다. 한 번이라도 답하면 처음부터 다시 센다.
///
/// 저절로 닫는 것은 셋이 모두 맞을 때뿐이다: 20초 동안 한 번도 답하지 않았고, 그동안 메인 스레드가 CPU 를 거의 쉬지 않고 썼고, 디버거가 붙지 않았다.
/// - 20초: iOS 가 켜는 앱을 기다려 주는 가장 긴 시간(약 20초, 애플 'Addressing watchdog terminations')과 같다. 큰 자료를 여는 몇 초와는 멀다.
/// - CPU: 서버·키체인·시스템 창을 기다리는 멈춤은 CPU 를 쓰지 않는다. 그런 멈춤은 풀릴 수 있으므로 기록만 하고 닫지 않는다.
struct StuckJudge: Sendable {
    struct Sample: Sendable, Equatable {
        /// 기기가 잠든 동안은 가지 않는 시계(초).
        var uptime: Double
        /// 메인 런루프가 움직일 때마다 느는 수.
        var beats: UInt64
        /// 할 일이 없어 쉬는 중.
        var idle: Bool
        /// 메인 스레드가 지금까지 쓴 CPU(초).
        var cpu: Double
        var debugged = false
    }
    enum Verdict: Equatable, Sendable {
        case fine
        /// 멈춰 있다. 기록만 남긴다.
        case stuck(seconds: Double, cpuShare: Double)
        /// 스스로 풀리지 않는다고 본다.
        case hopeless(seconds: Double, cpuShare: Double)
    }

    static let interval: Double = 2
    static let notesAfter: Double = 4
    static let closesAfter: Double = 20
    static let spinningShare = 0.75
    /// 지켜보는 쪽도 이만큼 쉬었으면 앱이 통째로 멈춰 있던 것이다(뒤로 감, 잠듦, 디버거).
    static let longestGap: Double = 6

    private var start: Sample?
    private var last: Sample?

    mutating func take(_ now: Sample) -> Verdict {
        defer { last = now }
        guard let start, let last, !now.idle, !now.debugged, now.beats == start.beats, now.uptime - last.uptime <= Self.longestGap else {
            self.start = now
            return .fine
        }
        let seconds = now.uptime - start.uptime
        guard seconds >= Self.notesAfter else { return .fine }
        let share = min(1, max(0, (now.cpu - start.cpu) / seconds))
        return seconds >= Self.closesAfter && share >= Self.spinningShare ? .hopeless(seconds: seconds, cpuShare: share) : .stuck(seconds: seconds, cpuShare: share)
    }
}

/// 돌아올 자리. 이 기기에만 두고 공유하는 기록에는 넣지 않는다.
struct StuckPlace: Codable, Equatable, Sendable {
    var project: String
    var tab: String
    var file: String?
}

/// 멈춘 채 끝난 일 하나. 앱이 답을 되찾으면 지우므로, 켰을 때 남아 있으면 지난번은 멈춘 채 끝난 것이다(대표가 강제로 껐든, iOS 가 껐든, 스스로 닫았든).
struct StuckNote: Codable, Equatable, Sendable {
    var at: Date
    /// 화면을 옮기던 중이면 없다: 떠나던 화면으로 되돌리면 같은 자리에서 또 멈출 수 있다.
    var place: StuckPlace?
    /// 화면의 종류만(StuckScreen).
    var screen: String
    var moving: Bool
    var seconds: Int
    var cpuPercent: Int
    /// 앱이 스스로 닫았다.
    var closed = false
    /// 멈춘 때의 앱과 iOS. 다시 켜기 전에 업데이트했을 수 있다.
    var app: String?
    var build: String?
    var system: String?
}

/// 디스크에 두는 한 장.
struct StuckLedger: Codable, Equatable, Sendable {
    var note: StuckNote?
    /// 지난번에 멈춘 채 끝난 때.
    var endedAt: Date?
    var closedAt: Date?

    struct Plan: Equatable, Sendable {
        var place: StuckPlace?
        /// 앱이 스스로 닫았으니 한 번 알린다.
        var tells = false
    }
    /// 오래전에 멈췄으면 보던 자리로 데려가지 않는다.
    static let returnsWithin: TimeInterval = 30 * 60
    /// 이 안에 또 멈췄으면 돌려놓은 자리가 까닭일 수 있다. 처음 화면에서 시작한다.
    static let repeatsWithin: TimeInterval = 10 * 60
    /// 스스로 닫는 것은 한 시간에 한 번. 오탐이었다면 같은 자료를 다시 열 때 또 닫히지 않는다.
    static let closesEvery: TimeInterval = 60 * 60

    func mayClose(now: Date) -> Bool { !Self.recent(closedAt, now: now, within: Self.closesEvery) }

    /// 앱을 켰다. 남은 기록을 꺼내고 어디서 시작할지 정한다.
    mutating func open(now: Date) -> (plan: Plan, ended: StuckNote?) {
        guard let note else { return (Plan(), nil) }
        let again = Self.recent(endedAt, now: note.at, within: Self.repeatsWithin)
        self.note = nil
        endedAt = note.at
        if note.closed { closedAt = note.at }
        let returns = !again && Self.recent(note.at, now: now, within: Self.returnsWithin)
        return (Plan(place: returns ? note.place : nil, tells: note.closed), note)
    }

    /// 시계를 앞뒤로 돌려도 영영 막히지 않게, 앞날로 적힌 때는 없는 것으로 본다.
    private static func recent(_ date: Date?, now: Date, within: TimeInterval) -> Bool {
        guard let date else { return false }
        let passed = now.timeIntervalSince(date)
        return passed >= 0 && passed < within
    }
}

/// 기록에 적는 화면의 종류. 이름·제목은 넣지 않는다. 서버가 보낸 종류는 아는 낱말만 적는다.
enum StuckScreen {
    private static let fileKinds: Set<String> = ["document", "artifact", "image", "table", "pdf", "code", "video", "audio", "file"]
    static func name(tab: Destination, fileKind: String?, detail: Bool, over: String?) -> String {
        var name = tab.rawValue
        if let fileKind { name += ">file:" + (fileKinds.contains(fileKind) ? fileKind : "other") } else if detail { name += ">detail" }
        if let over { name += "+" + over }
        return name
    }
}

/// 이 iPhone 에만 남기고 대표가 공유할 수 있는 기록 하나. 글·이름·프로젝트·주소는 담지 않는다.
struct StuckRecord: Codable, Equatable, Sendable {
    struct Image: Codable, Equatable, Sendable { var uuid: String; var name: String }
    struct Stack: Codable, Equatable, Sendable {
        /// 시스템이 까닭으로 짚은 스레드.
        var blamed: Bool
        /// '깊이 이미지번호 주소 +이미지안자리 x표본수'.
        var frames: [String]
    }
    /// stuck(이 앱이 본 멈춤), crash·hang(iOS 가 준 기록).
    var kind: String
    var at: Date
    var app: String
    var build: String
    var system: String
    var device: String
    var screen: String?
    var moving: Bool?
    var seconds: Int?
    var cpuPercent: Int?
    var closedByApp: Bool?
    var signal: Int?
    var exceptionType: Int?
    var exceptionCode: UInt64?
    /// iOS 가 답하지 않는 앱이라 끝냈다(0x8badf00d).
    var watchdog: Bool?
    var images: [Image]?
    var stacks: [Stack]?

    static let keeps = 10
    static func adding(_ new: StuckRecord, to old: [StuckRecord]) -> [StuckRecord] { Array((old + [new]).suffix(keeps)) }
}

/// 호출 기록을 줄로 편다. 깊은 기록에서 스택이 넘치지 않게 되부르지 않고 편다.
struct StuckStackWriter {
    struct Frame { var uuid: String?; var name: String?; var address: UInt64?; var offset: UInt64?; var samples: Int? }
    static let mostLines = 3000
    private(set) var images: [StuckRecord.Image] = []
    private(set) var stacks: [StuckRecord.Stack] = []
    private var indexes: [String: Int] = [:]
    private var lines = 0

    mutating func add<Node>(_ roots: [Node], blamed: Bool, frame: (Node) -> Frame, children: (Node) -> [Node]) {
        var waiting = roots.reversed().map { ($0, 0) }, written: [String] = []
        while let (node, depth) = waiting.popLast(), lines < Self.mostLines {
            let value = frame(node)
            var line = "\(depth) \(index(value)) 0x\(String(value.address ?? 0, radix: 16)) +0x\(String(value.offset ?? 0, radix: 16))"
            if let samples = value.samples, samples > 1 { line += " x\(samples)" }
            written.append(line)
            lines += 1
            waiting += children(node).reversed().map { ($0, depth + 1) }
        }
        if !written.isEmpty { stacks.append(StuckRecord.Stack(blamed: blamed, frames: written)) }
    }
    private mutating func index(_ frame: Frame) -> Int {
        let uuid = frame.uuid ?? "", key = uuid + (frame.name ?? "")
        if let known = indexes[key] { return known }
        images.append(StuckRecord.Image(uuid: uuid, name: frame.name ?? ""))
        indexes[key] = images.count - 1
        return images.count - 1
    }

    /// iOS 26 까지의 MXCallStackTree.jsonRepresentation().
    mutating func add(json: Data) {
        guard let tree = try? JSONSerialization.jsonObject(with: json) as? [String: Any], let stacks = tree["callStacks"] as? [[String: Any]] else { return }
        for stack in stacks {
            add(stack["callStackRootFrames"] as? [[String: Any]] ?? [], blamed: stack["threadAttributed"] as? Bool ?? false, frame: {
                Frame(uuid: $0["binaryUUID"] as? String, name: $0["binaryName"] as? String, address: ($0["address"] as? NSNumber)?.uint64Value,
                      offset: ($0["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value, samples: ($0["sampleCount"] as? NSNumber)?.intValue)
            }, children: { $0["subFrames"] as? [[String: Any]] ?? [] })
        }
    }
}

/// 두 파일(stuck.json: 돌아올 자리, records.json: 공유할 기록)을 읽고 쓴다. 메인 스레드가 멈춰 있어도 쓸 수 있게 어느 스레드에서나 부른다.
struct StuckFiles: Sendable {
    let directory: URL
    private static let turn = NSLock()

    static let standard: StuckFiles? = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
        .map { StuckFiles(directory: $0.appendingPathComponent("IAMCEO/Stuck", isDirectory: true)) }

    private var ledgerURL: URL { directory.appendingPathComponent("stuck.json") }
    var recordsURL: URL { directory.appendingPathComponent("iamceo-freeze-records.json") }

    func ledger() -> StuckLedger { read(StuckLedger.self, ledgerURL) ?? StuckLedger() }
    func save(_ ledger: StuckLedger) { write(ledger, ledgerURL) }
    func records() -> [StuckRecord] { read([StuckRecord].self, recordsURL) ?? [] }
    func add(_ record: StuckRecord) {
        Self.turn.withLock { write(StuckRecord.adding(record, to: records()), recordsURL) }
    }

    private func read<T: Decodable>(_ type: T.Type, _ url: URL) -> T? {
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        return (try? Data(contentsOf: url)).flatMap { try? decoder.decode(type, from: $0) }
    }
    private func write<T: Encodable>(_ value: T, _ url: URL) {
        let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601; encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(value) else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // 'iPhone 밖으로 나가지 않는다'가 맞으려면 iCloud 백업에서도 빠져야 한다(OfflineState 의 폴더와 같다). 파일은 쓸 때마다 새것으로 바뀌므로 폴더에 적는다.
        var values = URLResourceValues(), folder = directory
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        #if os(iOS)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try? data.write(to: url, options: .atomic)
        #endif
    }
}
