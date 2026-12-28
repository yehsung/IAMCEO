import CoreGraphics

/// 0.5.0: iPhone 앱에 들어갈 때의 짧은 움직임. 앱을 누르면 시스템 시작 화면(LaunchScreen.storyboard)이 한가운데에 회색 아잉이를 보이고,
/// 앱의 첫 프레임이 똑같은 모습에서 이어받는다. 첫 화면이 놓이면 몸 전체가 고른 아잉이의 색으로 한꺼번에 물들고, 이어서 머리의 제자리로 날아간다.
/// 때와 모양의 셈만 여기 있다(시험). 그리는 일은 Views/LaunchIntro.swift 가 한다.
enum LaunchIntroMath {
    /// 앱을 누른 때부터 아잉이가 보이는 가장 짧은 시간(초). 켜지는 데 이보다 오래 걸렸으면 더 붙잡지 않는다.
    static let least = 0.7
    /// 준비가 늦어도, 앱의 첫 프레임에서 이만큼 뒤에는 들어가 있다(초). 네트워크는 기다리지 않는다.
    static let limit = 0.9
    /// 한가운데에 섰을 때 아잉이의 크기(pt). LaunchScreen.storyboard 와 같다. 머리에서는 34 쯤이다.
    static let big: CGFloat = 200
    /// 글자(LaunchWord)의 크기와, 화면 아래 끝에서 글자 한가운데까지(pt). LaunchScreen.storyboard 와 같다.
    static let word = CGSize(width: 108, height: 22), wordRise: CGFloat = 72
    /// 아잉이 뒤의 바탕 그림. 자리는 화면 한가운데에서 아래로 `y`(pt)만큼이라 화면 크기가 달라도 아잉이를 따라간다. LaunchScreen.storyboard 와 같다.
    struct Scenery: Equatable { let image: String, size: CGSize, y: CGFloat }
    static let glow = Scenery(image: "LaunchGlow", size: CGSize(width: 644, height: 692), y: -5)
    static let shadow = Scenery(image: "LaunchShadow", size: CGSize(width: 170, height: 24), y: 86)
    static let stars = Scenery(image: "LaunchStars", size: CGSize(width: 328, height: 444), y: -72)
    /// 날지 않고 들어갈 때 옅어지는 시간(초): 알림·위젯·링크로 켤 때, 동작 줄이기, 읽어 주기.
    static let quiet = 0.15

    /// 떠나는 움직임: 물들기(tint)와 날아가기(flight). 웅크리기(crouch)는 물드는 끝에 겹친다.
    /// 첫 화면의 남은 일은 물드는 동안 덮개 아래에서 끝나고, 날기 시작할 때부터 화면이 드러난다.
    struct Plan: Equatable {
        let tint = 0.20, crouch = 0.08, flight = 0.20
        let least: Double, limit: Double
        init(least: Double = LaunchIntroMath.least, limit: Double = LaunchIntroMath.limit) { self.least = least; self.limit = max(limit, least) }
        /// 물들기 시작한 때부터 머리에 닿을 때까지.
        var whole: Double { tint + flight }
        /// 준비가 덜 됐어도 떠나는 때(첫 프레임부터).
        var latest: Double { limit - whole }
        /// 떠난 뒤 이때부터 누르면 아래 화면이 받는다. 그 앞에는 화면이 아직 보이지 않아, 못 본 단추가 눌리지 않게 여기서 받는다.
        var opens: Double { tint + flight * 0.45 }
    }

    /// 물들며 떠날 때인가. `pressed` 는 앱을 누른 때부터, `shown` 은 앱의 첫 프레임부터 지난 시간.
    static func leaves(pressed: Double, shown: Double, plan: Plan, ready: Bool) -> Bool {
        ready && pressed + plan.whole >= plan.least || shown >= plan.latest
    }

    /// 앱을 누른 때. 보통은 프로세스가 생긴 때다. 시스템이 미리 데워 둔 앱이나 알림 때문에 뒤에서 먼저 켜진 앱은 누르기 한참 전에 생겼으므로 창이 연결된 때로 본다.
    static func pressedAt(born: Double, window: Double, prewarmed: Bool) -> Double {
        prewarmed || born > window || window - born > 5 ? window : born
    }

    // MARK: 물들기

    private static func smooth(_ v: Double) -> Double { let u = min(1, max(0, v)); return u * u * (3 - 2 * u) }
    /// 떠난 지 `t` 초 뒤, 회색 위에 놓인 색 있는 아잉이의 진하기. 날기 전에 다 찬다.
    static func color(_ t: Double, plan: Plan) -> Double { smooth(t / (plan.tint * 0.85)) }
    /// 그 아래 회색의 진하기. 색이 거의 다 덮은 뒤에야 걷혀 몸이 비치지 않고, 모양이 다른 아잉이 둘레에 회색 조각이 남지도 않는다.
    static func grey(_ t: Double, plan: Plan) -> Double { 1 - smooth((t - plan.tint * 0.7) / (plan.tint * 0.3)) }
    /// 아래쪽 글자의 진하기. 물드는 끝에 사라져, 드러나는 화면의 입력칸·탭 막대와 겹치지 않는다.
    static func word(_ t: Double, plan: Plan) -> Double { 1 - smooth((t - plan.tint * 0.45) / (plan.tint * 0.5)) }

    // MARK: 바로 걷기

