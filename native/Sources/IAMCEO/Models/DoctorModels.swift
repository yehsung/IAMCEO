import Foundation
import Observation

// B3·D8: 설정의 '실행 환경' 점검표(GET /api/doctor)와 진단 파일(POST /api/diagnose).
// 옛 서버는 두 경로를 모른다(404). 그때 화면은 /api/runtime 이 아는 것(실행 엔진·Claude Code·Codex)을 같은 모양으로 보인다(DoctorReport.fallback).

/// 점검 한 항목. 서버가 모르는 상태 글자를 보내도 버리지 않고 '확인 못 함'으로 읽는다.
struct DoctorCheck: Codable, Sendable, Equatable, Identifiable {
    var id: String
    /// ok · warn · fail · unknown
    var state: String = "unknown"
    var title: String
    var detail: String? = nil
    /// 일반 사용자가 할 수 있는 고치는 법 한 줄. 정상이면 없다.
    var fix: String? = nil
    /// 0.2.13: 줄 아래 단추(꺼진 자동 검사의 '다시 켜기', 터미널에서만 되는 도구의 '쓰게 하기'). 옛 서버·다른 항목은 비어 있다.
    var actions: [DoctorAction] = []
    /// 0.4.0: 무엇이 안 되는지 한 문장. 있으면 이것이 제목이고 detail 은 '자세히' 안으로 들어간다. 옛 서버는 없다.
    var problem: String? = nil
    /// 0.4.0: 기술 정보(폴더 경로·PATH·설정 이름). '자세히' 안에만 보인다.
    var more: String? = nil
    /// 0.4.0: 지금 꼭 할 일은 아닌 알림. 확인 필요여도 앞에 띄우지 않고, 정상이어도 '참고'로 센다.
    var advisory: Bool = false
    /// 0.4.0: 쓰지 않는 선택 기능이라 확인할 것이 없다. 옛 서버는 보내지 않는다.
    var unused: Bool = false

    enum CodingKeys: String, CodingKey { case id, state, title, detail, fix, actions, problem, more, advisory, unused }

    init(id: String, state: String = "unknown", title: String, detail: String? = nil, fix: String? = nil, actions: [DoctorAction] = [],
         problem: String? = nil, more: String? = nil, advisory: Bool = false, unused: Bool = false) {
        self.id = id
        self.state = state
        self.title = title
        self.detail = detail
        self.fix = fix
        self.actions = actions
        self.problem = problem
        self.more = more
        self.advisory = advisory
        self.unused = unused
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
        problem = c.lenient(String.self, forKey: .problem)
        more = c.lenient(String.self, forKey: .more)
        advisory = c.lenient(Bool.self, forKey: .advisory) ?? false
        unused = c.lenient(Bool.self, forKey: .unused) ?? false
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
    /// 0.4.0: 앞에 띄울 문제인가(대표가 할 일이 있는 확인 필요·문제).
    var isProblem: Bool { needsAction && !advisory }
    /// 0.4.0: 앞에 띄운 문제의 제목. 옛 서버면 항목 이름.
    var headline: String { problem.flatMap { $0.isEmpty ? nil : $0 } ?? title }
    /// 0.4.0: 접힌 줄 안에서 이 항목이 무엇인가. 하나의 항목은 하나로만 센다.
    enum Standing: Equatable { case note, restart, unchecked, unused, fine }
    var standing: Standing {
        // 누를 것이 남았거나, 알릴 것이 있거나, 정상이지만 할 수 있는 일을 적어 준 항목(GitHub 로그인 등).
        if advisory || actions.contains(where: { !$0.pending }) { return .note }
        if !actions.isEmpty { return .restart }
        if state == "ok" { return fix?.isEmpty == false ? .note : .fine }
        return unused ? .unused : .unchecked
    }
    /// 0.4.0: '자세히' 안의 글. 문제의 제목(problem)이 따로 있으면 찾은 것(detail)도 여기로 온다.
    func technical(asProblem: Bool) -> String? {
        let lines = [asProblem && problem?.isEmpty == false && detail != problem ? detail : nil, more].compactMap { $0 }.filter { !$0.isEmpty }
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }
}

/// 0.4.0: 점검표를 화면에 나누는 법. 할 일이 있는 문제만 앞에 두고, 나머지는 한 줄로 접는다.
struct DoctorSummary: Equatable {
    /// 앞에 보이는 문제. '문제 있음'이 '확인 필요'보다 먼저, 같으면 서버가 준 차례.
    let problems: [DoctorCheck]
    /// 접어 두는 나머지. 참고할 것, 다시 시작하면 되는 것, 확인하지 못한 것이 위에 오고 그 뒤는 서버가 준 차례다.
    let rest: [DoctorCheck]

