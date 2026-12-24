import Combine
import Foundation
import Network
import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 0.4.0 미리 보기의 웹 화면. 아티팩트 격리(ArtifactSandbox)와 다른 길이다: 팀이 만들고 있는 앱을 스크립트까지 그대로 돌린다.
// 지키는 것
// - 앱의 접속 코드·쿠키·저장 값은 넘기지 않는다. 저장소는 이 화면을 여는 동안만 메모리에 있다(nonPersistent).
// - 앱과 말을 주고받는 통로(메시지 처리기, 심은 스크립트)를 두지 않는다. 페이지는 앱의 기능을 부를 수 없다.
// - 큰 틀은 표의 주소에서만 움직인다. 카메라·마이크·움직임 센서와 내려받기는 막는다.
// - 표의 암호는 문(프록시)에만 쓰고 기록하지 않는다.

extension PreviewRoute {
    /// 이 화면의 주소만 문으로 보낸다. 페이지가 쓰는 바깥 글꼴·그림은 기기가 바로 받는다.
    /// 다른 이름(10.x)을 쓸 때는 이름으로 가를 수 없어 모두 문으로 보낸다. 문은 이 화면 말고는 거절한다.
    var proxy: ProxyConfiguration? {
        guard let number = UInt16(exactly: ticket.proxyPort), let port = NWEndpoint.Port(rawValue: number) else { return nil }
        let name = proxyHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        var proxy = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: NWEndpoint.Host(name), port: port), tlsOptions: nil)
        proxy.applyCredential(username: ticket.username, password: ticket.password)
        proxy.matchDomains = usesAddress ? [] : ["localhost"]
        proxy.allowFailover = false
        return proxy
    }
}

@MainActor final class PreviewBrowser: NSObject, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    private let model: PreviewModel
    private var watching: Set<AnyCancellable> = []
    private var refused = false
    private var reloads = 0

    init(model: PreviewModel) {
        self.model = model
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = true
        webView.publisher(for: \.canGoBack).sink { [weak model] value in
            if model?.canGoBack != value { model?.canGoBack = value }
        }.store(in: &watching)
        // 스크립트가 주소만 바꾸는 화면도 있어 주소를 지켜본다. 표를 새로 받으면 이 자리를 다시 연다.
        webView.publisher(for: \.url).sink { [weak model] url in
            guard let model, let url, let route = model.route, url.host()?.lowercased() == route.host.lowercased() else { return }
            model.path = PreviewNavigation.path(url)
        }.store(in: &watching)
        model.show = { [weak self] route, path in self?.show(route, path: path) }
    }

    private func show(_ route: PreviewRoute, path: String) {
        guard let proxy = route.proxy, let url = route.url(path) else { fail(.other); return }
        refused = false
        // 같은 저장소의 문만 바꾼다. 화면 안에서 한 로그인은 표가 바뀌어도 이어진다.
        webView.configuration.websiteDataStore.proxyConfigurations = [proxy]
        webView.load(URLRequest(url: url))
    }

    func close() {
        model.show = nil
        watching = []
        webView.stopLoading()
        webView.navigationDelegate = nil; webView.uiDelegate = nil
        // 페이지가 뒤에서 계속 돌거나 소리를 내지 않게 비운다.
        webView.loadHTMLString("", baseURL: nil)
        webView.configuration.websiteDataStore.proxyConfigurations = []
    }

    /// 지금 보이는 만큼의 그림.
    func snapshot(_ done: @escaping @MainActor (CGImage?) -> Void) {
        webView.takeSnapshot(with: nil) { image, _ in
            #if os(macOS)
            done(image?.cgImage(forProposedRect: nil, context: nil, hints: nil))
            #else
            done(image?.cgImage)
            #endif
        }
    }

    private func fail(_ failure: PreviewRecovery.Failure) {
        let model = model
        Task { await model.failed(failure) }
    }

    // MARK: 이동

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let route = model.route else { decisionHandler(.cancel); return }
        if navigationAction.shouldPerformDownload { model.blockedDownload = true; decisionHandler(.cancel); return }
        // 새 창으로 열려는 링크(targetFrame 없음)도 큰 틀과 같게 보고, 이 화면 안에서 연다.
        let newWindow = navigationAction.targetFrame == nil
        let url = navigationAction.request.url
        switch PreviewNavigation.decide(url, route: route, mainFrame: newWindow || navigationAction.targetFrame?.isMainFrame == true) {
        case .allow:
            decisionHandler(newWindow ? .cancel : .allow)
            if newWindow, let url { webView.load(URLRequest(url: url)) }
        case .move(let path):
            decisionHandler(.cancel)
            if let url = route.url(path) { webView.load(URLRequest(url: url)) }
        case .ask(let url):
            decisionHandler(.cancel)
            model.leaving = url
        case .block:
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        guard navigationResponse.canShowMIMEType, !disposition.hasPrefix("attachment") else {
            model.blockedDownload = true; decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { model.finished() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { ended(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { ended(error) }

    private func ended(_ error: any Error) {
        if refused { refused = false; fail(.refused); return }
        // 이미 보이던 화면에서 스스로 멈춘 이동(내려받기 막음, 다른 링크)은 실패가 아니다.
        if let failure = PreviewRecovery.failure(error as NSError) { fail(failure) } else if !webView.isLoading { model.finished() }
    }

    /// 웹 프로세스가 끝나면 빈 화면이 남는다. 두 번까지만 같은 자리를 다시 연다.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard reloads < 2, let route = model.route else { fail(.other); return }
        reloads += 1
        show(route, path: model.path)
    }

    /// 문이 암호를 물으면 표의 것을 한 번 낸다. 그래도 거절이면 표가 끝난 것이다. 페이지가 묻는 로그인은 시스템의 처음 동작에 맡긴다.
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.proxyType != nil || space.port == model.route?.ticket.proxyPort else { completionHandler(.performDefaultHandling, nil); return }
        guard challenge.previousFailureCount == 0, let ticket = model.route?.ticket else {
            refused = true
            completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        completionHandler(.useCredential, URLCredential(user: ticket.username, password: ticket.password, persistence: .none))
    }

    // MARK: 기기 권한

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
    #if os(iOS)
    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
    #endif
}

/// 웹 화면을 SwiftUI 자리에 놓는다. 화면은 브라우저가 들고 있어, 의견을 쓰러 갔다 와도 그대로다.
#if os(macOS)
struct PreviewSurface: NSViewRepresentable {
    let browser: PreviewBrowser
    func makeNSView(context: Context) -> WKWebView { browser.webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
struct PreviewSurface: UIViewRepresentable {
    let browser: PreviewBrowser
    func makeUIView(context: Context) -> WKWebView { browser.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
