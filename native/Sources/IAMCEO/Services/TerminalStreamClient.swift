import Foundation
import Observation

enum TerminalStreamMode: String, Codable, Sendable { case observe, control }
enum TerminalSizePolicy: String, Sendable { case core, fit }
/// screen: 화면을 그린다. reading: 보기만 하는 화면 옆에서 CLI 의 지난 내용을 휠로 넘긴다(TerminalReader). 화면은 보기 연결이 그리므로 받은 글은 버린다.
/// announced: 서버가 이 연결을 안다(capabilities.terminalReading). 모르는 옛 서버에는 알리지 않는다(모르는 조회 이름은 400).
enum TerminalStreamPurpose: Equatable, Sendable { case screen, reading(announced: Bool) }

enum TerminalPlatform: Sendable {
    case mac, iPhone
    static var current: Self {
        #if os(macOS)
        .mac
        #else
        .iPhone
        #endif
    }
    var controlSizePolicy: TerminalSizePolicy { .fit }
    var openingMode: TerminalStreamMode { .observe }
    var buffersStartingInput: Bool { true }
    var observeHint: String {
        self == .iPhone ? String(localized: "보기만 하는 중 · 끌어서 지난 내용을 봅니다")
            : String(localized: "읽기 전용 · 클릭하거나 입력하면 입력을 시작합니다")
    }
    func usesCoreGrid(mode: TerminalStreamMode) -> Bool { mode == .observe || controlSizePolicy == .core }
    func acceptsKeyboard(mode: TerminalStreamMode) -> Bool { mode == .control }
}
enum TerminalStreamState: Equatable, Sendable {
    case connecting
    case live(mode: TerminalStreamMode, cols: Int, rows: Int)
    case closed(reason: String, message: String?)
    case unsupported
}

enum TerminalStreamEvent: Equatable, Sendable {
    case ready(mode: TerminalStreamMode, cols: Int, rows: Int, expiresAt: Double?)
    case resize(cols: Int, rows: Int)
    case lease(expiresAt: Double)
    case closed(reason: String, message: String?)

    static func parse(_ text: String) -> Self? {
        struct Wire: Decodable {
            let type: String
            var mode: TerminalStreamMode?
            var cols: Int?
            var rows: Int?
            var expiresAt: Double?
            var reason: String?
            var message: String?
        }
        guard let wire = try? JSONDecoder().decode(Wire.self, from: Data(text.utf8)) else { return nil }
        switch wire.type {
        case "ready":
            guard let mode = wire.mode, let cols = wire.cols, let rows = wire.rows,
                  (1...65535).contains(cols), (1...65535).contains(rows) else { return nil }
            return .ready(mode: mode, cols: cols, rows: rows, expiresAt: wire.expiresAt)
        case "resize":
            guard let cols = wire.cols, let rows = wire.rows, (1...65535).contains(cols), (1...65535).contains(rows) else { return nil }
            return .resize(cols: cols, rows: rows)
        case "lease": return wire.expiresAt.map { .lease(expiresAt: $0) }
        case "closed": return wire.reason.map { .closed(reason: $0, message: wire.message) }
        default: return nil
        }
    }
}

/// Bytes typed during claim/attach are replayed once, only within the bounded window.
struct TerminalStartBuffer {
    private(set) var data = Data()
    private(set) var startedAt: Date?
    private(set) var discarded = false
    mutating func begin(now: Date = Date()) { data = Data(); startedAt = now; discarded = false }
    @discardableResult mutating func append(_ bytes: Data, now: Date = Date()) -> Bool {
        guard !bytes.isEmpty else { return !discarded }
        guard let startedAt, !discarded, now.timeIntervalSince(startedAt) <= 3, data.count + bytes.count <= 4096 else {
            data = Data(); discarded = true; return false
        }
        data.append(bytes); return true
    }
    mutating func take(now: Date = Date()) -> Data? {
        defer { data = Data(); startedAt = nil }
        guard let startedAt else { return nil }
        if data.isEmpty && !discarded { return Data() }
        guard !discarded, now.timeIntervalSince(startedAt) <= 3 else { discarded = true; return nil }
        return data
    }
    mutating func clear() { self = Self() }
}

