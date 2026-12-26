import CoreGraphics

/// 0.5.0: iPhone 앱에 들어갈 때의 짧은 움직임. 앱을 누르면 시스템 시작 화면(LaunchScreen.storyboard)이 한가운데에 회색 아잉이를 보이고,
/// 앱의 첫 프레임이 똑같은 모습에서 이어받아 발끝부터 머리까지 고른 아잉이의 색이 차오른 다음, 웅크렸다 머리의 제자리로 날아간다.
/// 때와 모양의 셈만 여기 있다(시험). 그리는 일은 Views/LaunchIntro.swift 가 한다.
enum LaunchIntroMath {
    /// 준비가 늦어도, 앱의 첫 프레임에서 이만큼 뒤에는 들어가 있다(초). 네트워크는 기다리지 않는다.
    static let limit = 0.9
    /// 한가운데에 섰을 때 아잉이의 크기(pt). LaunchScreen.storyboard 와 같다. 머리에서는 34 쯤이다.
    static let big: CGFloat = 200
    /// 날지 않고 들어갈 때 옅어지는 시간(초): 알림·위젯·링크로 켤 때, 동작 줄이기, 읽어 주기.
    static let quiet = 0.15

    /// 앱의 첫 프레임부터 색이 차오르고(fill), 다 차면 떠난다: 웅크리기(crouch)와 날아가기(flight). 첫 화면은 차오르는 동안 아래에서 준비되고 웅크릴 때부터 드러난다.
    struct Plan: Equatable {
        let fill = 0.40, crouch = 0.10, flight = 0.29
        /// 첫 프레임부터 들어갈 때까지 가장 짧은 시간과 가장 긴 시간. 켜지는 데 걸린 시간까지 더하면 아잉이는 늘 0.7초 넘게 보이므로 누른 때는 따로 재지 않는다.
        let least: Double, limit: Double
        init(least: Double = 0, limit: Double = LaunchIntroMath.limit) {
            self.least = max(least, fill + crouch + flight)
            self.limit = max(limit, self.least)
        }
        var leave: Double { crouch + flight }
        /// 준비가 끝났으면 떠나는 때와, 덜 됐어도 떠나는 때(첫 프레임부터).
        var soonest: Double { least - leave }
        var latest: Double { limit - leave }
        /// 떠난 뒤 이때부터 누르면 아래 화면이 받는다. 그 앞에는 화면이 아직 보이지 않아, 못 본 단추가 눌리지 않게 여기서 받는다.
        var opens: Double { leave * 0.45 }
    }

    enum Move: Equatable { case wait, fly, fade }
    /// 지금 할 일. `shown` 은 앱의 첫 프레임부터 지난 시간. `head` 는 머리에 아잉이 자리가 있는가(비서 틀이 아니거나 연결 전이면 없다).
    static func move(shown: Double, plan: Plan, ready: Bool, head: Bool) -> Move {
        guard shown >= (ready ? plan.soonest : plan.latest) else { return .wait }
        return head ? .fly : .fade
    }

    // MARK: 차오르기

    /// 회색 아잉이의 눈에 그 캐릭터의 눈이 겹치게 맞춘 크기와 자리. 눈이 어긋나면 색이 지나가는 동안 눈이 넷으로 보인다.
    /// 단위는 그림 한 변(1)이고 자리는 가운데에서 옮긴 만큼이다. `top`·`bottom` 은 맞춘 뒤 그림이 보이는 위아래 끝(빛·초·발까지)이다. 그림을 바꾸면 LaunchIntroTests 가 알린다.
    struct Fit: Equatable { let scale, x, y, top, bottom: Double }
    static func fit(_ character: SecretaryCharacter) -> Fit {
        switch character {
        case .aing, .hwoo: Fit(scale: 1, x: 0, y: 0, top: 0.096, bottom: 0.898)
        case .gold, .rainbow: Fit(scale: 1.142, x: 0.0008, y: 0.0007, top: -0.038, bottom: 1.039)
        case .ruby: Fit(scale: 0.987, x: 0.0006, y: 0.0131, top: 0.130, bottom: 0.912)
        case .busan: Fit(scale: 1.059, x: -0.0007, y: 0.0649, top: 0.102, bottom: 0.992)
        case .seoul: Fit(scale: 1.054, x: 0.0014, y: 0.0098, top: 0.101, bottom: 0.935)
        case .dev: Fit(scale: 1.099, x: 0.0008, y: 0.0100, top: 0.081, bottom: 0.954)
        case .strawberryCake: Fit(scale: 1.142, x: 0.0008, y: -0.0975, top: -0.061, bottom: 0.905)
        case .chocoCake: Fit(scale: 1.142, x: 0.0008, y: -0.0975, top: -0.097, bottom: 0.905)
        case .pepero: Fit(scale: 1.142, x: 0.0008, y: -0.0410, top: -0.020, bottom: 0.938)
        case .santa: Fit(scale: 1.094, x: 0.0015, y: 0.0571, top: 0.010, bottom: 0.996)
        case .reindeer: Fit(scale: 1.165, x: 0.0009, y: 0.0124, top: -0.061, bottom: 0.980)
        }
    }

    /// 차오르는 경계(pt). 위에서부터 물결(±wave), 색이 옅은 데서 진해지는 띠(band), 그 아래에서 회색이 지워지는 띠(clear)다.
    /// 회색은 색이 다 덮인 뒤에야 지워지므로 경계에서 뒤가 비쳐 보이지 않고, 색 있는 몸 밖으로 삐져나온 회색도 남지 않는다.
    static let wave: CGFloat = 3.5, band: CGFloat = 34, clear: CGFloat = 22
    /// 물결 하나의 너비와, 차오르는 동안 옆으로 흐르는 거리.
    static let ripple: CGFloat = 140, drift: CGFloat = 80
    /// 차오른 몫 `p`(0~1) 일 때 경계의 맨 위. 0 이면 발끝 아래, 1 이면 색이 머리끝(초·뿔)까지 덮고 회색이 다 지워진 자리다.
    static func waterline(_ p: Double, fit: Fit) -> CGFloat {
        let grey = LaunchIntroMath.fit(.aing), foot = max(fit.bottom, grey.bottom) * big
        let end = min(fit.top * big - 2 * wave - band, grey.top * big - 2 * wave - band - clear)
        let u = min(1, max(0, p))
        return foot + (end - foot) * CGFloat(u * u * (3 - 2 * u))
    }
    /// 경계의 맨 위에서 `y` 아래, 왼쪽에서 `x` 인 곳에 색이 덮인 몫과 회색이 남은 몫.
    static func veil(x: CGFloat, y: CGFloat) -> (color: Double, grey: Double) {
        func smooth(_ v: CGFloat) -> Double { let u = Double(min(1, max(0, v))); return u * u * (3 - 2 * u) }
        let depth = y - wave - wave * sin(2 * .pi * x / ripple)
        return (smooth(depth / band), 1 - smooth((depth - band) / clear))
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

    /// 이어받은 지 `t` 초 뒤. 시작 화면의 그림과 똑같은 모습에서 멈춘 듯 시작해, 색이 차오르는 동안 발을 붙인 채 숨을 들이쉰다.
    static func standing(_ t: Double) -> Pose { Pose(stretch: 0.0125 * (1 - cos(2 * .pi * max(0, t) / 1.3))) }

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
