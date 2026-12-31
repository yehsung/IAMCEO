import Foundation
import Observation

// 0.3.5 요청 항목(시키신 일의 목록과 보내신 글과의 비교)의 모델. 서버 shared/types.ts 의 RequestItemsResult·RequestItem·RequestTextCheck 와 같은 모양이다.
// 모두 lenient: 항목은 id 와 이름이 없으면 그 항목만 버리고, 나머지 칸은 모양이 어긋나면 없는 것으로 읽는다. 옛 서버는 이 칸들이 없다.

private struct ItemKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// OwnerRequest.itemCounts. done 은 했음·답함, notDone 은 못 함, open 은 아직.
struct RequestItemCounts: Codable, Sendable, Equatable {
    var total = 0
    var done = 0
    var notDone = 0
    var open = 0
}
extension RequestItemCounts {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        // 전체 수가 없으면 셈이 아니다.
        total = try c.decode(Int.self, forKey: ItemKey("total"))
        done = c.lenient(Int.self, forKey: ItemKey("done")) ?? 0
        notDone = c.lenient(Int.self, forKey: ItemKey("notDone")) ?? 0
        open = c.lenient(Int.self, forKey: ItemKey("open")) ?? 0
    }
}

/// OwnerRequest.notDoneItems 의 하나.
struct RequestNotDoneItem: Codable, Sendable, Equatable {
    var text = ""
    var note = ""
}
extension RequestNotDoneItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        text = c.lenient(String.self, forKey: ItemKey("text")) ?? ""
        note = c.lenient(String.self, forKey: ItemKey("note")) ?? ""
    }
}

/// Decision.textCheck. compared 가 false 면 견주지 못했다(화면은 아무 말도 하지 않는다).
struct DecisionTextCheck: Codable, Sendable, Equatable {
    var diffs = 0
    var compared = false
    /// 있으면 '보기'가 그 요청의 항목 목록을 연다.
    var requestId: String? = nil
}
extension DecisionTextCheck {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        diffs = c.lenient(Int.self, forKey: ItemKey("diffs")) ?? 0
        compared = c.lenient(Bool.self, forKey: ItemKey("compared")) ?? false
        requestId = c.lenient(String.self, forKey: ItemKey("requestId"))
    }
}

/// 항목의 상태. 서버가 새 상태를 더하면 unknown(화면은 '아직'으로 다룬다: 끝났다고 말하지 않는다).
enum RequestItemState: String, SafeStringEnum {
    case open, done, answered
    case notDone = "not_done"
    case unknown

    var isDone: Bool { self == .done || self == .answered }
}

/// 시키신 일 하나.
struct RequestItem: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var n = 0
    /// 짧은 이름.
    var text = ""
    /// 하신 말(원문에서 자른 것). 첨부 항목은 nil.
    var quote: String? = nil
    var attachmentId: String? = nil
    /// 'message'(대표 글) 또는 'decision_note'(결재에 쓴 메모).
    var sourceKind = ""
    var sourceId = ""
    var state: RequestItemState = .unknown
    /// 못 한 까닭이나 답.
    var note: String? = nil
    /// 어디를 보면 되는지(자료 id·주소·커밋·화면 이름).
    var ref: String? = nil
    var refFileId: String? = nil
    /// 누가 채웠나('worker'·'pm'·'server').
    var via: String? = nil
    var members: [String] = []
}
extension RequestItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        id = try c.decode(String.self, forKey: ItemKey("id"))
        text = try c.decode(String.self, forKey: ItemKey("text"))
        state = c.lenient(RequestItemState.self, forKey: ItemKey("state")) ?? .unknown
        n = c.lenient(Int.self, forKey: ItemKey("n")) ?? 0
        quote = c.lenient(String.self, forKey: ItemKey("quote"))
        attachmentId = c.lenient(String.self, forKey: ItemKey("attachmentId"))
        sourceKind = c.lenient(String.self, forKey: ItemKey("sourceKind")) ?? ""
        sourceId = c.lenient(String.self, forKey: ItemKey("sourceId")) ?? ""
        note = c.lenient(String.self, forKey: ItemKey("note"))
        ref = c.lenient(String.self, forKey: ItemKey("ref"))
        refFileId = c.lenient(String.self, forKey: ItemKey("refFileId"))
        via = c.lenient(String.self, forKey: ItemKey("via"))
        members = c.lenientArray(String.self, forKey: ItemKey("members")) ?? []
    }

    /// 원문으로 가기. 모르는 자리면 nil(단추를 그리지 않는다).
    enum Source: Equatable { case message(String), decision(String) }
    var source: Source? {
        guard !sourceId.isEmpty else { return nil }
        switch sourceKind {
        case "message": return .message(sourceId)
        case "decision_note": return .decision(sourceId)
        default: return nil
        }
    }
}

/// 시킨 말이 아니라고 본 부분('넘어간 말').
struct RequestSkippedWords: Codable, Sendable, Equatable {
    var quote = ""
    var note: String? = nil
}
extension RequestSkippedWords {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        quote = try c.decode(String.self, forKey: ItemKey("quote"))
        note = c.lenient(String.self, forKey: ItemKey("note"))
    }
}

