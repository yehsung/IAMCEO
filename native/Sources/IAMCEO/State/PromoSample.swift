#if DEBUG
import Foundation

/// 소개 영상을 찍을 때만 여는 견본(`--demo --tour --promo <때>`). 출시 앱에는 들어가지 않는다.
/// '샘플로 둘러보기'(SampleStory)의 프로젝트를 빌려 이야기 하나만 남긴다: 고객 문의 메일에 자동 답장을 붙이는 일을 PM 이 팀장 셋에게 나누고,
/// 켤 때를 대표에게 묻고, 끝낸 코드를 보여 준다. 글과 코드는 모두 지어낸 것이고, 카드와 단추의 글은 앱의 글을 그대로 쓴다.
///
/// 이야기는 `Beat` 의 차례다. 정지된 때(`--promo decide` 등)는 앞의 일을 지난 시각으로 한꺼번에 놓고, 움직이는 때(보내기, `--promo auto`)는
/// 같은 일을 지금 시각으로 하나씩 놓는다. 그래서 두 길의 화면이 같다. 요청은 다른 샘플처럼 기기 안의 SampleServer 가 모두 받는다.
enum PromoSample {
    typealias Object = [String: Any]

    enum Stage: String, CaseIterable, Sendable { case before, split, decide, done, review, restore }
    struct Launch: Equatable, Sendable {
        var stage: Stage
        /// `--promo auto`: before 에서 시작해 PromoDirector 의 시간표대로 넘어간다.
        var auto = false
        init(_ stage: Stage, auto: Bool = false) { self.stage = stage; self.auto = auto }
        init?(argument: String?) {
            guard let argument else { return nil }
            if argument == "auto" { self.init(.before, auto: true); return }
            guard let stage = Stage(rawValue: argument) else { NSLog("[PROMO] unknown stage %@", argument); return nil }
            self.init(stage)
        }
    }
    /// 이 실행이 여는 때. 이야기는 `--tour` 로 여는 프로젝트에만 있어 둘을 함께 줄 때만 연다. 시험이 바꾼다.
    nonisolated(unsafe) static var launch: Launch? = LaunchOptions.demo && LaunchOptions.sampleOpening == .assistant ? Launch(argument: LaunchOptions.value(after: "--promo")) : nil

    static let projectID = SampleSecretaryWorkspace.projectID
    static let mailID = SampleSecretaryWorkspace.mailboxID, copyID = "m-reply", checkID = "m-check"
    static let decisionID = SampleSecretaryWorkspace.openDecisionID, prDecisionID = "d-promo-pr"
    static let requestID = "rq_promo1", askID = "promo-ask", replyID = "promo-reply", doneID = "promo-done"
    static let sourceID = "wt-promo-mail", targetID = "gh-promo-pr", prNumber = 12
    /// GitHub 계정 이름에는 밑줄을 쓸 수 없다. 실제로 있는 저장소를 가리키지 않게 한다.
    static let repo = "sample_shop/support-bot"

    static func pick(_ language: AppLanguage) -> (String, String) -> String { { ko, english in language == .en ? english : ko } }
    /// 입력칸에 미리 적혀 있는 대표의 말.
    static func ask(_ language: AppLanguage) -> String { pick(language)("고객 문의 메일에 자동 답장 붙여 줘", "Add auto-replies to our support inbox") }
    static func comment(_ language: AppLanguage) -> String { pick(language)("밤 10시 뒤에는 보내지 않게 해 주세요", "Please don't send any after 10 pm") }

    // MARK: 차례

    enum Beat: Int, CaseIterable, Sendable {
        /// 대표가 말하고 비서가 답한다. 움직일 때는 실제로 보낸 글이 이 자리를 대신한다.
        case asked
        case lead, mail, copy, check
        case code, draft, test, arrived
        case decide, answered, done
        case review
        case commented, fixed
    }
    /// 정지된 때마다 놓을 일과 그 일이 몇 분 전인지.
    static func past(_ stage: Stage) -> [(beat: Beat, ago: Double)] {
        func upTo(_ last: Beat, from first: Double, to end: Double) -> [(beat: Beat, ago: Double)] {
            let beats = Beat.allCases.filter { $0.rawValue <= last.rawValue }
            return beats.enumerated().map { ($1, first - (first - end) * Double($0) / Double(max(1, beats.count - 1))) }
        }
        return switch stage {
        case .before: []
        case .split: upTo(.arrived, from: 9, to: 0.5)
        case .decide: upTo(.decide, from: 24, to: 0.5)
        case .done: upTo(.done, from: 40, to: 0.5)
        case .review: upTo(.done, from: 45, to: 4) + [(beat: Beat.review, ago: 0.5)]
        case .restore: upTo(.done, from: 70, to: 20) + [(beat: Beat.commented, ago: 12), (beat: Beat.fixed, ago: 3)]
        }
    }
    /// 비서가 답한 뒤 팀이 움직이는 때(초). 영상 2번(4~11초)과 3번(11~19초)에 맞췄다.
    static let live: [(beat: Beat, after: Double)] = [(.mail, 2.5), (.copy, 3.8), (.check, 5.1), (.code, 7), (.draft, 9), (.test, 11), (.arrived, 13.5)]

    /// 지난 지시 하나. 되돌리면 코드가 `base` 판으로 간다.
    struct Turn { let id: String; let label: String; let startedAt: String; let endedAt: String; let base: Int }
    struct Restored { let checkpointID: String?; let from: Int; let to: Int; let count: Int; let canUndo: Bool }

    /// 견본이 열려 있는 동안의 상태. SampleServer 의 잠금 안에서만 읽고 쓴다.
    struct Run {
        let script: Script
        var played: Set<Beat> = []
        /// 바뀐 코드의 판. 0 은 일을 시작하기 전, 1 은 자동 답장, 2 는 줄 의견까지 고친 것.
        var version = 0
        var turns: [Turn] = []
        var reviews: [Object] = []
        var targets: [Object] = []
        var restores: [String: Restored] = [:]
        var activitySeq = 100
        /// 움직이는 때의 빠르기. 시험이 줄인다.
        var pace = 1.0
    }
}

// MARK: - 이야기

extension PromoSample {
    typealias Desk = SampleServer.PromoDesk

    /// 둘러보기의 자료를 본으로 삼아 이야기의 글을 만든다. 본이 있으니 칸을 빠뜨리지 않고, 이미 있는 글은 다시 적지 않고 그대로 쓴다.
    struct Script {
        let language: AppLanguage
        let base: Desk

