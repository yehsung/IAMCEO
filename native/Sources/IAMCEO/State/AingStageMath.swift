import CoreGraphics

/// 0.4.0: 머리의 아잉이 자리에서 화면이 원으로 퍼지는 셈. 진행값 p 는 0(머리)에서 1(다 펼침)이고, 움직이는 것은 모두 이 값 하나에서 나온다.
enum AingStageMath {
    /// 머리 아잉이를 감싸는 유리 원의 반지름. 여기서 퍼진다.
    static let seed: CGFloat = 28
    /// 끝에서 잘라 내는 몫. 튀지 않는 스프링은 정한 시간이 다 됐을 때 1.4% 가 남아 있고 그것을 오래 끈다.
    /// 그만큼을 0 과 1 로 보면 '다 열렸다·다 닫혔다'가 오는 그 프레임에 원과 아잉이가 정확히 제자리에 있다.
    static let tail: CGFloat = 0.014

    /// 중심에서 가장 먼 귀퉁이까지의 거리 + 2.
    static func reach(center: CGPoint, in size: CGSize) -> CGFloat {
        hypot(max(center.x, size.width - center.x), max(center.y, size.height - center.y)) + 2
    }
    /// 다 큰 원(반지름 reach)을 p 에서 줄여 그릴 배율.
    static func scale(_ p: CGFloat, reach: CGFloat) -> CGFloat {
        reach > seed ? between(seed, reach, p) / reach : 1
    }
    /// 손가락이 오른쪽으로 moved 만큼 갔을 때의 p.
    static func closing(moved: CGFloat, width: CGFloat) -> CGFloat {
        width > 0 ? min(1, max(0, 1 - moved / width)) : 1
    }
    /// 손을 놓으면 닫히나. projected 는 옮긴 거리 + 빠르기 × 0.2 다(팀 소식에서 돌아갈 때와 같은 값이라 손맛이 같다).
    static func closes(projected: CGFloat, width: CGFloat) -> Bool { width > 0 && projected > width / 3 }
    /// 구간 [a, b] 에서 0 → 1.
    static func ramp(_ p: CGFloat, _ a: CGFloat, _ b: CGFloat) -> CGFloat {
        b > a ? min(1, max(0, (p - a) / (b - a))) : p >= b ? 1 : 0
    }
    /// 커지는 카드: 머리의 원을 감싼 네모(p = 0)에서 화면 전체(p = 1)까지. p 는 이미 다듬은 값(trimmed)이다.
    static func card(_ p: CGFloat, start: CGPoint, in size: CGSize) -> CGRect {
        CGRect(x: between(start.x - seed, 0, p), y: between(start.y - seed, 0, p), width: between(seed * 2, size.width, p), height: between(seed * 2, size.height, p))
    }
    /// 카드의 모서리. 원(반지름 seed)에서 시작해 조금 커졌다가, 다 펼칠 때 화면의 모서리에 맡기고 없어진다.
    static func corner(_ p: CGFloat) -> CGFloat { between(seed, 44, ramp(p, 0, 0.5)) * (1 - ramp(p, 0.88, 1)) }
    static func trimmed(_ p: CGFloat) -> CGFloat { ramp(p, tail, 1 - tail) }
    static func between(_ a: CGFloat, _ b: CGFloat, _ p: CGFloat) -> CGFloat { a + (b - a) * p }
}

/// 펼친 화면의 고정된 자리. 세로로 스크롤되지 않는 위쪽(아잉이)과 그 아래가 시작하는 곳이다.
struct AingStageLayout: Equatable {
    /// 화면 전체(안전 여백까지).
    var size: CGSize
    /// 위·아래 안전 여백.
    var top: CGFloat
    var bottom: CGFloat
    /// 작은 iPhone 이거나 접근성 글자 크기.
    var compact: Bool

    init(size: CGSize, top: CGFloat, bottom: CGFloat, largeText: Bool = false) {
        self.size = size; self.top = top; self.bottom = bottom
        compact = largeText || size.height < 700
    }

    /// 아잉이를 감싸는 유리 원의 지름과 아잉이의 크기(머리와 같은 비율, SecretaryOrbAvatar.share).
    var disc: CGFloat { compact ? 108 : 136 }
    var avatar: CGFloat { compact ? 84 : 106 }
    /// 큰 아잉이의 중심. 글자 크기나 스크롤과 상관없이 하나라 퍼짐의 도착 자리가 늘 같다.
    var center: CGPoint { CGPoint(x: size.width / 2, y: top + 2 + disc / 2) }
    /// 원 바로 아래. 이름은 여기서 시작한다.
    var under: CGFloat { top + 2 + disc }
    /// 원의 오른쪽 아래에 살짝 겹치는 수정 단추의 크기와, 원의 중심에서 단추의 중심까지. 단추의 중심은 원의 가장자리(45도)에서 조금 밖이다.
    var pencil: CGFloat { compact ? 34 : 38 }
    var pencilOffset: CGFloat { disc / 2 * 0.7071 + 3 }
}

/// 0.5.0: 퍼지고 난 뒤 젤리처럼 한 번 반쯤 출렁이고 멎는다. 때(초) 하나를 넣으면 늘고 눌린 정도가 나온다(1 가장 길게, -1 가장 납작하게).
/// 옮겨 가며 늘어나고, 닿으며 눌리고, 한 번 튀어 오르고, 아주 조금 눌렸다가 제자리다.
enum AingJelly {
    static let beats: [(at: Double, value: Double)] = [(0, 0), (0.16, 0.7), (0.34, -1), (0.52, 0.5), (0.7, -0.14), (0.86, 0)]
    static let length = 0.86
    /// 닫히다 도로 열릴 때: 하던 출렁임이 잦아드는 때와, 다시 하는 출렁임의 세기.
    static let settles = 0.14, again = 0.6
    /// 아잉이는 원보다 조금 늦게 출렁인다.
    static let trail = 0.035
    static func wave(_ time: Double) -> Double {
        guard time > 0, let next = beats.firstIndex(where: { $0.at >= time }), next > 0 else { return 0 }
        let a = beats[next - 1], b = beats[next], t = (time - a.at) / (b.at - a.at)
        return a.value + (b.value - a.value) * t * t * (3 - 2 * t)
    }
    /// 유리 원은 조금, 아잉이는 더 무르게.
    static let orb: CGFloat = 0.04, figure: CGFloat = 0.06
    /// 부피가 그대로인 느낌: 늘어난 만큼 좁아진다.
    static func squash(_ amount: CGFloat) -> CGSize { CGSize(width: 1 - amount * 0.8, height: 1 + amount) }
}
