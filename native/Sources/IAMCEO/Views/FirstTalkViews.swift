import SwiftUI

// 0.4.0 비서가 먼저 말 걸기(G4 5-3): 아잉이 화면 '예약'의 맨 위 카드와, 프로젝트 설정의 같은 두 줄.

/// 아침 브리핑과 제안의 두 줄. `settings` 는 프로젝트 설정 창의 글자 크기를 쓴다.
struct FirstTalkRows: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Binding var flow: ProjectFlow
    var settings = false

    static var title: String { String(localized: "먼저 말 걸기") }
    static func offered(_ features: ServerFeatures) -> Bool { features.briefing || features.suggestions }

    var body: some View {
        let features = store.serverFeatures
        VStack(alignment: .leading, spacing: settings ? 12 : 0) {
            if features.briefing {
                row(String(localized: "아침 브리핑"), String(localized: "알릴 것이 있는 날에만 보내요"), \.briefing, time: flow.briefing)
            }
            if features.briefing, features.suggestions, !settings { RowDivider(inset: 0) }
            if features.suggestions {
                row(String(localized: "먼저 제안하기"), String(localized: "대화 중에 하루 한 번까지만 물어봐요"), \.suggestions, time: false)
            }
        }
    }

    private func row(_ title: String, _ detail: String, _ key: WritableKeyPath<ProjectFlow, Bool>, time: Bool) -> some View {
        // 큰 글자에서는 시각을 글 아래에 둔다.
        let below = typeSize.isAccessibilitySize
        return HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(settings ? SetupFont.value : CEFont.rowTitle).foregroundStyle(CE.ink)
                    Text(detail).font(settings ? SetupFont.hint : CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityHidden(true)
                if time, below { picker }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if time, !below { picker }
            Toggle(title, isOn: Binding(get: { flow[keyPath: key] }, set: { flow[keyPath: key] = $0 }))
                .labelsHidden().settingsSwitch().fixedSize()
                .accessibilityHint(detail)
        }
        .padding(.vertical, settings ? 0 : 8)
        .frame(minHeight: settings ? nil : 52)
    }

    private var picker: some View {
        DatePicker("브리핑 시각", selection: Binding(get: { FirstTalkTime.date(flow.briefingTime) ?? Date(timeIntervalSince1970: 36_000) },
                                               set: { flow.briefingTime = FirstTalkTime.text($0) }), displayedComponents: .hourAndMinute)
            .datePickerStyle(.compact).labelsHidden().fixedSize()
            .environment(\.timeZone, FirstTalkTime.zone)
    }
}

/// 아잉이 화면 '예약'의 카드. 바꾸면 바로 저장하고, 저장하지 못하면 되돌리고 이유를 보인다.
struct FirstTalkCard: View {
    @Environment(AppStore.self) private var store
    let model: FirstTalkModel
    var body: some View {
        let flow = model.current(in: store.selectedProjectID)
        VStack(alignment: .leading, spacing: 8) {
            if flow != nil || model.failure != nil {
                Text(FirstTalkRows.title).font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
            }
            if let flow {
                FirstTalkRows(flow: Binding(get: { model.current(in: store.selectedProjectID) ?? flow }, set: { edited in
                    let api = store.api
                    Task { await model.set(edited, service: api) }
                }))
                .padding(.horizontal, 14)
                .background(CE.palette.leadBubble, in: RoundedRectangle(cornerRadius: CERadius.r(18), style: .continuous))
                .disabled(store.connectionStatus != .connected)
            }
            if let failure = model.failure {
                Text(failure).font(CEFont.note).foregroundStyle(CE.danger).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 화면을 열 때, 다시 연결될 때, 대화로 켜거나 끈 것이 프로젝트에 실려 올 때 읽는다.
struct FirstTalkLoading: ViewModifier {
    @Environment(AppStore.self) private var store
    let model: FirstTalkModel
    func body(content: Content) -> some View {
        content.task(id: key) {
            guard key != nil, let projectID = store.selectedProjectID else { return }
            await model.load(store.api, projectID: projectID)
        }
    }
    private var key: String? {
        guard store.usesFirstTalk, store.connectionStatus == .connected, let projectID = store.selectedProjectID else { return nil }
        let flow = store.stateProject?.flow
        return [store.writeNamespace, projectID, "\(flow?.briefing == true)", flow?.briefingTime ?? "", "\(flow?.suggestions == true)"].joined(separator: "|")
    }
}
