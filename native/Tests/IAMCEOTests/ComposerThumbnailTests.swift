import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import IAMCEO

/// 0.4.0(C5): 입력칸 첨부의 작은 그림을 메인 스레드 밖에서 줄여도 그림은 점 하나까지 같다.
final class ComposerThumbnailTests: XCTestCase {
    /// 0.3.5 의 `ComposerChipThumb.load()` 가 메인 스레드에서 하던 그대로.
    private func before(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 60,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private func picture(width: Int, height: Int, type: UTType, orientation: Int = 1) throws -> Data {
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        for step in 0..<16 {
            context.setFillColor(red: CGFloat(step) / 16, green: 0.4, blue: 1 - CGFloat(step) / 16, alpha: 1)
            context.fill(CGRect(x: step * width / 16, y: 0, width: width / 16 + 1, height: height * (step + 1) / 16))
        }
        let data = NSMutableData()
        let target = try XCTUnwrap(CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, try XCTUnwrap(context.makeImage()), [kCGImagePropertyOrientation: orientation] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(target))
        return data as Data
    }

    func testTheShrunkPictureIsTheSame() async throws {
        let sources = [try picture(width: 640, height: 400, type: .png), try picture(width: 1200, height: 800, type: .jpeg, orientation: 6),
                       try picture(width: 24, height: 24, type: .png)]
        for data in sources {
            let old = try XCTUnwrap(before(data))
            let shrunk = await PreviewImages.decodeOffMain(data, maxPixel: 60)
            let new = try XCTUnwrap(shrunk)
            XCTAssertEqual(new.width, old.width)
            XCTAssertEqual(new.height, old.height)
            XCTAssertEqual(new.dataProvider?.data as Data?, old.dataProvider?.data as Data?)
        }
        let turned = await PreviewImages.decodeOffMain(sources[1], maxPixel: 60)
        XCTAssertLessThan(try XCTUnwrap(turned).width, try XCTUnwrap(turned).height, "사진의 방향을 지킨다")
    }

    func testAFileThatIsNotAPictureKeepsThePhotoGlyph() async {
        XCTAssertNil(before(Data("그림이 아님".utf8)))
        let none = await PreviewImages.decodeOffMain(Data("그림이 아님".utf8), maxPixel: 60)
        XCTAssertNil(none)
    }
}
