import XCTest
@testable import IAMCEO

/// 접힌 글은 다 볼 길이 있어야 한다: 실제로 잘렸을 때만 단추가 나오고, iPhone 의 짧은 안내는 누르거나 글자를 키우면 다 펴진다.
final class FoldedTextTests: XCTestCase {
    func testNoticeLinesOpenOnPhoneAndAtAccessibilitySizes() {
        XCTAssertEqual(UnfoldingText.lines(3, open: false, largeText: false, mac: false), 3)
        XCTAssertNil(UnfoldingText.lines(3, open: true, largeText: false, mac: false), "누르면 다 편다")
        XCTAssertNil(UnfoldingText.lines(3, open: false, largeText: true, mac: false), "접근성 글자 크기에서는 접지 않는다")
        XCTAssertEqual(UnfoldingText.lines(1, open: false, largeText: false, mac: true), 1, "Mac 은 도움말이 전체를 보인다")
    }

    func testLongAttachmentSaysThatOnlyItsStartIsShown() {
        XCTAssertFalse(AttachmentText.isCut(Data(String(repeating: "가", count: AttachmentText.limit).utf8)))
        XCTAssertTrue(AttachmentText.isCut(Data(String(repeating: "가", count: AttachmentText.limit + 1).utf8)))
    }
}
