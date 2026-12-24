import Foundation
import Observation

/// GitHub 화면이 서버에 묻는 것. 시험이 바꿔 넣는다.
protocol GitHubService: Sendable {
    func github(projectID: String) async throws -> GitHubStatus
    func gitHubIssues(projectID: String) async throws -> GitHubIssueList
    func assignGitHubIssue(projectID: String, number: Int, request body: GitHubIssueAssignRequest) async throws -> Message
    func gitHubThreads(projectID: String, target: String) async throws -> GitHubThreadList
    func assignGitHubThreads(projectID: String, target: String, request body: GitHubThreadsAssignRequest) async throws -> Message
    func syncGitHubBase(projectID: String, target: String) async throws -> GitHubSyncResult
}
extension APIClient: GitHubService {}

/// 0.4.0 GitHub 에 올린 것과 검사 결과. 고른 프로젝트 하나의 것만 든다. 올리기와 PR 은 여기 없다(결재 카드로만 한다).
@MainActor @Observable final class GitHubModel {
    private(set) var projectID: String?
    private(set) var status: GitHubStatus?
    private(set) var failure: String?
    private(set) var syncing: String?
    /// 맞춘 결과.
    private(set) var note: String?
    @ObservationIgnored private var ticket = 0

    /// 프로젝트를 바꾼 직후에는 앞 프로젝트의 것을 보이지 않는다.
    func current(in projectID: String?) -> GitHubStatus? { projectID != nil && projectID == self.projectID ? status : nil }
    /// 검사가 도는 것이 있는가. 있는 동안만 다시 읽는다.
    var isWatching: Bool { status?.targets.contains { $0.isChecking } == true }

    func reset() {
        ticket &+= 1
        projectID = nil; status = nil; failure = nil; syncing = nil; note = nil
    }

    func load(_ service: (any GitHubService)?, projectID: String) async {
        guard let service else { return }
        if projectID != self.projectID { reset(); self.projectID = projectID }
        ticket &+= 1
        let mine = ticket
        do {
            let next = try await service.github(projectID: projectID)
            guard mine == ticket else { return }
            if status != next { status = next }
            failure = nil
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = friendlyLoadError(error, what: "GitHub 상태", verb: "확인하지")
        }
    }

    /// PR 이 합쳐진 뒤 이 Mac 을 맞춘다.
    func sync(_ target: GitHubTarget, service: (any GitHubService)?) async {
        guard let service, let projectID, syncing == nil else { return }
        syncing = target.id; note = nil; failure = nil
        do {
            let result = try await service.syncGitHubBase(projectID: projectID, target: target.id)
            guard projectID == self.projectID else { return }
            // 앞서 떠난 읽기의 옛 값이 이 결과를 덮지 않게 한다.
            ticket &+= 1
            status = result.status; syncing = nil
            let waits = result.status.targets.first { $0.id == target.id }?.canSyncBase == true
            note = waits ? String(localized: "기준 브랜치에 받았어요. 팀장의 작업 폴더는 하던 일이 끝난 뒤 다시 눌러 주세요.") : String(localized: "합쳐진 내용을 받았어요")
            if waits, let why = result.note, !why.isEmpty { note = [note, why].compactMap { $0 }.joined(separator: "\n") }
        } catch {
            guard projectID == self.projectID else { return }
            syncing = nil
            failure = GitHubText.reason(error) ?? String(localized: "받은 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.")
        }
    }
}

/// 다시 보내도 한 번만 가게 하는 id. 같은 내용을 다시 보내면 같은 id 를, 내용이 바뀌면 새 id 를 쓴다.
struct RepeatableRequest {
    private var content = ""
    private var id = ""
    mutating func id(for content: String) -> String {
        if id.isEmpty || content != self.content { self.content = content; id = UUID().uuidString }
        return id
    }
    mutating func finish() { id = "" }
}

