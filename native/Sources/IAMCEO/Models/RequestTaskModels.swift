import Foundation

// 0.5.1 대표가 시킨 일을 하나씩 보이는 줄. 서버 shared/types.ts 의 RequestTask·RequestBlock·RequestHold 와 같은 모양이다.
// 요청 하나에 일이 둘 이상일 때만 tasks 가 온다. 없으면(일이 하나, 옛 서버) 요청 자체가 일 하나다.
// 목록, 절의 수, 아잉이 아래 줄, 읽어 주기가 모두 RequestBoardLine 하나를 읽는다. 화면 글자는 Views/RequestTaskRows.swift 의 RequestTaskText 가 갖는다.

private struct TaskKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 막혔다는 보고 하나(서버 RequestBlock).
struct RequestBlock: Codable, Sendable, Equatable {
    var why = ""
    var at = ""
    var messageId: String? = nil
    /// 막혔다고 한 이의 화면 이름. PM 이면 'PM'.
    var by: String? = nil
    /// looseBlocks 에만: 이 중 하나가 막혔다. 어느 일인지 전혀 모르면 비어 있다.
    var taskIds: [String] = []
}
extension RequestBlock {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: TaskKey.self)
        why = c.lenient(String.self, forKey: TaskKey("why")) ?? ""
        at = c.lenient(String.self, forKey: TaskKey("at")) ?? ""
        messageId = c.lenient(String.self, forKey: TaskKey("messageId"))
        by = c.lenient(String.self, forKey: TaskKey("by"))
        taskIds = c.lenientArray(String.self, forKey: TaskKey("taskIds")) ?? []
    }
}

/// 나중에 하기로 했거나 때를 기다리는 까닭(서버 RequestHold).
struct RequestHold: Codable, Sendable, Equatable {
    enum By: String, Codable, Sendable { case owner, after, until, wait }
    /// 모르는 값은 wait 로 본다.
    var by: By = .wait
    /// 이유 한 줄.
    var text: String? = nil
    /// 앞사람의 이름.
    var after: String? = nil
    /// ISO 시각 또는 YYYY-MM-DD.
    var until: String? = nil
    var since = ""
    /// 막힌 채 보류했으면 그 막힘.
    var blocked: RequestBlock? = nil
}
extension RequestHold {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: TaskKey.self)
        by = c.lenient(By.self, forKey: TaskKey("by")) ?? .wait
        text = c.lenient(String.self, forKey: TaskKey("text"))
        after = c.lenient(String.self, forKey: TaskKey("after"))
        until = c.lenient(String.self, forKey: TaskKey("until"))
        since = c.lenient(String.self, forKey: TaskKey("since")) ?? ""
        blocked = c.lenient(RequestBlock.self, forKey: TaskKey("blocked"))
    }
}

/// 시킨 일 하나(서버 RequestTask).
struct RequestTask: Codable, Sendable, Equatable, Identifiable {
    struct Doer: Codable, Sendable, Equatable { var id = ""; var name = "" }
    var id = ""
    /// 시킨 차례.
    var n = 0
    /// 짧은 이름.
    var text = ""
    /// 모르는 값은 unknown(끝났다고 말하지 않는다).
    var state: RequestItemState = .unknown
    /// 지금 도는 턴이 이 일을 들고 있는 직원. 그 직원이 지금 일하는지는 앱이 명부로 한 번 더 본다.
    var doing: [Doer] = []
    /// 못 한 까닭 한 줄.
    var why: String? = nil
    /// 처음 시킨 때. 보류를 풀고 다시 시작한 일은 그때.
    var askedAt: String? = nil
    /// 답이 적힌 때.
    var endedAt: String? = nil
    /// 답 없는 일의 단계. 모르는 값은 unknown('진행 중'으로 그린다).
    var step: OwnerRequestStage? = nil
    /// 맡은 직원. 누구의 일인지 모르면 비어 있다.
    var members: [Doer] = []
    /// 결과 한 줄.
    var note: String? = nil
    /// 그 답을 적은 보고 글.
    var reportMessageId: String? = nil
    /// 취소로 닫혔다.
    var cancelled = false
    var blocked: RequestBlock? = nil
    var hold: RequestHold? = nil
}
extension RequestTask.Doer {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: TaskKey.self)
        id = try c.decode(String.self, forKey: TaskKey("id"))
        name = c.lenient(String.self, forKey: TaskKey("name")) ?? ""
    }
}
extension RequestTask {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: TaskKey.self)
        id = try c.decode(String.self, forKey: TaskKey("id"))
        text = try c.decode(String.self, forKey: TaskKey("text"))
        n = c.lenient(Int.self, forKey: TaskKey("n")) ?? 0
        state = c.lenient(RequestItemState.self, forKey: TaskKey("state")) ?? .unknown
        doing = c.lenientArray(Doer.self, forKey: TaskKey("doing")) ?? []
        why = c.lenient(String.self, forKey: TaskKey("why"))
        askedAt = c.lenient(String.self, forKey: TaskKey("askedAt"))
        endedAt = c.lenient(String.self, forKey: TaskKey("endedAt"))
        step = c.lenient(OwnerRequestStage.self, forKey: TaskKey("step")).map { [.received, .accepted, .assigned, .inProgress, .reported].contains($0) ? $0 : .unknown }
        members = c.lenientArray(Doer.self, forKey: TaskKey("members")) ?? []
        note = c.lenient(String.self, forKey: TaskKey("note"))
        reportMessageId = c.lenient(String.self, forKey: TaskKey("reportMessageId"))
        cancelled = c.lenient(Bool.self, forKey: TaskKey("cancelled")) ?? false
        blocked = c.lenient(RequestBlock.self, forKey: TaskKey("blocked"))
        hold = c.lenient(RequestHold.self, forKey: TaskKey("hold"))
    }

    /// 받은 목록을 시킨 차례로. 둘이 안 되면 없는 것과 같다.
    static func ordered(_ tasks: [RequestTask]?) -> [RequestTask]? {
        guard let tasks, tasks.count > 1 else { return nil }
        return tasks.sorted { ($0.n, $0.id) < ($1.n, $1.id) }
    }
    /// 아직 답이 없다.
    var isLeft: Bool { !state.isDone && state != .notDone }
}

