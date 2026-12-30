import CoreGraphics
import Foundation
import ImageIO
import Observation

// 0.4.0 대화창에서 사이트 로그인: 카드 하나의 지금(SiteLoginModel)과 '화면 보며 로그인'(SiteLoginViewer).
// 지키는 것:
// - 비밀번호와 인증번호는 이 두 모델의 메모리에만 있다. 초안(DraftStore)·대기열·쓰기 기록·클립보드·기록 글에 넣지 않는다.
// - 비우는 때: 서버가 받았을 때, 주소가 바뀌었을 때, 세 번 틀려 멈췄을 때, 앱이 뒤로 갔을 때, 카드가 화면에서 사라졌을 때, 끝났을 때.
// - 대표가 누른 때 한 번만 보낸다. 답을 듣지 못하면 다시 보내지 않고 서버에 결과를 물어, 차례(attempt)가 그대로면 '보내지 못했다'고 한다.

/// 카드에 보일 한 줄.
struct SiteLoginLine: Equatable {
    enum Tone: Equatable { case plain, working, warning, failure }
    var tone = Tone.plain
    var text: String
    var detail: String? = nil
}

/// 카드가 지금 그릴 모양.
enum SiteLoginStage: Equatable {
    /// Mac 이 전용 브라우저를 받는 중이거나 고른 Aside 가 없다. 칸이 없고 '로그인하지 않기'만 된다(Aside 가 없으면 바꾸기도).
    case preparing
    /// 대표가 직접 정한 브라우저다. 서버가 넣거나 확인할 수 없어 Mac 에서 직접 로그인하고 누른다.
    case byHand
    /// 아이디·비밀번호 칸.
    case form
    /// 칸으로는 안 되어 화면을 보며 해야 한다.
    case page
    case code
    /// 넣는 중·확인하는 중·결과를 묻는 중.
    case working
    case unsure
    /// 화면 보기를 열어 둔 채 카드로 돌아왔다.
    case viewing
    case done, closed

    static func of(card: DecisionSiteLogin, state: SiteLoginState?, asking: Bool) -> SiteLoginStage {
        if card.state == .done { return .done }
        if card.state == .closed { return .closed }
        let chosen = state == nil ? card.browser : state?.browser
        let byHand = if case .custom? = chosen { true } else { false }
        guard let state else {
            if card.state == .checking || asking { return .working }
            if byHand { return .byHand }
            return fillable(card.fields, card.viewOnly) ? .form : .page
        }
        switch state.phase {
        case .done: return .done
        case .closed: return .closed
        case .preparing: return .preparing
        case .sending, .checking: return .working
        case _ where asking: return .working
        case _ where byHand: return .byHand
        case .code: return .code
        case .view: return .viewing
        case .unsure: return .unsure
        case .ready, .ended: return state.reason != .tooMany && fillable(state.fields, state.viewOnly) ? .form : .page
        // 이 앱이 모르는 새 단계: 칸을 보이지 않고, 화면 보기와 직접 하는 길만 둔다.
        case .unknown: return .page
        }
    }
    private static func fillable(_ fields: SiteLoginFields, _ viewOnly: SiteLoginViewOnly?) -> Bool { viewOnly == nil && (fields.id || fields.password) }
}

@MainActor @Observable final class SiteLoginModel {
    enum Work: Equatable { case submit, check, sure, show, stop }
    enum Notice: Equatable {
        /// 답을 듣지 못했는데, 물어보니 서버가 받지 않았다. 칸은 그대로다.
        case notSent
        /// 누르기 전에 주소가 바뀌었다. 칸을 비웠다.
        case moved
        /// 앱을 벗어나거나 카드가 화면에서 사라져 비밀번호를 지웠다.
        case cleared
        /// 넣는 중이거나 번호를 기다리던 화면이 닫혔다(서버가 다시 켜짐). 넣은 것이 없거나 이어 갈 수 없다.
        case reset
        /// Mac 에 로그인 창을 열었다.
        case opened
        case refused(String)
    }

    let id: String
    private(set) var card: DecisionSiteLogin
    private(set) var state: SiteLoginState?
    private(set) var work: Work?
    private(set) var notice: Notice?
    /// 보낸 뒤 답을 듣지 못했다. 결과를 물어보는 중이다(값은 보낸 때의 차례).
    private(set) var asking: String?
    /// 상태를 읽지 못하고 있다.
    private(set) var unreachable = false
    /// 서버가 이 카드의 상태 조회를 거절했다(4xx). 카드가 바뀔 때까지 스스로 다시 묻지 않는다.
    private(set) var refused = false
    /// 사이트가 이 브라우저의 로그인을 막아 서버가 카드를 닫는다. 닫힌 카드가 오기 전에도 까닭을 보인다.
    private(set) var blockedBySite = false

