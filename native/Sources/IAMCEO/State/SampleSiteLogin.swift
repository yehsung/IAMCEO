#if DEBUG
import CoreGraphics
import CoreText
import Foundation
import ImageIO

/// 0.4.0 '대화창에서 사이트 로그인'의 화면 견본과 시험. 출시판에는 들어가지 않는다.
/// `--demo --secretary-preview --secretary-first --screen chat --site-login <갈래[,갈래…]|all>`
/// - 갈래마다 카드 한 장과 비서 글 한 줄을 대화 끝에 넣는다. 칸에 적고 누르면 넣는 중 → 확인하는 중 → 끝으로 넘어간다(`codeflow` 는 인증번호를 거친다).
/// - `--site-login-browser` 를 더하면 화면 보기를 바로 연다. `--site-login-frame login|form|password|dialog|popup|insecure|elsewhere|ended` 로 그 화면을 고른다.
/// - `--site-login-others` 는 카드의 '다른 방법'을 펼친 채로 연다.
/// 주소는 모두 지어낸 것이고, 적은 값은 어디에도 보내거나 남기지 않는다.
enum SampleSiteLogin {
    typealias Object = [String: Any]

    enum Kind: String, CaseIterable, Sendable {
        case ready, new, idonly, password, wrong, wrong2, locked, sending, checking, code, wrongcode, codeflow
        case unsure, stillout, change, blocked, expired, failed, busy, moved, keypad, captcha, noform, view, long
        case preparing, updating, nospace, nointernet, nobrowser
        /// 고른 브라우저가 Aside 일 때(칸, Mac 에서 직접), 그 Mac 에 없을 때, 대표가 직접 정한 브라우저일 때.
        case aside, asideinsecure, noaside, byhand
        case lost, done, skipped, manual
    }

    static func kinds(_ text: String?) -> [Kind] {
        guard let text else { return [] }
        // manual 은 능력 값을 끄므로 따로만 본다.
        return text == "all" ? Kind.allCases.filter { $0 != .manual } : text.split(separator: ",").compactMap { Kind(rawValue: String($0)) }
    }
    static func decisionID(_ kind: Kind) -> String { "d-site-\(kind.rawValue)" }

    /// 카드 하나의 가짜 상태.
    struct Row {
        let kind: Kind
        var state: Object
        /// 물어볼 때마다 하나씩 넘어갈 단계.
        var next: [Object] = []
        var key: String?
        var seq = 0
        var frame: String = LaunchOptions.value(after: "--site-login-frame") ?? "login"
        var size = CGSize(width: 390, height: 640)
        var round = 1
        var english = false
    }

    // MARK: 카드와 상태

    static func place(_ kind: Kind) -> (host: String, domain: String) {
        kind == .long ? ("signin.accounts.members.customer-center.example.kr", "example.kr") : ("go.example.kr", "example.kr")
    }

    static func card(_ kind: Kind, language: AppLanguage) -> Object {
        let en = language == .en, (host, domain) = place(kind)
        var card: Object = ["origin": "https://\(host)", "host": host, "domain": domain, "by": en ? "Map data" : "지도 자료",
                            "reason": en ? "Download the public map files" : "공개 지도 자료 받기",
                            "fields": ["id": true, "password": kind != .idonly], "state": "asked"]
        if kind == .ready || kind == .long { card["from"] = "map.example.kr" }
        if kind == .new { card["newSite"] = true }
        if let why = viewOnly(kind) { card["viewOnly"] = why; card["fields"] = ["id": false, "password": false] }
        if let chosen = browser(kind) { card["browser"] = chosen }
        if kind == .byhand { card["fields"] = ["id": false, "password": false] }
        if kind == .done { card["state"] = "done"; card["doneBy"] = "form" }
        if kind == .skipped { card["state"] = "closed" }
        return card
    }
    private static func viewOnly(_ kind: Kind) -> String? {
        switch kind {
        case .keypad: "keypad"
        case .captcha: "captcha"
        case .noform: "no_form"
        case .asideinsecure: "insecure"
        default: nil
        }
    }
    private static func browser(_ kind: Kind) -> Object? {
        switch kind {
        case .aside, .asideinsecure, .noaside: ["kind": "aside"]
        case .byhand: ["kind": "custom", "name": "Claude in Chrome"]
        default: nil
        }
    }

