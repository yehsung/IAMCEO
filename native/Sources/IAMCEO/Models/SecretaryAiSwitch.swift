import Foundation

// 비서 AI 자동 전환: 비서가 쓰는 AI 의 사용 한도가 차면 다른 AI 로 답하고, 풀리면 돌아온다. 정하고 움직이는 것은 모두 서버이고 앱은 상태를 그리고 버튼을 보낸다.
// 서버가 capabilities.secretaryAutoSwitch 를 답했을 때만 보인다.

/// 설정의 스위치(서버 Settings.secretaryAutoSwitch). 앱이 고치고 보내는 것은 on 뿐이다. ais 는 서버가 채운다.
struct SecretaryAutoSwitch: Codable, Sendable, Equatable {
    /// nil 은 고른 적 없음.
    var on: Bool? = nil
    /// 허락한 AI. 켜져 있지 않으면 비어 있다.
    var ais: [String] = []

    /// 스위치를 움직인 뒤의 값. 켰다가 다시 끄면 저장된 값(고른 적 없음 포함)으로 돌아가, 바꾼 것이 없게 된다.
    static func edited(_ on: Bool, base: SecretaryAutoSwitch?) -> Bool? { on ? true : base?.on == true ? false : base?.on }
}
extension SecretaryAutoSwitch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        on = c.lenient(Bool.self, forKey: .on)
        ais = c.lenient([String].self, forKey: .ais) ?? []
    }
}

/// 한 프로젝트의 비서가 한도에 걸려 있거나 다른 AI 를 빌려 쓰는 동안의 상태(서버 Project.secretary.aiSwitch).
struct SecretaryAiSwitch: Codable, Sendable, Equatable {
    /// asking 어느 AI 로 답할지 묻는 중, switched 다른 AI 로 답하는 중, returning 원래 AI 로 돌아가는 중, waiting 한도가 풀리기를 기다리는 중.
    enum State: String, SafeStringEnum { case asking, switched, returning, waiting, unknown }
    var state = State.unknown
    /// 한 번의 한도. 뜻은 보지 않고 버튼을 보낼 때 그대로 싣는다.
    var episode: String = ""
    /// 원래 AI 와 빌린 AI.
    var from: String = ""
    var to: String? = nil
    /// 원래 AI 의 한도가 풀리는 때. 모르면 nil.
    var resetsAt: String? = nil
    /// 버튼을 붙일 비서 글.
    var messageId: String? = nil
    /// asking: 고를 수 있는 AI.
    var choices: [String] = []

    /// 지금 대신 답하는 AI. 바뀌지 않았으면 nil.
    var borrowed: String? { [.switched, .returning].contains(state) ? to : nil }
    /// 앱이 그릴 수 있는 상태인가. 모르는 상태이거나 꼭 있어야 할 값이 없으면 없는 것으로 본다.
    var known: Bool {
        guard state != .unknown, !episode.isEmpty, !from.isEmpty else { return false }
        return ![.switched, .returning].contains(state) || to != nil
    }
    /// 한도에 걸려 멈춘 까닭을 비서 글이 이미 말했는가.
    var explainedInChat: Bool { [.asking, .waiting].contains(state) && messageId != nil }
    /// 돌아가면 비서가 답하지 못하게 되는가(아직 풀리지 않았거나 때를 모른다).
    func stillLimited(now: Date = Date()) -> Bool { parseISODate(resetsAt).map { $0 > now } ?? true }
}
extension SecretaryAiSwitch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = c.lenient(State.self, forKey: .state) ?? .unknown
        episode = c.lenient(String.self, forKey: .episode) ?? ""
        from = c.lenient(String.self, forKey: .from) ?? ""
        to = c.lenient(String.self, forKey: .to)
        resetsAt = c.lenient(String.self, forKey: .resetsAt)
        messageId = c.lenient(String.self, forKey: .messageId)
        choices = c.lenient([String].self, forKey: .choices) ?? []
    }
}

/// 다른 AI 로 답하고 있는 프로젝트의 요약(서버 ProjectSummary.secretaryAiSwitch). 스위치를 끌 때의 안내에만 쓴다.
struct SecretaryAiSwitchSummary: Codable, Sendable, Equatable {
    var from: String = ""
    var to: String = ""
    var resetsAt: String? = nil
}

/// 전환을 알리는 비서 글에 붙는 칸(서버 Message.secretaryAi).
struct MessageSecretaryAi: Codable, Sendable, Equatable {
    enum Event: String, SafeStringEnum { case switched, returned, ask, stuck, note, unknown }
    /// 이 Mac 이 어떻게 알릴지. 모르는 값이면 알리지 않는다.
    enum Alert: String, SafeStringEnum {
        case ring, quiet, silent = "none"
        static var unknown: Alert { .silent }
    }
    var event = Event.unknown
    var episode: String = ""
    var from: String = ""
    var to: String? = nil
    var alert = Alert.silent
}
extension MessageSecretaryAi {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        event = c.lenient(Event.self, forKey: .event) ?? .unknown
        episode = c.lenient(String.self, forKey: .episode) ?? ""
        from = c.lenient(String.self, forKey: .from) ?? ""
        to = c.lenient(String.self, forKey: .to)
        alert = c.lenient(Alert.self, forKey: .alert) ?? .silent
    }
}

