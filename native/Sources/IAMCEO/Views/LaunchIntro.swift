#if os(iOS)
import SwiftUI
import UIKit
import os

// MARK: - 0.5.0 앱에 들어갈 때의 짧은 움직임(iPhone)
//
// 시스템 시작 화면은 단색 바탕이고 정지 그림이라 고른 아잉이를 넣을 수 없다. 그래서 거기에는 아무것도 두지 않고, 앱의 첫 프레임이 같은 색에서 시작해
// 한가운데에 아잉이가 통 하고 나타난다. 준비되면 머리의 유리 원 안 제자리로 날아가며 덮개가 걷힌다(때와 모양의 셈은 State/LaunchIntroMath.swift).
// - 덮개 아래에서는 앱이 평소처럼 시작한다: 접속 코드 읽기, 마지막 상태 보이기, 연결. 이 움직임을 기다리는 일은 없다.
// - 움직임은 모두 미리 셈해 레이어에 건다. 그동안 주 스레드가 첫 화면을 놓느라 바빠도 시스템의 그리기 프로세스가 이어 간다.
// - 앱을 새로 켤 때 한 번만. 뒤에 있던 앱으로 돌아올 때, 동작 줄이기, 읽어 주기(VoiceOver)·스위치 제어에서는 없고,
//   알림이나 링크로 들어오면 바로 걷는다.

/// 앱 하나에 하나. 화면이 보는 값은 둘뿐이라, 바뀔 때 덮개와 머리의 아잉이만 다시 그린다.
@MainActor @Observable final class LaunchIntro {
    static let shared = LaunchIntro(shows: allowed)
    nonisolated static let characterKey = "iamceo.launch.character"

    /// 덮개가 있다.
    private(set) var shown: Bool
    /// 머리의 아잉이를 감춘다. 날아온 아잉이가 닿는 바로 그 프레임에 바꿔 보인다.
    private(set) var hidesHead: Bool
    /// 이번에 켤 때 아잉이가 날아왔고 아직 닿은 지 얼마 안 됐다. 그림에 영향이 없어 관찰하지 않는다.
    var greeted: Bool { landed.map { CACurrentMediaTime() - $0 < 0.6 } ?? hidesHead }
    @ObservationIgnored private var landed: CFTimeInterval?
    /// 지난번에 보던 프로젝트의 아잉이. 기기에 남은 상태를 읽기 전에 그려야 해서 따로 적어 둔다.
    @ObservationIgnored let character: SecretaryCharacter
    /// 머리 아잉이의 중심, 화면 좌표. 머리가 없으면 nil.
    @ObservationIgnored private(set) var head: CGPoint?
    @ObservationIgnored fileprivate weak var stage: LaunchIntroView?
    @ObservationIgnored private let defaults: UserDefaults

    init(shows: Bool, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        shown = shows; hidesHead = shows
        character = SecretaryCharacter(server: defaults.string(forKey: Self.characterKey))
    }

    private static var allowed: Bool {
        #if DEBUG
        // 시험이 띄운 앱에서는 덮지 않는다(화면을 재는 시험이 많다).
        if LaunchOptions.arguments.contains("--no-intro") || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return false }
        #endif
        return allows(reduceMotion: UIAccessibility.isReduceMotionEnabled, voiceOver: UIAccessibility.isVoiceOverRunning, switchControl: UIAccessibility.isSwitchControlRunning)
    }
    nonisolated static func allows(reduceMotion: Bool, voiceOver: Bool, switchControl: Bool) -> Bool { !reduceMotion && !voiceOver && !switchControl }

    func placeHead(_ center: CGPoint?) {
        guard head != center else { return }
        head = center
        stage?.headMoved()
    }
    /// 다음에 켤 때 보일 아잉이를 적어 둔다.
    func remember(_ character: SecretaryCharacter?) {
        guard let character, defaults.string(forKey: Self.characterKey) != character.rawValue else { return }
        defaults.set(character.rawValue, forKey: Self.characterKey)
    }
    /// 알림·위젯·링크로 들어왔다. 바로 그 내용이 보이게 걷는다.
    func cut() {
        guard shown else { return }
        if let stage { stage.cut() } else { finish() }
    }
    /// 덮개가 옅어지는 동안 머리의 아잉이는 제자리에 있다.
    fileprivate func showHead() { if hidesHead { landed = CACurrentMediaTime(); quietly { hidesHead = false } } }
    func finish() {
        guard shown else { return }
        // 같은 프레임에 덮개가 사라지고 머리의 아잉이가 보인다.
        if hidesHead { landed = CACurrentMediaTime() }
        quietly { shown = false; hidesHead = false }
        #if DEBUG
        LaunchMeter.mark("intro-end")
        #endif
    }
    private func quietly(_ change: () -> Void) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction, change)
    }
}