    static func row(_ kind: Kind, language: AppLanguage = .ko) -> Row {
        let (host, domain) = place(kind)
        var state: Object = ["id": decisionID(kind), "phase": "ready", "attempt": "a1", "origin": "https://\(host)", "host": host, "domain": domain,
                             "fields": ["id": kind != .password, "password": kind != .idonly], "wrong": 0]
        func set(_ phase: String, _ reason: String? = nil) { state["phase"] = phase; if let reason { state["reason"] = reason } }
        if let why = viewOnly(kind) { state["viewOnly"] = why; state["fields"] = ["id": false, "password": false] }
        if let chosen = browser(kind) { state["browser"] = chosen }
        switch kind {
        case .ready, .idonly, .keypad, .captcha, .noform, .long, .lost, .codeflow, .manual, .aside, .asideinsecure: break
        case .byhand: state["fields"] = ["id": false, "password": false]
        case .preparing: set("preparing"); state["progress"] = ["percent": 42]
        case .updating: set("preparing"); state["progress"] = ["percent": 80, "updating": true] as Object
        case .nospace: set("preparing", "no_space")
        case .nointernet: set("preparing", "no_internet")
        case .nobrowser: set("preparing", "browser_failed")
        case .noaside: set("preparing", "no_aside")
        case .new: state["newSite"] = true
        case .password: set("ready", "password_next")
        case .wrong: set("ready", "wrong"); state["wrong"] = 1
        case .wrong2: set("ready", "wrong"); state["wrong"] = 2; state["lockWarning"] = true
        case .locked: set("ended", "too_many"); state["wrong"] = 3; state["lockWarning"] = true
        case .sending: set("sending")
        case .checking: set("checking")
        case .code: set("code")
        case .wrongcode: set("code", "wrong_code")
        case .unsure: set("unsure", "unclear")
        case .stillout: set("unsure", "still_out")
        case .change: set("unsure", "change_password")
        case .blocked: set("unsure", "blocked")
        case .expired: set("ended", "expired")
        case .failed: set("ended", "failed")
        case .busy: state["busy"] = ["project": language == .en ? "Support inbox automation" : "고객 문의 자동화"]
        case .moved: set("ready", "moved"); state["origin"] = "https://login.example.kr"; state["host"] = "login.example.kr"
        case .view: set("view"); state["viewing"] = false
        case .done: set("done")
        case .skipped: set("closed")
        }
        return Row(kind: kind, state: state, english: language == .en)
    }

    /// 결재와 그것을 가리키는 비서 글. `base` 는 자료의 보통 결재와 비서 글(칸을 빠뜨리지 않으려고 고쳐 쓴다).
    static func add(_ kinds: [Kind], to seed: inout SampleSecretaryWorkspace.Seed, now: Date, language: AppLanguage) {
        guard var decisions = seed.state["decisions"] as? [Object], let base = decisions.first(where: { $0["status"] as? String == "open" }),
              let note = seed.messages.last(where: { $0["memberId"] as? String == SampleSecretaryWorkspace.secretaryID }) else { return }
        let en = language == .en
        for (index, kind) in kinds.enumerated() {
            let (host, _) = place(kind), at = SampleWorkspace.format(now.addingTimeInterval(Double(index - kinds.count) - 5))
            var decision = base
            decision["id"] = decisionID(kind)
            decision["title"] = en ? "Sign in to \(host)" : "\(host) 로그인이 필요해요"
            decision["detail"] = ""
            decision["options"] = [["k": "done", "label": en ? "I've signed in" : "로그인했어요"], ["k": "skip", "label": en ? "Don't sign in" : "로그인하지 않기"]]
            decision["rec"] = NSNull(); decision["createdAt"] = at; decision["updatedAt"] = at
            decision["siteLogin"] = card(kind, language: language)
            if kind == .done || kind == .skipped {
                decision["status"] = "delivered"; decision["choice"] = kind == .done ? "done" : "skip"; decision["answeredAt"] = at; decision["deliveredAt"] = at
            }
            decisions.append(decision)
            var message = note
            for key in ["choices", "memory", "replyTo"] { message.removeValue(forKey: key) }
            message["id"] = "sa-site-\(kind.rawValue)"; message["at"] = at; message["kind"] = "알림"; message["title"] = ""
            message["decisionId"] = decisionID(kind)
            message["body"] = kind == .new
                ? en ? "Sign-in is needed for \(host). It's your first sign-in on this site through IAMCEO, so check that the address is right."
                    : "\(host)에 로그인이 필요해요. IAMCEO에서 처음 로그인하는 사이트라 주소가 맞는지 먼저 확인해 주세요."
                : en ? "Sign in to \(host) and I'll pick up where we left off." : "\(host)에 로그인하면 하던 일을 이어서 할게요."
            seed.messages.append(message)
        }
        seed.state["decisions"] = decisions
    }

