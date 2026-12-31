import SwiftUI
#if os(macOS)
import AppKit
#endif

// MARK: - 0.4.0 화면 보며 로그인
//
// 간편 인증·인증서·소셜 로그인·QR·보안 키패드처럼 칸으로 안 되는 길. 내 Mac 브라우저의 그 탭 하나를 그림으로 보고 누른다.
// iPhone 은 화면 전체, Mac 은 시트. 닫아도 탭은 남아 카드에서 이어 볼 수 있다. 끝내는 것은 '완료'다.

struct SiteLoginBrowserPresentation: ViewModifier {
    @Binding var isPresented: Bool
    let model: SiteLoginModel
    func body(content: Content) -> some View {
        #if os(macOS)
        content.sheet(isPresented: $isPresented) {
            SiteLoginBrowserView(model: model).frame(minWidth: 620, idealWidth: 900, maxWidth: .infinity, minHeight: 520, idealHeight: 740, maxHeight: .infinity)
        }
        #else
        content.fullScreenCover(isPresented: $isPresented) { SiteLoginBrowserView(model: model) }
        #endif
    }
}

/// 그림을 놓을 자리와 누른 점의 셈. 화면에서 떼어 시험한다.
enum SiteLoginGeometry {
    /// 사이트를 이 크기로 열어도 되는가. 가장 작은 iPhone 도 폭 320 이고, 자판과 아래 줄을 빼도 높이 160 은 남는다.
    static func usable(_ size: CGSize) -> Bool { size.width >= 300 && size.height >= 160 }
    /// 그림을 놓을 자리. 폭에 맞추고(Mac 은 다 보이게), 키보드가 칸을 가리면 마지막으로 누른 곳이 가운데 오게 올린다.
    static func frame(image: CGSize, box: CGSize, fitsHeight: Bool, zoom: CGFloat = 1, pan: CGSize = .zero, focusY: CGFloat? = nil) -> CGRect {
        guard image.width > 0, image.height > 0, box.width > 0, box.height > 0 else { return .zero }
        let wide = box.width / image.width
        let scale = (fitsHeight ? min(wide, box.height / image.height) : wide) * max(1, zoom)
        let size = CGSize(width: image.width * scale, height: image.height * scale)
        func place(_ length: CGFloat, _ room: CGFloat, _ wanted: CGFloat) -> CGFloat {
            length <= room ? (room - length) / 2 : min(0, max(room - length, wanted))
        }
        let x = place(size.width, box.width, (box.width - size.width) / 2 + pan.width)
        let y: CGFloat
        if size.height <= box.height { y = 0 }
        else if zoom <= 1 { y = place(size.height, box.height, focusY.map { box.height / 2 - $0 * size.height } ?? 0) }
        else { y = place(size.height, box.height, (box.height - size.height) / 2 + pan.height) }
        return CGRect(origin: CGPoint(x: x, y: y), size: size)
    }
    /// 누른 점이 그림의 어디인가(0~1). 그림 밖이면 nil.
    static func ratio(of point: CGPoint, in frame: CGRect) -> CGPoint? {
        guard frame.width > 0, frame.height > 0, frame.contains(point) else { return nil }
        return CGPoint(x: (point.x - frame.minX) / frame.width, y: (point.y - frame.minY) / frame.height)
    }
}

