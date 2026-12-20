import Foundation

// 0.3.0 팀장별 작업본(앱 최소 A1~A5). 명세: .pumasi/secretary/SPEC-worktree-0.3.0.md §6, §12-2(쓰기 꺼진 서버는 스위치 회색), §12-4(남은 산출물 수).
// 프로젝트 설정 창의 줄은 서버가 capabilities.worktrees 를 알릴 때만 생긴다. Project.worktrees 는 쓰는 중인 프로젝트(켜짐, 또는 끈 뒤 남은
// 작업본이 있음)에만, Member.worktree 는 작업본 기록이 있는 팀장에게만 온다. 없으면(옛 서버·켠 적 없는 프로젝트) 모든 화면이 지금 그대로다.
// 서버는 상태 이름·숫자만 주고 사람이 읽는 글은 앱이 만든다(WorktreeText). 켜기 경고만 서버가 보고 언어로 그린 글을 그대로 보인다.

private struct WorktreeKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// Project.worktrees(서버 shared/types.ts ProjectWorktrees). 끈 뒤 남은 작업본이 있으면 enabled false 로 온다.
struct ProjectWorktrees: Codable, Sendable, Equatable {
    var enabled = false
    /// 기준 브랜치(본판). 켤 때 프로젝트 폴더가 쓰던 로컬 브랜치다.
    var base = ""
    /// 'PM(총괄)이 알아서 반영': 켜져 있으면 충돌 없고 크지 않은 반영은 대표 원문 없이 된다.
    var pmMayMerge = false
    /// 동시에 일하는 작업본 팀장 수 상한(1~4). 0.3.0 은 API 로만 바꾼다.
    var maxActive = 2
    var maxWorktrees = 4
    /// 이 서버가 저장소에 쓸 수 있는가(라이브 홈의 서버만). false 면 스위치가 회색이고 서버도 PUT 을 거절한다.
    var writable = false
}
extension ProjectWorktrees {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        enabled = c.lenient(Bool.self, forKey: WorktreeKey("enabled")) ?? false
        base = c.lenient(String.self, forKey: WorktreeKey("base")) ?? ""
        pmMayMerge = c.lenient(Bool.self, forKey: WorktreeKey("pmMayMerge")) ?? false
        maxActive = c.lenient(Int.self, forKey: WorktreeKey("maxActive")) ?? 2
        maxWorktrees = c.lenient(Int.self, forKey: WorktreeKey("maxWorktrees")) ?? 4
        writable = c.lenient(Bool.self, forKey: WorktreeKey("writable")) ?? false
    }
}

/// Member.worktree(서버 MemberWorktree). state 는 글자 그대로 둔다(새 상태 이름이 와도 잃지 않는다).
struct MemberWorktree: Codable, Sendable, Equatable {
    var id = ""
    var branch = ""
    var base = ""
    /// active · removing · removed(폴더·브랜치만 치움, 깨우면 다시 만든다) · closing · kept · archived · gone.
    var state = ""
    /// 마지막으로 잰 값. 모르면 nil.
    var ahead: Int? = nil
    var dirty: Int? = nil
    /// 산출물 자리(<프로젝트>/.worktrees/.out/<dir>).
    var outDir = ""
}
extension MemberWorktree {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        id = c.lenient(String.self, forKey: WorktreeKey("id")) ?? ""
        branch = c.lenient(String.self, forKey: WorktreeKey("branch")) ?? ""
        base = c.lenient(String.self, forKey: WorktreeKey("base")) ?? ""
        state = c.lenient(String.self, forKey: WorktreeKey("state")) ?? ""
        ahead = c.lenient(Int.self, forKey: WorktreeKey("ahead"))
        dirty = c.lenient(Int.self, forKey: WorktreeKey("dirty"))
        outDir = c.lenient(String.self, forKey: WorktreeKey("outDir")) ?? ""
    }
    /// 폴더·브랜치만 치워 둔 작업본(잠든 지 오래된 팀장). 깨우면 서버가 같은 자리에 다시 만든다.
    var isRemoved: Bool { state == "removed" }
}

