import Foundation
import OSLog

// String-valued server enums deliberately preserve newly introduced daemon values.

struct ProjectConnection: Codable, Sendable, Equatable {
    var ok: Bool = false
    var reason: String? = nil
    var detail: String? = nil

    /// What the owner reads. A runner-down detail ends with the raw transport error in parentheses
    /// ("… (hello: connect ENOENT /…/core.sock. Start herdr-core with …)"); that belongs in 실행 환경 보기, not in a banner.
    var ownerDetail: String? {
        guard let detail, !detail.isEmpty else { return nil }
        // 서버 문장은 한국어뿐이라, 영어 화면은 사유로 문장을 고른다.
        if AppLanguage.current == .en, let reason, let text = ServerErrorText.text("note_connection_" + reason) {
            return reason == "backend_down" && detail.hasSuffix(")") ? text + String(localized: " · 원인은 실행 환경 보기에서 확인할 수 있습니다") : text
        }
        guard reason == "backend_down", let open = detail.range(of: " (", options: .backwards), detail.hasSuffix(")") else { return detail }
        let head = detail[..<open.lowerBound].trimmingCharacters(in: .whitespaces)
        return head.isEmpty ? detail : head + String(localized: " · 원인은 실행 환경 보기에서 확인할 수 있습니다")
    }
}
extension ProjectConnection {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: ModelKey("ok")) ?? false
        reason = try c.decodeIfPresent(String.self, forKey: ModelKey("reason"))
        detail = try c.decodeIfPresent(String.self, forKey: ModelKey("detail"))
    }
}

struct Project: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var name: String = ""
    var isHq: Bool = false
    var cwd: String = ""
    var runnerEnabled: Bool = false
    var now: String = ""
    var nowAt: String? = nil
    var archived: Bool = false
    var createdAt: String = ""
    var updatedAt: String = ""
    var connection: ProjectConnection = ProjectConnection()
    var tidiedAt: String? = nil
    /// 0.2.13: 이 프로젝트의 Claude 총괄·팀장에게 싣는 개인 도구. 옛 서버면 nil(설정 창에 줄이 없다).
    var memberTools: MemberTools? = nil
    /// 0.3.0 비서 모드. 서버는 켠 프로젝트에만 싣는다. 꺼졌거나 옛 서버면 nil 이라 대화 화면은 지금 그대로다.
    var secretary: ProjectSecretary? = nil
    /// 0.3.0 팀장별 작업본. 서버는 쓰는 중인 프로젝트(나누고 있거나 남은 작업본이 있음)에만 싣는다.
    var worktrees: ProjectWorktrees? = nil
    /// 0.4.0: 폴더를 나누지 못하고 프로젝트 폴더를 함께 쓰는 까닭. 나누거나 아직 모르거나 옛 서버면 nil.
    var worktreesOff: WorktreesOff? = nil
    /// 0.4.0: 예약의 수와 다음 시각. 예약을 만든 적이 없거나 옛 서버면 nil.
    var schedules: ProjectSchedules? = nil
    /// 0.4.0: 비서처럼 쓰는 본사. 프로젝트이거나 옛 서버면 nil(본사는 지금 화면 그대로다).
    var hqSecretary: HqSecretary? = nil
    /// 0.4.0: 프로젝트마다 고른 기능. 하나라도 켜진 프로젝트에만 있다. 설정 화면은 GET /flow 로 읽는다.
    var flow: ProjectFlow? = nil
}
/// 0.3.0: 프로젝트의 비서 모드(서버 shared/types.ts ProjectSecretary). 켜면 대표 글은 비서가 받고, 총괄은 PM 이 되어 '팀 소식' 칸(Message.channel 'team')에 쓴다.
struct ProjectSecretary: Codable, Sendable, Equatable {
    var enabled: Bool = false
    /// 비서가 쓰는 AI 도구(claude·codex·gemini). 서버 기본은 gemini.
    var cli: String = "gemini"
    /// 지금 비서. 아직 띄우지 않았으면 nil.
    var memberId: String? = nil
    /// PM(이 프로젝트의 총괄). '팀 소식' 칸에서 PM 에게 직접 말할 때(비상구) 이 id 를 받는 이로 싣는다.
    var pmId: String? = nil
    /// 0.3.1(R2): 요청판 요약(열린 수·막힌 수·마지막 바뀐 때). 0.3.0 서버는 싣지 않는다(nil).
    var requests: OwnerRequestSummary? = nil
    /// 0.3.1(R3): 결정 기록의 판. 값의 뜻은 보지 말고 바뀌었는지만 본다(열린 결정 기록 화면을 다시 읽는 계기). 옛 서버는 nil.
    var recordRevision: String? = nil
    /// 0.3.4: 비서의 모습(SecretaryCharacter). 옛 서버는 nil(보라 아잉이로 그린다).
    var character: String? = nil
    /// 0.4.0: 비서가 아직 대표에게 답할 수 없는 까닭. 문제가 없거나 옛 서버면 nil.
    var setup: SecretarySetup? = nil
    /// 0.5.0: 한도가 차서 다른 AI 로 답하거나 기다리는 중. cli 는 그동안에도 원래 AI 다. 평소이거나 옛 서버면 nil.
    var aiSwitch: SecretaryAiSwitch? = nil
}
/// 0.4.0: 서버 SecretarySetup. 어느 상태에서든 글은 보낼 수 있다: 서버가 비서 앞에 두었다가 되는 순간 한 번 전한다.
struct SecretarySetup: Codable, Sendable, Equatable {
    /// starting 띄우는 중, needsAI 비서가 쓸 AI 가 필요함, failed 여러 번 띄우지 못함. 모르는 값이면 화면은 아무것도 알리지 않는다.
    enum State: String, SafeStringEnum { case starting, needsAI = "needs_ai", failed, unknown }
    enum Reason: String, SafeStringEnum { case notInstalled = "not_installed", loginNeeded = "login_needed", unknown }
    var state = State.unknown
    /// 비서가 쓰기로 한 AI.
    var cli: String = ""
    var reason: Reason? = nil
    /// 이 프로젝트에서 써 본 다른 AI 가운데 지금 되는 것.
    var used: [String] = []
    /// 쓴 적은 없지만 준비된 AI. 대표가 눌러야만 시작한다.
    var offer: [String] = []
    /// failed: 마지막으로 실패한 까닭.
    var error: String? = nil
}
extension SecretarySetup {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        state = c.lenient(State.self, forKey: ModelKey("state")) ?? .unknown
        cli = c.lenient(String.self, forKey: ModelKey("cli")) ?? ""
        reason = c.lenient(Reason.self, forKey: ModelKey("reason"))
        used = c.lenient([String].self, forKey: ModelKey("used")) ?? []
        offer = c.lenient([String].self, forKey: ModelKey("offer")) ?? []
        error = c.lenient(String.self, forKey: ModelKey("error"))
    }
}
extension ProjectSecretary {
    /// 0.3.1: 모드 판정에 쓰는 칸(enabled·cli·memberId·pmId)만 남긴 값. 요청판 요약·결정 기록 판은 자주 바뀌므로 대화 화면이 보는 값에서는 뺀다
    /// (바뀔 때마다 비서 칸 전체가 다시 계산되지 않게). 요약이 필요한 화면은 state.project.secretary 에서 따로 읽는다.
    var modeOnly: ProjectSecretary { ProjectSecretary(enabled: enabled, cli: cli, memberId: memberId, pmId: pmId, character: character, setup: setup, aiSwitch: aiSwitch) }
}
/// 0.3.0: 저장된 비서 모드 설정(서버 SecretaryModeSetting). 고른 적이 없으면 꺼짐·gemini.
struct SecretaryModeSetting: Codable, Sendable, Equatable {
    var enabled: Bool = false
    var cli: String = "gemini"
    /// 0.3.1(C8): 비서 모델·생각 수준의 저장값. nil 이면 서버 기본. 옛 서버는 싣지 않는다.
    var model: String? = nil
    var effort: String? = nil
}
extension SecretaryModeSetting {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: ModelKey("enabled")) ?? false
        cli = c.lenient(String.self, forKey: ModelKey("cli")) ?? "gemini"
        model = c.lenient(String.self, forKey: ModelKey("model"))
        effort = c.lenient(String.self, forKey: ModelKey("effort"))
    }
}
/// GET·PUT /api/projects/:id/secretary 의 응답.
struct SecretaryModeResult: Decodable, Sendable {
    var mode: SecretaryModeSetting
    var project: Project
    /// 0.4.0: 아직 비서 AI 를 고르지 않은 프로젝트에 서버가 고른 AI 와 그 근거. 고른 뒤이거나 옛 서버면 nil.
    var ai: SecretaryAIPick? = nil
}
/// 서버 SecretaryAiPick. cli 가 nil 이면 쓸 수 있는 AI 가 없다. states 의 값은 ready·not_installed·login_needed·unknown(확인한 AI 만).
struct SecretaryAIPick: Decodable, Sendable, Equatable {
    var cli: String?
    var states: [String: String] = [:]

    /// 저장할 때 보낼 AI. 대표가 AI 칸을 건드리지 않았고(chosen 이 false) 칸의 값이 자리만 채운 것이면 nil 을 보낸다: 서버가 그때의 상태로 다시 고른다.
    /// 자리만 채운 값은 둘이다: 쓸 수 있는 AI 가 없던 때(cli 가 nil)의 처음 값과, 로그인 상태를 제때 읽지 못한 채(unknown) 고른 값.
    /// 그대로 보내면 '대표가 고른 AI' 로 저장돼, 로그인되지 않은 AI 로 떠서 멈춘다.
    static func requested(_ selected: String, pick: SecretaryAIPick?, chosen: Bool) -> String? {
        guard !chosen, let pick else { return selected }
        guard let picked = pick.cli else { return nil }
        return picked == selected && pick.states[selected] == "unknown" ? nil : selected
    }

    /// 저장이 거절된 뒤 다시 읽은 설정을 고치던 값에 입힌다. AI 는 대표가 고른 것이 아니면 서버가 지금 고른 것으로 바꾼다.
    static func refreshed(_ edited: SecretaryModeSetting, with loaded: SecretaryModeSetting, chosen: Bool) -> SecretaryModeSetting {
        var next = loaded
        if chosen { next.cli = edited.cli }
        return next
    }

