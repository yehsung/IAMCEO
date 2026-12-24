import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Artifact

struct ArtifactViewer: View {
    @Environment(AppStore.self) private var store
    let file: FileDoc
    /// Set only together with the compiled network block rule, so a preview never renders without it. The reader owns
    /// it so its header can offer 크게 보기.
    @Binding var loaded: LoadedArtifact?
    @Binding var enlarged: Bool
    @State private var loading = false
    @State private var error: String?
    /// The page height reported by the fitted preview (0 until measured).
    @State private var pageHeight: CGFloat = 0
    /// 높이가 뷰포트를 따라 커지는 페이지. 이런 페이지의 높이를 기억하면 다시 열 때마다 그만큼 더 커진다.
    @State private var viewportBound = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.readerReady) private var ready

    /// One height from the first frame to the drawn page (A-70): the page's last measured height when it was opened
    /// before, 360 the first time. The loading frame, the unmeasured page and the page share it, so nothing jumps.
    private var reservedHeight: CGFloat { ArtifactHeights.byFile[file.id] ?? 360 }
    private static let coverTimeout: Duration = .seconds(10)

    private var unavailableReason: String? {
        if store.api == nil { return String(localized: "서버에 연결되면 미리보기를 열 수 있습니다.") }
        return nil
    }

    var body: some View {
        Group {
            if let loaded { preview(loaded) }
            else if error == nil && unavailableReason == nil { placeholder }
            else { gate }
        }
        // Opens by itself, as on the web: the page is always drawn protected (isolated scripts, no network, confirmed external links),
        // so there is nothing to confirm first. The gate stays only for a failure (다시 시도) or no host.
        .task(id: file.id) { if loaded == nil { await load() } }
        .sheet(isPresented: $enlarged) {
            if let loaded { ArtifactFullView(title: file.title, artifact: loaded) }
        }
    }

    /// While the page loads: a quiet frame of the preview's size, so the reader does not jump when it appears.
    private var placeholder: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("페이지를 불러오는 중입니다").font(CEFont.note).foregroundStyle(CE.ink2)
        }
        .frame(maxWidth: .infinity)
        .frame(height: reservedHeight)
        .background(CE.bg.opacity(0.6), in: RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
        .accessibilityElement(children: .combine)
    }

    /// Shown only when the page cannot be drawn: no host (sample data, offline) or a failed load, with 다시 시도.
    private var gate: some View {
        VStack(alignment: .leading, spacing: CESpace.m) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "lock.shield").font(.ceSystem(size: 17, weight: .medium)).foregroundStyle(CE.accent)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 4) {
                    Text("팀원이 만든 페이지입니다").font(CEFont.rowTitle).foregroundStyle(CE.ink)
                    Text("인터넷에 연결하지 않고 안전하게 엽니다.")
                        .font(gateNoteFont).foregroundStyle(CE.ink2)
                        .lineSpacing(CELeading.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: CESpace.m) {
                Button { Task { await load() } } label: {
                    Text(loading ? "불러오는 중입니다" : error == nil ? "미리보기 열기" : "다시 시도")
                }
                .ceProminentButton()
                .controlSize(.regular)
                .disabled(loading || unavailableReason != nil)
                if loading { ProgressView().controlSize(.small) }
                if let reason = unavailableReason {
                    Text(reason).font(gateNoteFont).foregroundStyle(CE.ink2)
                        .lineSpacing(CELeading.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.leading, 32)
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(CEFont.note).foregroundStyle(CE.danger)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 32)
            }
        }
        .padding(CESpace.l)
        // Height follows the notice; only the loaded preview reserves a tall frame.
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .recessed(radius: 14)
    }

    private var gateNoteFont: Font { isMac ? .ceSystem(size: 13) : CEFont.secondary }

    /// The page alone (web .afr-stage): 크게 보기 lives in the reader header, so the frame starts right under the summary.
    private func preview(_ artifact: LoadedArtifact) -> some View {
        // As tall as the page once measured (the web's frame grows the same way); the reserved height until then,
        // under a loading cover (web ArtifactFrame) so an empty frame never shows. The cover fades and the height
        // eases to the page's own.
        SandboxedHTML(html: artifact.html, rule: artifact.rule, title: file.title, height: $pageHeight, viewportBound: $viewportBound)
            .frame(maxWidth: .infinity)
            .frame(height: pageHeight > 0 ? max(pageHeight, 120) : reservedHeight)
            .overlay {
                ZStack {
                    if pageHeight == 0 {
                        ZStack {
                            CE.bg
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("페이지를 불러오는 중입니다").font(CEFont.note).foregroundStyle(CE.ink2)
                            }
                        }
                        .transition(.opacity)
                    }
                }
                .animation(isMac ? CEMotion.fade : nil, value: pageHeight == 0)
            }
            // Mac 은 덮개만 스러진다. 페이지의 높이를 움직이면 그동안 매 프레임 페이지를 다시 놓는다.
            .animation(reduceMotion || isMac ? nil : .easeOut(duration: 0.18), value: pageHeight)
            .onChange(of: pageHeight) { _, height in if height > 0, !viewportBound { ArtifactHeights.byFile[file.id] = max(height, 120) } }
            .onChange(of: viewportBound) { _, bound in if bound { ArtifactHeights.byFile[file.id] = nil } }
            // 높이 보고가 끝내 오지 않아도 '불러오는 중' 덮개가 영영 남지 않게, 잡아 둔 높이로 페이지를 보여 준다.
            .task(id: file.id) {
                do { try await Task.sleep(for: Self.coverTimeout) } catch { return }
                if pageHeight == 0 { pageHeight = reservedHeight }
            }
            .background(CE.bg)
            .clipShape(RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
            .accessibilityLabel("\(file.title) 미리보기")
    }

    private func load() async {
        guard let api = store.api, !loading else { return }
        loading = true; error = nil
        defer { loading = false }
        // Fail closed: without the block rule the page is not fetched or shown at all.
        guard let rule = await artifactBlockRule() else {
            error = String(localized: "페이지를 안전하게 열 준비가 되지 않았습니다. 다시 시도해 주세요.")
            return
        }
        do {
            let html = try await FileResources.artifact(file.id, api: api)
            guard store.stillCurrent(api, project: file.projectId), !Task.isCancelled else { return }
            await ReaderEntrance.put(ready) { loaded = LoadedArtifact(html: html, rule: rule) }
        } catch {
            self.error = friendlyLoadError(error, what: "페이지")
        }
    }
}

