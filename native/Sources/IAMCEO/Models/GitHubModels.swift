import Foundation

// 0.4.0 GitHub 에 올리기의 모델. 서버 shared/v040.ts 의 GitHubStatus·GitHubTarget 과 같은 모양이다.

private struct GitHubKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

enum GitHubProblem: String, SafeStringEnum {
    case offline, unknown
    case notInstalled = "not_installed"
    case signedOut = "signed_out"
    case noPermission = "no_permission"
    /// origin 이 켤 때와 다른 저장소를 가리킨다. 설정에서 다시 켜야 한다.
    case repoChanged = "repo_changed"
}
struct GitHubFailedCheck: Decodable, Sendable, Equatable {
    var name = ""
    var url: String? = nil
}
/// 올린 브랜치나 PR 하나.
struct GitHubTarget: Decodable, Sendable, Equatable, Identifiable {
    enum Kind: String, SafeStringEnum { case push, pr, unknown }
    enum State: String, SafeStringEnum { case watching, passed, failed, merged, closed, stopped, unknown }
    var id = ""
    var kind = Kind.unknown
    var branch = ""
    var number: Int? = nil
    var url: String? = nil
    var title: String? = nil
    var memberId: String? = nil
    var state = State.unknown
    /// 실패한 검사.
    var failed: [GitHubFailedCheck] = []
    /// 아직 답하지 않은 의견 묶음 수.
    var threads = 0
    var updatedAt = ""
    var canSyncBase: Bool? = nil
    /// GitHub 에 도는 검사가 하나도 없다. '검사 중'으로 보이지 않는다.
    var noChecks: Bool? = nil
}
extension GitHubTarget {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        id = try c.decode(String.self, forKey: GitHubKey("id"))
        kind = c.lenient(Kind.self, forKey: GitHubKey("kind")) ?? .unknown
        branch = c.lenient(String.self, forKey: GitHubKey("branch")) ?? ""
        number = c.lenient(Int.self, forKey: GitHubKey("number"))
        url = c.lenient(String.self, forKey: GitHubKey("url"))
        title = c.lenient(String.self, forKey: GitHubKey("title"))
        memberId = c.lenient(String.self, forKey: GitHubKey("memberId"))
        state = c.lenient(State.self, forKey: GitHubKey("state")) ?? .unknown
        failed = c.lenientArray(GitHubFailedCheck.self, forKey: GitHubKey("failed")) ?? []
        threads = c.lenient(Int.self, forKey: GitHubKey("threads")) ?? 0
        updatedAt = c.lenient(String.self, forKey: GitHubKey("updatedAt")) ?? ""
        canSyncBase = c.lenient(Bool.self, forKey: GitHubKey("canSyncBase"))
        noChecks = c.lenient(Bool.self, forKey: GitHubKey("noChecks"))
    }
}
/// GET /api/projects/:id/github
struct GitHubStatus: Decodable, Sendable, Equatable {
    var enabled: Bool
    var repo: String? = nil
    /// 공개 저장소인가. 아직 모르면 nil.
    var isPublic: Bool? = nil
    var problem: GitHubProblem? = nil
    var targets: [GitHubTarget] = []
}
extension GitHubStatus {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        enabled = try c.decode(Bool.self, forKey: GitHubKey("enabled"))
        repo = c.lenient(String.self, forKey: GitHubKey("repo"))
        isPublic = c.lenient(Bool.self, forKey: GitHubKey("public"))
        problem = c.lenient(GitHubProblem.self, forKey: GitHubKey("problem"))
        targets = c.lenientArray(GitHubTarget.self, forKey: GitHubKey("targets")) ?? []
    }
}
/// POST /api/projects/:id/github/issues/:n/assign 몸. id 는 다시 보내도 한 번만 가게 하는 값이다.
struct GitHubIssueAssignRequest: Encodable, Sendable, Equatable {
    var id: String
    var note: String? = nil
}

/// 아직 닫지 않은 이슈. 제목과 라벨은 GitHub 에서 온 글이다.
struct GitHubIssue: Decodable, Sendable, Equatable, Identifiable {
    var number = 0
    var title = ""
    var url = ""
    var author = ""
    var labels: [String] = []
    var updatedAt = ""
    var id: Int { number }
}
extension GitHubIssue {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        number = try c.decode(Int.self, forKey: GitHubKey("number"))
        title = c.lenient(String.self, forKey: GitHubKey("title")) ?? ""
        url = c.lenient(String.self, forKey: GitHubKey("url")) ?? ""
        author = c.lenient(String.self, forKey: GitHubKey("author")) ?? ""
        labels = c.lenient([String].self, forKey: GitHubKey("labels")) ?? []
        updatedAt = c.lenient(String.self, forKey: GitHubKey("updatedAt")) ?? ""
    }
}
/// GET /api/projects/:id/github/issues
struct GitHubIssueList: Decodable, Sendable, Equatable {
    var issues: [GitHubIssue]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        issues = try c.requiredLossyArray(GitHubIssue.self, forKey: GitHubKey("issues"))
    }
}
struct GitHubComment: Decodable, Sendable, Equatable {
    var author = ""
    var text = ""
}
/// PR 에 달린, 아직 풀리지 않은 리뷰 의견 하나.
struct GitHubThread: Decodable, Sendable, Equatable, Identifiable {
    var id = ""
    var path: String? = nil
    var line: Int? = nil
    var comments: [GitHubComment] = []
    var url: String? = nil
    /// 이미 팀장에게 보낸 것.
    var sent: Bool? = nil
    /// 의견을 단 뒤 그 줄이 바뀌었다. line 은 의견을 달 때의 줄이다.
    var outdated: Bool? = nil
}
extension GitHubThread {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        id = try c.decode(String.self, forKey: GitHubKey("id"))
        path = c.lenient(String.self, forKey: GitHubKey("path"))
        line = c.lenient(Int.self, forKey: GitHubKey("line"))
        comments = c.lenientArray(GitHubComment.self, forKey: GitHubKey("comments")) ?? []
        url = c.lenient(String.self, forKey: GitHubKey("url"))
        sent = c.lenient(Bool.self, forKey: GitHubKey("sent"))
        outdated = c.lenient(Bool.self, forKey: GitHubKey("outdated"))
    }
}
/// GET /api/projects/:id/github/targets/:t/threads
struct GitHubThreadList: Decodable, Sendable, Equatable {
    var threads: [GitHubThread]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubKey.self)
        threads = try c.requiredLossyArray(GitHubThread.self, forKey: GitHubKey("threads"))
    }
}
/// POST …/threads/assign 몸. 한 번에 30개까지.
struct GitHubThreadsAssignRequest: Encodable, Sendable, Equatable {
    var id: String
    var threads: [String]
    var note: String? = nil
}
/// POST …/sync-base. worktree 가 거짓이면 팀장의 작업본은 그대로다(일하는 중이거나 더 고친 것이 있다).
struct GitHubSyncResult: Decodable, Sendable, Equatable {
    var base: Bool
    var worktree: Bool
    /// 작업본을 맞추지 못한 까닭 한 줄.
    var note: String? = nil
    var status: GitHubStatus
}
