import Foundation

struct SyncCursor: Codable, Sendable, Equatable {
    let epoch: String
    let seq: Int

    init(epoch: String, seq: Int) throws {
        guard !epoch.isEmpty, (0...9_007_199_254_740_991).contains(seq) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Invalid sync cursor"))
        }
        self.epoch = epoch
        self.seq = seq
    }
    private enum CodingKeys: String, CodingKey { case epoch, seq }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(epoch: c.decode(String.self, forKey: .epoch), seq: c.decode(Int.self, forKey: .seq))
    }
}

enum SyncProjectStatus: String, SafeStringEnum {
    case none, ok, notFound = "not_found", archived, unknown
}

struct SyncRevisions: Codable, Sendable, Equatable {
    var settings: Int? = nil
    var members: [String: MemberRevisions]? = nil
    var todos: [String: Int]? = nil
}
struct MemberRevisions: Codable, Sendable, Equatable {
    let configRevision: Int
    let sessionGeneration: Int
}

struct SyncSnapshot: Codable, Sendable {
    let protocolVersion: Int
    let cursor: SyncCursor
    let requestedProjectId: String?
    let projectStatus: SyncProjectStatus
    let bootstrap: Bootstrap
    let state: ProjectState?
    let revisions: SyncRevisions?
    var apiOutage: APIOutage? = nil
    /// 0.3.5: 바뀐 칸만 받은 답이면 칸마다의 지문(SyncParts.swift). 옛 서버의 답에는 없다. 나머지 칸은 앞서 받은 것과 합쳐 늘 다 차 있다.
    var parts: SyncParts? = nil

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol", cursor, requestedProjectId, projectStatus, bootstrap, state, revisions, apiOutage, parts
    }
}
extension SyncSnapshot {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        protocolVersion = try c.decode(Int.self, forKey: .protocolVersion)
        cursor = try c.decode(SyncCursor.self, forKey: .cursor)
        requestedProjectId = try c.decodeIfPresent(String.self, forKey: .requestedProjectId)
        projectStatus = try c.decodeIfPresent(SyncProjectStatus.self, forKey: .projectStatus) ?? .unknown
        parts = try c.decodeIfPresent(SyncParts.self, forKey: .parts)
        // 0.3.5: 뺀 칸은 앞서 받은 답에서 가져온다. 지문이 맞지 않거나 있어야 할 칸이 없으면 여기서 실패하고, 부르는 쪽이 전체를 다시 읽는다.
        let base = decoder.userInfo[.syncBase] as? SyncSnapshot
        let kept = try parts?.kept(in: c, requested: requestedProjectId, base: base) ?? []
        if kept.contains("bootstrap"), let base { bootstrap = base.bootstrap }
        else { bootstrap = try c.decode(Bootstrap.self, forKey: .bootstrap) }
        if kept.contains("revisions"), let base { revisions = base.revisions }
        else { revisions = try c.decodeIfPresent(SyncRevisions.self, forKey: .revisions) }
        if c.contains(.state), try !c.decodeNil(forKey: .state) {
            state = try ProjectState(from: c.superDecoder(forKey: .state), kept: SyncParts.stateNames(kept), base: base?.state)
        } else { state = nil }
        apiOutage = c.lenient(APIOutage.self, forKey: .apiOutage)
        guard protocolVersion == 2 else {
            throw DecodingError.dataCorruptedError(forKey: .protocolVersion, in: c, debugDescription: "Unsupported sync protocol")
        }
        switch projectStatus {
        case .ok:
            guard let requestedProjectId, state?.project.id == requestedProjectId else {
                throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "Snapshot project mismatch")
            }
        case .none, .notFound, .archived:
            guard state == nil, (projectStatus == .none) == (requestedProjectId == nil) else {
                throw DecodingError.dataCorruptedError(forKey: .projectStatus, in: c, debugDescription: "Invalid project status")
            }
        case .unknown: break // Display unsupported state; never treat it as an active project.
        }
    }
}

