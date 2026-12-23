import Foundation
import Observation

// 0.3.4: 위젯·실시간 표시의 등록(PUT·DELETE /api/glance/push)을 맞추는 하나의 상태.
// - 원하는 것: 켜짐/꺼짐(isLive), 지금 연결(connection), 이 iPhone 이 가진 토큰(tokens).
// - 서버가 아는 것: 토큰을 올렸거나 올렸을 수 있는 서버들(servers, 키체인에 남는다), 이번 실행에서 답을 받은 토큰(known).
// 둘의 차이가 곧 할 일이다(next). 일이 일어난 때에 따로 '해제할 것'을 적지 않으므로 연결·앞으로 옴·토큰 바뀜·끄기·끊기가 어느 순서로 와도
// 같은 곳에 닿는다. 요청은 한 번에 하나씩 보내고, 하나가 끝날 때마다 그때의 상태로 다음 일을 다시 고른다.

/// 시스템이 준 토큰 하나.
struct GlanceToken: Sendable, Hashable {
    enum Slot: Sendable, Hashable {
        case widget
        /// push 로 여는 토큰(iOS 17.2+).
        case start
        case activity(id: String, startedAt: Int)
        var isLive: Bool { self != .widget }
        var kind: GlancePushKind { switch self { case .widget: .widget; case .start: .activityStart; case .activity: .activity } }
    }
    var slot: Slot
    var data: Data
}

/// 서버에 보내는 길. 시험은 다른 것을 끼운다.
struct GlanceWire: Sendable {
    var put: @Sendable (GlanceAccess, GlanceToken) async -> GlancePushClient.Outcome
    /// kind: nil 은 모두, "live" 는 실시간 표시의 둘. 그 서버에 등록이 남아 있지 않다고 알 수 있으면 true.
    var delete: @Sendable (GlanceAccess, _ kind: String?, _ activityID: String?) async -> Bool
    var pause: @Sendable (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }

    static let live = GlanceWire(put: { access, token in
        guard let push = GlancePushClient(access) else { return .unavailable }
        guard case .activity(let id, let startedAt) = token.slot else { return await push.register(token.slot.kind, token: token.data) }
        return await push.register(.activity, token: token.data, activityID: id, startedAt: startedAt)
    }, delete: { access, kind, activityID in
        guard let push = GlancePushClient(access) else { return true }
        return await push.remove(kind, activityID: activityID)
    })
}

@MainActor @Observable
final class GlanceRegistry {
    enum Event: Equatable {
        /// 접속 정보를 키체인에 맞췄다(이제 위젯이 읽어도 된다).
        case stored
        case registered(GlanceToken.Slot)
        /// 이 기기에 더 새 활동이 있다: 이 활동은 끝낸다.
        case superseded(GlanceToken.Slot)
        /// 이 서버는 이 앱에 푸시를 보낼 수 없다.
        case unavailable(GlanceToken.Slot)
    }
    /// 서버는 90일 동안 다시 오지 않은 등록을 스스로 지운다. 그 뒤에는 닿지 않는 옛 서버를 더 찾지 않는다.
    nonisolated static let forgetAfter: TimeInterval = 90 * 86_400
    /// 실패하면 이만큼씩 쉬고 다시. 그래도 안 되면 다음에 앞으로 오거나 연결될 때 다시 한다.
    nonisolated static let rests: [TimeInterval] = [0, 2, 6]

    /// 대표가 켰다. 처음은 꺼짐.
    private(set) var isLive: Bool

    private enum Connection: Equatable { case unknown, none, server(GlanceAccess, id: String?) }
    /// 지금 연결. 앱을 켠 뒤 처음 맞출 때까지는 unknown 이고, 그때 키체인에 남은 것(지난 연결)을 읽는다.
    @ObservationIgnored private var connection: Connection = .unknown
    /// 키체인을 읽기 전에 끊은 주소(지난 연결이 그 주소였으면 읽는 대로 끊는다).
    @ObservationIgnored private var forgotten: String?
    @ObservationIgnored private var tokens: [GlanceToken.Slot: Data] = [:]
    /// 대표가 밀어 없앤 활동(서버에 알릴 것).
    @ObservationIgnored private var dismissed: Set<String> = []

    /// 키체인에서 읽기 전에는 nil.
    @ObservationIgnored private var servers: [GlanceServer]?
    @ObservationIgnored private var stored: GlanceAccess?
    @ObservationIgnored private var reportsStore = false
    private struct Known: Equatable { let access: GlanceAccess; let data: Data }
    @ObservationIgnored private var known: [GlanceToken.Slot: Known] = [:]

    @ObservationIgnored private let vault: any GlanceAccessVault
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let wire: GlanceWire
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored var onEvent: (Event) -> Void = { _ in }
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var again = false
    private static let liveKey = "iamceo.glance.live.v1"

