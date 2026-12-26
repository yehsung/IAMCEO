import Foundation

// Z(0.2.6): 채팅의 '답 쓰는 중' 표시. 서버가 대표 글마다 정한 답 상태(`Message.reply`, shared/types.ts MessageReply)를 그리기만 한다.
// 앱은 전달·팀장 상태로 따로 추측하지 않는다(0.2.4 E3 원칙). 서버가 이 칸을 싣지 않으면(옛 서버) 아무것도 그리지 않는다.
// 하나만 앞서 지운다: 서버 규칙으로 답인 글이 이미 화면에 있으면 '답 쓰는 중'을 그리지 않는다(answeredOnScreen). 상태를 만들지는 않는다.
// iPhone·Mac 같은 규칙. 대화 화면에만 쓴다(대화 목록·홈의 팀장 줄에는 넣지 않는다).

/// 대표 글 하나의 답 상태. state: queued 보내는 중 · behind 앞 일을 마치는 중 · waking 깨우는 중 · checking 넣었는지 확인 중 ·
/// blocked 막힘 · delivered 받음(턴 시작 전) · working 이 글의 턴이 도는 중 · replied 답함 · no_reply 답 없이 끝남 · stopped 답하기 전에 멈춤.
/// 모르는 state 는 그리지 않는다(다음 서버가 더해도 이 앱은 조용하다).
struct MessageReply: Codable, Sendable, Equatable {
    let state: String
    let memberId: String
    var since: String? = nil
    /// queued·behind·waking·checking·blocked 의 까닭(서버의 waitReason, 또는 턴 도중의 approval·usage_limit·api_outage·error).
    var reason: String? = nil
    /// 0.5.0: reason 이 approval·api_outage 일 때 진짜 까닭("login"·"provider"·"model"). 옛 서버는 싣지 않는다.
    var stopCause: String? = nil
    // 0.3.1(R1): 받는 이가 비서일 때만 서버가 싣는다(모드 꺼진 글·옛 서버는 nil). 앱은 셈하지 않고 그린다.
    /// 이 글을 실은 턴이 시작한 때. replied·no_reply 뒤에도 남는다.
    var readAt: String? = nil
    /// replied 의 답 글 id. 맡김으로 답함이면 nil.
    var replyId: String? = nil
    /// working 일 때 비서가 하는 일: thinking·checking·handing·deciding·recording. 모르는 값은 '읽는 중'으로 본다.
    var doing: String? = nil
    /// working 인데 45초 넘게 도구 호출도 글도 없다.
    var slow: Bool? = nil

    private enum CodingKeys: String, CodingKey { case state, memberId, since, reason, stopCause, readAt, replyId, doing, slow }
}
extension MessageReply {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // 0.2.6 칸은 예전처럼 읽는다(모양이 어긋나면 답 상태 전체를 없는 것으로 본다: Message 가 try? 로 읽는다).
        state = try c.decode(String.self, forKey: .state)
        memberId = try c.decode(String.self, forKey: .memberId)
        since = try c.decodeIfPresent(String.self, forKey: .since)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        stopCause = c.lenient(String.self, forKey: .stopCause)
        // 0.3.1 칸은 부가 정보다: 모양이 어긋나면 그 칸만 없는 것으로 읽는다.
        readAt = c.lenient(String.self, forKey: .readAt)
        replyId = c.lenient(String.self, forKey: .replyId)
        doing = c.lenient(String.self, forKey: .doing)
        slow = c.lenient(Bool.self, forKey: .slow)
    }
}