/// 저장된 작업본 설정(서버 WorktreeModeSetting). PUT 응답의 mode.
struct WorktreeModeSetting: Codable, Sendable, Equatable {
    var enabled = false
    var base = ""
    var pmMayMerge = false
    var maxActive = 2
    var maxWorktrees = 4
}
extension WorktreeModeSetting {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        enabled = c.lenient(Bool.self, forKey: WorktreeKey("enabled")) ?? false
        base = c.lenient(String.self, forKey: WorktreeKey("base")) ?? ""
        pmMayMerge = c.lenient(Bool.self, forKey: WorktreeKey("pmMayMerge")) ?? false
        maxActive = c.lenient(Int.self, forKey: WorktreeKey("maxActive")) ?? 2
        maxWorktrees = c.lenient(Int.self, forKey: WorktreeKey("maxWorktrees")) ?? 4
    }
}

/// 켤 때 서버가 싣는 경고 한 줄(막지 않는다). text 는 서버가 보고 언어로 그린 글이다.
struct WorktreeWarning: Codable, Sendable, Equatable {
    var code = ""
    var text = ""
}

/// PUT /api/projects/:id/worktrees 의 응답.
struct WorktreeModeResult: Decodable, Sendable {
    var mode: WorktreeModeSetting
    var project: Project
    var warnings: [WorktreeWarning]
}
extension WorktreeModeResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        mode = try c.decode(WorktreeModeSetting.self, forKey: WorktreeKey("mode"))
        project = try c.decode(Project.self, forKey: WorktreeKey("project"))
        warnings = c.lenientArray(WorktreeWarning.self, forKey: WorktreeKey("warnings")) ?? []
    }
}

/// PUT 몸. 서버는 모르는 칸·null 을 거절한다(z.strictObject): 바꾸지 않은 칸은 싣지 않는다.
struct WorktreeModeRequest: Encodable, Sendable, Equatable {
    var enabled: Bool
    var pmMayMerge: Bool? = nil
    private enum CodingKeys: String, CodingKey { case enabled, pmMayMerge }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encodeIfPresent(pmMayMerge, forKey: .pmMayMerge)
    }
}

/// 설정 창의 스위치 두 개(고친 값과 불러온 값을 견준다).
struct WorktreeChoice: Sendable, Equatable {
    var enabled = false
    var pmMayMerge = false
    init(enabled: Bool = false, pmMayMerge: Bool = false) { self.enabled = enabled; self.pmMayMerge = pmMayMerge }
    /// 서버가 칸을 싣지 않은 프로젝트(켠 적 없음)는 꺼짐이다.
    init(_ info: ProjectWorktrees?) { enabled = info?.enabled ?? false; pmMayMerge = info?.pmMayMerge ?? false }
    init(_ mode: WorktreeModeSetting) { enabled = mode.enabled; pmMayMerge = mode.pmMayMerge }
    /// 불러온 값(`base`)에서 바뀐 것만 담은 PUT 몸.
    func request(from base: WorktreeChoice) -> WorktreeModeRequest {
        WorktreeModeRequest(enabled: enabled, pmMayMerge: pmMayMerge == base.pmMayMerge ? nil : pmMayMerge)
    }
}

/// GET /api/projects/:id/worktrees 의 기록 한 줄. git 을 부르는 칸은 서버가 5초 안에 못 읽으면 null 이다.
struct WorktreeListItem: Decodable, Sendable, Equatable, Identifiable {
    var id = ""
    var memberId: String? = nil
    var memberName = ""
    var handle = ""
    var path = ""
    var branch = ""
    var base = ""
    var state = ""
    var ahead: Int? = nil
    var dirty: Int? = nil
    var buildKb: Int? = nil
    var lastActiveAt: String? = nil
    /// 정리 뒤에도 남은 산출물 파일 수(산출물 폴더는 비었을 때만 지운다, §12-4).
    var outFiles = 0
}
extension WorktreeListItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        id = try c.decode(String.self, forKey: WorktreeKey("id"))
        memberId = c.lenient(String.self, forKey: WorktreeKey("memberId"))
        memberName = c.lenient(String.self, forKey: WorktreeKey("memberName")) ?? ""
        handle = c.lenient(String.self, forKey: WorktreeKey("handle")) ?? ""
        path = c.lenient(String.self, forKey: WorktreeKey("path")) ?? ""
        branch = c.lenient(String.self, forKey: WorktreeKey("branch")) ?? ""
        base = c.lenient(String.self, forKey: WorktreeKey("base")) ?? ""
        state = c.lenient(String.self, forKey: WorktreeKey("state")) ?? ""
        ahead = c.lenient(Int.self, forKey: WorktreeKey("ahead"))
        dirty = c.lenient(Int.self, forKey: WorktreeKey("dirty"))
        buildKb = c.lenient(Int.self, forKey: WorktreeKey("buildKb"))
        lastActiveAt = c.lenient(String.self, forKey: WorktreeKey("lastActiveAt"))
        outFiles = c.lenient(Int.self, forKey: WorktreeKey("outFiles")) ?? 0
    }
}