@MainActor @Observable
final class TerminalStreamClient {
    private(set) var state: TerminalStreamState = .connecting {
        didSet { if state != .connecting { connectingSince = nil } else if connectingSince == nil { connectingSince = Date() } }
    }
    /// 화면을 기다리기 시작한 때. 오래 걸리면 '다시 연결'을 보인다.
    private(set) var connectingSince: Date?
    /// 화면을 한 번이라도 그렸는가. 그 전에는 빈 검은 화면 대신 상태를 보인다.
    private(set) var painted = false
    private(set) var expiresAt: Double?
    private(set) var outputGeneration = UUID()
    private(set) var grid = (cols: 100, rows: 30)
    @ObservationIgnored var onOutput: ((Data) -> Void)? {
        didSet { if let onOutput { let bytes = pendingOutput; pendingOutput.removeAll(); bytes.forEach(onOutput) } }
    }
    @ObservationIgnored var onReady: ((TerminalStreamMode) -> Void)?
    @ObservationIgnored var onLease: ((Double) -> Void)?
    @ObservationIgnored var onControlEnded: (() -> Void)?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var receiveTask: Task<Void, Never>?
    @ObservationIgnored private var sendTask: Task<Void, Never>?
    @ObservationIgnored private var inputFlushTask: Task<Void, Never>?
    @ObservationIgnored private var inputBytes = Data()
    @ObservationIgnored private var lastActivity: Date?
    @ObservationIgnored private let messageSender: ((URLSessionWebSocketTask.Message) async throws -> Void)?
    @ObservationIgnored private let receiveMessage: ((URLRequest) async throws -> URLSessionWebSocketTask.Message)?
    @ObservationIgnored private var resizeTask: Task<Void, Never>?
    @ObservationIgnored private var session: URLSession?
    @ObservationIgnored private var pendingOutput: [Data] = []
    @ObservationIgnored private var connection = UUID()
    @ObservationIgnored private var outputOwner: UUID?
    @ObservationIgnored private var sizePolicy: TerminalSizePolicy = .fit
    @ObservationIgnored private var purpose = TerminalStreamPurpose.screen
    @ObservationIgnored private var answeredCore = false
    @ObservationIgnored private let resizeSender: ((String) async throws -> Void)?
    @ObservationIgnored private let retryPause: ((Double) async throws -> Void)?
    @ObservationIgnored private let debouncePause: ((Duration) async throws -> Void)?
    /// 이번 조작 연결에서 실제로 보낸 입력이 있는가.
    @ObservationIgnored private(set) var sentInput = false
    /// false면 입력을 보내기 전에는 마우스·스크롤만으로 조작권을 연장하지 않는다(클릭 한 번으로 잡힌 조작권).
    @ObservationIgnored var renewsBeforeInput = true
    /// iPhone 에서 끌어 CLI 화면을 올려 본 상태인가(TerminalWheelDrag). 그대로 끝내면 Mac 과 다른 폰에도 올라간 화면이 남는다.
    @ObservationIgnored var cliScrolledUp = false

    func attachOutput(owner: UUID, handler: @escaping (Data) -> Void) { outputOwner = owner; onOutput = handler }
    func detachOutput(owner: UUID) { if outputOwner == owner { onOutput = nil; outputOwner = nil } }

