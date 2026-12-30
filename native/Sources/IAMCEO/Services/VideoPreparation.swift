import AVFoundation
import CoreText
import ImageIO
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#endif

/// 영상에서 고르게 뽑은 장면을 시각과 함께 모은 그림(JPEG). 영상을 열지 못하는 AI 도 이 그림으로 내용을 본다.
struct VideoScenes: Sendable, Equatable {
    let seconds: Double
    let count: Int
    let sheets: [Data]
}

/// 올리기 전에 기기에서 하는 일: 장면 그림 만들기와, 큰 영상을 1080p 로 줄이기. 바깥 도구에 기대지 않는다(AVFoundation).
enum VideoPreparation {
    struct Prepared: Sendable {
        /// 보낼 파일. 줄이지 않았으면 원본 그대로다.
        let file: PhotoAttachmentFile
        let scenes: VideoScenes?
    }

    /// 이 크기를 넘고 1080p 로 줄일 만큼 화질이 높은 영상만 줄인다. 휴대폰 망에서 올리는 시간이 절반 아래로 준다.
    #if os(iOS)
    static let shrinkAbove: Int64 = 50 * 1024 * 1024
    #else
    /// Mac 은 대개 서버와 같은 컴퓨터이거나 빠른 망이다. 한도를 넘을 때만 줄인다.
    static let shrinkAbove = VideoTransfer.maximumBytes
    #endif
    /// 1080p 로 줄인 영상은 1초에 10Mbit 안팎이다. 화면 녹화처럼 이보다 가벼운 영상은 다시 만들어도 작아지지 않고 글자만 흐려진다.
    static let shrinkAboveBitsPerSecond = 12_000_000.0

    static func shouldShrink(bytes: Int64, seconds: Double, above limit: Int64 = shrinkAbove) -> Bool {
        guard bytes > limit, seconds > 0 else { return false }
        return bytes > VideoTransfer.maximumBytes || Double(bytes) * 8 / seconds > shrinkAboveBitsPerSecond
    }

    /// `progress` 는 줄이는 동안의 0...1. 장면을 뽑지 못하는 파일(webm·mkv 등)과 줄이지 못한 파일은 원본을 그대로 보낸다.
    static func prepare(_ file: PhotoAttachmentFile, shrinkAbove limit: Int64 = shrinkAbove,
                        progress: @escaping @Sendable (Double) -> Void) async throws -> Prepared {
        let asset = AVURLAsset(url: file.url)
        guard let duration = try? await asset.load(.duration), duration.isNumeric, duration.seconds > 0,
              let tracks = try? await asset.loadTracks(withMediaType: .video), !tracks.isEmpty else {
            try Task.checkCancellation()
            return Prepared(file: file, scenes: nil)
        }
        let scenes = await scenes(of: asset, seconds: duration.seconds)
        try Task.checkCancellation()
        let bytes = try VideoTransfer.size(of: file.url)
        guard shouldShrink(bytes: bytes, seconds: duration.seconds, above: limit) else { return Prepared(file: file, scenes: scenes) }
        let smaller = try await shrink(asset, name: file.url.deletingPathExtension().lastPathComponent, below: bytes, progress: progress)
        return Prepared(file: smaller ?? file, scenes: scenes)
    }

    /// 긴 변 1920 안으로 줄인다. 세로 화면 녹화는 884×1920 처럼 세로 그대로라 글자가 읽힌다. 위치 정보는 담지 않는다.
    /// 앱이 뒤로 가면 iOS 가 변환을 끊는다. 돌아온 뒤 한 번 더 한다.
    private static func shrink(_ asset: AVURLAsset, name: String, below bytes: Int64,
                               progress: @escaping @Sendable (Double) -> Void) async throws -> PhotoAttachmentFile? {
        for attempt in 0..<2 {
            guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1920x1080) else { return nil }
            session.metadataItemFilter = .forSharing()
            session.shouldOptimizeForNetworkUse = true
            let output = try PhotoAttachmentFile.empty(filename: "\(name).mp4")
            do {
                try await export(session, to: output.url, progress: progress)
                try Task.checkCancellation()
                return try VideoTransfer.size(of: output.url) < bytes ? output : nil
            } catch {
                output.cleanup()
                try Task.checkCancellation()
                if attempt == 0 { try await waitUntilForeground() }
            }
        }
        return nil
    }

    private static func export(_ session: AVAssetExportSession, to url: URL, progress: @escaping @Sendable (Double) -> Void) async throws {
        session.outputURL = url
        session.outputFileType = .mp4
        // AVAssetExportSession 의 진행률과 취소는 다른 스레드에서 불러도 된다.
        nonisolated(unsafe) let running = session
        let watcher = Task {
            while !Task.isCancelled {
                try await Task.sleep(for: .milliseconds(500))
                progress(Double(running.progress))
            }
        }
        defer { watcher.cancel() }
        await withTaskCancellationHandler {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in running.exportAsynchronously { done.resume() } }
        } onCancel: { running.cancelExport() }
        guard running.status == .completed else { throw running.error ?? PhotoAttachmentError.encodingFailed }
    }

    @MainActor private static func waitUntilForeground() async throws {
        #if os(iOS)
        while UIApplication.shared.applicationState == .background { try await Task.sleep(for: .milliseconds(500)) }
        #endif
    }
}

