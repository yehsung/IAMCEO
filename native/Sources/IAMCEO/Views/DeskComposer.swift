#if os(macOS)
import SwiftUI

/// 세 칸 화면의 입력칸 자리. 어느 칸이나 상세를 열어도 쓸 수 있다.
struct DeskComposer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.chatRoomy) private var roomy

    var body: some View {
        @Bindable var router = router
        let hidden = store.roomsHidden
        let team = store.isTeamTarget(router.chatTarget)
        let gutter: CGFloat = roomy ? 40 : 20
        Group {
            if team && !router.teamComposerOpen {
                ChatTeamComposerFold()
            } else {
                // 팀 칸을 없앤 화면: 받는 이는 보는 칸과 따로다(router.directTarget). 직접 보낸 뒤에는 비서로 돌아온다.
                VStack(spacing: 10) {
                    SecretarySetupCard()
                    ComposerBar(target: hidden ? $router.directTarget : $router.chatTarget, autoFocus: team, onSent: hidden ? { router.directTarget = nil } : nil)
                }
            }
        }
        .onChange(of: router.focusComposer) { _, _ in
            // '답하기'·'지시'가 PM 을 고르면 접힌 입력칸을 편다.
            if store.isTeamTarget(router.chatTarget) { router.teamComposerOpen = true }
        }
        .frame(maxWidth: 880 - gutter * 2)
        .padding(.horizontal, gutter).padding(.top, 6).padding(.bottom, 16)
        .frame(maxWidth: .infinity)
        .background { DeskFloor() }
    }

    /// 켤 때 커서를 두어도 되는가: 다른 것을 열러 왔거나, 덮는 칸이나 시트가 있으면 두지 않는다.
    static func startsWriting(store: AppStore, router: Router, covered: Bool) -> Bool {
        guard store.panelDesk, !covered, !router.isOpeningNotification, store.pendingGlance == nil, router.navigationNotice == nil else { return false }
        if store.isDemo, LaunchOptions.value(after: "--open") != nil { return false }
        return !(router.showNewProject || router.showArchive || router.showPermissionChoice || router.showPairing || router.showNewMember
            || router.terminalMemberID != nil || router.decisionSheet != nil || router.recordSource != nil || router.projectManagement != nil)
    }
}

/// 입력칸 바닥: 창 배경의 같은 자리를 깔고 위 28 만 스러진다. 글이 입력칸 밑으로 비치지 않는다.
private struct DeskFloor: View {
    @Environment(DeskSidebarKeeper.self) private var keeper
    var body: some View {
        BackdropSlice(trailing: keeper.seat)
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 28)
                    Color.black
                }
            }
            .padding(.top, -28)
    }
}
#endif