        private func t(_ ko: String, _ english: String) -> String { PromoSample.pick(language)(ko, english) }
        var mailName: String { t("메일 연결", "Mail hookup") }
        var copyName: String { t("답장 문구", "Reply copy") }
        var checkName: String { t("답장 점검", "Reply check") }

        private func seeded(_ key: String, _ id: String) -> Object {
            (base.state[key] as? [Object] ?? []).first { $0["id"] as? String == id } ?? [:]
        }
        private func seededMessage(_ id: String) -> Object { base.messages.first { $0["id"] as? String == id } ?? [:] }
        /// 비서가 일을 맡았다고 답하는 글(둘러보기에 있는 문장).
        var handedOver: String { seededMessage("sa-b2")["body"] as? String ?? "" }

        // MARK: 시작 전

        /// 모두 쉬는 팀. 앞서 끝낸 일 하나만 남는다.
        func opening(now: Date) -> Desk {
            func at(_ minutesAgo: Double) -> String { SampleServer.timestamp(now.addingTimeInterval(-minutesAgo * 60)) }
            var desk = base
            func member(_ id: String, cli: String? = nil) -> Object {
                var value = seeded("members", id)
                if let cli { value["cli"] = cli }
                value["status"] = "idle"; value["now"] = ""
                for key in ["nowAt", "updatedAt", "lastActiveAt"] { value[key] = at(150) }
                return value
            }
            let members = [member(SampleSecretaryWorkspace.secretaryID), member(SampleSecretaryWorkspace.pmID), member(PromoSample.mailID, cli: "claude"),
                           member(PromoSample.copyID, cli: "gemini"), member(PromoSample.checkID, cli: "codex")]
            desk.state["members"] = members
            desk.state["decisions"] = [Any](); desk.state["todos"] = [Any]()
            if var notices = desk.deliveryNotices as? Object {
                let ids = Set(members.compactMap { $0["id"] as? String })
                notices["members"] = (notices["members"] as? [Object] ?? []).filter { ids.contains($0["memberId"] as? String ?? "") }
                desk.deliveryNotices = notices; desk.state["deliveryNotices"] = notices
            }
            desk.activity = [:]
            // 환불 문의를 모은 일. 이 팀에는 문의 분류 팀장이 없어 답장 문구가 한 일로 둔다.
            var asked = seededMessage("sa-b1"), answered = seededMessage("sa-b2"), finished = seededMessage("sa-b3")
            asked["at"] = at(180); answered["at"] = at(179); finished["at"] = at(150)
            asked["reply"] = replied(answered["id"] as? String ?? "", at: at(179), readAt: at(179.9))
            desk.messages = [asked, answered, finished]
            desk.state["files"] = [file(SampleStory.refundsFileID, at: at(150))]
            var closed = (base.requests["closed"] as? [Object] ?? []).first ?? [:]
            closed["createdAt"] = at(179); closed["links"] = [link(PromoSample.copyID, copyName, at: at(178))]
            for key in ["stageAt", "updatedAt", "closedAt"] { closed[key] = at(150) }
            desk.requests = ["open": [Any](), "closed": closed.isEmpty ? [Object]() : [closed]]
            desk.state["work"] = [work("w-sec1", mailName, "done", at: at(210)), work("w-sec2", copyName, "done", at: at(150))]
            desk.project { record in
                record["flow"] = ["github": true, "githubRepo": PromoSample.repo, "checkpoints": true] as Object
            }
            situation(&desk, t("어제 환불 문의를 표로 정리했습니다. 다음 일을 기다립니다.", "Yesterday's refund tickets are in a table. Ready for the next task."), at: at(150))
            desk.countRequests(at: at(150))
            return desk
        }

        // MARK: 일 하나씩

