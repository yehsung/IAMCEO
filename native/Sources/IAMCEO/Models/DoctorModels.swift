import Foundation
import Observation

// B3·D8: 설정의 '실행 환경' 점검표(GET /api/doctor)와 진단 파일(POST /api/diagnose).
// 옛 서버는 두 경로를 모른다(404). 그때 화면은 예전 세 줄(실행 엔진·Claude Code·Codex CLI)을 그대로 보인다.

/// 점검 한 항목. 서버가 모르는 상태 글자를 보내도 버리지 않고 '확인 못 함'으로 읽는다.
struct DoctorCheck: Codable, Sendable, Equatable, Identifiable {
    var id: String
    /// ok · warn · fail · unknown
    var state: String = "unknown"
    var title: String
    var detail: String? = nil
    /// 일반 사용자가 할 수 있는 고치는 법 한 줄. 정상이면 없다.
    var fix: String? = nil
    /// 0.2.13: 줄 아래 단추(개발 도구의 되돌리기·서비스 PATH 에 더하기). 옛 서버·다른 항목은 비어 있다.
    var actions: [DoctorAction] = []

    enum CodingKeys: String, CodingKey { case id, state, title, detail, fix, actions }

    init(id: String, state: String = "unknown", title: String, detail: String? = nil, fix: String? = nil, actions: [DoctorAction] = []) {
        self.id = id
        self.state = state
        self.title = title
        self.detail = detail
        self.fix = fix
        self.actions = actions
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        state = c.lenient(String.self, forKey: .state) ?? "unknown"
        detail = c.lenient(String.self, forKey: .detail)
        fix = c.lenient(String.self, forKey: .fix)
        // 모르는 종류·모양이 어긋난 단추는 그 단추만 버린다(줄은 그대로).
        actions = c.lenientArray(DoctorAction.self, forKey: .actions) ?? []
    }

    var tone: Tone {
        switch state {
        case "ok": .success
        case "warn": .attention
        case "fail": .danger
        default: .neutral
        }
    }

    /// 줄 오른쪽에 점과 함께 보이는 짧은 말.
    var stateLabel: String {
        switch state {
        case "ok": String(localized: "정상")
        case "warn": String(localized: "확인 필요")
        case "fail": String(localized: "문제 있음")
        default: String(localized: "확인 못 함")
        }
    }

    /// 고치는 법을 주의 색으로 보일지. 쓰지 않는 선택 기능의 안내(확인 못 함)는 평범한 색으로 둔다.
    var needsAction: Bool { state == "warn" || state == "fail" }
}

/// 0.2.13: 점검 줄의 단추 하나(서버 shared/types.ts 의 DoctorAction). 누르면 앱이 확인 창을 띄운 뒤 서버가 고친다.
/// - git_hooks_restore: IAMCEO 가 가져올 때 남긴 core.hooksPath=/dev/null·protocol.file.allow=never 두 값을 지운다.
/// - service_path_add: 터미널에만 있는 PATH 폴더를 서버 설정(extraPath)에 더한다. 적용은 다음 서버 재시작부터.
struct DoctorAction: Codable, Sendable, Equatable, Identifiable {
    enum Kind: String, Codable, Sendable {
        case gitHooksRestore = "git_hooks_restore"
        case servicePathAdd = "service_path_add"
    }
    var kind: Kind
    /// git_hooks_restore: 프로젝트 id 와 이름.
    var projectId: String? = nil
    var project: String? = nil
    /// git_hooks_restore: 저장소에 있는 훅 설치 도구 표식(.husky 등). 있으면 '훅을 다시 설치해야 할 수 있다'를 보인다.
    var reinstall: [String] = []
    /// service_path_add: 더할 폴더(절대 경로)와 그 안에서 서버가 못 찾는 명령 몇 개.
    var dir: String? = nil
    var commands: [String] = []
    /// service_path_add: 이미 더해 두었고 이 서버에는 아직 적용 전(다음 재시작부터).
    var pending: Bool = false

    enum CodingKeys: String, CodingKey { case kind, projectId, project, reinstall, dir, commands, pending }

    init(kind: Kind, projectId: String? = nil, project: String? = nil, reinstall: [String] = [], dir: String? = nil, commands: [String] = [], pending: Bool = false) {
        self.kind = kind; self.projectId = projectId; self.project = project; self.reinstall = reinstall
        self.dir = dir; self.commands = commands; self.pending = pending
    }

