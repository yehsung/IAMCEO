import Foundation
import Observation
import os

struct LocalHostConnection: Sendable, Equatable {
    let url: URL
    let accessCode: String
}

/// D1: 이 Mac 에서 앱이 직접 관리하는 서버가 앱에 든 서버보다 옛 버전이다. 한 번 묻고 다시 시작한다.
struct ServerUpgradeOffer: Sendable, Equatable {
    let runningVersion: String
    let bundledVersion: String
    /// 앱에 든 서버 실행 파일의 build ID. 같은 앱 빌드에는 다시 묻지 않는 기준이다.
    let bundledBuildID: String
}

/// Starting the local host is an explicit onboarding action, never an app-start side effect.
@MainActor @Observable
final class LocalHostService {
    private(set) var isStarting = false
    private(set) var statusText = ""
    /// 서버를 기다리는 동안 마지막으로 만난 문제(기술 정보). 끝내 준비되지 않으면 '자세히'에 보인다.
    @ObservationIgnored private var waitDetail: String?

    func start() async throws -> LocalHostConnection {
        #if os(macOS)
        guard !isStarting else { throw LocalHostError(String(localized: "이미 이 Mac의 서버를 준비하고 있습니다.")) }
        isStarting = true
        defer { isStarting = false }
        let environment = ProcessInfo.processInfo.environment
        let dataHome = Self.dataHome(environment: environment)
        let resources = try Self.runtimeResources(environment: environment)
        let expectedBuildID = try await Self.buildID(resources.daemon, environment: environment)
        statusText = String(localized: "기존 로컬 연결을 확인하는 중")
        var hadConnection = false
        if let current = try Self.readConnection(dataHome: dataHome, environment: environment) {
            hadConnection = true
            let client = try Self.client(current)
            var slowAnswers = 0
            existing: while true {
                do {
                    // 떠 있는 서버가 앱과 다른 빌드여도(앱만 새로 받았다) 건강하면 연결한다. 새 서버로 다시 시작할지는 연결한 뒤 묻는다(ServerUpgradeWatch).
                    let coreAvailable = try await Self.checkHealth(client, expectedBuildID: nil, readinessTimeout: 15, bootstrapTimeout: 30)
                    statusText = coreAvailable ? String(localized: "이 Mac에 연결했습니다") : String(localized: "이 Mac에 연결했습니다 · 실행 엔진은 아직 준비되지 않았습니다")
                    return current
                } catch let error as URLError where error.code == .cannotConnectToHost {
                    // Only a refused connection means it is safe to attempt a new local host.
                    break existing
                } catch let error as URLError where error.code == .timedOut {
                    // 응답이 늦을 뿐 서버는 떠 있다. 서비스를 건드리지 않고 한 번 더 기다린다.
                    slowAnswers += 1
                    guard slowAnswers < 2 else {
                        throw LocalHostError(String(localized: "이 Mac의 서버가 바빠 응답이 늦습니다. 실행 중인 서비스는 바꾸지 않았습니다. 잠시 뒤 다시 시도하세요."))
                    }
                    try Task.checkCancellation()
                    statusText = String(localized: "서버 응답을 기다리는 중")
                } catch let error as APIError where error.status == 503 {
                    // 서버가 뜨는 중이다(STARTING). 서비스는 건드리지 않고 준비될 때까지 기다린다.
                    statusText = String(localized: "서버가 준비되기를 기다리는 중")
                    if let connection = try await awaitReady(dataHome: dataHome, environment: environment, expectedBuildID: nil, attempts: 60, within: .seconds(30)) {
                        return connection
                    }
                    throw LocalHostError(String(localized: "이 Mac의 서버가 아직 준비 중입니다. 실행 중인 서비스는 바꾸지 않았습니다. 잠시 뒤 다시 시도하세요."))
                } catch let error as LocalHostError { throw error }
                catch let error as APIError where error.status == 401 { throw Self.codeMismatch() }
                catch let error as APIError where error.code == LocalServerProof.code { throw LocalHostError(error.message) }
                catch {
                    throw LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 계속 안 되면 Mac을 다시 시작해 주세요. 이 Mac의 서버가 답했지만 연결하지 못했습니다. 서버와 데이터는 바꾸지 않았습니다."), detail: Self.technical(error))
                }
            }
        } else {
            try await Self.requireUnusedPort(Self.port(environment: environment, configured: nil))
        }
        let target = "gui/\(getuid())/com.iamceo.server"
        if try await Self.run(URL(fileURLWithPath: "/bin/launchctl"), arguments: ["print", target], environment: environment, timeout: 15) == 0 {
            // 등록된 서비스가 다시 뜨는 중(재시작·배포 직후)일 수 있다. 서비스는 건드리지 않고 잠시 기다려 본다.
            if hadConnection {
                statusText = String(localized: "서버가 다시 뜨기를 기다리는 중")
                if let connection = try await awaitReady(dataHome: dataHome, environment: environment, expectedBuildID: nil, attempts: 60, within: .seconds(30)) {
                    return connection
                }
            }
            throw LocalHostError(String(localized: "Mac을 다시 시작한 뒤 다시 시도해 주세요. 이 Mac에 등록된 IAMCEO 서버가 답하지 않습니다. 등록된 서버는 바꾸지 않았습니다."),
                                 detail: Self.lines("com.iamceo.server", waitDetail, Self.logs(dataHome)))
        }
        // 여기부터 새로 등록한다. 등록에는 이 앱의 경로가 적히므로, 곧 사라질 자리에서 연 앱이면 멈춘다(떠 있는 서버에 붙는 길은 위에서 끝났다).
        let volume = try? resources.daemon.resourceValues(forKeys: [.volumeIsReadOnlyKey])
        guard !Self.isTemporaryPlace(resources.daemon.path, readOnlyVolume: volume?.volumeIsReadOnly) else {
            throw LocalHostError(String(localized: "이 위치에서 연 IAMCEO로는 서버를 시작할 수 없습니다. IAMCEO를 응용 프로그램 폴더로 옮긴 뒤 다시 열어 주세요."))
        }
        try Self.requireOwnedPlist(daemon: resources.daemon, dataHome: dataHome)
        var launchEnvironment = environment
        launchEnvironment["IAMCEO_HOME"] = dataHome.path
        launchEnvironment["IAMCEO_CORE_BIN"] = resources.core.path
        // 0.2.6 Y: 새로 설치한 서버의 첫 실행 언어(본사·총괄의 기본 이름과 보고 언어)는 이 앱의 화면 언어를 따른다. 이미 있는 데이터는 바꾸지 않는다.
        launchEnvironment["IAMCEO_LANG"] = environment["IAMCEO_LANG"] ?? AppLanguage.current.rawValue
        statusText = String(localized: "이 Mac의 실행 서비스를 준비하는 중")
        // service install 은 서버 준비를 30초까지 기다린 뒤 끝난다.
        let status = try await Self.run(resources.daemon, arguments: ["service", "install"], environment: launchEnvironment, timeout: 90)
        guard status == 0 else {
            throw LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 계속 안 되면 Mac을 다시 시작해 주세요. 이 Mac에 서버를 등록하지 못했습니다."),
                                 detail: Self.lines("iamceo service install: exit \(status)", Self.tilde(Self.servicePlistURL), Self.logs(dataHome)))
        }
        statusText = String(localized: "서버가 준비되기를 기다리는 중")
        if let connection = try await awaitReady(dataHome: dataHome, environment: environment, expectedBuildID: expectedBuildID, attempts: 60, within: .seconds(120)) {
            return connection
        }
        throw LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 계속 안 되면 Mac을 다시 시작해 주세요. 이 Mac의 서버가 아직 준비되지 않았습니다."),
                             detail: Self.lines(waitDetail, Self.logs(dataHome)))
        #else
        throw LocalHostError(String(localized: "서버가 켜진 Mac에 연결해 주세요. 서버는 Mac 앱에서만 켤 수 있습니다."))
        #endif
    }

    /// DMG 창에서 바로 연 앱(/Volumes 의 읽기 전용 디스크)이나 macOS 가 임시 자리로 옮겨 연 앱(AppTranslocation)인가.
    /// 늘 쓰는 외장 디스크(쓸 수 있는 디스크)에 둔 앱은 막지 않는다. 읽기 전용인지 모르면 DMG 로 본다.
    nonisolated static func isTemporaryPlace(_ path: String, readOnlyVolume: Bool?) -> Bool {
        path.contains("/AppTranslocation/") || (path.hasPrefix("/Volumes/") && readOnlyVolume != false)
    }

    // MARK: D1 앱을 올리면 서버도

    #if os(macOS)
    private static var bundledIdentity: (path: String, buildID: String, version: String)?
    /// 이 Mac 서비스(com.iamceo.server)의 설정 파일.
    nonisolated static var servicePlistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/com.iamceo.server.plist")
    }
    #endif

    /// '옛 버전 서버를 앱의 새 서버로 다시 시작'을 물어도 되는지 정한다. 모두 맞을 때만 제안한다.
    /// - 연결한 주소가 이 Mac(127.0.0.1)이고, 포트가 이 데이터 홈의 설정과 같다.
    /// - 등록된 서비스가 **이 앱 안의 실행 파일**을 `serve` 로 돌리고 같은 데이터 홈을 쓴다(앱이 직접 관리하는 설치판).
    ///   git 체크아웃에서 도는 서버(bun 과 소스 경로로 등록된 서비스)는 여기서 걸러져 절대 묻지도 다시 시작하지도 않는다.
    /// - 도는 서버의 build ID 가 앱에 든 것과 다르고, 버전이 정식 번호로 **더 낮다**(같거나 높으면 되돌림이 될 수 있어 묻지 않는다).
    nonisolated static func upgradeOffer(endpoint: String, configuredPort: Int, plist: [String: Any]?, daemonPath: String, dataHome: URL,
                                         defaultHome: URL, running: (buildID: String, version: String)?,
                                         bundled: (buildID: String, version: String)) -> ServerUpgradeOffer? {
        guard managesService(endpoint: endpoint, configuredPort: configuredPort, plist: plist, daemonPath: daemonPath,
                             dataHome: dataHome, defaultHome: defaultHome) else { return nil }
        guard let running, !running.buildID.isEmpty, running.buildID != bundled.buildID,
              let from = ReleaseVersion(running.version), let to = ReleaseVersion(bundled.version), from < to else { return nil }
        return ServerUpgradeOffer(runningVersion: running.version, bundledVersion: bundled.version, bundledBuildID: bundled.buildID)
    }

    /// 다시 시작해도 판이 바뀌지 않는가. 어느 쪽이든 모르면 아니다.
    nonisolated static func restartKeepsBuild(running: String, bundled: String) -> Bool { !running.isEmpty && running == bundled }

    /// 연결한 주소가 이 Mac 의 그 데이터 홈 서버이고, 그 서비스가 이 앱 안의 실행 파일로 등록돼 있는가.
    nonisolated static func managesService(endpoint: String, configuredPort: Int, plist: [String: Any]?, daemonPath: String,
                                           dataHome: URL, defaultHome: URL) -> Bool {
        guard let parts = URLComponents(string: endpoint.trimmingCharacters(in: .whitespacesAndNewlines)),
              ["http", "https"].contains(parts.scheme?.lowercased() ?? ""),
              ["127.0.0.1", "localhost", "::1", "[::1]"].contains(parts.host?.lowercased() ?? ""),
              (parts.port ?? (parts.scheme?.lowercased() == "https" ? 443 : 80)) == configuredPort else { return false }
        guard let plist, plist["Label"] as? String == "com.iamceo.server",
              plist["ProgramArguments"] as? [String] == [daemonPath, "serve"] else { return false }
        let environment = plist["EnvironmentVariables"] as? [String: String]
        let ownerHome = environment?["IAMCEO_HOME"].map { URL(fileURLWithPath: $0).standardizedFileURL } ?? defaultHome.standardizedFileURL
        return ownerHome.path == dataHome.standardizedFileURL.path
    }

    #if os(macOS)
    /// 지금 붙은 서버가 이 앱이 관리하는 옛 버전 서버인지 본다. 하나라도 확인하지 못하면 nil(묻지 않는다).
    /// 서비스·파일·서버를 바꾸지 않는다(읽기만).
    static func checkServerUpgrade(endpoint: String) async -> ServerUpgradeOffer? {
        guard let server = await managedServer(endpoint: endpoint) else { return nil }
        return upgradeOffer(endpoint: endpoint, configuredPort: server.configuredPort, plist: server.plist, daemonPath: server.daemonPath, dataHome: server.dataHome,
                            defaultHome: server.defaultHome, running: server.running, bundled: server.bundled)
    }

    /// 0.4.0: 서비스 PATH 를 바꾼 뒤 '지금 다시 시작'을 보여도 되는가. 이 앱이 관리하는 서비스이고 도는 서버가 앱에 든 것과 **같은 빌드**일 때만이다:
    /// 다시 시작은 앱에 든 서버로 띄우는 일이라, 다르면 판이 바뀐다(옛 판은 '새 버전으로 다시 시작' 줄이 맡는다).
    static func canRestartServer(endpoint: String) async -> Bool {
        guard let server = await managedServer(endpoint: endpoint) else { return false }
        return restartKeepsBuild(running: server.running.buildID, bundled: server.bundled.buildID)
    }

    private struct ManagedServer {
        let configuredPort: Int, plist: [String: Any], daemonPath: String, dataHome: URL, defaultHome: URL
        let running: (buildID: String, version: String), bundled: (buildID: String, version: String)
    }

    private static func managedServer(endpoint: String) async -> ManagedServer? {
        let environment = ProcessInfo.processInfo.environment
        let dataHome = dataHome(environment: environment)
        guard let resources = try? runtimeResources(environment: environment),
              let connection = try? readConnection(dataHome: dataHome, environment: environment),
              let configuredPort = connection.url.port,
              let data = try? Data(contentsOf: servicePlistURL),
              let plist = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any] else { return nil }
        let defaultHome = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".iamceo", isDirectory: true)
        // 실행 파일을 부르기 전에 주소·서비스 소유부터 거른다(git 체크아웃 서버면 여기서 끝난다).
        guard managesService(endpoint: endpoint, configuredPort: configuredPort, plist: plist, daemonPath: resources.daemon.path,
                             dataHome: dataHome, defaultHome: defaultHome) else { return nil }
        // 앱에 든 실행 파일은 이 앱이 떠 있는 동안 바뀌지 않는다. 다시 연결할 때마다 수십 MB 를 다시 읽지 않는다.
        if bundledIdentity?.path != resources.daemon.path {
            guard let build = try? await buildID(resources.daemon, environment: environment),
                  let version = await output(resources.daemon, arguments: ["version"], environment: environment) else { return nil }
            bundledIdentity = (resources.daemon.path, build, version)
        }
        guard let bundledBuild = bundledIdentity?.buildID, let bundledVersion = bundledIdentity?.version,
              let readiness: Readiness = try? await client(connection).request("/api/readiness", timeout: 5),
              let daemon = readiness.daemon, daemon.ready else { return nil }
        // 서비스가 실제로 올라와 있어야 '다시 시작'이 뜻이 있다.
        guard (try? await run(URL(fileURLWithPath: "/bin/launchctl"), arguments: ["print", "gui/\(getuid())/com.iamceo.server"], environment: environment, timeout: 10)) == 0 else { return nil }
        return ManagedServer(configuredPort: configuredPort, plist: plist, daemonPath: resources.daemon.path, dataHome: dataHome, defaultHome: defaultHome,
                             running: (buildID: daemon.buildId, version: daemon.version), bundled: (buildID: bundledBuild, version: bundledVersion))
    }

    /// 앱에 든 서버로 서비스를 다시 시작한다(`iamceo service install --restart`). 팀장 세션은 실행 엔진이 쥐고 있어 이어진다.
    /// 바로 앞에서 조건을 다시 확인하고, 그사이 달라졌으면 아무것도 하지 않는다.
    func restartWithBundledServer(endpoint: String, expected: ServerUpgradeOffer) async throws {
        guard !isStarting else { throw LocalHostError(String(localized: "이미 이 Mac의 서버를 준비하고 있습니다.")) }
        isStarting = true
        defer { isStarting = false }
        statusText = String(localized: "서버를 다시 확인하는 중")
        guard let current = await Self.checkServerUpgrade(endpoint: endpoint), current.bundledBuildID == expected.bundledBuildID else {
            throw LocalHostError(String(localized: "서버 상태가 바뀌어 다시 시작하지 않았습니다. 설정에서 다시 확인해 주세요."))
        }
        try await restartService(progress: String(localized: "서버를 새 버전으로 다시 시작하는 중"))
        statusText = String(localized: "서버를 새 버전으로 다시 시작했습니다")
    }

    /// 같은 빌드의 서버를 다시 시작한다(서비스 PATH 적용). 위와 같은 길이라 팀장 세션은 이어진다. 바로 앞에서 조건을 다시 본다.
    func restartServer(endpoint: String) async throws {
        guard !isStarting else { throw LocalHostError(String(localized: "이미 이 Mac의 서버를 준비하고 있습니다.")) }
        isStarting = true
        defer { isStarting = false }
        guard await Self.canRestartServer(endpoint: endpoint) else {
            throw LocalHostError(String(localized: "서버 상태가 바뀌어 다시 시작하지 않았습니다. 설정에서 다시 확인해 주세요."))
        }
        try await restartService(progress: String(localized: "서버를 다시 시작하는 중"))
        statusText = ""
    }

    private func restartService(progress: String) async throws {
        let environment = ProcessInfo.processInfo.environment
        let resources = try Self.runtimeResources(environment: environment)
        var launchEnvironment = environment
        launchEnvironment["IAMCEO_HOME"] = Self.dataHome(environment: environment).path
        launchEnvironment["IAMCEO_CORE_BIN"] = resources.core.path
        statusText = progress
        // service install --restart 는 내리고, 새 설정으로 올리고, 새 build 가 준비될 때까지(최대 30초) 기다린다.
        let status = try await Self.run(resources.daemon, arguments: ["service", "install", "--restart"], environment: launchEnvironment, timeout: 150)
        guard status == 0 else {
            throw LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 계속 안 되면 Mac을 다시 시작해 주세요. 서버를 다시 시작하지 못했습니다."),
                                 detail: Self.lines("iamceo service install --restart: exit \(status)", Self.logs(Self.dataHome(environment: environment))))
        }
    }

    /// 실행 파일 한 줄 출력(버전 등). 실패하면 nil.
    private nonisolated static func output(_ executable: URL, arguments: [String], environment: [String: String]) async -> String? {
        await Task.detached { () -> String? in
            let process = Process()
            let pipe = Pipe()
            process.executableURL = executable
            process.arguments = arguments
            process.environment = environment
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = pipe
            process.standardError = FileHandle.nullDevice
            do { try process.run() } catch { return nil }
            let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + 5, execute: timeout)
            defer { timeout.cancel() }
            let data: Data = (try? pipe.fileHandleForReading.readToEnd()) ?? Data()
            process.waitUntilExit()
            let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard process.terminationStatus == 0, (1...32).contains(text.count), !text.contains("\n") else { return nil }
            return text
        }.value
    }
    #endif

    #if os(macOS)
    /// 준비될 때까지 0.5초 간격으로 확인한다. 점검 한 번이 길어질 수 있어 횟수와 함께 전체 시간도 묶는다. nil 은 시간 안에 준비되지 않았다는 뜻이다.
    private func awaitReady(dataHome: URL, environment: [String: String], expectedBuildID: String?, attempts: Int, within limit: Duration) async throws -> LocalHostConnection? {
        let deadline = ContinuousClock.now + limit
        var reused: (connection: LocalHostConnection, client: APIClient)?
        // 내 서버인지 확인하지 못한 까닭. 다시 뜨는 사이 잠깐 그럴 수 있어 끝까지 기다리고, 마지막까지 그러면 이 까닭을 보인다.
        var refused: String?
        waitDetail = nil
        for _ in 0..<attempts {
            guard ContinuousClock.now < deadline else { break }
            try Task.checkCancellation()
            if let connection = try Self.readConnection(dataHome: dataHome, environment: environment) {
                do {
                    let client: APIClient
                    if let reused, reused.connection == connection { client = reused.client }
                    else { client = try Self.client(connection); reused = (connection, client) }
                    let coreAvailable = try await Self.checkHealth(client, expectedBuildID: expectedBuildID, readinessTimeout: 4, bootstrapTimeout: 30)
                    statusText = coreAvailable ? String(localized: "이 Mac에 연결했습니다") : String(localized: "이 Mac에 연결했습니다 · 실행 엔진은 아직 준비되지 않았습니다")
                    return connection
                } catch let error as APIError where error.status == 401 {
                    throw Self.codeMismatch()
                } catch let error as LocalHostError where error.message == Self.schemaMismatch {
                    throw error // 기다려도 맞지 않는다.
                } catch let error as APIError where error.code == LocalServerProof.code {
                    refused = error.message
                } catch {
                    refused = nil
                    waitDetail = Self.technical(error)
                    // Startup can expose health before its first bootstrap is ready.
                }
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        if let refused { throw LocalHostError(refused) }
        return nil
    }
    #endif

    private struct Readiness: Decodable, Sendable {
        struct Daemon: Decodable, Sendable { let ready: Bool; let buildId: String; let version: String }
        struct Schema: Decodable, Sendable { let version: Int; let supportedVersion: Int }
        struct Core: Decodable, Sendable { let available: Bool }
        let ok: Bool
        let version: String
        let daemon: Daemon?
        let schema: Schema
        let core: Core?
    }
    private static func client(_ connection: LocalHostConnection) throws -> APIClient {
        APIClient(endpoint: try ServerEndpoint(connection.url.absoluteString), accessCode: connection.accessCode, checksLocalServer: true)
    }
    nonisolated static var schemaMismatch: String {
        String(localized: "이 Mac의 데이터가 실행 중인 서버보다 새 버전이라 연결하지 않았습니다. 데이터는 바꾸지 않았습니다. IAMCEO를 최신 버전으로 업데이트한 뒤 서버를 다시 시작해 주세요.")
    }
    private static func codeMismatch() -> LocalHostError {
        LocalHostError(String(localized: "Mac을 다시 시작한 뒤 다시 시도해 주세요. 이 Mac의 서버가 쓰는 접속 코드가 설정 파일의 것과 다릅니다."), detail: "HTTP 401 · config.json")
    }
    /// '자세히'와 로그에 남기는 기술 정보. 접속 코드, 파일 내용, 응답 본문은 넣지 않는다.
    nonisolated static func technical(_ error: any Error) -> String {
        if let error = error as? APIError { return ["HTTP \(error.status)", error.code].compactMap { $0 }.joined(separator: " ") }
        if let error = error as? LocalHostError, let detail = error.detail { return detail }
        let error = error as NSError
        return "\(error.domain) \(error.code)"
    }
    nonisolated static func lines(_ parts: String?...) -> String { parts.compactMap { $0 }.joined(separator: "\n") }
    private nonisolated static func tilde(_ url: URL) -> String { (url.path as NSString).abbreviatingWithTildeInPath }
    private nonisolated static func logs(_ dataHome: URL) -> String { "logs: " + tilde(dataHome.appendingPathComponent("logs", isDirectory: true)) }
    /// 연결하면 안 되는 까닭. 괜찮으면 nil. `expectedBuildID` 가 nil 이면 빌드가 달라도 된다(이미 떠 있던 서버).
    nonisolated static func healthProblem(ready: Bool, buildID: String, expectedBuildID: String?, schema: Int, supportedSchema: Int) -> String? {
        if schema > supportedSchema, supportedSchema > 0 { return schemaMismatch }
        guard ready, schema > 0, schema == supportedSchema, expectedBuildID == nil || expectedBuildID == buildID else {
            return String(localized: "잠시 뒤 다시 시도해 주세요. 계속 안 되면 IAMCEO를 최신 버전으로 다시 설치해 주세요. 이 Mac의 서버가 아직 준비되지 않았거나 앱과 버전이 맞지 않습니다.")
        }
        return nil
    }
    /// 라이브 서버의 bootstrap 은 바쁠 때 십수 초가 걸린다. 그보다 짧게 끊으면 멀쩡한 서버를 '문제'로 읽는다.
    private static func checkHealth(_ client: APIClient, expectedBuildID: String?, readinessTimeout: TimeInterval, bootstrapTimeout: TimeInterval) async throws -> Bool {
        let readiness: Readiness = try await client.request("/api/readiness", timeout: readinessTimeout)
        if let problem = healthProblem(ready: readiness.ok && readiness.daemon?.ready == true && readiness.daemon?.version == readiness.version,
                                       buildID: readiness.daemon?.buildId ?? "", expectedBuildID: expectedBuildID,
                                       schema: readiness.schema.version, supportedSchema: readiness.schema.supportedVersion) {
            throw LocalHostError(problem, detail: lines("ready: \(readiness.ok && readiness.daemon?.ready == true), version: \(readiness.version)",
                                                        "build: \((readiness.daemon?.buildId ?? "-").prefix(12)), expected: \((expectedBuildID ?? "any").prefix(12))",
                                                        "schema: \(readiness.schema.version), supported: \(readiness.schema.supportedVersion)"))
        }
        let _: Bootstrap = try await client.request("/api/bootstrap", timeout: bootstrapTimeout)
        return readiness.core?.available == true
    }

    #if os(macOS)
    private struct RuntimeResources { let daemon: URL; let core: URL }
    private nonisolated static func buildID(_ executable: URL, environment: [String: String]) async throws -> String {
        try await Task.detached {
            let process = Process()
            let output = Pipe()
            process.executableURL = executable
            process.arguments = ["build-id"]
            process.environment = environment
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            try process.run()
            let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + 5, execute: timeout)
            defer { timeout.cancel() }
            // readDataToEndOfFile 은 읽기 오류를 잡을 수 없는 NSException 으로 던진다.
            let data = try output.fileHandleForReading.readToEnd() ?? Data()
            process.waitUntilExit()
            let identity = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard process.terminationStatus == 0, identity.count == 64,
                  identity.allSatisfy({ $0.isASCII && $0.isHexDigit }) else {
                throw LocalHostError(String(localized: "IAMCEO 앱을 다시 설치해 주세요. 앱에 든 서버 프로그램을 확인하지 못했습니다."),
                                     detail: "iamceo build-id: exit \(process.terminationStatus)")
            }
            return identity
        }.value
    }
    private static func runtimeResources(environment: [String: String]) throws -> RuntimeResources {
        let manager = FileManager.default
        if Bundle.main.bundleURL.pathExtension == "app", let resources = Bundle.main.resourceURL {
            let runtime = resources.appendingPathComponent("runtime", isDirectory: true)
            let daemon = runtime.appendingPathComponent("iamceo")
            let core = runtime.appendingPathComponent("Herdr Core.app/Contents/MacOS/herdr-core")
            if manager.isExecutableFile(atPath: daemon.path), manager.isExecutableFile(atPath: core.path) {
                return RuntimeResources(daemon: daemon, core: core)
            }
        }
        // Source/SwiftPM QA is opt-in and never searches or installs a global executable.
        if let daemonPath = environment["IAMCEO_DAEMON_BIN"], daemonPath.hasPrefix("/"),
           let corePath = environment["IAMCEO_CORE_BIN"], corePath.hasPrefix("/"),
           manager.isExecutableFile(atPath: daemonPath), manager.isExecutableFile(atPath: corePath) {
            return RuntimeResources(daemon: URL(fileURLWithPath: daemonPath), core: URL(fileURLWithPath: corePath))
        }
        throw LocalHostError(String(localized: "IAMCEO 앱을 다시 설치해 주세요. 앱에 든 서버 프로그램을 찾지 못했습니다."),
                             detail: String(localized: "소스에서 실행했다면 bun run build:native로 앱을 만들거나, IAMCEO_DAEMON_BIN과 IAMCEO_CORE_BIN에 실행 파일의 절대 경로를 지정하세요."))
    }

    private struct LocalConfig: Decodable { let accessCode: String; let port: Int? }
    private static func dataHome(environment: [String: String]) -> URL {
        if let path = environment["IAMCEO_HOME"], !path.isEmpty { return URL(fileURLWithPath: path).standardizedFileURL }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".iamceo", isDirectory: true)
    }
    private static func badPort(_ detail: String) -> LocalHostError {
        LocalHostError(String(localized: "서버 포트를 1부터 65535 사이의 숫자로 고쳐 주세요. 저장된 포트 설정이 올바르지 않습니다."), detail: detail)
    }
    private static func port(environment: [String: String], configured: Int?) throws -> Int {
        let value: Int
        if let raw = environment["IAMCEO_PORT"], !raw.isEmpty {
            guard let parsed = Int(raw) else { throw badPort("IAMCEO_PORT=\(raw)") }
            value = parsed
        } else { value = configured ?? 7878 }
        guard (1...65535).contains(value) else { throw badPort("port: \(value)") }
        return value
    }
    private static func readConnection(dataHome: URL, environment: [String: String]) throws -> LocalHostConnection? {
        let configURL = dataHome.appendingPathComponent("config.json")
        guard FileManager.default.fileExists(atPath: configURL.path) else { return nil }
        let config: LocalConfig
        do { config = try JSONDecoder().decode(LocalConfig.self, from: Data(contentsOf: configURL)) }
        catch { throw LocalHostError(String(localized: "IAMCEO 설정 파일(config.json)을 확인해 주세요. 파일을 읽지 못했습니다. 파일은 바꾸지 않았습니다."),
                                     detail: lines(tilde(configURL), String(describing: type(of: error)))) }
        guard !config.accessCode.isEmpty else { throw LocalHostError(String(localized: "IAMCEO 설정 파일(config.json)을 확인해 주세요. 접속 코드가 비어 있습니다. 파일은 바꾸지 않았습니다."),
                                                                     detail: lines(tilde(configURL), "accessCode")) }
        let configuredPort = try port(environment: environment, configured: config.port)
        return LocalHostConnection(url: URL(string: "http://127.0.0.1:\(configuredPort)")!, accessCode: config.accessCode)
    }
    private static func requireUnusedPort(_ port: Int) async throws {
        // No credential is sent when no IAMCEO config exists. Any listener is left alone.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 2
        let session = URLSession(configuration: configuration, delegate: LocalProbeRedirectDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/health")!)
        request.timeoutInterval = 2
        do { let _ = try await session.data(for: request) }
        catch let error as URLError where error.code == .cannotConnectToHost { return }
        catch { throw LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 다른 프로그램이 \(String(port))번 포트를 쓰고 있는지 확인하지 못했습니다. 실행 중인 프로그램은 그대로 두었습니다."),
                                     detail: lines("127.0.0.1:\(port)", technical(error))) }
        throw LocalHostError(String(localized: "\(String(port))번 포트를 쓰는 다른 프로그램을 끄고 다시 시도해 주세요. IAMCEO 서버가 써야 하는 포트입니다. 그 프로그램은 그대로 두었습니다."),
                             detail: "127.0.0.1:\(port)")
    }
    private static func requireOwnedPlist(daemon: URL, dataHome: URL) throws {
        let path = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/com.iamceo.server.plist")
        guard FileManager.default.fileExists(atPath: path.path) else { return }
        let data = try Data(contentsOf: path)
        let object = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        let environment = object?["EnvironmentVariables"] as? [String: String]
        let ownerHome = environment?["IAMCEO_HOME"].map { URL(fileURLWithPath: $0).standardizedFileURL } ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".iamceo")
        guard object?["Label"] as? String == "com.iamceo.server", object?["ProgramArguments"] as? [String] == [daemon.path, "serve"], ownerHome == dataHome else {
            throw LocalHostError(String(localized: "전에 설치한 IAMCEO에서 서버를 켜거나, 그 서버의 등록을 먼저 풀어 주세요. 다른 곳에 설치한 IAMCEO가 이 Mac의 서버로 등록되어 있어 바꾸지 않았습니다."),
                                 detail: tilde(path))
        }
    }
    /// No shell, no command output, and no access code in logs or arguments.
    nonisolated static func run(_ executable: URL, arguments: [String], environment: [String: String], timeout: TimeInterval) async throws -> Int32 {
        let child = ChildRun()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                child.start(executable, arguments: arguments, environment: environment, timeout: timeout, continuation: continuation)
            }
        } onCancel: { child.stop(CancellationError()) }
    }
    #endif
}