extension NotificationAppDelegate {
    /// 창을 만들기 전에, 무엇이 앱을 켰는지 안다. 링크나 알림이면 덮개를 아예 올리지 않는다(화면이 뜬 뒤에야 오는 onOpenURL 을 기다리면 아잉이가 잠깐 비친다).
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if options.notificationResponse != nil || !options.urlContexts.isEmpty || !options.userActivities.isEmpty { LaunchIntro.shared.cut() }
        return UISceneConfiguration(name: session.configuration.name, sessionRole: session.role)
    }
}

/// 창의 뿌리에 한 번 붙인다.
struct LaunchIntroHost: ViewModifier {
    @Environment(AppStore.self) private var store
    var intro = LaunchIntro.shared

    func body(content: Content) -> some View {
        content
            .overlay { if intro.shown { LaunchIntroSurface(store: store, intro: intro).ignoresSafeArea().accessibilityHidden(true).transition(.identity) } }
            .onChange(of: opensSomething, initial: true) { _, opens in if opens { intro.cut() } }
            .onChange(of: store.launchCharacter, initial: true) { _, character in intro.remember(character) }
    }
    private var opensSomething: Bool { !NotificationInbox.shared.pending.isEmpty || store.pendingGlance != nil || store.pairingRequest != nil }
}

/// 머리의 아잉이(유리 원 안의 그림)에 붙인다. 날아올 자리를 알리고, 날아오는 동안 제 것을 감춘다.
struct LaunchHeadSpot: ViewModifier {
    var intro = LaunchIntro.shared
    @Environment(\.ceCovered) private var covered
    func body(content: Content) -> some View {
        content
            .opacity(intro.hidesHead ? 0 : 1)
            // 날아온 아잉이는 선 자세로 닿는다. 그때까지 머리의 것도 그 자세로 서서 눈을 뜨고 기다리고, 닿은 다음부터 천천히 숨 쉬기 시작한다.
            .environment(\.ceCovered, covered || intro.hidesHead)
            .environment(\.aingStartsSoftly, intro.greeted)
            .onGeometryChange(for: CGPoint.self) { let frame = $0.frame(in: .global); return CGPoint(x: frame.midX, y: frame.midY) } action: { intro.placeHead($0) }
            .onDisappear { intro.placeHead(nil) }
    }
}

extension AppStore {
    /// 다음에 켤 때 시작 화면에 보일 아잉이. 비서 틀로 보고 있을 때만 있다. 샘플은 적지 않는다.
    var launchCharacter: SecretaryCharacter? { !isDemo && hasState && chatFirst ? shownCharacter : nil }

    /// 첫 화면에 보일 것이 왔는가. 네트워크는 기다리지 않는다(기기에 남은 상태가 있으면 그것이 첫 화면이다).
    func launchPlaced(head: Bool) -> Bool {
        guard bootstrap != nil else { return !isDemo && credentialRestore != .reading }
        return chatFirst ? head : true
    }
}

private struct LaunchIntroSurface: UIViewRepresentable {
    let store: AppStore
    let intro: LaunchIntro
    func makeUIView(context: Context) -> LaunchIntroView { LaunchIntroView(store: store, plan: LaunchIntroView.plan, intro: intro) }
    func updateUIView(_ view: LaunchIntroView, context: Context) {}
}

