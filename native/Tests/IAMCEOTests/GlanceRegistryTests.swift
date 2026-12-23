import XCTest
@testable import IAMCEO

/// 0.3.4: 토큰 올리기와 지우기. 연결·앞으로 옴·토큰 바뀜·끄기·끊기가 어느 순서로 오고 어디서 끊겨도, 닿게 되면 서버는 원하는 대로 되어 있어야 한다.
@MainActor final class GlanceRegistryTests: XCTestCase {
    private static let device = "11111111-2222-4333-8444-555555555555"
    private func access(_ host: String, code: String = "code", push: Bool = true) -> GlanceAccess {
        GlanceAccess(endpoint: "https://\(host).example.ts.net", code: code, language: .ko, push: push ? GlancePushIdentity(installationID: Self.device, environment: "production") : nil)
    }
    private var suite = "", defaults = UserDefaults.standard
    override func setUp() async throws { suite = "glance-\(UUID().uuidString)"; defaults = try XCTUnwrap(UserDefaults(suiteName: suite)) }
    override func tearDown() async throws { defaults.removePersistentDomain(forName: suite) }

    private let start = GlanceToken.Slot.start
    private func activity(_ n: Int) -> GlanceToken.Slot { .activity(id: "a\(n)", startedAt: 1000 + n) }
    private func registry(_ net: FakeNet, _ vault: GlanceMemoryVault, now: @escaping () -> Date = { Date() }) -> GlanceRegistry {
        GlanceRegistry(vault: vault, defaults: defaults, wire: net.wire(), now: now)
    }

    func testTurningOffWhileUnreachableIsSentLater() async {
        let net = FakeNet(["a": "A"]), vault = GlanceMemoryVault(.missing), one = registry(net, vault)
        one.connect(access("a"), serverID: "A"); one.setLive(true)
        one.offer(start, Data([1])); one.offer(activity(1), Data([2])); one.offer(.widget, Data([3]))
        await one.settle().value
        XCTAssertEqual(net.rows("A"), ["start": "01", "activity": "02", "widget": "03"])

        net.down = ["a"]
        one.setLive(false); one.withdrawActivity("a1")
        await one.settle().value
        XCTAssertEqual(net.rows("A")["start"], "01", "아직 닿지 않았다")
        // 앱을 다시 켠 뒤에도 잊지 않는다. 연결되기 전에도 지난 연결로 보낸다.
        net.down = []
        let two = registry(net, vault)
        XCTAssertFalse(two.isLive)
        await two.settle().value
        XCTAssertEqual(net.rows("A"), ["widget": "03"])
        XCTAssertEqual(two.expectsLive, false)
        let sent = net.log.count
        await two.settle().value
        XCTAssertEqual(net.log.count, sent, "끝난 일은 되풀이하지 않는다")
    }

    func testDisconnectingWhileUnreachableIsSentLater() async {
        let net = FakeNet(["a": "A"]), vault = GlanceMemoryVault(.missing), one = registry(net, vault)
        one.connect(access("a"), serverID: "A"); one.setLive(true); one.offer(start, Data([1]))
        await one.settle().value
        net.down = ["a"]
        one.disconnect(from: "https://other.example.ts.net")
        XCTAssertNotNil(one.access, "다른 주소를 끊은 것이다")
        one.disconnect(from: access("a").endpoint)
        await one.settle().value
        let reading = await vault.read()
        XCTAssertEqual(reading, .missing, "위젯은 곧바로 '연결 없음'이다")
        XCTAssertEqual(one.expectsLive, false)
        net.down = []
        await registry(net, vault).settle().value
        XCTAssertEqual(net.rows("A"), [:])
        let records = await vault.records
        XCTAssertEqual(records, [], "접속 코드도 남기지 않는다")
    }

    func testReconnectingWithANewCodeUploadsTheStartTokenAgain() async {
        let net = FakeNet(["a": "A"]), vault = GlanceMemoryVault(.missing), one = registry(net, vault)
        one.connect(access("a"), serverID: "A"); one.setLive(true); one.offer(start, Data([1]))
        await one.settle().value
        // 접속 코드를 바꿨다: 서버는 등록을 지우고, 앱은 401 을 받아 연결을 잊는다. 토큰은 다시 오지 않는다.
        net.wipe("A"); net.codes["A"] = "new"
        one.disconnect(from: access("a").endpoint)
        await one.settle().value
        one.connect(access("a", code: "new"), serverID: nil)
        await one.settle().value
        XCTAssertEqual(net.rows("A"), ["start": "01"])
    }

