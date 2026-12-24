import CoreGraphics
import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

// 0.4.0 미리 보기: 팀이 이 Mac 에서 켜 둔 화면을 앱에서 본다. 여기는 셈과 상태만 있다(웹 화면은 Services/PreviewWebView.swift).

/// 대화 글이나 줄에서 연 화면 하나. path 는 '/cart?x=1#top' 처럼 화면 안의 자리다.
struct PreviewLink: Hashable, Sendable {
    let port: Int
    let path: String

    /// `http://localhost:43007/cart` 꼴만. 다른 주소는 nil 이고 예전처럼 연다.
    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.scheme?.lowercased() == "http",
              let host = parts.host, PreviewNavigation.isLoopback(host), let port = parts.port, parts.user == nil, parts.password == nil else { return nil }
        self.port = port
        path = PreviewNavigation.path(url)
    }
}

/// 표 하나로 여는 길. 암호가 들어 있어 기록이나 저장에 남기지 않는다.
struct PreviewRoute: Equatable, Sendable {
    let ticket: PreviewTicket
    /// 앱이 지금 연결된 서버의 이름. 같은 자리의 다른 포트가 문이다.
    let proxyHost: String
    /// *.localhost 를 문으로 보내지 않는 기기에서 쓰는 다른 이름.
    var usesAddress = false
    var host: String { usesAddress ? ticket.address ?? ticket.host : ticket.host }

    func url(_ path: String) -> URL? { URL(string: "http://\(host):\(ticket.port)" + (path.hasPrefix("/") ? path : "/" + path)) }
}

/// 미리 보는 화면이 어디로 갈 수 있는가. 이 화면의 주소만 안에서 열고, 바깥 웹 주소는 묻고 나서 기본 브라우저로 연다.
enum PreviewNavigation {
    enum Decision: Equatable {
        case allow
        /// 화면이 스스로를 localhost 로 부른 링크. 같은 화면의 이 자리로 바꿔 연다.
        case move(String)
        case ask(URL)
        case block
    }

    static func isLoopback(_ host: String) -> Bool { ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased()) }
    static func path(_ url: URL) -> String {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "/" }
        return (parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath)
            + (parts.percentEncodedQuery.map { "?" + $0 } ?? "") + (parts.percentEncodedFragment.map { "#" + $0 } ?? "")
    }

    static func decide(_ url: URL?, route: PreviewRoute, mainFrame: Bool) -> Decision {
        guard let url, let scheme = url.scheme?.lowercased() else { return .block }
        guard mainFrame else { return ["http", "https", "about", "data", "blob"].contains(scheme) ? .allow : .block }
        if url.absoluteString == "about:blank" { return .allow }
        guard scheme == "http" || scheme == "https", let host = url.host()?.lowercased(), url.user == nil, url.password == nil else { return .block }
        if scheme == "http", url.port == route.ticket.port {
            if host == route.host.lowercased() { return .allow }
            if isLoopback(host) { return .move(path(url)) }
        }
        // 이 화면의 다른 이름·다른 포트와 이 기기 자신은 열지 않는다. 휴대폰에서는 아무 데도 닿지 않는 주소다.
        if isLoopback(host) || host == route.ticket.host.lowercased() || host == route.ticket.address { return .block }
        return .ask(url)
    }
}

/// 화면을 열지 못했을 때 다음에 할 일. 표는 한 번만 새로 받는다: 12시간이 지났거나 서버가 다시 켜진 경우만 풀린다.
enum PreviewRecovery: Equatable {
    enum Failure: Equatable {
        /// 문이 거절했거나 그 뒤의 프로그램에 닿지 못했다.
        case refused
        /// 이름이나 자리에 닿지 못했다.
        case unreachable
        case other
    }
    case useAddress, renew, stop