/// 이슈를 골라 일로 맡긴다.
@MainActor @Observable final class GitHubIssuesModel {
    let projectID: String
    private(set) var issues: [GitHubIssue]?
    private(set) var failure: String?
    private(set) var sending: Int?
    /// 이번에 맡긴 이슈.
    private(set) var assigned: Set<Int> = []
    @ObservationIgnored private var request = RepeatableRequest()
    init(projectID: String) { self.projectID = projectID }

    func load(_ service: (any GitHubService)?) async {
        guard let service else { return }
        do { issues = try await service.gitHubIssues(projectID: projectID).issues; failure = nil } catch {
            if !Task.isCancelled { failure = GitHubText.reason(error) ?? friendlyLoadError(error, what: "이슈", verb: "불러오지") }
        }
    }
    /// 성공이면 true.
    @discardableResult func assign(_ issue: GitHubIssue, note: String, service: (any GitHubService)?) async -> Bool {
        guard let service, sending == nil else { return false }
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        sending = issue.number; failure = nil
        defer { sending = nil }
        do {
            _ = try await service.assignGitHubIssue(projectID: projectID, number: issue.number,
                                                    request: GitHubIssueAssignRequest(id: request.id(for: "\(issue.number)\n\(note)"), note: note.isEmpty ? nil : note))
            request.finish(); assigned.insert(issue.number)
            return true
        } catch {
            failure = GitHubText.reason(error) ?? String(localized: "맡긴 결과를 확인하지 못했어요. 다시 눌러도 두 번 가지 않아요.")
            return false
        }
    }
}

/// PR 의 리뷰 의견을 골라 팀장에게 보낸다. 공개 저장소에는 누구나 글을 달 수 있어 저절로 보내지 않는다.
@MainActor @Observable final class GitHubThreadsModel {
    /// 서버가 한 번에 받는 수.
    static let batch = 30
    let projectID: String
    let target: GitHubTarget
    private(set) var threads: [GitHubThread]?
    private(set) var failure: String?
    private(set) var note: String?
    private(set) var sending = false
    var chosen: Set<String> = []
    @ObservationIgnored private var request = RepeatableRequest()
    init(projectID: String, target: GitHubTarget) { self.projectID = projectID; self.target = target }

    var canSend: Bool { !sending && !chosen.isEmpty && chosen.count <= Self.batch }

    func load(_ service: (any GitHubService)?) async {
        guard let service else { return }
        do {
            let next = try await service.gitHubThreads(projectID: projectID, target: target.id).threads
            if threads == nil { failure = nil }
            threads = next; chosen.formIntersection(next.map(\.id))
        } catch {
            if !Task.isCancelled { failure = GitHubText.reason(error) ?? friendlyLoadError(error, what: "리뷰 의견", verb: "불러오지") }
        }
    }
    @discardableResult func send(note text: String, service: (any GitHubService)?) async -> Bool {
        guard let service, canSend else { return false }
        // 화면에 보이는 차례로 보낸다.
        let ids = (threads ?? []).map(\.id).filter(chosen.contains), text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !ids.isEmpty else { return false }
        sending = true; failure = nil; note = nil
        defer { sending = false }
        do {
            _ = try await service.assignGitHubThreads(projectID: projectID, target: target.id,
                                                      request: GitHubThreadsAssignRequest(id: request.id(for: ids.joined(separator: "\n") + "\n\n" + text), threads: ids, note: text.isEmpty ? nil : text))
            request.finish(); chosen = []
            note = String(localized: "의견 \(ids.count)개를 보냈어요")
            await load(service)
            return true
        } catch {
            if (error as? APIError)?.code == "changes_stale" {
                // 같은 코드를 파일 변경에도 쓴다. 여기서 바뀐 것은 파일이 아니라 의견이다.
                await load(service)
                if failure == nil { failure = String(localized: "그사이 해결된 의견이 있어 목록을 새로 불러왔어요. 확인한 뒤 다시 보내 주세요.") }
            } else { failure = GitHubText.reason(error) ?? String(localized: "보낸 결과를 확인하지 못했어요. 다시 눌러도 두 번 가지 않아요.") }
            return false
        }
    }
}

