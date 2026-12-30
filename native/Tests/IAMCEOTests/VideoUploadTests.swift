import AVFoundation
import CoreText
import ImageIO
import XCTest
@testable import IAMCEO

/// 서버의 /api/uploads/video 를 흉내 낸다. 받은 조각의 크기와 자리만 적고 내용은 버린다.
private final class VideoServer: @unchecked Sendable {
    struct Part: Equatable { let offset: Int64, size: Int64 }
    enum Trouble { case drop(kept: Int64), refuse(status: Int, code: String, message: String) }
    private let lock = NSLock()
    private var offset: Int64 = 0, size: Int64 = 0, started = 0
    private var _parts: [Part] = [], _calls: [String] = [], _body: [String: Any] = [:], _finish: [String: Any] = [:], _sheets = 0, _held = 0
    /// n번째 조각에서 한 번 일으킬 일.
    private var troubles: [Int: Trouble]
    private var forgets: Bool
    let supported: Bool
    let gate: VideoGate?
    init(supported: Bool = true, troubles: [Int: Trouble] = [:], forgets: Bool = false, gate: VideoGate? = nil) {
        self.supported = supported; self.troubles = troubles; self.forgets = forgets; self.gate = gate
    }
    var parts: [Part] { lock.withLock { _parts } }
    var calls: [String] { lock.withLock { _calls } }
    var starts: Int { lock.withLock { started } }
    var sheets: Int { lock.withLock { _sheets } }
    var startBody: [String: Any] { lock.withLock { _body } }
    var finishBody: [String: Any] { lock.withLock { _finish } }