    /// 모르는 종류, 누를 대상(projectId·dir)이 없는 단추는 읽지 않는다(배열에서 그것만 빠진다).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try c.decode(String.self, forKey: .kind)
        guard let kind = Kind(rawValue: raw) else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown doctor action \(raw)")
        }
        self.kind = kind
        reinstall = c.lenientArray(String.self, forKey: .reinstall) ?? []
        commands = c.lenientArray(String.self, forKey: .commands) ?? []
        pending = c.lenient(Bool.self, forKey: .pending) ?? false
        switch kind {
        case .gitHooksRestore:
            let id = try c.decode(String.self, forKey: .projectId)
            guard !id.isEmpty else { throw DecodingError.dataCorruptedError(forKey: .projectId, in: c, debugDescription: "empty projectId") }
            projectId = id
            project = c.lenient(String.self, forKey: .project)
        case .servicePathAdd:
            let path = try c.decode(String.self, forKey: .dir)
            guard path.hasPrefix("/") else { throw DecodingError.dataCorruptedError(forKey: .dir, in: c, debugDescription: "relative dir") }
            dir = path
        }
    }

    var id: String { kind == .gitHooksRestore ? "hooks:\(projectId ?? "")" : "path:\(dir ?? "")" }
    /// 화면에 보일 프로젝트 이름(없으면 id).
    var projectName: String { project.flatMap { $0.isEmpty ? nil : $0 } ?? projectId ?? "" }
}

/// POST /api/devtools/git-hooks 의 답.
struct GitHooksRestoreResult: Decodable, Sendable {
    var reinstall: [String] = []
    enum CodingKeys: String, CodingKey { case reinstall }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        reinstall = c.lenientArray(String.self, forKey: .reinstall) ?? []
    }
}

/// POST /api/devtools/service-path 의 답.
struct ServicePathAddResult: Decodable, Sendable {
    var extraPath: [String] = []
    enum CodingKeys: String, CodingKey { case extraPath }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        extraPath = c.lenientArray(String.self, forKey: .extraPath) ?? []
    }
}

struct DoctorReport: Codable, Sendable, Equatable {
    var checkedAt: String = ""
    var serverVersion: String = ""
    var checks: [DoctorCheck] = []

    enum CodingKeys: String, CodingKey { case checkedAt, serverVersion, checks }

    init(checkedAt: String = "", serverVersion: String = "", checks: [DoctorCheck] = []) {
        self.checkedAt = checkedAt
        self.serverVersion = serverVersion
        self.checks = checks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        checkedAt = c.lenient(String.self, forKey: .checkedAt) ?? ""
        serverVersion = c.lenient(String.self, forKey: .serverVersion) ?? ""
        // 읽지 못한 항목 하나 때문에 점검표 전체를 버리지 않는다.
        checks = try c.requiredLossyArray(DoctorCheck.self, forKey: .checks)
    }
}

/// POST /api/diagnose 의 답. path 는 서버가 있는 Mac 의 .zip 절대 경로.
struct DiagnosticsFile: Codable, Sendable, Equatable {
    var path: String
    var sizeBytes: Int
    var createdAt: String

    var sizeText: String { "\(max(1, Int((Double(sizeBytes) / 1024).rounded()))) KB" }
}

/// 설정 화면이 쥐는 점검표·진단 파일 상태. 연결이 바뀌면 reset 한다.
@MainActor @Observable final class DoctorPanel {
    private(set) var report: DoctorReport?
    /// 서버가 점검을 모른다(옛 서버). 이때 화면은 예전 줄을 그대로 보인다.
    private(set) var unsupported = false
    private(set) var loading = false
    private(set) var error: String?
    private(set) var diagnostics: DiagnosticsFile?
    private(set) var diagnosing = false
    private(set) var diagnoseError: String?
    /// 점검표 읽기의 세대. 다시 읽으면 앞 읽기의 결과를 버린다.
    private var token = 0
    /// 진단 파일 만들기의 세대. 점검표를 다시 읽어도(설정의 '다시 확인') 만드는 중인 진단은 그대로 끝나야 하므로 따로 센다.
    private var diagnoseToken = 0
    /// 0.2.13: 서버에 보낸 뒤 답을 기다리는 단추(DoctorAction.id).
    private(set) var acting: Set<String> = []
    /// 0.2.13: 단추마다 서버가 거절한 까닭.
    private(set) var actionErrors: [String: String] = [:]
    /// 0.2.13: 끝난 일의 알림(점검 id 별). 되돌린 프로젝트는 다시 읽은 점검표에서 빠지므로 결과는 여기 남긴다.
    private(set) var actionNotes: [String: [String]] = [:]
    /// 단추 일의 세대. 연결이 바뀌면 앞 서버의 답을 버린다.
    private var actionToken = 0
    private var owner: ObjectIdentifier?

    /// 이 연결의 점검표를 읽는다. 다른 서버(다른 연결)로 바뀌었으면 앞 서버의 결과를 먼저 지운다.
    func attach(_ api: APIClient?) async {
        let id = api.map { ObjectIdentifier($0) }
        if id != owner { reset(); owner = id }
        await load(api)
    }

    func reset() {
        token &+= 1; diagnoseToken &+= 1
        report = nil; unsupported = false; loading = false; error = nil
        diagnostics = nil; diagnoseError = nil; diagnosing = false
        actionToken &+= 1
        acting = []; actionErrors = [:]; actionNotes = [:]
    }

