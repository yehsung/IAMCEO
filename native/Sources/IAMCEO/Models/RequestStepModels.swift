import Foundation
import Observation

// 0.5.0 요청 하나의 과정(서버 shared/types.ts 의 RequestStepsResult·RequestWorkResult 와 같은 모양).
// 큰 마디는 마지막 쪽부터 오고, 잔 단계는 묶음을 펼칠 때 따로 읽는다. 모르는 갈래의 마디는 지나친다.

private struct StepKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

enum RequestStepKind: String, SafeStringEnum {
    case handed, amended, assigned, started, news, blocked, unblocked, reported, done, dropped, work, unknown
}

/// 큰 마디 하나. work 는 두 마디 사이에 한 직원이 한 일의 묶음이다.
struct RequestStep: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var kind: RequestStepKind = .unknown
    var at = ""
    var memberId: String? = nil
    var memberName: String? = nil
    var pm = false
    /// 같은 팀장에게 다시 맡겼다.
    var again = false
    /// 직원이 쓴 글. 정해진 말은 앱이 쓴다.
    var text: String? = nil
    var messageId: String? = nil
    /// 묶음의 잔 단계 수.
    var count = 0
    /// 묶음의 마지막 때. nil 이면 지금 하는 중이다.
    var until: String? = nil

    var isLive: Bool { kind == .work && until == nil }
}
extension RequestStep {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: StepKey.self)
        id = try c.decode(String.self, forKey: StepKey("id"))
        kind = try c.decode(RequestStepKind.self, forKey: StepKey("kind"))
        at = c.lenient(String.self, forKey: StepKey("at")) ?? ""
        memberId = c.lenient(String.self, forKey: StepKey("memberId"))
        memberName = c.lenient(String.self, forKey: StepKey("memberName"))
        pm = c.lenient(Bool.self, forKey: StepKey("pm")) ?? false
        again = c.lenient(Bool.self, forKey: StepKey("again")) ?? false
        text = c.lenient(String.self, forKey: StepKey("text"))
        messageId = c.lenient(String.self, forKey: StepKey("messageId"))
        count = c.lenient(Int.self, forKey: StepKey("count")) ?? 0
        until = c.lenient(String.self, forKey: StepKey("until"))
    }
}

enum RequestWorkKind: String, SafeStringEnum {
    case read, edit, run, search, web, delegate, ask, file, other, unknown
}

/// 잔 단계 하나. text 는 직원이 도구를 부르며 적은 설명이다.
struct RequestWorkStep: Codable, Sendable, Equatable, Identifiable {
    var id = ""
    var at = ""
    var kind: RequestWorkKind = .unknown
    var text: String? = nil
    /// 설명 없이 잇따라 한 같은 일을 묶은 수.
    var count = 1
}
extension RequestWorkStep {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: StepKey.self)
        id = try c.decode(String.self, forKey: StepKey("id"))
        at = c.lenient(String.self, forKey: StepKey("at")) ?? ""
        kind = c.lenient(RequestWorkKind.self, forKey: StepKey("kind")) ?? .unknown
        text = c.lenient(String.self, forKey: StepKey("text"))
        count = c.lenient(Int.self, forKey: StepKey("count")) ?? 1
    }
}

/// 지금 이 요청을 하고 있는 직원.
struct RequestDoing: Codable, Sendable, Equatable, Identifiable {
    var memberId = ""
    var memberName = ""
    var pm = false
    /// 그 직원이 적어 둔 지금 하는 일.
    var text: String? = nil
    var last: RequestWorkStep? = nil
    var id: String { memberId }
}
extension RequestDoing {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: StepKey.self)
        memberId = try c.decode(String.self, forKey: StepKey("memberId"))
        memberName = c.lenient(String.self, forKey: StepKey("memberName")) ?? ""
        pm = c.lenient(Bool.self, forKey: StepKey("pm")) ?? false
        text = c.lenient(String.self, forKey: StepKey("text"))
        last = c.lenient(RequestWorkStep.self, forKey: StepKey("last"))
    }
}

