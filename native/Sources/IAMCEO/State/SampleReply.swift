#if DEBUG
import Foundation

/// 0.5.1 답장하기의 견본(지어낸 고객 문의 이야기). `--demo --secretary-preview --secretary-first --screen chat` 에 더해 쓴다.
/// - `--reply-sample`: 답장한 내 말풍선 다섯을 대화 끝에 넣는다. 화면 밖 비서 글에 답장(누르면 원글로 넘어간다), 한 글자 답장, 내 글에 답장,
///   사진에 답장, 원글이 사라진 답장.
/// - `--reply-sample band`: 같은 대화에서 마지막 비서 글에 답장하는 띠를 입력칸 위에 세운다.
enum SampleReply {
    typealias Object = [String: Any]
    static let shows = LaunchOptions.demo && LaunchOptions.arguments.contains("--reply-sample")
    static let band = shows && LaunchOptions.value(after: "--reply-sample") == "band"
    static let lastID = "sr-6"

    /// 오래된 것부터. `mine` 과 `body`, 답장이면 `quote`.
    static func messages(language: AppLanguage) -> [Object] {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        func quote(_ id: String, mine: Bool, kind: String = "text", _ preview: String, gone: Bool = false) -> Object {
            ["messageId": id, "mine": mine, "kind": kind, "preview": preview, "gone": gone]
        }
        let question = t("배송 지연 안내에 새 도착일도 넣을까요? 넣으면 다시 묻는 글이 줄어들 거예요.",
                         "Should the late-delivery notice include the new arrival date? It should cut down on follow-up questions.")
        let ask = t("도착일은 날짜만 쓰고 시간은 빼 줘", "Show only the arrival date, not the time")
        return [
            ["id": "sr-1", "mine": true, "body": t("이 표를 이번 주 금요일마다 새로 만들어 줘. 배송 지연은 맨 위에 두고.", "Make this table again every Friday, with late deliveries at the top."),
             "quote": quote("sa-b3", mine: false, t("환불 문의 정리가 끝났어요", "The refund tickets are sorted"))],
            ["id": "sr-2", "mine": false, "body": question],
            ["id": "sr-3", "mine": true, "body": t("응", "Yes"), "quote": quote("sr-2", mine: false, question)],
            ["id": "sr-3b", "mine": true, "body": ask],
            ["id": "sr-4", "mine": true, "body": t("영어 안내도 똑같이", "Same for the English notice"), "quote": quote("sr-3b", mine: true, ask)],
            ["id": "sr-5", "mine": true, "body": t("이 화면 글자를 조금 키워 줘", "Make the text on this screen a bit bigger"),
             "quote": quote("sa-a2", mine: false, kind: "photo", "")],
            ["id": "sr-5b", "mine": true, "body": t("지난번에 말한 대로 해 줘", "Do it the way we said last time"), "quote": quote("sr-gone", mine: false, "", gone: true)],
            ["id": lastID, "mine": false, "body": t("네, 도착일은 날짜만 넣고 영어 안내도 똑같이 맞출게요.", "Sure. I'll show just the arrival date and match the English notice.")],
        ]
    }
}
#endif
