import UserNotifications

/// 0.3.4: 알림 서비스 확장. 받은 알림의 제목에 프로젝트 이름을 붙이고 프로젝트마다 묶는다(ProjectNotice).
/// 0.4.0: 켠 사람에게는 비서 글의 앞부분을 대표의 Mac 에서 직접 가져와 본문에 보인다(NoticePreview). 그 밖에는 네트워크를 쓰지 않는다.
/// 앱의 접속 코드에는 닿지 못한다. userInfo 는 그대로 둔다(앱이 그것으로 알림을 열고 지운다).
final class NotificationService: UNNotificationServiceExtension {
    private var pending: PendingNotice?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let received = request.content
        guard let content = received.mutableCopy() as? UNMutableNotificationContent else { return contentHandler(received) }
        let labels = { (serverID: String) in ProjectNames.shared?.read(serverID: serverID) ?? [:] }
        let notice = ProjectNotice(payload: received.userInfo, body: received.body, labels: labels)
        if let notice {
            content.title = notice.title
            content.body = notice.body
            content.threadIdentifier = notice.thread
        }
        let pending = PendingNotice(content, contentHandler)
        self.pending = pending
        guard let ask = NoticePreview.request(payload: received.userInfo, access: NoticePreviewVault.shared?.read() ?? [:], labels: labels) else { return pending.deliver() }
        let speaker = notice?.speaker
        // 무엇이 답하지 않아도 알림을 이보다 오래 붙들지 않는다.
        DispatchQueue.global().asyncAfter(deadline: .now() + NoticePreview.limit + 1) { pending.deliver() }
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            // '미리 보기 표시'가 '안 함'이면 가져오지도 않는다. '잠겨 있지 않을 때'는 잠긴 동안 iOS 가 바꾼 본문까지 가린다.
            guard settings.showPreviewsSetting != .never else { return pending.deliver() }
            NoticePreview.session.dataTask(with: ask) { data, response, _ in
                pending.deliver(NoticePreview.text(data, response), title: speaker)
            }.resume()
        }
    }

    override func serviceExtensionTimeWillExpire() { pending?.deliver() }
}

/// 내보낼 알림. 답과 제한 시간이 겹쳐도 한 번만 내보낸다.
private final class PendingNotice: @unchecked Sendable {
    private let lock = NSLock()
    private let content: UNMutableNotificationContent
    private var handler: ((UNNotificationContent) -> Void)?
    init(_ content: UNMutableNotificationContent, _ handler: @escaping (UNNotificationContent) -> Void) { self.content = content; self.handler = handler }

    /// preview: 보일 비서의 말. nil 이면 정해진 문구 그대로 내보낸다.
    func deliver(_ preview: String? = nil, title: String? = nil) {
        lock.lock()
        let handler = handler
        self.handler = nil
        if handler != nil, let preview {
            content.body = preview
            if let title { content.title = title }
        }
        lock.unlock()
        handler?(content)
    }
}
