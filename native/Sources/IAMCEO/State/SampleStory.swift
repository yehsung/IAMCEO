import Foundation

/// 0.4.0: '샘플로 둘러보기'가 맨 앞에서 여는 프로젝트의 이야기. 작은 가게의 고객센터 메일을 아잉이에게 맡긴 하루다.
/// `SampleSecretaryWorkspace.build` 의 뼈대(팀원·말투 규칙·끝난 요청)에 실제로 둘러볼 거리를 채운다: 자료 셋, 기다리는 결재 둘, 할 일 하나,
/// 진행 중인 요청 셋(하나는 항목 셋), 팀 소식, 진행판. 오류·막힘만 보이는 견본 갈래는 넣지 않는다(그것은 `--secretary-preview` 의 몫이다).
/// 글은 모두 지어낸 예시이고, 한국어와 영어가 같은 id·같은 흐름이다.
enum SampleStory {
    typealias Object = [String: Any]
    static let refundsFileID = "f-sec-refunds"
    static let replyFileID = SampleSecretaryWorkspace.itemsFileID
    static let faqFileID = "f-sec-faq"
    static let couponDecisionID = "d-sec-coupon"
    static let todoID = "t-sec-hours"
    /// 지난 규칙의 근거인 대표 글.
    static let rulesMessageID = "sa-r1"
    /// 진행판의 '자동 답장 켜기'.
    static let autoReplyWorkID = "w-sec6"
    /// 빠른 답을 누르면 생기는 요청.
    static let meetingRequestID = "rq_sample5"
    private static let project = SampleSecretaryWorkspace.projectID
    private static let mailbox = SampleSecretaryWorkspace.mailboxID

    private static func pick(_ language: AppLanguage) -> (String, String) -> String { { ko, english in language == .en ? english : ko } }

