#if os(iOS)
import SwiftUI
import os

// MARK: - 0.4.0 아잉이 자리에서 퍼지는 전환(iPhone 비서 틀)
//
// 머리의 아잉이를 누르면 아래에서 시트가 올라오는 것이 아니라 그 자리에서 화면이 퍼지며 펼쳐진다. 뒤로가기로 나간다.
// 위에 얹은 화면 한 장을 원으로 잘라 보이고, 아잉이 한 장이 머리에서 큰 자리로 옮겨 간다. 진행값 p 하나에서 모두 나오므로 어긋날 것이 없고,
// 여는 중에 닫아도 지금 자리에서 거꾸로 간다. 움직이는 동안 바뀌는 것은 배율·자리·투명도뿐이다(높이와 글자는 처음부터 다 놓여 있다).

/// 머리 아잉이의 자리(화면 좌표). 관찰되지 않는 상자라 머리가 움직여도 화면이 다시 계산되지 않는다. 머리가 없으면 nil.
@MainActor final class AingStageAnchor { var center: CGPoint? }

private struct AingStageLiftedKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// 머리의 아잉이가 자리를 떠나 떠 있다. 머리는 그동안 제 아잉이를 감춘다.
    var aingStageLifted: Bool {
        get { self[AingStageLiftedKey.self] }
        set { self[AingStageLiftedKey.self] = newValue }
    }
}

struct AingStageHost: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    let anchor: AingStageAnchor
    let space: Namespace.ID
    /// 0 머리, 1 다 펼침.
    @State private var progress: CGFloat = 0
    /// 여는 순간부터 다 닫힐 때까지만 그린다.
    @State private var shown = false
    /// 원·이동 없이 투명도만(동작 줄이기, 머리가 없을 때, 위의 시트와 함께 닫힐 때).
    @State private var fades = false
    @State private var start: CGPoint?
    /// 다 열렸다. 왼쪽 끝 밀기는 이때만 받는다(움직이는 중에 잡으면 화면이 튄다).
    @State private var settled = false
    @State private var dragging = false
    /// 끼어든 앞 움직임의 '끝났다'를 거른다.
    @State private var turn = 0

    func body(content: Content) -> some View {
        content
            .environment(\.ceCovered, shown)
            .environment(\.aingStageLifted, shown && !fades)
            .allowsHitTesting(!shown)
            .accessibilityHidden(shown)
            .overlay { if shown { stage.transition(.identity) } }
            .sensoryFeedback(trigger: router.aingStagePhase) { _, phase in phase == .open ? .impact(weight: .light) : nil }
            .onAppear { router.aingStageAttached = true }
            .onDisappear { router.aingStageAttached = false; reset(); router.closeAingStage(.now) }
            .onChange(of: router.aingStagePhase, initial: true) { _, phase in
                switch phase {
                case .closed: reset()
                case .open: open()
                case .shrinking: close(fading: false)
                case .fading: close(fading: true)
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase != .active, dragging { dragging = false; progress = 1 }
            }
    }

    private var stage: some View {
        GeometryReader { safe in
            let insets = safe.safeAreaInsets
            GeometryReader { full in
                let origin = full.frame(in: .global).origin
                // 자판이 내려가는 동안에는 아래 여백에 자판 높이가 들어 있다.
                let layout = AingStageLayout(size: full.size, top: insets.top, bottom: min(insets.bottom, 40), largeText: typeSize.isAccessibilitySize)
                let head = start.map { CGPoint(x: $0.x - origin.x, y: $0.y - origin.y) }
                AingStageCanvas(progress: progress, fades: fades, start: head ?? layout.center,
                                layout: layout, space: space, close: { router.closeAingStage() }) {
                    if settled { AingStageEdge(moved: { drag($0, width: full.size.width) }, ended: { drop($0, width: full.size.width) }) }
                }
                .overlay {
                    // 닫히는 동안에도 머리를 다시 누르면 지금 자리에서 도로 펼쳐진다. 나머지는 다 닫힐 때까지 받지 않는다:
                    // 뒤로가기나 줄을 두 번 누르면 둘째 것이 뒤 화면의 메뉴나 결재 단추에 떨어진다.
                    if let head, router.aingStagePhase != .open {
                        Color.clear.frame(width: 160, height: 84).contentShape(Rectangle())
                            .onTapGesture { router.openAingStage() }
                            .position(x: head.x, y: head.y + 12)
                            .accessibilityHidden(true)
                    }
                }
                // p = 0 으로 한 번 놓인 다음에 움직인다.
                .onAppear { expand() }
            }
            .ignoresSafeArea()
        }
    }

    private func open() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        // 닫히던 중이면 지금 자리에서 되돌아간다.
        guard !shown else { expand(); return }
        start = anchor.center
        fades = reduceMotion || router.aingStage?.entry == .fade || anchor.center == nil
        progress = 0
        shown = true
    }

    private func expand() {
        turn &+= 1
        let mine = turn
        #if DEBUG
        if let hold = LaunchOptions.stageHold { progress = hold; return }
        AingStageMeter.shared.begin("open")
        #endif
        withAnimation(fades ? .easeOut(duration: 0.18) : .spring(duration: 0.42, bounce: 0)) { progress = 1 } completion: {
            guard mine == turn else { return }
            #if DEBUG
            AingStageMeter.shared.end()
            #endif
            settled = true
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
    }

    private func close(fading: Bool) {
        guard shown else { router.finishAingStage(); return }
        turn &+= 1
        let mine = turn, fade = fading || reduceMotion || anchor.center == nil
        settled = false
        fades = fade
        if !fade { start = anchor.center }
        let curve: Animation = fade ? .easeOut(duration: 0.18) : .spring(duration: dragging ? 0.34 : 0.36, bounce: 0)
        dragging = false
        #if DEBUG
        AingStageMeter.shared.begin("close")
        #endif
        withAnimation(curve) { progress = 0 } completion: {
            guard mine == turn else { return }
            #if DEBUG
            AingStageMeter.shared.end()
            #endif
            // 같은 프레임에 이 화면이 사라지고 머리의 아잉이가 제자리에 다시 보인다.
            reset()
            router.finishAingStage()
        }
    }

    private func reset() {
        guard shown else { return }
        turn &+= 1
        shown = false; settled = false; dragging = false; fades = false
        progress = 0
    }

    private func drag(_ moved: CGFloat, width: CGFloat) {
        guard settled else { return }
        dragging = true
        // 손을 놓을 때의 스프링이 손가락의 빠르기를 이어받는다.
        var transaction = Transaction()
        transaction.tracksVelocity = true
        withTransaction(transaction) { progress = AingStageMath.closing(moved: moved, width: width) }
    }

    /// `projected` 가 nil 이면 시스템이 손짓을 끊은 것이다.
    private func drop(_ projected: CGFloat?, width: CGFloat) {
        guard dragging else { return }
        if let projected, AingStageMath.closes(projected: projected, width: width) { router.closeAingStage(); return }
        dragging = false
        withAnimation(.spring(duration: 0.34, bounce: 0)) { progress = 1 }
    }
}