/// 덮개와 날아가는 아잉이.
final class LaunchIntroView: UIView {
    enum Phase: Equatable { case waiting, flying, fading }
    static var plan: LaunchIntroMath.Plan {
        #if DEBUG
        if let length = LaunchOptions.value(after: "--intro-length").flatMap(Double.init) { return LaunchIntroMath.Plan(length: length) }
        #endif
        return LaunchIntroMath.Plan()
    }
    private static let key = "intro"
    /// 머리 아잉이의 크기(SecretaryStatusHeader 와 같다).
    private static let faceSize = AingStageMath.seed * 2 * SecretaryOrbAvatar.share
    private static let bigScale = Double(LaunchIntroMath.big / faceSize)

    private weak var store: AppStore?
    private let intro: LaunchIntro
    private let plan: LaunchIntroMath.Plan
    private(set) var phase = Phase.waiting
    private let cover = CALayer(), holder = CALayer(), face = CALayer()
    private var link: CADisplayLink?
    private var began: CFTimeInterval = 0, last: CFTimeInterval = 0, left: CFTimeInterval = 0
    private var calm = LaunchCalm()
    /// 누름을 아래 화면에 넘긴다.
    private var passes = false {
        didSet {
            #if DEBUG
            if passes { LaunchMeter.mark("intro-touch") }
            #endif
        }
    }
    /// 떠난 뒤 누름을 넘기는 때와, 늦어도 덮개가 사라져 있어야 하는 때(초).
    private var opens: Double = 0, over: Double = 0
    /// 가장 나중에 건 움직임만 덮개를 걷는다. 서두르느라 갈아 끼운 앞 움직임의 끝은 세지 않는다.
    private var flight = 0

