import Foundation

// 팀장별 작업본(화면 말로는 '작업 폴더'). 0.4.0 부터 서버가 git 프로젝트마다 저절로 나누므로(capabilities.worktreesAlways) 켜고 끄는 스위치는 없고 상태만 보인다.
// Project.worktrees 는 쓰는 중인 프로젝트에만, Project.worktreesOff 는 나누지 못한 프로젝트에만, Member.worktree 는 작업본 기록이 있는 팀장에게만 온다.
// 모두 없으면(옛 서버) 화면에 아무것도 더하지 않는다. 서버는 상태 이름·숫자만 주고 사람이 읽는 글은 앱이 만든다(WorktreeText).

private struct WorktreeKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// Project.worktrees(서버 shared/types.ts ProjectWorktrees). 지금은 나누지 못하지만 남은 작업본이 있으면 enabled false 로 온다.
struct ProjectWorktrees: Codable, Sendable, Equatable {
    var enabled = false
    /// 기준 브랜치(본판). 끝난 일을 합치는 곳이다.
    var base = ""
    /// 'PM(총괄)이 알아서 반영': 켜져 있으면 충돌 없고 크지 않은 반영은 대표 원문 없이 된다.
    var pmMayMerge = false
    /// 0.3.x 서버의 상한 둘. 0.4.0 서버는 쓰지 않고 자리만 채운다.
    var maxActive = 2
    var maxWorktrees = 4
    /// 이 서버가 저장소에 쓸 수 있는가(라이브 홈의 서버만). false 면 '보관하고 치우기'가 회색이고 서버도 거절한다.
    var writable = false
    /// 0.4.0: 끝난 작은 일을 묻지 않고 합친다. 지운 파일·DB·비밀 값·큰 변경 등은 그래도 묻는다. 옛 서버는 보내지 않는다(늘 묻는다).
    var mergesWithoutAsking = false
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
        mergesWithoutAsking = c.lenient(Bool.self, forKey: WorktreeKey("mergesWithoutAsking")) ?? false
    }
}

/// Project.worktreesOff: 폴더를 나누지 못하고 프로젝트 폴더를 함께 쓰는 까닭. text 는 서버가 보고 언어로 그린 글이다.
struct WorktreesOff: Codable, Sendable, Equatable {
    var code = ""
    var text = ""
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
    /// 작업 폴더(<프로젝트>/.worktrees/<dir>). 서버는 산출물 자리만 주므로 그 옆 자리로 안다. 하던 대화에 폴더를 붙여 받은 팀장은 cwd 가 프로젝트 폴더라 이것과 다르다.
    var folder: String? {
        let marker = "/.worktrees/.out/"
        guard let range = outDir.range(of: marker, options: .backwards) else { return nil }
        let name = outDir[range.upperBound...]
        return name.isEmpty || name.contains("/") ? nil : "\(outDir[..<range.lowerBound])/.worktrees/\(name)"
    }
}

/// PUT /api/projects/:id/worktrees 의 응답. 바뀐 값은 프로젝트에 실려 온다.
struct WorktreeModeResult: Decodable, Sendable {
    var project: Project
}
extension WorktreeModeResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        project = try c.decode(Project.self, forKey: WorktreeKey("project"))
    }
}

/// PUT 몸. enabled 는 꼭 실어야 해 지금 값을 그대로 돌려준다(0.4.0 서버는 듣지 않는다).
struct WorktreeModeRequest: Encodable, Sendable, Equatable {
    var enabled: Bool
    var pmMayMerge: Bool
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

/// 닫은 팀장들이 산출물 자리에 남긴 것(서버 WorktreeOutputs): 팀장 수, 파일 수, 크기(KiB).
struct WorktreeOutputs: Decodable, Sendable, Equatable {
    var folders = 0
    var files = 0
    var kb = 0
}
extension WorktreeOutputs {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        folders = c.lenient(Int.self, forKey: WorktreeKey("folders")) ?? 0
        files = c.lenient(Int.self, forKey: WorktreeKey("files")) ?? 0
        kb = c.lenient(Int.self, forKey: WorktreeKey("kb")) ?? 0
    }
}

