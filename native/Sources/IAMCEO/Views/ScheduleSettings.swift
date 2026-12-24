import SwiftUI

/// Mac 설정의 '예약'(G2 6절)이 쓰는 묶기. 본사까지 모든 프로젝트의 예약을 프로젝트마다 모은다. 화면 없이 시험한다.
enum ScheduleGroups {
    struct Group: Identifiable, Equatable { let id: String; let name: String; let rows: [Schedule] }
    /// 프로젝트는 옆 목록의 차례, 줄은 서버의 차례다. 목록에 없는 프로젝트의 것은 끝에 모은다.
    static func make(_ rows: [Schedule], projects: [ProjectSummary]) -> [Group] {
        var groups = projects.map { project in Group(id: project.id, name: project.name, rows: rows.filter { $0.projectId == project.id }) }
        let known = Set(projects.map(\.id))
        groups.append(Group(id: "", name: String(localized: "다른 프로젝트"), rows: rows.filter { !known.contains($0.projectId) }))
        return groups.filter { !$0.rows.isEmpty }
    }
}

#if os(macOS)
/// 켜고 끄고, 시각을 고치고, 지운다. 새 예약은 대화에서만 생긴다. 서버가 예약을 모르면 절이 없다.
struct ScheduleSettingsGroup: View {
    @Environment(AppStore.self) private var store
    @State private var panel = SchedulePanel()
    @State private var editing: ScheduleEditing?
    @State private var removing: Schedule?
    @State private var reading = false

    var body: some View {
        if store.serverSchedules {
            SettingsGroup(AingStageText.schedules, accessory: {
                SettingsRefreshButton(label: String(localized: "예약 다시 읽기"), busy: reading) { Task { await read(fresh: true) } }
                    .disabled(store.connectionStatus != .connected)
            }) { content }
            .modifier(ScheduleRemoval(target: $removing) { panel.remove($0.id, api: store.api) })
            .task { await read(fresh: true) }
            // 지금 연 프로젝트의 예약이 바뀌면 따라 읽는다. 다른 프로젝트의 것은 열 때와 다시 읽기 단추로 맞춘다.
            .task(id: "\(store.projectSchedules?.revision ?? 0)|\(store.projectRunnerEnabled == true)|\(store.connectionStatus == .connected)") { await read(fresh: false) }
        }
    }

    private func read(fresh: Bool) async {
        guard store.connectionStatus == .connected else { return }
        reading = true
        defer { reading = false }
        await panel.sync(store.api, projectID: nil, key: "\(store.selectedProjectID ?? "")|\(store.projectSchedules?.revision ?? 0)|\(store.projectRunnerEnabled == true)", fresh: fresh)
    }

    @ViewBuilder private var content: some View {
        if panel.showsList(for: store.api, projectID: nil) {
            if let note = panel.note { line(note, tone: CE.attention) }
            let groups = ScheduleGroups.make(panel.live + panel.paused, projects: store.projects)
            if groups.isEmpty {
                line(String(localized: "예약한 일이 없어요. 비서에게 말하면 여기에 모여요"))
            } else {
                if let error = panel.error { line(error, tone: CE.attention) }
                ForEach(groups) { group in
                    Text(group.name).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
                        .padding(.top, 10).padding(.bottom, 2).accessibilityAddTraits(.isHeader)
                    ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, schedule in
                        if index > 0 { RowDivider(inset: 0) }
                        row(schedule)
                    }
                }
            }
        } else if let error = panel.error {
            line(error, tone: CE.attention)
        } else {
            line(ScheduleText.loading)
        }
    }

    private func line(_ text: String, tone: Color = CE.ink2) -> some View {
        Text(text).font(SetupFont.hint).foregroundStyle(tone).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }

    private func row(_ schedule: Schedule) -> some View {
        HStack(spacing: 8) {
            ScheduleRow(schedule: schedule, isOn: panel.isOn(schedule), issue: panel.issues[schedule.id], enabled: store.connectionStatus == .connected,
                        padding: EdgeInsets(top: 10, leading: 0, bottom: 10, trailing: 0),
                        open: { editing = ScheduleEditing(schedule: schedule) },
                        setOn: { on in
                            Task { if await panel.setOn(on, id: schedule.id, api: store.api) == .past { editing = ScheduleEditing(schedule: panel.row(schedule.id) ?? schedule, resumes: true) } }
                        })
            Menu {
                Button("고치기") { editing = ScheduleEditing(schedule: schedule) }
                Button("지우기", role: .destructive) { removing = schedule }
            } label: {
                Image(systemName: "ellipsis").font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(CE.ink2)
                    .frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .disabled(store.connectionStatus != .connected)
            .help("관리")
            .accessibilityLabel("예약 관리")
        }
        .popover(isPresented: Binding(get: { editing?.id == schedule.id }, set: { if !$0 { editing = nil } }), arrowEdge: .trailing) {
            if let editing {
                ScheduleEditor(editing, panel: panel, close: { self.editing = nil })
                    .padding(16).frame(width: 320)
                    .foregroundStyle(CE.ink).background { CESheetBackground() }
            }
        }
    }
}
#endif
