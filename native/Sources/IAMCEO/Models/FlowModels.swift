import Foundation

// 0.4.0 일 흐름의 모델: 프로젝트마다 고르는 기능, 추천안으로 먼저 진행, 빌드 줄. 서버 shared/v040.ts 와 같은 모양이다.
// 모르는 값은 .unknown 으로 읽고 화면은 그 줄을 그리지 않는다. 옛 서버는 이 칸들이 없다.

private struct FlowKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

// MARK: - 프로젝트마다 고르는 기능

struct ProjectFlow: Codable, Sendable, Equatable {
    /// 일하는 팀장에게 바로 말 전하기.
    var interject = false
    /// 답을 기다리는 동안 추천안으로 먼저 진행.
    var provisional = false
    /// 추천안으로 시작하기 전에 기다리는 시간(10~240분).
    var provisionalWaitMinutes = 30
    /// 턴마다 되돌릴 자리 남기기.
    var checkpoints = false
    var github = false
    /// 켤 때 서버가 적는 저장소(owner/name). 읽기만 한다.
    var githubRepo: String? = nil
    /// 팀장이 프로그램을 켜 두기.
    var programs = false
    /// 비서가 먼저 말 걸기: 아침 브리핑과 시각("HH:MM"), 대화 중 제안. 비서 모드가 꺼진 프로젝트에서는 늘 false 다.
    var briefing = false
    var briefingTime = ProjectFlow.firstBriefingTime
    var suggestions = false
    /// 팀장이 맡은 일 안에서 묻지 않고 커밋하기. 칸이 없으면 참이다(서버와 같다). 비서로 옮겨 온 프로젝트에는 거짓이 적혀 온다.
    var commitWithoutAsking = true

    static let firstBriefingTime = "10:00"
}
extension ProjectFlow {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: FlowKey.self)
        interject = c.lenient(Bool.self, forKey: FlowKey("interject")) ?? false
        provisional = c.lenient(Bool.self, forKey: FlowKey("provisional")) ?? false
        provisionalWaitMinutes = c.lenient(Int.self, forKey: FlowKey("provisionalWaitMinutes")) ?? 30
        checkpoints = c.lenient(Bool.self, forKey: FlowKey("checkpoints")) ?? false
        github = c.lenient(Bool.self, forKey: FlowKey("github")) ?? false
        githubRepo = c.lenient(String.self, forKey: FlowKey("githubRepo"))
        programs = c.lenient(Bool.self, forKey: FlowKey("programs")) ?? false
        briefing = c.lenient(Bool.self, forKey: FlowKey("briefing")) ?? false
        briefingTime = c.lenient(String.self, forKey: FlowKey("briefingTime")).flatMap { FirstTalkTime.date($0) == nil ? nil : $0 } ?? Self.firstBriefingTime
        suggestions = c.lenient(Bool.self, forKey: FlowKey("suggestions")) ?? false
        commitWithoutAsking = c.lenient(Bool.self, forKey: FlowKey("commitWithoutAsking")) ?? true
    }
}
/// PUT /api/projects/:id/flow 몸. 보낸 칸만 바뀐다.
struct ProjectFlowPatch: Encodable, Sendable, Equatable {
    var interject: Bool? = nil
    var provisional: Bool? = nil
    var provisionalWaitMinutes: Int? = nil
    var checkpoints: Bool? = nil
    var github: Bool? = nil
    var programs: Bool? = nil
    var briefing: Bool? = nil
    var briefingTime: String? = nil
    var suggestions: Bool? = nil
    var commitWithoutAsking: Bool? = nil

    init(interject: Bool? = nil, provisional: Bool? = nil, provisionalWaitMinutes: Int? = nil, checkpoints: Bool? = nil, github: Bool? = nil, programs: Bool? = nil,
         briefing: Bool? = nil, briefingTime: String? = nil, suggestions: Bool? = nil, commitWithoutAsking: Bool? = nil) {
        self.interject = interject; self.provisional = provisional; self.provisionalWaitMinutes = provisionalWaitMinutes
        self.checkpoints = checkpoints; self.github = github; self.programs = programs
        self.briefing = briefing; self.briefingTime = briefingTime; self.suggestions = suggestions; self.commitWithoutAsking = commitWithoutAsking
    }
    /// 달라진 칸만.
    init(from base: ProjectFlow, to edited: ProjectFlow) {
        if base.interject != edited.interject { interject = edited.interject }
        if base.provisional != edited.provisional { provisional = edited.provisional }
        if base.provisionalWaitMinutes != edited.provisionalWaitMinutes { provisionalWaitMinutes = edited.provisionalWaitMinutes }
        if base.checkpoints != edited.checkpoints { checkpoints = edited.checkpoints }
        if base.github != edited.github { github = edited.github }
        if base.programs != edited.programs { programs = edited.programs }
        if base.briefing != edited.briefing { briefing = edited.briefing }
        if base.briefingTime != edited.briefingTime { briefingTime = edited.briefingTime }
        if base.suggestions != edited.suggestions { suggestions = edited.suggestions }
        if base.commitWithoutAsking != edited.commitWithoutAsking { commitWithoutAsking = edited.commitWithoutAsking }
    }
}
/// GET·PUT /api/projects/:id/flow. flow 는 저장된 설정이고, 지금 듣는 것은 project.flow 다.
struct ProjectFlowResult: Decodable, Sendable, Equatable {
    var flow: ProjectFlow
    var project: Project
}

