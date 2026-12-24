import SwiftUI
import QuickLook
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 자료 (web Files): wide (Mac; iPad is not supported) = a 300pt list beside the reader, both on glass plates and scrolling on
// their own; iPhone = list → pushed reader on a glass panel. Rows follow the web .fl-row: title, two lines of summary,
// kind tag · who · time, and the first picture as a thumbnail on the right. Links and the original path live in the
// reader; each kind has its own viewer (code, table, pictures, PDF, video/audio, file cards).
// Binaries always come through APIClient (Bearer header, same origin only); artifacts render in a locked-down WKWebView.

// MARK: - Kind names (shared with Home, Inbox, Chat)

/// Server FileKind → the same Korean words the web uses.
func fileKindName(_ kind: String) -> String {
    switch kind {
    case "document": String(localized: "문서")
    case "artifact": String(localized: "아티팩트")
    case "image": String(localized: "이미지")
    case "table": String(localized: "표")
    case "pdf": "PDF"
    case "code": String(localized: "코드")
    case "video": String(localized: "영상")
    case "audio": String(localized: "오디오")
    default: String(localized: "파일")
    }
}

func fileKindIcon(_ kind: String) -> String {
    switch kind {
    case "document": "doc.text"
    case "artifact": "macwindow"
    case "image": "photo"
    case "table": "tablecells"
    case "pdf": "doc.richtext"
    case "code": "chevron.left.forwardslash.chevron.right"
    case "video": "film"
    case "audio": "waveform"
    default: "doc"
    }
}

/// Filter chip order (web KIND_ORDER).
private let fileKindOrder = ["document", "artifact", "image", "table", "pdf", "code", "video", "audio", "file"]

// MARK: - Files screen