struct ServerCapabilities: Codable, Sendable {
    var contractVersion: Int? = nil
    var capabilities: CapabilityFlags? = nil
}
struct CapabilityFlags: Codable, Sendable {
    var paging: Bool? = nil
    var archive: Bool? = nil
    var delivery: Bool? = nil
    var realtime: Bool? = nil
    var push: Bool? = nil
    var operations: Bool? = nil
    /// 0.2.7: 결재 답 첨부·할 일 닫기 결과(필요 없음·팀장에게 맡김)를 받는 서버. 옛 서버는 없다.
    var revisions: Bool? = nil
    /// 0.2.10: 창 묶음(`window=1`: 끝난 할 일·업무는 최근 것만, 옛 판 자료는 빼고)과 끝난 항목 쪽 받기를 받는 서버. 옛 서버는 없다.
    var windowedState: Bool? = nil
    /// 0.2.10: 보관 상태를 자료 본문 없이(`archive/state?lite=1`) 주는 서버. 옛 서버는 없다.
    var archiveLite: Bool? = nil
    /// 0.3.0: 비서 모드(GET·PUT /api/projects/:id/secretary, Project.secretary, Message.channel, 쪽 읽기 scope owner·team)를 아는 서버. 옛 서버는 없다.
    var secretaryMode: Bool? = nil
    /// 0.3.0: '메인 컴퓨터' 상태(GET /api/host)를 주는 서버. 옛 서버는 없다(그때 홈에 그 카드가 없다).
    var hostStatus: Bool? = nil
    /// 0.3.0: 팀장별 작업본(GET·PUT /api/projects/:id/worktrees, Project.worktrees, Member.worktree)을 아는 서버. 옛 서버는 없다.
    var worktrees: Bool? = nil
    /// 0.3.1(R3): 결정 기록 쓰기(POST …/rules)·지난 기록(?history=1)을 아는 서버. 없거나 false 면 history·POST 를 부르지 않고 메뉴 이름은 '상시 규칙…'.
    var decisionRecord: Bool? = nil
    /// 0.3.1(R4): 비서가 답한 결재를 '다르게 답하기'(POST /api/decisions/:id/reanswer)를 아는 서버. 없거나 false 면 그 단추를 숨긴다.
    var decisionReanswer: Bool? = nil
    /// 0.3.1(R1·R2·R5): 비서 대화 칸의 새 칸(Message.choices·replyTo·memory, 요청 카드, reply.doing)을 싣는 서버. 없거나 false 면
    /// 빠른 답 단추·요청 카드·머리 상태 줄·기억 칩을 숨긴다(말풍선과 읽는 중 세 단계는 보인다).
    var secretaryChat: Bool? = nil
    /// 0.3.4: 프로젝트마다 비서의 모습 고르기를 받는 서버. 옛 서버는 없다(고르기를 숨긴다).
    var secretaryCharacters: Bool? = nil
    /// 0.3.4: 위젯이 한 번에 읽는 값(GET /api/glance)을 주는 서버. 옛 서버는 없다(위젯이 'Mac의 IAMCEO를 업데이트해 주세요'를 보인다).
    var glance: Bool? = nil
    /// 0.3.4: 잠금화면 실시간 표시를 직접 고쳐 줄 수 있는 서버(자기 APNs 키가 있다). 없거나 false 면 켜기를 숨긴다.
    var glancePush: Bool? = nil
    /// 0.4.0: 알림에 보일 비서 글의 앞부분을 주는 서버. 옛 서버는 없다(그 설정을 켤 수 없다).
    var noticePreview: Bool? = nil
    /// 0.3.5: 요청 항목(GET /api/projects/:id/requests/:requestId/items, OwnerRequest.itemCounts, Decision.textCheck)을 주는 서버. 옛 서버는 없다(그 줄과 목록을 그리지 않는다).
    var requestItems: Bool? = nil
    /// 0.5.0: 요청 하나의 과정(RequestStepsView).
    var requestSteps: Bool? = nil
    /// 0.3.5: 상태 동기화에서 바뀐 칸만 주는 서버(SyncParts). 옛 서버는 없다(예전처럼 전체를 받는다).
    var syncParts: Bool? = nil
    /// 0.4.0: 터미널의 지난 내용 보기 연결(TerminalReader)을 아는 서버. 옛 서버는 없다(그 연결임을 알리지 않고 보통 조작 연결로 연다).
    var terminalReading: Bool? = nil
    /// 0.4.0: 예약(GET /api/projects/:id/schedules, PATCH·DELETE /api/schedules/:id)을 아는 서버. 옛 서버는 없다(예약 칸을 그리지 않는다).
    var schedules: Bool? = nil
    /// 0.4.0: 비서가 대표를 부르는 이름(Settings.ownerAddress)을 받는 서버. 옛 서버는 없다(이름 칸을 그리지 않는다).
    var ownerAddress: Bool? = nil
    /// 0.4.0: 본사를 비서처럼 쓸 수 있는 서버(Project.hqSecretary). 화면은 이 값이 아니라 그 칸으로 가른다.
    var hqSecretary: Bool? = nil
    // 0.4.0 의 나머지(ServerFeatures). 옛 서버는 없다: 그 줄과 버튼을 그리지 않는다.
    var interject: Bool? = nil
    var provisionalDecisions: Bool? = nil
    var buildQueue: Bool? = nil
    var changes: Bool? = nil
    var mergeCards: Bool? = nil
    var checkpoints: Bool? = nil
    var github: Bool? = nil
    var programs: Bool? = nil
    var preview: Bool? = nil
    var leftovers: Bool? = nil
    var briefing: Bool? = nil
    var suggestions: Bool? = nil
    var ownerMemory: Bool? = nil
    var recall: Bool? = nil
    var projectMemory: Bool? = nil
    var siteLogin: Bool? = nil
    var siteLoginView: Bool? = nil
    /// 0.5.0: 웹 일에 쓸 브라우저를 고를 수 있는 서버(Settings.webBrowser, /api/site-browser).
    var webBrowserChoice: Bool? = nil
    /// 0.5.0: 앱에서 GitHub 계정을 연결할 수 있는 서버(Decision.githubConnect, /api/github/login).
    var githubConnect: Bool? = nil
    /// 0.5.1: 큰 영상을 조각으로 받는 서버(/api/uploads/video). 옛 서버는 영상도 50MB 까지다.
    var videoUploads: Bool? = nil
    /// 0.5.1: 대화의 한 글에 답장할 수 있는 서버(SendMessageRequest.replyToMessageId, Message.quote).
    var messageReplies: Bool? = nil
    /// 0.5.1: 시킨 일마다의 막힘·보류·단계를 싣는 서버(RequestTask.step·blocked·hold, OwnerRequestSummary.lines).
    var requestHolds: Bool? = nil
    /// 0.4.0: 모든 프로젝트에 비서가 있는 서버. 비서를 켜고 끄는 일이 없다.
    var secretaryAlways: Bool? = nil
    var worktreesAlways: Bool? = nil
    /// 0.5.0: 비서 AI 자동 전환.
    var secretaryAutoSwitch: Bool? = nil
}
/// 0.4.0: 이 서버에서 되는 새 기능. 서버가 true 로 실은 것만 켜진다. 처음 값(모두 꺼짐)은 옛 서버와 같다.
struct ServerFeatures: Sendable, Equatable {
    /// 바로 말 전하기.
    var interject = false
    /// 추천안으로 먼저 진행.
    var provisionalDecisions = false
    var buildQueue = false
    /// 바뀐 파일 보기.
    var changes = false
    /// 반영 카드.
    var mergeCards = false
    /// 되돌리기.
    var checkpoints = false
    var github = false
    /// 프로그램 켜 두기.
    var programs = false
    var preview = false
    /// 남은 프로그램.
    var leftovers = false
    /// 비서의 아침 브리핑.
    var briefing = false
    /// 비서가 먼저 제안하기.
    var suggestions = false
    /// 비서가 기억하는 대표의 취향.
    var ownerMemory = false
    /// 터미널의 지난 내용 보기 연결.
    var terminalReading = false
    /// 비서가 지난 기록을 찾고 답에 근거를 붙인다(Message.sources).
    var recall = false
    /// 이 프로젝트에서 알아 둘 것.
    var projectMemory = false
    /// 대화창에서 사이트 로그인. 꺼졌으면 Mac 에서 직접 하는 길만 보인다.
    var siteLogin = false
    /// 화면 보며 로그인.
    var siteLoginView = false
    /// 웹 일에 쓸 브라우저 고르기.
    var webBrowserChoice = false
    /// 앱에서 GitHub 계정 연결. 꺼졌으면 터미널에서 로그인하라는 예전 안내 그대로다.
    var githubConnect = false
    /// 큰 영상 올리기.
    var videoUploads = false
    /// 한 글에 답장하기. 꺼졌으면 메뉴와 띠가 없다(옛 서버는 모르는 칸을 말없이 버린다).
    var messageReplies = false
    /// 시킨 일마다의 막힘·보류·단계. 꺼졌으면 일의 '봤음'을 적지 않고 아잉이 아래 줄도 예전 규칙으로 센다.
    var requestHolds = false
    /// 팀장마다 작업 폴더를 저절로 나눈다. 옛 서버면 설정 창과 팀장 상세의 상태 글이 없다.
    var worktreesAlways = false
    /// 한도가 찬 비서를 다른 AI 로 바꾸고 되돌린다. 꺼졌으면 스위치와 표시가 모두 없다.
    var secretaryAutoSwitch = false
    /// 요청 하나의 과정. 꺼졌으면 진행 카드가 요청판을 연다.
    var requestSteps = false
}
extension ServerFeatures {
    init(_ flags: CapabilityFlags?) {
        self.init(interject: flags?.interject == true, provisionalDecisions: flags?.provisionalDecisions == true, buildQueue: flags?.buildQueue == true,
                  changes: flags?.changes == true, mergeCards: flags?.mergeCards == true, checkpoints: flags?.checkpoints == true,
                  github: flags?.github == true, programs: flags?.programs == true, preview: flags?.preview == true, leftovers: flags?.leftovers == true,
                  briefing: flags?.briefing == true, suggestions: flags?.suggestions == true, ownerMemory: flags?.ownerMemory == true,
                  terminalReading: flags?.terminalReading == true,
                  recall: flags?.recall == true, projectMemory: flags?.projectMemory == true,
                  siteLogin: flags?.siteLogin == true, siteLoginView: flags?.siteLoginView == true, webBrowserChoice: flags?.webBrowserChoice == true,
                  githubConnect: flags?.githubConnect == true, videoUploads: flags?.videoUploads == true, messageReplies: flags?.messageReplies == true,
                  requestHolds: flags?.requestHolds == true,
                  worktreesAlways: flags?.worktreesAlways == true,
                  secretaryAutoSwitch: flags?.secretaryAutoSwitch == true,
                  requestSteps: flags?.requestSteps == true)
    }
}

