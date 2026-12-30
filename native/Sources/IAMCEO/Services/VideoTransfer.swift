import Foundation
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#endif

/// 영상 하나를 조각으로 올린다(서버의 videoUploads, /api/uploads/video). 파일을 8MB 씩만 읽어 메모리에 통째로 두지 않는다.
/// 연결이 끊기면 다시 이어진 뒤 서버가 받은 데까지에서 잇는다. 실패한 뒤 '다시 올리기'도 이 상태를 그대로 써서 처음부터 보내지 않는다.
@MainActor
final class VideoTransfer {
    /// 서버의 MAX_VIDEO_BYTES·MAX_SCENE_SHEET_BYTES 와 같다.
    nonisolated static let maximumBytes: Int64 = 1024 * 1024 * 1024
    nonisolated static let maximumSheetBytes = 4 * 1024 * 1024
    nonisolated static let partBytes = 8 * 1024 * 1024
    /// 하나도 더 보내지 못한 채 이만큼 이어서 끊기면 멈추고 '다시 올리기'를 기다린다.
    private static let maximumFailures = 5

    enum Phase: Equatable { case waiting, preparing(Double?), sending(Double) }
    /// 기능을 알린 서버가 그 길을 모른다(그사이 옛 서버로 되돌렸다).
    struct NotSupported: Error {}

    private let source: PhotoAttachmentFile
    private let context: ComposerUploadContext
    private var prepared: VideoPreparation.Prepared?
    private var uploadID: String?
    private var offset: Int64 = 0
    private var sentSheets = 0
    private weak var lastAPI: APIClient?

    init(source: PhotoAttachmentFile, context: ComposerUploadContext) {
        self.source = source
        self.context = context
    }

    /// `ts` 처럼 영상과 글이 함께 쓰는 확장자가 있어 시스템의 형식 표를 쓰지 않는다.
    nonisolated static func isVideo(_ url: URL) -> Bool {
        ["mp4", "mov", "m4v", "webm", "mkv", "avi"].contains(url.pathExtension.lowercased())
    }

    nonisolated static func size(of url: URL) throws -> Int64 {
        guard let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber else { throw PhotoAttachmentError.unavailable }
        return size.int64Value
    }

    /// 첨부 단추의 안내. 옛 서버는 영상도 50MB 까지다.
    static func limitText(in store: AppStore) -> String {
        store.serverFeatures.videoUploads ? String(localized: "첨부 (영상은 1GB, 그 밖에는 50MB까지)") : String(localized: "첨부 (50MB까지)")
    }

    func run(store: AppStore, configuration: URLSessionConfiguration?, onChange: @escaping @MainActor (Phase) -> Void) async throws -> Attachment {
        #if os(iOS)
        // 화면이 저절로 잠기면 앱이 멈춰 큰 영상이 끝까지 올라가지 못한다.
        let awake = ScreenAwake()
        defer { awake.end() }
        #endif
        let ready: VideoPreparation.Prepared
        if let prepared { ready = prepared } else {
            onChange(.preparing(nil))
            ready = try await VideoPreparation.prepare(source) { value in Task { @MainActor in onChange(.preparing(value)) } }
            prepared = ready
        }
        let size = try Self.size(of: ready.file.url)
        guard size <= Self.maximumBytes else { throw PhotoAttachmentError.videoTooLarge }
        guard size > 0 else { throw PhotoAttachmentError.unavailable }
        let session = ComposerUploadTransport.session(configuration, bytes: Self.partBytes)
        defer { session.invalidateAndCancel() }
        let handle = try FileHandle(forReadingFrom: ready.file.url)
        defer { try? handle.close() }
        var failures = 0, restarts = 0
        while true {
            while !context.ready(in: store) {
                onChange(.waiting)
                try await Task.sleep(for: .milliseconds(250))
                try check(store)
            }
            try check(store)
            guard let api = store.api else { continue }
            lastAPI = api
            let before = offset
            do {
                onChange(.sending(Double(offset) / Double(size)))
                return try await send(ready, size: size, handle: handle, api: api, session: session, store: store, onChange: onChange)
            } catch {
                try check(store)
                if (error as? APIError)?.code == "upload_expired", restarts < 2 {
                    // 서버가 다시 켜졌거나 오래 쉬어 받던 것을 지웠다. 처음부터 보낸다.
                    restarts += 1
                    restart()
                    continue
                }
                guard Self.transient(error) else { throw Self.shown(error) }
                failures = offset > before ? 1 : failures + 1
                guard failures < Self.maximumFailures else { throw Self.shown(error) }
                try await Task.sleep(for: .milliseconds(500 << failures))
                try check(store)
            }
        }
    }

