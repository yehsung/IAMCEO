import SwiftUI
import QuartzCore

// MARK: - 0.5.0 아잉이가 살아 있게
//
// 평소에는 숨 쉬고 눈을 깜박이고 가끔 기웃거리거나 통통 뛴다. 그림은 있는 두 표정과 감은 눈 한 겹뿐이고, 나머지는 자리·기울기·늘임으로 만든다.
// 움직임은 모두 미리 셈해 레이어에 한 번 건다(LayerMotion 과 같은 까닭: 앱은 아무 일도 하지 않는다). 되풀이 움직임은 시계의 같은 때에 같은 자세라
// 머리의 작은 아잉이가 큰 자리로 옮겨 가도 하던 짓이 이어진다.

/// 한 순간의 자세. 자리는 그림 크기에 대한 비율(위가 +), 기울기는 라디안(오른쪽이 +). 발끝이 붙어 있는 채로 기울고 늘어난다.
struct AingPose: Equatable, Sendable {
    var x: Double = 0, y: Double = 0, tilt: Double = 0, wide: Double = 1, tall: Double = 1
    static let still = AingPose()

    /// 부피가 그대로인 느낌으로 늘거나(+) 눌린다(-).
    static func stretch(_ amount: Double, x: Double = 0, y: Double = 0, tilt: Double = 0) -> AingPose {
        AingPose(x: x, y: y, tilt: tilt, wide: 1 - 0.75 * amount, tall: 1 + amount)
    }
    func mixed(_ to: AingPose, _ t: Double) -> AingPose {
        func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * t }
        return AingPose(x: mix(x, to.x), y: mix(y, to.y), tilt: mix(tilt, to.tilt), wide: mix(wide, to.wide), tall: mix(tall, to.tall))
    }
    /// 기준점이 발끝(아래 가운데)인 레이어에 거는 값. iPhone 의 레이어는 아래가 + 다.
    func transform(size: CGFloat) -> CATransform3D {
        CATransform3DScale(CATransform3DRotate(CATransform3DMakeTranslation(x * size, -y * size, 0), tilt, 0, 0, 1), wide, tall, 1)
    }
}

/// 자세의 줄. 사이는 곧은 선으로 잇는다.
struct AingTrack: Equatable, Sendable {
    struct Key: Equatable, Sendable { var at: Double; var pose: AingPose }
    let period: Double
    let keys: [Key]

    func pose(at time: Double) -> AingPose {
        guard let first = keys.first, let last = keys.last, period > 0 else { return .still }
        let t = AingTrack.phase(time, period: period)
        guard t > first.at else { return first.pose }
        guard let next = keys.firstIndex(where: { $0.at >= t }) else { return last.pose }
        guard next > 0 else { return first.pose }
        let a = keys[next - 1], b = keys[next]
        return b.at > a.at ? a.pose.mixed(b.pose, (t - a.at) / (b.at - a.at)) : b.pose
    }
    /// 되풀이의 어디쯤인가. 앱 안의 모든 아잉이가 같은 시계를 본다.
    static func phase(_ time: Double, period: Double) -> Double {
        guard time.isFinite, period > 0 else { return 0 }
        let rest = time.truncatingRemainder(dividingBy: period)
        return rest < 0 ? rest + period : rest
    }
}

/// 짧은 짓 하나: 자세 몇 개와 그 사이를 부드럽게 잇는 길.
struct AingGesture: Equatable, Sendable {
    let length: Double
    /// (0~1 의 때, 자세). 처음과 끝은 가만히 선 자세다.
    let points: [(at: Double, pose: AingPose)]

    static func == (a: AingGesture, b: AingGesture) -> Bool {
        a.length == b.length && a.points.count == b.points.count && zip(a.points, b.points).allSatisfy { $0.at == $1.at && $0.pose == $1.pose }
    }

    func pose(at u: Double) -> AingPose {
        guard let next = points.firstIndex(where: { $0.at >= u }) else { return .still }
        guard next > 0 else { return points[0].pose }
        let a = points[next - 1], b = points[next], t = (u - a.at) / (b.at - a.at)
        return a.pose.mixed(b.pose, t * t * (3 - 2 * t))
    }
    func keys(from start: Double, every step: Double) -> [AingTrack.Key] {
        let count = max(2, Int((length / step).rounded(.up)))
        return (0...count).map { let u = Double($0) / Double(count); return AingTrack.Key(at: start + u * length, pose: pose(at: u)) }
    }

