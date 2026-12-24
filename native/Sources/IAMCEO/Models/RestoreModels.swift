import Foundation

// 0.4.0 되돌리기의 모델. 서버 shared/v040.ts 의 CheckpointItem·RestorePlan·RestoreResult 와 같은 모양이다.

private struct RestoreKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 되돌리지 못하거나 그대로 두는 이유.
enum RestoreWhy: String, SafeStringEnum {
    case together, large, missing, folder, link, converted, expired, unknown
    case changedLater = "changed_later"
}
struct CheckpointItem: Decodable, Sendable, Equatable, Identifiable {
    var id = ""
    var label = ""
    var startedAt = ""
    var endedAt = ""
    var files = 0
    var canRestore = false
    var why: RestoreWhy? = nil
    /// 저장하지 못한 이유를 서버가 따로 알릴 때의 글(저장 공간 부족).
    var note: String? = nil
}
extension CheckpointItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: RestoreKey.self)
        id = try c.decode(String.self, forKey: RestoreKey("id"))
        label = c.lenient(String.self, forKey: RestoreKey("label")) ?? ""
        startedAt = c.lenient(String.self, forKey: RestoreKey("startedAt")) ?? ""
        endedAt = c.lenient(String.self, forKey: RestoreKey("endedAt")) ?? ""
        files = c.lenient(Int.self, forKey: RestoreKey("files")) ?? 0
        canRestore = c.lenient(Bool.self, forKey: RestoreKey("canRestore")) ?? false
        why = c.lenient(RestoreWhy.self, forKey: RestoreKey("why"))
        note = c.lenient(String.self, forKey: RestoreKey("note"))
    }
}
struct RestoreKeep: Decodable, Sendable, Equatable {
    var path: String
    var why: RestoreWhy
}
/// GET /api/checkpoints/:id/plan. 되돌리기 전에 대표에게 보이는 목록이라 한 칸이라도 읽지 못하면 실패한다.
struct RestorePlan: Decodable, Sendable, Equatable {
    var key: String
    var restore: [ChangeFile]
    var keep: [RestoreKeep]
    /// 이미 기준 브랜치에 들어갔는가, 커밋했는가.
    var merged: Bool
    var committed: Bool
    /// 지금 이 폴더에서 일하는 팀장.
    var busy: [String]
}
/// POST /api/checkpoints/:id/restore 와 POST /api/restores/:id/undo 의 답.
struct RestoreResult: Decodable, Sendable, Equatable {
    var id: String
    var restored: Int
    var canUndo: Bool
}
/// 되돌리기 몸. id 는 다시 보내도 한 번만 하게 하는 값, key 는 본 계획의 값이다.
struct RestoreRequest: Encodable, Sendable, Equatable {
    var id: String
    var key: String
}
