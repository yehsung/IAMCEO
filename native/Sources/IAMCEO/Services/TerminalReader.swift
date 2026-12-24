import Foundation
import Observation
#if os(iOS)
import UIKit
#endif

/// 보기만 하는 화면에서 전체 화면 CLI 의 지난 내용을 넘긴다.
///
/// 그런 CLI 는 지난 내용을 터미널에 남기지 않고 스스로 들고 있어, 마우스 휠을 받아야 보여 준다. 휠은 조작권이 있어야 보낼 수 있으므로
/// 위 끝을 넘긴 순간 말없이 조작권을 받아 둘째 연결을 열고 휠만 보낸다. 화면은 보기 연결이 그대로 그리고, 터미널 크기도 바꾸지 않는다.
/// 조작권을 가진 동안 지시 전달이 기다리므로 맨 아래로 돌아오거나 한동안 손대지 않으면 곧 놓는다.
@MainActor @Observable
final class TerminalReader {
    enum Phase: Equatable { case idle, opening, reading, closing }
    typealias Connect = (_ api: APIClient, _ memberID: String, _ leaseID: String, _ announced: Bool) -> Void
    /// 시험에서 줄여 쓴다.
    struct Timing {
        var slow: Duration = .milliseconds(300)
        var give: Duration = .seconds(4)
        var retry: Duration = .milliseconds(500)
        var retries = 6
        /// 맨 아래에서 손을 뗀 뒤.
        var bottom: Duration = .milliseconds(1500)
        var idle: Duration = .seconds(60)
        /// VoiceOver 로 읽을 때는 화면을 듣는 동안 손대지 않는다.
        var idleSpoken: Duration = .seconds(180)
        /// 기다리는 지시가 있을 때.
        var idleWaiting: Duration = .seconds(20)
        /// 같은 까닭을 되풀이해 알리지 않는다.
        var quiet: Duration = .seconds(5)
    }

    private(set) var phase = Phase.idle
    /// 조작권을 받는 데 0.3초가 넘었다. 그 전에는 아무 표시도 하지 않는다.
    private(set) var slow = false
    /// 지난 내용을 볼 수 없거나 저절로 끝낸 까닭 한 줄. 잠시 뒤 스스로 지운다.
    private(set) var notice: String?
    /// 지난 내용을 볼 수 없었다. 대화에서 볼 수 있게 길을 함께 보인다.
    private(set) var refused = false
    /// 읽기가 끝나 화면이 맨 아래로 돌아갔다(false 면 시작하지 못했다).
    @ObservationIgnored var onEnded: ((_ returned: Bool) -> Void)?
    /// 조작권을 기다리는 동안 모은 휠이 이제 나갔다. 화면이 움직였는지는 이때부터 본다.
    @ObservationIgnored var onHeldSent: (() -> Void)?
    let client: TerminalStreamClient
    @ObservationIgnored private let connect: Connect
    @ObservationIgnored private let timing: Timing
    @ObservationIgnored private weak var store: AppStore?
    @ObservationIgnored private var member: Member?
    @ObservationIgnored private var request = UUID()
    @ObservationIgnored private var owner: UUID?
    @ObservationIgnored private var leaseID: String?
    @ObservationIgnored private var announced = false
    @ObservationIgnored private var pending = 0
    @ObservationIgnored private var cell = (column: 0, row: 0)
    @ObservationIgnored private var above = 0
    @ObservationIgnored private var touching = false
    @ObservationIgnored private var quietUntil: ContinuousClock.Instant?
    @ObservationIgnored private var limitTask: Task<Void, Never>?
    @ObservationIgnored private var restTask: Task<Void, Never>?
    @ObservationIgnored private var noticeTask: Task<Void, Never>?

    init(client: TerminalStreamClient = TerminalStreamClient(), timing: Timing = Timing(), connect: Connect? = nil) {
        self.client = client; self.timing = timing
        self.connect = connect ?? { api, memberID, leaseID, announced in
            client.connect(api: api, memberID: memberID, mode: .control, leaseID: leaseID, sizePolicy: .core, purpose: .reading(announced: announced))
        }
    }

    private static let failed = String(localized: "지난 내용을 불러오지 못했습니다. 잠시 뒤 다시 스크롤해 주세요.")
    private static let dropped = String(localized: "연결이 끊겨 맨 아래로 돌아왔습니다.")
    var active: Bool { phase == .opening || phase == .reading }

    func attach(store: AppStore, member: Member) {
        self.store = store; self.member = member
        client.onReady = { [weak self] _ in self?.ready() }
        client.onLease = { [weak self] expiry in
            guard let self, let store = self.store, let member = self.member, let id = self.leaseID, store.terminalLeases[member.id]?.leaseId == id else { return }
            store.updateTerminalStreamLease(memberID: member.id, expiresAt: expiry)
        }
        client.onControlEnded = { [weak self] in
            guard let self, self.active else { return }
            var notice = Self.dropped
            if case .closed(reason: "lease_ended", message: _) = self.client.state {
                notice = String(localized: "지난 내용 보기가 끝나 맨 아래로 돌아왔습니다.") // 다른 기기가 입력을 시작했거나 승인에 답했다.
                if let store = self.store, let member = self.member, let id = self.leaseID,
                   store.terminalLeases[member.id]?.leaseId == id { store.terminalStreamLeaseEnded(memberID: member.id) }
            }
            Task { await self.finish(notice: notice) }
        }
    }

