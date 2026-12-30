#if DEBUG
import Foundation

/// 비서 AI 자동 전환의 견본. 견본 프로젝트(고객 문의 자동화)를 그 상태로 연다. 버튼과 스위치는 실제 서버처럼 다음 상태로 넘어간다.
/// `--demo --secretary-preview --secretary-first --ai-switch <갈래> --screen chat`
enum SampleAiSwitch: String, CaseIterable, Sendable {
    /// Gemini 한도가 차서 Claude 로 답하는 중.
    case switched
    /// 같은 때, 팀이 쉬고 결재도 없는 대화(상태 글에 바뀐 AI 가 보인다).
    case quiet = "switched-quiet"
    /// 고른 적이 없어 묻는 중. 되는 AI 가 하나이거나 둘.
    case asking
    case askingMany = "asking-many"
    /// 한도가 풀려 돌아가는 중.
    case returning
    /// 갈 곳 없음: 다른 AI 도 한도가 얼마 남지 않았다.
    case waiting
    /// 스위치를 꺼 두어 기다리는 중.
    case off
    /// 고른 적 없음, 켜짐(평소).
    case unset, on
    /// 이 Mac 에서 되는 AI 가 하나뿐이다.
    case onlyOne = "only-one"

    typealias Object = [String: Any]
    static let launch = LaunchOptions.demo ? LaunchOptions.value(after: "--ai-switch").flatMap(Self.init(rawValue:)) : nil
    static let messageID = "sa-ai", decisionID = "d-sec-limit", episode = "as_sample"

    var setting: Object {
        switch self {
        case .switched, .quiet, .returning, .waiting, .on: ["on": true, "ais": ["gemini", "claude"]]
        case .off: ["on": false, "ais": [String]()]
        case .asking, .askingMany, .unset, .onlyOne: ["on": NSNull(), "ais": [String]()]
        }
    }
    var choices: [String] { self == .askingMany ? ["claude", "codex"] : ["claude"] }

    /// Project.secretary.aiSwitch. 평소면 nil.
    func state(now: Date) -> Object? {
        switch self {
        case .switched, .quiet: Self.state("switched", to: "claude", now: now)
        case .returning: Self.state("returning", to: "claude", now: now)
        case .asking, .askingMany: Self.state("asking", now: now).merging(["choices": choices, "decisionId": Self.decisionID]) { $1 }
        case .waiting: Self.state("waiting", now: now).merging(["why": "all_limited", "decisionId": Self.decisionID]) { $1 }
        case .off: Self.state("waiting", now: now).merging(["why": "off", "decisionId": Self.decisionID, "messageId": NSNull()]) { $1 }
        case .unset, .on, .onlyOne: nil
        }
    }
    static func resetsAt(_ now: Date) -> Date { now.addingTimeInterval(60 * 3600 + 120) }
    static func state(_ state: String, to: String? = nil, now: Date) -> Object {
        ["state": state, "episode": episode, "from": "gemini", "to": to ?? NSNull(), "window": "weekly", "messageId": messageID,
         "resetsAt": SampleWorkspace.format(resetsAt(now)), "since": SampleWorkspace.format(now.addingTimeInterval(-60))]
    }

