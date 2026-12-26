import Foundation
import Security

// 저장해 둔 접속 코드(키체인)를 읽고 쓴다. 키체인은 허용 창 때문에 얼마든지 늦게 답할 수 있어, 화면은 기다리지 않는다.

/// 앱을 켤 때 저장해 둔 접속 코드를 읽는 일의 상태.
enum CredentialRestore: Equatable {
    case idle
    /// 읽는 중. 보통 눈 깜짝할 사이라 아무 안내도 하지 않는다.
    case reading
    /// 몇 초가 지났다: macOS 의 허용 창이 떠 있을 가능성이 크다.
    case slow
    /// 거부했거나 잠겨 있다.
    case refused(OSStatus)

    var isPending: Bool { self == .reading || self == .slow }
}

extension AppStore {
    static let credentialSlowAfter: Duration = .seconds(3)

    /// 저장한 주소의 접속 코드를 읽는다. 끝나기 전에 사용자가 직접 연결했거나 주소·코드를 고쳤으면 읽은 값은 버린다.
    func restoreSavedCredentials() {
        guard let vault, !credentialRestore.isPending, connectedCredentials == nil, accessCode.isEmpty,
              !endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        credentialRestore = .reading
        let target = endpoint, epoch = generation
        let slow = Task { [weak self, syncClock] in
            do { try await syncClock.sleep(for: Self.credentialSlowAfter) } catch { return }
            guard let self, !Task.isCancelled, credentialRestore == .reading else { return }
            credentialRestore = .slow
        }
        Task { [weak self] in
            // 기기에 남은 마지막 상태는 접속 코드와 나란히, 주 스레드 밖에서 읽어 푼다.
            let ahead = self?.readLastSeenAhead(for: target)
            let reading = await vault.read(target), last = await ahead?.value
            slow.cancel()
            guard let self, credentialRestore.isPending else { return }
            credentialRestore = .idle
            guard epoch == generation, endpoint == target, accessCode.isEmpty else { return }
            switch reading {
            case .found(let code):
                storedCredentials = (target, code)
                accessCode = code
                adoptRestoredCredentials(last)
            case .missing: break
            case .refused(let status): credentialRestore = .refused(status)
            }
        }
    }

    /// 앱이 앞으로 왔다. 기기가 잠겨 있어 못 읽은 것만 다시 읽는다(거부한 창을 저절로 다시 띄우지 않는다).
    func retryLockedCredentials() {
        guard credentialRestore == .refused(errSecInteractionNotAllowed) else { return }
        restoreSavedCredentials()
    }

    /// 연결에 성공한 코드를 남긴다. 이미 저장한 값과 같으면 건드리지 않는다.
    func storeCredentials(_ code: String, for endpoint: String) {
        guard let vault else { return }
        if let storedCredentials, storedCredentials.endpoint == endpoint, storedCredentials.code == code { return }
        storedCredentials = (endpoint, code)
        Task { [weak self] in
            do { try await vault.save(code, for: endpoint) }
            catch {
                guard let self else { return }
                if let storedCredentials, storedCredentials.endpoint == endpoint, storedCredentials.code == code { self.storedCredentials = nil }
                if connectedCredentials?.endpoint == endpoint { errorMessage = error.localizedDescription }
            }
        }
    }

    func forgetCredentials(for endpoint: String) {
        glance?.forget(endpoint)
        forgetProjectNames(for: endpoint)
        guard let vault else { return }
        storedCredentials = nil
        Task { await vault.remove(for: endpoint) }
    }
}
