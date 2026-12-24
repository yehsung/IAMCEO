import Foundation

// 0.4.0 바뀐 파일 보기의 모델. 서버 shared/v040.ts 의 ChangeSource·ChangeSet·FileDiff·Review*·DecisionChange 와 같은 모양이다.

private struct ChangeKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 어느 구간의 변경인가. turn·merge 는 뒤에 값이 붙어(`turn:…`, `merge:<sha>-<sha>`) 글자 그대로 들고 다닌다.
struct ChangeScope: RawRepresentable, Codable, Sendable, Hashable {
    var rawValue: String
    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
    static let open = ChangeScope(rawValue: "open")
    static let unpushed = ChangeScope(rawValue: "unpushed")
    static let all = ChangeScope(rawValue: "all")
    static let lastMerge = ChangeScope(rawValue: "last_merge")
    var isTurn: Bool { rawValue.hasPrefix("turn:") }
    var isMerge: Bool { rawValue.hasPrefix("merge:") }
}
enum ChangeRisk: String, SafeStringEnum {
    case deleted, database, env, dependency, ci, secret, large, unknown
}
struct ChangeOverlap: Codable, Sendable, Equatable {
    /// 겹치는 상대의 이름.
    var with = ""
    var files: [String] = []
    var conflict = false
}
extension ChangeOverlap {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        with = c.lenient(String.self, forKey: ChangeKey("with")) ?? ""
        files = c.lenient([String].self, forKey: ChangeKey("files")) ?? []
        conflict = c.lenient(Bool.self, forKey: ChangeKey("conflict")) ?? false
    }
}
struct ChangeSource: Codable, Sendable, Equatable, Identifiable {
    enum Kind: String, SafeStringEnum { case shared, worktree, unknown }
    var id = ""
    var kind = Kind.unknown
    var memberId: String? = nil
    var title = ""
    /// 첫 값이 처음 보이는 구간이다.
    var scopes: [ChangeScope] = []
    var branch: String? = nil
    var base: String? = nil
    /// 지금 이 폴더에서 일하는 팀장.
    var workingMembers: [String] = []
    var overlaps: [ChangeOverlap]? = nil
}
extension ChangeSource {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        id = try c.decode(String.self, forKey: ChangeKey("id"))
        kind = c.lenient(Kind.self, forKey: ChangeKey("kind")) ?? .unknown
        memberId = c.lenient(String.self, forKey: ChangeKey("memberId"))
        title = c.lenient(String.self, forKey: ChangeKey("title")) ?? ""
        scopes = c.lenient([ChangeScope].self, forKey: ChangeKey("scopes")) ?? []
        branch = c.lenient(String.self, forKey: ChangeKey("branch"))
        base = c.lenient(String.self, forKey: ChangeKey("base"))
        workingMembers = c.lenient([String].self, forKey: ChangeKey("workingMembers")) ?? []
        overlaps = c.lenientArray(ChangeOverlap.self, forKey: ChangeKey("overlaps"))
    }
}
/// GET /api/projects/:id/changes
struct ChangeSourceList: Decodable, Sendable, Equatable {
    var sources: [ChangeSource]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        sources = try c.requiredLossyArray(ChangeSource.self, forKey: ChangeKey("sources"))
    }
}

struct ChangeFile: Codable, Sendable, Equatable, Identifiable {
    enum Status: String, SafeStringEnum { case added, modified, deleted, renamed, type, unknown }
    enum Kind: String, SafeStringEnum { case text, image, binary, submodule, generated, hidden, unknown }
    var path = ""
    var oldPath: String? = nil
    var status = Status.unknown
    /// 줄 수. 셀 수 없는 파일(이미지 등)은 nil.
    var added: Int? = nil
    var removed: Int? = nil
    var kind = Kind.unknown
    var risks: [ChangeRisk] = []
    var uncommitted: Bool? = nil
    var shared: Bool? = nil
    var oldBytes: Int? = nil
    var newBytes: Int? = nil
    var id: String { path }
}
extension ChangeFile {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        path = try c.decode(String.self, forKey: ChangeKey("path"))
        oldPath = c.lenient(String.self, forKey: ChangeKey("oldPath"))
        status = c.lenient(Status.self, forKey: ChangeKey("status")) ?? .unknown
        added = c.lenient(Int.self, forKey: ChangeKey("added"))
        removed = c.lenient(Int.self, forKey: ChangeKey("removed"))
        kind = c.lenient(Kind.self, forKey: ChangeKey("kind")) ?? .unknown
        risks = c.lenient([ChangeRisk].self, forKey: ChangeKey("risks")) ?? []
        uncommitted = c.lenient(Bool.self, forKey: ChangeKey("uncommitted"))
        shared = c.lenient(Bool.self, forKey: ChangeKey("shared"))
        oldBytes = c.lenient(Int.self, forKey: ChangeKey("oldBytes"))
        newBytes = c.lenient(Int.self, forKey: ChangeKey("newBytes"))
    }
}
struct ChangeCommit: Codable, Sendable, Equatable, Identifiable {
    var sha = ""
    var subject = ""
    var at = ""
    var id: String { sha }
}
/// GET /api/projects/:id/changes/:source?scope=. key 는 이 변경의 이름이다. 파일을 읽고 의견을 보낼 때 함께 보내 그 사이 바뀌었는지 가른다.
struct ChangeSet: Decodable, Sendable, Equatable {
    var source: ChangeSource
    var scope: ChangeScope
    var key: String
    var files: [ChangeFile]
    var total = 0
    var added = 0
    var removed = 0
    var truncated = false
    var commits: [ChangeCommit] = []
    var reviews: [ReviewItemState] = []
}
extension ChangeSet {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        source = try c.decode(ChangeSource.self, forKey: ChangeKey("source"))
        scope = try c.decode(ChangeScope.self, forKey: ChangeKey("scope"))
        key = try c.decode(String.self, forKey: ChangeKey("key"))
        files = try c.requiredLossyArray(ChangeFile.self, forKey: ChangeKey("files"))
        total = c.lenient(Int.self, forKey: ChangeKey("total")) ?? files.count
        added = c.lenient(Int.self, forKey: ChangeKey("added")) ?? 0
        removed = c.lenient(Int.self, forKey: ChangeKey("removed")) ?? 0
        truncated = c.lenient(Bool.self, forKey: ChangeKey("truncated")) ?? false
        commits = c.lenientArray(ChangeCommit.self, forKey: ChangeKey("commits")) ?? []
        reviews = c.lenientArray(ReviewItemState.self, forKey: ChangeKey("reviews")) ?? []
    }
}

