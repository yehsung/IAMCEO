import Foundation
import Observation

// 0.5.0 GitHub 계정 연결의 지금. 로그인은 메인 컴퓨터에 하나뿐이라 앱에도 모델이 하나다. 대화 카드, 결재함, GitHub 창이 함께 본다.
// 화면마다 이름(place)을 준다. 끝난 결과는 그 로그인이 도는 것을 본 화면에만 보인다: 어제 끝난 연결이 오늘 새로 온 카드에 '연결됨'으로 보이지 않게.

enum GitHubConnectStage: Equatable { case ready, starting, code, checking, done }

@MainActor @Observable final class GitHubConnectModel {
    enum Work: Equatable { case start, cancel }
    /// 화면에 말할 것 하나. during 은 그만두지 못한 로그인이다: 그 로그인이 다음 단계로 가거나 연결이 돌아오면 지난 말이 된다.
    private struct Failure { var text: String; var during: GitHubLogin? = nil }
    private(set) var login: GitHubLogin?
    private(set) var work: Work?
    /// 다시 묻지 못했다. 도는 로그인이 있을 때만 화면에 말한다.
    private(set) var unreachable = false
    private var failures: [String: Failure] = [:]
    private var seen: [String: String] = [:]
    @ObservationIgnored private var refreshing = false
    @ObservationIgnored private var ticket = 0

    // MARK: 화면에 보일 것

    func stage(_ place: String) -> GitHubConnectStage {
        if work == .start { return .starting }
        guard let login else { return .ready }
        switch login.phase {
        case .waiting: return login.code?.isEmpty == false ? .code : .starting
        case .starting, .unknown: return .starting
        case .verifying: return .checking
        case .succeeded: return seen[place] == login.id ? .done : .ready
        case .failed, .cancelled, .expired: return .ready
        }
    }
    func line(_ place: String) -> SiteLoginLine? {
        if work == .start { return nil }
        if let failure = failures[place], failure.during == nil || failure.during == login { return .init(tone: .failure, text: failure.text) }
        guard let login else { return nil }
        if login.isActive {
            if unreachable { return .init(tone: .warning, text: GitHubConnectText.unreachable) }
            return login.phase == .waiting && login.code != nil && login.page == nil ? .init(tone: .failure, text: GitHubConnectText.otherPage) : nil
        }
        guard seen[place] == login.id else { return nil }
        switch login.phase {
        case .failed: return .init(tone: .failure, text: Self.sentence(login.error) ?? GitHubConnectText.failed)
        case .expired: return .init(tone: .warning, text: Self.sentence(login.error) ?? GitHubConnectText.expired)
        default: return nil
        }
    }
    private static func sentence(_ text: String?) -> String? {
        guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return friendlyError(text)
    }
    /// 몇 초 뒤에 다시 물을까. 도는 것이 없으면 묻지 않는다.
    var pollSeconds: Int? {
        guard let login, login.isActive else { return nil }
        if unreachable { return 5 }
        return login.phase == .waiting ? 2 : 1
    }

    /// 이 화면이 지금 도는 로그인을 보고 있다.
    func note(_ place: String) {
        if let login, login.isActive, seen[place] != login.id { seen[place] = login.id; failures[place] = nil }
    }
    /// 이 화면을 새로 열었거나 카드가 다시 열렸다. 앞에 끝난 결과를 지운다.
    func forget(_ place: String) {
        if login?.isActive != true { seen[place] = nil }
        failures[place] = nil
    }
    func report(_ place: String, _ text: String?) { failures[place] = text.map { Failure(text: $0) } }
    /// 다른 서버로 바뀌었다.
    func reset() {
        ticket &+= 1
        login = nil; work = nil; unreachable = false; refreshing = false; failures = [:]; seen = [:]
    }

    // MARK: 묻기