    /// 옆을 기웃. 잠깐 보다가 조금 더 기울여 본다.
    static func peek(_ side: Double) -> AingGesture {
        AingGesture(length: 2.3, points: [(0, .still), (0.2, .stretch(0.015, x: 0.03 * side, tilt: 0.10 * side)), (0.48, .stretch(0.01, x: 0.03 * side, tilt: 0.09 * side)),
                                          (0.62, .stretch(0.02, x: 0.042 * side, tilt: 0.14 * side)), (0.76, .stretch(0.02, x: 0.042 * side, tilt: 0.135 * side)),
                                          (0.94, .stretch(-0.01, tilt: -0.012 * side)), (1, .still)])
    }
    /// 통통 두 번.
    static let bob = AingGesture(length: 1.05, points: [(0, .still), (0.12, .stretch(-0.05)), (0.3, .stretch(0.035, y: 0.055)), (0.46, .stretch(-0.045)),
                                                        (0.62, .stretch(0.02, y: 0.03)), (0.78, .stretch(-0.025)), (0.9, .stretch(0.008)), (1, .still)])
    /// 좌우로 살랑.
    static let sway = AingGesture(length: 2.6, points: [(0, .still), (0.2, .stretch(0, x: -0.012, tilt: -0.055)), (0.45, .stretch(0, x: 0.014, tilt: 0.065)),
                                                        (0.7, .stretch(0, x: -0.008, tilt: -0.035)), (0.88, .stretch(0, tilt: 0.012)), (1, .still)])
    /// 기지개.
    static let reach = AingGesture(length: 2.0, points: [(0, .still), (0.2, .stretch(-0.035)), (0.48, .stretch(0.06)), (0.64, .stretch(0.055)), (0.84, .stretch(-0.018)), (1, .still)])
    /// 일하다가 한 번 폴짝.
    static let hop = AingGesture(length: 0.7, points: [(0, .still), (0.18, .stretch(-0.05)), (0.45, .stretch(0.04, y: 0.06)), (0.7, .stretch(-0.045)), (0.87, .stretch(0.012)), (1, .still)])
    /// 답을 기다리며 부르는 짓: 한쪽으로 기울여 두 번 폴짝.
    static func call(_ side: Double) -> AingGesture {
        AingGesture(length: 1.5, points: [(0, .still), (0.14, .stretch(-0.045, tilt: 0.05 * side)), (0.3, .stretch(0.035, y: 0.06, tilt: 0.09 * side)), (0.45, .stretch(-0.04, tilt: 0.08 * side)),
                                          (0.6, .stretch(0.03, y: 0.05, tilt: 0.1 * side)), (0.75, .stretch(-0.035, tilt: 0.06 * side)), (0.9, .stretch(0.008)), (1, .still)])
    }
    /// 걱정: 바르르.
    static let shiver = AingGesture(length: 0.8, points: [(0, .still), (0.12, .stretch(-0.012, x: -0.011)), (0.26, .stretch(-0.014, x: 0.012)), (0.4, .stretch(-0.014, x: -0.011)),
                                                          (0.54, .stretch(-0.012, x: 0.009)), (0.68, .stretch(-0.008, x: -0.006)), (0.84, .stretch(-0.004, x: 0.003)), (1, .still)])
    /// 걱정: 한숨.
    static let sigh = AingGesture(length: 2.6, points: [(0, .still), (0.25, .stretch(0.028)), (0.55, .stretch(-0.045, tilt: 0.02)), (0.75, .stretch(-0.04, tilt: 0.02)), (1, .still)])
    /// 졸음: 천천히 기울다가 퍼뜩.
    static func nod(_ side: Double) -> AingGesture {
        AingGesture(length: 4.6, points: [(0, .still), (0.4, .stretch(-0.015, tilt: 0.06 * side)), (0.78, .stretch(-0.03, x: 0.02 * side, tilt: 0.15 * side)),
                                          (0.85, .stretch(0.02, tilt: -0.03 * side)), (0.92, .stretch(-0.008, tilt: 0.01 * side)), (1, .still)])
    }

