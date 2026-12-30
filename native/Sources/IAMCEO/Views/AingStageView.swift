import SwiftUI

// 0.4.0 아잉이 화면의 안쪽(전환은 AingStageHost): 이름, '지금 일'과 '예약'. Mac 의 비서 칸(NowPanel)도 같은 부품을 쓴다.
// 큰 아잉이와 뒤로가기 단추는 전환이 직접 그린다. 여기서는 그 아래만 그린다.

enum AingStageText {
    static var now: String { String(localized: "지금 일") }
    static var schedules: String { String(localized: "예약") }
    static var edit: String { String(localized: "아잉이 수정") }
    static var noSchedules: String { String(localized: "예약한 일이 없어요") }
    static var scheduleHint: String { String(localized: "언제 무엇을 할지 대화에서 말하면 여기에 모여요") }
    /// 머리의 아잉이를 누르면 무엇이 열리는지(읽어 주기).
    static func hint(schedules: Bool) -> String {
        schedules ? String(localized: "지금 일과 예약을 봅니다") : String(localized: "지금 일을 봅니다")
    }
}

/// 이름과 '지금 일'·'예약'. 무엇을 하는 중인지는 머리와 목록이 말하므로 여기서 되풀이하지 않는다.
struct AingStageHead: View {
    @Environment(AppStore.self) private var store
    @Binding var tab: AingStage.Tab

    var body: some View {
        VStack(spacing: 16) {
            VStack(spacing: 2) {
                Text(SecretaryCharacter.name).font(isMac ? .ceSystem(size: 22, weight: .bold) : .title2.weight(.bold)).foregroundStyle(CE.ink)
                    .lineLimit(1).accessibilityAddTraits(.isHeader)
                #if os(iOS)
                // iPhone 에는 왼쪽 목록이 없어 어느 프로젝트의 일인지 여기 적는다.
                ProjectNameLine(font: .footnote)
                #endif
            }
            // 수는 적지 않는다: 바뀔 때마다 시스템 단추가 다시 그려져 손잡이가 떨린다.
            if store.serverSchedules {
                CESegmentPill(selection: $tab, items: [(AingStage.Tab.now, AingStageText.now), (AingStage.Tab.schedules, AingStageText.schedules)])
            }
        }
        .padding(.horizontal, isMac ? 12 : 16)
        .frame(maxWidth: .infinity)
    }
}

/// '지금 일': 기다리는 결재 한 줄, 팀이 정리한 지금 상황(그 아래 접힌 진척 한 줄), 요청들.
struct AingStageNow<Decisions: View>: View {
    @Environment(AppStore.self) private var store
    @ViewBuilder let decisions: Decisions

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !store.openDecisions.isEmpty { decisions }
            HomeView(part: .situation)
            if store.isHqFront { HqNowList() } else { RequestBoardList() }
        }
    }
}

#if os(iOS)
/// 투명도와 따라오는 만큼만 바뀐다. 안쪽 뷰는 받는 값이 그대로라 다시 셈하지 않는다.
struct AingStageView: View {
    let layout: AingStageLayout
    let name: CGFloat, list: CGFloat
    let nameLag: CGFloat, listLag: CGFloat
    /// 결재 시트가 펼쳐져 나오는 자리를 잇는다.
    let space: Namespace.ID
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // 큰 글자에서는 이름부터 목록까지 함께 넘긴다: 고정된 자리가 화면을 거의 다 차지한다.
        let together = typeSize.isAccessibilitySize
        VStack(spacing: 14) {
            if !together { AingStageHead(tab: router.stageTab).opacity(name).offset(y: nameLag) }
            AingStagePane(bottom: layout.bottom + 16, headed: together, space: space).opacity(together ? name : list).offset(y: listLag)
        }
        .padding(.top, layout.under + 10)
    }
}

/// 고른 칸의 목록.
private struct AingStagePane: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let bottom: CGFloat
    /// 이름과 구분 단추도 함께 넘긴다(큰 글자).
    let headed: Bool
    let space: Namespace.ID

    var body: some View {
        let tab: AingStage.Tab = store.serverSchedules ? router.aingStage?.tab ?? .now : .now
        ZStack(alignment: .top) {
            if tab == .schedules {
                ScheduleListView(bottom: bottom) { if headed { AingStageHead(tab: router.stageTab) } }.transition(.opacity)
            } else {
                now.transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.15), value: tab)
        // 목록은 퍼지기 전에 다 만든다. 도중에 처음 만들면 그 프레임에서 꼭 한 번 멈칫한다(출발이 조금 늦는 편이 낫다).
    }

    private var now: some View {
        ScrollView {
            VStack(spacing: 14) {
                if headed { AingStageHead(tab: router.stageTab) }
                AingStageNow { AingStageDecisions().modifier(SheetSource(id: AingStageDecisions.source, space: space)) }
                    .padding(.horizontal, 16)
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, bottom)
        }
        .modifier(SoftScrollEdges())
        // 지금 상황과 진척은 프로젝트 상태에, 요청은 요청 기록에 있다. 본사에는 요청 기록이 없다.
        .refreshable {
            await store.refresh()
            if !store.isHqFront { await store.refreshRequestBoard() }
        }
    }
}

private extension Router {
    var stageTab: Binding<AingStage.Tab> { Binding(get: { self.aingStage?.tab ?? .now }, set: { self.aingStage?.tab = $0 }) }
}
#endif

/// '지금 일' 맨 위의 기다리는 결재. iPhone 은 누르면 모아서 답하는 시트가 열리고, 닫으면 이 화면으로 돌아온다. Mac 은 결재함 칸으로 간다.
struct AingStageDecisions: View {
    static let source = "aing-stage-decisions"
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Button { if isMac { router.inboxReview.segment = .open; router.go(.inbox) } else { router.pendingDecisions = true } } label: {
            HStack(spacing: 12) {
                // 글이 아래 줄들과 같은 자리에서 시작한다.
                Circle().fill(CE.attention).frame(width: 7, height: 7).frame(width: 19).accessibilityHidden(true)
                Text(SecretaryHomeText.inboxLine(store.openDecisions.count)).font(CEFont.rowTitle).monospacedDigit().foregroundStyle(CE.ink)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(isMac ? .ceSystem(size: 11, weight: .semibold) : .caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.horizontal, 14).padding(.vertical, 13)
            .frame(minHeight: isMac ? 46 : 52)
            .modifier(ListRowPlate())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(PanelPlateHover())
        .accessibilityHint(isMac ? Text("결재할 항목 보기") : Text("모아서 바로 답합니다"))
    }
}