// MARK: - 추천안으로 먼저 진행

enum ProvisionalState: String, SafeStringEnum {
    case waiting, running, done, held, confirmed, changed, ended, unknown
}
/// Decision.provisional: 기능을 켠 프로젝트의 카드에만 있다.
struct DecisionProvisional: Codable, Sendable, Equatable {
    var state = ProvisionalState.unknown
    /// 먼저 하는 답의 열쇠(추천안).
    var choice = ""
    /// 목록 결재에서 먼저 하는 항목. 보통 결재는 nil.
    var itemIds: [String]? = nil
    /// 되돌리는 방법(팀장이 적은 한 줄).
    var undo = ""
    var startsAt = ""
    var startedAt: String? = nil
}
extension DecisionProvisional {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: FlowKey.self)
        state = c.lenient(ProvisionalState.self, forKey: FlowKey("state")) ?? .unknown
        choice = c.lenient(String.self, forKey: FlowKey("choice")) ?? ""
        itemIds = c.lenient([String].self, forKey: FlowKey("itemIds"))
        undo = c.lenient(String.self, forKey: FlowKey("undo")) ?? ""
        startsAt = c.lenient(String.self, forKey: FlowKey("startsAt")) ?? ""
        startedAt = c.lenient(String.self, forKey: FlowKey("startedAt"))
    }
}
/// POST /api/decisions/:id/provisional
enum ProvisionalAction: String, Encodable, Sendable {
    case hold, resume
    case startNow = "start_now"
}

// MARK: - 빌드 줄

/// 0.5.0: 앞의 일 말고 다른 까닭으로 기다릴 때만 온다. 모르는 값이면 까닭 없이 보인다.
enum BuildWaitReason: String, Codable, Sendable { case alone, memory, disk, busy }
/// Member.buildWait: 빌드 차례를 기다리는 동안에만 있다. ahead 는 앞에 선 빌드 수.
struct MemberBuildWait: Codable, Sendable, Equatable {
    var since = ""
    var ahead = 0
    var label = ""
    var reason: BuildWaitReason? = nil
}
extension MemberBuildWait {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: FlowKey.self)
        since = c.lenient(String.self, forKey: FlowKey("since")) ?? ""
        ahead = c.lenient(Int.self, forKey: FlowKey("ahead")) ?? 0
        label = c.lenient(String.self, forKey: FlowKey("label")) ?? ""
        reason = c.lenient(BuildWaitReason.self, forKey: FlowKey("reason"))
    }
}
struct BuildQueueEntry: Decodable, Sendable, Equatable, Identifiable {
    var ticket = ""
    var memberId = ""
    var label = ""
    var since = ""
    /// 기다리는 줄에만 있다.
    var ahead: Int? = nil
    var id: String { ticket }
}
extension BuildQueueEntry {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: FlowKey.self)
        ticket = try c.decode(String.self, forKey: FlowKey("ticket"))
        memberId = c.lenient(String.self, forKey: FlowKey("memberId")) ?? ""
        label = c.lenient(String.self, forKey: FlowKey("label")) ?? ""
        since = c.lenient(String.self, forKey: FlowKey("since")) ?? ""
        ahead = c.lenient(Int.self, forKey: FlowKey("ahead"))
    }
}
/// GET·PUT /api/build-queue 와 POST /api/build-queue/:ticket/skip 의 답.
struct BuildQueueState: Decodable, Sendable, Equatable {
    var enabled: Bool
    var slots = 1
    /// 0.5.0: 한꺼번에 돌릴 수를 Mac 이 정한다. 옛 서버면 nil 이고 '자동'을 고를 수 없다.
    var auto: Bool? = nil
    var running: [BuildQueueEntry] = []
    var waiting: [BuildQueueEntry] = []
}
extension BuildQueueState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: FlowKey.self)
        enabled = try c.decode(Bool.self, forKey: FlowKey("enabled"))
        slots = c.lenient(Int.self, forKey: FlowKey("slots")) ?? 1
        auto = c.lenient(Bool.self, forKey: FlowKey("auto"))
        running = c.lenientArray(BuildQueueEntry.self, forKey: FlowKey("running")) ?? []
        waiting = c.lenientArray(BuildQueueEntry.self, forKey: FlowKey("waiting")) ?? []
    }
}
/// PUT /api/build-queue 몸. slots 는 1·2·3. auto 는 그 칸을 아는 서버에만 보낸다.
struct BuildQueuePatch: Encodable, Sendable, Equatable {
    var enabled: Bool? = nil
    var slots: Int? = nil
    var auto: Bool? = nil
}

// MARK: - 자동 검사

/// 모르는 값이면 Settings.checks 전체가 nil 이 되어 그 줄을 그리지 않는다(모르는 값을 되돌려 보내지 않는다).
enum CheckMode: String, Codable, Sendable, CaseIterable { case off, watch, on }
struct CheckSettings: Codable, Sendable, Equatable {
    /// 시킨 일 빠짐 확인.
    var items: CheckMode
    /// 보낸 글 그대로 확인. items 가 off 면 이것도 돌지 않는다.
    var text: CheckMode
}
struct CheckSettingsPatch: Encodable, Sendable, Equatable {
    var items: CheckMode? = nil
    var text: CheckMode? = nil
}