    // 한 번만 하는 짓.
    static let touched = AingGesture(length: 0.62, points: [(0, .still), (0.2, .stretch(-0.10)), (0.5, .stretch(0.05)), (0.76, .stretch(-0.016)), (1, .still)])
    static let happy = AingGesture(length: 1.35, points: [(0, .still), (0.1, .stretch(-0.07)), (0.26, .stretch(0.05, y: 0.12, tilt: -0.09)), (0.41, .stretch(-0.06, tilt: -0.02)),
                                                          (0.57, .stretch(0.04, y: 0.09, tilt: 0.09)), (0.72, .stretch(-0.05, tilt: 0.02)), (0.87, .stretch(0.014)), (1, .still)])
    /// 말하는 동안 오르내린다. 마디마다 세기가 다르다.
    static let talk: AingGesture = {
        let beats = [0.034, 0.02, 0.038, 0.026, 0.0, 0.032, 0.018, 0.036, 0.022]
        var points: [(at: Double, pose: AingPose)] = [(0, .still)]
        for (index, beat) in beats.enumerated() {
            let start = Double(index) / Double(beats.count), span = 1 / Double(beats.count), side = index % 2 == 0 ? 1.0 : -1.0
            points.append((start + span * 0.5, .stretch(beat, y: beat * 0.3, tilt: beat * 0.7 * side)))
            points.append((start + span, index == beats.count - 1 ? .still : .stretch(-beat * 0.5)))
        }
        return AingGesture(length: 1.9, points: points)
    }()
    /// 새 모습으로 바뀜.
    static let pop = AingGesture(length: 0.75, points: [(0, .still), (0.18, .stretch(-0.09)), (0.42, .stretch(0.07, y: 0.03)), (0.65, .stretch(-0.035)), (0.84, .stretch(0.01)), (1, .still)])
}

/// 지금 형편. 형편마다 숨의 깊이와 빠르기, 가끔 하는 짓이 다르다.
enum AingMood: String, CaseIterable, Sendable {
    case calm
    /// 비서가 내 글에 답을 쓰는 중.
    case writing
    /// 팀이 일하는 중. 몇 시간씩 이어지므로 답을 쓸 때보다 느긋하다.
    case working
    /// 팀이 일하는 중이거나 쉬는데 막힌 일이 있다. 일하는 짓에 걱정하는 짓과 얼굴을 섞는다.
    case troubled
    /// 내 답을 기다림(결재·승인).
    case waiting
    case worried, sleepy
}
/// 한 번만 하는 짓.
enum AingAct: String, CaseIterable, Sendable {
    case touched, happy, talk, pop
    var gesture: AingGesture { switch self { case .touched: .touched; case .happy: .happy; case .talk: .talk; case .pop: .pop } }
}
/// 짓을 시키는 표. 같은 짓을 거푸 시켜도 번호가 달라 다시 한다.
struct AingCue: Equatable { var act: AingAct; var id: Int }

/// 정해진 씨앗에서 나오는 고르지 않은 수. 켤 때마다 같아 시험할 수 있고, 되풀이가 길어 규칙이 보이지 않는다.
private struct AingDice {
    var state: UInt64
    mutating func next() -> Double {
        state &+= 0x9E3779B97F4A7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
        z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
        return Double((z ^ (z >> 31)) >> 11) / Double(1 << 53)
    }
    mutating func pick(_ range: ClosedRange<Double>) -> Double { range.lowerBound + (range.upperBound - range.lowerBound) * next() }
}

enum AingLife {
    /// 가만히 선 모습. 움직이지 않는 그림(SecretaryAvatar)과 같다.
    static let standing: AingPose = breath(0)
    /// 들림(0~1)의 자세: 답을 쓸 때의 숨(LayerMotion)과 같은 식.
    static func breath(_ lift: Double) -> AingPose {
        let scale = LayerMotion.faceScale(lift)
        return AingPose(y: Double(LayerMotion.faceRise(lift, size: 1)), wide: Double(scale.width), tall: Double(scale.height))
    }
    /// 숨 한 번의 길이(초)와 깊이(답을 쓰는 중이 1).
    static func pace(_ mood: AingMood) -> (period: Double, depth: Double) {
        switch mood {
        case .calm: (3.8, 0.42)
        case .writing: (SecretaryAvatar.period, 1)
        case .working: (2.4, 0.62)
        case .troubled: (2.7, 0.45)
        case .waiting: (2.6, 0.55)
        case .worried: (3.0, 0.3)
        case .sleepy: (5.2, 0.6)
        }
    }
    static func breathing(_ mood: AingMood) -> AingTrack {
        let pace = pace(mood), steps = LayerMotion.steps
        return AingTrack(period: pace.period, keys: (0...steps).map { index in
            let u = Double(index) / Double(steps)
            return AingTrack.Key(at: u * pace.period, pose: breath(pace.depth * (1 - cos(u * 2 * .pi)) / 2))
        })
    }