    func testAFailedUploadIsRetriedWhenTheAppComesBack() async {
        let net = FakeNet(["a": "A"]), one = registry(net, GlanceMemoryVault(.found(access("a"))))
        var events: [GlanceRegistry.Event] = []
        one.onEvent = { events.append($0) }
        one.setLive(true); net.down = ["a"]
        one.offer(activity(1), Data([1]))
        await one.settle().value
        XCTAssertEqual(net.log.count, GlanceRegistry.rests.count, "세 번 하고 쉰다")
        net.down = []
        await one.settle().value
        XCTAssertEqual(net.rows("A"), ["activity": "01"])
        XCTAssertEqual(events.last, .registered(activity(1)))
        one.offer(activity(1), Data([9]))
        await one.settle().value
        XCTAssertEqual(net.rows("A"), ["activity": "09"], "바뀐 토큰")
    }

    func testTurningOffDuringTheUploadStillEndsUpOff() async {
        let net = FakeNet(["a": "A"]), one = registry(net, GlanceMemoryVault(.found(access("a"))))
        one.setLive(true); one.offer(start, Data([1]))
        net.onPut = { one.setLive(false); one.settle() }
        await one.settle().value
        XCTAssertEqual(net.rows("A"), [:])
        XCTAssertEqual(net.log, ["put a start", "delete a live"])
    }

    func testChangingServersTellsTheWidgetFirstThenCleansUp() async {
        let net = FakeNet(["a": "A", "b": "B"]), vault = GlanceMemoryVault(.missing), one = registry(net, vault)
        one.connect(access("a"), serverID: "A"); one.setLive(true); one.offer(start, Data([1]))
        await one.settle().value
        net.down = ["a"]; net.log = []
        var first: String?
        one.onEvent = { if $0 == .stored { first = first ?? "stored before \(net.log.count) requests" } }
        one.connect(access("b"), serverID: "B")
        await one.settle().value
        XCTAssertEqual(first, "stored before 0 requests")
        let reading = await vault.read()
        XCTAssertEqual(reading, .found(access("b")))
        XCTAssertEqual(net.rows("B"), ["start": "01"])
        XCTAssertEqual(net.log, ["put b start", "delete a all"], "닿지 않는 옛 서버가 새 서버를 막지 않고, 한 번만 두드린다")
        net.down = []
        await one.settle().value
        XCTAssertEqual(net.rows("A"), [:]); XCTAssertEqual(net.rows("B"), ["start": "01"])
    }

    func testAnotherAddressOfTheSameServerKeepsTheRegistration() async {
        for known in [true, false] {
            let net = FakeNet(["lan": "A", "ts": "A"]), one = registry(net, GlanceMemoryVault(.missing))
            one.connect(access("lan"), serverID: known ? "A" : nil); one.setLive(true); one.offer(start, Data([1]))
            await one.settle().value
            one.connect(access("ts"), serverID: known ? "A" : nil)
            await one.settle().value
            XCTAssertEqual(net.rows("A"), ["start": "01"], "같은 서버인 줄 \(known ? "안다" : "모른다")")
            XCTAssertEqual(net.log.contains("delete lan all"), !known)
        }
    }

    func testAServerWithoutTheKeySaysSoOnceUntilTurnedOnAgain() async {
        let net = FakeNet(["a": "A"]), one = registry(net, GlanceMemoryVault(.found(access("a"))))
        net.refuses = true
        var refusals = 0
        one.onEvent = { if case .unavailable = $0 { refusals += 1; one.setLive(false) } }
        one.setLive(true); one.offer(start, Data([1]))
        await one.settle().value
        await one.settle().value
        XCTAssertEqual(refusals, 1)
        one.setLive(true)
        await one.settle().value
        XCTAssertEqual(refusals, 2)
    }

    func testBeforeTheFirstUnlockNothingIsDecided() async {
        let net = FakeNet(["a": "A"]), vault = GlanceMemoryVault(.locked), one = registry(net, vault)
        one.offer(activity(1), Data([1]))
        await one.settle().value
        XCTAssertNil(one.expectsLive); XCTAssertEqual(net.log, [])
        // 잠금이 풀리면 그때의 '켜짐'을 읽는다.
        defaults.set(true, forKey: "iamceo.glance.live.v1")
        await vault.set(.found(access("a")))
        await one.settle().value
        XCTAssertEqual(net.rows("A"), ["activity": "01"])
    }

