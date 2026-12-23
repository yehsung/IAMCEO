import SwiftUI
import SwiftTerm

struct TerminalGridLayout: Equatable {
    let fontSize: CGFloat
    let width: CGFloat
    let height: CGFloat
    static func grid(platform: TerminalPlatform, mode: TerminalStreamMode, cols: Int, rows: Int,
                     viewport: CGSize, cellWidth: CGFloat, cellHeight: CGFloat) -> (cols: Int, rows: Int) {
        if platform.usesCoreGrid(mode: mode) { return (max(1, cols), max(1, rows)) }
        return control(viewport: viewport, cellWidth: cellWidth, cellHeight: cellHeight)
    }
    static func control(viewport: CGSize, cellWidth: CGFloat, cellHeight: CGFloat) -> (cols: Int, rows: Int) {
        (max(40, min(320, Int(viewport.width / max(1, cellWidth)))),
         max(10, min(200, Int(viewport.height / max(1, cellHeight)))))
    }
    static func observe(cols: Int, rows: Int, viewportWidth: CGFloat, baseFont: CGFloat, minimumFont: CGFloat,
                        cellWidth: CGFloat, cellHeight: CGFloat) -> Self {
        let naturalWidth = CGFloat(max(1, cols)) * cellWidth
        let scale = max(minimumFont / baseFont, min(1, max(1, viewportWidth) / max(1, naturalWidth)))
        return Self(fontSize: baseFont * scale, width: naturalWidth * scale, height: CGFloat(max(1, rows)) * cellHeight * scale)
    }
}

/// SwiftTerm owns VT parsing, selection, accessibility and (on iOS) the input accessory.
struct LiveTerminalSurface: View {
    @Environment(AppStore.self) private var store
    let client: TerminalStreamClient
    let mode: TerminalStreamMode
    let cols: Int
    let rows: Int
    var onPendingInput: (Data) -> Void
    var onSize: (Int, Int) -> Void
    @Binding var following: Bool
    var onRequestInput: (Data) -> Void
    /// iPhone: 입력을 시작할 때 키보드를 올리는가(지난 내용을 보려고 시작했으면 올리지 않는다).
    var raisesKeyboard = true
    /// iPhone: 지난 줄이 없는 화면(대체 화면을 쓰는 CLI)을 보기만 하면서 맨 위보다 더 끌어내렸다.
    var onPullPastTop: () -> Void = {}
    var body: some View {
        #if os(macOS)
        TerminalRepresentable(client: client, mode: mode, cols: cols, rows: rows, following: $following,
                              onPendingInput: onPendingInput, onSize: onSize, onRequestInput: onRequestInput,
                              persistReadingZoom: !store.isDemo)
        #else
        TerminalRepresentable(client: client, mode: mode, cols: cols, rows: rows, following: $following,
                              onPendingInput: onPendingInput, onSize: onSize, onRequestInput: onRequestInput,
                              persistReadingZoom: !store.isDemo, raisesKeyboard: raisesKeyboard, onPullPastTop: onPullPastTop)
        #endif
    }
}

@MainActor
final class TerminalSurfaceCoordinator: NSObject, @preconcurrency TerminalViewDelegate {
    var parent: TerminalRepresentable
    let outputID = UUID()
    weak var host: TerminalSurfaceHost?
    private var reportedSize: [Int] = []
    private var generation: UUID
    var mode: TerminalStreamMode {
        if case let .live(mode, _, _) = parent.client.state { return mode }
        return parent.mode
    }
    init(_ parent: TerminalRepresentable) { self.parent = parent; generation = parent.client.outputGeneration }
    func synchronizeOutput() {
        guard generation != parent.client.outputGeneration else { return }
        generation = parent.client.outputGeneration
        host?.resetForGeneration()
    }
    func scheduleOutputReset() {
        guard generation != parent.client.outputGeneration else { return }
        // SwiftUI update callbacks must not mutate the following binding.
        Task { [weak self] in self?.synchronizeOutput() }
    }
    func activity() {
        #if os(macOS)
        parent.client.activity(windowIsKey: host?.window?.isKeyWindow == true)
        #endif
    }
    func sizeChanged(source: SwiftTerm.TerminalView, newCols: Int, newRows: Int) {
        guard mode == .control, TerminalPlatform.current.controlSizePolicy == .fit else { return }
        reportSize(cols: newCols, rows: newRows)
        parent.client.resize(cols: newCols, rows: newRows)
    }
    func send(source: SwiftTerm.TerminalView, data: ArraySlice<UInt8>) {
        guard host?.feeding != true else { return } // VT device reports never claim human control.
        activity()
        guard mode == .control else { parent.onRequestInput(Data(data)); return }
        #if os(iOS)
        host?.personTyped()
        #endif
        if case .live(mode: .control, cols: _, rows: _) = parent.client.state { parent.client.send(Data(data)) }
        else if TerminalPlatform.current.buffersStartingInput { parent.onPendingInput(Data(data)) }
    }
    func setTerminalTitle(source: SwiftTerm.TerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: SwiftTerm.TerminalView, directory: String?) {}
    #if os(iOS)
    // SwiftTerm 1.18 only provides a default link handler on macOS.
    func requestOpenLink(source: SwiftTerm.TerminalView, link: String, params: [String: String]) {}
    #endif
    func rangeChanged(source: SwiftTerm.TerminalView, startY: Int, endY: Int) {
        if parent.following { host?.followCursor() }
    }
    func scrolled(source: SwiftTerm.TerminalView, position: Double) {
        // SwiftTerm also sends this notification from parser/display timers.
        // Only the input paths below can establish that a human scrolled.
    }
    func performUserScroll(_ action: () -> Void) {
        guard let host else { action(); return }
        let before = host.scrollLocation
        action()
        userScrolled(from: before)
    }
    func userScrolled(from before: TerminalScrollLocation) {
        guard let host, TerminalPresentation.pausesFollowing(userScroll: true, programmatic: host.programmaticScroll || host.feeding,
                                                                         layingOut: host.layingOut) else { return }
        if host.isAtBottom { parent.following = true }
        else if host.scrollLocation.isAbove(before) { stopFollowing() }
        host.userDidScroll()
    }
    func stopFollowing() { parent.following = false; host?.userDidScroll() }
    #if os(iOS)
    /// 손으로 지난 줄을 넘겼다(터미널 안쪽 스크롤, 또는 CLI 에 보낸 휠).
    func historyMoved(up: Bool) {
        guard let host else { return }
        let following = host.isAtBottom ? true : up ? false : parent.following
        if parent.following != following { parent.following = following }
        host.userDidScroll()
    }
    #endif
    func displayGrid(viewport: CGSize) -> (cols: Int, rows: Int) {
        guard let host else { return (parent.cols, parent.rows) }
        #if os(iOS)
        let terminal = host.terminal
        let dimensions = terminal.getTerminal().getDims()
        let ideal = terminal.getOptimalFrameSize().size
        #endif
        // A resize event can precede SwiftUI's representable update and its next
        // binary paint. Read the live grid here so that paint uses the new grid.
        let core: (cols: Int, rows: Int)
        if case .live = parent.client.state {
            core = parent.client.grid
        } else { core = (parent.cols, parent.rows) }
        #if os(macOS)
        let cell = host.cellSize
        return TerminalGridLayout.grid(platform: .mac, mode: mode, cols: core.cols, rows: core.rows,
            viewport: CGSize(width: max(0, viewport.width - host.terminalGutter), height: viewport.height),
            cellWidth: cell.width, cellHeight: cell.height)
        #else
        return TerminalGridLayout.grid(platform: .iPhone, mode: mode, cols: core.cols, rows: core.rows,
            viewport: host.gridViewport(viewport, row: ideal.height / CGFloat(max(1, dimensions.rows))), cellWidth: ideal.width / CGFloat(max(1, dimensions.cols)),
            cellHeight: ideal.height / CGFloat(max(1, dimensions.rows)))
        #endif
    }
    func naturalGrid(viewport: CGSize, ideal: CGSize, cols: Int, rows: Int) -> (cols: Int, rows: Int) {
        let grid = TerminalGridLayout.control(viewport: viewport, cellWidth: ideal.width / CGFloat(max(1, cols)), cellHeight: ideal.height / CGFloat(max(1, rows)))
        reportSize(cols: grid.cols, rows: grid.rows)
        return grid
    }
    private func reportSize(cols: Int, rows: Int) {
        guard reportedSize != [cols, rows] else { return }
        reportedSize = [cols, rows]
        Task { [weak self] in self?.parent.onSize(cols, rows) }
    }
}

