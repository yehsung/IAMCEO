import XCTest
@testable import IAMCEO

/// 0.5.1: iPhone 의 설명 글에서 한국어 낱말 가운데가 끊기지 않게 하는 글자는 화면에 그릴 때만, 한국어 낱말에만 들어간다.
final class KeptWordsTests: XCTestCase {
    private let joiner = String(KeptWords.joiner)

    func testKoreanWordsAreKeptWhole() {
        XCTAssertEqual(KeptWords.keep("비밀번호를 확인"), "비\(joiner)밀\(joiner)번\(joiner)호\(joiner)를 확\(joiner)인")
        XCTAssertEqual(KeptWords.keep("14시간이"), "1\(joiner)4\(joiner)시\(joiner)간\(joiner)이", "숫자와 붙은 낱말도 한 덩이다")
        XCTAssertEqual(KeptWords.keep("한 번"), "한 번", "한 글자 낱말에는 넣을 자리가 없다")
    }

    /// 넣은 글자를 빼면 늘 원래 글이다(빈칸·줄바꿈·그림글자까지).
    func testNothingElseChanges() {
        for text in ["", "  앞뒤 빈칸  ", "첫 줄\n둘째 줄\t끝", "완료했어요 👨‍👩‍👧 다음은 확인입니다.", "아주아주아주아주아주아주긴낱말", "PM이 'IAMCEO'를 켭니다"] {
            XCTAssertEqual(Array(KeptWords.keep(text).unicodeScalars).filter { $0 != "\u{2060}" }, Array(text.unicodeScalars))
        }
    }

    func testCommandsAddressesAndLongWordsAreUntouched() {
        for text in ["bun run report --out build", "https://example.com/문서", "보고서/7월.csv", "kim@example.com에게", "`gh auth login`을", "~/초안", "이름=값",
                     "가나다라마바사아자차카타파"] { XCTAssertEqual(KeptWords.keep(text), text) }
        XCTAssertEqual(KeptWords.keep("/tmp/보고서 지우기"), "/tmp/보고서 지\(joiner)우\(joiner)기")
        let once = KeptWords.keep("확인할게요")
        XCTAssertEqual(KeptWords.keep(once), once, "두 번 거쳐도 같다")
    }
}
