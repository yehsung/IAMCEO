import SwiftUI

// 비서 화면의 큰 얼굴과 그 움직임. iPhone 의 아잉이 화면과 Mac 의 비서 칸이 같은 것을 쓴다.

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

/// 머리에서 큰 자리로 옮겨 가는 아잉이. Mac 의 비서 칸에서는 처음부터 큰 자리에 있다. 다 펼쳐지면 원과 연필 어느 쪽을 눌러도 고치는 화면으로 간다. 처음부터 큰 크기로 놓고 배율과 자리만 바꾼다.
struct AingStageHero: View {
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

extension AingStageHero {
    /// 움직여 오지 않고 제자리에 놓인 얼굴(Mac 의 비서 칸).
    init(settled layout: AingStageLayout) {
        self.init(layout: layout, start: layout.center, progress: 1, chrome: 1, jelly: AingJellyState(), ready: true)
    }
}