struct FilesView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceWide) private var wide
    @State private var search = ""
    @State private var kind: String?
    @State private var arrivals = FileListArrivalState()
    @State private var searchResults: [FileSearchResult]?
    @State private var searchingBodies = false
    @State private var searchError: String?
    @State private var listPreview: URL?
    @State private var listPreviewResource: FileResource?
    @State private var listSharing: FileResource?
    @State private var listActionError: String?
    @State private var host: FileHostConnection?
    /// 0.2.10 창 묶음: 링크로 연 자료가 목록에 없을 때 판 묶음 받기. 마친 열쇠(chainKey)와 실패 까닭, '다시 시도' 횟수.
    @State private var chainSettled: String?
    @State private var chainFailure: String?
    @State private var chainRetry = 0
    @FocusState private var searchFocused: Bool
    #if os(macOS)
    /// The list takes ↑/↓ once a row was clicked (Mail-style paging through the reader).
    @FocusState private var listFocused: Bool
    #endif

    /// 0.2.10: 목록 계산(정렬·옛 판 빼기·종류·보일 목록)은 입력이 바뀔 때만 한 번 한다(FileListModel). 예전에는 그릴 때마다 여러 번,
    /// 종류를 골랐으면 목록 줄마다 다시 해서 자료 수의 제곱으로 느려졌다(5천 개에 한 번 그리는 데 수 초).
    @State private var listCache = FileListCache()
    private var model: FileListModel {
        listCache.model(store: ObjectIdentifier(store), revision: store.filesRevision, files: store.files, kind: kind, query: query, results: searchResults)
    }
    /// Newest first: server order desc, then creation time desc.
    private var allFiles: [FileDoc] { model.all }
    /// 0.2.7: 목록에는 최신 판만. 옛 판은 최신 판의 '이전 판'으로, 보고·결재의 링크로는 그대로 열린다(allFiles).
    private var listedFiles: [FileDoc] { model.listed }
    /// A kind filter whose files disappeared falls back to 전체.
    private var activeKind: String? { model.activeKind }
    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var shown: [FileDoc] { model.shown }
    private var kindCounts: [String: Int] { model.kindCounts }
    /// Kinds present, in chip order; unknown future kinds go last.
    private var presentKinds: [String] { model.presentKinds }
    /// Filtering by kind only helps when there are two kinds to tell apart (web rule).
    private var showsChips: Bool { presentKinds.count >= 2 }
    /// The web has no search. It appears once the list is long enough to need one, and stays while it holds text.
    private var showsSearch: Bool { true }
    /// A linked file opens regardless of the filter; with nothing linked the first visible file is shown.
    private var selectedFile: FileDoc? {
        // 0.2.10 창 묶음에서 빠진 옛 판(보고·결재의 링크)은 받아 둔 것으로 연다(아래 task 가 받는다).
        if let id = router.fileID { return model.byID[id] ?? store.extraFiles[id] }
        return shown.first
    }
    /// 판 묶음을 다시 받을 때를 가르는 열쇠: 연 자료, 자료 목록, 연결(같은 서버로 다시 붙으면 다시 본다), '다시 시도'.
    private var chainKey: String {
        "\(router.fileID ?? ""):\(store.filesRevision):\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? ""):\(chainRetry)"
    }
    private var openDecisionsByFile: [String: Int] {
        var counts: [String: Int] = [:]
        for decision in store.decisions where decision.status == "open" {
            if let fileId = decision.fileId { counts[fileId, default: 0] += 1 }
        }
        return counts
    }

    var body: some View {
        @Bindable var router = router
        Group {
            if !store.hasState {
                placeholder
            } else if store.files.isEmpty {
                emptyLibrary
            } else if wide {
                desk
            } else {
                phoneList
            }
        }
        // A search or kind typed in one project must not hide the next project's files.
        .onChange(of: store.selectedProjectID) { _, _ in
            search = ""; kind = nil; searchResults = nil; arrivals = FileListArrivalState()
            listPreview = nil; listPreviewResource = nil
        }
        .onChange(of: model.listedIDs, initial: true) { _, ids in
            arrivals.update(ids)
            if wide { router.fileID = FileLinks.pinnedSelection(current: router.fileID, visibleIDs: shown.map(\.id)) }
        }
        .task(id: "\(store.selectedProjectID ?? ""):\(store.isArchive):\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? ""):\(query):\(model.allIDsKey)") { await searchBodies() }
        // 0.2.10: 링크로 연 자료가 목록에 없으면(창 묶음에서 빠진 옛 판) 그 판 묶음을 받는다. 받는 동안·받지 못했을 때는 읽기 칸이 알린다.
        .task(id: chainKey) {
            let key = chainKey
            var failure: String?
            if let id = router.fileID, model.byID[id] == nil, store.extraFiles[id] == nil { failure = await store.loadFileChain(id: id) }
            guard !Task.isCancelled else { return }
            chainFailure = failure
            chainSettled = key
        }
        .task(id: store.api.map(ObjectIdentifier.init)) {
            listPreview = nil; listPreviewResource = nil
            host = await FileHostConnection.current(store.api)
        }
        .quickLookPreview($listPreview)
        .closesForNotification { listPreview = nil }
        .modifier(ResourceSharing(resource: $listSharing))
        .alert("자료를 열 수 없습니다", isPresented: Binding(get: { listActionError != nil }, set: { if !$0 { listActionError = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(listActionError ?? "") }
        #if os(macOS)
        .background {
            Button("자료 검색") { searchFocused = true }
                .keyboardShortcut("f", modifiers: .command).disabled(router.destination != .files).hidden()
        }
        #endif
        #if os(iOS)
        .navigationDestination(item: wide ? .constant(nil) : $router.fileID) { id in FileDetailScreen(fileID: id).ceStatusStrips() }
        #endif
    }

    #if os(iOS)
    /// Shared phone-stack destination; the reader itself is in FileReaderView.swift.
    static func phoneDetail(fileID: String) -> some View {
        FileDetailScreen(fileID: fileID).ceStatusStrips()
    }
    #endif

    // MARK: States

    private var placeholder: some View {
        ScrollView {
            Group {
                if store.isLoading {
                    EmptyTile(loading: true, title: String(localized: "자료를 불러오는 중입니다"))
                } else {
                    EmptyTile(icon: "folder", title: String(localized: "열린 프로젝트가 없습니다"), detail: String(localized: "연결과 프로젝트를 확인한 뒤 다시 동기화하세요."))
                }
            }
            .ceContentColumn()
        }
    }

    private var emptyLibrary: some View {
        ScrollView {
            #if os(iOS)
            // iPhone: 끌어다 놓는 상자처럼 보이는 판 없이, 시스템의 빈 화면을 가운데에.
            PhoneEmpty(icon: "folder", title: String(localized: "아직 자료가 없어요"), detail: String(localized: "팀이 만든 자료가 여기에 모여요"))
                .containerRelativeFrame(.vertical) { height, _ in height * 0.9 }
            #else
            EmptyTile(icon: "folder", title: String(localized: "아직 올린 자료가 없습니다"), detail: String(localized: "팀원이 자료를 올리면 여기에 모입니다."))
                .ceContentColumn()
            #endif
        }
        #if os(iOS)
        .refreshable { await store.refresh() }
        #endif
    }

    // MARK: Wide: 300pt list + reader

    /// Web .shell__column around .fl--desk: 24 at the sides inside a 1180 cap (1480 while an artifact is open, so only
    /// the reader grows), and the panels stop well clear of the docked composer.
    private var desk: some View {
        HStack(alignment: .top, spacing: 12) {
            listPane.frame(width: 300)
            readerPane
        }
        .padding(.horizontal, isMac ? 24 : CESpace.l)
        .frame(maxWidth: selectedFile?.kind == "artifact" ? 1480 : 1180)
        .padding(.top, CESpace.m)
        .padding(.bottom, isMac ? 24 : CESpace.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private var listPane: some View {
        let selectedID = selectedFile?.id
        let counts = openDecisionsByFile
        return Plate(padding: 0) {
            VStack(spacing: 0) {
                if showsSearch || showsChips {
                    // web .fl-chips: 10 at the top and sides, 4 below; the list's own 6 makes the gap to the first row.
                    VStack(alignment: .leading, spacing: CESpace.s) {
                        if showsSearch { searchField }
                        if showsChips {
                            kindChips
                        }
                    }
                    .padding(.horizontal, 10).padding(.top, 10).padding(.bottom, 4)
                }
                if !arrivals.unseen.isEmpty {
                    Button("새 자료 \(arrivals.unseen.count)") { arrivals.acknowledge() }
                        .buttonStyle(.plain).font(CEFont.meta).padding(8)
                }
                searchStatus
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(shown) { file in
                                let selected = file.id == selectedID
                                Button {
                                    router.fileID = file.id
                                    #if os(macOS)
                                    listFocused = true
                                    #endif
                                } label: {
                                    FileRow(file: file, openDecisions: counts[file.id] ?? 0, selected: selected, searchResult: model.resultsByID[file.id])
                                }
                                // web .fl-row: radius 15, hover white .06, the selected row is the rail's violet drop.
                                .buttonStyle(RowButtonStyle(selected: selected, radius: CERadius.r(15)))
                                .contextMenu { fileMenu(file) }
                                .id(file.id)
                            }
                        }
                        .padding(6)
                        if shown.isEmpty { noMatch.padding(.horizontal, CESpace.m) }
                    }
                    .onAppear { if let id = router.fileID { proxy.scrollTo(id, anchor: .center) } }
                    .onChange(of: router.fileID) { _, id in
                        if let id { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id) } }
                    }
                    #if os(macOS)
                    .focusable()
                    .focusEffectDisabled()
                    .focused($listFocused)
                    .onKeyPress(.upArrow) { step(-1) }
                    .onKeyPress(.downArrow) { step(1) }
                    .onKeyPress(.space) {
                        guard let file = selectedFile else { return .ignored }
                        Task { await quickLook(file) }; return .handled
                    }
                    #endif
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .clipShape(RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous))
    }

    #if os(macOS)
    /// ↑/↓ in the focused list: the previous or next visible file (the list scrolls to it through `router.fileID`).
    private func step(_ delta: Int) -> KeyPress.Result {
        let ids = shown.map(\.id)
        guard !ids.isEmpty else { return .ignored }
        let current = selectedFile.flatMap { file in ids.firstIndex(of: file.id) }
        let next = current.map { min(max($0 + delta, 0), ids.count - 1) } ?? 0
        if next != current { router.fileID = ids[next] }
        return .handled
    }
    #endif

    private var readerPane: some View {
        Plate(padding: 0) {
            Group {
                if let file = selectedFile {
                    FileReader(file: file)
                } else {
                    // Nothing to read: a quiet note in the middle of the pane, not a line stuck in its corner.
                    Group {
                        if router.fileID != nil {
                            // 0.2.10 창 묶음에서 빠진 옛 판: 받는 동안은 '불러오는 중', 받지 못하면 까닭과 '다시 시도'(iPhone 자료 화면과 같다).
                            MissingFilePlaceholder(loading: store.stateWindow != nil && chainSettled != chainKey,
                                                   failure: chainFailure, framed: false) { chainRetry &+= 1 }
                        } else {
                            EmptyTile(icon: "doc.text.magnifyingglass", title: String(localized: "고른 자료가 없습니다"), detail: String(localized: "왼쪽 목록에서 자료를 고르세요."), framed: false)
                        }
                    }
                    .frame(maxWidth: 360)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .clipShape(RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous))
    }

    // MARK: iPhone: list, reader is pushed

    private var phoneList: some View {
        let counts = openDecisionsByFile
        return ScrollView {
            VStack(alignment: .leading, spacing: CESpace.m) {
                if showsSearch { searchField }
                if showsChips { kindChips }
                searchStatus
                if shown.isEmpty {
                    #if os(iOS)
                    PhoneEmpty(icon: "magnifyingglass", title: String(localized: "맞는 자료가 없습니다"), detail: String(localized: "검색어나 종류를 바꿔 보세요."))
                        .padding(.top, 48)
                    #else
                    noMatch
                    #endif
                } else {
                    Plate(padding: 0) {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(shown.enumerated()), id: \.element.id) { index, file in
                                if index > 0 { RowDivider(inset: 14) }
                                Button { router.showFile(file.id) } label: {
                                    FileRow(file: file, openDecisions: counts[file.id] ?? 0, chevron: true, searchResult: model.resultsByID[file.id])
                                }
                                .buttonStyle(RowButtonStyle(radius: CERadius.r(0)))
                            }
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous))
                }
            }
            .ceContentColumn(top: CESpace.s)
        }
        #if os(iOS)
        .refreshable { await store.refresh() }
        #endif
    }

    // MARK: Pieces

    /// Web .input (the shared field: 44 tall, 15pt, accent ring while typing).
    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink3)
            TextField("제목·요약·작성자·본문 검색", text: $search)
                .focused($searchFocused)
                .autocorrectionDisabled()
            if !search.isEmpty {
                Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(CE.ink3) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("검색 지우기")
            }
        }
        .ceField(focused: searchFocused)
    }

    /// Phone: one horizontally scrolling line (web behaviour); a second row would push the files down.
    private var kindChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) { chipButtons }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("종류로 거르기")
    }

    @ViewBuilder private var chipButtons: some View {
        let counts = kindCounts
        // 0.2.7: 목록처럼 최신 판만 센다(옛 판은 최신 판의 '이전 판'에 있다).
        chip(nil, title: String(localized: "전체"), count: listedFiles.count)
        ForEach(presentKinds, id: \.self) { value in
            chip(value, title: fileKindName(value), count: counts[value] ?? 0)
        }
    }

    /// Web .fl-chip: quiet capsule that lightens on hover; the chosen one is a violet drop with white text.
    private func chip(_ value: String?, title: String, count: Int) -> some View {
        let on = activeKind == value
        return Button { kind = value } label: {
            HStack(spacing: 5) {
                Text(title)
                Text("\(count)").monospacedDigit().opacity(0.85)
            }
        }
        .buttonStyle(FilterChipStyle(on: on))
        .accessibilityLabel("\(title) \(count)개")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    @ViewBuilder private var searchStatus: some View {
        if searchingBodies { ViewerNote(text: String(localized: "본문에서도 찾는 중입니다"), loading: true) }
        if let searchError { ViewerNote(text: searchError, bad: true) }
    }

    private func searchBodies() async {
        searchResults = nil; searchError = nil
        guard !query.isEmpty, let api = store.api, let project = store.selectedProjectID else { searchingBodies = false; return }
        let term = query, archived = store.isArchive
        searchingBodies = true
        defer { if !Task.isCancelled, query == term, store.stillCurrent(api, project: project, archived: archived) { searchingBodies = false } }
        do {
            try await Task.sleep(for: .milliseconds(200))
            let results = try await api.searchFilesWithFallback(projectID: project, query: term, files: allFiles, archived: archived)
            guard !Task.isCancelled, query == term, store.stillCurrent(api, project: project, archived: archived) else { return }
            searchResults = results
        } catch {
            guard !Task.isCancelled, query == term, store.stillCurrent(api, project: project, archived: archived) else { return }
            searchError = friendlyLoadError(error, what: "자료", verb: "검색하지")
        }
    }

    @ViewBuilder private func fileMenu(_ file: FileDoc) -> some View {
        Button("열기") { router.showFile(file.id) }
        #if os(macOS)
        if let path = file.path, host?.localURL(path, current: store.api) != nil {
            Button("Finder에서 보기") { Task { await reveal(path: path, projectID: file.projectId) } }
        }
        #endif
        if let path = file.path { Button("경로 복사") { copyToPasteboard(path) } }
        Button("공유") { Task { await share(file) } }
    }

    #if os(macOS)
    private func reveal(path: String, projectID: String) async {
        guard let host, store.stillCurrent(host.api) else { return }
        do {
            guard let url = try await host.validatedURL(path: path, projectID: projectID),
                  store.stillCurrent(host.api, project: projectID) else { return }
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } catch { listActionError = friendlyLoadError(error, what: "원본", verb: "읽지") }
    }
    #endif

    private func share(_ file: FileDoc) async {
        guard let api = store.api else { return }
        do {
            let full = store.isArchive && !file.body.isEmpty ? file : try await store.fileBody(id: file.id)
            let result: FileResource
            if full.kind == "artifact" {
                result = try FileResource(api: api, data: Data(try await FileResources.artifact(full.id, api: api).utf8), name: full.title + ".html")
            } else if full.body.isEmpty || full.kind != "document", let first = full.attachments.first { result = try await FileResources.attachment(first, api: api) }
            else { result = try FileResource(api: api, data: Data(full.body.utf8), name: full.title + ".txt") }
            guard store.stillCurrent(api, project: full.projectId) else { return }
            listSharing = result
        } catch { if store.stillCurrent(api, project: file.projectId) { listActionError = friendlyLoadError(error, what: "자료", verb: "읽지") } }
    }

    private func quickLook(_ file: FileDoc) async {
        guard let api = store.api else { return }
        do {
            let full = store.isArchive && !file.body.isEmpty ? file : try await store.fileBody(id: file.id)
            let resource: FileResource
            if full.kind == "artifact" {
                // Quick Look receives source text. Executable HTML stays inside SandboxedHTML.
                resource = try FileResource(api: api, data: Data(try await FileResources.artifact(full.id, api: api).utf8), name: full.title + ".html.txt")
            } else if full.body.isEmpty || full.kind != "document", let attachment = full.attachments.first { resource = try await FileResources.attachment(attachment, api: api) }
            else { resource = try FileResource(api: api, data: Data(full.body.utf8), name: full.title + ".txt") }
            guard store.stillCurrent(api, project: file.projectId) else { return }
            listPreviewResource = resource; listPreview = resource.url
        } catch { if store.stillCurrent(api, project: file.projectId) { listActionError = friendlyLoadError(error, what: "자료", verb: "읽지") } }
    }

    private var noMatch: some View {
        CompactEmpty(icon: "magnifyingglass", title: String(localized: "맞는 자료가 없습니다"), detail: String(localized: "검색어나 종류를 바꿔 보세요."))
    }
}

