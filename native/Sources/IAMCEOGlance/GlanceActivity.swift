import Foundation
#if os(iOS)
import ActivityKit
#endif

/// 잠금화면 실시간 표시(Live Activity)의 모양. 타입 이름과 칸 이름은 shared/glance.ts 의 GLANCE_ACTIVITY_TYPE·GlanceActivityState 와
/// 글자까지 같아야 한다(서버가 push 로 열고 고친다). 시각은 모두 유닉스 초(Int): content-state 의 Date 는 시스템이 2001년부터의 초로
/// 풀어 서버의 값과 어긋난다.
struct GlanceActivityAttributes: Codable, Hashable, Sendable {
    let serverId: String
    let host: String
    let startedAt: Int

    struct ContentState: Codable, Hashable, Sendable {
        var observedAt: Int
        var cpuPct: Int?
        var memPct: Int?
        var memPressure: String?
        var diskFreeBytes: Int64?
        var diskTotalBytes: Int64?
        var working: Int
        var waiting: Int
        var blocked: Int
        var resting: Int
        var headline: String?
        /// 많아야 3.
        var items: [Item]
        /// 0.5.1: 앞의 두 줄에 없는 남은 일의 수. 옛 서버의 값에는 이 칸이 없다: 반드시 Optional 이어야 그 값도 풀린다.
        var more: Int? = nil

        struct Item: Codable, Hashable, Sendable {
            var id: String
            var name: String
            var project: String
            var doing: String
            var state: String
            var since: Int?
        }
    }
}
#if os(iOS)
extension GlanceActivityAttributes: ActivityAttributes {}
#endif

extension GlanceActivityAttributes {
    static let itemLimit = 3
    /// 이만큼 새 값이 오지 않으면 흐리게(서버의 stale-date 와 같다).
    static let staleAfter: TimeInterval = 10 * 60
}

extension GlanceActivityAttributes.ContentState {
    /// 앱이 직접 열 때: 서버의 glanceActivityState 와 같은 셈.
    init(_ glance: Glance) {
        func whole(_ percent: Double) -> Int { Int(min(max(percent, 0), 100).rounded()) }
        func seconds(_ iso: String?) -> Int? { iso.flatMap(GlanceDate.parse).map { Int($0.timeIntervalSince1970.rounded(.down)) } }
        let host = glance.host, work = glance.work
        self.init(observedAt: seconds(glance.observedAt) ?? 0, cpuPct: host.cpuPct.map(whole),
                  memPct: host.memTotalBytes > 0 ? host.memUsedBytes.map { whole($0 / host.memTotalBytes * 100) } : nil, memPressure: host.memPressure,
                  diskFreeBytes: host.diskFreeBytes.map { Int64($0) }, diskTotalBytes: host.diskTotalBytes > 0 ? Int64(host.diskTotalBytes) : nil,
                  working: work.working, waiting: work.waiting, blocked: work.blocked, resting: work.resting, headline: work.headline,
                  items: work.items.prefix(GlanceActivityAttributes.itemLimit).map {
                      Item(id: $0.id, name: $0.name, project: $0.project, doing: $0.doing, state: $0.state.rawValue, since: seconds($0.since))
                  }, more: work.more)
    }

    /// 위젯과 같은 그림에 넣을 값.
    func moment(stale: Bool, now: Date = Date()) -> GlanceMoment {
        let host = GlanceHost(cpuPct: cpuPct.map(Double.init), memUsedBytes: memPct.map(Double.init), memTotalBytes: memPct == nil ? 0 : 100, memPressure: memPressure,
                              diskFreeBytes: diskFreeBytes.map(Double.init), diskTotalBytes: diskTotalBytes.map(Double.init) ?? 0)
        let work = GlanceWork(working: working, waiting: waiting, blocked: blocked, resting: resting, headline: headline,
                              items: items.map { GlanceItem(id: $0.id, name: $0.name, project: $0.project, doing: $0.doing, state: GlanceWorkState(rawValue: $0.state) ?? .working) }, more: more.flatMap { $0 > 0 ? $0 : nil })
        return GlanceMoment(glance: Glance(observedAt: "", host: host, work: work), receivedAt: Date(timeIntervalSince1970: TimeInterval(observedAt)),
                            trouble: stale ? .unreachable : nil, now: now)
    }
}

/// 서버 시각(ISO 8601, 소수 초 세 자리).
enum GlanceDate {
    static func parse(_ text: String) -> Date? {
        (try? Date(text, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
    }
}