    init(_ checks: [DoctorCheck]) {
        let shown = checks.filter(\.isProblem), folded = checks.filter { !$0.isProblem }
        problems = shown.filter { $0.state == "fail" } + shown.filter { $0.state != "fail" }
        let first: [DoctorCheck.Standing] = [.note, .restart, .unchecked]
        rest = first.flatMap { one in folded.filter { $0.standing == one } } + folded.filter { !first.contains($0.standing) }
    }

    private func count(_ standing: DoctorCheck.Standing) -> Int { rest.filter { $0.standing == standing }.count }
    /// '참고'라고 적힌 항목의 수.
    var notes: Int { count(.note) }
    /// '확인 못 함'이라고 적힌 항목의 수.
    var unchecked: Int { count(.unchecked) }
    /// 더해 두고 다시 시작만 남은 도구가 있다.
    var waitsForRestart: Bool { count(.restart) > 0 }
    /// 문제도, 알릴 것도, 확인하지 못한 것도 없다. 이때만 '모두 정상'이라고 말한다.
    var allFine: Bool { problems.isEmpty && notes == 0 && unchecked == 0 && !waitsForRestart }

    var title: String {
        if allFine { return String(localized: "모두 정상입니다") }
        return problems.isEmpty ? String(localized: "지금 고칠 문제는 없습니다") : String(localized: "그 밖의 문제는 없습니다")
    }
    var hint: String {
        var parts = [String(localized: "\(rest.count)가지를 확인했습니다")]
        if notes > 0 { parts.append(String(localized: "참고할 것 \(notes)개")) }
        if unchecked > 0 { parts.append(String(localized: "확인하지 못한 것 \(unchecked)개")) }
        if waitsForRestart { parts.append(String(localized: "다시 시작하면 적용되는 것이 있습니다")) }
        return parts.joined(separator: " · ")
    }
}

extension DoctorReport {
    /// 점검표를 모르는 옛 서버와 샘플: GET /api/runtime 이 아는 것(실행 엔진·CLI 설치)으로 같은 모양의 점검표를 만든다.
    static func fallback(_ runtime: RuntimeDiagnostics?) -> [DoctorCheck] {
        guard let runtime else { return [] }
        let core = runtime.core
        var checks = [
            core.available
                ? DoctorCheck(id: "engine", state: "ok", title: String(localized: "실행 엔진"), detail: core.version.map { String(localized: "사용 가능 · \($0)") } ?? String(localized: "사용 가능"))
                : DoctorCheck(id: "engine", state: "fail", title: String(localized: "실행 엔진"),
                              detail: core.installed ? String(localized: "설치됨 · 사용할 수 없음") : String(localized: "설치 필요"),
                              fix: String(localized: "실행 엔진이 없으면 팀장이 일할 수 없습니다. IAMCEO 앱을 다시 설치하세요."), more: core.detail),
        ]
        // 셋 중 하나만 있으면 된다. 하나도 없을 때만 Claude Code 줄이 셋을 함께 알린다.
        let none = !runtime.providers.values.contains(where: \.installed)
        for (cli, title) in [("claude", "Claude Code"), ("codex", "Codex")] {
            guard let provider = runtime.providers[cli] else { continue }
            checks.append(provider.installed
                ? DoctorCheck(id: cli, state: "ok", title: title, detail: String(localized: "설치됨"))
                : cli == "claude" && none
                    ? DoctorCheck(id: cli, state: "warn", title: title, detail: String(localized: "설치 필요"), fix: String(localized: "Claude Code, Codex CLI, Antigravity CLI(Gemini) 중 하나를 설치하고 로그인한 뒤 다시 확인하세요."))
                    : DoctorCheck(id: cli, state: "unknown", title: title, detail: String(localized: "설치하지 않았습니다 · 쓰지 않으면 괜찮습니다"), unused: true))
        }
        // 서버는 Antigravity CLI 가 깔려 있을 때만 이 줄을 보낸다.
        if let gemini = runtime.providers["gemini"] {
            checks.append(DoctorCheck(id: "gemini", state: gemini.installed ? "ok" : "unknown", title: "Gemini", detail: gemini.installed ? String(localized: "설치됨") : String(localized: "설치 필요"), unused: !gemini.installed))
        }
        return checks
    }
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
    /// 0.4.0: 화면에서 부르는 도구 이름(Java·Android 에뮬레이터). 옛 서버에는 없다.
    var label: String? = nil

    enum CodingKeys: String, CodingKey { case kind, projectId, project, reinstall, dir, commands, pending, label }