#if os(iOS)
/// 자료가 없을 때의 가운데 안내(시스템 빈 화면). 글 크기는 앱의 세 단계(제목 17, 본문 15)에 맞춘다.
private struct PhoneEmpty: View {
    let icon: String
    let title: String
    let detail: String
    var body: some View {
        ContentUnavailableView {
            Label { Text(title).font(.headline).foregroundStyle(CE.ink) } icon: { Image(systemName: icon).foregroundStyle(CE.ink3) }
        } description: {
            Text(detail).font(.subheadline).foregroundStyle(CE.ink2)
        }
    }
}
#endif

// MARK: - List row

/// Web .fl-row: title (14.5/600 at 1.35), up to two lines of summary (13 at 1.45, ink-2), then the kind tag · who ·
/// time; the first picture sits on the right as a 52pt thumbnail. An open decision that cites the file is the one
/// extra fact a row carries.
private struct FileRow: View {
    let file: FileDoc
    var openDecisions = 0
    var selected = false
    var chevron = false
    var searchResult: FileSearchResult?
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible

    private var title: String { file.title.isEmpty ? String(localized: "제목 없는 자료") : file.title }
    private var imageAttachment: Attachment? { file.attachments.first(where: \.isImage) }
    /// 깔끔: 종류도 꼬리표 대신 이 줄의 첫 낱말로 적는다.
    private var byline: String { [CE.borderless ? fileKindName(file.kind) : "", file.who, fileTime(file.createdAt)].filter { !$0.isEmpty }.joined(separator: " · ") }