    /// 지난 내용 쪽(+)이나 맨 아래 쪽(−)으로 넘긴다. grid: 지금 보이는 터미널의 칸 수.
    /// 돌려주는 값: 받아들인 줄 수(조작권을 기다리는 동안 모으는 한도를 넘으면 lines 보다 작다).
    @discardableResult func turn(_ lines: Int, grid: (cols: Int, rows: Int)) -> Int {
        guard lines != 0 else { return 0 }
        // 대화가 있는 가운데를 가리킨다. 맨 아래 입력칸 위에서는 휠을 다르게 받는 CLI 가 있다.
        cell = (grid.cols / 2, grid.rows / 2)
        switch phase {
        case .reading: send(lines); return lines
        case .opening, .closing: return hold(lines, page: grid.rows)
        case .idle:
            guard lines > 0 else { return 0 }
            pending = 0
            let held = hold(lines, page: grid.rows)
            open()
            return phase == .opening ? held : 0
        }
    }
    /// 조작권을 받는 동안 끈 만큼은 화면 두 장까지만 모은다.
    private func hold(_ lines: Int, page: Int) -> Int {
        let before = pending
        pending = min(max(0, pending + lines), 2 * max(1, page))
        return pending - before
    }

    /// 손가락이 닿았거나 떨어졌고, CLI 화면은 맨 아래에서 above 줄 위다.
    func rest(above: Int, touching: Bool? = nil) {
        self.above = above
        if let touching { self.touching = touching }
        scheduleEnd()
    }

    private func open() {
        guard let store, let member else { pending = 0; return }
        if let quietUntil, ContinuousClock.now < quietUntil { pending = 0; onEnded?(false); return }
        guard !store.isDemo, store.canWrite else { refuse(String(localized: "서버에 연결된 뒤 지난 내용을 볼 수 있습니다.")); return }
        guard TerminalSession.canControl(member, in: store) else {
            refuse(String(localized: "메인 창에 이 팀원의 프로젝트를 열면 지난 내용을 볼 수 있습니다.")); return
        }
        phase = .opening; notice = nil; slow = false
        let token = UUID(); request = token
        limitTask?.cancel()
        limitTask = Task { [weak self, timing] in
            do { try await Task.sleep(for: timing.slow) } catch { return }
            guard let self, self.request == token, self.phase == .opening else { return }
            self.slow = true
            do { try await Task.sleep(for: timing.give - timing.slow) } catch { return }
            guard self.request == token, self.phase == .opening else { return }
            self.quietUntil = ContinuousClock.now + timing.quiet
            await self.finish(notice: Self.failed, returned: false)
        }
        Task { await claim(token, store: store, member: member) }
    }

    private func claim(_ token: UUID, store: AppStore, member: Member) async {
        for attempt in 0... {
            let owner = UUID()
            self.owner = owner
            let result = await store.claimTerminalForReading(member, owner: owner)
            // 기다리는 사이 그만두었거나 입력을 시작했다: 그쪽이 이 조작권을 놓는다.
            guard request == token, phase == .opening else { return }
            if let id = result.lease?.leaseId, let api = store.api {
                leaseID = id; announced = store.serverFeatures.terminalReading
                connect(api, member.id, id, announced)
                return
            }
            let refusal = result.refusal
            let elsewhere = [ServerCode.leaseOther, ServerCode.claimedElsewhere].contains(refusal?.reason ?? "")
            // 세션을 다시 열거나 지시를 넣는 몇 초는 스스로 기다린다. 다른 기기가 조작 중이면 기다려도 풀리지 않는다.
            if refusal != nil, !elsewhere, attempt < timing.retries {
                do { try await Task.sleep(for: timing.retry) } catch { return }
                guard request == token, phase == .opening else { return }
                continue
            }
            self.owner = nil; phase = .idle
            _ = await store.releaseTerminalSession(member, owner: owner) // 답을 받지 못한 요청이 뒤늦게 조작권을 잡지 않게 한다.
            guard request == token else { return }
            refuse(elsewhere ? String(localized: "다른 기기에서 터미널을 조작하고 있어 지난 내용을 볼 수 없습니다.")
                : refusal != nil ? String(localized: "팀원이 지시를 받는 중이라 지난 내용을 볼 수 없습니다. 잠시 뒤 다시 스크롤해 주세요.") : Self.failed)
            return
        }
    }