/// IAMCEO 가 만들지 않은 git 작업본(읽기만, 서버는 건드리지 않는다).
struct WorktreeForeign: Decodable, Sendable, Equatable {
    var path = ""
    var branch: String? = nil
    var prunable = false
    var lockReason: String? = nil
}
extension WorktreeForeign {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        path = c.lenient(String.self, forKey: WorktreeKey("path")) ?? ""
        branch = c.lenient(String.self, forKey: WorktreeKey("branch"))
        prunable = c.lenient(Bool.self, forKey: WorktreeKey("prunable")) ?? false
        lockReason = c.lenient(String.self, forKey: WorktreeKey("lockReason"))
    }
}

/// GET /api/projects/:id/worktrees 응답. 원소 하나가 어긋나도 목록 전체를 버리지 않는다.
struct WorktreeListResult: Decodable, Sendable, Equatable {
    var worktrees: [WorktreeListItem] = []
    var others: [WorktreeForeign] = []
    var eligible = false
    var reason: String? = nil
    var isEmpty: Bool { worktrees.isEmpty && others.isEmpty }
}
extension WorktreeListResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        worktrees = c.lenientArray(WorktreeListItem.self, forKey: WorktreeKey("worktrees")) ?? []
        others = c.lenientArray(WorktreeForeign.self, forKey: WorktreeKey("others")) ?? []
        eligible = c.lenient(Bool.self, forKey: WorktreeKey("eligible")) ?? false
        reason = c.lenient(String.self, forKey: WorktreeKey("reason"))
    }
}

/// 보관하고 치우기의 409 worktree_ignored_changes 몸에 함께 오는 칸: 보관되지 않고 지워질 파일들.
struct WorktreeArchiveRefusal: Decodable, Sendable, Equatable {
    var ignored: [String] = []
    var largeFiles: [String] = []
    var outFiles = 0
}
extension WorktreeArchiveRefusal {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        ignored = c.lenient([String].self, forKey: WorktreeKey("ignored")) ?? []
        largeFiles = c.lenient([String].self, forKey: WorktreeKey("largeFiles")) ?? []
        outFiles = c.lenient(Int.self, forKey: WorktreeKey("outFiles")) ?? 0
    }
}

/// 보관하고 치우기의 답. archiveRef 는 보관 ref(이미 본판에 들어간 커밋이면 그 sha).
struct WorktreeArchiveResult: Decodable, Sendable, Equatable {
    var id = ""
    var state = ""
    var archiveRef: String? = nil
    var outFiles = 0
}
extension WorktreeArchiveResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        id = c.lenient(String.self, forKey: WorktreeKey("id")) ?? ""
        state = c.lenient(String.self, forKey: WorktreeKey("state")) ?? ""
        archiveRef = c.lenient(String.self, forKey: WorktreeKey("archiveRef"))
        outFiles = c.lenient(Int.self, forKey: WorktreeKey("outFiles")) ?? 0
    }
}

/// POST …/worktrees/:wid/archive 몸. 처음에는 빈 몸, 지워질 파일을 본 뒤 한 번 더 누르면 confirm true.
struct WorktreeArchiveRequest: Encodable, Sendable {
    var confirm: Bool? = nil
    private enum CodingKeys: String, CodingKey { case confirm }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(confirm, forKey: .confirm)
    }
}

/// 보관하고 치우기의 결과: 치웠거나, 지워질 파일이 있어 한 번 더 확인해야 한다.
enum WorktreeArchiveOutcome: Sendable, Equatable {
    case archived(WorktreeArchiveResult)
    case needsConfirm(WorktreeArchiveRefusal)
}