    init(vault: any GlanceAccessVault, defaults: UserDefaults, wire: GlanceWire = .live, now: @escaping () -> Date = { Date() }) {
        self.vault = vault; self.defaults = defaults; self.wire = wire; self.now = now
        isLive = defaults.bool(forKey: Self.liveKey)
    }

    // MARK: 원하는 것

    var access: GlanceAccess? { if case .server(let access, _) = connection { access } else { nil } }
    var serverID: String? { if case .server(_, let id) = connection { id } else { nil } }
    /// 이 iPhone 에 실시간 표시가 떠 있어도 되는가. 아직 모르면(키체인을 읽기 전, 다시 켠 뒤 첫 잠금 해제 전) nil.
    var expectsLive: Bool? {
        guard servers != nil, connection != .unknown else { return nil }
        return isLive && access?.push != nil
    }

    func connect(_ access: GlanceAccess, serverID: String?) { connection = .server(access, id: serverID); reportsStore = true }
    /// 이 주소의 연결을 끊었다. 다른 주소에 붙어 있으면 아무 일도 없다.
    func disconnect(from endpoint: String) {
        if connection == .unknown { forgotten = endpoint }
        guard access?.endpoint == endpoint else { return }
        connection = .none; reportsStore = true
    }
    func setLive(_ on: Bool) {
        isLive = on; defaults.set(on, forKey: Self.liveKey)
        // 앞서 '보낼 수 없음'을 들은 서버라도 다시 켜면 다시 물어본다.
        if on { known = known.filter { !$0.key.isLive } }
    }
    func offer(_ slot: GlanceToken.Slot, _ data: Data) { tokens[slot] = data }
    func withdraw(_ slot: GlanceToken.Slot) { tokens[slot] = nil; known[slot] = nil }
    func withdrawActivity(_ id: String, dismissedByUser: Bool = false) {
        for slot in tokens.keys { if case .activity(id, _) = slot { withdraw(slot) } }
        if dismissedByUser { dismissed.insert(id) }
    }

    // MARK: 할 일

    enum Step: Hashable {
        case store
        case removeActivity(GlanceAccess, String), removeLive(GlanceAccess), put(GlanceAccess, GlanceToken)
        /// 지금 연결이 아닌 서버의 등록 지우기.
        case leave(GlanceServer)
        var isForOtherServer: Bool { if case .leave = self { true } else { false } }
    }

    private static func same(_ a: GlanceAccess, _ b: GlanceAccess) -> Bool {
        a.endpoint == b.endpoint && a.push?.installationID == b.push?.installationID
    }
    private func index(_ access: GlanceAccess) -> Int? { servers?.firstIndex { Self.same($0.access, access) } }

    private func needsStore(_ servers: [GlanceServer]) -> Bool {
        if reportsStore || stored != access { return true }
        guard let access, access.push != nil else { return false }
        guard let record = index(access).map({ servers[$0] }) else { return true }
        return record.access != access || record.leftAt != nil || (serverID != nil && record.serverID != serverID)
    }

    /// 지금 상태에서 할 일 하나. `except` 는 이번 차례에 실패한 것.
    private func next(except: Set<Step>) -> Step? {
        guard let servers else { return nil }
        if needsStore(servers) { return .store }
        var steps: [Step] = []
        let current = access.flatMap { $0.push == nil ? nil : index($0) }
        if let access, let current {
            steps += dismissed.sorted().map { .removeActivity(access, $0) }
            if !isLive, servers[current].live { steps.append(.removeLive(access)) }
            // 떠 있는 활동이 먼저(뒤에서 깨어난 짧은 동안에 할 일이다), 그 가운데 새것부터.
            let order = tokens.sorted { Self.rank($0.key) < Self.rank($1.key) }
            steps += order.filter { slot, data in (isLive || !slot.isLive) && known[slot] != Known(access: access, data: data) }
                .map { .put(access, GlanceToken(slot: $0.key, data: $0.value)) }
        }
        steps += servers.indices.filter { $0 != current }.map { .leave(servers[$0]) }
        return steps.first { !except.contains($0) }
    }
    private static func rank(_ slot: GlanceToken.Slot) -> Int {
        switch slot { case .activity(_, let startedAt): -startedAt; case .start: 1; case .widget: 2 }
    }

    /// 상태를 서버에 맞춘다. 이미 맞추는 중이면 그 일이 새 상태까지 이어서 한다.
    @discardableResult func settle() -> Task<Void, Never> {
        again = true
        if let running { return running }
        let task = Task {
            while again { again = false; await run() }
            running = nil
        }
        running = task
        return task
    }

