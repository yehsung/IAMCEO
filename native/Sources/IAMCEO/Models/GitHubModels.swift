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
