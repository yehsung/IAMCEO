#if os(iOS)
import SwiftUI
import os

// MARK: - 0.4.0 아잉이 자리에서 퍼지는 전환(iPhone 비서 틀)
//
// 머리의 아잉이를 누르면 아래에서 시트가 올라오는 것이 아니라 그 자리에서 화면이 퍼지며 펼쳐진다. 뒤로가기로 나간다.
// 머리의 원이 둥근 카드로 커지며 화면이 되고, 안의 이름과 목록도 카드와 같은 배율로 함께 커진다. 아잉이 한 장은 머리에서 큰 자리로 옮겨 간다. 여는 중에 닫아도 지금 자리에서 거꾸로 간다.
// 0.5.0: 움직이는 동안 할 일을 줄인다. 매 프레임 이 화면의 몸체를 다시 셈하던 것(Animatable 뷰)을 없애고 배율·자리·투명도와 자르는 도형만 바꾼다.
// 목록은 떠나기 전에 다 만들어 두고, 뒤 화면에 '덮였다'고 알리는 일은 다 멎은 뒤에 한다. 화면보다 큰 그림도 만들지 않는다.
// 그래도 주 스레드가 오래 붙들리면 함께 멈춘다(재 봄). 퍼지는 동안 무거운 일을 새로 시작하지 않아야 한다.

/// 머리의 아잉이. 자리는 관찰되지 않아 머리가 움직여도 화면이 다시 계산되지 않는다. 머리가 없으면 nil.
@MainActor @Observable final class AingStageAnchor {
    @ObservationIgnored var center: CGPoint?
    /// 머리의 아잉이가 자리를 떠나 떠 있다. 그동안 머리만 제 아잉이를 감춘다(환경 값으로 두면 대화까지 모두 다시 살핀다).
    var lifted = false
}

/// 따로 움직이는 값들. 이름과 목록은 카드가 커지기 시작하면 곧 나타나고, 닫힐 때는 카드가 작아진 다음에 옅어진다.
struct AingStageState: Equatable {
    /// 0 머리, 1 다 펼침. 원, 어두워지는 뒤, 아잉이의 자리와 크기.
    var reveal: CGFloat
    /// 머리에 거의 닿으면 옅어진다: 원이 덮고 있던 상태 글의 윗부분이 끝에 툭 나타나지 않게.
    var skin: CGFloat
    /// 이름과 구분 단추 / 목록 / 뒤로가기와 연필.
    var name: CGFloat, list: CGFloat, chrome: CGFloat

    static let open = AingStageState(1), closed = AingStageState(0)
    /// 투명도 0 인 뷰는 화면에서 빠졌다가 처음 보일 때 새로 만들어진다. 목록이 그러면 퍼지는 도중에 한 번(30~50ms) 멈칫한다.
    /// 떠 있는 동안에는 이만큼을 남겨 떠나기 전에 다 만들어지게 한다. 눈에는 보이지 않는다.
    static func kept(_ opacity: CGFloat) -> CGFloat { max(0.012, opacity) }
    /// 손가락을 따라가거나 중간에 멈춰 찍을 때: 펼친 정도 하나에서 모두 나온다.
    init(_ p: CGFloat) {
        reveal = p; skin = AingStageMath.ramp(p, 0, 0.05)
        name = AingStageMath.ramp(p, 0.06, 0.3); list = AingStageMath.ramp(p, 0.1, 0.36); chrome = AingStageMath.ramp(p, 0.75, 1)
    }
}