    var loginID = ""
    var password = "" { didSet { if notice == .cleared, !password.isEmpty { notice = nil } } }
    var code = "" { didSet { if notice == .cleared, !code.isEmpty { notice = nil } } }
    /// '다른 방법'을 펼쳤다. 목록이 카드를 다시 만들어도 남게 여기에 둔다.
    var showsOther = false
    /// 처음 보는 사이트라 주소를 한 번 더 묻는 중.
    var confirming = false
    private var confirmedOrigin: String?

    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var refreshing = false
    @ObservationIgnored private var visible = 0
    @ObservationIgnored private var hiding: Task<Void, Never>?
    @ObservationIgnored var hideDelay: Duration = .milliseconds(1_500)

    init(id: String, card: DecisionSiteLogin) { self.id = id; self.card = card }

    // MARK: 보이는 값

    var origin: String { state?.origin ?? card.origin }
    var host: String { state?.host ?? card.host }
    var domain: String { state?.domain ?? card.domain }
    var fields: SiteLoginFields { state?.fields ?? card.fields }
    var viewOnly: SiteLoginViewOnly? { state == nil ? card.viewOnly : state?.viewOnly }
    var newSite: Bool { state?.newSite ?? card.newSite }
    var browser: WebBrowserChoice { (state == nil ? card.browser : state?.browser) ?? .own }
    /// Aside 를 골랐는데 그 Mac 에 없다. 저절로 바꾸지 않고 바꾸는 단추를 보인다.
    var asideMissing: Bool { stage == .preparing && state?.reason == .noAside }
    var stage: SiteLoginStage { .of(card: card, state: state, asking: asking != nil) }
    var line: SiteLoginLine? { SiteLoginText.line(stage: stage, state: state, notice: notice, asking: asking != nil, unreachable: unreachable, browser: browser) }
    var hasSecret: Bool { !password.isEmpty || !code.isEmpty }
    /// 다른 일이 브라우저를 쓰는 중에는 누르지 못한다. 비면 다시 켜질 뿐 저절로 넣지 않는다.
    var canSubmit: Bool {
        guard work == nil, asking == nil, state?.busy == nil else { return false }
        switch stage {
        case .code: return !code.isEmpty
        case .form: return (!fields.id || !trimmedID.isEmpty) && (!fields.password || !password.isEmpty)
        default: return false
        }
    }
    private var trimmedID: String { loginID.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// 다시 물어볼 간격. nil 이면 묻지 않는다.
    var pollSeconds: Int? {
        if refused { return nil }
        if asking != nil { return 2 }
        if unreachable { return 5 }
        switch state?.phase {
        case .sending, .checking: return 1
        case .preparing: return state?.reason == nil ? 2 : 10
        case .code, .view, .unsure: return 10
        case .done, .closed: return nil
        default: return state?.busy != nil ? 5 : state == nil && card.state == .checking ? 1 : nil
        }
    }

    // MARK: 비우기

    func clearSecrets() {
        if !password.isEmpty { password = "" }
        if !code.isEmpty { code = "" }
    }
    /// 앱이 뒤로 갔다. 적던 비밀번호와 인증번호를 지우고(아이디는 남긴다), 돌아왔을 때 왜 비었는지 알린다.
    func leftApp() {
        guard hasSecret else { return }
        clearSecrets(); notice = .cleared
    }
    func appeared() { visible += 1; hiding?.cancel(); hiding = nil }
    /// 목록은 카드를 잠깐 떼었다 다시 붙이기도 한다. 잠시 기다려도 돌아오지 않으면 지운다.
    func disappeared() {
        visible = max(0, visible - 1)
        guard visible == 0 else { return }
        hiding?.cancel()
        hiding = Task { [weak self, hideDelay] in
            try? await Task.sleep(for: hideDelay)
            guard !Task.isCancelled, let self, self.visible == 0 else { return }
            self.leftApp()
        }
    }

    // MARK: 상태

    func adopt(_ next: DecisionSiteLogin) {
        guard next != card else { return }
        if state == nil, next.origin != card.origin { clearSecrets(); confirmedOrigin = nil; confirming = false }
        card = next; refused = false
        if next.state == .done || next.state == .closed { finish() }
    }
    private func finish() {
        clearSecrets(); loginID = ""; confirming = false; confirmedOrigin = nil; notice = nil; asking = nil; unreachable = false
    }

    private func apply(_ next: SiteLoginState) {
        let before = origin, waited = asking != nil || [.sending, .checking, .code].contains(state?.phase)
        if let sent = asking {
            // 차례가 그대로면 서버는 그 요청을 받지 않았다. 바뀌었으면 받은 것이라 칸을 비운다.
            if next.attempt == sent { notice = .notSent } else { clearSecrets(); notice = nil }
            asking = nil
        }
        state = next
        unreachable = false; refused = false
        if next.origin != before { clearSecrets(); confirmedOrigin = nil; confirming = false }
        if next.reason == .moved || next.reason == .tooMany { clearSecrets() }
        if ![.ready, .ended, .code].contains(next.phase) { confirming = false }
        // 누르지 않았는데 처음 단계로 돌아왔다. 말없이 빈 칸을 보이지 않는다.
        if waited, work == nil, notice == nil, next.phase == .ready, next.reason == nil, next.viewOnly == nil { notice = .reset }
        if next.phase == .done || next.phase == .closed { finish() }
    }

    /// 지금 상태를 읽는다. 누른 일이 오가는 동안에는 읽지 않고, 그 사이 늦게 온 답은 버린다.
    func refresh(_ service: any SiteLoginService) async {
        guard !refreshing, work == nil else { return }
        refreshing = true
        defer { refreshing = false }
        let ticket = epoch
        do {
            let next = try await service.siteLogin(id: id)
            guard ticket == epoch else { return }
            apply(next)
        } catch {
            guard ticket == epoch, !Self.cancelled(error) else { return }
            // 서버가 분명히 거절했으면(지워진 카드 등) 계속 묻지 않는다.
            if let refusal = error as? APIError, (400..<500).contains(refusal.status) { asking = nil; unreachable = false; refused = true } else { unreachable = true }
        }
    }
    /// 화면에 있는 동안. 바뀔 일이 있을 때만 다시 묻는다.
    func watch(_ service: any SiteLoginService) async {
        await refresh(service)
        while !Task.isCancelled, let seconds = pollSeconds {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await refresh(service)
        }
    }
    static func cancelled(_ error: Error) -> Bool { error is CancellationError || (error as? URLError)?.code == .cancelled }

    // MARK: 누른 때

    /// 로그인·확인. 처음 보는 사이트면 먼저 주소를 묻고, confirmed 로 다시 부른다.
    func submit(_ service: any SiteLoginService, confirmed: Bool = false) async {
        guard canSubmit else { return }
        let shown = origin
        notice = nil
        if confirmed { confirmedOrigin = shown; confirming = false }
        await perform(.submit, service) { [self] in
            // 아직 상태를 읽지 못했으면 먼저 읽는다. 대표가 보던 주소와 다르면 보내지 않는다.
            let now: SiteLoginState
            if let state { now = state } else {
                now = try await service.siteLogin(id: id)
                apply(now)
                guard canSubmitNow(shown) else { return }
            }
            let isCode = now.phase == .code
            if now.newSite, confirmedOrigin != now.origin { confirming = true; return }
            let value = isCode ? code.trimmingCharacters(in: .whitespacesAndNewlines) : password
            let kind: SiteLoginSubmitHead.Kind = isCode ? .code : now.fields.password ? .password : .id
            guard kind == .id || SiteLoginBody.accepts(value), trimmedID.count <= SiteLoginBody.idMax else { notice = .refused(SiteLoginText.badCharacters); return }
            let head = SiteLoginSubmitHead(attempt: now.attempt, origin: now.origin, kind: kind,
                                           id: !isCode && now.fields.id ? trimmedID : nil, confirmNew: now.newSite ? true : nil)
            var secret = kind == .id ? Data() : Data(value.utf8)
            defer { secret.resetBytes(in: 0..<secret.count) }
            do {
                let next = try await service.submitSiteLogin(id: id, head: head, secret: secret)
                clearSecrets()
                apply(next)
            } catch let refusal as APIError where Self.refusedForSure(refusal) { throw refusal } catch {
                // 갔는지 모른다(중간 장비의 502 도 그렇다). 다시 보내지 않고 차례만 물어본다.
                asking = now.attempt; refused = false
            }
        }
    }
    /// 서버가 받지 않았다고 분명히 답했는가.
    private static func refusedForSure(_ refusal: APIError) -> Bool {
        (400..<500).contains(refusal.status) || refusal.code?.hasPrefix("site_login") == true
    }
    private func canSubmitNow(_ shown: String) -> Bool {
        guard origin == shown else { notice = .moved; return false }
        return state?.busy == nil && (stage == .form || stage == .code)
    }

    /// '완료'·'로그인했어요'·'다시 확인'. sure 는 '로그인됐어요'.
    func check(_ service: any SiteLoginService, sure: Bool = false) async {
        await perform(sure ? .sure : .check, service) { [self] in apply(try await service.checkSiteLogin(id: id, sure: sure)) }
    }
    func show(_ service: any SiteLoginService) async { await perform(.show, service) { [self] in apply(try await service.showSiteLogin(id: id)); notice = .opened } }
    /// 열어 둔 화면을 닫고 카드의 칸으로 돌아온다.
    @discardableResult func stop(_ service: any SiteLoginService) async -> Bool {
        var stopped = false
        await perform(.stop, service) { [self] in apply(try await service.stopSiteLogin(id: id)); stopped = true }
        return stopped
    }
    /// 카드가 따로 보낸 일(로그인하지 않기)이 되지 않았다.
    func report(_ why: String) { notice = .refused(why) }
    func clearReport() { if case .refused? = notice { notice = nil } }
    /// 사이트가 막았다는 거절이면 적어 둔다(카드와 화면 보기 모두).
    func heard(_ refusal: APIError) { if refusal.code == "site_login_refused" { blockedBySite = true } }
    /// 화면 보기가 받은 상태.
    func viewed(_ next: SiteLoginState) { epoch += 1; notice = nil; apply(next) }

    private func perform(_ kind: Work, _ service: any SiteLoginService, _ action: @MainActor () async throws -> Void) async {
        guard work == nil else { return }
        work = kind; epoch += 1; notice = nil
        var reread = false
        do { try await action() } catch {
            if let refusal = error as? APIError, refusal.status > 0 { reread = refused(refusal) }
            else if !Self.cancelled(error) { notice = .refused(SiteLoginText.offline) }
        }
        work = nil
        if reread { await refresh(service) }
    }
    /// 거절한 이유대로 정리한다. 상태를 다시 읽어야 하면 true.
    private func refused(_ refusal: APIError) -> Bool {
        heard(refusal)
        switch refusal.code {
        case "site_login_confirm_new": confirmedOrigin = nil; confirming = true
        // 넣지 않았다. 누가 쓰는지와 비는 때는 상태의 busy 칸으로 보인다.
        case "site_login_busy": break
        case "site_login_moved", "site_login_insecure": clearSecrets(); notice = .moved
        case "site_login_too_many": clearSecrets(); notice = .refused(refusal.localizedDescription)
        case "site_login_closed", "site_login_gone": clearSecrets()
        default:
            notice = .refused(refusal.localizedDescription)
            return refusal.status == 409 || refusal.status == 503
        }
        return true
    }
}

// MARK: - 문구

/// 카드와 화면 보기의 상태 글. 화면이 아니라 여기에서 정해 시험이 읽는다.
enum SiteLoginText {
    static var offline: String { String(localized: "연결되지 않아 처리하지 못했어요. 다시 눌러 주세요") }
    static var badCharacters: String { String(localized: "입력할 수 없는 글자가 있어요. 다시 입력해 주세요") }
    static var asking: String { String(localized: "연결이 끊겼어요. 다시 연결되면 결과를 보여 드릴게요") }
    static var checking: String { String(localized: "로그인됐는지 확인하는 중이에요") }
    static var unclear: String { String(localized: "로그인됐는지 확인하지 못했어요") }
    static var stillOut: String { String(localized: "아직 로그인되지 않은 것 같아요") }
    static func done(_ host: String) -> String { String(localized: "\(host)에 로그인했어요. 하던 일을 이어서 할게요") }
    static var signedIn: String { String(localized: "로그인됨") }
    static var skipped: String { String(localized: "로그인하지 않음") }
    /// 로그인하지 않고 끝난 카드의 한 줄. 서버가 닫은 카드면 서버가 준 까닭(화면 언어로 바꿔 둔 closeReason)을 적는다.
    /// 까닭을 주지 않는 옛 서버와 대표가 '로그인하지 않기'를 고른 카드는 nil 이라 지금 글을 쓴다.
    static func closeReason(_ decision: Decision) -> String? {
        guard decision.status == "closed", decision.closeReasonText != nil,
              let why = decision.closeReason?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty else { return nil }
        return why
    }
    /// 사이트가 막았다는 답을 먼저 들었고 닫힌 카드는 아직 오지 않은 사이. 서버가 곧 줄 까닭과 같은 글이다.
    static var refusedBySite: String { ServerText.render(ServerTextRef(code: "card.site_login_refused")) ?? skipped }
    /// 화면 보기가 끝난 까닭. 시간이 지나 닫힌 것은 로그인 화면의 다른 글처럼 말한다.
    static func ended(_ refusal: APIError) -> String {
        refusal.code == "site_login_gone" ? String(localized: "시간이 지나 화면을 닫았어요. 다시 시작해 주세요") : refusal.localizedDescription
    }
    /// 비밀번호 칸 아래의 약속. 고른 브라우저에 맞는 말만 한다: Aside 가 저장하는지는 IAMCEO 가 정하지 못한다.
    static func promise(_ browser: WebBrowserChoice) -> String {
        browser == .aside ? String(localized: "비밀번호는 AI에게 보내지 않아요. Aside에 저장되는지는 Aside 설정에 따라 달라요.")
            : String(localized: "비밀번호는 저장하지 않고 AI에게도 보내지 않아요.")
    }
    static func busy(_ project: String?) -> String {
        if let project, !project.isEmpty { return String(localized: "다른 작업(\(project))이 브라우저를 쓰고 있어요. 끝나면 로그인할 수 있어요") }
        return String(localized: "다른 작업이 브라우저를 쓰고 있어요. 끝나면 로그인할 수 있어요")
    }
    static func viewOnly(_ why: SiteLoginViewOnly?, _ browser: WebBrowserChoice = .own) -> String {
        switch why {
        case .keypad: String(localized: "보안 키패드를 쓰는 사이트예요. 화면을 보며 로그인해 주세요")
        case .captcha: String(localized: "보안 문자를 입력해야 하는 사이트예요. 화면을 보며 로그인해 주세요")
        case .manyPasswords: String(localized: "비밀번호 칸이 여러 개인 화면이에요. 화면을 보며 로그인해 주세요")
        case .insecure where browser == .aside: String(localized: "비밀번호를 암호화하지 않고 보내는 사이트라 여기서는 입력할 수 없어요. 꼭 필요하면 Mac의 Aside에서 직접 로그인해 주세요")
        case .insecure: String(localized: "비밀번호를 암호화하지 않고 보내는 사이트라 여기서는 입력할 수 없어요. 꼭 필요하면 Mac에서 로그인 창을 열어 직접 로그인해 주세요")
        case .noForm, .unknown, nil: String(localized: "카드에서 바로 로그인할 수 없는 사이트예요. 화면을 보며 로그인해 주세요")
        }
    }