    /// 형편마다 섞는 짓과 그 사이의 쉼(초). 한 바퀴가 1분 넘게 이어진다.
    private static func plan(_ mood: AingMood) -> (gestures: [AingGesture], rest: ClosedRange<Double>, seed: UInt64) {
        switch mood {
        case .calm: ([.peek(-1), .bob, .sway, .peek(1), .reach, .bob], 5...11, 11)
        case .writing: ([.hop, .sway, .hop, .peek(1)], 3.5...6.5, 19)
        case .working: ([.hop, .sway, .bob, .peek(1), .peek(-1)], 5...10, 23)
        case .troubled: ([.shiver, .hop, .sigh, .peek(1), .shiver, .sway], 4...8, 29)
        case .waiting: ([.call(1), .peek(1), .call(1), .sway, .peek(-1)], 3.5...7, 37)
        case .worried: ([.shiver, .sigh, .shiver, .peek(-1)], 4...8, 41)
        case .sleepy: ([.nod(1), .nod(1), .nod(-1)], 2...4.5, 53)
        }
    }
    static func playing(_ mood: AingMood) -> AingTrack {
        let plan = plan(mood)
        var dice = AingDice(state: plan.seed), clock = 0.0, last = -1
        var keys = [AingTrack.Key(at: 0, pose: .still)]
        while clock < 60 {
            clock += dice.pick(plan.rest)
            // 같은 짓을 잇달아 하지 않는다.
            var index = Int(dice.next() * Double(plan.gestures.count))
            if index == last { index = (index + 1) % plan.gestures.count }
            last = index
            let gesture = plan.gestures[index]
            keys += gesture.keys(from: clock, every: 1.0 / 30)
            clock += gesture.length
        }
        clock += dice.pick(plan.rest)
        return AingTrack(period: clock, keys: keys + [AingTrack.Key(at: clock, pose: .still)])
    }

    // MARK: 눈 깜박임

    /// 눈을 감고 있는 시간과, 감고 뜨는 데 드는 시간.
    static let shut = 0.12, lids = 0.03
    struct Blinks: Equatable, Sendable { let period: Double; /// 감기 시작하는 때.
        let starts: [Double] }
    /// 3~7초마다 고르지 않게, 가끔은 두 번 연달아.
    static let blinks: Blinks = {
        var dice = AingDice(state: 71), clock = 0.0
        var starts: [Double] = []
        while clock < 80 {
            clock += dice.pick(3...7)
            starts.append(clock)
            if dice.next() < 0.2 { clock += shut + lids * 2 + 0.11; starts.append(clock) }
        }
        return Blinks(period: clock + dice.pick(3...7), starts: starts)
    }()
    /// 감은 눈 그림의 투명도.
    static let blinkKeys: [(at: Double, shown: Double)] = {
        var keys: [(at: Double, shown: Double)] = [(0, 0)]
        for start in blinks.starts {
            let closed = start + lids, opens = closed + shut
            keys.append((start, 0)); keys.append((closed, 1)); keys.append((opens, 1)); keys.append((opens + lids, 0))
        }
        keys.append((blinks.period, 0))
        return keys
    }()

    // MARK: 형편 읽기

    /// 아무 일 없이 이만큼 지나면 존다(초).
    static let dozesAfter: Double = 45
    /// 이보다 짧게 끝난 일에는 기뻐하지 않는다(초): 답 한 줄마다 뛰면 어지럽다.
    static let cheersAfter: Double = 6

    /// `blocked`: 다른 일이 이어지는 동안에도 막힌 요청이 있다.
    static func mood(_ status: SecretaryStatus, worried: Bool, writing: Bool = false, dozing: Bool = false, blocked: Bool = false) -> AingMood {
        if worried || status.kind == .stuck { return .worried }
        switch status.kind {
        case .working: return writing ? .writing : blocked ? .troubled : .working
        case .waitsForMe: return .waiting
        default: return blocked ? .troubled : dozing && rests(status) ? .sleepy : .calm
        }
    }
    /// 막힌 일이 있을 때 걱정하는 얼굴로 있는 동안과, 한 바퀴의 길이(초). 모든 아잉이가 같은 시계를 보므로 머리와 큰 자리의 얼굴이 어긋나지 않는다.
    static let frets = 5.0, fretRound = 11.0
    static func isFretting(at time: Double) -> Bool { AingTrack.phase(time, period: fretRound) < frets }
    /// 얼굴이 다음에 바뀔 때까지(초).
    static func untilFretTurns(at time: Double) -> Double {
        let now = AingTrack.phase(time, period: fretRound)
        return (now < frets ? frets : fretRound) - now
    }
    /// 정말 쉬는 중인가. 맡은 요청이 남아 있으면 졸지 않는다.
    static func rests(_ status: SecretaryStatus) -> Bool { status.kind == .idle && status.generic }
    /// 하던 일이 탈 없이 끝났나.
    static func cheers(from old: SecretaryStatus.Kind, to new: SecretaryStatus.Kind, worked: Double) -> Bool {
        old == .working && new == .idle && worked >= cheersAfter
    }
    /// 방금 비서가 새로 한 말인가: 같은 프로젝트에서 새로 붙은 글이고, 지난 글을 불러온 것이 아니다.
    static func speaks(old: AingSaid, new: AingSaid, now: Date) -> Bool {
        guard new.projectID == old.projectID, let id = new.id, id != old.id, let at = new.at else { return false }
        return abs(now.timeIntervalSince(at)) < 20
    }
}