    init(kind: Kind, projectId: String? = nil, project: String? = nil, reinstall: [String] = [], dir: String? = nil, commands: [String] = [], pending: Bool = false, label: String? = nil) {
        self.kind = kind; self.projectId = projectId; self.project = project; self.reinstall = reinstall
        self.dir = dir; self.commands = commands; self.pending = pending; self.label = label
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
        label = c.lenient(String.self, forKey: .label)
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
    /// 화면에 보일 도구 이름. 옛 서버(label 없음)면 그 폴더의 명령 셋, 그것도 없으면 폴더.
    var toolName: String {
        if let label, !label.isEmpty { return label }
        return commands.isEmpty ? dir ?? "" : commands.prefix(3).joined(separator: ", ")
    }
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
    /// 서버가 점검을 모른다(옛 서버). 이때 화면은 DoctorReport.fallback 을 보인다.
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
    /// 0.2.13: 끝난 일의 알림. 되돌린 프로젝트는 다시 읽은 점검표에서 항목째 빠지므로, 결과는 항목이 아니라 묶음에 보인다.
    private(set) var actionNotes: [String] = []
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
        acting = []; actionErrors = [:]; actionNotes = []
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
    func restoreGitHooks(_ action: DoctorAction, api: APIClient?) async {
        guard let api, action.kind == .gitHooksRestore, let projectId = action.projectId else { return }
        struct Body: Encodable, Sendable { let projectId: String }
        let outcome = await perform(action) {
            let result: GitHooksRestoreResult = try await api.send("/api/devtools/git-hooks", body: Body(projectId: projectId))
            return Self.restoredNote(action.projectName, reinstall: result.reinstall)
        }
        if outcome != .refused { await load(api) }
    }

    /// 0.2.13: 확인 창에서 '추가'를 누른 뒤. 서버 설정에 적기만 하고, 적용은 다음 서버 재시작부터다. 더했으면 true.
    @discardableResult
    func addServicePath(_ action: DoctorAction, api: APIClient?) async -> Bool {
        await addServicePaths([action], api: api)
    }

    /// 0.4.0: 고른 도구 여럿을 차례로 더하고 점검표는 끝에 한 번만 다시 읽는다. 모두 더했으면 true(하나라도 거절되면 false, 까닭은 actionErrors).
    @discardableResult
    func addServicePaths(_ actions: [DoctorAction], api: APIClient?) async -> Bool {
        struct Body: Encodable, Sendable { let dir: String }
        let targets = actions.filter { $0.kind == .servicePathAdd && !$0.pending && $0.dir != nil }
        guard let api, !targets.isEmpty else { return false }
        let mine = actionToken
        var added = 0, stale = false
        for action in targets {
            guard mine == actionToken, !Task.isCancelled else { return false }
            switch await perform(action, work: {
                let _: ServicePathAddResult = try await api.send("/api/devtools/service-path", body: Body(dir: action.dir ?? ""))
                return nil
            }) {
            case .done: added += 1
            case .stale: stale = true
            case .refused: break
            }
        }
        guard mine == actionToken else { return false }
        if added > 0 || stale { await load(api) }
        return added == targets.count
    }

    static func restoredNote(_ project: String, reinstall: [String]) -> String {
        reinstall.isEmpty
            ? String(localized: "\(project): 자동 검사를 다시 켰습니다.")
            : String(localized: "\(project): 자동 검사를 다시 켰습니다. 검사 도구(\(reinstall.joined(separator: ", ")))를 다시 설치해야 할 수 있습니다. 팀장에게 시켜도 됩니다.")
    }

    /// 끝남 · 단추가 낡았음(이미 되돌렸거나 점검표가 옛것이라 다시 읽어야 함) · 거절이나 취소.
    private enum Outcome { case done, stale, refused }

    private func perform(_ action: DoctorAction, work: () async throws -> String?) async -> Outcome {
        guard !acting.contains(action.id) else { return .refused }
        let mine = actionToken
        acting.insert(action.id); actionErrors[action.id] = nil
        defer { if mine == actionToken { acting.remove(action.id) } }
        do {
            let done = try await work()
            guard mine == actionToken else { return .refused }
            if let done { actionNotes.append(done) }
            return .done
        } catch is CancellationError {
            return .refused
        } catch {
            guard mine == actionToken, !Task.isCancelled else { return .refused }
            actionErrors[action.id] = Self.message(error, fallback: String(localized: "바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요."))
            // 이미 되돌렸거나(다른 기기) 점검표가 낡았으면 지금 값을 다시 읽는다.
            let code = (error as? APIError)?.code ?? ""
            return ["git_hooks_not_off", "project_not_found", "service_path_not_in_terminal"].contains(code) ? .stale : .refused
        }
    }

    private static func message(_ error: Error, fallback: String) -> String {
        if let failure = error as? APIError, !failure.message.isEmpty { return failure.localizedDescription }
        if error is URLError { return String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
        return fallback
    }
}