    /// 그 상태를 알린 비서 글. 글은 서버 문구표(chat.secretary_ai_…)와 같다.
    func message(now: Date, language: AppLanguage) -> Object? {
        let at = UsageLimitInfo.moment(Self.resetsAt(now))
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        switch self {
        case .switched, .quiet, .returning:
            return Self.message(Self.switchedText("claude", at: at, language: language), event: "switched", to: "claude", alert: "ring")
        case .asking:
            return Self.message(t("Gemini 사용 한도가 찼어요. \(at)에 풀리는데, 그때까지 Claude로 답할까요? 대화와 진행 상황이 Anthropic으로 전송되고, Claude 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.",
                                  "Gemini reached its usage limit, which resets on \(at). Should I answer with Claude until then? Your chat and project progress would be sent to Anthropic, and your Claude usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings."),
                                event: "ask", alert: "ring", decision: Self.decisionID)
        case .askingMany:
            return Self.message(t("Gemini 사용 한도가 찼어요. \(at)에 풀리는데, 그때까지 다른 AI로 답할까요? 대화와 진행 상황이 그 AI를 만든 회사로 전송되고, 그 AI의 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.",
                                  "Gemini reached its usage limit, which resets on \(at). Should I answer with another AI until then? Your chat and project progress would be sent to the company that makes it, and its usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings."),
                                event: "ask", alert: "ring", decision: Self.decisionID)
        case .waiting:
            return Self.message(t("Gemini 사용 한도가 찼는데 다른 AI도 한도가 얼마 남지 않아 바꾸지 않았어요. \(at)에 Gemini 한도가 풀리면 이어서 답할게요.",
                                  "Gemini reached its usage limit, and there isn't much left on any other AI either, so I didn't switch. I'll continue when the Gemini limit resets on \(at)."),
                                event: "stuck", alert: "ring", decision: Self.decisionID)
        case .off, .unset, .on, .onlyOne: return nil
        }
    }
    static func switchedText(_ to: String, at: String, language: AppLanguage) -> String {
        language == .en ? "Gemini reached its usage limit, so I'm answering with \(providerName(to)) for now. I'll go back to Gemini when the limit resets on \(at)."
            : "Gemini 사용 한도가 차서 지금부터 \(providerName(to))로 답할게요. \(at)에 한도가 풀리면 Gemini로 돌아가요."
    }
    static func message(_ body: String, event: String, to: String? = nil, alert: String = "none", decision: String? = nil) -> Object {
        ["kind": "알림", "title": "", "body": body, "mine": false, "decisionId": decision ?? NSNull(), "replyTo": NSNull(), "choices": NSNull(),
         "secretaryAi": ["event": event, "episode": episode, "from": "gemini", "to": to ?? NSNull(), "alert": alert] as Object]
    }

    /// 비서만 걸린 사용 한도 카드. 스위치가 꺼졌거나 갈 곳이 없는 때에도 있다.
    func decision(now: Date, language: AppLanguage, memberID: String) -> Object? {
        guard state(now: now)?["decisionId"] is String else { return nil }
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        var options: [Object] = []
        if [.asking, .askingMany].contains(self) {
            options = choices.map { ["k": "model:@\($0)", "label": t("비서는 \(providerName($0))로 답하기", "Assistant answers with \(providerName($0))"), "desc": ""] }
            options.append(["k": "model:@wait", "label": t("풀릴 때까지 기다리기", "Wait for the reset"), "desc": ""])
        }
        options.append(["k": "resume", "label": t("계정을 바꿨거나 한도를 늘렸어요 · 이어가기", "I switched accounts or raised the limit · Continue"), "desc": ""])
        return ["id": Self.decisionID, "memberId": memberID, "kind": "usage_limit", "title": t("Gemini 사용 한도가 찼습니다", "Gemini reached its usage limit"),
                "detail": "", "options": options, "rec": NSNull(),
                "usageLimit": ["cli": "gemini", "resetsAt": SampleWorkspace.format(Self.resetsAt(now)), "memberIds": [memberID], "stillLimited": false] as Object]
    }

    /// 견본 Mac 의 AI: 셋 다 되거나(only-one 이면 Gemini 만).
    func providers(_ value: Any?) -> Object {
        var providers = value as? Object ?? [:]
        providers["gemini"] = ["installed": true, "login": "unknown", "ready": "ready"] as Object
        providers["claude"] = ["installed": true, "login": self == .onlyOne ? "no" : "yes"] as Object
        if self == .onlyOne { providers["codex"] = ["installed": false, "login": "no", "ready": "not_installed"] as Object }
        return providers
    }
    /// 'AI 사용 한도' 카드의 Gemini 줄. 견본의 한도에는 Gemini 가 없다.
    func addLimits(to status: inout HostStatus, now: Date = Date()) {
        status.limits.removeAll { $0.provider == "gemini" }; status.accounts.removeAll { $0.cli == "gemini" }
        let full = self != .returning && state(now: now) != nil
        func at(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }
        status.limits += [UsageLimitWindow(provider: "gemini", window: "gemini-5h", windowMinutes: nil, usedPct: 18, resetsAt: at(now.addingTimeInterval(3 * 3600 + 60))),
                          UsageLimitWindow(provider: "gemini", window: "gemini-weekly", windowMinutes: nil, usedPct: full ? 100 : 41, resetsAt: at(Self.resetsAt(now)))]
        status.accounts.append(HostAccount(cli: "gemini", loggedIn: true, plan: "pro"))
    }
}
#endif
