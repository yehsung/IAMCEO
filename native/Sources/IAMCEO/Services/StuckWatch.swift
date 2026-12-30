#if os(iOS)
import Darwin
import SwiftUI
import UIKit
import UserNotifications
import os

/// 메인 런루프의 맥박. 메인 스레드는 적기만 하고 지켜보는 쪽은 읽기만 한다: 확인하려고 메인 스레드를 깨우지 않는다.
private struct StuckPulse: Sendable { var beats: UInt64 = 0; var idle = false }

/// 지금 화면. 옮기는 중에 멈추면 메인 스레드에 물을 수 없으므로 미리 적어 둔다.
private struct StuckScene: Sendable { var place: StuckPlace?; var screen = "start"; var moving = false }

/// 앱이 앞에 있는 동안 메인 스레드가 답하는지 다른 줄(queue)에서 2초마다 본다. 판단은 StuckJudge, 근거와 한계는 그 주석에 있다.
/// 4초 넘게 답이 없으면 기록을 남기고(답하면 지운다), 끝내 헛돌면 이 기기의 알림을 걸고 앱을 닫는다.
private final class StuckGuard: @unchecked Sendable {
    let pulse = OSAllocatedUnfairLock(initialState: StuckPulse())
    let scene = OSAllocatedUnfairLock(initialState: StuckScene())
    private let files: StuckFiles
    private let mainThread: thread_t
    private let system: String
    /// 멈춘 메인 스레드가 문구 표를 쥐고 있을 수 있어 미리 읽어 둔다.
    private let title: String, body: String
    private let queue = DispatchQueue(label: "iamceo.stuck", qos: .userInitiated)
    // 아래는 queue 에서만 만진다.
    private var ledger: StuckLedger
    private var judge = StuckJudge()
    private var timer: (any DispatchSourceTimer)?

    @MainActor init(files: StuckFiles, ledger: StuckLedger) {
        self.files = files
        self.ledger = ledger
        mainThread = pthread_mach_thread_np(pthread_self())
        system = UIDevice.current.systemVersion
        title = String(localized: "화면이 멈춰 앱을 닫았어요")
        body = String(localized: "누르면 다시 열려요. 쓰던 글은 그대로 남아 있어요.")
        // 쉬러 가는 표시는 맨 나중에(그 앞에서 화면을 그리다 멈출 수 있다), 나머지는 맨 먼저 적는다.
        observe(.beforeWaiting, order: .max, idle: true)
        observe(CFRunLoopActivity.allActivities.subtracting(.beforeWaiting), order: .min, idle: false)
    }
    @MainActor private func observe(_ activity: CFRunLoopActivity, order: CFIndex, idle: Bool) {
        let observer = CFRunLoopObserverCreateWithHandler(nil, activity.rawValue, true, order) { [pulse] _, _ in
            pulse.withLock { $0.beats &+= 1; $0.idle = idle }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }

    func watch() {
        queue.async { [self] in
            guard timer == nil else { return }
            judge = StuckJudge()
            let next = DispatchSource.makeTimerSource(queue: queue)
            next.schedule(deadline: .now() + StuckJudge.interval, repeating: StuckJudge.interval, leeway: .milliseconds(500))
            next.setEventHandler { [weak self] in self?.look() }
            timer = next
            next.resume()
        }
    }
    /// 앱이 앞에서 물러났다. 이 말이 왔다는 것은 메인 스레드가 답했다는 뜻이다.
    func rest() {
        queue.async { [self] in timer?.cancel(); timer = nil; forget() }
    }

    private func look() {
        guard timer != nil else { return }
        switch judge.take(sample()) {
        case .fine: forget()
        case .stuck(let seconds, let share): note(seconds, share, closed: false)
        case .hopeless(let seconds, let share):
            guard ledger.mayClose(now: Date()) else { note(seconds, share, closed: false); return }
            close(seconds, share)
        }
    }
    private func forget() {
        guard ledger.note != nil else { return }
        ledger.note = nil
        files.save(ledger)
    }
    private func note(_ seconds: Double, _ share: Double, closed: Bool) {
        // 처음 한 번과 10초마다 고쳐 적는다.
        if !closed, let old = ledger.note, Int(seconds) < old.seconds + 10 { return }
        let scene = scene.withLock { $0 }
        ledger.note = StuckNote(at: Date(), place: scene.moving ? nil : scene.place, screen: scene.screen, moving: scene.moving,
                                seconds: Int(seconds), cpuPercent: Int(share * 100), closed: closed,
                                app: AppVersion.version, build: AppVersion.build, system: system)
        files.save(ledger)
    }
    private func close(_ seconds: Double, _ share: Double) {
        note(seconds, share, closed: true)
        let center = UNUserNotificationCenter.current(), content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        // 앱이 앞에 있는 동안 울리면 멈춘 앱에게 물어 사라진다. 닫힌 뒤에 뜨게 한다. 알림을 끈 기기에서는 뜨지 않는다.
        let request = UNNotificationRequest(identifier: StuckWatch.notice, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 2, repeats: false))
        let added = DispatchSemaphore(value: 0)
        center.add(request) { _ in added.signal() }
        _ = added.wait(timeout: .now() + 1)
        // 그 사이에 답했으면 닫지 않는다.
        let still = judge.take(sample())
        guard case .hopeless = still else {
            center.removePendingNotificationRequests(withIdentifiers: [StuckWatch.notice])
            // 답하지 않은 채 덜 바빠졌을 뿐이면 여전히 멈춰 있다. 그대로 끝날 수 있어 기록은 남기고, 스스로 닫았다는 말만 뺀다.
            if case .stuck = still { ledger.note?.closed = false; files.save(ledger) } else { forget() }
            return
        }
        // exit 이 아니라 abort: 호출 기록이 남아 다음에 켰을 때 MetricKit 이 모든 스레드의 것을 준다(StuckReports).
        abort()
    }

