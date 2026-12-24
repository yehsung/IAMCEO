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

    /// 아잉이를 감싸는 유리 원의 지름, 아잉이의 크기(머리와 같은 비율, SecretaryOrbAvatar.share), 원 아래에 겹치는 이름표의 높이.
    var disc: CGFloat { compact ? 108 : 128 }
    var avatar: CGFloat { compact ? 84 : 100 }
    var plate: CGFloat { 30 }
    /// 큰 아잉이의 중심. 글자 크기나 스크롤과 상관없이 하나라 퍼짐의 도착 자리가 늘 같다.
    var center: CGPoint { CGPoint(x: size.width / 2, y: top + 6 + disc / 2) }
    /// 이름표가 원 밖으로 나온 만큼.
    var hang: CGFloat { 16 }
    /// 이름표 바로 아래. 상태 줄은 여기서 12 뒤에 온다.
    var under: CGFloat { top + 6 + disc + hang }
}
