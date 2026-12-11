import SwiftUI

// 0.2.13: 설정 › AI 모델 › 실행 환경의 점검 줄 아래 단추(DoctorModels.swift 의 DoctorAction). 지금은 '개발 도구' 줄만 보낸다.
// - IAMCEO 가 git 훅을 꺼 둔 프로젝트마다 '되돌리기' → 확인 창 → POST /api/devtools/git-hooks.
// - 터미널 PATH 에만 있는 폴더마다 '서비스 PATH에 더하기' → 확인 창 → POST /api/devtools/service-path. 적용은 다음 서버 재시작부터.
// 옛 서버는 actions 를 보내지 않으므로 이 덩이는 그려지지 않는다. Mac·iPhone 이 같은 뷰를 쓴다(iPhone 은 단추를 글 아래로 내린다).

struct DoctorActionsFooter: View {
    let check: DoctorCheck
    let panel: DoctorPanel
    @Environment(AppStore.self) private var store
    @State private var confirming: DoctorAction?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(check.actions) { action in row(action) }
            ForEach(Array((panel.actionNotes[check.id] ?? []).enumerated()), id: \.offset) { _, note in
                line(note, tone: CE.success)
            }
        }
        .padding(.top, 4)
        .confirmationDialog(confirming.map(DoctorActionText.confirmTitle) ?? "",
                            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { action in
            Button(DoctorActionText.confirmButton(action)) {
                Task {
                    switch action.kind {
                    case .gitHooksRestore: await panel.restoreGitHooks(action, checkID: check.id, api: store.api)
                    case .servicePathAdd: await panel.addServicePath(action, checkID: check.id, api: store.api)
                    }
                }
            }
            Button("취소", role: .cancel) {}
        } message: { action in
            Text(DoctorActionText.confirmMessage(action))
        }
    }

    @ViewBuilder private func row(_ action: DoctorAction) -> some View {
        // Mac 은 설정 줄처럼 글 왼쪽·단추 오른쪽, iPhone 은 폭이 좁아 단추를 글 아래로 내린다.
        let layout = isMac ? AnyLayout(HStackLayout(alignment: .center, spacing: 16)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        VStack(alignment: .leading, spacing: 4) {
            layout {
                VStack(alignment: .leading, spacing: 2) {
                    switch action.kind {
                    case .gitHooksRestore:
                        line(DoctorActionText.hooksTitle(action), tone: CE.ink)
                        if !action.reinstall.isEmpty { line(DoctorActionText.reinstallHint(action.reinstall), tone: CE.ink2) }
                    case .servicePathAdd:
                        line(action.dir ?? "", tone: CE.ink, mono: true)
                        if !action.commands.isEmpty { line(DoctorActionText.commands(action.commands), tone: CE.ink2) }
                    }
                }
                .frame(maxWidth: isMac ? .infinity : nil, alignment: .leading)
                trailing(action)
            }
            if let error = panel.actionErrors[action.id] { line(error, tone: CE.danger) }
        }
    }

    @ViewBuilder private func trailing(_ action: DoctorAction) -> some View {
        if action.kind == .servicePathAdd && action.pending {
            // 이미 서버 설정에 적었다. 이 서버에는 다시 시작해야 들어간다.
            line(String(localized: "더해 둠 · 다음 서버 재시작부터 적용"), tone: CE.ink2)
        } else {
            let busy = panel.acting.contains(action.id)
            Button { confirming = action } label: {
                HStack(spacing: 6) {
                    if busy { ProgressView().controlSize(.small) }
                    Text(DoctorActionText.button(action))
                }
            }
            .ceSecondaryButton().controlSize(.small)
            .disabled(busy || store.connectionStatus != .connected)
            .accessibilityHint(Text(action.kind == .gitHooksRestore ? action.projectName : action.dir ?? ""))
        }
    }

    /// 점검 줄의 작은 글과 같은 글자(SetupFont.hint, 경로는 CLIUpdateLine 의 명령과 같은 CEFont.mono).
    @ViewBuilder private func line(_ text: String, tone: Color, mono: Bool = false) -> some View {
        if mono {
            Text(text).font(CEFont.mono).foregroundStyle(tone)
                .ceLineHeight(12.5, 1.45)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        } else {
            Text(text).font(SetupFont.hint).foregroundStyle(tone)
                .lineSpacing(SetupFont.hintLeading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }
}

/// 단추·확인 창 문구. 확인 창은 무엇이 어디에 바뀌는지(저장소 설정의 두 줄, 서버 설정의 extraPath)와 언제 적용되는지를 적는다.
enum DoctorActionText {
    static func hooksTitle(_ action: DoctorAction) -> String {
        String(localized: "\(action.projectName) — 이 프로젝트는 IAMCEO가 git 훅을 꺼 둔 채입니다")
    }
    static func reinstallHint(_ markers: [String]) -> String {
        String(localized: "되돌린 뒤 훅을 다시 설치해야 할 수 있습니다(\(markers.joined(separator: ", ")))")
    }
    static func commands(_ names: [String]) -> String {
        String(localized: "서버가 찾지 못하는 명령: \(names.joined(separator: ", "))")
    }
    static func button(_ action: DoctorAction) -> String {
        action.kind == .gitHooksRestore ? String(localized: "되돌리기") : String(localized: "서비스 PATH에 더하기")
    }
    static func confirmButton(_ action: DoctorAction) -> String {
        action.kind == .gitHooksRestore ? String(localized: "되돌리기") : String(localized: "더하기")
    }
    static func confirmTitle(_ action: DoctorAction) -> String {
        action.kind == .gitHooksRestore
            ? String(localized: "\(action.projectName)의 git 훅을 다시 켤까요?")
            : String(localized: "서비스 PATH에 이 폴더를 더할까요?")
    }
    static func confirmMessage(_ action: DoctorAction) -> String {
        switch action.kind {
        case .gitHooksRestore:
            let base = String(localized: "GitHub에서 가져올 때 IAMCEO가 이 저장소의 .git/config 에 남긴 core.hooksPath=/dev/null 과 protocol.file.allow=never 두 값만 지웁니다. 그 뒤로는 이 저장소의 git 훅이 팀장 세션과 터미널에서 다시 돕니다.")
            return action.reinstall.isEmpty ? base : base + "\n\n" + reinstallHint(action.reinstall)
        case .servicePathAdd:
            return String(localized: "\(action.dir ?? "")\n\n서버 설정(config.json)의 extraPath 끝에 적습니다. 적용은 다음 서버 재시작부터이고, 그 뒤 새로 여는 세션이 이 폴더의 명령을 찾습니다. 서버가 이미 찾는 명령은 바뀌지 않습니다.")
        }
    }
}