/// The outer viewport and SwiftTerm's scrollback are independent scroll axes.
struct TerminalScrollLocation {
    let viewportY: CGFloat
    let historyRow: Int
    func isAbove(_ previous: Self) -> Bool {
        viewportY < previous.viewportY || historyRow < previous.historyRow
    }
    static func viewportY(_ offset: CGFloat, minimum: CGFloat, maximum: CGFloat) -> CGFloat {
        // Rubber-band recovery from a downward scroll is not an upward scroll.
        min(max(offset, min(minimum, maximum)), max(minimum, maximum))
    }
}

/// Preserve an absolute buffer row even when a full history recycles its oldest lines.
struct TerminalHistoryAnchor {
    private let buffer: SwiftTerm.Buffer
    private let topRow: Int
    private let trimmed: Int
    init(engine: SwiftTerm.Terminal) {
        buffer = engine.buffer
        topRow = engine.getTopVisibleRow()
        trimmed = engine.buffer.totalLinesTrimmed
    }
    func row(in engine: SwiftTerm.Terminal) -> Int? {
        guard engine.buffer === buffer, engine.buffer.totalLinesTrimmed >= trimmed else { return nil }
        return max(0, topRow - (engine.buffer.totalLinesTrimmed - trimmed))
    }
}

#if os(macOS)
/// Wrap each scroller action, including SwiftTerm's private scroller, rather than
/// treating arbitrary bounds changes as user input. Tracking may run a nested loop;
/// the user scope covers only the action, not the entire mouse-down lifetime.
@MainActor
final class TerminalScrollAction: NSObject {
    weak var coordinator: TerminalSurfaceCoordinator?
    weak var target: AnyObject?
    let action: Selector
    init(scroller: NSScroller, coordinator: TerminalSurfaceCoordinator) {
        target = scroller.target
        action = scroller.action!
        self.coordinator = coordinator
        super.init()
        scroller.target = self
        scroller.action = #selector(scroll(_:))
    }
    @objc func scroll(_ sender: NSScroller) {
        coordinator?.performUserScroll { NSApplication.shared.sendAction(action, to: target, from: sender) }
    }
}

struct TerminalRepresentable: NSViewRepresentable {
    let client: TerminalStreamClient
    let mode: TerminalStreamMode
    let cols: Int
    let rows: Int
    @Binding var following: Bool
    let onPendingInput: (Data) -> Void
    let onSize: (Int, Int) -> Void
    var onRequestInput: (Data) -> Void = { _ in }
    var persistReadingZoom = true
    func makeCoordinator() -> TerminalSurfaceCoordinator { TerminalSurfaceCoordinator(self) }
    func makeNSView(context: Context) -> TerminalSurfaceHost {
        let host = TerminalSurfaceHost(frame: .zero, coordinator: context.coordinator)
        context.coordinator.host = host
        client.attachOutput(owner: context.coordinator.outputID) { [weak host] in host?.feed($0) }
        return host
    }
    func updateNSView(_ host: TerminalSurfaceHost, context: Context) {
        let previous = context.coordinator.parent
        context.coordinator.parent = self
        context.coordinator.scheduleOutputReset()
        if previous.mode != mode || previous.cols != cols || previous.rows != rows { host.needsLayout = true }
        host.updateFollowing(following)
    }
    static func dismantleNSView(_ host: TerminalSurfaceHost, coordinator: TerminalSurfaceCoordinator) {
        host.teardown()
        coordinator.parent.client.detachOutput(owner: coordinator.outputID)
    }
}

final class TerminalCanvas: SwiftTerm.TerminalView {
    weak var surface: TerminalSurfaceHost?
    private var inputClick: Task<Void, Never>?
    private var observingPress = false
    private var dragged = false
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        inputClick?.cancel(); inputClick = nil
        observingPress = surface?.coordinator.mode == .observe && event.clickCount == 1
        dragged = false
        surface?.coordinator.activity()
        super.mouseDown(with: event)
    }
    override func mouseDragged(with event: NSEvent) {
        dragged = true; inputClick?.cancel(); inputClick = nil
        super.mouseDragged(with: event)
    }
    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        guard observingPress, !dragged, event.clickCount == 1 else { return }
        observingPress = false
        // Wait out the second press so word selection never takes a lease.
        inputClick = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(NSEvent.doubleClickInterval)) } catch { return }
            // 두 번째 누름이 잠이 끝난 뒤·실행 전에 와서 취소했으면 입력 요청을 보내지 않는다.
            guard !Task.isCancelled, let self, let surface = self.surface, surface.window != nil else { return }
            surface.coordinator.parent.onRequestInput(Data())
        }
    }
    func cancelInputClick() { inputClick?.cancel(); inputClick = nil }
    nonisolated override func send(source: SwiftTerm.Terminal, data: ArraySlice<UInt8>) {
        let bytes = Array(data)
        Task { @MainActor [weak self] in
            guard let self, self.surface?.coordinator.mode == .control else { return }
            self.terminalDelegate?.send(source: self, data: bytes[...])
        }
    }
}