/// 대화 맨 아래 한 줄: 그 팀장이 내 글에 어떻게 하고 있는가.
struct ChatReplyStatus: Equatable, Identifiable, Sendable {
    /// 이 줄이 대신 말하는 내 글. 그 글의 발바닥에서는 대기 사유 줄을 빼고(같은 말을 두 번 하지 않는다) 여기서 말한다.
    let messageID: String
    let memberID: String
    let state: String
    let label: String
    let tone: Tone
    /// 받은 팀장이 이 글로 턴을 돌리고 있다: 움직이는 점 세 개.
    let typing: Bool
    // 0.3.1(A2): 비서 칸에서만 쓰는 값. 다른 칸은 기본값 그대로다.
    /// 문구의 갈래(상태·하는 일·오래 걸림). 경과 초가 바뀌어도 같다. 갈래가 바뀔 때만 '잠깐 앞 문구 유지'를 따진다.
    var phase = ""
    /// 일반 문구(읽는 중·생각하는 중)라 1초 동안 앞 문구를 그대로 둔다(구체 상태는 바로, 일반 상태는 늦게).
    var holdsPrevious = false
    /// 45초 넘게 도구 호출도 글도 없다: [멈추기] 단추를 단다.
    var canStop = false
    /// 0.4.0: '멈추고 지금 보내기'로 먼저 보낼 글(그 팀장에게 기다리는 글 가운데 가장 앞선 것). 2분 넘게 기다렸을 때만 있다.
    var sendNowID: String? = nil
    var id: String { memberID }
    /// VoiceOver: 말줄임표 없이.
    var accessibilityLabel: String { label.hasSuffix("…") ? String(label.dropLast()) : label }
}

enum ChatReplyBoard {
    /// 맨 아래에 줄을 그리는 상태(아직 끝나지 않은 것).
    static let open: Set<String> = ["queued", "behind", "waking", "checking", "blocked", "delivered", "working"]
    /// 끝난 상태. 이보다 앞선 내 글은 그 팀장에 대해 더 볼 것이 없다.
    static let settled: Set<String> = ["replied", "no_reply", "stopped"]

    /// 한 팀장에게 아직 끝나지 않은 내 글이 여럿이면, 그 팀장이 지금 실제로 하고 있는 쪽을 말한다(이 글로 턴이 돌면 앞 일 줄보다 먼저).
    private static func rank(_ state: String) -> Int {
        switch state {
        case "working": 6
        case "delivered": 5
        case "blocked": 4
        case "checking": 3
        case "waking": 2
        case "behind": 1
        default: 0
        }
    }

    /// 받는 이마다 한 줄. 차례는 그 글을 보낸 차례다. `names`: 팀장 id → 화면 이름(ChatParts 의 chatReplyName: 그 팀장의 이름, 비었으면 직급).
    /// `secretary`: 0.3.1 비서 칸(대표 대화). 문구·점·멈추기 단추가 비서 규칙(SecretaryReply)을 따른다. 다른 칸은 지금 그대로다.
    static func statuses(_ messages: [Message], names: [String: String], now: Date = Date(), secretary: Bool = false, recall: Bool = false) -> [ChatReplyStatus] {
        var pending: [String: [(index: Int, message: Message, reply: MessageReply)]] = [:]
        var order: [String] = []
        let said = messages.contains { $0.mine && ($0.reply?.state == "working" || $0.reply?.state == "delivered") } ? lastSaid(messages) : [:]
        for (index, message) in messages.enumerated() where message.mine {
            guard let reply = message.reply else { continue }
            if settled.contains(reply.state) || answeredOnScreen(message, reply: reply, lastSaid: said) { pending[reply.memberId] = []; continue }
            guard open.contains(reply.state) else { continue }
            if !order.contains(reply.memberId) { order.append(reply.memberId) }
            pending[reply.memberId, default: []].append((index, message, reply))
        }
        var rows: [(index: Int, status: ChatReplyStatus)] = []
        for memberID in order {
            // 같은 순위면 나중 글.
            guard let pick = pending[memberID]?.max(by: { rank($0.reply.state) == rank($1.reply.state) ? $0.index < $1.index : rank($0.reply.state) < rank($1.reply.state) }) else { continue }
            let who = names[memberID] ?? pick.message.targetName ?? (secretary ? rankName("secretary") : String(localized: "총괄"))
            let interject = pick.reply.state == "behind" && InterjectWait.applies(pick.message, memberID: memberID)
            var line = status(pick.message.id, reply: pick.reply, name: who, now: now, secretary: secretary, recall: recall, interject: interject)
            if interject {
                line.sendNowID = pending[memberID]?.first { $0.reply.state == "behind" && InterjectWait.applies($0.message, memberID: memberID) }
                    .flatMap { InterjectWait.canSendNow(since: $0.reply.since, now: now) ? $0.message.id : nil }
            }
            rows.append((pick.index, line))
        }
        return rows.sorted { $0.index < $1.index }.map(\.status)
    }

