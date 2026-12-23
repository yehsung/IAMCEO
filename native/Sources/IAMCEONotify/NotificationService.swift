import UserNotifications

/// 0.3.4: 알림 서비스 확장. 받은 알림의 제목에 프로젝트 이름을 붙이고 프로젝트마다 묶는다(ProjectNotice).
/// 앱이 남긴 이름만 읽는다. 네트워크는 쓰지 않고 접속 정보에는 닿지 못하며, userInfo 는 그대로 둔다(앱이 그것으로 알림을 열고 지운다).
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let received = request.content
        guard let names = ProjectNames.shared,
              let notice = ProjectNotice(payload: received.userInfo, body: received.body, labels: names.read(serverID:)),
              let content = received.mutableCopy() as? UNMutableNotificationContent else { return contentHandler(received) }
        content.title = notice.title
        content.body = notice.body
        content.threadIdentifier = notice.thread
        contentHandler(content)
    }
}