extension APIClient {
    /// 작업본 기록과 IAMCEO 가 만들지 않은 작업본(others). 서버가 git 을 불러 몇 초 걸릴 수 있다.
    func worktreeList(projectID: String) async throws -> WorktreeListResult {
        try await request("/api/projects/\(Self.segment(projectID))/worktrees", timeout: 60)
    }
    /// 켜기·끄기·'PM 이 알아서 반영'. 켤 때 서버가 저장소를 검사하고 경고를 싣는다(잠금 대기·du 로 몇십 초 걸릴 수 있다).
    /// 쓰기 서버(라이브 홈)가 아니면 worktree_writes_disabled 로 거절한다.
    func setWorktreeMode(projectID: String, mode: WorktreeModeRequest) async throws -> WorktreeModeResult {
        try await send("/api/projects/\(Self.segment(projectID))/worktrees", method: "PUT", body: mode, timeout: 90)
    }
    /// 남은 작업본(kept) 보관하고 치우기. 지워질 무시 파일·큰 파일이 있으면 그 목록을 돌려준다(confirm 으로 다시 부른다).
    func archiveWorktree(projectID: String, worktreeID: String, confirm: Bool) async throws -> WorktreeArchiveOutcome {
        let path = "/api/projects/\(Self.segment(projectID))/worktrees/\(Self.segment(worktreeID))/archive"
        do {
            let result: WorktreeArchiveResult = try await send(path, method: "POST", body: WorktreeArchiveRequest(confirm: confirm ? true : nil), timeout: 150)
            return .archived(result)
        } catch let failure as APIError where failure.status == 409 && failure.code == "worktree_ignored_changes" && !confirm {
            guard let body = failure.body, let refusal = try? JSONDecoder().decode(WorktreeArchiveRefusal.self, from: body) else { throw failure }
            return .needsConfirm(refusal)
        }
    }
}

/// 작업본 화면 글 한곳(설정 창·작업본 목록·팀장 상세·대기 글).
enum WorktreeText {
    /// 서버가 이 연결에서 작업본 설정을 바꿀 수 있는가. 칸이 있으면 그 writable, 없으면(켠 적 없는 프로젝트) 이 연결에서 거절당한 적이 없을 때.
    static func writable(_ info: ProjectWorktrees?, refused: Bool) -> Bool { info?.writable ?? !refused }

    /// 스위치 아래 설명(A2). 동시 상한은 서버 값(없으면 기본 2).
    static func explanation(maxActive: Int) -> String {
        String(localized: "새로 띄우는 팀장부터 프로젝트 안 .worktrees/ 의 자기 작업본에서 일합니다. 본판 반영은 대표님 말이 있을 때 서버가 합니다. 동시에 일하는 작업본 팀장은 최대 \(maxActive)명입니다.")
    }

    /// 스위치 옆 작은 글: 기준 브랜치(켠 적 없으면 켤 때 정해짐을 알린다).
    static func baseLine(_ base: String) -> String {
        base.isEmpty ? String(localized: "켜면 지금 프로젝트 폴더의 브랜치가 본판이 됩니다")
            : String(localized: "본판 브랜치 \(base)")
    }

    /// 하위 스위치 이름. 비서 모드면 총괄을 PM 이라 부른다.
    static func mergeTitle(pm: Bool) -> String {
        pm ? String(localized: "PM이 알아서 반영(충돌 없을 때)") : String(localized: "총괄이 알아서 반영(충돌 없을 때)")
    }

    /// 쓰기 꺼진 서버(라이브 홈이 아닌 시험 서버)의 한 줄(§12-2).
    static var readOnly: String { String(localized: "이 서버는 작업본을 다루는 서버가 아니라 읽기만 합니다") }

    /// 켜 둔 것을 끄려 할 때의 안내(D5: 끄기는 새 작업본을 만들지 않는 것뿐이다).
    static var turningOff: String {
        String(localized: "끄면 새로 띄우는 팀장만 프로젝트 폴더를 같이 씁니다. 이미 작업본에서 일하는 팀장과 남은 작업본은 그대로입니다.")
    }

    /// 끈 뒤 남은 작업본이 있는 프로젝트(Project.worktrees 는 있고 enabled 는 false).
    static var offWithLeftovers: String {
        String(localized: "꺼져 있지만 남은 작업본이 있어 반영과 정리는 그대로 됩니다.")
    }