    /// 고르는 칸 아래의 안내. selected 는 지금 고른 AI 다. 알릴 것이 없으면 nil.
    func note(selected: String) -> String? {
        guard cli != nil else {
            return String(localized: "비서로 쓸 수 있는 AI가 없습니다. 메인 컴퓨터에 Gemini, Claude, Codex 가운데 하나를 설치하고 설정의 'AI 계정'에서 로그인해 주세요")
        }
        if states[selected] == "login_needed" { return String(localized: "\(providerName(selected)) 로그인이 필요합니다. 설정의 'AI 계정'에서 로그인하세요") }
        guard selected == cli, selected != "gemini" else { return nil }
        return states["gemini"] == "not_installed"
            ? String(localized: "Gemini가 설치돼 있지 않아 \(providerName(selected))로 골라 두었습니다")
            : String(localized: "Gemini에 로그인돼 있지 않아 \(providerName(selected))로 골라 두었습니다")
    }
}
/// PUT /api/projects/:id/secretary 몸. 비서가 쓸 AI 만 바꾼다. cli 를 빼면 서버가 고른다.
/// 비서는 끄지 않는다: enabled 는 서버가 받는 모양이라 늘 true 로 보낸다.
struct SecretaryModeRequest: Encodable, Sendable {
    var cli: String?
    private enum CodingKeys: String, CodingKey { case enabled, cli }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(true, forKey: .enabled)
        // 서버는 모르는 칸·null 을 거절한다(z.strictObject, cli 는 enum 이거나 없음).
        try c.encodeIfPresent(cli, forKey: .cli)
    }
}
extension Project {
    /// 0.3.0: 켜진 비서 모드. 꺼졌거나 옛 서버면 nil 이다(화면은 이것 하나로 모드를 가른다).
    var secretaryMode: ProjectSecretary? { secretary?.enabled == true ? secretary : nil }
}
extension ProjectSecretary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        enabled = c.lenient(Bool.self, forKey: ModelKey("enabled")) ?? false
        cli = c.lenient(String.self, forKey: ModelKey("cli")) ?? "gemini"
        memberId = c.lenient(String.self, forKey: ModelKey("memberId"))
        pmId = c.lenient(String.self, forKey: ModelKey("pmId"))
        requests = c.lenient(OwnerRequestSummary.self, forKey: ModelKey("requests"))
        recordRevision = c.lenient(String.self, forKey: ModelKey("recordRevision"))
        character = c.lenient(String.self, forKey: ModelKey("character"))
        setup = c.lenient(SecretarySetup.self, forKey: ModelKey("setup"))
        aiSwitch = c.lenient(SecretaryAiSwitch.self, forKey: ModelKey("aiSwitch"))
    }
}
/// 0.2.13: AI 팀에 싣는 개인 도구(claude.ai 커넥터·MCP 서버를 띄우는 Claude 플러그인). 기본은 둘 다 끔.
struct MemberTools: Codable, Sendable, Equatable {
    var connectors: Bool = false
    var plugins: Bool = false
}
extension MemberTools {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        connectors = try c.decodeIfPresent(Bool.self, forKey: ModelKey("connectors")) ?? false
        plugins = try c.decodeIfPresent(Bool.self, forKey: ModelKey("plugins")) ?? false
    }
}
extension Project {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        name = try c.decodeIfPresent(String.self, forKey: ModelKey("name")) ?? ""
        isHq = try c.decodeIfPresent(Bool.self, forKey: ModelKey("isHq")) ?? false
        cwd = try c.decodeIfPresent(String.self, forKey: ModelKey("cwd")) ?? ""
        runnerEnabled = try c.decodeIfPresent(Bool.self, forKey: ModelKey("runnerEnabled")) ?? false
        now = try c.decodeIfPresent(String.self, forKey: ModelKey("now")) ?? ""
        nowAt = try c.decodeIfPresent(String.self, forKey: ModelKey("nowAt"))
        archived = try c.decodeIfPresent(Bool.self, forKey: ModelKey("archived")) ?? false
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        updatedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("updatedAt")) ?? ""
        connection = try c.decodeIfPresent(ProjectConnection.self, forKey: ModelKey("connection")) ?? ProjectConnection()
        tidiedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("tidiedAt"))
        memberTools = try? c.decodeIfPresent(MemberTools.self, forKey: ModelKey("memberTools"))
        secretary = c.lenient(ProjectSecretary.self, forKey: ModelKey("secretary"))
        worktrees = c.lenient(ProjectWorktrees.self, forKey: ModelKey("worktrees"))
        worktreesOff = c.lenient(WorktreesOff.self, forKey: ModelKey("worktreesOff"))
        schedules = c.lenient(ProjectSchedules.self, forKey: ModelKey("schedules"))
        hqSecretary = c.lenient(HqSecretary.self, forKey: ModelKey("hqSecretary"))
        flow = c.lenient(ProjectFlow.self, forKey: ModelKey("flow"))
    }
}

struct ProjectSummary: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var name: String = ""
    var isHq: Bool = false
    var cwd: String = ""
    var now: String = ""
    var runnerEnabled: Bool = false
    var connection: ProjectConnection = ProjectConnection()
    var decisionCount: Int = 0
    var todoCount: Int = 0
    var needsCount: Int? = nil
    var needsDanger: Bool? = nil
    var inboxCount: Int = 0
    var workingCount: Int = 0
    var blockedCount: Int = 0
    var errorCount: Int = 0
    var memberCount: Int = 0
    /// 0.2.7: 턴을 마쳤지만 서브에이전트가 일하는 팀장 수(서버의 workingCount 에는 들지 않는다). 구형 서버는 보내지 않는다(0).
    var subagentWorkingCount: Int = 0
    /// 0.3.1(R3): 비서 모드가 켜진 프로젝트면 true. 꺼졌거나 옛 서버면 nil(메뉴 이름 '결정 기록…'을 고를 때만 쓴다).
    var secretaryMode: Bool? = nil
    /// 0.3.4: 비서 모드가 켜진 프로젝트의 비서 모습. 옛 서버는 nil.
    var secretaryCharacter: String? = nil
    /// 0.4.0: 비서처럼 쓰는 본사. 그 밖에는 nil.
    var hqSecretary: HqSecretary? = nil
    /// 0.5.0: 비서가 지금 다른 AI 로 답하는 프로젝트에만 있다.
    var secretaryAiSwitch: SecretaryAiSwitchSummary? = nil
}
extension ProjectSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        name = try c.decodeIfPresent(String.self, forKey: ModelKey("name")) ?? ""
        isHq = try c.decodeIfPresent(Bool.self, forKey: ModelKey("isHq")) ?? false
        cwd = try c.decodeIfPresent(String.self, forKey: ModelKey("cwd")) ?? ""
        now = try c.decodeIfPresent(String.self, forKey: ModelKey("now")) ?? ""
        runnerEnabled = try c.decodeIfPresent(Bool.self, forKey: ModelKey("runnerEnabled")) ?? false
        connection = try c.decodeIfPresent(ProjectConnection.self, forKey: ModelKey("connection")) ?? ProjectConnection()
        decisionCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("decisionCount")) ?? 0
        todoCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("todoCount")) ?? 0
        needsCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("needsCount"))
        needsDanger = try c.decodeIfPresent(Bool.self, forKey: ModelKey("needsDanger"))
        inboxCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("inboxCount")) ?? 0
        workingCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("workingCount")) ?? 0
        blockedCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("blockedCount")) ?? 0
        errorCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("errorCount")) ?? 0
        memberCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("memberCount")) ?? 0
        subagentWorkingCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("subagentWorkingCount")) ?? 0
        secretaryMode = c.lenient(Bool.self, forKey: ModelKey("secretaryMode"))
        secretaryCharacter = c.lenient(String.self, forKey: ModelKey("secretaryCharacter"))
        hqSecretary = c.lenient(HqSecretary.self, forKey: ModelKey("hqSecretary"))
        secretaryAiSwitch = c.lenient(SecretaryAiSwitchSummary.self, forKey: ModelKey("secretaryAiSwitch"))
    }
}

struct Member: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var projectId: String = ""
    var handle: String = ""
    var name: String = ""
    var role: String = ""
    var kind: String = "worker"
    var origin: String = "runner"
    var wasAdopted: Bool = false
    var cli: String = "claude"
    var backend: String? = nil
    var modelOverride: String? = nil
    var effortOverride: String? = nil
    var appliedModel: String? = nil
    var appliedEffort: String? = nil
    var status: String = "offline"
    var now: String = ""
    var next: String = ""
    var cwd: String = ""
    var sessionId: String? = nil
    var paneId: String? = nil
    var contextPct: Double? = nil
    var subagents: Int = 0
    var parallel: Bool = false
    var queuedCount: Int = 0
    var lastError: String? = nil
    /// lastError 와 짝인 보류 코드(서버 members.fence_code, 예: starting_unknown). 옛 서버는 싣지 않는다. 보일 문장을 고를 때만 쓴다.
    var fenceCode: String? = nil
    /// 0.2.6 Y: lastError 가 서버가 정한 문장일 때 그 코드(예: last_error_api_outage). 문장은 한국어 그대로 오고, 영어 화면은 이 코드의 문장을 쓴다.
    var lastErrorCode: String? = nil
    var updatedAt: String = ""
    var createdAt: String = ""
    var contextWindow: Int? = nil
    var contextWindowSource: String? = nil
    var contextState: CoreContextState? = nil
    var blockedReason: String? = nil
    var nowAt: String? = nil
    var manualActivityAt: String? = nil
    var statusObservation: StatusObservation? = nil
    var subagentState: SubagentState? = nil
    var executionState: MemberExecutionState? = nil
    var lifecycleState: MemberLifecycleState? = nil
    /// When the member's CLI last did work (its latest turn or tool call); nil from older servers or if it never ran.
    var lastActiveAt: String? = nil
    /// Why the server thinks a blocked member is stuck ("trust_dialog_unrecognized", "start_not_ready"); nil from older
    /// servers. An unknown code is shown like no code at all.
    var blockedCode: String? = nil
    /// 0.3.0: 작업본 팀장이면 그 작업본(브랜치·상태·앞섬·미커밋). 기록이 없는 팀장·옛 서버는 nil 이라 화면이 지금 그대로다.
    var worktree: MemberWorktree? = nil
    /// 0.4.0: 빌드 차례를 기다리는 동안에만 있다.
    var buildWait: MemberBuildWait? = nil
}
extension Member {
    /// 오류 줄을 화면 언어로 고를 때 쓰는 코드: 보류 코드(fenceCode)가 먼저, 없으면 정해진 문장의 코드(lastErrorCode, 0.2.6 Y).
    var errorTextCode: String? { fenceCode ?? lastErrorCode }
}
extension Member {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        handle = try c.decodeIfPresent(String.self, forKey: ModelKey("handle")) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: ModelKey("name")) ?? ""
        role = try c.decodeIfPresent(String.self, forKey: ModelKey("role")) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: ModelKey("kind")) ?? "worker"
        origin = try c.decodeIfPresent(String.self, forKey: ModelKey("origin")) ?? "runner"
        wasAdopted = try c.decodeIfPresent(Bool.self, forKey: ModelKey("wasAdopted")) ?? false
        cli = try c.decodeIfPresent(String.self, forKey: ModelKey("cli")) ?? "claude"
        backend = try c.decodeIfPresent(String.self, forKey: ModelKey("backend"))
        modelOverride = try c.decodeIfPresent(String.self, forKey: ModelKey("modelOverride"))
        effortOverride = try c.decodeIfPresent(String.self, forKey: ModelKey("effortOverride"))
        appliedModel = try c.decodeIfPresent(String.self, forKey: ModelKey("appliedModel"))
        appliedEffort = try c.decodeIfPresent(String.self, forKey: ModelKey("appliedEffort"))
        status = try c.decodeIfPresent(String.self, forKey: ModelKey("status")) ?? "offline"
        now = try c.decodeIfPresent(String.self, forKey: ModelKey("now")) ?? ""
        next = try c.decodeIfPresent(String.self, forKey: ModelKey("next")) ?? ""
        cwd = try c.decodeIfPresent(String.self, forKey: ModelKey("cwd")) ?? ""
        sessionId = try c.decodeIfPresent(String.self, forKey: ModelKey("sessionId"))
        paneId = try c.decodeIfPresent(String.self, forKey: ModelKey("paneId"))
        contextPct = try c.decodeIfPresent(Double.self, forKey: ModelKey("contextPct"))
        subagents = try c.decodeIfPresent(Int.self, forKey: ModelKey("subagents")) ?? 0
        parallel = try c.decodeIfPresent(Bool.self, forKey: ModelKey("parallel")) ?? false
        queuedCount = try c.decodeIfPresent(Int.self, forKey: ModelKey("queuedCount")) ?? 0
        lastError = try c.decodeIfPresent(String.self, forKey: ModelKey("lastError"))
        fenceCode = try? c.decodeIfPresent(String.self, forKey: ModelKey("fenceCode"))
        lastErrorCode = c.lenient(String.self, forKey: ModelKey("lastErrorCode"))
        updatedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("updatedAt")) ?? ""
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        contextWindow = try c.decodeIfPresent(Int.self, forKey: ModelKey("contextWindow"))
        contextWindowSource = try c.decodeIfPresent(String.self, forKey: ModelKey("contextWindowSource"))
        contextState = c.lenient(CoreContextState.self, forKey: ModelKey("contextState"))
        blockedReason = try c.decodeIfPresent(String.self, forKey: ModelKey("blockedReason"))
        nowAt = try c.decodeIfPresent(String.self, forKey: ModelKey("nowAt"))
        manualActivityAt = try c.decodeIfPresent(String.self, forKey: ModelKey("manualActivityAt"))
        statusObservation = c.lenient(StatusObservation.self, forKey: ModelKey("statusObservation"))
        subagentState = c.lenient(SubagentState.self, forKey: ModelKey("subagentState"))
        executionState = c.lenient(MemberExecutionState.self, forKey: ModelKey("executionState"))
        lifecycleState = c.lenient(MemberLifecycleState.self, forKey: ModelKey("lifecycleState"))
        lastActiveAt = try c.decodeIfPresent(String.self, forKey: ModelKey("lastActiveAt"))
        blockedCode = c.lenient(String.self, forKey: ModelKey("blockedCode"))
        worktree = c.lenient(MemberWorktree.self, forKey: ModelKey("worktree"))
        buildWait = c.lenient(MemberBuildWait.self, forKey: ModelKey("buildWait"))
    }
}

