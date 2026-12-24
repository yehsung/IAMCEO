import CoreGraphics
import CryptoKit
import Foundation
import ImageIO

/// 목록과 대화의 작은 그림. 서버에 줄인 그림을 달라고 하고(`?w=`), 받은 것은 이 기기에 남겨 앱을 다시 켜도 다시 받지 않는다.
/// 옛 서버는 `?w=` 를 모르고 원본을 준다: 그때도 줄여서 남긴다. 원본은 크게 볼 때 FileResources 가 받는다.
@MainActor final class Thumbnails {
    /// 서버가 아는 폭(server/files.ts 의 THUMBNAIL_WIDTHS).
    enum Width: Int { case row = 320, chat = 960 }

    static let shared = Thumbnails(folder: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent(Bundle.main.bundleIdentifier ?? "IAMCEO", isDirectory: true).appendingPathComponent("thumbnails", isDirectory: true))

    private let folder: URL?
    private let limit: Int
    private var swept = false
    private final class Entry { let image: CGImage; init(_ image: CGImage) { self.image = image } }
    /// 목록을 오르내릴 때 다시 열지 않는다.
    private let opened: NSCache<NSString, Entry> = {
        let cache = NSCache<NSString, Entry>()
        cache.countLimit = 200; cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()
    /// 이보다 큰 답은 줄인 그림이 아니다(옛 서버의 원본).
    nonisolated private static let keepsAsIs = 400 * 1024

    init(folder: URL?, limit: Int = 64 * 1024 * 1024) { self.folder = folder; self.limit = limit }

    nonisolated static func key(endpoint: String, url: String, width: Int) -> String {
        SHA256.hash(data: Data("\(endpoint)\n\(url)\n\(width)".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private struct Decoded: @unchecked Sendable { let image: CGImage? }

    /// 그릴 수 없는 형식이면 nil. 기다리던 화면이 사라지면 받기도 멈춘다.
    func image(_ attachment: Attachment, api: APIClient, width: Width, maxPixel: Int) async throws -> CGImage? {
        let name = Self.key(endpoint: api.endpoint.url.absoluteString, url: attachment.url, width: width.rawValue)
        let held = "\(name)|\(maxPixel)" as NSString
        if let hit = opened.object(forKey: held) { return hit.image }
        let image = try await load(attachment, api: api, width: width, maxPixel: maxPixel, file: folder?.appendingPathComponent(name))
        if let image { opened.setObject(Entry(image), forKey: held, cost: image.bytesPerRow * image.height) }
        return image
    }

    private func load(_ attachment: Attachment, api: APIClient, width: Width, maxPixel: Int, file: URL?) async throws -> CGImage? {
        let kept = await Task.detached(priority: .userInitiated) {
            Decoded(image: file.flatMap { try? Data(contentsOf: $0) }.flatMap { PreviewImages.decode($0, maxPixel: maxPixel) })
        }.value.image
        if let kept { return kept }
        let data = try await api.attachmentThumbnail(attachment, width: width.rawValue)
        try Task.checkCancellation()
        let sweeps = !swept
        swept = true
        let limit = self.limit, side = width.rawValue
        return await Task.detached(priority: .userInitiated) {
            let image = PreviewImages.decode(data, maxPixel: maxPixel)
            if image != nil, let file, let small = data.count <= Self.keepsAsIs ? data : Self.shrunk(data, side: side) { Self.write(small, to: file) }
            if sweeps, let file { Self.sweep(file.deletingLastPathComponent(), limit: limit) }
            return Decoded(image: image)
        }.value.image
    }

    /// 다른 서버로 옮기거나 이 기기에서 나갈 때 남긴 그림을 지운다.
    func forgetAll() {
        opened.removeAllObjects()
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }

    nonisolated private static func shrunk(_ data: Data, side: Int) -> Data? {
        guard let image = PreviewImages.decode(data, maxPixel: side) else { return nil }
        let opaque = [CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, (opaque ? "public.jpeg" : "public.png") as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? out as Data : nil
    }

    nonisolated private static func write(_ data: Data, to file: URL) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard (try? data.write(to: file, options: .atomic)) != nil else { return }
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    /// 한도를 넘으면 오래된 것부터 지운다. 앱을 켤 때마다 한 번이면 넉넉하다(한 장이 수십 KB 이다).
    nonisolated static func sweep(_ folder: URL, limit: Int) {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let files = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []).compactMap { url in
            (try? url.resourceValues(forKeys: keys)).map { (url: url, size: $0.fileSize ?? 0, date: $0.contentModificationDate ?? .distantPast) }
        }
        var total = files.reduce(0) { $0 + $1.size }
        for file in files.sorted(by: { $0.date < $1.date }) {
            guard total > limit else { return }
            if (try? FileManager.default.removeItem(at: file.url)) != nil { total -= file.size }
        }
    }
}