#if os(macOS)
/// 자식 프로세스 대기를 한 번만 끝낸다: 정상 종료, 제한 시간, 취소 가운데 먼저 온 쪽이 이긴다.
private final class ChildRun: @unchecked Sendable {
    private let lock = NSLock()
    private let process = Process()
    private var continuation: CheckedContinuation<Int32, any Error>?
    private var result: Result<Int32, any Error>?
    private var launched = false

    func start(_ executable: URL, arguments: [String], environment: [String: String], timeout: TimeInterval,
               continuation: CheckedContinuation<Int32, any Error>) {
        lock.lock()
        if let result { lock.unlock(); continuation.resume(with: result); return } // 시작 전에 취소됨
        self.continuation = continuation
        process.executableURL = executable
        process.arguments = arguments
        process.environment = environment
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] completed in self?.finish(.success(completed.terminationStatus), terminate: false) }
        // 실행까지 잠금 안에서 끝내 취소가 '띄우기 직전'에 끼어들지 못하게 한다.
        do { try process.run(); launched = true; lock.unlock() }
        catch {
            lock.unlock()
            finish(.failure(LocalHostError(String(localized: "IAMCEO 앱을 다시 설치하고 다시 시도해 주세요. 서버를 켜는 데 필요한 프로그램을 실행하지 못했습니다."),
                                           detail: LocalHostService.lines(executable.lastPathComponent, LocalHostService.technical(error)))), terminate: false)
            return
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { [weak self] in
            self?.stop(LocalHostError(String(localized: "잠시 뒤 다시 시도해 주세요. 이 Mac의 서버를 준비하는 데 시간이 너무 오래 걸립니다."),
                                      detail: "\(executable.lastPathComponent) \(arguments.prefix(2).joined(separator: " ")): \(Int(timeout)) s"))
        }
    }
    func stop(_ error: any Error) { finish(.failure(error), terminate: true) }
    private func finish(_ value: Result<Int32, any Error>, terminate: Bool) {
        lock.lock()
        guard result == nil else { lock.unlock(); return }
        result = value
        let waiting = continuation
        continuation = nil
        let running = launched
        lock.unlock()
        if terminate, running, process.isRunning { process.terminate() }
        waiting?.resume(with: value)
    }
}
#endif

/// 이 Mac 의 서버를 켜거나 붙이지 못한 까닭. `message` 는 할 일부터 쉬운 말로, `detail` 은 종료 코드·버전·경로 같은 기술 정보다(연결 화면의 '자세히'와 로그).
struct LocalHostError: LocalizedError, Sendable {
    let message: String
    let detail: String?
    private static let logger = Logger(subsystem: "com.iamceo.native", category: "LocalHost")
    init(_ message: String, detail: String? = nil) {
        self.message = message
        self.detail = detail
        if let detail { Self.logger.error("\(detail, privacy: .public)") }
    }
    var errorDescription: String? { message }
}

#if os(macOS)
private final class LocalProbeRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
#endif