/// Both legacy invalidations and v2 changes retain the original domain payload.
/// Unknown type strings retain their cursor so the coordinator can request a full sync.
struct RealtimeEvent: Decodable, Sendable {
    let type: String
    let protocolVersion: Int?
    let seq: Int?
    let cursor: SyncCursor?
    let heartbeatMs: Int?
    let staleAfterMs: Int?
    var projects: [ProjectSummary]? = nil
    var project: Project? = nil
    var member: Member? = nil
    var projectId: String? = nil
    var memberId: String? = nil
    var decision: Decision? = nil
    var todo: Todo? = nil
    var work: [WorkItem]? = nil
    /// 0.2.10 창 묶음 소켓의 work 사건만: 완료 칸 전체 수(work 는 창으로 줄어 있다).
    var doneWork: Int? = nil
    var message: Message? = nil
    var file: FileDoc? = nil
    var activity: Activity? = nil
    var settings: Settings? = nil
    var herdr: HerdrInfo? = nil
    /// 봉투(type·순번)는 멀쩡한데 본문을 읽지 못한 프레임. 받는 쪽은 '무엇인지 모르는 변경'으로 보고 전체를 다시 읽는다.
    var payloadUnreadable = false

    private static let payloadTypes: Set<String> = ["projects", "project", "member", "member_removed", "decision", "todo", "work", "message", "file", "activity", "settings", "herdr"]
    /// 본문 해석에 실패한 프레임에서 봉투만 살린다. hello·ping처럼 본문이 없는 프레임이나 봉투가 깨진 프레임은 nil(잘못된 프레임)이다.
    static func unreadable(from data: Data) -> RealtimeEvent? {
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data), payloadTypes.contains(envelope.type) else { return nil }
        return RealtimeEvent(type: envelope.type, cursor: envelope.cursor)
    }
    private init(type: String, cursor: SyncCursor?) {
        self.type = type; self.cursor = cursor
        protocolVersion = nil; seq = cursor?.seq; heartbeatMs = nil; staleAfterMs = nil
        payloadUnreadable = true
    }
    private struct Envelope: Decodable {
        let type: String
        let cursor: SyncCursor?
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            type = try c.decode(String.self, forKey: .type)
            // 변경 프레임에는 protocol이 없다. 순번 규칙은 정식 해석과 같다.
            guard try c.decodeIfPresent(Int.self, forKey: .protocolVersion) == nil else {
                throw DecodingError.dataCorruptedError(forKey: .protocolVersion, in: c, debugDescription: "Unexpected protocol")
            }
            if c.contains(.epoch) {
                cursor = try SyncCursor(epoch: c.decode(String.self, forKey: .epoch), seq: c.decode(Int.self, forKey: .seq))
            } else {
                cursor = nil
                guard try c.decodeIfPresent(Int.self, forKey: .seq) == nil else {
                    throw DecodingError.dataCorruptedError(forKey: .seq, in: c, debugDescription: "Invalid legacy sequence")
                }
            }
        }
    }

    private enum CodingKeys: String, CodingKey {
        case type, protocolVersion = "protocol", epoch, seq, heartbeatMs, staleAfterMs
        case projects, project, member, projectId, memberId, decision, todo, work, doneWork, message, file, activity, settings, herdr
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        protocolVersion = try c.decodeIfPresent(Int.self, forKey: .protocolVersion)
        seq = try c.decodeIfPresent(Int.self, forKey: .seq)
        if c.contains(.epoch) || protocolVersion == 2 {
            cursor = try SyncCursor(epoch: c.decode(String.self, forKey: .epoch), seq: c.decode(Int.self, forKey: .seq))
        } else {
            cursor = nil
            if let seq, (!(0...9_007_199_254_740_991).contains(seq) || type != "hello") {
                throw DecodingError.dataCorruptedError(forKey: .seq, in: c, debugDescription: "Invalid legacy sequence")
            }
        }
        heartbeatMs = try c.decodeIfPresent(Int.self, forKey: .heartbeatMs)
        staleAfterMs = try c.decodeIfPresent(Int.self, forKey: .staleAfterMs)
        switch type {
        case "hello":
            guard seq != nil else {
                throw DecodingError.keyNotFound(CodingKeys.seq, .init(codingPath: decoder.codingPath, debugDescription: "Hello requires sequence"))
            }
            guard (protocolVersion == nil && cursor == nil) || protocolVersion == 2 else {
                throw DecodingError.dataCorruptedError(forKey: .protocolVersion, in: c, debugDescription: "Unsupported realtime protocol")
            }
            if protocolVersion == 2 && (heartbeatMs != 15_000 || staleAfterMs != 45_000) {
                throw DecodingError.dataCorruptedError(forKey: .heartbeatMs, in: c, debugDescription: "Invalid heartbeat contract")
            }
        case "ping": break
        case "projects": projects = try c.requiredLossyArray(ProjectSummary.self, forKey: .projects)
        case "project": project = try c.decode(Project.self, forKey: .project)
        case "member": member = try c.decode(Member.self, forKey: .member)
        case "member_removed":
            projectId = try c.decode(String.self, forKey: .projectId)
            memberId = try c.decode(String.self, forKey: .memberId)
        case "decision": decision = try c.decode(Decision.self, forKey: .decision)
        case "todo": todo = try c.decode(Todo.self, forKey: .todo)
        case "work":
            projectId = try c.decode(String.self, forKey: .projectId)
            work = try c.requiredLossyArray(WorkItem.self, forKey: .work)
            doneWork = try? c.decodeIfPresent(Int.self, forKey: .doneWork)
        case "message": message = try c.decode(Message.self, forKey: .message)
        case "file": file = try c.decode(FileDoc.self, forKey: .file)
        case "activity":
            projectId = try c.decode(String.self, forKey: .projectId)
            activity = try c.decode(Activity.self, forKey: .activity)
        case "settings": settings = try c.decode(Settings.self, forKey: .settings)
        case "herdr": herdr = try c.decode(HerdrInfo.self, forKey: .herdr)
        default: break
        }
    }
}
