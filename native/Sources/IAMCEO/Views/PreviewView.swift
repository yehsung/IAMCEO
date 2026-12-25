import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 0.4.0 미리 보기 화면: 팀이 켜 둔 화면을 앱에서 보고, 그 위에 표시해 의견을 보낸다. 웹 화면과 지킬 것은 Services/PreviewWebView.swift.

/// 어느 화면을 어느 자리부터 여는가.
struct PreviewTarget: Identifiable, Equatable {
    let run: ProgramRun
    var path = "/"
    var id: String { run.id + "\u{1}" + path }
}

extension View {
    /// 미리 보기를 여는 자리. Mac 은 시트, iPhone 은 화면 전체(페이지를 아래로 끌다가 닫히지 않게).
    @ViewBuilder func previewScreen(_ target: Binding<PreviewTarget?>) -> some View {
        #if os(macOS)
        sheet(item: target) { PreviewView(target: $0) }
        #else
        fullScreenCover(item: target) { PreviewView(target: $0) }
        #endif
    }
}

struct PreviewView: View {
    @Environment(AppStore.self) private var store
    let target: PreviewTarget

    var body: some View {
        PreviewScreen(model: PreviewModel(run: target.run, path: target.path) { [store = self.store] in
            store.api.map { ($0, $0.endpoint.url.host() ?? "") }
        })
        #if os(macOS)
        .frame(minWidth: 720, idealWidth: 1080, maxWidth: .infinity, minHeight: 520, idealHeight: 760, maxHeight: .infinity)
        #else
        .interactiveDismissDisabled()
        #endif
        .foregroundStyle(CE.ink)
        .background { CESheetBackground() }
    }
}

private struct PreviewSketchImage: Identifiable {
    let id = UUID()
    let image: CGImage
    let path: String
}

