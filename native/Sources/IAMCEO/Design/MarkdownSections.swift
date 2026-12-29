import Foundation

/// 0.5.0: 제목으로 여러 항목이 나뉜 긴 글(비서의 결과 보고). 대화에서는 앞 요약과 항목 이름만 보이고, 항목을 누르면 그 글을 연다.
/// 글을 빼거나 줄이지 않는다. 사라지는 것은 항목 사이의 구분선뿐이고, 원문은 '전체 보기'와 복사에 그대로 있다.
struct MarkdownSections: Equatable, Sendable {
    struct Item: Equatable, Sendable {
        /// 줄에 보일 이름(꾸밈 표시를 뗀 한 줄).
        let name: String
        /// 적힌 그대로의 이름. 링크가 든 이름은 시트에서 이것으로 보여 누를 수 있게 한다.
        let title: String
        let body: String
        /// 이름 아래에 미리 보일 첫 문장. 글이 표나 코드로만 되어 있으면 빈 글.
        let excerpt: String
        var linked: Bool { title.contains("](") }
    }
    /// 첫 항목 앞의 글. 없으면 빈 글.
    let lead: String
    let items: [Item]
    /// 마지막 항목 뒤에 붙은 맺음말이나 질문. 시트 안에 숨으면 답할 것이 있는 줄 모르므로 항목 밖에 둔다.
    let outro: String

    /// 항목의 글이 모두 합쳐 이 줄 수(휴대폰 말풍선의 어림)보다 적으면 나누지 않는다. 짧은 글은 그대로 읽는 편이 빠르다.
    static let shortLines = 10
    /// 휴대폰 말풍선 한 줄에 드는 글자(어림).
    static let lineLength = 22
    /// 굵은 줄이 이보다 길면 이름이 아니라 강조한 문장이다.
    static let boldNameLimit = 60
    /// 굵은 줄의 단계. 진짜 제목(#)이 하나도 되풀이되지 않을 때만 쓴다.
    private static let boldLevel = 7

    /// 나눌 수 없으면 nil. 화면은 이것 대신 기억해 둔 것(MarkdownSectionsCache)을 읽는다.
    static func split(_ text: String) -> MarkdownSections? {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let marks = headings(in: lines)
        guard let level = [1, 2, 3, boldLevel].first(where: { level in marks.filter { $0.level == level }.count >= 2 }),
              let start = marks.firstIndex(where: { $0.level == level }) else { return nil }
        // 이 단계와 그보다 큰 제목이 경계다. 작은 제목과 굵은 줄은 항목 안의 글이다.
        let bounds = marks[start...].filter { $0.level <= level }
        func content(_ index: Int) -> [String] {
            trimmed(Array(lines[(bounds[index].line + 1)..<(index + 1 < bounds.count ? bounds[index + 1].line : lines.count)]))
        }
        // 첫 제목 바로 아래에 글이 없으면 글 전체의 이름이다('## 결과' 다음에 바로 '## 첫째').
        let first = content(0).isEmpty ? 1 : 0
        guard bounds.count - first >= 2 else { return nil }
        let lead = trimmed(Array(lines[..<bounds[first].line]))
        var bodies = (first..<bounds.count).map(content)
        // 한 줄짜리 항목이 여럿인 글도 그대로 둔다. 눌러서 한 줄을 읽게 하지 않는다.
        guard bodies.allSatisfy({ !$0.isEmpty }), bodies.joined().reduce(0, { $0 + rows($1) }) >= max(shortLines, bodies.count * 2) else { return nil }
        let (last, outro) = closing(bodies.removeLast())
        bodies.append(last)
        let items = zip(bounds[first...], bodies).map { Item(name: $0.name, title: $0.title, body: $1.joined(separator: "\n"), excerpt: excerpt($1)) }
        return MarkdownSections(lead: lead.joined(separator: "\n"), items: items, outro: outro.joined(separator: "\n"))
    }

    private struct Heading { let line: Int, level: Int, name: String, title: String }

    /// 이름으로 쓸 줄. 코드·표·인용 안의 # 과 굵은 글은 보지 않는다(`MarkdownBlock.parse` 와 같은 규칙).
    private static func headings(in lines: [String]) -> [Heading] {
        var found: [Heading] = []
        var code = false, index = 0
        while index < lines.count {
            let raw = lines[index], line = raw.trimmingCharacters(in: .whitespaces)
            defer { index += 1 }
            if fences(line) { code.toggle(); continue }
            if code || line.isEmpty || line.hasPrefix(">") { continue }
            if index + 1 < lines.count, MarkdownBlock.startsTable(line, lines[index + 1]) {
                index += 1
                while index + 1 < lines.count, !lines[index + 1].allSatisfy(\.isWhitespace), lines[index + 1].contains("|") { index += 1 }
                continue
            }
            if case .heading(let level, let title)? = MarkdownBlock.heading(line) {
                let name = name(title)
                if level <= 3, !name.isEmpty { found.append(Heading(line: index, level: level, name: name, title: title)) }
            } else if !raw.hasPrefix("  "), !raw.hasPrefix("\t"), let bold = boldLine(line) {
                found.append(Heading(line: index, level: boldLevel, name: bold.name, title: bold.title))
            }
        }
        // 코드가 닫히지 않은 채 끝났다. 어디까지가 코드인지 모르므로 나누지 않는다.
        return code ? [] : found
    }
    private static func fences(_ line: String) -> Bool { line.hasPrefix("```") || line.hasPrefix("~~~") }