        func play(_ beat: Beat, _ run: inout Run, _ desk: inout Desk, at date: Date) {
            guard run.played.insert(beat).inserted else { return }
            let at = SampleServer.timestamp(date)
            let pm = SampleSecretaryWorkspace.pmID
            switch beat {
            case .asked:
                var mine = seededMessage("sa-b1"), answer = seededMessage("sa-b2")
                mine["id"] = PromoSample.askID; mine["at"] = at; mine["body"] = PromoSample.ask(language)
                let answeredAt = SampleServer.timestamp(date.addingTimeInterval(4))
                mine["reply"] = replied(PromoSample.replyID, at: answeredAt, readAt: at)
                answer["id"] = PromoSample.replyID; answer["at"] = answeredAt; answer["replyTo"] = PromoSample.askID
                desk.messages += [mine, answer]
                accept(&desk, ask: PromoSample.askID, reply: PromoSample.replyID, at: answeredAt)
            case .lead:
                desk.work(pm, t("누구에게 맡길지 나누는 중", "Splitting up the work"), at: at)
            case .mail:
                hand(&desk, &run, PromoSample.mailID, mailName, t("문의 메일에 답장을 보내는 코드를 쓰는 중", "Writing the code that replies to support email"),
                     task: t("새 문의가 오면 답장을 보내기", "Send a reply when a new ticket comes in"), at: at)
            case .copy:
                hand(&desk, &run, PromoSample.copyID, copyName, t("환불 답장 초안을 쓰는 중", "Drafting the refund reply"),
                     task: t("환불 문의에 보낼 짧은 답장 쓰기", "Write a short reply for refund tickets"), at: at)
            case .check:
                hand(&desk, &run, PromoSample.checkID, checkName, t("시험 메일을 준비하는 중", "Getting the test emails ready"),
                     task: t("켜기 전에 시험 메일로 확인하기", "Check it with test emails before it goes live"), at: at)
                desk.work(pm, t("맡긴 일 셋을 확인하는 중", "Checking on the three tasks"), at: at)
                desk.state["work"] = (desk.state["work"] as? [Object] ?? []) + [
                    work("w-sec3", checkName, "doing", at: at), work("w-sec4", copyName, "doing", at: at), work(SampleStory.autoReplyWorkID, mailName, "doing", at: at)]
                situation(&desk, t("**자동 답장**을 팀장 셋이 나눠서 만들고 있습니다.", "Three staff members are building **auto-replies** together."), at: at)
            case .code:
                run.version = 1
                act(&desk, &run, PromoSample.mailID, "tool", t("고치기 src/auto-reply.ts", "Edit src/auto-reply.ts"), at: at)
                desk.work(PromoSample.mailID, t("답장을 보내는 조건을 넣는 중", "Adding the rules for when to send"), at: at)
            case .draft:
                desk.addFile(file(SampleStory.replyFileID, at: at))
                act(&desk, &run, PromoSample.copyID, "tool", t("쓰기 replies/refund.md", "Write replies/refund.md"), at: at)
                news(&desk, "promo-t-draft", PromoSample.copyID, copyName, from: "sa-t5", at: at)
                desk.work(PromoSample.copyID, t("환불 답장을 영어로 쓰는 중", "Writing the refund reply in English"), at: at)
            case .test:
                act(&desk, &run, PromoSample.checkID, "tool", t("명령 실행 bun run send-test --count 20", "Run bun run send-test --count 20"), at: at)
                desk.work(PromoSample.checkID, t("시험 메일 20통을 보내는 중", "Sending 20 test emails"), at: at)
            case .arrived:
                let result = t("시험 메일 20통이 모두 도착했습니다.", "All 20 test emails arrived.")
                act(&desk, &run, PromoSample.checkID, "text", result, at: at)
                news(&desk, "promo-t-test", PromoSample.checkID, checkName, title: t("자동 답장 시험을 마쳤습니다", "Auto-reply testing is done"), body: result, at: at)
                desk.work(PromoSample.checkID, t("답장 내용을 한 번 더 확인하는 중", "Reading the replies once more"), at: at)
                desk.edit("work", "w-sec3") { $0["sec"] = "done"; $0["doneAt"] = at; $0["updatedAt"] = at }
            case .decide:
                run.turns.append(Turn(id: "ck-promo-1", label: t("고객 문의 메일에 자동 답장 붙이기", "Add auto-replies to the support inbox"),
                                      startedAt: SampleServer.timestamp(date.addingTimeInterval(-600)), endedAt: at, base: 0))
                var card = seeded("decisions", PromoSample.decisionID)
                card["createdAt"] = at; card["updatedAt"] = at
                desk.state["decisions"] = [card] + (desk.state["decisions"] as? [Object] ?? [])
                desk.edit("members", PromoSample.mailID) { member in
                    member["status"] = "waiting"; member["now"] = seeded("members", PromoSample.mailID)["now"]
                    for key in ["nowAt", "updatedAt", "lastActiveAt"] { member[key] = at }
                }
                desk.rest(pm, t("자동 답장을 켤 때를 여쭸습니다", "Asked when to turn on auto-replies"), at: at)
                desk.edit("work", SampleStory.autoReplyWorkID) { $0["sec"] = "next"; $0["detail"] = seeded("work", SampleStory.autoReplyWorkID)["detail"]; $0["updatedAt"] = at }
                secretary(&desk, "promo-asks", from: "sa-e1", at: at)
                situation(&desk, t("자동 답장은 시험을 마쳐 켤 때를 기다립니다.", "Auto-replies passed testing and wait for a start time."), at: at)
            case .answered:
                desk.edit("decisions", PromoSample.decisionID) { card in
                    card["status"] = "delivered"; card["choice"] = "a"
                    for key in ["answeredAt", "deliveredAt", "updatedAt"] { card[key] = at }
                }
                SampleStory.settle(decision: PromoSample.decisionID, state: &desk.state, at: at, language: language)
                if let next = SampleStory.workAfter(decision: PromoSample.decisionID, language: language) { desk.work(next.memberID, next.doing, at: at) }
                answeredSituation(&desk, at: at)
            case .done:
                desk.rest(PromoSample.mailID, t("오늘 저녁 6시에 켜지도록 맞췄다고 보고", "Reported that it's set to go live at 6 pm"), at: at)
                desk.rest(PromoSample.copyID, t("환불 답장 초안을 마쳤다고 보고", "Reported that the refund reply draft is done"), at: at)
                desk.rest(PromoSample.checkID, t("시험 메일 20통이 모두 도착했다고 보고", "Reported that all 20 test emails arrived"), at: at)
                desk.rest(pm, t("팀장 셋의 결과를 확인했다고 보고", "Reported that all three results check out"), at: at)
                act(&desk, &run, PromoSample.mailID, "turn_end", t("켤 시각을 오늘 저녁 6시로 맞췄습니다.", "Set the start time to 6 pm today."), at: at)
                act(&desk, &run, PromoSample.copyID, "turn_end", t("환불 답장 초안을 마쳤습니다.", "Finished the refund reply draft."), at: at)
                act(&desk, &run, PromoSample.checkID, "turn_end", t("답장 내용까지 확인했습니다.", "Checked the replies as well."), at: at)
                for id in ["w-sec4", SampleStory.autoReplyWorkID] {
                    desk.edit("work", id) { $0["sec"] = "done"; $0["detail"] = ""; $0["doneAt"] = at; $0["updatedAt"] = at }
                }
                secretary(&desk, PromoSample.doneID, from: "sa-b3", at: at) { row in
                    row["title"] = ""
                    row["body"] = t("오늘 저녁 6시에 켤 준비를 마쳤어요. 바뀐 코드부터 확인해 보세요.", "Everything's ready for 6 pm. Take a look at the code changes first.")
                    row["fileId"] = SampleStory.replyFileID; row["fileIds"] = [SampleStory.replyFileID]
                }
                finishRequest(&desk, at: at)
                situation(&desk, t("**자동 답장**을 켤 준비를 마쳤습니다. 오늘 저녁 6시에 켭니다.", "**Auto-replies** are ready and go live at 6 pm today."), at: at)
            case .review:
                desk.state["decisions"] = [prCard(at: at)] + (desk.state["decisions"] as? [Object] ?? [])
                secretary(&desk, "promo-pr", from: "sa-e1", at: at) { row in
                    row["title"] = t("PM이 메일 연결의 작업을 PR로 올려도 될지 묻고 있어요", "The PM is asking to open a pull request with Mail hookup's work")
                    row["body"] = t("누르기 전에 바뀐 파일을 볼 수 있어요.", "You can look at the changed files before you answer.")
                    row["decisionId"] = PromoSample.prDecisionID
                }
            case .commented:
                let line = Code.sendingLine(version: run.version)
                var mine = seededMessage("sa-b1")
                mine["id"] = "promo-comment"; mine["at"] = at; mine["body"] = reviewBody([(Code.main, "new", line, PromoSample.comment(language))])
                mine["targetMemberId"] = PromoSample.mailID; mine["targetName"] = mailName; mine["channel"] = "team"
                mine["reply"] = SampleServer.reply("replied", memberID: PromoSample.mailID, since: at)
                desk.messages.append(mine)
                run.reviews.append(review(Code.main, "new", line, PromoSample.comment(language), message: "promo-comment", at: at, version: run.version))
            case .fixed:
                run.version = 2
                let label = reviewBody([(Code.main, "new", Code.sendingLine(version: 1), PromoSample.comment(language))])
                run.turns.append(Turn(id: "ck-promo-2", label: label, startedAt: SampleServer.timestamp(date.addingTimeInterval(-300)), endedAt: at, base: 1))
                act(&desk, &run, PromoSample.mailID, "tool", t("고치기 src/auto-reply.ts", "Edit src/auto-reply.ts"), at: at)
                act(&desk, &run, PromoSample.mailID, "turn_end", t("밤 10시 뒤에는 초안으로만 남깁니다.", "After 10 pm, replies stay as drafts."), at: at)
                news(&desk, "promo-t-fixed", PromoSample.mailID, mailName, title: t("밤 10시 뒤에는 보내지 않게 고쳤습니다", "Nothing goes out after 10 pm now"),
                     body: t("그때 온 문의의 답장은 초안으로 남습니다.", "Replies to tickets that come in later stay as drafts."), at: at)
                desk.rest(PromoSample.mailID, t("밤 10시 뒤에는 보내지 않게 고쳤다고 보고", "Reported that nothing goes out after 10 pm"), at: at)
            }
        }