// MARK: - 목록의 줄

/// 목록의 한 칸. 시킨 일 하나마다 하나이고, 나누지 않은 요청이면 요청이 곧 일이다.
struct RequestBoardLine: Identifiable, Equatable, Sendable {
    /// 화면에 놓는 차례 그대로다.
    enum Section: Int, CaseIterable, Sendable {
        case fresh, blocked, held, going, finished
        /// 끝난 일이 가는 두 절.
        var isEnded: Bool { self == .fresh || self == .finished }
    }
    enum Part: Equatable, Sendable {
        /// 나누지 않은 요청.
        case whole
        case task(RequestTask)
        /// 남은 일이 없거나 모두 보류인데 아직 일로 나누지 않은 말이 남았다.
        case rest
        /// 막혔다는 보고는 있는데 어느 일인지 모른다.
        case loose(RequestBlock)
    }
    enum Status: Equatable, Sendable {
        /// 넘김·PM 확인·배정·진행 중·마무리 중.
        case step(OwnerRequestStage)
        /// 서버가 '들고 있다'고 하고 그 직원이 지금 일한다.
        case doing
        case blocked, failed, held, done
        /// PM 이 끝냈는데 이 일의 답은 없다. 뒤의 것은 PM 의 말도 없다.
        case toldDone, unconfirmed
        case cancelled
    }

    /// 일의 id. 나누지 않은 요청은 요청의 id. '봤음'과 펼침이 이것으로 남는다.
    let id: String
    let request: OwnerRequest
    let part: Part
    var section: Section
    var status: Status
    /// 이 일을 하고 있는 이의 이름. 보류한 일이면 아직 멈추지 않은 이.
    var doers: [String] = []
    /// 하는 이가 하나이고 그 직원이 하는 일이 이것 하나면 그 id. 적어 둔 '지금 하는 일'이 이 일의 것이라고 볼 수 있을 때만 있다.
    var solo: String? = nil
    /// 오른쪽 시간이 세기 시작하는 때(끝난 일은 끝난 때).
    var since = ""
    /// 같은 요청의 막힘 줄이 이것 하나다. 요청의 막힘을 푸는 단추를 이 줄에 붙여도 된다.
    var onlyBlock = false

    var task: RequestTask? { if case .task(let task) = part { task } else { nil } }
    var looseBlock: RequestBlock? { if case .loose(let block) = part { block } else { nil } }
    /// 일이 여럿인 요청의 줄인가.
    var isPart: Bool { part != .whole }
    var hold: RequestHold? { section != .held ? nil : task?.hold ?? (isPart ? nil : request.hold) }
}