    func testAServerThatNeverComesBackIsForgotten() async {
        let net = FakeNet(["a": "A"]), vault = GlanceMemoryVault(.missing), one = registry(net, vault)
        one.connect(access("a"), serverID: "A"); one.offer(.widget, Data([1]))
        await one.settle().value
        net.down = ["a"]
        one.disconnect(from: access("a").endpoint)
        await one.settle().value
        net.log = []
        await registry(net, vault, now: { Date().addingTimeInterval(89 * 86_400) }).settle().value
        XCTAssertEqual(net.log, ["delete a all"])
        await registry(net, vault, now: { Date().addingTimeInterval(91 * 86_400) }).settle().value
        XCTAssertEqual(net.log.count, 1)
        let left = await vault.servers()
        XCTAssertEqual(left?.count, 0, "접속 코드도 키체인에서 지운다")
    }

    /// 아무 순서로나 섞고(다시 켜기·끊긴 서버·요청이 가는 중의 변화까지) 마지막에 모두 닿게 한다.
    func testAnyOrderEndsWhereItShould() async {
        for seed in 1...300 {
            var random = SeededRandom(seed: UInt64(seed))
            defaults.removePersistentDomain(forName: suite)
            let net = FakeNet(["a": "A", "a2": "A", "b": "B"]), vault = KillableVault()
            var one = GlanceRegistry(vault: vault.session(), defaults: defaults, wire: net.wire())
            var current: String?, live = false, held: [GlanceToken.Slot: Data] = [:], trail: [String] = [], serial: UInt8 = 0
            for _ in 0..<Int.random(in: 3...14, using: &random) {
                switch Int.random(in: 0...9, using: &random) {
                case 0, 1:
                    let host = ["a", "a2", "b"].randomElement(using: &random)!, known = Bool.random(using: &random)
                    trail.append("connect \(host) \(known)"); current = host
                    one.connect(access(host), serverID: known ? net.servers[host] : nil)
                case 2: if let host = current { trail.append("disconnect"); one.disconnect(from: access(host).endpoint); current = nil }
                case 3, 4: live = Bool.random(using: &random); trail.append("live \(live)"); one.setLive(live)
                case 5, 6:
                    serial += 1
                    let slot = [GlanceToken.Slot.widget, .start, activity(Int.random(in: 1...2, using: &random))].randomElement(using: &random)!
                    // 활동은 하나만 산다(앱이 옛 것을 거둔다).
                    if case .activity = slot { for old in held.keys where old.kind == .activity && old != slot { held[old] = nil; one.withdraw(old) } }
                    trail.append("token \(slot) \(serial)"); held[slot] = Data([serial]); one.offer(slot, Data([serial]))
                case 7: net.down = Set(["a", "a2", "b"].filter { _ in Bool.random(using: &random) }); trail.append("down \(net.down.sorted())")
                case 8:
                    trail.append("relaunch")
                    net.kill(); vault.kill()
                    one = GlanceRegistry(vault: vault.session(), defaults: defaults, wire: net.wire())
                    // 앱이 멈추기 전에 키체인에 닿지 못한 연결 변화는 없던 일이다(앱은 켜질 때 저장된 연결로 다시 붙는다).
                    if let host = current { one.connect(access(host), serverID: nil) } else { one.disconnect(from: vault.endpoint ?? "") }
                    for (slot, data) in held { one.offer(slot, data) }
                default: break
                }
                let task = one.settle()
                if Bool.random(using: &random) { await task.value } else { for _ in 0..<Int.random(in: 0...12, using: &random) { await Task.yield() } }
            }
            net.down = []
            await one.settle().value
            var expected: [String: String] = [:]
            for (slot, data) in held where live || !slot.isLive { expected[net.name(slot)] = GlancePushClient.hex(data) }
            let home = current.flatMap { net.servers[$0] }
            for server in ["A", "B"] {
                // 활동을 거두어도(withdraw) 서버의 줄은 남을 수 있다: 서버가 410 을 받아 지운다.
                var rows = net.rows(server)
                if live, expected["activity"] == nil, server == home { rows["activity"] = nil }
                if held[.widget] == nil, server == home { rows["widget"] = nil }
                XCTAssertEqual(rows, server == home ? expected : [:], "seed \(seed) 서버 \(server): \(trail.joined(separator: ", "))")
            }
            XCTAssertEqual(one.isLive, live)
        }
    }
}

