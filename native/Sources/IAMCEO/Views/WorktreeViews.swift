import SwiftUI
import Observation

// 프로젝트 설정 창의 팀장별 작업 폴더 조각(상태와 목록). 모델과 글은 Models/WorktreeModels.swift.
// 0.4.0 부터 서버가 저절로 나누므로 켜고 끄는 스위치는 없다. 옛 서버면 상태 줄은 없고, 이미 쓰는 프로젝트의 목록만 보인다.

/// '팀장별 작업 폴더': 따로 쓰는지 함께 쓰는지, 끝난 일이 어디에 합쳐지는지, 나누지 못한 까닭.
/// '묻지 않고 합치기'는 예전에 켜 둔 프로젝트에만 보인다. 끄고 저장하면 사라진다. 이 줄이 없으면 켜 둔 사람이 되돌릴 길이 없다.
struct WorktreeStatusField: View {
    /// Project.worktrees. 나누지 않고 남은 작업본도 없는 프로젝트는 nil.
    let info: ProjectWorktrees?
    let off: WorktreesOff?
    /// 서버가 저절로 나누는가(capabilities.worktreesAlways). 아니면 상태 줄이 없다.
    let always: Bool
    /// 켜져 있던 '묻지 않고 합치기'의 고친 값. 켠 적 없으면 nil 이라 줄이 없다.
    let mergesFreely: Binding<Bool>?
    /// 고친 '묻지 않고 커밋하기'가 꺼져 있는가. 끄면 합칠 때도 늘 묻는다.
    var asksToCommit = false

    var body: some View {
        if always || mergesFreely != nil {
            SetupField(String(localized: "팀장별 작업 폴더")) {
                VStack(alignment: .leading, spacing: 10) {
                    if always {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(WorktreeText.status(split: info?.enabled == true)).font(SetupFont.value).foregroundStyle(CE.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            if let note = WorktreeText.explanation(info, off: off, mergesFreely: mergesFreely?.wrappedValue ?? false,
                                                                    mergesSmall: mergesFreely == nil && !asksToCommit && info?.mergesWithoutAsking == true) {
                                Text(note).font(SetupFont.hint).foregroundStyle(CE.ink2)
                                    .lineSpacing(SetupFont.hintLeading)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    if let mergesFreely {
                        // 비서 모드·개인 도구 스위치와 같은 줄: 이름 쪽을 늘려 스위치를 오른쪽 끝에 맞춘다.
                        Toggle(isOn: mergesFreely) {
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("묻지 않고 합치기").font(SetupFont.value).foregroundStyle(CE.ink)
                                    Text("끄면 끝난 일을 합치기 전에 먼저 여쭤봐요. 켜 두어도 합치면서 인터넷에 올리지는 않아요.").font(SetupFont.hint).foregroundStyle(CE.ink2)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                Spacer(minLength: 0)
                            }
                        }
                        .settingsSwitch()
                        .disabled(info?.writable != true)
                    }
                }
            }
        }
    }
}

/// A3 작업 폴더 목록의 상태와 동작(읽기·보관하고 치우기). 설정 창이 쥐고 읽게 한다.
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
        } catch {
            failure = String(localized: "보관하고 치우지 못했습니다. 연결을 확인한 뒤 다시 눌러 주세요.")
        }
        running = nil
        // 치웠거나 거절됐어도 서버 상태가 바뀌었을 수 있어 다시 읽는다.
        await load(api, projectID: projectID)
    }

    /// 닫은 팀장들의 산출물 지우기.
    func clearOutputs(_ api: APIClient?, projectID: String) async {
        guard let api, running == nil else { return }
        running = Self.outputsID; failure = nil; notice = nil
        do {
            _ = try await api.clearWorktreeOutputs(projectID: projectID)
            notice = String(localized: "산출물을 지웠습니다.")
        } catch let error as APIError where error.status != 0 {
            failure = friendlyError(error.message, code: error.code)
        } catch {
            failure = String(localized: "산출물을 지우지 못했습니다. 연결을 확인한 뒤 다시 눌러 주세요.")
        }
        running = nil
        await load(api, projectID: projectID)
    }
    static let outputsID = "outputs"
}

