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
    /// 보기만 하면서 전체 화면 CLI 의 지난 내용을 넘긴다.
    var reader: TerminalReader?
    var body: some View {
        #if os(macOS)
        TerminalRepresentable(client: client, mode: mode, cols: cols, rows: rows, following: $following,
                              onPendingInput: onPendingInput, onSize: onSize, onRequestInput: onRequestInput,
                              persistReadingZoom: !store.isDemo, reader: reader)
        #else
        TerminalRepresentable(client: client, mode: mode, cols: cols, rows: rows, following: $following,
                              onPendingInput: onPendingInput, onSize: onSize, onRequestInput: onRequestInput,
                              persistReadingZoom: !store.isDemo, reader: reader)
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
    private var edge = TerminalWheelEdge()
    private var edgeTask: Task<Void, Never>?
    private var edgeUp = true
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
    /// CLI 가 스스로 넘기는 화면에 휠을 보냈다(직접 입력 중이면 바로, 보기만 하면 읽기 연결로).
    /// before: 보내기 전에 올려 본 줄. CLI 가 맨 위에서 멈춘 것은 화면이 그대로인 것으로 알아챈다.
    func wheelSent(up: Bool, before: Int) {
        guard let host else { return }
        edge.sending(over: host.upperText, above: before); edgeUp = up
        checkEdge()
    }
    /// 마지막 휠이 나간 때부터 잠시 뒤에 본다. 조작권을 기다리는 동안 모은 휠은 연결이 붙은 뒤에야 나가므로 그때 다시 부른다.
    func checkEdge() {
        edgeTask?.cancel()
        edgeTask = Task { [weak self] in
            while true {
                try? await Task.sleep(for: self?.mode == .observe ? TerminalWheelEdge.readingWait : TerminalWheelEdge.wait)
                guard !Task.isCancelled, let self else { return }
                if self.mode == .observe, self.parent.reader?.phase == .opening || self.parent.reader?.phase == .closing { continue }
                break
            }
            guard let self, let host = self.host else { return }
            let above = self.edge.settle(above: host.wheelAbove, up: self.edgeUp)
            if above != host.wheelAbove {
                host.wheelAbove = above
                if host.isAtBottom { self.parent.following = true; host.userDidScroll() }
            }
            self.parent.reader?.rest(above: above)
            guard self.edge.awaitsLatePaint else { return }
            try? await Task.sleep(for: TerminalWheelEdge.lateWait)
            if !Task.isCancelled { self.edge.forgetLatePaint() }
        }
    }
    func screenPainted() {
        guard let host, host.wheelAbove > 0 || edge.awaitsLatePaint else { return }
        guard let late = edge.painted(host.upperText, above: host.wheelAbove) else { return }
        // 느린 연결이었다: 끝이 아니라 화면이 늦게 움직였다.
        host.wheelAbove = late
        stopFollowing()
        parent.reader?.rest(above: late)
    }
    func wheelEnded() { edgeTask?.cancel(); edgeTask = nil; edge.reset() }
    /// 읽기가 끝났다. returned: CLI 화면이 맨 아래로 돌아갔다. 시작하지 못했으면 보던 자리는 그대로 둔다.
    func readingEnded(returned: Bool) {
        guard let host, host.wheelAbove > 0 else { return }
        host.wheelAbove = 0; wheelEnded()
        if returned || host.isAtBottom { parent.following = true }
        if returned { host.followCursor() }
        host.userDidScroll()
    }
    #if os(iOS)
    /// 손으로 화면이나 지난 줄을 넘겼다(터미널의 지난 줄, 또는 CLI 에 보낸 휠).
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

/// 지난 줄을 비우고 다시 받는 동안 기억해 둔, 보던 줄(맨 아래에서 올라간 줄 수). 글은 여러 묶음으로 온다: 잠깐 멈추거나 오래 이어지면 다 받은 것으로 본다.
struct TerminalHistoryResume {
    let above: Int
    private var quiet: ContinuousClock.Instant
    private let limit: ContinuousClock.Instant
    static let pause: Duration = .milliseconds(150)
    static let longest: Duration = .seconds(1)
    init(above: Int, now: ContinuousClock.Instant = ContinuousClock.now) {
        self.above = max(0, above); quiet = now + Self.pause; limit = now + Self.longest
    }
    mutating func received(now: ContinuousClock.Instant = ContinuousClock.now) { quiet = now + Self.pause }
    func complete(now: ContinuousClock.Instant = ContinuousClock.now) -> Bool { now >= min(quiet, limit) }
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
    var reader: TerminalReader?
    func makeCoordinator() -> TerminalSurfaceCoordinator { TerminalSurfaceCoordinator(self) }
    func makeNSView(context: Context) -> TerminalSurfaceHost {
        let host = TerminalSurfaceHost(frame: .zero, coordinator: context.coordinator)
        context.coordinator.host = host
        client.attachOutput(owner: context.coordinator.outputID) { [weak host] in host?.feed($0) }
        reader?.onEnded = { [weak coordinator = context.coordinator] in coordinator?.readingEnded(returned: $0) }
        reader?.onHeldSent = { [weak coordinator = context.coordinator] in coordinator?.checkEdge() }
        return host
    }
    func updateNSView(_ host: TerminalSurfaceHost, context: Context) {
        let previous = context.coordinator.parent
        context.coordinator.parent = self
        context.coordinator.scheduleOutputReset()
        if previous.mode != mode || previous.cols != cols || previous.rows != rows { host.needsLayout = true }
        host.applyColors()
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
    /// 크기가 바뀌어 지난 줄을 다시 받는 동안 기억해 둔, 보던 줄.
    private var resuming: TerminalHistoryResume?
    private let canvas = TerminalDocumentCanvas()
    private var fixedGrid: [Int] = []
    private var wasFollowing = true
    private var wheel = TerminalWheelDrag()
    /// 보기만 하면서 CLI 화면을 올려 본 줄.
    var wheelAbove: Int { get { wheel.above } set { wheel.setAbove(newValue) } }
    private var colorKey = ""
    /// 터미널을 연 채 테마를 바꾸면 바탕과 글이 함께 바뀐다. CLI 가 보낸 색은 건드리지 않는다.
    func applyColors() {
        guard CE.style.key != colorKey else { return }
        colorKey = CE.style.key
        let ground = NSColor(TerminalColors.background)
        backgroundColor = ground; terminal.nativeBackgroundColor = ground
        terminal.nativeForegroundColor = NSColor(TerminalColors.ink); terminal.caretColor = NSColor(TerminalColors.caret)
    }
    init(frame: CGRect, coordinator: TerminalSurfaceCoordinator) {
        self.coordinator = coordinator
        var options = TerminalOptions.default
        options.cols = coordinator.parent.cols; options.rows = coordinator.parent.rows
        options.scrollback = 5000
        terminal = TerminalCanvas(frame: CGRect(x: 0, y: 0, width: 800, height: 500), font: Self.font(13), options: options)
        super.init(frame: frame)
        drawsBackground = true
        hasVerticalScroller = true; hasHorizontalScroller = true; autohidesScrollers = true
        applyColors()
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
        followTask?.cancel(); followTask = nil; terminal.cancelInputClick(); coordinator.wheelEnded()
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
        if terminal.getTerminal().isCurrentBufferAlternate {
            readBack((event.charactersIgnoringModifiers?.unicodeScalars.first.map { Int($0.value) } == NSPageUpFunctionKey ? 1 : -1)
                     * max(1, terminal.getTerminal().rows - 2))
            return
        }
        // SwiftTerm's keyDown/doCommand methods are public, but not open.
        coordinator.performUserScroll { terminal.keyDown(with: event) }
    }
    /// 보기만 하는 전체 화면 CLI. SwiftTerm 의 scrollWheel 에 넘기면 ↑·↓ 키를 만들어, 넘기기만 해도 조작권을 받고 CLI 에 그 키가 들어간다.
    private func observeAlternateWheel(_ event: NSEvent, canMoveOuter: Bool) {
        let dy = event.scrollingDeltaY
        if abs(event.scrollingDeltaX) > abs(dy) || (wheel.above == 0 && canMoveOuter) { scrollWheel(with: event); return }
        guard dy > 0 || wheel.above > 0 else { return }
        let height = cellSize.height
        var next = wheel
        let lines = next.lines(moved: event.hasPreciseScrollingDeltas ? dy : dy * height, row: height)
        guard lines != 0 else { wheel = next; return }
        readBack(lines, counted: next)
    }
    /// 지난 내용 쪽(+)으로 lines 줄.
    private func readBack(_ lines: Int, counted: TerminalWheelDrag? = nil) {
        guard let reader = coordinator.parent.reader, terminal.getTerminal().mouseMode != .off, lines > 0 || wheel.above > 0 else { return }
        let before = wheel.above, dims = terminal.getTerminal().getDims()
        if let counted { wheel = counted } else { wheel.setAbove(before + lines) }
        coordinator.wheelSent(up: lines > 0, before: before)
        coordinator.parent.following = isAtBottom; userDidScroll()
        reader.rest(above: wheel.above, touching: false)
        let took = reader.turn(lines, grid: (dims.cols, dims.rows))
        if took != lines { wheel.setAbove(before + took) }
    }
    func handleUserWheel(_ event: NSEvent) {
        updateMouseReporting()
        let clip = contentView
        let canMoveOuter = event.scrollingDeltaY > 0
            ? scrollLocation.viewportY > clip.documentRect.minY
            : scrollLocation.viewportY < max(clip.documentRect.minY, clip.documentRect.maxY - clip.bounds.height)
        if coordinator.mode == .observe, terminal.getTerminal().isCurrentBufferAlternate {
            observeAlternateWheel(event, canMoveOuter: canMoveOuter)
        } else if !terminal.allowMouseReporting, !terminal.getTerminal().isCurrentBufferAlternate, canMoveOuter {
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
        if following && !wasFollowing { endReading(); followCursor() }
    }
    func userDidScroll() {
        resuming = nil
        pausedAnchor = coordinator.parent.following ? nil : TerminalHistoryAnchor(engine: terminal.getTerminal())
        wasFollowing = coordinator.parent.following
    }
    /// '맨 아래로'를 눌렀다: 올려 본 CLI 화면을 돌리고 조작권을 놓는다.
    private func endReading() {
        guard wheel.above > 0 else { return }
        wheel.reset(); coordinator.wheelEnded()
        Task { [reader = coordinator.parent.reader] in await reader?.finish() }
    }
    var upperText: String { TerminalRenderer.upperText(terminal.getTerminal()) }
    func resetForGeneration() {
        followTask?.cancel(); followTask = nil; pendingBytes.removeAll()
        feeding = true; resuming = nil
        terminal.selectNone()
        terminal.getTerminal().resetToInitialState()
        let grid = coordinator.parent.client.grid
        TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
        if coordinator.parent.reader?.active != true { wheel.reset(); coordinator.wheelEnded() }
        fixedGrid.removeAll(); layoutKey.removeAll()
        let following = wheel.above == 0
        pausedAnchor = nil; coordinator.parent.following = following; wasFollowing = following
        feeding = false
        contentView.scroll(to: .zero); reflectScrolledClipView(contentView)
        needsLayout = true
        updateMouseReporting()
    }
    var isAtBottom: Bool {
        let bottom = max(contentView.documentRect.minY, contentView.documentRect.maxY - contentView.bounds.height)
        return wheel.above == 0 && (!terminal.canScroll || terminal.scrollPosition >= 1) && scrollLocation.viewportY >= bottom - 1
    }
    func feed(_ data: Data) {
        coordinator.synchronizeOutput()
        let client = coordinator.parent.client
        if case .live = client.state, fixedGrid != [client.grid.cols, client.grid.rows] { needsLayout = true }
        layoutSubtreeIfNeeded()
        guard contentSize.width > 0, !layoutKey.isEmpty else { pendingBytes.append(data); return }
        feeding = true
        if !coordinator.parent.following, data.starts(with: TerminalStreamClient.repaintPrefix) {
            // 크기가 바뀌면 서버가 지난 줄을 비우고 다시 보낸다. 비운 화면의 첫 줄을 보던 자리로 기억하지 않게, 받는 동안 맨 아래에 둔다.
            let top = terminal.getTerminal().getTopVisibleRow()
            programmaticScroll = true; terminal.scroll(toPosition: 1); programmaticScroll = false
            resuming = TerminalHistoryResume(above: resuming?.above ?? terminal.getTerminal().getTopVisibleRow() - top)
            pausedAnchor = nil
        }
        if resuming != nil { resuming?.received() }
        else if !coordinator.parent.following, pausedAnchor == nil {
            pausedAnchor = TerminalHistoryAnchor(engine: terminal.getTerminal())
        }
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
                if self.resuming?.complete() == false { continue }
                self.feeding = true
                self.restorePausedHistory()
                if let above = self.resuming?.above {
                    self.resuming = nil
                    if above > 0, !self.coordinator.parent.following { self.terminal.scrollTo(row: max(0, self.terminal.getTerminal().getTopVisibleRow() - above)) }
                }
                self.feeding = false
                self.followTask = nil
                self.coordinator.screenPainted()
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
    var reader: TerminalReader?
    func makeCoordinator() -> TerminalSurfaceCoordinator { TerminalSurfaceCoordinator(self) }
    func makeUIView(context: Context) -> TerminalSurfaceHost {
        let host = TerminalSurfaceHost(frame: .zero, coordinator: context.coordinator)
        context.coordinator.host = host
        client.attachOutput(owner: context.coordinator.outputID) { [weak host] in host?.feed($0) }
        reader?.onEnded = { [weak coordinator = context.coordinator] in coordinator?.readingEnded(returned: $0) }
        reader?.onHeldSent = { [weak coordinator = context.coordinator] in coordinator?.checkEdge() }
        return host
    }
    func updateUIView(_ host: TerminalSurfaceHost, context: Context) {
        let previous = context.coordinator.parent
        context.coordinator.parent = self
        context.coordinator.scheduleOutputReset()
        if previous.mode != mode || previous.cols != cols || previous.rows != rows {
            if previous.mode != mode {
                // 키보드는 입력을 시작하는 순간에만 올린다. 크기가 바뀌거나 다시 붙을 때마다 올리면, 내려 둔 키보드가 다시 화면을 가린다.
                // 첫 응답자와 자판은 SwiftUI 의 갱신이 끝난 뒤에 바꾼다. 도중에 바꾸면 앱이 굳을 수 있다(IOSComposerTextView.updateUIView 와 같은 까닭).
                let lowers = previous.mode == .control && mode == .observe
                DispatchQueue.main.async { [weak host, weak coordinator = context.coordinator] in
                    guard let host, coordinator?.parent.mode == mode else { return }
                    host.updateInputMode()
                    if lowers { _ = host.terminal.resignFirstResponder() }
                }
            }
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
    /// 두 손가락으로 옮기는 동안의 앞 자리.
    private var dragLocation: TerminalScrollLocation?
    private var heldViewport = TerminalHeldViewport()
    private var keyboardUp = false
    private var settleTask: Task<Void, Never>?
    /// 한 손가락 끌기. 보이는 자리와 지난 내용을 이 제스처 하나가 함께 옮긴다. 두 손가락 끌기와 확대는 바깥 UIScrollView 가 맡는다.
    private let dragPan = UIPanGestureRecognizer()
    private let dragGate = TerminalGestureGate()
    private var pan = TerminalPan()
    /// pan.above 가 CLI 에 휠로 올린 줄인가(아니면 터미널이 가진 지난 줄).
    private var wheeling = false
    var wheelAbove: Int {
        get { wheeling ? pan.above : 0 }
        set { guard wheeling else { return }; pan.setPast(newValue) }
    }
    private var wheelCell = (x: 0, y: 0)
    private var coastTask: Task<Void, Never>?
    private var fingerDragging = false
    /// 지난 줄을 다시 받는 동안 기억해 둔, 보던 지난 줄(맨 아래에서 올라간 줄 수). 다 받은 뒤 그 자리로 돌아간다.
    private var resuming: TerminalHistoryResume?
    /// 끄는 동안 붙들어 둔 지난 줄의 총수. nil 이면 터미널이 지금 보이는 자리에서 다시 센다.
    private var heldHistory: Int?
    /// 터미널 엔진이 보내는 글(휠·마우스·장치 응답)이나 맨 아래로 돌리는 키다. 사람이 친 글이 아니다.
    fileprivate var relaying = false
    /// 지금 닿은 손가락이 미끄러지던 화면을 멈췄다. 그 누르기는 멈춤으로만 쓴다.
    fileprivate private(set) var stoppedCoast = false
    private var fixedGrid: [Int] = []
    private var wasFollowing = true
    private var inputAccessory: UIView?
    private let noKeyboard = UIView()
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
        // 끌기를 나눠 갖지 않는다: 안쪽(SwiftTerm)의 스크롤은 끄고, 바깥은 두 손가락부터 받는다.
        terminal.bounces = false; terminal.isScrollEnabled = false
        panGestureRecognizer.minimumNumberOfTouches = 2
        dragPan.maximumNumberOfTouches = 1
        dragPan.addTarget(self, action: #selector(dragged))
        dragGate.host = self
        dragPan.delegate = dragGate
        addGestureRecognizer(dragPan)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillShow), name: UIResponder.keyboardWillShowNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardDidHide), name: UIResponder.keyboardDidHideNotification, object: nil)
        keyboardDismissMode = .none // 끌기는 화면을 옮기는 데만 쓴다. 키보드는 직접 입력 중에만 올라오고, 키 줄의 단추로 내린다.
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
        coordinator.wheelEnded()
    }
    @objc private func keyboardWillShow() {
        guard !keyboardUp, terminal.inputView == nil else { return }
        keyboardUp = true
        // 쓰려고 키보드를 올렸다: 지난 내용을 보던 중이어도 입력칸으로 돌아간다.
        Task { [weak self] in
            guard let self, self.keyboardUp, self.coordinator.mode == .control, self.terminal.isFirstResponder else { return }
            self.personTyped()
        }
    }
    @objc private func keyboardDidHide() { keyboardUp = false; setNeedsLayout() }
    func updateInputMode() {
        terminal.keyboardEnabled = true
        let controlling = coordinator.mode == .control
        let accessory = controlling ? inputAccessory : nil
        // 보기에서도 글자를 고르고 복사하거나 연결된 키보드로 치려면 첫 응답자여야 한다. 화면 키보드 자리만 비워, 두드려도 올라와 가리지 않게 한다.
        let keyboard = controlling ? nil : noKeyboard
        if terminal.inputAccessoryView !== accessory || terminal.inputView !== keyboard {
            terminal.inputAccessoryView = accessory; terminal.inputView = keyboard
            if terminal.isFirstResponder { terminal.reloadInputViews() }
        }
        if controlling, window != nil, !terminal.isFirstResponder { _ = terminal.becomeFirstResponder() }
    }
    /// 칸 수를 정할 화면 크기(키보드·안내 줄로 바뀌지 않는다).
    func gridViewport(_ viewport: CGSize, row: CGFloat) -> CGSize {
        heldViewport.settle(viewport, row: row, keyboardUp: keyboardUp)
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateInputMode()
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
        heldHistory = nil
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
        // 확대한 곳을 읽는다. 맨 아래가 보이지 않으면 새 출력을 따라 옮기지 않는다.
        coordinator.historyMoved(up: true)
    }
    private func updateReadingDensity() {
        let density = TerminalPresentation.renderScale(zoom: zoomScale, screen: window?.screen.scale ?? UIScreen.main.scale)
        terminal.contentScaleFactor = density; terminal.layer.contentsScale = density
        terminal.setNeedsDisplay()
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas }
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
        stopCoast()
        // 진행 중이던 한 손가락 끌기를 그만둔다.
        dragPan.isEnabled = false; dragPan.isEnabled = true
    }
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
        // CLI 가 스스로 넘기던 화면을 닫았으면 올려 본 줄 수도 없던 일이다.
        if wheelAbove > 0, past != .wheel, past != .reading {
            resetWheel(); coordinator.historyMoved(up: false); coordinator.parent.reader?.rest(above: 0)
        }
    }
    /// 지난 내용이 어디에 있는가. lines: 터미널이 가진 지난 줄. wheel·reading: 전체 화면 CLI 만 갖고 있어 휠로 넘긴다(직접 입력 중·보기만).
    private enum Past { case none, lines, wheel, reading }
    private var past: Past {
        let engine = terminal.getTerminal()
        guard engine.isCurrentBufferAlternate else { return terminal.canScroll ? .lines : .none }
        guard engine.mouseMode != .off else { return .none }
        return coordinator.mode == .control ? .wheel : coordinator.parent.reader == nil ? .none : .reading
    }
    private var outerTop: CGFloat { -adjustedContentInset.top }
    private var outerLeft: CGFloat { -adjustedContentInset.left }
    /// 바깥 화면을 옮길 수 있는 만큼(왼쪽 위에서).
    private var outerRoom: CGPoint {
        CGPoint(x: max(0, contentSize.width - bounds.width + adjustedContentInset.left + adjustedContentInset.right),
                y: max(0, contentSize.height - bounds.height + adjustedContentInset.top + adjustedContentInset.bottom))
    }
    /// 터미널이 가진 지난 줄의 높이(확대 전).
    private var historyHeight: CGFloat {
        terminal.canScroll ? max(0, terminal.contentSize.height - CGFloat(terminal.getTerminal().rows) * cellSize.height) : 0
    }
    /// 고른 글자의 양 끝 가까이에서 시작한 끌기는 고른 곳을 넓힌다. 나머지는 화면을 옮긴다.
    func extendsSelection(_ gesture: UIPanGestureRecognizer) -> Bool {
        guard terminal.selectionActive, let selection = terminal.selection else { return false }
        let point = gesture.location(in: terminal), moved = gesture.translation(in: terminal)
        return TerminalPan.grabs(CGPoint(x: point.x - moved.x, y: point.y - moved.y), cell: cellSize, zoom: zoomScale,
                                 ends: [selection.start, selection.end].map { ($0.col, $0.row) })
    }
    private var historyLines: Int { Int((historyHeight / cellSize.height).rounded()) }
    private var historyTotal: Int { terminal.getTerminal().buffer.totalLinesTrimmed + historyLines }
    /// 끄거나 미끄러지는 동안 새 줄이 왔다. SwiftTerm 은 줄마다 자리를 줄 머리에 다시 맞춰 줄 사이 거리를 지우므로, 그 자리에서 다시 세지 않는다.
    private func followGrowth() {
        guard let before = heldHistory, past == .lines, !wheeling else { return }
        let now = historyTotal
        heldHistory = now
        // 맨 아래를 따라가는 중이면 새 줄만큼 화면도 함께 내려간다.
        if now != before, !coordinator.parent.following { pan.grow(now - before, past: historyLines) }
    }

    @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
        let moved = gesture.translation(in: self), delta = CGVector(dx: moved.x, dy: moved.y)
        gesture.setTranslation(.zero, in: self)
        switch gesture.state {
        case .began:
            coastTask?.cancel(); coastTask = nil; fingerDragging = true
            heldHistory = nil; resuming = nil
            settleTask?.cancel(); settleTask = nil
            let point = gesture.location(in: terminal), dims = terminal.getTerminal().getDims(), cell = cellSize
            wheelCell = (min(max(0, Int(point.x / cell.width)), dims.cols - 1), min(max(0, Int(point.y / cell.height)), dims.rows - 1))
            pan.begin(toward: delta)
            coordinator.parent.reader?.rest(above: wheelAbove, touching: true)
            drag(delta)
        case .changed: drag(delta)
        case .ended:
            fingerDragging = false
            let velocity = gesture.velocity(in: self)
            coast(pan.locked(CGVector(dx: velocity.x, dy: velocity.y)))
        case .cancelled, .failed: fingerDragging = false; rest()
        default: break
        }
    }
    /// 손가락이 움직인 만큼 보이는 자리와 지난 내용을 옮긴다. 아무것도 움직이지 않았으면 false.
    @discardableResult private func drag(_ delta: CGVector) -> Bool {
        let row = cellSize.height * zoomScale, past = past
        guard row > 0, !isZooming else { return false }
        if past == .lines {
            if wheeling || heldHistory == nil {
                wheeling = false
                pan.setPast(depth: (historyHeight - terminal.contentOffset.y) * zoomScale, row: row)
                heldHistory = historyTotal
            } else { followGrowth() }
        } else if !wheeling { pan.setPast(0); wheeling = true }
        pan.offset = CGPoint(x: contentOffset.x - outerLeft, y: contentOffset.y - outerTop)
        let before = pan
        let limit: Int? = past == .none ? 0 : past == .lines ? historyLines : nil
        let lines = pan.move(delta, limit: outerRoom, row: row, past: limit)
        programmaticScroll = true
        if pan.offset != before.offset { setContentOffset(CGPoint(x: outerLeft + pan.offset.x, y: outerTop + pan.offset.y), animated: false) }
        if past == .lines { placeHistory() }
        programmaticScroll = false
        let vertical = pan.offset.y != before.offset.y || lines != 0 || pan.remainder != before.remainder
        if vertical { coordinator.historyMoved(up: delta.dy > 0) }
        // 읽기를 시작하지 못하면 바로 되돌리므로 맨 뒤에 보낸다.
        if lines != 0, past == .wheel || past == .reading { turn(lines, before: before.above, reading: past == .reading) }
        return vertical || pan.offset.x != before.offset.x
    }
    /// 지난 줄을 손가락에 맞춰 놓는다. SwiftTerm 은 보는 줄(yDisp)과 스크롤 자리가 같아야 바르게 그린다.
    private func placeHistory() {
        let height = cellSize.height
        let y = max(0, historyHeight - CGFloat(pan.above) * height - pan.remainder / max(zoomScale, 0.1))
        let row = Int((y / height + 0.01).rounded(.down))
        if row != terminal.getTerminal().getTopVisibleRow() { terminal.scrollTo(row: row, notifyAccessibility: false) }
        terminal.contentOffset = CGPoint(x: 0, y: y)
        terminal.setNeedsDisplay()
    }
    private func turn(_ lines: Int, before: Int, reading: Bool) {
        coordinator.wheelSent(up: lines > 0, before: before)
        if reading {
            let dims = terminal.getTerminal().getDims()
            coordinator.parent.reader?.rest(above: pan.above, touching: fingerDragging || coastTask != nil)
            let took = coordinator.parent.reader?.turn(lines, grid: (dims.cols, dims.rows)) ?? 0
            if took != lines { wheelAbove = before + took }
        } else {
            turnWheel(lines)
            coordinator.parent.client.cliScrolledUp = pan.above > 0
        }
    }
    /// 손을 뗀 화면이 멈췄다. 지난 줄은 줄 머리에서 멈춘다: 줄 사이에 멈추면 새 출력이 올 때 반 줄쯤 튄다.
    private func rest() {
        if past == .lines, !wheeling, pan.remainder > 0 {
            let row = cellSize.height * zoomScale
            pan.setPast(pan.above + (pan.remainder * 2 >= row ? 1 : 0))
            programmaticScroll = true; placeHistory(); programmaticScroll = false
            coordinator.historyMoved(up: false)
        }
        heldHistory = nil
        coordinator.parent.reader?.rest(above: wheelAbove, touching: false)
    }
    /// 글이나 키를 보냈다. 지난 내용을 보던 중이면 입력칸이 보이는 자리로 돌아간다(그 글을 보내기 전에).
    func personTyped() {
        guard !relaying, !coordinator.parent.following else { return }
        coordinator.parent.following = true
        updateFollowing(true)
    }
    /// 미끄러지는 중에 손가락이 닿으면 그 자리에서 멈춘다(UIScrollView 처럼).
    fileprivate func stopCoast() {
        stoppedCoast = coastTask != nil
        coastTask?.cancel(); coastTask = nil
        if stoppedCoast { rest() }
    }
    /// VoiceOver 의 세 손가락 넘기기. 끌기와 같은 계산에 한 화면을 넣는다: 화면 안에 남은 자리가 있으면 그만큼, 없으면 지난 내용으로.
    func turnPage(_ direction: UIAccessibilityScrollDirection) -> Bool {
        stopCoast(); stoppedCoast = false; heldHistory = nil; resuming = nil
        let engine = terminal.getTerminal()
        var delta = CGVector.zero
        switch direction {
        case .left where outerRoom.x > 1: delta.dx = bounds.width * 0.9
        case .right where outerRoom.x > 1: delta.dx = -bounds.width * 0.9
        default:
            let up = [.up, .left, .previous].contains(direction)
            let y = contentOffset.y - outerTop, room = up ? y : isInHistory ? 0 : outerRoom.y - y
            let page = room > 1 ? min(room, bounds.height * 0.9) : (CGFloat(max(1, engine.rows - 2)) + 0.5) * cellSize.height * zoomScale
            delta.dy = up ? page : -page
        }
        wheelCell = (engine.cols / 2, engine.rows / 2)
        pan.begin(toward: delta)
        guard drag(delta) else { return false }
        rest()
        UIAccessibility.post(notification: .pageScrolled, argument: nil)
        return true
    }
    private var isInHistory: Bool { wheelAbove > 0 || (terminal.canScroll && terminal.scrollPosition < 1) }
    private func turnWheel(_ lines: Int) {
        let engine = terminal.getTerminal()
        let flags = engine.encodeButton(button: lines > 0 ? 4 : 5, release: false, shift: false, meta: false, control: false)
        for _ in 0..<abs(lines) { engine.sendEvent(buttonFlags: flags, x: wheelCell.x, y: wheelCell.y) }
    }
    /// 손을 뗀 속도로 미끄러진다. 화면의 위 끝을 지나면 지난 내용으로 이어진다.
    private func coast(_ velocity: CGVector) {
        coastTask?.cancel()
        let speed = hypot(velocity.dx, velocity.dy)
        guard TerminalWheelDrag.coast(velocity: speed, seconds: 0.016) != nil else { coastTask = nil; rest(); return }
        let direction = CGVector(dx: velocity.dx / speed, dy: velocity.dy / speed)
        coastTask = Task { [weak self] in
            var speed = speed
            while let step = TerminalWheelDrag.coast(velocity: speed, seconds: 0.016) {
                try? await Task.sleep(for: .milliseconds(16))
                guard !Task.isCancelled, let self else { return }
                guard self.drag(CGVector(dx: direction.dx * step.distance, dy: direction.dy * step.distance)) else { break }
                speed = step.velocity
            }
            guard !Task.isCancelled, let self else { return }
            self.coastTask = nil; self.rest()
        }
    }
    private func resetWheel() {
        coastTask?.cancel(); coastTask = nil
        if wheeling { pan.setPast(0) }
        coordinator.wheelEnded()
        coordinator.parent.client.cliScrolledUp = false
    }
    /// '맨 아래로'를 눌렀거나 글을 쳤다.
    private func returnCLIToBottom() {
        let above = wheelAbove
        guard above > 0 else { return }
        let past = past
        resetWheel()
        if past == .reading { Task { [reader = coordinator.parent.reader] in await reader?.finish() } }
        guard past == .wheel else { return }
        turnWheel(-TerminalWheelDrag.returnLines(above: above))
        relaying = true
        terminal.send(Array(TerminalWheelDrag.jumpToBottom))
        relaying = false
    }
    var cellSize: CGSize {
        let dims = terminal.getTerminal().getDims(), ideal = terminal.getOptimalFrameSize().size
        return CGSize(width: ideal.width / CGFloat(max(1, dims.cols)), height: ideal.height / CGFloat(max(1, dims.rows)))
    }
    func updateFollowing(_ following: Bool) {
        defer { wasFollowing = following }
        guard following && !wasFollowing else { return }
        coastTask?.cancel(); coastTask = nil; heldHistory = nil; resuming = nil
        returnCLIToBottom(); followCursor()
    }
    func userDidScroll() {
        pausedAnchor = coordinator.parent.following ? nil : TerminalHistoryAnchor(engine: terminal.getTerminal())
        wasFollowing = coordinator.parent.following
    }
    func resetForGeneration() {
        followTask?.cancel(); followTask = nil; pendingBytes.removeAll()
        feeding = true
        let historyAbove = historyAbove
        terminal.selectNone()
        terminal.getTerminal().resetToInitialState()
        let grid = coordinator.parent.client.grid
        let sameGrid = fixedGrid == [grid.cols, grid.rows]
        TerminalRenderer.resize(terminal, cols: grid.cols, rows: grid.rows)
        // 같은 크기로 다시 붙으면 보던 자리를 그대로 둔다(맨 위로 튀었다가 내려오지 않게).
        if !sameGrid { setContentOffset(CGPoint(x: -adjustedContentInset.left, y: outerTop), animated: false) }
        fixedGrid.removeAll(); layoutKey.removeAll()
        if coordinator.mode != .control, coordinator.parent.reader?.active != true { resetWheel() }
        // 보기가 같은 크기로 다시 붙으면 위를 보던 사람을 맨 아래로 데려가지 않는다. 지난 줄을 보고 있었으면 첫 글을 그린 뒤 그 줄로 돌아간다.
        let following = coordinator.mode == .observe && sameGrid ? coordinator.parent.following : wheelAbove == 0
        resuming = nil; heldHistory = nil
        if !following { resume(at: historyAbove) }
        pausedAnchor = nil; coordinator.parent.following = following; wasFollowing = following
        feeding = false
        setNeedsLayout()
    }
    /// 지금 보는 지난 줄(맨 아래에서 올라간 줄 수). 다시 받는 중이면 돌아갈 자리.
    private var historyAbove: Int {
        resuming?.above ?? Int((max(0, historyHeight - terminal.contentOffset.y) / max(1, cellSize.height)).rounded())
    }
    /// 지난 줄을 비우고 다시 받는다. 받는 동안 터미널은 맨 아래에 두고(바깥 화면의 자리는 그대로), 다 받은 뒤 보던 줄로 돌아간다.
    private func resume(at above: Int) {
        resuming = TerminalHistoryResume(above: above); pausedAnchor = nil
        programmaticScroll = true; terminal.scroll(toPosition: 1); programmaticScroll = false
    }
    var isAtBottom: Bool {
        guard !isInHistory else { return false }
        let place = followPlace
        return TerminalFollow.isAtEnd(offset: place.offset, viewport: place.viewport, content: contentSize.height,
                                      caretBottom: place.caretBottom, row: place.row)
    }
    var upperText: String { TerminalRenderer.upperText(terminal.getTerminal()) }
    /// 커서 줄은 그리기 전의 파서 값으로 본다. 터미널이 맨 아래를 보일 때 화면 줄 번호가 곧 틀 안의 줄이다.
    /// 보기만 할 때는 커서 대신 글이 있는 마지막 줄을 따라간다.
    private var followPlace: (offset: CGFloat, viewport: CGFloat, caretBottom: CGFloat, row: CGFloat) {
        let row = cellSize.height * zoomScale, engine = terminal.getTerminal()
        var bottom = CGFloat(engine.getCursorLocation().y + 1) * row
        if coordinator.mode == .observe {
            bottom = TerminalFollow.anchor(caretBottom: bottom, textBottom: CGFloat(TerminalRenderer.textRows(engine)) * row, row: row)
        }
        return (contentOffset.y - outerTop, bounds.height - adjustedContentInset.top - adjustedContentInset.bottom, bottom, row)
    }
    func feed(_ data: Data) {
        coordinator.synchronizeOutput()
        if case .live = coordinator.parent.client.state {
            let grid = coordinator.parent.client.grid
            if fixedGrid != [grid.cols, grid.rows] { setNeedsLayout() }
        }
        layoutIfNeeded()
        guard bounds.width > 0, !layoutKey.isEmpty else { pendingBytes.append(data); return }
        feeding = true
        // 크기가 바뀌면 서버가 지난 줄을 비우고 화면을 통째로 다시 보낸다. 비운 화면의 첫 줄을 보던 자리로 기억하지 않는다.
        if !coordinator.parent.following, data.starts(with: TerminalStreamClient.repaintPrefix) {
            stopCoast(); heldHistory = nil
            resume(at: historyAbove)
        }
        if resuming != nil { resuming?.received() }
        else if !coordinator.parent.following, pausedAnchor == nil {
            pausedAnchor = TerminalHistoryAnchor(engine: terminal.getTerminal())
        }
        updateMouseReporting()
        terminal.feed(byteArray: Array(data)[...])
        updateMouseReporting()
        restorePausedHistory()
        feeding = false
        scheduleFollow()
    }
    private func restorePausedHistory() {
        guard !terminal.getTerminal().synchronizedOutputActive else { return }
        defer {
            if heldHistory != nil, !coordinator.parent.following {
                followGrowth()
                programmaticScroll = true; placeHistory(); programmaticScroll = false
            }
        }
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
                if self.resuming?.complete() == false { continue }
                self.feeding = true
                self.restorePausedHistory()
                if let above = self.resuming?.above {
                    self.resuming = nil
                    if above > 0, self.terminal.canScroll { self.terminal.scrollTo(row: max(0, self.historyLines - above)) }
                }
                self.feeding = false
                self.followTask = nil
                self.coordinator.screenPainted()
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
        guard !fingerDragging, coastTask == nil, !isDragging, !isDecelerating, !isZooming else { return }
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

/// 한 손가락 끌기의 자리 다툼. UIScrollView 는 자기 제스처의 delegate 를 바꿀 수 없어 따로 둔다.
private final class TerminalGestureGate: NSObject, UIGestureRecognizerDelegate {
    weak var host: TerminalSurfaceHost?
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { host?.stopCoast(); return true }
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let host, let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
        return !host.extendsSelection(pan)
    }
    /// 끌다가 다른 손가락을 얹으면 확대로 이어지고, 손가락을 대고 있다가 끌어도(길게 누르기가 먼저 인식돼도) 화면이 움직인다.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        other === host?.pinchGestureRecognizer || (other is UILongPressGestureRecognizer && other.view === host?.terminal)
    }
    /// 시트를 끌어내리는 제스처는 우리 끌기가 아닐 때만 시작한다. 화면 가장자리를 미는 뒤로 가기는 그대로 둔다.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        guard let host, let view = other.view, view !== host, host.isDescendant(of: view) else { return false }
        return other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer)
    }
}

