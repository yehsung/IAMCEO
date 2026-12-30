import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Reader

/// One file, read top to bottom. Embeddable (Files reader pane, Inbox evidence panel, iPhone push):
/// it scrolls by itself and has no NavigationStack, so do not wrap it in another vertical ScrollView.
struct FileReader: View {
    @Environment(AppStore.self) private var store
    let file: FileDoc
    /// iPhone: the reader draws its own glass panel (web .fl-panel--phone); the desk puts it in the reader plate.
    var framed = false
    init(file: FileDoc, framed: Bool = false) { self.file = file; self.framed = framed }
    var body: some View {
        // A different file starts from the top with fresh viewer state (gate, loaded originals, sort).
        FileBodyReader(file: file, framed: framed).id(file.id + String(describing: store.api.map(ObjectIdentifier.init)))
    }
}

private struct FileBodyReader: View {
    @Environment(AppStore.self) private var store
    let file: FileDoc
    let framed: Bool
    @Environment(\.readerReady) private var ready
    @State private var full: FileDoc?
    @State private var failure: String?
    @State private var retry = 0
    var body: some View {
        // 보관 상태는 예전에는 본문째 왔다. 0.2.10 보관 상태 lite(capabilities.archiveLite)는 본문이 없어 다른 자료처럼 읽는다.
        let direct = store.isArchive && !file.body.isEmpty
        let cached = store.api.flatMap { FileBodyMemory.shared.get(file.id, api: $0) }
        let resolved = direct ? file : full ?? cached ?? file
        FileReaderContent(file: resolved, framed: framed,
                          bodyLoading: !direct && full == nil && cached == nil && failure == nil,
                          bodyFailure: failure, retryBody: { failure = nil; retry += 1 })
        .task(id: "\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? ""):\(file.id):\(retry)") {
            full = nil; failure = nil
            guard !direct else { return }
            guard let api = store.api else { failure = String(localized: "연결한 뒤 자료를 열어 주세요."); return }
            do {
                let result = try await store.fileBody(id: file.id)
                guard !Task.isCancelled, store.stillCurrent(api, project: result.projectId) else { return }
                let shown = FileBodyMemory.shared.get(file.id, api: api) != nil
                FileBodyMemory.shared.insert(result, api: api)
                // 이미 보이던 본문이면 나타나는 움직임이 없다.
                if shown { full = result } else { await ReaderEntrance.put(ready) { full = result } }
            } catch { if !Task.isCancelled, store.stillCurrent(api) { failure = friendlyLoadError(error, what: "자료", verb: "읽지") } }
        }
    }
}

/// Visible height of the reader, for the viewers' height caps (the web's vh limits on pictures, tables, PDF, video).
private struct ReaderViewportKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }
extension EnvironmentValues {
    var readerViewport: CGFloat {
        get { self[ReaderViewportKey.self] }
        set { self[ReaderViewportKey.self] = newValue }
    }
}

/// `fraction` of the reader's visible height, kept between `floor` and `cap` (web min(Nvh, cap)).
func viewportLimit(_ viewport: CGFloat, _ fraction: CGFloat, cap: CGFloat, floor: CGFloat = 240) -> CGFloat {
    min(cap, max(floor, (viewport > 0 ? viewport : 760) * fraction))
}

/// 자료 머리 오른쪽 단추 자리. 기본 자리(`base`)이되, 단추가 그보다 넓으면 머리 줄이 단추 앞 8 에서 끝나게 넓힌다.
/// `sidePadding` 은 머리 안쪽 좌우 여백(페이지 6)으로, 단추는 그 바깥 끝에 붙어 그만큼은 이미 떨어져 있다. 아직 못 쟀으면(0) 기본 자리.
func fileHeaderReserve(base: CGFloat, actionsWidth: CGFloat, sidePadding: CGFloat) -> CGFloat {
    guard actionsWidth > 0 else { return base }
    return max(base, actionsWidth + CESpace.s - sidePadding)
}