/// A3: 작업 폴더 목록(같은 설정 창). 기록이나 IAMCEO 가 만들지 않은 작업본(others)이 있을 때만 보인다.
/// 줄마다 '이름 · 상태', 합치지 않은 일이 있는지, 작은 글로 브랜치와 수. 남겨 둠(kept) 줄에만 '보관하고 치우기'가 있다.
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
    /// 산출물을 지울지 묻는 중.
    @State private var askOutputs = false

    var body: some View {
        content
            .confirmationDialog(String(localized: "남은 작업 폴더를 보관하고 치울까요?"),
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
            .confirmationDialog(String(localized: "닫은 팀장의 산출물을 지울까요?"), isPresented: $askOutputs, titleVisibility: .visible, presenting: model.result?.outputs) { _ in
                Button(String(localized: "산출물 삭제"), role: .destructive) { Task { await model.clearOutputs(store.api, projectID: projectID) } }
                Button(String(localized: "취소"), role: .cancel) {}
            } message: { outputs in
                Text(WorktreeText.outputsMessage(outputs))
            }
    }

    @ViewBuilder private var content: some View {
        let result = model.result
        let hasRows = result.map { !$0.isEmpty } ?? false
        if hasRows || model.notice != nil || model.failure != nil {
            SetupField(String(localized: "작업 폴더 목록")) {
                VStack(alignment: .leading, spacing: 8) {
                    if let result, !result.rows.isEmpty || result.outputs != nil {
                        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(result.rows.enumerated()), id: \.element.id) { index, item in
                                if index > 0 { divider }
                                row(item)
                            }
                            if let outputs = result.outputs {
                                if !result.rows.isEmpty { divider }
                                outputsRow(outputs)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(CE.wash.opacity(0.04), in: shape)
                        .overlay { shape.strokeBorder(CE.wash.opacity(0.1)) }
                        if result.worktrees.contains(where: { $0.state == "kept" }) {
                            hint(String(localized: "‘남겨 둠’은 팀장은 닫았지만 아직 합치지 않은 것이 있어 남긴 폴더예요. 합쳐 달라고 말하거나 보관 후 삭제할 수 있어요."))
                        }
                    }
                    // 팀장이 스스로 만든 폴더는 수십 개일 수 있어 수만 적는다. 서버는 건드리지 않는다.
                    if let others = result?.others, !others.isEmpty {
                        hint(String(localized: "IAMCEO가 만들지 않은 작업 폴더 \(others.count)개는 건드리지 않아요."))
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
                Text("작업 폴더 목록을 확인하는 중입니다").font(SetupFont.hint).foregroundStyle(CE.ink2)
            }
        } else if result == nil && model.loadFailed {
            HStack(spacing: 8) {
                Text("작업 폴더 목록을 확인하지 못했습니다").font(SetupFont.hint).foregroundStyle(CE.ink2)
                Button(String(localized: "다시 확인")) { Task { await model.load(store.api, projectID: projectID) } }
                    .ceGhostButton().controlSize(.small)
                    .disabled(model.loading)
            }
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(SetupFont.hint).foregroundStyle(CE.ink2)
            .lineSpacing(SetupFont.hintLeading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var divider: some View {
        Rectangle().fill(CE.wash.opacity(0.08)).frame(height: 1).padding(.leading, 14)
    }

    /// 닫은 팀장들의 산출물: 끝난 기록을 줄마다 보이지 않고 한 줄로 접는다.
    private func outputsRow(_ outputs: WorktreeOutputs) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text("닫은 팀장의 산출물").font(SetupFont.value).foregroundStyle(CE.ink).lineLimit(1)
                Text(WorktreeText.outputsLine(outputs)).font(CEFont.meta).foregroundStyle(CE.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Button(model.running == WorktreeListModel.outputsID ? String(localized: "지우는 중…") : String(localized: "산출물 삭제")) { askOutputs = true }
                .ceSecondaryButton().controlSize(.small)
                .disabled(!canAct || !writable || model.running != nil || store.isDemo)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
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
                if let leftover = WorktreeText.leftover(ahead: item.ahead, dirty: item.dirty) {
                    Text(leftover).font(SetupFont.hint).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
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
}