/// 화면 왼쪽 22pt 의 띠. 밀면 머리로 오므라든다. 띠가 따로 있어 목록의 스크롤과 다투지 않는다.
private struct AingStageEdge: View {
    let moved: (CGFloat) -> Void
    let ended: (CGFloat?) -> Void
    /// 이번 손짓이 가로로 시작했나. 처음 움직인 쪽으로 한 번만 정한다.
    @State private var sideways: Bool?
    @GestureState private var touching = false

    var body: some View {
        Color.clear.frame(width: 22).frame(maxHeight: .infinity).contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 8, coordinateSpace: .global)
                    .updating($touching) { _, touching, _ in touching = true }
                    .onChanged { value in
                        if sideways == nil { sideways = value.translation.width > abs(value.translation.height) }
                        if sideways == true { moved(value.translation.width) }
                    }
                    .onEnded { value in
                        if sideways == true { ended(value.translation.width + value.velocity.width * 0.2) }
                        sideways = nil
                    }
            )
            .onChange(of: touching) { _, touching in
                guard !touching, let was = sideways else { return }
                sideways = nil
                if was { ended(nil) }
            }
            .accessibilityHidden(true)
    }
}

/// p 하나로 그리는 화면. `Animatable` 이라 움직이는 동안 매 프레임 지금 p 로 이 몸체만 다시 셈한다.
private struct AingStageCanvas<Edge: View>: View, Animatable {
    @Environment(AppStore.self) private var store
    var progress: CGFloat
    let fades: Bool
    /// 머리 아잉이의 중심. 여기서 퍼진다.
    let start: CGPoint
    let layout: AingStageLayout
    let space: Namespace.ID
    let close: () -> Void
    @ViewBuilder let edge: Edge

