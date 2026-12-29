import SwiftUI
import PDFKit
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

private struct LocalFileSelection: Identifiable {
    let path: String
    let projectID: String
    var line: Int? = nil
    var member: String? = nil
    /// 0.4.0: 파일이 아니라 켜 둔 화면의 주소(localhost)일 때.
    var preview: PreviewLink? = nil
    var id: String { [projectID, path, line.map(String.init) ?? "", member ?? "", preview.map { "\($0.port)" } ?? ""].joined(separator: "\u{1}") }
}

extension EnvironmentValues {
    /// 0.2.13(isolation-git-2 e): 이 마크다운을 쓴 팀장 id. 그 글의 상대 경로 링크는 서버가 이 팀장의 폴더에서 먼저 찾는다.
    @Entry var localFileAuthor: String? = nil
    /// 0.5.0: 이 글이 한 장(시트) 안에 있을 때 자료 링크를 여는 길. 자료는 뒤 화면에서 열리므로 그 장을 먼저 닫아야 보인다.
    @Entry var opensFileBehindSheet: ((String) -> Void)? = nil
}

/// Each markdown surface owns its presentation, including markdown already inside another sheet.
struct LocalFilePresentation: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(RecordTrail.self) private var trail: RecordTrail?
    @Environment(\.sidePanel) private var panel
    @Environment(\.localFileAuthor) private var author
    @Environment(\.opensFileBehindSheet) private var behindSheet
    @State private var selection: LocalFileSelection?
    func body(content: Content) -> some View {
        content.environment(\.openURL, OpenURLAction { url in
            // 0.2.10 창 묶음: 목록에 없는 옛 판도 받아 둔 판(versionFiles)에서 찾고, 그래도 없으면 같은 프로젝트의 링크일 때
            // 자료 화면으로 연다(화면이 판 묶음을 받아 이 프로젝트의 판인지 본다). 예전 묶음은 모든 판이 목록에 있어 예전과 같다.
            if let id = FileLinks.fileID(url, projectID: store.selectedProjectID, files: store.versionFiles)
                ?? (store.stateWindow != nil ? FileLinks.hashLinkFileID(url, projectID: store.selectedProjectID) : nil) {
                if let behindSheet { behindSheet(id) } else { router.openFile(id, in: trail, panel: panel) }
                return .handled
            }
            guard let path = LocalFileLinks.path(url) else {
                // 0.4.0: 팀이 켜 둔 화면의 localhost 주소는 미리 보기로. 휴대폰의 브라우저로는 열리지 않는 주소다.
                guard let link = store.previewLink(url), let projectID = store.selectedProjectID else { return .systemAction }
                selection = LocalFileSelection(path: link.path, projectID: projectID, preview: link)
                return .handled
            }
            guard let projectID = store.selectedProjectID else { return .handled }
            selection = LocalFileSelection(path: path, projectID: projectID, line: LocalFileLinks.line(url), member: author)
            return .handled
        })
        .sheet(item: $selection) { item in
            if let link = item.preview { PreviewLinkView(link: link) } else {
                LocalFileView(path: item.path, projectID: item.projectID, line: item.line, memberID: item.member)
            }
        }
        .onChange(of: store.selectedProjectID) { _, _ in selection = nil }
    }
}

/// 로컬 파일 미리보기의 표시 한도. 서버는 텍스트를 2MB까지 주는데, 그것을 Text 하나나 통째 마크다운으로 그리면
/// 시트가 몇 초 멈추고 수십만 pt 높이의 뷰가 제대로 그려지지 않는다. 자료의 코드 뷰어와 같은 한도를 쓴다.
struct LocalTextPreview: Equatable, Sendable {
    static let lineLimit = 5000
    static let chunkLines = 200
    static let markdownBytes = 200_000
    /// 그릴 조각(조각마다 Text 하나).
    let chunks: [String]
    let totalLines: Int
    let shownLines: Int
    /// 0.2.13 '파일:줄' 링크의 줄(1부터). 그 줄은 따로 한 조각이 되고, focusChunk 가 그 조각의 자리다.
    let focus: Int?
    /// 강조할 줄의 조각. 줄이 없거나 그린 범위 밖이면 nil.
    let focusChunk: Int?
    var cut: Bool { totalLines > shownLines }
    /// 줄을 받았는데 그 줄이 파일에 없다(파일이 더 짧다).
    var focusMissing: Bool { focus.map { $0 > totalLines } ?? false }
    /// 줄을 받았는데 미리보기 한도 밖이다(앞 lineLimit 줄만 그린다).
    var focusPastLimit: Bool { focus.map { $0 <= totalLines && $0 > shownLines } ?? false }