    /// 팀장마다 대화에 쓴 마지막 글의 시각. 서버가 만든 글(시스템 글, '대표 전달 지연')은 답이 아니라 세지 않는다(서버 Store.firstReply 와 같은 기준:
    /// 종류나 보낸 이가 '시스템'. 영어 화면에서는 보낸 이가 'System' 으로 바뀌어 있다).
    private static func lastSaid(_ messages: [Message]) -> [String: Date] {
        var out: [String: Date] = [:]
        // 영어 화면에서 서버 글의 보낸 이 '시스템'은 디코딩 때 이 이름으로 바뀌어 있다(ServerText.systemName 과 같은 열쇠).
        let system = String(localized: "message.kind.system", defaultValue: "시스템")
        for message in messages where !message.mine {
            guard let member = message.memberId, message.kind != "시스템", message.who != "시스템", message.who != system,
                  let at = parseISODate(message.at) else { continue }
            if out[member].map({ $0 < at }) ?? true { out[member] = at }
        }
        return out
    }

    /// 서버는 '이 글로 턴이 돈다(working)'·'받음(delivered)'이라고 했는데, 그 뒤(since 이후) 받는 이가 쓴 글이 이미 화면에 있다.
    /// 서버의 답 규칙(이 글의 답 창 안에서 그 팀장이 쓴 첫 글)으로도 답함이고, 서버의 '답함'은 곧 따로 온다(실시간 사건 둘이 앱에서 따로 그려지는 틈).
    /// 그 틈에 답 글과 '답 쓰는 중'을 함께 그리지 않는다. 앞 일을 마치는 중(behind)·보내는 중 등에서는 쓰지 않는다: 그때 쓴 글은 서버가 답으로 세지 않는다.
    private static func answeredOnScreen(_ message: Message, reply: MessageReply, lastSaid: [String: Date]) -> Bool {
        guard reply.state == "working" || reply.state == "delivered", let said = lastSaid[reply.memberId],
              let start = parseISODate(reply.since) ?? parseISODate(message.at) else { return false }
        return said >= start
    }

    static func status(_ messageID: String, reply: MessageReply, name: String, now: Date = Date(), secretary: Bool = false, recall: Bool = false, interject: Bool = false) -> ChatReplyStatus {
        if secretary, let line = SecretaryReply.line(reply, name: name, now: now, recall: recall) {
            return ChatReplyStatus(messageID: messageID, memberID: reply.memberId, state: reply.state, label: line.label, tone: line.tone,
                                   typing: line.typing, phase: line.phase, holdsPrevious: line.holdsPrevious, canStop: line.canStop)
        }
        return ChatReplyStatus(messageID: messageID, memberID: reply.memberId, state: reply.state, label: label(reply, name: name, now: now, interject: interject),
                               tone: tone(reply), typing: reply.state == "working" || reply.state == "delivered", phase: reply.state)
    }