struct DecisionOption: Codable, Sendable, Equatable {
    var k: String = ""
    var label: String = ""
    var desc: String? = nil
    /// 0.2.7: 이 선택지는 메모가 있어야 보낼 수 있다('메모에 적음' 등). 옛 서버는 보내지 않는다(false).
    var needsNote: Bool = false
}
extension DecisionOption {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        k = try c.decodeIfPresent(String.self, forKey: ModelKey("k")) ?? ""
        label = try c.decodeIfPresent(String.self, forKey: ModelKey("label")) ?? ""
        desc = try c.decodeIfPresent(String.self, forKey: ModelKey("desc"))
        needsNote = c.lenient(Bool.self, forKey: ModelKey("needsNote")) ?? false
    }
}

struct APIOutage: Codable, Sendable, Equatable {
    var since: String
    var affectedMemberIds: [String]
    var lastProbeAt: String?
    /// 0.5.0: "provider" 면 인터넷이 아니라 AI 회사 서버의 장애다(cli 는 그 AI, retryAt 은 다음에 다시 해 볼 때).
    var cause: String? = nil
    var cli: String? = nil
    var retryAt: String? = nil
}

struct UsageLimit: Codable, Sendable, Equatable {
    var cli: String
    var resetsAt: String? = nil
    var memberIds: [String] = []
    var stillLimited: Bool = false
}
extension UsageLimit {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        cli = try c.decodeIfPresent(String.self, forKey: ModelKey("cli")) ?? ""
        resetsAt = try c.decodeIfPresent(String.self, forKey: ModelKey("resetsAt"))
        memberIds = try c.decodeIfPresent([String].self, forKey: ModelKey("memberIds")) ?? []
        stillLimited = try c.decodeIfPresent(Bool.self, forKey: ModelKey("stillLimited")) ?? false
    }
}

/// 팀장의 CLI 가 도구 승인 창 앞에서 올린 요청(kind "tool_permission"). 비밀로 보이는 값은 서버가 가려 보낸다.
struct ToolPermission: Codable, Sendable, Equatable {
    var tool: String = ""
    var action: String = ""
    var target: String = ""
    var cwd: String? = nil
    var expiresAt: String? = nil
    // 0.3.4. 모두 선택 칸이다(옛 서버·옛 카드는 nil). 뜻은 shared/types.ts ToolPermissionInfo.
    /// "hook": CLI 의 훅이 올린 요청, "screen": 서버가 터미널 화면에서 읽은 확인 창.
    var source: String? = nil
    /// 명령 전문(명령을 돌리는 도구일 때만).
    var command: String? = nil
    /// 명령이 아닌 도구의 전문(고치는 내용·연결 도구의 입력).
    var body: String? = nil
    /// 비밀로 보여 가린 곳의 수.
    var masked: Int? = nil
    /// 다 보이지 않는다. 허용은 잠근다(서버도 거절한다).
    var truncated: Bool? = nil
    /// 직원(AI)이 쓴 한 줄 설명. 서버가 확인한 사실이 아니다.
    var description: String? = nil
    var reason: String? = nil
    var reasonText: ServerTextRef? = nil
    var deletes: Bool? = nil
    /// deletes 의 까닭이 지우는 낱말이 아니라 되돌리기 어려운 명령(git reset --hard 등)이다.
    var irreversible: Bool? = nil
    /// 0.4.0: 무엇에 대한 승인인지 한 문장(글 코드). 서버가 명령을 읽어 만든다. 옛 서버·옛 카드는 nil.
    var explainText: ServerTextRef? = nil
    var screenText: String? = nil
    var acceptsText: Bool? = nil
}
extension ToolPermission {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        tool = try c.decodeIfPresent(String.self, forKey: ModelKey("tool")) ?? ""
        action = try c.decodeIfPresent(String.self, forKey: ModelKey("action")) ?? ""
        target = try c.decodeIfPresent(String.self, forKey: ModelKey("target")) ?? ""
        cwd = try c.decodeIfPresent(String.self, forKey: ModelKey("cwd"))
        expiresAt = try c.decodeIfPresent(String.self, forKey: ModelKey("expiresAt"))
        source = c.lenient(String.self, forKey: ModelKey("source"))
        command = c.lenient(String.self, forKey: ModelKey("command"))
        body = c.lenient(String.self, forKey: ModelKey("body"))
        masked = c.lenient(Int.self, forKey: ModelKey("masked"))
        truncated = c.lenient(Bool.self, forKey: ModelKey("truncated"))
        description = c.lenient(String.self, forKey: ModelKey("description"))
        reason = c.lenient(String.self, forKey: ModelKey("reason"))
        reasonText = c.lenient(ServerTextRef.self, forKey: ModelKey("reasonText"))
        deletes = c.lenient(Bool.self, forKey: ModelKey("deletes"))
        irreversible = c.lenient(Bool.self, forKey: ModelKey("irreversible"))
        explainText = c.lenient(ServerTextRef.self, forKey: ModelKey("explainText"))
        screenText = c.lenient(String.self, forKey: ModelKey("screenText"))
        acceptsText = c.lenient(Bool.self, forKey: ModelKey("acceptsText"))
    }
}

struct Decision: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var projectId: String = ""
    var memberId: String? = nil
    var who: String = ""
    var kind: String? = nil
    var usageLimit: UsageLimit? = nil
    var toolPermission: ToolPermission? = nil
    var title: String = ""
    var detail: String = ""
    var options: [DecisionOption] = []
    var rec: String? = nil
    var group: String? = nil
    var fileId: String? = nil
    var images: [Attachment] = []
    var status: String = "open"
    var choice: String? = nil
    var note: String? = nil
    var batch: Bool = false
    var createdAt: String = ""
    var updatedAt: String = ""
    var answeredAt: String? = nil
    var deliveredAt: String? = nil
    var lastChoice: String? = nil
    var lastNote: String? = nil
    var reopenNote: String? = nil
    var closeKind: String? = nil
    var closeReason: String? = nil
    var closeQuote: String? = nil
    var closedBy: String? = nil
    var closedAt: String? = nil
    /// 0.2.6 Y: 서버가 만든 카드의 글 코드·값·그린 언어(ServerText.swift). 디코딩 때 화면 언어로 바꿔 둔다.
    var textCode: String? = nil
    var textParams: [String: ServerTextParam]? = nil
    var textLang: String? = nil
    var optionTexts: [String: ServerOptionTexts]? = nil
    var closeReasonText: ServerTextRef? = nil
    var reopenNoteText: ServerTextRef? = nil
    /// 0.2.7: 이 카드가 대신한 앞 카드 / 이 카드를 대신한 새 카드(팀장이 고쳐 다시 물었다).
    var replaces: String? = nil
    var replacedBy: String? = nil
    /// 0.2.7: 대표가 답에 붙인 첨부.
    var answerAttachments: [Attachment] = []
    /// 0.2.7: 다시 열린 카드의 직전 답 첨부(lastNote 와 같은 몫). 답 첨부 초안이 비었으면 이것으로 채운다.
    var lastAnswerAttachments: [Attachment] = []
    /// 0.3.0: 누가 답했나. "secretary" 면 비서가 대표의 대화 글(answerSourceMessageId)을 근거로 답했다. 옛 서버·대표가 앱에서 답한 카드는 nil.
    var answeredBy: String? = nil
    var answerSourceMessageId: String? = nil
    /// 0.3.0: 비서가 근거로 든 대표 글의 원문 사본(answeredBy 가 secretary 일 때만). 0.3.1 에서 앱이 읽기 시작했다.
    var answerQuote: String? = nil
    /// 0.3.1(R4): '다르게 답하기'를 할 수 있는 마지막 때(서버가 조건을 판정해 맞는 카드에만 싣는다). 옛 서버는 nil.
    var reanswerableUntil: String? = nil
    /// 0.3.1(R4): 대표가 다시 답해 바뀐 카드의 앞 답(비서가 전한 답). 바뀐 카드에만 있다.
    var previousAnswer: DecisionPreviousAnswer? = nil
    /// 0.3.5: 이 카드에 붙은 자료를 대표가 준 글과 견준 결과. 옛 서버·견주지 않은 카드는 nil.
    var textCheck: DecisionTextCheck? = nil
    /// 0.3.5 목록 결재: 카드에 담긴 항목들과, 번호 목록을 붙이기 전의 배경 글. 옛 서버와 보통 결재는 비어 있다.
    var items: [DecisionItem] = []
    var itemsLead: String? = nil
    /// 0.4.0: 서버가 실행하는 카드(반영·올리기·PR)가 가리키는 변경.
    var change: DecisionChange? = nil
    /// 0.4.0: 추천안으로 먼저 진행. 기능을 켠 프로젝트의 카드에만 있다.
    var provisional: DecisionProvisional? = nil
    /// 0.4.0: 대표가 이 답을 더는 따르지 않기로 한 때. 답과 기록, 끝난 일은 그대로다.
    var retiredAt: String? = nil
    /// 0.4.0: 대화창에서 하는 사이트 로그인. 옛 서버와 보통 결재는 nil.
    var siteLogin: DecisionSiteLogin? = nil
    /// 0.5.0: GitHub 연결 카드. 옛 서버와 보통 결재는 nil.
    var githubConnect: DecisionGitHubConnect? = nil
}
extension Decision {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        memberId = try c.decodeIfPresent(String.self, forKey: ModelKey("memberId"))
        who = try c.decodeIfPresent(String.self, forKey: ModelKey("who")) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: ModelKey("kind"))
        usageLimit = c.lenient(UsageLimit.self, forKey: ModelKey("usageLimit"))
        toolPermission = c.lenient(ToolPermission.self, forKey: ModelKey("toolPermission"))
        title = try c.decodeIfPresent(String.self, forKey: ModelKey("title")) ?? ""
        detail = try c.decodeIfPresent(String.self, forKey: ModelKey("detail")) ?? ""
        options = try c.lossyArray(DecisionOption.self, forKey: ModelKey("options")) ?? []
        rec = try c.decodeIfPresent(String.self, forKey: ModelKey("rec"))
        group = try c.decodeIfPresent(String.self, forKey: ModelKey("group"))
        fileId = try c.decodeIfPresent(String.self, forKey: ModelKey("fileId"))
        images = try c.lossyArray(Attachment.self, forKey: ModelKey("images")) ?? []
        status = try c.decodeIfPresent(String.self, forKey: ModelKey("status")) ?? "open"
        choice = try c.decodeIfPresent(String.self, forKey: ModelKey("choice"))
        note = try c.decodeIfPresent(String.self, forKey: ModelKey("note"))
        batch = try c.decodeIfPresent(Bool.self, forKey: ModelKey("batch")) ?? false
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        updatedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("updatedAt")) ?? ""
        answeredAt = try c.decodeIfPresent(String.self, forKey: ModelKey("answeredAt"))
        deliveredAt = try c.decodeIfPresent(String.self, forKey: ModelKey("deliveredAt"))
        lastChoice = try c.decodeIfPresent(String.self, forKey: ModelKey("lastChoice"))
        lastNote = try c.decodeIfPresent(String.self, forKey: ModelKey("lastNote"))
        reopenNote = try c.decodeIfPresent(String.self, forKey: ModelKey("reopenNote"))
        closeKind = try c.decodeIfPresent(String.self, forKey: ModelKey("closeKind"))
        closeReason = try c.decodeIfPresent(String.self, forKey: ModelKey("closeReason"))
        closeQuote = try c.decodeIfPresent(String.self, forKey: ModelKey("closeQuote"))
        closedBy = try c.decodeIfPresent(String.self, forKey: ModelKey("closedBy"))
        closedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("closedAt"))
        textCode = c.lenient(String.self, forKey: ModelKey("textCode"))
        textParams = c.lenient([String: ServerTextParam].self, forKey: ModelKey("textParams"))
        textLang = c.lenient(String.self, forKey: ModelKey("textLang"))
        optionTexts = c.lenient([String: ServerOptionTexts].self, forKey: ModelKey("optionTexts"))
        closeReasonText = c.lenient(ServerTextRef.self, forKey: ModelKey("closeReasonText"))
        reopenNoteText = c.lenient(ServerTextRef.self, forKey: ModelKey("reopenNoteText"))
        replaces = c.lenient(String.self, forKey: ModelKey("replaces"))
        replacedBy = c.lenient(String.self, forKey: ModelKey("replacedBy"))
        answerAttachments = (try? c.lossyArray(Attachment.self, forKey: ModelKey("answerAttachments"))) ?? []
        lastAnswerAttachments = (try? c.lossyArray(Attachment.self, forKey: ModelKey("lastAnswerAttachments"))) ?? []
        answeredBy = c.lenient(String.self, forKey: ModelKey("answeredBy"))
        answerSourceMessageId = c.lenient(String.self, forKey: ModelKey("answerSourceMessageId"))
        answerQuote = c.lenient(String.self, forKey: ModelKey("answerQuote"))
        reanswerableUntil = c.lenient(String.self, forKey: ModelKey("reanswerableUntil"))
        previousAnswer = c.lenient(DecisionPreviousAnswer.self, forKey: ModelKey("previousAnswer"))
        textCheck = c.lenient(DecisionTextCheck.self, forKey: ModelKey("textCheck"))
        // 하나라도 읽지 못하면 항목을 빠뜨린 카드를 보이지 않고, 번호 목록이 든 보통 결재로 보인다.
        items = c.lenient([DecisionItem].self, forKey: ModelKey("items")) ?? []
        itemsLead = c.lenient(String.self, forKey: ModelKey("itemsLead"))
        change = c.lenient(DecisionChange.self, forKey: ModelKey("change"))
        provisional = c.lenient(DecisionProvisional.self, forKey: ModelKey("provisional"))
        retiredAt = c.lenient(String.self, forKey: ModelKey("retiredAt"))
        siteLogin = c.lenient(DecisionSiteLogin.self, forKey: ModelKey("siteLogin"))
        githubConnect = c.lenient(DecisionGitHubConnect.self, forKey: ModelKey("githubConnect"))
        localizeServerText()
    }
}