        // MARK: 조각

        /// 비서가 맡은 일이 요청 기록에 오른다.
        func accept(_ desk: inout Desk, ask: String, reply: String, at: String) {
            var request = (base.requests["open"] as? [Object] ?? []).first { $0["id"] as? String == "rq_sample3" } ?? [:]
            request["id"] = PromoSample.requestID; request["sourceMessageIds"] = [ask]; request["replyMessageId"] = reply
            request["summary"] = t("고객 문의 메일에 자동 답장 붙이기", "Add auto-replies to the support inbox"); request["quote"] = PromoSample.ask(language)
            request["links"] = [Any]()
            for key in ["createdAt", "stageAt", "updatedAt"] { request[key] = at }
            desk.requests["open"] = [request]
            desk.countRequests(at: at)
        }
        private func finishRequest(_ desk: inout Desk, at: String) {
            guard var request = (desk.requests["open"] as? [Object] ?? []).first else { return }
            request["stage"] = "done"; request["resultMessageId"] = PromoSample.doneID
            for key in ["stageAt", "updatedAt", "closedAt"] { request[key] = at }
            desk.requests = ["open": [Any](), "closed": [request] + (desk.requests["closed"] as? [Object] ?? [])]
            desk.countRequests(at: at)
        }
        private func hand(_ desk: inout Desk, _ run: inout Run, _ member: String, _ name: String, _ doing: String, task: String, at: String) {
            news(&desk, "promo-t-\(member)", SampleSecretaryWorkspace.pmID, seededMessage("sa-t1")["who"] as? String ?? "",
                 title: t("\(name)에게 맡겼습니다", "Handed to \(name)"), body: task, at: at)
            act(&desk, &run, member, "turn_start", t("지시를 받았습니다: ", "Got the instruction: ") + task, at: at)
            desk.work(member, doing, at: at)
            if var request = (desk.requests["open"] as? [Object] ?? []).first {
                request["links"] = (request["links"] as? [Object] ?? []) + [link(member, name, at: at)]
                desk.requests["open"] = [request]
            }
        }
        private func link(_ member: String, _ name: String, at: String) -> Object {
            ["deliveryId": "dl_promo_\(member)", "memberId": member, "memberName": name, "createdAt": at, "delivered": true,
             "reportedKind": NSNull(), "reportedAt": NSNull(), "reportMessageId": NSNull()]
        }
        private func replied(_ reply: String, at: String, readAt: String) -> Object {
            ["state": "replied", "memberId": SampleSecretaryWorkspace.secretaryID, "since": at, "readAt": readAt, "replyId": reply]
        }
        private func act(_ desk: inout Desk, _ run: inout Run, _ member: String, _ kind: String, _ text: String, at: String) {
            run.activitySeq += 1
            desk.activity[member, default: []].append(["id": run.activitySeq, "memberId": member, "at": at, "kind": kind, "text": text])
        }
        /// 팀 소식의 글. `from` 의 제목과 본문을 쓰거나 새로 준다.
        private func news(_ desk: inout Desk, _ id: String, _ member: String, _ who: String, from source: String = "sa-t1", title: String? = nil, body: String? = nil, at: String) {
            var row = seededMessage(source)
            row["id"] = id; row["at"] = at; row["memberId"] = member; row["who"] = who
            if let title { row["title"] = title }
            if let body { row["body"] = body }
            desk.messages.append(row)
        }
        func secretary(_ desk: inout Desk, _ id: String, from source: String, at: String, _ edit: (inout Object) -> Void = { _ in }) {
            var row = seededMessage(source)
            row["id"] = id; row["at"] = at
            edit(&row)
            desk.messages.append(row)
        }
        private func file(_ id: String, at: String) -> Object {
            var value = seeded("files", id)
            value["createdAt"] = at; value["memberId"] = PromoSample.copyID; value["who"] = copyName
            // 이 이야기에서는 일이 끝나므로 둘러보기 글 끝의 '남은 일'을 싣지 않는다.
            if let body = value["body"] as? String, let left = body.range(of: "\n\n" + t("## 남은 일", "## Still to do")) { value["body"] = String(body[..<left.lowerBound]) }
            return value
        }
        private func work(_ id: String, _ who: String, _ section: String, at: String) -> Object {
            var value = seeded("work", id)
            value["sec"] = section; value["who"] = who; value["detail"] = ""; value["updatedAt"] = at
            value["doneAt"] = section == "done" ? at as Any : NSNull()
            return value
        }
        private func situation(_ desk: inout Desk, _ text: String, at: String) {
            desk.project { $0["now"] = text; $0["nowAt"] = at; $0["updatedAt"] = at }
        }
        /// 결재에 답한 뒤의 '지금 상황'. 둘러보기의 문장에는 이 이야기에 없는 일이 들어 있어 바꿔 적는다.
        func answeredSituation(_ desk: inout Desk, at: String) {
            situation(&desk, t("자동 답장은 정해 주신 대로 준비하고 있습니다.", "Auto-replies are being set up the way you decided."), at: at)
        }