final class TerminalCanvas: SwiftTerm.TerminalView {
    weak var surface: TerminalSurfaceHost?
    var keyboardEnabled = false
    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        guard let surface else { return super.accessibilityScroll(direction) }
        switch direction {
        case .up, .left, .previous, .down, .right, .next: return surface.turnPage(direction)
        default: return super.accessibilityScroll(direction)
        }
    }
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer is UITapGestureRecognizer || gestureRecognizer is UILongPressGestureRecognizer, surface?.stoppedCoast == true { return false }
        // SwiftTerm 이 글자를 고른 뒤 붙이는 끌기는 고른 곳의 끝을 잡았을 때만 쓴다(그 밖은 dragPan).
        if let pan = gestureRecognizer as? UIPanGestureRecognizer, pan !== panGestureRecognizer, let surface { return surface.extendsSelection(pan) }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    /// 보기에서 글자를 고르면 첫 응답자가 된다(화면 키보드는 올라오지 않는다). 그래야 복사 메뉴가 나오고, 한 번 두드려 고른 것을 풀 수 있다.
    override func selectionChanged(source: SwiftTerm.Terminal) {
        super.selectionChanged(source: source)
        if selectionActive, inputView != nil, !isFirstResponder { _ = becomeFirstResponder() }
    }
    /// SwiftTerm 은 CLI 가 마우스를 켜면 끌기를 마우스 움직임으로 보내는 제스처를 붙인다. 보기만 할 때도 그 제스처가 손가락을 먼저 가져가
    /// 바깥 화면이 움직이지 않는다. 붙이지 않고, 한 손가락 끌기는 모두 TerminalSurfaceHost.dragPan 이 받는다.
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
    /// 화면 위쪽 절반의 글. 올려 본 CLI 화면이 움직였는지 견준다(아래쪽은 진행 표시가 늘 바뀐다).
    static func upperText(_ engine: SwiftTerm.Terminal) -> String {
        (0..<max(1, engine.rows / 2)).map { engine.getLine(row: $0)?.translateToString(trimRight: true) ?? "" }.joined(separator: "\n")
    }
    /// 글이 있는 마지막 줄의 수(1부터). 빈 화면이면 0.
    static func textRows(_ engine: SwiftTerm.Terminal) -> Int {
        for row in stride(from: engine.rows - 1, through: 0, by: -1) {
            if let text = engine.getLine(row: row)?.translateToString(trimRight: true), !text.allSatisfy({ $0.isWhitespace || $0 == "\0" }) { return row + 1 }
        }
        return 0
    }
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