    var body: some View {
        // 자료는 잘 바뀌지 않아, 목록이 다시 계산되어도 이 줄은 그대로다. 시각은 줄이 스스로 따른다.
        let _ = followRelativeTimes(store, visible: tabVisible)
        HStack(alignment: .center, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(CEFont.rowTitle).tracking(-0.15).foregroundStyle(CE.ink)
                        .lineSpacing(CELeading.spacing(14.5, 1.35))
                        .lineLimit(2).multilineTextAlignment(.leading)
                    if !file.summary.isEmpty {
                        Text(file.summary)
                            .font(CEFont.secondary).foregroundStyle(CE.ink2)
                            .lineSpacing(CELeading.secondary)
                            .lineLimit(2).multilineTextAlignment(.leading)
                    }
                    if let excerpt = searchResult?.excerpt, !excerpt.isEmpty {
                        Text(excerpt).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                    // web .fl-row__meta: wraps under the tag when the name and time do not fit beside it.
                    ChipFlow(spacing: 7, lineSpacing: 3) {
                        if !CE.borderless { KindTag(kind: file.kind) }
                        // 0.2.10: 원본(pptx·pdf 등)이 함께 든 페이지.
                        if let original = FileOriginals.label(file) { Tag(String(localized: "원본 \(original)")) }
                        Text(byline).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1)
                        if let label = searchResult?.bodyLabel { Text(label).font(CEFont.meta).foregroundStyle(CE.ink2) }
                        if openDecisions > 0 { Tag(String(localized: "결재 \(openDecisions)"), tone: .attention) }
                        // 0.2.7: 고친 판이 있는 자료(이 줄이 최신 판).
                        if let versions = file.versions, versions > 1 { Tag(String(localized: "판 \(versions)")) }
                    }
                    .padding(.top, 2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let imageAttachment { RowThumb(attachment: imageAttachment) }
            }
            if chevron {
                Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3)
            }
        }
        .padding(.horizontal, chevron ? 14 : 12)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var accessibilityText: String {
        var parts = [fileKindName(file.kind), FileOriginals.label(file).map { String(localized: "원본 \($0)") } ?? "", title, file.summary, file.who, relativeTime(file.createdAt)]
        if let searchResult { parts += [searchResult.bodyLabel ?? "", searchResult.excerpt] }
        if openDecisions > 0 { parts.append(String(localized: "결재 \(openDecisions)건 대기")) }
        if let versions = file.versions, versions > 1 { parts.append(String(localized: "판 \(versions)")) }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// Web .fl-row__thumb: the file's first picture, 52pt square, cover, on a dark well.
private struct RowThumb: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    @State private var thumb: Image?
    @State private var thumbAPI: APIClient?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous)
        shape.fill(CE.setupWell())
            .frame(width: 52, height: 52)
            .overlay {
                if let thumb, thumbAPI === store.api {
                    thumb.resizable().scaledToFill()
                } else {
                    Image(systemName: "photo").font(.ceSystem(size: 15)).foregroundStyle(CE.ink3)
                }
            }
            .clipShape(shape)
            .task(id: attachment.id + String(describing: store.api.map(ObjectIdentifier.init))) { await loadThumb() }
            .accessibilityHidden(true)
    }

    private func loadThumb() async {
        guard let api = store.api,
              let resource = try? await FileResources.attachment(attachment, api: api),
              let decoded = await PreviewImages.image(resource, maxPixel: 160) else { return }
        guard store.stillCurrent(api), !Task.isCancelled else { return }
        thumbAPI = api; thumb = Image(decorative: decoded, scale: 1)
    }
}