/// GET /api/projects/:id/worktrees 응답. 원소 하나가 어긋나도 목록 전체를 버리지 않는다.
struct WorktreeListResult: Decodable, Sendable, Equatable {
    var worktrees: [WorktreeListItem] = []
    var others: [WorktreeForeign] = []
    var eligible = false
    var reason: String? = nil
    /// 닫은 팀장들의 산출물. 없거나 옛 서버면 nil.
    var outputs: WorktreeOutputs? = nil
    /// 줄로 보일 기록. 끝난 기록(정리됨·보관하고 치움)은 산출물 한 줄로 접는다. 옛 서버면 그 한 줄이 없어 그대로 보인다.
    var rows: [WorktreeListItem] { outputs == nil ? worktrees : worktrees.filter { !["gone", "archived"].contains($0.state) } }
    var isEmpty: Bool { worktrees.isEmpty && others.isEmpty && outputs == nil }
}
extension WorktreeListResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: WorktreeKey.self)
        worktrees = c.lenientArray(WorktreeListItem.self, forKey: WorktreeKey("worktrees")) ?? []
        others = c.lenientArray(WorktreeForeign.self, forKey: WorktreeKey("others")) ?? []
        eligible = c.lenient(Bool.self, forKey: WorktreeKey("eligible")) ?? false
        reason = c.lenient(String.self, forKey: WorktreeKey("reason"))
        outputs = c.lenient(WorktreeOutputs.self, forKey: WorktreeKey("outputs")).flatMap { $0.files > 0 ? $0 : nil }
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
    /// '묻지 않고 합치기'를 바꾼다. 쓰기 서버(라이브 홈)가 아니면 worktree_writes_disabled 로 거절한다.
    func setWorktreeMode(projectID: String, mode: WorktreeModeRequest) async throws -> WorktreeModeResult {
        try await send("/api/projects/\(Self.segment(projectID))/worktrees", method: "PUT", body: mode, timeout: 90)
    }
    /// 닫은 팀장들의 산출물 지우기. 지운 것의 수와 크기를 돌려준다. 자료에 올린 것은 서버가 따로 가지고 있어 그대로다.
    func clearWorktreeOutputs(projectID: String) async throws -> WorktreeOutputs {
        try await send("/api/projects/\(Self.segment(projectID))/worktrees/outputs/clear", method: "POST", body: [String: String](), timeout: 90)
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

/// 작업본 화면 글 한곳(설정 창·작업 폴더 목록·팀장 상세·대기 글). git 을 모르는 사람도 읽게 앞에는 쉬운 말을 두고, 브랜치와 커밋 수는 뒤의 작은 글에만 둔다.
enum WorktreeText {
    /// 설정 창의 상태 줄. split 은 팀장마다 따로 쓰는가.
    static func status(split: Bool) -> String {
        split ? String(localized: "팀장마다 작업 폴더를 따로 써요.") : String(localized: "팀장들이 프로젝트 폴더를 함께 써요.")
    }

    /// 상태 줄 아래의 설명. 나누는 프로젝트면 끝난 일이 언제 어디에 합쳐지는지와 전부터 있던 팀장, 아니면 나누지 못한 까닭(모르면 nil).
    /// mergesFreely 는 예전에 켜 둔 '묻지 않고 합치기', mergesSmall 은 끝난 작은 일만 묻지 않고 합치는 0.4.0 의 처음 동작이다.
    static func explanation(_ info: ProjectWorktrees?, off: WorktreesOff?, mergesFreely: Bool, mergesSmall: Bool = false) -> String? {
        guard let info, info.enabled else { return off.map { String(localized: "따로 나누지 못한 이유: \(offReason($0))") } }
        var lines = [mergesFreely || mergesSmall ? String(localized: "끝난 일은 묻지 않고 프로젝트에 합쳐요.") : String(localized: "끝난 일은 먼저 여쭤본 뒤 프로젝트에 합쳐요.")]
        if mergesSmall, !mergesFreely { lines.append(String(localized: "지운 파일이나 DB, 비밀 값처럼 확인할 것이 있거나 변경이 크면 카드로 먼저 여쭤봐요.")) }
        if !info.base.isEmpty { lines.append(String(localized: "합치는 곳은 프로젝트 폴더의 \(info.base) 브랜치예요.")) }
        lines.append(String(localized: "전부터 있던 팀장은 파일을 고칠 일이 오면 그때 폴더를 받아요."))
        return lines.joined(separator: " ")
    }

    /// 나누지 못한 까닭을 화면 언어로. 서버의 오류 코드(worktree_not_git)와 글 코드(worktree.off.not_git)는 끝이 같다. 모르는 코드면 서버가 준 글 그대로다.
    static func offReason(_ off: WorktreesOff) -> String {
        let name = off.code.hasPrefix("worktree_") ? String(off.code.dropFirst("worktree_".count)) : off.code
        return ServerText.render(ServerTextRef(code: "worktree.off.\(name)")) ?? off.text
    }

    /// 기록 상태 이름(A3). 쓰는 중이면 팀장의 지금 상태(일하는 중·쉬는 중·잠듦…)를 그대로 쓴다.
    static func stateLabel(_ state: String, member: Member?) -> String {
        switch state {
        case "active": member.map { MemberStatusInfo($0.presentedStatus).label } ?? String(localized: "쓰는 중")
        case "removing": String(localized: "치우는 중")
        case "removed": String(localized: "치워 둠")
        case "closing": String(localized: "닫는 중")
        case "kept": String(localized: "남겨 둠")
        case "archived": String(localized: "보관하고 치움")
        case "gone": String(localized: "정리됨")
        default: state
        }
    }

    /// 아직 프로젝트에 없는 일이 있는가. 커밋이 있으면 합치기를 기다리는 일, 커밋 전 변경만 있으면 마무리하지 않은 변경이다. 없거나 모르면 nil.
    static func leftover(ahead: Int?, dirty: Int?) -> String? {
        if let ahead, ahead > 0 { return String(localized: "아직 프로젝트에 합치지 않은 일이 있어요") }
        if let dirty, dirty > 0 { return String(localized: "마무리하지 않은 변경이 있어요") }
        return nil
    }

    /// 작은 글: 브랜치 · 커밋 · 커밋하지 않은 파일. 0 이거나 모르는 칸(null)은 뺀다.
    static func detail(branch: String, ahead: Int?, dirty: Int?) -> String {
        var parts = [branch]
        if let ahead, ahead > 0 { parts.append(String(localized: "커밋 \(ahead)개")) }
        if let dirty, dirty > 0 { parts.append(String(localized: "커밋하지 않은 파일 \(dirty)개")) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 목록 한 줄의 작은 글: 위에 빌드 폴더 크기와 남은 산출물을 더한다.
    static func detail(_ item: WorktreeListItem) -> String {
        var parts = [detail(branch: item.branch, ahead: item.ahead, dirty: item.dirty)]
        if let kb = item.buildKb, kb > 0 { parts.append(String(localized: "빌드 \(buildSize(kb: kb))")) }
        if item.outFiles > 0 { parts.append(String(localized: "남은 산출물 \(item.outFiles)개")) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// du -sk(KiB)로 잰 빌드 폴더 크기. 저장 공간이라 Finder 처럼 1000 단위로 적는다.
    static func buildSize(kb: Int) -> String { HostStatusText.bytes(Double(kb) * 1024) }

    /// 팀장 상세의 폴더 줄 밑(A4): 따로 일하는 중인지, 합치지 않은 일이 있는지, 치워 두었는지.
    /// 깨어 있는데 폴더가 없으면 서버가 다시 만들지 못해 이번에는 프로젝트 폴더에서 연 것이다.
    static func memberLine(_ worktree: MemberWorktree, awake: Bool = false) -> String {
        if worktree.isRemoved { return awake ? String(localized: "작업 폴더를 다시 만들지 못해 프로젝트 폴더에서 일해요.") : removedNote }
        return [String(localized: "자기 작업 폴더에서 따로 일해요"), leftover(ahead: worktree.ahead, dirty: worktree.dirty)].compactMap { $0 }.joined(separator: " · ")
    }

    /// 작업 폴더가 없는 팀장: 프로젝트 폴더를 함께 쓰는 까닭. 나누는 서버가 아니거나 직접 띄운 세션, 총괄과 비서에게는 없다(nil).
    static func sharedLine(_ member: Member, project: Project?, always: Bool) -> String? {
        guard always, member.worktree == nil, member.kind == "worker", member.origin != "manual", let project, project.id == member.projectId else { return nil }
        if project.worktrees?.enabled == true { return String(localized: "프로젝트 폴더에서 일해요. 파일을 고칠 일이 오면 작업 폴더를 따로 받아요.") }
        return project.worktreesOff.map { String(localized: "프로젝트 폴더를 함께 써요. 따로 나누지 못한 이유: \(offReason($0))") }
    }

    /// 치워 둔 작업본(removed): 터미널 이어 열기 명령을 끄는 까닭.
    static var removedNote: String { String(localized: "작업 폴더를 치워 두었어요. 깨우면 같은 자리에 다시 만들어요.") }

    /// 닫은 팀장들의 산출물 한 줄과, 지우기 전에 묻는 글.
    static func outputsLine(_ outputs: WorktreeOutputs) -> String { String(localized: "파일 \(outputs.files)개 · \(buildSize(kb: outputs.kb))") }
    static func outputsMessage(_ outputs: WorktreeOutputs) -> String {
        String(localized: "닫은 팀장이 만들어 둔 보고서와 스크린샷, 임시 파일 \(outputs.files)개를 지웁니다. 되돌릴 수 없습니다. 자료에 올린 것은 그대로 남습니다.")
    }

    /// '보관하고 치우기' 확인 창의 글(산출물 수 포함, §12-4).
    static func archiveMessage(outFiles: Int) -> String {
        let lead = String(localized: "합치지 않은 커밋은 보관 기록으로 남고 폴더와 브랜치는 지워집니다.")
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
