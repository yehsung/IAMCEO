import Foundation
import Observation

enum TerminalAvailability {
    // Missing backend is the older server contract, which also supports core terminals.
    static func supportsTerminal(_ member: Member) -> Bool {
        member.origin != "manual" && member.origin != "adopted"
            && (member.backend == nil || member.backend == "core")
    }

    static func needsWake(_ member: Member) -> Bool {
        supportsTerminal(member) && member.backend == "core" && (member.paneId ?? "").isEmpty
            && ["asleep", "offline"].contains(member.status)
    }

    static func isReady(_ member: Member) -> Bool {
        !(member.paneId ?? "").isEmpty && !["asleep", "offline"].contains(member.status)
    }

    static func title(_ member: Member, waking: Bool, platform: TerminalPlatform = .current,
                      normal: String = String(localized: "터미널 열기")) -> String {
        if waking { return String(localized: "깨우는 중…") }
        return needsWake(member) ? (platform == .mac ? String(localized: "깨워서 터미널 열기") : String(localized: "깨워서 터미널")) : normal
    }
}

/// One wake per member across every entry point. Readiness comes from the live AppStore snapshot.
@MainActor @Observable
final class TerminalWake {
    enum Outcome: Equatable, Sendable {
        case ready, failed(String), timedOut, duplicate, cancelled
        var message: String? {
            switch self {
            case .failed(let reason): String(localized: "깨우지 못했습니다: \(TerminalPresentation.message(reason))")
            case .timedOut: String(localized: "깨우는 데 시간이 걸립니다. 잠시 뒤 다시 여세요")
            default: nil
            }
        }
    }
    private(set) var members: Set<String> = []
    /// 준비 여부를 다시 보는 간격의 대기. 시험에서는 실제 시간을 쓰지 않도록 바꿔 끼운다.
    @ObservationIgnored private let pause: @MainActor @Sendable (Duration) async throws -> Void
    /// 서버가 깨웠다고 답한 뒤 터미널을 기다리는 시간. 답이 늦는 것은 자르지 않는다.
    @ObservationIgnored private let patience: Duration

    init(patience: Duration = .seconds(60), pause: @escaping @MainActor @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.pause = pause; self.patience = patience
    }

    @MainActor private final class Attempt {
        var continuation: CheckedContinuation<Outcome, Never>?
        var work: Task<Void, Never>?
        var updates: Task<Void, Never>?
        var deadline: Task<Void, Never>?
        /// 서버가 깨웠다고 답했다.
        var answered = false

        func finish(_ outcome: Outcome) {
            guard let continuation else { return }
            self.continuation = nil
            work?.cancel(); updates?.cancel(); deadline?.cancel()
            work = nil; updates = nil; deadline = nil
            continuation.resume(returning: outcome)
        }
    }

    func wake(memberID: String, timeout: Duration? = nil,
              resume: @escaping @MainActor @Sendable () async -> String?,
              current: @escaping @MainActor @Sendable () -> Member?,
              allowed: @escaping @MainActor @Sendable () -> Bool) async -> Outcome {
        guard members.insert(memberID).inserted else { return .duplicate }
        defer { members.remove(memberID) }
        let attempt = Attempt()
        let pause = pause, patience = patience
        // Interactive terminal opening waits for the reply however slow, then a limited time for readiness; legacy callers may still supply a deadline.
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                attempt.continuation = continuation
                if Task.isCancelled { attempt.finish(.cancelled); return }
                attempt.work = Task {
                    guard !Task.isCancelled else { return }
                    let reason = await resume()
                    guard !Task.isCancelled else { return }
                    if let reason { attempt.finish(.failed(reason)); return }
                    attempt.answered = true
                    guard timeout == nil, attempt.continuation != nil else { return }
                    attempt.deadline = Task {
                        do { try await Task.sleep(for: patience) } catch { return }
                        attempt.finish(.timedOut)
                    }
                }
                attempt.updates = Task {
                    var awake = false
                    while !Task.isCancelled {
                        guard allowed() else { attempt.finish(.failed(String(localized: "서버 연결 또는 프로젝트 상태를 확인해 주세요"))); return }
                        guard let member = current() else { attempt.finish(.failed(String(localized: "팀원을 찾을 수 없습니다"))); return }
                        if TerminalAvailability.isReady(member) { attempt.finish(.ready); return }
                        // 깨어났다가 터미널 없이 다시 꺼졌으면 더 기다려도 오지 않는다.
                        let asleep = ["asleep", "offline"].contains(member.status)
                        if attempt.answered, !asleep { awake = true }
                        if awake, asleep { attempt.finish(.failed(String(localized: "깨어났다가 곧 다시 꺼졌습니다"))); return }
                        do { try await pause(.milliseconds(50)) } catch { return }
                    }
                }
                if let timeout {
                    attempt.deadline = Task {
                        do { try await Task.sleep(for: timeout) } catch { return }
                        attempt.finish(.timedOut)
                    }
                }
            }
        } onCancel: {
            Task { @MainActor in attempt.finish(.cancelled) }
        }
    }
}
