import SwiftUI
#if os(macOS)
import AppKit
typealias LayerMotionBase = NSView
#else
import UIKit
typealias LayerMotionBase = UIView
#endif

/// 되풀이하는 작은 움직임(답을 쓰는 점 셋, 숨 쉬는 아잉이)을 레이어에 맡긴다. SwiftUI 의 TimelineView 로 그리면 한 칸 움직일 때마다
/// 창 전체의 배치를 다시 살펴 코어의 30~45%를 쓴다. 레이어 애니메이션은 시스템의 그리기 프로세스가 돌려, 한 번 걸면 앱은 쉰다(LayerPulse 와 같다).
/// 움직임의 모양은 앞과 같은 식(`ChatTypingDots.lift`, `SecretaryAvatar.breath`)에서 뽑는다.
enum LayerMotion: Equatable {
    /// 점 셋. 색은 이 자리의 환경으로 이미 정한 것이다.
    case dots(CGColor)
    /// 크기에 맞춰 줄여 둔 아잉이 그림.
    case face(CGImage, size: CGFloat)

    static func == (a: LayerMotion, b: LayerMotion) -> Bool {
        switch (a, b) {
        case let (.dots(x), .dots(y)): x == y
        case let (.face(x, s), .face(y, t)): x === y && s == t
        default: false
        }
    }

    /// 한 주기를 나눈 수. 사이는 곧은 선으로 잇는다.
    static let steps = 24

    static var dotSize: CGFloat { 6 }
    static var dotGap: CGFloat { 4 }
    /// 점 셋의 높이(앞의 -2pt 오르기)와 밝기(0.3~1).
    static func dotRise(_ lift: Double) -> CGFloat { 2 * lift }
    static func dotLight(_ lift: Double) -> Double { 0.3 + 0.7 * lift }
    static func faceScale(_ lift: Double) -> CGSize { CGSize(width: 1 + 0.03 * (1 - lift), height: 1 - 0.04 * (1 - lift)) }
    static func faceRise(_ lift: Double, size: CGFloat) -> CGFloat { size * 0.05 * lift }

    /// 주기를 steps 로 나눈 들림 값. 처음과 끝이 같아 이음매가 없다.
    static func dotLifts(_ index: Int) -> [Double] { (0...steps).map { ChatTypingDots.lift(at: 900 + ChatTypingDots.period * Double($0) / Double(steps), index: index) } }
    static let breathLifts: [Double] = (0...steps).map { SecretaryAvatar.breath(at: SecretaryAvatar.period * Double($0) / Double(steps)) }
}

final class LayerMotionView: LayerMotionBase {
    static let key = "motion"
    private(set) var parts: [CALayer] = []
    private var motion: LayerMotion?
    private var moves: [CAAnimation] = []

