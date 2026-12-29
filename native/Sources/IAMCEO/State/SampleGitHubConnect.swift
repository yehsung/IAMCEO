#if DEBUG
import Foundation

/// 0.5.0 GitHub 연결 카드의 화면 견본과 시험. 출시판에는 들어가지 않는다.
/// `--demo --secretary-preview --secretary-first --screen chat --github-connect <ready|code|checking|done|failed|expired|skipped>`
/// - 카드 한 장과 비서 글 한 줄을 대화 끝에 넣는다.
/// - ready·failed·expired 에서 단추를 누르면 코드 → 확인하는 중 → 연결됨으로 넘어가고 비서가 한 줄을 더 쓴다. code·checking 은 그 모습에 머문다.
/// - failed·expired 는 확인하는 중으로 열렸다가 1초쯤 뒤에 그 모습이 된다(앱은 도는 것을 본 로그인의 결과만 보인다).
/// 코드와 계정 이름은 지어낸 것이고, 견본에서는 브라우저를 열지 않는다.
enum SampleGitHubConnect {
    typealias Object = [String: Any]
    enum Kind: String, CaseIterable, Sendable { case ready, code, checking, done, failed, expired, skipped }

    static let decisionID = "d-github-connect"
    static let account = "sample-team"
    static let code = "AB12-CD34"

    static var launch: Kind? { LaunchOptions.value(after: "--github-connect").flatMap(Kind.init(rawValue:)) }

    /// 가짜 로그인 하나. next 는 물어볼 때마다 하나씩 넘어갈 단계다.
    struct Row {
        var login: Object?
        var next: [Object] = []
        var round = 0
    }

    private static func say(ko: String, en: String, _ language: AppLanguage) -> String { language == .en ? en : ko }

    static func login(_ phase: String, round: Int, error: String? = nil) -> Object {
        ["id": "gh-\(round)", "phase": phase, "code": phase == "waiting" ? code : NSNull(), "url": phase == "waiting" ? GitHubLogin.deviceURL : NSNull(),
         "expiresAt": phase == "waiting" ? SampleWorkspace.format(Date().addingTimeInterval(900)) : NSNull(),
         "account": phase == "succeeded" ? account : NSNull(), "error": error ?? NSNull()] as Object
    }
    static func row(_ kind: Kind, language: AppLanguage) -> Row {
        switch kind {
        case .ready, .done, .skipped: return Row()
        case .code: return Row(login: login("waiting", round: 0))
        case .checking: return Row(login: login("verifying", round: 0))
        case .failed:
            return Row(login: login("verifying", round: 0), next: [login("verifying", round: 0), login("failed", round: 0, error: say(ko: "GitHub 화면에서 허용하지 않아 연결하지 못했어요. 다시 연결해 주세요", en: "It wasn't authorized on GitHub, so the connection didn't go through. Connect again.", language))])
        case .expired:
            return Row(login: login("verifying", round: 0), next: [login("verifying", round: 0), login("expired", round: 0, error: say(ko: "코드를 쓸 수 있는 시간이 지났어요. 다시 연결해 주세요", en: "The code has expired. Connect again.", language))])
        }
    }

    /// 가짜 서버의 답. connected 면 부른 쪽이 카드를 끝낸다.
    static func answer(_ row: inout Row, method: String) -> (login: Any, connected: Bool) {
        let phase = row.login?["phase"] as? String
        let active = phase == "starting" || phase == "waiting" || phase == "verifying"
        switch method {
        case "POST":
            if !active {
                row.round += 1
                let round = row.round, waiting = login("waiting", round: round)
                row.login = login("starting", round: round)
                row.next = [waiting, waiting, waiting, waiting, login("verifying", round: round), login("succeeded", round: round)]
            }
        case "DELETE":
            if active { row.login = login("cancelled", round: row.round); row.next = [] }
        default:
            if !row.next.isEmpty { row.login = row.next.removeFirst() }
        }
        return (row.login ?? NSNull(), row.login?["phase"] as? String == "succeeded")
    }

    static func add(_ kind: Kind, to seed: inout SampleSecretaryWorkspace.Seed, now: Date, language: AppLanguage) {
        guard var decisions = seed.state["decisions"] as? [Object], let base = decisions.first(where: { $0["status"] as? String == "open" }),
              let note = seed.messages.last(where: { $0["memberId"] as? String == SampleSecretaryWorkspace.secretaryID }) else { return }
        let at = SampleWorkspace.format(now.addingTimeInterval(-5))
        var decision = base
        decision["id"] = decisionID
        decision["title"] = say(ko: "GitHub 연결이 필요해요", en: "GitHub needs to be connected", language)
        decision["detail"] = ""
        decision["options"] = [["k": "done", "label": say(ko: "연결했어요", en: "I've connected it", language)], ["k": "skip", "label": say(ko: "연결하지 않기", en: "Don't connect", language)]]
        decision["rec"] = NSNull(); decision["createdAt"] = at; decision["updatedAt"] = at
        decision["githubConnect"] = ["state": kind == .done ? "done" : kind == .skipped ? "closed" : "open", "account": kind == .done ? account : NSNull()] as Object
        if kind == .done || kind == .skipped {
            decision["status"] = "delivered"; decision["choice"] = kind == .done ? "done" : "skip"; decision["answeredAt"] = at; decision["deliveredAt"] = at
        }
        decisions.append(decision)
        seed.state["decisions"] = decisions
        var ask = line(note, id: "sa-github", at: at, body: say(ko: "작업한 내용을 GitHub에 올리려면 계정을 한 번 연결해야 해요. 연결하면 바로 이어서 올릴게요.",
                                                                en: "I need your GitHub account connected once to push this work. Once it's connected, I'll pick up from there.", language))
        ask["decisionId"] = decisionID
        seed.messages.append(ask)
        if kind == .done { seed.messages.append(connected(note, at: SampleWorkspace.format(now.addingTimeInterval(-3)), language: language)) }
    }
    /// 연결된 뒤 비서의 한 줄.
    static func connected(_ note: Object, at: String, language: AppLanguage) -> Object {
        line(note, id: "sa-github-done-\(at)", at: at, body: say(ko: "@\(account) 연결됐어요. 하던 일을 이어서 할게요.", en: "@\(account) is connected. I'll pick up where we left off.", language))
    }
    private static func line(_ note: Object, id: String, at: String, body: String) -> Object {
        var message = note
        for key in ["choices", "memory", "replyTo", "decisionId"] { message.removeValue(forKey: key) }
        message["id"] = id; message["at"] = at; message["kind"] = "알림"; message["title"] = ""; message["body"] = body
        return message
    }
}
#endif
