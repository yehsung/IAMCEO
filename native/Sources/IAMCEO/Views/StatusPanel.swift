#if os(macOS)
import SwiftUI

/// 오른쪽 '현황' 칸. 뼈대 첫 판: 메인 컴퓨터와 있던 팀 화면을 그대로 넣었다(지금과 현황 담당이 채운다). 팀원 상세는 칸 안에서 연다.
struct StatusPanel: View {
    @Environment(Router.self) private var router
    @State private var host = HostStatusPanel()

    var body: some View {
        SidePanelStack(open: router.memberID) {
            VStack(spacing: 0) {
                HostStatusCard(panel: host).padding(.horizontal, 18).padding(.top, 12)
                TeamView()
            }
            .modifier(HostStatusPolling(panel: host))
        } detail: { id in
            MemberDetailView(memberID: id) { router.leavePanelDetail() }
        }
    }
}
#endif