    /// 기록 상태 이름(A3). 쓰는 중이면 팀장의 지금 상태(일하는 중·쉬는 중·잠듦…)를 그대로 쓴다.
    static func stateLabel(_ state: String, member: Member?) -> String {
        switch state {
        case "active": member.map { MemberStatusInfo($0.presentedStatus).label } ?? String(localized: "쓰는 중")
        case "removing": String(localized: "치우는 중")
        case "removed": String(localized: "치움")
        case "closing": String(localized: "닫는 중")
        case "kept": String(localized: "남음")
        case "archived": String(localized: "보관하고 치움")
        case "gone": String(localized: "정리됨")
        default: state
        }
    }

    /// 목록 한 줄의 둘째 줄: 브랜치 · 앞섬 · 미커밋 · 빌드 · 남은 산출물. 모르는 칸(null)은 뺀다.
    static func detail(_ item: WorktreeListItem) -> String {
        var parts = [item.branch]
        if let ahead = item.ahead { parts.append(String(localized: "앞섬 \(ahead)")) }
        if let dirty = item.dirty { parts.append(String(localized: "미커밋 \(dirty)")) }
        if let kb = item.buildKb, kb > 0 { parts.append(String(localized: "빌드 \(buildSize(kb: kb))")) }
        if item.outFiles > 0 { parts.append(String(localized: "남은 산출물 \(item.outFiles)개")) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// du -sk(KiB)로 잰 빌드 폴더 크기. 저장 공간이라 Finder 처럼 1000 단위로 적는다.
    static func buildSize(kb: Int) -> String { HostStatusText.bytes(Double(kb) * 1024) }

    /// 팀장 상세의 폴더 줄 밑(A4): '자기 작업본 · iamceo/payment'(앞섬·미커밋이 있으면 덧붙인다).
    static func memberLine(_ worktree: MemberWorktree) -> String {
        var parts = [String(localized: "자기 작업본"), worktree.branch]
        if let ahead = worktree.ahead, ahead > 0 { parts.append(String(localized: "앞섬 \(ahead)")) }
        if let dirty = worktree.dirty, dirty > 0 { parts.append(String(localized: "미커밋 \(dirty)")) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 치워 둔 작업본(removed): 터미널 이어 열기 명령을 끄는 까닭.
    static var removedNote: String { String(localized: "작업본을 치워 두었습니다. 앱에서 깨우면 같은 자리에 다시 만들어집니다") }

    /// '보관하고 치우기' 확인 창의 글(산출물 수 포함, §12-4).
    static func archiveMessage(outFiles: Int) -> String {
        let lead = String(localized: "반영 안 된 커밋은 보관 기록으로 남고 폴더와 브랜치는 지워집니다.")
        return outFiles > 0 ? lead + " " + String(localized: "산출물 \(outFiles)개는 지우지 않고 남깁니다.") : lead
    }

    /// 지워질 파일 확인 창의 글: 무시 파일과 50MB 넘는 파일 이름(길면 앞 몇 개와 남은 수).
    static func refusalMessage(_ refusal: WorktreeArchiveRefusal, limit: Int = 8) -> String {
        var lines = [String(localized: "이 파일들은 보관되지 않고 지워집니다.")]
        if !refusal.ignored.isEmpty { lines.append(String(localized: "무시 파일: \(names(refusal.ignored, limit: limit))")) }
        if !refusal.largeFiles.isEmpty { lines.append(String(localized: "50MB 넘는 파일: \(names(refusal.largeFiles, limit: limit))")) }
        if refusal.outFiles > 0 { lines.append(String(localized: "산출물 \(refusal.outFiles)개는 지우지 않고 남깁니다.")) }
        return lines.joined(separator: "\n")
    }

    static func names(_ files: [String], limit: Int) -> String {
        let shown = files.prefix(limit).joined(separator: ", ")
        return files.count > limit ? shown + " " + String(localized: "외 \(files.count - limit)개") : shown
    }

    /// 보관하고 치운 뒤의 알림.
    static func archived(_ result: WorktreeArchiveResult) -> String {
        let lead = String(localized: "보관하고 치웠습니다.")
        return result.outFiles > 0 ? lead + " " + String(localized: "산출물 \(result.outFiles)개는 남겼습니다.") : lead
    }
}