    /// 한 줄의 말. 일하는 중이 1분을 넘으면 '읽고 일하는 중 · N분째', 기다림·막힘에도 1분이 넘으면 걸린 시간을 붙인다.
    /// interject(0.4.0): 하던 턴이 끝나기를 기다리지 않고 읽는 글(deliveryInfo.interject).
    static func label(_ reply: MessageReply, name: String, now: Date = Date(), interject: Bool = false) -> String {
        let s = subjectParticle(name), o = objectParticle(name)
        let minutes = reply.since.flatMap(parseISODate).map { Int(now.timeIntervalSince($0) / 60) } ?? 0
        switch reply.state {
        case "working":
            return minutes < 1 ? String(localized: "\(name)\(s) 답을 쓰는 중…") : elapsed(String(localized: "\(name)\(s) 읽고 일하는 중"), since: reply.since, now: now)
        case "delivered":
            return String(localized: "\(name)\(s) 읽는 중…")
        case "behind":
            if interject { return elapsed(String(localized: "\(name)\(topicParticle(name)) 지금 하는 작업 하나가 끝나면 읽어요"), since: reply.since, now: now) }
            return elapsed(String(localized: "\(name)\(s) 앞 일을 마치는 중"), since: reply.since, now: now)
        case "waking":
            return elapsed(String(localized: "\(name)\(o) 깨우는 중"), since: reply.since, now: now)
        case "checking":
            return elapsed(String(localized: "\(name)에게 전달됐는지 확인하는 중"), since: reply.since, now: now)
        case "blocked":
            let base: String
            switch reply.reason {
            case "approval" where reply.stopCause == "login": base = String(localized: "\(name)\(s) 로그인을 기다리는 중")
            case "approval" where reply.stopCause == "model": base = String(localized: "\(name)\(s) 쓸 수 있는 모델로 바꾸기를 기다리는 중")
            case "api_outage" where reply.stopCause == "provider": base = String(localized: "\(name)\(s) AI 회사 서버가 다시 답하기를 기다리는 중")
            case "approval": base = String(localized: "\(name)\(s) 승인 창 앞에서 기다리는 중")
            case "usage_limit": base = String(localized: "\(name)\(s) 사용 한도가 풀리기를 기다리는 중")
            case "api_outage": base = String(localized: "\(name)\(s) 인터넷 연결을 기다리는 중")
            case "manual_control": base = String(localized: "\(name)\(s) 터미널에서 직접 조작되는 중")
            case "runner_off": base = String(localized: "실행이 꺼져 있어 \(name)에게 보내지 못하는 중")
            case "archived": base = String(localized: "보관한 프로젝트라 \(name)에게 보내지 않음")
            case "error": base = String(localized: "\(name)\(s) 오류로 멈춤")
            default: base = String(localized: "\(name)\(s) 멈춰 있음")
            }
            return elapsed(base, since: reply.since, now: now)
        default:
            switch reply.reason {
            case "run_limit": return elapsed(String(localized: "\(name)\(s) 차례를 기다리는 중"), since: reply.since, now: now)
            case "retry_wait": return elapsed(String(localized: "\(name)에게 다시 보내는 중"), since: reply.since, now: now)
            default: return elapsed(String(localized: "\(name)에게 보내는 중"), since: reply.since, now: now)
            }
        }
    }

    /// 색은 뜻이 있을 때만: 일하는 중은 보라, 대표가 풀어야 하는 막힘은 승인 색, 저절로 풀리는 막힘은 주의 색, 오류는 위험 색.
    static func tone(_ reply: MessageReply) -> Tone {
        switch reply.state {
        case "working", "delivered": .live
        case "blocked":
            switch reply.reason {
            case "approval": .approval
            case "error": .danger
            default: .attention
            }
        default: .neutral
        }
    }

    /// 내 글 아래 작은 줄: 답 없이 끝났거나 답하기 전에 멈췄다. 0.3.1 비서 칸의 멈춤은 비서 말투로 다시 보내기를 권한다.
    static func footnote(_ reply: MessageReply?, secretary: Bool = false) -> String? {
        if secretary, reply?.state == "stopped" { return String(localized: "멈췄어요. 다시 보내 주시면 이어서 읽을게요") }
        switch reply?.state {
        case "no_reply": return String(localized: "읽었지만 답하지 않았습니다")
        case "stopped": return String(localized: "답하기 전에 멈췄습니다")
        default: return nil
        }
    }

    /// 점 세 개가 움직이는가. '동작 줄이기'를 켰거나 그 탭이 화면에 없으면 멈춘 점이다(반복 애니메이션은 화면 주사율로 계속 돈다).
    static func dotsMove(reduceMotion: Bool, tabVisible: Bool) -> Bool { !reduceMotion && tabVisible }

    /// 걸린 시간 꼬리(대기 사유 줄 waitReasonLabel 과 같은 말: '· 3분째').
    static func elapsed(_ base: String, since: String?, now: Date) -> String {
        guard let since, let start = parseISODate(since) else { return base }
        let minutes = Int(now.timeIntervalSince(start) / 60)
        if minutes < 1 { return base }
        if minutes < 60 { return String(localized: "\(base) · \(minutes)분째") }
        let hours = minutes / 60
        return hours < 24 ? String(localized: "\(base) · \(hours)시간째") : String(localized: "\(base) · \(hours / 24)일째")
    }
}