// 장면 그림
extension VideoPreparation {
    /// 그림 한 장의 긴 변. AI 가 그림을 줄여 볼 때도 칸 안의 글자가 남는 크기다.
    private static let sheetSide: CGFloat = 1920
    static let maximumFrames = 24
    private static let gap: CGFloat = 8

    /// 짧은 영상은 1초에 한 장, 긴 영상은 처음부터 끝까지 고르게 24장.
    static func sceneTimes(seconds: Double) -> [Double] {
        let count = min(maximumFrames, max(4, Int(seconds.rounded(.up))))
        let last = max(0, seconds - 0.1)
        return (0..<count).map { last * Double($0) / Double(count - 1) }
    }

    static func timeLabel(_ seconds: Double) -> String {
        let total = max(0, Int(seconds))
        return total >= 3600 ? String(format: "%d:%02d:%02d", total / 3600, total / 60 % 60, total % 60)
            : String(format: "%d:%02d", total / 60, total % 60)
    }

    /// 가로 영상은 2×3, 세로 영상은 옆으로 네 칸. 뽑지 못하면 nil.
    static func scenes(of asset: AVAsset, seconds: Double) async -> VideoScenes? {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: sheetSide / 2, height: sheetSide * 0.6)
        let times = sceneTimes(seconds: seconds)
        let step = times[1] - times[0]
        // 가까운 앞뒤 화면이면 된다. 정확한 자리를 찾느라 처음부터 풀지 않는다. 칸에는 실제로 뽑힌 시각을 적는다.
        let tolerance = CMTime(seconds: min(1, step / 2), preferredTimescale: 600)
        generator.requestedTimeToleranceBefore = tolerance
        generator.requestedTimeToleranceAfter = tolerance
        var sheets: [Data] = [], page: [(CGImage, String)] = [], count = 0, last = -1.0
        func close() {
            if let data = sheet(page) { sheets.append(data); count += page.count }
            page = []
        }
        for await result in generator.images(for: times.map { CMTime(seconds: $0, preferredTimescale: 600) }) {
            if Task.isCancelled { return nil }
            guard case .success(_, let image, let actual) = result, actual.seconds > last else { continue }
            last = actual.seconds
            page.append((image, timeLabel(actual.seconds)))
            if page.count == (image.width >= image.height ? 6 : 4) { close() }
        }
        if !page.isEmpty { close() }
        return sheets.isEmpty ? nil : VideoScenes(seconds: seconds, count: count, sheets: sheets)
    }

    private static func sheet(_ frames: [(CGImage, String)]) -> Data? {
        guard let first = frames.first?.0 else { return nil }
        let columns = min(frames.count, first.width >= first.height ? 2 : 4)
        let rows = (frames.count + columns - 1) / columns
        let full: CGFloat = first.width >= first.height ? 2 : 4
        let cellWidth = ((sheetSide - gap * (full - 1)) / full).rounded(.down)
        let cellHeight = (cellWidth * CGFloat(first.height) / CGFloat(first.width)).rounded(.down)
        let size = CGSize(width: cellWidth * CGFloat(columns) + gap * CGFloat(columns - 1), height: cellHeight * CGFloat(rows) + gap * CGFloat(rows - 1))
        guard cellHeight >= 1, let context = CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.setFillColor(CGColor(gray: 0.2, alpha: 1))
        context.fill(CGRect(origin: .zero, size: size))
        let font = CTFontCreateWithName("Menlo-Bold" as CFString, 30, nil)
        for (index, (image, label)) in frames.enumerated() {
            let cell = CGRect(x: CGFloat(index % columns) * (cellWidth + gap), y: size.height - CGFloat(index / columns + 1) * (cellHeight + gap) + gap,
                              width: cellWidth, height: cellHeight)
            context.draw(image, in: cell)
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: label, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 1, alpha: 1),
            ]))
            let width = CTLineGetTypographicBounds(line, nil, nil, nil)
            context.setFillColor(CGColor(gray: 0, alpha: 0.75))
            context.fill(CGRect(x: cell.minX, y: cell.maxY - 42, width: width + 20, height: 42))
            context.textPosition = CGPoint(x: cell.minX + 10, y: cell.maxY - 32)
            CTLineDraw(line, context)
        }
        guard let image = context.makeImage() else { return nil }
        for quality in [0.8, 0.5] {
            let data = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { return nil }
            if data.length <= VideoTransfer.maximumSheetBytes { return data as Data }
        }
        return nil
    }
}
