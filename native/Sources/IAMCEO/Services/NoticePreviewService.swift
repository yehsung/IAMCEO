import Foundation
import Observation

/// 서버에 이 iPhone 의 앞부분 열쇠를 맡기고 거두는 일. APIClient 가 하고 시험은 다른 것을 끼운다.
protocol NoticePreviewKeys: Sendable {
    func setPreviewKey(deviceID: String, key: String) async throws
    func clearPreviewKey(deviceID: String) async throws
}

/// 0.4.0: 알림에 비서 글의 앞부분을 보이는 설정(이 iPhone 만, 처음은 꺼짐).
/// 켜면 이 일만의 열쇠를 만들어 키체인(알림 확장이 읽는 그룹)과 서버에 맡긴다. 끄면 기기의 열쇠부터 지우므로 Mac 에 닿지 않아도 바로 꺼진다.
@MainActor @Observable
final class NoticePreviewService {
    /// 위젯과 같은 조건: 출시 iPhone 앱의 실제 연결만(샘플·시험·Mac 은 nil).
    static let shared: NoticePreviewService? = {
        guard GlanceService.shared != nil, let vault = NoticePreviewVault.shared else { return nil }
        return NoticePreviewService(vault: vault)
    }()

    /// 지금 붙은 서버.
    struct Link: Sendable {
        let serverID: String
        let endpoint: String
        /// 알림을 등록한 이 설치의 이름표.
        let device: String
        let keys: any NoticePreviewKeys
    }

    private(set) var isOn: Bool
    /// 켜져 있는데 서버에 열쇠를 맡기지 못했다. 다시 붙을 때 저절로 한 번 더 한다.
    private(set) var failed = false
    @ObservationIgnored private let vault: NoticePreviewVault
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var saved: [String: NoticePreviewAccess]
    /// 맡기기와 거두기는 차례로 한다(늦게 끝난 맡기기가 끈 뒤에 남지 않게).
    @ObservationIgnored private var tail: Task<Void, Never>?
    static let key = "iamceo.noticePreview.on.v1"

    init(vault: NoticePreviewVault, defaults: UserDefaults = .standard) {
        self.vault = vault; self.defaults = defaults
        let on = defaults.bool(forKey: Self.key)
        isOn = on
        saved = on ? vault.read() : [:]
        // 키체인은 앱을 지워도 남는다. 다시 깐 앱에서 꺼져 있으면 옛 열쇠도 없앤다.
        if !on { vault.write([:]) }
    }

    func setOn(_ on: Bool, link: Link?, supported: Bool) async {
        guard on != isOn else { return }
        isOn = on; failed = false
        defaults.set(on, forKey: Self.key)
        if on { await settle(link, supported: supported); return }
        saved = [:]
        vault.write(saved)
        // 서버에 남은 해시로는 아무것도 열 수 없다. 거두지 못해도 끈 것이다.
        if let link { await enqueue { try? await link.keys.clearPreviewKey(deviceID: link.device) } }
    }

    /// 서버에 붙거나 알림 등록이 끝날 때마다. 주소와 접속 코드가 바뀌어도 여기서 다시 맞는다(서버는 같은 열쇠면 쓰지 않는다).
    func settle(_ link: Link?, supported: Bool) async {
        guard isOn, let link else { return }
        let server = link.serverID.lowercased()
        guard supported else { forget(serverID: server); return }
        let old = saved[server].flatMap { $0.device == link.device ? $0.secret : nil }
        guard let secret = old ?? NoticePreviewAccess.newSecret() else { failed = true; return }
        let access = NoticePreviewAccess(endpoint: link.endpoint, device: link.device, secret: secret)
        if saved[server] != access { saved[server] = access; vault.write(saved) }
        await enqueue { [weak self] in
            guard self?.isOn == true else { return }
            do { try await link.keys.setPreviewKey(deviceID: link.device, key: secret); self?.failed = false }
            // 404: 알림을 아직 등록하지 않았다. 등록이 끝나면 다시 온다.
            catch { self?.failed = self?.isOn == true && (error as? APIError)?.status != 404 }
        }
    }

    /// 이 서버의 연결을 지웠다.
    func forget(serverID: String) {
        guard saved.removeValue(forKey: serverID.lowercased()) != nil else { return }
        vault.write(saved)
    }

    private func enqueue(_ work: @escaping @MainActor () async -> Void) async {
        let task = Task { [tail] in await tail?.value; await work() }
        tail = task
        await task.value
    }
}