    init(code text: String, focus: Int? = nil) {
        let all = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        // 줄 수에는 끝 줄바꿈 뒤의 빈 줄을 세지 않는다. 그릴 때는 전처럼(Text 하나에 통째로 넣던 때처럼) 그 빈 줄도 그린다.
        let trailing = all.count > 1 && all.last == ""
        totalLines = all.count - (trailing ? 1 : 0)
        let lines = all.prefix(totalLines > Self.lineLimit ? Self.lineLimit : all.count)
        let shown = min(totalLines, lines.count)
        shownLines = shown
        self.focus = focus
        // 빈 줄로 끝나는 조각도 그 줄의 높이를 지킨다.
        func joined(_ part: ArraySlice<String>) -> String {
            part.last?.isEmpty == true ? part.joined(separator: "\n") + " " : part.joined(separator: "\n")
        }
        let target = focus.flatMap { $0 >= 1 && $0 <= shown ? $0 - 1 : nil }
        var chunks: [String] = []
        var focusChunk: Int?
        for start in stride(from: 0, to: lines.count, by: Self.chunkLines) {
            let end = min(start + Self.chunkLines, lines.count)
            // 강조할 줄이 든 조각은 앞·그 줄·뒤로 나눈다. 조각 사이 간격이 줄 간격과 같아 줄의 리듬은 그대로다.
            guard let target, (start..<end).contains(target) else { chunks.append(joined(lines[start..<end])); continue }
            if target > start { chunks.append(joined(lines[start..<target])) }
            focusChunk = chunks.count
            chunks.append(joined(lines[target..<(target + 1)]))
            if target + 1 < end { chunks.append(joined(lines[(target + 1)..<end])) }
        }
        self.chunks = chunks
        self.focusChunk = focusChunk
    }

    /// 긴 마크다운은 줄 경계에서 자른 앞부분만 그린다.
    static func markdownHead(_ text: String) -> (text: String, cut: Bool) {
        guard text.utf8.count > markdownBytes else { return (text, false) }
        let head = text.utf8.prefix(markdownBytes)
        guard let end = head.lastIndex(of: 10) else { return ("", true) }
        return (String(text[..<end]), true)
    }
}

/// 열어 본 그림. image 가 nil 이면 열 수 없는 그림이다.
struct LocalPicture: @unchecked Sendable {
    static let maxPixel = 2400
    let image: CGImage?
    static func open(_ data: Data?) async -> LocalPicture? {
        guard let data else { return nil }
        let image = await PreviewImages.decodeOffMain(data, maxPixel: maxPixel)
        return Task.isCancelled ? nil : LocalPicture(image: image)
    }
}

private struct LocalMarkdownBody: View {
    let text: String
    var body: some View {
        let head = LocalTextPreview.markdownHead(text)
        MarkdownText(text: head.text)
        if head.cut { MetaText([String(localized: "긴 문서라 앞부분만 표시합니다"), String(localized: "전체는 '내용 복사'")]) }
    }
}