/// Last measured page height per file for this app run, so reopening a page reserves its real height at once.
@MainActor private enum ArtifactHeights { static var byFile: [String: CGFloat] = [:] }

struct LoadedArtifact {
    let html: String
    let rule: WKContentRuleList
}

/// 크게 보기: the same protected preview in a large popup (CESheet frame, the page fills the body).
/// Mac: opens at 1180 × 840, fitted inside a smaller display; the CESheet frame follows the sheet's size. (A Mac sheet
/// opens at its minimum width, so the large width is the minimum; the height starts at its ideal and can change.)
private struct ArtifactFullView: View {
    let title: String
    let artifact: LoadedArtifact
    var body: some View {
        #if os(macOS)
        GeometryReader { proxy in sheet(width: proxy.size.width) }
            .frame(minWidth: FileSheetSize.ideal.width, maxWidth: .infinity,
                   minHeight: 420, idealHeight: FileSheetSize.ideal.height, maxHeight: .infinity)
        #else
        sheet(width: 520)
        #endif
    }

    private func sheet(width: CGFloat) -> some View {
        CESheet(title.isEmpty ? String(localized: "제목 없는 자료") : title, icon: "macwindow", width: width, scrolls: false) {
            SandboxedHTML(html: artifact.html, rule: artifact.rule, title: title)
                .clipShape(RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                #if os(iOS)
                .padding(.bottom, CESpace.l)
                #endif
                .accessibilityLabel("\(title) 미리보기")
        }
    }
}
