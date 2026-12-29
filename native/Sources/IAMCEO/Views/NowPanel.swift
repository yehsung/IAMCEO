import SwiftUI

// 오른쪽 첫 칸, 비서. iPhone 에서 머리의 아잉이를 누르면 펼쳐지는 화면(AingStageView)과 같은 것을 같은 차례로 둔다.
// 할 일과 결과 보고 누락은 결재함에, 미리 보기와 GitHub 는 상태에, 자료는 자료 칸에 있다(iPhone 과 같다).

/// 마우스가 목록 위에 있는 동안에는 줄의 차례를 바꾸지 않는다. 누르려던 줄이 바뀌지 않게, 새 줄은 맨 아래에 붙는다.
enum SteadyOrder {
    static func keep<Row: Identifiable>(_ rows: [Row], held: [Row.ID]?) -> [Row] {
        guard let held else { return rows }
        let place = Dictionary(held.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let old = rows.filter { place[$0.id] != nil }.sorted { (place[$0.id] ?? 0) < (place[$1.id] ?? 0) }
        return old + rows.filter { place[$0.id] == nil }
    }
}

struct SteadyRows<Row: Identifiable, Content: View>: View {
    let rows: [Row]
    @ViewBuilder let content: ([Row]) -> Content
    @State private var held: [Row.ID]?
    var body: some View {
        content(SteadyOrder.keep(rows, held: held))
            .onHover { inside in held = inside ? rows.map(\.id) : nil }
    }
}

#if os(macOS)
/// 큰 아잉이와 이름, '지금 일'과 '예약'. 위쪽은 자리가 고정이고 그 아래 목록만 넘긴다.
struct NowPanel: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 낮은 창에서는 큰 아잉이를 줄여 목록의 자리를 남긴다.
    @State private var height: CGFloat = 800

    private var tab: Binding<AingStage.Tab> {
        Binding(get: { if case .schedules = router.nowRoute { .schedules } else { .now } }, set: { router.nowRoute = $0 == .now ? nil : .schedules(focus: nil) })
    }

    var body: some View {
        SidePanelStack(open: Self.stepsRequest(router.nowRoute), ceiling: false) { stage } detail: { RequestStepsLayer(requestID: $0) }
    }

    /// 과정을 연 요청. 다른 요청이면 다른 한 겹이다.
    static func stepsRequest(_ route: NowRoute?) -> String? { if case .steps(let id) = route { id } else { nil } }

    private var stage: some View {
        let layout = AingStageLayout(size: CGSize(width: SidePanel.seat, height: height), top: 6, bottom: 0)
        let shown: AingStage.Tab = store.serverSchedules ? tab.wrappedValue : .now
        // 구분 단추와 목록 사이의 14 는 목록 안에 있다. 위 끝이 스러지는 자리(PanelCeiling)가 첫 카드에 걸리지 않게.
        return VStack(spacing: 0) {
            AingStageHead(tab: tab).padding(.top, layout.under + 8)
            ZStack(alignment: .top) {
                if shown == .schedules { SchedulePanelList().contentMargins(.top, 10, for: .scrollContent).transition(.opacity) } else { now.transition(.opacity) }
            }
            .overlay(alignment: .top) { PanelCeiling() }
            .animation(reduceMotion ? nil : CEMotion.fade, value: shown)
        }
        .overlay(alignment: .top) { AingStageHero(settled: layout).frame(height: layout.under) }
        .background(alignment: .top) {
            SecretaryGlow(character: store.shownCharacter).frame(width: 560, height: 440)
                .position(x: layout.center.x, y: layout.center.y + 14).frame(height: 440)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .modifier(SchedulesLoading())
    }

    private var now: some View {
        ScrollView {
            Group {
                if store.stateProject == nil {
                    VStack(spacing: 0) { ForEach(0..<3, id: \.self) { _ in NowRowPlaceholder() } }.padding(.top, 6).panelCard()
                } else {
                    // Mac 의 스크롤 뷰는 안쪽의 가장 작은 높이로도 배치해 본다. 줄이 눌려 글이 겹치지 않게 제 높이를 지킨다.
                    AingStageNow { AingStageDecisions() }.fixedSize(horizontal: false, vertical: true)
                }
            }
            .panelEdge().padding(.top, 14).padding(.bottom, 24)
        }
        .refreshable {
            await store.refresh()
            if !store.isHqFront { await store.refreshRequestBoard() }
        }
    }
}

/// 예약을 따라 읽는다. 예약이 하나도 없어 묶음이 비어 있는 동안에도 돌게 늘 있는 바깥 화면에 단다.
struct SchedulesLoading: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        content.task(id: "\(store.scheduleReloadKey ?? "-")|\(store.connectionStatus == .connected)") { await store.syncSchedules() }
    }
}

/// 0.5.0: 대화의 진행 카드를 누르면 여는 요청 하나의 과정.
private struct RequestStepsLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let requestID: String
    var body: some View {
        VStack(spacing: 0) {
            SidePanelBar(back: SidePanel.aing.title, title: store.requestBoard.request(requestID)?.summary ?? RequestStepsText.title, onBack: { router.leavePanelDetail() }) { EmptyView() }
            ScrollView {
                if let project = store.selectedProjectID {
                    RequestStepsView(projectID: project, requestID: requestID).panelEdge().padding(.top, 8).padding(.bottom, 24)
                }
            }
        }
    }
}
#endif
