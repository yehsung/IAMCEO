import Foundation
import Observation
#if os(iOS)
import ActivityKit
import UIKit
import WidgetKit
#endif

/// 0.3.4: 위젯과 잠금화면 실시간 표시를 위해 앱이 하는 일(iPhone).
/// - 연결·토큰·켜짐을 GlanceRegistry 에 알린다. 키체인에 적기, 서버에 올리기와 지우기, 실패한 것 다시 하기는 모두 거기서 한다.
/// - 일 상태가 바뀌거나 앱이 앞뒤로 오갈 때 위젯을 다시 읽힌다(잦지 않게 묶는다).
/// - 실시간 표시를 열고 닫는다. 떠 있으면 안 되는 활동(껐거나 연결을 끊은 뒤 옛 서버가 연 것)은 보는 대로 거둔다.
/// 출시 앱의 실제 연결에서만 만든다. 샘플·시험·시뮬레이터의 시험 앱·Mac 은 nil 이라 키체인도 서버도 만지지 않는다.
@MainActor @Observable
final class GlanceService {
    static let shared: GlanceService? = isAvailable(bundleID: Bundle.main.bundleIdentifier, demo: LaunchOptions.demo) ? GlanceService() : nil
    nonisolated static func isAvailable(bundleID: String?, demo: Bool) -> Bool {
        #if os(iOS)
        bundleID == "com.yehsung.iamceo" && !demo
        #else
        false
        #endif
    }

    /// 연결된 서버가 위젯의 값을 주는가(capabilities.glance). nil 은 아직 모름.
    private(set) var supported: Bool?
    /// 서버가 실시간 표시를 고쳐 줄 수 있는가(capabilities.glancePush, 그리고 등록을 거절하지 않았다).
    private(set) var canLive = false
    /// 대표가 켰다. 처음은 꺼짐.
    var isLive: Bool { registry.isLive }
    private(set) var isBusy = false
    private(set) var liveError: String?
    /// 켜기를 보이는가. 켜져 있으면 서버가 못 보내게 된 뒤에도 끌 수 있어야 하고, 저절로 꺼졌으면 까닭이 남아야 한다.
    var showsLive: Bool { canLive || isLive || liveError != nil }
    /// 켜기 밑에 보일 까닭.
    var liveNote: String? { liveError ?? (isLive && supported != nil && !canLive ? Self.cannotPush : nil) }

    private let registry: GlanceRegistry
    @ObservationIgnored private let defaults: UserDefaults
    /// 이번 실행에서 앱이 실제로 붙은 접속 정보(registry 는 붙기 전에도 지난 연결을 안다).
    @ObservationIgnored private var linked: GlanceAccess?
    /// 활동을 여는 일은 차례로(연결과 앞으로 옴이 겹쳐 둘을 열지 않게).
    @ObservationIgnored private var tail: Task<Void, Never>?
    private static let dismissedKey = "iamceo.glance.dismissedAt.v1"
    private static var cannotPush: String { String(localized: "이 Mac은 이 앱에 실시간 표시를 보낼 수 없습니다. 위젯은 그대로 쓸 수 있습니다.") }

    init(vault: any GlanceAccessVault = GlanceKeychain.shared, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        registry = GlanceRegistry(vault: vault, defaults: defaults)
        registry.onEvent = { [weak self] in self?.handle($0) }
    }

    // MARK: 연결

    /// 연결된 서버의 접속 정보와 할 수 있는 일. 같은 값이면 아무것도 하지 않는다.
    func connected(_ access: GlanceAccess, serverID: String?, supported: Bool) {
        self.supported = supported
        guard linked != access || (serverID != nil && registry.serverID != serverID) else { return }
        if linked != access { canLive = access.push != nil; liveError = nil }
        linked = access
        registry.connect(access, serverID: serverID)
        settle()
        enqueue { [self] in
            guard await registry.load() else { return }
            await sweep()
            await offerWidgetToken()
            await keepLive()
        }
    }

    /// 이 주소의 연결을 끊었다(또는 접속 코드가 거절됐다). 그 서버의 등록은 닿을 때까지 지우기를 다시 한다.
    func forget(_ endpoint: String) {
        registry.disconnect(from: endpoint)
        settle()
        enqueue { [self] in if await registry.load() { await sweep() } }
        guard linked == nil || linked?.endpoint == endpoint else { return }
        linked = nil; supported = nil; canLive = false; liveError = nil
    }