private struct SeededRandom: RandomNumberGenerator {
    var state: UInt64
    init(seed: UInt64) { state = seed &* 0x9E37_79B9_7F4A_7C15 }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9; z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// 주소마다 서버가 있고, 서버마다 등록 한 벌이 있다. `kill` 뒤에는 그 전에 만든 길로 온 요청이 닿지 않는다(앱이 멈췄다).
@MainActor private final class FakeNet {
    let servers: [String: String]
    var down: Set<String> = [], codes: [String: String] = [:], refuses = false, log: [String] = [], onPut: (() -> Void)?
    private var table: [String: [String: String]] = [:], life = 0
    init(_ servers: [String: String]) { self.servers = servers }
    func rows(_ server: String) -> [String: String] { table[server] ?? [:] }
    func wipe(_ server: String) { table[server] = [:] }
    func kill() { life += 1 }
    func name(_ slot: GlanceToken.Slot) -> String { switch slot { case .widget: "widget"; case .start: "start"; case .activity: "activity" } }

    private func reach(_ access: GlanceAccess, _ line: String, _ life: Int) async -> String? {
        for _ in 0..<2 { await Task.yield() }
        guard life == self.life, let host = URL(string: access.endpoint)?.host?.split(separator: ".").first.map(String.init) else { return nil }
        log.append(line.replacingOccurrences(of: "@", with: host))
        return down.contains(host) ? nil : servers[host]
    }
    private func allowed(_ access: GlanceAccess, _ server: String) -> Bool { codes[server].map { $0 == access.code } ?? true }
    func wire() -> GlanceWire {
        let life = life
        return GlanceWire(put: { access, token in await self.put(access, token, life) }, delete: { access, kind, id in await self.delete(access, kind, id, life) }, pause: { _ in await Task.yield() })
    }
    private func put(_ access: GlanceAccess, _ token: GlanceToken, _ life: Int) async -> GlancePushClient.Outcome {
        guard let server = await reach(access, "put @ \(name(token.slot))", life) else { return .failed }
        if refuses { return .unavailable }
        guard allowed(access, server) else { return .failed }
        table[server, default: [:]][name(token.slot)] = GlancePushClient.hex(token.data)
        let hook = onPut; onPut = nil; hook?()
        await Task.yield()
        return life == self.life ? .registered : .failed
    }
    private func delete(_ access: GlanceAccess, _ kind: String?, _ id: String?, _ life: Int) async -> Bool {
        guard let server = await reach(access, "delete @ \(kind ?? "all")", life) else { return false }
        guard allowed(access, server) else { return true }
        switch kind {
        case nil: table[server] = [:]
        case "live": table[server]?["start"] = nil; table[server]?["activity"] = nil
        default: table[server]?[kind!] = nil
        }
        await Task.yield()
        return life == self.life
    }
}

/// 앱이 멈춘 뒤에는 그 앱의 쓰기가 닿지 않는다.
@MainActor private final class KillableVault {
    private var life = 0, access: GlanceAccess?, records: [GlanceServer] = []
    var endpoint: String? { access?.endpoint }
    func kill() { life += 1 }
    func session() -> any GlanceAccessVault { Session(owner: self, life: life) }
    private struct Session: GlanceAccessVault {
        let owner: KillableVault, life: Int
        func read() async -> GlanceAccessReading { await owner.now().0.map(GlanceAccessReading.found) ?? .missing }
        func save(_ access: GlanceAccess) async { await owner.write(life) { $0.access = access } }
        func remove() async { await owner.write(life) { $0.access = nil } }
        func servers() async -> [GlanceServer]? { await owner.now().1 }
        func save(servers: [GlanceServer]) async { await owner.write(life) { $0.records = servers } }
    }
    fileprivate func now() -> (GlanceAccess?, [GlanceServer]) { (access, records) }
    fileprivate func write(_ life: Int, _ change: @MainActor (KillableVault) -> Void) { if life == self.life { change(self) } }
}