    private func run() async {
        guard await load() else { return }
        var failed: Set<Step> = []
        for rest in Self.rests {
            if rest > 0 { await wire.pause(rest) }
            // 닿지 않는 옛 서버는 한 번만 두드린다.
            failed = failed.filter(\.isForOtherServer)
            while let step = next(except: failed) { if await !perform(step) { failed.insert(step) } }
            if failed.allSatisfy(\.isForOtherServer) { return }
        }
    }

    /// 키체인에 남은 것을 읽는다. 다시 켠 뒤 첫 잠금 해제 전이면 false(그때는 아무것도 정하지 않는다).
    func load() async -> Bool {
        if servers == nil {
            guard let saved = await vault.servers() else { return false }
            let reading = await vault.read()
            if reading == .locked { return false }
            guard servers == nil else { return true }
            let kept = saved.filter { $0.leftAt.map { now().timeIntervalSince($0) < Self.forgetAfter } ?? true }
            servers = kept
            // 잠금 해제 전에 켜졌으면 앞서 읽은 '켜짐'이 빈 값이었을 수 있다.
            isLive = defaults.bool(forKey: Self.liveKey)
            if case .found(let access) = reading {
                stored = access
                if connection == .unknown { connection = access.endpoint == forgotten ? .none : .server(access, id: nil) }
            } else if connection == .unknown { connection = .none }
            // 더 찾지 않는 서버의 접속 코드는 키체인에서도 지운다.
            if kept != saved { await saveServers() }
        }
        return true
    }

    private func perform(_ step: Step) async -> Bool {
        switch step {
        case .store: await store()
        case .removeActivity(let access, let id):
            guard await wire.delete(access, GlancePushKind.activity.rawValue, id) else { return false }
            dismissed.remove(id)
        case .removeLive(let access):
            guard await wire.delete(access, "live", nil) else { return false }
            known = known.filter { !$0.key.isLive }
            if let at = index(access) { servers?[at].live = false; await saveServers() }
        case .put(let access, let token): return await put(token, to: access)
        case .leave(let server):
            guard await wire.delete(server.access, nil, nil) else { return false }
            servers?.removeAll { Self.same($0.access, server.access) }
            // 주소만 다른 같은 서버였다면 방금 지금 것까지 지웠다: 다시 올린다.
            known = [:]
            await saveServers()
        }
        return true
    }

    private func put(_ token: GlanceToken, to access: GlanceAccess) async -> Bool {
        // 보내기 전에 먼저 적는다. 보낸 뒤 앱이 멈춰도 지울 것을 잊지 않는다. 적는 사이 바뀌었을 수 있어 할 일은 다시 고른다.
        if token.slot.isLive, let at = index(access), servers?[at].live == false {
            servers?[at].live = true
            await saveServers()
            return true
        }
        let outcome = await wire.put(access, token)
        guard outcome != .failed else { return false }
        known[token.slot] = Known(access: access, data: token.data)
        switch outcome {
        case .registered: onEvent(.registered(token.slot))
        case .superseded: withdraw(token.slot); onEvent(.superseded(token.slot))
        // 기다리는 사이 다른 서버로 바꿨으면 지금 서버의 이야기가 아니다.
        case .unavailable: if self.access == access { onEvent(.unavailable(token.slot)) }
        case .failed: break
        }
        return true
    }

    private func store() async {
        reportsStore = false
        let access = access, id = serverID, now = now()
        var list = servers ?? []
        for at in list.indices where list[at].leftAt == nil { list[at].leftAt = now }
        if let access, access.push != nil {
            var record = list.first { Self.same($0.access, access) } ?? GlanceServer(access: access)
            // 같은 주소에서 다른 서버가 답한다: 올린 것이 없다.
            if let id, let before = record.serverID, before != id { known = [:] }
            record.access = access; record.serverID = id ?? record.serverID; record.leftAt = nil
            // 주소만 바뀐 같은 서버: 옛 주소로 지우지 않고 이 기록에 합친다.
            let twins = list.filter { !Self.same($0.access, access) && $0.serverID != nil && $0.serverID == record.serverID
                && $0.access.push?.installationID == access.push?.installationID }
            record.live = record.live || twins.contains(where: \.live)
            list.removeAll { Self.same($0.access, access) || twins.contains($0) }
            list.append(record)
        }
        if list != servers { servers = list; await saveServers() }
        // 위젯이 읽을 접속 정보는 옛 서버에 보내기 전에 바꾼다(옛 주소가 닿지 않아도 위젯은 곧바로 새 Mac 을 읽는다).
        if stored != access {
            if let access { await vault.save(access) } else { await vault.remove() }
            stored = access
        }
        onEvent(.stored)
    }
    private func saveServers() async { await vault.save(servers: servers ?? []) }
}