#if os(iOS)
/// iPhone push target. Looks the file up live so polling updates (and removals) show.
private struct FileDetailScreen: View {
    @Environment(AppStore.self) private var store
    let fileID: String
    /// 판 묶음 받기를 마친 열쇠(chainKey)와 실패 까닭, '다시 시도' 횟수. 마치기 전에는 '불러오는 중'(첫 화면에 '찾을 수 없는 자료'가 비치지 않게).
    @State private var chainSettled: String?
    @State private var chainFailure: String?
    @State private var chainRetry = 0
    /// 연결도 열쇠에 넣는다: 같은 서버로 다시 붙으면(연결 재시도) 받지 못한 판 묶음을 다시 받는다.
    private var chainKey: String {
        "\(fileID):\(store.filesRevision):\(store.api.map { String(describing: ObjectIdentifier($0)) } ?? ""):\(chainRetry)"
    }
    var body: some View {
        // 0.2.10: 창 묶음에서 빠진 옛 판(보고·결재의 링크)은 받아 둔 것으로 연다.
        let file = store.file(id: fileID)
        Group {
            if let file {
                // web .fl-panel--phone: the reader sits on a glass panel, not straight on the aurora.
                FileReader(file: file, framed: true)
            } else {
                ScrollView {
                    MissingFilePlaceholder(loading: store.stateWindow != nil && chainSettled != chainKey, failure: chainFailure) { chainRetry &+= 1 }
                        .ceContentColumn()
                }
            }
        }
        .background { AmbientBackground() }
        // The reader shows the full, selectable title itself; the bar names the kind so it is not said twice.
        .navigationTitle(file.map { fileKindName($0.kind) } ?? String(localized: "자료"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: chainKey) {
            let key = chainKey
            var failure: String?
            if store.file(id: fileID) == nil { failure = await store.loadFileChain(id: fileID) }
            guard !Task.isCancelled else { return }
            chainFailure = failure
            chainSettled = key
        }
    }
}
#endif

/// 0.2.10 창 묶음: 목록에 없는 자료(옛 판 링크)를 받는 동안·받지 못했을 때의 자리. Mac 읽기 칸과 iPhone 자료 화면이 같이 쓴다.
/// 받았는데도 이 프로젝트의 자료가 아니면 예전처럼 '찾을 수 없는 자료'.
private struct MissingFilePlaceholder: View {
    let loading: Bool
    let failure: String?
    var framed = true
    let retry: () -> Void