    static func line(stage: SiteLoginStage, state: SiteLoginState?, notice: SiteLoginModel.Notice?, asking lost: Bool, unreachable: Bool, browser: WebBrowserChoice) -> SiteLoginLine? {
        switch stage {
        case .done, .closed: return nil
        case .preparing:
            var line = preparing(state)
            // 받는 모습은 그대로 두고, 방금 누른 것이 안 된 까닭을 아래에 붙인다.
            if case .refused(let why)? = notice { line.detail = why }
            return line
        case .working:
            if lost { return .init(tone: .working, text: asking) }
            return .init(tone: .working, text: state?.phase == .sending ? String(localized: "사이트에 입력하는 중이에요") : checking)
        default: break
        }
        switch notice {
        case .notSent: return .init(tone: .warning, text: String(localized: "연결이 끊겨 입력하지 못했어요. 다시 눌러 주세요"))
        case .moved: return moved
        case .cleared where stage == .code: return .init(text: String(localized: "화면을 벗어나서 보안을 위해 인증번호를 지웠어요. 다시 입력해 주세요"))
        case .cleared: return .init(text: String(localized: "화면을 벗어나서 보안을 위해 비밀번호를 지웠어요. 다시 입력해 주세요"))
        case .reset: return .init(tone: .warning, text: String(localized: "로그인 화면이 중간에 닫혔어요. 다시 로그인해 주세요"))
        case .opened where browser == .aside: return .init(text: String(localized: "Mac의 Aside에 로그인 화면을 열었어요. 20분 안에 로그인한 뒤 '로그인했어요'를 눌러 주세요"))
        case .opened: return .init(text: String(localized: "Mac에 'Google Chrome for Testing' 창을 열었어요. 20분 안에 로그인한 뒤 '로그인했어요'를 눌러 주세요"))
        case .refused(let why): return .init(tone: .failure, text: why)
        case nil: break
        }
        if let busy = state?.busy { return .init(tone: .warning, text: Self.busy(busy.project)) }
        let warning = state?.lockWarning == true ? String(localized: "한 번 더 틀리면 사이트가 계정을 잠글 수 있어요") : nil
        // 번호나 비밀번호를 물으며 처음 보는 주소로 넘어갔다. 카드에서 본 주소가 아니라고 먼저 알린다.
        if state?.newSite == true, stage == .code || state?.reason == .passwordNext {
            return .init(tone: .warning, text: String(localized: "로그인 화면이 다른 주소로 넘어갔어요. 위 주소가 맞는지 확인해 주세요"))
        }
        switch state?.reason {
        case .wrong where state?.fields.password == false: return .init(tone: .failure, text: String(localized: "다음으로 넘어가지 않았어요. 아이디를 확인해 주세요"))
        case .wrong: return .init(tone: .failure, text: String(localized: "로그인되지 않았어요. 아이디와 비밀번호를 확인해 주세요"), detail: warning)
        case .wrongCode: return .init(tone: .failure, text: String(localized: "인증번호가 맞지 않아요. 새로 받으려면 '화면 보기'를 눌러 주세요"))
        case .moved: return moved
        case .tooMany: return .init(tone: .warning, text: String(localized: "세 번 시도해도 로그인되지 않아 멈췄어요. 화면을 보며 로그인하거나 사이트의 '비밀번호 찾기'를 이용해 주세요"))
        case .passwordNext: return .init(text: String(localized: "아이디를 입력했어요. 이제 비밀번호를 입력해 주세요"))
        case .changePassword: return .init(tone: .warning, text: String(localized: "로그인된 것 같지만 사이트에서 비밀번호를 바꾸라고 해요. 화면을 보며 바꿔 주세요"))
        case .blocked: return .init(tone: .warning, text: String(localized: "사이트에서 사람인지 확인하고 있어요. 화면을 보며 계속해 주세요"))
        case .codeLocked: return .init(tone: .warning, text: String(localized: "인증번호가 세 번 맞지 않아 멈췄어요. 화면에서 새 인증번호를 받아 계속해 주세요"))
        case .stillOut: return .init(tone: .warning, text: stillOut, detail: warning)
        case .unclear: return .init(tone: .warning, text: unclear, detail: warning)
        case .expired: return .init(text: String(localized: "시간이 지나 로그인 화면을 닫았어요. 다시 로그인해 주세요"))
        case .failed: return .init(tone: .failure, text: String(localized: "Mac의 브라우저에서 로그인 화면을 열지 못했어요. Mac의 인터넷 연결을 확인하고 다시 로그인해 주세요"))
        case .noSpace, .noInternet, .browserFailed, .noAside, .unknown, nil: break
        }
        if stage == .byHand, case .custom(let name) = browser { return .init(text: String(localized: "Mac의 \(name)에서 로그인한 뒤 '로그인했어요'를 눌러 주세요")) }
        if stage == .viewing { return .init(text: String(localized: "로그인 화면이 열려 있어요")) }
        if stage == .unsure { return .init(tone: .warning, text: unclear) }
        if stage == .page { return .init(text: viewOnly(state?.viewOnly, browser)) }
        if let warning { return .init(tone: .warning, text: warning) }
        return unreachable ? .init(text: String(localized: "연결이 끊겼어요. 다시 연결되면 현재 상태를 보여 드릴게요")) : nil
    }
    private static func preparing(_ state: SiteLoginState?) -> SiteLoginLine {
        switch state?.reason {
        case .noSpace: return .init(tone: .warning, text: String(localized: "Mac의 저장 공간이 부족해 브라우저를 받지 못했어요. 남은 공간이 3GB 이상이 되면 자동으로 다시 받아요."))
        case .noInternet: return .init(tone: .warning, text: String(localized: "Mac이 인터넷에서 브라우저를 받지 못했어요. 연결되면 자동으로 다시 받아요."))
        case .browserFailed: return .init(tone: .warning, text: String(localized: "이 Mac에서 전용 브라우저를 켜지 못했어요. 잠시 뒤 자동으로 다시 시도해요."))
        case .noAside: return .init(tone: .warning, text: String(localized: "Mac에서 Aside를 찾지 못했어요. Aside를 다시 설치하거나 IAMCEO 브라우저로 바꾸면 이어서 할 수 있어요"))
        default: break
        }
        // 다 받았거나(100) 받을 것이 없는 Aside 다: 서버가 카드의 주소를 열어 보는 동안이다.
        if state?.browser == .aside || state?.progress?.percent == 100 { return .init(tone: .working, text: String(localized: "로그인 화면을 여는 중이에요")) }
        guard let percent = state?.progress?.percent else {
            return .init(tone: .working, text: state?.progress?.updating == true ? String(localized: "전용 브라우저를 업데이트하는 중이에요")
                : String(localized: "전용 브라우저를 받는 중이에요. 약 200MB이고 처음 한 번만 받아요."))
        }
        let amount = "\(percent)%"
        return .init(tone: .working, text: state?.progress?.updating == true ? String(localized: "전용 브라우저를 업데이트하는 중이에요 (\(amount))")
            : String(localized: "전용 브라우저를 받는 중이에요 (\(amount)). 약 200MB이고 처음 한 번만 받아요."))
    }
    private static var moved: SiteLoginLine { .init(tone: .warning, text: String(localized: "로그인 화면이 바뀌어 입력하지 않았어요. 위 주소가 맞는지 확인하고 다시 눌러 주세요")) }
}

// MARK: - 화면 보며 로그인

/// Mac 브라우저의 그 탭 하나를 보고 누른다. 그림과 넣을 글자는 메모리에만 있다.
@MainActor @Observable final class SiteLoginViewer {
    enum Link: Equatable { case opening, live, lost, elsewhere, ended(String) }
    enum Hint: Equatable {
        /// 앱을 벗어났다가 돌아왔다(인증 앱에서 승인).
        case returned
        case needsField, needsPassword, uncertain
        case refused(String)
        var text: String {
            switch self {
            case .returned: String(localized: "인증을 마쳤다면 사이트의 확인 버튼도 눌러 주세요")
            case .needsField: String(localized: "화면에서 입력할 칸을 먼저 눌러 주세요")
            case .needsPassword: String(localized: "비밀번호 칸이 아니에요. 눈 버튼을 눌러 글자가 보이게 바꾼 뒤 입력해 주세요")
            case .uncertain: String(localized: "입력됐는지 확인하지 못했어요. 화면을 보고 필요하면 다시 입력해 주세요")
            case .refused(let why): why
            }
        }
    }

