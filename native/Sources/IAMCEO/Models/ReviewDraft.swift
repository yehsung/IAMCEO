import Foundation

// 0.4.0 줄 의견의 초안과, 파일 화면이 그리는 줄. 화면은 Views/ChangesView.swift·Views/ReviewComposer.swift.

/// 줄 하나에 쓰는 중인 의견. 보내기 전에는 이 기기에만 있다(DraftStore).
struct ReviewNoteDraft: Codable, Sendable, Equatable, Identifiable {
    var id = UUID()
    var path: String
    var side: ReviewSide
    var line: Int
    var text = ""
    /// 의견을 달 때의 그 줄. 파일이 바뀌면 이 글로 줄을 다시 찾는다. 화면 밖으로 보내지 않는다.
    var code: String
    /// 파일이 바뀐 뒤 그 줄을 찾지 못했다. 보내지 않고 목록에 따로 모아 보인다.
    var lost = false
    var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// 보냈지만 결과를 아직 모르는 글. id 는 서버가 쓴 글의 id 와 같다(ReviewItemState.messageId).
struct ReviewAttempt: Codable, Sendable, Equatable {
    var id: String
    var notes: [ReviewNoteDraft]
}

/// 한 변경(프로젝트·폴더·구간)에 쓰는 중인 의견들.
struct ReviewDraft: Codable, Sendable, Equatable {
    static let noteLimit = 30, textLimit = 1000
    /// 보낼 글의 id. 답을 못 받아 다시 보내도 서버에는 한 번만 남는다. 의견을 고치면 새로 짓는다.
    var id = UUID().uuidString.lowercased()
    /// 이 줄 번호들이 맞는 변경(ChangeSet.key).
    var key: String
    /// 받는 이. nil 이면 서버가 정한다(작업본은 그 팀장, 같이 쓰는 폴더는 총괄·PM).
    var to: String? = nil
    var notes: [ReviewNoteDraft] = []
    /// 마지막으로 보낸 것. 의견이나 줄이 바뀌면 id 가 새로 지어지므로, 앞 글이 서버에 있는지는 이것으로 가른다(settle).
    var attempt: ReviewAttempt? = nil

    static func storeKey(project: String, source: String, scope: ChangeScope) -> String {
        // 구간의 값에도 구분자가 들 수 있어 길이를 함께 적는다.
        [project, source, scope.rawValue].map { "\($0.utf8.count):\($0)" }.joined(separator: "|")
    }

    var sendable: [ReviewNoteDraft] { Array(notes.filter { !$0.lost && !$0.trimmed.isEmpty }.prefix(Self.noteLimit)) }
    var lost: [ReviewNoteDraft] { notes.filter { $0.lost && !$0.trimmed.isEmpty } }
    var isFull: Bool { notes.filter { !$0.lost }.count >= Self.noteLimit }
    func note(path: String, side: ReviewSide, line: Int) -> ReviewNoteDraft? {
        notes.first { !$0.lost && $0.path == path && $0.side == side && $0.line == line }
    }

    /// 서버는 UTF-16 길이로 센다.
    static func clamped(_ text: String) -> String {
        var text = String(text.prefix(textLimit))
        while text.utf16.count > textLimit { text.removeLast() }
        return text
    }
    private mutating func touch() { id = UUID().uuidString.lowercased() }
    /// 그 줄의 의견을 고친다. 없으면 만들고, 비우면 지운다. 담지 못했으면(30개가 넘음) false.
    @discardableResult mutating func write(_ text: String, path: String, side: ReviewSide, line: Int, code: String) -> Bool {
        let text = Self.clamped(text)
        if let at = notes.firstIndex(where: { !$0.lost && $0.path == path && $0.side == side && $0.line == line }) {
            // 같은 글이면 보낼 글의 id 를 바꾸지 않는다(다시 보내도 한 번만 남게).
            guard notes[at].text != text else { return true }
            if text.isEmpty { notes.remove(at: at) } else { notes[at].text = text }
        } else if !text.isEmpty, !isFull {
            notes.append(ReviewNoteDraft(path: path, side: side, line: line, text: text, code: code))
        } else { return text.isEmpty }
        touch()
        return true
    }
    mutating func remove(_ note: UUID) { notes.removeAll { $0.id == note }; touch() }
    mutating func send(to member: String?) { guard to != member else { return }; to = member; touch() }
    /// 보낸 의견만 뺀다. 보내는 사이 고친 것과 줄을 못 찾은 것은 남긴다.
    mutating func consume(_ sent: [ReviewNoteDraft]) {
        notes.removeAll { note in sent.contains { $0.id == note.id && $0.text == note.text } }
        attempt = nil
        touch()
    }
    /// 답을 못 받은 글이 서버에 이미 있으면 그 의견을 초안에서 뺀다. 줄이 옮겨졌어도 의견의 id 로 찾는다.
    mutating func settle(_ reviews: [ReviewItemState]) {
        guard let attempt, reviews.contains(where: { $0.messageId == attempt.id }) else { return }
        consume(attempt.notes)
    }

