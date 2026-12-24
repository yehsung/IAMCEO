import Foundation

// 0.3.1 비서 대화 경험(.pumasi/secretary/SPEC-0.3.1.md)의 작은 모델들. 서버 shared/types.ts 와 같은 모양이다.
// - MessageMemory: 비서 글의 '기록함' 칩(Message.memory, R5).
// - DecisionPreviousAnswer: 대표가 다시 답해 바뀐 결재의 앞 답(Decision.previousAnswer, R4).
// - DecisionReanswerRequest: POST /api/decisions/:id/reanswer 몸(R4).
// - OwnerRuleWriteRequest·OwnerRuleWriteResult: POST /api/projects/:id/rules 몸과 답(R3, 결정 기록 쓰기).
// 0단계(계약)는 모양만 둔다. 화면·쓰기 함수는 각 담당이 더한다. 해석은 모두 lenient(옛 서버·어긋난 칸은 없는 것으로 읽는다).

private struct ChatModelKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 비서 글의 '기록함' 칩. ruleId 는 결정 기록 id(`r_…`), text 는 그 기록 본문. 둘 중 하나라도 없으면 칩이 아니다.
struct MessageMemory: Codable, Sendable, Equatable {
    var ruleId: String
    var text: String
}
extension MessageMemory {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        ruleId = try c.decode(String.self, forKey: ChatModelKey("ruleId"))
        text = try c.decode(String.self, forKey: ChatModelKey("text"))
    }
}

/// 대표가 '다르게 답하기'로 바꾼 결재의 앞 답(비서가 대표 말로 전한 답).
struct DecisionPreviousAnswer: Codable, Sendable, Equatable {
    var choice: String? = nil
    var note: String? = nil
    /// 늘 "secretary".
    var answeredBy = "secretary"
    var answeredAt = ""
    /// 비서가 근거로 든 대표 글.
    var sourceMessageId: String? = nil
    /// 그 대표 글의 원문 사본.
    var quote: String? = nil
    var attachments: [Attachment] = []
}
extension DecisionPreviousAnswer {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        choice = c.lenient(String.self, forKey: ChatModelKey("choice"))
        note = c.lenient(String.self, forKey: ChatModelKey("note"))
        answeredBy = c.lenient(String.self, forKey: ChatModelKey("answeredBy")) ?? "secretary"
        answeredAt = c.lenient(String.self, forKey: ChatModelKey("answeredAt")) ?? ""
        sourceMessageId = c.lenient(String.self, forKey: ChatModelKey("sourceMessageId"))
        quote = c.lenient(String.self, forKey: ChatModelKey("quote"))
        attachments = c.lenientArray(Attachment.self, forKey: ChatModelKey("attachments")) ?? []
    }
}

/// POST /api/decisions/:id/reanswer 몸. 서버는 모르는 칸·null 이 아닌 잘못된 값을 거절한다(strict). 없는 칸은 보내지 않는다.
struct DecisionReanswerRequest: Encodable, Sendable, Equatable {
    /// 그 카드의 updatedAt.
    var expectedVersion: String
    var choice: String? = nil
    var note: String? = nil
    var fileIds: [String]? = nil
    private enum CodingKeys: String, CodingKey { case expectedVersion, choice, note, fileIds }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(expectedVersion, forKey: .expectedVersion)
        try c.encodeIfPresent(choice, forKey: .choice)
        try c.encodeIfPresent(note, forKey: .note)
        if let fileIds, !fileIds.isEmpty { try c.encode(fileIds, forKey: .fileIds) }
    }
}

/// POST /api/projects/:id/rules 몸(모드가 켜진 프로젝트만). supersedes 가 있으면 그 기록을 대신한다(앱의 '고치기').
/// 서버는 z.strictObject 라 null 을 보내지 않는다(없는 칸은 빼고 보낸다).
struct OwnerRuleWriteRequest: Encodable, Sendable, Equatable {
    var text: String
    /// "rule" 또는 "decision". nil 이면 보내지 않는다.
    var kind: String? = nil
    var reason: String? = nil
    var supersedes: String? = nil
    private enum CodingKeys: String, CodingKey { case text, kind, reason, supersedes }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(text, forKey: .text)
        try c.encodeIfPresent(kind, forKey: .kind)
        try c.encodeIfPresent(reason, forKey: .reason)
        try c.encodeIfPresent(supersedes, forKey: .supersedes)
    }
}