    let model: SiteLoginModel
    private(set) var link = Link.opening
    private(set) var frame: SiteLoginFrame?
    private(set) var picture: CGImage?
    /// 다시 열 때마다 바뀐다. 화면이 이것으로 물어보는 일을 다시 시작한다.
    private(set) var round = 0
    private(set) var entering = false
    var hint: Hint?
    /// 처음 보는 주소라 넣기 전에 한 번 더 묻는 중. 값은 그 주소다.
    private(set) var confirming: String?
    var text = ""
    /// 가림이 처음 값이다. 바꿀 때는 적던 것을 지운다.
    var hidden = true { didSet { if hidden != oldValue, !text.isEmpty { text = "" } } }

    @ObservationIgnored private var key: String?
    @ObservationIgnored private var queue: [SiteLoginInput] = []
    @ObservationIgnored private var sending = false

    init(model: SiteLoginModel) { self.model = model }

    /// 지금 글자가 들어갈 주소. 초점이 다른 사이트의 틀 안에 있으면 그 주소다.
    var address: String? { frame.map { $0.focus?.origin ?? $0.origin } }
    /// 비밀번호 칸을 눌러 둔 동안에는 보이게 바꿀 수 없다.
    var canReveal: Bool { frame?.focus?.password != true }
    var canEnter: Bool { link == .live && !entering && !text.isEmpty }
    /// 화면이 닫혔거나 다른 기기가 보고 있다. 할 수 있는 일은 가운데의 단추 하나라 입력칸과 키를 그리지 않는다.
    var closed: Bool { switch link { case .ended, .elsewhere: true; case .opening, .live, .lost: false } }
    /// 사이트에서 누른 칸이 비밀번호 칸이 아닌데 가리고 입력하는 중이다. 가린 글은 비밀번호 칸에만 보내므로 먼저 보이게 바꿔야 한다.
    var needsReveal: Bool { hidden && frame?.focus.map { !$0.password } ?? false }
    /// 입력칸의 안내 글.
    var prompt: String {
        if !hidden { return String(localized: "칸을 누른 뒤 여기에 입력") }
        return needsReveal ? String(localized: "눈 버튼을 누른 뒤 입력") : String(localized: "비밀번호 칸을 누른 뒤 입력")
    }