struct RequestStepsResult: Codable, Sendable, Equatable {
    var steps: [RequestStep] = []
    /// 이 쪽보다 앞에 남은 마디 수.
    var earlier = 0
    /// 전체 단계 수. 서버가 아직 다 읽지 못했으면 nil.
    var total: Int? = nil
    var doing: [RequestDoing] = []
}
extension RequestStepsResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: StepKey.self)
        steps = try c.requiredLossyArray(RequestStep.self, forKey: StepKey("steps"))
        earlier = c.lenient(Int.self, forKey: StepKey("earlier")) ?? 0
        total = c.lenient(Int.self, forKey: StepKey("total"))
        doing = c.lenientArray(RequestDoing.self, forKey: StepKey("doing")) ?? []
    }

    /// 앞쪽을 더 읽어 둔 목록에 마지막 쪽을 잇는다. 이어지는 자리가 없으면 마지막 쪽만 남긴다.
    static func joined(_ old: [RequestStep], with page: RequestStepsResult) -> (steps: [RequestStep], earlier: Int) {
        guard let first = page.steps.first, let at = old.firstIndex(where: { $0.id == first.id }) else { return (page.steps, page.earlier) }
        return (Array(old[..<at]) + page.steps, max(0, page.earlier - at))
    }
}

struct RequestWorkResult: Codable, Sendable, Equatable {
    var steps: [RequestWorkStep] = []
    /// 더 있으면 다음에 읽을 자리.
    var next: Int? = nil
}
extension RequestWorkResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: StepKey.self)
        steps = try c.requiredLossyArray(RequestWorkStep.self, forKey: StepKey("steps"))
        next = c.lenient(Int.self, forKey: StepKey("next"))
    }
}

/// 요청 하나의 과정을 읽어 둔다. 과정을 그리는 화면마다 하나씩 갖고, 화면이 보이는 동안만 읽는다.
@MainActor @Observable final class RequestStepsPanel {
    private(set) var steps: [RequestStep] = []
    private(set) var earlier = 0
    private(set) var total: Int?
    private(set) var doing: [RequestDoing] = []
    private(set) var loaded = false
    private(set) var error: String?
    private(set) var loadingEarlier = false
    /// 펼친 묶음과 읽어 둔 잔 단계.
    private(set) var opened: Set<String> = []
    private(set) var work: [String: RequestWorkResult] = [:]
    /// 저절로 늘어난 내용을 화면에 넣는 길. 화면은 읽던 자리를 지키며 넣는다.
    @ObservationIgnored var place: (_ change: @escaping () -> Void) -> Void = { $0() }
    /// 처음 열 때 긴 과정은 끝의 몇 마디만 보인다. 그 첫 마디. 새 마디가 붙어도 이 자리는 그대로다.
    private(set) var firstShown: String?
    static let firstCount = 12
    @ObservationIgnored private var owner: String?
    /// 읽기의 차례. 늦게 온 앞 답이 새 내용을 덮지 않는다.
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var applied = 0

    /// 지금 보이는 마디.
    var shown: ArraySlice<RequestStep> {
        guard let firstShown, let at = steps.firstIndex(where: { $0.id == firstShown }) else { return steps[...] }
        return steps[at...]
    }
    /// 앞에 더 있는 마디 수.
    var hidden: Int { earlier + steps.count - shown.count }

    private func path(_ projectID: String, _ requestID: String) -> String {
        "/api/projects/\(APIClient.segment(projectID))/requests/\(APIClient.segment(requestID))/steps"
    }

    /// 마지막 쪽과 펼친 묶음에서 바뀐 것을 읽는다. 실패하면 읽어 둔 것을 그대로 둔다.
    func load(_ api: APIClient, projectID: String, requestID: String) async {
        let next = "\(ObjectIdentifier(api).hashValue)|\(projectID)|\(requestID)"
        if owner != next {
            owner = next; asked &+= 1; applied = asked
            steps = []; earlier = 0; total = nil; doing = []; loaded = false; error = nil; opened = []; work = [:]; firstShown = nil
        }
        asked &+= 1
        let mine = asked
        do {
            let page: RequestStepsResult = try await api.request(path(projectID, requestID))
            var fresh: [String: RequestWorkResult] = [:]
            for step in page.steps where opened.contains(step.id) {
                if let rows = try await reread(step, api, path(projectID, requestID)) { fresh[step.id] = rows }
            }
            guard owner == next, mine > applied else { return }
            let joined = RequestStepsResult.joined(steps, with: page)
            let same = joined.steps == steps && joined.earlier == earlier && page.total == total && page.doing == doing && fresh.allSatisfy { work[$0.key] == $0.value }
            applied = mine; error = nil
            if loaded, same { return }
            place { [weak self] in
                guard let self, self.owner == next, self.applied == mine else { return }
                let joined = RequestStepsResult.joined(self.steps, with: page)
                self.steps = joined.steps; self.earlier = joined.earlier; self.total = page.total; self.doing = page.doing; self.loaded = true
                if self.firstShown == nil || !joined.steps.contains(where: { $0.id == self.firstShown }) { self.firstShown = joined.steps.suffix(Self.firstCount).first?.id }
                self.work.merge(fresh) { _, new in new }
                let left = Set(joined.steps.map(\.id))
                self.opened.formIntersection(left)
                self.work = self.work.filter { left.contains($0.key) }
            }
        } catch let failure where RequestBoardPanel.isCancellation(failure) {
            // 취소는 오류가 아니다.
        } catch {
            guard owner == next, mine > applied else { return }
            self.error = Self.message(error)
        }
    }

