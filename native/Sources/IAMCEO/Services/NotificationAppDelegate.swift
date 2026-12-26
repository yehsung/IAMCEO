#if os(iOS)
import UIKit
import UserNotifications

@MainActor
final class SystemPushAuthorizationProvider: PushAuthorizationProvider {
    static let shared = SystemPushAuthorizationProvider()
    var onToken: (@MainActor @Sendable (Data, UUID) -> Void)?
    var onFailure: (@MainActor @Sendable (UUID) -> Void)?
    private var pending: UUID?
    private var queued: UUID?

    func settings() async -> PushSystemSettings {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        let authorization: PushAuthorization
        switch settings.authorizationStatus {
        case .authorized: authorization = .authorized
        case .provisional: authorization = .provisional
        case .ephemeral: authorization = .ephemeral
        case .denied: authorization = .denied
        case .notDetermined: authorization = .notDetermined
        @unknown default: authorization = .unknown
        }
        return PushSystemSettings(authorization: authorization, alertsEnabled: settings.alertSetting == .enabled,
                                  soundsEnabled: settings.soundSetting == .enabled, hidesPreviews: settings.showPreviewsSetting == .never)
    }
    func requestAuthorization() async throws {
        _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }
    /// 지금 맨 위에 떠 있는 화면. 알림창이 이미 떠 있으면 nil.
    private func topPresenter() -> UIViewController? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }),
              let root = scene.windows.first(where: \.isKeyWindow)?.rootViewController else { return nil }
        var presenter = root
        while let next = presenter.presentedViewController { presenter = next }
        guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed,
              !(presenter is UIAlertController) else { return nil }
        return presenter
    }
    /// 적던 시트가 떠 있는데 알림이나 위젯을 눌렀다. 닫고 옮길지 묻는다.
    func confirmLeavingSheet() async -> Bool? {
        guard let presenter = topPresenter() else { return nil }
        return await withCheckedContinuation { continuation in
            let choice = PendingSetupChoice(continuation)
            let alert = UIAlertController(title: String(localized: "이 창을 닫고 이동할까요?"),
                                          message: String(localized: "여기 적던 내용은 사라집니다."), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: String(localized: "닫고 이동"), style: .default) { _ in choice.resolve(true) })
            alert.addAction(UIAlertAction(title: String(localized: "계속 적기"), style: .cancel) { _ in choice.resolve(false) })
            presenter.present(alert, animated: true)
        }
    }
    func offerNotificationSetup() async -> Bool? {
        guard let presenter = topPresenter() else { return nil }
        return await withCheckedContinuation { continuation in
            // 버튼 없이 닫히면 어느 핸들러도 불리지 않는다. 그때는 choice 가 풀리며 nil 로 끝낸다.
            let choice = PendingSetupChoice(continuation)
            let alert = UIAlertController(title: String(localized: "iPhone 알림을 켤까요?"), message: nil, preferredStyle: .alert)
            alert.message = String(localized: "새 결재와 승인 대기, 완료·막힘 보고, 대표 할 일을 알려 드립니다. 설정에서 언제든 바꿀 수 있습니다.")
            alert.addAction(UIAlertAction(title: String(localized: "지금 켜기"), style: .default) { _ in choice.resolve(true) })
            alert.addAction(UIAlertAction(title: String(localized: "나중에"), style: .cancel) { _ in choice.resolve(false) })
            presenter.present(alert, animated: true)
        }
    }
    func register(generation: UUID) -> Bool {
        if let pending {
            if pending != generation { queued = generation }
            return true
        }
        pending = generation
        UIApplication.shared.registerForRemoteNotifications()
        return true
    }
    // Keep the old ticket until its callback: UIKit supplies no correlation identifier.
    func cancelPendingRegistration() { queued = nil }
    func clearDelivered(serverID: String) async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let ids = delivered.filter {
            NotificationLink.parse(payload: $0.request.content.userInfo)?.serverID == serverID.lowercased()
        }.map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
    func didRegister(_ data: Data) {
        guard let id = pending else { return }
        pending = nil
        onToken?(data, id)
        registerQueued()
    }
    func didFail() {
        guard let id = pending else { return }
        pending = nil
        onFailure?(id)
        registerQueued()
    }
    private func registerQueued() {
        guard let id = queued else { return }
        queued = nil
        _ = register(generation: id)
    }
}

/// 시스템이 준 답 함수는 어느 스레드에서 불러도 된다(문서). 화면 상태를 본 뒤 한 번만 부르려고 싸서 넘긴다.
private struct PresentationReply: @unchecked Sendable {
    let handler: (UNNotificationPresentationOptions) -> Void
    init(_ handler: @escaping (UNNotificationPresentationOptions) -> Void) { self.handler = handler }
}

/// 0.3.4: 비서 대화를 열면 그 대화의 알림을 알림 센터에서 지운다(메신저처럼).
@MainActor enum DeliveredChatNotifications {
    static func clear(serverID: String, projectID: String, memberID: String) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().filter {
            NotificationLink.parse(payload: $0.request.content.userInfo)?.isChat(serverID: serverID, projectID: projectID, memberID: memberID) == true
        }.map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
    /// 이미 답했거나 풀린 일의 알림을 지운다. `before` 는 그 상태를 읽기 시작한 때다: 그 뒤에 온 알림은 이 상태로 판단하지 않는다.
    static func clearSettled(serverID: String, projectID: String, decisions: [Decision], members: [Member], before: Date) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().filter {
            $0.date < before && NotificationLink.parse(payload: $0.request.content.userInfo)?
                .isSettled(serverID: serverID, projectID: projectID, decisions: decisions, members: members) == true
        }.map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
}

@MainActor
final class NotificationAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        MediaSound.prepare()
        // 0.3.4: 서버가 push 로 실시간 표시를 열면 시스템이 앱을 뒤에서 깨운다. 그때도 새 토큰을 올린다.
        GlanceService.shared?.launched()
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        SystemPushAuthorizationProvider.shared.didRegister(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        // Do not forward arbitrary NSError descriptions (they may contain token/request details).
        SystemPushAuthorizationProvider.shared.didFail()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let link = NotificationLink.parse(payload: notification.request.content.userInfo)
        guard let link else { completionHandler([]); return }
        let complete = PresentationReply(completionHandler)
        // 0.5.0: 서버가 소리 없이 보낸 알림(비서의 AI 가 돌아왔다)은 앱을 켜 둔 동안에도 알림 센터에만 남긴다.
        let quiet = notification.request.content.interruptionLevel == .passive
        Task { @MainActor in
            switch NotificationInbox.shared.presentation(for: link) {
            case .none: complete.handler([])
            case .list: complete.handler([.list])
            case .banner: complete.handler(quiet ? [.list] : [.banner, .list, .sound])
            }
            NotificationInbox.shared.receive(link, tapped: false)
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let link = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? NotificationLink.parse(payload: response.notification.request.content.userInfo) : nil
        completionHandler()
        if let link { Task { @MainActor in NotificationInbox.shared.receive(link, tapped: true) } }
    }
}
#endif
