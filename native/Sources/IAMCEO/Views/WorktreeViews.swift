import SwiftUI
import Observation

// 0.3.0 팀장별 작업본의 프로젝트 설정 창 조각(A2·A3). 모델과 글은 Models/WorktreeModels.swift.
// 설정 창(ProjectManageView)이 서버가 capabilities.worktrees 를 알릴 때만 이 조각을 넣는다. 옛 서버면 아무것도 보이지 않는다.

/// A2: '팀장별 작업본' 스위치와 하위 스위치 'PM(총괄)이 알아서 반영'. 비서 모드 줄과 같은 부품(SetupField + settingsSwitch)이다.
/// 저장은 설정 창의 '저장'이 한다(바뀐 것이 있을 때만 PUT). 쓰기 꺼진 서버면 둘 다 회색이다(§12-2).
struct WorktreeModeField: View {
    @Environment(AppStore.self) private var store
    @Binding var choice: WorktreeChoice
    /// 불러온(저장된) 값. 켜 둔 것을 끄려 할 때 안내를 고른다.
    let loaded: WorktreeChoice
    /// Project.worktrees. 켠 적 없는 프로젝트는 nil.
    let info: ProjectWorktrees?
    /// 비서 모드면 총괄을 PM 이라 부른다.
    let pm: Bool
    let writable: Bool
    /// 켤 때 서버가 준 경고(막지 않는다). 저장 뒤 스위치 아래 작은 글로 보인다.
    let warnings: [WorktreeWarning]

    var body: some View {
        SetupField(String(localized: "팀장별 작업본")) {
            VStack(alignment: .leading, spacing: 10) {
                // 비서 모드·개인 도구 스위치와 같은 줄: 이름 쪽을 늘려 스위치를 오른쪽 끝에 맞춘다.
                Toggle(isOn: $choice.enabled) {
                    switchLabel(String(localized: "팀장별 작업본 켜기"), detail: WorktreeText.baseLine(info?.base ?? ""))
                }
                .settingsSwitch()
                .disabled(!writable)
                if choice.enabled {
                    Toggle(isOn: $choice.pmMayMerge) {
                        switchLabel(WorktreeText.mergeTitle(pm: pm),
                                    detail: store.calling(String(localized: "켜면 충돌이 없고 크지 않은 반영은 대표님 말 없이 합니다. push는 하지 않습니다.")))
                    }
                    .settingsSwitch()
                    .disabled(!writable)
                }
                note(store.calling(WorktreeText.explanation(maxActive: info?.maxActive ?? 2)), tone: CE.ink2)
                if !writable {
                    note(WorktreeText.readOnly, tone: CE.attention)
                } else if loaded.enabled && !choice.enabled {
                    note(WorktreeText.turningOff, tone: CE.ink2)
                } else if let info, !info.enabled, !choice.enabled {
                    note(WorktreeText.offWithLeftovers, tone: CE.ink2)
                }
                if !warnings.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(warnings.enumerated()), id: \.offset) { _, warning in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "exclamationmark.circle").font(.ceSystem(size: 10.5, weight: .semibold))
                                    .foregroundStyle(CE.attention).accessibilityHidden(true)
                                Text(warning.text).font(SetupFont.hint).foregroundStyle(CE.ink2)
                                    .lineSpacing(SetupFont.hintLeading)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled)
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func switchLabel(_ title: String, detail: String) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(SetupFont.value).foregroundStyle(CE.ink)
                Text(detail).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }

    private func note(_ text: String, tone: Color) -> some View {
        Text(text).font(SetupFont.hint).foregroundStyle(tone)
            .lineSpacing(SetupFont.hintLeading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A3 작업본 목록의 상태와 동작(읽기·보관하고 치우기). 설정 창이 쥐고, 늘 보이는 스위치 줄의 .task 로 읽게 한다
/// (목록이 비어 아무것도 그리지 않을 때도 다시 읽을 수 있게).
@MainActor @Observable final class WorktreeListModel {
    private(set) var result: WorktreeListResult?
    private(set) var loading = false
    private(set) var loadFailed = false
    /// 치우는 중인 기록 id.
    private(set) var running: String?
    /// 지워질 파일이 있어 한 번 더 묻는 줄과 그 목록.
    var refusal: (item: WorktreeListItem, files: WorktreeArchiveRefusal)?
    var notice: String?
    var failure: String?
    /// 치우기를 서버가 worktree_writes_disabled 로 거절했다(라이브 홈이 아님). 설정 창이 스위치·버튼을 회색으로 둔다.
    private(set) var writesRefused = false

    /// `api` 가 nil 이면(쓰는 중이 아님·연결 없음) 목록을 비운다.
    func load(_ api: APIClient?, projectID: String) async {
        guard let api else { result = nil; loadFailed = false; return }
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let value = try await api.worktreeList(projectID: projectID)
            guard !Task.isCancelled else { return }
            result = value; loadFailed = false
        } catch {
            guard !Task.isCancelled else { return }
            loadFailed = true
        }
    }

    /// 보관하고 치우기. 지워질 파일이 있으면 `refusal` 을 채우고(한 번 더 묻는다) 끝낸다. 그 밖에는 결과를 알리고 목록을 다시 읽는다.
    func archive(_ api: APIClient?, projectID: String, item: WorktreeListItem, confirm: Bool) async {
        guard let api, running == nil else { return }
        running = item.id; failure = nil; notice = nil
        do {
            switch try await api.archiveWorktree(projectID: projectID, worktreeID: item.id, confirm: confirm) {
            case .archived(let done):
                notice = WorktreeText.archived(done)
            case .needsConfirm(let files):
                running = nil
                refusal = (item, files)
                return
            }
        } catch let error as APIError where error.status != 0 {
            // worktree_nested 는 글에 그 사본 목록이 실려 온다(목록만 보이고 다시 묻지 않는다).
            failure = friendlyError(error.message, code: error.code)
            if error.code == "worktree_writes_disabled" { writesRefused = true }
        } catch {
            failure = String(localized: "보관하고 치우지 못했습니다. 연결을 확인한 뒤 다시 눌러 주세요.")
        }
        running = nil
        // 치웠거나 거절됐어도 서버 상태가 바뀌었을 수 있어 다시 읽는다.
        await load(api, projectID: projectID)
    }
}

/// A3: 작업본 목록(같은 설정 창). 기록이나 IAMCEO 가 만들지 않은 작업본(others)이 있을 때만 보인다.
/// 줄마다 '이름 · 상태'와 '브랜치 · 앞섬 · 미커밋 · 빌드 · 남은 산출물'. 남음(kept) 줄에만 '보관하고 치우기'가 있다.
struct WorktreeListSection: View {
    let model: WorktreeListModel
    let projectID: String
    /// 상태 이름(일하는 중·잠듦…)을 고를 명부.
    let members: [Member]
    /// 설정 창이 저장 중이거나 연결이 없으면 false.
    let canAct: Bool
    let writable: Bool
    @Environment(AppStore.self) private var store
    /// 첫 확인 창을 띄운 줄.
    @State private var target: WorktreeListItem?

    var body: some View {
        content
            .confirmationDialog(String(localized: "남은 작업본을 보관하고 치울까요?"),
                                isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
                                titleVisibility: .visible, presenting: target) { item in
                Button(String(localized: "보관하고 치우기"), role: .destructive) {
                    Task { await model.archive(store.api, projectID: projectID, item: item, confirm: false) }
                }
                Button(String(localized: "취소"), role: .cancel) {}
            } message: { item in
                Text(WorktreeText.archiveMessage(outFiles: item.outFiles))
            }
            .confirmationDialog(String(localized: "보관되지 않고 지워질 파일이 있습니다"),
                                isPresented: Binding(get: { model.refusal != nil }, set: { if !$0 { model.refusal = nil } }),
                                titleVisibility: .visible, presenting: model.refusal) { pending in
                Button(String(localized: "그래도 보관하고 치우기"), role: .destructive) {
                    Task { await model.archive(store.api, projectID: projectID, item: pending.item, confirm: true) }
                }
                Button(String(localized: "취소"), role: .cancel) {}
            } message: { pending in
                Text(WorktreeText.refusalMessage(pending.files))
            }
    }

    @ViewBuilder private var content: some View {
        let result = model.result
        let hasRows = result.map { !$0.isEmpty } ?? false
        if hasRows || model.notice != nil || model.failure != nil {
            SetupField(String(localized: "작업본 목록")) {
                VStack(alignment: .leading, spacing: 8) {
                    if let result, hasRows {
                        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(result.worktrees.enumerated()), id: \.element.id) { index, item in
                                if index > 0 { divider }
                                row(item)
                            }
                            ForEach(Array(result.others.enumerated()), id: \.offset) { index, other in
                                if index > 0 || !result.worktrees.isEmpty { divider }
                                otherRow(other)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(CE.wash.opacity(0.04), in: shape)
                        .overlay { shape.strokeBorder(CE.wash.opacity(0.1)) }
                        Text("남음은 팀장이 닫힌 뒤에도 본판에 들어가지 않은 것이 있어 남긴 작업본입니다. 반영을 맡기거나 보관하고 치웁니다.")
                            .font(SetupFont.hint).foregroundStyle(CE.ink2)
                            .lineSpacing(SetupFont.hintLeading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let notice = model.notice {
                        Text(notice).font(SetupFont.hint).foregroundStyle(CE.success)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let failure = model.failure { InlineNotice(tone: .danger, title: failure) }
                }
            }
        } else if result == nil && model.loading {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("작업본 목록을 확인하는 중입니다").font(SetupFont.hint).foregroundStyle(CE.ink2)
            }
        } else if result == nil && model.loadFailed {
            HStack(spacing: 8) {
                Text("작업본 목록을 확인하지 못했습니다").font(SetupFont.hint).foregroundStyle(CE.ink2)
                Button(String(localized: "다시 확인")) { Task { await model.load(store.api, projectID: projectID) } }
                    .ceGhostButton().controlSize(.small)
                    .disabled(model.loading)
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(CE.wash.opacity(0.08)).frame(height: 1).padding(.leading, 14)
    }

    private func row(_ item: WorktreeListItem) -> some View {
        let member = item.memberId.flatMap { id in members.first { $0.id == id } }
        let name = item.memberName.isEmpty ? item.handle : item.memberName
        let kept = item.state == "kept"
        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(name).font(SetupFont.value).foregroundStyle(CE.ink).lineLimit(1)
                    Text(WorktreeText.stateLabel(item.state, member: member)).font(CEFont.meta)
                        .foregroundStyle(kept ? CE.attention : CE.ink2).lineLimit(1)
                }
                Text(WorktreeText.detail(item)).font(CEFont.meta).foregroundStyle(CE.ink3)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .help(item.path)
            }
            Spacer(minLength: 8)
            if kept {
                Button(model.running == item.id ? String(localized: "치우는 중…") : String(localized: "보관하고 치우기")) { target = item }
                    .ceSecondaryButton().controlSize(.small)
                    .disabled(!canAct || !writable || model.running != nil || store.isDemo)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    /// IAMCEO 가 만들지 않은 작업본: 회색 줄, 버튼 없음(서버는 건드리지 않는다).
    private func otherRow(_ other: WorktreeForeign) -> some View {
        var parts = [String(localized: "IAMCEO가 만들지 않음")]
        if let branch = other.branch, !branch.isEmpty { parts.insert(branch, at: 0) }
        if other.prunable { parts.append(String(localized: "폴더 없음")) }
        return VStack(alignment: .leading, spacing: 3) {
            Text(other.path).font(CEFont.mono).foregroundStyle(CE.ink3)
                .lineLimit(1).truncationMode(.middle).help(other.path)
            Text(parts.joined(separator: " · ")).font(CEFont.meta).foregroundStyle(CE.ink3).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}