/// Web .vw-code: mono 12.5 / 1.6 in a deep well.
/// 0.2.13: line 이 있으면('파일:줄' 링크) 그 줄을 강조하고 그 줄로 스크롤한다.
private struct LocalCodeBody: View {
    let text: String
    var line: Int? = nil
    @State private var prepared: LocalTextPreview?
    @State private var visibleWidth: CGFloat = 0
    private static let focusID = "local-file-focus-line"
    var body: some View {
        let model = prepared ?? (text.utf8.count <= 200_000 ? LocalTextPreview(code: text, focus: line) : nil)
        let leading = CELeading.spacing(12.5, 1.6)
        Group {
            if let model {
                // 시트의 세로 스크롤 안에 둔다. 강조한 줄이 보이게 바깥(세로)·안쪽(가로) 스크롤을 함께 옮긴다.
                ScrollViewReader { proxy in
                    ScrollView(.horizontal) {
                        // 아주 긴 Text 하나는 제대로 그려지지 않는다. 200줄 조각으로 나눠 그린다.
                        VStack(alignment: .leading, spacing: leading) {
                            ForEach(Array(model.chunks.enumerated()), id: \.offset) { index, chunk in
                                if index == model.focusChunk {
                                    focused(chunk, leading: leading)
                                        .task(id: model.focus) { await reveal(proxy) }
                                } else {
                                    codeText(chunk, leading: leading)
                                }
                            }
                        }
                        .padding(.horizontal, 14).padding(.vertical, 12)
                    }
                    .scrollIndicators(.automatic)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { visibleWidth = $0 }
                }
            } else {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("내용을 정리하는 중입니다").font(CEFont.meta).foregroundStyle(CE.ink2)
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.sheetFill(CE.setupWell()), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
        .task(id: text.utf8.count) {
            guard prepared == nil else { return }
            let source = text, focus = line
            let model = await Task.detached(priority: .userInitiated) { LocalTextPreview(code: source, focus: focus) }.value
            if !Task.isCancelled { prepared = model }
        }
        if let model, model.cut {
            MetaText([String(localized: "미리보기는 앞 \(model.shownLines.formatted())줄까지 표시합니다"), String(localized: "전체 \(model.totalLines.formatted())줄")])
        }
        if let model, let focus = model.focus {
            if model.focusMissing {
                MetaText([String(localized: "이 파일에는 \(focus)번째 줄이 없습니다")])
            } else if model.focusPastLimit {
                MetaText([String(localized: "\(focus)번째 줄은 미리보기 범위 밖입니다")])
            }
        }
    }

    private func codeText(_ chunk: String, leading: CGFloat) -> some View {
        Text(chunk)
            .font(CEFont.mono).foregroundStyle(CE.ink)
            .lineSpacing(leading)
            .textSelection(.enabled)
            .fixedSize(horizontal: true, vertical: true)
    }

    /// 강조한 줄: 우물의 가로 폭을 다 채우는 옅은 강조 띠와 왼쪽 강조 막대(편집기의 현재 줄처럼). 띠는 줄 간격의 절반씩
    /// 위아래로 넓히고 같은 만큼 되돌려, 앞뒤 줄의 자리는 강조가 없을 때와 같다.
    private func focused(_ chunk: String, leading: CGFloat) -> some View {
        codeText(chunk, leading: leading)
            .padding(.horizontal, 14).padding(.vertical, leading / 2)
            .frame(minWidth: visibleWidth, maxWidth: .infinity, alignment: .leading)
            .background(CE.accent.opacity(CE.style.dark ? 0.18 : 0.12))
            .overlay(alignment: .leading) { Rectangle().fill(CE.accent).frame(width: 2) }
            .padding(.horizontal, -14).padding(.vertical, -leading / 2)
            .id(Self.focusID)
            .accessibilityAddTraits(.isSelected)
    }

    /// 시트가 높이를 정한 뒤에도 그 줄이 보이게 한 번 더 옮긴다(Mac 시트는 내용 높이를 잰 뒤 제 높이를 정한다).
    private func reveal(_ proxy: ScrollViewProxy) async {
        await Task.yield()
        proxy.scrollTo(Self.focusID, anchor: UnitPoint(x: 0, y: 0.3))
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        proxy.scrollTo(Self.focusID, anchor: UnitPoint(x: 0, y: 0.3))
    }
}

struct LocalFileView: View {
    let path: String
    let projectID: String
    /// 0.2.13: '파일:줄' 링크의 줄. 코드·글 미리보기는 그 줄로 옮겨 강조한다.
    var line: Int? = nil
    /// 0.2.13: 링크가 든 글을 쓴 팀장. 서버가 상대 경로를 그 팀장의 폴더에서 먼저 찾는다.
    var memberID: String? = nil
    /// Sample content for the review hook (`--sheet localfile:<kind>`); nil = read the file from the server.
    var sample: LocalFilePreview? = nil
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(RecordTrail.self) private var trail: RecordTrail?
    @Environment(\.sidePanel) private var panel
    @Environment(\.dismiss) private var dismiss
    @State private var preview: LocalFilePreview?
    /// 그림 미리보기. 메인 밖에서 한 번만 화면 크기로 줄여 연다(원본은 20MB 까지 온다).
    @State private var picture: LocalPicture?
    @State private var failure: String?
    @State private var publishing = false
    /// 파일은 읽었지만 자료에 올리지 못했다.
    @State private var publishFailure: String?
    @State private var copied = false
    @State private var host: FileHostConnection?
    @State private var html: String?
    @State private var rule: WKContentRuleList?
    @State private var reusedFileID: String?
    #if os(macOS)
    @State private var editorNote: String?
    #endif
    private var existingPath: Bool {
        let resolved = preview?.info.path ?? path
        return store.files.contains { $0.path == resolved || $0.path == path }
    }

    var body: some View {
        CESheet((path as NSString).lastPathComponent, subtitle: line.map { "\(path):\($0)" } ?? path, icon: "doc.text.magnifyingglass", width: 760) {
            VStack(alignment: .leading, spacing: 14) {
                if let failure {
                    InlineNotice(title: String(localized: "파일을 열 수 없습니다"), detail: failure)
                }
                if let publishFailure {
                    InlineNotice(title: String(localized: "자료에 올리지 못했습니다"), detail: publishFailure)
                }
                #if os(macOS)
                if let editorNote { MetaText([editorNote]) }
                #endif
                if let preview {
                    MetaText([kindLabel(preview.info), fileSizeText(Int(preview.info.size)), modified(preview.info.modifiedAt)])
                    content(preview)
                } else if failure == nil {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("불러오는 중").font(CEFont.meta).foregroundStyle(CE.ink2)
                    }
                    .padding(.vertical, 6)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } footer: {
            HStack(spacing: 8) {
                if let text = preview?.info.content {
                    Button(copied ? "복사됨" : "내용 복사") { copy(text) }.ceSecondaryButton()
                }
                #if os(macOS)
                if let resolved = preview?.info.path, host?.localURL(resolved, current: store.api) != nil {
                    Button("Finder에서 보기") { Task { await openLocal(reveal: true) } }.ceSecondaryButton()
                    // 0.2.13: 설정 › 일반 › 이 기기의 '열 때 쓸 에디터'가 있고 이 Mac 에 깔려 있으면, 글 파일을 그 에디터로 그 줄에서 연다.
                    if preview?.info.content != nil, let editor = EditorPreference.shared.available {
                        Button("\(editor.title)에서 열기") { Task { await openInEditor(editor) } }
                            .ceSecondaryButton()
                            .help(line.map { String(localized: "\($0)번째 줄에서 엽니다") } ?? String(localized: "이 파일을 엽니다"))
                    }
                }
                #endif
                Spacer()
                // iPhone closes from the navigation bar.
                if isMac { Button("닫기") { dismiss() }.ceSecondaryButton() }
                Button(publishing ? "올리는 중…" : existingPath ? "새 판으로 올리기" : "자료에 올리기") { Task { await publish() } }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(preview == nil || publishing || !store.canWrite || store.selectedProjectID != projectID)
                    .help("자료에 올려 두면 어느 기기에서든 보고 받을 수 있습니다")
            }
        }
        .task(id: "\(projectID):\(path):\(memberID ?? ""):\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? "")") {
            preview = nil; html = nil; rule = nil; host = nil; failure = nil; publishFailure = nil
            if let sample { preview = sample; return }
            guard let api = store.api else { failure = String(localized: "서버에 연결된 뒤에 열 수 있습니다"); return }
            host = await FileHostConnection.current(api)
            do {
                let loaded = try await api.localFile(projectID: projectID, path: path, member: memberID)
                guard store.stillCurrent(api, project: projectID), !Task.isCancelled else { return }
                preview = loaded
                if loaded.info.kind == "html" {
                    guard let compiled = await artifactBlockRule() else { throw APIError(status: 0, message: String(localized: "안전한 미리보기를 준비하지 못했습니다")) }
                    let rendered = try await api.localFileHTML(projectID: projectID, path: path, member: memberID)
                    guard store.stillCurrent(api, project: projectID), !Task.isCancelled else { return }
                    rule = compiled; html = rendered
                }
            } catch { if store.stillCurrent(api), !Task.isCancelled { failure = friendlyLoadError(error, what: "파일", verb: "읽지") } }
        }
        .task(id: preview?.imageData?.count) { picture = nil; picture = await LocalPicture.open(preview?.imageData) }
        .alert("바뀐 내용이 없어 기존 자료를 엽니다", isPresented: Binding(get: { reusedFileID != nil }, set: { if !$0 { reusedFileID = nil } })) {
            Button("자료 열기") { if let id = reusedFileID { dismiss(); router.openFile(id, in: trail, panel: panel) }; reusedFileID = nil }
            Button("취소", role: .cancel) { reusedFileID = nil }
        }
    }
    @ViewBuilder private func content(_ preview: LocalFilePreview) -> some View {
        if preview.info.kind == "html" {
            if let html, let rule { SandboxedHTML(html: html, rule: rule, title: preview.info.name).frame(height: 520) }
            else if failure == nil { ProgressView("안전한 미리보기를 준비하는 중입니다") }
        } else if preview.info.kind == "csv", let rows = preview.info.rows {
            ScrollView([.horizontal, .vertical]) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rows.prefix(1000).enumerated()), id: \.offset) { _, row in
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(Array(row.prefix(50).enumerated()), id: \.offset) { _, cell in
                                Text(cell).font(CEFont.meta).textSelection(.enabled)
                                    .frame(width: 180, alignment: .leading).padding(8)
                                    .overlay(alignment: .bottom) {
                                        // 깔끔: 칸마다 네모 대신 줄 아래 가는 선 하나.
                                        if CE.borderless { Rectangle().fill(CE.line).frame(height: 1) } else { Rectangle().stroke(CE.line) }
                                    }
                            }
                        }
                    }
                }
            }.frame(maxHeight: 520)
            if rows.count > 1000 || rows.contains(where: { $0.count > 50 }) { MetaText([String(localized: "미리보기는 1,000행·50열까지 표시합니다")]) }
        } else if let data = preview.pdfData {
            LocalPDFPreview(data: data).frame(height: 520)
        } else if preview.info.kind == "xlsx" || preview.info.previewAvailable == false {
            CompactEmpty(icon: "tablecells", title: String(localized: "미리보기 불가"), detail: preview.info.previewNote.map { ServerErrorText.display($0, code: "note_no_preview") } ?? String(localized: "파일을 열어 내용을 확인해 주세요"))
            Button("열기") { Task { await openOriginal() } }.ceSecondaryButton().disabled(publishing)
        } else if let text = preview.info.content {
            // '문서.md:12' 처럼 줄을 받은 마크다운은 그린 글이 아니라 원문을 보여 그 줄을 짚는다.
            if line == nil, ["md", "markdown"].contains((preview.info.name as NSString).pathExtension.lowercased()) {
                LocalMarkdownBody(text: text)
            } else {
                LocalCodeBody(text: text, line: line)
            }
        } else if preview.imageData != nil, picture == nil {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 120)
                .accessibilityLabel("불러오는 중")
        } else if let picture, let image = picture.image {
            Image(decorative: image, scale: 1).resizable().scaledToFit()
                .frame(maxWidth: .infinity, maxHeight: 520)
                .padding(10)
                .background(CE.setupWell(), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
        } else {
            CompactEmpty(icon: preview.imageData == nil ? "doc" : "photo",
                         title: preview.imageData == nil ? String(localized: "여기서는 미리 볼 수 없는 형식입니다") : String(localized: "이미지를 표시할 수 없습니다"),
                         detail: String(localized: "자료에 올리면 자료 화면에서 열거나 받을 수 있습니다"))
        }
    }

    private func kindLabel(_ info: LocalFileInfo) -> String? {
        let ext = (info.name as NSString).pathExtension
        return ext.isEmpty ? nil : ext.uppercased()
    }

    private func modified(_ value: String) -> String? {
        let text = relativeTime(value)
        return text.isEmpty ? nil : String(localized: "수정 \(text)")
    }

    private func copy(_ text: String) {
        copyToPasteboard(text)
        copied = true
        Task { try? await Task.sleep(for: .seconds(1.6)); copied = false }
    }

    @MainActor private func openOriginal() async {
        #if os(macOS)
        if let host, host.localURL(preview?.info.path ?? path, current: store.api) != nil {
            await openLocal(reveal: false); return
        }
        #endif
        await publish()
    }

    #if os(macOS)
    @MainActor private func openLocal(reveal: Bool) async {
        guard let host, store.stillCurrent(host.api) else { return }
        do {
            guard let url = try await host.validatedURL(path: preview?.info.path ?? path, projectID: projectID),
                  store.stillCurrent(host.api, project: projectID) else { return }
            if reveal { NSWorkspace.shared.activateFileViewerSelecting([url]) }
            else { NSWorkspace.shared.open(url) }
        } catch { failure = friendlyLoadError(error, what: "파일", verb: "읽지") }
    }

    /// 서버의 비밀 경로·링크 검사를 다시 거친 경로만 에디터에 넘긴다(Finder·기본 앱과 같다). 못 열면 기본 앱으로 열고 한 줄 알린다.
    @MainActor private func openInEditor(_ editor: ExternalEditor) async {
        guard let host, store.stillCurrent(host.api) else { return }
        editorNote = nil
        do {
            guard let url = try await host.validatedURL(path: preview?.info.path ?? path, projectID: projectID),
                  store.stillCurrent(host.api, project: projectID) else { return }
            editorNote = await OpenInApp.openFile(url, line: line, editor: editor)
        } catch { failure = friendlyLoadError(error, what: "파일", verb: "읽지") }
    }
    #endif

    @MainActor private func publish() async {
        guard !publishing, store.canWrite, store.selectedProjectID == projectID, let api = store.api else { return }
        publishing = true; publishFailure = nil
        defer { publishing = false }
        do {
            // 팀장 힌트로 찾은 파일은 서버가 찾은 절대 경로로 올린다(올리기 API 는 힌트를 받지 않는다. 옛 서버도 같다).
            let source = memberID != nil ? (preview?.info.path ?? path) : path
            let file = try await api.publishLocalFile(projectID: projectID, path: source)
            await store.refresh()
            guard store.stillCurrent(api, project: projectID) else { return }
            if file.reused == true { reusedFileID = file.id }
            else { dismiss(); router.openFile(file.id, in: trail, panel: panel) }
        } catch { if store.stillCurrent(api, project: projectID) { publishFailure = friendlyLoadError(error, what: "자료", verb: "올리지") } }
    }
}