    func reply(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        let path = request.url?.path ?? "", method = request.httpMethod ?? "GET"
        switch path {
        case "/api/capabilities": return json(#"{"contractVersion":2,"capabilities":{"videoUploads":\#(supported)}}"#)
        case "/api/bootstrap": return json(#"{"projects":[{"id":"p","name":"Fixture"},{"id":"q","name":"Other"}],"settings":{}}"#)
        case "/api/projects/p/state": return json(#"{"project":{"id":"p","connection":{"ok":true}},"members":[],"messages":[]}"#)
        case "/api/projects/q/state": return json(#"{"project":{"id":"q","connection":{"ok":true}},"members":[],"messages":[]}"#)
        case "/api/runtime": return json("{}")
        case "/api/uploads":
            lock.withLock { _calls.append("POST /api/uploads") }
            return json(#"{"id":"old","name":"a.mov","url":"/uploads/old"}"#)
        default: break
        }
        guard path.hasPrefix("/api/uploads/video") else { throw URLError(.resourceUnavailable) }
        let body = Self.body(request)
        return try lock.withLock {
            _calls.append("\(method) \(path)")
            if path == "/api/uploads/video" {
                started += 1; offset = 0
                _body = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                size = (_body["size"] as? NSNumber)?.int64Value ?? 0
                return status(201)
            }
            if method == "DELETE" { return json(#"{"ok":true}"#) }
            if path.hasSuffix("/finish") {
                _finish = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                return json(#"{"id":"video","name":"a.mov","mime":"video/quicktime","size":\#(size),"url":"/uploads/video"}"#)
            }
            if path.contains("/scenes/") { _sheets += 1; return status() }
            if method == "GET" {
                if forgets { forgets = false; return refused(404, "upload_expired", "영상 올리기가 끊긴 지 오래됐어요") }
                return status()
            }
            let sent = Int64(request.value(forHTTPHeaderField: "Content-Length") ?? "") ?? Int64(body.count)
            let at = Int64(URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "offset" }?.value ?? "") ?? -1
            _parts.append(Part(offset: at, size: sent))
            switch troubles.removeValue(forKey: _parts.count) {
            case .drop(let kept)?: offset += kept; throw URLError(.networkConnectionLost)
            case .refuse(let code, let name, let message)?: return refused(code, name, message)
            case nil: break
            }
            guard at == offset else { return refused(409, "upload_offset_mismatch", "자리가 어긋났어요") }
            offset += sent
            var reply = status()
            if let gate { reply.beforeDelivery = { await gate.hold() } }
            return reply
        }
    }
    private func status(_ code: Int = 200) -> IsolatedTestHTTPReply { json(#"{"id":"vu_1","offset":\#(offset),"size":\#(size),"partBytes":8388608}"#, code) }
    private func refused(_ status: Int, _ code: String, _ message: String) -> IsolatedTestHTTPReply { json(#"{"error":"\#(message)","code":"\#(code)"}"#, status) }
    private func json(_ text: String, _ status: Int = 200) -> IsolatedTestHTTPReply { IsolatedTestHTTPReply(status: status, data: Data(text.utf8)) }
    private static func body(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[0..<count]) }
        return data
    }
}

private actor VideoGate {
    private var waiting: [TestDeadlineContinuation<Void, Never>] = []
    private var open = false
    var held: Bool { !waiting.isEmpty }
    func hold() async { if !open { await withTestDeadline(fallback: ()) { waiting.append($0) } } }
    func release() { open = true; waiting.forEach { $0.resume() }; waiting = [] }
}

@MainActor
final class VideoUploadTests: XCTestCase {
    private let mb: Int64 = 1024 * 1024
    private let part = Int64(VideoTransfer.partBytes)

    private func connected(_ server: VideoServer) async throws -> (IsolatedTestNetwork, AppStore) {
        let net = try IsolatedTestNetwork { try server.reply($0) }
        let store = AppStore(session: net.session, persistCredentials: false)
        store.composerUploads.sessionConfiguration = net.session.configuration
        store.endpoint = net.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect(); store.setForeground(false)
        XCTAssertTrue(store.uiCanWrite)
        XCTAssertEqual(store.serverFeatures.videoUploads, server.supported)
        return (net, store)
    }

    private func context(_ store: AppStore) -> ComposerUploadContext {
        ComposerUploadContext(projectID: "p", targetMemberID: nil, token: store.drafts.uploadToken(for: DraftStore.key(project: "p", target: nil)))
    }

    /// 디스크를 쓰지 않는 빈 파일. 영상으로 읽히지는 않으므로 장면 그림이 없고 원본 그대로 간다.
    private func sparse(_ name: String, _ bytes: Int64) throws -> PhotoAttachmentFile {
        let file = try PhotoAttachmentFile.write(Data(), filename: name)
        let handle = try FileHandle(forWritingTo: file.url)
        try handle.truncate(atOffset: UInt64(bytes)); try handle.close()
        return file
    }

    // MARK: 보내기

    func testLargeMovGoesInPartsWithoutLoadingTheWholeFile() async throws {
        let server = VideoServer(), (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mov", 100 * mb + 5)
        defer { file.cleanup() }
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).map(\.id), ["video"])
        XCTAssertEqual(server.startBody["name"] as? String, "a.mov")
        XCTAssertEqual(server.startBody["type"] as? String, "video/quicktime")
        XCTAssertEqual((server.startBody["size"] as? NSNumber)?.int64Value, 100 * mb + 5)
        let parts = server.parts
        XCTAssertEqual(parts.count, 13)
        XCTAssertEqual(parts.map(\.offset), (0..<13).map { Int64($0) * part })
        XCTAssertTrue(parts.allSatisfy { $0.size <= part }, "한 번에 8MB 까지만 읽어 파일을 통째로 메모리에 올리지 않는다")
        XCTAssertEqual(parts.reduce(0) { $0 + $1.size }, 100 * mb + 5)
        XCTAssertFalse(server.calls.contains("POST /api/uploads"))
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.url.path), "고른 원본은 그대로")
        store.disconnect(); await net.close()
    }

    func testDroppedConnectionContinuesFromWhatTheServerKept() async throws {
        let server = VideoServer(troubles: [2: .drop(kept: 3 * mb)]), (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mp4", 20 * mb)
        defer { file.cleanup() }
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertEqual(server.parts, [.init(offset: 0, size: part), .init(offset: part, size: part), .init(offset: 11 * mb, size: part), .init(offset: 19 * mb, size: mb)])
        XCTAssertEqual(server.starts, 1)
        store.disconnect(); await net.close()
    }

    func testServerThatForgotTheUploadStartsOver() async throws {
        let server = VideoServer(troubles: [2: .drop(kept: 0)], forgets: true), (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mp4", 10 * mb)
        defer { file.cleanup() }
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertEqual(server.starts, 2)
        XCTAssertEqual(server.parts.map(\.offset), [0, part, 0, part])
        store.disconnect(); await net.close()
    }

    func testProjectSwitchKeepsUploadingIntoTheOriginalDraft() async throws {
        let gate = VideoGate(), server = VideoServer(gate: gate), (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mov", 10 * mb)
        defer { file.cleanup() }
        let upload = store.composerUploads.upload([file.url], context: captured, store: store)
        await pollUntil("첫 조각") { await gate.held }
        await store.selectProject(id: "q")
        await gate.release()
        await upload.value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        store.disconnect(); await net.close()
    }

    func testCancelTellsTheServerToDropTheHalf() async throws {
        let gate = VideoGate(), server = VideoServer(gate: gate), (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mov", 30 * mb)
        defer { file.cleanup() }
        let upload = store.composerUploads.upload([file.url], context: captured, store: store)
        await pollUntil("첫 조각") { await gate.held }
        let id = try XCTUnwrap(store.composerUploads.pending.first?.id)
        store.composerUploads.cancel(id, drafts: store.drafts)
        XCTAssertTrue(store.composerUploads.pending.isEmpty)
        await pollUntil("지우기 요청") { server.calls.contains("DELETE /api/uploads/video/vu_1") }
        await gate.release()
        await upload.value
        XCTAssertEqual(server.parts.count, 1)
        XCTAssertTrue(store.drafts.files(for: captured.token.key).isEmpty)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        store.disconnect(); await net.close()
    }

    func testRefusalShowsTheReasonAndRetryContinues() async throws {
        let reason = "Mac에 남은 공간이 모자라요"
        let server = VideoServer(troubles: [2: .refuse(status: 507, code: "upload_no_space", message: reason)])
        let (net, store) = try await connected(server), captured = context(store)
        let file = try sparse("a.mov", 10 * mb)
        defer { file.cleanup() }
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(store.composerUploads.notice, reason)
        let failure = try XCTUnwrap(store.drafts.uploadFailures(for: captured.token.key).first)
        XCTAssertEqual(failure.detail, reason)
        XCTAssertTrue(store.composerUploads.canRetry(failure.id, store: store))
        await store.composerUploads.retry(failure.id, store: store)?.value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertTrue(store.drafts.uploadFailures(for: captured.token.key).isEmpty)
        XCTAssertEqual(server.starts, 1, "보낸 데까지는 다시 보내지 않는다")
        XCTAssertEqual(server.parts.map(\.offset), [0, part, part])
        store.disconnect(); await net.close()
    }

    // MARK: 한도와 옛 서버

    func testOldServerKeepsTheFiftyMBPathAndExplainsLargerVideos() async throws {
        let server = VideoServer(supported: false), (net, store) = try await connected(server), captured = context(store)
        XCTAssertEqual(VideoTransfer.limitText(in: store), "첨부 (50MB까지)")
        let large = try sparse("a.mov", 60 * mb), small = try sparse("b.mov", mb)
        defer { large.cleanup(); small.cleanup() }
        await store.composerUploads.upload([large.url], context: captured, store: store).value
        XCTAssertEqual(store.composerUploads.notice, "이 서버는 영상을 50MB까지만 받아요. Mac의 IAMCEO를 업데이트하면 1GB까지 올릴 수 있어요.")
        XCTAssertEqual(server.calls, [])
        await store.composerUploads.upload([small.url], context: captured, store: store).value
        XCTAssertEqual(server.calls, ["POST /api/uploads"])
        XCTAssertEqual(store.drafts.files(for: captured.token.key).map(\.id), ["old"])
        store.disconnect(); await net.close()
    }

    func testVideosOverOneGigabyteAndOtherFilesOverFiftyMBAreRefused() async throws {
        let server = VideoServer(), (net, store) = try await connected(server), captured = context(store)
        XCTAssertEqual(VideoTransfer.limitText(in: store), "첨부 (영상은 1GB, 그 밖에는 50MB까지)")
        let huge = try sparse("a.mov", VideoTransfer.maximumBytes + 1), archive = try sparse("b.zip", 50 * mb + 1)
        defer { huge.cleanup(); archive.cleanup() }
        await store.composerUploads.upload([huge.url], context: captured, store: store).value
        XCTAssertEqual(store.composerUploads.notice, "영상은 1GB까지 올릴 수 있어요. 길이를 줄여서 다시 올려 주세요.")
        let failure = try XCTUnwrap(store.drafts.uploadFailures(for: captured.token.key).first)
        XCTAssertFalse(store.composerUploads.canRetry(failure.id, store: store), "다시 올려도 같다")
        await store.composerUploads.upload([archive.url], context: captured, store: store).value
        XCTAssertEqual(store.composerUploads.notice, "파일은 50MB까지 올릴 수 있습니다")
        XCTAssertEqual(server.calls, [])
        store.disconnect(); await net.close()
    }

    func testOnlyHeavyVideosAreShrunk() {
        let limit = 50 * mb
        XCTAssertFalse(VideoPreparation.shouldShrink(bytes: 50 * mb, seconds: 5, above: limit), "작은 영상은 그대로")
        XCTAssertTrue(VideoPreparation.shouldShrink(bytes: 180 * mb, seconds: 60, above: limit), "4K 1분")
        XCTAssertFalse(VideoPreparation.shouldShrink(bytes: 80 * mb, seconds: 300, above: limit), "가벼운 화면 녹화는 다시 만들지 않는다")
        XCTAssertTrue(VideoPreparation.shouldShrink(bytes: 1100 * mb, seconds: 3600, above: limit), "한도를 넘으면 줄여 본다")
        XCTAssertFalse(VideoTransfer.isVideo(URL(fileURLWithPath: "/a/server.ts")), "코드 파일은 영상이 아니다")
        XCTAssertTrue(VideoTransfer.isVideo(URL(fileURLWithPath: "/a/IMG_1.MOV")))
    }

    // MARK: 장면 그림과 줄이기

    func testScenesOfAPortraitRecordingCarryTheirTimes() async throws {
        XCTAssertEqual(VideoPreparation.sceneTimes(seconds: 600).count, 24)
        XCTAssertEqual(VideoPreparation.sceneTimes(seconds: 2).count, 4)
        XCTAssertEqual([0, 65.9, 3725].map(VideoPreparation.timeLabel), ["0:00", "1:05", "1:02:05"])
        let file = try await movie(width: 604, height: 1312, seconds: 6, bitsPerSecond: 2_000_000, noise: false)
        defer { file.cleanup() }
        let ready = try await VideoPreparation.prepare(file, shrinkAbove: 50 * mb) { _ in }
        XCTAssertTrue(ready.file === file, "작은 영상은 원본 그대로")
        let scenes = try XCTUnwrap(ready.scenes)
        XCTAssertEqual(scenes.seconds, 6, accuracy: 0.2)
        XCTAssertEqual(scenes.count, 6)
        XCTAssertEqual(scenes.sheets.count, 2, "세로 영상은 한 장에 네 칸")
        let image = try XCTUnwrap(CGImageSourceCreateWithData(scenes.sheets[0] as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) })
        XCTAssertEqual(image.width, 1920, accuracy: 4)
        XCTAssertGreaterThan(image.height, 900)
        XCTAssertTrue(scenes.sheets.allSatisfy { $0.count < VideoTransfer.maximumSheetBytes })
        if let folder = ProcessInfo.processInfo.environment["IAMCEO_SCREEN_DUMP"] {
            for (index, sheet) in scenes.sheets.enumerated() { try sheet.write(to: URL(fileURLWithPath: folder).appendingPathComponent("scenes-\(index).jpg")) }
        }
    }

    func testHeavyVideoIsShrunkAndSentWithItsScenes() async throws {
        let file = try await movie(width: 1920, height: 1080, seconds: 2, bitsPerSecond: 60_000_000, noise: true)
        defer { file.cleanup() }
        let bytes = try VideoTransfer.size(of: file.url)
        let ready = try await VideoPreparation.prepare(file, shrinkAbove: 1) { _ in }
        XCTAssertLessThan(try VideoTransfer.size(of: ready.file.url), bytes)
        XCTAssertEqual(ready.file.url.pathExtension, "mp4")
        let track = try await AVURLAsset(url: ready.file.url).loadTracks(withMediaType: .video)[0]
        let size = try await track.load(.naturalSize)
        XCTAssertEqual(size, CGSize(width: 1920, height: 1080))
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.url.path))

        let server = VideoServer(), (net, store) = try await connected(server), captured = context(store)
        await store.composerUploads.upload([file.url], context: captured, store: store).value
        XCTAssertEqual(store.drafts.files(for: captured.token.key).count, 1)
        XCTAssertEqual(server.sheets, 1, "가로 영상은 한 장에 여섯 칸까지")
        let scenes = try XCTUnwrap(server.finishBody["scenes"] as? [String: Any])
        XCTAssertEqual(scenes["count"] as? Int, 4)
        XCTAssertEqual(try XCTUnwrap(scenes["seconds"] as? Double), 2, accuracy: 0.2)
        store.disconnect(); await net.close()
    }

    /// 시각이 바뀌는 글을 담은 견본 영상.
    private func movie(width: Int, height: Int, seconds: Int, bitsPerSecond: Int, noise: Bool) async throws -> PhotoAttachmentFile {
        let file = try PhotoAttachmentFile.empty(filename: "녹화.mov")
        let writer = try AVAssetWriter(outputURL: file.url, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: bitsPerSecond]])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height])
        writer.add(input)
        XCTAssertTrue(writer.startWriting()); writer.startSession(atSourceTime: .zero)
        let font = CTFontCreateWithName("Helvetica" as CFString, 40, nil)
        for frame in 0..<(seconds * 10) {
            await pollUntil("영상 쓰기") { input.isReadyForMoreMediaData }
            var made: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(adaptor.pixelBufferPool), &made)
            let buffer = try XCTUnwrap(made)
            CVPixelBufferLockBaseAddress(buffer, [])
            let bytes = CVPixelBufferGetBytesPerRow(buffer)
            if noise { arc4random_buf(CVPixelBufferGetBaseAddress(buffer)!, bytes * height) } else { memset(CVPixelBufferGetBaseAddress(buffer)!, 255, bytes * height) }
            let context = try XCTUnwrap(CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8, bytesPerRow: bytes,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue))
            for row in 0..<10 {
                context.textPosition = CGPoint(x: 30, y: CGFloat(height - 160 - row * 100))
                CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: "Save changes \(row) · \(frame / 10)s",
                    attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])), context)
            }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            XCTAssertTrue(adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 10)))
        }
        input.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
        return file
    }
}