    private func handle(_ event: GlanceRegistry.Event) {
        switch event {
        case .stored: reloadNow()
        case .registered(let slot):
            guard slot.isLive else { return }
            canLive = true
            // 새 활동이 자리를 잡았다. 앞의 것은 바로 거둔다(두 개가 겹쳐 보이지 않게).
            if case .activity(_, let startedAt) = slot { endActivities { $0.startedAt < startedAt } }
        case .superseded(.activity(let id, _)): endActivities { $0.id == id }
        case .unavailable(let slot) where slot.isLive:
            // 고쳐지지 않을 활동을 남기지 않는다. 끄고 까닭을 보인다.
            canLive = false
            guard isLive else { return }
            registry.setLive(false)
            liveError = Self.cannotPush
            endActivities { _ in true }
        case .unavailable: canLive = false
        case .superseded: break
        }
    }

    private func enqueue(_ work: @escaping @MainActor () async -> Void) {
        tail = Task { [tail] in await tail?.value; await work() }
    }

    /// 서버와 맞춘다. 뒤에서 깨어난 짧은 동안에도 시스템이 주는 만큼은 끝까지 한다.
    private func settle() {
        let done = registry.settle()
        #if os(iOS)
        let hold = BackgroundHold()
        Task { await done.value; hold.end() }
        #endif
    }

    // MARK: 위젯 다시 읽기