    var body: some View {
        if loading {
            EmptyTile(loading: true, title: String(localized: "자료를 불러오는 중입니다"), framed: framed)
        } else if let failure {
            EmptyTile(icon: "exclamationmark.triangle", title: String(localized: "자료를 열 수 없습니다"), detail: failure, framed: framed) {
                Button("다시 시도", action: retry).ceSecondaryButton()
            }
        } else {
            EmptyTile(icon: "questionmark.folder", title: String(localized: "찾을 수 없는 자료입니다"), detail: String(localized: "목록에서 다시 골라 주세요."), framed: framed)
        }
    }
}

/// Web .fl-chip: Mac 36 tall (web 44), 13.5/550, quiet capsule that lightens on hover (white .10, ink-1); the chosen
/// one is a violet drop with white text and a white .16 ring.
private struct FilterChipStyle: ButtonStyle {
    let on: Bool
    func makeBody(configuration: Configuration) -> some View { ChipBody(configuration: configuration, on: on) }
    private struct ChipBody: View {
        let configuration: ButtonStyleConfiguration
        let on: Bool
        @State private var hovering = false
        var body: some View {
            configuration.label
                .font(isMac ? .ceSystem(size: 13.5, weight: .medium) : CEFont.note.weight(.medium))
                .foregroundStyle(on ? CE.onSelection : hovering ? CE.ink : CE.ink2)
                .padding(.horizontal, 13)
                .frame(height: isMac ? 36 : 34)
                .background(on ? CE.borderless ? CE.selectionFill : CE.violet.opacity(0.42)
                                : CE.wash.opacity(configuration.isPressed ? 0.13 : hovering ? 0.10 : CE.borderless ? 0 : 0.05), in: CECapsule())
                .overlay { CECapsule().strokeBorder(CE.setupRim(on ? CE.wash.opacity(0.16) : CE.line)) }
                // iPhone: 44pt touch target around the 34pt capsule.
                .padding(.vertical, isMac ? 0 : 5)
                .contentShape(Rectangle())
                .onHover { hovering = $0 }
                .animation(.linear(duration: 0.12), value: hovering)
        }
    }
}

// MARK: - List model (0.2.10)

/// 자료 목록 계산을 한 번에: 정렬(최신 먼저), 옛 판 빼기(목록에는 최신 판만), 고른 종류(사라졌으면 전체), 보일 목록, 종류별 수.
/// FilesView 는 같은 입력이면 앞서 만든 것을 다시 쓴다(FileListCache). 결과는 예전 계산과 같다(UXFilesTests 가 견준다).
struct FileListModel {
    let all: [FileDoc]
    let listed: [FileDoc]
    let activeKind: String?
    let shown: [FileDoc]
    let kindCounts: [String: Int]
    let presentKinds: [String]
    let listedIDs: [String]
    /// 검색을 다시 할 때를 가르는 열쇠(모든 판의 id). 예전 task id 와 같은 글자다.
    let allIDsKey: String
    let byID: [String: FileDoc]
    let resultsByID: [String: FileSearchResult]

