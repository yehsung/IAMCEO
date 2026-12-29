import SwiftUI

/// 움직임 값 한곳. 화면은 여기 이름만 쓴다(숫자를 새로 적지 않는다).
enum CEMotion {
    /// 오른쪽 칸 열기·닫기·바꾸기, 칸 안에서 자료로 들어가고 나오기.
    static let panel: Animation = .spring(duration: 0.2, bounce: 0)
    /// 접힘·펼침, 고른 표시, 확인 줄 나타남.
    static let fold: Animation = .spring(duration: 0.22, bounce: 0)
    /// 구분 단추의 고른 칸, 상태 글, 숫자.
    static let change: Animation = .snappy(duration: 0.25)
    /// 제자리에서 나타나고 사라짐.
    static let fade: Animation = .easeOut(duration: 0.12)
    /// 누른 만큼 작아졌다 돌아옴.
    static let press: Animation = .spring(duration: 0.2, bounce: 0.15)
    /// 마우스가 떠날 때. 올라올 때는 바로 켠다.
    static let hoverOut: Animation = .easeOut(duration: 0.12)
    /// 동작 줄이기일 때 모두 이것 하나(투명도만).
    static let reduced: Animation = .easeOut(duration: 0.15)

    // 0.5.0 아잉이 화면(AingStageHost)과 고치는 화면. 원이 퍼지고, 이름과 목록이 조금 늦게 따라오고, 출렁임이 멎는다.
    static let stageOpen: Animation = .spring(duration: 0.42, bounce: 0)
    static let stageClose: Animation = .spring(duration: 0.36, bounce: 0)
    /// 끌던 손을 놓았을 때.
    static let stageDrop: Animation = .spring(duration: 0.34, bounce: 0)
    static let stageFade: Animation = .easeOut(duration: 0.18)
    static let stageInkIn: Animation = .easeOut(duration: 0.14).delay(0.04)
    static let stageInkOut: Animation = .easeIn(duration: 0.12).delay(0.16)
    static let stageSkinIn: Animation = .easeOut(duration: 0.05)
    static let stageSkinOut: Animation = .easeIn(duration: 0.1).delay(0.24)
    static let stageNameLag: Animation = .spring(duration: 0.44, bounce: 0.42).delay(0.17)
    static let stageListLag: Animation = .spring(duration: 0.48, bounce: 0.38).delay(0.22)
    static let stageJelly: Animation = .linear(duration: AingJelly.length)
    /// 눌린 아잉이가 말랑하게 돌아온다.
    static let squash: Animation = .spring(duration: 0.3, bounce: 0.5)
    /// 고른 아잉이가 바뀐다.
    static let pick: Animation = .spring(duration: 0.32, bounce: 0.3)

    static func use(_ motion: Animation, reduce: Bool) -> Animation { reduce ? reduced : motion }

    /// 지금 바꾼 값이 한 번 그려진 다음에 부른다. 시작 자리를 놓고 바로 이어 움직이면 두 값이 합쳐져 시작 자리가 사라진다.
    /// 무거운 배치도 이 앞에서 끝나므로 움직임의 첫 프레임에 섞이지 않는다.
    @MainActor static func afterDrawing(_ step: @escaping @MainActor @Sendable () -> Void) {
        // 화면에 내보내는 일(순서 2,000,000)보다 뒤에 온다.
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, 2_000_001) { _, _ in
            Task { @MainActor in step() }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }
}

/// 그릴 때만 옆으로 옮긴다. 안쪽 배치는 다시 셈하지 않는다.
struct CESlide: GeometryEffect {
    var x: CGFloat
    var animatableData: CGFloat {
        get { x }
        set { x = newValue }
    }
    func effectValue(size: CGSize) -> ProjectionTransform { ProjectionTransform(CGAffineTransform(translationX: x, y: 0)) }
}

/// 숫자가 바뀌면 앞 숫자가 위로 밀려나고 새 숫자가 아래에서 올라온다.
/// Mac 에서는 `.contentTransition(.numericText())` 를 쓰지 않는다: 움직이는 동안 프레임마다 크기와 흐림이 다른 글자 그림을 시스템이 새로 만들어
/// 두고 앱이 꺼질 때까지 놓지 않는다(한 번 바뀔 때 0.4~1MB, 12-26 잼). 글자를 그대로 두고 자리와 투명도만 옮기면 쌓이지 않는다.
private struct CERoll<Value: Hashable>: ViewModifier {
    let value: Value
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        #if os(macOS)
        ZStack {
            content.id(value)
                .transition(reduceMotion ? .opacity : .push(from: .bottom).combined(with: .opacity))
        }
        .clipped()
        #else
        content.contentTransition(.numericText())
        #endif
    }
}

extension View {
    /// 바뀌는 숫자 글자에 붙인다. 움직임의 빠르기는 바깥의 `.animation(_:value:)` 이 정한다.
    func ceRoll<Value: Hashable>(_ value: Value) -> some View { modifier(CERoll(value: value)) }

    func ceSlide(_ x: CGFloat) -> some View { modifier(CESlide(x: x).ignoredByLayout()) }

    /// 마우스가 올라오면 바로 켜고, 떠날 때만 스러진다. 여러 줄을 빠르게 지나가도 뒤늦게 켜지는 줄이 없다.
    func ceHover(_ hovering: Binding<Bool>) -> some View {
        onHover { inside in
            if inside { hovering.wrappedValue = true } else { withAnimation(CEMotion.hoverOut) { hovering.wrappedValue = false } }
        }
    }
}

extension EnvironmentValues {
    /// 이 뷰가 든 오른쪽 칸. 칸 밖이면 nil.
    @Entry var sidePanel: SidePanel? = nil
    /// 이 칸에서 하나를 열었을 때의 폭(자료 칸만). 목록은 늘 `SidePanel.seat` 다.
    @Entry var panelWide: CGFloat? = nil
    /// 덮는 화면이 입력칸을 가린다(옛 화면의 서랍, 세 칸의 덮는 칸).
    @Entry var composerCovered = false
    /// 칸이 밀리는 동안. 사무실이 쉰다. 칸 쪽에만 붙인다.
    @Entry var panelMoving = false
    /// 대화가 640 보다 넓다: 여백 40, 말풍선 480. 아니면 20 과 400.
    @Entry var chatRoomy = true
}
