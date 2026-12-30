import Foundation

// 0.5.1 대표가 한 번에 시킨 여러 일을 하나씩 보이는 줄. 서버 shared/types.ts 의 RequestTask·OwnerRequest.tasks 와 같은 모양이다.
// 진행 중 목록과 아잉이 아래 줄만 읽는다. 요청 하나에 일이 둘 이상일 때만 온다. 없으면(일이 하나, 옛 서버) 전과 같다.
// 화면 글자는 Views/RequestTaskRows.swift 의 RequestTaskText 가 갖는다. 여기는 해석과 계산만 둔다.

private struct TaskKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// 시킨 일 하나(서버 RequestTask).
struct RequestTask: Codable, Sendable, Equatable, Identifiable {
    struct Doer: Codable, Sendable, Equatable { var id = ""; var name = "" }
    var id = ""
    /// 시킨 차례.
    var n = 0
    /// 짧은 이름.
    var text = ""
    /// 모르는 값은 unknown('아직'으로 그린다: 끝났다고 말하지 않는다).
    var state: RequestItemState = .unknown
    /// 지금 도는 턴이 이 일을 들고 있는 직원. 그 직원이 지금 일하는지는 앱이 명부로 한 번 더 본다.
    var doing: [Doer] = []
    /// 못 한 까닭 한 줄.
    var why: String? = nil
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
    }

    /// 받은 목록을 시킨 차례로. 둘이 안 되면 없는 것과 같다.
    static func ordered(_ tasks: [RequestTask]?) -> [RequestTask]? {
        guard let tasks, tasks.count > 1 else { return nil }
        return tasks.sorted { ($0.n, $0.id) < ($1.n, $1.id) }
    }
    var isLeft: Bool { !state.isDone && state != .notDone }
}

/// 화면에 그릴 줄 하나.
struct RequestTaskRow: Identifiable, Equatable, Sendable {
    enum State: Equatable, Sendable {
        case waiting
        /// 맡은 이의 이름('결제 화면', 둘이면 '결제 화면 외 1').
        case doing(String)
        case done
        /// 까닭. 모르면 nil.
        case failed(String?)
    }
    let id: String
    let name: String
    var state: State
    /// 보는 동안 '하는 중'이었던 남은 일. 그 직원이 쉬어도 접힌 쪽으로 숨지 않는다(carry 가 정한다).
    var pinned = false

    /// 아직 일로 나누지 않은 말이 남았다는 줄. 다 끝난 것처럼 읽히지 않게 일 줄과 함께 둔다.
    static let restID = "rest"
    var isRest: Bool { id == Self.restID }

    /// 접을 때의 차례: 못 함 → 남은 일(하는 중과 아직) → 끝. 하는 중과 아직을 나누면 직원이 쉴 때마다 줄이 오르내린다.
    fileprivate var rank: Int {
        switch state { case .failed: 0; case .doing, .waiting: 1; case .done: 2 }
    }
    fileprivate var isLeft: Bool { rank == 1 }

    /// 보이던 '하는 중' 줄은 끝나거나 못 할 때까지 숨기지 않는다. 읽는 도중에 줄이 접힌 쪽으로 들어가지 않는다.
    static func carry(_ rows: [RequestTaskRow], after shown: [RequestTaskRow]) -> [RequestTaskRow] {
        let visible = RequestTaskFold.split(shown).shown
        return rows.map { row in
            var next = row
            next.pinned = row.isLeft && !row.isRest && visible.contains { before in
                guard before.id == row.id else { return false }
                if case .doing = before.state { return true }
                return before.pinned
            }
            return next
        }
    }