extension Decision {
    /// 도구 승인 카드. 답은 기다리는 CLI 에 바로 간다. 0.3.4 부터의 카드는 PermissionCardInfo 로 그린다.
    var isToolPermission: Bool { kind == "tool_permission" }
    /// 0.3.0 비서 모드: 비서가 대표의 대화 글을 근거로 대신 답한 카드.
    var answeredBySecretary: Bool { answeredBy == "secretary" }
}

struct Todo: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var projectId: String = ""
    var memberId: String? = nil
    var who: String = ""
    var title: String = ""
    var detail: String = ""
    var completionNote: String? = nil
    var completionFileIds: [String] = []
    var done: Bool = false
    var doneAt: String? = nil
    var createdAt: String = ""
    var outcome: String? = nil
    var closeReason: String? = nil
    var closedBy: String? = nil
}
extension Todo {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        memberId = try c.decodeIfPresent(String.self, forKey: ModelKey("memberId"))
        who = try c.decodeIfPresent(String.self, forKey: ModelKey("who")) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: ModelKey("title")) ?? ""
        detail = try c.decodeIfPresent(String.self, forKey: ModelKey("detail")) ?? ""
        completionNote = try c.decodeIfPresent(String.self, forKey: ModelKey("completionNote"))
        completionFileIds = try c.decodeIfPresent([String].self, forKey: ModelKey("completionFileIds")) ?? []
        done = try c.decodeIfPresent(Bool.self, forKey: ModelKey("done")) ?? false
        doneAt = try c.decodeIfPresent(String.self, forKey: ModelKey("doneAt"))
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        outcome = try c.decodeIfPresent(String.self, forKey: ModelKey("outcome"))
        closeReason = try c.decodeIfPresent(String.self, forKey: ModelKey("closeReason"))
        closedBy = try c.decodeIfPresent(String.self, forKey: ModelKey("closedBy"))
    }
}

struct WorkItem: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var projectId: String = ""
    var sec: String = ""
    var title: String = ""
    var detail: String = ""
    var who: String = ""
    var order: Int = 0
    var doneAt: String? = nil
    var createdAt: String = ""
    var updatedAt: String = ""
}
extension WorkItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        sec = try c.decodeIfPresent(String.self, forKey: ModelKey("sec")) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: ModelKey("title")) ?? ""
        detail = try c.decodeIfPresent(String.self, forKey: ModelKey("detail")) ?? ""
        who = try c.decodeIfPresent(String.self, forKey: ModelKey("who")) ?? ""
        order = try c.decodeIfPresent(Int.self, forKey: ModelKey("order")) ?? 0
        doneAt = try c.decodeIfPresent(String.self, forKey: ModelKey("doneAt"))
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        updatedAt = try c.decodeIfPresent(String.self, forKey: ModelKey("updatedAt")) ?? ""
    }
}

struct Attachment: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var name: String = ""
    var mime: String = ""
    var size: Int = 0
    var url: String = ""
    var path: String = ""
    var isImage: Bool = false
}
extension Attachment {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        name = try c.decodeIfPresent(String.self, forKey: ModelKey("name")) ?? ""
        mime = try c.decodeIfPresent(String.self, forKey: ModelKey("mime")) ?? ""
        size = try c.decodeIfPresent(Int.self, forKey: ModelKey("size")) ?? 0
        url = try c.decodeIfPresent(String.self, forKey: ModelKey("url")) ?? ""
        path = try c.decodeIfPresent(String.self, forKey: ModelKey("path")) ?? ""
        isImage = try c.decodeIfPresent(Bool.self, forKey: ModelKey("isImage")) ?? false
    }
}

struct Message: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var projectId: String = ""
    var at: String = ""
    var mine: Bool = false
    var memberId: String? = nil
    var who: String = ""
    var kind: String = ""
    var title: String = ""
    var body: String = ""
    /// 0.2.6 Y: 서버가 만든 글의 코드·값·그린 언어(ServerText.swift). 디코딩 때 화면 언어로 바꿔 둔다. 옛 서버는 싣지 않는다.
    var textCode: String? = nil
    var textParams: [String: ServerTextParam]? = nil
    var textLang: String? = nil
    var targetMemberId: String? = nil
    var targetName: String? = nil
    var decisionId: String? = nil
    var fileId: String? = nil
    var fileIds: [String] = []
    var supersedes: String? = nil
    var supersededBy: String? = nil
    var contextFileId: String? = nil
    var deliveryInfo: [MessageDeliveryInfo]? = nil
    var attachments: [Attachment] = []
    var delivery: String? = nil
    var deliveryNote: String? = nil
    /// deliveryNote 가 정해진 보류 문장일 때 서버가 함께 주는 코드(예: held_delivery_unknown). 옛 서버는 싣지 않는다.
    var deliveryCode: String? = nil
    var deliveryRevision: Int? = nil
    /// Z(0.2.6): 받은 팀장이 이 대표 글에 어떻게 하고 있는가(서버가 정한다). 옛 서버는 싣지 않는다.
    var reply: MessageReply? = nil
    /// 0.3.0 비서 모드: "team" 이면 '팀 소식' 칸의 글(PM·팀장 글, 팀 운영 시스템 글, 대표가 PM·팀장을 골라 보낸 비상구 글).
    /// nil 이면 대표 대화의 글이다(대표가 비서에게 보낸 글·비서 글·대표에게 하는 시스템 글, 그리고 모드가 꺼진 프로젝트의 모든 글).
    /// 옛 서버는 싣지 않는다.
    var channel: String? = nil
    /// 0.3.1(C2): 비서 글이 답한 대표 글 id. 비서 글에만 있다. 옛 서버는 nil.
    var replyTo: String? = nil
    /// 0.3.1(R5): 비서 글의 빠른 답 단추(2~3개). 옛 서버·다른 글은 nil.
    var choices: [String]? = nil
    /// 0.3.1(R5): 그 턴에 비서가 남긴 결정 기록('기록함' 칩). 옛 서버·다른 글은 nil.
    var memory: MessageMemory? = nil
    /// 0.4.0: 그 턴에 비서가 대표에 대해 기억했거나 고쳤거나 지운 것. 비서 글에만 있다.
    var ownerMemory: MessageOwnerMemory? = nil
    /// 0.4.0: 비서가 이 답을 하며 찾아본 지난 기록('원래 기록'). 비서 글에만 있다.
    var sources: [MessageSource]? = nil
    /// 0.4.0: 예약한 시각에 서버가 넣은 내 글. 그 밖에는 nil.
    var scheduled: MessageScheduled? = nil
    /// 0.5.0: 비서가 쓰는 AI 가 바뀌었다고 알리는 글. 대표의 글에 대한 답이 아니다. 그 밖에는 nil.
    var secretaryAi: MessageSecretaryAi? = nil
    /// 0.5.1: 이 내 글이 답장한 글의 요약. 답장한 내 글에만 있다(비서 글이 답한 대표 글은 `replyTo` 다). 옛 서버는 nil.
    var quote: MessageQuote? = nil
}
/// 0.5.1: 답장한 원글의 한 줄 요약. 서버가 읽을 때마다 원글에서 만든다.
struct MessageQuote: Codable, Sendable, Equatable {
    enum Kind: String, Codable, Sendable {
        case text, photo, video, file
        /// 모르는 종류는 글로 읽는다. 기기에 남긴 초안 파일도 이 값을 담으므로, 여기서 던지면 초안을 모두 못 읽는다.
        init(from decoder: Decoder) throws { self = Self(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "") ?? .text }
    }
    var messageId: String
    /// 원글이 내 글인가.
    var mine = false
    var kind = Kind.text
    /// 꾸밈 없는 한 줄. 사진·영상뿐인 글이면 비고, 파일뿐이면 파일 이름이다.
    var preview = ""
    /// 원글이 사라졌다.
    var gone = false
}
extension MessageQuote {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        messageId = try c.decode(String.self, forKey: ModelKey("messageId"))
        mine = c.lenient(Bool.self, forKey: ModelKey("mine")) ?? false
        kind = c.lenient(Kind.self, forKey: ModelKey("kind")) ?? .text
        preview = c.lenient(String.self, forKey: ModelKey("preview")) ?? ""
        gone = c.lenient(Bool.self, forKey: ModelKey("gone")) ?? false
    }
}
extension Message {
    /// 0.3.0: 팀 소식 칸의 글인가.
    var isTeamChannel: Bool { channel == "team" }
}
extension Message {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        at = try c.decodeIfPresent(String.self, forKey: ModelKey("at")) ?? ""
        mine = try c.decodeIfPresent(Bool.self, forKey: ModelKey("mine")) ?? false
        memberId = try c.decodeIfPresent(String.self, forKey: ModelKey("memberId"))
        who = try c.decodeIfPresent(String.self, forKey: ModelKey("who")) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: ModelKey("kind")) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: ModelKey("title")) ?? ""
        body = try c.decodeIfPresent(String.self, forKey: ModelKey("body")) ?? ""
        textCode = c.lenient(String.self, forKey: ModelKey("textCode"))
        textParams = c.lenient([String: ServerTextParam].self, forKey: ModelKey("textParams"))
        textLang = c.lenient(String.self, forKey: ModelKey("textLang"))
        localizeServerText()
        targetMemberId = try c.decodeIfPresent(String.self, forKey: ModelKey("targetMemberId"))
        targetName = try c.decodeIfPresent(String.self, forKey: ModelKey("targetName"))
        decisionId = try c.decodeIfPresent(String.self, forKey: ModelKey("decisionId"))
        fileId = try c.decodeIfPresent(String.self, forKey: ModelKey("fileId"))
        fileIds = try c.decodeIfPresent([String].self, forKey: ModelKey("fileIds")) ?? fileId.map { [$0] } ?? []
        supersedes = try c.decodeIfPresent(String.self, forKey: ModelKey("supersedes"))
        supersededBy = try c.decodeIfPresent(String.self, forKey: ModelKey("supersededBy"))
        contextFileId = try c.decodeIfPresent(String.self, forKey: ModelKey("contextFileId"))
        deliveryInfo = c.lenientArray(MessageDeliveryInfo.self, forKey: ModelKey("deliveryInfo"))
        attachments = try c.lossyArray(Attachment.self, forKey: ModelKey("attachments")) ?? []
        delivery = try c.decodeIfPresent(String.self, forKey: ModelKey("delivery"))
        if try c.decodeIfPresent(String.self, forKey: ModelKey("deliveryDisposition")) == "dismissed" { delivery = "dismissed" }
        deliveryNote = try c.decodeIfPresent(String.self, forKey: ModelKey("deliveryNote"))
        deliveryCode = try? c.decodeIfPresent(String.self, forKey: ModelKey("deliveryCode"))
        deliveryRevision = try c.decodeIfPresent(Int.self, forKey: ModelKey("deliveryRevision"))
        // 모양이 어긋난 답 상태는 없는 것으로 읽는다(글 자체는 그대로 보인다).
        reply = try? c.decodeIfPresent(MessageReply.self, forKey: ModelKey("reply"))
        channel = c.lenient(String.self, forKey: ModelKey("channel"))
        replyTo = c.lenient(String.self, forKey: ModelKey("replyTo"))
        choices = c.lenientArray(String.self, forKey: ModelKey("choices")).flatMap { $0.isEmpty ? nil : $0 }
        memory = c.lenient(MessageMemory.self, forKey: ModelKey("memory"))
        ownerMemory = c.lenient(MessageOwnerMemory.self, forKey: ModelKey("ownerMemory"))
        sources = c.lenientArray(MessageSource.self, forKey: ModelKey("sources")).flatMap { $0.isEmpty ? nil : $0 }
        scheduled = c.lenient(MessageScheduled.self, forKey: ModelKey("scheduled"))
        secretaryAi = c.lenient(MessageSecretaryAi.self, forKey: ModelKey("secretaryAi"))
        quote = c.lenient(MessageQuote.self, forKey: ModelKey("quote"))
    }
}

