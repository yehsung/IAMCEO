import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0: 비서의 긴 글을 항목으로 나누기, 항목에 답하기, 새 글 알약.
@MainActor final class ResultItemsTests: XCTestCase {
    private let long = "환불 문의가 배송 지연 때문에 늘었고, 답장을 다시 쓰면 절반쯤 줄어들 것으로 보여요. 월요일 오전에 가장 많이 들어왔어요."
    private func body(_ lines: Int = 2) -> String { Array(repeating: long, count: lines).joined(separator: "\n") }

    // MARK: 나누기

    func testSplitsAtHeadingsAndKeepsEveryWord() throws {
        let text = "요약이에요.\n\n## 배송 지연\n\(body())\n\n---\n\n## **환불** 답장:\n\(body())\n### 작은 제목\n- 하나"
        let made = try XCTUnwrap(MarkdownSections.split(text))
        XCTAssertEqual(made.lead, "요약이에요.")
        XCTAssertEqual(made.items.map(\.name), ["배송 지연", "환불 답장"])
        XCTAssertEqual(made.items[0].body, body(), "항목 사이의 구분선만 뗀다")
        XCTAssertEqual(made.items[1].body, "\(body())\n### 작은 제목\n- 하나", "작은 제목은 항목 안의 글이다")
        XCTAssertEqual(made.outro, "")
    }

    func testTheReportTitleStaysInTheSummary() throws {
        let made = try XCTUnwrap(MarkdownSections.split("# 이번 주 보고\n좋아졌어요.\n## 하나\n\(body())\n## 둘\n\(body())"))
        XCTAssertEqual(made.lead, "# 이번 주 보고\n좋아졌어요.")
        XCTAssertEqual(made.items.map(\.name), ["하나", "둘"])
        // 같은 단계라도 바로 아래에 글이 없는 첫 제목은 글 전체의 이름이다.
        let same = try XCTUnwrap(MarkdownSections.split("## 이번 주 보고\n\n## 하나\n\(body())\n## 둘\n\(body())"))
        XCTAssertEqual(same.lead, "## 이번 주 보고")
        XCTAssertEqual(same.items.map(\.name), ["하나", "둘"])
    }

    func testBoldOnlyLinesAreNamesWhenThereAreNoHeadings() throws {
        let made = try XCTUnwrap(MarkdownSections.split("**배송 지연**\n\(body())\n\n**환불 답장**:\n\(body())"))
        XCTAssertEqual(made.lead, "")
        XCTAssertEqual(made.items.map(\.name), ["배송 지연", "환불 답장"])
        // 강조한 문장, 줄 속의 굵은 글, 목록 안의 굵은 글은 이름이 아니다.
        for line in ["**꼭 오늘 안에 정해 주세요.**", "**하나** 그리고 **둘**", "- **목록**", "  **들여 쓴 줄**"] {
            XCTAssertNil(MarkdownSections.split("\(line)\n\(body())\n\(line)\n\(body())"), line)
        }
    }

    /// 제목의 링크는 보이는 글만 이름이 되고, 주소는 시트에서 누를 수 있게 적힌 그대로 남는다.
    func testALinkInAHeadingIsNamedByItsText() throws {
        let made = try XCTUnwrap(MarkdownSections.split("## [환불 보고서](https://example.com/a)\n\(body())\n## 둘\n\(body())"))
        XCTAssertEqual(made.items.map(\.name), ["환불 보고서", "둘"])
        XCTAssertEqual(made.items[0].title, "[환불 보고서](https://example.com/a)")
        XCTAssertEqual(made.items.map(\.linked), [true, false])
        let bold = try XCTUnwrap(MarkdownSections.split("**[환불 보고서](https://example.com/a)**\n\(body())\n**둘**\n\(body())"))
        XCTAssertEqual(bold.items.map(\.name), ["환불 보고서", "둘"])
    }