    private func ready() {
        // 읽던 중에 다시 붙었다(옛 서버). 끊긴 사이의 휠은 버려져 어디를 보는지 모른다. 맨 아래로 돌려 끝낸다.
        if phase == .reading { Task { await finish(notice: Self.dropped) }; return }
        guard phase == .opening else { return }
        limitTask?.cancel(); limitTask = nil
        phase = .reading; slow = false
        if let store, let member, let expiry = client.expiresAt { store.updateTerminalStreamLease(memberID: member.id, expiresAt: expiry) }
        let lines = pending; pending = 0
        if lines != 0 { send(lines); onHeldSent?() } else { scheduleEnd() }
    }
    private func send(_ lines: Int) {
        client.cliScrolledUp = true
        client.send(TerminalWheelDrag.wheel(lines, column: cell.column, row: cell.row))
        scheduleEnd()
    }

    private func refuse(_ message: String) {
        quietUntil = ContinuousClock.now + timing.quiet
        end(); show(message); refused = true; onEnded?(false)
    }
    private func show(_ message: String?) {
        noticeTask?.cancel(); notice = message; refused = false
        guard message != nil else { return }
        noticeTask = Task { [weak self, timing] in
            do { try await Task.sleep(for: timing.quiet) } catch { return }
            self?.notice = nil; self?.refused = false
        }
    }

    private func scheduleEnd() {
        restTask?.cancel(); restTask = nil
        guard phase == .reading else { return }
        let bottom = above == 0 && !touching
        restTask = Task { [weak self, timing] in
            let start = ContinuousClock.now
            repeat {
                guard let self else { return }
                let limit = bottom ? timing.bottom : self.instructionsWaiting ? timing.idleWaiting : self.spoken ? timing.idleSpoken : timing.idle
                if ContinuousClock.now - start >= limit {
                    await self.finish(notice: bottom ? nil : String(localized: "한동안 움직이지 않아 맨 아래로 돌아왔습니다."))
                    return
                }
                do { try await Task.sleep(for: min(limit, .seconds(2))) } catch { return }
            } while !Task.isCancelled
        }
    }
    private var spoken: Bool {
        #if os(iOS)
        UIAccessibility.isVoiceOverRunning
        #else
        false
        #endif
    }
    /// 이 조작 때문에 기다리는 지시가 보이는가.
    private var instructionsWaiting: Bool {
        guard let store, let member else { return false }
        // 결재 답이나 서버가 넣는 지시처럼 글이 아닌 전달은 요약에만 있다.
        if let summary = store.deliverySummary(memberID: member.id),
           summary.waitReason == "manual_control" || summary.waitReasons?.contains(where: { $0.waitReason == "manual_control" }) == true { return true }
        return store.messages.contains { $0.deliveryInfo?.contains { $0.memberId == member.id && $0.waitReason == "manual_control" } == true }
    }

    private func end() {
        request = UUID(); phase = .idle; slow = false; pending = 0; above = 0; touching = false
        owner = nil; leaseID = nil
        limitTask?.cancel(); limitTask = nil; restTask?.cancel(); restTask = nil
    }

    /// ctrl+End 를 모르는 CLI 는 휠로만 내려간다.
    private func scrollBack(_ above: Int) {
        guard above > 0 else { return }
        client.send(TerminalWheelDrag.wheel(-TerminalWheelDrag.returnLines(above: above), column: cell.column, row: cell.row))
    }

    /// 맨 아래로 돌리고 조작권을 놓는다.
    func finish(notice: String? = nil, returned: Bool = true) async {
        guard active, let store, let member else { return }
        #if os(iOS)
        let background = ShortBackgroundTask("Finish reading terminal")
        defer { background.end() }
        #endif
        let owner = owner, announced = announced, above = above
        end(); phase = .closing
        let token = request
        show(notice); onEnded?(returned)
        // 새 서버는 연결이 닫히면 떼기 전에 스스로 맨 아래로 돌린다.
        if !announced { scrollBack(above); await client.returnCLIToBottom() }
        if request == token { client.close() }
        if let owner { _ = await store.releaseTerminalSession(member, owner: owner) }
        guard request == token, phase == .closing else { return }
        phase = .idle
        // 닫는 사이 다시 끌었다(화면을 떠났으면 onEnded 가 없다).
        if pending > 0, onEnded != nil { open() } else { pending = 0 }
    }

    /// 입력을 시작한다: 읽던 조작권을 넘긴다. leaseID 가 없으면 아직 받는 중이었으니 owner 를 놓으면 된다.
    /// 읽던 연결은 닫지 않는다. 같은 조작권으로 입력 연결이 붙으면 서버가 맨 아래로 돌린 뒤 바꿔 준다.
    func takeOver() -> (owner: UUID, leaseID: String?)? {
        defer { show(nil) }
        guard active, let owner else {
            if phase == .closing { client.close(); end() }
            return nil
        }
        let lease = phase == .reading ? leaseID : nil
        if lease != nil, !announced { scrollBack(above); client.send(TerminalWheelDrag.jumpToBottom) }
        if lease == nil { client.close() }
        end(); onEnded?(true)
        return (owner, lease)
    }

    func dispose() {
        onEnded = nil; onHeldSent = nil; noticeTask?.cancel()
        guard phase != .idle else { client.dispose(); return }
        Task {
            await finish()
            while phase == .closing { try? await Task.sleep(for: .milliseconds(50)) } // 이미 맨 아래로 돌리는 중이었다.
            client.dispose()
        }
    }
}
