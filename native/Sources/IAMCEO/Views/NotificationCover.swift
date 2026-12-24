import SwiftUI

// 알림이나 위젯을 눌러 화면을 옮길 때, 위에 떠 있는 것을 내리는 두 부품(iPhone).
// 신호는 Router.clearCover() 가 보낸다. Mac 에서는 보내지 않는다.

private struct NotificationCover: ViewModifier {
    @Environment(Router.self) private var router: Router?
    let close: () -> Void
    func body(content: Content) -> some View {
        content.onChange(of: router?.coverDismissal) { _, _ in close() }
    }
}

private struct NotificationHold: ViewModifier {
    @Environment(Router.self) private var router: Router?
    @State private var id = UUID()
    let holding: Bool
    func body(content: Content) -> some View {
        content
            .onChange(of: holding, initial: true) { _, holding in router?.holdSheet(id, holding) }
            .onDisappear { router?.holdSheet(id, false) }
    }
}

extension View {
    /// 알림이나 위젯이 화면을 옮길 때 스스로 닫는다. CESheet 는 이미 갖고 있다: 다른 것을 띄우는 자리에만 붙인다.
    func closesForNotification(_ close: @escaping () -> Void) -> some View { modifier(NotificationCover(close: close)) }
    /// 닫으면 사라지는 글을 적는 중이다. 알림을 눌러도 말없이 닫지 않고 먼저 묻는다.
    func holdsForNotification(_ holding: Bool) -> some View { modifier(NotificationHold(holding: holding)) }
}
