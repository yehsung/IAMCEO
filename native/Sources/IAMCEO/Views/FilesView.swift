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
// 세 칸 화면(Mac)에서는 오른쪽 칸 안에서 목록 → 자료 → 뒤로. 목록은 지우지 않아 찾던 글과 자리가 남는다.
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
    /// 오른쪽 칸 안이면 그 칸. 아니면 옛 모양(목록과 읽는 칸이 나란히)이다.
    @Environment(\.sidePanel) private var panel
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
    @State private var cursor = FileListCursor()
    /// 글쇠로 연 자료. 읽는 화면이 초점을 받고, 뒤로 오면 목록이 돌려받는다.
    @State private var openedByKey: String?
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
            if panel != nil {
                #if os(macOS)
                panelStack
                #endif
            } else if !store.hasState {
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
            if wide, panel == nil { router.fileID = FileLinks.pinnedSelection(current: router.fileID, visibleIDs: shown.map(\.id)) }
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
            Button("자료 검색") { startSearch() }
                .keyboardShortcut("f", modifiers: .command).disabled(!router.shows(.files)).hidden()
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

    // MARK: 오른쪽 칸: 목록 → 자료 → 뒤로

    #if os(macOS)
    private var panelStack: some View {
        SidePanelStack(open: store.hasState ? router.fileID : nil) {
            panelList
        } detail: { id in
            FilePanelReader(fileID: id, file: model.byID[id] ?? store.extraFiles[id],
                            loading: store.stateWindow != nil && chainSettled != chainKey, failure: chainFailure,
                            byKey: openedByKey == id, host: host, retry: { chainRetry &+= 1 }) { hadFocus in
                openedByKey = nil
                guard hadFocus else { return }
                CEMotion.afterDrawing { listFocused = true }
            }
        }
    }

    @ViewBuilder private var panelList: some View {
        if !store.hasState {
            panelNote {
                if store.isLoading { EmptyTile(loading: true, title: String(localized: "자료를 불러오는 중입니다"), framed: false) }
                else { EmptyTile(icon: "folder", title: String(localized: "열린 프로젝트가 없습니다"), detail: String(localized: "연결과 프로젝트를 확인한 뒤 다시 동기화하세요."), framed: false) }
            }
        } else if store.files.isEmpty {
            panelNote { EmptyTile(icon: "folder", title: String(localized: "아직 올린 자료가 없습니다"), detail: String(localized: "팀원이 자료를 올리면 여기에 모입니다."), framed: false) }
        } else {
            VStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 10) {
                    searchField
                        .onSubmit { openFound() }
                        .onKeyPress(.downArrow) { leaveSearch() }
                    if showsChips { kindChips }
                    if let searchError { Text(searchError).font(CEFont.secondary).foregroundStyle(CE.danger).fixedSize(horizontal: false, vertical: true) }
                }
                .padding(.horizontal, PanelCardMetrics.edge(panel)).padding(.top, 14).padding(.bottom, CE.macClean ? 10 : 8)
                FilePanelList(files: shown, listed: listedFiles, results: model.resultsByID, openDecisions: openDecisionsByFile, filtered: !query.isEmpty || activeKind != nil,
                              searching: searchingBodies, cursor: cursor, focused: $listFocused,
                              open: { id, byKey in if byKey { openFromKeys(id) } else { openedByKey = nil; router.showFile(id) } },
                              preview: { file in Task { await quickLook(file) } },
                              clear: { search = ""; kind = nil }) { file in fileMenu(file) }
            }
        }
    }

    /// 상자 없이 칸 가운데에 두는 안내.
    private func panelNote<Note: View>(@ViewBuilder _ note: () -> Note) -> some View {
        note().frame(maxWidth: 360).padding(.horizontal, 18).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func openFromKeys(_ id: String) { openedByKey = id; cursor.go(to: id); router.showFile(id) }

    /// 검색칸에서 ↵: 커서가 있는 자료, 없으면 맨 위 자료.
    private func openFound() {
        let rows = shown
        if let file = rows.first(where: { $0.id == cursor.id }) ?? rows.first { openFromKeys(file.id) }
    }

    /// 검색칸에서 ↓: 목록으로 내려간다. 한글을 짓는 중이면 입력기가 먼저 쓴다.
    private func leaveSearch() -> KeyPress.Result {
        if let field = NSApp.keyWindow?.firstResponder as? NSTextView, field.hasMarkedText() { return .ignored }
        guard !shown.isEmpty else { return .ignored }
        cursor.go(to: shown.first?.id); listFocused = true
        return .handled
    }

    /// ⌘F. 칸에서 읽는 중이면 목록으로 돌아가 찾는다.
    private func startSearch() {
        guard panel != nil, router.fileID != nil else { searchFocused = true; return }
        openedByKey = nil
        router.tapPanel(.files)
        CEMotion.afterDrawing { searchFocused = true }
    }
    #endif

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
                        if let id { proxy.scrollTo(id) }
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
            // 칸에서는 줄을 밀지 않고 여기서만 돈다.
            if panel != nil, searchingBodies {
                ProgressView().controlSize(.small).scaleEffect(0.8).accessibilityLabel("본문에서도 찾는 중입니다")
            }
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
            let result = try await FileExport.resource(file, store: store, api: api)
            guard store.stillCurrent(api, project: file.projectId) else { return }
            listSharing = result
        } catch { if store.stillCurrent(api, project: file.projectId) { listActionError = friendlyLoadError(error, what: "자료", verb: "읽지") } }
    }

    private func quickLook(_ file: FileDoc) async {
        guard let api = store.api else { return }
        do {
            // Quick Look receives source text. Executable HTML stays inside SandboxedHTML.
            let resource = try await FileExport.resource(file, store: store, api: api, preview: true)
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
    /// 오른쪽 칸의 줄: 여백·구분선·화살표는 줄 틀(SidePanelRow)이 갖고, 요약은 한 줄.
    var inPanel = false

    private var title: String { file.title.isEmpty ? String(localized: "제목 없는 자료") : file.title }
    private var imageAttachment: Attachment? { file.attachments.first(where: \.isImage) }
    /// 깔끔: 종류도 꼬리표 대신 이 줄의 첫 낱말로 적는다.
    private var bylineHead: String { [CE.borderless ? fileKindName(file.kind) : "", file.who].filter { !$0.isEmpty }.joined(separator: " · ") }

    var body: some View {
        // 자료는 잘 바뀌지 않아, 목록이 다시 계산되어도 이 줄은 그대로다. 시각은 그 글자만 스스로 따르고, 읽어 주는 글은 1분마다 맞춘다.
        let _ = MinuteClock.shared.minute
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
                            .lineLimit(inPanel ? 1 : 2).multilineTextAlignment(.leading)
                    }
                    if let excerpt = searchResult?.excerpt, !excerpt.isEmpty {
                        Text(excerpt).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                    // web .fl-row__meta: wraps under the tag when the name and time do not fit beside it.
                    ChipFlow(spacing: 7, lineSpacing: 3) {
                        if !CE.borderless { KindTag(kind: file.kind) }
                        // 0.2.10: 원본(pptx·pdf 등)이 함께 든 페이지.
                        if let original = FileOriginals.label(file) { Tag(String(localized: "원본 \(original)")) }
                        FileByline(head: bylineHead, createdAt: file.createdAt)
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
        .padding(.horizontal, inPanel ? 0 : chevron ? 14 : 12)
        .padding(.vertical, inPanel ? 2 : 11)
        .frame(maxWidth: .infinity, minHeight: inPanel ? nil : 64, alignment: .leading)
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

/// 줄의 작성자 · 시각. 시각이 바뀌면 이 글자만 다시 그린다.
private struct FileByline: View {
    let head: String
    let createdAt: String
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    var body: some View {
        let _ = followRelativeTimes(store, visible: tabVisible)
        Text([head, fileTime(createdAt)].filter { !$0.isEmpty }.joined(separator: " · "))
            .font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1)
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
              let decoded = try? await Thumbnails.shared.image(attachment, api: api, width: .row, maxPixel: 160) else { return }
        guard store.stillCurrent(api), !Task.isCancelled else { return }
        thumbAPI = api; thumb = Image(decorative: decoded, scale: 1)
    }
}

#if os(macOS)
// MARK: - 오른쪽 칸

private let filePanelSpace = "files.panel"

/// 칸의 자료 목록. 커서와 새 자료 붙들기는 여기서만 바뀌어 찾기 칸과 종류 줄은 다시 그리지 않는다.
private struct FilePanelList<RowMenu: View>: View {
    let files: [FileDoc]
    /// 고르거나 찾기 전의 목록(최신 버전만).
    let listed: [FileDoc]
    let results: [String: FileSearchResult]
    let openDecisions: [String: Int]
    /// 찾는 중이거나 종류를 골랐다.
    let filtered: Bool
    let searching: Bool
    let cursor: FileListCursor
    let focused: FocusState<Bool>.Binding
    let open: (_ id: String, _ byKey: Bool) -> Void
    let preview: (FileDoc) -> Void
    let clear: () -> Void
    @ViewBuilder let menu: (FileDoc) -> RowMenu
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var hold = FileListHold()
    @State private var attention = FileListAttention()

    /// 고르거나 찾는 중에는 맞는 자료를 모두 보인다.
    private var rows: [FileDoc] { filtered ? files : hold.rows(files) }

    var body: some View {
        let rows = self.rows
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if CE.macClean {
                        // 목록 전체가 카드 하나로 보인다. 면은 줄마다 제 것이라 긴 목록도 보이는 줄만 칠한다.
                        let first = rows.first?.id, last = rows.last?.id
                        ForEach(rows) { file in
                            row(file).modifier(PanelListRow(place: PanelListPlace(first: file.id == first, last: file.id == last)))
                        }
                    } else {
                        ForEach(rows) { file in
                            row(file)
                        }
                    }
                }
                .padding(.horizontal, PanelCardMetrics.edge(.files)).padding(.bottom, 24)
                .onGeometryChange(for: Bool.self) { $0.frame(in: .named(filePanelSpace)).minY < -8 } action: { scrolled in
                    attention.scrolled = scrolled; releaseIfIdle()
                }
                if rows.isEmpty, !searching { noMatch }
            }
            .coordinateSpace(.named(filePanelSpace))
            .focusable()
            .focusEffectDisabled()
            .focused(focused)
            .onKeyPress(.upArrow) { step(-1) }
            .onKeyPress(.downArrow) { step(1) }
            .onKeyPress(.return) {
                guard let file = current else { return .ignored }
                open(file.id, true); return .handled
            }
            .onKeyPress(.space) {
                guard let file = current else { return .ignored }
                preview(file); return .handled
            }
            .onHover { attention.hovering = $0; releaseIfIdle() }
            .onChange(of: focused.wrappedValue) { _, now in if now, cursor.id == nil { cursor.go(to: rows.first?.id) } }
            .onChange(of: cursor.id) { _, id in
                guard cursor.follows else { return }
                cursor.follows = false
                if let id { proxy.scrollTo(id) }
            }
            // 대화나 결재에서 연 자료도, 뒤로 오면 그 줄이 보인다.
            .onChange(of: router.fileID, initial: true) { _, id in if let id, id != cursor.id, listed.contains(where: { $0.id == id }) { cursor.go(to: id) } }
            .onChange(of: store.selectedProjectID) { _, _ in cursor.id = nil }
            .onChange(of: store.filesRevision, initial: true) { _, _ in hold.update(listed, holding: attention.holding) }
            .overlay(alignment: .top) { arrivals(proxy) }
        }
    }

    private var current: FileDoc? { rows.first { $0.id == cursor.id } }

    private func row(_ file: FileDoc) -> some View {
        let selected = file.id == cursor.id
        return SidePanelRow(chevron: !CE.macClean) {
            // 누른 줄은 이미 보이니 목록을 밀지 않는다.
            cursor.follows = false; cursor.id = file.id
            open(file.id, false)
        } label: {
            let line = FileRow(file: file, openDecisions: openDecisions[file.id] ?? 0, selected: selected, searchResult: results[file.id], inPanel: true)
            if CE.macClean {
                HStack(alignment: .top, spacing: PanelCardMetrics.leadGap) {
                    Image(systemName: fileKindIcon(file.kind)).font(.ceSystem(size: 13)).foregroundStyle(CE.ink3)
                        .frame(width: PanelCardMetrics.lead, height: 20).padding(.top, 2).accessibilityHidden(true)
                    line
                }
            } else { line }
        }
        .background { if selected { FileCursorMark().padding(.horizontal, -8) } }
        .contextMenu { menu(file) }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .id(file.id)
    }

    private func step(_ delta: Int) -> KeyPress.Result {
        guard let next = FileListCursor.step(delta, from: cursor.id, in: rows.map(\.id)) else { return .ignored }
        if next != cursor.id { cursor.go(to: next) }
        return .handled
    }

    private func releaseIfIdle() {
        guard !attention.holding, !hold.ids.isEmpty else { return }
        withAnimation(CEMotion.fade) { hold.release() }
    }

    /// 붙들어 둔 새 자료. 목록 위에 얹어 줄을 밀지 않는다.
    private func arrivals(_ proxy: ScrollViewProxy) -> some View {
        ZStack {
            if !filtered, !hold.ids.isEmpty {
                Button {
                    hold.release()
                    CEMotion.afterDrawing { if let id = files.first?.id { proxy.scrollTo(id, anchor: .top) } }
                } label: { Label("새 자료 \(hold.ids.count)", systemImage: "arrow.up") }
                    .buttonStyle(ViewerButtonStyle())
                    .background { RoundedRectangle(cornerRadius: CERadius.r(11), style: .continuous).fill(CE.bg) }
                    .padding(.top, 6)
                    .transition(.opacity)
            }
        }
        .animation(CEMotion.fade, value: hold.ids.isEmpty)
    }

    private var noMatch: some View {
        EmptyTile(icon: "magnifyingglass", title: String(localized: "맞는 자료가 없습니다"), detail: String(localized: "검색어나 종류를 바꿔 보세요."), framed: false) {
            Button("검색 지우기", action: clear).ceSecondaryButton()
        }
        .padding(.horizontal, 18).padding(.top, 48).frame(maxWidth: .infinity)
    }
}

