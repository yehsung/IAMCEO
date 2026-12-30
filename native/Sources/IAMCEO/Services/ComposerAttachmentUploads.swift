import Foundation
import Observation
import UniformTypeIdentifiers

struct ComposerUpload: Identifiable {
    let id: UUID
    let name: String
    let token: DraftUploadToken
    let sourceID: String?
    var progress: Double? = nil
    /// 올리기 전에 큰 영상을 줄이는 동안의 0...1.
    var preparing: Double? = nil
    var waiting = false
}

struct ComposerUploadContext {
    let projectID: String
    let targetMemberID: String?
    let token: DraftUploadToken

    @MainActor func invalidationReason(in store: AppStore) -> String? {
        if Task.isCancelled { return String(localized: "첨부 올리기를 취소했습니다") }
        if token.namespace != store.drafts.namespace || token.connectionGeneration != store.drafts.connectionGeneration {
            return String(localized: "서버 연결이 바뀌어 첨부 올리기를 취소했습니다")
        }
        if !store.drafts.isCurrentUpload(token) { return String(localized: "초안이 지워지거나 바뀌어 첨부 올리기를 취소했습니다") }
        // 다른 프로젝트를 보러 가도 올리던 것은 원래 초안에 끝까지 넣는다(초안도 요청도 원래 프로젝트를 가리킨다).
        // 받는 이와 보관 여부는 지금 보는 프로젝트의 것만 안다. 다른 프로젝트의 것은 서버가 가린다.
        guard projectID == store.selectedProjectID else { return nil }
        return ComposerAttachmentUploads.blockedReason(in: store, target: targetMemberID)
    }

    /// 지금 올려도 되는가. 다른 프로젝트를 보고 있으면 그 프로젝트의 사정(보관·실행 연결)은 이 첨부와 상관없으므로 서버 연결만 본다.
    @MainActor func ready(in store: AppStore) -> Bool {
        guard store.api != nil else { return false }
        guard projectID != store.selectedProjectID else { return store.uiCanWrite }
        return store.connectionStatus == .connected && !store.showsOffline && !store.isRestarting && store.connectionNotice == nil
    }
}

/// Each transfer owns its retained local copy. Reconnection resumes uploads only, never message submission.
@MainActor @Observable
final class ComposerAttachmentUploads {
    private(set) var pending: [ComposerUpload] = []
    private(set) var notice: String?
    @ObservationIgnored var sessionConfiguration: URLSessionConfiguration?
    @ObservationIgnored private var noticeID = UUID()
    @ObservationIgnored private var tasks: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private var taskVersions: [UUID: UUID] = [:]
    private struct Retained {
        let file: PhotoAttachmentFile
        let context: ComposerUploadContext
        let sourceID: String?
        /// 영상이면 올리던 자리와 줄인 파일을 쥔다. '다시 올리기'가 처음부터 하지 않는다.
        let video: VideoTransfer?
    }
    @ObservationIgnored private var retained: [UUID: Retained] = [:]
    /// 올리는 동안 앱이 뒤로 간 적이 있는 것, 그 가운데 네트워크가 끊겨 실패한 것, 이미 한 번 저절로 다시 올린 것.
    @ObservationIgnored private var left: Set<UUID> = []
    @ObservationIgnored private var interrupted: Set<UUID> = []
    @ObservationIgnored private var resumed: Set<UUID> = []

    /// Local intake does not require network freshness or an active runner.
    static func blockedReason(in store: AppStore, target: String?) -> String? {
        if store.isArchive || store.projectArchived == true { return String(localized: "보관한 프로젝트는 첨부할 수 없습니다") }
        if store.selectedProjectID == nil { return String(localized: "프로젝트를 고른 뒤 첨부해 주세요") }
        if let target, store.hasState, !store.members.contains(where: { $0.id == target }) { return String(localized: "명부에 없는 대상에게는 첨부할 수 없습니다") }
        return nil
    }

