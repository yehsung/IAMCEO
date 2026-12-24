import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Sandboxed artifact web view (security settings must not change)
// 격리 규칙·차단 규칙·탐색 정책·웹뷰는 Services/ArtifactSandbox.swift 에 있다. 여기는 바깥 링크를 열지 묻는 화면이다.

struct SandboxedHTML: View {
    let html: String
    let rule: WKContentRuleList
    var title: String? = nil
    var height: Binding<CGFloat>? = nil
    /// 맞춤 미리보기에서: 페이지 높이가 뷰포트를 따라 커지는 것으로 판정됐는지.
    var viewportBound: Binding<Bool>? = nil
    @State private var pendingLink: String?
    var body: some View {
        SandboxedHTMLSurface(html: html, rule: rule, title: title, height: height, viewportBound: viewportBound, onLink: { pendingLink = $0 })
            .alert(String(localized: "바깥 링크를 엽니다: ") + (pendingLink ?? ""),
                   isPresented: Binding(get: { pendingLink != nil }, set: { if !$0 { pendingLink = nil } })) {
                if let pendingLink, let url = ArtifactKit.externalURL(pendingLink) {
                    Button("브라우저에서 열기") {
                        #if os(macOS)
                        NSWorkspace.shared.open(url)
                        #else
                        UIApplication.shared.open(url)
                        #endif
                        self.pendingLink = nil
                    }
                }
                Button("취소", role: .cancel) { pendingLink = nil }
            } message: {
                if ArtifactKit.externalURL(pendingLink ?? "") == nil { Text("이 주소는 브라우저에서 열 수 없습니다.") }
            }
    }
}