/// 비서가 마지막으로 한 말.
struct AingSaid: Equatable { var projectID: String?; var id: String?; var at: Date? }

extension AppStore {
    /// 대화 맨 끝이 비서의 글이면 그 글.
    var aingSaid: AingSaid {
        guard let last = messages.last, Self.isSecretaryMessage(last, secretaryIDs: secretaryMemberIDs, members: members) else { return AingSaid(projectID: selectedProjectID) }
        return AingSaid(projectID: selectedProjectID, id: last.id, at: parseISODate(last.at))
    }
}

/// 숨·짓·한 번 하는 짓을 겹친 레이어. 그림과 감은 눈은 맨 안쪽에 함께 있어 늘 같이 움직인다.
/// 자세의 셈은 위가 0 인 좌표다. Mac 은 뷰를 뒤집어(isFlipped) 같은 셈을 그대로 쓴다.
final class AingLifeView: LayerMotionBase {
    static let loop = "loop", blend = "blend", act = "act"
    /// 바깥부터: 한 번 하는 짓 → 가끔 하는 짓 → 숨. 셋 다 발끝이 기준점이다.
    let actor = CALayer(), player = CALayer(), breather = CALayer()
    let face = CALayer(), eyes = CALayer()
    /// 앞에 놓는 노트북. 숨과 가끔 하는 짓에는 따라 움직이지 않고, 아잉이가 그 뒤에서 움직인다.
    let laptop = CALayer()
    private(set) var mood = AingMood.calm
    private(set) var moving = false
    private var size: CGFloat = 0
    private var shown: CGImage?, lid: CGImage?
    private var awake = true
    private var lastCue: Int?

