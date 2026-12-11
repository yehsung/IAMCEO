#if os(macOS)
import AppKit
import SwiftUI

/// 0.2.13(run-verify-9): 팀장 상세·설정의 프로젝트 줄에 붙는 '폴더 열기 ▾'. Finder, '열 때 쓸 에디터'(정한 것이 이 Mac 에
/// 있을 때), 이 Mac 에 깔린 터미널 앱으로 그 폴더를 연다. 서버가 이 Mac(localhost)일 때만 보인다(Finder·기본 앱과 같은 조건:
/// FileHostConnection.localURL). 원격 서버의 폴더는 이 Mac 에 없으니 아무것도 그리지 않는다.
struct FolderOpenMenu: View {
    @Environment(AppStore.self) private var store
    let path: String
    /// 읽는 이(VoiceOver)에게 무엇의 폴더인지(팀장·프로젝트 이름).
    var owner: String? = nil
    /// 옆 단추들과 같은 크기(팀장 상세의 사실 줄은 .mini, 설정의 프로젝트 줄은 .small).
    var size: ControlSize = .mini
    @State private var host: FileHostConnection?
    @State private var terminals: [ExternalTerminal] = []
    @State private var failure: String?

    var body: some View {
        // Group 이 아니라 ZStack: 원격 서버라 아무것도 그리지 않을 때도 아래 task 가 돌아야 한다(빈 Group 에는 붙지 않는다).
        ZStack {
            if let folder = host?.localURL(path, current: store.api) {
                Menu { items(folder) } label: { label }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help(String(localized: "이 Mac에서 폴더를 엽니다"))
                    .accessibilityLabel(owner.map { String(localized: "\($0) 폴더 열기") } ?? String(localized: "폴더 열기"))
            }
        }
        .task(id: store.api.map(ObjectIdentifier.init)) {
            host = await FileHostConnection.current(store.api)
            // 깔린 앱은 메뉴를 그릴 때마다 묻지 않고 한 번 읽는다(LaunchServices).
            terminals = ExternalTerminal.installed
        }
        .alert(String(localized: "폴더를 열지 못했습니다"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("닫기", role: .cancel) { failure = nil }
        } message: { Text(failure ?? "") }
    }

    /// 옆의 조용한 단추(ceSecondaryButton)와 같은 모양. 메뉴의 단추 모양은 직접 그리므로, 같은 스타일의 단추를 그림으로만
    /// 쓴다(누름은 메뉴가 받는다).
    private var label: some View {
        Button {} label: {
            HStack(spacing: 5) {
                Text("폴더 열기")
                Image(systemName: "chevron.down").font(.ceSystem(size: 9, weight: .bold))
            }
        }
        .ceSecondaryButton()
        .controlSize(size)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func items(_ folder: URL) -> some View {
        Button("Finder에서 열기") { open(folder) { NSWorkspace.shared.open(folder) } }
        if let editor = EditorPreference.shared.available, let app = editor.appURL {
            Button("\(editor.title)에서 열기") { open(folder) { await OpenInApp.openFolder(folder, with: app) } }
        }
        if !terminals.isEmpty {
            Divider()
            ForEach(terminals) { terminal in
                Button("\(terminal.title)에서 열기") {
                    guard let app = terminal.appURL else { failure = String(localized: "이 Mac에서 \(terminal.title) 앱을 찾지 못했습니다"); return }
                    open(folder) { await OpenInApp.openFolder(folder, with: app) }
                }
            }
        }
    }

    /// 폴더가 이 Mac 에 있을 때만 연다(서버가 아는 폴더를 지웠거나 옮겼을 수 있다).
    private func open(_ folder: URL, _ action: @escaping @MainActor () async -> Bool) {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: folder.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            failure = String(localized: "이 Mac에 그 폴더가 없습니다: \(folder.path)"); return
        }
        Task { if !(await action()) { failure = String(localized: "다시 시도하거나 Finder에서 열어 주세요.") } }
    }
}
#endif
