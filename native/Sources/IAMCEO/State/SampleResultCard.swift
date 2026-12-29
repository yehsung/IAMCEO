#if DEBUG
import Foundation

/// 0.5.0 결과 항목 카드와 새 글 알약의 견본(지어낸 고객 문의 이야기).
/// `--demo --secretary-preview --secretary-first --screen chat` 에 더해 쓴다.
/// - `--result-card`: 제목으로 항목이 나뉜 비서 글을 대화 끝에 넣는다. `--result-card open` 은 첫 항목 시트까지 연다.
/// - `--unread-pill`: 대화를 위로 넘긴 뒤 비서의 새 글이 온다.
enum SampleResultCard {
    typealias Object = [String: Any]
    static let shows = LaunchOptions.demo && LaunchOptions.arguments.contains("--result-card")
    static let opens = shows && LaunchOptions.value(after: "--result-card") == "open"
    static let unread = LaunchOptions.demo && LaunchOptions.arguments.contains("--unread-pill")
    static let messageID = "sa-result", unreadID = "sa-new"

    static func message(language: AppLanguage) -> Object {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        return ["kind": "답변", "title": "", "replyTo": NSNull(), "decisionId": NSNull(),
                "choices": [t("좋아요", "Go ahead"), t("나중에 할게요", "Later")], "body": body(language: language)]
    }
    static func body(language: AppLanguage) -> String {
        language == .en ? """
        I went through this week's 212 tickets. Late deliveries came up the most, so I split the results into three parts.

        ## Late deliveries lead the list
        Of 212 tickets, 84 asked where an order was. Most came in on Monday morning.

        - 51 were already on their way, but the tracking page hadn't updated
        - 22 were waiting for stock
        - 11 had a wrong address

        ## Refund replies can be shorter
        Customers wrote back twice on average, because the first reply left out when the money arrives.

        | Reply | Follow-ups |
        |---|---|
        | Current text | 2.1 |
        | With the refund date | 0.6 |

        ## English tickets wait too long
        The 9 English tickets waited 14 hours on average. Korean ones got a reply within 2 hours.

        1. Sort them automatically when they arrive
        2. Send a short first reply right away

        Shall I start with the refund reply text?
        """ : """
        이번 주 문의 212건을 살펴봤어요. 배송 이야기가 가장 많아서 셋으로 나눠 정리했어요.

        ## 배송 지연 문의가 가장 많아요
        212건 가운데 84건이 주문이 어디쯤 왔는지 묻는 글이었어요. 월요일 오전에 몰렸어요.

        - 51건은 이미 출발했는데 배송 조회가 늦게 바뀐 경우예요
        - 22건은 재고를 기다리는 중이었어요
        - 11건은 주소가 잘못 적혀 있었어요

        ## 환불 답장은 더 짧게 끝낼 수 있어요
        첫 답장에 입금일이 빠져 있어서 고객이 평균 두 번 더 물었어요.

        | 답장 | 다시 물은 횟수 |
        |---|---|
        | 지금 문구 | 2.1번 |
        | 입금일을 넣은 문구 | 0.6번 |

        ## 영어 문의는 답이 늦어요
        영어 문의 9건은 답을 받기까지 평균 14시간이 걸렸어요. 한국어 문의는 2시간 안에 답했어요.

        1. 들어오면 바로 따로 모으기
        2. 받았다는 짧은 답장 먼저 보내기

        환불 답장 문구부터 고칠까요?
        """
    }
    static func newMessage(language: AppLanguage) -> Object {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        return ["kind": "완료", "title": t("환불 답장 문구를 고쳤어요", "The refund reply is updated"), "replyTo": NSNull(), "decisionId": NSNull(), "choices": [String](),
                "body": t("입금일을 첫 줄에 넣고 세 문장으로 줄였어요. 내일 아침 문의부터 이 문구로 나가요.",
                          "The refund date is now in the first line, and the text is down to three sentences. It goes out from tomorrow morning.")]
    }
}
#endif