struct FileDoc: Codable, Sendable, Identifiable, Equatable {
    var id: String = ""
    var kind: String = ""
    var projectId: String = ""
    var title: String = ""
    var who: String = ""
    var memberId: String? = nil
    var summary: String = ""
    var body: String = ""
    var path: String? = nil
    var attachments: [Attachment] = []
    var createdAt: String = ""
    var order: Int = 0
    var reused: Bool? = nil
    /// 0.2.7: 판 갈이. replaces 앞 판, replacedBy 새 판(있으면 이 자료는 옛 판), versions 목록의 최신 판이 가진 판 수(2 이상일 때만).
    var replaces: String? = nil
    var replacedBy: String? = nil
    var versions: Int? = nil
}
extension FileDoc {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(String.self, forKey: ModelKey("id"))
        kind = try c.decodeIfPresent(String.self, forKey: ModelKey("kind")) ?? ""
        projectId = try c.decodeIfPresent(String.self, forKey: ModelKey("projectId")) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: ModelKey("title")) ?? ""
        who = try c.decodeIfPresent(String.self, forKey: ModelKey("who")) ?? ""
        memberId = try c.decodeIfPresent(String.self, forKey: ModelKey("memberId"))
        summary = try c.decodeIfPresent(String.self, forKey: ModelKey("summary")) ?? ""
        body = try c.decodeIfPresent(String.self, forKey: ModelKey("body")) ?? ""
        path = try c.decodeIfPresent(String.self, forKey: ModelKey("path"))
        attachments = try c.lossyArray(Attachment.self, forKey: ModelKey("attachments")) ?? []
        createdAt = try c.decodeIfPresent(String.self, forKey: ModelKey("createdAt")) ?? ""
        reused = try c.decodeIfPresent(Bool.self, forKey: ModelKey("reused"))
        order = try c.decodeIfPresent(Int.self, forKey: ModelKey("order")) ?? 0
        replaces = c.lenient(String.self, forKey: ModelKey("replaces"))
        replacedBy = c.lenient(String.self, forKey: ModelKey("replacedBy"))
        versions = c.lenient(Int.self, forKey: ModelKey("versions"))
    }
}

struct Activity: Codable, Sendable, Identifiable {
    var id: Int = 0
    var memberId: String = ""
    var at: String = ""
    var kind: String = ""
    var text: String = ""
    /// 0.2.6 Y: 서버가 만든 줄의 코드·값·그린 언어. 디코딩 때 화면 언어로 바꿔 둔다.
    var textCode: String? = nil
    var textParams: [String: ServerTextParam]? = nil
    var textLang: String? = nil
}
extension Activity {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        id = try c.decode(Int.self, forKey: ModelKey("id"))
        memberId = try c.decodeIfPresent(String.self, forKey: ModelKey("memberId")) ?? ""
        at = try c.decodeIfPresent(String.self, forKey: ModelKey("at")) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: ModelKey("kind")) ?? ""
        text = try c.decodeIfPresent(String.self, forKey: ModelKey("text")) ?? ""
        textCode = c.lenient(String.self, forKey: ModelKey("textCode"))
        textParams = c.lenient([String: ServerTextParam].self, forKey: ModelKey("textParams"))
        textLang = c.lenient(String.self, forKey: ModelKey("textLang"))
        localizeServerText()
    }
}

struct RankConfig: Codable, Sendable, Equatable {
    var model: String? = nil
    var effort: String? = nil
}
extension RankConfig {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        model = try c.decodeIfPresent(String.self, forKey: ModelKey("model"))
        effort = try c.decodeIfPresent(String.self, forKey: ModelKey("effort"))
    }
}

struct Settings: Codable, Sendable, Equatable {
    var backend: String? = nil
    var permissionMode: String = "default"
    var ranks: [String: RankConfig] = [:]
    var codexRanks: [String: RankConfig] = [:]
    /// Gemini(Antigravity CLI)의 직급표. 이 칸을 보내지 않는 서버(0.2.9 까지)에서는 nil 이다. nil 을 그대로 두어야, 설정을 통째로
    /// 되돌려 보내는 옛 서버의 저장(PUT)에 그 서버가 모르는 칸이 실리지 않는다. 읽고 쓸 때는 geminiRankTable 을 쓴다.
    var geminiRanks: [String: RankConfig]? = nil
    var maxConcurrentTurns: Int = 4
    var compactAtPct: Int = 70
    var maxAwakeWorkers: Int = 8
    var notifyMac: Bool = false
    var macScriptNotifications: Bool = true
    var boardTidyHours: Double = 6
    var contextWindowDefault: Int? = nil
    var contextWindows: [String: Int]? = nil
    /// false only on a server that has not been told how sessions may run commands yet (a brand-new install).
    /// nil from older servers, which is read as "already chosen": the first-run choice is never shown for them.
    var permissionAcknowledged: Bool? = nil
    /// Language the lead and staff write to the owner in ("ko" | "en"). nil from older servers: the row is hidden there.
    var reportLanguage: String? = nil
    /// 0.2.11: AI 도구(CLI) 새 판 알림(설정 › 알림). 끄면 새 판의 iPhone 푸시·Mac 알림·앱 띠를 내지 않는다. nil 이면 이 칸을 모르는 옛 서버다:
    /// 칸을 그리지 않고, nil 을 그대로 두어 그 서버에 보내는 저장(PUT)에 실리지 않게 한다.
    var notifyCliUpdates: Bool? = nil
    /// 0.3.5: 이만큼(시간) 쉰 팀장을 서버가 재운다. 0 은 끔. nil 이면 이 칸을 모르는 옛 서버다(줄을 그리지 않고 저장에도 싣지 않는다).
    var idleSleepHours: Int? = nil
    /// 0.4.0: 비서가 대표를 부르는 이름. nil 이면 처음 값(대표님)이거나 이 칸을 모르는 옛 서버다. 저장할 때 빈 글자는 처음 값으로 되돌린다.
    var ownerAddress: String? = nil
    /// 0.4.0: 비서가 대표에 대해 기억하기. 끈 때만 false 로 온다. 켜고 끄기는 기억 화면에서 바로 저장한다(설정의 초안에 싣지 않는다).
    var ownerMemory: Bool? = nil
    /// 0.3.5: 자동 검사 스위치. nil 이면 이 칸을 모르는 옛 서버다(줄을 그리지 않고 저장에도 싣지 않는다).
    var checks: CheckSettings? = nil
    /// 0.5.0: 비서 AI 자동 전환. nil 이면 이 칸을 모르는 옛 서버다(줄을 그리지 않고 저장에도 싣지 않는다).
    var secretaryAutoSwitch: SecretaryAutoSwitch? = nil
    /// 0.5.0: 웹 일에 쓸 브라우저. nil 이면 처음 값(IAMCEO 브라우저)이거나 이 칸을 모르는 옛 서버다. 고르면 바로 저장한다(설정의 초안에 싣지 않는다).
    var webBrowser: WebBrowserChoice? = nil
    /// 0.5.0: 서버 Mac 의 Wi-Fi 가 불안정하면 껐다 켜기. nil 이면 이 칸을 모르는 옛 서버다. 바로 저장한다(설정의 초안에 싣지 않는다).
    var wifiReconnect: Bool? = nil
}
extension Settings {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        backend = try c.decodeIfPresent(String.self, forKey: ModelKey("backend"))
        permissionMode = try c.decodeIfPresent(String.self, forKey: ModelKey("permissionMode")) ?? "default"
        ranks = try c.decodeIfPresent([String: RankConfig].self, forKey: ModelKey("ranks")) ?? [:]
        codexRanks = try c.decodeIfPresent([String: RankConfig].self, forKey: ModelKey("codexRanks")) ?? [:]
        geminiRanks = c.lenient([String: RankConfig].self, forKey: ModelKey("geminiRanks"))
        maxConcurrentTurns = try c.decodeIfPresent(Int.self, forKey: ModelKey("maxConcurrentTurns")) ?? 4
        compactAtPct = try c.decodeIfPresent(Int.self, forKey: ModelKey("compactAtPct")) ?? 70
        maxAwakeWorkers = try c.decodeIfPresent(Int.self, forKey: ModelKey("maxAwakeWorkers")) ?? 8
        macScriptNotifications = try c.decodeIfPresent(Bool.self, forKey: ModelKey("macScriptNotifications")) ?? true
        notifyMac = try c.decodeIfPresent(Bool.self, forKey: ModelKey("notifyMac")) ?? false
        boardTidyHours = try c.decodeIfPresent(Double.self, forKey: ModelKey("boardTidyHours")) ?? 6
        contextWindowDefault = try c.decodeIfPresent(Int.self, forKey: ModelKey("contextWindowDefault"))
        contextWindows = try c.decodeIfPresent([String: Int].self, forKey: ModelKey("contextWindows"))
        permissionAcknowledged = c.lenient(Bool.self, forKey: ModelKey("permissionAcknowledged"))
        reportLanguage = c.lenient(String.self, forKey: ModelKey("reportLanguage"))
        notifyCliUpdates = c.lenient(Bool.self, forKey: ModelKey("notifyCliUpdates"))
        idleSleepHours = c.lenient(Int.self, forKey: ModelKey("idleSleepHours"))
        ownerAddress = c.lenient(String.self, forKey: ModelKey("ownerAddress")).flatMap { $0.isEmpty ? nil : $0 }
        ownerMemory = c.lenient(Bool.self, forKey: ModelKey("ownerMemory"))
        checks = c.lenient(CheckSettings.self, forKey: ModelKey("checks"))
        secretaryAutoSwitch = c.lenient(SecretaryAutoSwitch.self, forKey: ModelKey("secretaryAutoSwitch"))
        webBrowser = c.lenient(WebBrowserChoice.self, forKey: ModelKey("webBrowser"))
        wifiReconnect = c.lenient(Bool.self, forKey: ModelKey("wifiReconnect"))
    }

    /// Gemini 직급표를 다른 CLI 의 표와 같은 모양으로(RankSettingsCLI.ranksKeyPath). 없으면 빈 표(전부 CLI 기본값)로 읽는다.
    /// 서버가 이 칸을 모르면(geminiRanks 가 nil) 써도 남지 않는다: 그 서버에 보낼 수 없는 값이다.
    var geminiRankTable: [String: RankConfig] {
        get { geminiRanks ?? [:] }
        set { if geminiRanks != nil { geminiRanks = newValue } }
    }
}