final class TerminalSurfaceHost: NSScrollView {
    let coordinator: TerminalSurfaceCoordinator
    let terminal: TerminalCanvas
    var feeding = false
    var programmaticScroll = false
    private(set) var layingOut = false
    private var layoutKey: [CGFloat] = []
    private var inputMonitor: Any?
    private var scrollActions: [TerminalScrollAction] = []
    private var liveScrollObservers: [NSObjectProtocol] = []
    private var liveScrollY: CGFloat?
    private var pendingBytes: [Data] = []
    private var pausedAnchor: TerminalHistoryAnchor?
    private var followTask: Task<Void, Never>?
    private let canvas = TerminalDocumentCanvas()
    private var fixedGrid: [Int] = []
    private var wasFollowing = true
    init(frame: CGRect, coordinator: TerminalSurfaceCoordinator) {
        self.coordinator = coordinator
        var options = TerminalOptions.default
        options.cols = coordinator.parent.cols; options.rows = coordinator.parent.rows
        options.scrollback = 5000
        terminal = TerminalCanvas(frame: CGRect(x: 0, y: 0, width: 800, height: 500), font: Self.font(13), options: options)
        super.init(frame: frame)
        drawsBackground = true; backgroundColor = NSColor(red: 11/255, green: 9/255, blue: 24/255, alpha: 1)
        hasVerticalScroller = true; hasHorizontalScroller = true; autohidesScrollers = true
        terminal.nativeBackgroundColor = backgroundColor
        terminal.nativeForegroundColor = NSColor(TerminalColors.ink); terminal.caretColor = NSColor(TerminalColors.caret)
        terminal.terminalDelegate = coordinator; terminal.surface = self
        canvas.wantsLayer = true
        canvas.addSubview(terminal); documentView = canvas
        let scrollers = [verticalScroller].compactMap { $0 } + terminal.subviews.compactMap { $0 as? NSScroller }
        scrollActions = scrollers.filter { $0.action != nil }.map { TerminalScrollAction(scroller: $0, coordinator: coordinator) }
        // AppKit may apply wheel momentum after scrollWheel(with:) has returned.
        liveScrollObservers = [NSScrollView.willStartLiveScrollNotification, NSScrollView.didLiveScrollNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: self, queue: .main) { [weak self] notification in
                let didScroll = notification.name == NSScrollView.didLiveScrollNotification
                MainActor.assumeIsolated {
                    guard let self else { return }
                    let current = self.scrollLocation
                    if didScroll, let y = self.liveScrollY {
                        self.coordinator.userScrolled(from: TerminalScrollLocation(viewportY: y, historyRow: current.historyRow))
                    }
                    self.liveScrollY = current.viewportY
                }
            }
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    static func font(_ size: CGFloat) -> NSFont {
        NSFont(name: "SFMono-Regular", size: size) ?? NSFont(name: "Menlo-Regular", size: size)
            ?? .monospacedSystemFont(ofSize: size, weight: .regular)
    }
    var terminalGutter: CGFloat {
        guard let scroller = terminal.subviews.compactMap({ $0 as? NSScroller }).first, !scroller.isHidden else { return 0 }
        return NSScroller.scrollerWidth(for: .regular, scrollerStyle: scroller.scrollerStyle)
    }
    var cellSize: CGSize {
        let dims = terminal.getTerminal().getDims(), ideal = terminal.getOptimalFrameSize().size
        return CGSize(width: (ideal.width - terminalGutter) / CGFloat(max(1, dims.cols)),
                      height: ideal.height / CGFloat(max(1, dims.rows)))
    }
    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        updateBackingScale()
    }
    private func updateBackingScale() {
        guard let scale = window?.backingScaleFactor else { return }
        Self.applyBackingScale(to: canvas, scale: scale)
    }
    static func applyBackingScale(to view: NSView, scale: CGFloat) {
        view.layer?.contentsScale = scale
        view.needsDisplay = true
        view.subviews.forEach { applyBackingScale(to: $0, scale: scale) }
    }
    func teardown() {
        followTask?.cancel(); followTask = nil; terminal.cancelInputClick()
        if let inputMonitor { NSEvent.removeMonitor(inputMonitor); self.inputMonitor = nil }
        liveScrollObservers.forEach(NotificationCenter.default.removeObserver)
        liveScrollObservers.removeAll()
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let inputMonitor { NSEvent.removeMonitor(inputMonitor); self.inputMonitor = nil }
        if window != nil {
            updateBackingScale()
            window?.makeFirstResponder(terminal)
            inputMonitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] event in
                guard let self, event.window === self.window else { return event }
                if [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(event.type) {
                    self.coordinator.activity()
                    return event
                }
                if event.type == .keyDown {
                    self.coordinator.activity()
                    guard self.coordinator.mode == .observe, self.window?.firstResponder === self.terminal,
                          let key = event.charactersIgnoringModifiers?.unicodeScalars.first,
                          [NSPageUpFunctionKey, NSPageDownFunctionKey].contains(Int(key.value)) else { return event }
                    self.handleObservedKey(event)
                } else {
                    guard self.bounds.contains(self.convert(event.locationInWindow, from: nil)) else { return event }
                    self.coordinator.activity()
                    self.handleUserWheel(event)
                }
                return nil
            }
        }
    }
    override func layout() {
        super.layout()
        guard !layingOut, contentSize.width > 0 else { return }
        layingOut = true
        defer {
            layingOut = false
            let bytes = pendingBytes; pendingBytes.removeAll()
            bytes.forEach(feed)
        }
        updateMouseReporting()
        let cell = cellSize
        _ = coordinator.naturalGrid(viewport: CGSize(width: max(0, contentSize.width - terminalGutter), height: contentSize.height),
            ideal: cell, cols: 1, rows: 1)
        let grid = coordinator.displayGrid(viewport: contentSize)
        let key = [contentSize.width, contentSize.height, CGFloat(grid.cols), CGFloat(grid.rows), coordinator.mode == .control ? 1 : 0]
        guard key != layoutKey else { return }; layoutKey = key
        if fixedGrid != [grid.cols, grid.rows] {
            TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
            terminal.setFrameSize(terminal.getOptimalFrameSize().size)
            TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
            fixedGrid = [grid.cols, grid.rows]
        }
        let ideal = terminal.getOptimalFrameSize().size
        if coordinator.mode == .control {
            // Actual 13pt cells, with identical frame/bounds: no scale transform.
            canvas.setFrameSize(ideal); canvas.setBoundsSize(ideal)
        } else {
            let fit = TerminalGridLayout.observe(cols: grid.cols, rows: grid.rows, viewportWidth: contentSize.width,
                baseFont: 13, minimumFont: 8, cellWidth: ideal.width / CGFloat(grid.cols), cellHeight: ideal.height / CGFloat(grid.rows))
            canvas.setFrameSize(CGSize(width: fit.width, height: fit.height)); canvas.setBoundsSize(ideal)
        }
        updateBackingScale()
    }

    func handleObservedKey(_ event: NSEvent) {
        // SwiftTerm's keyDown/doCommand methods are public, but not open.
        coordinator.performUserScroll { terminal.keyDown(with: event) }
    }
    func handleUserWheel(_ event: NSEvent) {
        updateMouseReporting()
        let clip = contentView
        let canMoveOuter = event.scrollingDeltaY > 0
            ? scrollLocation.viewportY > clip.documentRect.minY
            : scrollLocation.viewportY < max(clip.documentRect.minY, clip.documentRect.maxY - clip.bounds.height)
        if !terminal.allowMouseReporting, !terminal.getTerminal().isCurrentBufferAlternate, canMoveOuter {
            scrollWheel(with: event)
        } else {
            coordinator.performUserScroll { terminal.scrollWheel(with: event) }
        }
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func scrollWheel(with event: NSEvent) {
        coordinator.performUserScroll { super.scrollWheel(with: event) }
    }
    var scrollLocation: TerminalScrollLocation {
        let clip = contentView
        return TerminalScrollLocation(viewportY: TerminalScrollLocation.viewportY(clip.bounds.minY,
            minimum: clip.documentRect.minY, maximum: max(clip.documentRect.minY, clip.documentRect.maxY - clip.bounds.height)),
            historyRow: terminal.getTerminal().getTopVisibleRow())
    }
    func updateMouseReporting() {
        terminal.allowMouseReporting = coordinator.mode == .control && terminal.getTerminal().mouseMode != .off
    }
    func updateFollowing(_ following: Bool) {
        defer { wasFollowing = following }
        if following && !wasFollowing { followCursor() }
    }
    func userDidScroll() {
        pausedAnchor = coordinator.parent.following ? nil : TerminalHistoryAnchor(engine: terminal.getTerminal())
        wasFollowing = coordinator.parent.following
    }
    func resetForGeneration() {
        followTask?.cancel(); followTask = nil; pendingBytes.removeAll()
        feeding = true
        terminal.selectNone()
        terminal.getTerminal().resetToInitialState()
        let grid = coordinator.parent.client.grid
        TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
        fixedGrid.removeAll(); layoutKey.removeAll()
        pausedAnchor = nil; coordinator.parent.following = true; wasFollowing = true
        feeding = false
        contentView.scroll(to: .zero); reflectScrolledClipView(contentView)
        needsLayout = true
        updateMouseReporting()
    }
    var isAtBottom: Bool {
        let bottom = max(contentView.documentRect.minY, contentView.documentRect.maxY - contentView.bounds.height)
        return (!terminal.canScroll || terminal.scrollPosition >= 1) && scrollLocation.viewportY >= bottom - 1
    }
    func feed(_ data: Data) {
        coordinator.synchronizeOutput()
        let client = coordinator.parent.client
        if case .live = client.state, fixedGrid != [client.grid.cols, client.grid.rows] { needsLayout = true }
        layoutSubtreeIfNeeded()
        guard contentSize.width > 0, !layoutKey.isEmpty else { pendingBytes.append(data); return }
        if !coordinator.parent.following, pausedAnchor == nil {
            pausedAnchor = TerminalHistoryAnchor(engine: terminal.getTerminal())
        }
        feeding = true
        updateMouseReporting()
        terminal.feed(byteArray: Array(data)[...])
        updateMouseReporting()
        restorePausedHistory()
        feeding = false
        scheduleFollow()
    }
    private func restorePausedHistory() {
        guard !terminal.getTerminal().synchronizedOutputActive else { return }
        if !coordinator.parent.following, let anchor = pausedAnchor,
           let row = anchor.row(in: terminal.getTerminal()) {
            terminal.scrollTo(row: row)
        }
        // A discarded anchor leaves the status-row action available to resume.
        pausedAnchor = nil
    }
    private func scheduleFollow() {
        guard followTask == nil else { return }
        followTask = Task { [weak self] in
            // Coalesce feeds, and wait for synchronized output's end or timeout.
            repeat {
                try? await Task.sleep(for: .milliseconds(20))
                guard !Task.isCancelled, let self else { return }
                if self.terminal.getTerminal().synchronizedOutputActive { continue }
                self.feeding = true
                self.restorePausedHistory()
                self.feeding = false
                self.followTask = nil
                if self.coordinator.parent.following { self.followCursor() }
                return
            } while true
        }
    }
    func followCursor() {
        guard !feeding, !terminal.getTerminal().synchronizedOutputActive else { return }
        pausedAnchor = nil
        programmaticScroll = true
        defer { programmaticScroll = false }
        terminal.scroll(toPosition: 1)
        // feed() updates the parser before SwiftTerm's display timer moves the
        // caret view. scroll(toPosition:) also skips that update at the bottom.
        // Use the current parser row so an immediate follow reaches the cursor.
        let engine = terminal.getTerminal()
        let cellHeight = terminal.getOptimalFrameSize().height / CGFloat(max(1, engine.rows))
        var caret = terminal.caretFrame
        caret.origin.y = terminal.bounds.height - CGFloat(engine.getCursorLocation().y + 1) * cellHeight
        caret.size.height = cellHeight
        terminal.scrollToVisible(caret.insetBy(dx: 0, dy: -6))
    }
}
#else
struct TerminalRepresentable: UIViewRepresentable {
    let client: TerminalStreamClient
    let mode: TerminalStreamMode
    let cols: Int
    let rows: Int
    @Binding var following: Bool
    let onPendingInput: (Data) -> Void
    let onSize: (Int, Int) -> Void
    var onRequestInput: (Data) -> Void = { _ in }
    var persistReadingZoom = true
    var raisesKeyboard = true
    var onPullPastTop: () -> Void = {}
    func makeCoordinator() -> TerminalSurfaceCoordinator { TerminalSurfaceCoordinator(self) }
    func makeUIView(context: Context) -> TerminalSurfaceHost {
        let host = TerminalSurfaceHost(frame: .zero, coordinator: context.coordinator)
        context.coordinator.host = host
        client.attachOutput(owner: context.coordinator.outputID) { [weak host] in host?.feed($0) }
        return host
    }
    func updateUIView(_ host: TerminalSurfaceHost, context: Context) {
        let previous = context.coordinator.parent
        context.coordinator.parent = self
        context.coordinator.scheduleOutputReset()
        if previous.mode != mode || previous.cols != cols || previous.rows != rows {
            // 키보드는 입력을 시작하는 순간에만 올린다. 크기가 바뀌거나 다시 붙을 때마다 올리면, 내려 둔 키보드가 다시 화면을 가린다.
            host.updateInputMode(raiseKeyboard: previous.mode != mode && raisesKeyboard)
            if previous.mode == .control, mode == .observe { _ = host.terminal.resignFirstResponder() }
            host.setNeedsLayout()
        }
        host.updateFollowing(following)
    }
    static func dismantleUIView(_ host: TerminalSurfaceHost, coordinator: TerminalSurfaceCoordinator) {
        host.teardown()
        coordinator.parent.client.detachOutput(owner: coordinator.outputID)
    }
}