    nonisolated var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        let p = fades ? 1 : AingStageMath.trimmed(progress)
        let reach = AingStageMath.reach(center: start, in: layout.size)
        // 머리에 거의 닿으면 옅어진다: 원이 덮고 있던 상태 글의 윗부분이 끝에 툭 나타나지 않게.
        let near = fades ? 1 : AingStageMath.ramp(p, 0, 0.05)
        return ZStack(alignment: .topLeading) {
            if !fades {
                // 원과 뒤가 같은 바탕색이라 뒤를 어둡게 해야 가장자리가 보인다. 가장자리는 선이 아니라 바깥으로 스러지는 캐릭터의 빛이다.
                Color.black.opacity(0.45 * p)
                AingStageRim(tint: (store.secretaryCharacter ?? .aing).glow, reach: reach)
                    .scaleEffect(AingStageMath.scale(p, reach: reach)).position(start)
                    .opacity(near)
            }
            ZStack(alignment: .top) {
                CE.bg
                SecretaryGlow(character: store.secretaryCharacter ?? .aing)
                    .frame(width: 580, height: 500).position(x: layout.center.x, y: layout.center.y + 34)
                AingStageView(layout: layout, progress: p, space: space)
            }
            .mask { hole(p, reach: reach) }
            .opacity(near)
            edge
            AingStageHero(layout: layout, start: start, progress: p)
            // 유리는 움직이는 동안 거의 그리지 않는다: 끝날 무렵에만 만든다.
            if p > 0.75 {
                let shown = AingStageMath.ramp(p, 0.75, 1)
                back.scaleEffect(AingStageMath.between(0.9, 1, shown)).opacity(shown)
                    .padding(.leading, 16).padding(.top, layout.top).transition(.identity)
            }
        }
        .opacity(fades ? progress : 1)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
    }

    /// 다 펼쳐지면 자르지 않는다(가만히 있을 때 값이 들지 않게). 도형만 바뀌고 안쪽 화면은 그대로다.
    @ViewBuilder private func hole(_ p: CGFloat, reach: CGFloat) -> some View {
        if p >= 1 { Rectangle() } else { circle(reach, scale: AingStageMath.scale(p, reach: reach)) }
    }

    /// 다 큰 원을 한 번 놓고 배율만 바꾼다.
    private func circle(_ reach: CGFloat, scale: CGFloat) -> some View {
        Circle().frame(width: reach * 2, height: reach * 2).scaleEffect(scale).position(start)
    }

    /// 머리의 메뉴 단추와 같은 자리.
    private var back: some View {
        Button(action: close) { Image(systemName: "chevron.left") }
            .font(.system(size: 17, weight: .medium)).foregroundStyle(CE.ink)
            .buttonStyle(SecretaryRoundButtonStyle())
            .accessibilityLabel("뒤로")
            .accessibilitySortPriority(2)
    }
}

/// 머리에서 큰 자리로 옮겨 가는 아잉이. 다 펼쳐지면 캐릭터를 바꾸는 단추다. 처음부터 큰 크기로 놓고 배율과 자리만 바꾼다. 원 밖에 있어 잘리지 않는다.
private struct AingStageHero: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let layout: AingStageLayout
    let start: CGPoint
    let progress: CGFloat

    var body: some View {
        let small = AingStageMath.seed * 2 / layout.disc, away = 1 - progress
        // 옛 서버나 연결이 끊긴 동안에는 바꿀 수 없다.
        let changes = store.serverSecretaryCharacters && (store.isDemo || store.connectionStatus == .connected)
        Button { if let id = store.selectedProjectID { router.secretaryCharacter = SecretaryCharacterSelection(projectID: id) } } label: {
            ZStack {
                // 머리의 유리 원이 그대로 커진다. 테두리는 줄여 그려도 머리에서와 같은 1pt 로 보이게 굵은 것과 겹쳐 바꾼다.
                ZStack {
                    SecretaryOrb(character: store.secretaryCharacter ?? .aing, size: layout.disc, rimmed: false)
                    SecretaryOrbRim(size: layout.disc, width: 1 / small).opacity(away)
                    SecretaryOrbRim(size: layout.disc).opacity(progress)
                    AingStageFigure(size: layout.avatar).offset(y: -layout.disc * SecretaryOrbAvatar.lift)
                }
                .scaleEffect(AingStageMath.between(small, 1, progress))
                .offset(x: (start.x - layout.center.x) * away, y: (start.y - layout.center.y) * away)
                AingStagePlate(changes: changes, height: layout.plate)
                    .offset(y: layout.disc / 2 + layout.hang - layout.plate / 2)
                    .opacity(AingStageMath.ramp(progress, 0.7, 1))
            }
            .frame(width: layout.disc, height: layout.disc)
            // 원 아래로 나온 이름표도 눌린다.
            .contentShape(Rectangle().inset(by: -layout.hang))
        }
        .buttonStyle(AingStageHeroStyle())
        .allowsHitTesting(changes && progress >= 1)
        .accessibilityLabel("캐릭터 바꾸기")
        .accessibilityHidden(!changes)
        .accessibilitySortPriority(1)
        .position(layout.center)
    }
}