        /// 서버가 만드는 PR 카드(server/github-link.ts askPr)와 같은 모양. 글은 앱이 가진 서버 글 틀로 그린다.
        private func prCard(at: String) -> Object {
            func text(_ code: String, _ params: [String: ServerTextParam] = [:]) -> String {
                ServerText.render(ServerTextRef(code: code, params: params), language: language) ?? ""
            }
            let files = Code.files(from: 0, to: 1).count, extra = "\n" + text("card.push.private")
            let params: [String: String] = [
                "name": mailName, "number": "", "top": "", "title": t("문의 메일에 자동 답장 보내기", "Send auto-replies to support email"),
                "summary": t("정해 둔 때부터 새 문의에 답장을 보냅니다. 사람이 봐야 할 문의는 초안으로 남깁니다.",
                             "Replies to new tickets once the start time passes. Tickets that need a person stay as drafts."),
                "files": "\(files)", "commits": "\(Code.commits.count)", "repo": PromoSample.repo, "extra": extra,
            ]
            var card = seeded("decisions", PromoSample.decisionID)
            card["id"] = PromoSample.prDecisionID; card["createdAt"] = at; card["updatedAt"] = at; card["fileId"] = NSNull(); card["rec"] = NSNull()
            card["title"] = text("card.pr.title", params.mapValues { .text($0) }); card["detail"] = text("card.pr", params.mapValues { .text($0) })
            card["options"] = [["k": "pr", "label": text("card.pr.option_pr"), "desc": ""],
                               ["k": "fix", "label": text("card.merge.option_fix"), "desc": "", "needsNote": true]] as [Object]
            card["textCode"] = "card.pr"; card["textParams"] = params; card["textLang"] = language.rawValue
            card["optionTexts"] = ["pr": ["label": ["code": "card.pr.option_pr"]], "fix": ["label": ["code": "card.merge.option_fix"]]] as Object
            card["change"] = ["kind": "pr", "source": PromoSample.sourceID, "key": Code.mergeKey, "files": files, "risks": [Any](), "state": "asked"] as Object
            return card
        }

        /// 줄 의견의 대표 글(server/review-notes.ts reviewBody 와 같은 모양).
        func reviewBody(_ items: [(path: String, side: String, line: Int, text: String)]) -> String {
            items.enumerated().map { index, item in
                let code = item.side == "old" ? "changes.review_line_old" : "changes.review_line"
                let place = ServerText.render(ServerTextRef(code: code, params: ["line": .text("\(item.line)")]), language: language) ?? "\(item.line)"
                return "\(index + 1). \(item.path) \(place): \(item.text)"
            }.joined(separator: "\n")
        }
        func review(_ path: String, _ side: String, _ line: Int, _ text: String, message: String, at: String, version: Int) -> Object {
            ["path": path, "side": side, "line": line, "text": text, "messageId": message, "at": at, "version": version]
        }

        // MARK: PR 을 누른 뒤

        func pullRequest(at: String) -> Object {
            ["id": PromoSample.targetID, "kind": "pr", "branch": Code.branch, "number": PromoSample.prNumber, "title": t("문의 메일에 자동 답장 보내기", "Send auto-replies to support email"),
             "memberId": PromoSample.mailID, "state": "watching", "failed": [Any](), "threads": 0, "updatedAt": at]
        }
        func opened(_ desk: inout Desk, at: String) {
            desk.work(SampleSecretaryWorkspace.pmID, t("PR #\(PromoSample.prNumber)의 검사를 지켜보는 중", "Watching the checks on PR #\(PromoSample.prNumber)"), at: at)
            secretary(&desk, "promo-opened", from: "sa-b3", at: at) { row in
                row["title"] = ""; row["body"] = t("PR #\(PromoSample.prNumber)로 올렸어요.", "PR #\(PromoSample.prNumber) is open."); row["fileId"] = NSNull(); row["fileIds"] = [Any]()
            }
        }
        func fixing(_ desk: inout Desk, at: String) { desk.work(PromoSample.mailID, t("말씀하신 곳을 고치는 중", "Fixing what you pointed out"), at: at) }
    }
}

extension SampleServer.PromoDesk {
    typealias Object = [String: Any]
    mutating func edit(_ key: String, _ id: String, _ change: (inout Object) -> Void) {
        guard var rows = state[key] as? [Object], let index = rows.firstIndex(where: { $0["id"] as? String == id }) else { return }
        change(&rows[index])
        state[key] = rows
    }
    mutating func project(_ change: (inout Object) -> Void) {
        guard var record = state["project"] as? Object else { return }
        change(&record)
        state["project"] = record
    }
    private mutating func member(_ id: String, _ status: String, _ now: String, at: String) {
        edit("members", id) { member in
            member["status"] = status; member["now"] = now
            for key in ["nowAt", "updatedAt", "lastActiveAt"] { member[key] = at }
        }
    }
    mutating func work(_ id: String, _ doing: String, at: String) { member(id, "working", doing, at: at) }
    mutating func rest(_ id: String, _ last: String, at: String) { member(id, "idle", last, at: at) }
    mutating func addFile(_ file: Object) {
        let rows = (state["files"] as? [Object] ?? []).filter { $0["id"] as? String != file["id"] as? String }
        state["files"] = [file] + rows
    }
    /// 요청 요약(열린 수)을 요청 기록에 맞춘다.
    mutating func countRequests(at: String) {
        let open = (requests["open"] as? [Object] ?? []).count
        project { record in
            guard var secretary = record["secretary"] as? Object else { return }
            secretary["requests"] = ["open": open, "blocked": 0, "updatedAt": at] as Object
            record["secretary"] = secretary
        }
    }
    func isWorking(_ id: String) -> Bool {
        (state["members"] as? [Object] ?? []).contains { $0["id"] as? String == id && $0["status"] as? String == "working" }
    }
}

// MARK: - 바뀐 코드

extension PromoSample {
    /// 메일 연결이 고친 파일. 두 언어가 같은 코드를 본다. 판마다 파일 전체를 두고 차이는 그때 센다(줄 번호가 어긋날 수 없다).
    enum Code {
        struct File { let path: String; let status: String; let added: Int; let removed: Int; let hunk: Object }
        static let main = "src/auto-reply.ts", branch = "mail-hookup"
        static let commits: [(sha: String, subject: String)] = [
            ("7c1e5a90b3d24f68a7c1e5a90b3d24f68a7c1e5a", "Send replies to new tickets"), ("2f8b04d6e91a73c52f8b04d6e91a73c52f8b04d6", "Keep drafts until the start time")]
        /// PR 카드가 가리키는 변경. 카드를 올린 뒤 코드가 바뀌어도 그때 것을 보인다.
        static let mergeScope = "merge:5d0c9e1fa27b4836d5d0c9e1fa27b4836d5d0c9e-" + commits[1].sha
        static var mergeKey: String { mergeScope + "." + hash(1) }
        static func hash(_ version: Int) -> String { String(repeating: "\(version)f", count: 16) }

