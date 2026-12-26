import CoreGraphics

/// 0.5.0: iPhone 앱에 들어갈 때의 짧은 움직임. 앱을 누르면 시스템 시작 화면(LaunchScreen.storyboard)이 한가운데에 기본 아잉이를 보이고,
/// 앱의 첫 프레임이 똑같은 모습에서 이어받아 숨쉬듯 움직이다가, 첫 화면이 준비되면 웅크렸다 머리의 제자리로 날아간다.
/// 때와 모양의 셈만 여기 있다(시험). 그리는 일은 Views/LaunchIntro.swift 가 한다.
enum LaunchIntroMath {
    /// 앱을 누른 때부터 아잉이가 보이는 가장 짧은 시간(초). 켜지는 데 이보다 오래 걸렸으면 더 붙잡지 않는다.
    static let least = 0.7
    /// 준비가 늦어도, 앱의 첫 프레임에서 이만큼 뒤에는 들어가 있다(초). 네트워크는 기다리지 않는다.
    static let limit = 0.9
    /// 한가운데에 섰을 때 아잉이의 크기(pt). LaunchScreen.storyboard 와 같다. 머리에서는 44 쯤이다.
    static let big: CGFloat = 112
    /// 날지 않고 들어갈 때 옅어지는 시간(초): 알림·위젯·링크로 켤 때, 동작 줄이기, 읽어 주기.
    static let quiet = 0.15

    /// 떠나는 움직임은 웅크리기(crouch)와 날아가기(flight)다. 화면은 웅크릴 때부터 드러난다.
    struct Plan: Equatable {
        let least: Double, limit: Double
        let crouch = 0.10, flight = 0.29
        init(least: Double = LaunchIntroMath.least, limit: Double = LaunchIntroMath.limit) { self.least = least; self.limit = max(limit, least) }
        var leave: Double { crouch + flight }
        /// 준비가 덜 됐어도 떠나는 때(첫 프레임부터).
        var latest: Double { limit - leave }
        /// 떠난 뒤 이때부터 누르면 아래 화면이 받는다. 그 앞에는 화면이 아직 보이지 않아, 못 본 단추가 눌리지 않게 여기서 받는다.
        var opens: Double { leave * 0.45 }
    }

    enum Move: Equatable { case wait, fly, fade }
    /// 지금 할 일. `pressed` 는 앱을 누른 때부터, `shown` 은 앱의 첫 프레임부터 지난 시간. `head` 는 머리에 아잉이 자리가 있는가(비서 틀이 아니거나 연결 전이면 없다).
    static func move(pressed: Double, shown: Double, plan: Plan, ready: Bool, head: Bool) -> Move {
        guard ready && pressed + plan.leave >= plan.least || shown >= plan.latest else { return .wait }
        return head ? .fly : .fade
    }

    /// 앱을 누른 때. 보통은 프로세스가 생긴 때다. 시스템이 미리 데워 둔 앱이나 알림 때문에 뒤에서 먼저 켜진 앱은 누르기 한참 전에 생겼으므로 창이 연결된 때로 본다.
    static func pressedAt(born: Double, window: Double, prewarmed: Bool) -> Double {
        prewarmed || born > window || window - born > 5 ? window : born
    }

    // MARK: 모양

    /// 한순간의 모습. `stretch` 는 늘어남(+)과 눌림(-). 발끝이 붙은 채로 바뀐다.
    struct Pose: Equatable {
        var stretch: Double = 0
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

    /// 이어받은 지 `t` 초 뒤. 시작 화면의 그림과 똑같은 모습에서 멈춘 듯 시작해 발을 붙인 채 숨 쉰다.
    static func standing(_ t: Double) -> Pose { Pose(stretch: 0.0175 * (1 - cos(2 * .pi * max(0, t) / 1.3))) }

    /// 떠난 지 `t` 초 뒤의 날아가는 몫(0~1). 웅크리는 동안은 0 이다.
    static func flown(_ t: Double, plan: Plan) -> Double { min(1, max(0, (t - plan.crouch) / plan.flight)) }
    /// 떠난 지 `t` 초 뒤의 늘어남. 숨 쉬던 모습(`start`)에서 웅크렸다가 뛴다.
    static func leaving(_ t: Double, from start: Double, plan: Plan) -> Double {
        t < plan.crouch ? along([(0, start), (1, crouched)], t / plan.crouch) : stretch(flown(t, plan: plan), from: crouched)
    }
    static let crouched = -0.10

    /// 날아가는 길의 `u`(0~1) 에서 머리까지 간 몫. 웅크렸다 튀어 나가 머리에서 사뿐히 멎는다.
    static func path(_ u: Double) -> Double { 1 - pow(1 - pow(min(1, max(0, u)), 1.35), 2.6) }
    /// 큰 크기에서 머리 크기로. 몫이 아니라 비율로 줄여야 고르게 작아져 보인다.
    static func scale(_ u: Double, from big: Double) -> Double { pow(max(big, 0.01), 1 - path(u)) }
    /// 뛰어오르며 늘어나고 닿으며 살짝 눌린다. `start` 는 떠날 때의 모습.
    static func stretch(_ u: Double, from start: Double) -> Double { along([(0, start), (0.2, 0.12), (0.55, 0.05), (0.84, -0.06), (1, 0)], u) }
    /// 덮개의 진하기. `v` 는 떠나는 움직임 전체의 몫(0~1). 떠나자마자 드러나기 시작해 아잉이가 반쯤 갔을 때 다 보인다.
    static func cover(_ v: Double) -> Double { along([(0.02, 1), (0.72, 0)], v) }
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