struct AingStageHost: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.ceCovered) private var covered
    let anchor: AingStageAnchor
    let space: Namespace.ID
    @State private var state = AingStageState.closed
    /// 출렁임(AingJelly)과, 이름·목록이 조금 늦게 따라오는 만큼(pt).
    @State private var jelly = AingJellyState()
    @State private var nameLag: CGFloat = 0
    @State private var listLag: CGFloat = 0
    /// 여는 순간부터 다 닫힐 때까지만 그린다.
    @State private var shown = false
    /// 원·이동 없이 투명도만(동작 줄이기, 머리가 없을 때, 위의 시트와 함께 닫힐 때).
    @State private var fades = false
    @State private var start: CGPoint?
    /// 다 열렸다. 왼쪽 끝 밀기는 이때만 받는다(움직이는 중에 잡으면 화면이 튄다).
    @State private var settled = false
    /// 출렁임까지 끝났다. 덮인 뒤 화면을 이때 멈춘다: 여는 순간에 알리면 대화가 모두 다시 셈해져 첫걸음이 늦다.
    @State private var rested = false
    @State private var dragging = false
    /// 끼어든 앞 움직임의 '끝났다'를 거른다.
    @State private var turn = 0

    func body(content: Content) -> some View {
        content
            .environment(\.ceCovered, covered || rested)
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
                if phase != .active, dragging { dragging = false; state = .open }
            }
            .task(id: settled) {
                guard settled else { return }
                do { try await Task.sleep(for: .seconds(AingJelly.length - 0.2)) } catch { return }
                rested = true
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
                AingStageCanvas(state: state, jelly: jelly, nameLag: nameLag, listLag: listLag, fades: fades, settled: settled, start: head ?? layout.center,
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
                // 다 놓인 화면이 한 번 그려진 다음에 움직인다. 같은 프레임에 시작하면 화면을 만드느라 늦은 만큼 첫걸음이 건너뛴다.
                .onAppear { let mine = turn; CEMotion.afterDrawing { if mine == turn, router.aingStagePhase == .open { expand() } } }
            }
            .ignoresSafeArea()
        }
    }

    private func open() {
        #if DEBUG
        AingStageMeter.shared.ask()
        #endif
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        // 닫히던 중이면 지금 자리에서 되돌아간다.
        guard !shown else { expand(); return }
        start = anchor.center
        fades = reduceMotion || router.aingStage?.entry == .fade || anchor.center == nil
        state = .closed
        jelly = AingJellyState(); nameLag = fades ? 0 : 14; listLag = fades ? 0 : 22
        anchor.lifted = !fades
        shown = true
    }

    private func expand() {
        turn &+= 1
        let mine = turn
        #if DEBUG
        if let hold = LaunchOptions.stageHold { state = AingStageState(hold); nameLag = 0; listLag = 0; return }
        AingStageMeter.shared.begin("open")
        #endif
        withAnimation(fades ? CEMotion.stageFade : CEMotion.stageOpen) { state.reveal = 1 } completion: {
            guard mine == turn else { return }
            #if DEBUG
            AingStageMeter.shared.end()
            #endif
            settled = true
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
        guard !fades else { state = .open; return }
        withAnimation(CEMotion.stageSkinIn) { state.skin = 1 }
        withAnimation(CEMotion.stageInkIn) { state.name = 1; state.list = 1 }
        withAnimation(CEMotion.stageFade.delay(0.2)) { state.chrome = 1 }
        withAnimation(CEMotion.stageNameLag) { nameLag = 0 }
        withAnimation(CEMotion.stageListLag) { listLag = 0 }
        guard jelly != AingJellyState() else { withAnimation(CEMotion.stageJelly) { jelly.time = AingJelly.length }; return }
        // 닫히다가 도로 열리면 하던 출렁임이 다 잦아든 다음, 세기를 줄여 처음부터 한 번 더 한다. 닿을 때 눌린다.
        Task {
            try? await Task.sleep(for: .seconds(AingJelly.settles))
            guard mine == turn else { return }
            // 세기도 때도 0 인 자세(가만히 선 모습)에서 시작하므로 모양이 튀지 않는다.
            jelly = AingJellyState(time: 0, amount: AingJelly.again)
            CEMotion.afterDrawing { if mine == turn { withAnimation(CEMotion.stageJelly) { jelly.time = AingJelly.length } } }
        }
    }

    private func close(fading: Bool) {
        guard shown else { router.finishAingStage(); return }
        #if DEBUG
        AingStageMeter.shared.ask()
        #endif
        turn &+= 1
        let mine = turn, fade = fading || reduceMotion || anchor.center == nil
        settled = false
        fades = fade
        if fade { anchor.lifted = false } else { start = anchor.center; anchor.lifted = true }
        let curve: Animation = fade ? CEMotion.stageFade : dragging ? CEMotion.stageDrop : CEMotion.stageClose
        dragging = false
        #if DEBUG
        AingStageMeter.shared.begin("close")
        #endif
        withAnimation(curve) { state.reveal = 0 } completion: {
            guard mine == turn else { return }
            #if DEBUG
            AingStageMeter.shared.end()
            #endif
            // 같은 프레임에 이 화면이 사라지고 머리의 아잉이가 제자리에 다시 보인다.
            reset()
            router.finishAingStage()
        }
        guard !fade else { return }
        withAnimation(CEMotion.fade) { state.chrome = 0; jelly.amount = 0 }
        withAnimation(CEMotion.stageInkOut) { state.name = 0; state.list = 0 }
        withAnimation(CEMotion.stageSkinOut) { state.skin = 0 }
    }

    private func reset() {
        guard shown else { return }
        turn &+= 1
        shown = false; settled = false; rested = false; dragging = false; fades = false
        state = .closed; jelly = AingJellyState(); nameLag = 0; listLag = 0
        anchor.lifted = false
    }

    private func drag(_ moved: CGFloat, width: CGFloat) {
        guard settled else { return }
        dragging = true
        // 손을 놓을 때의 스프링이 손가락의 빠르기를 이어받는다.
        var transaction = Transaction()
        transaction.tracksVelocity = true
        withTransaction(transaction) { state = AingStageState(AingStageMath.closing(moved: moved, width: width)) }
    }

    /// `projected` 가 nil 이면 시스템이 손짓을 끊은 것이다.
    private func drop(_ projected: CGFloat?, width: CGFloat) {
        guard dragging else { return }
        if let projected, AingStageMath.closes(projected: projected, width: width) { router.closeAingStage(); return }
        dragging = false
        withAnimation(CEMotion.stageDrop) { state = .open }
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

/// 커지는 카드. 머리의 원에서 시작해 화면이 된다. 다 펼쳐지면 자르지 않는 것과 같다(네모). 도형은 매 프레임 부르므로 가볍게 둔다.
struct AingStageHole: Shape {
    var progress: CGFloat
    let start: CGPoint
    var animatableData: CGFloat { get { progress } set { progress = newValue } }
    func path(in rect: CGRect) -> Path {
        let p = AingStageMath.trimmed(progress)
        guard p < 1 else { return Path(rect) }
        return Path(roundedRect: AingStageMath.card(p, start: start, in: rect.size), cornerRadius: AingStageMath.corner(p), style: .continuous)
    }
}

/// 카드 안의 글. 카드의 너비와 같은 배율로, 늘 아잉이 원 바로 아래에서 시작한다. 그리는 자리만 바꿔 배치는 처음부터 끝난 값이다.
struct AingStageUnfold: GeometryEffect {
    var progress: CGFloat
    let start: CGPoint
    let layout: AingStageLayout
    var animatableData: CGFloat { get { progress } set { progress = newValue } }
    func effectValue(size: CGSize) -> ProjectionTransform {
        let p = AingStageMath.trimmed(progress)
        guard p < 1, layout.size.width > 0 else { return ProjectionTransform() }
        let scale = AingStageMath.card(p, start: start, in: layout.size).width / layout.size.width
        let x = AingStageMath.between(start.x, layout.center.x, p)
        let under = AingStageMath.between(start.y + AingStageMath.seed, layout.under, p)
        return ProjectionTransform(CGAffineTransform(translationX: x, y: under).scaledBy(x: scale, y: scale).translatedBy(x: -layout.center.x, y: -layout.under))
    }
}

/// 가운데를 기준으로 `small` 배에서 `large` 배로 커지며 `shift` 만큼 떨어진 곳에서 제자리로 온다.
struct AingStageFlight: GeometryEffect {
    var progress: CGFloat
    let small: CGFloat
    var large: CGFloat = 1
    var shift: CGSize = .zero
    var animatableData: CGFloat { get { progress } set { progress = newValue } }
    func effectValue(size: CGSize) -> ProjectionTransform {
        let p = AingStageMath.trimmed(progress), scale = AingStageMath.between(small, large, p)
        return ProjectionTransform(CGAffineTransform(translationX: size.width / 2 + shift.width * (1 - p), y: size.height / 2 + shift.height * (1 - p))
            .scaledBy(x: scale, y: scale).translatedBy(x: -size.width / 2, y: -size.height / 2))
    }
}

/// 출렁임의 때(초)와 세기. 닫을 때는 세기만 줄여 어느 때에 끼어들어도 이어진다.
struct AingJellyState: Equatable { var time: Double = 0; var amount: Double = 1 }

/// 발끝을 붙인 채 눌리고 늘어난다. 원과 아잉이에만 건다(글자에는 걸지 않는다).
struct AingJellyEffect: GeometryEffect {
    var state: AingJellyState
    let strength: CGFloat
    var trail = 0.0
    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(state.time, state.amount) }
        set { state = AingJellyState(time: newValue.first, amount: newValue.second) }
    }
    func effectValue(size: CGSize) -> ProjectionTransform {
        let squash = AingJelly.squash(AingJelly.wave(state.time - trail) * state.amount * strength)
        return ProjectionTransform(CGAffineTransform(translationX: size.width / 2, y: size.height).scaledBy(x: squash.width, y: squash.height).translatedBy(x: -size.width / 2, y: -size.height))
    }
}