/// POST /api/projects/:id/rules 의 201 답. replaced 는 대신한 앞 기록.
struct OwnerRuleWriteResult: Decodable, Sendable, Equatable {
    var added: OwnerRule
    var replaced: OwnerRule? = nil
    var notified = 0
    var asleep = 0
}
extension OwnerRuleWriteResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        // 남긴 기록이 없으면 이 경로의 답이 아니다.
        added = try c.decode(OwnerRule.self, forKey: ChatModelKey("added"))
        replaced = c.lenient(OwnerRule.self, forKey: ChatModelKey("replaced"))
        notified = c.lenient(Int.self, forKey: ChatModelKey("notified")) ?? 0
        asleep = c.lenient(Int.self, forKey: ChatModelKey("asleep")) ?? 0
    }
}

// MARK: - 0.4.0 대표에 대한 기억(G4 0-1)

/// 비서가 기억하는 것 하나. 모든 프로젝트의 비서가 함께 본다. quote 는 대표가 한 말 그대로다.
struct OwnerMemory: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var text = ""
    var quote = ""
    var revision = 0
    var createdAt = ""
    var updatedAt = ""
    /// 대표가 앱에서 고쳤다. 그때는 인용이 이 글의 근거가 아니다.
    var editedByOwner: Bool? = nil
    /// 기한이 있는 기억의 마지막 날(YYYY-MM-DD).
    var until: String? = nil
    /// 그날이 지났다. 비서는 더 보지 않지만 목록에는 남는다.
    var ended: Bool? = nil
}
extension OwnerMemory {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        id = try c.decode(String.self, forKey: ChatModelKey("id"))
        text = try c.decode(String.self, forKey: ChatModelKey("text"))
        quote = c.lenient(String.self, forKey: ChatModelKey("quote")) ?? ""
        revision = c.lenient(Int.self, forKey: ChatModelKey("revision")) ?? 0
        createdAt = c.lenient(String.self, forKey: ChatModelKey("createdAt")) ?? ""
        updatedAt = c.lenient(String.self, forKey: ChatModelKey("updatedAt")) ?? ""
        editedByOwner = c.lenient(Bool.self, forKey: ChatModelKey("editedByOwner"))
        until = c.lenient(String.self, forKey: ChatModelKey("until"))
        ended = c.lenient(Bool.self, forKey: ChatModelKey("ended"))
    }
}
/// GET /api/owner/memories. 새것부터.
struct OwnerMemoryList: Decodable, Sendable, Equatable {
    var enabled = true
    var limit = 12
    var memories: [OwnerMemory] = []
}
extension OwnerMemoryList {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        enabled = c.lenient(Bool.self, forKey: ChatModelKey("enabled")) ?? true
        limit = c.lenient(Int.self, forKey: ChatModelKey("limit")) ?? 12
        memories = try c.requiredLossyArray(OwnerMemory.self, forKey: ChatModelKey("memories"))
    }
}
/// PATCH·DELETE 의 답.
struct OwnerMemoryResult: Decodable, Sendable, Equatable { var memory: OwnerMemory }
struct OwnerMemoryPatchRequest: Encodable, Sendable, Equatable {
    var expectedRevision: Int
    var text: String
}
extension APIError {
    /// 409 memory_changed: 다른 곳에서 먼저 바뀐 지금의 기억.
    var changedMemory: OwnerMemory? {
        guard code == "memory_changed", let body else { return nil }
        return (try? JSONDecoder().decode(OwnerMemoryResult.self, from: body))?.memory
    }
}

enum OwnerMemoryChange: String, SafeStringEnum { case added, updated, removed, unknown }
/// 비서 글의 표시(Message.ownerMemory). 지운 기억에는 글이 없다.
struct MessageOwnerMemory: Codable, Sendable, Equatable {
    var id = ""
    var change = OwnerMemoryChange.unknown
    var text: String? = nil
    /// "project" 면 대표에 대한 것이 아니라 이 프로젝트에서 알아 둘 것이다(id 는 ProjectNote).
    var about: String? = nil
    var isProjectNote: Bool { about == "project" }
}
extension MessageOwnerMemory {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ChatModelKey.self)
        id = try c.decode(String.self, forKey: ChatModelKey("id"))
        change = try c.decode(OwnerMemoryChange.self, forKey: ChatModelKey("change"))
        text = c.lenient(String.self, forKey: ChatModelKey("text"))
        about = c.lenient(String.self, forKey: ChatModelKey("about"))
    }
}