struct HerdrInfo: Codable, Sendable, Equatable {
    var installed: Bool = false
    var running: Bool = false
    var compatible: Bool = false
    var version: String? = nil
    var warning: String? = nil
}
extension HerdrInfo {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        installed = try c.decodeIfPresent(Bool.self, forKey: ModelKey("installed")) ?? false
        running = try c.decodeIfPresent(Bool.self, forKey: ModelKey("running")) ?? false
        compatible = try c.decodeIfPresent(Bool.self, forKey: ModelKey("compatible")) ?? false
        version = try c.decodeIfPresent(String.self, forKey: ModelKey("version"))
        warning = try c.decodeIfPresent(String.self, forKey: ModelKey("warning"))
    }
}

struct Bootstrap: Codable, Sendable, Equatable {
    var apiOutage: APIOutage? = nil
    var runtime: RuntimeDiagnostics? = nil
    var version: String = ""
    var settings: Settings = Settings()
    var projects: [ProjectSummary] = []
    var herdr: HerdrInfo = HerdrInfo()
    var home: String = ""
    var urls: [String] = []
    var cli: String = "iamceo"
    var rankOverrides: [String: Int] = [:]
    /// Health of the execution engine (herdr-core); nil from older servers.
    var engine: EngineState? = nil
    /// Tailscale on the server's Mac; nil from older servers and from installs that never opened a Tailscale address.
    var tailnet: TailnetState? = nil
    /// D5: 서버 버전과 API 단계. 버전 머리글을 받은 서버만 싣는다(옛 서버는 nil).
    var server: ServerVersionInfo? = nil
    /// D5: 앱과 서버가 실제로 맞지 않을 때만 실린다.
    var compat: CompatState? = nil
    /// 0.2.11: 설치된 CLI 마다 지금 판·최신 판·업데이트 진행(CLIUpdateModels.swift). 옛 서버는 nil.
    var cliUpdates: [CLIUpdateInfo]? = nil
    /// 0.4.0: '이제 비서에게 말하면 돼요' 안내 카드를 보일 때만 true. 한 기기에서 닫으면 모든 기기에서 사라진다. 옛 서버는 nil.
    var secretaryIntro: Bool? = nil
    /// 0.4.0: 그 카드에 '직접 고친 총괄 규칙은 PM 에게 옮겨지지 않았다'는 줄을 더할 때만 true.
    var secretaryIntroLeadRules: Bool? = nil
}
extension Bootstrap {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        apiOutage = c.lenient(APIOutage.self, forKey: ModelKey("apiOutage"))
        runtime = c.lenient(RuntimeDiagnostics.self, forKey: ModelKey("runtime"))
        version = try c.decodeIfPresent(String.self, forKey: ModelKey("version")) ?? ""
        settings = try c.decodeIfPresent(Settings.self, forKey: ModelKey("settings")) ?? Settings()
        // 키 자체는 필수로 둔다: 목록이 없는 응답을 빈 회사로 읽지 않는다.
        projects = try c.requiredLossyArray(ProjectSummary.self, forKey: ModelKey("projects"))
        herdr = try c.decodeIfPresent(HerdrInfo.self, forKey: ModelKey("herdr")) ?? HerdrInfo()
        home = try c.decodeIfPresent(String.self, forKey: ModelKey("home")) ?? ""
        urls = try c.decodeIfPresent([String].self, forKey: ModelKey("urls")) ?? []
        cli = try c.decodeIfPresent(String.self, forKey: ModelKey("cli")) ?? "iamceo"
        rankOverrides = try c.decodeIfPresent([String: Int].self, forKey: ModelKey("rankOverrides")) ?? [:]
        engine = c.lenient(EngineState.self, forKey: ModelKey("engine"))
        tailnet = c.lenient(TailnetState.self, forKey: ModelKey("tailnet"))
        server = c.lenient(ServerVersionInfo.self, forKey: ModelKey("server"))
        compat = c.lenient(CompatState.self, forKey: ModelKey("compat"))
        // 읽지 못한 CLI 하나만 버린다. 칸이 배열이 아니면 '없음'(옛 서버처럼).
        cliUpdates = c.lenientArray(CLIUpdateInfo.self, forKey: ModelKey("cliUpdates"))
        secretaryIntro = c.lenient(Bool.self, forKey: ModelKey("secretaryIntro"))
        secretaryIntroLeadRules = c.lenient(Bool.self, forKey: ModelKey("secretaryIntroLeadRules"))
    }
}

/// `state` stays a plain string: a value this app does not know ("ok" included) shows nothing.
struct EngineState: Codable, Sendable, Equatable {
    var state: String = "ok"
    var version: String? = nil
    var expectedVersion: String? = nil
}
extension EngineState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        state = try c.decode(String.self, forKey: ModelKey("state"))
        version = c.lenient(String.self, forKey: ModelKey("version"))
        expectedVersion = c.lenient(String.self, forKey: ModelKey("expectedVersion"))
    }
}

/// `state` stays a plain string: only "off" (Tailscale is off on the server's Mac, so the iPhone cannot reach it)
/// shows anything; "ok" and values this app does not know are silent.
struct TailnetState: Codable, Sendable, Equatable {
    var state: String = "ok"
    var lastAddress: String? = nil
    /// When the address went missing (ISO). It also tells one off period from the next.
    var since: String? = nil
    /// The server already posted the Mac notification for this off period, so the app must not post its own.
    var macNotified: Bool? = nil
}
extension TailnetState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        state = try c.decode(String.self, forKey: ModelKey("state"))
        lastAddress = c.lenient(String.self, forKey: ModelKey("lastAddress"))
        since = c.lenient(String.self, forKey: ModelKey("since"))
        macNotified = c.lenient(Bool.self, forKey: ModelKey("macNotified"))
    }
}

struct ProjectState: Codable, Sendable, Equatable {
    var project: Project = Project()
    var members: [Member] = []
    var decisions: [Decision] = []
    var doneDecisionCount: Int = 0
    var todos: [Todo] = []
    var work: [WorkItem] = []
    var messages: [Message] = []
    var files: [FileDoc] = []
    var deliveryNotices: DeliveryNotices? = nil
    /// 0.2.10: 창 묶음을 받았을 때만 있다(옛 서버·옛 묶음은 nil). 있으면 todos·work 는 끝난 것을 최근 것만, files 는 옛 판을 뺀 채로 왔다.
    var window: ProjectStateWindow? = nil
}

/// 0.2.10 창 묶음의 전체 수와 '더 보기' 위치(서버 ProjectStateWindow). 위치는 받은 그대로 돌려줄 뿐 풀지 않는다.
struct ProjectStateWindow: Codable, Sendable, Equatable {
    var doneTodos: Int = 0
    var doneWork: Int = 0
    var olderFileVersions: Int = 0
    var todosCursor: String? = nil
    var workCursor: String? = nil
}

extension ProjectStateWindow {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        doneTodos = try c.decodeIfPresent(Int.self, forKey: ModelKey("doneTodos")) ?? 0
        doneWork = try c.decodeIfPresent(Int.self, forKey: ModelKey("doneWork")) ?? 0
        olderFileVersions = try c.decodeIfPresent(Int.self, forKey: ModelKey("olderFileVersions")) ?? 0
        todosCursor = try c.decodeIfPresent(String.self, forKey: ModelKey("todosCursor"))
        workCursor = try c.decodeIfPresent(String.self, forKey: ModelKey("workCursor"))
    }
}

/// 0.2.10: 끝난 할 일·업무를 최근 끝낸 순서로 이어 받는 쪽. 읽지 못한 항목만 버린다.
struct DonePage<Item: Codable & Sendable & Equatable>: Codable, Sendable, Equatable {
    var items: [Item] = []
    var nextCursor: String? = nil
    /// 끝난 할 일 쪽만: 실린 할 일마다 서버가 같은 행에서 함께 읽은 쓰기 판 번호(SyncRevisions.todos 와 같은 값). 업무 쪽은 없다.
    var revisions: [String: Int]? = nil
}
extension DonePage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        items = try c.requiredLossyArray(Item.self, forKey: ModelKey("items"))
        nextCursor = try c.decodeIfPresent(String.self, forKey: ModelKey("nextCursor"))
        revisions = c.lenient([String: Int].self, forKey: ModelKey("revisions"))
    }
}
extension ProjectState {
    init(from decoder: Decoder) throws { try self.init(from: decoder, kept: [], base: nil) }

    /// 0.3.5: `kept` 에 적힌 칸은 답에 없다. 앞서 받은 같은 칸(`base`)을 그대로 쓴다(SyncParts 가 지문을 확인한 뒤에만 부른다).
    /// 칸을 새로 더하면 여기서 `part` 로 읽고 `partNames` 에도 넣는다. 넣지 않은 칸은 서버가 늘 싣는다(지문을 보내지 않으니까).
    init(from decoder: Decoder, kept: Set<String>, base: ProjectState?) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        func part<Value>(_ name: String, _ path: KeyPath<ProjectState, Value>, _ read: (ModelKey) throws -> Value) throws -> Value {
            let key = ModelKey(name)
            guard kept.contains(name) else { return try read(key) }
            guard let base, !c.contains(key) else {
                throw DecodingError.dataCorruptedError(forKey: key, in: c, debugDescription: "Unusable kept part")
            }
            return base[keyPath: path]
        }
        project = try part("project", \.project) { try c.decode(Project.self, forKey: $0) }
        members = try part("members", \.members) { try c.lossyArray(Member.self, forKey: $0) ?? [] }
        decisions = try part("decisions", \.decisions) { try c.lossyArray(Decision.self, forKey: $0) ?? [] }
        doneDecisionCount = try part("doneDecisionCount", \.doneDecisionCount) { try c.decodeIfPresent(Int.self, forKey: $0) ?? 0 }
        todos = try part("todos", \.todos) { try c.lossyArray(Todo.self, forKey: $0) ?? [] }
        work = try part("work", \.work) { try c.lossyArray(WorkItem.self, forKey: $0) ?? [] }
        messages = try part("messages", \.messages) { try c.lossyArray(Message.self, forKey: $0) ?? [] }
        files = try part("files", \.files) { try c.lossyArray(FileDoc.self, forKey: $0) ?? [] }
        deliveryNotices = try part("deliveryNotices", \.deliveryNotices) { c.lenient(DeliveryNotices.self, forKey: $0) }
        window = try part("window", \.window) { c.lenient(ProjectStateWindow.self, forKey: $0) }
    }

    /// 앞서 받은 것을 그대로 쓸 수 있는 칸(위 `part`).
    static let partNames: Set<String> = ["project", "members", "decisions", "doneDecisionCount", "todos", "work", "messages", "files",
                                         "deliveryNotices", "window"]
}