/// POST /api/projects/:id/secretary/ai-switch 의 몸.
struct SecretaryAiSwitchRequest: Encodable, Sendable, Equatable {
    /// goBack 원래 AI 로, keep 빌린 AI 를 계속, use 묻는 AI 로 답하기, wait 풀릴 때까지 기다리기.
    enum Action: String, Encodable, Sendable { case goBack = "return", keep, use, wait }
    let episode: String
    let action: Action
    /// use 에만 있다.
    var cli: String? = nil
}

// MARK: - 문구

enum SecretaryAiSwitchText {
    static func goBack(_ from: String) -> String { String(localized: "\(providerName(from))로 돌아가기") }
    static func keep(_ to: String) -> String { String(localized: "계속 \(providerName(to)) 쓰기") }
    static func answer(_ cli: String) -> String { String(localized: "\(providerName(cli))로 답하기") }
    static var wait: String { String(localized: "풀릴 때까지 기다리기") }

    static func confirmTitle(_ from: String) -> String { String(localized: "\(providerName(from))로 돌아갈까요?") }
    static func confirmBody(_ resetsAt: String?, timeZone: TimeZone = .current) -> String {
        guard let date = parseISODate(resetsAt) else {
            return String(localized: "아직 사용 한도가 풀리지 않았을 수 있어요. 그러면 풀릴 때까지 비서가 답하지 못해요.")
        }
        return String(localized: "사용 한도가 \(moment(date, timeZone: timeZone))에 풀려요. 그때까지 비서가 답하지 못해요.")
    }

    /// 한도 카드의 한 줄.
    static func answering(_ to: String) -> String { String(localized: "비서는 \(providerName(to))로 답하는 중") }
    static func returning(_ from: String) -> String { String(localized: "곧 \(providerName(from))로 돌아가요") }
    /// 아잉이 이름 아래 상태 글. 쉴 때의 글 뒤에 붙인다.
    static func status(_ text: String, with to: String) -> String { String(localized: "\(text) · 지금은 \(providerName(to))") }
    static var waiting: String { String(localized: "사용 한도가 풀리기를 기다리는 중") }
    /// 프로젝트 설정의 '비서가 쓸 AI' 아래. 고른 것은 원래 AI 이고 답하는 것은 빌린 AI 다.
    static func settingsHint(from: String, to: String) -> String {
        String(localized: "\(providerName(from)) 사용 한도가 차서 지금은 \(providerName(to))로 답하고 있어요.")
    }

    // 설정 화면(이 화면의 다른 글과 같은 말투)
    static var title: String { String(localized: "비서 AI 자동 전환") }
    /// 설명 한 덩어리. saved: 서버에 저장된 값, on: 지금 칸의 모양, others: 옮겨 갈 다른 AI 가 있는가.
    static func hint(saved: SecretaryAutoSwitch, on: Bool, others: Bool) -> String {
        guard others || on else { return String(localized: "전환할 다른 AI가 없습니다. 위에서 다른 AI에 로그인하면 켤 수 있습니다.") }
        var parts = [String(localized: "프로젝트의 비서가 쓰는 AI의 사용 한도가 차면 다른 AI로 답하고, 한도가 풀리면 돌아옵니다. 그동안 대화와 진행 상황이 그 AI를 만든 회사로 전송되고, 그 AI의 사용 한도를 함께 씁니다.")]
        if saved.on == nil, !on { parts.append(String(localized: "켜지 않으면 한도가 처음 찼을 때 비서가 물어봅니다.")) }
        if saved.on == true, on, !saved.ais.isEmpty { parts.append(String(localized: "사용하는 AI: \(saved.ais.map(providerName).joined(separator: ", "))")) }
        return parts.joined(separator: " ")
    }
    /// 지금 다른 AI 로 답하는 비서가 있을 때 끄면 어떻게 되는지. 없으면 nil.
    static func offWarning(_ switched: [SecretaryAiSwitchSummary], timeZone: TimeZone = .current) -> String? {
        guard !switched.isEmpty else { return nil }
        let names = Set(switched.map(\.from))
        let name = names.count == 1 ? providerName(names.first!) : String(localized: "원래 AI")
        let dates = switched.map { parseISODate($0.resetsAt) }
        // 하나라도 때를 모르면 가장 늦은 때를 말할 수 없다.
        guard let last = dates.compactMap({ $0 }).max(), !dates.contains(nil) else {
            return String(localized: "저장하면 비서가 바로 \(name)로 돌아가고, 사용 한도가 풀릴 때까지 답하지 못합니다.")
        }
        return String(localized: "저장하면 비서가 바로 \(name)로 돌아가고, 사용 한도가 풀리는 \(moment(last, timeZone: timeZone))까지 답하지 못합니다.")
    }

    /// Mac 이 띄우는 알림의 본문. 서버가 iPhone 에 보내는 글과 같다. 알릴 일이 아니면 nil.
    static func notice(_ ai: MessageSecretaryAi) -> String? {
        switch ai.event {
        case .switched: ai.to.map { String(localized: "\(providerName(ai.from)) 사용 한도가 차서 비서가 \(providerName($0))로 답하고 있어요.") }
        case .returned: String(localized: "비서가 다시 \(providerName(ai.from))로 답하고 있어요.")
        case .ask: String(localized: "\(providerName(ai.from)) 사용 한도가 찼어요. 비서가 다른 AI로 답할지 골라 주세요.")
        case .stuck: String(localized: "사용 한도가 차서 지금은 비서가 답하지 못해요.")
        case .note, .unknown: nil
        }
    }

    static func moment(_ date: Date, timeZone: TimeZone) -> String { UsageLimitInfo.moment(date, timeZone: timeZone) }
}

struct SecretaryAiSwitchResult: Decodable, Sendable { var project: Project }
