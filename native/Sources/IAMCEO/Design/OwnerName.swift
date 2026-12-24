import Foundation

/// 0.4.0: 비서가 대표를 부르는 이름(Settings.ownerAddress). 규칙은 서버 server/owner-address.ts 와 같다(시험이 tests/fixtures/owner-address.json 을 함께 읽는다).
/// 적은 그대로 부른다('님'을 붙이지 않는다). 바꾸지 않았으면 화면 글은 한 자도 달라지지 않는다.
enum OwnerName {
    static let limit = 12
    static let initial = "대표님"

    /// 저장할 글자. 빈 글자는 처음 값으로 되돌린다는 뜻이고, nil 이면 이름으로 쓸 수 없다.
    static func saved(_ raw: String) -> String? {
        // iPhone 자판은 작은따옴표를 둥근 것으로 바꿔 넣는다.
        let name = raw.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: "\u{2018}", with: "'").replacingOccurrences(of: "\u{2019}", with: "'")
            .trimmingCharacters(in: CharacterSet(charactersIn: " "))
        if name.isEmpty || name == initial { return "" }
        guard name.unicodeScalars.count <= limit, !name.contains("  "), name.unicodeScalars.allSatisfy(allowed), name.unicodeScalars.contains(where: letter) else { return nil }
        // 서버 글의 머리말로 읽힐 수 있는 이름. '대표'는 된다.
        let key = name.precomposedStringWithCompatibilityMapping.replacingOccurrences(of: " ", with: "").lowercased()
        return ["시스템", "총괄", "비서", "pm", "본사", "본사ai", "서버", "팀장"].contains(key) ? nil : name
    }

    private static func letter(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: true
        default: false
        }
    }
    private static func allowed(_ scalar: Unicode.Scalar) -> Bool {
        // 한글 채움 글자처럼 보이지 않는 글자는 갈래로는 글자다.
        if scalar.properties.isDefaultIgnorableCodePoint { return false }
        if letter(scalar) || " ·.-'".unicodeScalars.contains(scalar) { return true }
        switch scalar.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark, .decimalNumber: return true
        default: return false
        }
    }

    /// 글에서 대표를 부르는 말 '대표님'을 그 이름과 알맞은 조사로 바꾼다. 이름이 없으면 받은 글 그대로다(영어 글에는 이 말이 없다).
    /// 대표나 팀장이 쓴 글이 들어 있으면 안 된다: 틀에만 쓰고 값은 그 뒤에 채운다. 서버 shared/server-text.ts 의 callOwnerKo 와 같다.
    static func calling(_ text: String, _ name: String?) -> String {
        guard let name, !name.isEmpty else { return text }
        let parts = text.components(separatedBy: initial)
        return parts.dropFirst().reduce(into: parts[0]) { out, rest in
            out += name
            if rest.hasPrefix("으로") { out += ServerText.particleRo(name) + rest.dropFirst(2) }
            else if let first = rest.first, ["이", "을", "은"].contains(first) { out += ServerText.josa(name, String(first)) + rest.dropFirst() }
            else { out += rest }
        }
    }
}

extension AppStore {
    /// 화면 글 속의 '대표님'을 지금 이름으로.
    func calling(_ text: String) -> String { OwnerName.calling(text, ownerName) }
}