struct SiteLoginBrowserView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let model: SiteLoginModel
    @State private var viewer: SiteLoginViewer
    /// 처음 잰 자리. 키보드가 올라와 줄어든 크기로 다시 열지 않는다.
    @State private var opened: CGSize?
    @State private var lastTap: CGPoint?
    @State private var zoom: CGFloat = 1
    @State private var pan = CGSize.zero
    @State private var dragged: CGFloat = 0
    @State private var panStart: CGSize?
    @State private var wasAway = false
    /// '완료'의 답을 이 화면에서 기다린다.
    @State private var checking = false
    /// 사이트가 묻는 글의 높이.
    @State private var dialogHeight: CGFloat = 0
    @FocusState private var typing: Bool
    @GestureState private var pinch: CGFloat = 1

    init(model: SiteLoginModel) {
        self.model = model
        _viewer = State(initialValue: SiteLoginViewer(model: model))
    }

    private var covered: Bool { !isMac && scenePhase != .active }
    private var connected: Bool { store.connectionStatus == .connected }
    private var scale: CGFloat { min(4, max(1, zoom * pinch)) }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider().overlay(CE.wash.opacity(0.1))
            screen
            // 닫힌 화면에서 할 일은 가운데의 단추뿐이다. 확인한 결과가 있을 때만 아래 줄을 둔다.
            if !viewer.closed || showsResult {
                Divider().overlay(CE.wash.opacity(0.1))
                bottomBar
            }
        }
        .background { CESheetBackground().ignoresSafeArea() }
        .overlay { if covered { CESheetBackground().ignoresSafeArea().accessibilityHidden(true) } }
        .task(id: "\(viewer.round)|\(opened != nil)|\(connected)|\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "")") {
            guard connected, let api = store.api, let opened else { return }
            await viewer.run(api, width: Int(opened.width), height: Int(opened.height))
        }
        .task(id: "\(connected)|\(model.pollSeconds ?? 0)") {
            guard connected, let api = store.api, model.pollSeconds != nil else { return }
            await model.watch(api)
        }
        .onAppear { model.appeared() }
        .onDisappear { model.disappeared(); viewer.close() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { wasAway = true; viewer.text = "" }
            if phase == .active, wasAway { wasAway = false; viewer.returned() }
        }
        .onChange(of: model.stage, initial: true) { _, stage in
            // 끝났거나 다른 곳에서 닫혔다. 결과는 카드가 보인다.
            if stage == .done || stage == .closed { dismiss() }
        }
        .onChange(of: viewer.hint?.text) { _, text in if let text { outboxAnnounce(text) } }
        .interactiveDismissDisabled()
        .layoutProbe("site-login.browser")
    }

    // MARK: 위 줄

    private var topBar: some View {
        HStack(spacing: 10) {
            CECloseButton { dismiss() }
            if let frame = viewer.frame {
                let shown = address(frame)
                VStack(alignment: .leading, spacing: 1) {
                    SiteLoginAddress(host: shown.host, domain: shown.domain, secure: frame.secure)
                    if frame.popup { Text("새 창").font(CEFont.caption).foregroundStyle(CE.ink2) }
                }
            } else {
                SiteLoginAddress(host: model.host, domain: model.domain)
            }
            Spacer(minLength: 6)
            Button { finish() } label: {
                if model.work == .check || checking && model.stage == .working { ProgressView().controlSize(.small).accessibilityLabel("확인하는 중") } else { Text("완료") }
            }
            .ceProminentButton().controlSize(isMac ? .regular : .small)
            .disabled(viewer.link != .live || model.work != nil || model.stage == .working || !store.uiCanWrite)
            .layoutProbe("site-login.browser.finish")
        }
        .padding(.horizontal, isMac ? 14 : 10).padding(.vertical, 8)
    }
    /// 누른 칸이 다른 사이트의 틀 안에 있으면 그 주소를 보인다. 글자는 거기로 들어간다.
    private func address(_ frame: SiteLoginFrame) -> (host: String, domain: String) {
        guard let focus = frame.focus, focus.origin != frame.origin, let host = URLComponents(string: focus.origin)?.host else { return (frame.host, frame.domain) }
        return (host, host == frame.domain || host.hasSuffix("." + frame.domain) ? frame.domain : host)
    }
    private func finish() {
        guard let api = store.api else { return }
        typing = false; checking = true; viewer.hint = nil
        Task { await model.check(api) }
    }

    // MARK: 그림

    private var screen: some View {
        GeometryReader { proxy in
            let image = viewer.picture.map { CGSize(width: $0.width, height: $0.height) } ?? .zero
            let place = SiteLoginGeometry.frame(image: image, box: proxy.size, fitsHeight: isMac, zoom: scale, pan: pan, focusY: typing ? lastTap?.y : nil)
            ZStack(alignment: .topLeading) {
                Color.clear
                if let picture = viewer.picture {
                    Image(decorative: picture, scale: 1).resizable().interpolation(.high)
                        .frame(width: place.width, height: place.height).offset(x: place.minX, y: place.minY)
                        .animation(CEMotion.fade, value: typing)
                }
                stateOverlay
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .clipped()
            .contentShape(Rectangle())
            .gesture(tap(place)).simultaneousGesture(drag(place, box: proxy.size)).simultaneousGesture(magnify)
            #if os(macOS)
            .background {
                SiteLoginWheelReader { point, delta in
                    guard let at = SiteLoginGeometry.ratio(of: point, in: place) else { return }
                    send(.scroll(x: at.x, y: at.y, dy: clamped(-delta / max(1, place.height))))
                }
            }
            #endif
            // 화면이 뜨는 동안에는 폭 154·높이 0 같은 크기가 0.3초 넘게 먼저 온다(12-31 시뮬레이터). 그대로 보내면 사이트가 작은 정사각형으로 열린다.
            // 쓸 수 있는 크기가 멈춘 뒤에 정하고, 끝내 오지 않으면 있는 크기로 연다.
            .task(id: proxy.size) {
                guard opened == nil, proxy.size.width > 1 else { return }
                try? await Task.sleep(for: SiteLoginGeometry.usable(proxy.size) ? .milliseconds(100) : .seconds(3))
                if !Task.isCancelled, opened == nil { opened = proxy.size }
            }
            .accessibilityElement(children: viewer.link == .live ? .ignore : .contain)
            .accessibilityLabel("Mac 브라우저의 로그인 화면")
            .accessibilityHint("화면이 그림이라 내용을 읽을 수 없어요. 카드의 '다른 방법'에서 로그인 창을 열면 Mac에서 직접 로그인할 수 있어요.")
            .accessibilityScrollAction { edge in
                switch edge {
                case .bottom: send(.scroll(x: 0.5, y: 0.5, dy: 0.7))
                case .top: send(.scroll(x: 0.5, y: 0.5, dy: -0.7))
                default: break
                }
            }
        }
        .privacySensitive()
    }
    private func clamped(_ value: CGFloat) -> Double { Double(min(3, max(-3, value))) }
    private func send(_ input: SiteLoginInput) {
        guard let api = store.api, connected, store.uiCanWrite else { return }
        viewer.send(input, api)
    }
    private func tap(_ place: CGRect) -> some Gesture {
        SpatialTapGesture().onEnded { value in
            guard let at = SiteLoginGeometry.ratio(of: value.location, in: place) else { return }
            lastTap = at
            send(.tap(x: at.x, y: at.y))
        }
    }
    /// 그대로일 때 밀면 사이트가 움직이고, 벌려 키운 동안에는 그림만 움직인다.
    private func drag(_ place: CGRect, box: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 10).onChanged { value in
            if zoom > 1 {
                let start = panStart ?? pan
                panStart = start
                let limitX = max(0, (place.width - box.width) / 2), limitY = max(0, (place.height - box.height) / 2)
                pan = CGSize(width: min(limitX, max(-limitX, start.width + value.translation.width)),
                             height: min(limitY, max(-limitY, start.height + value.translation.height)))
                return
            }
            let moved = value.translation.height - dragged
            guard abs(moved) >= 24, let at = SiteLoginGeometry.ratio(of: value.startLocation, in: place) else { return }
            dragged = value.translation.height
            send(.scroll(x: at.x, y: at.y, dy: clamped(-moved / max(1, place.height))))
        }
        .onEnded { _ in dragged = 0; panStart = nil }
    }
    private var magnify: some Gesture {
        MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
            .onEnded { value in
                zoom = min(4, max(1, zoom * value.magnification))
                if zoom < 1.05 { zoom = 1; pan = .zero }
            }
    }

    @ViewBuilder private var stateOverlay: some View {
        switch viewer.link {
        case .live: EmptyView()
        case .opening:
            notice(String(localized: "Mac에서 로그인 화면을 여는 중이에요"), busy: true)
        case .lost:
            VStack { SiteLoginLineView(line: .init(tone: .working, text: String(localized: "연결이 끊겼어요. 다시 연결되면 화면을 보여 드릴게요"))).padding(12).background(CE.surface, in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)); Spacer() }.padding(12)
        case .elsewhere:
            notice(String(localized: "다른 기기에서 이 화면을 보고 있어요"), action: String(localized: "여기서 보기"))
        case .ended(let why):
            notice(why, action: String(localized: "다시 시작"))
        }
    }
    private func notice(_ text: String, busy: Bool = false, action: String? = nil) -> some View {
        VStack(spacing: 14) {
            if busy { ProgressView() }
            Text(text).font(CEFont.body).foregroundStyle(CE.ink).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if let action { Button(action) { zoom = 1; pan = .zero; viewer.restart() }.ceProminentButton().disabled(!connected).layoutProbe("site-login.browser.restart") }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { CESheetBackground().opacity(0.94) }
    }

    // MARK: 아래 줄

    private var refusal: String? { if checking, case .refused(let why)? = model.notice { why } else { nil } }
    private var showsResult: Bool { checking && (model.stage == .unsure || model.stage == .working && model.line != nil) || refusal != nil }
    private var bottomBar: some View {
        VStack(alignment: .leading, spacing: 10) {
            if checking, model.stage == .unsure { result }
            else if checking, model.stage == .working, let line = model.line { SiteLoginLineView(line: line) }
            else if let origin = viewer.confirming { confirmAddress(origin) }
            else if let dialog = viewer.frame?.dialog, viewer.link == .live { dialogPanel(dialog.text) }
            else {
                if let hint = viewer.hint { SiteLoginLineView(line: .init(tone: hint == .returned ? .plain : .warning, text: hint.text)) }
                else if let refusal { SiteLoginLineView(line: .init(tone: .failure, text: refusal)) }
                if viewer.frame?.app == true, !viewer.closed {
                    SiteLoginLineView(line: .init(tone: .warning, text: String(localized: "사이트가 다른 앱을 열려고 해서 막았어요. 앱이 필요하면 카드의 '다른 방법'에서 로그인 창을 열어 Mac에서 로그인해 주세요")))
                        .layoutProbe("site-login.browser.app")
                }
                if !viewer.closed {
                    if viewer.frame?.form == true { formShortcut }
                    entry
                    keys
                }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    private var result: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let line = model.line { SiteLoginLineView(line: line) }
            Text("화면에 로그인된 상태로 나오나요?").font(CEFont.note).foregroundStyle(CE.ink2)
            SiteLoginAnswerRow {
                Button("아니요, 계속하기") { checking = false }.siteLoginAnswer(filled: false)
                Button("네, 로그인됐어요") {
                    guard let api = store.api else { return }
                    Task { await model.check(api, sure: true) }
                }
                .siteLoginAnswer(filled: false)
            }
            .disabled(model.work != nil || !connected)
        }
    }
    /// 처음 보는 주소에 넣기 전에 한 번 묻는다.
    private func confirmAddress(_ origin: String) -> some View {
        let host = URLComponents(string: origin)?.host ?? origin
        return VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "IAMCEO에서 처음 로그인하는 사이트예요. \(host) 주소가 맞나요?")).font(CEFont.body.weight(.semibold)).foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
            SiteLoginAnswerRow {
                Button("취소") { viewer.cancelConfirm() }.siteLoginAnswer(filled: false)
                Button("맞아요, 입력하기") {
                    guard let api = store.api, connected else { return }
                    Task { await viewer.enter(api, confirmed: origin) }
                }
                .siteLoginAnswer(filled: true).disabled(!viewer.canEnter || !connected || !store.uiCanWrite)
            }
        }
        .layoutProbe("site-login.browser.confirm")
    }
    /// 사이트가 되묻는 창은 대표가 답한다.
    private func dialogPanel(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("사이트 메시지").font(CEFont.meta).foregroundStyle(CE.ink2)
            // 넘겨 보는 칸은 주는 만큼 늘어난다. 글의 높이만큼만 주어 단추가 물음 바로 아래에 붙게 한다.
            ScrollView {
                Text(verbatim: text).font(CEFont.body).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { dialogHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(120, max(20, dialogHeight)))
            SiteLoginAnswerRow {
                Button("취소") { send(.answer(false)) }.siteLoginAnswer(filled: false)
                Button("확인") { send(.answer(true)) }.siteLoginAnswer(filled: true)
            }
        }
        .layoutProbe("site-login.browser.dialog")
    }
    private var formShortcut: some View {
        HStack(spacing: 8) {
            Text("비밀번호는 카드에서 입력하는 편이 더 안전해요").font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("카드에서 입력하기") {
                guard let api = store.api else { return }
                Task { if await model.stop(api) { dismiss() } }
            }
            .ceSecondaryButton().controlSize(.small).fixedSize().disabled(model.work != nil)
        }
    }

    private var entry: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Group {
                    if viewer.hidden {
                        SecureField(viewer.prompt, text: $viewer.text, prompt: Text(viewer.prompt).foregroundStyle(CE.ink3)).textContentType(.password)
                    } else {
                        TextField(viewer.prompt, text: $viewer.text, prompt: Text(viewer.prompt).foregroundStyle(CE.ink3))
                    }
                }
                .focused($typing)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .submitLabel(.send)
                .onSubmit { enter() }
                Button { let keep = typing; viewer.hidden.toggle(); typing = keep } label: {
                    Image(systemName: viewer.hidden ? "eye" : "eye.slash").font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
                        .frame(width: 28, height: 24).contentShape(Rectangle().inset(by: isMac ? 0 : -10))
                }
                .buttonStyle(.plain).disabled(!viewer.canReveal)
                .accessibilityLabel(viewer.hidden ? String(localized: "입력 내용 보기") : String(localized: "입력 내용 가리기"))
                .accessibilityHint("바꾸면 입력하던 내용이 지워져요")
            }
            .ceField(focused: typing)
            Button { enter() } label: { if viewer.entering { ProgressView().controlSize(.small).accessibilityLabel("입력하는 중") } else { Text("입력") } }
                .ceProminentButton().fixedSize().disabled(!viewer.canEnter || !connected || !store.uiCanWrite)
        }
        .privacySensitive()
        .layoutProbe("site-login.browser.entry")
    }
    private func enter() {
        guard let api = store.api, connected else { return }
        Task { await viewer.enter(api) }
    }
    private var keys: some View {
        TeamWrapLayout(spacing: 8, lineSpacing: 6) {
            key(String(localized: "한 글자 지우기"), "delete.left", .backspace)
            key(String(localized: "다음 칸"), "arrow.right.to.line", .tab)
            key(String(localized: "엔터"), "return", .enter)
        }
        .disabled(viewer.link != .live || !connected)
    }
    private func key(_ title: String, _ icon: String, _ key: SiteLoginInput.Key) -> some View {
        Button { send(.key(key)) } label: { Label(title, systemImage: icon) }.ceGhostButton().controlSize(.small)
    }
}

