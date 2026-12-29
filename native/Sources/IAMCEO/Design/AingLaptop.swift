import SwiftUI
#if os(iOS)
import UIKit
#endif

/// 팀이 일하는 동안 아잉이가 앞에 두는 노트북. 그림 하나를 코드로 그려 모든 아잉이가 함께 쓴다.
/// 아잉이 그림과 같은 정사각형에 그린다: 뚜껑은 입 아래에서 시작해 어느 아잉이의 얼굴도 가리지 않는다.
@MainActor enum AingLaptop {
    /// 뚜껑의 위 끝(그림 높이에 대한 비율). 입은 이보다 위에 있다.
    static let top: CGFloat = 0.60
    private static var made: [Int: CGImage] = [:]

    static func image(size: CGFloat, scale: CGFloat) -> CGImage? {
        let pixels = Int((size * scale).rounded(.up))
        guard pixels > 0 else { return nil }
        if let ready = made[pixels] { return ready }
        let side = CGFloat(pixels)
        #if os(iOS)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1; format.opaque = false
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { draw(in: $0.cgContext, side: side) }.cgImage
        #else
        guard let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        // 그림은 위가 0 인 좌표로 그린다.
        context.translateBy(x: 0, y: side); context.scaleBy(x: 1, y: -1)
        draw(in: context, side: side)
        let image = context.makeImage()
        #endif
        made[pixels] = image
        return image
    }

    private static func draw(in context: CGContext, side: CGFloat) {
        func gray(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor { CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: a) }
        func fill(_ path: CGPath, from: CGColor, to: CGColor) {
            let box = path.boundingBox
            guard let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [from, to] as CFArray, locations: [0, 1]) else { return }
            context.saveGState(); context.addPath(path); context.clip()
            context.drawLinearGradient(gradient, start: CGPoint(x: box.midX, y: box.minY), end: CGPoint(x: box.midX, y: box.maxY), options: [])
            context.restoreGState()
        }
        // 위가 조금 넓다: 화면을 아잉이 쪽으로 세운 뒷면이다.
        let lid = quad(side, top: (0.235, 0.765, top), bottom: (0.255, 0.745, 0.866), radius: 0.035)
        let deck = quad(side, top: (0.222, 0.778, 0.856), bottom: (0.200, 0.800, 0.900), radius: 0.016)
        context.saveGState()
        context.setShadow(offset: CGSize(width: 0, height: side * 0.006), blur: side * 0.035, color: gray(20, 16, 40, 0.42))
        context.addPath(lid); context.setFillColor(gray(190, 196, 208)); context.fillPath()
        context.restoreGState()
        fill(deck, from: gray(208, 213, 222), to: gray(138, 145, 160))
        fill(lid, from: gray(238, 241, 246), to: gray(183, 190, 203))
        // 위 모서리에 맺힌 빛.
        context.saveGState(); context.addPath(lid); context.clip()
        context.addPath(lid); context.setStrokeColor(gray(255, 255, 255, 0.75)); context.setLineWidth(side * 0.012); context.strokePath()
        context.restoreGState()
        let dot = side * 0.054
        context.setFillColor(gray(147, 155, 172)); context.fillEllipse(in: CGRect(x: (side - dot) / 2, y: side * 0.732 - dot / 2, width: dot, height: dot))
    }

    private static func quad(_ side: CGFloat, top: (CGFloat, CGFloat, CGFloat), bottom: (CGFloat, CGFloat, CGFloat), radius: CGFloat) -> CGPath {
        let points = [CGPoint(x: top.0, y: top.2), CGPoint(x: top.1, y: top.2), CGPoint(x: bottom.1, y: bottom.2), CGPoint(x: bottom.0, y: bottom.2)]
            .map { CGPoint(x: $0.x * side, y: $0.y * side) }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: (points[0].x + points[1].x) / 2, y: points[0].y))
        for index in 1...4 { path.addArc(tangent1End: points[index % 4], tangent2End: points[(index + 1) % 4], radius: radius * side) }
        path.closeSubpath()
        return path
    }
}
