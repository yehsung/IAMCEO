import SwiftUI

/// GitHub 마크. primer/octicons 의 mark-github-24(MIT, THIRD-PARTY-NOTICES.md)를 24×24 좌표 그대로 옮겼다. 꾸미거나 기울이지 않는다.
struct GitHubMark: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24, left = rect.midX - 12 * scale, top = rect.midY - 12 * scale
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: left + x * scale, y: top + y * scale) }
        var path = Path()
        path.move(to: p(10.226, 17.284))
        path.addCurve(to: p(5.172, 12.028), control1: p(7.261, 16.924), control2: p(5.172, 14.791))
        path.addCurve(to: p(6.25, 8.884), control1: p(5.172, 10.905), control2: p(5.576, 9.692))
        path.addCurve(to: p(6.34, 5.919), control1: p(5.958, 8.143), control2: p(6.003, 6.57))
        path.addCurve(to: p(9.17, 6.929), control1: p(7.238, 5.807), control2: p(8.451, 6.279))
        path.addCurve(to: p(12.023, 6.525), control1: p(10.023, 6.66), control2: p(10.922, 6.525))
        path.addCurve(to: p(14.83, 6.907), control1: p(13.123, 6.525), control2: p(14.022, 6.66))
        path.addCurve(to: p(17.66, 5.919), control1: p(15.526, 6.278), control2: p(16.762, 5.807))
        path.addCurve(to: p(17.727, 8.861), control1: p(17.975, 6.525), control2: p(18.02, 8.098))
        path.addCurve(to: p(18.828, 12.028), control1: p(18.447, 9.715), control2: p(18.828, 10.861))
        path.addCurve(to: p(13.73, 17.262), control1: p(18.828, 14.791), control2: p(16.739, 16.88))
        path.addCurve(to: p(15.01, 20.069), control1: p(14.493, 17.756), control2: p(15.01, 18.834))
        path.addLine(to: p(15.01, 22.405))
        path.addCurve(to: p(16.245, 23.191), control1: p(15.01, 23.079), control2: p(15.571, 23.461))
        path.addCurve(to: p(23.5, 12.545), control1: p(20.311, 21.641), control2: p(23.5, 17.576))
        path.addCurve(to: p(11.978, 1), control1: p(23.5, 6.188), control2: p(18.334, 1))
        path.addCurve(to: p(0.5, 12.545), control1: p(5.62, 1), control2: p(0.5, 6.188))
        path.addCurve(to: p(7.935, 23.214), control1: p(0.5, 17.531), control2: p(3.667, 21.665))
        path.addCurve(to: p(9.125, 22.428), control1: p(8.541, 23.439), control2: p(9.125, 23.034))
        path.addLine(to: p(9.125, 20.63))
        path.addCurve(to: p(8.047, 20.854), control1: p(8.783, 20.773), control2: p(8.417, 20.849))
        path.addCurve(to: p(5.06, 18.541), control1: p(6.564, 20.854), control2: p(5.688, 20.046))
        path.addCurve(to: p(4.026, 17.508), control1: p(4.813, 17.934), control2: p(4.543, 17.575))
        path.addCurve(to: p(3.667, 17.238), control1: p(3.756, 17.485), control2: p(3.667, 17.373))
        path.addCurve(to: p(4.565, 16.767), control1: p(3.667, 16.968), control2: p(4.117, 16.767))
        path.addCurve(to: p(6.362, 18.002), control1: p(5.217, 16.767), control2: p(5.778, 17.171))
        path.addCurve(to: p(7.845, 18.945), control1: p(6.812, 18.653), control2: p(7.283, 18.945))
        path.addCurve(to: p(9.282, 18.226), control1: p(8.406, 18.945), control2: p(8.765, 18.743))
        path.addCurve(to: p(10.226, 17.283), control1: p(9.664, 17.845), control2: p(9.956, 17.508))
        path.closeSubpath()
        return path
    }
}