    /// 다음에 읽을 때까지. nil 이면 더 읽지 않는다(끝난 일).
    func pause(closed: Bool) -> Duration? {
        if loaded, total == nil { return .seconds(1) }
        if closed { return error == nil ? nil : .seconds(15) }
        return .seconds(doing.isEmpty ? 15 : 4)
    }

    /// 앞 마디 더 보기. 읽어 둔 것이 있으면 그것부터 보인다.
    func loadEarlier(_ api: APIClient, projectID: String, requestID: String) async {
        guard !loadingEarlier, let first = steps.first else { return }
        if firstShown != first.id { place { [weak self] in self?.firstShown = first.id }; return }
        guard earlier > 0 else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page: RequestStepsResult = try await api.request("\(path(projectID, requestID))?before=\(APIClient.segment(first.id))")
            guard steps.first?.id == first.id else { return }
            place { [weak self] in
                guard let self, self.steps.first?.id == first.id else { return }
                self.steps = page.steps + self.steps; self.earlier = page.earlier; self.firstShown = self.steps.first?.id
            }
        } catch let failure where RequestBoardPanel.isCancellation(failure) {
        } catch { self.error = Self.message(error) }
    }

    /// 묶음을 펼치거나 접는다. 펼쳤으면 참.
    @discardableResult func flip(_ step: RequestStep) -> Bool {
        if opened.contains(step.id) { opened.remove(step.id); return false }
        opened.insert(step.id)
        return true
    }
    /// 펼치고 처음 읽는다.
    func toggle(_ step: RequestStep, _ api: APIClient, projectID: String, requestID: String) async {
        guard flip(step), work[step.id] == nil else { return }
        await more(step, api, projectID: projectID, requestID: requestID)
    }

    /// 묶음의 다음 잔 단계.
    func more(_ step: RequestStep, _ api: APIClient, projectID: String, requestID: String) async {
        let from = work[step.id]?.next ?? 0
        do {
            let page: RequestWorkResult = try await api.request("\(path(projectID, requestID))/\(APIClient.segment(step.id))?from=\(from)")
            guard opened.contains(step.id), (work[step.id]?.next ?? 0) == from else { return }
            work[step.id] = RequestWorkResult(steps: Array((work[step.id]?.steps ?? []).prefix(from)) + page.steps, next: page.next)
        } catch let failure where RequestBoardPanel.isCancellation(failure) {
        } catch {
            // 그 사이 묶음이 나뉘어 번호가 바뀌었으면 접는다. 다시 읽으면 새 묶음이 보인다.
            opened.remove(step.id)
            if (error as? APIError)?.code != "request_step_not_found" { self.error = Self.message(error) }
        }
    }

    /// 끝까지 펼쳐 둔 묶음이 늘거나 줄었으면 마지막 줄부터 다시 읽는다(마지막 줄은 묶은 수가 바뀔 수 있다).
    private func reread(_ step: RequestStep, _ api: APIClient, _ path: String) async throws -> RequestWorkResult? {
        guard let rows = work[step.id], rows.next == nil, step.isLive || rows.steps.count != step.count else { return nil }
        let from = max(0, min(rows.steps.count, step.count) - 1)
        do {
            let page: RequestWorkResult = try await api.request("\(path)/\(APIClient.segment(step.id))?from=\(from)")
            return RequestWorkResult(steps: Array(rows.steps.prefix(from)) + page.steps, next: page.next)
        } catch let failure as APIError where failure.code == "request_step_not_found" { return nil }
    }

    private static func message(_ error: Error) -> String {
        if let failure = error as? APIError, !failure.message.isEmpty { return failure.localizedDescription }
        return String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.")
    }
}