    init(files: [FileDoc], kind: String?, query: String, searchResults: [FileSearchResult]?) {
        let all = files.sorted { $0.order != $1.order ? $0.order > $1.order : $0.createdAt > $1.createdAt }
        let listed = FileVersions.listed(all)
        let active = kind.flatMap { kind in listed.contains { $0.kind == kind } ? kind : nil }
        self.all = all
        self.listed = listed
        activeKind = active
        if !query.isEmpty, let searchResults {
            shown = FileSearchPresentation(results: searchResults).files(listed, kind: active)
        } else {
            shown = listed.filter { file in (active == nil || file.kind == active) && FileLinks.matches(file, body: nil, query: query) }
        }
        let counts = listed.reduce(into: [String: Int]()) { $0[$1.kind, default: 0] += 1 }
        kindCounts = counts
        let kinds = Set(counts.keys)
        presentKinds = fileKindOrder.filter(kinds.contains) + kinds.subtracting(fileKindOrder).sorted()
        listedIDs = listed.map(\.id)
        allIDsKey = all.map(\.id).joined(separator: ",")
        byID = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        resultsByID = Dictionary((searchResults ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }
}

/// 같은 입력(자료 판 번호·종류·검색어·검색 결과)이면 앞서 만든 목록 계산을 돌려준다. 화면 상태로 들고 있는 참조라
/// 그리는 도중에 바꿔도 화면을 다시 그리게 하지 않는다(관찰하지 않는 보통 클래스).
final class FileListCache {
    private struct Key: Equatable {
        let store: ObjectIdentifier
        let revision: Int
        let kind: String?
        let query: String
        let results: [FileSearchResult]?
    }
    private var key: Key?
    private var cached: FileListModel?
    private(set) var builds = 0

    func model(store: ObjectIdentifier, revision: Int, files: @autoclosure () -> [FileDoc], kind: String?, query: String, results: [FileSearchResult]?) -> FileListModel {
        let next = Key(store: store, revision: revision, kind: kind, query: query, results: results)
        if let cached, key == next { return cached }
        let model = FileListModel(files: files(), kind: kind, query: query, searchResults: results)
        key = next; cached = model; builds += 1
        return model
    }
}