final class TerminalSurfaceHost: UIScrollView, UIScrollViewDelegate {
    let coordinator: TerminalSurfaceCoordinator
    let terminal: TerminalCanvas
    var feeding = false
    var programmaticScroll = false
    private(set) var layingOut = false
    private var layoutKey: [CGFloat] = []
    private var pendingBytes: [Data] = []
    private var pausedAnchor: TerminalHistoryAnchor?
    private var followTask: Task<Void, Never>?
    private let canvas = UIView()
    private var dragLocation: TerminalScrollLocation?
    private var heldViewport = TerminalHeldViewport()
    private var keyboardUp = false
    private var settleTask: Task<Void, Never>?
    /// 끌기를 CLI 의 휠로 보내거나(직접 입력 중), 지난 줄이 없는 화면을 더 끌어내린 것을 알아챈다(보기만).
    private let wheelPan = UIPanGestureRecognizer()
    private let wheelGate = TerminalGestureGate()
    private let historyRest = TerminalHistoryRest()
    private var wheel = TerminalWheelDrag()
    private var wheelCell = (x: 0, y: 0)
    private var coastTask: Task<Void, Never>?
    private var pull: CGFloat = 0
    /// 터미널 엔진이 보내는 글(휠·마우스·장치 응답)이나 맨 아래로 돌리는 키다. 사람이 친 글이 아니다.
    fileprivate var relaying = false
    /// 지금 닿은 손가락이 미끄러지던 화면을 멈췄다. 그 누르기는 멈춤으로만 쓴다.
    fileprivate private(set) var stoppedCoast = false
    private var fixedGrid: [Int] = []
    private var wasFollowing = true
    private var inputAccessory: UIView?
    init(frame: CGRect, coordinator: TerminalSurfaceCoordinator) {
        self.coordinator = coordinator
        var options = TerminalOptions.default
        options.cols = coordinator.parent.cols; options.rows = coordinator.parent.rows
        options.scrollback = 5000
        terminal = TerminalCanvas(frame: CGRect(x: 0, y: 0, width: 600, height: 400), font: Self.font(12), options: options)
        super.init(frame: frame)
        backgroundColor = UIColor(red: 11/255, green: 9/255, blue: 24/255, alpha: 1)
        terminal.nativeBackgroundColor = backgroundColor!
        terminal.nativeForegroundColor = UIColor(TerminalColors.ink); terminal.caretColor = UIColor(TerminalColors.caret)
        terminal.terminalDelegate = coordinator; terminal.surface = self
        // The app's key bar (separate chips, dark) instead of SwiftTerm's plain grey default.
        inputAccessory = TerminalKeyBar(terminal: terminal)
        updateInputMode()
        canvas.addSubview(terminal); addSubview(canvas); delegate = self
        // 지난 줄은 안쪽(SwiftTerm), 폰보다 큰 화면은 바깥이 넘긴다. 안쪽이 끝에 닿으면 바깥으로 넘어가게 튕김을 끈다.
        terminal.bounces = false
        terminal.delegate = historyRest
        wheelPan.maximumNumberOfTouches = 1
        wheelPan.isEnabled = false
        wheelPan.addTarget(self, action: #selector(wheelPanned))
        wheelGate.shouldBegin = { [weak self] in self?.takesPan() == true }
        wheelGate.touched = { [weak self] in self?.stopCoast() }
        wheelPan.delegate = wheelGate
        addGestureRecognizer(wheelPan)
        panGestureRecognizer.require(toFail: wheelPan)
        terminal.panGestureRecognizer.require(toFail: wheelPan)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillShow), name: UIResponder.keyboardWillShowNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardDidHide), name: UIResponder.keyboardDidHideNotification, object: nil)
        keyboardDismissMode = .interactive
        minimumZoomScale = 1; maximumZoomScale = 3
        zoomScale = coordinator.parent.persistReadingZoom
            ? TerminalReadingScale.zoom(UserDefaults.standard.double(forKey: TerminalReadingScale.preferenceKey)) : 1
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    static func font(_ size: CGFloat) -> UIFont {
        .monospacedSystemFont(ofSize: size, weight: .regular)
    }
    func teardown() {
        followTask?.cancel(); followTask = nil
        settleTask?.cancel(); settleTask = nil
        coastTask?.cancel(); coastTask = nil
    }
    @objc private func keyboardWillShow() {
        guard !keyboardUp else { return }
        keyboardUp = true
        // 쓰려고 키보드를 올렸다: 지난 내용을 보던 중이어도 입력칸으로 돌아간다.
        Task { [weak self] in
            guard let self, self.keyboardUp, self.coordinator.mode == .control, self.terminal.isFirstResponder else { return }
            self.personTyped()
        }
    }
    @objc private func keyboardDidHide() { keyboardUp = false; setNeedsLayout() }
    func updateInputMode(raiseKeyboard: Bool = true) {
        terminal.keyboardEnabled = true
        let controlling = coordinator.mode == .control
        let accessory = controlling ? inputAccessory : nil
        if terminal.inputAccessoryView !== accessory {
            terminal.inputAccessoryView = accessory
            if terminal.isFirstResponder { terminal.reloadInputViews() }
        }
        if raiseKeyboard, controlling, window != nil, !terminal.isFirstResponder { _ = terminal.becomeFirstResponder() }
    }
    /// 칸 수를 정할 화면 크기(키보드·안내 줄로 바뀌지 않는다).
    func gridViewport(_ viewport: CGSize, row: CGFloat) -> CGSize {
        heldViewport.settle(viewport, row: row, keyboardUp: keyboardUp)
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateInputMode(raiseKeyboard: coordinator.parent.raisesKeyboard)
        updateReadingDensity()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        guard !layingOut, bounds.width > 0 else { return }
        layingOut = true
        var resized = false
        defer {
            layingOut = false
            let bytes = pendingBytes; pendingBytes.removeAll()
            bytes.forEach(feed)
            // 키보드가 올라와 화면이 낮아지면 입력칸이 계속 보이게 한다.
            if resized, coordinator.parent.following { followCaret() }
        }
        let grid = coordinator.displayGrid(viewport: bounds.size)
        updateMouseReporting()
        let key = [bounds.width, bounds.height, CGFloat(grid.cols), CGFloat(grid.rows), coordinator.mode == .control ? 1 : 0]
        guard key != layoutKey else { return }; layoutKey = key; resized = true
        if coordinator.mode == .control {
            minimumZoomScale = 1; maximumZoomScale = 3
            fixedGrid = [grid.cols, grid.rows]
            TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
            let ideal = terminal.getOptimalFrameSize().size
            let size = CGSize(width: max(ideal.width, bounds.width), height: max(ideal.height, bounds.height))
            canvas.bounds = CGRect(origin: .zero, size: size)
            terminal.frame = CGRect(origin: .zero, size: ideal)
            canvas.center = CGPoint(x: size.width * zoomScale / 2, y: size.height * zoomScale / 2)
            contentSize = CGSize(width: size.width * zoomScale, height: size.height * zoomScale)
        } else {
            if fixedGrid != [grid.cols, grid.rows] {
                TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
                terminal.frame = terminal.getOptimalFrameSize()
                TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
                fixedGrid = [grid.cols, grid.rows]
            }
            let ideal = terminal.getOptimalFrameSize().size
            _ = coordinator.naturalGrid(viewport: gridViewport(bounds.size, row: ideal.height / CGFloat(max(1, grid.rows))),
                                        ideal: ideal, cols: grid.cols, rows: grid.rows)
            canvas.bounds.size = ideal
            minimumZoomScale = 1; maximumZoomScale = 3
            canvas.center = CGPoint(x: ideal.width * zoomScale / 2, y: ideal.height * zoomScale / 2)
            contentSize = CGSize(width: ideal.width * zoomScale, height: ideal.height * zoomScale)
        }
    }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        if coordinator.parent.persistReadingZoom {
            UserDefaults.standard.set(TerminalReadingScale.zoom(Double(scale)), forKey: TerminalReadingScale.preferenceKey)
        }
        updateReadingDensity()
    }
    private func updateReadingDensity() {
        let density = TerminalPresentation.renderScale(zoom: zoomScale, screen: window?.screen.scale ?? UIScreen.main.scale)
        terminal.contentScaleFactor = density; terminal.layer.contentsScale = density
        terminal.setNeedsDisplay()
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { dragLocation = scrollLocation }
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView.isDragging || scrollView.isDecelerating else { return }
        defer { dragLocation = scrollLocation }
        if let before = dragLocation {
            coordinator.userScrolled(from: TerminalScrollLocation(viewportY: before.viewportY, historyRow: scrollLocation.historyRow))
        }
    }
    var scrollLocation: TerminalScrollLocation {
        TerminalScrollLocation(viewportY: TerminalScrollLocation.viewportY(contentOffset.y,
            minimum: -adjustedContentInset.top, maximum: max(-adjustedContentInset.top, contentSize.height - bounds.height + adjustedContentInset.bottom)),
            historyRow: terminal.getTerminal().getTopVisibleRow())
    }
    func updateMouseReporting() {
        let engine = terminal.getTerminal()
        terminal.allowMouseReporting = coordinator.mode == .control && engine.mouseMode != .off
        let pans = sendsWheel || lacksHistory
        if wheelPan.isEnabled != pans { wheelPan.isEnabled = pans }
        // CLI 가 스스로 넘기던 화면을 닫았으면 올려 본 줄 수도 없던 일이다.
        if !sendsWheel, wheel.above > 0 { resetWheel(); coordinator.historyMoved(up: false) }
    }
    /// 직접 입력 중이고, CLI 가 대체 화면에서 마우스를 받는다: 지난 내용은 CLI 만 갖고 있고 휠로 넘긴다.
    private var sendsWheel: Bool {
        let engine = terminal.getTerminal()
        return coordinator.mode == .control && engine.isCurrentBufferAlternate && engine.mouseMode != .off
    }
    /// 보기만 하는 중이고, 화면에 지난 줄이 없다.
    private var lacksHistory: Bool { coordinator.mode == .observe && terminal.getTerminal().isCurrentBufferAlternate }
    private var outerTop: CGFloat { -adjustedContentInset.top }
    /// 바깥 화면을 끝까지 넘긴 뒤에만 가져온다(겹친 스크롤처럼). 가로 끌기와 확대한 화면 옮기기는 바깥에 맡긴다.
    private func takesPan() -> Bool {
        let velocity = wheelPan.velocity(in: self)
        guard abs(velocity.y) > abs(velocity.x) else { return false }
        if velocity.y > 0 { return contentOffset.y <= outerTop + 1 }
        return sendsWheel && wheel.above > 0
    }
    @objc private func wheelPanned(_ pan: UIPanGestureRecognizer) {
        let distance = pan.translation(in: self).y / max(zoomScale, 0.1)
        pan.setTranslation(.zero, in: self)
        guard sendsWheel else {
            if pan.state == .began { pull = 0 }
            let before = pull; pull += distance
            if before < 32, pull >= 32, lacksHistory { coordinator.parent.onPullPastTop() }
            return
        }
        switch pan.state {
        case .began:
            coastTask?.cancel(); wheel.begin()
            let point = pan.location(in: terminal), dims = terminal.getTerminal().getDims(), cell = cellSize
            wheelCell = (min(max(0, Int(point.x / cell.width)), dims.cols - 1), min(max(0, Int(point.y / cell.height)), dims.rows - 1))
            sendWheel(distance)
        case .changed: sendWheel(distance)
        case .ended: coast(velocity: pan.velocity(in: self).y / max(zoomScale, 0.1))
        default: break
        }
    }
    /// 글이나 키를 보냈다. 지난 내용을 보던 중이면 입력칸이 보이는 자리로 돌아간다(그 글을 보내기 전에).
    func personTyped() {
        guard !relaying, !coordinator.parent.following else { return }
        coordinator.parent.following = true
        updateFollowing(true)
    }
    /// 미끄러지는 중에 손가락이 닿으면 그 자리에서 멈춘다(UIScrollView 처럼).
    private func stopCoast() {
        stoppedCoast = coastTask != nil
        coastTask?.cancel(); coastTask = nil
    }
    /// VoiceOver 의 세 손가락 넘기기. SwiftTerm 의 것은 끄는 중이 아니라서 따라가기를 멈추지 못해 다음 출력에 되돌아갔고, 전체 화면 CLI 에서는 아무것도 하지 않았다.
    func turnPage(up: Bool) -> Bool {
        let engine = terminal.getTerminal(), page = max(1, engine.rows - 2)
        let outerBottom = max(outerTop, contentSize.height - bounds.height + adjustedContentInset.bottom)
        func outer() -> Bool {
            let y = min(max(outerTop, contentOffset.y + (up ? -1 : 1) * bounds.height * 0.9), outerBottom)
            guard abs(y - contentOffset.y) > 1 else { return false }
            programmaticScroll = true
            setContentOffset(CGPoint(x: contentOffset.x, y: y), animated: false)
            programmaticScroll = false
            return true
        }
        var moved = up && outer()
        if !moved, sendsWheel, up || wheel.above > 0 {
            coastTask?.cancel(); coastTask = nil
            wheelCell = (engine.cols / 2, engine.rows / 2)
            wheel.begin(); sendWheel((up ? 1 : -1) * (CGFloat(page) + 0.5) * cellSize.height); wheel.begin()
            moved = true
        } else if !moved, up, lacksHistory {
            coordinator.parent.onPullPastTop()
            return true
        } else if !moved, terminal.canScroll, up || terminal.scrollPosition < 1 {
            let top = engine.getTopVisibleRow()
            programmaticScroll = true
            terminal.scrollTo(row: max(0, top + (up ? -page : page)))
            programmaticScroll = false
            moved = engine.getTopVisibleRow() != top
        }
        if !moved, !up { moved = outer() }
        guard moved else { return false }
        coordinator.historyMoved(up: up)
        UIAccessibility.post(notification: .pageScrolled, argument: nil)
        return true
    }
    private func sendWheel(_ distance: CGFloat) {
        let lines = wheel.lines(moved: distance, row: cellSize.height)
        // CLI 가 맨 위에서 멈춘 것은 알 수 없어 올려 본 줄을 더 셌을 수 있다. 내릴 때 바깥 화면도 함께 내려 입력칸이 바로 보이게 한다.
        if distance < 0 {
            let bottom = max(outerTop, contentSize.height - bounds.height + adjustedContentInset.bottom)
            let y = min(bottom, contentOffset.y - distance * zoomScale)
            if y > contentOffset.y {
                programmaticScroll = true
                setContentOffset(CGPoint(x: contentOffset.x, y: y), animated: false)
                programmaticScroll = false
            }
        }
        guard lines != 0 else { return }
        turnWheel(lines)
        coordinator.parent.client.cliScrolledUp = wheel.above > 0
        coordinator.historyMoved(up: lines > 0)
    }
    private func turnWheel(_ lines: Int) {
        let engine = terminal.getTerminal()
        let flags = engine.encodeButton(button: lines > 0 ? 4 : 5, release: false, shift: false, meta: false, control: false)
        for _ in 0..<abs(lines) { engine.sendEvent(buttonFlags: flags, x: wheelCell.x, y: wheelCell.y) }
    }
    private func coast(velocity: CGFloat) {
        coastTask?.cancel()
        coastTask = Task { [weak self] in
            defer { if !Task.isCancelled { self?.coastTask = nil } }
            var velocity = velocity
            while let step = TerminalWheelDrag.coast(velocity: velocity, seconds: 0.016) {
                try? await Task.sleep(for: .milliseconds(16))
                guard !Task.isCancelled, let self, self.sendsWheel else { return }
                self.sendWheel(step.distance)
                if velocity < 0, self.wheel.above == 0 { return }
                velocity = step.velocity
            }
        }
    }
    private func resetWheel() {
        coastTask?.cancel(); coastTask = nil
        wheel.reset(); coordinator.parent.client.cliScrolledUp = false
    }
    private func returnCLIToBottom() {
        guard wheel.above > 0 else { return }
        let lines = wheel.returnLines
        resetWheel()
        guard sendsWheel else { return }
        turnWheel(-lines)
        relaying = true
        terminal.send(Array(TerminalWheelDrag.jumpToBottom))
        relaying = false
    }
    var cellSize: CGSize {
        let dims = terminal.getTerminal().getDims(), ideal = terminal.getOptimalFrameSize().size
        return CGSize(width: ideal.width / CGFloat(max(1, dims.cols)), height: ideal.height / CGFloat(max(1, dims.rows)))
    }
    /// 안쪽 지난 줄이 움직였다. 사람이 끌 때만 따라가기를 멈추거나 잇는다.
    func historyMoved(from old: CGFloat) {
        guard !feeding, !programmaticScroll, !layingOut,
              terminal.isTracking || terminal.isDragging || terminal.isDecelerating else { return }
        // SwiftTerm 1.18 은 손을 뗀 뒤 미끄러지는 동안 보는 줄을 기억하지 않는다. 그대로 두면 멈춘 뒤 새 출력이 올 때
        // 손을 뗀 자리로 되돌아간다. 미끄러지는 줄을 직접 알린다.
        let height = cellSize.height, limit = terminal.contentSize.height - terminal.bounds.height
        if !terminal.isTracking, height > 0, terminal.contentOffset.y < limit - height {
            let row = Int(((terminal.contentOffset.y + 0.5) / height).rounded(.down))
            if row != terminal.getTerminal().getTopVisibleRow() {
                programmaticScroll = true
                terminal.scrollTo(row: max(0, row), notifyAccessibility: false)
                programmaticScroll = false
            }
        }
        coordinator.historyMoved(up: terminal.contentOffset.y < old)
    }
    func updateFollowing(_ following: Bool) {
        defer { wasFollowing = following }
        if following && !wasFollowing { returnCLIToBottom(); followCursor() }
    }
    func userDidScroll() {
        pausedAnchor = coordinator.parent.following ? nil : TerminalHistoryAnchor(engine: terminal.getTerminal())
        wasFollowing = coordinator.parent.following
    }
    func resetForGeneration() {
        followTask?.cancel(); followTask = nil; pendingBytes.removeAll()
        feeding = true
        terminal.selectNone()
        terminal.getTerminal().resetToInitialState()
        let grid = coordinator.parent.client.grid
        TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
        // 같은 크기로 다시 붙으면 보던 자리를 그대로 둔다(맨 위로 튀었다가 내려오지 않게).
        if fixedGrid != [grid.cols, grid.rows] { setContentOffset(CGPoint(x: -adjustedContentInset.left, y: outerTop), animated: false) }
        fixedGrid.removeAll(); layoutKey.removeAll()
        if coordinator.mode != .control { resetWheel() }
        let following = wheel.above == 0
        pausedAnchor = nil; coordinator.parent.following = following; wasFollowing = following
        feeding = false
        setNeedsLayout()
    }
    var isAtBottom: Bool {
        guard wheel.above == 0, !terminal.canScroll || terminal.scrollPosition >= 1 else { return false }
        let place = followPlace
        return TerminalFollow.isAtEnd(offset: place.offset, viewport: place.viewport, content: contentSize.height,
                                      caretBottom: place.caretBottom, row: place.row)
    }
    /// 커서 줄은 그리기 전의 파서 값으로 본다. 터미널이 맨 아래를 보일 때 화면 줄 번호가 곧 틀 안의 줄이다.
    private var followPlace: (offset: CGFloat, viewport: CGFloat, caretBottom: CGFloat, row: CGFloat) {
        let row = cellSize.height * zoomScale
        return (contentOffset.y - outerTop, bounds.height - adjustedContentInset.top - adjustedContentInset.bottom,
                CGFloat(terminal.getTerminal().getCursorLocation().y + 1) * row, row)
    }
    func feed(_ data: Data) {
        coordinator.synchronizeOutput()
        if case .live = coordinator.parent.client.state {
            let grid = coordinator.parent.client.grid
            if fixedGrid != [grid.cols, grid.rows] { setNeedsLayout() }
        }
        layoutIfNeeded()
        guard bounds.width > 0, !layoutKey.isEmpty else { pendingBytes.append(data); return }
        if !coordinator.parent.following, pausedAnchor == nil {
            pausedAnchor = TerminalHistoryAnchor(engine: terminal.getTerminal())
        }
        feeding = true
        updateMouseReporting()
        terminal.feed(byteArray: Array(data)[...])
        updateMouseReporting()
        restorePausedHistory()
        feeding = false
        scheduleFollow()
    }
    private func restorePausedHistory() {
        guard !terminal.getTerminal().synchronizedOutputActive else { return }
        // 같은 줄이면 건드리지 않는다: scrollTo 는 줄 사이에 멈춘 만큼을 지워 화면이 한 번 튄다.
        if !coordinator.parent.following, let anchor = pausedAnchor,
           let row = anchor.row(in: terminal.getTerminal()), row != terminal.getTerminal().getTopVisibleRow() {
            terminal.scrollTo(row: row)
        }
        // A discarded anchor leaves the status-row action available to resume.
        pausedAnchor = nil
    }
    private func scheduleFollow() {
        guard followTask == nil else { return }
        followTask = Task { [weak self] in
            // Coalesce feeds, and wait for synchronized output's end or timeout.
            repeat {
                try? await Task.sleep(for: .milliseconds(20))
                guard !Task.isCancelled, let self else { return }
                if self.terminal.getTerminal().synchronizedOutputActive { continue }
                self.feeding = true
                self.restorePausedHistory()
                self.feeding = false
                self.followTask = nil
                if self.coordinator.parent.following { self.followCursor() }
                return
            } while true
        }
    }
    func followCursor() {
        guard !feeding, !terminal.getTerminal().synchronizedOutputActive else { return }
        pausedAnchor = nil
        programmaticScroll = true
        terminal.scroll(toPosition: 1)
        programmaticScroll = false
        followCaret()
    }
    private func followCaret(settled: Bool = false) {
        // 손으로 옮기거나 확대하는 중에는 끼어들지 않는다. 다음 출력 때 따라간다.
        guard !isTracking, !isDragging, !isDecelerating, !isZooming, !terminal.isTracking else { return }
        let place = followPlace
        let step = TerminalFollow.step(offset: place.offset, viewport: place.viewport, content: contentSize.height,
                                       caretBottom: place.caretBottom, row: place.row)
        switch step {
        case .stay: settleTask?.cancel(); settleTask = nil
        case .move(let y): moveOuter(to: y)
        case .settle(let y):
            if settled { moveOuter(to: y); return }
            guard settleTask == nil else { return }
            settleTask = Task { [weak self] in
                try? await Task.sleep(for: TerminalFollow.settleDelay)
                guard !Task.isCancelled, let self else { return }
                self.settleTask = nil
                if self.coordinator.parent.following { self.followCaret(settled: true) }
            }
        }
    }
    private func moveOuter(to y: CGFloat) {
        settleTask?.cancel(); settleTask = nil
        programmaticScroll = true
        setContentOffset(CGPoint(x: contentOffset.x, y: y + outerTop), animated: false)
        programmaticScroll = false
    }
}