/// 값이 바뀔 때만 셈한다. 그 사이의 프레임은 시스템이 잇는다.
private struct AingStageCanvas<Edge: View>: View {
    @Environment(AppStore.self) private var store
    let state: AingStageState
    let jelly: AingJellyState
    let nameLag: CGFloat, listLag: CGFloat
    let fades: Bool
    let settled: Bool
    /// 머리 아잉이의 중심. 여기서 퍼진다.
    let start: CGPoint
    let layout: AingStageLayout
    let space: Namespace.ID
    let close: () -> Void
    @ViewBuilder let edge: Edge

    var body: some View {
        let whole: CGFloat = fades ? 1 : state.reveal
        ZStack(alignment: .topLeading) {
            if !fades {
                // 카드와 뒤가 같은 바탕색이라 뒤를 어둡게 해야 가장자리가 보인다. 가장자리에는 캐릭터의 빛을 가늘게 두른다(반은 카드에 가려진다).
                Color.black.opacity(0.45 * state.reveal)
                AingStageHole(progress: state.reveal, start: start).stroke(store.shownCharacter.glow.opacity(0.4), lineWidth: 3).opacity(state.skin)
            }
            ZStack(alignment: .top) {
                CE.bg
                SecretaryGlow(character: store.shownCharacter)
                    .frame(width: 560, height: 440).position(x: layout.center.x, y: layout.center.y + 14)
                AingStageView(layout: layout, name: fades ? 1 : AingStageState.kept(state.name), list: fades ? 1 : AingStageState.kept(state.list), nameLag: nameLag, listLag: listLag, space: space)
                    .modifier(AingStageUnfold(progress: whole, start: start, layout: layout))
            }
            .clipShape(AingStageHole(progress: whole, start: start))
            .opacity(fades ? 1 : state.skin)
            edge
            AingStageHero(layout: layout, start: start, progress: whole, chrome: fades ? 1 : AingStageState.kept(state.chrome), jelly: jelly, ready: settled)
            back.opacity(fades ? 1 : AingStageState.kept(state.chrome))
                .padding(.leading, 16).padding(.top, layout.top)
        }
        .opacity(fades ? state.reveal : 1)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
    }

