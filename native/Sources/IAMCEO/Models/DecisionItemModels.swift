import Foundation

// 0.3.5 목록 결재: 카드 한 장에 담긴 여러 항목(서버 shared/types.ts 의 DecisionItem)과, 보내기 전까지 고른 것(DecisionItemPicks).
// 화면은 Views/DecisionItemsView.swift. 옛 서버는 항목을 보내지 않으므로 그때는 보통 결재의 길로만 간다.

private struct DecisionItemKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

struct DecisionItem: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var title = ""
    var desc: String? = nil
    var options: [DecisionOption] = []
    var rec: String? = nil
    var recReason: String? = nil
    /// 되돌릴 수 없는 일(배포·삭제·돈). '추천대로 모두 고르기'가 건너뛴다.
    var irreversible = false
    var answer: DecisionItemAnswer? = nil
    /// 전달하지 못해 다시 열린 항목의 직전 답.
    var last: DecisionItemPick? = nil
}
extension DecisionItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: DecisionItemKey.self)
        id = try c.decode(String.self, forKey: DecisionItemKey("id"))
        title = try c.decode(String.self, forKey: DecisionItemKey("title"))
        desc = c.lenient(String.self, forKey: DecisionItemKey("desc"))
        options = try c.decode([DecisionOption].self, forKey: DecisionItemKey("options"))
        rec = c.lenient(String.self, forKey: DecisionItemKey("rec"))
        recReason = c.lenient(String.self, forKey: DecisionItemKey("recReason"))
        irreversible = c.lenient(Bool.self, forKey: DecisionItemKey("irreversible")) ?? false
        answer = c.lenient(DecisionItemAnswer.self, forKey: DecisionItemKey("answer"))
        last = c.lenient(DecisionItemPick.self, forKey: DecisionItemKey("last"))
    }

    func option(_ key: String?) -> DecisionOption? { options.first { $0.k == key } }
    /// '추천대로 모두 고르기'가 골라도 되는가(서버 server/decision-items.ts takesRec 와 같다).
    var takesRecommendation: Bool { !irreversible && option(rec).map { !$0.needsNote } == true }
    /// 비서가 대표 말로 답했고, 서버가 준 '바꿀 수 있는 마지막 때'가 아직 오지 않았다(보통 결재의 Decision.canReanswer 와 같다).
    func canReanswer(now: Date = Date()) -> Bool {
        guard answer?.answeredBy == "secretary", let until = parseISODate(answer?.reanswerableUntil) else { return false }
        return until > now
    }
    /// 답한 것 한 줄: 선택지 이름과 메모.
    var answerText: String? {
        guard let answer else { return nil }
        let note = answer.note.map(plainOneLine).flatMap { $0.isEmpty ? nil : $0 }
        return [option(answer.choice)?.label, note].compactMap { $0 }.joined(separator: " · ")
    }
}

extension DecisionItem {
    /// 대화 안 카드의 한 줄에 붙이는 것: 답했으면 답, 아니면 추천.
    var outline: String? {
        if let answerText { return String(localized: "답함: \(answerText)") }
        return option(rec).map { String(localized: "추천: \(plainOneLine($0.label))") }
    }
}

struct DecisionItemAnswer: Codable, Sendable, Equatable {
    var choice: String? = nil
    var note: String? = nil
    var at: String? = nil
    var answeredBy: String? = nil
    var quote: String? = nil
    /// 서버가 읽을 때 셈해 싣는다. 옛 서버에는 없다(그때는 바꿀 수 없다).
    var reanswerableUntil: String? = nil
}

/// 고른 선택지와 메모. 보내기 전에는 이 기기에만 있다.
struct DecisionItemPick: Codable, Sendable, Equatable {
    var choice: String? = nil
    var note: String? = nil
    var trimmedNote: String? {
        let text = (note ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }
    var isEmpty: Bool { choice == nil && (note ?? "").isEmpty }
}

/// AnswerReq.items 의 하나.
struct DecisionItemReply: Encodable, Sendable, Equatable {
    var id: String
    var choice: String?
    var note: String?
}

/// 항목별로 고르는 중인 것. 고르기만 해서는 아무것도 보내지 않고, '보내기'가 replies 를 한 번에 보낸다. 남은 항목은 카드에 남는다.
/// 메모 초안(DraftStore.memo)과 같은 자리에 글로 적어 두어 앱을 닫았다 열어도 남는다.
struct DecisionItemPicks: Equatable {
    /// 아직 답하지 않은 항목.
    let open: [DecisionItem]
    /// 고를 수 있는 항목: 답하지 않은 것과, 대표가 '다르게 답하기'를 눌러 고치는 중인 비서의 답.
    private let editable: [DecisionItem]
    private(set) var picks: [String: DecisionItemPick]

    static func draftKey(_ decisionID: String) -> String { "\(decisionID)#items" }

