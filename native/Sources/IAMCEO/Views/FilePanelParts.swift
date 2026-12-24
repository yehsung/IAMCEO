import SwiftUI
#if os(macOS)
import AppKit
#endif

// 자료를 오른쪽 칸에서 읽을 때 쓰는 부품: 들어오는 동안의 순서, 읽던 자리, 목록의 커서와 새 자료, 공유.

// MARK: - 들어오는 동안

extension EnvironmentValues {
    /// 읽는 칸이 다 밀려 들어오는 때. 그 뒤에 온 무거운 본문(표·웹·PDF·영상)은 이때까지 기다린다. 칸 밖이면 nil.
    @Entry var readerReady: ContinuousClock.Instant? = nil
}

enum ReaderEntrance {
    /// 칸이 밀리는 0.2초와 첫 그림. 이보다 빨리 온 본문에는 '읽는 중'을 비치지 않는다.
    static let length: Duration = .milliseconds(240)

    /// 칸이 자리 잡은 뒤 넣는다. 넣을 때는 제자리에서 나타난다. 칸 밖이면 바로 넣는다.
    @MainActor static func put(_ ready: ContinuousClock.Instant?, _ change: () -> Void) async {
        guard let ready else { change(); return }
        if ContinuousClock.now < ready {
            do { try await Task.sleep(until: ready, clock: .continuous) } catch { return }
        }
        withAnimation(CEMotion.fade) { change() }
    }
}

/// 읽는 화면의 높이는 창을 조금 움직일 때마다 바뀐다. 40 단위로만 알려 표와 그림을 그때마다 다시 놓지 않는다.
func readerViewportStep(_ height: CGFloat) -> CGFloat { (height / 40).rounded(.down) * 40 }

/// 칸의 머리와 본문이 함께 보는 것. 있으면 본문은 제 단추(복사·받기·크게 보기)를 그리지 않는다.
@MainActor @Observable final class FileReaderStage {
    /// 페이지를 크게 볼 준비가 됐다.
    var pageReady = false
    var pageEnlarged = false
    /// 글쇠로 열었으면 본문이 초점을 받는다. 눌러 열었을 때는 쓰던 입력칸에서 커서를 빼앗지 않는다.
    var takesFocus = false
    @ObservationIgnored var hasFocus = false
}

// MARK: - 읽던 자리

/// 자료마다 읽던 자리(위에서부터의 거리). 앱을 켜 둔 동안만 기억한다.
@MainActor final class ReadingPlaces {
    static let shared = ReadingPlaces()
    private let limit: Int
    private var places: [String: CGFloat] = [:]
    private var order: [String] = []
    init(limit: Int = 200) { self.limit = max(1, limit) }

    subscript(id: String) -> CGFloat? { places[id] }

    func keep(_ y: CGFloat, for id: String) {
        order.removeAll { $0 == id }
        // 맨 위는 처음 여는 것과 같다.
        guard y > 1 else { places[id] = nil; return }
        places[id] = y; order.append(id)
        while order.count > limit { places[order.removeFirst()] = nil }
    }
}

/// 돌아갈 자리. 본문이 늦게 와 아직 짧으면 갈 수 있는 데까지 가고, 닿을 때까지 기다린다.
struct ReadingReturn: Equatable {
    let target: CGFloat
    func step(document: CGFloat, viewport: CGFloat) -> (y: CGFloat, arrived: Bool) {
        let end = max(0, document - viewport)
        return (min(target, end), end >= target)
    }
}

#if os(macOS)
/// 읽는 화면을 글쇠로 넘기는 손잡이.
@MainActor final class ReaderScroll {
    weak var host: NSScrollView?
    enum Step { case line(Int), page(Int), top, bottom }

    func move(_ step: Step) {
        guard let host, let document = host.documentView else { return }
        let clip = host.contentView, end = max(0, document.frame.height - clip.bounds.height)
        let y: CGFloat = switch step {
        case .line(let count): clip.bounds.minY + CGFloat(count) * 56
        case .page(let count): clip.bounds.minY + CGFloat(count) * max(80, clip.bounds.height - 60)
        case .top: 0
        case .bottom: end
        }
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: min(max(0, y), end)))
        host.reflectScrolledClipView(clip)
    }
}

/// 읽는 화면의 스크롤 내용 뒤에 둔다. 자리를 적어 두고, 다시 열면 그 자리로 간다.
struct ReadingPlaceKeeper: NSViewRepresentable {
    let id: String
    let scroll: ReaderScroll
    func makeNSView(context: Context) -> ReadingPlaceView { ReadingPlaceView(id: id, scroll: scroll) }
    func updateNSView(_ view: ReadingPlaceView, context: Context) {}
    static func dismantleNSView(_ view: ReadingPlaceView, coordinator: ()) { view.detach() }
}