extension RequestBoardLine {
    /// 목록의 모든 줄을 절의 차례대로. `crew`: 지금 일하는 직원의 id 와 화면 이름(AppStore.taskCrew). `seen`: 이 기기에서 본 일(RequestSeen). nil 이면 끝난 일을 모두 본 것으로 친다.
    static func lines(_ list: OwnerRequestList, crew: [String: String] = [:], seen: Set<String>? = nil) -> [RequestBoardLine] {
        let requests = list.open + list.closed, load = workload(requests)
        return requests.flatMap { of($0, crew: crew, seen: seen, load: load) }.enumerated().sorted { a, b in
            let one = a.element, two = b.element
            guard one.section == two.section else { return one.section.rawValue < two.section.rawValue }
            let first = one.section == .going ? one.request.createdAt : one.since, second = two.section == .going ? two.request.createdAt : two.since
            // 막힘만 오래된 것부터. 때가 같으면 받은 차례(한 요청 안에서는 시킨 차례).
            return first == second ? a.offset < b.offset : one.section == .blocked ? first < second : first > second
        }.map(\.element)
    }

    /// 한 요청의 줄. 시킨 차례다.
    static func of(_ request: OwnerRequest, crew: [String: String] = [:], seen: Set<String>? = nil, load: [String: Int] = [:]) -> [RequestBoardLine] {
        let closed = request.stage.isClosed
        func ended(_ id: String) -> Section {
            guard let seen, !seen.contains(id), !(closed && seen.contains(request.id)) else { return .finished }
            return .fresh
        }
        guard let tasks = request.tasks else { return [whole(request, ended: ended(request.id), crew: crew, load: load)] }
        var out = tasks.map { task in
            let (section, status) = place(task, in: request, ended: ended(task.id))
            var line = RequestBoardLine(id: task.id, request: request, part: .task(task), section: section, status: status)
            let who = section == .going || section == .held ? task.doing.filter { crew[$0.id] != nil } : []
            line.doers = who.compactMap { crew[$0.id] }
            if section == .going, !who.isEmpty {
                line.status = .doing
                if who.count == 1, load[who[0].id, default: 0] <= 1 { line.solo = who[0].id }
            }
            let since: String? = switch status {
            case .blocked: task.blocked?.at
            case .failed: section == .blocked ? task.blocked?.at ?? task.endedAt : task.endedAt ?? request.closedAt
            case .held: task.hold?.since
            case .done: task.endedAt ?? request.closedAt
            case .toldDone, .unconfirmed, .cancelled: request.closedAt ?? task.endedAt
            case .step, .doing: task.askedAt
            }
            line.since = since ?? (section.isEnded ? request.stageAt : request.createdAt)
            return line
        }
        guard !closed else { return out }
        // 서버가 세는 조건과 같다(tasksRest): 보류한 일만 남았어도 나누지 않은 말은 진행 중이다.
        if request.tasksRest > 0, !tasks.contains(where: { $0.isLeft && $0.hold == nil && !$0.cancelled }) {
            out.append(RequestBoardLine(id: "\(request.id):rest", request: request, part: .rest, section: .going, status: .step(.inProgress), since: request.createdAt))
        }
        out += request.looseBlocks.map { block in
            RequestBoardLine(id: "\(request.id):block:\(block.messageId ?? block.at)", request: request, part: .loose(block), section: .blocked, status: .blocked, since: block.at)
        }
        if let only = out.firstIndex(where: { $0.section == .blocked }), only == out.lastIndex(where: { $0.section == .blocked }) { out[only].onlyBlock = true }
        return out
    }

    private static func whole(_ request: OwnerRequest, ended: Section, crew: [String: String], load: [String: Int]) -> RequestBoardLine {
        var line = RequestBoardLine(id: request.id, request: request, part: .whole, section: .going, status: .step(request.stage), since: request.askedAt ?? request.createdAt)
        if request.stage.isClosed {
            line.section = request.stage == .dropped ? .finished : ended
            line.status = request.stage == .dropped ? .cancelled : .done
            line.since = request.closedAt ?? request.stageAt
        } else if let hold = request.hold {
            line.section = .held; line.status = .held; line.since = hold.since
            // 요청째 보류에는 서버의 doing 이 없다. 보고하지 않은 지시를 든 직원이 지금 일하고 든 일이 이것 하나면 아직 그 일을 하고 있다.
            // 때나 앞사람을 기다리는 보류는 서버가 도는 턴이 없을 때만 싣는다: 그 직원이 일하면 다른 일이다.
            if hold.by == .owner {
                var seen: Set<String> = []
                line.doers = request.links.filter { $0.delivered && $0.reportedKind == nil && load[$0.memberId, default: 0] <= 1 && seen.insert($0.memberId).inserted }.compactMap { crew[$0.memberId] }
            }
        } else if request.stage.isBlocked {
            line.section = .blocked; line.status = .blocked; line.since = request.stageAt; line.onlyBlock = true
        }
        return line
    }

