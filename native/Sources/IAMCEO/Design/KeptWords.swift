import SwiftUI

/// iPhone 의 설명 글에서 한국어 낱말 가운데가 끊기지 않게 한다('비밀/번호를', '확인/할게').
///
/// 낱말의 글자 사이에 줄을 못 끊는 글자(U+2060, 폭 0)를 넣는다. 화면에 그릴 때만 쓴다: 고를 수 있거나 복사하는 글,
/// 명령·주소·경로에는 쓰지 않는다. 읽어 주기에는 원래 글을 준다(KeptText).
enum KeptWords {
    static let joiner: Character = "\u{2060}"
    /// 이보다 긴 낱말은 그대로 둔다. 좁은 카드에서 한 줄을 넘으면 어디선가는 끊겨야 한다.
    static let longest = 12

    static func keep(_ text: String) -> String {
        guard text.unicodeScalars.contains(where: isHangul) else { return text }
        var out = "", word: [Character] = []
        func close() {
            if keeps(word) {
                for (index, character) in word.enumerated() { if index > 0 { out.append(joiner) }; out.append(character) }
            } else { out.append(contentsOf: word) }
            word.removeAll(keepingCapacity: true)
        }
        for character in text {
            if character.isWhitespace { close(); out.append(character) } else { word.append(character) }
        }
        close()
        return out
    }

    private static func keeps(_ word: [Character]) -> Bool {
        guard word.count > 1, word.count <= longest else { return false }
        // 주소·경로·메일·명령 조각이 든 낱말은 한 글자도 바꾸지 않는다.
        if word.contains(where: { "/\\@`_=<>|$~\u{2060}".contains($0) }) { return false }
        return word.contains { $0.unicodeScalars.contains(where: isHangul) }
    }

    private static func isHangul(_ scalar: Unicode.Scalar) -> Bool {
        (0xAC00...0xD7A3).contains(scalar.value) || (0x1100...0x11FF).contains(scalar.value) || (0x3130...0x318F).contains(scalar.value)
    }
}

/// 낱말을 지켜 그리는 설명 글. Mac 은 원래 띄어쓴 곳에서 끊겨 그대로 그린다.
struct KeptText: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        #if os(iOS)
        Text(verbatim: KeptWords.keep(text)).accessibilityLabel(Text(verbatim: text))
        #else
        Text(verbatim: text)
        #endif
    }
}