    /// 줄 전체가 굵은 글 하나일 때 그 이름. 문장으로 끝나거나 긴 줄은 이름이 아니다.
    private static func boldLine(_ line: String) -> (name: String, title: String)? {
        for mark in ["**", "__"] where line.hasPrefix(mark) {
            var text = line
            if text.hasSuffix(":") || text.hasSuffix("：") { text.removeLast() }
            guard text.hasSuffix(mark), text.count > mark.count * 2 else { return nil }
            let inner = String(text.dropFirst(mark.count).dropLast(mark.count))
            let name = name(inner)
            guard !inner.contains(mark), !name.isEmpty, name.count <= boldNameLimit, name.contains(where: { $0.isLetter || $0.isNumber }),
                  let end = name.last, !".!?。！？…".contains(end) else { return nil }
            return (name, inner)
        }
        return nil
    }
    /// 꾸밈 표시를 떼고, 링크는 보이는 글만 남긴다(말풍선이 제목을 그리는 것과 같은 해석).
    private static func name(_ title: String) -> String {
        var name = String(markdownInline(plainOneLine(title)).characters).trimmingCharacters(in: .whitespaces)
        while name.hasSuffix(":") || name.hasSuffix("：") { name = String(name.dropLast()).trimmingCharacters(in: .whitespaces) }
        return name
    }

    /// 항목의 첫 문장. 작은 제목, 표, 코드, 구분선은 건너뛰고 목록이면 첫 줄의 글만 읽는다.
    private static func excerpt(_ body: [String]) -> String {
        var code = false
        for (index, raw) in body.enumerated() {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if fences(line) { code.toggle(); continue }
            if code || line.isEmpty || line.hasPrefix("|") || MarkdownBlock.isRule(line) || MarkdownBlock.heading(line) != nil { continue }
            if index + 1 < body.count, MarkdownBlock.startsTable(line, body[index + 1]) { return "" }
            let text = name(MarkdownBlock.listItem(raw)?.text ?? (line.hasPrefix(">") ? String(line.drop { $0 == ">" || $0 == " " }) : line))
            if !text.isEmpty { return firstSentence(text) }
        }
        return ""
    }
    /// 문장 부호 뒤가 빈칸일 때만 끊는다. '1.5배'나 '2. 둘째'의 점은 문장의 끝이 아니다.
    static func firstSentence(_ text: String) -> String {
        var previous: Character = " "
        for index in text.indices {
            let next = text.index(after: index)
            guard next < text.endIndex else { break }
            if ".?!。？！".contains(text[index]), text[next] == " " || "。？！".contains(text[index]), !previous.isNumber, text.distance(from: text.startIndex, to: index) >= 6 {
                return String(text[...index])
            }
            previous = text[index]
        }
        return text
    }

    /// 앞뒤의 빈 줄과 구분선을 뗀다.
    private static func trimmed(_ lines: [String]) -> [String] {
        func bare(_ line: String) -> Bool {
            let line = line.trimmingCharacters(in: .whitespaces)
            return line.isEmpty || MarkdownBlock.isRule(line)
        }
        guard let start = lines.firstIndex(where: { !bare($0) }), let end = lines.lastIndex(where: { !bare($0) }) else { return [] }
        return Array(lines[start...end])
    }
    private static func rows(_ line: String) -> Int {
        let count = line.trimmingCharacters(in: .whitespaces).count
        return count == 0 ? 0 : (count - 1) / lineLength + 1
    }

    /// 마지막 항목에서 맺음말을 뗀다: 구분선 뒤의 짧은 글, 또는 대표에게 묻거나 부탁하는 마지막 문단.
    private static func closing(_ body: [String]) -> (body: [String], outro: [String]) {
        var code = false, rule: Int?, blank: Int?
        for (index, raw) in body.enumerated() {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if fences(line) { code.toggle() }
            guard !code else { continue }
            if line.isEmpty { blank = index } else if MarkdownBlock.isRule(line) { rule = index }
        }
        func cut(_ index: Int) -> (body: [String], outro: [String]) { (trimmed(Array(body[..<index])), trimmed(Array(body[(index + 1)...]))) }
        if let rule {
            let parts = cut(rule)
            if !parts.body.isEmpty, parts.outro.reduce(0, { $0 + rows($1) }) <= 6 { return parts }
        }
        if let blank {
            let parts = cut(blank)
            let plain = parts.outro.allSatisfy { raw in
                let line = raw.trimmingCharacters(in: .whitespaces)
                return !fences(line) && !line.hasPrefix(">") && !line.contains("|") && !raw.hasPrefix("  ") && !raw.hasPrefix("\t")
                    && MarkdownBlock.heading(line) == nil && MarkdownBlock.listItem(raw) == nil
            }
            if plain, !parts.body.isEmpty, asks(parts.outro.last ?? "") { return parts }
        }
        return (body, [])
    }
    private static func asks(_ line: String) -> Bool {
        let line = plainOneLine(line)
        return ["?", "？", "주세요", "주세요."].contains { line.hasSuffix($0) }
    }
}

/// 같은 글을 다시 나누지 않게 기억한다(`MarkdownBlockCache` 와 같은 방식). 나눌 수 없다는 것도 기억한다.
enum MarkdownSectionsCache {
    private final class Box { let sections: MarkdownSections?; init(_ sections: MarkdownSections?) { self.sections = sections } }
    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.countLimit = 400
        cache.totalCostLimit = 8_000_000
        return cache
    }()
    static func sections(_ text: String) -> MarkdownSections? {
        // 짧은 글이 대부분이다. 나눌 수 없는 길이면 찾아보지도 않는다.
        guard text.utf8.count > MarkdownSections.shortLines * 4, text.contains("#") || text.contains("**") || text.contains("__") else { return nil }
        let key = text as NSString
        if let hit = cache.object(forKey: key) { return hit.sections }
        let made = MarkdownSections.split(text)
        cache.setObject(Box(made), forKey: key, cost: key.length)
        return made
    }
}