    /// 되풀이의 초당 횟수. 느린 움직임이라 화면의 높은 주사율을 붙들지 않는다. 머리의 작은 아잉이는 늘 떠 있고 한 번에 1pt 도 움직이지 않으니 반이면 된다.
    static func pace(_ size: CGFloat) -> CAFrameRateRange {
        size < 60 ? CAFrameRateRange(minimum: 10, maximum: 20, preferred: 15) : CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        #if os(macOS)
        wantsLayer = true; clipsToBounds = false; layer?.masksToBounds = false
        layer?.addSublayer(actor)
        #else
        isUserInteractionEnabled = false; clipsToBounds = false
        layer.addSublayer(actor)
        #endif
        actor.addSublayer(player); player.addSublayer(breather); breather.addSublayer(face); breather.addSublayer(eyes); actor.addSublayer(laptop)
        for part in [actor, player, breather] { part.anchorPoint = CGPoint(x: 0.5, y: 1) }
        for part in [face, eyes, laptop] { part.contentsGravity = .resizeAspect; part.minificationFilter = .trilinear }
        eyes.opacity = 0; laptop.opacity = 0
        #if os(iOS)
        // 앱이 뒤로 가면 멈추고, 돌아오면 그때의 자세부터 잇는다.
        NotificationCenter.default.addObserver(self, selector: #selector(sleepNow), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(wake), name: UIApplication.willEnterForegroundNotification, object: nil)
        #endif
    }
    #if os(macOS)
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    #endif
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    /// 그림을 놓는다. 표정이나 캐릭터만 바뀌면 움직임을 끊지 않는다.
    func dress(face image: CGImage?, eyes closed: CGImage?, size now: CGFloat) {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if shown !== image { shown = image; face.contents = image }
        if lid !== closed { eyes.contents = closed }
        let resized = size != now, blinks = (lid == nil) != (closed == nil)
        lid = closed
        if resized {
            size = now
            let bounds = CGRect(x: 0, y: 0, width: now, height: now)
            for part in [actor, player, breather] { part.bounds = bounds; part.position = CGPoint(x: now / 2, y: now) }
            for part in [face, eyes, laptop] { part.frame = bounds }
            breather.transform = AingLife.standing.transform(size: now)
        }
        CATransaction.commit()
        if resized || blinks { run(again: true) }
    }

    /// 노트북을 꺼내거나 치운다(nil). 보고 있을 때만 아래에서 올라오고, 새로 나타난 아잉이는 처음부터 들고 있다.
    func work(on image: CGImage?) {
        let shows = image != nil, turns = shows != (laptop.opacity > 0)
        guard turns || (shows && laptop.contents as! CGImage? !== image) else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if let image { laptop.contents = image }
        laptop.opacity = shows ? 1 : 0
        CATransaction.commit()
        guard turns, runs else { return }
        let fade = CABasicAnimation(keyPath: "opacity"); fade.fromValue = shows ? 0 : 1; fade.toValue = shows ? 1 : 0; fade.duration = shows ? 0.18 : 0.22
        let rise = CASpringAnimation(perceptualDuration: 0.4, bounce: shows ? 0.25 : 0)
        rise.keyPath = "transform.translation.y"
        rise.fromValue = shows ? size * 0.16 : 0; rise.toValue = shows ? 0 : size * 0.16; rise.duration = shows ? rise.settlingDuration : 0.22
        laptop.add(fade, forKey: "fade"); laptop.add(rise, forKey: "rise")
    }

    /// 형편과, 움직여도 되는지(보이는 화면인지).
    /// `softly` 면 시계의 자세로 건너뛰지 않고 지금 선 자세에서 이어 간다(앱을 켤 때 날아온 아잉이가 막 닿은 자리).
    func live(_ next: AingMood, moving on: Bool, softly: Bool = false) {
        guard next != mood || on != moving else { return }
        // 새로 나타난 것은 시계의 지금 자세에서 바로 시작한다: 머리의 아잉이와 큰 아잉이가 자리를 바꾸는 프레임에 자세가 이어진다.
        let joins = !moving && !softly
        mood = next; moving = on
        run(again: true, joins: joins)
    }

    /// 처음 받은 표는 이미 지난 일이라 하지 않는다.
    func follow(_ cue: AingCue?) {
        defer { lastCue = cue?.id ?? 0 }
        guard let cue, let lastCue, cue.id != lastCue, moving, runs else { return }
        perform(cue.act)
    }

    func perform(_ act: AingAct) {
        guard size > 0 else { return }
        var keys = act.gesture.keys(from: 0, every: 1.0 / 60)
        let from = actor.animation(forKey: Self.act) == nil ? CATransform3DIdentity : actor.presentation()?.transform ?? CATransform3DIdentity
        let length = act.gesture.length
        // 앞의 짓이 덜 끝났으면 지금 자세에서 짧게 넘어간다.
        if !CATransform3DIsIdentity(from) { keys.removeAll { $0.at < 0.08 } }
        let track = CAKeyframeAnimation(keyPath: "transform")
        var values = keys.map { NSValue(caTransform3D: $0.pose.transform(size: size)) }, times = keys.map { NSNumber(value: $0.at / length) }
        if !CATransform3DIsIdentity(from) { values.insert(NSValue(caTransform3D: from), at: 0); times.insert(0, at: 0) }
        track.values = values; track.keyTimes = times; track.duration = length; track.calculationMode = .linear
        track.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        actor.add(track, forKey: Self.act)
    }

    #if os(macOS)
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); run(again: false, joins: true) }
    #else
    override func didMoveToWindow() { super.didMoveToWindow(); run(again: false, joins: true) }
    #endif
    @objc private func sleepNow() { awake = false; run(again: false) }
    @objc private func wake() { awake = true; run(again: true, joins: true) }

    /// 지금 움직이고 있어야 하나.
    private var runs: Bool { window != nil && moving && awake && size > 0 }

    private func run(again: Bool, joins: Bool = false) {
        guard runs else { still(); return }
        guard again || breather.animation(forKey: Self.loop) == nil else { return }
        let now = CACurrentMediaTime(), soon = joins ? 0 : 0.28
        loop(breather, AingLife.breathing(mood), from: now, after: soon)
        loop(player, AingLife.playing(mood), from: now, after: soon)
        blink(from: now)
    }

    /// 되풀이를 건다. `soon` 이 0 이 아니면 지금 자세에서 그 뒤의 자세까지 부드럽게 넘어간 다음 이어 간다.
    private func loop(_ part: CALayer, _ track: AingTrack, from now: Double, after soon: Double) {
        let current = part.presentation()?.transform ?? part.transform
        let start = part.convertTime(now, from: nil), size = size
        part.removeAnimation(forKey: Self.blend)
        let enter = CABasicAnimation(keyPath: "transform")
        enter.fromValue = NSValue(caTransform3D: current)
        enter.toValue = NSValue(caTransform3D: track.pose(at: now + soon).transform(size: size))
        enter.duration = soon; enter.beginTime = start
        enter.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        let move = CAKeyframeAnimation(keyPath: "transform")
        move.values = track.keys.map { NSValue(caTransform3D: $0.pose.transform(size: size)) }
        move.keyTimes = track.keys.map { NSNumber(value: $0.at / track.period) }
        move.calculationMode = .linear; move.duration = track.period; move.repeatCount = .infinity; move.isRemovedOnCompletion = false
        move.beginTime = start + soon; move.timeOffset = AingTrack.phase(now + soon, period: track.period)
        move.preferredFrameRateRange = Self.pace(size)
        part.add(move, forKey: Self.loop)
        if soon > 0 { part.add(enter, forKey: Self.blend) }
    }

    private func blink(from now: Double) {
        eyes.removeAnimation(forKey: Self.loop)
        let sleeps = mood == .sleepy && lid != nil
        CATransaction.begin(); CATransaction.setAnimationDuration(0.25)
        eyes.opacity = sleeps ? 1 : 0
        CATransaction.commit()
        guard lid != nil, !sleeps else { return }
        let period = AingLife.blinks.period, move = CAKeyframeAnimation(keyPath: "opacity")
        move.values = AingLife.blinkKeys.map(\.shown); move.keyTimes = AingLife.blinkKeys.map { NSNumber(value: $0.at / period) }
        move.calculationMode = .linear; move.duration = period; move.repeatCount = .infinity; move.isRemovedOnCompletion = false
        move.beginTime = eyes.convertTime(now, from: nil); move.timeOffset = AingTrack.phase(now, period: period)
        move.preferredFrameRateRange = Self.pace(size)
        eyes.add(move, forKey: Self.loop)
    }

    /// 멈춘다. 보이는 채로 멈추면 선 자세로 살며시 돌아간다.
    private func still() {
        let seen = window != nil && awake
        for part in [actor, player, breather] {
            let from = part.presentation()?.transform
            part.removeAllAnimations()
            guard seen, let from, !CATransform3DEqualToTransform(from, part.transform) else { continue }
            let settle = CABasicAnimation(keyPath: "transform")
            settle.fromValue = NSValue(caTransform3D: from); settle.duration = 0.2
            part.add(settle, forKey: Self.blend)
        }
        eyes.removeAllAnimations()
        CATransaction.begin(); CATransaction.setDisableActions(true); eyes.opacity = 0; CATransaction.commit()
    }
}