    func reportRejection(_ detail: String) {
        let id = UUID()
        noticeID = id
        notice = friendlyError(detail)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            if self?.noticeID == id { self?.notice = nil }
        }
    }

    /// 그 열쇠로 들어갈 올리는 중인 첨부(대체된 결재 카드에서 넘어온 것 포함, DraftStore.forwardUploads).
    func pending(for key: String, drafts: DraftStore) -> [ComposerUpload] {
        pending.filter { drafts.uploadDestination($0.token) == key && drafts.isCurrentUpload($0.token) }
    }

    func canRetry(_ id: UUID, store: AppStore) -> Bool {
        guard let item = retained[id], tasks[id] == nil else { return false }
        return item.context.invalidationReason(in: store) == nil
    }

    func cancel(_ id: UUID, drafts: DraftStore) {
        tasks[id]?.cancel()
        tasks.removeValue(forKey: id)
        taskVersions.removeValue(forKey: id)
        forget(id)
        pending.removeAll { $0.id == id }
        drafts.dismissUploadFailure(id)
    }

    private func forget(_ id: UUID) {
        retained.removeValue(forKey: id)?.video?.abandon()
        left.remove(id); interrupted.remove(id); resumed.remove(id)
    }

    /// 앱이 뒤로 간다. iOS 가 앱을 재우면 올리던 것이 끊길 수 있어 표시해 둔다.
    func appLeft() { left.formUnion(pending.filter { $0.progress != nil }.map(\.id)) }

    /// 앱을 나간 사이 네트워크가 끊겨 실패한 첨부를 한 번만 저절로 다시 올린다. 또 실패하면 '다시 올리기'를 기다린다.
    /// 올리기는 글을 보내지 않으므로, 첫 요청이 서버에 닿았더라도 쓰이지 않는 파일이 하나 남을 뿐이다(서버가 정리한다).
    func resumeInterrupted(_ store: AppStore) {
        for id in interrupted where tasks[id] == nil {
            interrupted.remove(id)
            guard !resumed.contains(id), let item = retained[id], item.context.invalidationReason(in: store) == nil else { continue }
            resumed.insert(id)
            store.drafts.dismissUploadFailure(id)
            _ = start(id: id, item: item, store: store)
        }
    }
    private static func lostConnection(_ error: Error) -> Bool {
        guard let code = (error as? URLError)?.code else { return false }
        return [.networkConnectionLost, .timedOut, .notConnectedToInternet].contains(code)
    }

    @discardableResult
    func retry(_ id: UUID, store: AppStore) -> Task<Void, Never>? {
        guard let item = retained[id], tasks[id] == nil,
              item.context.invalidationReason(in: store) == nil else { return nil }
        left.remove(id); interrupted.remove(id); resumed.remove(id)
        store.drafts.dismissUploadFailure(id)
        return start(id: id, item: item, store: store)
    }

    /// Register all selected items synchronously, before any asynchronous provider work.
    @discardableResult
    func loadMedia(names: [String], sourceIDs: [String?] = [], context: ComposerUploadContext, store: AppStore,
                   load: @escaping @MainActor (Int) async throws -> [PhotoAttachmentFile]) -> Task<Void, Never> {
        let batch = names.enumerated().map { index, name in
            ComposerUpload(id: UUID(), name: name, token: context.token,
                           sourceID: sourceIDs.indices.contains(index) ? sourceIDs[index] : nil)
        }
        pending.append(contentsOf: batch)
        return Task {
            for index in batch.indices {
                if Task.isCancelled {
                    pending.removeAll { item in batch.contains { $0.id == item.id } }
                    break
                }
                let item = batch[index]
                guard pending.contains(where: { $0.id == item.id }) else { continue }
                let version = UUID()
                taskVersions[item.id] = version
                let preparation = Task { @MainActor in
                    defer {
                        if taskVersions[item.id] == version {
                            pending.removeAll { $0.id == item.id }
                            tasks.removeValue(forKey: item.id)
                            taskVersions.removeValue(forKey: item.id)
                        }
                    }
                    do {
                        try check(context, store: store)
                        let files = try await load(index)
                        defer { files.forEach { $0.cleanup() } }
                        try Task.checkCancellation()
                        guard !files.isEmpty else { throw PhotoAttachmentError.unavailable }
                        for file in files {
                            try Task.checkCancellation()
                            let id = files.count == 1 ? item.id : UUID()
                            let sourceID = files.count == 1 ? item.sourceID : nil
                            // Never retain the provider's URL. Failed uploads keep an app-owned retry copy.
                            let copy = try PhotoAttachmentFile.copy(from: file.url, filename: file.url.lastPathComponent)
                            let saved = Retained(file: copy, context: context, sourceID: sourceID,
                                                 video: VideoTransfer.isVideo(copy.url) ? VideoTransfer(source: copy, context: context) : nil)
                            retained[id] = saved
                            let transfer = start(id: id, item: saved, store: store)
                            await withTaskCancellationHandler { await transfer.value } onCancel: { transfer.cancel() }
                        }
                    } catch {
                        if !Task.isCancelled { reportRejection(friendlyLoadError(error, what: "첨부", verb: "읽지")) }
                    }
                }
                tasks[item.id] = preparation
                await withTaskCancellationHandler { await preparation.value } onCancel: { preparation.cancel() }
            }
        }
    }

    private func start(id: UUID, item: Retained, store: AppStore) -> Task<Void, Never> {
        let upload = ComposerUpload(id: id, name: item.file.url.lastPathComponent, token: item.context.token, sourceID: item.sourceID)
        if let index = pending.firstIndex(where: { $0.id == id }) { pending[index] = upload }
        else { pending.append(upload) }
        let version = UUID()
        taskVersions[id] = version
        let task = Task { @MainActor in
            var beganUpload = false
            defer {
                if taskVersions[id] == version {
                    pending.removeAll { $0.id == id }
                    tasks.removeValue(forKey: id)
                    taskVersions.removeValue(forKey: id)
                }
            }
            do {
                try check(item.context, store: store)
                if item.video == nil { try PhotoAttachment.validateSize(item.file.url) }
                while !item.context.ready(in: store) {
                    update(id) { $0.waiting = true }
                    try await Task.sleep(for: .milliseconds(250))
                    try check(item.context, store: store)
                }
                try check(item.context, store: store)
                if let video = item.video {
                    if store.serverFeatures.videoUploads {
                        do {
                            let file = try await video.run(store: store, configuration: sessionConfiguration) { [weak self] phase in
                                guard let self, self.taskVersions[id] == version else { return }
                                switch phase {
                                case .waiting: self.update(id) { $0.waiting = true }
                                case .preparing(let value): self.update(id) { $0.waiting = false; $0.preparing = value }
                                case .sending(let value):
                                    beganUpload = true
                                    self.update(id) { $0.waiting = false; $0.progress = value }
                                }
                            }
                            try complete(file, id: id, item: item, store: store)
                            return
                        } catch is VideoTransfer.NotSupported { beganUpload = false }
                    }
                    guard try VideoTransfer.size(of: item.file.url) <= PhotoAttachment.maximumBytes else { throw PhotoAttachmentError.videoNeedsNewServer }
                }
                guard let api = store.api else { throw URLError(.notConnectedToInternet) }
                let data = try Data(contentsOf: item.file.url, options: .mappedIfSafe)
                let mime = UTType(filenameExtension: item.file.url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                let (request, body) = try await Self.request(api: api, data: data, filename: item.file.url.lastPathComponent,
                                                           mime: mime, projectID: item.context.projectID, target: item.context.targetMemberID)
                try check(item.context, store: store)
                // Readiness can change while the API actor constructs the authenticated request.
                while !item.context.ready(in: store) {
                    update(id) { $0.waiting = true }
                    try await Task.sleep(for: .milliseconds(250))
                    try check(item.context, store: store)
                }
                guard store.api === api else { throw CancellationError() }
                beganUpload = true
                update(id) { $0.waiting = false; $0.progress = 0 }
                let file: Attachment
                do {
                    #if os(iOS)
                    // 올리는 중에 앱을 나가도 iOS 가 주는 시간만큼은 이어 보낸다.
                    let background = ShortBackgroundTask("Upload attachment")
                    defer { background.end() }
                    #endif
                    file = try await ComposerUploadTransport.upload(request: request, body: body, configuration: sessionConfiguration) { [weak self] value in
                        Task { @MainActor [weak self] in
                            guard let self, self.taskVersions[id] == version else { return }
                            self.update(id) { $0.progress = value }
                        }
                    }
                }
                try complete(file, id: id, item: item, store: store)
            } catch {
                if Task.isCancelled {
                    forget(id)
                } else if (error as? PhotoAttachmentError) == .videoTooLarge {
                    // 줄이느라 오래 기다린 뒤일 수 있다. 까닭을 알리고, 첨부가 빠진 것도 남긴다. 다시 올려도 같으므로 그 단추는 없다.
                    forget(id)
                    store.drafts.failUpload(name: item.file.url.lastPathComponent, token: item.context.token, id: id,
                                            sourceID: item.sourceID, detail: error.localizedDescription)
                    reportRejection(error.localizedDescription)
                } else if beganUpload || (store.drafts.isCurrentUpload(item.context.token) && !(error is PhotoAttachmentError)) {
                    // 시작하기 전에 멈춘 것도 지우지 않는다. 첨부가 빠진 줄 모르고 글만 보내지 않게, 다시 올릴 수 있는 실패로 남긴다.
                    if beganUpload, Self.lostConnection(error), left.contains(id), !resumed.contains(id) {
                        interrupted.insert(id)
                        // 이미 돌아와 있으면 이 일이 끝난 바로 뒤에 다시 올린다. 아직 뒤에 있으면 돌아올 때 한다.
                        if store.foreground { Task { [weak self, weak store] in if let store { self?.resumeInterrupted(store) } } }
                    }
                    store.drafts.failUpload(name: item.file.url.lastPathComponent, token: item.context.token, id: id,
                        sourceID: item.sourceID, detail: item.context.invalidationReason(in: store)
                            ?? friendlyLoadError(error, what: "첨부", verb: "올리지"))
                    // 서버가 까닭을 적어 거절한 영상(자리 부족 등). iPhone 의 '실패' 표시에는 까닭이 보이지 않는다.
                    if item.video != nil, let refused = error as? APIError, refused.code != nil {
                        reportRejection(friendlyLoadError(refused, what: "첨부", verb: "올리지"))
                    }
                } else {
                    forget(id)
                    reportRejection(item.context.invalidationReason(in: store) ?? friendlyLoadError(error, what: "첨부", verb: "읽지"))
                }
            }
        }
        tasks[id] = task
        return task
    }

    private func complete(_ file: Attachment, id: UUID, item: Retained, store: AppStore) throws {
        try check(item.context, store: store)
        guard store.drafts.completeUpload(file, token: item.context.token) else { throw CancellationError() }
        store.drafts.dismissUploadFailure(id)
        store.drafts.resolveUploadFailures(sourceID: item.sourceID, token: item.context.token)
        if let sourceID = item.sourceID {
            let resolved = retained.filter {
                $0.value.sourceID == sourceID && $0.value.context.token.namespace == item.context.token.namespace
                    && $0.value.context.token.key == item.context.token.key && tasks[$0.key] == nil
            }.map(\.key)
            for previous in resolved { forget(previous) }
        }
        forget(id)
    }

    private func update(_ id: UUID, change: (inout ComposerUpload) -> Void) {
        if let index = pending.firstIndex(where: { $0.id == id }) { change(&pending[index]) }
    }

    static func request(api: APIClient, data: Data, filename: String, mime: String, projectID: String,
                        target: String?) async throws -> (URLRequest, Data) {
        guard data.count <= PhotoAttachment.maximumBytes else { throw PhotoAttachmentError.tooLarge }
        let boundary = "IAMCEO-\(UUID())"
        let name = filename.replacingOccurrences(of: "\"", with: "_").replacingOccurrences(of: "\r", with: "_").replacingOccurrences(of: "\n", with: "_")
        // Accept only bare ASCII type/subtype names; CRLF can be a single Swift Character.
        let mimePattern = #"\A[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\z"#
        let type = mime.range(of: mimePattern, options: .regularExpression) != nil ? mime : "application/octet-stream"
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(type)\r\n\r\n".utf8)
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var path = "/api/uploads?project=\(APIClient.segment(projectID))"
        if let target { path += "&target=\(APIClient.segment(target))" }
        // Reuse the API client's proven credential header; never read mutable settings or put a code in a URL.
        var request = try await api.webSocketRequest()
        request.url = try await api.authorizedURL(path)
        request.httpMethod = "POST"
        request.timeoutInterval = 150
        request.httpShouldHandleCookies = false
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        return (request, body)
    }

    @discardableResult
    func upload(_ urls: [URL], context: ComposerUploadContext, store: AppStore) -> Task<Void, Never> {
        loadMedia(names: urls.map(\.lastPathComponent), sourceIDs: urls.map { "file:\($0.standardizedFileURL.absoluteString)" },
                  context: context, store: store) { index in
            let url = urls[index]
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            guard url.isFileURL else { throw PhotoAttachmentError.unavailable }
            try PhotoAttachment.validateIntake(url)
            return [try await PhotoAttachmentFile.copied(from: url)]
        }
    }

    #if os(macOS)
    @discardableResult
    func receive(_ items: [MacAttachmentItem], context: ComposerUploadContext, store: AppStore) -> Bool {
        guard !items.isEmpty else { reportRejection(String(localized: "놓은 파일이나 이미지를 읽지 못했습니다")); return false }
        if let reason = context.invalidationReason(in: store) { reportRejection(reason); return false }
        let date = Date()
        loadMedia(names: items.map(\.name), sourceIDs: items.map {
            if case .file(let url) = $0 { return "file:\(url.standardizedFileURL.absoluteString)" }
            return nil
        }, context: context, store: store) { index in
            try await items[index].prepare(date: date, index: index + 1)
        }
        return true
    }
    #endif

    private func check(_ context: ComposerUploadContext, store: AppStore) throws {
        if let reason = context.invalidationReason(in: store) { throw APIError(status: 0, message: reason) }
    }
}