    static func next(_ failure: Failure, usesAddress: Bool, hasAddress: Bool, renewed: Bool) -> PreviewRecovery {
        if failure == .unreachable, hasAddress, !usesAddress { return .useAddress }
        return renewed ? .stop : .renew
    }
    /// WebKit 이 준 오류를 나눈다. 스스로 멈춘 것(다른 자리로 옮김, 내려받기 막음)이면 nil.
    static func failure(_ error: NSError) -> Failure? {
        if error.domain == "WebKitErrorDomain", error.code == 102 { return nil }
        if error.domain == NSURLErrorDomain {
            switch error.code {
            case NSURLErrorCancelled: return nil
            case NSURLErrorUserAuthenticationRequired, NSURLErrorUserCancelledAuthentication: return .refused
            case NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed: return .unreachable
            default: return .other
            }
        }
        // CFNetwork 의 프록시 오류(306~312).
        if error.domain == "kCFErrorDomainCFNetwork", (306...312).contains(error.code) { return .refused }
        return .other
    }
}

/// 미리 보기 화면이 서버에 묻는 것. 시험이 바꿔 넣는다.
protocol PreviewService: Sendable {
    func previewTicket(runID: String) async throws -> PreviewTicket
    func runs(projectID: String) async throws -> ProgramRunList
    func startRun(id: String) async throws -> ProgramRun
}
extension APIClient: PreviewService {}

@MainActor @Observable final class PreviewModel {
    enum Phase: Equatable {
        case opening, ready, off, failed(String)
        /// 켜는 중. 서버는 '켜기'에 바로 답하고, 화면이 열릴 때까지는 몇 초가 더 걸린다.
        case turningOn
        /// 켜도 되는지 결재함에서 묻고 있다.
        case approval
    }
    private(set) var run: ProgramRun
    private(set) var phase = Phase.opening
    private(set) var starting = false
    /// 켜지 못했거나 켜다가 멈춘 이유.
    private(set) var startIssue: String?
    @ObservationIgnored private(set) var route: PreviewRoute?
    /// 지금 보는 자리. 표를 새로 받으면 이 자리를 다시 연다.
    var path: String
    var canGoBack = false
    /// 바깥 주소로 가려는 것. 묻고 나서 연다.
    var leaving: URL?
    var blockedDownload = false
    /// 지금 연결된 서버와 그 이름. 다시 연결되면 새 것으로 바뀌고, 끊긴 동안에는 nil 이다.
    typealias Connection = @MainActor () -> (service: any PreviewService, host: String)?
    @ObservationIgnored private let connection: Connection
    @ObservationIgnored private var renewed = false
    @ObservationIgnored private var ticket = 0
    /// 켜지는지 다시 볼 때까지 쉬는 시간과 볼 횟수(약 1분). 시험이 바꿔 넣는다.
    @ObservationIgnored var pause: @MainActor () async throws -> Void = { try await Task.sleep(for: .seconds(1.5)) }
    static let looks = 40
    /// 웹 화면이 채운다.
    @ObservationIgnored var show: (@MainActor (PreviewRoute, String) -> Void)?

    init(run: ProgramRun, path: String = "/", connection: @escaping Connection) {
        self.run = run; self.path = path; self.connection = connection
    }

    func open() async { renewed = false; startIssue = nil; await connect() }
    /// 화면을 닫았다. 도는 확인을 멈춘다.
    func leave() { ticket &+= 1 }

    private func connect() async {
        ticket &+= 1
        let mine = ticket
        guard let (service, host) = connection() else { phase = .failed(String(localized: "서버와 연결된 뒤 열 수 있어요")); return }
        phase = .opening
        do {
            let next = try await service.previewTicket(runID: run.id)
            guard mine == ticket else { return }
            let route = PreviewRoute(ticket: next, proxyHost: host, usesAddress: self.route?.usesAddress == true && next.address != nil)
            self.route = route
            show?(route, path)
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            // 표를 받지 못한 까닭이 '꺼짐'인지 지금의 목록으로 가른다.
            if (error as? APIError)?.status == 409, let latest = try? await service.runs(projectID: run.projectId).runs.first(where: { $0.id == run.id }) {
                guard mine == ticket else { return }
                run = latest
                switch latest.state {
                case .running: break
                case .starting: await waitUntilOn(); return
                case .waiting: phase = .approval; return
                case .stopped, .failed, .unknown: phase = .off; return
                }
            }
            guard mine == ticket else { return }
            phase = .failed(friendlyLoadError(error, what: "화면", verb: "열지"))
        }
    }