    /// 직원이 턴과 턴 사이에 잠깐 쉬는 것까지 그리면 둘째 줄이 생겼다 사라지며 목록이 들썩인다. 방금까지 하던 일은 잠깐 그대로 둔다.
    /// 다른 바뀜(끝, 못 함, 새 일)은 바로 보인다.
    static func steady(_ rows: [RequestTaskRow], after shown: [RequestTaskRow]) -> [RequestTaskRow] {
        rows.map { row in
            guard row.state == .waiting, let before = shown.first(where: { $0.id == row.id }), case .doing = before.state else { return row }
            var kept = row
            kept.state = before.state
            return kept
        }
    }
}

/// 넷까지는 다 보이고, 다섯부터는 남은 일이 먼저 보이게 네 줄로 접는다.
enum RequestTaskFold {
    static let limit = 4

    /// `shown` 은 지금 그릴 줄, `hidden` 은 접었을 때 숨는 줄(펼쳐도 그대로라 '접기'를 그릴지 안다). 차례는 접든 펴든 같다.
    /// 못 한 일, '남은 말' 줄, 보고 있던 하는 중 줄, 앞에 보이지 않은 직원이 하는 일은 넷을 넘어도 숨기지 않는다.
    static func split(_ rows: [RequestTaskRow], all: Bool = false) -> (shown: [RequestTaskRow], hidden: [RequestTaskRow]) {
        guard rows.filter({ !$0.isRest }).count > limit else { return (rows, []) }
        let sorted = rows.enumerated().sorted { ($0.element.rank, $0.offset) < ($1.element.rank, $1.offset) }.map(\.element)
        var shown: [RequestTaskRow] = [], hidden: [RequestTaskRow] = [], busy: Set<String> = []
        for (index, row) in sorted.enumerated() {
            let who: String? = if case .doing(let name) = row.state { name } else { nil }
            if index < limit || row.rank == 0 || row.isRest || row.pinned || who.map({ !busy.contains($0) }) == true {
                shown.append(row)
                if let who { busy.insert(who) }
            } else { hidden.append(row) }
        }
        return (all ? sorted : shown, hidden)
    }
}

extension OwnerRequest {
    /// 진행 중 목록에 그릴 줄. 일이 하나뿐이거나 옛 서버거나 끝난 요청이면 비어 있다. `crew`: 지금 일하는 직원의 id 와 화면 이름(AppStore.taskCrew).
    func taskRows(crew: [String: String]) -> [RequestTaskRow] {
        guard let tasks, !stage.isClosed else { return [] }
        var rows = tasks.map { task in
            RequestTaskRow(id: task.id, name: RequestItemsText.itemName(task.text), state: task.rowState(crew: crew))
        }
        if tasksRest > 0, !tasks.contains(where: \.isLeft) { rows.append(RequestTaskRow(id: RequestTaskRow.restID, name: RequestTaskText.rest, state: .waiting)) }
        return rows
    }

    /// 일로 센 셈. 일이 하나뿐이면 nil.
    var taskCounts: RequestItemCounts? {
        tasks.map { tasks in
            RequestItemCounts(total: tasks.count, done: tasks.filter(\.state.isDone).count, notDone: tasks.filter { $0.state == .notDone }.count, open: tasks.filter(\.isLeft).count)
        }
    }

    /// 남은 일의 수(아직 + 하는 중). 일이 하나인 요청은 1, 막혔거나 '더 확인할 말이 남았어요' 줄이 있는 요청은 적어도 1. 서버 glanceTasks 의 left 와 같은 규칙이다.
    var tasksLeft: Int {
        if stage.isClosed { return 0 }
        return max(stage.isBlocked || (tasks != nil && tasksRest > 0) ? 1 : 0, taskCounts?.open ?? 1)
    }
}

extension [RequestTaskRow] {
    /// 지금 하는 일의 id 와 하는 이.
    var doers: [String: String] {
        reduce(into: [:]) { out, row in if case .doing(let who) = row.state { out[row.id] = who } }
    }
}