/// 커서가 있는 줄. 단색 하나로 칠한다.
private struct FileCursorMark: View {
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.row, style: .continuous)
        if CE.isStandard { shape.fill(CE.violet.opacity(0.26)) } else { ThemedSelection(shape: shape) }
    }
}

/// 칸 안에서 자료 하나를 읽는 겹: 머리(뒤로 · 제목 · 크게 보기 · 공유 · 메뉴)와 본문.
private struct FilePanelReader: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let fileID: String
    let file: FileDoc?
    let loading: Bool
    let failure: String?
    let byKey: Bool
    let host: FileHostConnection?
    let retry: () -> Void
    /// 뒤로 가기 직전. 본문에 초점이 있었는지 알린다.
    let leaving: (Bool) -> Void
    @State private var stage = FileReaderStage()
    @State private var ready = ContinuousClock.now + ReaderEntrance.length
    /// 온 칸. 나가는 동안 머리의 이름이 바뀌지 않게 들고 있는다.
    @State private var origin: SidePanel?
    @State private var enlarged = false
    @State private var sharing = false
    @State private var shared: FileResource?
    @State private var problem: String?

    private var showing: Bool { router.shows(.files) && router.fileID == fileID }

    var body: some View {
        let from = showing ? router.panelOrigins[.files] : origin
        VStack(spacing: 0) {
            SidePanelBar(back: (from ?? .files).title, title: file.map(FileDocumentText.title) ?? String(localized: "자료"), onBack: back) {
                if let file { actions(file) }
            }
            if let file {
                FileReader(file: file).environment(stage).environment(\.readerReady, ready)
            } else {
                MissingFilePlaceholder(loading: loading, failure: failure, framed: false, retry: retry)
                    .frame(maxWidth: 360).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .onAppear { if byKey { stage.takesFocus = true } }
        .onChange(of: router.panelOrigins[.files], initial: true) { _, next in if showing { origin = next } }
        .sheet(isPresented: $enlarged) { if let file { FileLargeView(file: file) } }
        .alert("자료를 열 수 없습니다", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(problem ?? "") }
    }

    private func back() { leaving(stage.hasFocus); router.leavePanelDetail() }

    // MARK: 머리의 단추

    private func actions(_ file: FileDoc) -> some View {
        HStack(spacing: 2) {
            if file.kind != "artifact" || stage.pageReady {
                Button { enlarge(file) } label: { icon("arrow.up.left.and.arrow.down.right") }
                    .help("크게 보기").accessibilityLabel("크게 보기")
            }
            Button { Task { await share(file) } } label: {
                if sharing { ProgressView().controlSize(.small).frame(width: 28, height: 28) } else { icon("square.and.arrow.up") }
            }
            .disabled(sharing || store.api == nil)
            .background { ShareAnchor(resource: $shared) }
            .help("공유").accessibilityLabel("공유")
            Menu { menu(file) } label: { icon("ellipsis") }
                .menuStyle(.button).menuIndicator(.hidden).fixedSize()
                .help("더 보기").accessibilityLabel("더 보기")
        }
        .buttonStyle(HoverFillStyle(radius: CERadius.r(8)))
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
            .frame(width: 28, height: 28).contentShape(Rectangle())
    }

    @ViewBuilder private func menu(_ file: FileDoc) -> some View {
        if let path = file.path, !path.isEmpty {
            if host?.localURL(path, current: store.api) != nil {
                Button("Finder에서 보기") { Task { await reveal(path, projectID: file.projectId) } }
            }
            Button("경로 복사") { copyToPasteboard(path) }
        }
        if file.kind == "document", store.api != nil || !file.body.isEmpty {
            Divider()
            Button("문서 전체 복사") { Task { if let full = await whole(file) { copyToPasteboard(FileDocumentText.whole(full)) } } }
            Button("받기") { Task { await save(file) } }
        }
        if store.api != nil {
            Divider()
            Button("공유") { Task { await share(file) } }
        }
    }

    private func enlarge(_ file: FileDoc) { if file.kind == "artifact" { stage.pageEnlarged = true } else { enlarged = true } }

    private func share(_ file: FileDoc) async {
        guard !sharing, let api = store.api else { return }
        sharing = true; defer { sharing = false }
        do {
            let result = try await FileExport.resource(file, store: store, api: api)
            guard store.stillCurrent(api, project: file.projectId), showing else { return }
            shared = result
        } catch { report(error, api: api, file: file) }
    }

    /// 목록의 자료에는 본문이 없을 수 있다.
    private func whole(_ file: FileDoc) async -> FileDoc? {
        if !file.body.isEmpty { return file }
        let api = store.api
        do { return try await store.fileBody(id: file.id) } catch { report(error, api: api, file: file); return nil }
    }

    private func save(_ file: FileDoc) async {
        guard let full = await whole(file) else { return }
        do { try await saveWithPanel(Data(FileDocumentText.whole(full).utf8), name: FileDocumentText.fileName(full)) }
        catch { problem = friendlyLoadError(error, what: "파일", verb: "받지") }
    }

    private func reveal(_ path: String, projectID: String) async {
        guard let host, store.stillCurrent(host.api) else { return }
        do {
            guard let url = try await host.validatedURL(path: path, projectID: projectID), store.stillCurrent(host.api, project: projectID) else { return }
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } catch { problem = friendlyLoadError(error, what: "원본", verb: "읽지") }
    }

    private func report(_ error: any Error, api: APIClient?, file: FileDoc) {
        if store.stillCurrent(api, project: file.projectId) { problem = friendlyLoadError(error, what: "자료", verb: "읽지") }
    }
}

/// 크게 보기: 같은 자료를 큰 창에서 넓게 읽는다. 뒤의 대화와 칸은 그대로 남는다.
private struct FileLargeView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router
    let file: FileDoc
    var body: some View {
        GeometryReader { proxy in
            CESheet(fileKindName(file.kind), icon: fileKindIcon(file.kind), width: proxy.size.width, scrolls: false) {
                FileReader(file: file).environment(\.sidePanel, nil)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(minWidth: FileSheetSize.width(file.kind), maxWidth: .infinity,
               minHeight: 420, idealHeight: FileSheetSize.ideal.height, maxHeight: .infinity)
        // 안의 링크로 다른 곳에 가면 닫는다.
        .onChange(of: router.navigationRevision) { _, _ in dismiss() }
    }
}
#endif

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
                .frame(minHeight: isMac ? 36 : 34).frame(height: isMac ? 36 : nil)
                .background(on ? CE.borderless ? CE.selectionFill : CE.violet.opacity(0.42)
                                : CE.wash.opacity(configuration.isPressed ? 0.13 : hovering ? 0.10 : CE.borderless ? 0 : 0.05), in: CECapsule())
                .overlay { CECapsule().strokeBorder(CE.setupRim(on ? CE.wash.opacity(0.16) : CE.line)) }
                // iPhone: 44pt touch target around the 34pt capsule.
                .padding(.vertical, isMac ? 0 : 5)
                .contentShape(Rectangle())
                .ceHover($hovering)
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