/// 원 아래에 겹치는 이름표. 바꿀 수 있을 때만 화살표가 붙는다.
private struct AingStagePlate: View {
    let changes: Bool
    let height: CGFloat
    var body: some View {
        HStack(spacing: 4) {
            Text(SecretaryCharacter.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(CE.ink)
            if changes { Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).foregroundStyle(CE.ink2) }
        }
        .lineLimit(1).fixedSize()
        .padding(.horizontal, 13)
        .frame(height: height)
        .background {
            Capsule().fill(CE.plateRaisedSolid).shadow(color: .black.opacity(CE.style.dark ? 0.32 : 0.10), radius: 7, y: 3)
            Capsule().strokeBorder(CE.wash.opacity(0.14), lineWidth: 0.75)
        }
    }
}

/// 퍼지는 원의 가장자리에서 바깥으로 스러지는 빛. 다 큰 크기로 한 번 놓고 배율만 바꾼다.
private struct AingStageRim: View {
    let tint: Color
    let reach: CGFloat
    var body: some View {
        let outer = reach * 1.12
        Circle()
            .fill(RadialGradient(stops: [.init(color: tint.opacity(0.34), location: 0), .init(color: tint.opacity(0.34), location: 1 / 1.12),
                                         .init(color: tint.opacity(0.10), location: 0.945), .init(color: tint.opacity(0), location: 1)],
                                 center: .center, startRadius: 0, endRadius: outer))
            .frame(width: outer * 2, height: outer * 2)
    }
}

private struct AingStageHeroStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.spring(duration: 0.25, bounce: 0.3), value: configuration.isPressed)
    }
}

/// 지금 표정의 아잉이. 크기만 받으므로 움직이는 동안 다시 셈하지 않는다.
private struct AingStageFigure: View {
    @Environment(AppStore.self) private var store
    let size: CGFloat
    var body: some View {
        let look = store.secretaryLook
        SecretaryAvatar(character: store.secretaryCharacter ?? .aing, mood: look.mood, size: size, lively: look.lively)
    }
}

#if DEBUG
/// 움직임을 재는 장치(`--stage-cycle`). 한 번 움직일 때마다 프레임 수·가장 긴 간격·끊긴 몫과 쓸 수 있는 메모리를 남기고,
/// Instruments 에는 'aing-stage' 구간으로 보인다. 앱의 주 스레드가 늦은 것만 재므로 그리기 쪽의 끊김은 Animation Hitches 로 본다.
@MainActor private final class AingStageMeter: NSObject {
    static let shared = AingStageMeter()
    private let signposter = OSSignposter(subsystem: "IAMCEO", category: .pointsOfInterest)
    private var interval: OSSignpostIntervalState?
    private var link: CADisplayLink?
    private var name = "", last: CFTimeInterval = 0, began: CFTimeInterval = 0, longest: CFTimeInterval = 0, late: CFTimeInterval = 0, frames = 0

    func begin(_ name: String) {
        guard LaunchOptions.stageCycle != nil else { return }
        end()
        self.name = name; last = 0; began = 0; longest = 0; late = 0; frames = 0
        interval = signposter.beginInterval("aing-stage")
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func tick(_ link: CADisplayLink) {
        if last > 0 {
            let gap = link.timestamp - last
            longest = max(longest, gap); late += max(0, gap - link.duration * 1.5); frames += 1
        } else { began = link.timestamp }
        last = link.timestamp
    }

    func end() {
        guard let interval else { return }
        signposter.endInterval("aing-stage", interval)
        self.interval = nil; link?.invalidate(); link = nil
        let time = max(last - began, 0.001)
        NSLog("[STAGE] %@ frames=%d time=%.3fs longest=%.1fms late=%.2fms/s free=%.1fMB",
              name, frames, time, longest * 1000, late * 1000 / time, Double(os_proc_available_memory()) / 1_048_576)
    }
}
#endif
#endif