    /// 취소했거나 버린 영상. 서버가 반쯤 받은 파일을 바로 지우게 한다. 알리지 못해도 한 시간 뒤에는 서버가 지운다.
    func abandon() {
        guard let id = uploadID, let api = lastAPI else { return }
        restart()
        Task {
            #if os(iOS)
            let background = ShortBackgroundTask("Cancel video upload")
            defer { background.end() }
            #endif
            _ = try? await api.raw(Self.path(id), method: "DELETE")
        }
    }

    private func restart() { uploadID = nil; offset = 0; sentSheets = 0 }

    private func send(_ ready: VideoPreparation.Prepared, size: Int64, handle: FileHandle, api: APIClient, session: URLSession, store: AppStore,
                      onChange: @escaping @MainActor (Phase) -> Void) async throws -> Attachment {
        let id: String
        if let uploadID {
            // 끊긴 조각 가운데 어디까지 닿았는지는 서버만 안다.
            id = uploadID
            offset = try Self.status(await api.raw(Self.path(id), timeout: 30).0).offset
        } else {
            struct Start: Encodable { let name: String, type: String?, size: Int64 }
            var path = "/api/uploads/video?project=\(APIClient.segment(context.projectID))"
            if let target = context.targetMemberID { path += "&target=\(APIClient.segment(target))" }
            let name = ready.file.url.lastPathComponent
            let body = try JSONEncoder().encode(Start(name: name, type: UTType(filenameExtension: ready.file.url.pathExtension)?.preferredMIMEType, size: size))
            do {
                let started = try Self.status(await api.raw(path, method: "POST", body: body, contentType: "application/json", timeout: 30).0)
                id = started.id
                offset = started.offset
            } catch let error as APIError where error.status == 404 || error.status == 405 { throw NotSupported() }
            uploadID = id
        }
        // 인증이 든 요청 하나를 조각마다 고쳐 쓴다.
        var base = try await api.webSocketRequest()
        base.httpMethod = "PUT"
        base.timeoutInterval = 60
        base.httpShouldHandleCookies = false
        base.cachePolicy = .reloadIgnoringLocalCacheData
        base.setValue("application/json", forHTTPHeaderField: "Accept")
        base.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        while offset < size {
            try handle.seek(toOffset: UInt64(offset))
            // 조각마다 바로 놓는다. 그러지 않으면 읽은 조각이 이 일이 쉴 때까지 쌓인다.
            guard let part = try autoreleasepool(invoking: { try handle.read(upToCount: Int(min(Int64(Self.partBytes), size - offset))) }), !part.isEmpty else {
                throw PhotoAttachmentError.unavailable
            }
            base.url = try await api.authorizedURL("\(Self.path(id))?offset=\(offset)")
            let from = Double(offset), total = Double(size), bytes = Double(part.count)
            let reply = try await put(base, part, session: session) { value in
                Task { @MainActor in onChange(.sending((from + bytes * value) / total)) }
            }
            let next = try Self.status(reply).offset
            guard next > offset else { throw URLError(.badServerResponse) }
            offset = next
            onChange(.sending(Double(offset) / total))
            try check(store)
            // 연결이 잠시 끊겼다고 보이면 새 조각을 시작하지 않고 다시 이어지기를 기다린다.
            if offset < size, !context.ready(in: store) { throw URLError(.networkConnectionLost) }
        }
        let sheets = ready.scenes?.sheets ?? []
        while sentSheets < sheets.count {
            base.url = try await api.authorizedURL("\(Self.path(id))/scenes/\(sentSheets)")
            _ = try await put(base, sheets[sentSheets], session: session) { _ in }
            sentSheets += 1
            try check(store)
        }
        struct Finish: Encodable {
            struct Scenes: Encodable { let seconds: Double, count: Int }
            let scenes: Scenes?
        }
        let finish = try JSONEncoder().encode(Finish(scenes: ready.scenes.map { .init(seconds: $0.seconds, count: $0.count) }))
        let (data, _) = try await api.raw("\(Self.path(id))/finish", method: "POST", body: finish, contentType: "application/json", timeout: 60)
        let attachment = try JSONDecoder().decode(Attachment.self, from: data)
        uploadID = nil // 이제 첨부다. 취소가 와도 지울 반쯤 받은 파일이 없다.
        return attachment
    }

