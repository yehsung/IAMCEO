#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import ImageIO
import UniformTypeIdentifiers
@testable import IAMCEO

private final class P2UploadResponses: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    private var runnerOK = true
    let failingRequests: Set<Int>
    init(failingRequests: Set<Int> = []) { self.failingRequests = failingRequests }
    var writable: Bool { lock.withLock { runnerOK } }
    func stopRunner() { lock.withLock { runnerOK = false } }
    func startRunner() { lock.withLock { runnerOK = true } }
    func upload() -> IsolatedTestHTTPReply {
        lock.withLock {
            count += 1
            if failingRequests.contains(count) {
                return IsolatedTestHTTPReply(status: 503, data: Data(#"{"error":"fixture upload refused"}"#.utf8))
            }
            return IsolatedTestHTTPReply(data: Data("{\"id\":\"upload-\(count)\",\"name\":\"fixture\",\"url\":\"/uploads/fixture\"}".utf8))
        }
    }
}

/// 첫 올리기는 연결을 잃는다. `recovers` 면 두 번째부터 받는다.
private final class ResumeResponses: @unchecked Sendable {
    private let lock = NSLock()
    private var _count = 0
    private var hook: (@Sendable () -> Void)?
    let recovers: Bool
    init(recovers: Bool) { self.recovers = recovers }
    var count: Int { lock.withLock { _count } }
    func onUpload(_ body: @escaping @Sendable () -> Void) { lock.withLock { hook = body } }
    func upload() throws -> IsolatedTestHTTPReply {
        let (number, body) = lock.withLock { _count += 1; return (_count, hook) }
        if number == 1 { body?() }
        if number == 1 || !recovers { throw URLError(.networkConnectionLost) }
        return IsolatedTestHTTPReply(data: Data(#"{"id":"upload","name":"a.txt","url":"/uploads/a"}"#.utf8))
    }
}

private actor P2UploadGate {
    private var continuation: TestDeadlineContinuation<Void, Never>?
    private var released = false
    var held: Bool { continuation != nil }
    func hold() async {
        guard !released else { return }
        await withTestDeadline(fallback: ()) { continuation = $0 }
    }
    func release() { released = true; continuation?.resume(); continuation = nil }
}

@MainActor
private final class FixtureDrag: NSObject, @preconcurrency NSDraggingInfo {
    let draggingPasteboard: NSPasteboard
    init(_ pasteboard: NSPasteboard) { draggingPasteboard = pasteboard }
    var draggingDestinationWindow: NSWindow? { nil }
    var draggingSourceOperationMask: NSDragOperation { .copy }
    var draggingLocation: NSPoint { .zero }
    var draggedImageLocation: NSPoint { .zero }
    var draggedImage: NSImage? { nil }
    var draggingSource: Any? { nil }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation: NSDraggingFormation = .none
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 0
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }
    func slideDraggedImage(to screenPoint: NSPoint) {}
    override func namesOfPromisedFilesDropped(atDestination dropDestination: URL) -> [String]? { nil }
    func resetSpringLoading() {}
    func enumerateDraggingItems(options: NSDraggingItemEnumerationOptions, for view: NSView?,
                                classes classArray: [AnyClass], searchOptions: [NSPasteboard.ReadingOptionKey: Any],
                                using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
}

@MainActor
final class MacAttachmentUploadTests: XCTestCase {
    private let writable = MacAttachmentPolicy(archived: false, demo: false, connected: true,
                                                writable: true, missingTarget: false)

    private func network(failUploads: Bool = false, writable: Bool = true,
                         responses: P2UploadResponses? = nil, gate: P2UploadGate? = nil) throws -> IsolatedTestNetwork {
        try IsolatedTestNetwork { request in
            let json: String
            switch request.url?.path {
            case "/api/bootstrap": json = #"{"projects":[{"id":"p","name":"Fixture"},{"id":"q","name":"Other"}],"settings":{}}"#
            case "/api/projects/p/state":
                json = "{\"project\":{\"id\":\"p\",\"connection\":{\"ok\":\(responses?.writable ?? writable)}},\"members\":[],\"messages\":[]}"
            case "/api/projects/q/state": json = #"{"project":{"id":"q","connection":{"ok":true}},"members":[],"messages":[]}"#
            case "/api/runtime": json = "{}"
            case "/api/uploads":
                if let responses {
                    var reply = responses.upload()
                    if let gate { reply.beforeDelivery = { await gate.hold() } }
                    return reply
                }
                if failUploads { return IsolatedTestHTTPReply(status: 503, data: Data(#"{"error":"fixture upload refused"}"#.utf8)) }
                json = "{\"id\":\"\(UUID().uuidString)\",\"name\":\"fixture\",\"url\":\"/uploads/fixture\"}"
            default: throw URLError(.resourceUnavailable)
            }
            return IsolatedTestHTTPReply(data: Data(json.utf8))
        }
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(100)) }

    private func connected(_ net: IsolatedTestNetwork, drafts: DraftStore? = nil) async throws -> AppStore {
        let store = AppStore(session: net.session, persistCredentials: false, drafts: drafts)
        store.composerUploads.sessionConfiguration = net.session.configuration
        store.endpoint = net.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect(); store.setForeground(false)
        XCTAssertTrue(store.uiCanWrite)
        return store
    }

    private func context(_ store: AppStore, target: String? = nil) -> ComposerUploadContext {
        ComposerUploadContext(projectID: store.selectedProjectID!, targetMemberID: target,
                              token: store.drafts.uploadToken(for: DraftStore.key(project: store.selectedProjectID, target: target)))
    }

    private func drain(_ store: AppStore) async throws {
        await pollUntil("올리기 대기열이 빔") { store.composerUploads.pending.isEmpty }
        XCTAssertTrue(store.composerUploads.pending.isEmpty)
    }

    private func png() throws -> Data {
        let context = try XCTUnwrap(CGContext(data: nil, width: 2, height: 2, bitsPerComponent: 8,
                                              bytesPerRow: 8, space: CGColorSpaceCreateDeviceRGB(),
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        let image = try XCTUnwrap(context.makeImage())
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }

    func testP2RetrySuccessClearsOnlySameOriginalFailureAcrossRestart() async throws {
        let saved = try PhotoAttachmentFile.write(Data(), filename: "drafts.json")
        defer { saved.cleanup() }
        try FileManager.default.removeItem(at: saved.url)
        let responses = P2UploadResponses(failingRequests: [1, 2, 3])
        let net = try network(responses: responses)
        let store = try await connected(net, drafts: DraftStore(storageURL: saved.url))
        defer { store.disconnect() }
        let captured = context(store)
        // Same name, different original URLs: a name match must never clear the other failure.
        let a = try PhotoAttachmentFile.write(Data("A".utf8), filename: "same.txt")
        let b = try PhotoAttachmentFile.write(Data("B".utf8), filename: "same.txt")
        defer { a.cleanup(); b.cleanup() }
        await store.composerUploads.upload([a.url, b.url, a.url], context: captured, store: store).value
        XCTAssertEqual(store.drafts.uploadFailures(for: captured.token.key).count, 3)
        let otherFailure = try XCTUnwrap(store.drafts.uploadFailures(for: captured.token.key).dropFirst().first)
        store.disconnect()
        let restored = try await connected(net, drafts: DraftStore(namespace: captured.token.namespace, storageURL: saved.url))
        defer { restored.disconnect() }
        // Retry through the Mac drop path after file-picker failures and a store restart.
        XCTAssertTrue(restored.composerUploads.receive([.file(a.url)], context: context(restored), store: restored))
        try await drain(restored)
        let remaining = restored.drafts.uploadFailures(for: captured.token.key)
        XCTAssertEqual(remaining.count, 1)
        XCTAssertEqual(remaining.map(\.id), [otherFailure.id])
        XCTAssertEqual(restored.drafts.files(for: captured.token.key).count, 1)
        XCTAssertEqual(DraftStore(namespace: captured.token.namespace, storageURL: saved.url)
            .uploadFailures(for: captured.token.key).map(\.id), remaining.map(\.id))
        XCTAssertTrue(FileManager.default.fileExists(atPath: a.url.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: b.url.path))
        await net.close()
    }

    func testP2CommittedUploadStaysSuccessfulWhenRunnerStopsBeforeReply() async throws {
        let responses = P2UploadResponses(), gate = P2UploadGate()
        let net = try network(responses: responses, gate: gate), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let files = try ["committed.txt", "next.txt", "last.txt"].map {
            try PhotoAttachmentFile.write(Data($0.utf8), filename: $0)
        }
        defer { files.forEach { $0.cleanup() } }
        let task = store.composerUploads.loadMedia(names: files.map { $0.url.lastPathComponent },
                                                   context: captured, store: store) { [files[$0]] }
        await pollUntil("올리기 요청이 문에 걸림") { await gate.held }
        let held = await gate.held
        XCTAssertTrue(held)
        responses.stopRunner()
        await store.refresh()
        XCTAssertTrue(store.canWrite)
        XCTAssertFalse(store.uiCanWrite)
        await gate.release()
        await pollUntil("첫 첨부가 초안에 붙음") { !store.drafts.files(for: captured.token.key).isEmpty }
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 1)
        responses.startRunner()
        await store.refresh()
        await task.value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 3)
        XCTAssertTrue(store.composerUploads.pending.isEmpty)
        await net.close()
    }

    func testP2PromiseBatchHTTPFailureKeepsFilenameAndUploadsRemainingFiles() async throws {
        let responses = P2UploadResponses(failingRequests: [1, 3])
        let net = try network(responses: responses), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let files = try ["a.txt", "b.txt", "c.txt", "d.txt"].map {
            try PhotoAttachmentFile.write(Data($0.utf8), filename: $0)
        }
        defer { files.forEach { $0.cleanup() } }
        // A promise's prepare result is one load containing several owned files.
        await store.composerUploads.loadMedia(names: ["사진"], context: captured, store: store) { _ in files }.value
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 4)
        XCTAssertEqual(store.drafts.files(for: captured.token.key).map(\.id), ["upload-2", "upload-4"])
        let failures = store.drafts.uploadFailures(for: captured.token.key)
        XCTAssertEqual(failures.map(\.name), ["a.txt", "c.txt"])
        XCTAssertEqual(Set(failures.map(\.id)).count, 2)
        XCTAssertTrue(failures.allSatisfy { $0.detail.contains("서버 문제") })
        XCTAssertTrue(files.allSatisfy { !FileManager.default.fileExists(atPath: $0.url.path) })
        XCTAssertTrue(store.composerUploads.pending.isEmpty)
        await net.close()
    }

    func testP2PromiseBatchFollowsItsProjectAndStopsWithItsConnection() async throws {
        for switchProject in [true, false] {
            let net = try network(), store = try await connected(net)
            let captured = context(store)
            let files = try ["a.txt", "b.txt", "c.txt"].map {
                try PhotoAttachmentFile.write(Data($0.utf8), filename: $0)
            }
            defer { files.forEach { $0.cleanup() }; store.disconnect() }
            await store.composerUploads.loadMedia(names: ["사진"], context: captured, store: store) { _ in
                if switchProject { await store.selectProject(id: "q") }
                else {
                    store.drafts.selectNamespace("other-fixture")
                    store.drafts.selectNamespace(captured.token.namespace)
                }
                return files
            }.value
            let failures = store.drafts.uploadFailures(for: captured.token.key)
            XCTAssertTrue(failures.isEmpty)
            XCTAssertTrue(store.drafts.uploadFailures(for: DraftStore.key(project: "q", target: nil)).isEmpty)
            XCTAssertTrue(store.drafts.files(for: DraftStore.key(project: "q", target: nil)).isEmpty)
            let uploads = net.requests.filter { $0.url?.path == "/api/uploads" }
            if switchProject {
                // 다른 프로젝트를 보러 가도 고른 파일은 원래 프로젝트의 초안에 끝까지 들어간다.
                XCTAssertNil(store.composerUploads.notice)
                XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 3)
                XCTAssertEqual(uploads.map { $0.url?.query }, ["project=p", "project=p", "project=p"])
            } else {
                XCTAssertTrue(store.composerUploads.notice?.contains("서버 연결") == true)
                XCTAssertTrue(store.drafts.files(for: captured.token.key).isEmpty)
                XCTAssertTrue(uploads.isEmpty)
            }
            XCTAssertTrue(files.allSatisfy { !FileManager.default.fileExists(atPath: $0.url.path) })
            XCTAssertTrue(store.composerUploads.pending.isEmpty)
            store.disconnect()
            await net.close()
        }
    }

    private func sources() throws -> [PhotoAttachmentFile] {
        try [("fixture.png", png()), ("fixture.pdf", Data("%PDF-1.4\n%%EOF".utf8)),
             ("fixture.txt", Data("fixture text".utf8))].map { try PhotoAttachmentFile.write($0.1, filename: $0.0) }
    }

    private func host(store: AppStore, intake: MacAttachmentIntake, router: Router) -> NSHostingView<some View> {
        let host = NSHostingView(rootView: ComposerBar(target: .constant(nil))
            .environment(store).environment(store.drafts).environment(router).environment(intake))
        host.frame = NSRect(x: 0, y: 0, width: 600, height: 160)
        host.layoutSubtreeIfNeeded()
        return host
    }

    private func editor(in view: NSView) -> MacComposerTextView.Editor? {
        if let result = view as? MacComposerTextView.Editor { return result }
        return view.subviews.lazy.compactMap { self.editor(in: $0) }.first
    }

    private func pasteboard() throws -> (NSPasteboard, [PhotoAttachmentFile]) {
        // Actual temporary Finder-style URLs: image, PDF and plain text.
        let files = try sources()
        let board = NSPasteboard.withUniqueName()
        guard board.writeObjects(files.map { $0.url as NSURL }) else {
            files.forEach { $0.cleanup() }
            board.releaseGlobally()
            throw XCTSkip("Sandbox cannot write to the AppKit pasteboard server; run this drag test outside the sandbox")
        }
        return (board, files)
    }

    func testFinderDropThroughSurfaceAndEditorReachesUploadsAndKeepsChips() async throws {
        let net = try network()
        let store = AppStore(session: net.session, persistCredentials: false)
        store.composerUploads.sessionConfiguration = net.session.configuration
        store.endpoint = net.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect(); store.setForeground(false)
        defer { store.disconnect() }
        XCTAssertTrue(store.uiCanWrite)
        let intake = MacAttachmentIntake()
        let host = host(store: store, intake: intake, router: Router())
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        defer { window.contentView = nil }
        await pollUntil("입력칸이 첨부 수신자를 등록함") { intake.receive != nil }
        XCTAssertNotNil(intake.receive)
        let (board, sources) = try pasteboard()
        defer { board.releaseGlobally(); sources.forEach { $0.cleanup() } }
        let drag = FixtureDrag(board)
        let surface = MacAttachmentDropSurface.DropView()
        surface.intake = intake; surface.policy = writable
        XCTAssertEqual(surface.draggingEntered(drag), .copy)
        XCTAssertTrue(surface.performDragOperation(drag))
        try await drain(store)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 3)
        let key = DraftStore.key(project: "p", target: nil)
        XCTAssertEqual(store.drafts.files(for: key).count, 3)
        let input = try XCTUnwrap(editor(in: host))
        XCTAssertEqual(input.draggingEntered(drag), .copy)
        XCTAssertTrue(input.performDragOperation(drag))
        try await drain(store)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 6)
        XCTAssertEqual(store.drafts.files(for: key).count, 6)
        XCTAssertTrue(input.pasteAttachments(from: board))
        try await drain(store)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 9)
        XCTAssertEqual(store.drafts.files(for: key).count, 9)
        await net.close()
    }

    func testDepartingComposerDoesNotEraseNewComposerReceiver() async throws {
        let net = try network()
        let store = AppStore(session: net.session, persistCredentials: false)
        store.composerUploads.sessionConfiguration = net.session.configuration
        store.endpoint = net.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect(); store.setForeground(false)
        defer { store.disconnect() }
        let intake = MacAttachmentIntake(), router = Router()
        let old = host(store: store, intake: intake, router: router)
        let replacement = host(store: store, intake: intake, router: router)
        let window = NSWindow(contentRect: old.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        let container = NSView(frame: old.frame)
        window.contentView = container
        defer { window.contentView = nil }
        container.addSubview(old)
        await pollUntil("앞 입력칸이 첨부 수신자를 등록함") { intake.receive != nil }
        container.addSubview(replacement)
        try await settle()
        old.removeFromSuperview()
        // 떠나는 입력칸이 새 수신자를 '지우지 않는지' 보는 쪽이라 넉넉히 기다린 뒤, 새 입력칸의 등록이 늦게 와도 흔들리지 않게 조건으로 본다.
        try await settle()
        await pollUntil("새 입력칸의 첨부 수신자") { intake.receive != nil }
        XCTAssertNotNil(intake.receive, "The departing host must not erase the replacement's receiver")
        let (board, files) = try pasteboard()
        defer { board.releaseGlobally(); files.forEach { $0.cleanup() } }
        let surface = MacAttachmentDropSurface.DropView()
        surface.intake = intake; surface.policy = writable
        XCTAssertEqual(surface.draggingEntered(FixtureDrag(board)), .copy)
        XCTAssertTrue(surface.performDragOperation(FixtureDrag(board)), "The replacement must still receive the drop")
        try await drain(store)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 3)
        XCTAssertEqual(store.drafts.files(for: DraftStore.key(project: "p", target: nil)).count, 3)
        await net.close()
    }

    func testReceiverOwnershipSurvivesNewAppearThenOldDisappear() {
        let intake = MacAttachmentIntake()
        let old = UUID(), replacement = UUID()
        var received = 0
        intake.install(owner: old) { _ in XCTFail("Old composer received the drop"); return false }
        intake.install(owner: replacement) { _ in received += 1; return true }
        intake.remove(owner: old)
        XCTAssertTrue(intake.accept([.file(URL(fileURLWithPath: "/private/tmp/fixture.txt"))], policy: writable))
        XCTAssertEqual(received, 1)
        intake.remove(owner: replacement)
        XCTAssertNil(intake.receive)
    }

    func testRealFileItemsAndPastedPixelsThroughSharedComposerPipelinePostAndStayInDraft() async throws {
        let net = try network(), store = try await connected(net)
        defer { store.disconnect() }
        let files = try sources()
        defer { files.forEach { $0.cleanup() } }
        let entries = files.map { file in
            let item = NSPasteboardItem()
            item.setString(file.url.absoluteString, forType: .fileURL)
            return item
        }
        let captured = context(store)
        let intake = MacAttachmentIntake()
        intake.install(owner: UUID()) { items in
            store.composerUploads.receive(items, context: captured, store: store)
        }
        XCTAssertTrue(intake.accept(try MacAttachmentItem.read(items: entries), policy: writable))
        XCTAssertEqual(store.composerUploads.pending.count, 3, "Send must be blocked before the first suspension")
        try await drain(store)
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 3)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        // File importer uses the very same coordinator, preserving source names and originals.
        await store.composerUploads.upload(files.map(\.url), context: captured, store: store).value
        let image = NSPasteboardItem()
        image.setData(try png(), forType: .png)
        XCTAssertTrue(intake.accept(try MacAttachmentItem.read(items: [image]), policy: writable))
        try await drain(store)
        let uploads = net.requests.filter { $0.url?.path == "/api/uploads" }
        XCTAssertEqual(uploads.count, 7)
        XCTAssertTrue(uploads.allSatisfy { $0.httpMethod == "POST" && $0.url?.query == "project=p" })
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 7)
        XCTAssertTrue(files.allSatisfy { FileManager.default.fileExists(atPath: $0.url.path) })
        await net.close()
    }

    func testClearBeforeLoadShowsNoticeWithoutPersistentFailures() async throws {
        let net = try network(), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let upload = store.composerUploads.loadMedia(names: ["a.txt", "b.pdf"], context: captured, store: store) { _ in
            XCTFail("An invalidated draft must not be loaded")
            return []
        }
        store.drafts.clear(captured.token.key)
        await upload.value
        XCTAssertFalse(net.requests.contains { $0.url?.path == "/api/uploads" })
        let failures = store.drafts.uploadFailures(for: captured.token.key)
        XCTAssertTrue(failures.isEmpty)
        XCTAssertTrue(store.composerUploads.notice?.contains("초안") == true)
        XCTAssertTrue(store.composerUploads.pending.isEmpty)
        await net.close()
    }

    func testProjectSwitchDuringPreparationStillFillsTheOriginalDraft() async throws {
        let net = try network(), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let prepared = try PhotoAttachmentFile.write(Data("content".utf8), filename: "prepared.txt")
        defer { prepared.cleanup() }
        var resume: TestDeadlineContinuation<Void, Never>?
        let upload = store.composerUploads.loadMedia(names: ["original.txt"], context: captured, store: store) { _ in
            await withTestDeadline(fallback: ()) { resume = $0 }
            return [prepared]
        }
        let deadline = ContinuousClock.now + .seconds(3)
        while resume == nil && ContinuousClock.now < deadline { await Task.yield() }
        guard let resume else { upload.cancel(); throw TestDeadlineError.expired }
        defer { resume.resume() }
        await store.selectProject(id: "q")
        resume.resume()
        await upload.value
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.map { $0.url?.query }, ["project=p"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: prepared.url.path))
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertTrue(store.drafts.files(for: DraftStore.key(project: "q", target: nil)).isEmpty)
        XCTAssertTrue(store.drafts.uploadFailures(for: DraftStore.key(project: "q", target: nil)).isEmpty)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertNil(store.composerUploads.notice)
        await net.close()
    }

    /// 올리기를 시작하기 전에 받는 이가 명부에서 빠지는 등으로 멈춰도, 고른 파일은 '다시 올리기'로 남는다(안내 한 줄만 두고 버리지 않는다).
    func testAttachmentStoppedBeforeUploadingStaysAsARetryableFailure() async throws {
        let responses = P2UploadResponses()
        let net = try IsolatedTestNetwork { request in
            switch request.url?.path {
            case "/api/bootstrap": return IsolatedTestHTTPReply(data: Data(#"{"projects":[{"id":"p","name":"Fixture"}],"settings":{}}"#.utf8))
            case "/api/projects/p/state":
                let members = responses.writable ? #"[{"id":"m","projectId":"p","kind":"worker"}]"# : "[]"
                return IsolatedTestHTTPReply(data: Data("{\"project\":{\"id\":\"p\",\"connection\":{\"ok\":true}},\"members\":\(members),\"messages\":[]}".utf8))
            case "/api/runtime": return IsolatedTestHTTPReply(data: Data("{}".utf8))
            case "/api/uploads": return responses.upload()
            default: throw URLError(.resourceUnavailable)
            }
        }
        let store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store, target: "m")
        await store.composerUploads.loadMedia(names: ["a.txt"], context: captured, store: store) { _ in
            let file = try PhotoAttachmentFile.write(Data("a".utf8), filename: "a.txt")
            // 파일을 준비하는 사이 받는 이가 명부에서 빠졌다.
            responses.stopRunner()
            await store.refresh()
            return [file]
        }.value
        XCTAssertTrue(store.members.isEmpty)
        XCTAssertFalse(net.requests.contains { $0.url?.path == "/api/uploads" })
        XCTAssertEqual(store.drafts.uploadFailures(for: captured.token.key).map(\.name), ["a.txt"])
        await net.close()
    }

    /// 올리는 동안 앱을 떠나 네트워크가 끊긴 첨부는 돌아왔을 때 한 번만 저절로 다시 올린다.
    func testUploadLostWhileAwayResumesOnceOnReturn() async throws {
        for recovers in [true, false] {
            let gate = P2UploadGate()
            let lost = ResumeResponses(recovers: recovers)
            let net = try IsolatedTestNetwork { request in
                switch request.url?.path {
                case "/api/bootstrap": return IsolatedTestHTTPReply(data: Data(#"{"projects":[{"id":"p","name":"Fixture"}],"settings":{}}"#.utf8))
                case "/api/projects/p/state":
                    return IsolatedTestHTTPReply(data: Data(#"{"project":{"id":"p","connection":{"ok":true}},"members":[],"messages":[]}"#.utf8))
                case "/api/runtime": return IsolatedTestHTTPReply(data: Data("{}".utf8))
                case "/api/uploads": return try lost.upload()
                default: throw URLError(.resourceUnavailable)
                }
            }
            let store = try await connected(net)
            store.setForeground(true)
            await pollUntil("다시 쓸 수 있음") { store.uiCanWrite }
            let captured = context(store)
            let upload = store.composerUploads.loadMedia(names: ["a.txt"], context: captured, store: store) { _ in
                await gate.hold()
                return [try PhotoAttachmentFile.write(Data("a".utf8), filename: "a.txt")]
            }
            await pollUntil("파일을 준비하는 중") { await gate.held }
            // 뒤로 간 사이 전송이 끊긴다. 준비만 하던 것은 표시하지 않으므로 올리기가 시작된 뒤 떠난다.
            lost.onUpload { DispatchQueue.main.sync { MainActor.assumeIsolated { store.composerUploads.appLeft() } } }
            await gate.release()
            await upload.value
            if recovers {
                await pollUntil("돌아와서 다시 올림") { !store.drafts.files(for: captured.token.key).isEmpty }
                XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
            } else {
                await pollUntil("두 번째도 실패") { lost.count == 2 && store.composerUploads.pending.isEmpty }
                try await settle()
                XCTAssertEqual(store.drafts.uploadFailures(for: captured.token.key).count, 1, "'다시 올리기'를 기다린다")
            }
            XCTAssertEqual(lost.count, 2, "저절로는 한 번만")
            store.disconnect()
            await net.close()
        }
    }

    func testCancelledPreparationAndConnectionABARejectionsDoNotSurviveDraftPersistence() async throws {
        let saved = try PhotoAttachmentFile.write(Data(), filename: "drafts.json")
        defer { saved.cleanup() }
        try FileManager.default.removeItem(at: saved.url)
        let drafts = DraftStore(storageURL: saved.url)
        let net = try network(), store = try await connected(net, drafts: drafts)
        defer { store.disconnect() }
        let captured = context(store)
        var resume: TestDeadlineContinuation<Void, Never>?
        let prepared = try PhotoAttachmentFile.write(Data("content".utf8), filename: "prepared.txt")
        defer { prepared.cleanup() }
        let upload = store.composerUploads.loadMedia(names: ["original.txt"], context: captured, store: store) { _ in
            await withTestDeadline(fallback: ()) { resume = $0 }
            return [prepared]
        }
        let deadline = ContinuousClock.now + .seconds(3)
        while resume == nil && ContinuousClock.now < deadline { await Task.yield() }
        guard let resume else { upload.cancel(); throw TestDeadlineError.expired }
        defer { resume.resume() }
        drafts.selectNamespace("other-host")
        resume.resume()
        await upload.value
        XCTAssertTrue(drafts.uploadFailures(for: captured.token.key).isEmpty)
        drafts.selectNamespace(captured.token.namespace)
        XCTAssertFalse(drafts.isCurrentUpload(captured.token))
        XCTAssertTrue(drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertTrue(store.composerUploads.notice?.contains("서버 연결") == true)
        let newContext = context(store)
        let cancelled = store.composerUploads.loadMedia(names: ["cancel.txt"], context: newContext, store: store) { _ in
            XCTFail("Cancelled before loading"); return []
        }
        cancelled.cancel()
        await cancelled.value
        let restored = DraftStore(namespace: captured.token.namespace, storageURL: saved.url)
        XCTAssertTrue(restored.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: prepared.url.path))
        XCTAssertFalse(net.requests.contains { $0.url?.path == "/api/uploads" })
        restored.dismissUploadFailures(for: captured.token.key)
        XCTAssertTrue(DraftStore(namespace: captured.token.namespace, storageURL: saved.url).uploadFailures(for: captured.token.key).isEmpty)
        await net.close()
    }

    func testMissingFileInvalidImageAndEmptyPreparationShowNoticeAndAllowOtherFiles() async throws {
        let net = try network(), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let good = try PhotoAttachmentFile.write(Data("good".utf8), filename: "good.txt")
        defer { good.cleanup() }
        let missing = URL(fileURLWithPath: "/private/tmp/iamceo-missing-\(UUID()).txt")
        XCTAssertTrue(store.composerUploads.receive([.file(missing), .image(Data("bad".utf8)), .file(good.url)],
                                                    context: captured, store: store))
        try await drain(store)
        await store.composerUploads.loadMedia(names: ["empty"], context: captured, store: store) { _ in [] }.value
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertNotNil(store.composerUploads.notice)
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 1)
        await net.close()
    }

    func testBridgeMissingReceiverAndEmptyDropShowTransientNotices() {
        let drafts = DraftStore(persist: false, namespace: "a")
        let uploads = ComposerAttachmentUploads()
        let intake = MacAttachmentIntake(), owner = UUID()
        intake.install(owner: owner, receive: { _ in true }) { reason in uploads.reportRejection(reason) }
        intake.remove(owner: owner)
        XCTAssertFalse(intake.accept([.image(Data())], policy: writable))
        XCTAssertFalse(intake.accept([], policy: writable))
        XCTAssertTrue(drafts.uploadFailures(for: "draft").isEmpty)
        XCTAssertNotNil(uploads.notice)
    }

    func testHTTPFailureLeavesReasonAndRunnerReadOnlyQueuesWithoutPOST() async throws {
        let net = try network(failUploads: true), store = try await connected(net)
        defer { store.disconnect() }
        let captured = context(store)
        let file = try PhotoAttachmentFile.write(Data("good".utf8), filename: "good.txt")
        defer { file.cleanup() }
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(net.requests.filter { $0.url?.path == "/api/uploads" }.count, 1)
        XCTAssertTrue(store.drafts.files(for: captured.token.key).isEmpty)
        XCTAssertEqual(store.drafts.uploadFailures(for: captured.token.key).count, 1)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key)[0].detail.contains("서버 문제"))
        await net.close()

        let readOnly = try network(writable: false)
        let blocked = AppStore(session: readOnly.session, persistCredentials: false)
        blocked.endpoint = readOnly.endpoint.url.absoluteString; blocked.accessCode = "fixture-only"
        await blocked.connect(); blocked.setForeground(false)
        defer { blocked.disconnect() }
        XCTAssertFalse(blocked.uiCanWrite)
        let blockedContext = context(blocked)
        blocked.composerUploads.sessionConfiguration = readOnly.session.configuration
        let queued = blocked.composerUploads.upload([file.url], context: blockedContext, store: blocked)
        // 쓸 수 없는 동안 '올리지 않는지' 보는 쪽이라 넉넉히 기다린다(대기열에는 바로 들어간다).
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(readOnly.requests.contains { $0.url?.path == "/api/uploads" })
        XCTAssertTrue(blocked.drafts.uploadFailures(for: blockedContext.token.key).isEmpty)
        XCTAssertEqual(blocked.composerUploads.pending.count, 1)
        queued.cancel()
        await queued.value
        await readOnly.close()
    }
}
#endif
