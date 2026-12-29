#if os(macOS)
import SwiftUI

/// 오른쪽 '팀' 칸: 사무실, 지금 하는 일, 최근 보고. 팀원 상세는 칸 안에서 연다.
struct TeamPanel: View {
    @Environment(Router.self) private var router

    var body: some View {
        SidePanelStack(open: router.memberID) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    StatusHqCard()
                    StatusTeam()
                    HomeView(part: .board)
                }
                .panelEdge().padding(.top, CE.macClean ? 4 : 0).padding(.bottom, 24)
            }
            .modifier(StatusRefresh())
        } detail: { id in
            MemberDetailView(memberID: id) { router.leavePanelDetail() }
        }
    }
}

/// 오른쪽 '상태' 칸. iPhone 의 상태 탭과 같은 차례: AI 사용 한도, 메인 컴퓨터, 서버 한 줄, 미리 보기와 GitHub(있을 때만).
struct StatusPanel: View {
    @State private var host = HostStatusPanel()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                StatusMachine(panel: host)
                StatusServerLine(panel: host).padding(.top, 14).padding(.bottom, 4)
                PreviewCard()
                GitHubCard()
            }
            .panelEdge().padding(.top, CE.macClean ? 4 : 0).padding(.bottom, 24)
        }
        .modifier(StatusRefresh())
        .modifier(HostStatusPolling(panel: host))
        .modifier(ProgramsLoading())
        .modifier(GitHubLoading())
    }
}

private struct StatusRefresh: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View { content.refreshable { await store.refresh() } }
}

/// 시작할 것이 있으면 그 판, 그다음 팀. 상태를 받기 전에는 빈 줄만 둔다.
private struct StatusTeam: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        if let project = store.stateProject {
            let members = store.members
            if !project.runnerEnabled || project.connection.reason == "runner_off" || members.isEmpty {
                TeamStartPanel(project: project, hasMembers: !members.isEmpty).padding(.top, 14)
            }
            if !members.isEmpty {
                OfficeView(project: project, members: members, decisions: store.decisions)
            } else if !project.isHq {
                Button { router.showNewMember = true } label: { Label("팀장 추가", systemImage: "plus") }
                    .ceSecondaryButton().controlSize(.small)
                    .disabled(!teamCanAddMember(store, project))
                    .help(teamAddMemberHelp(store, project))
                    .padding(.top, 12)
            }
        } else {
            if CE.macClean {
                VStack(spacing: 0) { ForEach(0..<4, id: \.self) { _ in NowRowPlaceholder(height: 44) } }.padding(.top, 8).panelCard().padding(.top, PanelCardMetrics.gap)
            } else {
                ForEach(0..<4, id: \.self) { _ in NowRowPlaceholder(height: 44) }.padding(.top, 14)
            }
        }
    }
}

/// 결재함 끝에서 결정 기록(본사는 상시 규칙)으로 가는 줄.
struct DeskRulesRow: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var body: some View {
        if let id = store.selectedProjectID, store.stateProject != nil {
            SidePanelRow(minHeight: 44, plate: true, action: { router.showProjectRules(id: id) }) {
                Text(store.isHqFront ? ProjectRulesText.title : DecisionRecordText.title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
            }
            .padding(.top, CE.macClean ? 6 : 14)
        }
    }
}
#endif