    /// 위로 가는 쪽. Mac 의 레이어는 아래가 0 이다.
    #if os(macOS)
    private static let up: CGFloat = 1
    private var root: CALayer? { layer }
    override init(frame: NSRect) { super.init(frame: frame); wantsLayer = true; clipsToBounds = false; layer?.masksToBounds = false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); window == nil ? stop() : resume() }
    #else
    private static let up: CGFloat = -1
    private var root: CALayer? { layer }
    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false; clipsToBounds = false
        // 앱이 뒤에 있는 동안 시스템이 움직임을 걷어 갔으면 돌아올 때 다시 건다.
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.willEnterForegroundNotification, object: nil)
    }
    override func didMoveToWindow() { super.didMoveToWindow(); window == nil ? stop() : resume() }
    #endif
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ next: LayerMotion) {
        guard next != motion else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        // 색이나 표정만 바뀌면 움직임을 끊지 않는다.
        switch (motion, next) {
        case (.dots?, let .dots(color)): parts.forEach { $0.backgroundColor = color }; motion = next; return
        case let (.face(_, size)?, .face(image, now)) where size == now: parts.first?.contents = image; motion = next; return
        default: break
        }
        parts.forEach { $0.removeFromSuperlayer() }
        motion = next
        switch next {
        case .dots(let color): (parts, moves) = Self.dots(color)
        case .face(let image, let size): (parts, moves) = Self.face(image, size: size)
        }
        parts.forEach { root?.addSublayer($0) }
        resume()
    }

    @objc private func resume() {
        guard window != nil else { return }
        for (part, move) in zip(parts, moves) where part.animation(forKey: Self.key) == nil { part.add(move, forKey: Self.key) }
    }
    private func stop() { parts.forEach { $0.removeAnimation(forKey: Self.key) } }

    private static func dots(_ color: CGColor) -> ([CALayer], [CAAnimation]) {
        let size = LayerMotion.dotSize, y = size / 2
        var layers: [CALayer] = [], moves: [CAAnimation] = []
        for index in 0..<3 {
            let dot = CALayer(), lifts = LayerMotion.dotLifts(index)
            dot.bounds = CGRect(x: 0, y: 0, width: size, height: size); dot.cornerRadius = size / 2; dot.backgroundColor = color
            dot.position = CGPoint(x: size / 2 + CGFloat(index) * (size + LayerMotion.dotGap), y: y)
            dot.opacity = Float(LayerMotion.dotLight(0))
            layers.append(dot)
            moves.append(group(ChatTypingDots.period, [("position.y", lifts.map { y + up * LayerMotion.dotRise($0) }), ("opacity", lifts.map(LayerMotion.dotLight))]))
        }
        return (layers, moves)
    }

    private static func face(_ image: CGImage, size: CGFloat) -> ([CALayer], [CAAnimation]) {
        let face = CALayer(), lifts = LayerMotion.breathLifts, foot: CGFloat = up > 0 ? 0 : size
        // 발끝을 붙인 채 늘고 준다.
        face.anchorPoint = CGPoint(x: 0.5, y: up > 0 ? 0 : 1)
        face.bounds = CGRect(x: 0, y: 0, width: size, height: size); face.position = CGPoint(x: size / 2, y: foot)
        face.contents = image; face.contentsGravity = .resizeAspect; face.minificationFilter = .trilinear
        let rest = LayerMotion.faceScale(0); face.transform = CATransform3DMakeScale(rest.width, rest.height, 1)
        return ([face], [group(SecretaryAvatar.period, [
            ("position.y", lifts.map { foot + up * LayerMotion.faceRise($0, size: size) }),
            ("transform", lifts.map { let s = LayerMotion.faceScale($0); return NSValue(caTransform3D: CATransform3DMakeScale(s.width, s.height, 1)) }),
        ])])
    }

    private static func group(_ duration: Double, _ tracks: [(String, [Any])]) -> CAAnimationGroup {
        let group = CAAnimationGroup()
        group.animations = tracks.map { path, values in
            let track = CAKeyframeAnimation(keyPath: path); track.values = values; track.calculationMode = .linear; track.duration = duration
            return track
        }
        group.duration = duration; group.repeatCount = .infinity; group.isRemovedOnCompletion = false
        return group
    }
}

#if os(macOS)
struct LayerMotionSurface: NSViewRepresentable {
    let motion: LayerMotion
    func makeNSView(context: Context) -> LayerMotionView { LayerMotionView() }
    func updateNSView(_ view: LayerMotionView, context: Context) { view.show(motion) }
}
#else
struct LayerMotionSurface: UIViewRepresentable {
    let motion: LayerMotion
    func makeUIView(context: Context) -> LayerMotionView { LayerMotionView() }
    func updateUIView(_ view: LayerMotionView, context: Context) { view.show(motion) }
}
#endif

/// 레이어에 올릴 아잉이 그림을 보이는 크기로 한 번만 줄여 둔다(큰 그림을 그대로 올리면 작은 얼굴의 가장자리가 거칠다).
@MainActor enum LayerFaces {
    private static var made: [String: CGImage] = [:]
    /// 없는 그림(감은 눈이 없는 캐릭터). 볼 때마다 다시 찾지 않는다.
    private static var absent: Set<String> = []
    static func image(named name: String, size: CGFloat, scale: CGFloat) -> CGImage? {
        let pixels = Int((size * scale).rounded(.up)); guard pixels > 0 else { return nil }
        let key = "\(name) \(pixels)"
        if let ready = made[key] { return ready }
        guard !absent.contains(name) else { return nil }
        #if os(macOS)
        guard let source = NSImage(named: name)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { absent.insert(name); return nil }
        #else
        guard let source = UIImage(named: name)?.cgImage else { absent.insert(name); return nil }
        #endif
        let space = source.colorSpace.flatMap { $0.model == .rgb && $0.supportsOutput ? $0 : nil } ?? CGColorSpace(name: CGColorSpace.sRGB)!
        guard let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let fit = CGFloat(pixels) / CGFloat(max(source.width, source.height)), w = CGFloat(source.width) * fit, h = CGFloat(source.height) * fit
        context.interpolationQuality = .high
        context.draw(source, in: CGRect(x: (CGFloat(pixels) - w) / 2, y: (CGFloat(pixels) - h) / 2, width: w, height: h))
        guard let image = context.makeImage() else { return nil }
        made[key] = image
        return image
    }
}