    /// 바뀐 파일의 줄에 다시 맞춘다. rows 에 없는 경로는 목록에서 빠진 파일이다.
    mutating func relocate(key: String, rows: [String: [DiffRow]]) {
        guard self.key != key else { return }
        var taken: [ReviewNoteDraft] = []
        for index in notes.indices where !notes[index].lost {
            let line = DiffRow.locate(notes[index], in: rows[notes[index].path] ?? [])
            if let line { notes[index].line = line }
            let note = notes[index]
            // 한 줄에는 의견 하나만 보인다. 두 의견이 같은 줄로 모이면 뒤의 것은 따로 보인다.
            if line == nil || taken.contains(where: { $0.path == note.path && $0.side == note.side && $0.line == note.line }) { notes[index].lost = true } else { taken.append(note) }
        }
        self.key = key
        touch()
    }
}

/// 파일 화면의 한 줄. 바뀌지 않아 건너뛴 곳은 gap 하나로 보인다.
struct DiffRow: Sendable, Equatable, Identifiable {
    enum Content: Sendable, Equatable { case gap(Int), line(DiffLine) }
    let id: Int
    let content: Content

    /// 의견을 달 수 있는 자리. 빠진 줄은 고치기 전 파일의, 나머지는 새 파일의 줄 번호다.
    var anchor: (side: ReviewSide, line: Int)? {
        guard case .line(let line) = content else { return nil }
        switch line.t {
        case .removed: return line.o.map { (side: .old, line: $0) }
        case .added, .same: return line.n.map { (side: .new, line: $0) }
        case .unknown: return nil
        }
    }
    var text: String { if case .line(let line) = content { line.s } else { "" } }

    /// 이어 읽은 쪽(next)도 앞에 붙인다. 쪽 사이에서 나뉜 덩어리는 건너뛴 줄이 없어 그대로 이어진다.
    static func append(_ hunks: [DiffHunk], to rows: [DiffRow]) -> [DiffRow] {
        var out = rows
        // 두 파일에서 앞줄이 어디까지 갔는지. 새 파일에 줄이 없으면(지운 파일) 옛 번호로 센다.
        var new = 0, old = 0
        for row in rows {
            switch row.content {
            case .gap(let count): new += count; old += count
            case .line(let line): new = line.n ?? new; old = line.o ?? old
            }
        }
        for hunk in hunks {
            for line in hunk.lines {
                let gap = line.n.map { $0 - new - 1 } ?? line.o.map { $0 - old - 1 } ?? 0
                // 건너뛴 줄은 두 파일에서 같은 수만큼 지나간다.
                if gap > 0 { out.append(DiffRow(id: out.count, content: .gap(gap))); new += gap; old += gap }
                out.append(DiffRow(id: out.count, content: .line(line)))
                new = line.n ?? new; old = line.o ?? old
            }
        }
        return out
    }

    /// 같은 자리의 줄이 그대로면 그 자리, 아니면 같은 글이 있는 가장 가까운 줄. 괄호 하나처럼 흔한 줄은 옮기지 않는다.
    static func locate(_ note: ReviewNoteDraft, in rows: [DiffRow]) -> Int? {
        var best: Int?
        let movable = note.code.filter { $0.isLetter || $0.isNumber }.count >= 3
        for row in rows {
            guard let anchor = row.anchor, anchor.side == note.side, row.text == note.code else { continue }
            if anchor.line == note.line { return note.line }
            if movable, best.map({ abs($0 - note.line) > abs(anchor.line - note.line) }) ?? true { best = anchor.line }
        }
        return best
    }
}

/// 화면 폭보다 긴 줄을 옆으로 밀어 볼 때의 칸 수(한글은 두 칸).
enum CodeColumns {
    static func count(_ text: String) -> Int {
        text.unicodeScalars.reduce(0) { $0 + ($1.value < 0x1100 ? ($1 == "\t" ? 4 : 1) : 2) }
    }
}