    /// 물들지 않고 바로 걷을 때(누르기, 알림·링크, 동작 줄이기) 글자가 먼저 사라지는 시간(초). 덮개는 그 뒤에 걷혀, 글자가 드러나는 탭 막대와 겹치지 않는다.
    static let wordOut = 0.03
    /// 바로 걷기 시작한 지 `t` 초 뒤, 글자의 남은 몫.
    static func wordLeft(_ t: Double) -> Double { min(1, max(0, 1 - t / wordOut)) }
    /// 바로 걷기 시작한 지 `t` 초 뒤, 덮개의 남은 몫. 글자가 이미 없으면 기다리지 않는다(`waits`). 전체 길이는 어느 쪽이든 `duration` 이다.
    static func coverLeft(_ t: Double, of duration: Double, waits: Bool) -> Double {
        let lag = waits ? wordOut : 0, u = min(1, max(0, (t - lag) / (duration - lag)))
        return (1 - u) * (1 - u)
    }
    /// 바로 걷을 때 누름을 아래 화면에 넘기는 때: 누를 것이 보이기 시작한 뒤다.
    static func quickOpens(_ duration: Double, waits: Bool) -> Double { let lag = waits ? wordOut : 0; return lag + (duration - lag) * 0.4 }

    /// 뒤의 빛이 물드는 색(0~255). 몸에서 가장 눈에 띄는 색을 빛처럼 밝힌 것이다.
    struct Tone: Equatable {
        let red, green, blue: Double
        init(_ red: Double, _ green: Double, _ blue: Double) { self.red = red; self.green = green; self.blue = blue }
        /// 별은 이 색을 살짝만 띤다.
        var spark: Tone { Tone(red * 0.5 + 122, green * 0.5 + 122, blue * 0.5 + 122) }
    }
    static func tone(_ character: SecretaryCharacter) -> Tone {
        switch character {
        case .aing: Tone(153, 121, 246)
        case .gold: Tone(235, 187, 75)
        case .rainbow: Tone(146, 196, 226)
        case .ruby: Tone(230, 104, 212)
        case .busan: Tone(112, 178, 226)
        case .seoul: Tone(98, 110, 218)
        case .dev: Tone(170, 148, 206)
        case .strawberryCake: Tone(240, 138, 168)
        case .chocoCake: Tone(208, 140, 100)
        case .hwoo: Tone(136, 120, 198)
        case .pepero: Tone(226, 96, 88)
        case .santa: Tone(230, 86, 86)
        case .reindeer: Tone(214, 146, 96)
        }
    }

    /// 회색 아잉이의 눈에 그 캐릭터의 눈이 겹치게 맞춘 크기와 자리. 눈이 어긋나면 색이 지나가는 동안 눈이 넷으로 보인다.
    /// 단위는 그림 한 변(1)이고 자리는 가운데에서 옮긴 만큼이다. 그림을 바꾸면 LaunchIntroTests 가 알린다.
    struct Fit: Equatable { let scale, x, y: Double }
    static func fit(_ character: SecretaryCharacter) -> Fit {
        switch character {
        case .aing, .hwoo: Fit(scale: 1, x: 0, y: 0)
        case .gold, .rainbow: Fit(scale: 1.142, x: 0.0008, y: 0.0007)
        case .ruby: Fit(scale: 0.987, x: 0.0006, y: 0.0131)
        case .busan: Fit(scale: 1.059, x: -0.0007, y: 0.0649)
        case .seoul: Fit(scale: 1.054, x: 0.0014, y: 0.0098)
        case .dev: Fit(scale: 1.099, x: 0.0008, y: 0.0100)
        case .strawberryCake: Fit(scale: 1.142, x: 0.0008, y: -0.0975)
        case .chocoCake: Fit(scale: 1.142, x: 0.0008, y: -0.0975)
        case .pepero: Fit(scale: 1.142, x: 0.0008, y: -0.0410)
        case .santa: Fit(scale: 1.094, x: 0.0015, y: 0.0571)
        case .reindeer: Fit(scale: 1.165, x: 0.0009, y: 0.0124)
        }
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
    static func standing(_ t: Double) -> Pose { Pose(stretch: 0.0125 * (1 - cos(2 * .pi * max(0, t) / 1.3))) }

    /// 떠난 지 `t` 초 뒤의 날아가는 몫(0~1). 물드는 동안은 0 이다.
    static func flown(_ t: Double, plan: Plan) -> Double { min(1, max(0, (t - plan.tint) / plan.flight)) }
    /// 떠난 지 `t` 초 뒤의 늘어남. 숨 쉬던 모습(`start`)으로 물들다가 끝에 웅크리고, 뛴다.
    static func leaving(_ t: Double, from start: Double, plan: Plan) -> Double {
        t < plan.tint ? along([(plan.tint - plan.crouch, start), (plan.tint, crouched)], t) : stretch(flown(t, plan: plan), from: crouched)
    }
    static let crouched = -0.10

    /// 날아가는 길의 `u`(0~1) 에서 머리까지 간 몫. 웅크렸다 튀어 나가 머리에서 사뿐히 멎는다.
    static func path(_ u: Double) -> Double { 1 - pow(1 - pow(min(1, max(0, u)), 1.35), 2.6) }
    /// 큰 크기에서 머리 크기로. 몫이 아니라 비율로 줄여야 고르게 작아져 보인다.
    static func scale(_ u: Double, from big: Double) -> Double { pow(max(big, 0.01), 1 - path(u)) }
    /// 뛰어오르며 늘어나고 닿으며 살짝 눌린다. `start` 는 떠날 때의 모습.
    static func stretch(_ u: Double, from start: Double) -> Double { along([(0, start), (0.2, 0.12), (0.55, 0.05), (0.84, -0.06), (1, 0)], u) }
    /// 덮개의 진하기. `u` 는 날아가는 몫(0~1). 날기 시작하면서 드러나, 아잉이가 닿기 전에 다 보인다.
    static func cover(_ u: Double) -> Double { along([(0, 1), (0.7, 0)], u) }
}