struct CoreRuntime: Codable, Sendable, Equatable {
    var installed: Bool = false
    var available: Bool = false
    var version: String? = nil
    var detail: String? = nil
}
extension CoreRuntime {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        installed = try c.decodeIfPresent(Bool.self, forKey: ModelKey("installed")) ?? false
        available = try c.decodeIfPresent(Bool.self, forKey: ModelKey("available")) ?? false
        version = try c.decodeIfPresent(String.self, forKey: ModelKey("version"))
        detail = try c.decodeIfPresent(String.self, forKey: ModelKey("detail"))
    }
}

struct ProviderRuntime: Codable, Sendable, Equatable {
    var installed: Bool = false
    /// 0.4.0: 서버 Mac 에 이 CLI 의 로그인 기록이 있는가("yes"·"no"·"unknown"). 옛 서버는 보내지 않는다(nil). Gemini 는 기록으로 알 수 없어 늘 "unknown" 이다.
    var login: String? = nil
    /// 0.4.0: 계정을 실제로 읽어 본 마지막 답("ready"·"login_needed"·"not_installed"·"unknown"). 서버가 아직 읽지 않았거나 옛 서버면 nil.
    var ready: String? = nil
}
extension ProviderRuntime {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        installed = try c.decodeIfPresent(Bool.self, forKey: ModelKey("installed")) ?? false
        login = try? c.decodeIfPresent(String.self, forKey: ModelKey("login"))
        ready = try? c.decodeIfPresent(String.self, forKey: ModelKey("ready"))
    }
}

struct RuntimeDiagnostics: Codable, Sendable, Equatable {
    var backend: String = "core"
    var core: CoreRuntime = CoreRuntime()
    var providers: [String: ProviderRuntime] = [:]
    /// 0.5.0: AI 를 고르지 않으면 서버가 시작할 AI. 깔린 AI 가 하나도 없으면 nil(이때도 `picksLead` 는 참이다).
    var leadCli: String? = nil
    /// 0.5.0: AI 를 정하지 않고 프로젝트를 만들면 서버가 고르는가. 옛 서버는 늘 Claude 로 만든다.
    var picksLead = false
}
extension RuntimeDiagnostics {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        backend = try c.decodeIfPresent(String.self, forKey: ModelKey("backend")) ?? "core"
        core = try c.decodeIfPresent(CoreRuntime.self, forKey: ModelKey("core")) ?? CoreRuntime()
        providers = try c.decodeIfPresent([String: ProviderRuntime].self, forKey: ModelKey("providers")) ?? [:]
        leadCli = c.lenient(String.self, forKey: ModelKey("leadCli"))
        picksLead = c.contains(ModelKey("leadCli"))
    }
}

private struct ModelKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 읽지 못해 건너뛴 항목의 기록. 형과 위치만 남기고 값은 남기지 않는다.
enum ContractLog {
    private static let logger = Logger(subsystem: "com.iamceo.native", category: "Contract")
    static func skipped(_ type: Any.Type, _ error: any Error, fallback: [any CodingKey]) {
        let (reason, path) = describe(error, fallback: fallback)
        let name = String(describing: type)
        logger.error("skipped \(name, privacy: .public) \(reason, privacy: .public) at \(path, privacy: .public)")
    }
    /// 응답이나 실시간 프레임 전체를 읽지 못했을 때. 어디서(경로·종류) 무엇이(필드 위치) 어긋났는지만 남긴다.
    static func unreadable(_ source: String, _ error: any Error) {
        let (reason, path) = describe(error, fallback: [])
        logger.error("unreadable \(source, privacy: .public) \(reason, privacy: .public) at \(path, privacy: .public)")
    }
    static func describe(_ error: any Error, fallback: [any CodingKey]) -> (reason: String, path: String) {
        var reason = "other", keys = fallback
        if let decoding = error as? DecodingError {
            switch decoding {
            case .typeMismatch(_, let context): reason = "typeMismatch"; keys = context.codingPath
            case .valueNotFound(_, let context): reason = "valueNotFound"; keys = context.codingPath
            case .keyNotFound(let key, let context): reason = "keyNotFound"; keys = context.codingPath + [key]
            case .dataCorrupted(let context): reason = "dataCorrupted"; keys = context.codingPath
            @unknown default: break
            }
        }
        return (reason, keys.map { key in key.intValue.map { String($0) } ?? key.stringValue }.joined(separator: "."))
    }
}

/// 원소 하나가 어긋나도 배열 전체를 버리지 않게 원소 단위로 읽는다.
private struct LossyElement<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) {
        do { value = try T(from: decoder) }
        catch { ContractLog.skipped(T.self, error, fallback: decoder.codingPath); value = nil }
    }
}

extension KeyedDecodingContainer {
    /// 없어도 화면이 성립하는 부가 정보용. 형이 어긋나면 구형 서버처럼 '없음'으로 읽어 동기화 전체를 막지 않는다.
    func lenient<T: Decodable>(_ type: T.Type, forKey key: Key) -> T? {
        do { return try decodeIfPresent(type, forKey: key) }
        catch { ContractLog.skipped(type, error, fallback: codingPath + [key]); return nil }
    }
    /// 읽지 못한 원소만 버린다. 값이 배열이 아니면 그대로 실패한다.
    func lossyArray<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> [T]? {
        try decodeIfPresent([LossyElement<T>].self, forKey: key)?.compactMap(\.value)
    }
    func requiredLossyArray<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> [T] {
        guard let items = try lossyArray(type, forKey: key) else {
            throw DecodingError.keyNotFound(key, .init(codingPath: codingPath, debugDescription: "Missing required array"))
        }
        return items
    }
    /// 부가 정보 배열: 원소는 하나씩 버리고, 배열 자체가 어긋나면 '없음'.
    func lenientArray<T: Decodable>(_ type: T.Type, forKey key: Key) -> [T]? {
        do { return try lossyArray(type, forKey: key) }
        catch { ContractLog.skipped([T].self, error, fallback: codingPath + [key]); return nil }
    }
}

extension RankConfig {
    enum CodingKeys: String, CodingKey { case model, effort }
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        // A JSON null resets the daemon's override; an omitted key would preserve its old value.
        try container.encode(model, forKey: .model)
        try container.encode(effort, forKey: .effort)
    }
}

// New response enums fail closed on future string values. Invalid JSON types still fail decoding.
protocol SafeStringEnum: RawRepresentable, Codable, Sendable where RawValue == String {
    static var unknown: Self { get }
}
extension SafeStringEnum {
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? Self.unknown
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

enum MessageScope: Codable, Sendable, Equatable, Hashable {
    case project
    case member(memberId: String)
    /// 0.3.0 비서 모드: 대표 대화(channel 없는 글)와 팀 소식(channel 'team'). 서버가 Project.secretary 를 실을 때만 쓴다(옛 서버는 400).
    case owner
    case team
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case kind, memberId }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decodeIfPresent(String.self, forKey: .kind) {
        case "project": self = .project
        case "member": self = .member(memberId: try c.decode(String.self, forKey: .memberId))
        case "owner": self = .owner
        case "team": self = .team
        case let kind: self = .unknown(kind ?? "unknown")
        }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .project: try c.encode("project", forKey: .kind)
        case .member(let id):
            try c.encode("member", forKey: .kind)
            try c.encode(id, forKey: .memberId)
        case .owner: try c.encode("owner", forKey: .kind)
        case .team: try c.encode("team", forKey: .kind)
        case .unknown(let kind): try c.encode(kind, forKey: .kind)
        }
    }
}

struct MessagePage: Codable, Sendable {
    let projectId: String
    let scope: MessageScope
    let items: [Message]
    let nextCursor: String?
    // Required: a truncated/malformed page must never be interpreted as the end of history.
    let hasOlder: Bool
}

enum OperationStatus: String, SafeStringEnum {
    case pending, applied, refused, unknown
}
enum OperationKind: String, SafeStringEnum {
    case freshSession = "fresh_session", terminalControl = "terminal_control"
    case settings, memberConfig = "member_config", todoDone = "todo_done", unknown
}

struct OperationReceipt: Codable, Sendable {
    let operationId: String
    let kind: OperationKind
    var projectId: String? = nil
    var memberId: String? = nil
    var createdAt: String? = nil
    var updatedAt: String? = nil
    var status: OperationStatus = .unknown
    var code: String? = nil
    var error: String? = nil
    var result: OperationResult? = nil
    /// 넓은 code(TERMINAL_REFUSED 등) 아래의 좁은 사유 코드. 옛 서버의 영수증과 이 앱이 예전에 저장한 영수증에는 없다.
    var reason: String? = nil

    private enum CodingKeys: String, CodingKey {
        case operationId, kind, projectId, memberId, createdAt, updatedAt, status, code, error, result, reason
    }
}
extension OperationReceipt {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        operationId = try c.decode(String.self, forKey: .operationId)
        kind = try c.decodeIfPresent(OperationKind.self, forKey: .kind) ?? .unknown
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId)
        memberId = try c.decodeIfPresent(String.self, forKey: .memberId)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
        status = try c.decodeIfPresent(OperationStatus.self, forKey: .status) ?? .unknown
        code = try c.decodeIfPresent(String.self, forKey: .code)
        error = try c.decodeIfPresent(String.self, forKey: .error)
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        // Unrecognized operations cannot authorize success or replay.
        if kind == .unknown { status = .unknown }
        if status == .applied {
            let resultDecoder = try c.superDecoder(forKey: .result)
            switch kind {
            case .freshSession: result = .freshSession(try FreshSessionResult(from: resultDecoder))
            case .terminalControl: result = .terminalControl(try TerminalControlResultV2(from: resultDecoder))
            case .settings: result = .settings(try SettingsWriteResult(from: resultDecoder))
            case .memberConfig: result = .memberConfig(try MemberConfigWriteResult(from: resultDecoder))
            case .todoDone: result = .todoDone(try TodoWriteResult(from: resultDecoder))
            case .unknown: break
            }
        }
    }
}

enum OperationResult: Encodable, Sendable {
    case freshSession(FreshSessionResult)
    case terminalControl(TerminalControlResultV2)
    case settings(SettingsWriteResult)
    case memberConfig(MemberConfigWriteResult)
    case todoDone(TodoWriteResult)
    func encode(to encoder: Encoder) throws {
        switch self {
        case .freshSession(let value): try value.encode(to: encoder)
        case .terminalControl(let value): try value.encode(to: encoder)
        case .settings(let value): try value.encode(to: encoder)
        case .memberConfig(let value): try value.encode(to: encoder)
        case .todoDone(let value): try value.encode(to: encoder)
        }
    }
}
struct FreshSessionResult: Codable, Sendable { let member: Member; let sessionGeneration: Int }
struct SettingsWriteResult: Codable, Sendable { let settings: Settings; let revision: Int }
struct MemberConfigWriteResult: Codable, Sendable {
    let member: Member
    let configRevision: Int
    let sessionGeneration: Int
}
struct TodoWriteResult: Codable, Sendable { let todo: Todo; let revision: Int }
struct TerminalControlResultV2: Codable, Sendable {
    let memberId: String
    let action: String
    let claimId: String
    let sessionGeneration: Int
    var inputSequence: Int? = nil
    var leaseId: String? = nil
    /// Unix milliseconds, matching the existing TerminalLease wire contract.
    var expiresAt: Double? = nil
}

enum DeliveryRecoveryPhase: String, SafeStringEnum {
    case none, checking, waiting, retryWait = "retry_wait", needsOwner = "needs_owner"
    case resolved, stopped, unknown
}
enum DeliveryRecoveryAction: String, SafeStringEnum {
    case recheck, retryWithRisk = "retry_with_risk", stopRetry = "stop_retry", unknown
}
enum DeliveryRecoveryOutcome: String, SafeStringEnum {
    case checkScheduled = "check_scheduled", retryScheduled = "retry_scheduled", stopped, unknown
}
enum EvidenceVerdict: String, SafeStringEnum { case present, absent, unknown }

