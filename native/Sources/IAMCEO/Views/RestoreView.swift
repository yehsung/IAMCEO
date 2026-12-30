import SwiftUI

// 0.4.0 되돌리기: 팀원 상세 › 변경 › '지난 지시'. 누르기 전에 무엇이 돌아가고 무엇이 남는지 보이고, 한 번 더 묻는다.

/// 팀원 상세의 '지난 지시' 링크.
struct RestoreLink: View {
    @Environment(AppStore.self) private var store
    let memberID: String
    let name: String
    @State private var open = false
    var body: some View {
        Button { open = true } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text("지난 지시").foregroundStyle(CE.ink)
                Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
        }
        .buttonStyle(.plain)
        .accessibilityHint("지난 지시 전으로 파일 되돌리기")
        .sheet(isPresented: $open) { RestoreView(memberID: memberID, name: name, defaults: store.navigationDefaults) }
    }
}

struct RestoreView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let name: String
    @State private var model: RestoreModel
    @State private var confirming = false

    init(memberID: String, name: String, defaults: UserDefaults?) {
        self.name = name
        _model = State(initialValue: RestoreModel(memberID: memberID, defaults: defaults))
    }

    var body: some View {
        CESheet(model.picked == nil ? String(localized: "지난 지시") : String(localized: "이 지시 전으로 되돌리기"), subtitle: name, icon: "clock.arrow.circlepath", width: 560) {
            VStack(alignment: .leading, spacing: 14) {
                if let failure = model.failure { InlineNotice(title: failure) }
                if let picked = model.picked { planBody(picked) } else { list }
            }
        } footer: {
            if model.picked != nil {
                Button("뒤로") { model.back() }.ceSecondaryButton().disabled(model.working)
                Button(model.working ? String(localized: "되돌리는 중…") : String(localized: "되돌리기")) { confirming = true }
                    .ceProminentButton().disabled(!model.canRestore || !store.uiCanWrite)
            } else {
                Button("닫기") { dismiss() }.ceSecondaryButton()
            }
        }
        .interactiveDismissDisabled(model.working)
        .task { await model.load(store.api) }
        .onChange(of: store.writeNamespace) { _, _ in dismiss() }
        .confirmationDialog(String(localized: "파일 \(model.plan?.restore.count ?? 0)개를 되돌릴까요?"), isPresented: $confirming, titleVisibility: .visible) {
            Button("되돌리기", role: .destructive) { Task { await model.restore(store.api) } }
            Button("취소", role: .cancel) {}
        } message: {
            Text("커밋 기록과 .env 같은 파일은 그대로예요. 되돌린 뒤에도 취소할 수 있어요.")
        }
    }

    // MARK: 목록

    @ViewBuilder private var list: some View {
        if let note = model.note { InlineNotice(tone: .success, icon: "checkmark.circle", title: note) }
        if let pending = model.pending {
            InlineNotice(title: pending.label.isEmpty ? String(localized: "되돌린 결과를 확인하지 못했어요") : String(localized: "'\(pending.label)' 전으로 되돌린 결과를 확인하지 못했어요"),
                         detail: String(localized: "결과를 확인해야 다른 지시를 되돌릴 수 있어요."),
                         actionTitle: model.working ? String(localized: "확인 중…") : String(localized: "결과 확인"),
                         action: { Task { await model.confirm(store.api) } }, actionDisabled: model.working || !store.uiCanWrite, wrapsAction: true)
        }
        if let undo = model.undo {
            InlineNotice(tone: .accent, icon: "arrow.uturn.backward", title: undo.label.isEmpty ? String(localized: "파일 \(undo.files)개를 되돌려 두었어요") : String(localized: "'\(undo.label)' 전으로 되돌려 두었어요"),
                         actionTitle: model.working ? String(localized: "취소하는 중…") : String(localized: "되돌리기 취소"),
                         action: { Task { await model.cancelRestore(store.api) } }, actionDisabled: model.working || !store.uiCanWrite, wrapsAction: true)
            if model.canForget { Button("이 알림 지우기") { model.forgetUndo() }.ceSecondaryButton().controlSize(.small).disabled(model.working) }
        }
        if !model.loaded {
            if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
            else { Button("다시 시도") { Task { await model.load(store.api) } }.ceSecondaryButton() }
        } else if model.items.isEmpty {
            EmptyTile(icon: "clock.arrow.circlepath", title: String(localized: "남겨 둔 지시가 없어요"), detail: String(localized: "이제부터 일하기 전 파일을 14일 동안 남겨 둬요."), framed: false)
        }
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(model.items) { item in
                if item.id != model.items.first?.id { RowDivider(inset: 0) }
                CheckpointRow(item: item, locked: model.pending != nil || model.working) { Task { await model.pick(item, service: store.api) } }
            }
        }
        if model.items.contains(where: { $0.why == .together }) { Self.togetherHint(store) }
    }

    /// 폴더를 같이 쓰면 많은 파일이 남는다. 자기 작업 폴더에서 한 일은 나아진다고 알린다.
    @ViewBuilder private static func togetherHint(_ store: AppStore) -> some View {
        if store.serverWorktrees {
            Text("여러 팀장이 한 폴더에서 일하면 누가 바꾼 파일인지 가릴 수 없어요. 자기 작업 폴더에서 일한 팀장의 파일은 더 많이 되돌릴 수 있어요.")
                .font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: 되돌리기 전에

    @ViewBuilder private func planBody(_ item: CheckpointItem) -> some View {
        Text(item.label.isEmpty ? String(localized: "지난 지시") : item.label).font(CEFont.rowTitle).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
        if let plan = model.plan {
            if !plan.busy.isEmpty {
                let names = plan.busy.joined(separator: ", ")
                InlineNotice(title: String(localized: "\(names)\(subjectParticle(names)) 일하는 중이에요"), detail: String(localized: "일이 끝난 뒤 되돌릴 수 있어요."),
                             actionTitle: String(localized: "다시 확인"), action: { Task { await model.loadPlan(store.api) } }, actionDisabled: model.working, wrapsAction: true)
            }
            if plan.restore.isEmpty {
                Text("되돌릴 수 있는 파일이 없어요").font(CEFont.body).foregroundStyle(CE.ink2)
            } else {
                RestoreSection(title: String(localized: "되돌리는 파일 \(plan.restore.count)개"), rows: plan.restore.map { ($0.path, RestoreText.effect($0)) })
            }
            ForEach(Array(RestoreText.groups(plan.keep).enumerated()), id: \.offset) { _, group in
                RestoreSection(title: String(localized: "그대로 두는 파일 \(group.paths.count)개 · \(RestoreText.kept(group.why))"), rows: group.paths.map { ($0, nil) }, folded: true)
            }
            VStack(alignment: .leading, spacing: 6) {
                if plan.merged { Text("이미 기준 브랜치에 들어간 변경이에요. 이 팀장의 파일만 돌아가고, 기준 브랜치는 그대로예요.") }
                else if plan.committed { Text("그 뒤에 커밋한 내용이 있어요. 커밋은 그대로 두고 파일만 돌아가요.") }
                Text("커밋 기록과 .env 같은 파일은 그대로예요. 되돌린 뒤에도 취소할 수 있어요.")
            }
            .font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            if plan.keep.contains(where: { $0.why == .together }) { Self.togetherHint(store) }
        } else if model.failure == nil {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
        } else {
            Button("다시 확인") { Task { await model.loadPlan(store.api) } }.ceSecondaryButton()
        }
    }
}

private struct CheckpointRow: View {
    let item: CheckpointItem
    let locked: Bool
    let onPick: () -> Void
    var body: some View {
        let _ = followRelativeTimes(nil)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.label.isEmpty ? String(localized: "지난 지시") : item.label).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(2)
                Text([relativeTime(item.endedAt), item.canRestore ? String(localized: "파일 \(item.files)개") : RestoreText.blocked(item)].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit().fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Button("되돌리기", action: onPick).accessibilityLabel("이 지시 전으로 되돌리기").ceSecondaryButton().controlSize(.small).fixedSize().disabled(!item.canRestore || locked)
        }
        .padding(.vertical, 8)
    }
}

/// 파일 이름 묶음. 많으면 앞의 100개만 그린다.
private struct RestoreSection: View {
    let title: String
    let rows: [(path: String, detail: String?)]
    var folded = false
    @State private var open = false
    private static let limit = 100

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if folded {
                Button { open.toggle() } label: {
                    HStack(spacing: 6) {
                        Text(title).font(CEFont.section).foregroundStyle(CE.ink2).multilineTextAlignment(.leading)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.ink3).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                    }
                    .frame(minHeight: isMac ? 28 : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityValue(open ? "펼침" : "접힘")
            } else {
                Text(title).font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
            }
            if open || !folded {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(rows.prefix(Self.limit).enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 1) {
                            Text(row.path).font(CEFont.mono).foregroundStyle(CE.ink).lineLimit(2).truncationMode(.middle)
                            if let detail = row.detail { Text(detail).font(CEFont.meta).foregroundStyle(CE.ink2) }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                if rows.count > Self.limit { Text("그 밖에 \(rows.count - Self.limit)개").font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit() }
            }
        }
    }
}