        static func contents(_ version: Int) -> [(path: String, lines: [String])] {
            let late = version >= 2
            let reply = version == 0 ? """
            import { saveDraft } from "./mailbox";
            import type { Ticket } from "./ticket";
            import { writeReply } from "./write-reply";

            export async function onNewTicket(ticket: Ticket) {
              const reply = await writeReply(ticket);
              await saveDraft(ticket.id, reply);
            }
            """ : """
            import { saveDraft, sendReply } from "./mailbox";
            import { startsAt } from "./schedule";
            import type { Ticket } from "./ticket";
            import { writeReply } from "./write-reply";
            \(late ? "\nconst isLate = () => new Date().getHours() >= 22;\n" : "")
            export async function onNewTicket(ticket: Ticket) {
              const reply = await writeReply(ticket);
              // Keep a draft until we go live, or when a person should look.
              if (new Date() < startsAt || \(late ? "isLate() || " : "")ticket.needsPerson) {
                return saveDraft(ticket.id, reply);
              }
              await sendReply(ticket.from, reply);
            }
            """
            var files = [(main, reply)]
            guard version > 0 else { return files.map { ($0.0, $0.1.components(separatedBy: "\n")) } }
            files.append(("src/schedule.ts", """
            import { readDate } from "./settings";

            /** Replies stay as drafts until this time. */
            export const startsAt = readDate("autoReplyStartsAt");
            """))
            files.append(("tests/auto-reply.test.ts", """
            import { expect, test } from "bun:test";
            import { newTicket } from "./helpers";

            test("keeps a draft before the start time", async () => {
              expect(await newTicket({ live: false })).toBe("draft");
            });

            test("replies once we are live", async () => {
              expect(await newTicket({ live: true })).toBe("sent");
            });
            """ + (late ? """


            test("sends nothing after 10 pm", async () => {
              expect(await newTicket({ live: true, hour: 22 })).toBe("draft");
            });
            """ : "")))
            return files.map { ($0.0, $0.1.components(separatedBy: "\n")) }
        }
        /// 답장을 보내는 줄의 번호.
        static func sendingLine(version: Int) -> Int {
            (contents(version).first?.lines.firstIndex { $0.contains("sendReply(ticket.from") } ?? 0) + 1
        }

        static func files(from old: Int, to new: Int) -> [File] {
            let before = Dictionary(uniqueKeysWithValues: contents(old).map { ($0.path, $0.lines) }), after = contents(new)
            var out: [File] = after.compactMap { path, lines in
                let was = before[path]
                return was == lines ? nil : file(path, status: was == nil ? "added" : "modified", was ?? [], lines)
            }
            out += before.keys.sorted().filter { path in !after.contains { $0.path == path } }.map { file($0, status: "deleted", before[$0] ?? [], []) }
            return out
        }
        private static func file(_ path: String, status: String, _ old: [String], _ new: [String]) -> File {
            var gone = Set<Int>(), came = Set<Int>()
            for change in new.difference(from: old) {
                switch change {
                case .remove(let offset, _, _): gone.insert(offset)
                case .insert(let offset, _, _): came.insert(offset)
                }
            }
            var lines: [Object] = [], o = 0, n = 0
            while o < old.count || n < new.count {
                if gone.contains(o) { lines.append(["t": "-", "o": o + 1, "s": old[o]]); o += 1 }
                else if came.contains(n) { lines.append(["t": "+", "n": n + 1, "s": new[n]]); n += 1 }
                else { lines.append(["t": " ", "o": o + 1, "n": n + 1, "s": new[n]]); o += 1; n += 1 }
            }
            let header = "@@ -\(old.isEmpty ? 0 : 1),\(old.count) +\(new.isEmpty ? 0 : 1),\(new.count) @@"
            return File(path: path, status: status, added: came.count, removed: gone.count, hunk: ["header": header, "lines": lines])
        }
    }
}

// MARK: - 서버의 답

/// 견본에서만 답하는 길. SampleServer.route 가 잠금을 잡은 채 맨 먼저 묻는다. nil 이면 다른 샘플처럼 답한다.
extension SampleServer {
    func startPromo(_ launch: PromoSample.Launch, now: Date) {
        guard let base = openPromoDesk() else { return }
        let script = PromoSample.Script(language: language, base: base)
        var run = PromoSample.Run(script: script), desk = script.opening(now: now)
        for (beat, ago) in PromoSample.past(launch.stage) { script.play(beat, &run, &desk, at: now.addingTimeInterval(-ago * 60)) }
        promo = run
        savePromoDesk(desk)
    }

    /// 이야기를 `last` 까지 지금 시각으로 넘긴다. 결재에 '오늘 저녁 6시'로 답하지 않았으면 끝난 때로 넘어가지 않는다(넘기지 못하면 false).
    @discardableResult func advancePromo(to last: PromoSample.Beat) -> Bool {
        promoLocked {
            guard let run = promo else { return false }
            if last.rawValue > PromoSample.Beat.answered.rawValue, !run.played.contains(.answered) { return false }
            playPromo(PromoSample.Beat.allCases.filter { $0.rawValue <= last.rawValue })
            return true
        }
    }
    /// 움직이는 때의 빠르기(시험).
    func setPromoPace(_ pace: Double) { promoLocked { () -> Void in promo?.pace = pace } }

    private func playPromo(_ beats: [PromoSample.Beat]) {
        guard var run = promo, var desk = promoDesk() else { return }
        for beat in beats { run.script.play(beat, &run, &desk, at: Date()) }
        promo = run
        savePromoDesk(desk)
    }

    /// 비서의 답을 이야기의 말로 바꾸고, 첫 부탁이면 팀을 움직인다.
    func promoAnswered(projectID: String, messageID: String, replyID: String) {
        guard projectID == PromoSample.projectID, var run = promo, var desk = promoDesk(),
              let index = desk.messages.firstIndex(where: { $0["id"] as? String == replyID }) else { return }
        desk.messages[index]["body"] = run.script.handedOver
        let first = run.played.insert(.asked).inserted
        if first { run.script.accept(&desk, ask: messageID, reply: replyID, at: Self.timestamp()) }
        promo = run
        savePromoDesk(desk)
        guard first else { return }
        for (beat, after) in PromoSample.live { promoLater(after * run.pace) { $0.playPromo([beat]) } }
    }