private struct PreviewScreen: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: PreviewModel
    @State private var browser: PreviewBrowser?
    @State private var sketch: PreviewSketchImage?
    @State private var notice: String?

    init(model: PreviewModel) { _model = State(initialValue: model) }

    var body: some View {
        VStack(spacing: 0) {
            bar
            Rectangle().fill(CE.line).frame(height: 1)
            if let notice {
                Text(notice).font(CEFont.secondary).foregroundStyle(CE.ink2).padding(.horizontal, 16).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ZStack {
                if let browser, ![.off, .turningOn, .approval].contains(model.phase) { PreviewSurface(browser: browser).opacity(model.phase == .ready ? 1 : 0).ignoresSafeArea(edges: .bottom) }
                state
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .task {
            if browser == nil { browser = PreviewBrowser(model: model) }
            await model.open()
        }
        .onDisappear { model.leave(); browser?.close(); browser = nil }
        // 다른 프로젝트나 다른 서버로 옮기면 이 화면은 닫는다.
        .onChange(of: store.writeNamespace) { _, _ in dismiss() }
        .onChange(of: store.selectedProjectID) { _, _ in dismiss() }
        .closesForNotification { dismiss() }
        .onChange(of: model.blockedDownload) { _, blocked in
            guard blocked else { return }
            notice = String(localized: "미리 보기에서는 파일을 내려받을 수 없어요"); model.blockedDownload = false
        }
        .alert(String(localized: "바깥 링크를 엽니다: ") + (model.leaving?.absoluteString ?? ""),
               isPresented: Binding(get: { model.leaving != nil }, set: { if !$0 { model.leaving = nil } })) {
            Button("브라우저에서 열기") { if let url = model.leaving { openInBrowser(url) }; model.leaving = nil }
            Button("취소", role: .cancel) { model.leaving = nil }
        }
        .sheet(item: $sketch) { item in
            PreviewFeedbackSheet(run: model.run, image: item.image, path: item.path) { result in
                sketch = nil
                notice = result.notice
            }
        }
    }

    private var bar: some View {
        HStack(spacing: isMac ? 6 : 0) {
            icon("chevron.left", String(localized: "뒤로")) { browser?.webView.goBack() }.disabled(!model.canGoBack || model.phase != .ready)
            icon("arrow.clockwise", String(localized: "새로 고침")) { notice = nil; reload() }.disabled([.opening, .off, .turningOn, .approval].contains(model.phase))
            Text(model.run.name).font(CEFont.rowTitle).lineLimit(1).truncationMode(.middle)
                .frame(maxWidth: .infinity).padding(.horizontal, 6).accessibilityAddTraits(.isHeader)
            Button { draw() } label: {
                Text("의견 보내기").font(CEFont.secondary.weight(.semibold)).padding(.horizontal, 8).frame(minHeight: isMac ? 30 : 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(model.phase == .ready && store.canWrite ? CE.accent : CE.ink3)
            .disabled(model.phase != .ready || !store.canWrite)
            CECloseButton { dismiss() }
        }
        .padding(.horizontal, isMac ? 14 : 6).padding(.vertical, isMac ? 8 : 2)
    }
    private func icon(_ name: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).font(.ceSystem(size: 14, weight: .semibold)).frame(width: isMac ? 30 : 44, height: isMac ? 30 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(CE.ink2).help(label).accessibilityLabel(label)
    }

    @ViewBuilder private var state: some View {
        switch model.phase {
        case .ready: EmptyView()
        case .opening: EmptyTile(loading: true, title: String(localized: "화면을 여는 중이에요"), framed: false)
        case .off:
            EmptyTile(icon: "power", title: String(localized: "화면이 꺼져 있어요"), detail: model.startIssue, framed: false) {
                Button(model.starting ? String(localized: "켜는 중…") : String(localized: "program.start_again", defaultValue: "다시 켜기")) { Task { await model.turnOn() } }
                    .ceProminentButton().disabled(model.starting || !store.canWrite)
            }
        case .turningOn: EmptyTile(loading: true, title: String(localized: "화면을 켜는 중이에요"), framed: false)
        case .approval:
            EmptyTile(icon: "hourglass", title: String(localized: "승인을 기다리는 중"), detail: String(localized: "이 화면을 닫고 결재함에서 답해 주세요. 승인하면 화면이 켜져요."), framed: false) {
                Button("다시 확인") { Task { await model.open() } }.ceSecondaryButton()
            }
        case .failed(let why):
            EmptyTile(icon: "exclamationmark.circle", title: String(localized: "화면을 열 수 없어요"), detail: why, framed: false) {
                Button("다시 시도") { Task { await model.open() } }.ceSecondaryButton()
            }
        }
    }

    private func reload() {
        if model.phase == .ready { browser?.webView.reload() } else { Task { await model.open() } }
    }
    private func draw() {
        notice = nil
        let path = model.path
        browser?.snapshot { image in
            if let image { sketch = PreviewSketchImage(image: image, path: path) } else { notice = String(localized: "화면을 그림으로 옮기지 못했어요. 다시 눌러 주세요.") }
        }
    }
}

@MainActor private func openInBrowser(_ url: URL) {
    #if os(macOS)
    NSWorkspace.shared.open(url)
    #else
    UIApplication.shared.open(url)
    #endif
}

/// 화면 그림 위에 손가락이나 마우스로 표시하고, 한마디를 적어 보낸다.
private struct PreviewFeedbackSheet: View {
    @Environment(AppStore.self) private var store
    let run: ProgramRun
    let image: CGImage
    let path: String
    let onDone: (AppStore.PreviewFeedbackResult) -> Void
    @State private var strokes: [PreviewStroke] = []
    @State private var drawing: PreviewStroke = []
    @State private var comment = ""
    @State private var sending = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    var body: some View {
        CESheet(String(localized: "의견 보내기"), subtitle: String(localized: "고칠 곳을 그림 위에 표시해 주세요"), icon: "pencil.tip", width: 720) {
            VStack(alignment: .leading, spacing: 12) {
                canvas
                HStack(spacing: 12) {
                    Button("표시 지우기") { strokes = [] }.ceSecondaryButton().controlSize(.small).disabled(strokes.isEmpty || sending)
                    Spacer(minLength: 0)
                }
                TextField("어떻게 바꾸면 좋을까요?", text: $comment, axis: .vertical)
                    .lineLimit(2...5).focused($focused).ceField(focused: focused).disabled(sending)
                if let failure { ErrorLine(text: failure) }
            }
        } footer: {
            Button { send() } label: { Text(sending ? "보내는 중…" : "보내기") }
                .ceProminentButton()
                .disabled(sending || !store.canWrite || (strokes.isEmpty && comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
        }
        .interactiveDismissDisabled(sending || !strokes.isEmpty || !drawing.isEmpty || !comment.isEmpty)
        .holdsForNotification(sending || !strokes.isEmpty || !comment.isEmpty)
    }

    private var canvas: some View {
        Image(decorative: image, scale: 1).resizable().aspectRatio(contentMode: .fit)
            .overlay {
                GeometryReader { place in
                    let size = place.size, lines = strokes + [drawing]
                    Canvas { context, _ in
                        for stroke in lines {
                            context.stroke(Self.line(stroke, in: size), with: .color(Color(red: 1, green: 0.18, blue: 0.2)),
                                           style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                        }
                    }
                    .contentShape(Rectangle())
                    .highPriorityGesture(DragGesture(minimumDistance: 0, coordinateSpace: .local)
                        .onChanged { drawing.append(Self.point($0.location, in: size)) }
                        .onEnded { _ in if !drawing.isEmpty { strokes.append(drawing) }; drawing = [] })
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
            .frame(maxWidth: .infinity, maxHeight: isMac ? 420 : 380)
            .accessibilityElement()
            .accessibilityLabel("미리 보기 화면 그림")
            .allowsHitTesting(!sending)
    }
    nonisolated private static func point(_ at: CGPoint, in size: CGSize) -> CGPoint {
        CGPoint(x: min(max(at.x / max(size.width, 1), 0), 1), y: min(max(at.y / max(size.height, 1), 0), 1))
    }
    nonisolated private static func line(_ stroke: PreviewStroke, in size: CGSize) -> Path {
        var path = Path()
        guard let first = stroke.first else { return path }
        let at = { (point: CGPoint) in CGPoint(x: point.x * size.width, y: point.y * size.height) }
        path.move(to: at(first))
        for next in stroke.count == 1 ? stroke : Array(stroke.dropFirst()) { path.addLine(to: at(next)) }
        return path
    }

    private func send() {
        guard !sending else { return }
        sending = true; failure = nil
        Task {
            defer { sending = false }
            guard let data = PreviewFeedback.render(image, strokes: strokes) else {
                failure = String(localized: "그림을 만들지 못했어요. 닫고 다시 표시해 주세요."); return
            }
            let result = await store.sendPreviewFeedback(run: run, path: path, comment: comment, image: data)
            if case .failed(let why) = result { failure = why } else { onDone(result) }
        }
    }
}

/// 대화의 `http://localhost:43007/cart` 링크로 연 때: 그 자리를 쓰는 프로그램을 찾아 미리 보기를 연다.
struct PreviewLinkView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let link: PreviewLink
    @State private var checked = false

    var body: some View {
        if let run = store.programs.list(in: store.selectedProjectID).first(where: { $0.screen && $0.port == link.port }) {
            PreviewView(target: PreviewTarget(run: run, path: link.path))
        } else {
            CESheet(String(localized: "미리 보기"), icon: "macwindow", width: 440) {
                EmptyTile(icon: checked ? "power" : nil, loading: !checked,
                          title: checked ? String(localized: "이 주소로 켜 둔 화면이 없어요") : String(localized: "화면을 찾는 중이에요"),
                          detail: checked ? store.programs.failure ?? String(localized: "팀에게 화면을 다시 켜 달라고 말해 주세요.") : nil, framed: false) {
                    // 이 Mac 의 주소라, 앱이 그 Mac 에서 돌 때만 브라우저로도 열린다.
                    if checked, store.serverIsThisMac, let url = URL(string: "http://localhost:\(link.port)\(link.path)") {
                        Button("브라우저로 열기") { openInBrowser(url); dismiss() }.ceSecondaryButton()
                    }
                }
            }
            .task { await store.loadPrograms(); checked = true }
            .modifier(ProgramsFollowing())
        }
    }
}
