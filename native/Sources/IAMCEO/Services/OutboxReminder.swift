import Foundation
#if os(iOS)
import UserNotifications
#endif

/// '연결되면 보낼 글'은 iPhone 앱이 열려 있는 동안에만 나간다. 맡겨 두고 앱을 닫은 뒤 잊지 않게, 30분이 지나도 남아 있으면 기기 안 알림으로 알린다.
/// 서버는 아직 그 글을 모르므로 기기가 스스로 알리는 길뿐이다.
enum OutboxReminder {
    static let identifier = "iamceo.outbox-reminder"
    static let delay: TimeInterval = 30 * 60

    struct Count: Equatable, Sendable {
        /// 앱을 열면 저절로 나갈 글.
        var ready = 0
        /// 앱을 열어도 대표가 손대야 나갈 글(멈춘 글, 다른 프로젝트에 둔 글).
        var held = 0
    }

    struct Plan: Equatable, Sendable {
        let at: Date
        let count: Int
        /// 저절로 나가지 않을 글이 섞여 있다. '앱을 열면 이어서 보냅니다'라고 말하지 않는다.
        var needsCheck = false
    }

    /// 글을 넣거나 고친 때, 그리고 앱을 떠난 때부터 30분 뒤에 한 번. 쓴 지 하루가 넘은 글은 앱을 열어도 저절로 나가지 않고 목록에서 고르는
    /// 글이라 세지 않는다(떠날 때마다 되풀이해 조르지 않는다). 다른 서버의 글과 보낼 곳이 없는 글도 세지 않는다(AppStore.outboxReminderCount).
    /// 남은 글이 없으면 nil 이고, 예약과 이미 온 알림을 지운다.
    static func plan(_ count: Count, now: Date) -> Plan? {
        let total = count.ready + count.held
        return total > 0 ? Plan(at: now.addingTimeInterval(delay), count: total, needsCheck: count.held > 0) : nil
    }
}

#if os(iOS)
/// 알림이 이미 허용돼 있을 때만 예약한다(이 일로 허용을 묻지 않는다). 앱을 보는 중에 때가 되면 NotificationAppDelegate 가 띄우지 않고,
/// 누르면 앱만 열린다(iamceo payload 가 없다). 앱이 열리면 멈추지 않은 글은 스스로 나간다.
@MainActor final class OutboxReminderCenter {
    static let shared = OutboxReminderCenter()
    private var revision = 0

    func apply(_ plan: OutboxReminder.Plan?) {
        revision &+= 1
        let mine = revision, center = UNUserNotificationCenter.current(), ids = [OutboxReminder.identifier]
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
        guard let plan else { return }
        let background = ShortBackgroundTask("Outbox reminder")
        Task {
            defer { background.end() }
            let status = await center.notificationSettings().authorizationStatus
            // 그 사이 글이 나갔거나 더 늘었으면 뒤의 예약이 맡는다.
            guard mine == revision, [.authorized, .provisional, .ephemeral].contains(status) else { return }
            let content = UNMutableNotificationContent()
            content.title = String(localized: "아직 보내지 못한 글이 있습니다")
            content.body = plan.needsCheck ? String(localized: "맡겨 둔 글 \(plan.count)개가 이 기기에 남아 있습니다. 앱을 열어 확인해 주세요.")
                : String(localized: "맡겨 둔 글 \(plan.count)개가 이 기기에 남아 있습니다. 앱을 열면 이어서 보냅니다.")
            content.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, plan.at.timeIntervalSinceNow), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: OutboxReminder.identifier, content: content, trigger: trigger))
        }
    }
}
#endif
