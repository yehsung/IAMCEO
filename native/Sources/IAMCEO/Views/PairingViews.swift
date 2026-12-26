import SwiftUI
import CoreImage
import CoreImage.CIFilterBuiltins
import AVFoundation
#if os(iOS)
import UIKit
import VisionKit
#endif

/// Shared recovery content for first connection and the shell's disconnected strip.
struct ConnectionRecoveryNotice: View {
    var rawError: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            InlineNotice(tone: .attention, title: String(localized: "Mac에 연결하지 못했습니다"),
                         detail: (rawError.map(ConnectionRecovery.reason) ?? String(localized: "연결을 확인해 주세요.")) + " " + ConnectionRecovery.checklist)
            if let rawError, !rawError.isEmpty {
                DisclosureGroup("자세히") { Text(rawError).font(CEFont.mono).textSelection(.enabled) }
            }
        }
    }
}

/// 처음 연결하는 사람에게 필요한 바깥 주소.
enum PairingSetupLinks {
    static let macApp = URL(string: "https://github.com/yehsung/IAMCEO/releases/latest")!
    static let tailscale = URL(string: "https://tailscale.com/download")!
    static let tailscaleDNS = URL(string: "https://login.tailscale.com/admin/dns")!
}

/// Crisp QR code for any text (CoreImage, no network).
struct QRCodeImage: View {
    let text: String
    var body: some View {
        if let image = Self.render(text) {
            Image(decorative: image, scale: 1)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
        } else {
            Color.clear
        }
    }
    static func render(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

// MARK: - Mac: show the QR

#if os(macOS)
/// Mac → 'iPhone 연결': a one-time QR (5 minutes) for the phone's camera.
struct MacPairingSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var start: PairStart?
    @State private var loading = false
    @State private var failure: String?
    @State private var connected = false

    private var urls: [URL] { (start?.urls ?? []).compactMap { (try? ServerEndpoint($0))?.url } }
    private var link: PairingLink? {
        guard let start else { return nil }
        return urls.isEmpty ? nil : PairingLink(code: start.code, urls: urls)
    }
    /// QR 대신 보일 안내. QR 을 보여도 되면 nil.
    private var blocker: PairingReadiness? {
        guard let start else { return nil }
        let readiness = PairingReadiness(urls: urls, tailnetSeen: start.tailnetSeen)
        return readiness == .ready ? nil : readiness
    }
    private var expiry: Date? { parseISODate(start?.expiresAt) }

    private static let qrSide: CGFloat = 216
    private static let steps = [
        String(localized: "iPhone과 이 Mac 모두 Tailscale을 켭니다."),
        String(localized: "iPhone 카메라로 QR을 비추고 뜨는 알림을 누릅니다."),
        // Says "if": the iPhone app released before the confirmation (0.2.2) connects without asking.
        String(localized: "IAMCEO 앱이 열립니다. 확인 창이 뜨면 주소를 보고 연결을 누릅니다."),
    ]

    var body: some View {
        CESheet(String(localized: "iPhone 연결"), subtitle: String(localized: "한 번만 쓰는 연결 QR입니다."), icon: "iphone", width: 440) {
            VStack(spacing: 20) {
                content
                    .frame(maxWidth: .infinity)
                stepList
            }
        }
        .task { await make() }
        .task(id: start?.code) {
            guard let start, !store.isDemo, let api = store.api else { return }
            // Optional authenticated status contract. Older servers return 404; expiry never means success.
            while !Task.isCancelled, parseISODate(start.expiresAt).map({ $0 > Date() }) == true {
                do {
                    let result: PairingCompletion = try await api.request("/api/pair/status?code=\(APIClient.segment(start.code))")
                    guard !Task.isCancelled, self.start?.code == start.code else { return }
                    if result.confirms(start.code) {
                        connected = true
                        try await Task.sleep(for: .seconds(1.5))
                        if !Task.isCancelled { dismiss() }
                        return
                    }
                } catch let error as APIError where [404, 405, 501].contains(error.status) { return }
                catch { if Task.isCancelled { return } }
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
            }
        }
    }

    @ViewBuilder private var content: some View {
        if connected {
            InlineNotice(tone: .success, icon: "checkmark.circle", title: String(localized: "연결됨"), detail: String(localized: "iPhone이 연결되었습니다."))
        } else if loading && start == nil {
            qrTile { ProgressView().controlSize(.small) }
                .accessibilityLabel("QR을 만드는 중입니다")
        } else if let failure {
            InlineNotice(tone: .danger, title: String(localized: "QR을 만들지 못했습니다"), detail: failure, actionTitle: String(localized: "다시 시도")) { Task { await make() } }
        } else if let blocker {
            blockerNotice(blocker)
        } else if let link, let expiry {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let left = Int(expiry.timeIntervalSince(context.date).rounded(.down))
                let hosts = Self.hostLine(link.urls)
                VStack(spacing: 12) {
                    if left > 0 {
                        QRCodeImage(text: link.url.absoluteString)
                            .frame(width: Self.qrSide, height: Self.qrSide)
                            .padding(14)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous))
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("iPhone 연결 QR 코드")
                    } else {
                        // Used up: no grey ghost of the old code, just the empty tile and the way to a new one.
                        qrTile {
                            VStack(spacing: 14) {
                                Image(systemName: "qrcode")
                                    .font(.ceSystem(size: 34, weight: .light)).foregroundStyle(CE.ink3)
                                    .accessibilityHidden(true)
                                Button("새 QR 만들기") { Task { await make() } }
                                    .ceProminentButton()
                                    .keyboardShortcut(.defaultAction)
                                    .disabled(loading)
                            }
                        }
                    }
                    countdown(left)
                    // The address of a used-up code is noise; its line keeps its place so the sheet does not jump.
                    Group {
                        if left > 0 {
                            Text(hosts)
                                .textSelection(.enabled)
                                .help(hosts)
                        } else {
                            Text(hosts).hidden().accessibilityHidden(true)
                        }
                    }
                    .font(CEFont.mono).foregroundStyle(CE.ink2)
                    .lineLimit(1).truncationMode(.middle)
                }
            }
        }
    }

    /// iPhone 이 붙을 수 없는 QR 은 보이지 않고, 무엇을 하면 되는지와 '다시 만들기'를 보인다.
    @ViewBuilder private func blockerNotice(_ blocker: PairingReadiness) -> some View {
        let remake = { () -> Void in Task { await make() } }
        VStack(spacing: 12) {
            switch blocker {
            case .needsTailscale:
                InlineNotice(tone: .attention, icon: "network.slash", title: String(localized: "이 Mac에 Tailscale이 필요합니다"),
                             detail: String(localized: "이 Mac에 Tailscale을 설치하고 켠 뒤 다시 만드세요. iPhone도 같은 계정으로 로그인해야 합니다."),
                             actionTitle: String(localized: "다시 만들기"), action: remake, actionDisabled: loading)
                Button("Tailscale 받기") { NSWorkspace.shared.open(PairingSetupLinks.tailscale) }.ceSecondaryButton().controlSize(.small)
            case .needsMagicDNS:
                InlineNotice(tone: .attention, icon: "network.slash", title: String(localized: "Tailscale의 MagicDNS가 필요합니다"),
                             detail: String(localized: "이 Mac의 Tailscale 이름을 찾지 못했습니다. iPhone은 숫자로 된 주소에 연결할 수 없습니다. Tailscale 관리 화면의 DNS 설정에서 MagicDNS가 꺼져 있으면 켜고 다시 만드세요."),
                             actionTitle: String(localized: "다시 만들기"), action: remake, actionDisabled: loading)
                Button("Tailscale 관리 화면") { NSWorkspace.shared.open(PairingSetupLinks.tailscaleDNS) }.ceSecondaryButton().controlSize(.small)
            case .tailscaleOff, .ready:
                InlineNotice(tone: .attention, icon: "network.slash", title: String(localized: "이 Mac의 Tailscale이 꺼져 있습니다"),
                             detail: String(localized: "iPhone이 닿을 Tailscale 주소가 없습니다. 이 Mac에서 Tailscale을 켠 뒤 다시 만드세요."),
                             actionTitle: String(localized: "다시 만들기"), action: remake, actionDisabled: loading)
            }
        }
    }

    /// The QR's addresses under it. With the HTTPS address on (C8) the same name comes as https and http; show it once.
    static func hostLine(_ urls: [URL]) -> String {
        var shown: Set<String> = []
        return urls.compactMap(\.host).filter { shown.insert($0).inserted }.joined(separator: " · ")
    }

    /// The white tile the QR sits on, also used empty (with a spinner) while the code is being made.
    private func qrTile<Inner: View>(@ViewBuilder _ inner: () -> Inner) -> some View {
        inner()
            .frame(width: Self.qrSide, height: Self.qrSide)
            .padding(14)
            .background(CE.macClean ? CE.palette.leadBubble : CE.wash.opacity(0.04), in: RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
    }

    /// Quiet pill under the QR: time left, or that it ran out.
    private func countdown(_ left: Int) -> some View {
        HStack(spacing: 5) {
            Image(systemName: left > 0 ? "clock" : "clock.badge.exclamationmark")
                .font(.ceSystem(size: 10.5, weight: .semibold))
            Text(left > 0 ? "\(left / 60):\(String(format: "%02d", left % 60)) 남음" : "시간이 지났습니다")
                .monospacedDigit()
        }
        .font(CEFont.meta.weight(.medium))
        .foregroundStyle(left > 0 ? CE.ink2 : CE.attention)
        .padding(.horizontal, 10).frame(height: 24)
        .background(CE.wash.opacity(0.06), in: CECapsule())
        .overlay { CECapsule().strokeBorder(CE.setupRim(CE.line)) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(left > 0 ? "\(left / 60)분 \(left % 60)초 동안 한 번 쓸 수 있습니다" : "QR 시간이 지났습니다")
    }

    /// How it works, as a calm numbered list: small muted numerals, no filled circles (web .su-card__points 13.5 at
    /// 1.5, ink-2).
    private var stepList: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(Self.steps.enumerated()), id: \.offset) { index, text in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(index + 1)").font(CEFont.meta.weight(.semibold)).monospacedDigit()
                        .foregroundStyle(CE.ink3).frame(width: 12, alignment: .trailing)
                    Text(text).font(CEFont.note).foregroundStyle(CE.ink2)
                        .ceLineHeight(13.5, 1.5)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.macClean ? CE.palette.leadBubble : CE.wash.opacity(0.03), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
    }

    private func make() async {
        loading = true; failure = nil; connected = false
        defer { loading = false }
        #if DEBUG
        // Review hook for the read-only sample: `--pairing-sample <seconds left>` draws a made-up QR (no server call),
        // so the code, countdown and expired states can be screenshotted.
        if store.isDemo, let seconds = LaunchOptions.value(after: "--pairing-sample").flatMap(Int.init) {
            let expires = ISO8601DateFormatter().string(from: Date().addingTimeInterval(TimeInterval(seconds)))
            start = PairStart(code: "SAMPLE", expiresAt: expires, ttlSeconds: 300, urls: ["https://sample-mac.tail0000.ts.net"])
            return
        }
        #endif
        if store.isDemo { failure = String(localized: "샘플 모드에서는 QR을 만들지 않습니다."); return }
        if let result = await store.startPairing() { start = result }
        else { failure = store.errorMessage.map(friendlyError) ?? String(localized: "서버에 연결된 뒤 다시 시도하세요.") }
    }
}
#endif