    /// 결재의 답이 전해진 뒤. 켤 때를 정했으면 기다리던 메일 연결이 이미 일을 시작했다(SampleStory.workAfter).
    func promoDelivered(decisionID: String) {
        guard var run = promo, var desk = promoDesk() else { return }
        let at = Self.timestamp(), card = (desk.state["decisions"] as? [Object] ?? []).first { $0["id"] as? String == decisionID }
        let choice = card?["choice"] as? String
        if decisionID == PromoSample.decisionID {
            if choice == "a" { run.played.insert(.answered) }
            run.script.answeredSituation(&desk, at: at)
        } else if decisionID == PromoSample.prDecisionID, choice == "pr" {
            setPullRequest(&desk, "running", at: at)
            promoLater(1.2 * run.pace) { server in
                guard var run = server.promo, var desk = server.promoDesk() else { return }
                let at = Self.timestamp()
                server.setPullRequest(&desk, "done", at: at)
                run.targets = [run.script.pullRequest(at: at)]
                run.script.opened(&desk, at: at)
                server.promo = run
                server.savePromoDesk(desk)
            }
        } else if decisionID == PromoSample.prDecisionID {
            run.script.fixing(&desk, at: at)
        }
        promo = run
        savePromoDesk(desk)
    }
    private func setPullRequest(_ desk: inout PromoDesk, _ state: String, at: String) {
        desk.edit("decisions", PromoSample.prDecisionID) { card in
            var change = card["change"] as? Object ?? [:]
            change["state"] = state
            card["change"] = change; card["updatedAt"] = at
        }
    }

    func promoRoute(method: String, segments s: [String], query: [String: String], input: Object) -> Reply? {
        guard let run = promo, s.count >= 3, s[0] == "api" else { return nil }
        switch (method, s[1], s.count) {
        case ("POST", "projects", 4) where s[2] == PromoSample.projectID && s[3] == "messages":
            // PM 은 비서가 답하기 조금 앞서 깨어난다. 글을 받는 일은 다른 샘플과 같다.
            if !run.played.contains(.asked), !(input["targetMemberId"] is String) { promoLater(2 * run.pace) { $0.playPromo([.lead]) } }
            return nil
        case ("GET", "projects", _) where s[2] == PromoSample.projectID && s.count >= 4 && s[3] == "changes":
            return promoChanges(run, segments: s, query: query)
        case ("POST", "projects", 5) where s[2] == PromoSample.projectID && s[3] == "changes" && s[4] == "review":
            return promoReview(run, input: input)
        case ("GET", "projects", _) where s[2] == PromoSample.projectID && s.count >= 4 && s[3] == "github":
            if s.count == 4 { return Self.json(["enabled": true, "repo": PromoSample.repo, "public": false, "problem": NSNull(), "targets": run.targets] as Object) }
            if s.count == 5, s[4] == "issues" { return Self.json(["issues": [Any]()]) }
            if s.count == 7, s[4] == "targets", s[6] == "threads" { return Self.json(["threads": [Any]()]) }
            return nil
        case ("GET", "members", 4) where s[3] == "checkpoints":
            let turns = s[2] == PromoSample.mailID ? run.turns : []
            return Self.json(turns.reversed().map { turn -> Object in
                let can = run.version > turn.base
                return ["id": turn.id, "label": turn.label, "startedAt": turn.startedAt, "endedAt": turn.endedAt,
                        "files": PromoSample.Code.files(from: turn.base, to: turn.base + 1).count, "canRestore": can, "why": can ? NSNull() as Any : "changed_later" as Any]
            })
        case ("GET", "checkpoints", 4) where s[3] == "plan":
            guard let turn = run.turns.first(where: { $0.id == s[2] }) else { return refuse("not_found", 404) }
            let rows: [Object] = PromoSample.Code.files(from: turn.base, to: run.version).map(Self.promoFile)
            let busy: [String] = promoBusy ? [run.script.mailName] : []
            let plan: Object = ["key": planKey(turn, run), "restore": rows, "keep": [Any](), "merged": false, "committed": turn.base == 0, "busy": busy]
            return Self.json(plan)
        case ("POST", "checkpoints", 4) where s[3] == "restore":
            return promoRestore(run, checkpointID: s[2], input: input)
        case ("POST", "restores", 4) where s[3] == "undo":
            return promoUndo(run, restoreID: s[2], input: input)
        default: return nil
        }
    }

    private func refuse(_ code: String, _ status: Int = 409) -> Reply {
        Self.json(["error": ServerErrorText.text(code, language: .ko) ?? code, "code": code], status: status)
    }
    private var promoBusy: Bool { promoDesk()?.isWorking(PromoSample.mailID) == true }
    private static func promoFile(_ file: PromoSample.Code.File) -> Object {
        ["path": file.path, "status": file.status, "added": file.added, "removed": file.removed, "kind": "text", "risks": [Any]()]
    }

    // MARK: 바뀐 파일과 줄 의견

    private func promoChanges(_ run: PromoSample.Run, segments s: [String], query: [String: String]) -> Reply? {
        typealias Code = PromoSample.Code
        let busy: [String] = promoBusy ? [PromoSample.mailID] : []
        let source: Object = ["id": PromoSample.sourceID, "kind": "worktree", "memberId": PromoSample.mailID, "title": run.script.mailName, "scopes": ["all"],
                              "branch": Code.branch, "base": "main", "workingMembers": busy]
        if s.count == 4 { return Self.json(["sources": run.played.contains(.code) ? [source] : [Object]()]) }
        guard s[4] == PromoSample.sourceID, run.played.contains(.code) else { return refuse("not_found", 404) }
        if s.count == 5 {
            // 카드의 변경은 카드를 만든 때의 것이다.
            let merge = query["scope"]?.hasPrefix("merge:") == true, version = merge ? 1 : run.version
            let files = Code.files(from: 0, to: version)
            let code = Code.contents(version)
            let reviews: [Object] = run.reviews.map { review in
                var value = review
                let line = review["line"] as? Int ?? 0, path = review["path"] as? String ?? "", old = review["version"] as? Int ?? 0
                func text(_ files: [(path: String, lines: [String])]) -> String? { files.first { $0.path == path }.flatMap { $0.lines.indices.contains(line - 1) ? $0.lines[line - 1] : nil } }
                let still = review["side"] as? String == "old" || text(code) == text(Code.contents(old))
                value["state"] = still ? "same" : "changed"
                value.removeValue(forKey: "version")
                return value
            }
            let scope: String = merge ? Code.mergeScope : "all", key: String = merge ? Code.mergeKey : "all." + Code.hash(version)
            let rows: [Object] = files.map(Self.promoFile)
            let added: Int = files.reduce(0) { $0 + $1.added }, removed: Int = files.reduce(0) { $0 + $1.removed }
            let committedAt: String = run.turns.first?.endedAt ?? Self.timestamp()
            let commits: [Object] = Code.commits.map { ["sha": $0.sha, "subject": $0.subject, "at": committedAt] }
            let body: Object = ["source": source, "scope": scope, "key": key, "files": rows, "total": files.count, "added": added, "removed": removed,
                                "truncated": false, "commits": commits, "reviews": reviews]
            return Self.json(body)
        }
        guard s.count == 6, s[5] == "file" else { return nil }
        guard let version = codeVersion(query["key"], run) else { return refuse("changes_stale") }
        guard let file = Code.files(from: 0, to: version).first(where: { $0.path == query["path"] }) else { return refuse("not_found", 404) }
        return Self.json(["path": file.path, "key": query["key"] ?? "", "hunks": [file.hunk], "next": NSNull(), "masked": 0] as Object)
    }
    /// 그 이름의 변경이 지금도 맞는가. 맞으면 그 코드의 판.
    private func codeVersion(_ key: String?, _ run: PromoSample.Run) -> Int? {
        key == PromoSample.Code.mergeKey ? 1 : key == "all." + PromoSample.Code.hash(run.version) ? run.version : nil
    }