    private func put(_ request: URLRequest, _ body: Data, session: URLSession, progress: @escaping @Sendable (Double) -> Void) async throws -> Data {
        #if os(iOS)
        // 올리는 중에 앱을 나가도 iOS 가 주는 시간만큼은 이어 보낸다. 그 뒤에는 멈췄다가 돌아오면 잇는다.
        let background = ShortBackgroundTask("Upload video")
        defer { background.end() }
        #endif
        let (data, response) = try await session.upload(for: request, from: body, delegate: ComposerUploadTransport(progress: progress))
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(http.statusCode) else {
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw APIError(status: http.statusCode, message: object?["error"] as? String ?? "Request failed (\(http.statusCode)).", code: object?["code"] as? String)
        }
        return data
    }

    private func check(_ store: AppStore) throws {
        try Task.checkCancellation()
        if let reason = context.invalidationReason(in: store) { throw APIError(status: 0, message: reason) }
    }

    private struct Status: Decodable { let id: String, offset: Int64 }
    private static func status(_ data: Data) throws -> Status { try JSONDecoder().decode(Status.self, from: data) }
    private static func path(_ id: String) -> String { "/api/uploads/video/\(APIClient.segment(id))" }

    /// 다시 하면 될 실패인가. 자리가 어긋났다는 답도 서버의 자리를 다시 물으면 풀린다.
    private static func transient(_ error: Error) -> Bool {
        if let code = (error as? URLError)?.code { return ![.cancelled, .userAuthenticationRequired].contains(code) }
        guard let api = error as? APIError else { return false }
        if let code = api.code, ["upload_interrupted", "upload_offset_mismatch", "upload_incomplete", "STARTING"].contains(code) { return true }
        return [502, 503, 504].contains(api.status)
    }

    /// 서버가 적은 까닭(자리 부족, 한도)을 그대로 보인다. 상태 번호로 바꾼 일반 문장은 올리기에 맞지 않는다.
    private static func shown(_ error: Error) -> Error {
        guard let api = error as? APIError, let code = api.code, code.hasPrefix("upload_") || code == "video_too_large" else { return error }
        return APIError(status: 0, message: api.message, code: code, reason: api.reason)
    }
}

#if os(iOS)
/// 큰 영상을 올리는 동안 화면이 저절로 잠기지 않게 한다. 여럿이 함께 쓰면 마지막이 끝날 때 되돌린다.
@MainActor private final class ScreenAwake {
    private static var holders = 0
    private var held = true
    init() { Self.holders += 1; UIApplication.shared.isIdleTimerDisabled = true }
    func end() {
        guard held else { return }
        held = false
        Self.holders -= 1
        if Self.holders == 0 { UIApplication.shared.isIdleTimerDisabled = false }
    }
}
#endif