#if os(macOS)
private struct LocalPDFPreview: NSViewRepresentable {
    let data: Data
    func makeNSView(context: Context) -> PDFView {
        let view = PDFView(); view.autoScales = true; view.displayMode = .singlePageContinuous
        view.document = PDFDocument(data: data); return view
    }
    func updateNSView(_ view: PDFView, context: Context) {}
}
#else
private struct LocalPDFPreview: UIViewRepresentable {
    let data: Data
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView(); view.autoScales = true; view.displayMode = .singlePageContinuous
        view.document = PDFDocument(data: data); return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}
}
#endif

#if DEBUG
/// Sample content for `--sheet localfile:md|code|code-line|image|other` (review hook; no file is read).
/// code-line(0.2.13): '파일:줄' 링크처럼 코드 견본의 10번째 줄을 강조해 연다.
struct LocalFileSample: Identifiable {
    let kind: String
    var id: String { kind }
    var line: Int? { kind == "code-line" ? 10 : nil }
    private var base: String { kind == "code-line" ? "code" : kind }
    var path: String {
        switch base {
        case "code": "~/project/scripts/sync_rows.py"
        case "image": "~/project/output/screens/home@2x.png"
        case "other": english ? "~/project/output/final-report.docx" : "~/project/output/결과보고서.docx"
        default: english ? "~/project/docs/reports/weekly-progress.md" : "~/project/docs/리포트/주간-진행-보고.md"
        }
    }
    /// 견본의 글은 샘플 자료처럼 앱 화면 언어를 따른다(W).
    private var english: Bool { AppLanguage.current == .en }
    var preview: LocalFilePreview {
        let name = (path as NSString).lastPathComponent
        let modified = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-42 * 60))
        switch base {
        case "code":
            let text = """
            import json, sys
            from pathlib import Path

            def load_rows(path: Path) -> list[dict]:
                \"\"\"Read the exported rows and drop the empty ones.\"\"\"
                rows = json.loads(path.read_text(encoding="utf-8"))
                return [row for row in rows if row.get("title")]

            if __name__ == "__main__":
                rows = load_rows(Path(sys.argv[1]))
                print(f"{len(rows)} rows ready", file=sys.stderr)
            """
            return LocalFilePreview(info: LocalFileInfo(name: name, path: path, size: Int64(text.utf8.count), modifiedAt: modified, mime: "text/x-python", kind: "code", content: text))
        case "image":
            return LocalFilePreview(info: LocalFileInfo(name: name, path: path, size: 482_113, modifiedAt: modified, mime: "image/png", kind: "image", content: nil), imageData: Self.sampleImage)
        case "other":
            return LocalFilePreview(info: LocalFileInfo(name: name, path: path, size: 1_284_551, modifiedAt: modified, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "file", content: nil))
        case _ where english:
            let text = """
            # Weekly progress report

            This week we finished the **payment integration** and the home screen redesign. What's left is in the table below.

            | Option | What it means | Effort | Freeze | DB |
            |---|---|---|---|---|
            | ① Leave as is | Only add the button | None | No impact | Not needed |
            | ② Just unlock it (recommended) | Keep the prompt practice slot first, but make it open any time. The first lesson becomes the current slot | Small. A few lines in `prompt-lab-path.ts` and 1–2 tests | Plenty of time before the freeze | Not needed (app only) |
            | ③ Change the order | New users start with the first lesson; prompt practice moves to the next slot | Small to medium | Tighter than ② | Not needed |

            ## Next week

            - Send payment receipt emails
            - Measure home screen speed (`output/perf.json`)
            """
            return LocalFilePreview(info: LocalFileInfo(name: name, path: path, size: Int64(text.utf8.count), modifiedAt: modified, mime: "text/markdown", kind: "markdown", content: text))
        default:
            let text = """
            # 주간 진행 보고

            이번 주에는 **결제 연동**과 홈 화면 개편을 끝냈습니다. 남은 일은 아래 표와 같습니다.

            | 안 | 내용 | 작업량 | 동결과 | DB |
            |---|---|---|---|---|
            | ① 그대로 | 버튼만 넣는다 | 추가 없음 | 영향 없음 | 필요 없음 |
            | ② 잠금만 풀기 (권장) | 요청 연습 칸은 첫 자리에 그대로 두고 언제든 누를 수 있는 칸으로 바꾼다. 첫 레슨이 '현재' 칸이 된다 | 작음. `prompt-lab-path.ts` 몇 줄과 시험 1~2개 | 동결 전 넉넉함 | 필요 없음(앱만) |
            | ③ 순서 바꾸기 | 신규는 첫 레슨부터 하고 요청 연습은 다음 칸에 둔다 | 작음~중간 | ②보다 빠듯함 | 필요 없음 |

            ## 다음 주

            - 결제 영수증 메일 보내기
            - 홈 화면 속도 측정 (`output/perf.json`)
            """
            return LocalFilePreview(info: LocalFileInfo(name: name, path: path, size: Int64(text.utf8.count), modifiedAt: modified, mime: "text/markdown", kind: "markdown", content: text))
        }
    }
    private static var sampleImage: Data? {
        #if os(macOS)
        let image = NSImage(size: NSSize(width: 640, height: 400), flipped: false) { rect in
            NSGradient(colors: [NSColor(CE.violet), NSColor(CE.accent)])?.draw(in: rect, angle: 35)
            return true
        }
        guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
        return rep.representation(using: .png, properties: [:])
        #else
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 640, height: 400))
        return renderer.pngData { context in
            UIColor(CE.violet).setFill(); context.fill(CGRect(x: 0, y: 0, width: 640, height: 400))
            UIColor(CE.accent).setFill(); context.fill(CGRect(x: 0, y: 260, width: 640, height: 140))
        }
        #endif
    }
}
#endif