    /// 어느 절인가. 서버가 정한 것을 차례대로 놓기만 한다.
    private static func place(_ task: RequestTask, in request: OwnerRequest, ended: Section) -> (Section, Status) {
        // 취소한 요청에서 답을 받지 못한 일은 서버가 표시를 빠뜨려도 하는 중이 아니다.
        if task.cancelled || (request.stage == .dropped && task.isLeft) { return (.finished, .cancelled) }
        if request.stage.isClosed {
            if task.state == .notDone { return (ended, .failed) }
            return (ended, task.state.isDone ? .done : RequestBoardText.closeText(request) == nil ? .unconfirmed : .toldDone)
        }
        if task.blocked != nil || (task.state == .notDone && task.hold == nil) { return (.blocked, task.state == .notDone ? .failed : .blocked) }
        if task.hold != nil { return (.held, .held) }
        if task.state.isDone { return (ended, .done) }
        return (.going, .step(task.step ?? .unknown))
    }

    /// 직원마다 지금 들고 있는 일의 수. 하나짜리 요청은 보고하지 않은 지시로 센다(AppStore.doing 과 같다).
    private static func workload(_ requests: [OwnerRequest]) -> [String: Int] {
        requests.filter { !$0.stage.isClosed }.reduce(into: [:]) { out, request in
            if let tasks = request.tasks { for one in tasks.flatMap(\.doing) { out[one.id, default: 0] += 1 } }
            else { for id in Set(request.links.filter { $0.reportedKind == nil }.map(\.memberId)) { out[id, default: 0] += 1 } }
        }
    }

    /// 직원이 턴과 턴 사이에 잠깐 쉬는 것까지 그리면 둘째 줄이 바뀌었다 돌아오며 목록이 들썩인다. 방금까지 하던 이(`kept`)를 잠깐 그대로 둔다.
    /// 다른 바뀜(끝, 막힘, 마무리 중)은 바로 보인다.
    func steady(_ kept: [String]) -> RequestBoardLine {
        guard doers.isEmpty, !kept.isEmpty, task != nil || status == .held, status == .held || status == .step(.inProgress) || status == .step(.unknown) else { return self }
        var copy = self
        copy.doers = kept
        if section == .going { copy.status = .doing }
        return copy
    }
}

extension RequestBoardLine {
    /// 요청이나 줄로 찾아왔을 때 펼칠 줄. 요청이면 막힘 → 진행 중 → 보류 → 새 결과 → 끝난 일 차례로 첫 줄이다.
    static func landing(_ id: String, in lines: [RequestBoardLine]) -> RequestBoardLine? {
        if let line = lines.first(where: { $0.id == id }) { return line }
        // 보고 있던 막힘 줄이 그사이 풀렸으면 그 요청의 다른 줄로 간다.
        let own = lines.filter { $0.request.id == id || id.hasPrefix($0.request.id + ":") }
        return [.blocked, .going, .held, .fresh, .finished].lazy.compactMap { (kind: Section) in own.first { $0.section == kind } }.first
    }

    /// 담당 줄. 여럿 시킨 요청이면 이 일을 맡은 이의 것만이다.
    var links: [OwnerRequestLink] {
        guard isPart else { return request.links }
        let ids = Set((task?.members ?? []).map(\.id))
        return request.links.filter { ids.contains($0.memberId) }
    }

    /// 갈 수 있는 글. 여럿 시킨 요청의 '결과 보기'는 이 일의 보고로 간다. 그 글을 모르면 끝난 요청의 결과 글만 쓴다: 다른 일의 막힘으로 보내지 않는다.
    var jumpTargets: [RequestJump] {
        guard isPart else { return request.jumpTargets }
        let own = [task?.reportMessageId, (task?.blocked ?? task?.hold?.blocked ?? looseBlock)?.messageId].compactMap { $0 }.first { !$0.isEmpty }
        return request.jumpTargets.filter { if case .result = $0 { false } else { true } }
            + [own ?? (request.stage == .done ? request.resultMessageID : nil)].compactMap { $0.map(RequestJump.result) }
    }
}

/// 마지막 재료와 그 줄. 재료가 같으면 다시 만들지 않는다. 참조라 바꿔도 몸체를 다시 계산하지 않는다.
@MainActor final class RequestLineMemo {
    struct Input: Equatable { var list: OwnerRequestList; var crew: [String: String] = [:]; var seen: Set<String>? = nil }
    private var key: Input?
    private var cached: [RequestBoardLine] = []
    private(set) var builds = 0
    func lines(_ input: Input) -> [RequestBoardLine] {
        if key == input { return cached }
        key = input; cached = RequestBoardLine.lines(input.list, crew: input.crew, seen: input.seen); builds += 1
        return cached
    }
}