private final class ReadingPlaceTokens {
    var all: [NSObjectProtocol] = []
    func clear() { all.forEach { NotificationCenter.default.removeObserver($0) }; all = [] }
    deinit { all.forEach { NotificationCenter.default.removeObserver($0) } }
}

final class ReadingPlaceView: NSView {
    private let id: String
    private let handle: ReaderScroll
    private weak var host: NSScrollView?
    private let tokens = ReadingPlaceTokens()
    private var going: ReadingReturn?
    private var giveUp: ContinuousClock.Instant?
    private var moving = false

    init(id: String, scroll: ReaderScroll) {
        self.id = id; self.handle = scroll
        super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if window == nil { detach() } else { attach() } }

    func detach() { tokens.clear(); host = nil; going = nil }

    private func attach() {
        guard let found = enclosingScrollView, found !== host, let document = found.documentView else { return }
        tokens.clear()
        host = found; handle.host = found
        going = ReadingPlaces.shared[id].map(ReadingReturn.init)
        giveUp = ContinuousClock.now + .seconds(10)
        let clip = found.contentView
        clip.postsBoundsChangedNotifications = true
        document.postsFrameChangedNotifications = true
        let center = NotificationCenter.default
        tokens.all = [
            center.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: nil) { [weak self] _ in
                MainActor.assumeIsolated { self?.scrolled() }
            },
            center.addObserver(forName: NSView.frameDidChangeNotification, object: document, queue: nil) { [weak self] _ in
                MainActor.assumeIsolated { self?.goBack() }
            },
            // 사람이 먼저 넘기면 되돌리지 않는다.
            center.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: found, queue: nil) { [weak self] _ in
                MainActor.assumeIsolated { self?.going = nil }
            },
        ]
        goBack()
    }

    private func scrolled() {
        guard !moving, let host else { return }
        if going != nil {
            guard NSApp.currentEvent?.type == .scrollWheel else { return }
            going = nil
        }
        ReadingPlaces.shared.keep(host.contentView.bounds.minY, for: id)
    }

    private func goBack() {
        guard let going, !moving, let host, let document = host.documentView else { return }
        guard let giveUp, ContinuousClock.now < giveUp else { self.going = nil; return }
        let clip = host.contentView
        guard clip.bounds.height > 0 else { return }
        let (y, arrived) = going.step(document: document.frame.height, viewport: clip.bounds.height)
        moving = true
        if abs(clip.bounds.minY - y) > 0.5 {
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: y))
            host.reflectScrolledClipView(clip)
        }
        moving = false
        if arrived { self.going = nil }
    }
}
#endif

// MARK: - 목록

/// 목록의 커서. ↑↓ 는 커서만 옮기고 자료를 열지 않는다.
@MainActor @Observable final class FileListCursor {
    var id: String?
    /// 글쇠나 다른 화면에서 옮겼으면 그 줄이 보이게 한다. 누른 줄은 이미 보이므로 밀지 않는다.
    @ObservationIgnored var follows = false

    func go(to next: String?) { follows = true; id = next }

    nonisolated static func step(_ delta: Int, from current: String?, in ids: [String]) -> String? {
        guard !ids.isEmpty else { return nil }
        guard let current, let index = ids.firstIndex(of: current) else { return delta < 0 ? ids.last : ids.first }
        return ids[min(max(index + delta, 0), ids.count - 1)]
    }
}

/// 목록을 내려 보거나 그 위에 마우스가 있을 때 새로 온 자료는 잠깐 붙들어 둔다. 보던 줄이 밀리지 않는다.
struct FileListHold: Equatable {
    private(set) var ids = Set<String>()
    private var known = Set<String>()
    private var project: String?

    mutating func update(_ files: [FileDoc], holding: Bool) {
        let next = Set(files.map(\.id))
        // 다른 프로젝트로 옮겼으면 처음부터 센다.
        if let now = files.first?.projectId, now != project { ids = []; known = []; project = now }
        if holding, !known.isEmpty {
            // 보던 자료의 새 버전은 붙들지 않는다(옛 줄이 이미 빠져 자료가 없는 것처럼 보인다).
            for file in files where !known.contains(file.id) && !(file.replaces.map(known.contains) ?? false) { ids.insert(file.id) }
        }
        ids.formIntersection(next)
        known = next
    }
    mutating func release() { ids = [] }
    func rows(_ files: [FileDoc]) -> [FileDoc] { ids.isEmpty ? files : files.filter { !ids.contains($0.id) } }
}

