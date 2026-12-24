import SwiftUI

// 0.4.0 아잉이 화면의 안쪽(전환은 AingStageHost): 지금 무엇을 하는지, '지금 일'과 '예약'.
// 큰 아잉이와 뒤로가기 단추는 전환이 직접 그린다. 여기서는 그 아래만 그린다.

enum AingStageText {
    static var now: String { String(localized: "지금 일") }
    static var schedules: String { String(localized: "예약") }
    static func team(_ count: Int) -> String { String(localized: "\(count)명이 일하는 중") }
    static var noSchedules: String { String(localized: "예약한 일이 없어요") }
    /// 예약의 수. 놓친 것이 있으면 함께 말한다. 서버는 멈춘 예약의 수를 싣지 않으므로, 예약을 만든 적이 있으면(`summary` 가 있으면)
    /// 둘 다 0 이어도 '없다'고 하지 않는다.
    static func scheduleTitle(_ summary: ProjectSchedules?) -> String {
        guard let summary else { return noSchedules }
        let parts = [summary.active > 0 ? String(localized: "예약 \(summary.active)건") : nil,
                     summary.missed > 0 ? String(localized: "놓친 예약 \(summary.missed)건") : nil].compactMap { $0 }
        return parts.isEmpty ? String(localized: "켜진 예약이 없어요") : parts.joined(separator: " · ")
    }
    static var scheduleHint: String { String(localized: "언제 무엇을 할지 대화에서 말하면 여기에 모여요") }
    /// 머리의 아잉이를 누르면 무엇이 열리는지(읽어 주기).
    static func hint(schedules: Bool) -> String {
        schedules ? String(localized: "지금 일과 예약을 봅니다") : String(localized: "지금 일을 봅니다")
    }
}

#if os(iOS)
/// `progress` 는 펼친 정도다. 움직이는 동안 매 프레임 바뀌지만 여기서는 투명도에만 쓴다. 안쪽 뷰는 받는 값이 그대로라 다시 셈하지 않는다.
struct AingStageView: View {
    let layout: AingStageLayout
    let progress: CGFloat
    /// 결재 시트가 펼쳐져 나오는 자리를 잇는다.
    let space: Namespace.ID
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // 큰 글자에서는 상태 줄부터 목록까지 함께 넘긴다: 고정된 자리가 화면을 거의 다 차지한다.
        let together = typeSize.isAccessibilitySize
        let head = AingStageMath.ramp(progress, 0.55, 0.9), list = AingStageMath.ramp(progress, 0.7, 1)
        VStack(spacing: 14) {
            if !together { AingStageHead().opacity(head) }
            AingStagePane(bottom: layout.bottom + 16, headed: together, space: space).opacity(together ? head : list)
        }
        .padding(.top, layout.under + 12)
    }
}

/// 상태 줄, 프로젝트 이름, '지금 일'과 '예약'.
private struct AingStageHead: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    private var tab: Binding<AingStage.Tab> {
        Binding(get: { router.aingStage?.tab ?? .now }, set: { router.aingStage?.tab = $0 })
    }

    var body: some View {
        VStack(spacing: 18) {
            SecretaryStatusReader { status in
                VStack(spacing: 3) {
                    HStack(spacing: 7) {
                        StatusDot(tone: status.tone, pulsing: status.kind == .working)
                        Text(status.text).font(.callout.weight(.semibold)).foregroundStyle(status.kind == .idle ? CE.ink2 : CE.ink)
                            .lineLimit(2).multilineTextAlignment(.center)
                    }
                    Text([store.currentProjectName, status.others > 0 ? AingStageText.team(status.others + 1) : nil].compactMap { $0 }.joined(separator: " · "))
                        .font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1)
                }
                .frame(maxWidth: 320)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.updatesFrequently)
            }
            // 수는 적지 않는다: 바뀔 때마다 시스템 단추가 다시 그려져 손잡이가 떨린다.
            if store.serverSchedules {
                CESegmentPill(selection: tab, items: [(AingStage.Tab.now, AingStageText.now), (AingStage.Tab.schedules, AingStageText.schedules)])
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
    }
}

/// 고른 칸의 목록. 처음 여는 동안에는 비워 두었다가 거의 다 펼쳐진 뒤에 만든다: 첫 프레임에 만들면 출발이 늦는다.
private struct AingStagePane: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let bottom: CGFloat
    /// 상태 줄과 구분 단추도 함께 넘긴다(큰 글자).
    let headed: Bool
    let space: Namespace.ID
    @State private var ready = false

    var body: some View {
        let tab: AingStage.Tab = store.serverSchedules ? router.aingStage?.tab ?? .now : .now
        ScrollView {
            VStack(spacing: 14) {
                if headed { AingStageHead() }
                if ready {
                    ZStack(alignment: .top) {
                        switch tab {
                        case .now:
                            VStack(alignment: .leading, spacing: 14) {
                                if !store.openDecisions.isEmpty { AingStageDecisions().modifier(SheetSource(id: AingStageDecisions.source, space: space)) }
                                if store.isHqFront { HqNowList() } else { RequestBoardList() }
                            }
                            .transition(.opacity)
                        case .schedules: AingStageSchedules().transition(.opacity)
                        }
                    }
                    .padding(.horizontal, 16)
                    .transition(.opacity)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, bottom)
        }
        .modifier(SoftScrollEdges())
        .refreshable { await store.refreshRequestBoard() }
        .animation(.easeOut(duration: 0.15), value: tab)
        // 그 전에 닫기 시작하면 만들지 않는다(오므라드는 도중에 처음 만들면 끊긴다). 도로 펼치면 다시 센다.
        .task(id: router.aingStagePhase == .open) {
            guard !ready, router.aingStagePhase == .open else { return }
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            guard router.aingStagePhase == .open else { return }
            withAnimation(.easeOut(duration: 0.14)) { ready = true }
        }
    }
}

/// '지금 일' 맨 위의 기다리는 결재. 누르면 모아서 답하는 시트가 열리고, 닫으면 이 화면으로 돌아온다.
struct AingStageDecisions: View {
    static let source = "aing-stage-decisions"
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Button { router.pendingDecisions = true } label: {
            HStack(spacing: 9) {
                Circle().fill(CE.attention).frame(width: 7, height: 7).accessibilityHidden(true)
                Text(SecretaryHomeText.inboxLine(store.openDecisions.count)).font(CEFont.rowTitle).monospacedDigit().foregroundStyle(CE.ink)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.horizontal, 14).padding(.vertical, 13)
            .frame(minHeight: 52)
            .modifier(ListRowPlate())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("모아서 바로 답합니다")
    }
}

/// 예약의 수. 목록은 예약 화면(ScheduleViews)이 들어올 자리다.
private struct AingStageSchedules: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        EmptyTile(icon: "calendar.badge.clock", title: AingStageText.scheduleTitle(store.projectSchedules), detail: AingStageText.scheduleHint)
    }
}
#endif