extension GitHubTarget {
    var isChecking: Bool { state == .watching && noChecks != true }
    /// 홈과 팀원 상세에 보일 만한 것: 지켜보거나 할 일이 남은 것. PR 은 합치거나 닫을 때까지 남고, 브랜치에 바로 올린 것은 검사를 통과하면 끝이다.
    var isOpen: Bool {
        switch state {
        case .watching, .failed: true
        case .passed, .stopped: kind == .pr
        case .merged: canSyncBase == true
        case .closed, .unknown: false
        }
    }
}

enum GitHubText {
    /// 서버가 말한 이유. 답을 받지 못했거나 서버가 이유를 주지 않았으면 nil.
    static func reason(_ error: any Error) -> String? {
        guard let api = error as? APIError, api.status >= 400, api.status < 500, !api.message.isEmpty else { return nil }
        return friendlyError(api.message, code: api.code)
    }
    static func name(_ target: GitHubTarget) -> String { target.number.map { "PR #\($0)" } ?? target.branch }
    /// '검사 중', '검사 실패, 결제 연동이 고치는 중이에요'
    static func state(_ target: GitHubTarget, fixer: String? = nil) -> String {
        switch target.state {
        case .watching: return target.noChecks == true ? String(localized: "올렸어요") : String(localized: "검사 중")
        case .passed: return String(localized: "검사 통과")
        case .failed: return fixer.map { String(localized: "검사 실패, \($0)\(subjectParticle($0)) 고치는 중이에요") } ?? String(localized: "검사 실패")
        case .merged: return target.canSyncBase == true ? String(localized: "합쳐졌어요 · 아직 받지 않았어요") : String(localized: "합쳐졌어요")
        case .closed: return String(localized: "닫혔어요")
        case .stopped: return target.noChecks == true ? String(localized: "검사 없음") : String(localized: "확인을 멈췄어요")
        case .unknown: return String(localized: "상태를 알 수 없어요")
        }
    }
    /// 'PR #212 · 검사 통과 · 의견 3개'
    static func line(_ target: GitHubTarget, fixer: String? = nil) -> String {
        [name(target), state(target, fixer: fixer), target.threads > 0 ? String(localized: "의견 \(target.threads)개") : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    static func problem(_ problem: GitHubProblem) -> String {
        switch problem {
        case .notInstalled: String(localized: "메인 컴퓨터에 GitHub CLI(gh)가 없어요. 설치한 뒤 다시 확인해 주세요.")
        case .signedOut: String(localized: "GitHub 로그인이 필요해요. 메인 컴퓨터의 터미널에서 gh auth login을 실행해 주세요.")
        case .noPermission: String(localized: "이 저장소에 올릴 권한이 없어요. 로그인한 계정을 확인해 주세요.")
        case .repoChanged: String(localized: "프로젝트가 다른 저장소를 가리켜요. 설정에서 GitHub 연결을 껐다 다시 켜 주세요.")
        case .offline: String(localized: "GitHub에 연결할 수 없어요. 잠시 뒤 다시 확인해 주세요.")
        case .unknown: String(localized: "GitHub 상태를 확인할 수 없어요")
        }
    }
}

extension AppStore {
    /// 이 프로젝트가 'GitHub 연결'을 켰는가. 아니면 묻지도 그리지도 않는다.
    var usesGitHub: Bool { serverFeatures.github && (!isDemo || LaunchOptions.promo) && !isArchive && stateProjectID == selectedProjectID && stateProject?.flow?.github == true }
    func gitHubTargets(memberID: String? = nil) -> [GitHubTarget] {
        guard usesGitHub, let status = github.current(in: selectedProjectID) else { return [] }
        return status.targets.filter { $0.isOpen && (memberID == nil || $0.memberId == memberID) }
    }
    func loadGitHub() async {
        guard usesGitHub, connectionStatus == .connected, let projectID = selectedProjectID else { return }
        await github.load(api, projectID: projectID)
    }
    /// 실패한 검사를 지금 고치고 있는 팀장의 이름.
    func gitHubFixer(_ target: GitHubTarget) -> String? {
        target.state == .failed ? members.first { $0.id == target.memberId && $0.status == "working" }?.name : nil
    }
}