    func refresh(_ service: any GitHubLoginService) async {
        guard !refreshing, work == nil else { return }
        refreshing = true
        let mine = ticket
        defer { if mine == ticket { refreshing = false } }
        do {
            let next = try await service.gitHubLogin()
            guard mine == ticket, work == nil else { return }
            adopt(next)
        } catch {
            guard mine == ticket, work == nil, !SiteLoginModel.cancelled(error) else { return }
            unreachable = true
        }
    }
    /// 화면에 있는 동안. 도는 것이 있을 때만 다시 묻는다.
    func watch(_ service: any GitHubLoginService, place: String) async {
        await refresh(service)
        note(place)
        while !Task.isCancelled, let seconds = pollSeconds {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await refresh(service)
            note(place)
        }
    }
    private func adopt(_ next: GitHubLogin?) {
        if unreachable { failures = failures.filter { $0.value.during == nil } }
        unreachable = false
        if login != next { login = next }
    }

    // MARK: 누른 때

    func start(_ service: any GitHubLoginService, place: String) async {
        guard work == nil, login?.isActive != true else { return }
        failures[place] = nil
        await perform(.start, place: place) {
            let next = try await service.startGitHubLogin()
            return { self.adopt(next); self.seen[place] = next.id }
        }
    }
    /// 코드를 버리고 처음으로 돌아간다. 그사이 연결됐으면 서버가 그 결과를 준다.
    func cancel(_ service: any GitHubLoginService, place: String) async {
        guard work == nil, login?.isActive == true else { return }
        await perform(.cancel, place: place) {
            let next = try await service.cancelGitHubLogin()
            return { self.adopt(next) }
        }
    }
    private func perform(_ kind: Work, place: String, _ action: () async throws -> () -> Void) async {
        work = kind
        ticket &+= 1; refreshing = false
        let mine = ticket
        do {
            let apply = try await action()
            guard mine == ticket else { return }
            apply()
        } catch {
            guard mine == ticket else { return }
            if !SiteLoginModel.cancelled(error) {
                let refusal = (error as? APIError).flatMap { $0.status > 0 ? friendlyError($0.localizedDescription) : nil }
                failures[place] = Failure(text: refusal ?? SiteLoginText.offline, during: kind == .cancel ? login : nil)
            }
        }
        work = nil
    }
}

enum GitHubConnectText {
    static var ask: String { String(localized: "GitHub 계정을 연결해 주세요. 로그인은 GitHub 화면에서 하고, 비밀번호는 IAMCEO에 보이지 않아요.") }
    static var connect: String { String(localized: "GitHub 계정 연결") }
    static var connected: String { String(localized: "연결됨") }
    static var paste: String { String(localized: "GitHub 화면에 이 코드를 붙여 넣고 허용해 주세요.") }
    static var open: String { String(localized: "코드 복사하고 GitHub 열기") }
    static var reopen: String { String(localized: "GitHub 다시 열기") }
    static var failed: String { String(localized: "GitHub에 연결하지 못했어요. 다시 연결해 주세요") }
    static var expired: String { String(localized: "코드를 쓸 수 있는 시간이 지났어요. 다시 연결해 주세요") }
    static var unreachable: String { String(localized: "서버에 연결되지 않아요. 다시 이어지면 결과를 보여 드릴게요") }
    static var otherPage: String { String(localized: "GitHub 주소가 달라서 열지 않았어요. 그만두고 다시 연결해 주세요") }
    static var unavailable: String { String(localized: "지금은 이 서버에서 GitHub에 연결할 수 없어요.") }
    static var skip: String { String(localized: "연결하지 않기") }
    static var skipped: String { String(localized: "GitHub에 연결하지 않음") }
}

extension AppStore {
    /// '터미널에서 gh auth login 을 실행해 주세요' 대신 연결 단추를 보일 수 있는 서버인가.
    var offersGitHubConnect: Bool { serverFeatures.githubConnect && !isArchive }
    /// 무엇을 할 수 있는 서버인지 답을 받았는가. 다시 붙는 동안과 마지막으로 본 상태를 보이는 동안에는 모른다.
    var knowsServerFeatures: Bool { capabilitiesLoaded && !capabilityProbeFailed }
    /// GitHub 창과 설정에 연결 단추를 보일까. 방금 여기서 연결했으면 '✓ 연결됨'이 그 화면을 닫을 때까지 남는다.
    func connectsGitHub(_ status: GitHubStatus?, place: String) -> Bool {
        offersGitHubConnect && (status?.problem == .signedOut || githubConnect.stage(place) == .done)
    }
}