struct DeliveryEvidence: Codable, Sendable {
    let source: String
    let verdict: EvidenceVerdict
    let location: String
    let code: String
    let complete: Bool
    let checkedAt: String
}

struct DeliveryNotices: Codable, Sendable, Equatable {
    let version: Int
    let members: [MemberDeliverySummary]
    let unassigned: UnassignedDeliverySummary
    var reportNotices: [MissingReportNotice]? = nil
    var unassignedItems: [UnassignedDeliveryItem]? = nil
}
extension DeliveryNotices {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        version = try c.decode(Int.self, forKey: ModelKey("version"))
        // 한 줄이 어긋나도 나머지 직원의 전달 안내는 남긴다.
        members = try c.lossyArray(MemberDeliverySummary.self, forKey: ModelKey("members")) ?? []
        unassigned = try c.decode(UnassignedDeliverySummary.self, forKey: ModelKey("unassigned"))
        reportNotices = c.lenientArray(MissingReportNotice.self, forKey: ModelKey("reportNotices"))
        unassignedItems = c.lenientArray(UnassignedDeliveryItem.self, forKey: ModelKey("unassignedItems"))
    }
}
enum UnassignedRecoveryAction: String, SafeStringEnum {
    case sendToConductor = "send_to_conductor", dismiss, unknown
}
struct UnassignedDeliveryItem: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let messageId: String
    let projectId: String
    let memberId: String
    let version: Int
    let preview: String
    let createdAt: String
    let allowedActions: [UnassignedRecoveryAction]
}
struct UnassignedRecoveryRequest: Encodable, Sendable {
    let operationId: String
    let expectedVersion: Int
    let action: UnassignedRecoveryAction
}
struct UnassignedRecoveryResult: Codable, Sendable {
    let operationId: String
    let messageId: String
    let deliveryId: String?
    let outcome: String
    let committedVersion: Int
}
struct UnassignedDeliverySummary: Codable, Sendable, Equatable {
    let undeliveredCount: Int
    let unknownCount: Int
    let needsOwnerCount: Int
}
struct MemberDeliverySummary: Codable, Sendable, Equatable {
    let memberId: String
    let undeliveredCount: Int
    let unknownCount: Int
    let deliveringCount: Int
    let checkingCount: Int
    let needsOwnerCount: Int
    let waitingBehindCount: Int
    let oldestAt: String?
    let reasons: [DeliveryReasonCount]
    var waitReason: String? = nil
    var waitingSince: String? = nil
    var runLimit: DeliveryRunLimit? = nil
    var waitReasons: [DeliveryWaitReasonCount]? = nil
}
struct DeliveryReasonCount: Codable, Sendable, Equatable {
    let code: String
    let count: Int
    let note: String
}
extension DeliveryReasonCount {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        code = try c.decode(String.self, forKey: ModelKey("code"))
        count = try c.decode(Int.self, forKey: ModelKey("count"))
        note = try c.decodeIfPresent(String.self, forKey: ModelKey("note")) ?? ""
    }
}
struct DeliveryNoticePage: Codable, Sendable {
    let memberId: String
    let summary: MemberDeliverySummary
    let items: [DeliveryNoticeItem]
    let nextBefore: String?
}
struct DeliveryNoticeItem: Codable, Sendable, Identifiable {
    let id: String
    var deliveryId: String? = nil
    var messageId: String? = nil
    var memberId: String? = nil
    var projectId: String? = nil
    var kind: String? = nil
    var status: String? = nil
    var phase: DeliveryRecoveryPhase? = nil
    var holdReason: String? = nil
    var reason: String? = nil
    var note: String? = nil
    var version: Int? = nil
    var createdAt: String? = nil
    var lastCheckedAt: String? = nil
    var nextCheckAt: String? = nil
    var autoAttempts: Int? = nil
    var evidence: [DeliveryEvidence]? = nil
    var recommendation: DeliveryRecommendation? = nil
    var allowedActions: [DeliveryRecoveryAction]? = nil
    var ref: DeliveryReference? = nil
    var preview: String? = nil
    var waitReason: String? = nil
    var waitingSince: String? = nil
    var runLimit: DeliveryRunLimit? = nil

    /// Future reasons cannot authorize another physical input even if an action is advertised.
    var safeAllowedActions: [DeliveryRecoveryAction] {
        guard let reason, Self.knownReasons.contains(reason), let phase, phase != .unknown else {
            return (allowedActions ?? []).filter { $0 == .recheck || $0 == .stopRetry }
        }
        return (allowedActions ?? []).filter { $0 != .unknown }
    }
    var reasonDescription: String {
        // 모르는 사유여도 서버의 안내는 보인다. 사유로 줄이는 것은 누를 수 있는 일(safeAllowedActions)뿐이다.
        // 0.2.6 Y: 서버가 정한 안내 문장은 영어 화면에서 영어로(ServerErrorText.displayNote). 한국어 화면은 그대로.
        return (note ?? recommendation?.text).map { ServerErrorText.displayNote($0) } ?? String(localized: "상세 내용을 확인해 주세요")
    }
    private static let knownReasons: Set<String> = [
        "blocked", "input_busy", "asleep", "offline", "backend_down", "runner_disabled",
        "archived", "legacy_session", "send_error", "turn_error", "manual_control", "busy",
        "draft_pending", "duplicate_draft", "log_missing", "log_incomplete", "session_unbound",
        "session_lost", "inflight_unsettled", "unsupported_schema", "source_changed", "retry_exhausted",
        "identity_changed", "complete_range_without_marker", "not_received",
        // 서버가 실제로 내보내는 사유. 빠져 있으면 '다시 확인'과 '그만 보내기'만 나온다.
        "stalled", "stale_instruction", "legacy_unknown"
    ]
}
struct DeliveryRecommendation: Codable, Sendable { let code: String; let text: String }
struct DeliveryReference: Codable, Sendable { let type: String; let id: String }
struct DeliveryRecoveryRequest: Encodable, Sendable {
    let operationId: String
    let expectedVersion: Int
    let action: DeliveryRecoveryAction
    var acceptDuplicateRisk: Bool? = nil

    private enum CodingKeys: String, CodingKey { case operationId, expectedVersion, action, acceptDuplicateRisk }
    func encode(to encoder: Encoder) throws {
        guard expectedVersion > 0, action != .unknown,
              action == .retryWithRisk ? acceptDuplicateRisk == true : acceptDuplicateRisk == nil else {
            throw EncodingError.invalidValue(self, .init(codingPath: encoder.codingPath, debugDescription: "Invalid recovery action or precondition"))
        }
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(operationId, forKey: .operationId)
        try c.encode(expectedVersion, forKey: .expectedVersion)
        try c.encode(action, forKey: .action)
        try c.encodeIfPresent(acceptDuplicateRisk, forKey: .acceptDuplicateRisk)
    }
}
struct DeliveryRecoveryResult: Codable, Sendable {
    let operationId: String
    let deliveryId: String
    let outcome: DeliveryRecoveryOutcome
    let committedVersion: Int
}

struct CoreContextState: Codable, Sendable, Equatable {
    var measurement: ContextMeasurement? = nil
    var compaction: ContextCompaction? = nil
}
extension CoreContextState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        measurement = c.lenient(ContextMeasurement.self, forKey: ModelKey("measurement"))
        compaction = c.lenient(ContextCompaction.self, forKey: ModelKey("compaction"))
    }
}
struct ContextMeasurement: Codable, Sendable, Equatable {
    var sessionId: String? = nil
    var sessionGeneration: Int? = nil
    var turn: Int? = nil
    var model: String? = nil
    var tokens: Int? = nil
    var window: Int? = nil
    var source: String? = nil
    var quality: String? = nil
    var measuredAt: String? = nil
    var fresh: Bool? = nil
}
enum ContextCompactionPhase: String, SafeStringEnum {
    case queued, sending, running, succeeded, failed, uncertain, unknown
}
struct ContextCompaction: Codable, Sendable, Equatable {
    let id: String
    var trigger: String? = nil
    var phase: ContextCompactionPhase? = nil
    var reason: String? = nil
    var requestedAt: String? = nil
    var startedAt: String? = nil
    var finishedAt: String? = nil
}

struct StatusObservation: Codable, Sendable, Equatable {
    var source: String? = nil
    var observedAt: String? = nil
    var freshness: String? = nil
    var ownership: String? = nil
    var consecutiveFailures: Int? = nil
    var error: ObservationError? = nil
}
struct ObservationError: Codable, Sendable, Equatable { let code: String; let note: String }
extension ObservationError {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        code = try c.decode(String.self, forKey: ModelKey("code"))
        // 0.2.6 Y: 서버가 정한 메모는 영어 화면에서 영어로(ServerErrorText.displayObservation). 한국어 화면은 받은 그대로.
        note = ServerErrorText.displayObservation(try c.decodeIfPresent(String.self, forKey: ModelKey("note")) ?? "", code: code)
    }
}
struct SubagentState: Codable, Sendable, Equatable {
    var quality: String? = nil
    var count: Int? = nil
    var observedAt: String? = nil
    var sessionGeneration: Int? = nil
}
struct MemberExecutionState: Codable, Sendable, Equatable {
    let runId: String
    var sessionGeneration: Int? = nil
    var turn: Int? = nil
    var deliveryIds: [String]? = nil
    var phase: String? = nil
    var inputReceivedAt: String? = nil
    var startedAt: String? = nil
    var lastProgressAt: String? = nil
    var endedAt: String? = nil
    var result: String? = nil
    var reason: String? = nil
    var exitCode: Int? = nil
}
struct MemberLifecycleState: Codable, Sendable, Equatable {
    let operationId: String
    var sessionGeneration: Int? = nil
    var phase: String? = nil
    var reason: String? = nil
    var updatedAt: String? = nil
}

struct DeliveryRunLimit: Codable, Sendable, Equatable {
    let used: Int
    let limit: Int
    /// 0.3.0: "worktree" 면 프로젝트의 작업본 팀장 동시 상한이다. 옛 서버·작업본이 아닌 세션은 nil(지금의 '동시에 일하는 팀원' 글).
    var scope: String? = nil
}
extension DeliveryRunLimit {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ModelKey.self)
        used = try c.decode(Int.self, forKey: ModelKey("used"))
        limit = try c.decode(Int.self, forKey: ModelKey("limit"))
        // 모양이 어긋난 scope 는 없는 것으로 읽는다(대기 글은 지금 것으로 보인다).
        scope = c.lenient(String.self, forKey: ModelKey("scope"))
    }
}
struct MessageDeliveryInfo: Codable, Sendable, Equatable {
    let deliveryId: String
    let memberId: String
    var waitReason: String? = nil
    var waitingSince: String? = nil
    var runLimit: DeliveryRunLimit? = nil
    /// 0.4.0: 하던 턴이 끝나기를 기다리지 않고, 지금 하는 작업 하나가 끝나면 읽는다. 그런 전달에만 있다.
    var interject: Bool? = nil
    /// 0.5.0: 넓은 까닭 안의 진짜 까닭("login"·"provider"·"model"). 모르면 waitReason 만 본다.
    var stopCause: String? = nil
}
struct DeliveryWaitReasonCount: Codable, Sendable, Equatable {
    let waitReason: String
    let waitingSince: String
    var runLimit: DeliveryRunLimit? = nil
    let count: Int
}
struct MissingReportNotice: Codable, Sendable, Identifiable, Equatable {
    var id: String { runId }
    let kind: String
    let runId: String
    let memberId: String
    let messageId: String
    let createdAt: String
    let title: String
}
struct TodoCompletionRequest: Encodable, Sendable {
    let done: Bool
    var note: String? = nil
    var fileIds: [String]? = nil
    /// 0.2.7: 닫는 결과(done 했음 · dropped 필요 없음 · delegated 팀장에게 맡김). 했음이면 싣지 않는다(옛 서버도 그대로 받는다).
    var outcome: String? = nil
}

struct TodoDropRequest: Encodable, Sendable { let reason: String? }
