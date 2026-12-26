import Foundation

/// 0.3.1(명세 §5 '샘플 서버'): 샘플 모드의 비서 모드 프로젝트 견본. `SampleServer.seedSecretaryProject` 가 넣는다.
/// '샘플로 둘러보기'는 이 뼈대에 `SampleStory` 의 이야기를 채워 맨 앞에서 연다. 아래 갈래들은 시험과 화면 견본의 몫이다.
/// 시험과 화면 견본(`--secretary-preview`)이 비서 칸의 모든 갈래를 한 프로젝트에서 본다:
/// - 받은 말풍선(답변·완료·막힘·알림, 잇단 말풍선 묶음), 내 글의 '답함'(readAt·replyId), 요청 카드(replyMessageId·resultMessageId·amendedAt),
///   결재 카드(비서 글의 decisionId, 비서가 대표 말로 답한 결재), 빠른 답(choices), 기억 칩(memory), 하는 일(doing)·오래 걸림(slow).
/// - `--permission-cards` 를 함께 주면 0.3.4 승인 카드 네 갈래(permissionCards)도 결재함과 비서 칸에 넣는다.
/// - `--request-items` 를 함께 주면 0.3.5 요청 항목(addRequestItems: 시키신 일의 셈과 목록, 보내신 글과 다른 결재)도 넣는다.
/// - `--record-sources` 를 함께 주면 0.4.0 원래 기록(addRecordSources: 비서 답의 근거 다섯 가지와 알아 둘 것)도 넣는다.
/// - 팀 소식 칸(channel 'team')의 PM 글: 저장된 이름은 '문의 자동화 총괄'이고 화면은 'PM'(A13).
/// 자료는 SampleWorkspaceData 처럼 실제 서버가 만든 것이 아니다(0.3.1 서버 기능이 아직 함께 만들어지는 중이라 지어낸 값). 모양은
/// shared/types.ts 와 같게 맞췄다. 통합 때 tests/sample-workspace.test.ts 로 실제 서버 응답을 만들게 되면 이 파일을 그것으로 바꾼다.
enum SampleSecretaryWorkspace {
    typealias Object = [String: Any]
    static let projectID = "sample-assistant"
    static let secretaryID = "m-sec"
    static let pmID = "m-pm"
    /// 샘플의 다른 프로젝트에도 m-mail 이 있다. 샘플 서버는 팀원을 id 하나로 찾으므로 겹치지 않아야 한다.
    static let mailboxID = "m-mailbox"
    static let openDecisionID = "d-sec-live"
    static let answeredDecisionID = "d-sec-tone"
    static let ruleID = "r_sample_sec1"
    /// 0.3.1(R3): ruleID 가 대신한 앞 판(지난 기록).
    static let pastRuleID = "r_sample_sec0"
    /// 빠른 답이 달린 마지막 비서 글.
    static let choicesMessageID = "sa-f2"

    /// 맨 끝 모양. `choices`: 마지막이 빠른 답이 달린 비서 글(단추가 보인다). `working`: 그 뒤 대표가 보낸 글을 비서가 읽는 중.
    enum Ending: Sendable, Equatable {
        case choices
        case working(doing: String?, seconds: Int, slow: Bool)
    }

    struct Seed {
        var summary: Object
        var state: Object
        var messages: [Object]
        var revisions: Object
        var requests: Object
        var rules: [Object]
        /// 0.3.1(R3): 결정 기록의 지난 기록.
        var pastRules: [Object] = []
        var deliveryNotices: Any
        /// 0.3.5: 요청 id → 항목 목록(GET …/requests/:requestId/items 의 답). 비었으면 항목을 모르는 서버다.
        var requestItems: [String: Object] = [:]
        var files: [Object] = []
        /// 0.4.0: 이 프로젝트에서 알아 둘 것(GET …/notes)과 대표에 대한 기억(GET /api/owner/memories).
        var notes: [Object] = []
        var ownerMemories: [Object] = []
    }

