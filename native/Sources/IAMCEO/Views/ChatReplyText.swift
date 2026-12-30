import Foundation

/// 0.5.1: 답장의 원글 한 줄. 서버가 읽을 때 만드는 요약(server/message-quote.ts summaryOf, server/push/preview.ts plainMarkdown·clip)과 같은 규칙이다.
/// 띠와 보내는 중 말풍선은 이것으로 그리고, 접수되면 서버의 글로 바뀐다. 다르면 그 순간 말풍선의 글이 바뀌어 보인다.
/// 한쪽을 고치면 다른 쪽도 고친다. 같은 글과 답이 tests/message-reply.test.ts 와 ChatReplyTests 에 있다.
enum ChatReplyText {
    static func preview(title: String, body: String, mine: Bool, choices: Bool = false) -> String {
        let head = trimmed(mine ? title : withoutAutoMark(title))
        var said = head
        if said.isEmpty {
            said = String(String.UnicodeScalarView(body.unicodeScalars.prefix(2_000)))
            if choices { said = withoutChoicesLine(said) }
            // '이 항목으로 대화'로 보낸 내 글은 인용 뒤에 쓴 말이 그 글이다.
            if mine { said = replace(said, #"\A> [^\n]*\n[^\S\n]*\n(?=[\s\S]*\S)"#, "") } else { said = withoutAutoMark(said) }
        }
        let text = replace(plain(said), #"\A· "#, "")
        // 표나 코드뿐인 글도 빈 줄로 두지 않는다.
        return clipped(text.isEmpty ? oneLine(said) : text)
    }

    /// 화면에 보이는 글자로 센다. 되도록 낱말 사이에서 자르고, 남은 쉼표 따위는 뺀다.
    static func clipped(_ text: String, limit: Int = 80) -> String {
        guard text.count > limit else { return text }
        var cut = String(text.prefix(limit - 1))
        if let space = cut.lastIndex(of: " "), Double(cut[..<space].utf16.count) > Double(cut.utf16.count) * 0.8 { cut = String(cut[..<space]) }
        return replace(cut, #"[\s,·:;(\[]+\z"#, "") + "…"
    }
    static func oneLine(_ text: String) -> String { trimmed(replace(text, #"\s+"#, " ")) }

    /// 자동 보고 머리('(자동) ')를 뗀 글.
    static func withoutAutoMark(_ value: String) -> String {
        let text = trimmed(value)
        return text.hasPrefix("(자동) ") ? trimmed(String(text.dropFirst(5))) : text
    }
    /// 서버는 빠른 답(choices)의 이름이 질문에 없으면 옛 앱(0.2.13)을 위해 본문 끝에 '고를 것: A · B' 한 줄을 붙인다(chat.secretary_choices_fallback).
    /// 새 앱은 같은 것을 단추로 보이므로 그 줄을 숨긴다. 단추가 있는 글에만 쓴다.
    static func withoutChoicesLine(_ body: String) -> String {
        trimmed(body.components(separatedBy: "\n").filter { line in
            let text = line.trimmingCharacters(in: .whitespaces)
            return !(text.hasPrefix("고를 것: ") || text.hasPrefix("Options: "))
        }.joined(separator: "\n"))
    }

    /// 마크다운 기호와 코드·표를 뺀 한 줄.
    private static func plain(_ text: String) -> String {
        var value = text
        for (pattern, with) in blocks { value = replace(value, pattern, with) }
        value = value.precomposedStringWithCanonicalMapping.components(separatedBy: "\n")
            .filter { !matches($0, #"\A\s*\|"#) && !matches($0, #"\A\s*(?:[-*_=]\s*){3,}\z"#) }
            .map { line in lines.reduce(line) { replace($0, $1.0, $1.1) } }
            .joined(separator: " ")
        for (pattern, with) in marks { value = replace(value, pattern, with) }
        return oneLine(value)
    }
    private static let blocks = [
        (#"\r\n?"#, "\n"),
        (#"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]"#, ""),
        (#"[\u00ad\u034f\u061c\u115f\u1160\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\U000e0000-\U000e0fff]"#, ""),
        (#"(?m)^[ \t]*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*(?:\n(?![ \t]*\1)[^\n]*)*(?:\n[ \t]*\1[^\n]*)?"#, "\n"),
        (#"<!--[\s\S]*?(?:-->|\z)"#, ""),
        (#"!\[[^\]\n]*\]\([^)\n]*\)"#, ""),
        (#"\[([^\]\n]+)\]\([^)\n]*\)"#, "$1"),
        (#"(?i)<?\bhttps?://(?:[^\s/@>]*@)?([^\s/:>?#)\]]+)[^\s>)\]]*>?"#, "$1"),
        (#"(?i)</?[a-z][^>\n]*>"#, ""),
    ]
    private static let lines = [(#"\A\s*(?:>\s?)+"#, ""), (#"\A\s*#{1,6}\s+"#, ""), (#"\A\s*[-*+•]\s+(?:\[[ xX]\]\s+)?"#, "· ")]
    private static let marks = [
        (#"(`+)([^`]+)\1"#, "$2"),
        (#"(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1"#, "$2"),
        (#"(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?!\*)"#, "$1"),
        (#"(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])"#, "$1"),
        (#"\\([\\`*_{}\[\]()#+\-.!|>~])"#, "$1"),
    ]

    private static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private static func replace(_ text: String, _ pattern: String, _ with: String) -> String { text.replacingOccurrences(of: pattern, with: with, options: .regularExpression) }
    private static func matches(_ text: String, _ pattern: String) -> Bool { text.range(of: pattern, options: .regularExpression) != nil }
}
