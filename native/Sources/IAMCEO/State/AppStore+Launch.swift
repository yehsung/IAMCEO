import Foundation
#if os(iOS)
import QuartzCore
import UIKit
#endif

// 0.5.0: 앱을 켤 때 첫 화면을 빨리, 끊기지 않게 보이려고 주 스레드 밖에서 미리 하는 일.

#if os(iOS)
/// 앱을 누른 때. 시작 화면의 아잉이가 그때부터 보이므로, 얼마나 보였는지는 여기서 센다. 때는 모두 CACurrentMediaTime 과 같은 시계다.
@MainActor enum LaunchClock {
    /// 프로세스가 생긴 때.
    static let born: CFTimeInterval = {
        var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride, name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0 else { return CACurrentMediaTime() }
        let start = info.kp_proc.p_starttime
        return CACurrentMediaTime() - (Date().timeIntervalSince1970 - (Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000))
    }()
    /// iOS 가 누르기 전에 미리 켜 두었는가. 이 표시는 켜진 뒤 사라지므로 `start` 에서 읽어 둔다.
    private static let prewarmed = ProcessInfo.processInfo.environment["ActivePrewarm"] == "1"
    private static var window: CFTimeInterval?

    /// main 의 맨 앞에서 부른다.
    static func start() {
        _ = born; _ = prewarmed
        NotificationCenter.default.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated { if window == nil { window = CACurrentMediaTime() } }
        }
    }
    static var pressed: CFTimeInterval { LaunchIntroMath.pressedAt(born: born, window: window ?? CACurrentMediaTime(), prewarmed: prewarmed) }
}
#endif

extension AppStore {
    /// 저장한 주소의 마지막 상태를 읽어 풀고, 그 대화의 글도 미리 해석한다. 화면에 띄우는 일은 접속 코드를 읽은 뒤 adoptRestoredCredentials 가 한다.
    func readLastSeenAhead(for endpoint: String) -> Task<LastSeenReading?, Never>? {
        #if DEBUG
        if LaunchOptions.arguments.contains("--no-warmup") { return nil }
        #endif
        guard !isDemo, offline.enabled, keepsLastSeen(for: endpoint), let server = try? ServerEndpoint(endpoint) else { return nil }
        let namespace = DraftStore.endpointNamespace(server), offline = offline, style = CE.style
        return Task {
            let reading = await offline.readLastSeenAhead(namespace: namespace)
            // 글 해석은 기다리지 않는다. 늦으면 화면이 하던 대로 스스로 한다.
            if let state = reading?.snapshot?.state { Task.detached(priority: .userInitiated) { LaunchText.read(state, style: style) } }
            return reading
        }
    }
}

/// 첫 화면에 보일 대화의 글 모양을 미리 셈한다. 결과는 화면이 쓰는 것과 같은 기억(MarkdownBlockCache, markdownInline)에 남는다.
enum LaunchText {
    /// 한 화면에 드는 글보다 넉넉히.
    static let count = 14

    static func read(_ state: ProjectState, style: ThemeStyle) {
        // 대화의 날짜 줄과 묶음을 정할 때 모든 글의 시각을 읽는다.
        for message in state.messages { _ = ISODateCache.shared.date(message.at) }
        // 항목으로 나뉜 긴 글은 앞뒤의 글만 첫 화면에 있다. 나눈 것도 기억에 남는다.
        for text in shown(state).flatMap({ text in MarkdownSectionsCache.sections(text).map { [$0.lead, $0.outro].filter { !$0.isEmpty } } ?? [text] }) {
            if ChatBodyText.isStructured(text) {
                for block in MarkdownBlockCache.blocks(text) { for line in lines(block) { _ = markdownInline(line, style: style) } }
            } else { _ = markdownInline(text, style: style) }
        }
    }
    /// 비서 대화의 마지막 글들(팀 소식은 첫 화면에 없다). 맨 아래 것부터.
    static func shown(_ state: ProjectState) -> [String] {
        state.messages.lazy.reversed().filter { !$0.isTeamChannel }.prefix(count).flatMap { ChatSecretaryRow.parts($0) }
    }
    private static func lines(_ block: MarkdownBlock) -> [String] {
        switch block {
        case .heading(_, let text), .paragraph(let text): [text]
        case .list(let items): items.map(\.text)
        case .table(let table): table.header + table.rows.flatMap { $0 }
        case .quote, .code, .rule: []
        }
    }
    #if os(iOS)
    /// 글꼴과 글 해석기를 처음 부르는 값을 미리 치른다(한글 글꼴은 처음 쓸 때 한 번 찾는다).
    static func fonts() {
        _ = try? AttributedString(markdown: "**가** `a`")
        // 탭 막대의 숫자가 처음 쓰는 변환. 부르는 데 드는 묶음 읽기를 여기서 치른다.
        _ = NSAttributedString(AttributedString("0"))
        for weight in [UIFont.Weight.regular, .medium, .semibold] {
            _ = NSAttributedString(string: "아잉이 가나다 Aa 0:00", attributes: [.font: UIFont.systemFont(ofSize: 16, weight: weight)])
                .boundingRect(with: CGSize(width: 300, height: 100), options: .usesLineFragmentOrigin, context: nil)
        }
    }
    #endif
}

#if DEBUG
/// 시작 재기(`--launch-probe http://127.0.0.1:<포트>`): 시험 서버(scripts/verify-server.ts, 접속 코드 code)에 저장된 연결로 켜진 것처럼 시작한다.
/// 키체인을 쓰지 않고, 마지막 상태는 앱의 캐시 폴더에만 남긴다.
private struct ProbeVault: AccessCodeVault {
    func read(_ endpoint: String) async -> AccessCodeReading { .found("code") }
    func save(_ code: String, for endpoint: String) async throws {}
    func remove(for endpoint: String) async {}
}
extension AppStore {
    static func launchProbe() -> AppStore? {
        guard let address = LaunchOptions.value(after: "--launch-probe"), let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let store = AppStore(persistCredentials: false, restoreCredentials: false, offline: OfflineStateStore(directory: cache.appendingPathComponent("LaunchProbe", isDirectory: true)), vault: ProbeVault())
        store.endpoint = address
        store.restoreSavedCredentials()
        return store
    }
}
#endif