/// 앱 안에서 QR 을 찍을 수 있는가. 기기가 못 하는 것과 권한이 꺼진 것을 나눠 말한다.
enum ScanReadiness: Equatable {
    case ready, ask, denied, unavailable, unsupported
    init(supported: Bool, authorization: AVAuthorizationStatus, available: Bool) {
        guard supported else { self = .unsupported; return }
        switch authorization {
        case .notDetermined: self = .ask
        case .denied: self = .denied
        case .authorized: self = available ? .ready : .unavailable
        default: self = .unavailable
        }
    }
    var canStart: Bool { self == .ready || self == .ask }
}

// MARK: - iPhone: Tailscale check + scan

#if os(iOS)
/// First screen on the phone: make sure Tailscale is on, then scan the Mac's QR (or point the system camera at it).
struct PhonePairingSection: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var tailnetUp = Tailnet.isConnected()
    @State private var scanning = false
    /// What the scanner read, handled once its sheet has closed (a confirmation cannot open over a closing sheet).
    @State private var scanned: String?
    @Environment(\.openURL) private var openURL
    @State private var macLinkCopied = false
    @State private var scan = Self.readiness()
    private static func readiness() -> ScanReadiness {
        ScanReadiness(supported: DataScannerViewController.isSupported, authorization: AVCaptureDevice.authorizationStatus(for: .video),
                      available: DataScannerViewController.isAvailable)
    }
    private func startScan() {
        Task {
            if scan == .ask { _ = await AVCaptureDevice.requestAccess(for: .video) }
            scan = Self.readiness()
            if scan == .ready { scanning = true }
        }
    }

    /// App Store 에서 이 앱을 먼저 받은 사람에게: Mac 앱과 Tailscale 을 어디서 받는지. Mac 에서 열 주소라 복사해 준다.
    private var preparation: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("처음이라면 Mac에 IAMCEO를, Mac과 iPhone 모두에 Tailscale을 설치해 주세요.")
                .font(CEFont.meta).foregroundStyle(CE.ink2)
                .lineSpacing(CELeading.spacing(12.5, 1.5))
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 18) { preparationLinks }
                VStack(alignment: .leading, spacing: 0) { preparationLinks }
            }
        }
    }
    @ViewBuilder private var preparationLinks: some View {
        Button {
            copyToPasteboard(PairingSetupLinks.macApp.absoluteString)
            macLinkCopied = true
        } label: {
            Label(macLinkCopied ? String(localized: "복사함") : String(localized: "Mac 앱 주소 복사"), systemImage: macLinkCopied ? "checkmark" : "doc.on.doc")
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent).fixedSize()
        Button { openURL(PairingSetupLinks.tailscale) } label: {
            Label(String(localized: "Tailscale 받기"), systemImage: "arrow.up.right.square")
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent).fixedSize()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !tailnetUp {
                InlineNotice(tone: .attention, icon: "network.slash", title: String(localized: "Tailscale을 켜 주세요"),
                             detail: String(localized: "이 iPhone과 Mac이 같은 Tailscale에 로그인되어 있어야 연결됩니다. Tailscale 앱에서 연결을 켠 뒤 돌아오세요."),
                             actionTitle: String(localized: "다시 확인")) { tailnetUp = Tailnet.isConnected() }
            }
            Text("Mac의 IAMCEO에서 설정 → iPhone 연결을 누르고, 나온 QR을 이 iPhone 카메라로 비추세요.")
                .font(CEFont.note).foregroundStyle(CE.ink2)
                .lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
            Button { startScan() } label: {
                HStack(spacing: 7) {
                    if store.isPairing { ProgressView().tint(CE.onAccent) } else { Image(systemName: "qrcode.viewfinder") }
                    Text(store.isPairing ? String(localized: "연결하는 중") : String(localized: "QR 스캔"))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 5)
            }
            .ceProminentButton()
            .controlSize(.large)
            .disabled(store.isPairing || !tailnetUp || !scan.canStart)
            if scan == .denied {
                InlineNotice(tone: .attention, icon: "camera", title: String(localized: "카메라 권한이 꺼져 있습니다"),
                             detail: String(localized: "설정에서 카메라를 켜면 여기서 찍을 수 있습니다. 기본 카메라 앱으로 QR을 비춰도 연결됩니다."),
                             actionTitle: String(localized: "설정 열기")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            } else if !scan.canStart {
                Text(scan == .unsupported ? "이 기기에서는 앱 안 스캔을 쓸 수 없습니다. 기본 카메라 앱으로 QR을 비추면 IAMCEO가 열립니다."
                     : "지금은 앱에서 카메라를 쓸 수 없습니다. 기본 카메라 앱으로 QR을 비추면 IAMCEO가 열립니다.")
                    .font(CEFont.meta).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.spacing(12.5, 1.5))
                    .fixedSize(horizontal: false, vertical: true)
            }
            preparation
        }
        .onChange(of: scenePhase) { _, phase in if phase == .active { tailnetUp = Tailnet.isConnected(); scan = Self.readiness() } }
        .task(id: macLinkCopied) {
            guard macLinkCopied else { return }
            try? await Task.sleep(for: .seconds(1.6))
            if !Task.isCancelled { macLinkCopied = false }
        }
        .sheet(isPresented: $scanning, onDismiss: {
            guard let text = scanned else { return }
            scanned = nil
            guard let url = URL(string: text), PairingLink.isPairingURL(url) else {
                store.errorMessage = String(localized: "IAMCEO 연결 QR이 아닙니다. Mac의 설정 → iPhone 연결에서 나온 QR을 찍어 주세요.")
                return
            }
            guard let link = PairingLink(url: url) else { store.errorMessage = PairingLink.rejectedMessage; return }
            // A first connection goes straight through; replacing a Mac that is already connected asks first.
            Task { await store.receivePairingLink(link, device: UIDevice.current.name, external: false) }
        }) {
            QRScannerSheet { text in
                scanned = text
                scanning = false
            }
        }
    }
}

