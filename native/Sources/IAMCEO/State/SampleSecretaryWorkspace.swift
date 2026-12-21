import Foundation

/// 0.3.1(명세 §5 '샘플 서버'): 샘플 모드의 비서 모드 프로젝트 견본. `SampleServer.seedSecretaryProject` 가 넣는다(기본 샘플에는 없다).
/// 시험과 화면 견본(`--secretary-preview`)이 비서 칸의 모든 갈래를 한 프로젝트에서 본다:
/// - 받은 말풍선(답변·완료·막힘·알림, 잇단 말풍선 묶음), 내 글의 '답함'(readAt·replyId), 요청 카드(replyMessageId·resultMessageId·amendedAt),
///   결재 카드(비서 글의 decisionId, 비서가 대표 말로 답한 결재), 빠른 답(choices), 기억 칩(memory), 하는 일(doing)·오래 걸림(slow).
/// - 팀 소식 칸(channel 'team')의 PM 글: 저장된 이름은 '문의 자동화 총괄'이고 화면은 'PM'(A13).
/// 자료는 SampleWorkspaceData 처럼 실제 서버가 만든 것이 아니다(0.3.1 서버 기능이 아직 함께 만들어지는 중이라 지어낸 값). 모양은
/// shared/types.ts 와 같게 맞췄다. 통합 때 tests/sample-workspace.test.ts 로 실제 서버 응답을 만들게 되면 이 파일을 그것으로 바꾼다.
enum SampleSecretaryWorkspace {
    typealias Object = [String: Any]
    static let projectID = "sample-assistant"
    static let secretaryID = "m-sec"
    static let pmID = "m-pm"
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
            member("m-mail", kind: "worker", name: t("메일 연결", "Mail hookup"), role: t("메일 계정 연결", "Mail account hookup"), cli: "claude",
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
                            detail: t("자동 답장은 고객에게 바로 나가 되돌리기 어렵습니다. 문의가 가장 적은 때 켜기를 권합니다.",
                                      "Auto-replies go straight to customers and are hard to take back. Turning them on when tickets are quietest is safest."),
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
            messages[index]["choices"] = [t("결제 화면", "Payment screen"), t("결제 완료 메일", "Receipt email"), t("알아서 살펴보게 할게요", "Let the team look")]
        }
        // 팀 소식 칸(PM·팀장의 글).
        messages += [
            row("sa-t1", 93, mine: false, member: pmID, who: pmName, kind: "진행", title: t("문의 분류에게 맡겼습니다", "Handed to Ticket triage"),
                body: t("어제 문의 가운데 환불 건 모으기", "Collect yesterday's refund tickets"), channel: "team"),
            row("sa-t2", 61, mine: false, member: "m-triage", who: t("문의 분류", "Ticket triage"), kind: "완료", title: t("환불 문의 12건 정리", "12 refund tickets sorted"),
                body: t("어제 문의 48건 가운데 환불 12건(배송 지연 6, 단순 변심 4, 중복 결제 2).", "12 of yesterday's 48 tickets were refunds (6 late delivery, 4 changed mind, 2 double charge)."),
                channel: "team"),
            row("sa-t3", 26, mine: false, member: "m-mail", who: t("메일 연결", "Mail hookup"), kind: "막힘", title: t("메일 계정 앱 비밀번호 필요", "Mail account app password needed"),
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
                           result: "sa-c3", links: [link("m-mail", name: t("메일 연결", "Mail hookup"), created: 66, kind: "막힘", reported: 26, report: "sa-t3")])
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
                                "requests": ["open": 2, "blocked": 1, "updatedAt": at(25)] as Object, "recordRevision": "1"] as Object
        var summary = summaryTemplate
        summary["id"] = projectID; summary["name"] = project["name"]; summary["cwd"] = project["cwd"]; summary["now"] = headline
        summary["secretaryMode"] = true
        var notices: Any = ["version": 2, "unassignedItems": [Any](), "reportNotices": [Any](), "members": [Any]()] as Object
        if var template = noticeTemplate, let first = (template["members"] as? [Object])?.first {
            template["members"] = members.compactMap { $0["id"] as? String }.map { id -> Object in var entry = first; entry["memberId"] = id; return entry }
            notices = template
        }
        let state: Object = [
            "project": project, "members": members, "decisions": [live, tone], "doneDecisionCount": 1, "todos": [Any](), "work": [Any](),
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
}