    /// 머리의 메뉴 단추와 같은 자리. 고치는 화면의 시스템 뒤로가기와 크기·화살표를 맞춘다(오갈 때 단추가 커졌다 작아지지 않게).
    private var back: some View {
        var size: (disc: CGFloat, mark: CGFloat) = (38, 17)
        if #available(iOS 26.0, *) { size = (44, 22) }
        return Button(action: close) { Image(systemName: "chevron.left") }
            .font(.system(size: size.mark, weight: .medium)).foregroundStyle(Color.primary)
            .buttonStyle(SecretaryRoundButtonStyle(size: size.disc))
            .accessibilityLabel("뒤로")
            .accessibilitySortPriority(2)
    }
}

/// 머리에서 큰 자리로 옮겨 가는 아잉이. 다 펼쳐지면 원과 연필 어느 쪽을 눌러도 고치는 화면으로 간다. 처음부터 큰 크기로 놓고 배율과 자리만 바꾼다.
private struct AingStageHero: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let layout: AingStageLayout
    let start: CGPoint
    let progress: CGFloat
    let chrome: CGFloat
    let jelly: AingJellyState
    let ready: Bool
    @State private var touches = 0

    var body: some View {
        let small = AingStageMath.seed * 2 / layout.disc
        // 옛 서버나 연결이 끊긴 동안에는 바꿀 수 없다.
        let changes = store.serverSecretaryCharacters && (store.isDemo || store.connectionStatus == .connected)
        ZStack {
            Button(action: edit) {
                // 머리의 유리 원이 그대로 커진다. 테두리는 줄여 그려도 머리에서와 같은 1pt 로 보이게 굵은 것과 겹쳐 바꾼다.
                ZStack {
                    SecretaryOrb(character: store.shownCharacter, size: layout.disc, rimmed: false)
                    SecretaryOrbRim(size: layout.disc, width: 1 / small).opacity(1 - progress)
                    SecretaryOrbRim(size: layout.disc).opacity(progress)
                    SecretaryLife(size: layout.avatar, touches: touches)
                        .modifier(AingJellyEffect(state: jelly, strength: AingJelly.figure, trail: AingJelly.trail))
                        .offset(y: -layout.disc * SecretaryOrbAvatar.lift)
                }
                .modifier(AingJellyEffect(state: jelly, strength: AingJelly.orb))
                .frame(width: layout.disc, height: layout.disc)
                .contentShape(Circle())
            }
            .buttonStyle(AingSquashStyle())
            .modifier(AingStageFlight(progress: progress, small: small, shift: CGSize(width: start.x - layout.center.x, height: start.y - layout.center.y)))
            .accessibilityLabel(AingStageText.edit)
            .accessibilityHidden(!changes)
            if changes {
                // 읽어 주기에는 원 하나로 충분하다(같은 일을 하는 단추 둘을 읽지 않는다).
                AingPencil(size: layout.pencil, action: edit)
                    .scaleEffect(0.6 + 0.4 * chrome).opacity(chrome)
                    .offset(x: layout.pencilOffset, y: layout.pencilOffset)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: layout.disc, height: layout.disc)
        .allowsHitTesting(changes && ready)
        .accessibilitySortPriority(1)
        .position(layout.center)
    }

    private func edit() {
        guard let id = store.selectedProjectID else { return }
        touches += 1
        router.secretaryCharacter = SecretaryCharacterSelection(projectID: id)
    }
}