    /// 켜는 중인 프로그램이 켜질 때까지 보다가 연다. 꺼졌거나 묻는 중이면 connect 가 그렇게 보인다.
    private func waitUntilOn() async {
        ticket &+= 1
        let mine = ticket
        phase = .turningOn
        for _ in 0..<Self.looks {
            do { try await pause() } catch { return }
            guard mine == ticket else { return }
            // 그사이 연결이 끊겼으면 다음에 다시 본다.
            guard let service = connection()?.service, let latest = try? await service.runs(projectID: run.projectId).runs.first(where: { $0.id == run.id }) else { continue }
            guard mine == ticket else { return }
            run = latest
            if latest.state == .starting { continue }
            if latest.state == .failed { startIssue = ProgramText.state(latest) }
            await connect(); return
        }
        guard mine == ticket else { return }
        phase = .failed(String(localized: "아직 켜는 중이에요. 잠시 뒤 다시 시도해 주세요."))
    }

    func finished() {
        guard phase == .opening else { return }
        phase = .ready; renewed = false
    }

    func failed(_ failure: PreviewRecovery.Failure) async {
        // 꺼졌거나 켜는 중이면 앞 화면의 늦은 실패다.
        guard let route, ![.off, .turningOn, .approval].contains(phase) else { return }
        switch PreviewRecovery.next(failure, usesAddress: route.usesAddress, hasAddress: route.ticket.address != nil, renewed: renewed) {
        case .useAddress:
            let next = PreviewRoute(ticket: route.ticket, proxyHost: route.proxyHost, usesAddress: true)
            self.route = next; phase = .opening
            show?(next, path)
        case .renew:
            renewed = true
            await connect()
        case .stop:
            phase = .failed(String(localized: "화면을 열지 못했어요. 프로그램이 아직 준비 중일 수 있어요. 잠시 뒤 다시 시도해 주세요."))
        }
    }

    func turnOn() async {
        guard !starting, let service = connection()?.service else { return }
        starting = true; startIssue = nil
        defer { starting = false }
        do {
            run = try await service.startRun(id: run.id)
            renewed = false
            switch run.state {
            case .starting: await waitUntilOn()
            case .waiting: phase = .approval
            case .running, .stopped, .failed, .unknown: await open()
            }
        } catch {
            startIssue = (error as? APIError).flatMap { $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) }
                ?? String(localized: "켜지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.")
        }
    }
}

// MARK: - 의견 보내기

/// 화면 그림 위에 그은 선 하나. 점은 그림 안의 자리(0~1)다.
typealias PreviewStroke = [CGPoint]

enum PreviewFeedback {
    /// 대화로 보낼 글. 주소의 `?` 뒤에는 로그인 값이 들어 있을 수 있어 늘 뺀다.
    static func text(comment: String, name: String, port: Int, path: String) -> String {
        let source = String(localized: "[\(name)] 화면을 보고 남긴 의견이에요: http://localhost:\(String(port))\(place(path))")
        let comment = comment.trimmingCharacters(in: .whitespacesAndNewlines)
        return comment.isEmpty ? source : comment + "\n\n" + source
    }
    /// `/#/cart` 처럼 화면을 가르는 `#/` 만 남긴다. 다른 `#` 뒤는 뺀다.
    static func place(_ path: String) -> String {
        let halves = path.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let page = String(halves[0].prefix { $0 != "?" })
        guard halves.count == 2, halves[1].hasPrefix("/") else { return page }
        return page + "#" + String(halves[1].prefix { $0 != "?" && $0 != "&" })
    }
    /// 그림에 빨간 선을 그려 넣은 JPEG.
    static func render(_ image: CGImage, strokes: [PreviewStroke], maxSide: CGFloat = 2400) -> Data? {
        let scale = min(1, maxSide / CGFloat(max(image.width, image.height, 1)))
        let width = max(1, Int(CGFloat(image.width) * scale)), height = max(1, Int(CGFloat(image.height) * scale))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let full = CGRect(x: 0, y: 0, width: width, height: height)
        // JPEG 에는 투명이 없어 빈 곳을 흰색으로 둔다.
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); context.fill(full)
        context.interpolationQuality = .high
        context.draw(image, in: full)
        context.setStrokeColor(CGColor(red: 1, green: 0.18, blue: 0.2, alpha: 1))
        context.setLineWidth(max(4, CGFloat(max(width, height)) * 0.005)); context.setLineCap(.round); context.setLineJoin(.round)
        for stroke in strokes {
            guard let first = stroke.first else { continue }
            let at = { (point: CGPoint) in CGPoint(x: point.x * CGFloat(width), y: (1 - point.y) * CGFloat(height)) }
            context.move(to: at(first))
            if stroke.count == 1 { context.addLine(to: at(first)) } else { stroke.dropFirst().forEach { context.addLine(to: at($0)) } }
            context.strokePath()
        }
        let data = NSMutableData()
        guard let result = context.makeImage(), let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(output, result, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(output) ? data as Data : nil
    }
}