    /// 견본 뼈대를 이야기로 바꾼다.
    static func fill(_ seed: inout SampleSecretaryWorkspace.Seed, now: Date, language: AppLanguage) {
        let t = pick(language)
        func at(_ minutesAgo: Double) -> String { SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60)) }
        let faqName = t("자주 묻는 질문", "Help page"), checkName = t("답장 점검", "Reply check"), replyName = t("답장 문구", "Reply copy")
        let mailName = t("메일 연결", "Mail hookup"), triageName = t("문의 분류", "Ticket triage")

        // MARK: 팀
        var members = seed.state["members"] as? [Object] ?? []
        func change(_ id: String, _ edit: (inout Object) -> Void) {
            guard let index = members.firstIndex(where: { $0["id"] as? String == id }) else { return }
            edit(&members[index])
        }
        func addWorker(_ id: String, name: String, role: String, cli: String, status: String, doing: String, active: Double) {
            guard var member = members.first(where: { $0["id"] as? String == "m-triage" }) else { return }
            member["id"] = id; member["handle"] = id; member["name"] = name; member["role"] = role; member["cli"] = cli
            member["status"] = status; member["now"] = doing
            member["sessionId"] = "sample-session-\(id)"; member["paneId"] = "sample:\(id)"
            member["updatedAt"] = at(active); member["nowAt"] = at(active); member["lastActiveAt"] = at(active)
            members.append(member)
        }
        change("m-reply") { $0["now"] = t("환불 답장을 영어로 쓰는 중", "Writing the refund reply in English"); $0["nowAt"] = at(1) }
        change(SampleSecretaryWorkspace.pmID) { $0["now"] = t("회의용 문의 요약을 누구에게 맡길지 정하는 중", "Deciding who should write the meeting summary") }
        change("m-triage") { $0["now"] = t("환불 문의 12건을 표로 정리했다고 보고", "Reported 12 refund tickets in a table"); $0["nowAt"] = at(61); $0["lastActiveAt"] = at(61) }
        change(mailbox) {
            $0["status"] = "waiting"; $0["now"] = t("자동 답장을 켤 때를 기다리는 중", "Waiting to hear when to turn on auto-replies")
            $0["nowAt"] = at(24); $0["lastActiveAt"] = at(24)
        }
        addWorker("m-faq", name: faqName, role: t("홈페이지 자주 묻는 질문", "Help page on the website"), cli: "codex", status: "working",
                  doing: t("배송 지연 안내를 새로 쓰는 중", "Rewriting the late delivery answer"), active: 4)
        addWorker("m-check", name: checkName, role: t("보내기 전 답장 확인", "Checks replies before they go out"), cli: "claude", status: "asleep", doing: "", active: 200)
        seed.state["members"] = members
        seed.revisions["members"] = Dictionary(uniqueKeysWithValues: members.compactMap { $0["id"] as? String }
            .map { ($0, ["configRevision": 0, "sessionGeneration": 0] as Object) })
        if var notices = seed.deliveryNotices as? Object, let first = (notices["members"] as? [Object])?.first {
            notices["members"] = members.compactMap { $0["id"] as? String }.map { id -> Object in var row = first; row["memberId"] = id; return row }
            seed.deliveryNotices = notices
            seed.state["deliveryNotices"] = notices
        }

        // MARK: 대화
        // 막힘을 알린 글은 이 이야기에 없다. 자동 답장은 시험까지 마쳤고 켤 때만 정하면 된다.
        seed.messages.removeAll { ["sa-c3", "sa-t3"].contains($0["id"] as? String ?? "") }
        func edit(_ id: String, _ change: (inout Object) -> Void) {
            guard let index = seed.messages.firstIndex(where: { $0["id"] as? String == id }) else { return }
            change(&seed.messages[index])
        }
        /// 이미 있는 글의 모양을 본떠 새 글을 만든다(칸을 빠뜨리지 않게).
        func copy(_ source: String, _ id: String, _ minutesAgo: Double, _ change: (inout Object) -> Void) {
            guard var row = seed.messages.first(where: { $0["id"] as? String == source }) else { return }
            row["id"] = id; row["at"] = at(minutesAgo)
            for key in ["replyTo", "memory", "choices"] { row.removeValue(forKey: key) }
            row["decisionId"] = NSNull(); row["fileId"] = NSNull(); row["fileIds"] = [Any]()
            change(&row)
            seed.messages.append(row)
        }
        let copyWords = t("환불 답장 문구도 같이 다듬어 줘. 문의 번호를 답장 맨 위에 넣고, 영어 답장도 하나 만들어 줘",
                          "Please polish the refund reply copy too. Put the ticket number at the top, and write one reply in English as well")
        edit("sa-a1") { $0["body"] = copyWords }
        edit("sa-a2") { $0["body"] = t("네, 대표님. PM에게 맡겼어요. 끝나면 바로 알려 드릴게요.", "Sure, I've handed it to the PM. I'll let you know as soon as it's done.") }
        let faqWords = t("홈페이지 자주 묻는 질문도 요즘 문의에 맞게 고쳐 줘", "Update the help page on the website to match recent tickets too")
        copy("sa-a1", "sa-h1", 120) { row in
            row["body"] = faqWords
            row["reply"] = ["state": "replied", "memberId": SampleSecretaryWorkspace.secretaryID, "since": at(119), "readAt": at(119.95), "replyId": "sa-h2"] as Object
        }
        copy("sa-a2", "sa-h2", 119) { row in
            row["body"] = t("네, 많이 들어온 질문부터 고치도록 맡겼어요.", "Okay, I've asked the team to start with the most common questions.")
            row["replyTo"] = "sa-h1"
        }
        // 결정 기록의 지난 규칙이 가리키는 대표의 말. 규칙의 인용이 그 글에 그대로 들어 있어야 한다.
        if let rule = seed.pastRules.first, let words = rule["quote"] as? String {
            copy("sa-a1", rulesMessageID, 170) { row in
                row["body"] = words
                row["reply"] = ["state": "replied", "memberId": SampleSecretaryWorkspace.secretaryID, "since": at(169), "readAt": at(169.95), "replyId": "sa-r2"] as Object
            }
            copy("sa-a2", "sa-r2", 169) { row in
                row["body"] = t("네, 고객 답장은 존댓말로 쓰게 할게요.", "Okay, customer replies will be polite.")
                row["replyTo"] = rulesMessageID
            }
            seed.pastRules[0]["sourceId"] = rulesMessageID; seed.pastRules[0]["sourceAt"] = at(170); seed.pastRules[0]["createdAt"] = at(169)
        }
        edit("sa-b3") { $0["fileId"] = refundsFileID; $0["fileIds"] = [refundsFileID] }
        copy("sa-e1", "sa-e2", 48) { row in
            row["title"] = t("PM이 배송 지연 쿠폰을 묻고 있어요", "The PM is asking about a coupon for late deliveries")
            row["body"] = t("3일 넘게 늦은 주문에만 보내는 쪽을 추천해요.", "The pick is to send it only when an order is more than 3 days late.")
            row["decisionId"] = couponDecisionID
        }
        edit("sa-f1") { $0["body"] = t("내일 아침 회의에 쓸 문의 요약도 만들어 줘", "Make a ticket summary for tomorrow morning's meeting too") }
        edit(SampleSecretaryWorkspace.choicesMessageID) { row in
            row["body"] = t("좋아요. 어떤 모양이 보기 편하세요?", "Sure. Which format works best for you?")
            row["choices"] = choices(language)
        }
        // 팀 소식.
        edit("sa-t2") { $0["fileId"] = refundsFileID; $0["fileIds"] = [refundsFileID] }
        copy("sa-t1", "sa-t4", 118) { row in
            row["title"] = t("자주 묻는 질문에게 맡겼습니다", "Handed to Help page")
            row["body"] = t("요즘 문의에 맞게 홈페이지 질문과 답 고치기", "Bring the website's questions and answers in line with recent tickets")
        }
        func news(_ id: String, _ minutesAgo: Double, member: String, who: String, title: String, body: String, file: String? = nil) {
            copy("sa-t1", id, minutesAgo) { row in
                row["memberId"] = member; row["who"] = who; row["title"] = title; row["body"] = body
                if let file { row["fileId"] = file; row["fileIds"] = [file] }
            }
        }
        news("sa-t5", 30, member: "m-reply", who: replyName, title: t("환불 답장 초안을 올렸습니다", "The refund reply draft is up"),
             body: t("맨 위에 문의 번호를 넣고 존댓말로 짧게 줄였습니다. 영어 답장이 남았습니다.", "The ticket number is at the top and the text is short and polite. The English reply is next."), file: replyFileID)
        news("sa-t6", 27, member: mailbox, who: mailName, title: t("자동 답장 시험을 마쳤습니다", "Auto-reply testing is done"),
             body: t("팀 메일로 20통을 보냈고 모두 1분 안에 도착했습니다. 켤 때만 정하면 됩니다.", "I sent 20 test emails to the team and all arrived within a minute. It only needs a start time."))
        news("sa-t7", 14, member: "m-faq", who: faqName, title: t("배송 지연 안내를 맨 위로 옮겼습니다", "Moved late delivery to the top"),
             body: t("가장 많이 들어온 질문이라 첫 번째에 두었습니다. 답을 새로 쓰고 있습니다.", "It is the most common question, so it now comes first. I'm rewriting the answer."), file: faqFileID)
        seed.messages.sort { ($0["at"] as? String ?? "") < ($1["at"] as? String ?? "") }

        // MARK: 결재와 할 일
        var decisions = seed.state["decisions"] as? [Object] ?? []
        if let index = decisions.firstIndex(where: { $0["id"] as? String == SampleSecretaryWorkspace.openDecisionID }) {
            decisions[index]["fileId"] = replyFileID
            var coupon = decisions[index]
            coupon["id"] = couponDecisionID
            coupon["title"] = t("배송이 늦은 고객에게 쿠폰도 보낼까요?", "Should late orders get a coupon too?")
            coupon["detail"] = t("어제 환불 문의 12건 가운데 6건이 배송 지연 때문이었습니다.", "6 of yesterday's 12 refund tickets were about late deliveries.")
            coupon["options"] = [
                ["k": "a", "label": t("3일 넘게 늦을 때만", "Only when over 3 days late"), "desc": t("많이 기다린 고객에게만 2,000원 쿠폰을 보냅니다.", "Sends a $2 coupon only to customers who waited the longest.")],
                ["k": "b", "label": t("늦은 주문 모두", "Every late order"), "desc": t("하루만 늦어도 2,000원 쿠폰을 보냅니다.", "Sends a $2 coupon even if it is one day late.")],
                ["k": "c", "label": t("사과 글만", "Apology only"), "desc": t("쿠폰 없이 답장으로 사과합니다.", "Says sorry in the reply, with no coupon.")],
            ] as [Object]
            coupon["rec"] = "a"; coupon["fileId"] = refundsFileID; coupon["createdAt"] = at(48); coupon["updatedAt"] = at(48)
            decisions.append(coupon)
        }
        seed.state["decisions"] = decisions
        seed.state["todos"] = [[
            "id": todoID, "projectId": project, "memberId": "m-faq", "who": faqName, "title": t("고객센터 전화 운영 시간 알려 주기", "Share the support phone hours"),
            "detail": t("자주 묻는 질문에 넣을 평일·주말 운영 시간을 적어 주세요.", "Write down the weekday and weekend hours for the help page."), "done": false, "doneAt": NSNull(),
            "createdAt": at(70), "completionNote": NSNull(), "completionFileIds": [Any](), "outcome": NSNull(), "closeReason": NSNull(), "closedBy": NSNull(),
        ] as Object]
        seed.revisions["todos"] = [todoID: 0]

        // MARK: 요청
        func link(_ member: String, name: String, created: Double) -> Object {
            ["deliveryId": "dl_sample_\(member)", "memberId": member, "memberName": name, "createdAt": at(created), "delivered": true,
             "reportedKind": NSNull(), "reportedAt": NSNull(), "reportMessageId": NSNull()]
        }
        let items = replyItems(member: replyName, language: language)
        var open = seed.requests["open"] as? [Object] ?? []
        for index in open.indices {
            switch open[index]["id"] as? String {
            case "rq_sample2":
                open[index]["quote"] = copyWords
                open[index]["itemCounts"] = ["total": items.count, "done": 2, "notDone": 0, "open": 1]
                open[index]["openItemNames"] = [items[2]["text"] as? String ?? ""]
                open[index]["notDoneItems"] = [Any]()
            case "rq_sample3":
                open[index]["stage"] = "in_progress"; open[index]["stageAt"] = at(66); open[index]["updatedAt"] = at(27)
                open[index]["closeNote"] = NSNull(); open[index]["resultMessageId"] = NSNull()
                open[index]["links"] = [link(mailbox, name: mailName, created: 66)]
            default: break
            }
        }
        if var help = open.first(where: { $0["id"] as? String == "rq_sample3" }) {
            help["id"] = "rq_sample4"; help["sourceMessageIds"] = ["sa-h1"]; help["replyMessageId"] = "sa-h2"
            help["summary"] = t("홈페이지 자주 묻는 질문 고치기", "Update the help page"); help["quote"] = faqWords
            help["createdAt"] = at(119); help["stageAt"] = at(116); help["updatedAt"] = at(14)
            help["links"] = [link("m-faq", name: faqName, created: 118)]
            open.append(help)
        }
        seed.requests["open"] = open
        seed.requestItems = ["rq_sample2": ["items": items, "skipped": [Any](), "texts": [Any]()]]

        // MARK: 자료
        seed.files = files(now: now, names: (triage: triageName, reply: replyName, faq: faqName), language: language)
        seed.state["files"] = seed.files

        // MARK: 진행판과 지금 상황
        func work(_ order: Int, _ sec: String, _ title: String, _ who: String, detail: String = "", done: Double? = nil) -> Object {
            ["id": "w-sec\(order)", "projectId": project, "sec": sec, "title": title, "detail": detail, "who": who, "order": order,
             "doneAt": done.map { at($0) } ?? NSNull(), "createdAt": at(290), "updatedAt": at(done ?? 20)]
        }
        seed.state["work"] = [
            work(1, "done", t("고객센터 메일 연결", "Connect the support mailbox"), mailName, done: 210),
            work(2, "done", t("어제 환불 문의 모으기", "Collect yesterday's refund tickets"), triageName, done: 61),
            work(3, "done", t("자동 답장 시험", "Test auto-replies"), mailName, done: 27),
            work(4, "doing", t("환불 답장 문구 다듬기", "Polish the refund reply copy"), replyName, detail: t("영어 답장이 남았습니다", "English reply left")),
            work(5, "doing", t("자주 묻는 질문 고치기", "Update the help page"), faqName),
            work(6, "next", t("자동 답장 켜기", "Turn on auto-replies"), mailName, detail: t("켤 때가 정해지면 시작", "Starts once the time is set")),
            work(7, "next", t("보내기 전 답장 확인", "Check replies before they go out"), checkName),
        ]
        let headline = situation(autoReplyDecided: false, language)
        if var record = seed.state["project"] as? Object {
            record["now"] = headline
            if var secretary = record["secretary"] as? Object {
                secretary["requests"] = ["open": open.count, "blocked": 0, "updatedAt": at(14)] as Object
                record["secretary"] = secretary
            }
            seed.state["project"] = record
        }
        seed.summary["now"] = headline
    }

    /// 현황의 '지금 상황'.
    private static func situation(autoReplyDecided: Bool, _ language: AppLanguage) -> String {
        let t = pick(language)
        return t("**환불 답장**은 영어 답장만 남았고, **자주 묻는 질문**을 고치고 있습니다. ", "**Refund replies** only need the English version, and the **help page** is being updated. ")
            + (autoReplyDecided ? t("자동 답장은 정해 주신 대로 준비하고 있습니다.", "Auto-replies are being set up the way you decided.")
                : t("자동 답장은 시험을 마쳐 켤 때를 기다립니다.", "Auto-replies passed testing and wait for a start time."))
    }

    /// 사용량(GET /api/usage)에 이 프로젝트를 더한다. 오늘 만든 프로젝트라 어느 기간이든 오늘 쓴 만큼이다.
    static func addUsage(to usage: inout Object, summary: Object, members: [Object], now: Date) {
        // Claude 와 Gemini 는 비용까지, Codex 는 토큰만 보고한다.
        let spent: [(id: String, cost: Double?, input: Int, output: Int, ago: Double)] = [
            (SampleSecretaryWorkspace.pmID, 2.04, 2_788_000, 14_210, 2), ("m-reply", 1.37, 1_872_800, 9_690, 1), (mailbox, 0.98, 1_340_000, 6_240, 24),
            ("m-triage", 0.71, 970_400, 5_390, 61), ("m-check", 0.22, 300_800, 1_770, 200), (SampleSecretaryWorkspace.secretaryID, 0.09, 465_600, 1_160, 2), ("m-faq", nil, 2_151_200, 11_100, 4),
        ]
        /// 입력 가운데 앞의 대화를 다시 읽은 몫(캐시 읽기)이 거의 전부다. 네 값의 합은 늘 입력 + 출력이다.
        func tokens(_ input: Int, _ output: Int) -> Object {
            let write = input / 20, fresh = input / 250
            return ["input": fresh, "cacheWrite": write, "cacheRead": input - write - fresh, "output": output]
        }
        func sum(_ a: Any?, _ b: Object) -> Object {
            let a = a as? Object ?? [:]
            return b.merging(a) { new, old in (new as? Int ?? 0) + (old as? Int ?? 0) }
        }
        let rows: [Object] = spent.compactMap { one in
            guard let member = members.first(where: { $0["id"] as? String == one.id }) else { return nil }
            return ["memberId": one.id, "projectId": project, "name": member["name"] ?? "", "kind": member["kind"] ?? "worker", "providers": [member["cli"] as? String ?? "claude"], "removed": false,
                    "lastAt": SampleWorkspace.format(now.addingTimeInterval(-one.ago * 60)), "costUsd": one.cost.map { $0 as Any } ?? NSNull(), "inputTokens": one.input, "outputTokens": one.output, "tokens": tokens(one.input, one.output)]
        }
        func cents(_ value: Double) -> Double { (value * 100).rounded() / 100 }
        let cost = cents(spent.reduce(0) { $0 + ($1.cost ?? 0) }), input = spent.reduce(0) { $0 + $1.input }, output = spent.reduce(0) { $0 + $1.output }
        let split = rows.reduce(into: Object()) { $0 = sum($0, $1["tokens"] as? Object ?? [:]) }
        func add(_ row: Any?) -> Object {
            var row = row as? Object ?? [:]
            row["tokens"] = sum(row["tokens"], split)
            row["costUsd"] = cents((row["costUsd"] as? Double ?? 0) + cost)
            row["inputTokens"] = (row["inputTokens"] as? Int ?? 0) + input; row["outputTokens"] = (row["outputTokens"] as? Int ?? 0) + output
            return row
        }
        /// 그날의 AI 별 몫에 이 프로젝트의 것을 더한다.
        func addProviders(_ value: Any?) -> [Object] {
            var all = value as? [Object] ?? []
            for row in rows {
                let cli = (row["providers"] as? [String])?.first ?? "claude"
                let at = all.firstIndex { $0["provider"] as? String == cli } ?? all.endIndex
                if at == all.endIndex { all.append(["provider": cli, "costUsd": NSNull(), "inputTokens": 0, "outputTokens": 0]) }
                if let cost = row["costUsd"] as? Double { all[at]["costUsd"] = cents((all[at]["costUsd"] as? Double ?? 0) + cost) }
                for key in ["inputTokens", "outputTokens"] { all[at][key] = (all[at][key] as? Int ?? 0) + (row[key] as? Int ?? 0) }
                all[at]["tokens"] = sum(all[at]["tokens"], row["tokens"] as? Object ?? [:])
            }
            return all
        }
        /// 서버의 차례: 비용이 큰 것부터, 비용이 없는 것은 그 뒤에 토큰이 많은 것부터.
        func larger(_ a: Object, _ b: Object) -> Bool {
            let left = a["costUsd"] as? Double ?? -1, right = b["costUsd"] as? Double ?? -1
            return left == right ? (a["inputTokens"] as? Int ?? 0) > (b["inputTokens"] as? Int ?? 0) : left > right
        }
        for days in usage.keys {
            guard var report = usage[days] as? Object else { continue }
            report["members"] = ((report["members"] as? [Object] ?? []) + rows).sorted(by: larger)
            let own: Object = ["projectId": project, "name": summary["name"] ?? "", "archived": false, "members": rows.count, "costUsd": cost, "inputTokens": input, "outputTokens": output, "tokens": split]
            report["projects"] = ((report["projects"] as? [Object] ?? []) + [own]).sorted(by: larger)
            report["totals"] = add(report["totals"])
            var daily = report["daily"] as? [Object] ?? []
            if let today = daily.indices.last {
                daily[today] = add(daily[today])
                daily[today]["providers"] = addProviders(daily[today]["providers"])
            }
            report["daily"] = daily
            usage[days] = report
        }
    }

    // MARK: 둘러보는 동안의 답

    /// 마지막 비서 글에 달린 빠른 답 셋.
    static func choices(_ language: AppLanguage) -> [String] {
        let t = pick(language)
        return [t("한 장 글로", "One-page note"), t("표로", "A table"), t("알아서 해 줘", "You decide")]
    }

    /// 대표 글에 대한 비서의 답. 빠른 답이면 그 모양으로 맡기고(`handsOver`), 그 밖의 말에는 샘플이라 일이 시작되지 않는다고 있는 그대로 말한다.
    /// 본사(`hq`)에는 PM 이 없다.
    static func answer(to words: String, hq: Bool = false, language: AppLanguage) -> (body: String, handsOver: Bool) {
        let t = pick(language)
        if hq {
            return (t("네, 알겠어요. 지금은 샘플이라 실제로 찾아보지는 않아요. Mac과 연결하면 바로 해 드릴게요.",
                      "Got it. This is the sample, so I won't really look it up. Once you connect your Mac, I'll get right on it."), false)
        }
        switch choices(language).firstIndex(of: words.trimmingCharacters(in: .whitespacesAndNewlines)) {
        case 1?: return (t("네, 표로 만들게요. PM에게 맡겼어요. 위에 있는 저를 누르면 진행 중인 일을 볼 수 있어요.", "A table it is. I've handed it to the PM. Tap me at the top to see it in progress."), true)
        case .some: return (t("네, 한 장으로 짧게 만들게요. PM에게 맡겼어요. 위에 있는 저를 누르면 진행 중인 일을 볼 수 있어요.", "I'll keep it to one short page. I've handed it to the PM. Tap me at the top to see it in progress."), true)
        case nil: return (t("네, 알겠어요. 지금은 샘플이라 팀이 실제로 일하지는 않아요. Mac과 연결하면 PM에게 맡기고, 끝나면 알려 드려요.",
                            "Got it. This is the sample, so the team doesn't really start working. Once you connect your Mac, I hand it to the PM and tell you when it's done."), false)
        }
    }

    /// 빠른 답으로 맡긴 요청(회의용 문의 요약).
    static func meetingRequest(replyID: String, now: Date, language: AppLanguage) -> Object {
        let t = pick(language), at = SampleWorkspace.format(now)
        return [
            "id": meetingRequestID, "projectId": project, "sourceMessageIds": ["sa-f1"], "secretaryId": SampleSecretaryWorkspace.secretaryID, "pmId": SampleSecretaryWorkspace.pmID,
            "summary": t("내일 회의용 문의 요약", "Ticket summary for tomorrow's meeting"), "quote": t("내일 아침 회의에 쓸 문의 요약도 만들어 줘", "Make a ticket summary for tomorrow morning's meeting too"),
            "note": NSNull(), "stage": "in_progress", "stageAt": at, "createdAt": at, "updatedAt": at, "closedAt": NSNull(), "closeNote": NSNull(), "recordMessageId": NSNull(),
            "links": [["deliveryId": "dl_sample_meeting", "memberId": "m-triage", "memberName": t("문의 분류", "Ticket triage"), "createdAt": at, "delivered": true,
                       "reportedKind": NSNull(), "reportedAt": NSNull(), "reportMessageId": NSNull()] as Object],
            "replyMessageId": replyID,
        ]
    }

    /// 요청을 맡은 뒤 그 팀장이 하는 일.
    static func meetingWork(_ language: AppLanguage) -> String { pick(language)("내일 회의용 문의 요약을 쓰는 중", "Writing the summary for tomorrow's meeting") }

    /// 그 요청을 맡긴 뒤 PM 이 하는 일.
    static func meetingHandedOver(_ language: AppLanguage) -> String { pick(language)("회의용 문의 요약을 맡기고 확인하는 중", "Checking on the meeting summary") }

    /// 결재의 답이 전해지면 '지금 상황'과 진행판도 그 답에 맞춘다(켤 때를 기다린다는 말이 남지 않게).
    static func settle(decision id: String, state: inout Object, at: String, language: AppLanguage) {
        guard id == SampleSecretaryWorkspace.openDecisionID else { return }
        if var record = state["project"] as? Object {
            record["now"] = situation(autoReplyDecided: true, language); record["nowAt"] = at; record["updatedAt"] = at
            state["project"] = record
        }
        guard var work = state["work"] as? [Object], let index = work.firstIndex(where: { $0["id"] as? String == autoReplyWorkID }) else { return }
        work[index]["sec"] = "doing"; work[index]["updatedAt"] = at
        work[index]["detail"] = pick(language)("정해 주신 대로 준비하고 있습니다", "Being set up the way you decided")
        state["work"] = work
    }

    /// 결재에 답하면 기다리던 팀장이 하는 일. 기다리는 이가 없는 결재는 nil.
    static func workAfter(decision id: String, language: AppLanguage) -> (memberID: String, doing: String)? {
        guard id == SampleSecretaryWorkspace.openDecisionID else { return nil }
        return (mailbox, pick(language)("정해 주신 대로 자동 답장을 준비하는 중", "Setting up auto-replies the way you decided"))
    }

    /// 팀장 상세의 최근 활동.
    static func activity(now: Date, language: AppLanguage) -> [String: [Object]] {
        let t = pick(language)
        var number = 800
        func rows(_ member: String, _ list: [(Double, String, String)]) -> [Object] {
            list.map { minutes, kind, text in
                number += 1
                return ["id": number, "memberId": member, "at": SampleWorkspace.format(now.addingTimeInterval(-minutes * 60)), "kind": kind, "text": text]
            }
        }
        var all: [String: [Object]] = [:]
        all[SampleSecretaryWorkspace.pmID] = rows(SampleSecretaryWorkspace.pmID, [
            (24, "text", t("자동 답장을 켤 때를 결재함에 올렸습니다.", "I put the auto-reply start time in the inbox.")),
            (2, "text", t("회의용 요약은 문의를 분류한 팀장이 쓰는 편이 빠릅니다.", "The person who sorted the tickets can write the meeting summary fastest."))])
        all["m-reply"] = rows("m-reply", [
            (39, "turn_start", t("지시를 받았습니다: 고객 답장은 존댓말로 짧게", "Got the instruction: keep customer replies polite and short")),
            (34, "tool", t("고치기 replies/refund.md", "Edit replies/refund.md")),
            (30, "text", t("맨 위에 문의 번호를 넣고 글을 절반으로 줄였습니다.", "The ticket number is at the top and the text is half as long.")),
            (1, "tool", t("쓰기 replies/refund.en.md", "Write replies/refund.en.md"))])
        all["m-triage"] = rows("m-triage", [
            (92, "tool", t("읽기 inbox/2026-tickets.csv", "Read inbox/2026-tickets.csv")),
            (61, "turn_end", t("환불 문의 12건을 표로 정리했습니다.", "Sorted 12 refund tickets into a table."))])
        all[mailbox] = rows(mailbox, [
            (45, "tool", t("명령 실행 bun run send-test --count 20", "Run bun run send-test --count 20")),
            (27, "turn_end", t("시험 메일 20통이 모두 도착했습니다.", "All 20 test emails arrived."))])
        all["m-faq"] = rows("m-faq", [
            (117, "turn_start", t("지시를 받았습니다: 요즘 문의에 맞게 고치기", "Got the instruction: match recent tickets")),
            (14, "text", t("배송 지연 질문을 맨 위로 옮겼습니다.", "Moved the late delivery question to the top.")),
            (4, "tool", t("고치기 site/help.md", "Edit site/help.md"))])
        return all
    }

    // MARK: 자료와 항목

    private static func replyItems(member: String, language: AppLanguage) -> [Object] {
        let t = pick(language)
        func item(_ n: Int, _ text: String, quote: String, state: String, ref: String? = nil) -> Object {
            var value: Object = ["id": "ri_story_\(n)", "n": n, "text": text, "quote": quote, "sourceKind": "message", "sourceId": "sa-a1", "state": state, "members": [member]]
            if let ref { value["ref"] = ref; value["refFileId"] = ref; value["via"] = "worker" }
            return value
        }
        return [
            item(1, t("환불 답장 문구 다듬기", "Polish the refund reply copy"), quote: t("환불 답장 문구도 같이 다듬어 줘", "Please polish the refund reply copy too"), state: "done", ref: replyFileID),
            item(2, t("답장 맨 위에 문의 번호 넣기", "Ticket number at the top"), quote: t("문의 번호를 답장 맨 위에 넣고", "Put the ticket number at the top"), state: "done", ref: replyFileID),
            item(3, t("영어 답장 만들기", "Write an English reply"), quote: t("영어 답장도 하나 만들어 줘", "write one reply in English as well"), state: "open"),
        ]
    }

    private static func files(now: Date, names: (triage: String, reply: String, faq: String), language: AppLanguage) -> [Object] {
        let t = pick(language)
        func file(_ id: String, kind: String, title: String, who: String, member: String, summary: String, body: String, minutesAgo: Double, order: Int) -> Object {
            ["id": id, "kind": kind, "projectId": project, "title": title, "who": who, "memberId": member, "summary": summary, "body": body, "path": NSNull(),
             "attachments": [Any](), "createdAt": SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60)), "order": order]
        }
        let late = t("배송 지연", "Late delivery"), mind = t("단순 변심", "Changed mind"), twice = t("중복 결제", "Double charge")
        let ask = t("확인 필요", "To confirm"), sent = t("보냄", "Sent"), draft = t("초안", "Draft")
        /// 금액: 한국어는 천 원, 영어는 달러 단위. 0 은 문의에 금액이 없는 것.
        let tickets: [(Int, String, Int, String)] = [
            (1041, late, 28, draft), (1043, mind, 19, sent), (1044, late, 32, draft), (1047, late, 0, draft), (1048, twice, 24, sent), (1052, mind, 41, sent),
            (1055, late, 15, draft), (1057, mind, 0, draft), (1060, late, 22, draft), (1063, twice, 0, draft), (1066, late, 33, draft), (1068, mind, 0, draft),
        ]
        func amount(_ value: Int) -> String { value == 0 ? ask : language == .en ? "$\(value)" : "\(value)000" }
        let table = ([t("문의 번호,까닭,금액,답장", "Ticket,Reason,Amount,Reply")] + tickets.map { "\($0.0),\($0.1),\(amount($0.2)),\($0.3)" }).joined(separator: "\n")
        let reply = t("""
        # 환불 답장 초안

        > 문의 번호 1041

        안녕하세요, 고객님. 주문하신 상품이 늦어져 죄송합니다.

        환불은 **영업일 3일 안에** 처리됩니다. 처리되면 메일로 다시 알려 드리겠습니다.

        더 궁금한 점은 이 메일에 바로 답장해 주세요.

        ## 바뀐 점
        - 문의 번호를 맨 위에 넣었습니다
        - 글을 절반으로 줄였습니다

        ## 남은 일
        - [ ] 영어 답장
        """, """
        # Refund reply draft

        > Ticket 1041

        Hello, and we're sorry your order is late.

        Your refund will be processed **within 3 business days**. We'll email you again once it's done.

        If you have any questions, just reply to this email.

        ## What changed
        - The ticket number is at the top
        - The text is half as long

        ## Still to do
        - [ ] English reply
        """)
        let faq = t("""
        # 자주 묻는 질문

        ## 1. 배송이 늦어지면 어떻게 하나요?
        주문 내역에서 지금 위치를 볼 수 있습니다. 3일 넘게 늦어지면 고객센터가 먼저 연락드립니다.

        ## 2. 환불은 언제 되나요?
        영업일 3일 안에 처리됩니다.

        ## 3. 결제가 두 번 됐어요
        문의를 남겨 주시면 확인한 날 바로 취소해 드립니다.

        ## 남은 일
        - [x] 배송 지연 질문을 맨 위로
        - [ ] 고객센터 전화 운영 시간
        """, """
        # Help page

        ## 1. What if my order is late?
        You can see where it is in your order history. If it's more than 3 days late, we'll contact you first.

        ## 2. When will I get my refund?
        Within 3 business days.

        ## 3. I was charged twice
        Send us a message and we'll cancel the extra charge the same day we confirm it.

        ## Still to do
        - [x] Move late delivery to the top
        - [ ] Support phone hours
        """)
        return [
            file(faqFileID, kind: "document", title: t("자주 묻는 질문 새 글", "New help page text"), who: names.faq, member: "m-faq",
                 summary: t("요즘 많이 들어온 질문 셋을 앞에 두었습니다.", "Puts the three most common recent questions first."), body: faq, minutesAgo: 14, order: 3),
            file(replyFileID, kind: "document", title: t("환불 답장 초안", "Refund reply draft"), who: names.reply, member: "m-reply",
                 summary: t("환불 문의에 보낼 짧은 답장입니다.", "A short reply for refund tickets."), body: reply, minutesAgo: 30, order: 2),
            file(refundsFileID, kind: "table", title: t("어제 환불 문의 12건", "Yesterday's 12 refund tickets"), who: names.triage, member: "m-triage",
                 summary: t("배송 지연 6건, 단순 변심 4건, 중복 결제 2건", "6 late deliveries, 4 changed minds, 2 double charges"), body: table, minutesAgo: 61, order: 1),
        ]
    }
}