    /// 다시 읽는 동안에도 마지막 점검표는 그대로 둔다.
    /// 점검표 글(항목 이름·찾은 것·고치는 법)은 서버가 짓는다. 영어 화면이면 영어로 받는다(서버의 ?lang=en, B3). 한국어는 예전 그대로.
    static func path(for language: AppLanguage) -> String { language == .en ? "/api/doctor?lang=en" : "/api/doctor" }

    func load(_ api: APIClient?) async {
        guard let api else { return }
        token &+= 1
        let mine = token
        loading = true
        defer { if mine == token { loading = false } }
        do {
            let result: DoctorReport = try await api.request(Self.path(for: AppLanguage.current))
            guard mine == token else { return }
            report = result; unsupported = false; error = nil
        } catch let failure as APIError where [404, 405, 501].contains(failure.status) {
            guard mine == token else { return }
            report = nil; unsupported = true; error = nil
        } catch is CancellationError {
        } catch {
            guard mine == token, !Task.isCancelled else { return }
            self.error = Self.message(error, fallback: String(localized: "점검표를 읽지 못했습니다."))
        }
    }

    func makeDiagnostics(_ api: APIClient?) async {
        guard let api, !diagnosing else { return }
        diagnoseToken &+= 1
        let mine = diagnoseToken
        diagnosing = true; diagnoseError = nil
        defer { if mine == diagnoseToken { diagnosing = false } }
        do {
            let result: DiagnosticsFile = try await api.request("/api/diagnose", method: "POST", timeout: 90)
            guard mine == diagnoseToken else { return }
            diagnostics = result
        } catch let failure as APIError where [404, 405, 501].contains(failure.status) {
            guard mine == diagnoseToken else { return }
            diagnoseError = String(localized: "이 서버 버전은 진단 파일을 만들 수 없습니다. IAMCEO를 새 버전으로 올려 주세요.")
        } catch let failure as APIError where failure.code == "LOCAL_ONLY" {
            guard mine == diagnoseToken else { return }
            diagnoseError = String(localized: "진단 파일은 서버가 있는 Mac에서만 만들 수 있습니다.")
        } catch is CancellationError {
        } catch {
            guard mine == diagnoseToken, !Task.isCancelled else { return }
            diagnoseError = Self.message(error, fallback: String(localized: "진단 파일을 만들지 못했습니다."))
        }
    }

    /// 0.2.13: 확인 창에서 '되돌리기'를 누른 뒤. 서버가 그 두 값만 지우고, 점검표를 다시 읽는다.
    func restoreGitHooks(_ action: DoctorAction, checkID: String, api: APIClient?) async {
        guard let api, action.kind == .gitHooksRestore, let projectId = action.projectId else { return }
        struct Body: Encodable, Sendable { let projectId: String }
        await perform(action, checkID: checkID, api: api) {
            let result: GitHooksRestoreResult = try await api.send("/api/devtools/git-hooks", body: Body(projectId: projectId))
            return Self.restoredNote(action.projectName, reinstall: result.reinstall)
        }
    }

    /// 0.2.13: 확인 창에서 '더하기'를 누른 뒤. 서버 설정에 적기만 하고, 적용은 다음 서버 재시작부터다.
    func addServicePath(_ action: DoctorAction, checkID: String, api: APIClient?) async {
        guard let api, action.kind == .servicePathAdd, let dir = action.dir else { return }
        struct Body: Encodable, Sendable { let dir: String }
        await perform(action, checkID: checkID, api: api) {
            let _: ServicePathAddResult = try await api.send("/api/devtools/service-path", body: Body(dir: dir))
            return nil
        }
    }

    static func restoredNote(_ project: String, reinstall: [String]) -> String {
        reinstall.isEmpty
            ? String(localized: "\(project): git 훅을 다시 켰습니다.")
            : String(localized: "\(project): git 훅을 다시 켰습니다. 훅을 다시 설치해야 할 수 있습니다(\(reinstall.joined(separator: ", "))).")
    }

    private func perform(_ action: DoctorAction, checkID: String, api: APIClient, _ work: () async throws -> String?) async {
        guard !acting.contains(action.id) else { return }
        let mine = actionToken
        acting.insert(action.id); actionErrors[action.id] = nil
        defer { if mine == actionToken { acting.remove(action.id) } }
        do {
            let done = try await work()
            guard mine == actionToken else { return }
            if let done { actionNotes[checkID, default: []].append(done) }
            await load(api)
        } catch is CancellationError {
        } catch {
            guard mine == actionToken, !Task.isCancelled else { return }
            actionErrors[action.id] = Self.message(error, fallback: String(localized: "바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요."))
            // 이미 되돌렸거나(다른 기기) 점검표가 낡았으면 지금 값을 다시 읽는다.
            if let failure = error as? APIError, ["git_hooks_not_off", "project_not_found", "service_path_not_in_terminal"].contains(failure.code ?? "") { await load(api) }
        }
    }

    private static func message(_ error: Error, fallback: String) -> String {
        if let failure = error as? APIError, !failure.message.isEmpty { return failure.localizedDescription }
        if error is URLError { return String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
        return fallback
    }
}