/// VisionKit live QR scanner, framed like every other popup (inline title, round close).
struct QRScannerSheet: View {
    let onScan: (String) -> Void
    @State private var failed = false
    var body: some View {
        CESheet(String(localized: "QR 스캔"), scrolls: false) {
            VStack(spacing: CESpace.m) {
                QRScannerView(onScan: onScan, onFail: { failed = true })
                    .clipShape(RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous).strokeBorder(CE.line) }
                Text(failed ? "카메라를 켜지 못했습니다. 닫고 다시 스캔하거나 기본 카메라 앱으로 QR을 비춰 주세요." : "Mac 화면의 QR을 비추세요.")
                    .font(CEFont.note).foregroundStyle(failed ? CE.danger : CE.ink2)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, CESpace.l)
        }
    }
}

private struct QRScannerView: UIViewControllerRepresentable {
    let onScan: (String) -> Void
    let onFail: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan, onFail: onFail) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                                   recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        controller.delegate = context.coordinator
        do { try controller.startScanning() } catch {
            let onFail = onFail
            Task { @MainActor in onFail() } // 화면을 만드는 중에는 상태를 바꾸지 않는다.
        }
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onScan: (String) -> Void
        let onFail: () -> Void
        private var done = false
        init(onScan: @escaping (String) -> Void, onFail: @escaping () -> Void) { self.onScan = onScan; self.onFail = onFail }
        func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            if !done { onFail() }
        }
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !done else { return }
            for item in addedItems {
                if case .barcode(let code) = item, let text = code.payloadStringValue {
                    done = true
                    dataScanner.stopScanning()
                    onScan(text)
                    return
                }
            }
        }
    }
}
#endif
