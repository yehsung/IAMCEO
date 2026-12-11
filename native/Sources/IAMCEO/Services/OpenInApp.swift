#if os(macOS)
import AppKit
import Foundation
import Observation

// 0.2.13: 이 Mac 의 에디터·터미널 앱으로 파일(+줄)과 폴더를 연다(run-verify-9).
// 서버가 이 Mac(localhost)일 때만 쓴다. 부르는 쪽이 FileHostConnection.localURL / validatedURL 로 먼저 거른다.
// 앱은 샌드박스 없이 돈다(Configuration/macOS.entitlements: app-sandbox false). 그래서 URL 스킴, 다른 앱으로 열기, Xcode 의 xed 를 쓸 수 있다.

/// '열 때 쓸 에디터'로 고를 수 있는 앱. 번들 ID 와 URL 스킴은 알려진 값만 쓴다.
/// VS Code·Cursor·Xcode 는 앱 정보(Info.plist)로 확인했다. Windsurf·Zed 는 각 앱이 공개한 값이다.
enum ExternalEditor: String, CaseIterable, Identifiable, Sendable {
    case vscode, cursor, windsurf, zed, xcode
    var id: String { rawValue }
    var title: String {
        switch self {
        case .vscode: "VS Code"
        case .cursor: "Cursor"
        case .windsurf: "Windsurf"
        case .zed: "Zed"
        case .xcode: "Xcode"
        }
    }
    var bundleID: String {
        switch self {
        case .vscode: "com.microsoft.VSCode"
        case .cursor: "com.todesktop.230313mzl4w4u92"
        case .windsurf: "com.exafunction.windsurf"
        case .zed: "dev.zed.Zed"
        case .xcode: "com.apple.dt.Xcode"
        }
    }
    /// 파일을 줄까지 여는 URL. VS Code 계열(VS Code·Cursor·Windsurf)은 `<스킴>://file<절대 경로>:<줄>:<칸>`, Zed 는
    /// `zed://file<절대 경로>:<줄>:<칸>` 을 받는다. Xcode 는 URL 이 없어 xed 를 쓴다(nil).
    func fileURL(path: String, line: Int?) -> URL? {
        let scheme: String
        switch self {
        case .vscode: scheme = "vscode"
        case .cursor: scheme = "cursor"
        case .windsurf: scheme = "windsurf"
        case .zed: scheme = "zed"
        case .xcode: return nil
        }
        guard path.hasPrefix("/") else { return nil }
        var parts = URLComponents()
        parts.scheme = scheme; parts.host = "file"
        parts.path = path + (line.map { ":\($0):1" } ?? "")
        return parts.url
    }
    /// 이 Mac 에 깔린 앱의 위치. 없으면 nil.
    @MainActor var appURL: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) }
    @MainActor static var installed: [ExternalEditor] { allCases.filter { $0.appURL != nil } }
}

/// 폴더를 열 터미널 앱. 셋은 이 Mac 의 앱 정보로 확인했고(폴더를 받는다), Warp 는 공개된 번들 ID 다.
enum ExternalTerminal: String, CaseIterable, Identifiable, Sendable {
    case terminal, iterm, ghostty, warp
    var id: String { rawValue }
    var title: String {
        switch self {
        case .terminal: String(localized: "터미널")
        case .iterm: "iTerm"
        case .ghostty: "Ghostty"
        case .warp: "Warp"
        }
    }
    var bundleID: String {
        switch self {
        case .terminal: "com.apple.Terminal"
        case .iterm: "com.googlecode.iterm2"
        case .ghostty: "com.mitchellh.ghostty"
        case .warp: "dev.warp.Warp-Stable"
        }
    }
    @MainActor var appURL: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) }
    @MainActor static var installed: [ExternalTerminal] { allCases.filter { $0.appURL != nil } }
}

/// 이 기기의 '열 때 쓸 에디터'. 테마처럼 이 기기의 UserDefaults 에만 저장하고 서버로 보내지 않는다.
/// nil 이 기본값으로, 예전과 같이 Finder·기본 앱으로 연다.
@MainActor @Observable
final class EditorPreference {
    static let shared = EditorPreference()
    static let key = "iamceo.openWith.editor"
    private(set) var choice: ExternalEditor?
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        choice = defaults.string(forKey: Self.key).flatMap(ExternalEditor.init(rawValue:))
    }

    func select(_ editor: ExternalEditor?) {
        guard editor != choice else { return }
        choice = editor
        if let editor { defaults.set(editor.rawValue, forKey: Self.key) } else { defaults.removeObject(forKey: Self.key) }
    }

    /// 고른 에디터가 지금 이 Mac 에 있을 때만(지웠으면 nil: 기본 앱으로 연다).
    var available: ExternalEditor? { choice.flatMap { $0.appURL != nil ? $0 : nil } }
}

@MainActor
enum OpenInApp {
    /// 파일을 에디터로 줄까지 연다. 안 되면 기본 앱으로 열고, 그 사실을 알리는 글을 돌려준다(되면 nil).
    static func openFile(_ file: URL, line: Int?, editor: ExternalEditor) async -> String? {
        if let app = editor.appURL {
            if editor == .xcode {
                // Xcode 안의 xed 를 직접 부른다. /usr/bin/xed 는 개발 도구가 없는 Mac 에서 설치 창을 띄울 수 있다.
                let xed = app.appendingPathComponent("Contents/Developer/usr/bin/xed")
                if let line, FileManager.default.isExecutableFile(atPath: xed.path), await run(xed, ["--line", String(line), file.path]) { return nil }
                if await open([file], with: app) { return nil }
            } else if let url = editor.fileURL(path: file.path, line: line), await open(url) {
                return nil
            } else if await open([file], with: app) {
                return nil
            }
        }
        NSWorkspace.shared.open(file)
        return String(localized: "\(editor.title)에서 열지 못해 기본 앱으로 열었습니다")
    }

    /// 폴더를 그 앱으로 연다(에디터는 폴더를 작업 공간으로, 터미널 앱은 그 폴더에서 새 창을 연다).
    static func openFolder(_ folder: URL, with app: URL) async -> Bool { await open([folder], with: app) }

    private static func open(_ url: URL) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            NSWorkspace.shared.open(url, configuration: NSWorkspace.OpenConfiguration()) { _, error in done.resume(returning: error == nil) }
        }
    }

    private static func open(_ urls: [URL], with app: URL) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            NSWorkspace.shared.open(urls, withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in done.resume(returning: error == nil) }
        }
    }

    private static func run(_ executable: URL, _ arguments: [String]) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            let process = Process()
            process.executableURL = executable
            process.arguments = arguments
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            process.terminationHandler = { done.resume(returning: $0.terminationStatus == 0) }
            do { try process.run() } catch { done.resume(returning: false) }
        }
    }
}
#endif
