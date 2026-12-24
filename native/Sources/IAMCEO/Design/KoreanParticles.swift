import Foundation

// 한국어 조사 붙이기. 두 벌은 규칙이 달라 합치지 않는다: 한글로 끝나지 않는 말에 앞의 것은 '가'·'를', 뒤의 것은 '이(가)'·'(으)로'를 붙인다.
// 서버 글에 쓰는 조사는 서버와 같은 규칙이라 ServerText 에 있다.

/// 을/를 after a Korean word (by its last syllable's final consonant).
/// 영어 화면에는 조사가 없다(빈 글자).
func objectParticle(_ word: String) -> String { !appUsesParticles ? "" : hasFinalConsonant(word) ? "을" : "를" }
/// 이/가 — the subject form, same rule.
func subjectParticle(_ word: String) -> String { !appUsesParticles ? "" : hasFinalConsonant(word) ? "이" : "가" }
/// 은/는 — the topic form, same rule.
func topicParticle(_ word: String) -> String { !appUsesParticles ? "" : hasFinalConsonant(word) ? "은" : "는" }
private func hasFinalConsonant(_ word: String) -> Bool {
    // 0.3.1(A13): 비서 모드의 PM 은 화면에서 'PM'(피엠)이라 받침이 있다('PM이', 'PM을'). 정확히 'PM' 일 때만이다:
    // 'PM'으로 끝나는 다른 이름(모드 꺼진 프로젝트의 '결제 PM' 등)의 조사는 예전 그대로 둔다(critic D2).
    if word == "PM" { return true }
    guard let scalar = word.unicodeScalars.last, (0xAC00...0xD7A3).contains(scalar.value) else { return false }
    return (scalar.value - 0xAC00) % 28 != 0
}

/// Final consonant index of the last Hangul syllable (0 = none), or nil when the word does not end in Hangul.
private func finalConsonant(_ word: String) -> UInt32? {
    // 0.3.1(A13): 비서 모드의 PM('PM' = 피엠, 받침 ㅁ). 정확히 'PM' 일 때만(위의 hasFinalConsonant 와 같은 규칙).
    if word.trimmingCharacters(in: .whitespacesAndNewlines) == "PM" { return 16 }
    guard let scalar = word.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.last,
          (0xAC00...0xD7A3).contains(scalar.value) else { return nil }
    return (scalar.value - 0xAC00) % 28
}

/// "로" / "으로" for the word, "(으)로" when it cannot be decided.
func particleRo(_ word: String) -> String {
    guard appUsesParticles else { return "" }
    guard let jong = finalConsonant(word) else { return "(으)로" }
    return jong == 0 || jong == 8 ? "로" : "으로"
}

/// "이" / "가" for the word, "이(가)" when it cannot be decided.
func particleIGa(_ word: String) -> String {
    guard appUsesParticles else { return "" }
    guard let jong = finalConsonant(word) else { return "이(가)" }
    return jong == 0 ? "가" : "이"
}