    /// 앞 화면의 그림과 번호를 남기지 않는다. 남으면 옛 그림을 보며 새 화면을 누르게 된다.
    func restart() { key = nil; frame = nil; picture = nil; link = .opening; hint = nil; confirming = nil; queue = []; round += 1 }
    func cancelConfirm() { confirming = nil }
    func returned() { if link != .opening, frame != nil { hint = .returned } }
    func close() { text = ""; confirming = nil; queue = []; picture = nil; frame = nil }

    func run(_ service: any SiteLoginService, width: Int, height: Int) async {
        while !Task.isCancelled {
            do {
                guard let key else {
                    if case .ended = link { return }
                    if link == .elsewhere { return }
                    let start = try await service.viewSiteLogin(id: model.id, width: min(1_600, max(320, width)), height: min(1_600, max(320, height)))
                    self.key = start.key
                    frame = nil; picture = nil
                    model.viewed(start.state)
                    continue
                }
                if let next = try await service.siteLoginFrame(id: model.id, key: key, after: frame?.seq ?? 0) { show(next) }
                else { try await Task.sleep(for: .milliseconds(100)) }
                if link != .live { link = .live }
            } catch {
                if Task.isCancelled || SiteLoginModel.cancelled(error) { return }
                if let refusal = error as? APIError, (400..<500).contains(refusal.status) || refusal.code?.hasPrefix("site_login") == true {
                    // 끝난 화면은 저절로 다시 열지 않는다. 다른 기기와 번갈아 빼앗는 일도 막는다.
                    key = nil
                    // 입력칸이 없어지므로 적던 글과 물음도 남기지 않는다.
                    text = ""; hint = nil; confirming = nil; queue = []
                    model.heard(refusal)
                    link = refusal.code == "site_login_not_viewing" ? .elsewhere : .ended(SiteLoginText.ended(refusal))
                    await model.refresh(service)
                    return
                }
                link = .lost
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
    private func show(_ next: SiteLoginFrame) {
        if let data = Data(base64Encoded: next.image), let source = CGImageSourceCreateWithData(data as CFData, nil),
           let image = CGImageSourceCreateImageAtIndex(source, 0, nil) { picture = image }
        frame = next
        if next.focus?.password == true, !hidden { hidden = true }
        if let confirming, next.focus?.origin != confirming { self.confirming = nil }
        if hint == .needsField, next.focus != nil { hint = nil }
        if hint == .needsPassword, next.focus?.password == true { hint = nil }
    }

    /// 누른 차례대로 하나씩 보낸다. 밀기가 이어지면 하나로 모은다.
    func send(_ input: SiteLoginInput, _ service: any SiteLoginService) {
        guard link == .live else { return }
        if hint != .returned { hint = nil } else if case .tap = input { hint = nil }
        if case .scroll(let x, let y, let dy) = input, case .scroll(_, _, let waiting)? = queue.last {
            queue[queue.count - 1] = .scroll(x: x, y: y, dy: max(-3, min(3, waiting + dy)))
        } else if queue.count < 20 { queue.append(input) }
        guard !sending else { return }
        sending = true
        Task { [self] in
            defer { sending = false }
            while !queue.isEmpty, let key {
                let next = queue.removeFirst()
                do { try await service.siteLoginInput(id: model.id, key: key, input: next) }
                catch { if let refusal = error as? APIError, refusal.status > 0 { hint = .refused(refusal.localizedDescription) }; queue = [] }
            }
        }
    }

    /// 초점이 있는 칸에 한 번 넣는다. 답을 듣지 못해도 다시 넣지 않는다. confirmed 는 대표가 물음에 '넣기'로 답한 주소다.
    func enter(_ service: any SiteLoginService, confirmed: String? = nil) async {
        guard canEnter, let key else { return }
        confirming = nil
        guard let focus = frame?.focus else { hint = .needsField; return }
        guard !hidden || focus.password else { hint = .needsPassword; return }
        guard SiteLoginBody.accepts(text) else { hint = .refused(SiteLoginText.badCharacters); return }
        entering = true; hint = nil
        defer { entering = false }
        var secret = Data(text.utf8)
        defer { secret.resetBytes(in: 0..<secret.count) }
        do {
            try await service.siteLoginText(id: model.id, key: key, head: .init(origin: focus.origin, hidden: hidden, confirmNew: confirmed == focus.origin ? true : nil), secret: secret)
            text = ""
        } catch {
            guard let refusal = error as? APIError, refusal.status > 0 else { text = ""; hint = .uncertain; return }
            // 넣지 않았다. 적던 것은 두고 주소를 묻는다.
            if refusal.code == "site_login_confirm_new" { confirming = focus.origin; return }
            // 아직 넣지 않았다. 주소가 바뀐 때만 적던 것을 지운다.
            if refusal.code == "site_login_moved" || refusal.code == "site_login_insecure" { text = "" }
            hint = .refused(refusal.localizedDescription)
        }
    }
}

// MARK: - 보관소

/// 결재 번호마다 모델 하나. 대화·결재함·시트가 같은 카드를 그려도 적던 값과 상태가 하나다.
@MainActor final class SiteLoginDesk {
    private var models: [String: SiteLoginModel] = [:]

    func model(_ id: String, card: DecisionSiteLogin) -> SiteLoginModel {
        if let found = models[id] { return found }
        let made = SiteLoginModel(id: id, card: card)
        models[id] = made
        return made
    }
    /// 앱이 뒤로 갔다.
    func leftApp() { models.values.forEach { $0.leftApp() } }
    /// 다른 서버로 바뀌었다. 적던 값도 함께 버린다.
    func reset() {
        for model in models.values { model.clearSecrets(); model.loginID = "" }
        models = [:]
    }
}