/// 목록을 보고 있는가. 바뀌어도 화면을 다시 그리지 않는다.
@MainActor final class FileListAttention {
    var hovering = false
    var scrolled = false
    var holding: Bool { hovering || scrolled }
}

// MARK: - 관련 글

/// 이 자료를 실은 글(최근 셋). 글 목록이 그대로면 다시 훑지 않는다.
@MainActor final class FileRelatedMessages {
    private var id: String?
    private var source: [Message] = []
    private var found: [Message] = []
    private(set) var builds = 0

    func of(_ id: String, in messages: [Message]) -> [Message] {
        // 같은 배열이면 견주는 값도 들지 않는다.
        if self.id == id, source == messages { return found }
        self.id = id; source = messages; builds += 1
        found = Array(messages.filter { $0.fileIds.contains(id) }.suffix(3).reversed())
        return found
    }
}

// MARK: - 내보내기

@MainActor enum FileExport {
    /// 공유하거나 미리 볼 파일. 미리 보기에서는 페이지를 실행하지 않고 원문 글로 보인다.
    static func resource(_ file: FileDoc, store: AppStore, api: APIClient, preview: Bool = false) async throws -> FileResource {
        let full = store.isArchive && !file.body.isEmpty ? file : try await store.fileBody(id: file.id)
        if full.kind == "artifact" {
            return try FileResource(api: api, data: Data(try await FileResources.artifact(full.id, api: api).utf8), name: full.title + (preview ? ".html.txt" : ".html"))
        }
        if full.body.isEmpty || full.kind != "document", let first = full.attachments.first { return try await FileResources.attachment(first, api: api) }
        return try FileResource(api: api, data: Data(full.body.utf8), name: full.title + ".txt")
    }
}

/// 문서를 글로 내보낼 때의 모양.
enum FileDocumentText {
    static func title(_ file: FileDoc) -> String { file.title.isEmpty ? String(localized: "제목 없는 자료") : file.title }
    static func available(_ file: FileDoc) -> Bool { file.kind == "document" && !file.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Markdown `body` without a leading `# heading` that only repeats the reader title above it.
    static func body(_ file: FileDoc) -> String {
        let body = file.body
        let title = file.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, let start = body.firstIndex(where: { !$0.isWhitespace }), body[start...].hasPrefix("# ") else { return body }
        let lineEnd = body[start...].firstIndex(where: \.isNewline) ?? body.endIndex
        guard body[start..<lineEnd].dropFirst(2).trimmingCharacters(in: .whitespaces) == title else { return body }
        return String(body[lineEnd...].drop(while: \.isWhitespace))
    }
    /// The whole document as written: its title as the heading, then the text (the body already repeats the title
    /// when it starts with it).
    static func whole(_ file: FileDoc) -> String { body(file) == file.body && !file.body.hasPrefix("# ") ? "# \(title(file))\n\n\(file.body)" : file.body }
    static func fileName(_ file: FileDoc) -> String {
        let cleaned = title(file).components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>")).joined(separator: " ")
        return String(cleaned.prefix(80)).trimmingCharacters(in: .whitespaces) + ".md"
    }
}

#if os(macOS)
/// 공유 목록을 이 자리에서 바로 연다(따로 뜨는 창 없이).
struct ShareAnchor: NSViewRepresentable {
    @Binding var resource: FileResource?
    /// 고른 앱이 읽는 동안 파일이 지워지지 않게 다음 공유까지 들고 있는다.
    @MainActor private static var held: FileResource?

    @MainActor final class Coordinator { var opening = false }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> NSView { NSView() }
    func updateNSView(_ view: NSView, context: Context) {
        let coordinator = context.coordinator
        guard let resource, !coordinator.opening else { return }
        coordinator.opening = true
        Self.held = resource
        Task { @MainActor in
            self.resource = nil
            coordinator.opening = false
            guard view.window != nil else { return }
            NSSharingServicePicker(items: [resource.url]).show(relativeTo: view.bounds, of: view, preferredEdge: .minY)
        }
    }
}

/// 큰 창의 크기. 화면이 작으면 그 안에 맞춘다.
@MainActor enum FileSheetSize {
    static var ideal: CGSize {
        let visible = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1440, height: 900)
        return CGSize(width: min(1180, visible.width - 80), height: min(840, visible.height - 60))
    }
    /// 글은 읽기 좋은 폭까지만, 표와 그림은 넓게.
    static func width(_ kind: String) -> CGFloat { ["table", "image", "pdf", "video", "code"].contains(kind) ? ideal.width : min(960, ideal.width) }
}
#endif