    /// changing 은 '다르게 답하기'를 누른 항목들. 누르기 전에 적어 둔 것이 비서의 답을 덮지 않게, 그 밖의 답한 항목은 초안이 있어도 버린다.
    /// stored 가 없으면(처음 봄) 전달하지 못한 직전 답으로 채운다. 그사이 답한 항목이나 없는 선택지는 버린다.
    init(items: [DecisionItem], stored: String?, changing: Set<String> = []) {
        open = items.filter { $0.answer == nil }
        editable = items.filter { $0.answer == nil || changing.contains($0.id) && $0.canReanswer() }
        let saved = stored.map { (try? JSONDecoder().decode([String: DecisionItemPick].self, from: Data($0.utf8))) ?? [:] }
        picks = [:]
        for item in editable {
            guard var pick = saved == nil ? item.last : saved?[item.id] else { continue }
            if item.option(pick.choice) == nil { pick.choice = nil }
            if !pick.isEmpty { picks[item.id] = pick }
        }
    }

    /// 초안 자리에 적을 글. 고른 것이 없으면 빈 글.
    var stored: String {
        guard !picks.isEmpty else { return "" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(picks)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    func pick(_ id: String) -> DecisionItemPick { picks[id] ?? DecisionItemPick() }
    /// 고른 것을 다시 누르면 지운다.
    mutating func choose(_ key: String, for id: String) {
        var pick = pick(id)
        pick.choice = pick.choice == key ? nil : key
        picks[id] = pick.isEmpty ? nil : pick
    }
    mutating func clear(_ id: String) { picks[id] = nil }
    mutating func setNote(_ note: String, for id: String) {
        var pick = pick(id)
        pick.note = note.isEmpty ? nil : note
        picks[id] = pick.isEmpty ? nil : pick
    }

    /// 되돌릴 수 없는 항목과 추천에 메모가 필요한 항목은 두고, 아직 손대지 않은 항목만 추천으로 채운다.
    private var recommendable: [DecisionItem] { open.filter { $0.takesRecommendation && picks[$0.id] == nil } }
    var canTakeRecommendations: Bool { !recommendable.isEmpty }
    /// 아직 답하지 않은 항목 가운데 추천으로 채울 수 있는 것이 있다(이미 골랐어도).
    var offersRecommendations: Bool { open.contains(where: \.takesRecommendation) }
    mutating func takeRecommendations() {
        for item in recommendable { picks[item.id] = DecisionItemPick(choice: item.rec) }
    }
    /// 추천으로 채울 수 없어 직접 골라야 하는, 아직 고르지 않은 항목이 남았다.
    var leavesIrreversible: Bool { open.contains { $0.irreversible && picks[$0.id] == nil } }

    /// 고른 선택지에 메모가 꼭 필요한데 비었다(그 항목은 보내지 않는다).
    func noteMissing(_ item: DecisionItem) -> Bool {
        let pick = pick(item.id)
        return item.option(pick.choice)?.needsNote == true && pick.trimmedNote == nil
    }
    var hasNoteMissing: Bool { editable.contains(where: noteMissing) }

    /// 지금 보낼 수 있는 답(카드의 순서대로).
    var replies: [DecisionItemReply] {
        editable.compactMap { item in
            let pick = pick(item.id)
            guard pick.choice != nil || pick.trimmedNote != nil, !noteMissing(item) else { return nil }
            // 고치려다 앞 답과 똑같이 고른 항목은 보낼 것이 없다.
            if let answer = item.answer, answer.choice == pick.choice, DecisionItemPick(note: answer.note).trimmedNote == pick.trimmedNote { return nil }
            return DecisionItemReply(id: item.id, choice: pick.choice, note: pick.trimmedNote)
        }
    }
    /// '보내기 n/전체'의 전체. 고치는 항목도 센다.
    var total: Int { editable.count }
    var nothingToSend: Bool { editable.isEmpty }
    /// 지금 보내면 답하지 않은 항목이 남지 않는다.
    var closes: Bool { !open.isEmpty && Set(open.map(\.id)).isSubset(of: replies.map(\.id)) }
    /// 보낸 답을 고르던 것에서 뺀다. 보내는 사이 고친 항목은 남긴다.
    mutating func remove(_ sent: [DecisionItemReply]) {
        for reply in sent where pick(reply.id).choice == reply.choice && pick(reply.id).trimmedNote == reply.note { picks[reply.id] = nil }
    }
}

extension Decision {
    var hasItems: Bool { !items.isEmpty }
    /// 화면에 보일 배경 글. 항목을 줄로 그리는 카드는 서버가 옛 앱용으로 붙인 번호 목록을 빼고 보인다.
    var shownDetail: String { hasItems ? itemsLead ?? "" : detail }
    var answeredItemCount: Int { items.filter { $0.answer != nil }.count }
    /// 비서가 옮긴 답 가운데 대표가 아직 바꿀 수 있는 것이 있다. 다 답한 카드도 그동안은 고르는 자리를 연다.
    var hasReanswerableItem: Bool { status != "closed" && items.contains { $0.canReanswer() } }
    /// 보낸 답이 그 카드에 적혔는가(메모는 서버가 다듬을 수 있어 고른 것만 견준다).
    func recorded(_ replies: [DecisionItemReply]) -> Bool {
        replies.allSatisfy { reply in items.contains { $0.id == reply.id && $0.answer != nil && $0.answer?.choice == reply.choice } }
    }
}
