import Foundation
import Observation

/// 확인할 때 읽은 값(@Observable)이 바뀌면 다시 확인한다. 짧은 간격으로 계속 도는 점검을 대신한다.
///
/// - 관찰은 값이 바뀌기 직전에 한 번만 울리고 끝난다. 울리면 `settle` 만큼 기다렸다가(그 사이의 여러 변화는 한 번으로 묶인다) 다시 확인하면서 새로 건다.
///   기다리는 동안 바뀐 값은 다음 확인이 읽으므로 빠지지 않는다.
/// - `settle` 은 0.25초다. 0.5초마다 돌 때는 바뀐 뒤 0~0.5초(평균 0.25초) 만에 알아챘다. 평균은 같고 가장 늦은 때는 더 빠르다.
///   곧바로 확인하지 않는 까닭: 알림을 막 켰을 때처럼 뒤따라 바뀔 값이 아직 옛 값인 순간을 읽지 않으려는 것이다.
/// - 관찰하지 않는 값이 바뀌었을 때는 `again()` 을 부른다.
/// - 그래도 놓친 것이 있을까 봐 `fallback` 마다 한 번 더 확인한다. 시계는 Mac 이 잠든 동안에도 가므로, 오래 잤다 깨면 바로 확인한다.
@MainActor final class ObservedCheck {
    typealias Pause = @MainActor @Sendable (Duration) async throws -> Void
    private let settle: Duration
    private let fallback: Duration
    private let pause: Pause
    private var check: (@MainActor () -> Void)?
    private var ticker: Task<Void, Never>?
    private var pending: Task<Void, Never>?
    /// 지금 걸려 있는 관찰. nil 이면 울렸거나 아직 걸지 않았다.
    private var watch: Int?
    private var watches = 0

    init(settle: Duration = .milliseconds(250), fallback: Duration = .seconds(30),
         pause: @escaping Pause = { try await Task.sleep(for: $0) }) {
        self.settle = settle; self.fallback = fallback; self.pause = pause
    }

    var isRunning: Bool { ticker != nil }

    /// 곧바로 한 번 확인하고 지켜보기 시작한다. 이미 지켜보는 중이면 아무 일도 없다.
    func start(_ check: @escaping @MainActor () -> Void) {
        guard ticker == nil else { return }
        self.check = check
        let pause = pause, fallback = fallback
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                if let self { self.run() } else { return }
                do { try await pause(fallback) } catch { return }
            }
        }
    }

    func stop() {
        ticker?.cancel(); pending?.cancel()
        ticker = nil; pending = nil; check = nil; watch = nil
    }

    /// 관찰로는 알 수 없는 것이 바뀌었다. `settle` 뒤에 다시 확인하고, 그때 읽은 값으로 관찰을 새로 건다.
    func again() {
        watch = nil
        schedule()
    }

    private func changed(_ id: Int) {
        // 새로 건 관찰이 있거나 멈춘 뒤면, 늦게 울린 앞의 관찰은 무시한다.
        guard watch == id else { return }
        watch = nil
        schedule()
    }

    private func schedule() {
        guard check != nil, pending == nil else { return }
        let pause = pause, settle = settle
        pending = Task { [weak self] in
            do { try await pause(settle) } catch { return }
            guard !Task.isCancelled, let self else { return }
            self.pending = nil
            self.run()
        }
    }

    private func run() {
        guard let check else { return }
        // 관찰이 아직 걸려 있으면 확인만 한다(조용한 동안 30초마다 관찰이 하나씩 쌓이지 않게).
        guard watch == nil else { check(); return }
        watches += 1
        let id = watches
        watch = id
        withObservationTracking { check() } onChange: { [weak self] in
            // 바뀌기 직전에 불리므로 여기서 읽지 않고 메인의 다음 차례로 넘긴다.
            Task { @MainActor [weak self] in self?.changed(id) }
        }
    }
}