extension EnvironmentValues {
    /// 움직이기 시작할 때 시계의 자세로 바로 가지 않고 선 자세에서 이어 간다.
    @Entry var aingStartsSoftly = false
}

private struct AingLifeSurface {
    let face: CGImage, eyes: CGImage?, laptop: CGImage?
    let size: CGFloat
    let mood: AingMood, moving: Bool, softly: Bool
    let cue: AingCue?
    @MainActor fileprivate func show(on view: AingLifeView) {
        view.dress(face: face, eyes: eyes, size: size)
        view.work(on: laptop)
        view.live(mood, moving: moving, softly: softly)
        view.follow(cue)
    }
}
#if os(macOS)
extension AingLifeSurface: NSViewRepresentable {
    func makeNSView(context: Context) -> AingLifeView { AingLifeView(frame: .zero) }
    func updateNSView(_ view: AingLifeView, context: Context) { show(on: view) }
}
#else
extension AingLifeSurface: UIViewRepresentable {
    func makeUIView(context: Context) -> AingLifeView { AingLifeView() }
    func updateUIView(_ view: AingLifeView, context: Context) { show(on: view) }
}
#endif

/// 살아 있는 아잉이 한 장. 한 화면에 하나만 둔다(나머지는 움직이지 않는 SecretaryAvatar). 동작 줄이기에서는 움직이지 않는다.
struct AingLifeAvatar: View {
    let character: SecretaryCharacter
    var picture: SecretaryCharacter.Mood = .calm
    let size: CGFloat
    var mood: AingMood = .calm
    /// 앞에 노트북을 둔다.
    var works = false
    var cue: AingCue? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves
    @Environment(\.aingStartsSoftly) private var softly
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let laptop = works ? AingLaptop.image(size: size, scale: displayScale) : nil
        Group {
            if !reduceMotion, let face = LayerFaces.image(named: character.image(picture), size: size, scale: displayScale) {
                AingLifeSurface(face: face, eyes: LayerFaces.image(named: character.closedEyes(picture), size: size, scale: displayScale),
                                laptop: laptop, size: size, mood: mood, moving: moves, softly: softly, cue: cue)
            } else {
                SecretaryAvatar(character: character, mood: picture, size: size)
                    .overlay { if let laptop { Image(decorative: laptop, scale: displayScale).resizable().transition(.opacity) } }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// 지금 프로젝트의 아잉이. 비서의 형편을 읽어 스스로 움직인다. 머리와 아잉이 화면이 쓴다.
struct SecretaryLife: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceMoves) private var visible
    @Environment(\.ceCovered) private var covered
    let size: CGFloat
    /// 누른 횟수. 바뀌면 눌린 짓을 하고 잠에서 깬다.
    var touches = 0
    @State private var dozing = false
    @State private var cue: AingCue?
    @State private var workingSince: Date?
    /// 팀이 막 손을 놓았다. 다음 일을 잡는 사이에 노트북이 들락거리지 않게 잠깐 그대로 둔다.
    @State private var lingers = false
    /// 막힌 일이 있는 동안 얼굴이 바뀐 횟수(다시 그리게만 한다).
    @State private var turns = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let _ = turns
        let moves = visible && !router.sheetOverPhone
        SecretaryStatusReader { status in
            let look = store.secretaryLook, said = store.aingSaid
            let mood = Self.sampleMood ?? AingLife.mood(status, worried: look.mood == .worried, writing: look.lively, dozing: dozing, blocked: (store.requestSummary?.blockedLines ?? 0) > 0)
            // 움직이지 않는 아잉이는 얼굴로만 알릴 수 있어 걱정하는 얼굴로 둔다.
            let frets = mood == .troubled && (reduceMotion || AingLife.isFretting(at: CACurrentMediaTime()))
            let picture: SecretaryCharacter.Mood = mood == .worried || frets ? .worried : look.mood
            let works = Self.sampleMood.map { [.working, .troubled].contains($0) } ?? (status.kind == .working && store.teamWorks)
            AingLifeAvatar(character: store.shownCharacter, picture: picture, size: size,
                           mood: mood, works: works || (lingers && status.kind != .stuck), cue: cue)
                .environment(\.ceCovered, covered || !moves)
                .task(id: Desk(projectID: store.selectedProjectID, works: works)) {
                    guard !works else { lingers = true; return }
                    guard lingers else { return }
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    lingers = false
                }
                .onChange(of: store.selectedProjectID) { _, _ in lingers = false }
                .task(id: mood == .troubled && moves && !reduceMotion) {
                    guard mood == .troubled, moves, !reduceMotion else { return }
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .seconds(AingLife.untilFretTurns(at: CACurrentMediaTime()) + 0.02)) } catch { return }
                        turns &+= 1
                    }
                }
                .task(id: Rest(on: AingLife.rests(status) && moves, touches: touches)) {
                    dozing = false
                    guard AingLife.rests(status), moves else { return }
                    do { try await Task.sleep(for: .seconds(Self.dozesAfter)) } catch { return }
                    dozing = true
                }
                .onChange(of: status.kind, initial: true) { old, new in
                    if let since = workingSince, AingLife.cheers(from: old, to: new, worked: Date().timeIntervalSince(since)) { play(.happy) }
                    if new != .working { workingSince = nil } else if workingSince == nil { workingSince = Date() }
                }
                .onChange(of: said) { old, new in if AingLife.speaks(old: old, new: new, now: Date()) { dozing = false; play(.talk) } }
                .onChange(of: touches) { _, _ in play(.touched) }
                .onChange(of: store.shownCharacter) { _, _ in play(.pop) }
                #if DEBUG
                .task {
                    guard LaunchOptions.demo, let act = LaunchOptions.value(after: "--aing-act").flatMap(AingAct.init(rawValue:)) else { return }
                    while !Task.isCancelled { try? await Task.sleep(for: .seconds(4)); play(act) }
                }
                #endif
        }
    }

    private struct Rest: Equatable { let on: Bool; let touches: Int }
    private struct Desk: Equatable { let projectID: String?; let works: Bool }
    private func play(_ act: AingAct) { cue = AingCue(act: act, id: (cue?.id ?? 0) + 1) }

    /// 화면 견본: `--aing <calm·writing·working·troubled·waiting·worried·sleepy>` 는 그 형편으로 두고, `--aing-act <touched·happy·talk·pop>` 는 4초마다 그 짓을 한다.
    private static var sampleMood: AingMood? {
        #if DEBUG
        LaunchOptions.demo ? LaunchOptions.value(after: "--aing").flatMap(AingMood.init(rawValue:)) : nil
        #else
        nil
        #endif
    }
    static var dozesAfter: Double {
        #if DEBUG
        if let sample = LaunchOptions.value(after: "--doze-after").flatMap(Double.init) { return sample }
        #endif
        return AingLife.dozesAfter
    }
}

extension SecretaryCharacter {
    /// 원래 그림 위에 겹치는 감은 눈. 없는 캐릭터는 깜박이지 않는다.
    func closedEyes(_ mood: Mood = .calm) -> String { image(mood) + "-eyes" }
}