/// 원에 살짝 겹치는 둥근 수정 단추. 눌리는 자리는 44pt 다.
private struct AingPencil: View {
    let size: CGFloat
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: "pencil").font(.system(size: size * 0.42, weight: .semibold)).foregroundStyle(CE.ink)
                .frame(width: size, height: size)
                .background {
                    Circle().fill(CE.plateRaisedSolid).shadow(color: .black.opacity(CE.style.dark ? 0.34 : 0.14), radius: 6, y: 2)
                    Circle().strokeBorder(CE.wash.opacity(0.16), lineWidth: 0.75)
                }
                .frame(width: max(44, size), height: max(44, size)).contentShape(Circle())
        }
        .buttonStyle(AingPressStyle())
    }
}

/// 누르는 동안 말랑하게 눌리고, 떼면 한 번 출렁이며 돌아온다.
struct AingSquashStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        let squash = AingJelly.squash(configuration.isPressed && !reduceMotion ? -0.06 : 0)
        return configuration.label
            .scaleEffect(x: squash.width, y: squash.height, anchor: .bottom)
            .animation(CEMotion.squash, value: configuration.isPressed)
    }
}
private struct AingPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(CEMotion.press, value: configuration.isPressed)
    }
}

#if DEBUG
/// 움직임을 재는 장치(`--stage-cycle`). 한 번 움직일 때마다 프레임 수·가장 긴 간격·끊긴 몫과 주 스레드가 쓴 시간을 남기고,
/// Instruments 에는 'aing-stage' 구간으로 보인다. 앱의 주 스레드가 늦은 것만 재므로 그리기 쪽의 끊김은 Animation Hitches 로 본다.
@MainActor private final class AingStageMeter: NSObject {
    static let shared = AingStageMeter()
    private let signposter = OSSignposter(subsystem: "IAMCEO", category: .pointsOfInterest)
    private var interval: OSSignpostIntervalState?
    private var link: CADisplayLink?
    private var name = "", asked: CFTimeInterval = 0, started: CFTimeInterval = 0, last: CFTimeInterval = 0, began: CFTimeInterval = 0, longest: CFTimeInterval = 0, late: CFTimeInterval = 0, first: CFTimeInterval = 0, when: CFTimeInterval = 0, frames = 0
    /// 주 스레드가 실제로 쓴 시간(초). 다른 앱이 바빠도 거의 흔들리지 않는다: 누른 때부터 떠날 때까지, 떠난 뒤 합계, 한 프레임의 최대.
    private var askedWork = 0.0, startWork = 0.0, lastWork = 0.0, most = 0.0, trace = ""
    private static var work: Double { Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e9 }