extension AppStore {
    enum PreviewFeedbackResult: Equatable {
        case sent
        /// 쓰던 글이 있어 그 글에 이어 넣어 두었다.
        case kept
        /// 보내지 못해 입력창에 남아 있다.
        case unsent
        /// 보냈지만 받았는지 모르거나, 보내지 못한 메시지로 대화에 남아 있다.
        case unconfirmed
        /// 아무 데도 남지 않았다. 의견 화면에서 다시 보낸다.
        case failed(String)

        /// 의견 화면을 닫은 뒤 미리 보기 위에 보일 말.
        var notice: String {
            switch self {
            case .sent: String(localized: "의견을 보냈어요")
            case .kept: String(localized: "쓰던 글이 있어 입력창에 이어 넣어 두었어요. 대화에서 확인하고 보내 주세요.")
            case .unsent: String(localized: "보내지 못했어요. 입력창에 넣어 두었으니 대화에서 다시 보내 주세요.")
            case .unconfirmed: String(localized: "보냈는지 확인하지 못했어요. 대화에서 확인해 주세요.")
            case .failed(let why): why
            }
        }
        /// 보내기가 끝난 뒤의 결과. 보내지 못한 글은 입력창으로 돌아오지만, 답을 잃은 글은 돌아오지 않는다.
        static func after(sent: Bool, text: String, draft: String) -> Self { sent ? .sent : draft.contains(text) ? .unsent : .unconfirmed }
    }
    /// 화면을 보고 쓴 의견을 지금 프로젝트의 대화로 보낸다(그림은 첨부). 쓰던 글이 있으면 보내지 않고 입력창에 이어 넣는다.
    func sendPreviewFeedback(run: ProgramRun, path: String, comment: String, image: Data) async -> PreviewFeedbackResult {
        guard selectedProjectID == run.projectId, canWrite else {
            return .failed(writeBlockedReason ?? String(localized: "연결을 확인한 뒤 다시 보내 주세요."))
        }
        let key = DraftStore.key(project: run.projectId, target: nil)
        drafts.commitEditors(for: key)
        guard let file = await upload(data: image, filename: "preview.jpg", mime: "image/jpeg") else {
            return .failed(errorMessage.map(friendlyError) ?? String(localized: "그림을 올리지 못했어요. 다시 보내 주세요."))
        }
        let text = PreviewFeedback.text(comment: comment, name: run.name, port: run.port ?? 0, path: path)
        drafts.commitEditors(for: key)
        let typed = drafts.text(for: key)
        guard typed.isEmpty, drafts.files(for: key).allSatisfy({ $0.id == file.id }) else {
            drafts.setText(typed.isEmpty ? text : typed + "\n\n" + text, for: key)
            return .kept
        }
        drafts.setText(text, for: key)
        // 실패하면 이유는 입력창 위에도 보인다.
        let sent = await ComposerBar.submit(in: self, targetMemberID: nil)
        return .after(sent: sent, text: text, draft: drafts.text(for: key))
    }

    /// 대화 글의 localhost 링크가 이 프로젝트에서 켜 둔 화면을 가리키는가. 아니면 예전처럼 연다.
    func previewLink(_ url: URL) -> PreviewLink? {
        guard usesPrograms, serverFeatures.preview, let link = PreviewLink(url),
              (43_000...43_099).contains(link.port) || programs.list(in: selectedProjectID).contains(where: { $0.port == link.port }) else { return nil }
        return link
    }
}
