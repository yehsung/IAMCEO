import Foundation

/// 실행 연결이 막힌 까닭과 할 일. 대화 위 한 줄과 옛 홈의 카드가 함께 쓴다.
struct ProjectGate: Equatable {
    enum Action: Equatable { case startLead, openRuntime, manageArchive, none }
    var icon: String
    var tone: Tone
    var text: String
    var action: Action

    init?(_ connection: ProjectConnection) {
        guard !connection.ok else { return nil }
        let look: (icon: String, tone: Tone, action: Action, text: String)
        switch connection.reason {
        case "runner_off": look = ("power", .attention, .startLead, String(localized: "AI가 아직 연결되지 않았습니다"))
        case "backend_down": look = ("bolt.horizontal.circle", .danger, .openRuntime, String(localized: "실행 환경에 연결할 수 없습니다"))
        case "archived": look = ("archivebox", .attention, .manageArchive, String(localized: "보관된 프로젝트입니다"))
        default: look = ("exclamationmark.circle", .attention, .none, String(localized: "연결을 확인해 주세요"))
        }
        icon = look.icon; tone = look.tone; action = look.action
        text = connection.ownerDetail ?? look.text
    }
}

// 세 칸 화면(Mac 비서 틀): 왼쪽 프로젝트, 가운데 아잉이 대화, 오른쪽 칸 하나.
extension AppStore {
    /// 세 칸 화면으로 그릴 프로젝트인가. 뼈대를 가르는 곳은 이 값 하나만 본다.
    var panelDesk: Bool {
        guard allowsPanels, !isArchive else { return false }
        // 켜는 중이라 아직 모르면 마지막 화면대로. 옛 화면이 한 번 비쳤다 바뀌지 않게 한다.
        guard selectedProjectID != nil else { return bootstrap?.projects.isEmpty == true ? false : rememberedPanelDesk }
        return chatFirst
    }
    var projectGate: ProjectGate? { projectConnection.flatMap(ProjectGate.init) }

    // MARK: 칸 기억(프로젝트마다)

    static let panelDeskKey = "iamceo.panelDesk.v1"
    private static let panelPrefix = "panel."
    private static let closedSuffix = ".closed"

    static func panelValue(_ panel: SidePanel, open: Bool) -> String { panel.rawValue + (open ? "" : closedSuffix) }

    /// 그 프로젝트에서 마지막으로 둔 칸. 처음이면 '지금'이 열려 있다.
    func rememberedPanel(for projectID: String) -> (panel: SidePanel, open: Bool) {
        let saved = navigationDefaults?.dictionary(forKey: navigationKey) ?? [:]
        if let value = saved[Self.panelPrefix + projectID] as? String {
            let open = !value.hasSuffix(Self.closedSuffix)
            return (SidePanel(rawValue: open ? value : String(value.dropLast(Self.closedSuffix.count))) ?? .aing, open)
        }
        // 세 칸이 없던 버전에서 올라왔으면 그때 보던 탭에서 한 번 정한다.
        if saved["panelDesk"] == nil, saved["projectID"] as? String == projectID { return (Self.panel(fromTab: saved) ?? .aing, true) }
        return (.aing, true)
    }

    /// 기억한 칸을 그 창에 놓는다. 알림이 이미 칸을 정했으면 두고, 견본은 되살리지 않는다.
    func restorePanel(of router: Router, project: String?) {
        guard !isDemo, !router.isOpeningNotification, let project else { return }
        let last = rememberedPanel(for: project)
        router.restorePanel(last.panel, open: last.open)
    }

    private static func panel(fromTab saved: [String: Any]) -> SidePanel? {
        (saved["destination"] as? String).flatMap(Destination.init(rawValue:)).flatMap { SidePanel($0) }
    }

    /// 저장할 사전에 칸을 적는다(saveNavigation 이 프로젝트를 바꿔 적기 전에 부른다).
    func rememberPanel(in saved: inout [String: Any], panel: SidePanel?, open: Bool?) {
        if saved["panelDesk"] == nil, let old = saved["projectID"] as? String, saved[Self.panelPrefix + old] == nil, let panel = Self.panel(fromTab: saved) {
            saved[Self.panelPrefix + old] = Self.panelValue(panel, open: true)
        }
        if let panel, let selectedProjectID { saved[Self.panelPrefix + selectedProjectID] = Self.panelValue(panel, open: open ?? true) }
        saved["panelDesk"] = panelDesk ? "1" : "0"
        // 목록에서 사라진 프로젝트의 값은 지운다.
        if let known = bootstrap?.projects.map(\.id), !known.isEmpty {
            for key in Array(saved.keys) where key.hasPrefix(Self.panelPrefix) && !known.contains(String(key.dropFirst(Self.panelPrefix.count))) { saved[key] = nil }
        }
        if navigationDefaults?.object(forKey: Self.panelDeskKey) as? Bool != panelDesk { navigationDefaults?.set(panelDesk, forKey: Self.panelDeskKey) }
    }
}