/// 대표가 그대로 쓰라고 준 글 하나와 결과를 견준 것.
struct RequestTextCheck: Codable, Sendable, Equatable {
    /// 모르는 값은 notCompared 로 읽는다: 견주지 못한 것을 '같아요'라고 쓰지 않는다.
    enum Compared: String, SafeStringEnum {
        case same, different
        case unknown = "not_compared"
    }
    struct Diff: Codable, Sendable, Equatable {
        /// 보내신 글. nil 이면 보내신 글에 없던 문장이다.
        var was: String? = nil
        /// 지금 글. nil 이면 빠졌다.
        var now: String? = nil
        var page: Int? = nil
        /// 바꾸라고 하신 말. 있으면 시키신 대로 바뀐 곳이다.
        var ownerWords: String? = nil
    }
    var keepId = ""
    var fileId: String? = nil
    var fileName: String? = nil
    var compared: Compared = .unknown
    var reason: String? = nil
    var diffs: [Diff] = []
}
extension RequestTextCheck.Diff {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        was = c.lenient(String.self, forKey: ItemKey("was"))
        now = c.lenient(String.self, forKey: ItemKey("now"))
        page = c.lenient(Int.self, forKey: ItemKey("page"))
        ownerWords = c.lenient(String.self, forKey: ItemKey("ownerWords"))
    }
}
extension RequestTextCheck {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        keepId = c.lenient(String.self, forKey: ItemKey("keepId")) ?? ""
        fileId = c.lenient(String.self, forKey: ItemKey("fileId"))
        fileName = c.lenient(String.self, forKey: ItemKey("fileName"))
        compared = c.lenient(Compared.self, forKey: ItemKey("compared")) ?? .unknown
        reason = c.lenient(String.self, forKey: ItemKey("reason"))
        // 앞뒤 글이 다 없는 것은 보일 것이 없다.
        diffs = (c.lenientArray(Diff.self, forKey: ItemKey("diffs")) ?? []).filter { $0.was != nil || $0.now != nil }
    }
    /// 시키지 않았는데 다른 곳의 수.
    var unasked: Int { diffs.filter { ($0.ownerWords ?? "").isEmpty }.count }
}

/// GET /api/projects/:id/requests/:requestId/items.
struct RequestItemsResult: Codable, Sendable, Equatable {
    var items: [RequestItem] = []
    var skipped: [RequestSkippedWords] = []
    var texts: [RequestTextCheck] = []
}
extension RequestItemsResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ItemKey.self)
        // 항목 목록이 없으면 이 경로의 답이 아니다.
        items = try c.requiredLossyArray(RequestItem.self, forKey: ItemKey("items")).sorted { $0.n < $1.n }
        skipped = c.lenientArray(RequestSkippedWords.self, forKey: ItemKey("skipped")) ?? []
        texts = c.lenientArray(RequestTextCheck.self, forKey: ItemKey("texts")) ?? []
    }
    var doneCount: Int { items.filter(\.state.isDone).count }
}

// MARK: - 요청 카드의 줄(문구 없음)

/// 요청 카드에 더하는 한 줄. 겹쳐도 하나만: 다른 곳 → 못 한 것 → 남은 것.
enum RequestItemsLine: Equatable {
    case differs(Int)
    case notDone(count: Int, notes: [String])
    case left(names: [String], more: Int)
}

extension OwnerRequest {
    /// '4가지 중 3 끝'의 셈. 항목이 하나뿐이면 없다(지금 모습 그대로).
    var shownItemCounts: RequestItemCounts? { itemCounts.flatMap { $0.total > 1 ? $0 : nil } }

    var itemsLine: RequestItemsLine? {
        guard stage != .dropped else { return nil }
        if let textDiffs, textDiffs > 0 { return .differs(textDiffs) }
        guard let counts = itemCounts else { return nil }
        if counts.notDone > 0 {
            return .notDone(count: counts.notDone, notes: notDoneItems.map { ($0.note.isEmpty ? $0.text : $0.note).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        }
        // 아직 하나도 끝나지 않았으면 남은 것은 전부다. 그때는 셈만 보인다.
        if counts.total > 1, counts.open > 0, counts.done > 0, !openItemNames.isEmpty {
            return .left(names: openItemNames, more: max(0, counts.open - openItemNames.count))
        }
        return nil
    }

    /// 항목 목록을 열 수 있는가(서버가 이 요청의 셈이나 다른 곳을 실었다).
    var hasItemList: Bool { itemCounts != nil || (textDiffs ?? 0) > 0 }

    /// 항목 칸을 뺀 요청(항목을 모르는 서버에서는 0.3.4 와 똑같이 그린다).
    var withoutItems: OwnerRequest {
        var copy = self
        copy.itemCounts = nil; copy.openItemNames = []; copy.notDoneItems = []; copy.textDiffs = nil
        copy.tasks = nil; copy.tasksRest = 0; copy.looseBlocks = []
        return copy
    }
}

/// 요청 하나의 항목 목록을 읽는다. 다시 읽는 동안과 실패했을 때 마지막 목록은 그대로 둔다. 목록을 그리는 화면마다 하나씩 갖는다.
@MainActor @Observable final class RequestItemsPanel {
    private(set) var result: RequestItemsResult?
    private(set) var error: String?
    private(set) var loading = false
    @ObservationIgnored private var token = 0
    @ObservationIgnored private var owner: String?

    func load(_ api: APIClient, projectID: String, requestID: String) async {
        token &+= 1
        let mine = token, next = "\(ObjectIdentifier(api).hashValue)|\(projectID)|\(requestID)"
        if owner != next { owner = next; result = nil; error = nil }
        loading = true
        defer { if mine == token { loading = false } }
        do {
            let value: RequestItemsResult = try await api.request(
                "/api/projects/\(APIClient.segment(projectID))/requests/\(APIClient.segment(requestID))/items")
            guard mine == token else { return }
            if value != result { result = value }
            error = nil
        } catch let failure where RequestBoardPanel.isCancellation(failure) {
            // 취소는 오류가 아니다.
        } catch {
            guard mine == token else { return }
            if let failure = error as? APIError, !failure.message.isEmpty { self.error = failure.localizedDescription }
            else { self.error = String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
        }
    }
}