/// 0.4.0 바로 말 전하기: 일하는 팀장이 지금 하는 작업 하나(도구 부르기)를 끝내면 읽을 글. 서버가 그런 전달에만 표시한다.
enum InterjectWait {
    /// waitReasonLabel 이 아는 이름(서버의 사유가 아니다).
    static let reason = "interject"
    static func applies(_ message: Message, memberID: String) -> Bool {
        message.deliveryInfo?.contains { $0.interject == true && $0.memberId.utf8.elementsEqual(memberID.utf8) } == true
    }
    /// 2분 넘게 기다렸으면 하던 일을 멈추고 바로 보낼 수 있게 한다.
    static func canSendNow(since: String?, now: Date) -> Bool {
        since.flatMap(parseISODate).map { now.timeIntervalSince($0) >= 120 } ?? false
    }
}

// MARK: - 0.3.1 비서 칸의 '읽는 중·하는 일' (명세 §5 A2, ux-design 2.2 S1·S2·S3)
//
// 비서 칸(비서 모드의 대표 대화)에서만 쓴다. 서버가 판정한 답 상태(state·doing·slow·since·readAt·replyId)를 말로 옮기기만 한다.
// - 내 말풍선 발바닥: 전달됨 → 읽는 중 → 답함(SecretaryReceipt). 다른 칸은 지금처럼 '받음'.
// - 맨 아래 답 줄: 비서가 지금 하는 일(doing)을 그대로 말하고, 10초가 넘으면 '· 12초', 1분이 넘으면 '· N분째'를 붙인다.
//   45초 넘게 도구 호출도 글도 없으면(slow) '오래 걸리고 있어요 · 52초' + [멈추기].
// 옛 서버(0.3.0)는 doing·slow·readAt·replyId 를 싣지 않는다. 그때도 세 단계 단어와 '읽는 중'은 보인다.

/// 내 말풍선 발바닥의 단계 단어(비서 칸). 전달이 '받음'(delivered)이고 답 상태가 있을 때만 값이 있다.
struct SecretaryReceipt: Equatable, Sendable {
    enum Step: String, Sendable { case delivered, reading, replied, read }
    let step: Step
    /// 발바닥 단어: 전달됨·읽는 중·답함·읽음.
    let label: String
    /// 눌렀을 때의 설명 한 줄.
    let explanation: String
    /// 답 글(서버 replyId). 있으면 설명에 '답 보기'.
    let replyID: String?
    var tone: Tone {
        switch step {
        case .delivered: .neutral
        case .reading: .live
        case .replied: .success
        case .read: .dim
        }
    }
}

enum SecretaryReply {
    /// 서버 doing 값. 모르는 값은 '읽는 중'으로 본다.
    static let doings: Set<String> = ["thinking", "checking", "handing", "deciding", "recording"]

    /// 발바닥 단계. 전달이 받음(delivered)이 아니거나(보내는 중·보류·실패) 답 상태가 없으면 nil(지금의 전달 단어를 쓴다).
    static func receipt(_ message: Message, name: String) -> SecretaryReceipt? {
        guard message.mine, message.delivery == "delivered", let reply = message.reply else { return nil }
        let read = (reply.readAt ?? (reply.state == "working" ? reply.since : nil)).flatMap(parseISODate).map { koTime($0) }
        switch reply.state {
        case "delivered":
            return SecretaryReceipt(step: .delivered, label: String(localized: "전달됨"),
                                    explanation: String(localized: "\(name)에게 전달됐습니다. 곧 읽기 시작합니다."), replyID: nil)
        case "stopped":
            return SecretaryReceipt(step: .delivered, label: String(localized: "전달됨"),
                                    explanation: String(localized: "답하기 전에 멈췄습니다"), replyID: nil)
        case "working", "blocked":
            let s = subjectParticle(name)
            return SecretaryReceipt(step: .reading, label: String(localized: "읽는 중"),
                                    explanation: read.map { String(localized: "\(name)\(s) 이 글을 읽기 시작했습니다(\($0))") } ?? String(localized: "\(name)\(s) 이 글을 읽고 있습니다"),
                                    replyID: nil)
        case "replied":
            let s = subjectParticle(name)
            return SecretaryReceipt(step: .replied, label: String(localized: "답함"),
                                    explanation: String(localized: "\(name)\(s) 답했습니다"), replyID: reply.replyId)
        case "no_reply":
            return SecretaryReceipt(step: .read, label: String(localized: "읽음"),
                                    explanation: String(localized: "읽었지만 답하지 않았습니다"), replyID: nil)
        default:
            return nil
        }
    }