    // MARK: 요청

    enum Answer { case json(Object, Int), empty, refuse(String, Int), lost }
    /// 가짜 서버의 답. completed 면 부른 쪽이 결재를 끝낸다.
    static func answer(_ row: inout Row, method: String, action: String?, input: Object, body: Data?, key: String?, after: Int) -> (answer: Answer, completed: Bool) {
        func state(_ code: Int = 200) -> Answer { .json(row.state, code) }
        func step(_ phase: String, _ reason: String? = nil) -> Object { reason.map { ["phase": phase, "reason": $0] } ?? ["phase": phase] }
        func move(_ to: Object) {
            row.state.removeValue(forKey: "reason")
            row.state.merge(to) { $1 }
        }
        func renew() { row.round += 1; row.state["attempt"] = "a\(row.round)" }
        switch (method, action) {
        case ("GET", nil):
            if !row.next.isEmpty { move(row.next.removeFirst()) }
            return (state(), row.state["phase"] as? String == "done")
        case ("POST", "submit"):
            let line = body?.split(separator: 0x0A, maxSplits: 1, omittingEmptySubsequences: false).first.map { Data($0) } ?? Data()
            let head = (try? JSONSerialization.jsonObject(with: line)) as? Object ?? [:]
            guard head["attempt"] as? String == row.state["attempt"] as? String else { return (.refuse("site_login_stale", 409), false) }
            guard head["origin"] as? String == row.state["origin"] as? String else { return (.refuse("site_login_moved", 409), false) }
            if row.kind == .new, head["confirmNew"] as? Bool != true { return (.refuse("site_login_confirm_new", 409), false) }
            // 받기 전에 끊긴 때: 차례가 그대로다.
            if row.kind == .lost { return (.lost, false) }
            renew(); move(step("sending"))
            let kind = head["kind"] as? String
            if kind == "id" { row.next = [step("checking"), ["phase": "ready", "reason": "password_next", "fields": ["id": false, "password": true]]] }
            else if row.kind == .codeflow, kind == "password" { row.next = [step("checking"), step("code")] }
            else { row.next = [step("sending"), step("checking"), step("checking"), step("done")] }
            return (state(202), false)
        case ("POST", "check"):
            renew()
            // 직접 정한 브라우저는 서버가 확인할 수 없어 누름을 그대로 믿는다.
            if input["sure"] as? Bool == true || row.kind == .byhand { move(step("done")); return (state(202), true) }
            move(step("checking")); row.next = [step("checking"), step("unsure", "unclear")]
            return (state(202), false)
        case ("POST", "show"): renew(); move(step("ready")); return (state(), false)
        case ("DELETE", nil): renew(); row.key = nil; move(step("ready")); row.state.removeValue(forKey: "viewing"); return (state(), false)
        case ("POST", "view"):
            guard row.frame != "ended" else { return (.refuse("site_login_gone", 409), false) }
            renew(); row.key = "k\(row.round)"; row.seq += 1; row.state["viewing"] = true; move(step("view"))
            row.size = CGSize(width: input["width"] as? Int ?? 390, height: input["height"] as? Int ?? 640)
            return (.json(["state": row.state, "key": row.key ?? ""], 200), false)
        case (_, let action?) where ["frame", "input", "text"].contains(action):
            guard let mine = row.key, mine == key, row.frame != "elsewhere" else { return (.refuse("site_login_not_viewing", 403), false) }
            if action == "frame" { return (row.seq > after ? .json(frame(row), 200) : .empty, false) }
            row.seq += 1
            if action == "input" {
                switch input["kind"] as? String {
                case "tap":
                    let y = input["y"] as? Double ?? 0
                    row.frame = (0.34...0.42).contains(y) ? "password" : (0.24..<0.34).contains(y) ? "id" : "login"
                case "answer": row.frame = "login"
                default: break
                }
            }
            return (.empty, false)
        default: return (.refuse("not_found", 404), false)
        }
    }