struct DiffLine: Codable, Sendable, Equatable {
    enum Mark: String, SafeStringEnum { case same = " ", added = "+", removed = "-", unknown }
    var t = Mark.unknown
    /// 앞 파일과 새 파일의 줄 번호.
    var o: Int? = nil
    var n: Int? = nil
    var s = ""
    /// 너무 긴 줄이라 서버가 뒤를 잘랐다.
    var cut: Bool? = nil
}
extension DiffLine {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        t = c.lenient(Mark.self, forKey: ChangeKey("t")) ?? .unknown
        o = c.lenient(Int.self, forKey: ChangeKey("o"))
        n = c.lenient(Int.self, forKey: ChangeKey("n"))
        s = try c.decode(String.self, forKey: ChangeKey("s"))
        cut = c.lenient(Bool.self, forKey: ChangeKey("cut"))
    }
}
struct DiffHunk: Codable, Sendable, Equatable {
    var header = ""
    var lines: [DiffLine] = []
}
/// GET …/changes/:source/file?key=&path=&from=. next 는 이어서 읽을 자리다.
/// 줄 하나라도 읽지 못하면 실패한다: 줄을 빠뜨린 채 보이면 바뀐 것을 못 보고 넘어간다.
struct FileDiff: Decodable, Sendable, Equatable {
    var path: String
    var key: String
    var hunks: [DiffHunk]
    var next: Int?
    /// 가린 비밀 값의 수.
    var masked: Int
    /// 너무 커서 뒤는 읽지 못한다.
    var truncated: Bool?
}

enum ReviewSide: String, Codable, Sendable, Hashable { case old, new }
/// 줄 하나에 단 의견. text 는 1000자까지.
struct ReviewItem: Codable, Sendable, Equatable {
    var path: String
    var side: ReviewSide
    var line: Int
    var text: String
}
/// POST /api/projects/:id/changes/review 몸. items 는 1~30개. id 는 다시 보내도 한 번만 가게 하는 값이다.
struct ReviewRequest: Encodable, Sendable, Equatable {
    var id: String
    var source: String
    var scope: ChangeScope
    var key: String
    var to: String? = nil
    var note: String? = nil
    var items: [ReviewItem]
}
/// 보낸 의견과 그 줄의 지금 상태.
struct ReviewItemState: Codable, Sendable, Equatable {
    enum State: String, SafeStringEnum { case same, changed, gone, unknown }
    var path: String
    var side: ReviewSide
    var line: Int
    var text: String
    var messageId: String
    var at: String
    var state: State
}

/// Decision.change: 서버가 실행하는 카드(반영·올리기·PR)가 가리키는 변경.
struct DecisionChange: Codable, Sendable, Equatable {
    enum Kind: String, SafeStringEnum { case merge, push, pr, unknown }
    enum State: String, SafeStringEnum { case asked, running, done, failed, unknown }
    var kind = Kind.unknown
    var source = ""
    var key = ""
    var files = 0
    var risks: [ChangeRisk] = []
    var state = State.unknown
    /// 이 카드의 변경을 여는 구간. key 의 마지막 점 앞이다(`merge:<sha>-<sha>.…`).
    var scope: ChangeScope? {
        guard let dot = key.lastIndex(of: "."), dot > key.startIndex else { return nil }
        return ChangeScope(rawValue: String(key[..<dot]))
    }
}
extension DecisionChange {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChangeKey.self)
        kind = c.lenient(Kind.self, forKey: ChangeKey("kind")) ?? .unknown
        source = c.lenient(String.self, forKey: ChangeKey("source")) ?? ""
        key = c.lenient(String.self, forKey: ChangeKey("key")) ?? ""
        files = c.lenient(Int.self, forKey: ChangeKey("files")) ?? 0
        risks = c.lenient([ChangeRisk].self, forKey: ChangeKey("risks")) ?? []
        state = c.lenient(State.self, forKey: ChangeKey("state")) ?? .unknown
    }
}