    @ObservationIgnored private var reloadTask: Task<Void, Never>?
    @ObservationIgnored private var lastReload = Date.distantPast
    @ObservationIgnored private var lastSignature: String?
    /// 일 상태가 바뀌었다. 몰아서 오는 것을 묶고 1분에 한 번까지만.
    func workChanged(_ signature: String) {
        guard signature != lastSignature else { return }
        let first = lastSignature == nil
        lastSignature = signature
        guard !first, linked != nil, reloadTask == nil else { return }
        let wait = Self.reloadDelay(since: lastReload)
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard let self, !Task.isCancelled else { return }
            reloadNow()
        }
    }
    nonisolated static func reloadDelay(since last: Date, now: Date = Date()) -> TimeInterval { max(3, 60 - now.timeIntervalSince(last)) }

    /// 앱이 앞에 왔거나 뒤로 갔다. 뒤로 갈 때 읽혀 두면 홈 화면에서 앱에서 본 것과 같은 값이 보인다.
    func phaseChanged(active: Bool) {
        // 올리거나 지우지 못한 것이 있으면 다시 한다(연결을 끊은 뒤에도).
        if active { settle() }
        guard linked != nil else { return }
        if Date().timeIntervalSince(lastReload) > 10 { reloadNow() }
        if active { enqueue { [self] in await offerWidgetToken(); await keepLive() } }
    }

    private func reloadNow() {
        reloadTask?.cancel(); reloadTask = nil
        lastReload = Date()
        #if os(iOS)
        WidgetCenter.shared.reloadAllTimelines()
        #endif
    }

    /// 확장도 토큰이 바뀔 때 올린다. 연결 전에 받은 토큰을 놓치지 않게 앱이 한 번 더 올린다(놓인 위젯이 없으면 토큰도 없다).
    private func offerWidgetToken() async {
        #if os(iOS)
        guard #available(iOS 26.0, *) else { return }
        if let token = await Self.widgetToken() { registry.offer(.widget, token); settle() } else { registry.withdraw(.widget) }
        #endif
    }
    #if os(iOS)
    @available(iOS 26.0, *)
    private nonisolated static func widgetToken() async -> Data? { await WidgetCenter.shared.currentPushInfo?.token }
    #endif

    // MARK: 실시간 표시

    /// 떠 있는 활동은 최대 8시간이다. 앱이 앞에 있을 때 이만큼 지났으면 조용히 새로 연다(서버가 새로 열면 알림이 뜬다).
    nonisolated static let renewAfter: TimeInterval = 4 * 3600
    /// 대표가 잠금화면에서 밀어 없앴으면 이만큼은 저절로 다시 띄우지 않는다.
    nonisolated static let restAfterDismissal: TimeInterval = 4 * 3600

    enum LiveStep: Equatable { case none, open, renew }
    /// 앱이 앞에 왔을 때 할 일. `startedAt` 은 떠 있는 활동이 열린 때(없으면 nil).
    nonisolated static func liveStep(startedAt: Date?, dismissedAt: Date?, hasWork: Bool, now: Date = Date()) -> LiveStep {
        if let startedAt { return now.timeIntervalSince(startedAt) >= renewAfter ? .renew : .none }
        if let dismissedAt, now.timeIntervalSince(dismissedAt) < restAfterDismissal { return .none }
        return hasWork ? .open : .none
    }
    /// 이 활동이 떠 있어도 되는가. `expected` 가 nil 이면(아직 모름) 그대로 둔다. 다른 Mac 이 연 것은 거둔다.
    nonisolated static func keeps(serverID: String, expected: Bool?, connectedTo: String?) -> Bool {
        guard let expected else { return true }
        guard expected else { return false }
        guard let connectedTo, !serverID.isEmpty else { return true }
        return serverID.lowercased() == connectedTo.lowercased()
    }

    /// 시스템이 막아 두었다(설정 › IAMCEO › 실시간 현황).
    var systemBlocksLive: Bool {
        #if os(iOS)
        !ActivityAuthorizationInfo().areActivitiesEnabled
        #else
        false
        #endif
    }

    /// 설정의 켜기. 켜면 바로 뜬다. 끄기는 Mac 에 닿지 않아도 되고, 서버의 등록은 닿을 때 지운다.
    func setLive(_ on: Bool) async {
        guard !isBusy, on != isLive else { return }
        isBusy = true; liveError = nil
        defer { isBusy = false }
        #if os(iOS)
        if on {
            guard !systemBlocksLive else { return }
            defaults.removeObject(forKey: Self.dismissedKey)
            await open(turningOn: true)
        } else {
            registry.setLive(false)
            settle()
            await endActivities { _ in true }?.value
        }
        #endif
    }

    /// 앱이 켜질 때마다(시스템이 push 로 연 활동 때문에 뒤에서 깨운 때도) 한 번. 새 활동의 토큰을 서버에 올려야 서버가 고칠 수 있다.
    /// 꺼져 있어도 지켜본다: 끈 것을 아직 모르는 서버가 연 활동을 거둔다.
    func launched() { startWatching(); settle() }

    #if os(iOS)
    /// 앱의 Activity(직원 활동 기록)와 이름이 겹쳐 모듈을 적는다.
    private typealias Live = ActivityKit.Activity<GlanceActivityAttributes>
    /// 활동 자체는 다른 작업으로 넘길 수 없어(Sendable 이 아니다) 넘길 때는 이 이름표만 쓴다.
    private struct Ref: Sendable {
        let id: String, startedAt: Int, serverID: String
        init(_ activity: Live) { id = activity.id; startedAt = activity.attributes.startedAt; serverID = activity.attributes.serverId }
        var slot: GlanceToken.Slot { .activity(id: id, startedAt: startedAt) }
    }
    @ObservationIgnored private var watches: [String: Task<Void, Never>] = [:]
    /// 앱이 스스로 끝낸 활동(대표가 밀어 없앤 것과 가른다).
    @ObservationIgnored private var endedHere: Set<String> = []

    private func startWatching() {
        if watches["activities"] == nil {
            watches["activities"] = Task { [weak self] in
                _ = await self?.registry.load()
                for activity in Live.activities { self?.watch(activity) }
                for await activity in Live.activityUpdates { _ = await self?.registry.load(); self?.watch(activity) }
            }
        }
        if #available(iOS 17.2, *), watches["start"] == nil {
            watches["start"] = Task { [weak self] in
                for await token in Live.pushToStartTokenUpdates { self?.registry.offer(.start, token); self?.settle() }
            }
        }
    }

    private func watch(_ activity: Live) {
        guard watches[activity.id] == nil, activity.activityState == .active || activity.activityState == .stale else { return }
        let ref = Ref(activity)
        guard keeps(ref) else { endActivities { $0.id == ref.id }; settle(); return }
        let tokens = Task { [weak self] in
            for await token in activity.pushTokenUpdates { self?.registry.offer(ref.slot, token); self?.settle() }
        }
        watches[activity.id] = Task { [weak self] in
            var ended = false
            for await state in activity.activityStateUpdates {
                if state == .ended { ended = true; self?.registry.withdrawActivity(ref.id) }
                if state == .dismissed { break }
            }
            tokens.cancel()
            let last = activity.content.state
            self?.dismissed(ref, afterEnd: ended, hadWork: last.working + last.waiting > 0)
        }
    }
    private func keeps(_ ref: Ref) -> Bool { Self.keeps(serverID: ref.serverID, expected: registry.expectsLive, connectedTo: registry.serverID) }

    private func dismissed(_ activity: Ref, afterEnd: Bool, hadWork: Bool) {
        watches[activity.id] = nil
        // 서버가 끝낸 것(일도 답할 것도 없는 마지막 값)이나 새 활동으로 바꾼 것은 대표가 없앤 것이 아니다.
        let here = endedHere.remove(activity.id) != nil, newer = Live.activities.contains { $0.attributes.startedAt > activity.startedAt }
        let byUser = isLive && !afterEnd && !here && !newer && hadWork
        registry.withdrawActivity(activity.id, dismissedByUser: byUser)
        guard byUser else { return }
        defaults.set(Date(), forKey: Self.dismissedKey)
        settle()
    }

    /// 떠 있으면 안 되는 활동을 거둔다.
    private func sweep() async { await endActivities { !self.keeps($0) }?.value }

    private func keepLive() async {
        guard isLive, canLive, registry.serverID != nil, !systemBlocksLive, UIApplication.shared.applicationState == .active else { return }
        let running = Live.activities.filter { $0.activityState == .active || $0.activityState == .stale }.map(\.attributes.startedAt).max()
        let started = running.map { Date(timeIntervalSince1970: TimeInterval($0)) }, dismissed = defaults.object(forKey: Self.dismissedKey) as? Date
        guard Self.liveStep(startedAt: started, dismissedAt: dismissed, hasWork: true) != .none else { return }
        await open(onlyWithWork: started == nil)
    }

    /// 지금 값으로 하나 연다. 앱이 앞에 있을 때만 된다(시스템 규칙).
    private func open(turningOn: Bool = false, onlyWithWork: Bool = false) async {
        guard let access = registry.access, linked == access else {
            if turningOn { liveError = String(localized: "Mac에 연결한 뒤에 켤 수 있습니다.") }
            return
        }
        switch await GlanceClient(access: access).read() {
        // 저절로 여는 때의 실패는 조용히 넘긴다: 다음에 앞으로 올 때 다시 한다.
        case .failure(let failure): if turningOn { liveError = GlanceText().trouble(failure.trouble) }
        case .success(let glance):
            if onlyWithWork, glance.work.working + glance.work.waiting == 0 { return }
            // 읽는 사이 끄거나 다른 Mac 으로 바꿨다.
            guard registry.access == access, turningOn || isLive else { return }
            let attributes = GlanceActivityAttributes(serverId: registry.serverID ?? "", host: glance.host.name, startedAt: Int(Date().timeIntervalSince1970))
            let content = ActivityContent(state: GlanceActivityAttributes.ContentState(glance), staleDate: Date().addingTimeInterval(GlanceActivityAttributes.staleAfter))
            do {
                let activity = try Live.request(attributes: attributes, content: content, pushType: .token)
                // 지켜보는 쪽이 이 활동을 '꺼졌는데 떠 있는 것'으로 보지 않게 곧바로 켜짐으로 적는다.
                if turningOn { registry.setLive(true) }
                watch(activity)
                startWatching()
                settle()
            } catch { if turningOn { liveError = String(localized: "실시간 표시를 띄우지 못했습니다. 잠시 뒤 다시 켜 주세요.") } }
        }
    }

    @discardableResult private func endActivities(_ picks: (Ref) -> Bool) -> Task<Void, Never>? {
        let ids = Live.activities.map(Ref.init).filter(picks).map(\.id)
        guard !ids.isEmpty else { return nil }
        endedHere.formUnion(ids)
        for id in ids { registry.withdrawActivity(id) }
        return Task { await Self.endNow(ids) }
    }
    private nonisolated static func endNow(_ ids: [String]) async {
        for activity in Live.activities where ids.contains(activity.id) { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    /// 뒤로 간 뒤에도 보내기를 마칠 시간. 시스템이 거두면 바로 놓는다(놓지 않으면 앱이 멈춘다).
    @MainActor private final class BackgroundHold {
        private var id = UIBackgroundTaskIdentifier.invalid
        init() { id = UIApplication.shared.beginBackgroundTask { [weak self] in MainActor.assumeIsolated { self?.end() } } }
        func end() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id); id = .invalid
        }
    }
    #else
    private func startWatching() {}
    private func sweep() async {}
    private func keepLive() async {}
    private struct Ref { let id: String, startedAt: Int }
    private func endActivities(_ picks: (Ref) -> Bool) {}
    #endif
}