    // MARK: 가짜 화면

    private static func frame(_ row: Row) -> Object {
        let origin = row.state["origin"] as? String ?? "", host = row.state["host"] as? String ?? "", domain = row.state["domain"] as? String ?? ""
        var frame: Object = ["seq": row.seq, "image": picture(row).base64EncodedString(), "origin": origin, "host": host, "domain": domain, "secure": row.frame != "insecure"]
        switch row.frame {
        case "password": frame["focus"] = ["origin": origin, "password": true] as Object
        case "id": frame["focus"] = ["origin": origin, "password": false] as Object
        case "form": frame["form"] = true
        case "popup": frame["popup"] = true; frame["origin"] = "https://social.example.com"; frame["host"] = "social.example.com"; frame["domain"] = "example.com"
        case "dialog": frame["dialog"] = ["text": row.english ? "Sign out on other devices and continue?" : "다른 기기의 로그인을 끊고 계속할까요?"]
        default: break
        }
        return frame
    }
    private static func picture(_ row: Row) -> Data {
        let scale: CGFloat = 2, size = row.size, width = Int(size.width * scale), height = Int(size.height * scale)
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return Data() }
        func gray(_ value: CGFloat) -> CGColor { CGColor(srgbRed: value, green: value, blue: value, alpha: 1) }
        let blue = CGColor(srgbRed: 0.12, green: 0.37, blue: 0.75, alpha: 1)
        context.scaleBy(x: scale, y: scale)
        context.setFillColor(gray(1)); context.fill(CGRect(origin: .zero, size: size))
        /// 위에서부터의 비율로 놓는다.
        func box(_ top: CGFloat, _ tall: CGFloat, fill: CGColor?, line: CGColor?, thick: CGFloat = 1) {
            let rect = CGRect(x: 24, y: size.height * (1 - top - tall), width: size.width - 48, height: size.height * tall)
            if let fill { context.setFillColor(fill); context.fill(rect) }
            if let line { context.setStrokeColor(line); context.stroke(rect, width: thick) }
        }
        /// `middle`: 글 가운데가 놓일 자리. 칸의 높이가 달라져도 글이 칸 가운데에 있다.
        func text(_ value: String, middle: CGFloat, x: CGFloat = 36, size points: CGFloat = 15, color: CGColor) {
            let font = CTFontCreateUIFontForLanguage(.system, points, "ko" as CFString) ?? CTFontCreateWithName("Helvetica" as CFString, points, nil)
            let words = NSAttributedString(string: value, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font,
                                                                       NSAttributedString.Key(kCTForegroundColorAttributeName as String): color])
            context.textPosition = CGPoint(x: x, y: size.height * (1 - middle) - points * 0.36)
            CTLineDraw(CTLineCreateWithAttributedString(words), context)
        }
        text(row.english ? "Open Data Library" : "공개 자료실", middle: 0.085, x: 24, size: 22, color: gray(0.1))
        text(row.english ? "Sign in to download files" : "로그인하면 자료를 내려받을 수 있습니다", middle: 0.17, x: 24, size: 13, color: gray(0.4))
        for (index, label) in (row.english ? ["Username", "Password"] : ["아이디", "비밀번호"]).enumerated() {
            let top = 0.25 + CGFloat(index) * 0.095, on = row.frame == (index == 0 ? "id" : "password")
            box(top, 0.075, fill: gray(1), line: on ? blue : gray(0.75), thick: on ? 2 : 1)
            text(label, middle: top + 0.0375, color: gray(0.55))
        }
        box(0.45, 0.075, fill: blue, line: nil); text(row.english ? "Sign in" : "로그인", middle: 0.4875, color: gray(1))
        for (index, label) in (row.english ? ["Approve in an app", "Mobile ID", "Certificate"] : ["간편 인증", "모바일 신분증", "인증서 로그인"]).enumerated() {
            let top = 0.58 + CGFloat(index) * 0.09
            box(top, 0.07, fill: gray(0.95), line: gray(0.85)); text(label, middle: top + 0.035, color: gray(0.2))
        }
        guard let image = context.makeImage() else { return Data() }
        let data = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return Data() }
        CGImageDestinationAddImage(writer, image, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
        return CGImageDestinationFinalize(writer) ? data as Data : Data()
    }
}
#endif