/// 끌기를 가져올지 묻는 곳. UIScrollView 는 자기 제스처의 delegate 를 바꿀 수 없어 따로 둔다.
private final class TerminalGestureGate: NSObject, UIGestureRecognizerDelegate {
    var shouldBegin: () -> Bool = { false }
    var touched: () -> Void = {}
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { touched(); return true }
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { shouldBegin() }
}

/// 지난 줄은 늘 줄 머리에서 멈춘다. 줄 사이에 멈추면 새 출력이 올 때 반 줄쯤 튄다.
private final class TerminalHistoryRest: NSObject, UIScrollViewDelegate {
    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        guard let terminal = scrollView as? TerminalCanvas, let height = terminal.surface?.cellSize.height, height > 0 else { return }
        let limit = scrollView.contentSize.height - scrollView.bounds.height
        let y = targetContentOffset.pointee.y
        guard y > 0, y < limit - height / 2 else { return }
        targetContentOffset.pointee.y = min(limit, (y / height).rounded() * height)
    }
}

final class TerminalCanvas: SwiftTerm.TerminalView {
    weak var surface: TerminalSurfaceHost?
    var keyboardEnabled = false
    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        guard let surface else { return super.accessibilityScroll(direction) }
        switch direction {
        case .up, .left, .previous: return surface.turnPage(up: true)
        case .down, .right, .next: return surface.turnPage(up: false)
        default: return super.accessibilityScroll(direction)
        }
    }
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer is UITapGestureRecognizer, surface?.stoppedCoast == true { return false }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    override var contentOffset: CGPoint {
        didSet { if contentOffset.y != oldValue.y { surface?.historyMoved(from: oldValue.y) } }
    }
    /// SwiftTerm 은 CLI 가 마우스를 켜면 끌기를 마우스 움직임으로 보내는 제스처를 붙인다. 보기만 할 때도 그 제스처가 손가락을 먼저 가져가
    /// 바깥 화면이 움직이지 않는다. 붙이지 않고, 휠은 TerminalSurfaceHost.wheelPan 이 보낸다.
    override func mouseModeChanged(source: SwiftTerm.Terminal) {}
    override var canBecomeFirstResponder: Bool { keyboardEnabled && super.canBecomeFirstResponder }
    override func becomeFirstResponder() -> Bool { keyboardEnabled && super.becomeFirstResponder() }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        guard keyboardEnabled, let surface else { return }
        surface.coordinator.performUserScroll { super.pressesBegan(presses, with: event) }
    }
    nonisolated override func send(source: SwiftTerm.Terminal, data: ArraySlice<UInt8>) {
        let bytes = Array(data)
        Task { @MainActor [weak self] in
            guard let self, self.surface?.coordinator.mode == .control else { return }
            // 엔진이 보내는 것은 휠·마우스·장치 응답뿐이다. 사람이 친 글은 이 길로 오지 않는다.
            self.surface?.relaying = true
            self.terminalDelegate?.send(source: self, data: bytes[...])
            self.surface?.relaying = false
        }
    }
}
#endif

/// Resizes the engine without TerminalView.resize's DECSTR soft reset (SwiftTerm 1.18).
@MainActor enum TerminalRenderer {
    static func resize(_ view: SwiftTerm.TerminalView, cols: Int, rows: Int) {
        let engine = view.getTerminal()
        guard engine.cols != cols || engine.rows != rows else { return }
        engine.resize(cols: cols, rows: rows)
        view.frame.size = view.getOptimalFrameSize().size
        view.terminalDelegate?.sizeChanged(source: view, newCols: cols, newRows: rows)
    }
}
#if os(macOS)
final class TerminalDocumentCanvas: NSView {
    override var isFlipped: Bool { true }
}
#endif