    init(store: AppStore, plan: LaunchIntroMath.Plan, intro: LaunchIntro) {
        self.store = store; self.plan = plan; self.intro = intro
        super.init(frame: .zero)
        intro.stage = self
        accessibilityElementsHidden = true
        backgroundColor = .clear
        // 시스템 시작 화면과 같은 색에서 시작한다.
        cover.backgroundColor = UIColor(named: "LaunchBackground")?.cgColor ?? UIColor(CE.bg).cgColor
        layer.addSublayer(cover)
        holder.bounds = CGRect(x: 0, y: 0, width: Self.faceSize, height: Self.faceSize)
        layer.addSublayer(holder)
        // 발끝을 붙인 채 늘고 준다.
        face.anchorPoint = CGPoint(x: 0.5, y: 1)
        face.bounds = CGRect(x: 0, y: 0, width: Self.faceSize, height: Self.faceSize)
        face.position = CGPoint(x: Self.faceSize / 2, y: Self.faceSize)
        face.contentsGravity = .resizeAspect; face.minificationFilter = .trilinear
        face.contents = LaunchArt.image(intro.character.image())
        // 첫 프레임은 시스템 시작 화면과 똑같은 단색이다.
        face.opacity = 0
        holder.addSublayer(face)
        holder.transform = CATransform3DMakeScale(Self.bigScale, Self.bigScale, 1)
        NotificationCenter.default.addObserver(self, selector: #selector(leftForeground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        cover.frame = bounds
        // 아잉이의 한가운데가 화면의 한가운데다.
        if phase == .waiting { holder.position = CGPoint(x: bounds.midX, y: bounds.midY) }
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { link?.invalidate(); link = nil; return }
        guard link == nil else { return }
        stand()
        let link = CADisplayLink(target: LaunchTicker(self), selector: #selector(LaunchTicker.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
        #if DEBUG
        LaunchMeter.mark("intro-view")
        #endif
    }

    // MARK: 때

    fileprivate func tick(_ link: CADisplayLink) {
        let now = link.timestamp
        guard began > 0 else {
            // 첫 화면을 놓느라 주 스레드가 늦게 왔어도, 아잉이는 화면에 올라간 때부터 움직이고 있다.
            let start = face.animation(forKey: Self.key)?.beginTime ?? 0
            began = start > 0 ? min(start, now) : now; last = now
            return
        }
        let gap = now - last
        last = now
        switch phase {
        case .fading, .flying:
            // 아직 덮여 있는 동안 누름이 보이지 않는 단추에 닿지 않게 한다.
            if now - left >= opens { passes = true }
            // 덮개는 움직임이 끝날 때 걷힌다. 그 알림이 오지 않아도 갇히지 않게 여기서도 걷는다.
            if now - left >= over { intro.finish() }
        case .waiting:
            guard let store else { intro.finish(); return }
            calm.tick(placed: store.launchPlaced(head: intro.head != nil), gap: gap, frame: link.duration)
            switch LaunchIntroMath.move(at: now - began, plan: plan, ready: calm.settled, head: intro.head != nil) {
            case .wait: break
            case .fly: fly(at: now)
            case .fade: fade(plan.flight)
            }
        }
    }

    // MARK: 움직임

    private static let steps = 30
    /// `start` 부터 흐른다. 이 프레임의 나머지 일이 길어 늦게 걸려도 때를 맞춰 이어 간다. 0 이면 화면에 올라가는 때부터다.
    private func keyframes(_ path: String, _ duration: Double, from start: CFTimeInterval = 0, _ values: [Any]) -> CAKeyframeAnimation {
        let track = CAKeyframeAnimation(keyPath: path)
        track.beginTime = start
        track.values = values; track.duration = duration; track.calculationMode = .linear
        track.isRemovedOnCompletion = false; track.fillMode = .both
        return track
    }
    private func samples(_ value: (Double) -> Any) -> [Any] { (0...Self.steps).map { value(Double($0) / Double(Self.steps)) } }
    /// 머리의 아잉이는 가만히 있어도 조금 납작하다(LayerMotion.faceScale). 닿았을 때 그 모양이어야 한다.
    private static func shape(_ pose: LaunchIntroMath.Pose) -> NSValue {
        let rest = LayerMotion.faceScale(0)
        return NSValue(caTransform3D: CATransform3DScale(CATransform3DMakeTranslation(0, -pose.lift * faceSize, 0),
                                                         pose.wide * pose.scale * rest.width, pose.tall * pose.scale * rest.height, 1))
    }

    /// 창에 붙자마자 건다. 첫 화면(마지막 상태)을 놓기 전에 화면에 올라가야, 그 일이 길어도 아잉이가 먼저 나와 있다.
    private func stand() {
        let whole = plan.limit, plan = plan
        CATransaction.begin(); CATransaction.setDisableActions(true)
        face.opacity = 1
        face.add(keyframes("transform", whole, samples { Self.shape(LaunchIntroMath.standing($0 * whole, plan: plan)) }), forKey: Self.key)
        face.add(keyframes("opacity", whole, samples { LaunchIntroMath.standing($0 * whole, plan: plan).shown }), forKey: Self.key + ".shown")
        CATransaction.commit()
        tint()
    }
    /// 바탕이 시작 화면과 다른 테마는 아잉이가 나타나는 동안 스며든다.
    private func tint() {
        let ground = UIColor(CE.bg).resolvedColor(with: traitCollection).cgColor
        guard cover.backgroundColor != ground else { return }
        let change = CABasicAnimation(keyPath: "backgroundColor")
        change.fromValue = cover.backgroundColor; change.toValue = ground; change.duration = plan.hop
        change.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        cover.backgroundColor = ground
        cover.add(change, forKey: Self.key)
        CATransaction.commit()
    }

    private func fly(at now: CFTimeInterval) {
        guard let head = intro.head, let store else { return fade(plan.flight) }
        leave(.flying, at: now, for: plan.flight, opens: plan.opens)
        #if DEBUG
        LaunchMeter.mark("intro-fly")
        #endif
        let start = LaunchIntroMath.standing(now - began, plan: plan), from = holder.position, to = convert(head, from: nil), big = Self.bigScale
        // 다른 기기에서 아잉이를 바꿨거나 걱정하는 얼굴이면, 날아가는 동안 머리에 있을 얼굴로 바뀐다.
        let look = LaunchArt.image(store.shownCharacter.image(store.secretaryLook.mood))
        CATransaction.begin(); CATransaction.setDisableActions(true)
        finishWhenDone()
        if let look, face.contents.map({ $0 as AnyObject }) !== look {
            let change = CATransition(); change.type = .fade; change.duration = plan.flight * 0.6
            face.add(change, forKey: Self.key + ".look")
            face.contents = look
        }
        holder.position = to
        holder.transform = CATransform3DIdentity
        holder.add(keyframes("position", plan.flight, from: now, samples { let p = LaunchIntroMath.path($0); return NSValue(cgPoint: CGPoint(x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p)) }), forKey: Self.key)
        holder.add(keyframes("transform.scale", plan.flight, from: now, samples { LaunchIntroMath.scale($0, from: big) }), forKey: Self.key + ".size")
        face.add(keyframes("transform", plan.flight, from: now, samples { u in
            var pose = start
            pose.scale = start.scale + (1 - start.scale) * min(1, u * 2); pose.lift = start.lift * (1 - min(1, u * 2))
            pose.stretch = LaunchIntroMath.stretch(u, from: start.stretch)
            return Self.shape(pose)
        }), forKey: Self.key)
        face.removeAnimation(forKey: Self.key + ".shown")
        cover.opacity = 0
        cover.add(keyframes("opacity", plan.flight, from: now, samples { LaunchIntroMath.cover($0) }), forKey: Self.key + ".shown")
        CATransaction.commit()
    }

    /// 날아가는 동안 머리가 움직였다(위에 안내 줄이 생기는 등). 남은 시간 안에 새 자리로 간다.
    fileprivate func headMoved() {
        guard phase == .flying else { return }
        guard let head = intro.head else { return fade(0.12) }
        let to = convert(head, from: nil), from = holder.presentation()?.position ?? holder.position
        guard abs(to.x - holder.position.x) > 0.5 || abs(to.y - holder.position.y) > 0.5 else { return }
        let rest = max(0.05, over - 0.25 - (CACurrentMediaTime() - left))
        let change = CABasicAnimation(keyPath: "position")
        change.fromValue = NSValue(cgPoint: from); change.toValue = NSValue(cgPoint: to); change.duration = rest
        change.timingFunction = CAMediaTimingFunction(name: .easeOut); change.isRemovedOnCompletion = false; change.fillMode = .both
        CATransaction.begin(); CATransaction.setDisableActions(true)
        holder.position = to
        holder.add(change, forKey: Self.key)
        CATransaction.commit()
    }

    private func leave(_ next: Phase, at now: CFTimeInterval, for duration: Double, opens: Double) {
        phase = next; left = now; self.opens = opens; over = duration + 0.25
    }
    /// 지금 거는 움직임이 끝나면 걷는다. 움직임을 걸기 전에 부른다.
    private func finishWhenDone() {
        flight += 1
        let mine = flight
        CATransaction.setCompletionBlock { [weak self] in MainActor.assumeIsolated { if let self, self.flight == mine { self.intro.finish() } } }
    }

    /// 눌렀다: 덮개를 바로 걷고, 아잉이는 있던 데서 머리로 서둘러 간다(제자리에서 옅어지게 두면 머리의 것과 둘로 보인다). 머리가 없으면 옅어진다.
    private func hurry() {
        guard phase != .fading else { return }
        let duration = 0.12, now = CACurrentMediaTime()
        guard let head = intro.head, let store else { return fade(0.1) }
        let to = convert(head, from: nil), place = holder.presentation() ?? holder, body = face.presentation() ?? face, shade = cover.presentation() ?? cover
        let look = LaunchArt.image(store.shownCharacter.image(store.secretaryLook.mood))
        func ease(_ layer: CALayer, _ path: String, _ key: String, from: Any, to: Any) {
            let change = CABasicAnimation(keyPath: path)
            change.fromValue = from; change.toValue = to; change.duration = duration
            change.timingFunction = CAMediaTimingFunction(name: .easeOut); change.isRemovedOnCompletion = false; change.fillMode = .both
            layer.add(change, forKey: key)
        }
        let start = (position: place.position, size: place.transform, body: body.transform, shown: body.opacity, shade: shade.opacity)
        leave(.flying, at: now, for: duration, opens: duration * 0.5)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        finishWhenDone()
        if let look { face.contents = look }
        holder.position = to; holder.transform = CATransform3DIdentity; cover.opacity = 0
        ease(holder, "position", Self.key, from: NSValue(cgPoint: start.position), to: NSValue(cgPoint: to))
        ease(holder, "transform", Self.key + ".size", from: NSValue(caTransform3D: start.size), to: NSValue(caTransform3D: CATransform3DIdentity))
        ease(face, "transform", Self.key, from: NSValue(caTransform3D: start.body), to: Self.shape(LaunchIntroMath.Pose()))
        ease(face, "opacity", Self.key + ".shown", from: start.shown, to: 1)
        ease(cover, "opacity", Self.key + ".shown", from: start.shade, to: 0)
        CATransaction.commit()
    }

    /// 날아갈 자리가 없거나 서둘러 들어갈 때: 제자리에서 옅어진다.
    private func fade(_ duration: Double) {
        guard phase != .fading else { return }
        let flew = phase == .flying
        leave(.fading, at: CACurrentMediaTime(), for: duration, opens: duration * 0.5)
        intro.showHead()
        #if DEBUG
        LaunchMeter.mark("intro-fade")
        #endif
        CATransaction.begin(); CATransaction.setDisableActions(true)
        finishWhenDone()
        for (part, quick) in [(holder, 0.7), (cover, 1.0)] {
            let change = CABasicAnimation(keyPath: "opacity")
            change.fromValue = part.presentation()?.opacity ?? part.opacity; change.toValue = 0; change.duration = duration * quick
            change.timingFunction = CAMediaTimingFunction(name: .easeOut); change.isRemovedOnCompletion = false; change.fillMode = .both
            part.opacity = 0
            part.add(change, forKey: Self.key + ".shown")
        }
        if !flew, duration > 0.12 {
            let grow = CABasicAnimation(keyPath: "transform.scale")
            grow.fromValue = Self.bigScale; grow.toValue = Self.bigScale * 1.06; grow.duration = duration
            grow.timingFunction = CAMediaTimingFunction(name: .easeOut); grow.isRemovedOnCompletion = false; grow.fillMode = .both
            holder.add(grow, forKey: Self.key + ".size")
        }
        CATransaction.commit()
    }

    fileprivate func cut() { began > 0 ? fade(0.08) : intro.finish() }
    @objc private func leftForeground() { intro.finish() }

    // MARK: 누르기

    var blocksTouches: Bool { !passes }
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { blocksTouches && super.point(inside: point, with: event) }
    /// 누르면 바로 들어간다. 이 누름은 여기서 끝난다: 아직 보이지 않는 단추(결재 등)가 눌리면 안 된다.
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { hurry() }
}

/// CADisplayLink 는 대상을 붙든다. 화면을 붙들지 않게 사이에 둔다.
@MainActor private final class LaunchTicker: NSObject {
    weak var view: LaunchIntroView?
    init(_ view: LaunchIntroView) { self.view = view }
    @objc func tick(_ link: CADisplayLink) { if let view { view.tick(link) } else { link.invalidate() } }
}

/// 시작할 때 주 스레드 밖에서 미리 해 두는 일.
enum LaunchArt {
    /// 시험 앱의 `--no-warmup` 은 미리 하는 일을 모두 끈다(전과 견주기).
    static var ahead: Bool {
        #if DEBUG
        !LaunchOptions.arguments.contains("--no-warmup")
        #else
        true
        #endif
    }
    private static let ready = OSAllocatedUnfairLock<[String: CGImage]>(initialState: [:])

    /// 앱이 켜지자마자. 첫 프레임에 그릴 아잉이의 그림을 풀고, 대화에 쓸 글꼴을 불러 둔다.
    static func warm() {
        guard ahead else { return }
        let name = SecretaryCharacter(server: UserDefaults.standard.string(forKey: LaunchIntro.characterKey)).image()
        Task.detached(priority: .userInitiated) { _ = load(name) }
        Task.detached(priority: .userInitiated) { LaunchText.fonts() }
    }
    static func image(_ name: String) -> CGImage? { ready.withLock { $0[name] } ?? load(name) }

    private static func load(_ name: String) -> CGImage? {
        guard let image = UIImage(named: name) else { return nil }
        guard let made = (image.preparingForDisplay() ?? image).cgImage else { return nil }
        return ready.withLock { kept in
            if let first = kept[name] { return first }
            kept[name] = made
            return made
        }
    }
}
#endif