    private func promoReview(_ run: PromoSample.Run, input: Object) -> Reply {
        guard let id = input["id"] as? String, let raw = input["items"] as? [Object], !raw.isEmpty else { return refuse("invalid_body", 400) }
        let items = raw.compactMap { item -> (path: String, side: String, line: Int, text: String)? in
            guard let path = item["path"] as? String, let line = item["line"] as? Int, let text = item["text"] as? String else { return nil }
            return (path, item["side"] as? String ?? "new", line, text)
        }
        let body: Object = ["id": id, "text": run.script.reviewBody(items), "targetMemberId": PromoSample.mailID]
        // 이미 받은 글이면 다시 적지 않는다.
        if run.reviews.contains(where: { $0["messageId"] as? String == id }) { return sendPromoMessage(body) }
        guard let version = codeVersion(input["key"] as? String, run) else { return refuse("changes_stale") }
        let at = Self.timestamp()
        promo?.reviews += items.map { run.script.review($0.path, $0.side, $0.line, $0.text, message: id, at: at, version: version) }
        return sendPromoMessage(body)
    }

    // MARK: 되돌리기

    private func planKey(_ turn: PromoSample.Turn, _ run: PromoSample.Run) -> String { "\(turn.id).\(run.version)" }

    private func promoRestore(_ run: PromoSample.Run, checkpointID: String, input: Object) -> Reply {
        guard let id = input["id"] as? String, let turn = run.turns.first(where: { $0.id == checkpointID }) else { return refuse("not_found", 404) }
        if let done = run.restores[id] { return done.checkpointID == checkpointID ? restored(id, done) : refuse("restore_changed") }
        let count = PromoSample.Code.files(from: turn.base, to: run.version).count
        guard run.version > turn.base, count > 0, !promoBusy else { return refuse("restore_unavailable") }
        guard input["key"] as? String == planKey(turn, run) else { return refuse("restore_changed") }
        return finishRestore(id, PromoSample.Restored(checkpointID: checkpointID, from: run.version, to: turn.base, count: count, canUndo: true))
    }
    private func promoUndo(_ run: PromoSample.Run, restoreID: String, input: Object) -> Reply {
        guard let id = input["id"] as? String, let first = run.restores[restoreID] else { return refuse("not_found", 404) }
        if let done = run.restores[id] { return done.canUndo ? refuse("restore_changed") : restored(id, done) }
        guard first.canUndo, run.version == first.to, !promoBusy else { return refuse("restore_unavailable") }
        return finishRestore(id, PromoSample.Restored(checkpointID: nil, from: first.to, to: first.from, count: first.count, canUndo: false))
    }
    private func finishRestore(_ id: String, _ done: PromoSample.Restored) -> Reply {
        promo?.version = done.to
        promo?.restores[id] = done
        if let desk = promoDesk() { savePromoDesk(desk) }
        return restored(id, done)
    }
    private func restored(_ id: String, _ done: PromoSample.Restored) -> Reply {
        Self.json(["id": id, "restored": done.count, "canUndo": done.canUndo] as Object)
    }
}

// MARK: - 저절로 넘어가기

/// 입력칸에 대표의 말을 적어 두고, `--promo auto` 면 정한 초에 이야기를 넘긴다. 보내기와 결재는 단추를 누를 때와 같은 길로 한다.
@MainActor enum PromoDirector {
    enum Act: Equatable { case send, answer, story(PromoSample.Beat) }
    /// 준비된 뒤 멈춰 있는 시간. 녹화를 자를 여유다.
    static let hold = 3.0
    /// 영상의 초(`hold` 뒤부터)와 하는 일. 비서의 답(4초)과 팀이 깨어나는 때는 `PromoSample.live` 에 있다.
    static let cues: [(second: Double, act: Act)] = [(0.8, .send), (18, .story(.decide)), (23, .answer), (27, .story(.done)), (32, .story(.review))]

    static func start(_ store: AppStore) {
        guard let launch = PromoSample.launch, launch.stage == .before, store.sampleServer != nil else { return }
        Task { @MainActor [weak store] in
            while let ready = store?.promoReady, !ready { try? await Task.sleep(for: .milliseconds(100)) }
            guard let store else { return }
            fill(store)
            guard launch.auto else { return }
            await run(store)
        }
    }
    private static func key(_ store: AppStore) -> String { DraftStore.key(project: store.selectedProjectID, target: nil) }
    static func fill(_ store: AppStore) {
        guard let server = store.sampleServer else { return }
        store.drafts.setText(PromoSample.ask(server.language), for: key(store))
    }

    static func run(_ store: AppStore, hold: Double = PromoDirector.hold, pace: Double = 1) async {
        let clock = ContinuousClock(), start = clock.now
        for (second, act) in cues {
            try? await Task.sleep(until: start.advanced(by: .seconds(hold + second * pace)), clock: clock)
            guard !Task.isCancelled, let server = store.sampleServer else { return }
            switch act {
            case .send:
                // 사람이 먼저 눌렀으면 입력칸이 비어 있다.
                if !store.drafts.text(for: key(store)).isEmpty { await ComposerBar.submit(in: store, targetMemberID: nil) }
            case .answer:
                if let card = store.decisions.first(where: { $0.id == PromoSample.decisionID && $0.status == "open" }) { await store.answerDecision(card, choice: "a", note: nil) }
            case .story(let beat):
                guard server.advancePromo(to: beat) else { NSLog("[PROMO] stopped before %@", "\(beat)"); return }
            }
        }
    }
}

extension AppStore {
    /// 견본의 첫 화면이 다 읽혀 글을 보낼 수 있다.
    fileprivate var promoReady: Bool { connectionStatus == .connected && state?.project.id == PromoSample.projectID && canWrite }
}
#endif