    /// 누른 때. 여기서 첫걸음까지가 기다린 시간이다.
    func ask() { asked = CACurrentMediaTime(); askedWork = Self.work }

    func begin(_ name: String) {
        guard LaunchOptions.stageCycle != nil else { return }
        end()
        started = CACurrentMediaTime(); startWork = Self.work; lastWork = startWork; most = 0; trace = ""
        if let stall = LaunchOptions.stageStall {
            // 움직이는 도중에 주 스레드를 일부러 붙든다: 그래도 화면이 이어지는지 녹화로 본다.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { usleep(useconds_t(stall * 1000)) }
        }
        self.name = name; last = 0; began = 0; longest = 0; late = 0; frames = 0
        interval = signposter.beginInterval("aing-stage")
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func tick(_ link: CADisplayLink) {
        let work = Self.work
        most = max(most, work - lastWork); trace += String(format: " %.0f", (work - lastWork) * 1000); lastWork = work
        if last > 0 {
            let gap = link.timestamp - last
            if gap > longest { longest = gap; when = last - began }
            late += max(0, gap - link.duration * 1.5); frames += 1
        } else { began = link.timestamp; first = began - started }
        last = link.timestamp
    }

    func end() {
        guard let interval else { return }
        signposter.endInterval("aing-stage", interval)
        self.interval = nil; link?.invalidate(); link = nil
        let time = max(last - began, 0.001)
        NSLog("[STAGE] %@ wait=%.1fms first=%.1fms frames=%d time=%.3fs longest=%.1fms@%.0fms late=%.2fms/s prep=%.1fms work=%.1fms most=%.1fms :%@",
              name, max(0, started - asked) * 1000, first * 1000, frames, time, longest * 1000, when * 1000, late * 1000 / time,
              max(0, startWork - askedWork) * 1000, (Self.work - startWork) * 1000, most * 1000, trace)
    }
}
#endif
#endif
