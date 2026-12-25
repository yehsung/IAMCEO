import Foundation

/// 서버가 보낸 오류·보류 문장을 화면 언어로(완성도 4차 R, B2. 2차 F 의 '코드로 가르기' 다음 단계).
///
/// - 한국어 화면: 받은 문장을 그대로 쓴다(바꾸기 전과 같다).
/// - 영어 화면: 문장이 그 코드의 대표 문장(ServerErrorText.ko)과 같으면 그 코드의 영어 문장을 쓴다.
///   '<대표 문장>: <까닭·경로>' 꼴이면 앞의 문장만 영어로 바꾸고 뒤는 그대로 둔다(0.4.0. 예: 폴더가 없습니다: /path).
///   이름·숫자가 끼어들어 대표 문장과 다르거나, 코드가 없는 옛 서버의 문장은 받은 그대로 둔다(뜻을 지어내지 않는다).
/// - 실행 엔진의 터미널 거절(core_*)은 서버 문장이 영어 내부 문구라, 영어 화면에서는 코드의 문장을 늘 쓴다.
extension ServerErrorText {
    static let alwaysFromCode: Set<String> = ["core_terminal_missing", "core_lease_required", "core_lease_other", "core_terminal_finished"]

    static func display(_ message: String, code: String?, reason: String? = nil, language: AppLanguage = AppLanguage.current) -> String {
        guard language == .en else { return message }
        for candidate in [reason, code].compactMap({ $0 }) {
            guard let entry = table[candidate] else { continue }
            if alwaysFromCode.contains(candidate) || normalized(message) == normalized(entry.ko) { return entry.en }
            if let swapped = swappedHead(message, entry) { return swapped }
        }
        return message
    }

    /// 0.2.6 Y: 코드 없이 문장만 오는 서버의 전달 안내(note·추천)를 화면 언어로. 영어 화면에서 문장이 'note_' 코드의 대표 문장과
    /// 같을 때만 그 영어 문장이다. 한국어 화면과 모르는 문장은 받은 그대로.
    static func displayNote(_ message: String, language: AppLanguage = AppLanguage.current) -> String {
        guard language == .en, let code = noteCodes[normalized(message)], let entry = table[code] else { return message }
        return entry.en
    }

    /// 0.2.6 Y: 팀장 상태 관측의 메모(statusObservation.error). 코드 'observation_<code>' 의 대표 문장과 같거나 '<대표 문장>: <폴더>' 꼴이면
    /// 영어 화면에서 그 영어 문장(폴더는 그대로). 그 밖(CLI 원문 등)은 받은 그대로.
    static func displayObservation(_ note: String, code: String, language: AppLanguage = AppLanguage.current) -> String {
        guard language == .en, let entry = table["observation_" + code] else { return note }
        // 0.4.0: 시작 지연은 로그인 기록이 없을 때 다른 문장으로 온다(코드는 같다).
        if code == "start_not_ready", isStartLogin(note), let login = table["observation_start_login"] { return login.en }
        if normalized(note) == normalized(entry.ko) { return entry.en }
        return swappedHead(note, entry) ?? note
    }

    /// 시작 지연의 메모가 '로그인하지 않아서일 수 있다'는 문장인가(서버 Mac 에 그 CLI 의 로그인 기록이 없다).
    static func isStartLogin(_ note: String?) -> Bool { note.map { matches($0, code: "observation_start_login") } ?? false }

    /// 팀원 이름이 끼어 코드가 없는 두 안내(서버 orchestrator.ts 의 '<이름>이 닫혔습니다'·'<이름>이 wait 를 부르면 전달됩니다')을 영어 화면에서 영어로.
    /// 대표나 팀이 쓴 글이 우연히 같은 꼴일 수 있어 전달 메모에만 쓴다.
    static func displayNamedNote(_ message: String, language: AppLanguage = AppLanguage.current) -> String {
        guard language == .en else { return message }
        let text = normalized(message)
        for (tails, english) in [(["이 닫혔습니다", "가 닫혔습니다"], "was closed"), (["이 wait 를 부르면 전달됩니다"], "gets this the next time they call wait")] {
            for tail in tails where text.hasSuffix(tail) && text.count > tail.count { return "\(text.dropLast(tail.count)) \(english)" }
        }
        return message
    }

    /// '<대표 문장>: <꼬리>' 의 앞 문장만 영어로. 그 꼴이 아니면 nil.
    private static func swappedHead(_ text: String, _ entry: (ko: String, en: String)) -> String? {
        let head = entry.ko + ": "
        return text.hasPrefix(head) ? entry.en + ": " + String(text.dropFirst(head.count)) : nil
    }

    private static let noteCodes: [String: String] = {
        var out: [String: String] = [:]
        for (code, entry) in table where code.hasPrefix("note_") { out[normalized(entry.ko)] = code }
        return out
    }()

    /// 코드의 대표 문장을 화면 언어로. 모르는 코드는 nil.
    static func text(_ code: String, language: AppLanguage = AppLanguage.current) -> String? {
        table[code].map { language == .en ? $0.en : $0.ko }
    }

    /// `raw` 가 이 코드의 대표 문장인가(한국어든 영어든). 문장만 남은 자리(연결 오류 줄 등)에서 코드를 되찾을 때 쓴다.
    static func matches(_ raw: String, code: String) -> Bool {
        guard let entry = table[code] else { return false }
        let text = normalized(raw)
        return text == normalized(entry.ko) || text == normalized(entry.en)
    }

    private static func normalized(_ text: String) -> String {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix(".") || value.hasSuffix("。") { value.removeLast() }
        return value
    }
}