    func testCodeTablesAndQuotesAreNotFooled() {
        let code = "```sh\n# 하나\n\(body())\n# 둘\n\(body())\n```"
        XCTAssertNil(MarkdownSections.split(code))
        XCTAssertNil(MarkdownSections.split("> ## 하나\n\(body())\n\n> ## 둘\n\(body())"))
        XCTAssertNil(MarkdownSections.split("이름 | 값\n---|---\n# 하나 | 1\n# 둘 | 2\n\n\(body(6))"))
        XCTAssertNil(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n```\n닫히지 않은 코드"))
        let around = "## 하나\n\(body())\n```\n## 코드 속\n```\n## 둘\n\(body())"
        XCTAssertEqual(MarkdownSections.split(around)?.items.map(\.name), ["하나", "둘"])
    }

    func testShortOrSingleTextsStayAsTheyAre() {
        XCTAssertNil(MarkdownSections.split("## 하나\n짧아요\n## 둘\n짧아요"))
        XCTAssertNil(MarkdownSections.split("## 하나\n\(body(8))"))
        XCTAssertNil(MarkdownSections.split("## 하나\n\(body(8))\n## 둘"), "글이 없는 항목이 있으면 나누지 않는다")
        XCTAssertNil(MarkdownSections.split((1...12).map { "## \($0)번\n한 줄" }.joined(separator: "\n")), "한 줄짜리 항목은 눌러 볼 것이 없다")
        XCTAssertNil(MarkdownSectionsCache.sections(body(8)))
    }

    func testAQuestionAtTheEndStaysOutsideTheItems() throws {
        let asks = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n이대로 할까요?"))
        XCTAssertEqual(asks.outro, "이대로 할까요?")
        XCTAssertEqual(asks.items[1].body, body())
        let ruled = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n---\n내일 다시 알려 드릴게요."))
        XCTAssertEqual(ruled.outro, "내일 다시 알려 드릴게요.")
        // 목록의 마지막 줄은 떼지 않는다.
        let list = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n- 이건 어때요?"))
        XCTAssertEqual(list.outro, "")
    }

    /// 묻는 말의 끝이 '?' 가 아니어도, 고를 것이 뒤에 붙어도 카드 밖에 보인다.
    func testEveryWayOfAskingStaysOutsideTheItems() throws {
        for ask in ["이대로 할까요? 말씀해 주시면 바로 진행할게요.", "이대로 할까요? 😊", "번호를 알려 주세요!", "**이대로 할까요?**", "어느 쪽으로 할까요?\n- 가\n- 나",
                    "어느 쪽으로 할까요?\n\n1. 가\n2. 나\n\n번호로 말씀해 주시면 바로 할게요.", "Let me know which one you prefer.", "이대로 할까요?\n\n---\n내일 다시 알려 드릴게요."] {
            let made = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n\(ask)"))
            XCTAssertEqual(made.outro, ask); XCTAssertEqual(made.items[1].body, body(), ask)
        }
        for plain in ["고객이 '언제 와요?'라고 물었어요.", "자세한 것은 https://example.com/?a=1 에 있어요.", "```\n이대로 할까요?\n```"] {
            XCTAssertEqual(try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n\(plain)")).outro, "", plain)
        }
    }
    /// 대표에게 하는 말인지 분명하지 않으면 항목에도 남긴다. 내용이 항목에서 빠지지 않는다.
    func testUnclearEndingsStayInTheItemToo() throws {
        for (end, outro) in [("환불은 언제 되나요?", "환불은 언제 되나요?"), ("---\n비용은 3만원이에요.", "비용은 3만원이에요."), ("왜 늘었을까요? 배송이 늦어서예요.", "왜 늘었을까요? 배송이 늦어서예요.")] {
            let made = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n## 둘\n\(body())\n\n\(end)"))
            XCTAssertEqual(made.outro, outro); XCTAssertEqual(made.items[1].body, "\(body())\n\n\(end)")
        }
        let ruled = try XCTUnwrap(MarkdownSections.split("## 하나\n\(body())\n\n---\n\n## 둘\n\(body())\n\n---\n비용은 3만원이에요."))
        XCTAssertEqual(ruled.outro, "비용은 3만원이에요."); XCTAssertEqual(ruled.items[1].body, body(), "항목마다 구분선이 있으면 마지막 것도 나눈 것이다")
    }
    func testANumberSignInTheNameIsKept() throws {
        for (title, name) in [("#1234 결제 오류 고침", "#1234 결제 오류 고침"), ("**#1234** 결제", "#1234 결제"), ("[#12 하나](https://example.com)", "#12 하나")] {
            XCTAssertEqual(try XCTUnwrap(MarkdownSections.split("## \(title)\n\(body())\n## 둘\n\(body())")).items[0].name, name)
        }
    }

    /// 이름 아래에 보일 첫 문장: 꾸밈을 떼고, 표·코드·작은 제목은 건너뛴다. 숫자의 점에서 끊지 않는다.
    func testTheFirstSentenceIsShownUnderTheName() throws {
        func excerpt(_ first: String) throws -> String { try XCTUnwrap(MarkdownSections.split("## 하나\n\(first)\n\(body())\n## 둘\n\(body())")).items[0].excerpt }
        XCTAssertEqual(try excerpt("환불 문의가 **1.5배** 늘었어요. 월요일에 몰렸어요."), "환불 문의가 1.5배 늘었어요.")
        XCTAssertEqual(try excerpt("### 작은 제목\n- [표](https://example.com)를 새로 만들었어요"), "표를 새로 만들었어요")
        XCTAssertEqual(try excerpt("```\n코드\n```\n> 고객이 다시 물었어요"), "고객이 다시 물었어요")
        XCTAssertEqual(try excerpt("이름 | 값\n---|---\n하나 | 1\n"), "", "표로 시작하면 이름만 보인다")
        XCTAssertEqual(MarkdownSections.firstSentence("Refunds take 2. 5 days on average"), "Refunds take 2. 5 days on average")
    }

    /// 앞 요약, 항목 카드, 맺음말은 말풍선이 따로다. 시트를 열 자리가 없으면 원문 하나다.
    func testTheReportBecomesSeparateBubbles() {
        let text = "요약이에요.\n\n## 하나\n\(body())\n## 둘\n\(body())\n\n이대로 할까요?"
        let pieces = ChatSecretaryRow.pieces(text, split: true)
        XCTAssertEqual(pieces.map(\.text), ["요약이에요.", text, "이대로 할까요?"], "카드는 원문을 들고 있다('전체 보기'와 복사)")
        XCTAssertEqual(pieces.map { $0.sections != nil }, [false, true, false])
        XCTAssertEqual(pieces.map(\.whole), [text, text, text], "어느 조각을 복사해도 원문이다")
        // 묻는 말을 알아보지 못했어도 답을 고르는 단추만 남지 않는다.
        let quiet = "## 하나\n\(body())\n## 둘\n\(body())\n\n둘 중 하나로 진행합니다."
        XCTAssertEqual(ChatSecretaryRow.pieces(quiet, split: true, choices: true).map(\.text), [quiet, "둘 중 하나로 진행합니다."])
        XCTAssertEqual(ChatSecretaryRow.pieces(quiet, split: true).map(\.text), [quiet])
        XCTAssertEqual(ChatSecretaryRow.pieces(text, split: false).map(\.text), [text])
        XCTAssertEqual(ChatSecretaryRow.pieces("짧은 글", split: true).map(\.text), ["짧은 글"])
    }

    func testTheSampleSplitsInBothLanguages() throws {
        #if DEBUG
        for language in [AppLanguage.ko, .en] {
            let made = try XCTUnwrap(MarkdownSectionsCache.sections(SampleResultCard.body(language: language)))
            XCTAssertEqual(made.items.count, 3)
            XCTAssertTrue(made.items.allSatisfy { !$0.excerpt.isEmpty && $0.excerpt.count < $0.body.count })
            XCTAssertFalse(made.lead.isEmpty); XCTAssertTrue(made.outro.hasSuffix("?"))
        }
        #endif
    }

    #if os(macOS)
    /// 말풍선 안에 항목 줄과 '전체 보기'를 그리고, 원문을 그대로 펼친 것보다 짧다. 시트를 열 자리가 없는 곳에서는 원문 그대로다.
    func testTheBubbleListsTheItems() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let text = message("r", body: "요약이에요.\n\n## 배송 지연\n\(body(4))\n\n## 환불 답장\n\(body(4))\n\n이대로 할까요?")
        let row = ChatSecretaryRow(message: text).environment(store).environment(Router()).frame(width: 700)
        let card = try await SecretaryProbe.frames(row.environment(ResultSheetHost()), size: CGSize(width: 720, height: 900),
                                                   waitFor: ["result.item.0", "result.item.1", "result.all", "secretary.bubble.0", "secretary.bubble.2"])
        let plain = try await SecretaryProbe.frames(row, size: CGSize(width: 720, height: 900), waitFor: ["secretary.bubble.0"])
        XCTAssertNil(plain["result.item.0"]); XCTAssertNil(plain["secretary.bubble.1"])
        let lead = try XCTUnwrap(card["secretary.bubble.0"]), first = try XCTUnwrap(card["result.item.0"]), second = try XCTUnwrap(card["result.item.1"]), outro = try XCTUnwrap(card["secretary.bubble.2"])
        XCTAssertLessThan(outro.maxY - lead.minY, try XCTUnwrap(plain["secretary.bubble.0"]).height)
        XCTAssertLessThan(lead.maxY, first.minY, "요약은 카드 위")
        XCTAssertLessThan(first.maxY, second.minY, "항목마다 한 칸")
        XCTAssertLessThan(second.maxY, outro.minY, "맺음말은 카드 아래")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(card["result.all"]).height, 34)
    }