    /// `template`: 같은 모양의 팀원 한 명(샘플의 다른 프로젝트 것). 칸을 빠뜨리지 않으려고 그것을 고쳐 쓴다.
    static func build(now: Date, language: AppLanguage, ending: Ending, memberTemplate: Object, summaryTemplate: Object,
                      projectTemplate: Object, noticeTemplate: Object?) -> Seed {
        let en = language == .en
        func at(_ minutesAgo: Double) -> String { SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60)) }
        func t(_ ko: String, _ english: String) -> String { en ? english : ko }

        // MARK: 팀
        func member(_ id: String, kind: String, name: String, role: String, cli: String, status: String, doing: String) -> Object {
            var value = memberTemplate
            value["id"] = id; value["projectId"] = projectID; value["handle"] = id; value["name"] = name; value["role"] = role
            value["kind"] = kind; value["cli"] = cli; value["status"] = status; value["now"] = doing
            value["cwd"] = "/Users/sample/Projects/support-bot"; value["sessionId"] = "sample-session-\(id)"
            value["paneId"] = "sample:\(id)"; value["queuedCount"] = 0; value["lastError"] = NSNull(); value["subagents"] = 0
            value["updatedAt"] = at(2); value["createdAt"] = at(300); value["nowAt"] = at(2); value["lastActiveAt"] = at(2)
            value["lifecycleState"] = NSNull(); value["executionState"] = NSNull(); value["modelOverride"] = NSNull(); value["effortOverride"] = NSNull()
            return value
        }
        let pmName = t("문의 자동화 총괄", "Support Lead")
        let secretaryName = t("비서", "Assistant")
        let members: [Object] = [
            member(secretaryID, kind: "secretary", name: secretaryName, role: t("대표 비서", "Your assistant"), cli: "gemini", status: "idle", doing: ""),
            member(pmID, kind: "conductor", name: pmName, role: t("프로젝트 총괄", "Project lead"), cli: "claude", status: "working",
                   doing: t("답장 문구 다듬기를 나눠 맡기는 중", "Splitting up the reply copy work")),
            member("m-reply", kind: "worker", name: t("답장 문구", "Reply copy"), role: t("고객 답장 문구", "Customer reply copy"), cli: "claude",
                   status: "working", doing: t("환불 답장 초안 3개 다듬는 중", "Polishing three refund reply drafts")),
            member("m-triage", kind: "worker", name: t("문의 분류", "Ticket triage"), role: t("문의 분류·집계", "Sorting and counting tickets"), cli: "claude",
                   status: "idle", doing: ""),
            member(mailboxID, kind: "worker", name: t("메일 연결", "Mail hookup"), role: t("메일 계정 연결", "Mail account hookup"), cli: "claude",
                   status: "idle", doing: ""),
        ]

        // MARK: 결재
        func decision(_ id: String, title: String, detail: String, options: [(String, String, String)], rec: String?, status: String, created: Double) -> Object {
            [
                "id": id, "projectId": projectID, "memberId": pmID, "who": pmName, "title": title, "detail": detail,
                "options": options.map { ["k": $0.0, "label": $0.1, "desc": $0.2] }, "rec": rec ?? NSNull(), "group": NSNull(), "fileId": NSNull(),
                "images": [Any](), "status": status, "choice": NSNull(), "note": NSNull(), "batch": false, "createdAt": at(created),
                "answeredAt": NSNull(), "deliveredAt": NSNull(), "updatedAt": at(created), "lastChoice": NSNull(), "lastNote": NSNull(),
                "reopenNote": NSNull(), "closeKind": NSNull(), "closeReason": NSNull(), "closeQuote": NSNull(), "closedBy": NSNull(), "closedAt": NSNull(),
            ]
        }
        let live = decision(openDecisionID, title: t("자동 답장을 언제 켤까요?", "When should auto-replies go live?"),
                            detail: t("자동 답장은 고객에게 바로 나가 되돌리기 어렵습니다.",
                                      "Auto-replies go straight to customers and are hard to take back."),
                            options: [("a", t("오늘 저녁 6시", "Today at 6 pm"), t("문의가 가장 적은 때입니다.", "Ticket volume is lowest then.")),
                                      ("b", t("내일 아침 9시", "Tomorrow at 9 am"), t("팀이 지켜볼 수 있습니다.", "The team can watch it go live.")),
                                      ("c", t("시험 1주 더", "One more week of testing"), t("실제 문의로 한 주 더 봅니다.", "Another week on real tickets first."))],
                            rec: "a", status: "open", created: 24)
        var tone = decision(answeredDecisionID, title: t("답장 말투를 어떻게 할까요?", "How should replies sound?"),
                            detail: t("환불 답장 초안의 말투를 정해 주세요.", "Pick the tone for the refund reply drafts."),
                            options: [("a", t("존댓말로 짧게", "Polite and short"), ""), ("b", t("친근하게 길게", "Friendly and longer"), "")],
                            rec: "a", status: "delivered", created: 45)
        tone["choice"] = "a"; tone["answeredAt"] = at(39); tone["deliveredAt"] = at(38.5); tone["updatedAt"] = at(38.5)
        tone["answeredBy"] = "secretary"; tone["answerSourceMessageId"] = "sa-d1"
        tone["answerQuote"] = t("앞으로 고객 답장은 존댓말로 짧게 써", "From now on, keep customer replies polite and short")
        // 0.3.1(R4): 비서가 답한 지 24시간 안이라 '다르게 답하기'를 할 수 있다(서버가 판정해 싣는 값).
        tone["reanswerableUntil"] = SampleWorkspace.format(now.addingTimeInterval(-39 * 60 + 24 * 3600))

        // MARK: 대화(비서 칸·팀 소식 칸)
        func row(_ id: String, _ minutesAgo: Double, mine: Bool, member: String?, who: String, kind: String, title: String, body: String,
                 channel: String? = nil) -> Object {
            [
                "id": id, "projectId": projectID, "at": at(minutesAgo), "mine": mine, "memberId": member ?? NSNull(), "who": who, "kind": kind,
                "title": title, "body": body, "targetMemberId": NSNull(), "targetName": NSNull(), "decisionId": NSNull(), "fileId": NSNull(),
                "attachments": [Any](), "delivery": mine ? "delivered" : NSNull(), "deliveryNote": NSNull(), "deliveryRevision": mine ? 1 : 0,
                "contextFileId": NSNull(), "fileIds": [Any](), "supersedes": NSNull(), "supersededBy": NSNull(), "channel": channel ?? NSNull(),
            ]
        }
        let me = t("나", "Me")
        func mine(_ id: String, _ minutesAgo: Double, _ text: String, answeredBy reply: String?) -> Object {
            var value = row(id, minutesAgo, mine: true, member: nil, who: me, kind: "나", title: "", body: text)
            if let reply {
                // 비서가 몇 초 뒤 읽고 1분 안에 답했다(서버 MessageReply 0.3.1 칸).
                value["reply"] = ["state": "replied", "memberId": secretaryID, "since": at(minutesAgo - 1), "readAt": at(minutesAgo - 0.05), "replyId": reply] as Object
            }
            return value
        }
        func secretary(_ id: String, _ minutesAgo: Double, kind: String, title: String = "", body: String, replyTo: String? = nil) -> Object {
            var value = row(id, minutesAgo, mine: false, member: secretaryID, who: secretaryName, kind: kind, title: title, body: body)
            if let replyTo { value["replyTo"] = replyTo }
            return value
        }
        let handed = t("네, PM에게 맡겼어요. 끝나면 바로 알려 드릴게요.", "Sure, I've handed it to the PM. I'll let you know as soon as it's done.")
        var messages: [Object] = [
            mine("sa-a1", 150, t("환불 답장 문구도 같이 다듬어 줘", "Please polish the refund reply copy too"), answeredBy: "sa-a2"),
            secretary("sa-a2", 149, kind: "답변", body: handed, replyTo: "sa-a1"),
            mine("sa-b1", 95, t("어제 들어온 문의 중에 환불 건만 따로 모아 줘", "Pull out just the refund tickets from yesterday"), answeredBy: "sa-b2"),
            secretary("sa-b2", 94, kind: "답변", body: handed, replyTo: "sa-b1"),
            mine("sa-c1", 70, t("자동 답장도 켜 줘", "Turn on auto-replies as well"), answeredBy: "sa-c2"),
            secretary("sa-c2", 69, kind: "답변", body: t("네, PM에게 넘겼어요.", "Okay, I've passed it to the PM."), replyTo: "sa-c1"),
            secretary("sa-b3", 60, kind: "완료", title: t("환불 문의 정리가 끝났어요", "The refund tickets are sorted"),
                      body: t("어제 문의 48건 가운데 환불 12건을 표로 모았어요. 절반은 배송 지연이 까닭이에요.",
                              "Out of yesterday's 48 tickets, 12 were refunds. I put them in a table; half were about late deliveries.")),
            mine("sa-d1", 40, t("앞으로 고객 답장은 존댓말로 짧게 써", "From now on, keep customer replies polite and short"), answeredBy: "sa-d2"),
            secretary("sa-d2", 39, kind: "답변", body: t("알겠어요, 앞으로 고객 답장은 존댓말로 짧게 쓰게 할게요.", "Got it. Customer replies will be polite and short from now on."),
                      replyTo: "sa-d1"),
            secretary("sa-c3", 25, kind: "막힘", title: t("자동 답장 켜기가 막혔어요", "Turning on auto-replies is blocked"),
                      body: t("메일 계정 앱 비밀번호가 없어서요. 넣어 주시면 바로 이어 갈게요.",
                              "There's no app password for the mail account. Add one and it'll pick up right away.")),
            secretary("sa-e1", 24, kind: "알림", title: t("PM이 자동 답장을 켤 때를 묻고 있어요", "The PM is asking when to turn on auto-replies"),
                      body: t("추천은 오늘 저녁 6시예요. 문의가 가장 적은 때라서요.", "The pick is today at 6 pm, when tickets are quietest.")),
            mine("sa-f1", 3, t("결제 화면 좀 손봐줘", "Tidy up the payment screen"), answeredBy: choicesMessageID),
            secretary(choicesMessageID, 2, kind: "답변", body: t("어느 쪽을 고칠까요?", "Which part should we fix?"), replyTo: "sa-f1"),
        ]
        if let index = messages.firstIndex(where: { $0["id"] as? String == "sa-d2" }) {
            messages[index]["memory"] = ["ruleId": ruleID, "text": t("고객 답장은 존댓말로 짧게 쓴다", "Keep customer replies polite and short")] as Object
        }
        if let index = messages.firstIndex(where: { $0["id"] as? String == "sa-e1" }) { messages[index]["decisionId"] = openDecisionID }
        if let index = messages.firstIndex(where: { $0["id"] as? String == choicesMessageID }) {
            messages[index]["choices"] = [t("결제 화면", "Payment screen"), t("결제 완료 메일", "Receipt email"), t("알아서 해 줘", "You decide")]
        }
        // 팀 소식 칸(PM·팀장의 글).
        messages += [
            row("sa-t1", 93, mine: false, member: pmID, who: pmName, kind: "진행", title: t("문의 분류에게 맡겼습니다", "Handed to Ticket triage"),
                body: t("어제 문의 가운데 환불 건 모으기", "Collect yesterday's refund tickets"), channel: "team"),
            row("sa-t2", 61, mine: false, member: "m-triage", who: t("문의 분류", "Ticket triage"), kind: "완료", title: t("환불 문의 12건 정리", "12 refund tickets sorted"),
                body: t("어제 문의 48건 가운데 환불 12건(배송 지연 6, 단순 변심 4, 중복 결제 2).", "12 of yesterday's 48 tickets were refunds (6 late delivery, 4 changed mind, 2 double charge)."),
                channel: "team"),
            row("sa-t3", 26, mine: false, member: mailboxID, who: t("메일 연결", "Mail hookup"), kind: "막힘", title: t("메일 계정 앱 비밀번호 필요", "Mail account app password needed"),
                body: t("자동 답장을 보내려면 고객센터 메일 계정의 앱 비밀번호가 있어야 합니다.", "Auto-replies need an app password for the support mailbox."), channel: "team"),
        ]
        switch ending {
        case .choices: break
        case .working(let doing, let seconds, let slow):
            // 대표가 방금 보낸 글을 비서가 읽는 중(빠른 답 단추는 사라진다).
            var last = mine("sa-g1", Double(seconds) / 60 + 0.01, t("지금 진행 상황 알려 줘", "What's the status now?"), answeredBy: nil)
            var reply: Object = ["state": "working", "memberId": secretaryID, "since": SampleWorkspace.format(now.addingTimeInterval(-Double(seconds))),
                                 "readAt": SampleWorkspace.format(now.addingTimeInterval(-Double(seconds)))]
            if let doing { reply["doing"] = doing }
            if slow { reply["slow"] = true }
            last["reply"] = reply
            messages.append(last)
        }
        // 0.3.4 승인 카드 견본: `--permission-cards` 를 함께 준 때만 넣는다.
        var decisions = [live, tone]
        if LaunchOptions.arguments.contains("--permission-cards") {
            let cards = permissionCards(base: live, now: now, language: language)
            decisions += cards
            for (index, card) in cards.enumerated() {
                let who = card["who"] as? String ?? ""
                var note = secretary("sa-p\(index + 1)", 1.8 - Double(index) * 0.3, kind: "알림",
                                     body: t("\(who) 터미널이 답을 기다려요.", "The \(who) terminal is waiting for an answer."))
                note["decisionId"] = card["id"]
                messages.append(note)
            }
        }
        // 0.4.0 긴 승인 카드 견본: 대화의 맨 마지막 글이 긴 화면 카드를 가리킨다.
        if showsLongApproval {
            decisions.append(longApprovalCard(base: live, now: now, language: language))
            for index in 0..<max(0, longApprovalHistory) {
                let ago = 200 + Double(longApprovalHistory - index)
                messages.append(index.isMultiple(of: 2) ? mine("sa-old\(index)", ago, t("\(index)번 문의도 확인해 줘", "Please check ticket \(index) too"), answeredBy: nil)
                    : secretary("sa-old\(index)", ago, kind: "답변", body: t("\(index)번 문의까지 확인했어요. 답장은 초안으로 두었어요.", "Checked up to ticket \(index). The replies are saved as drafts.")))
            }
            var note = secretary(longApprovalMessageID, 0.4, kind: "알림", body: t("답장 문구 터미널이 답을 기다려요.", "The Reply copy terminal is waiting for an answer."))
            note["decisionId"] = longApprovalID
            messages.append(note)
        }
        messages.sort { ($0["at"] as? String ?? "") < ($1["at"] as? String ?? "") }

        // MARK: 요청판(GET /api/projects/:id/requests)
        func request(_ id: String, stage: String, summary: String, quote: String, source: String, reply: String, created: Double, stageAt: Double,
                     closed: Double? = nil, closeNote: String? = nil, result: String? = nil, amended: Double? = nil, links: [Object]) -> Object {
            var value: Object = [
                "id": id, "projectId": projectID, "sourceMessageIds": [source], "secretaryId": secretaryID, "pmId": pmID, "summary": summary,
                "quote": quote, "note": NSNull(), "stage": stage, "stageAt": at(stageAt), "createdAt": at(created), "updatedAt": at(min(stageAt, amended ?? stageAt)),
                "closedAt": closed.map { at($0) } ?? NSNull(), "closeNote": closeNote ?? NSNull(), "recordMessageId": NSNull(), "links": links,
                "replyMessageId": reply,
            ]
            if let result { value["resultMessageId"] = result }
            if let amended { value["amendedAt"] = at(amended) }
            return value
        }
        func link(_ member: String, name: String, created: Double, kind: String? = nil, reported: Double? = nil, report: String? = nil) -> Object {
            ["deliveryId": "dl_sample_\(member)", "memberId": member, "memberName": name, "createdAt": at(created), "delivered": true,
             "reportedKind": kind ?? NSNull(), "reportedAt": reported.map { at($0) } ?? NSNull(), "reportMessageId": report ?? NSNull()]
        }
        let copy = request("rq_sample2", stage: "in_progress", summary: t("환불 답장 문구 다듬기", "Polish the refund reply copy"),
                           quote: t("환불 답장 문구도 같이 다듬어 줘", "Please polish the refund reply copy too"), source: "sa-a1", reply: "sa-a2",
                           created: 149, stageAt: 140, amended: 39, links: [link("m-reply", name: t("답장 문구", "Reply copy"), created: 145)])
        let mail = request("rq_sample3", stage: "blocked", summary: t("자동 답장 켜기", "Turn on auto-replies"),
                           quote: t("자동 답장도 켜 줘", "Turn on auto-replies as well"), source: "sa-c1", reply: "sa-c2", created: 69, stageAt: 25,
                           closeNote: t("메일 계정 앱 비밀번호가 없음 · 대표님이 앱 비밀번호를 넣어 주세요", "No app password for the mailbox · please add one"),
                           result: "sa-c3", links: [link(mailboxID, name: t("메일 연결", "Mail hookup"), created: 66, kind: "막힘", reported: 26, report: "sa-t3")])
        let refunds = request("rq_sample1", stage: "done", summary: t("어제 환불 문의 모으기", "Collect yesterday's refund tickets"),
                              quote: t("어제 들어온 문의 중에 환불 건만 따로 모아 줘", "Pull out just the refund tickets from yesterday"), source: "sa-b1", reply: "sa-b2",
                              created: 94, stageAt: 60, closed: 60, closeNote: t("환불 12건을 표로 정리", "12 refunds in a table"), result: "sa-b3",
                              links: [link("m-triage", name: t("문의 분류", "Ticket triage"), created: 93, kind: "완료", reported: 61, report: "sa-t2")])
        let requests: Object = ["open": [copy, mail], "closed": [refunds]]

        // MARK: 프로젝트
        let headline = t("답장 문구를 다듬는 중이고, 자동 답장 켜기는 메일 앱 비밀번호를 기다립니다.",
                         "Reply copy is being polished; auto-replies wait on the mail app password.")
        var project = projectTemplate
        project["id"] = projectID; project["name"] = t("고객 문의 자동화", "Support inbox automation")
        project["cwd"] = "/Users/sample/Projects/support-bot"; project["now"] = headline; project["nowAt"] = at(2); project["updatedAt"] = at(2)
        project["createdAt"] = at(300)
        project["secretary"] = ["enabled": true, "cli": "gemini", "memberId": secretaryID, "pmId": pmID,
                                "requests": ["open": 2, "blocked": 1, "updatedAt": at(25)] as Object, "recordRevision": "1",
                                // 0.4.0 서버는 고르지 않은 프로젝트에도 기본 아잉이를 싣는다. 빠지면 팀 화면이 옛 서버로 보고 작은 도트 책상을 그린다.
                                "character": "aing"] as Object
        var summary = summaryTemplate
        summary["id"] = projectID; summary["name"] = project["name"]; summary["cwd"] = project["cwd"]; summary["now"] = headline
        summary["secretaryMode"] = true
        summary["secretaryCharacter"] = "aing"
        var notices: Any = ["version": 2, "unassignedItems": [Any](), "reportNotices": [Any](), "members": [Any]()] as Object
        if var template = noticeTemplate, let first = (template["members"] as? [Object])?.first {
            template["members"] = members.compactMap { $0["id"] as? String }.map { id -> Object in var entry = first; entry["memberId"] = id; return entry }
            notices = template
        }
        let state: Object = [
            "project": project, "members": members, "decisions": decisions, "doneDecisionCount": 1, "todos": [Any](), "work": [Any](),
            "messages": messages, "files": [Any](), "deliveryNotices": notices,
        ]
        let revisions: Object = ["settings": 1, "todos": Object(),
                                 "members": Dictionary(uniqueKeysWithValues: members.compactMap { $0["id"] as? String }.map { ($0, ["configRevision": 0, "sessionGeneration": 0] as Object) })]
        let rules: [Object] = [[
            "id": ruleID, "text": t("고객 답장은 존댓말로 짧게 쓴다", "Keep customer replies polite and short"),
            "quote": t("앞으로 고객 답장은 존댓말로 짧게 써", "From now on, keep customer replies polite and short"),
            "sourceId": "sa-d1", "sourceAt": at(40), "addedBy": secretaryName, "createdAt": at(39), "kind": "rule",
            "sourceKind": "message", "supersedes": pastRuleID,
        ]]
        // 0.3.1(R3): 결정 기록의 지난 기록(?history=1). 지금 규칙이 대신한 앞 판 하나.
        let past: [Object] = [[
            "id": pastRuleID, "text": t("고객 답장은 존댓말로 쓴다", "Keep customer replies polite"),
            "quote": t("고객 답장은 존댓말로 해 줘", "Keep customer replies polite, please"),
            "sourceId": "sa-a1", "sourceAt": at(150), "addedBy": secretaryName, "createdAt": at(148), "kind": "rule", "sourceKind": "message",
            "supersededBy": ruleID, "removedAt": at(39), "removedBy": secretaryName, "endedAs": "superseded",
        ]]
        return Seed(summary: summary, state: state, messages: messages, revisions: revisions, requests: requests, rules: rules, pastRules: past,
                    deliveryNotices: notices)
    }

    static let itemsFileID = "f-sec-reply"

    /// 0.3.5 요청 항목 견본. 요청 카드의 덧줄 셋(다른 곳·못 한 것·남은 것)과 목록의 모든 상태(끝·못 함·아직·그림), 넘어간 말, 비교,
    /// 글이 다른 결재 하나를 한 프로젝트에서 본다. 모양은 shared/types.ts 의 RequestItemsResult 와 같다. 글은 모두 지어낸 예시다.
    static func addRequestItems(to seed: inout Seed, now: Date, language: AppLanguage) {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        // 항목으로 나눌 만한 대표 글로 바꾼다(하신 말은 이 글에서 자른 것이다).
        let copyWords = t("환불 답장 문구도 같이 다듬어 줘. 문의 번호를 답장 맨 위에 넣고, 배송 지연 안내는 붙인 그림처럼 바꿔 줘. 영어 답장도 하나 만들어 줘. 오늘도 고생 많았어!",
                          "Please polish the refund reply copy too. Put the ticket number at the top of the reply, and make the late-delivery notice look like the picture. Write one reply in English as well. Thanks for today!")
        let mailWords = t("자동 답장도 켜 줘. 밤 10시 뒤에는 보내지 말고, 주말에도 똑같이 해 줘", "Turn on auto-replies as well. Don't send any after 10 pm, and do the same on weekends")
        let refundWords = t("어제 들어온 문의 중에 환불 건만 따로 모아 줘. 환불 금액 합계도 알려 줘", "Pull out just the refund tickets from yesterday. Tell me the total refund amount too")
        let bodies = ["sa-a1": copyWords, "sa-c1": mailWords, "sa-b1": refundWords]
        for index in seed.messages.indices { if let body = (seed.messages[index]["id"] as? String).flatMap({ bodies[$0] }) { seed.messages[index]["body"] = body } }

        func item(_ n: Int, _ request: String, _ text: String, quote: String?, source: String, state: String, note: String? = nil, ref: String? = nil, file: String? = nil,
                  via: String? = "worker", member: String) -> Object {
            var value: Object = ["id": "ri_\(request)_\(n)", "n": n, "text": text, "quote": quote ?? NSNull(), "sourceKind": "message", "sourceId": source,
                                 "state": state, "members": [member]]
            if quote == nil { value["attachmentId"] = "at_sample_\(n)" }
            if let note { value["note"] = note }
            if let ref { value["ref"] = ref }
            if let file { value["refFileId"] = file }
            if let via, state != "open" { value["via"] = via }
            return value
        }
        let reply = t("답장 문구", "Reply copy"), mail = t("메일 연결", "Mail hookup"), triage = t("문의 분류", "Ticket triage")
        let fileTitle = t("환불 답장 초안", "Refund reply draft")
        seed.requestItems = [
            "rq_sample2": [
                "items": [
                    item(1, "sample2", t("환불 답장 문구 다듬기", "Polish the refund reply copy"), quote: t("환불 답장 문구도 같이 다듬어 줘", "Please polish the refund reply copy too"),
                         source: "sa-a1", state: "done", ref: itemsFileID, file: itemsFileID, member: reply),
                    item(2, "sample2", t("답장 맨 위에 문의 번호 넣기", "Ticket number at the top"),
                         quote: t("문의 번호를 답장 맨 위에 넣고", "Put the ticket number at the top of the reply"), source: "sa-a1", state: "open", member: reply),
                    item(3, "sample2", t("영어 답장 만들기", "Write an English reply"), quote: t("영어 답장도 하나 만들어 줘", "Write one reply in English as well"),
                         source: "sa-a1", state: "not_done", note: t("영어로 온 문의가 아직 없어 어떤 말투로 쓸지 정하지 못했어요", "No tickets in English yet, so there's no tone to follow"), member: reply),
                    // 첨부의 이름은 서버가 한국어로 짓고, 영어 화면에서는 앱이 바꿔 그린다(RequestItemsText.itemName).
                    item(4, "sample2", "첨부한 그림 1", quote: nil, source: "sa-a1", state: "done", ref: t("배송 지연 안내 화면", "Late-delivery notice screen"),
                         via: "pm", member: reply),
                ],
                "skipped": [["quote": t("오늘도 고생 많았어!", "Thanks for today!"), "note": t("인사말", "A greeting")]],
                "texts": [
                    ["keepId": "kt_sample1", "fileId": itemsFileID, "fileName": fileTitle, "compared": "different", "diffs": [
                        ["was": t("불편을 드려 죄송합니다. 환불은 영업일 3일 안에 처리됩니다.", "We're sorry for the trouble. Your refund will be processed within 3 business days."),
                         "now": t("불편을 끼쳐 죄송합니다. 환불은 영업일 3일 안에 처리됩니다.", "We apologize for the trouble. Your refund will be processed within 3 business days."), "page": 1],
                        ["was": NSNull(), "now": t("언제든 다시 문의해 주시면 빠르게 도와드리겠습니다.", "Write to us again any time and we'll help right away."), "page": 1],
                        ["was": t("감사합니다.", "Thank you."), "now": t("고맙습니다.", "Thanks so much."), "page": 2,
                         "ownerWords": t("끝인사는 고맙습니다로 바꿔 줘", "Change the closing line to Thanks so much")],
                    ] as [Object]] as Object,
                    ["keepId": "kt_sample2", "fileId": NSNull(), "fileName": t("답장 안내 장표", "Reply guide slides"), "compared": "not_compared", "reason": "few_letters",
                     "diffs": [Any]()] as Object,
                ],
            ],
            "rq_sample3": [
                "items": [
                    item(1, "sample3", t("자동 답장 켜기", "Turn on auto-replies"), quote: t("자동 답장도 켜 줘", "Turn on auto-replies as well"), source: "sa-c1", state: "open", member: mail),
                    item(2, "sample3", t("밤 10시 뒤에는 보내지 않기", "Nothing after 10 pm"), quote: t("밤 10시 뒤에는 보내지 말고", "Don't send any after 10 pm"), source: "sa-c1",
                         state: "done", ref: t("답장 시간 설정", "Reply hours setting"), member: mail),
                    item(3, "sample3", t("주말에도 똑같이", "Same on weekends"), quote: t("주말에도 똑같이 해 줘", "do the same on weekends"), source: "sa-c1", state: "open", member: mail),
                ],
                "skipped": [Any](), "texts": [Any](),
            ],
            "rq_sample1": [
                "items": [
                    item(1, "sample1", t("환불 건만 모으기", "Collect the refund tickets"),
                         quote: t("어제 들어온 문의 중에 환불 건만 따로 모아 줘", "Pull out just the refund tickets from yesterday"), source: "sa-b1", state: "answered",
                         note: t("48건 가운데 환불은 12건이에요", "12 of the 48 tickets were refunds"), member: triage),
                    item(2, "sample1", t("환불 금액 합계", "Total refund amount"), quote: t("환불 금액 합계도 알려 줘", "Tell me the total refund amount too"), source: "sa-b1",
                         state: "not_done", note: t("금액이 적히지 않은 문의가 4건 있어요", "4 tickets have no amount in them"), member: triage),
                ],
                "skipped": [Any](), "texts": [Any](),
            ],
        ]

        // 요청 줄의 셈은 목록에서 센다(서버와 같은 규칙: done 은 했음·답함).
        func counted(_ requests: Any?) -> [Object] {
            (requests as? [Object] ?? []).map { request in
                guard let id = request["id"] as? String, let detail = seed.requestItems[id], let items = detail["items"] as? [Object] else { return request }
                func with(_ states: String...) -> [Object] { items.filter { states.contains($0["state"] as? String ?? "") } }
                var value = request
                value["itemCounts"] = ["total": items.count, "done": with("done", "answered").count, "notDone": with("not_done").count, "open": with("open").count] as Object
                value["openItemNames"] = with("open").prefix(3).compactMap { $0["text"] }
                value["notDoneItems"] = with("not_done").prefix(3).map { ["text": $0["text"] ?? "", "note": $0["note"] ?? ""] as Object }
                if id == "rq_sample2" { value["textDiffs"] = 2 }
                if let source = (request["sourceMessageIds"] as? [String])?.first, let body = bodies[source] { value["quote"] = body }
                return value
            }
        }
        seed.requests = ["open": counted(seed.requests["open"]), "closed": counted(seed.requests["closed"])]

        let file: Object = [
            "id": itemsFileID, "kind": "document", "projectId": projectID, "title": fileTitle, "who": reply, "memberId": "m-reply",
            "summary": t("환불 문의에 보낼 답장", "The reply for refund tickets"),
            "body": t("불편을 끼쳐 죄송합니다. 환불은 영업일 3일 안에 처리됩니다.\n\n언제든 다시 문의해 주시면 빠르게 도와드리겠습니다.\n\n고맙습니다.",
                      "We apologize for the trouble. Your refund will be processed within 3 business days.\n\nWrite to us again any time and we'll help right away.\n\nThanks so much."),
            "path": NSNull(), "attachments": [Any](), "createdAt": SampleWorkspace.format(now.addingTimeInterval(-30 * 60)), "order": 1,
        ]
        seed.files = [file]
        var decisions = seed.state["decisions"] as? [Object] ?? []
        if let index = decisions.firstIndex(where: { $0["id"] as? String == openDecisionID }) {
            decisions[index]["fileId"] = itemsFileID
            decisions[index]["textCheck"] = ["diffs": 2, "compared": true, "requestId": "rq_sample2"] as Object
        }
        seed.state["decisions"] = decisions
        seed.state["messages"] = seed.messages
        seed.state["files"] = [file]
    }

    /// 비서 답에 원래 기록이 붙은 글과, 알아 둘 것을 적은 표시가 있는 글.
    static let recalledMessageID = "sa-r2"
    static let notedMessageID = "sa-r4"

    /// 0.4.0 원래 기록 견본: 지난 일을 물은 글과 그 답(근거는 결정·대표 말·팀 보고·결재·요청), 알아 둘 것을 적은 글. 모양은 shared/v040.ts 와 같다.
    static func addRecordSources(to seed: inout Seed, now: Date, language: AppLanguage) {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        func at(_ minutesAgo: Double) -> String { SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60)) }
        // 있는 글을 본떠 칸을 빠뜨리지 않는다.
        guard let asked = seed.messages.first(where: { $0["id"] as? String == "sa-d1" }),
              let answered = seed.messages.first(where: { $0["id"] as? String == "sa-d2" }) else { return }
        func ask(_ id: String, _ minutesAgo: Double, _ text: String, reply: String) -> Object {
            var value = asked
            value["id"] = id; value["at"] = at(minutesAgo); value["body"] = text
            value["reply"] = ["state": "replied", "memberId": secretaryID, "since": at(minutesAgo - 0.2), "readAt": at(minutesAgo - 0.05), "replyId": reply] as Object
            return value
        }
        func answer(_ id: String, _ minutesAgo: Double, _ text: String, to question: String) -> Object {
            var value = answered
            value["id"] = id; value["at"] = at(minutesAgo); value["body"] = text; value["replyTo"] = question; value["memory"] = nil
            return value
        }
        let contact = t("고객센터 담당자는 김 과장이고 번호는 02-0000-0100이야. 기억해 줘", "Ms. Kim runs the support desk and her number is 555-0100. Remember that")
        let noted = t("고객센터 담당자는 김 과장, 02-0000-0100", "Support desk: Ms. Kim, 555-0100")
        var recalled = answer(recalledMessageID, 15.5, t("존댓말로 짧게 쓰기로 정하셨어요. 그래서 환불 12건의 답장도 그렇게 다듬고 있어요.",
                                                          "You settled on polite and short. The 12 refund replies are being polished that way."), to: "sa-r1")
        recalled["sources"] = [
            ["kind": "rule", "id": ruleID, "at": at(39)],
            ["kind": "message", "id": "sa-d1", "at": at(40), "by": "owner"],
            ["kind": "message", "id": "sa-t2", "at": at(61), "by": "team"],
            ["kind": "decision", "id": answeredDecisionID, "at": at(39), "title": t("답장 말투를 어떻게 할까요?", "How should replies sound?")],
            ["kind": "request", "id": "rq_sample1", "at": at(94)],
        ] as [Object]
        var kept = answer(notedMessageID, 11.5, t("네, 적어 두었어요. 전에 적은 번호는 이것으로 바꿨어요.", "Got it, I've made a note. It replaces the number I had before."), to: "sa-r3")
        kept["ownerMemory"] = ["id": "pn_sample2", "change": "added", "text": noted, "about": "project"] as Object
        // 새 줄로 바뀐 옛 줄. 목록에는 없고 여기서만 열린다.
        kept["sources"] = [["kind": "note", "id": "pn_sample0", "at": at(5_800)]] as [Object]
        seed.messages += [
            ask("sa-r1", 16, t("환불 답장 말투를 어떻게 하기로 했더라?", "What did we settle on for the tone of refund replies?"), reply: recalledMessageID), recalled,
            ask("sa-r3", 12, contact, reply: notedMessageID), kept,
        ]
        seed.messages.sort { ($0["at"] as? String ?? "") < ($1["at"] as? String ?? "") }
        seed.state["messages"] = seed.messages
        seed.notes = [
            ["id": "pn_sample2", "text": noted, "quote": contact, "messageId": "sa-r3", "revision": 1, "createdAt": at(11.5), "updatedAt": at(11.5)],
            ["id": "pn_sample1", "text": t("환불은 영업일 3일 안에 처리한다", "Refunds go out within 3 business days"),
             "quote": t("환불은 사흘 안에 처리해. 적어 둬", "Refunds go out within three days. Write that down"), "revision": 2, "createdAt": at(2_900), "updatedAt": at(1_400), "editedByOwner": true],
            ["id": "pn_sample0", "text": t("고객센터 번호는 02-0000-0199", "Support desk number: 555-0199"),
             "quote": t("고객센터 번호는 02-0000-0199야. 기억해 줘", "The support desk number is 555-0199. Remember that"), "revision": 2, "createdAt": at(5_800), "updatedAt": at(11.5), "replacedBy": "pn_sample2"],
        ]
        seed.ownerMemories = [
            ["id": "om_sample1", "text": t("보고는 짧게", "Keep reports short"), "quote": t("보고는 짧게 해 줘", "Keep reports short, please"), "revision": 1, "createdAt": at(4_400), "updatedAt": at(4_400)],
        ]
    }

    /// 0.4.0: 명령을 따로 읽지 못해 화면 글을 통째로 보이는 긴 승인 카드(허용·거절 둘, 약 2,000자 26줄). 비서 대화에서 '허용'을 누르면 화면이
    /// 멈추던 모양이다. `--long-approval` 또는 시험이 켠다. `--long-approval-history <개수>` 는 앞에 지난 글을 더 넣는다. 글은 모두 지어낸 것이다.
    nonisolated(unsafe) static var showsLongApproval = LaunchOptions.arguments.contains("--long-approval")
    nonisolated(unsafe) static var longApprovalHistory = LaunchOptions.value(after: "--long-approval-history").flatMap(Int.init) ?? 0
    static let longApprovalID = "d-perm-long"
    static let longApprovalMessageID = "sa-long"

    static func longApprovalCard(base: Object, now: Date, language: AppLanguage) -> Object {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        let at = SampleWorkspace.format(now.addingTimeInterval(-30))
        let steps = (1...20).map { "   cp samples/reply-\($0).txt build/preview/\($0)/reply.txt && node tools/preview.js --page \($0) --out build" }
        let window = ([" Bash command", ""] + steps + ["", " Do you want to proceed?", " ❯ 1. Yes", "   2. No"]).joined(separator: "\n")
        var value = base
        value["id"] = longApprovalID; value["kind"] = "tool_permission"; value["memberId"] = "m-reply"; value["who"] = t("답장 문구", "Reply copy")
        value["title"] = t("터미널이 답을 기다립니다", "The terminal is waiting for an answer"); value["detail"] = ""
        value["options"] = [["k": "opt1", "label": "Yes", "desc": t("터미널에서 1번을 고릅니다", "Picks option 1 in the terminal")],
                            ["k": "opt2", "label": "No", "desc": t("터미널에서 2번을 고릅니다", "Picks option 2 in the terminal")]] as [Object]
        value["rec"] = NSNull(); value["createdAt"] = at; value["updatedAt"] = at
        value["toolPermission"] = ["tool": "Bash", "action": t("명령 실행", "Run a command"), "target": "", "cwd": "/Users/sample/Projects/support-bot",
                                   "expiresAt": NSNull(), "reasonText": ["code": "card.tool_permission.why_screen", "params": Object()] as Object,
                                   "source": "screen", "screenText": window, "truncated": false, "deletes": NSNull(), "acceptsText": false] as Object
        return value
    }

    /// 결재 견본: 있던 보통 결재와 되돌리기 어려운 결재에 같은 묶음 둘과 명령 승인 하나를 더한다.
    static func addDecisionSet(to seed: inout Seed, now: Date, language: AppLanguage) {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        var decisions = seed.state["decisions"] as? [Object] ?? []
        guard let base = decisions.first(where: { $0["id"] as? String == openDecisionID }) else { return }
        func card(_ id: String, _ minutesAgo: Double, title: String, detail: String, first: String, second: String) -> Object {
            var value = base
            let at = SampleWorkspace.format(now.addingTimeInterval(-minutesAgo * 60))
            value["id"] = id; value["title"] = title; value["detail"] = detail; value["group"] = t("답장 문구", "Reply copy")
            value["options"] = [["k": "a", "label": first, "desc": ""], ["k": "b", "label": second, "desc": ""]] as [Object]
            value["rec"] = "a"; value["fileId"] = NSNull(); value["createdAt"] = at; value["updatedAt"] = at
            return value
        }
        decisions.append(card("d-sec-greeting", 20, title: t("답장 첫 줄에 고객 이름을 넣을까요?", "Should replies open with the customer's name?"),
                              detail: t("이름을 넣은 답장에 다시 묻는 문의가 적었습니다.", "Replies with a name got fewer follow-up questions."),
                              first: t("이름을 넣는다", "Use the name"), second: t("인사말만 쓴다", "Greeting only")))
        decisions.append(card("d-sec-signature", 18, title: t("답장 끝에 상담 시간을 적을까요?", "Should replies end with support hours?"),
                              detail: t("상담 시간을 묻는 문의가 어제 5건 있었습니다.", "5 of yesterday's tickets asked about support hours."),
                              first: t("상담 시간을 적는다", "Add the hours"), second: t("적지 않는다", "Leave them out")))
        if let command = permissionCards(base: base, now: now, language: language).first(where: { $0["id"] as? String == "d-perm-screen" }) { decisions.append(command) }
        seed.state["decisions"] = decisions
    }

    #if DEBUG
    /// 항목마다 고르고 한 번에 보내는 결재: 이름만 있는 선택지, 설명이 붙은 선택지, 되돌리기 어려운 항목.
    static func addDecisionItems(to seed: inout Seed, now: Date, language: AppLanguage) {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        var decisions = seed.state["decisions"] as? [Object] ?? []
        guard var value = decisions.first(where: { $0["id"] as? String == openDecisionID }) else { return }
        let at = SampleWorkspace.format(now.addingTimeInterval(-12 * 60))
        value["id"] = "d-sec-items"; value["title"] = t("답장 문구 세 가지를 정해 주세요", "Three choices for the reply copy"); value["detail"] = ""
        value["itemsLead"] = t("정해 주시면 오늘 안에 고칩니다.", "Once you choose, it gets fixed today.")
        value["options"] = [Object](); value["rec"] = NSNull(); value["fileId"] = NSNull(); value["createdAt"] = at; value["updatedAt"] = at
        value["items"] = [
            ["id": "1", "title": t("답장 길이", "Reply length"), "rec": "a", "recReason": t("짧은 답장에 다시 묻는 문의가 적었습니다", "Short replies got fewer follow-ups"),
             "options": [["k": "a", "label": t("짧게", "Short")], ["k": "b", "label": t("자세히", "Detailed")], ["k": "c", "label": t("문의마다 다르게", "Depends on the ticket")]] as [Object]] as Object,
            ["id": "2", "title": t("사과 문구", "Apology"), "rec": "a",
             "options": [["k": "a", "label": t("첫 줄에 넣기", "In the first line"), "desc": t("늦은 까닭을 바로 알립니다", "Says why it is late right away")],
                         ["k": "b", "label": t("끝에 넣기", "At the end"), "desc": t("답을 먼저 보여 줍니다", "Shows the answer first")]] as [Object]] as Object,
            ["id": "3", "title": t("옛 문구 지우기", "Delete the old copy"), "irreversible": true,
             "options": [["k": "a", "label": t("지우기", "Delete")], ["k": "b", "label": t("남겨 두기", "Keep")]] as [Object]] as Object,
        ] as [Object]
        decisions.append(value)
        seed.state["decisions"] = decisions
    }
    #endif

    /// 0.3.4 승인 카드 네 갈래: 지우는 명령(훅), 다 보이지 않는 명령(훅), 번호 창(화면), 못 읽은 창(화면·글로 답하기).
    /// 모양은 shared/types.ts ToolPermissionInfo 와 같다. 명령은 모두 지어낸 예시다.
    static func permissionCards(base: Object, now: Date, language: AppLanguage) -> [Object] {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        let at = SampleWorkspace.format(now.addingTimeInterval(-108))
        func card(_ id: String, member: String, who: String, title: String, options: [Object], why: String, info: Object) -> Object {
            var value = base
            value["id"] = id; value["kind"] = "tool_permission"; value["memberId"] = member; value["who"] = who; value["title"] = title
            value["detail"] = ""; value["options"] = options; value["rec"] = NSNull(); value["createdAt"] = at; value["updatedAt"] = at
            var tool: Object = ["tool": "Bash", "action": t("명령 실행", "Run a command"), "target": "", "cwd": "/Users/sample/Projects/support-bot",
                                "expiresAt": NSNull(), "reasonText": ["code": why, "params": Object()] as Object]
            tool.merge(info) { $1 }
            value["toolPermission"] = tool
            return value
        }
        func option(_ key: String, _ label: String, _ desc: String) -> Object { ["k": key, "label": label, "desc": desc] }
        let ask = [option("allow", t("허용", "Allow"), t("이번 한 번만 실행합니다", "Runs it this one time only")),
                   option("deny", t("거절", "Deny"), t("실행하지 않고 팀장에게 알립니다", "Doesn't run it and tells the staff member"))]
        let until = SampleWorkspace.format(now.addingTimeInterval(9 * 60))
        /// 서버가 만드는 설명(server/permission-explain.ts)과 같은 모양.
        func explain(_ what: Object, more: Object? = nil, check: String? = nil) -> Object {
            var params: Object = ["what": what, "more": "", "admin": "", "word": "", "check": ""]
            if let more { params["more"] = more }
            if let check { params["check"] = ["code": check] as Object }
            return ["code": "tool.explain.full", "params": params]
        }
        let cleanup = """
        cd build/reports
        for month in 2026-08 2026-09 2026-10; do
          echo "checking $month"
          ls -l "$month"
          rm -r "$month/drafts"
        done
        ls -l
        du -sh .
        """
        let long = "node scripts/import-tickets.js \\\n" + (1...14).map { "  --file exports/tickets-\($0).csv \\" }.joined(separator: "\n")
        let window = """
         Bash command

           bun run report --month 2026-11

         Do you want to proceed?
         ❯ 1. Yes
           2. Yes, and don't ask again for bun run report
           3. No
        """
        let question = """
        ────────────────────────────────
         Export format

         Type a format name, or press Enter to use the default (csv)

         >
        ────────────────────────────────
        """
        let triage = t("문의 분류", "Ticket triage"), mail = t("메일 연결", "Mail hookup"), reply = t("답장 문구", "Reply copy")
        return [
            card("d-perm-delete", member: "m-triage", who: triage, title: t("명령 실행: cd build/reports", "Run a command: cd build/reports"),
                 options: ask, why: "card.tool_permission.why_delete_guard",
                 info: ["source": "hook", "target": cleanup, "command": cleanup, "truncated": false, "deletes": true, "expiresAt": until,
                        "explainText": explain(["code": "tool.explain.delete"], more: ["code": "tool.explain.more", "params": ["count": "2"] as Object]),
                        "description": t("지난 석 달 보고서의 초안 폴더를 지웁니다", "Deletes the draft folders of the last three monthly reports")]),
            card("d-perm-cut", member: mailboxID, who: mail, title: t("명령 실행: node scripts/import-tickets.js", "Run a command: node scripts/import-tickets.js"),
                 options: ask, why: "card.tool_permission.why_safety",
                 info: ["source": "hook", "target": long, "command": long, "truncated": true, "deletes": false, "expiresAt": until,
                        "explainText": explain(["code": "tool.explain.command"], check: "tool.explain.check"),
                        "description": t("내보낸 문의 파일을 한꺼번에 가져옵니다", "Imports all the exported ticket files at once")]),
            card("d-perm-screen", member: "m-reply", who: reply, title: t("명령 실행: bun run report", "Run a command: bun run report"),
                 options: [option("opt1", "Yes", t("터미널에서 1번을 고릅니다", "Picks option 1 in the terminal")),
                           option("opt2", "Yes, and don't ask again for bun run report",
                                  t("이번뿐 아니라 앞으로도 같은 일은 묻지 않게 됩니다", "From now on it won't ask about this kind of thing again")),
                           option("opt3", "No", t("터미널에서 3번을 고릅니다", "Picks option 3 in the terminal"))],
                 why: "card.tool_permission.why_screen",
                 info: ["source": "screen", "target": "bun run report --month 2026-11", "command": "bun run report --month 2026-11", "truncated": false,
                        "explainText": explain(["code": "tool.explain.run_script_named", "params": ["name": "report"] as Object], check: "tool.explain.check_script"),
                        "deletes": false, "screenText": window, "acceptsText": false]),
            card("d-perm-unread", member: "m-reply", who: reply, title: t("터미널이 답을 기다립니다", "The terminal is waiting for an answer"),
                 options: [option("enter", t("Enter 누르기", "Press Enter"), t("지금 터미널에 골라져 있는 것으로 진행합니다", "Goes ahead with what is currently selected in the terminal")),
                           option("esc", t("Esc 누르기", "Press Esc"), t("대개 창을 취소하고 하던 일을 멈춥니다", "Usually cancels the prompt and stops what it was doing"))],
                 why: "card.tool_permission.why_screen",
                 info: ["source": "screen", "tool": "terminal", "action": t("확인 창", "Prompt"), "target": "", "truncated": false,
                        "explainText": explain(["code": "tool.explain.prompt"], check: "tool.explain.check"),
                        "screenText": question, "acceptsText": true]),
        ]
    }
}
