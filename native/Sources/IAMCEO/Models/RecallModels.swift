import Foundation

// 0.4.0 비서가 지난 기록을 찾는 서버(capabilities.recall·projectMemory). 모양은 shared/v040.ts 와 같다.
// 능력 값이 없는 서버에는 이 칸도 경로도 없다. 화면은 AppStore.serverFeatures 가 켜진 것만 그리고 부른다.

private struct RecallKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 비서 글의 근거가 된 지난 기록 하나(Message.sources). 다섯 개까지 온다.
struct MessageSource: Codable, Sendable, Equatable, Hashable {
    /// 모르는 종류는 여는 길이 없으므로 읽지 않는다(그 원소만 버린다).
    enum Kind: String, Codable, Sendable { case message, decision, file, rule, request, note }
    enum Author: String, Codable, Sendable { case owner, secretary, team }
    var kind: Kind
    var id: String
    var at = ""
    /// 대화 글에만 있다.
    var by: Author? = nil
    /// 결재와 자료에만 있다.
    var title: String? = nil
}
extension MessageSource {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RecallKey.self)
        kind = try c.decode(Kind.self, forKey: RecallKey("kind"))
        id = try c.decode(String.self, forKey: RecallKey("id"))
        at = c.lenient(String.self, forKey: RecallKey("at")) ?? ""
        by = c.lenient(Author.self, forKey: RecallKey("by"))
        title = c.lenient(String.self, forKey: RecallKey("title")).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// 이 프로젝트에서 알아 둘 것 하나(사람·업체·숫자·자리). quote 는 대표가 처음 한 말 그대로다. 지운 줄은 text 와 quote 가 빈 글이다.
struct ProjectNote: Decodable, Sendable, Equatable, Identifiable {
    var id = ""
    var text = ""
    var quote = ""
    /// 그렇게 말한 대표 글.
    var messageId: String? = nil
    var revision = 0
    var createdAt = ""
    var updatedAt = ""
    /// 대표가 앱에서 글을 직접 고쳤다. quote 는 고치기 전의 말이다.
    var editedByOwner = false
    /// 하나를 열 때만 온다: 비서가 새로 적어 이 줄은 옛것이고, 지금 것은 이 번호의 줄이다.
    var replacedBy: String? = nil
}
extension ProjectNote {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RecallKey.self)
        id = try c.decode(String.self, forKey: RecallKey("id"))
        text = try c.decode(String.self, forKey: RecallKey("text"))
        quote = c.lenient(String.self, forKey: RecallKey("quote")) ?? ""
        messageId = c.lenient(String.self, forKey: RecallKey("messageId"))
        revision = c.lenient(Int.self, forKey: RecallKey("revision")) ?? 0
        createdAt = c.lenient(String.self, forKey: RecallKey("createdAt")) ?? ""
        updatedAt = c.lenient(String.self, forKey: RecallKey("updatedAt")) ?? ""
        editedByOwner = c.lenient(Bool.self, forKey: RecallKey("editedByOwner")) ?? false
        replacedBy = c.lenient(String.self, forKey: RecallKey("replacedBy"))
    }
}
/// GET /api/projects/:id/notes. 새것부터.
struct ProjectNoteList: Decodable, Sendable, Equatable {
    var limit = 100
    var notes: [ProjectNote] = []
}
extension ProjectNoteList {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RecallKey.self)
        limit = c.lenient(Int.self, forKey: RecallKey("limit")) ?? 100
        notes = try c.requiredLossyArray(ProjectNote.self, forKey: RecallKey("notes"))
    }
}
/// GET·PATCH·DELETE /api/projects/:id/notes/:note 의 답.
struct ProjectNoteResult: Decodable, Sendable, Equatable { var note: ProjectNote }
struct ProjectNotePatchRequest: Encodable, Sendable, Equatable {
    var expectedRevision: Int
    var text: String
}
extension APIError {
    /// 409 memory_changed: 다른 곳에서 먼저 바뀐 지금의 줄. 비서가 새 줄로 바꿨으면 번호가 다르다.
    var changedNote: ProjectNote? {
        guard code == "memory_changed", let body else { return nil }
        return (try? JSONDecoder().decode(ProjectNoteResult.self, from: body))?.note
    }
}
/// GET /api/projects/:id/rules/:rule. 지난 결정도 온다.
struct OwnerRuleResult: Decodable, Sendable, Equatable { var rule: OwnerRule }
/// GET /api/projects/:id/requests/:id.
struct OwnerRequestResult: Decodable, Sendable, Equatable { var request: OwnerRequest }

/// 근거를 열어 받은 기록.
enum RecordContent: Sendable, Equatable {
    case message(Message), decision(Decision), file(FileDoc), rule(OwnerRule), request(OwnerRequest), note(ProjectNote)

    /// 기록이 스스로 말하는 프로젝트. 프로젝트를 경로로 묻는 것(결정·알아 둘 것)은 비어 있다.
    var projectID: String {
        switch self {
        case .message(let value): value.projectId
        case .decision(let value): value.projectId
        case .file(let value): value.projectId
        case .request(let value): value.projectId
        case .rule, .note: ""
        }
    }
    /// 보일 것이 남아 있지 않다(지운 줄은 글이 비어 온다).
    var isBlank: Bool {
        func blank(_ texts: String...) -> Bool { texts.allSatisfy { $0.allSatisfy(\.isWhitespace) } }
        return switch self {
        case .message(let value): blank(value.title, value.body) && value.attachments.isEmpty && value.fileIds.isEmpty
        case .decision(let value): blank(value.title, value.detail)
        case .file: false
        case .rule(let value): blank(value.text)
        case .request(let value): blank(value.summary, value.quote)
        case .note(let value): blank(value.text)
        }
    }
}