/// 전송 전체 상한을 크기에 맞춘다. 고정 160초면 느린 연결에서 큰 파일은 몇 번을 다시 보내도 같은 자리에서 끊긴다.
/// 멈춘 연결은 요청의 무응답 제한이 따로 끊는다.
enum TransferTimeout {
    static func resource(bytes: Int) -> TimeInterval {
        max(160, Double(max(0, bytes)) / (64 * 1024) + 60) // 초당 64KB 는 나온다고 본다: 50MB 면 약 14분
    }
}

/// URLSession reports bytes actually written. Redirects are always refused, including same-origin redirects.
final class ComposerUploadTransport: NSObject, URLSessionTaskDelegate, Sendable {
    let progress: @Sendable (Double) -> Void
    init(progress: @escaping @Sendable (Double) -> Void) { self.progress = progress }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        progress(min(1, max(0, Double(totalBytesSent) / Double(totalBytesExpectedToSend))))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    static func session(_ configuration: URLSessionConfiguration?, bytes: Int, delegate: ComposerUploadTransport? = nil) -> URLSession {
        let configuration = (configuration?.copy() as? URLSessionConfiguration) ?? URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = TransferTimeout.resource(bytes: bytes)
        return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }
    static func upload(request: URLRequest, body: Data, configuration: URLSessionConfiguration? = nil, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        let session = session(configuration, bytes: body.count, delegate: ComposerUploadTransport(progress: progress))
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.upload(for: request, from: body)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError(status: http.statusCode, message: String(localized: "첨부를 올리지 못했습니다"))
        }
        return try JSONDecoder().decode(Attachment.self, from: data)
    }
}