/// 물음 아래의 답 단추 둘. iPhone 은 결재 카드처럼 같은 폭으로 나란히(글이 길면 쌓아서), Mac 은 오른쪽 끝에.
private struct SiteLoginAnswerRow<Buttons: View>: View {
    @ViewBuilder let buttons: Buttons
    var body: some View {
        #if os(macOS)
        HStack(spacing: 8) { Spacer(minLength: 0); buttons }
        #else
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { buttons }.lineLimit(1).environment(\.decisionPillFits, true)
            VStack(spacing: 8) { buttons }
        }
        #endif
    }
}
private extension View {
    @ViewBuilder func siteLoginAnswer(filled: Bool) -> some View {
        #if os(macOS)
        if filled { ceProminentButton().controlSize(.small) } else { ceSecondaryButton().controlSize(.small) }
        #else
        buttonStyle(DecisionPillStyle(filled: filled))
        #endif
    }
}

#if os(macOS)
/// 휠과 트랙패드 밀기를 그림 위에서만 받는다. 누르기는 SwiftUI 가 받는다.
private struct SiteLoginWheelReader: NSViewRepresentable {
    let onScroll: @MainActor (CGPoint, CGFloat) -> Void
    func makeNSView(context: Context) -> WheelView { let view = WheelView(); view.onScroll = onScroll; return view }
    func updateNSView(_ view: WheelView, context: Context) { view.onScroll = onScroll }

    final class WheelView: NSView {
        var onScroll: (@MainActor (CGPoint, CGFloat) -> Void)?
        private var monitor: Any?
        override var isFlipped: Bool { true }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                guard let self, event.window === self.window else { return event }
                let point = self.convert(event.locationInWindow, from: nil)
                guard self.bounds.contains(point) else { return event }
                let delta = event.scrollingDeltaY * (event.hasPreciseScrollingDeltas ? 1 : 12)
                if delta != 0 { self.onScroll?(point, delta) }
                return nil
            }
        }
    }
}
#endif