    init(session: URLSession? = nil, resizeSender: ((String) async throws -> Void)? = nil,
         messageSender: ((URLSessionWebSocketTask.Message) async throws -> Void)? = nil,
         receiveMessage: ((URLRequest) async throws -> URLSessionWebSocketTask.Message)? = nil,
         retryPause: ((Double) async throws -> Void)? = nil,
         debouncePause: ((Duration) async throws -> Void)? = nil) {
        self.messageSender = messageSender; self.receiveMessage = receiveMessage
        self.resizeSender = resizeSender; self.retryPause = retryPause; self.debouncePause = debouncePause
        self.session = session
    }
    /// A sample terminal only renders bundled output; it must never allocate a network session.
    private func networkSession() -> URLSession {
        if let session { return session }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 0
        let session = URLSession(configuration: config, delegate: OriginRedirectDelegate(), delegateQueue: nil)
        self.session = session
        return session
    }
    deinit { session?.invalidateAndCancel() }
    /// 망이 조용히 끊기면 서버는 자기 ping 으로 알아채지만 앱은 모른 채 멈춘 화면을 '보기'로 보였다. 20초마다 묻고 10초 안에 답이 없으면
    /// 소켓을 닫아 원래의 다시 잇기 길로 보낸다.
    static let pingEvery: Duration = .seconds(20)
    static let pingWait: Duration = .seconds(10)
    static func watchSilence(every: Duration = pingEvery, wait: Duration = pingWait, ping: @escaping @Sendable () async -> Bool, lost: () -> Void) async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: every) } catch { return }
            let answered = await withTaskGroup(of: Bool.self) { group in
                group.addTask { await ping() }
                group.addTask { try? await Task.sleep(for: wait); return false }
                let first = await group.next() ?? false
                group.cancelAll()
                return first
            }
            guard !Task.isCancelled else { return }
            if !answered { lost(); return }
        }
    }
    /// 소켓은 열렸는데 첫 화면이 오지 않으면 닫아 다시 잇기 길로 보낸다. 요청 제한 시간은 소켓이 열린 뒤에는 듣지 않고,
    /// 서버가 ping 에 답하면 위의 확인도 살아 있다고 본다. 바쁜 컴퓨터에서 첫 화면이 3.6초까지 걸렸다.
    static let firstScreenWait: Duration = .seconds(10)
    static func watchFirstScreen(wait: Duration = firstScreenWait, arrived: () -> Bool, lost: () -> Void) async {
        do { try await Task.sleep(for: wait) } catch { return }
        if !Task.isCancelled, !arrived() { lost() }
    }
    /// 답은 한 번만 넘긴다(시스템이 pong 처리기를 두 번 부르거나, 닫힌 소켓에서 늦게 부를 수 있다).
    private static func ping(_ socket: URLSessionWebSocketTask) async -> Bool {
        let (answers, reply) = AsyncStream<Bool>.makeStream()
        socket.sendPing { error in reply.yield(error == nil); reply.finish() }
        for await answer in answers { return answer }
        return false
    }
    /// 서버가 크기가 바뀐 뒤 화면을 통째로 다시 보낼 때의 첫머리(CAN, 지난 줄 비우기). server/terminal-stream.ts 의 CLEAR_HISTORY 와 같다.
    static let repaintPrefix = Data("\u{18}\u{1b}[3J".utf8)
    static func isUnsupported(status: Int) -> Bool { [404, 405, 501].contains(status) }
    static func reconnectDelay(attempt: Int) -> Double { [1, 2, 4, 8, 15][min(4, max(0, attempt))] }

    func connect(api: APIClient, memberID: String, mode: TerminalStreamMode, cols: Int = 100, rows: Int = 30, leaseID: String? = nil,
                 sizePolicy: TerminalSizePolicy = TerminalPlatform.current.controlSizePolicy, purpose: TerminalStreamPurpose = .screen) {
        close()
        self.sizePolicy = sizePolicy; self.purpose = purpose
        // 새 연결에서만 지운다. 같은 조작권으로 다시 붙을 때(ready가 또 온다)는 이미 타자한 조작으로 남는다.
        sentInput = false; cliScrolledUp = false
        let token = UUID(); connection = token
        state = .connecting
        receiveTask = Task { [weak self] in
            var retry = TerminalReconnectPolicy()
            var liveSince: Date?
            var retriedControl = false
            while !Task.isCancelled {
                guard let self, self.connection == token else { return }
                self.state = .connecting
                self.pendingOutput.removeAll(); self.answeredCore = false
                do {
                    let request = try await api.terminalStreamRequest(memberID: memberID, mode: mode, cols: cols, rows: rows, leaseID: leaseID, sizePolicy: sizePolicy, purpose: purpose)
                    guard !Task.isCancelled, self.connection == token else { return }
                    let ws = self.networkSession().webSocketTask(with: request)
                    self.socket = ws
                    var silence: Task<Void, Never>?, first: Task<Void, Never>?
                    if self.receiveMessage == nil {
                        ws.resume()
                        silence = Task { await Self.watchSilence(ping: { await Self.ping(ws) }, lost: { ws.cancel(with: .goingAway, reason: nil) }) }
                        first = Task { await Self.watchFirstScreen(arrived: { [weak self] in
                            guard let self, self.connection == token else { return true }
                            return self.state != .connecting
                        }, lost: { ws.cancel(with: .goingAway, reason: nil) }) }
                    }
                    defer { silence?.cancel(); first?.cancel() }
                    while !Task.isCancelled {
                        let message: URLSessionWebSocketTask.Message
                        if let receive = self.receiveMessage { message = try await receive(request) }
                        else { message = try await ws.receive() }
                        guard self.connection == token else { return }
                        switch message {
                        case .data(let bytes): self.output(bytes)
                        case .string(let text):
                            if let event = TerminalStreamEvent.parse(text) {
                                self.accept(event)
                                if case .ready = event { liveSince = Date() }
                                if case .closed = event { throw StreamEnded() }
                            }
                        @unknown default: break
                        }
                    }
                } catch {
                    guard !Task.isCancelled, self.connection == token else { return }
                    var status = (self.socket?.response as? HTTPURLResponse)?.statusCode ?? (error as? APIError)?.status ?? 0
                    var refusal: APIError?
                    // Foundation does not expose the body of a rejected upgrade.
                    if !(error is StreamEnded) && (status == 0 || status == 409) {
                        refusal = await api.terminalStreamRefusal(memberID: memberID)
                        guard !Task.isCancelled, self.connection == token else { return }
                        if let refusal { status = refusal.status }
                    }
                    self.socket?.cancel(with: .goingAway, reason: nil); self.socket = nil
                    if Self.isUnsupported(status: status) {
                        if mode == .control {
                            self.state = .closed(reason: "disconnected", message: TerminalPresentation.disconnectedStatus)
                            self.onControlEnded?()
                        } else { self.state = .unsupported }
                        return
                    }
                    if case .closed = self.state {} else {
                        self.state = .closed(reason: "disconnected", message: refusal?.message ?? (status == 401 ? String(localized: "접속 코드를 확인해 주세요") : status == 409 ? String(localized: "세션을 처리 중이거나 조작권이 없습니다") : String(localized: "터미널 연결이 끊겼습니다")))
                    }
                    if mode == .control {
                        // A transport failure gets one attach with the original lease.
                        // Explicit lease endings/refusals must never be retried.
                        // 읽던 연결은 서버가 끊긴 순간 CLI 를 맨 아래로 돌렸다. 다시 붙어도 이어 볼 자리가 없다.
                        let resumable = liveSince == nil || purpose != .reading(announced: true)
                        if resumable, !retriedControl, !(error is StreamEnded), ![401, 403, 409].contains(status) {
                            retriedControl = true
                            self.cancelPendingInput()
                            continue
                        }
                        if !(error is StreamEnded), ![401, 403, 409].contains(status) {
                            self.state = .closed(reason: "disconnected", message: TerminalPresentation.disconnectedStatus)
                        }
                        self.onControlEnded?(); return
                    }
                    let stable = liveSince.map { Date().timeIntervalSince($0) >= 15 } ?? false
                    liveSince = nil
                    let delay: Double
                    if let next = retry.failed(status: status, code: refusal?.code, stable: stable) { delay = next }
                    else {
                        delay = retry.refusedDelay
                        // 거절이 이어져도 보기 연결을 죽이지 않는다. 안내를 보인 채 느리게 다시 붙어 본다.
                        self.state = .closed(reason: "refused", message: refusal?.message ?? String(localized: "터미널 연결이 계속 거절되었습니다"))
                    }
                    do {
                        if let pause = self.retryPause { try await pause(delay) }
                        else { try await Task.sleep(for: .seconds(delay)) }
                    } catch { return }
                }
            }
        }
    }
    func accept(_ event: TerminalStreamEvent) {
        switch event {
        case let .ready(mode, cols, rows, expiry):
            pendingOutput.removeAll()
            grid = (cols, rows); outputGeneration = UUID()
            expiresAt = expiry; state = .live(mode: mode, cols: cols, rows: rows); onReady?(mode)
        case let .resize(cols, rows):
            guard case let .live(mode, _, _) = state else { return }
            grid = (cols, rows)
            state = .live(mode: mode, cols: cols, rows: rows)
        case .lease(let expiry): expiresAt = expiry; onLease?(expiry)
        case let .closed(reason, message): state = .closed(reason: reason, message: message)
        }
    }
    private func output(_ bytes: Data) {
        if case .reading(let announced) = purpose {
            // 엔진은 붙을 때 화면의 종류를 묻고 답을 기다리며 첫 입력을 0.6초 붙든다. 새 서버는 스스로 답한다.
            if !announced, !answeredCore, bytes.range(of: Data("\u{1b}[c".utf8)) != nil {
                answeredCore = true; enqueue(.data(Data("\u{1b}[?62;22c".utf8)))
            }
            return
        }
        if !painted { painted = true }
        if let onOutput { onOutput(bytes) } else { pendingOutput.append(bytes) }
    }
    func showDemo() {
        close(); grid = (100, 30); outputGeneration = UUID()
        state = .live(mode: .observe, cols: 100, rows: 30)
        // 샘플 화면의 글은 샘플 자료처럼 앱 화면 언어를 따른다(W).
        if AppLanguage.current == .en {
            output(Data("\u{1b}c\u{1b}[38;5;141m╭─ Claude Code ──────────────────────────────╮\r\n│ IAMCEO · Sample project                    │\r\n╰────────────────────────────────────────────╯\u{1b}[0m\r\n\r\n\u{1b}[32m●\u{1b}[0m Checked the change you asked for.\r\n  You can see the CLI screen and its colors right in the app.\r\n\r\n\u{1b}[38;5;141m❯\u{1b}[0m Type your next task\r\n".utf8))
            return
        }
        output(Data("\u{1b}c\u{1b}[38;5;141m╭─ Claude Code ──────────────────────────────╮\r\n│ IAMCEO · 샘플 프로젝트                     │\r\n╰────────────────────────────────────────────╯\u{1b}[0m\r\n\r\n\u{1b}[32m●\u{1b}[0m 요청한 변경을 확인했습니다.\r\n  앱 안에서 CLI 화면과 색을 확인할 수 있습니다.\r\n\r\n\u{1b}[38;5;141m❯\u{1b}[0m 다음 작업을 입력하세요\r\n".utf8))
    }
    func send(_ bytes: Data) {
        guard !bytes.isEmpty, case .live(mode: .control, cols: _, rows: _) = state,
              socket != nil || messageSender != nil else { return }
        sentInput = true
        inputBytes.append(bytes)
        guard inputFlushTask == nil else { return }
        let token = connection
        inputFlushTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(8)) } catch { return }
            guard !Task.isCancelled else { return } // 잠이 끝난 뒤 같은 연결의 재시도(cancelPendingInput)가 취소했으면 새 입력·새 타이머를 건드리지 않는다.
            guard let self, self.connection == token else { return }
            let bytes = self.inputBytes
            self.inputBytes.removeAll(); self.inputFlushTask = nil
            self.enqueue(.data(bytes))
        }
    }
    /// 입력을 끝내기 전에 올려 본 CLI 화면을 맨 아래로 돌려놓는다. 연결이 느려도 끝내기를 오래 붙잡지 않는다.
    func returnCLIToBottom(limit: Duration = .milliseconds(300)) async {
        guard cliScrolledUp else { return }
        cliScrolledUp = false
        guard case .live(mode: .control, cols: _, rows: _) = state, socket != nil || messageSender != nil else { return }
        send(TerminalWheelDrag.jumpToBottom)
        let flushing = inputFlushTask
        // 먼저 끝나는 쪽이 깨운다. 작업 묶음(TaskGroup)은 멈춘 보내기까지 다 끝나야 돌아와 제한 시간이 듣지 않았다.
        let (woken, wake) = AsyncStream.makeStream(of: Void.self)
        let sending = Task { [weak self] in
            await flushing?.value
            await self?.sendTask?.value
            // 서버가 받은 키를 터미널에 쓰기 전에 연결이 닫히면 그 키는 버려진다.
            try? await Task.sleep(for: .milliseconds(80))
            wake.finish()
        }
        let timer = Task { try? await Task.sleep(for: limit); wake.finish() }
        for await _ in woken {}
        sending.cancel(); timer.cancel()
    }
    func activity(windowIsKey: Bool, now: Date = Date()) {
        guard windowIsKey, renewsBeforeInput || sentInput, case .live(mode: .control, cols: _, rows: _) = state,
              socket != nil || messageSender != nil,
              lastActivity.map({ now.timeIntervalSince($0) >= 30 }) ?? true else { return }
        lastActivity = now
        enqueue(.string(#"{"type":"activity"}"#))
    }
    private func enqueue(_ message: URLSessionWebSocketTask.Message) {
        let previous = sendTask, socket = socket, token = connection
        sendTask = Task { [weak self] in
            await previous?.value
            guard let self, !Task.isCancelled, self.connection == token else { return }
            do {
                if let sender = self.messageSender { try await sender(message) }
                else if let socket { try await socket.send(message) }
            } catch { socket?.cancel(with: .goingAway, reason: nil) }
        }
    }
    private func cancelPendingInput() {
        inputFlushTask?.cancel(); inputFlushTask = nil; inputBytes.removeAll()
        sendTask?.cancel(); sendTask = nil
    }
    func resize(cols: Int, rows: Int) {
        resizeTask?.cancel()
        guard sizePolicy == .fit, case .live(mode: .control, cols: _, rows: _) = state, socket != nil || resizeSender != nil else { return }
        let socket = socket
        let token = connection
        let pause = debouncePause
        resizeTask = Task { [weak self] in
            do {
                if let pause { try await pause(.milliseconds(150)) } else { try await Task.sleep(for: .milliseconds(150)) }
                try Task.checkCancellation()
                guard let self, self.connection == token else { return }
                let data = try JSONSerialization.data(withJSONObject: ["type": "resize", "cols": cols, "rows": rows])
                let text = String(decoding: data, as: UTF8.self)
                if let sender = self.resizeSender { try await sender(text) }
                else if let socket { try await socket.send(.string(text)) }
            } catch { /* cancellation or receive loop will handle disconnect */ }
        }
    }
    func close() {
        connection = UUID()
        receiveTask?.cancel(); receiveTask = nil
        cancelPendingInput(); lastActivity = nil
        resizeTask?.cancel(); resizeTask = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        pendingOutput.removeAll()
        state = .closed(reason: "client_closed", message: nil)
    }
    /// Sheet teardown breaks callbacks that capture SwiftUI State and invalidates the session.
    func dispose() {
        onReady = nil; onLease = nil; onControlEnded = nil; onOutput = nil; outputOwner = nil
        // 무효화한 세션에 새 태스크를 만들면 NSException 으로 앱이 꺼진다. 비워 두어 다음 연결이 새 세션을 만들게 한다.
        close(); session?.invalidateAndCancel(); session = nil
    }
    private struct StreamEnded: Error {}
}

/// Retry state survives short-lived ready/output bursts from a failing attach.
struct TerminalReconnectPolicy {
    private(set) var attempt = 0
    private(set) var refusals = 0
    /// 거절이 이어질 때의 느린 재시도 간격. 서버는 세션을 다시 여는 몇 초 동안에도 같은 거절 코드로 답하므로 짧게 시작해 늘린다.
    var refusedDelay: Double { [5.0, 10, 20, 30][min(3, max(0, refusals - 3))] }
    mutating func failed(status: Int, code: String?, stable: Bool = false) -> Double? {
        if stable { attempt = 0; refusals = 0 }
        refusals = status == 409 && code == "TERMINAL_REFUSED" ? refusals + 1 : 0
        guard refusals < 3 else { return nil }
        let delay = [1.0, 2, 4, 8, 15][min(4, attempt)]
        attempt += 1
        return delay
    }
}

struct TerminalPresentation {
    static let inactiveStatus = String(localized: "자리를 비운 사이 입력을 끝냈습니다 · 클릭하면 다시 시작합니다")
    static let disconnectedStatus = String(localized: "연결이 끊겨 입력을 끝냈습니다 · 클릭하면 다시 시작합니다")
    /// Display only: APIError.message, stream state and receipts retain the server's original text.
    /// `reason`: 실행 엔진의 거절 사유 코드(core_*). 있으면 코드로 문장을 고르고(4차 R), 없는 옛 서버는 아래 영어 문장 표로 바꾼다.
    static func message(_ raw: String) -> String { message(raw, reason: nil) }
    static func message(_ raw: String, reason: String?) -> String {
        if let reason, ServerErrorText.alwaysFromCode.contains(reason), let text = ServerErrorText.text(reason) { return text }
        let translations = [
            ("No core terminal for member", String(localized: "이 팀원은 잠들어 있어 터미널이 없습니다")),
            ("Terminal has finished", String(localized: "터미널이 종료되었습니다")),
            ("A matching active terminal control lease is required", String(localized: "직접 조작 시간이 끝났습니다. 다시 시작하세요")),
            ("Another terminal control lease is active", String(localized: "다른 기기에서 터미널을 조작하고 있습니다"))
        ]
        return translations.reduce(ServerErrorText.displayNote(raw)) { text, pair in text.replacingOccurrences(of: pair.0, with: pair.1) }
    }

    static func controlStatus(expiresAt: Double?, now: Date) -> String {
        let status = String(localized: "직접 입력 중 · 보낸 지시는 잠시 기다립니다")
        guard let expiresAt else { return status }
        let seconds = max(0, Int(ceil(expiresAt / 1000 - now.timeIntervalSince1970)))
        return seconds < 60 ? String(localized: "\(status) · \(seconds)초 남음") : status
    }
    static func readingStatus(opening: Bool) -> String {
        opening ? String(localized: "지난 내용을 불러오는 중…") : String(localized: "지난 내용 보는 중 · 지시는 잠시 대기합니다")
    }
    /// 보기 연결을 이만큼 기다렸으면 '다시 연결'을 보인다.
    static func offersReconnect(connectingSince: Date?, now: Date) -> Bool {
        connectingSince.map { now.timeIntervalSince($0) >= 5 } ?? false
    }
    static func holdsLease(_ lease: TerminalLease?, now: Date = Date()) -> Bool {
        lease?.leaseId != nil && (lease?.expiresAt.map { $0 > now.timeIntervalSince1970 * 1000 } ?? true)
    }
    static func canReconnect(starting: Bool, ending: Bool, controlling: Bool) -> Bool {
        !starting && !ending && !controlling
    }
    static func pausesFollowing(userScroll: Bool, programmatic: Bool, layingOut: Bool) -> Bool {
        userScroll && !programmatic && !layingOut
    }
    static func renderScale(zoom: CGFloat, screen: CGFloat) -> CGFloat { max(1, zoom) * screen }
}

/// One reading preference shared by the live and legacy iPhone renderers (12–36pt).
enum TerminalReadingScale {
    static let preferenceKey = "terminalReadingZoom"
    static func zoom(_ value: Double) -> Double {
        value.isFinite ? min(max(value, 1), 3) : 1
    }
}