    private func sample() -> StuckJudge.Sample {
        let pulse = pulse.withLock { $0 }
        return StuckJudge.Sample(uptime: Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9, beats: pulse.beats, idle: pulse.idle,
                                 cpu: cpuTime(), debugged: Self.debugged)
    }
    private func cpuTime() -> Double {
        var info = thread_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { thread_info(mainThread, thread_flavor_t(THREAD_BASIC_INFO), $0, &count) }
        }
        // 읽지 못하면 늘지 않는 값이 되어 닫지 않는 쪽으로 간다.
        guard result == KERN_SUCCESS else { return 0 }
        return Double(info.user_time.seconds + info.system_time.seconds) + Double(info.user_time.microseconds + info.system_time.microseconds) / 1e6
    }
    private static var debugged: Bool {
        var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride
        var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        return sysctl(&name, UInt32(name.count), &info, &size, nil, 0) == 0 && info.kp_proc.p_flag & P_TRACED != 0
    }
}

/// 멈춤을 지켜보고, 지난번이 멈춘 채 끝났으면 보던 자리로 돌려놓는다. 첫 창이 뜰 때 한 번 시작한다.
@MainActor final class StuckWatch {
    static let shared = StuckWatch()
    nonisolated static let notice = "iamceo.stuck"
    private var watcher: StuckGuard?
    private weak var store: AppStore?
    private weak var router: Router?
    private var settling: Task<Void, Never>?
    /// 새 창으로 다시 시작하면 앞서 걸어 둔 것은 버린다.
    private var observing = 0
    /// 켠 뒤 자판이 올라온 적이 있다. 대표가 쓰기 시작했으면 화면을 옮기지 않는다.
    private var typed = false

