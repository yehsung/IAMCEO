#if os(macOS)
import SwiftUI

/// 오른쪽 '지금' 칸. 뼈대 첫 판: 있던 요청 목록과 홈을 그대로 넣었다(지금과 현황 담당이 채운다).
struct NowPanel: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        SidePanelStack(open: Self.key(router.nowRoute)) {
            VStack(spacing: 0) {
                if (store.requestSummary?.open ?? 0) > 0 {
                    ScrollView { RequestBoardList().padding(.horizontal, 16).padding(.vertical, 12) }
                        .scrollBounceBehavior(.basedOnSize)
                        .frame(maxHeight: 280)
                    RowDivider(inset: 0)
                }
                HomeView()
            }
        } detail: { route in
            VStack(spacing: 0) {
                SidePanelBar(back: SidePanel.now.title, title: route == "schedules" ? AingStageText.schedules : RequestBoardText.sectionClosed,
                             onBack: { router.leavePanelDetail() })
                ScrollView {
                    Group { if route == "schedules" { ScheduleSettingsGroup() } else { RequestBoardList() } }
                        .padding(.horizontal, 16).padding(.vertical, 12)
                }
            }
        }
    }

    static func key(_ route: NowRoute?) -> String? {
        switch route {
        case .schedules: "schedules"
        case .finished: "finished"
        case nil: nil
        }
    }
}
#endif