extension RequestItemsResult {
    /// 자세한 목록에 없는 일(나누지 않고 맡긴 처음 일이나 덧붙인 일)을 시킨 차례에 끼운다. 함께 시킨 일이 빠지지 않는다. 다 있으면 받은 그대로다.
    func adding(_ tasks: [RequestTask]) -> RequestItemsResult {
        let known = Set(items.map(\.id))
        guard tasks.contains(where: { !known.contains($0.id) }) else { return self }
        var copy = self
        copy.items = tasks.map { task in items.first { $0.id == task.id } ?? RequestItem(id: task.id, text: task.text, state: task.state, note: task.state == .notDone ? task.why : task.note) }
            + items.filter { item in !tasks.contains { $0.id == item.id } }
        return copy
    }
}

/// 아잉이 아래 줄이 쓰는 셈. 목록과 같은 줄에서 센다. 보류를 아는 서버(`holds`)면 열린 요청이 있을 때 늘 있고,
/// 옛 서버면 일이 여럿인 요청이 열려 있을 때만 있다(없으면 글과 '+n' 이 전과 같다).
struct RequestTasksAhead: Equatable {
    /// 막힘과 진행 중에 있는 일의 수. 어느 일인지 모르는 막힘은 그 일들이 이미 진행 중에 있어 세지 않는다. 서버 glanceTasks 의 left 와 같은 규칙이다.
    var left = 0
    /// 직원 → 지금 하는 일의 이름.
    var names: [String: String] = [:]
    /// 일이 하나인 요청을 지금 하고 있는 직원. 이름 대신 적어 둔 '지금 하는 일'을 보인다.
    var solo: Set<String> = []

    init?(_ lines: [RequestBoardLine], crew: [String: String], holds: Bool = false) {
        let open = lines.filter { !$0.request.stage.isClosed }
        guard open.contains(where: { holds || $0.isPart }) else { return nil }
        var counts: [String: Int] = [:], loose: Set<String> = []
        for line in open where line.section == .blocked || line.section == .going {
            if line.looseBlock != nil { loose.insert(line.request.id) } else { counts[line.request.id, default: 0] += 1 }
        }
        left = counts.values.reduce(0, +) + loose.filter { counts[$0] == nil }.count
        // 한 직원이 여럿을 들고 있으면 먼저 시킨 일의 이름이다. 막혔다고 한 일도 아직 붙들고 있으면 그 이름이다(서버 glanceTasks 와 같다).
        for line in open.filter({ $0.section == .going || $0.section == .blocked }).sorted(by: { ($0.request.createdAt, $0.task?.n ?? 0) < ($1.request.createdAt, $1.task?.n ?? 0) }) {
            if let task = line.task {
                for one in task.doing where crew[one.id] != nil && names[one.id] == nil { names[one.id] = RequestItemsText.itemName(task.text) }
            } else if line.part == .whole, line.request.stage == .inProgress {
                solo.formUnion(line.request.links.filter { $0.reportedKind == nil && crew[$0.memberId] != nil }.map(\.memberId))
            }
        }
    }
}

extension AppStore {
    /// 지금 일하는 직원의 id 와 화면 이름. 비서는 빼고, 비서 모드의 총괄은 'PM' 이다.
    var taskCrew: [String: String] {
        let pm = secretaryPMID
        return members.reduce(into: [:]) { crew, member in
            if SecretaryStatus.isBusy(member) { crew[member.id] = member.id == pm ? rankName("conductor", pm: true) : member.name }
        }
    }

    /// 화면에 그리는 요청 목록. 항목을 모르는 서버에서는 항목 칸을 뺀다.
    func shownRequests(_ list: OwnerRequestList) -> OwnerRequestList {
        serverRequestItems ? list : OwnerRequestList(open: list.open.map(\.withoutItems), closed: list.closed.map(\.withoutItems))
    }

    /// 고른 프로젝트의 열린 요청에서 센 남은 일. 요청판을 아직 읽지 않았으면 없다.
    var tasksAhead: RequestTasksAhead? {
        guard let project = selectedProjectID, requestBoard.showsList(for: api, projectID: project), let list = requestBoard.list, !list.open.isEmpty else { return nil }
        let shown = shownRequests(OwnerRequestList(open: list.open)), crew = taskCrew
        return RequestTasksAhead(requestBoard.openLines.lines(.init(list: shown, crew: crew)), crew: crew, holds: serverFeatures.requestHolds)
    }
}