/// 자료 머리 줄이 두 줄 갈래(ChipFlow)로 그려졌는가(N8).
private struct FileMetaWrappedKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Web .fl-doc: meta (kind tag · who · time), title 22 (artifact 19), summary 15, links, path box, then the viewer,
/// every block 12 apart (artifact 8, with a tighter frame so the page gets the width).
private struct FileReaderContent: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// 비서 답의 '원래 기록' 한 장 안이면 있다. 그때는 뒤 화면을 옮기지 않고 그 장 안에서 연다.
    @Environment(RecordTrail.self) private var trail: RecordTrail?
    @Environment(\.ceWide) private var wide
    /// 오른쪽 칸 안이면 그 칸.
    @Environment(\.sidePanel) private var panel
    /// 칸의 머리가 단추를 대신 가지면 있다.
    @Environment(FileReaderStage.self) private var stage: FileReaderStage?
    let file: FileDoc
    var framed = false
    var bodyLoading = false
    var bodyFailure: String? = nil
    var retryBody: (() -> Void)? = nil
    @State private var host: FileHostConnection?
    @State private var pathFailure: String?
    @State private var copiedPath = false
    @State private var copiedDocument = false
    /// The protected artifact preview once opened. The reader holds it so 크게 보기 can sit beside the title (web
    /// .afr-bar); it is only ever set together with the compiled block rule (see `ArtifactViewer.load`).
    @State private var artifact: LoadedArtifact?
    @State private var enlarged = false
    @State private var viewport: CGFloat = 0
    @State private var gallery = PhotoGallery()
    /// 처음 잰 머리 단추(복사·공유/받기, 페이지는 크게 보기)의 너비. 영어처럼 단추 글이 기본 자리보다 길 때만 그만큼 비운다
    /// (`enlargeReserve`).
    @State private var headerActionsWidth: CGFloat = 0
    /// 머리 줄(종류 · 작성자 · 시각)이 두 줄 갈래로 그려졌는가. 그러면 제목은 단추보다 아래에서 시작해 단추 자리를 비우지 않는다.
    @State private var metaWrapped = false
    #if os(macOS)
    @State private var scroll = ReaderScroll()
    @FocusState private var focused: Bool
    #endif

    /// Attachments that are the file itself (web `split`); `file` kind owns all of them.
    private var mainAttachments: [Attachment] {
        file.kind == "file" ? file.attachments : file.attachments.filter { attachmentMatches($0, kind: file.kind) }
    }
    private var extraAttachments: [Attachment] {
        switch file.kind {
        case "file": []
        case "artifact": file.attachments.filter { !attachmentMatches($0, kind: "artifact") }
        default: file.attachments.filter { !attachmentMatches($0, kind: file.kind) }
        }
    }
    private var originals: [Attachment] { FileOriginals.of(file) }
    /// 아티팩트 아래에 보이는 첨부('원본' 칩으로 따로 보이는 것은 뺀다).
    private var pageExtras: [Attachment] { extraAttachments.filter { extra in !originals.contains { $0.id == extra.id } } }
    /// 크게 볼 때 함께 넘기는 이 자료의 첨부. `content` 가 그리는 차례와 같다.
    private var galleryItems: [Attachment] {
        switch file.kind {
        case "document": file.attachments
        case "artifact": pageExtras
        case "image": mainAttachments + extraAttachments
        default: extraAttachments
        }
    }
    private var author: Member? { file.memberId.flatMap { id in store.members.first { $0.id == id } } }
    private var isArtifact: Bool { file.kind == "artifact" }
    private var path: String? { file.path.flatMap { $0.isEmpty ? nil : $0 } }
    private var hasContent: Bool {
        let text = ["code", "table"].contains(file.kind) ? file.body : markdownBody
        return isArtifact || !text.isEmpty || !file.attachments.isEmpty
    }
    private var markdownBody: String { FileDocumentText.body(file) }
    /// Prose stays at a reading width; pages, tables and pictures use the whole pane.
    private var readingWidth: CGFloat { ["artifact", "table", "image", "pdf", "video"].contains(file.kind) ? .infinity : 860 }

    var body: some View {
        ScrollView {
            if framed && !CE.borderless {
                Plate(padding: 0) { column }
                    .padding(.horizontal, 14).padding(.top, 6).padding(.bottom, 28)
            } else {
                column
                    #if os(macOS)
                    .background { if panel != nil { ReadingPlaceKeeper(id: file.id, scroll: scroll) } }
                    #endif
            }
        }
        .onGeometryChange(for: CGFloat.self) { isMac ? readerViewportStep($0.size.height) : $0.size.height } action: { viewport = $0 }
        #if os(macOS)
        .modifier(ReaderKeys(active: panel != nil, scroll: scroll, focused: $focused))
        #endif
        .environment(\.readerViewport, viewport)
        .photoGallery(gallery, items: galleryItems)
        .task(id: store.api.map(ObjectIdentifier.init)) { host = await FileHostConnection.current(store.api) }
        // 판 줄(versionBlock)이 비어 있을 때도 돌게 늘 있는 바깥에 단다.
        .task(id: "\(file.id):\(store.filesRevision):\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? "")") {
            if store.needsFileChain(file) { await store.loadFileChain(id: file.id) }
        }
        .alert("원본을 읽지 못했습니다", isPresented: Binding(get: { pathFailure != nil }, set: { if !$0 { pathFailure = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(pathFailure ?? "") }
    }

    private var column: some View {
        VStack(alignment: .leading, spacing: isArtifact ? 8 : 12) {
            header
            versionBlock.padding(.horizontal, isArtifact ? 6 : 0)
            FileRelated(file: file, inset: isArtifact ? 6 : 0)
            if let path, !pathLast { pathBox(path) }
            if bodyLoading && !isArtifact { ViewerNote(text: String(localized: "본문을 읽는 중입니다"), loading: true) }
            else if let bodyFailure, !isArtifact { ViewerNote(text: bodyFailure, bad: true, retry: retryBody) }
            else { content }
            // An artifact leads with its page (web hides the path); where it lives on the host comes last.
            if let path, pathLast { pathBox(path) }
        }
        .frame(maxWidth: readingWidth, alignment: .leading)
        .padding(.horizontal, horizontalPadding)
        .padding(.top, topPadding)
        .padding(.bottom, bottomPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// 칸에서는 머리의 메뉴에 경로가 있어 글부터 읽힌다.
    private var pathLast: Bool { isArtifact || panel != nil }

    // web .fl-doc 22 26 28 (artifact 16 14 16); phone 18 16 22 (artifact 14 8 10).
    private var horizontalPadding: CGFloat {
        // 칸: 글은 넉넉하게, 표와 그림은 폭을 쓰게.
        if panel != nil, !isArtifact { return readingWidth == .infinity || file.kind == "code" ? 20 : 34 }
        return isArtifact ? (wide ? 14 : 8) : (wide ? 26 : 16)
    }
    private var topPadding: CGFloat { isArtifact ? (wide ? 16 : 14) : (wide ? 22 : 18) }
    private var bottomPadding: CGFloat { isArtifact ? (wide ? 16 : 10) : (wide ? 28 : 22) }

    // MARK: Versions (0.2.7)

    /// 옛 판이면 새 판으로 가는 안내, 최신 판이면 이전 판 목록. 판 갈이가 없으면 아무것도 없다.
    @ViewBuilder private var versionBlock: some View {
        // 0.2.10 창 묶음은 옛 판을 목록에 싣지 않는다: 받아 둔 옛 판까지 함께 보고(store.versionFiles), 모자라면 판 묶음을 받는다.
        let files = store.versionFiles
        let newest = FileVersions.newest(of: file, in: files)
        if newest.id != file.id {
            // 몇 번째 판인지도 밝힌다('이전 판' 줄의 '판 N'과 같은 번호).
            let number = FileVersions.number(of: file, in: files)
            // 좁으면(영어 iPhone) '새 판 보기'를 글 아래로 내려 단추 글·제목을 자르거나 꺾지 않는다(0.2.7 화면 재확인 N1).
            InlineNotice(tone: .attention, icon: "clock.arrow.circlepath",
                         title: number.map { String(localized: "옛 판입니다 · 판 \($0)") } ?? String(localized: "옛 판입니다"),
                         detail: String(localized: "고친 판이 있습니다: \(newest.title.isEmpty ? String(localized: "제목 없는 자료") : newest.title)"),
                         actionTitle: String(localized: "새 판 보기"), action: { router.openFileVersion(newest.id, in: trail, panel: panel) }, wrapsAction: true)
        } else {
            let older = FileVersions.previous(of: file, in: files)
            if !older.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("이전 판 \(older.count)개").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
                    // 판마다 번호와 올린 때(시각)를 먼저: 제목은 판마다 같은 일이 많아 그것만으로는 가를 수 없었다(배포 전 확인 문제 4).
                    ForEach(Array(older.enumerated()), id: \.element.id) { index, version in
                        Button { router.openFileVersion(version.id, in: trail, panel: panel) } label: {
                            HStack(spacing: 8) {
                                Tag(String(localized: "판 \(older.count - index)"))
                                Text([fileTime(version.createdAt, relative: false), version.who,
                                      version.title.isEmpty ? String(localized: "제목 없는 자료") : version.title]
                                    .filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(CEFont.secondary).foregroundStyle(CE.accent).lineLimit(1).truncationMode(.tail)
                            }
                            .frame(minHeight: isMac ? nil : 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("이전 판 열기")
                    }
                }
            }
        }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: isArtifact ? 8 : 12) {
            // 종류 · 작성자 · 시각. 한 줄에 다 들어가지 않으면(영어 iPhone: 'Document' + 'check 총괄' + '14 min ago') 작성자를
            // 줄이지 않고 웹 flex-wrap 처럼 다음 줄로 넘긴다(0.2.7 화면 재확인 N1). 들어가면 전과 같은 한 줄이다.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { kindTag; whoLabel; timeLabel }
                    .frame(maxWidth: .infinity, alignment: .leading)
                ChipFlow(spacing: 8, lineSpacing: 4) { kindTag; whoLabel; timeLabel }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // 그려진 갈래가 알린다(높이 어림이 아니라): 두 줄이면 제목은 단추 아래에서 시작한다.
                    .preference(key: FileMetaWrappedKey.self, value: true)
            }
            .onPreferenceChange(FileMetaWrappedKey.self) { metaWrapped = $0 }
            .layoutProbe("file.meta")
            .padding(.trailing, enlargeReserve)
            Text(file.title.isEmpty ? String(localized: "제목 없는 자료") : file.title)
                .font(titleFont).tracking(isArtifact ? -0.34 : -0.4).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.spacing(isArtifact ? 19 : 22, 1.3))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("file.title")
                // 머리 줄이 두 줄이면 제목은 단추보다 아래라 단추 자리를 비우지 않는다(N8). 한 줄이면 전과 같다.
                .padding(.trailing, metaWrapped ? 0 : enlargeReserve)
                .accessibilityAddTraits(.isHeader)
            if !file.summary.isEmpty {
                Text(file.summary)
                    .font(summaryFont).foregroundStyle(CE.ink).lineSpacing(CELeading.spacing(15, 1.6))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, isArtifact ? 6 : 0)
        .overlay(alignment: .topTrailing) {
            // web .afr-bar: the open page's 크게 보기 sits at the top right, beside the meta line and title.
            if stage != nil {
                EmptyView()
            } else if isArtifact, artifact != nil {
                Button { enlarged = true } label: {
                    Label("크게 보기", systemImage: "arrow.up.left.and.arrow.down.right")
                }
                .buttonStyle(ViewerButtonStyle())
                .help("이 페이지를 크게 엽니다")
                .accessibilityHint("이 페이지를 크게 엽니다")
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                    if headerActionsWidth == 0 { headerActionsWidth = width }
                }
                .layoutProbe("file.actions")
                .offset(y: isMac ? -4 : -8)
            } else if documentActions {
                // A-76: a report goes on whole (to a message, a file, another app), in the same place 크게 보기 sits.
                HStack(spacing: 6) {
                    Button {
                        copyToPasteboard(documentText)
                        copiedDocument = true
                        Task { try? await Task.sleep(for: .seconds(2)); copiedDocument = false }
                    } label: { Text(copiedDocument ? "복사됨" : "복사") }
                    .buttonStyle(ViewerButtonStyle())
                    .help("문서 전체를 복사합니다")
                    .accessibilityLabel(copiedDocument ? "문서를 복사했습니다" : "문서 전체 복사")
                    #if os(iOS)
                    ShareLink(item: documentText, subject: Text(documentTitle)) { Text("공유") }
                        .buttonStyle(ViewerButtonStyle())
                        .accessibilityLabel("문서 공유")
                    #else
                    SaveButton(attachment: nil, text: documentText, name: FileDocumentText.fileName(file))
                    #endif
                }
                // 처음 너비만: '복사됨'·'받는 중' 동안 머리 줄이 움직이지 않게.
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                    if headerActionsWidth == 0 { headerActionsWidth = width }
                }
                .layoutProbe("file.actions")
                .offset(y: isMac ? -4 : -8)
            }
        }
    }

    /// A document with text gets 복사 and 받기/공유 in the header.
    private var documentActions: Bool { FileDocumentText.available(file) }
    private var documentTitle: String { FileDocumentText.title(file) }
    private var documentText: String { FileDocumentText.whole(file) }

    /// Room beside the meta line and title for the 크게 보기 button (web padding-right 112), or 복사 · 받기.
    /// 단추 글이 그 자리보다 길면(영어 'Copy' · 'Share', 'View larger') 머리 줄이 단추 앞 8 에서 끝나게 단추 너비만큼 비운다
    /// (0.2.7 화면 재확인 N1·7). 페이지 머리는 좌우 6 이 단추 쪽에도 있어 그만큼 덜 비운다. 한국어 단추는 기본 자리 안이라 전과 같다.
    private var enlargeReserve: CGFloat {
        if stage != nil { return 0 }
        let base: CGFloat
        if isArtifact && artifact != nil { base = 106 } else if documentActions { base = isMac ? 118 : 112 } else { return 0 }
        return fileHeaderReserve(base: base, actionsWidth: headerActionsWidth, sidePadding: isArtifact ? 6 : 0)
    }

    private var metaFont: Font { isMac ? .ceSystem(size: 13) : CEFont.secondary }

    private var kindTag: some View { KindTag(kind: file.kind).layoutProbe("file.meta.kind") }

    /// web Time: "14:20", "11월 4일 14:20", tabular, the full date on hover.
    private var timeLabel: some View { FileTimeLabel(createdAt: file.createdAt, font: metaFont) }

    private var titleFont: Font {
        #if os(macOS)
        .ceSystem(size: isArtifact ? 19 : 22, weight: .bold)
        #else
        isArtifact ? .title3.weight(.bold) : .title2.weight(.bold)
        #endif
    }

    private var summaryFont: Font {
        #if os(macOS)
        .ceSystem(size: 15)
        #else
        .subheadline
        #endif
    }

    /// Who uploaded it. When that session is on the team, the name opens it (one fact, one place).
    @ViewBuilder private var whoLabel: some View {
        let name = file.who.isEmpty ? author?.name ?? "" : file.who
        if let author, trail == nil {
            Button { router.openMember(author.id, from: panel) } label: {
                Text(name).font(metaFont.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
                    .layoutProbe("file.meta.who")
                    // iPhone: a 44pt touch target without making the meta line taller.
                    .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
            }
            .buttonStyle(.plain)
            .help("팀에서 보기")
            .accessibilityHint("팀에서 엽니다")
        } else if !name.isEmpty {
            Text(name).font(metaFont.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
                .layoutProbe("file.meta.who")
        }
    }

    // MARK: Path (web .fl-path)

    /// Web .fl-path: the whole path wraps (12.5 mono at 1.45) beside a 복사 button that lightens on hover.
    private func pathBox(_ path: String) -> some View {
        HStack(spacing: 4) {
            Text(path)
                .font(CEFont.mono).foregroundStyle(CE.ink2)
                .lineSpacing(CELeading.spacing(12.5, 1.45))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 7)
                .help(path)
            #if os(macOS)
            if host?.localURL(path, current: store.api) != nil {
                Button("Finder에서 보기") {
                    Task {
                        guard let host, store.stillCurrent(host.api) else { return }
                        do {
                            guard let url = try await host.validatedURL(path: path, projectID: file.projectId),
                                  store.stillCurrent(host.api, project: file.projectId) else { return }
                            NSWorkspace.shared.activateFileViewerSelecting([url])
                        } catch { pathFailure = friendlyLoadError(error, what: "원본", verb: "읽지") }
                    }
                }.buttonStyle(ViewerButtonStyle())
            }
            #endif
            Button {
                copyToPasteboard(path)
                copiedPath = true
                Task { try? await Task.sleep(for: .seconds(2)); copiedPath = false }
            } label: {
                Text(copiedPath ? "복사됨" : "복사")
                    .font(isMac ? .ceSystem(size: 13, weight: .semibold) : CEFont.secondary.weight(.semibold))
                    .foregroundStyle(copiedPath ? CE.success : CE.ink)
                    .padding(.horizontal, 8)
                    .frame(minWidth: 52, minHeight: isMac ? 36 : 44)
            }
            .buttonStyle(HoverFillStyle(radius: 10, hover: 0.08))
            .accessibilityLabel(copiedPath ? "원본 경로를 복사함" : "원본 경로 복사")
        }
        .padding(.leading, 12).padding(.trailing, 4)
        .recessed()
    }

    // MARK: Body by kind

    @ViewBuilder private var content: some View {
        switch file.kind {
        case "document":
            // Documents keep their attachments above the text (web order).
            AttachmentGroup(items: file.attachments, gallery: gallery)
            prose
        case "artifact":
            ArtifactViewer(file: file, loaded: $artifact, enlarged: stage.map { stage in Binding(get: { stage.pageEnlarged }, set: { stage.pageEnlarged = $0 }) } ?? $enlarged)
                .onChange(of: artifact != nil, initial: true) { _, loaded in stage?.pageReady = loaded }
                // web: the frame sits 4 below the block above (10 under a summary).
                .padding(.top, artifact == nil ? 0 : file.summary.isEmpty ? 4 : 10)
            // 0.2.10: 같은 판의 원본(pptx·pdf 등)은 '원본' 이름표 아래 칩으로(눌러 열고, 메뉴로 저장·공유). 나머지 첨부는 예전처럼.
            if !originals.isEmpty { OriginalFiles(items: originals) }
            AttachmentGroup(items: pageExtras, gallery: gallery)
            prose
        case "code":
            if !file.body.isEmpty || !mainAttachments.isEmpty {
                RawTextSource(file: file, attachment: mainAttachments.first, loadingText: String(localized: "내용을 불러오는 중입니다")) { text, truncated in
                    CodeBlock(file: file, attachment: mainAttachments.first, text: text, truncated: truncated)
                }
            }
            // The original is the viewer above (받기 is in its bar); only the other attachments follow.
            AttachmentGroup(items: extraAttachments, gallery: gallery)
        case "table":
            if !file.body.isEmpty || !mainAttachments.isEmpty {
                RawTextSource(file: file, attachment: mainAttachments.first, loadingText: String(localized: "표를 불러오는 중입니다")) { text, truncated in
                    TableBlock(file: file, attachment: mainAttachments.first, text: text, truncated: truncated, tabSeparated: isTabSeparated)
                }
            }
            AttachmentGroup(items: extraAttachments, gallery: gallery)
        case "image":
            if mainAttachments.count == 1, let only = mainAttachments.first {
                SingleImage(attachment: only, gallery: gallery)
            } else if mainAttachments.count > 1 {
                ImageGallery(attachments: mainAttachments, gallery: gallery)
            }
            AttachmentGroup(items: extraAttachments, gallery: gallery)
            prose
        case "pdf":
            ForEach(mainAttachments) { PDFBlock(attachment: $0) }
            AttachmentGroup(items: extraAttachments, gallery: gallery)
            prose
        case "video", "audio":
            ForEach(mainAttachments) { MediaBlock(attachment: $0, video: file.kind == "video") }
            AttachmentGroup(items: extraAttachments, gallery: gallery)
            prose
        default:
            // file and kinds this build does not know yet: one card per original (web .vw-card).
            ForEach(mainAttachments + extraAttachments) { FileCard(attachment: $0) }
            prose
        }
        if !hasContent {
            CompactEmpty(icon: fileKindIcon(file.kind),
                         title: ["document", "code", "table"].contains(file.kind) ? String(localized: "본문이 없는 자료입니다") : String(localized: "원본을 찾을 수 없습니다"),
                         detail: emptyDetail)
        }
    }

    private var emptyDetail: String {
        if let path { return String(localized: "작업하는 컴퓨터의 원본 위치: \(path)") }
        return String(localized: "올린 팀원에게 원본을 다시 올려 달라고 요청할 수 있습니다.")
    }

    private var isTabSeparated: Bool {
        let name = mainAttachments.first?.name ?? file.path ?? file.title
        return name.lowercased().hasSuffix(".tsv")
    }

    /// Markdown body for document, artifact, image and attachment kinds (never code or table source), set off by a
    /// hairline like the web .fl-doc__body (18 below the block above: gap 12 + margin 6, then 16 to the text).
    @ViewBuilder private var prose: some View {
        let text = markdownBody
        if !text.isEmpty {
            MarkdownText(text: text)
                .environment(\.localFileAuthor, file.memberId)
                .padding(.top, CESpace.l)
                .overlay(alignment: .top) { Rectangle().fill(CE.line).frame(height: 1) }
                .padding(.top, 6)
        }
    }
}

/// Links — the decisions that cite this file and the posts that carried it.
/// 결재와 글 목록은 여기서만 지켜본다. 새 글이 와도 본문은 다시 그리지 않는다.
private struct FileRelated: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(RecordTrail.self) private var trail: RecordTrail?
    @Environment(\.sidePanel) private var panel
    let file: FileDoc
    let inset: CGFloat
    @State private var memory = FileRelatedMessages()

    /// 칸에서는 이 자료의 다른 버전에 걸린 열린 결재도 보인다. 눈앞의 자료로 답할 것이 있으면 놓치지 않는다.
    private var decisions: [Decision] {
        let all = store.decisions, own = all.filter { $0.fileId == file.id }
        guard panel != nil else { return newestFirst(own) }
        let ids = Set(own.map(\.id))
        return newestFirst(own + ViewedDecision.open(on: file, decisions: all, lookup: { store.file(id: $0) }).filter { !ids.contains($0.id) })
    }

    var body: some View {
        let decisions = self.decisions, messages = memory.of(file.id, in: store.messages)
        if !decisions.isEmpty || !messages.isEmpty {
            ChipFlow(spacing: 6) {
                ForEach(decisions) { decision in
                    let state = DecisionStateInfo(decision)
                    let open = decision.status == "open"
                    let action = open ? String(localized: "결재함에서 답하기") : decision.status == "closed" ? String(localized: "닫힌 결재 보기") : String(localized: "답한 결재 보기")
                    LinkChip(dot: state.tone, label: open && panel != nil ? String(localized: "결재 답하기") : String(localized: "결재"), title: decision.title, highlighted: open, help: "\(state.label) · \(action)") {
                        if let trail { trail.open(.decision, decision.id) } else { router.openDecision(decision.id) }
                    }
                }
                ForEach(messages) { message in
                    LinkChip(icon: "bubble.left", label: message.kind.isEmpty ? String(localized: "대화") : messageKindLabel(message.kind), title: headline(message), help: String(localized: "대화 보기")) {
                        if let trail { trail.open(.message, message.id) } else { FileLinks.openRelated(message, router: router) }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("관련")
            .padding(.horizontal, inset)
        }
    }

    private func headline(_ message: Message) -> String {
        if !message.title.isEmpty { return message.title }
        return message.body.split(separator: "\n").first.map(String.init) ?? message.kind
    }
}

#if os(macOS)
/// 읽는 화면에 초점이 있으면 글쇠로 넘긴다. 칸 안에서만 쓴다.
private struct ReaderKeys: ViewModifier {
    let active: Bool
    let scroll: ReaderScroll
    let focused: FocusState<Bool>.Binding
    @Environment(FileReaderStage.self) private var stage: FileReaderStage?

    func body(content: Content) -> some View {
        if active {
            content
                .focusable()
                .focusEffectDisabled()
                .focused(focused)
                .onKeyPress(.upArrow) { move(.line(-1)) }
                .onKeyPress(.downArrow) { move(.line(1)) }
                .onKeyPress(.pageUp) { move(.page(-1)) }
                .onKeyPress(.pageDown) { move(.page(1)) }
                .onKeyPress(.home) { move(.top) }
                .onKeyPress(.end) { move(.bottom) }
                .onKeyPress(keys: [.space]) { press in move(.page(press.modifiers.contains(.shift) ? -1 : 1)) }
                .onChange(of: stage?.takesFocus, initial: true) { _, take in
                    guard take == true else { return }
                    stage?.takesFocus = false
                    CEMotion.afterDrawing { focused.wrappedValue = true }
                }
                .onChange(of: focused.wrappedValue) { _, now in stage?.hasFocus = now }
        } else {
            content
        }
    }
    private func move(_ step: ReaderScroll.Step) -> KeyPress.Result { scroll.move(step); return .handled }
}
#endif

/// Web .fl-kind: 11.5/600 label on a 6pt rounded fill, about 19 tall; artifacts are violet.
struct KindTag: View {
    let kind: String
    var body: some View {
        // 깔끔: 상자 없이 작성자·시각과 같은 글줄로.
        if CE.borderless {
            Text(fileKindName(kind)).font(isMac ? .ceSystem(size: 13) : CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
        } else {
        Text(fileKindName(kind))
            .font(isMac ? .ceSystem(size: 11.5, weight: .semibold) : .caption2.weight(.semibold))
            .foregroundStyle(kind == "artifact" ? CE.onSelection : CE.ink)
            .padding(.horizontal, 7)
            .frame(minHeight: 19)
            .background(kind == "artifact" ? CE.violet.opacity(0.45) : CE.wash.opacity(0.1), in: RoundedRectangle(cornerRadius: CERadius.r(6), style: .continuous))
            .fixedSize()
        }
    }
}

/// 0.2.10: 아티팩트와 같은 판의 원본(file 도구 original). '원본' 이름표(이전 판 줄과 같은 글꼴) 아래 이름 · 크기 칩.
private struct OriginalFiles: View {
    let items: [Attachment]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("원본").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
            ChipFlow(spacing: 8) {
                ForEach(items) { AttachmentChip(attachment: $0) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

/// 읽는 칸 머리의 올린 때.
private struct FileTimeLabel: View {
    let createdAt: String
    let font: Font
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible

    var body: some View {
        // 문서 전체를 다시 그리지 않고 이 글자만 시각을 따른다.
        let _ = followRelativeTimes(store, visible: tabVisible)
        let text = fileTime(createdAt)
        if !text.isEmpty {
            Text(text).font(font).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(1)
                .help(parseISODate(createdAt).map(koDateTime) ?? "")
                .layoutProbe("file.meta.time")
        }
    }
}

/// When a file was posted (web Time / formatTime): 방금 · N분 전 · N시간 전 within six hours, then 14:20 · 어제 14:20 ·
/// 11월 4일 14:20 · 2025년 3월 2일 14:20 — the clock never drops off an older date.
/// 자료의 올린 때. 6시간 안은 '5분 전'처럼, 그 뒤는 시각. `relative: false` 는 늘 시각이다(판 목록: 몇 분 사이에 고친 판도 가르게).
func fileTime(_ iso: String, now: Date = Date(), relative: Bool = true) -> String {
    guard let date = parseISODate(iso) else { return "" }
    if relative, now.timeIntervalSince(date) < 6 * 3600 { return relativeTime(iso, now: now) }
    let calendar = Calendar.current
    let clock = koTime(date)
    if calendar.isDateInToday(date) { return clock }
    if calendar.isDateInYesterday(date) { return String(localized: "어제 \(clock)") }
    let day = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        ? appFormatted(date, ko: "M월 d일", en: "MMMd") : appFormatted(date, ko: "yyyy년 M월 d일", en: "yMMMd")
    return "\(day) \(clock)"
}