    func start(store: AppStore, router: Router) {
        guard !store.isDemo, Self.enabled else { return }
        self.store = store
        self.router = router
        if watcher != nil { observe(); settle(after: .zero); return }
        guard let files = StuckFiles.standard else { return }
        var ledger = files.ledger()
        let (plan, ended) = ledger.open(now: Date())
        if let ended {
            files.save(ledger)
            files.add(StuckReports.record(ended))
        }
        let watcher = StuckGuard(files: files, ledger: ledger)
        self.watcher = watcher
        StuckReports.shared.listen(files)
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.notice])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.notice])
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in watcher.watch() }
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { _ in watcher.rest() }
        center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { StuckWatch.shared.typed = true }
        }
        if UIApplication.shared.applicationState == .active { watcher.watch() }
        observe()
        settle(after: .zero)
        if plan.place != nil || plan.tells { Task { await comeBack(plan) } }
        #if DEBUG
        spinForReview()
        #endif
    }

    // MARK: 보던 자리

    /// 화면이 바뀌면 바로 '옮기는 중'으로 적고, 1.5초 뒤에도 답하고 있을 때 새 자리로 적는다. 새 화면이 그려지다 멈추면 그 자리로 돌아가지 않는다.
    private func settle(after wait: Duration) {
        settling?.cancel()
        settling = Task { [weak self] in
            if wait > .zero { do { try await Task.sleep(for: wait) } catch { return } }
            self?.remember()
        }
    }
    private typealias Seen = (project: String?, tab: Destination, path: PhoneRoute?, file: String?, over: String?)
    private func seen(_ store: AppStore, _ router: Router) -> Seen {
        (store.selectedProjectID, router.destination, router.phonePaths[router.destination]?.last, router.fileID,
         router.terminalMemberID != nil ? "terminal" : router.showSettings ? "settings" : router.aingStage != nil ? "aing" : nil)
    }
    /// 바뀐 것은 한 번만 알려 준다. 기다리는 동안 또 옮기면 1.5초를 처음부터 다시 세도록 바로 다시 건다.
    private func observe() {
        guard let watcher, let store, let router else { return }
        observing += 1
        let turn = observing
        _ = withObservationTracking { seen(store, router) } onChange: { [weak self, scene = watcher.scene] in
            scene.withLock { $0.moving = true }
            Task { @MainActor in
                guard let self, self.observing == turn else { return }
                self.observe()
                self.settle(after: .milliseconds(1500))
            }
        }
    }
    private func remember() {
        guard let watcher, let store, let router else { return }
        let seen = seen(store, router)
        let file: String? = if case .file(let id)? = seen.path { id } else if seen.path == nil, seen.tab == .files { seen.file } else { nil }
        let screen = StuckScreen.name(tab: seen.tab, fileKind: file.map { store.file(id: $0)?.kind ?? "" }, detail: seen.path != nil, over: seen.over)
        let place = store.isArchive ? nil : seen.project.map { StuckPlace(project: $0, tab: seen.tab.rawValue, file: file) }
        watcher.scene.withLock { $0 = StuckScene(place: place, screen: screen, moving: false) }
    }

    /// 프로젝트가 열린 뒤 보던 탭과 자료로 옮긴다. 그 사이 대표나 알림·위젯이 화면을 옮겼거나 글을 쓰기 시작했으면 그대로 둔다.
    private func comeBack(_ plan: StuckLedger.Plan) async {
        let deadline = ContinuousClock.now + .seconds(10)
        var told = !plan.tells, revision: Int?
        while ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(300))
            guard let store, let router else { return }
            guard let project = store.stateProjectID, project == store.selectedProjectID else { continue }
            if !told {
                told = true
                router.navigationNotice = String(localized: "화면이 멈춰 앱을 닫았다가 다시 열었어요. 쓰던 글은 그대로 있어요.")
            }
            guard !typed, let place = plan.place, place.project == project, !store.isArchive, let tab = Destination(rawValue: place.tab),
                  revision == nil || revision == router.navigationRevision, !router.isOpeningNotification, store.pendingGlance == nil,
                  NotificationInbox.shared.pending.isEmpty, router.phonePaths.values.allSatisfy(\.isEmpty), router.aingStage == nil,
                  !router.coveredBySheet() else { return }
            // 프로젝트가 열리며 화면을 처음으로 돌리는 일이 끝난 다음 번에 옮긴다.
            guard revision != nil else { revision = router.navigationRevision; continue }
            if let file = place.file, store.file(id: file) == nil { continue }
            if router.destination != tab { router.restoreDestination(tab) }
            if let file = place.file { router.showFile(file) }
            return
        }
    }

    // MARK: 시험용

    /// 개발 빌드는 메인 스레드를 일부러 붙드는 측정이 있어 `--stuck-watch` 를 줄 때만 지켜본다.
    private static var enabled: Bool {
        #if DEBUG
        LaunchOptions.arguments.contains("--stuck-watch")
        #else
        true
        #endif
    }
    #if DEBUG
    /// `--stuck-watch --stuck-spin 30`: 켜고 8초 뒤 메인 스레드를 그 초만큼 헛돌린다. `--stuck-sleep 30` 은 CPU 를 쓰지 않고 붙든다(닫히면 안 된다).
    private func spinForReview() {
        let spin = LaunchOptions.value(after: "--stuck-spin").flatMap(Double.init), rest = LaunchOptions.value(after: "--stuck-sleep").flatMap(Double.init)
        guard let seconds = spin ?? rest else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            NSLog("[STUCK] begin")
            if spin == nil { Thread.sleep(forTimeInterval: seconds) } else {
                let end = Date().addingTimeInterval(seconds)
                while Date() < end {}
            }
            NSLog("[STUCK] end")
        }
    }
    #endif
}
#endif
