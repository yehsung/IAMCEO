#if os(iOS)
import SwiftUI
import UIKit
import os

// MARK: - 0.5.0 앱에 들어갈 때의 짧은 움직임(iPhone)
//
// 앱을 누르면 시스템 시작 화면(Resources/iOS/LaunchScreen.storyboard)이 바로 한가운데에 회색 아잉이를 보인다. 정지 그림이라 누구에게나 같다.
// 앱의 첫 프레임은 그 그림과 한 픽셀도 다르지 않은 자리·크기에서 이어받고, 지난번에 보던 아잉이의 색이 발끝에서 머리까지 차오른 다음,
// 머리의 유리 원 안 제자리로 날아가고 덮개가 걷힌다(때와 모양의 셈은 State/LaunchIntroMath.swift).
// - 색은 두 그림(회색, 색 있는 것)에 씌운 가림막 두 장을 함께 올려 채운다. 그림을 새로 그리지 않는다.
// - 덮개 아래에서는 앱이 평소처럼 시작한다: 접속 코드 읽기, 마지막 상태 보이기, 연결. 이 움직임을 기다리는 일은 없다.
// - 움직임은 모두 미리 셈해 레이어에 건다. 그동안 주 스레드가 첫 화면을 놓느라 바빠도 시스템의 그리기 프로세스가 이어 간다.
// - 앱을 새로 켤 때 한 번만. 뒤에 있던 앱으로 돌아올 때는 없다.
// - 동작 줄이기, 읽어 주기(VoiceOver)·스위치 제어에서나 알림·위젯·링크로 들어오면 날지 않고, 색도 차오르지 않고, 내용이 놓이는 대로 시작 화면의 아잉이가 옅어진다.

/// 앱 하나에 하나. 화면이 보는 값은 둘뿐이라, 바뀔 때 덮개와 머리의 아잉이만 다시 그린다.
@MainActor @Observable final class LaunchIntro {
    static let shared = LaunchIntro(shows: covers, quiet: !allows(reduceMotion: UIAccessibility.isReduceMotionEnabled, voiceOver: UIAccessibility.isVoiceOverRunning,
                                                                  switchControl: UIAccessibility.isSwitchControlRunning))
    nonisolated static let characterKey = "iamceo.launch.character"

    /// 덮개가 있다.
    private(set) var shown: Bool
    /// 머리의 아잉이를 감춘다. 날아온 아잉이가 닿는 바로 그 프레임에 바꿔 보인다.
    private(set) var hidesHead: Bool
    /// 이번에 켤 때 아잉이가 날아왔고 아직 닿은 지 얼마 안 됐다. 그림에 영향이 없어 관찰하지 않는다.
    var greeted: Bool { landed.map { CACurrentMediaTime() - $0 < 0.6 } ?? hidesHead }
    @ObservationIgnored private var landed: CFTimeInterval?
    /// 색이 차오르거나 날지 않는다. 내용이 놓이는 대로 옅어진다.
    @ObservationIgnored private(set) var quiet: Bool
    /// 이번에 색이 차오를 아잉이: 지난번에 마지막으로 보던 것.
    @ObservationIgnored let picked: SecretaryCharacter
    /// 머리 아잉이의 중심, 화면 좌표. 머리가 없으면 nil.
    @ObservationIgnored private(set) var head: CGPoint?
    @ObservationIgnored fileprivate weak var stage: LaunchIntroView?
    @ObservationIgnored private let defaults: UserDefaults

    init(shows: Bool, quiet: Bool = false, defaults: UserDefaults = .standard) {
        self.defaults = defaults; self.quiet = quiet; picked = Self.remembered(defaults)
        shown = shows; hidesHead = shows && !quiet
    }