    struct Line: Equatable {
        let label: String
        let tone: Tone
        let typing: Bool
        let phase: String
        let holdsPrevious: Bool
        let canStop: Bool
    }

    /// 맨 아래 답 줄(비서 칸). 받음 전(보내는 중·앞 일·깨우는 중·확인 중)과 막힘은 nil 이라 지금 문구를 쓴다.
    /// recall(0.4.0): 지난 기록을 찾는 서버. 그 서버의 'checking' 은 진행판을 볼 때와 지난 기록을 찾을 때 둘 다라, 둘에 맞는 말로 바꾼다.
    static func line(_ reply: MessageReply, name: String, now: Date, recall: Bool = false) -> Line? {
        switch reply.state {
        case "delivered":
            // 받았지만 턴은 아직 시작 전: 움직이지 않는 점 하나와 '비서에게 전달됨'.
            return Line(label: String(localized: "\(name)에게 전달됨"), tone: .live, typing: false, phase: "delivered", holdsPrevious: false, canStop: false)
        case "working":
            let seconds = reply.since.flatMap(parseISODate).map { max(0, Int(now.timeIntervalSince($0))) } ?? 0
            if reply.slow == true {
                // 45초 넘게 아무 움직임이 없다: 경과는 늘 붙이고 [멈추기]를 단다.
                return Line(label: elapsed(String(localized: "오래 걸리고 있어요"), seconds: seconds, always: true), tone: .attention, typing: false,
                            phase: "working:slow", holdsPrevious: false, canStop: true)
            }
            let doing = reply.doing.flatMap { doings.contains($0) ? $0 : nil }
            let s = subjectParticle(name)
            let base: String
            switch doing {
            case "thinking": base = String(localized: "\(name)\(s) 생각하는 중")
            case "checking": base = recall ? String(localized: "기록을 확인하는 중") : String(localized: "진행판을 보는 중")
            case "handing": base = String(localized: "PM에게 넘기는 중")
            case "deciding": base = String(localized: "결재에 답하는 중")
            case "recording": base = String(localized: "결정을 적는 중")
            default:
                // 1분이 넘으면 지금처럼 '읽고 일하는 중 · N분째'.
                base = seconds < 60 ? String(localized: "\(name)\(s) 읽는 중") : String(localized: "\(name)\(s) 읽고 일하는 중")
            }
            // 일반 문구(신호 없음·생각하는 중)는 늦게, 구체 문구(진행판·넘기기·결재·결정)는 바로 바꾼다.
            let generic = doing == nil || doing == "thinking"
            return Line(label: elapsed(base, seconds: seconds, always: false), tone: .live, typing: true,
                        phase: "working:\(doing ?? "")", holdsPrevious: generic, canStop: false)
        default:
            return nil
        }
    }

    /// 경과 꼬리: 10초 안은 말줄임표, 10~59초는 '· 12초', 1분부터는 '· N분째'(ChatReplyBoard.elapsed 와 같은 말).
    /// `always`: 10초 안이어도 초를 붙인다(오래 걸림 줄).
    static func elapsed(_ base: String, seconds: Int, always: Bool) -> String {
        if seconds >= 60 {
            let minutes = seconds / 60
            if minutes < 60 { return String(localized: "\(base) · \(minutes)분째") }
            let hours = minutes / 60
            return hours < 24 ? String(localized: "\(base) · \(hours)시간째") : String(localized: "\(base) · \(hours / 24)일째")
        }
        if seconds >= 10 || always { return String(localized: "\(base) · \(seconds)초") }
        return base + "…"
    }
}