extension RequestItemsResult {
    /// 자세한 목록에 없는 일(나누지 않고 맡긴 처음 일이나 덧붙인 일)을 시킨 차례에 끼운다. 펼쳤을 때 접힌 줄에 있던 일이 사라지지 않는다. 다 있으면 받은 그대로다.
    func adding(_ rows: [RequestTaskRow]) -> RequestItemsResult {
        let known = Set(items.map(\.id)), tasks = rows.filter { !$0.isRest }
        guard tasks.contains(where: { !known.contains($0.id) }) else { return self }
        var copy = self
        copy.items = tasks.map { row in items.first { $0.id == row.id } ?? row.item } + items.filter { item in !tasks.contains { $0.id == item.id } }
        return copy
    }
}

extension RequestTaskRow {
    /// 이름과 상태만 아는 일. 하신 말은 아래 요청의 글에 있다.
    fileprivate var item: RequestItem {
        switch state {
        case .waiting, .doing: RequestItem(id: id, text: name, state: .open)
        case .done: RequestItem(id: id, text: name, state: .done)
        case .failed(let why): RequestItem(id: id, text: name, state: .notDone, note: why)
        }
    }
}

extension RequestTask {
    /// 네 상태로. 서버가 '들고 있다'고 하고 그 직원이 지금 일할 때만 하는 중이다.
    fileprivate func rowState(crew: [String: String]) -> RequestTaskRow.State {
        if state.isDone { return .done }
        if state == .notDone {
            let note = plainOneLine(why ?? "")
            return .failed(note.isEmpty ? nil : note)
        }
        let who = state == .open ? doing.compactMap { crew[$0.id] } : []
        return who.first.map { .doing(RequestTaskText.crew($0, others: who.count - 1)) } ?? .waiting
    }
}

/// 아잉이 아래 줄이 쓰는 셈. 일이 여럿인 요청이 열려 있을 때만 있다. 없으면 글과 '+n' 이 전과 같다(하나씩만 시켰을 때, 옛 서버).
struct RequestTasksAhead: Equatable {
    /// 모든 열린 요청의 남은 일.
    var left = 0
    /// 직원 → 지금 하는 일의 이름.
    var names: [String: String] = [:]
    /// 일이 하나인 요청을 지금 하고 있는 직원. 이름 대신 적어 둔 '지금 하는 일'을 보인다.
    var solo: Set<String> = []

    init?(_ requests: [OwnerRequest], crew: [String: String]) {
        let open = requests.filter { !$0.stage.isClosed }
        guard open.contains(where: { $0.tasks != nil }) else { return nil }
        for request in open {
            left += request.tasksLeft
            if let tasks = request.tasks {
                for task in tasks where task.state == .open {
                    for one in task.doing where crew[one.id] != nil && names[one.id] == nil { names[one.id] = RequestItemsText.itemName(task.text) }
                }
            } else if request.stage == .inProgress {
                solo.formUnion(request.links.filter { $0.reportedKind == nil && crew[$0.memberId] != nil }.map(\.memberId))
            }
        }
    }
}

extension AppStore {
    /// 목록에 그릴 일 줄. 일이 하나인 요청은 직원 명부를 읽지 않는다.
    func taskRows(_ request: OwnerRequest) -> [RequestTaskRow] { request.tasks == nil ? [] : request.taskRows(crew: taskCrew) }

    /// 지금 일하는 직원의 id 와 화면 이름. 비서는 빼고, 비서 모드의 총괄은 'PM' 이다.
    var taskCrew: [String: String] {
        let pm = secretaryPMID
        return members.reduce(into: [:]) { crew, member in
            if SecretaryStatus.isBusy(member) { crew[member.id] = member.id == pm ? rankName("conductor", pm: true) : member.name }
        }
    }

    /// 고른 프로젝트의 열린 요청에서 센 남은 일. 요청판을 아직 읽지 않았으면 없다.
    var tasksAhead: RequestTasksAhead? {
        guard let project = selectedProjectID, requestBoard.showsList(for: api, projectID: project), let open = requestBoard.list?.open else { return nil }
        return RequestTasksAhead(open.map(shownRequest), crew: taskCrew)
    }
}
