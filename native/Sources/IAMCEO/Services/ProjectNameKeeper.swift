import Foundation
import Observation

/// 0.3.4: 연결된 서버의 프로젝트 이름을 알림 확장이 읽을 자리(ProjectNames)에 맞춰 둔다. 목록이나 이름이 바뀔 때만 다시 쓴다.
@MainActor
final class ProjectNameKeeper {
    /// 위젯과 같은 조건: 출시 iPhone 앱의 실제 연결만(샘플·시험·Mac 은 nil).
    static let shared: ProjectNameKeeper? = {
        guard GlanceService.shared != nil, let names = ProjectNames.shared else { return nil }
        return ProjectNameKeeper(names: names)
    }()

    private struct Entry: Equatable { let serverID: String; let labels: [String: ProjectLabel] }
    private let names: ProjectNames
    private weak var store: AppStore?
    /// 마지막으로 적은 것. 앱을 켠 뒤 처음 연결되면 한 번 적는다.
    private var saved: Entry?

    init(names: ProjectNames) { self.names = names }

    /// 이 저장소의 목록을 따라간다. 이미 따라가는 중이면 아무 일도 없다.
    func follow(_ store: AppStore) {
        guard self.store !== store else { return }
        self.store = store
        track(store)
    }
    func forget(serverID: String) {
        names.remove(serverID: serverID)
        if saved?.serverID == serverID { saved = nil }
    }

    private func track(_ store: AppStore) {
        let entry = withObservationTracking { Self.entry(store) } onChange: { [weak self, weak store] in
            Task { @MainActor [weak self, weak store] in
                guard let self, let store, self.store === store else { return }
                self.track(store)
            }
        }
        guard let entry else { return }
        guard saved != entry else { return }
        names.write(entry.labels, serverID: entry.serverID)
        saved = entry
    }
    /// 연결된 동안의 목록만. 연결 전에 보이는 마지막 상태는 남기지 않는다.
    private static func entry(_ store: AppStore) -> Entry? {
        guard let serverID = store.serverID, store.connectionStatus == .connected, store.api != nil else { return nil }
        let labels = store.projects.map { ($0.id, ProjectLabel(name: $0.name, secretary: $0.secretaryMode == true)) }
        return Entry(serverID: serverID, labels: Dictionary(labels) { $1 })
    }
}
