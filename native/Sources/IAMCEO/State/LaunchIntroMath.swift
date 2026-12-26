import CoreGraphics

/// 0.5.0: iPhone 앱에 들어갈 때의 짧은 움직임. 화면 한가운데에 아잉이가 통 하고 나타났다가 머리의 제자리로 날아가고, 그동안 화면이 드러난다.
/// 때와 모양의 셈만 여기 있다(시험). 그리는 일은 Views/LaunchIntro.swift 가 한다.
enum LaunchIntroMath {
    /// 온 길이(초). 준비가 이 안에 끝나면 늘 이만큼이다.
    static let length = 0.5
    /// 준비가 늦어도 이때에는 들어가 있다(초). 네트워크는 기다리지 않는다.
    static let limit = 0.9
    /// 한가운데에 섰을 때 아잉이의 크기(pt). 머리에서는 44 쯤이다.
    static let big: CGFloat = 112

    /// 나타나기(hop)와 날아가기(flight).
    struct Plan: Equatable {
        let hop: Double, flight: Double, limit: Double
        init(length: Double = LaunchIntroMath.length, limit: Double = LaunchIntroMath.limit) {
            hop = length * 0.42; flight = length * 0.58; self.limit = max(limit, length)
        }
        /// 준비가 덜 됐어도 떠나는 때.
        var latest: Double { limit - flight }
        /// 날기 시작한 뒤 이때부터 누르면 아래 화면이 받는다. 그 앞에는 화면이 아직 보이지 않아, 못 본 단추가 눌리지 않게 여기서 받는다.
        var opens: Double { flight * 0.45 }
    }

    enum Move: Equatable { case wait, fly, fade }
    /// 지금 할 일. `head` 는 머리에 아잉이 자리가 있는가(비서 틀이 아니거나 연결 전이면 없다).
    static func move(at elapsed: Double, plan: Plan, ready: Bool, head: Bool) -> Move {
        guard elapsed >= plan.hop, ready || elapsed >= plan.latest else { return .wait }
        return head ? .fly : .fade
    }

    // MARK: 모양

    /// 한순간의 모습. `lift` 는 제 키에 대한 비율(위가 +), `stretch` 는 늘어남(+)과 눌림(-). 발끝이 붙은 채로 바뀐다.
    struct Pose: Equatable {
        var scale: Double = 1, lift: Double = 0, stretch: Double = 0, shown: Double = 1
        var wide: Double { 1 - 0.75 * stretch }
        var tall: Double { 1 + stretch }
    }
    /// 점 사이를 부드럽게 잇는다.
    private static func along(_ points: [(Double, Double)], _ t: Double) -> Double {
        guard let first = points.first, let last = points.last else { return 0 }
        if t <= first.0 { return first.1 }
        guard let next = points.firstIndex(where: { $0.0 >= t }) else { return last.1 }
        let a = points[next - 1], b = points[next], u = (t - a.0) / (b.0 - a.0)
        return a.1 + (b.1 - a.1) * u * u * (3 - 2 * u)
    }

    /// 나타나서 `t` 초 뒤. 통 하고 튀어 오르고, 떠날 때(hop)에는 막 뛰려고 웅크린다. 떠나지 못하면 웅크렸던 몸을 펴고 서서 기다린다.
    static func standing(_ t: Double, plan: Plan) -> Pose {
        let u = plan.hop > 0 ? t / plan.hop : 1
        return Pose(scale: along([(0, 0.74), (0.42, 1.05), (0.7, 1)], u),
                    lift: along([(0, 0), (0.42, 0.10), (0.72, 0)], u),
                    stretch: along([(0, -0.04), (0.38, 0.08), (0.74, -0.02), (1, -0.10), (1.35, 0.025), (1.8, 0)], u),
                    shown: along([(0, 0), (0.3, 1)], u))
    }

    /// 날아가는 길의 `u`(0~1) 에서 머리까지 간 몫. 웅크렸다 튀어 나가 머리에서 사뿐히 멎는다.
    static func path(_ u: Double) -> Double { 1 - pow(1 - pow(min(1, max(0, u)), 1.35), 2.6) }
    /// 큰 크기에서 머리 크기로. 몫이 아니라 비율로 줄여야 고르게 작아져 보인다.
    static func scale(_ u: Double, from big: Double) -> Double { pow(max(big, 0.01), 1 - path(u)) }
    /// 뛰어오르며 늘어나고 닿으며 살짝 눌린다. `start` 는 떠날 때의 모습.
    static func stretch(_ u: Double, from start: Double) -> Double { along([(0, start), (0.2, 0.12), (0.55, 0.05), (0.84, -0.06), (1, 0)], u) }
    /// 덮개의 진하기. 아잉이가 반쯤 갔을 때 화면이 거의 다 보인다.
    static func cover(_ u: Double) -> Double { along([(0.04, 1), (0.72, 0)], u) }
}

/// 화면이 다 놓였는가: 보일 것이 온 뒤로 주 스레드가 밀리지 않은 프레임이 잇달아 둘이면 그렇다고 본다.
struct LaunchCalm: Equatable {
    static let needed = 2
    private(set) var frames = 0
    /// `gap` 은 앞 프레임과의 사이, `frame` 은 한 프레임의 길이(초).
    mutating func tick(placed: Bool, gap: Double, frame: Double) {
        frames = placed && gap <= max(frame, 1.0 / 60) * 1.6 ? frames + 1 : 0
    }
    var settled: Bool { frames >= Self.needed }
}