    private static var covers: Bool {
        #if DEBUG
        // 시험이 띄운 앱에서는 덮지 않는다(화면을 재는 시험이 많다).
        if LaunchOptions.arguments.contains("--no-intro") || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return false }
        #endif
        return true
    }
    /// 날아가도 되는가.
    nonisolated static func allows(reduceMotion: Bool, voiceOver: Bool, switchControl: Bool) -> Bool { !reduceMotion && !voiceOver && !switchControl }

    func placeHead(_ center: CGPoint?) {
        guard head != center else { return }
        head = center
        stage?.headMoved()
    }
    /// 지난번에 보던 프로젝트의 아잉이.
    nonisolated static func remembered(_ defaults: UserDefaults = .standard) -> SecretaryCharacter { SecretaryCharacter(server: defaults.string(forKey: characterKey)) }
    /// 다음에 켤 때 쓸 아잉이를 적어 둔다.
    func remember(_ character: SecretaryCharacter?) {
        guard let character, defaults.string(forKey: Self.characterKey) != character.rawValue else { return }
        defaults.set(character.rawValue, forKey: Self.characterKey)
    }
    /// 알림·위젯·링크로 들어왔다. 바로 그 내용이 보이게 걷는다.
    func cut() {
        guard shown else { return }
        quiet = true
        if let stage { stage.cut() } else if hidesHead { quietly { hidesHead = false } }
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
    /// 창을 만들기 전에, 무엇이 앱을 켰는지 안다. 링크나 알림이면 색을 채우지 않는다(화면이 뜬 뒤에야 오는 onOpenURL 을 기다리면 그만큼 늦다).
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
    /// 다음에 켤 때 날아갈 아잉이. 비서 틀로 보고 있을 때만 있다. 샘플은 적지 않는다.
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
        if let length = LaunchOptions.value(after: "--intro-length").flatMap(Double.init) { return LaunchIntroMath.Plan(least: length) }
        #endif
        return LaunchIntroMath.Plan()
    }
    private static let key = "intro"
    /// 머리 아잉이의 크기(SecretaryStatusHeader 와 같다).
    private static let faceSize = AingStageMath.seed * 2 * SecretaryOrbAvatar.share
    private static let big = LaunchIntroMath.big
    /// 한가운데의 크기에서 머리의 크기로 줄어드는 비율.
    private static let small = CATransform3DMakeScale(faceSize / big, faceSize / big, 1)

    private weak var store: AppStore?
    private let intro: LaunchIntro
    private let plan: LaunchIntroMath.Plan
    private(set) var phase = Phase.waiting
    private let cover = CALayer(), holder = CALayer(), face = CALayer()
    /// 회색 아잉이(시작 화면의 그림)와 그 위의 색 있는 아잉이. `color` 는 색을 가리는 틀이고, 그림은 회색의 눈에 맞춰 놓은 `look` 이 갖는다.
    private let still = CALayer(), color = CALayer(), look = CALayer()
    private let fit: LaunchIntroMath.Fit
    /// 시작 화면의 그림과 똑같이 놓은 빈 자리(LaunchScreen.storyboard 와 같은 제약). 픽셀에 맞추는 반올림까지 UIKit 이 똑같이 한다.
    let seat = UIView()
    /// 한가운데를 떠났다. 그 앞까지는 화면 크기가 바뀌면 따라간다.
    private var gone = false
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
        self.store = store; self.plan = plan; self.intro = intro; fit = LaunchIntroMath.fit(intro.picked)
        super.init(frame: .zero)
        intro.stage = self
        accessibilityElementsHidden = true
        backgroundColor = .clear
        seat.isHidden = true; seat.translatesAutoresizingMaskIntoConstraints = false
        addSubview(seat)
        NSLayoutConstraint.activate([seat.widthAnchor.constraint(equalToConstant: Self.big), seat.heightAnchor.constraint(equalToConstant: Self.big),
                                     seat.centerXAnchor.constraint(equalTo: centerXAnchor), seat.centerYAnchor.constraint(equalTo: centerYAnchor)])
        // 시스템 시작 화면과 같은 색, 같은 그림에서 시작한다.
        cover.backgroundColor = UIColor(named: "LaunchBackground")?.cgColor ?? UIColor(CE.bg).cgColor
        layer.addSublayer(cover)
        let whole = CGRect(x: 0, y: 0, width: Self.big, height: Self.big)
        holder.bounds = whole
        layer.addSublayer(holder)
        // 발끝을 붙인 채 늘고 준다.
        face.anchorPoint = CGPoint(x: 0.5, y: 1)
        face.bounds = whole
        face.position = CGPoint(x: Self.big / 2, y: Self.big)
        holder.addSublayer(face)
        for part in [still, color, look] { part.frame = whole }
        for picture in [still, look] { picture.contentsGravity = .resizeAspect; picture.minificationFilter = .trilinear }
        still.contents = LaunchArt.image(LaunchArt.still)
        // 색은 창에 붙어 차오르기 시작할 때부터 보인다.
        color.isHidden = true
        color.addSublayer(look)
        face.addSublayer(still)
        face.addSublayer(color)
        NotificationCenter.default.addObserver(self, selector: #selector(leftForeground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        cover.frame = bounds
        if !gone { holder.position = seat.center }
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { link?.invalidate(); link = nil; return }
        guard link == nil else { return }
        if !intro.quiet { stand() }
        tint()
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
            let placed = store.launchPlaced(head: intro.head != nil)
            // 내용이 놓이기 전에 걷으면 그동안 빈 화면이 보인다. 놓인 바로 다음 프레임에 걷는다.
            if intro.quiet { if placed || now - began >= plan.limit { fade(LaunchIntroMath.quiet) }; return }
            calm.tick(placed: placed, gap: gap, frame: link.duration)
            switch LaunchIntroMath.move(shown: now - began, plan: plan, ready: calm.settled, head: intro.head != nil) {
            case .wait: break
            case .fly: fly(at: now)
            case .fade: fade(plan.flight, grows: true)
            }
        }
    }

    // MARK: 움직임

    private static let steps = 40
    /// `start` 부터 흐른다. 이 프레임의 나머지 일이 길어 늦게 걸려도 때를 맞춰 이어 간다. 0 이면 화면에 올라가는 때부터다.
    private func keyframes(_ path: String, _ duration: Double, from start: CFTimeInterval = 0, _ values: [Any]) -> CAKeyframeAnimation {
        let track = CAKeyframeAnimation(keyPath: path)
        track.beginTime = start
        track.values = values; track.duration = duration; track.calculationMode = .linear
        track.isRemovedOnCompletion = false; track.fillMode = .both
        return track
    }
    private func samples(_ value: (Double) -> Any) -> [Any] { (0...Self.steps).map { value(Double($0) / Double(Self.steps)) } }
    /// 머리의 아잉이는 가만히 있어도 조금 납작하다(LayerMotion.faceScale). 시작 화면의 그림은 그렇지 않으므로 가는 동안(`path`) 그 모양이 된다.
    private static func shape(_ pose: LaunchIntroMath.Pose, path: Double) -> NSValue {
        let rest = LayerMotion.faceScale(0)
        return NSValue(caTransform3D: CATransform3DMakeScale(pose.wide * (1 + (rest.width - 1) * path), pose.tall * (1 + (rest.height - 1) * path), 1))
    }

    /// 창에 붙자마자 건다. 첫 화면(마지막 상태)을 놓기 전에 화면에 올라가야, 그 일이 길어도 아잉이가 먼저 나와 있고 색도 제때 차오른다.
    private func stand() {
        let whole = plan.limit
        CATransaction.begin(); CATransaction.setDisableActions(true)
        face.add(keyframes("transform", whole, samples { Self.shape(LaunchIntroMath.standing($0 * whole), path: 0) }), forKey: Self.key)
        fill()
        CATransaction.commit()
    }
    /// 가림막 두 장이 함께 올라간다: 색은 드러나고, 회색은 색이 덮인 뒤에 지워진다. 물결은 가림막이 옆으로 흘러 생긴다.
    private func fill() {
        guard let picture = LaunchArt.image(LaunchArt.colored(intro.picked)), let veils = LaunchArt.veils else { return }
        look.contents = picture
        look.transform = Self.place(fit, path: 0)
        for (part, veil, start) in [(color, veils.color, CGFloat(0)), (still, veils.grey, -LaunchArt.above)] {
            let mask = CALayer()
            mask.contents = veil
            mask.anchorPoint = .zero
            mask.bounds = CGRect(x: 0, y: 0, width: CGFloat(veil.width) * LaunchArt.grain, height: CGFloat(veil.height) * LaunchArt.grain)
            mask.position = waterline(1, start)
            mask.add(keyframes("position", plan.fill, samples { NSValue(cgPoint: self.waterline($0, start)) }), forKey: Self.key)
            part.mask = mask
        }
        color.isHidden = false
    }
    private func waterline(_ p: Double, _ start: CGFloat) -> CGPoint {
        CGPoint(x: -LaunchArt.beside - LaunchIntroMath.drift * (1 - p), y: LaunchIntroMath.waterline(p, fit: fit) + start)
    }
    /// 다 찼다: 가림막을 걷고 색 있는 아잉이만 남긴다.
    private func filled() { color.mask = nil; still.mask = nil; still.isHidden = !color.isHidden }
    /// 회색의 눈에 맞춘 크기와 자리에서, 날아가는 몫(`path`)만큼 제 크기와 자리로 돌아온다.
    private static func place(_ fit: LaunchIntroMath.Fit, path: Double) -> CATransform3D {
        let left = 1 - path, scale = 1 + (fit.scale - 1) * left
        var place = CATransform3DMakeTranslation(fit.x * left * big, fit.y * left * big, 0)
        place = CATransform3DScale(place, scale, scale, 1)
        return place
    }
    /// 시작 화면의 바탕은 기본 테마(깔끔, 어둡게)의 바탕이다. 그것과 다른 테마나 밝은 화면은 이어받은 뒤 스며든다.
    private func tint() {
        let ground = UIColor(CE.bg).resolvedColor(with: traitCollection).cgColor
        guard cover.backgroundColor != ground else { return }
        let change = CABasicAnimation(keyPath: "backgroundColor")
        change.fromValue = cover.backgroundColor; change.toValue = ground; change.duration = 0.2
        change.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        cover.backgroundColor = ground
        cover.add(change, forKey: Self.key)
        CATransaction.commit()
    }

    private func fly(at now: CFTimeInterval) {
        guard let head = intro.head, let store else { return fade(plan.flight, grows: true) }
        let plan = plan, whole = plan.leave
        gone = true
        leave(.flying, at: now, for: whole, opens: plan.opens)
        #if DEBUG
        LaunchMeter.mark("intro-fly")
        #endif
        let start = LaunchIntroMath.standing(now - began).stretch, from = holder.position, to = convert(head, from: nil), big = Double(Self.big / Self.faceSize), fit = fit
        CATransaction.begin(); CATransaction.setDisableActions(true)
        finishWhenDone()
        filled()
        // 그사이 아잉이를 바꿨거나 걱정하는 얼굴이면, 웅크려서 뛰어오르는 동안 머리에 있을 얼굴로 바뀐다.
        if let other = other(store) {
            let change = CATransition(); change.type = .fade; change.duration = plan.crouch + plan.flight * 0.25
            look.add(change, forKey: Self.key + ".look")
            look.contents = other
        }
        look.transform = CATransform3DIdentity
        look.add(keyframes("transform", whole, from: now, samples { NSValue(caTransform3D: Self.place(fit, path: LaunchIntroMath.path(LaunchIntroMath.flown($0 * whole, plan: plan)))) }), forKey: Self.key)
        holder.position = to
        holder.transform = Self.small
        holder.add(keyframes("position", whole, from: now, samples { let p = LaunchIntroMath.path(LaunchIntroMath.flown($0 * whole, plan: plan)); return NSValue(cgPoint: CGPoint(x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p)) }), forKey: Self.key)
        holder.add(keyframes("transform.scale", whole, from: now, samples { LaunchIntroMath.scale(LaunchIntroMath.flown($0 * whole, plan: plan), from: big) / big }), forKey: Self.key + ".size")
        face.add(keyframes("transform", whole, from: now, samples {
            Self.shape(LaunchIntroMath.Pose(stretch: LaunchIntroMath.leaving($0 * whole, from: start, plan: plan)), path: LaunchIntroMath.path(LaunchIntroMath.flown($0 * whole, plan: plan)))
        }), forKey: Self.key)
        cover.opacity = 0
        cover.add(keyframes("opacity", whole, from: now, samples { LaunchIntroMath.cover($0) }), forKey: Self.key + ".shown")
        CATransaction.commit()
    }

    /// 머리에 보일 그림. 색이 차오른 그림과 같으면 nil.
    private func other(_ store: AppStore) -> CGImage? {
        let name = store.shownCharacter.image(store.secretaryLook.mood)
        return name == intro.picked.image() ? nil : LaunchArt.image(name)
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
        guard !intro.quiet, let head = intro.head, let store else { return fade(0.1) }
        let to = convert(head, from: nil), place = holder.presentation() ?? holder, body = face.presentation() ?? face, shade = cover.presentation() ?? cover
        func ease(_ layer: CALayer, _ path: String, _ key: String, from: Any, to: Any) {
            let change = CABasicAnimation(keyPath: path)
            change.fromValue = from; change.toValue = to; change.duration = duration
            change.timingFunction = CAMediaTimingFunction(name: .easeOut); change.isRemovedOnCompletion = false; change.fillMode = .both
            layer.add(change, forKey: key)
        }
        let start = (position: place.position, size: place.transform, body: body.transform, shade: shade.opacity)
        gone = true
        leave(.flying, at: now, for: duration, opens: duration * 0.5)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        finishWhenDone()
        // 덜 찼으면 남은 색이 가는 동안 마저 찬다.
        let level = began > 0 ? min(1, (now - began) / plan.fill) : 0
        for (part, start) in [(color, CGFloat(0)), (still, -LaunchArt.above)] {
            guard let mask = part.mask else { continue }
            ease(mask, "position", Self.key, from: NSValue(cgPoint: waterline(level, start)), to: NSValue(cgPoint: waterline(1, start)))
        }
        ease(look, "transform", Self.key, from: NSValue(caTransform3D: (look.presentation() ?? look).transform), to: NSValue(caTransform3D: CATransform3DIdentity))
        look.transform = CATransform3DIdentity
        if let other = other(store) { look.contents = other }
        holder.position = to; holder.transform = Self.small; cover.opacity = 0
        ease(holder, "position", Self.key, from: NSValue(cgPoint: start.position), to: NSValue(cgPoint: to))
        ease(holder, "transform", Self.key + ".size", from: NSValue(caTransform3D: start.size), to: NSValue(caTransform3D: Self.small))
        ease(face, "transform", Self.key, from: NSValue(caTransform3D: start.body), to: Self.shape(LaunchIntroMath.Pose(), path: 1))
        ease(cover, "opacity", Self.key + ".shown", from: start.shade, to: 0)
        CATransaction.commit()
    }

    /// 날아갈 자리가 없거나 서둘러 들어갈 때: 제자리에서 옅어진다. 머리가 없는 화면에 들어갈 때만 살짝 커진다(`grows`).
    private func fade(_ duration: Double, grows: Bool = false) {
        guard phase != .fading else { return }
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
        if grows {
            let grow = CABasicAnimation(keyPath: "transform.scale")
            grow.fromValue = 1; grow.toValue = 1.06; grow.duration = duration
            grow.timingFunction = CAMediaTimingFunction(name: .easeOut); grow.isRemovedOnCompletion = false; grow.fillMode = .both
            holder.add(grow, forKey: Self.key + ".size")
        }
        CATransaction.commit()
    }

    /// 알림·위젯·링크로 들어왔다. 아직 떠나지 않았으면 내용이 놓이는 대로 tick 이 걷고, 날아가는 중이면 바로 걷는다.
    fileprivate func cut() { if phase == .flying { fade(LaunchIntroMath.quiet) } }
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
    /// 시작 화면의 그림. LaunchScreen.storyboard 와 같은 파일이고 화면의 픽셀에 꼭 맞는 크기다.
    static let still = "LaunchAing"
    /// 차오를 그림. 기본 아잉이는 시작 화면과 같은 크기로 따로 둔 것을 쓴다(회색보다 흐려 보이지 않게).
    static func colored(_ character: SecretaryCharacter) -> String { character == .aing ? "LaunchAingColor" : character.image() }
    private static let ready = OSAllocatedUnfairLock<[String: CGImage]>(initialState: [:])

    /// 앱이 켜지자마자. 첫 프레임에 그릴 그림과 날아갈 아잉이의 그림을 풀고, 대화에 쓸 글꼴을 불러 둔다.
    static func warm() {
        guard ahead else { return }
        let picked = LaunchIntro.remembered()
        Task.detached(priority: .userInitiated) {
            _ = load(still)
            _ = load(colored(picked))
        }
        Task.detached(priority: .userInitiated) { _ = veils }
        Task.detached(priority: .userInitiated) { LaunchText.fonts() }
    }
    static func image(_ name: String) -> CGImage? { ready.withLock { $0[name] } ?? load(name) }

    private static func load(_ name: String) -> CGImage? {
        guard let image = UIImage(named: name) else { return nil }
        guard let plain = (image.preparingForDisplay() ?? image).cgImage else { return nil }
        let made = glowing.contains(name) ? feathered(plain) ?? plain : plain
        return ready.withLock { kept in
            if let first = kept[name] { return first }
            kept[name] = made
            return made
        }
    }

    // MARK: 가림막

    /// 가림막은 부드러운 띠뿐이라 이만큼(pt) 성기게 그려 늘려 쓴다.
    static let grain: CGFloat = 2
    /// 회색 가림막이 경계 위로 덮는 높이와, 두 가림막이 아잉이 양옆으로 넘치는 너비(금색의 빛, 빼빼로의 상자까지).
    static let above: CGFloat = 240, beside: CGFloat = 40
    /// 아잉이의 색을 드러내는 것과 회색을 지우는 것. 경계 아래로는 발끝이 다 덮이고도 남는다.
    static let veils: (color: CGImage, grey: CGImage)? = {
        let width = LaunchIntroMath.big + 2 * beside + LaunchIntroMath.drift, edge = 2 * LaunchIntroMath.wave + LaunchIntroMath.band
        guard let color = veil(width, 340, { LaunchIntroMath.veil(x: $0, y: $1).color }),
              let grey = veil(width, above + edge + LaunchIntroMath.clear + 2 * grain, { LaunchIntroMath.veil(x: $0, y: $1 - above).grey }) else { return nil }
        return (color, grey)
    }()
    private static func veil(_ width: CGFloat, _ height: CGFloat, _ alpha: (CGFloat, CGFloat) -> Double) -> CGImage? {
        let columns = Int((width / grain).rounded(.up)), rows = Int((height / grain).rounded(.up))
        var bytes = [UInt8](); bytes.reserveCapacity(columns * rows * 4)
        for row in 0..<rows {
            for column in 0..<columns {
                let value = UInt8((alpha((CGFloat(column) + 0.5) * grain, (CGFloat(row) + 0.5) * grain) * 255).rounded())
                for _ in 0..<4 { bytes.append(value) }
            }
        }
        guard let data = CGDataProvider(data: Data(bytes) as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGImage(width: columns, height: rows, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: columns * 4, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }

    /// 스스로 빛나는 아잉이. 빛이 그림의 네모난 끝까지 번져 있어, 크게 보이면 끝이 잘려 보인다.
    private static let glowing: Set<String> = [SecretaryCharacter.gold.image(), SecretaryCharacter.rainbow.image()]
    /// 빛의 바깥쪽을 둥글게 옅어지게 한다. 한 번만 만든다.
    private static func feathered(_ image: CGImage) -> CGImage? {
        let side = image.width
        guard image.height == side, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let data = context.data else { return nil }
        let bytes = data.bindMemory(to: UInt8.self, capacity: side * side * 4), half = Double(side) / 2
        let cubes = (0..<side).map { let u = abs(Double($0) + 0.5 - half) / half; return u * u * u }
        for row in 0..<side {
            for column in 0..<side where cubes[row] + cubes[column] > 0.512 {
                let u = min(1, (cbrt(cubes[row] + cubes[column]) - 0.8) / 0.2), keep = 1 - u * u * (3 - 2 * u), at = (row * side + column) * 4
                for part in at..<(at + 4) { bytes[part] = UInt8(Double(bytes[part]) * keep) }
            }
        }
        return context.makeImage()
    }
}
#endif