    /// 대표가 직접 쓴 긴 인용도 자르지 않는다.
    func testALongQuoteOfMineIsShownWhole() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        func height(_ quote: String) async throws -> CGFloat {
            let row = ChatMineRow(message: message("q", mine: true, body: "> \(quote)\n\n이건 무슨 뜻이야?")).environment(store).environment(Router()).frame(width: 420)
            let seen = try await SecretaryProbe.frames(row, size: CGSize(width: 440, height: 900), waitFor: ["mine.quote"])
            return try XCTUnwrap(seen["mine.quote"]).height
        }
        let one = try await height("짧은 글"), many = try await height(Array(repeating: long, count: 5).joined(separator: " "))
        XCTAssertGreaterThan(many, one * 4)
    }

    /// 시트 안의 자료 링크는 뒤 화면을 바로 옮기지 않고 시트에 맡긴다. 시트가 닫힌 뒤에 한 번 열린다.
    func testAFileLinkInsideTheSheetWaitsForItToClose() async throws {
        struct Tap: View {
            @Environment(\.openURL) private var openURL
            let url: URL
            var body: some View { Color.clear.frame(width: 10, height: 10).layoutProbe("tap").onAppear { openURL(url) } }
        }
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        try await waitWhile({ store.versionFiles.isEmpty || store.selectedProjectID == nil }, timeout: .seconds(15))
        let file = try XCTUnwrap(store.versionFiles.first { $0.projectId == store.selectedProjectID }), project = file.projectId
        let url = try XCTUnwrap(URL(string: "https://fixture.invalid/#/p/\(project)/files/\(file.id)"))
        let host = ResultSheetHost(), router = Router(destination: .chat, usesPhoneNavigation: true)
        let view = Tap(url: url).modifier(LocalFilePresentation()).environment(\.opensFileBehindSheet) { host.fileAfterClose = $0 }.environment(store).environment(router)
        _ = try await SecretaryProbe.frames(view, size: CGSize(width: 40, height: 40), waitFor: ["tap"])
        try await waitWhile({ host.fileAfterClose == nil })
        XCTAssertEqual(host.fileAfterClose, file.id)
        XCTAssertTrue(router.phonePaths[.chat]?.isEmpty ?? true, "시트가 닫히기 전에는 뒤 화면이 그대로다")
        host.openWaitingFile(router)
        XCTAssertNil(host.fileAfterClose)
        try await waitWhile({ router.phonePaths[router.destination]?.last != .file(file.id) })
    }
    #endif

    // MARK: 항목에 답하기

    func testTheQuoteGoesOutAndComesBack() throws {
        let sent = ItemReplyQuote.text(name: "환불 답장", body: "  이건 내일 해 줘\n고마워 ")
        XCTAssertEqual(sent, "> 환불 답장\n\n이건 내일 해 줘\n고마워")
        let parts = try XCTUnwrap(ItemReplyQuote.parts(sent))
        XCTAssertEqual(parts.name, "환불 답장"); XCTAssertEqual(parts.body, "이건 내일 해 줘\n고마워")
        XCTAssertEqual(ItemReplyQuote.parts(ItemReplyQuote.text(name: "환불 답장", body: ""))?.body, "")
        // 대표가 직접 쓴 인용의 꾸밈과 링크는 이름에 그대로 남아 말풍선이 본문처럼 그린다.
        XCTAssertEqual(ItemReplyQuote.parts("> **중요** [링크](https://example.com)\n\n봐 줘")?.name, "**중요** [링크](https://example.com)")
        // 대표가 스스로 쓴 여러 줄 인용과 보통 글은 지금처럼 그린다.
        XCTAssertNil(ItemReplyQuote.parts("> 첫 줄\n> 둘째 줄\n\n글"))
        XCTAssertNil(ItemReplyQuote.parts("보통 글")); XCTAssertNil(ItemReplyQuote.parts(">  "))
    }

    /// 표시는 입력칸마다 따로이고, 쓰던 글은 건드리지 않는다.
    func testTheMarkIsKeptPerComposer() {
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        defer { store.prepareForReplacement() }
        let key = DraftStore.key(project: "p", target: nil), other = DraftStore.key(project: "q", target: nil)
        store.drafts.setText("쓰던 글", for: key)
        store.itemReplies.marks[key] = ItemReplies.Mark(messageID: "m", name: "환불 답장")
        XCTAssertNil(store.itemReplies.marks[other])
        XCTAssertEqual(store.drafts.text(for: key), "쓰던 글")
    }

    // MARK: 새 글 알약

    private func message(_ id: String, mine: Bool = false, kind: String = "답변", title: String = "", body: String = "글") -> Message {
        Message(id: id, projectId: "p", at: "2026-12-29T00:00:00.000Z", mine: mine, memberId: mine ? nil : "s", who: "비서", kind: kind, title: title, body: body)
    }

    func testThePillShowsTheFirstUnseenSecretaryMessage() {
        let items = [message("a"), message("b", kind: "시스템"), message("c", mine: true), message("d", title: "**환불** 정리가 끝났어요"), message("e")]
        XCTAssertEqual(ChatNewMessages.first(ChatNewMessages.fresh(items, unread: 4, seen: nil))?.id, "d")
        XCTAssertEqual(ChatNewMessages.first(ChatNewMessages.fresh(items, unread: 4, seen: "d"))?.id, "e")
        XCTAssertTrue(ChatNewMessages.fresh(items, unread: 4, seen: "e").isEmpty)
        XCTAssertEqual(ChatNewMessages.fresh(items, unread: 1, seen: "a").map(\.id), ["e"], "오래전에 본 글은 셈에 끼지 않는다")
        XCTAssertTrue(ChatNewMessages.fresh(items, unread: 0, seen: nil).isEmpty)
        XCTAssertNil(ChatNewMessages.first(ChatNewMessages.fresh(Array(items.prefix(3)), unread: 2, seen: nil)), "시스템 알림과 내 글뿐이면 예전처럼 수로 말한다")
    }

    func testThePillReadsOnePlainLine() {
        XCTAssertEqual(ChatNewMessages.line(message("a", title: "**환불** 정리가 끝났어요")), "환불 정리가 끝났어요")
        XCTAssertEqual(ChatNewMessages.line(message("a", body: "\n---\n## 배송 `지연`\n둘째 줄")), "배송 지연")
        XCTAssertEqual(ChatNewMessages.line(message("a", body: "[표](https://example.com)를 만들었어요")), "표를 만들었어요")
    }

    func testAMessageIsSeenOnlyWhenItsStartIsOnScreen() {
        let items = [message("a"), message("b"), message("c")]
        let frames = [chatMessageRowID("a"): CGRect(x: 0, y: 300, width: 300, height: 200), chatMessageRowID("b"): CGRect(x: 0, y: 580, width: 300, height: 200)]
        XCTAssertEqual(ChatNewMessages.seen(items[...], frames: frames, viewportHeight: 600), "a")
        XCTAssertEqual(ChatNewMessages.seen(items[...], frames: frames, viewportHeight: 700), "b")
        XCTAssertNil(ChatNewMessages.seen(items[...], frames: [:], viewportHeight: 600))
    }
}
