#if os(macOS)
import SwiftUI

/// 창 하나의 배경 그림. 오로라와 무대 빛은 방사형 그라데이션이라 창 크기로 CPU 가 칠한다. 한 번 칠해 그림으로 두고
/// 왼쪽 목록 뒤, 가운데, 오른쪽 칸, 입력칸 아래가 같은 그림의 자기 자리를 보인다. 그래서 이음새가 없고 스크롤할 때 다시 칠하지 않는다.
@MainActor @Observable final class WindowBackdrop {
    private(set) var size: CGSize = .zero
    private(set) var picture: CGImage?
    @ObservationIgnored private var drawnKey = ""
    @ObservationIgnored private var work: Task<Void, Never>?

    /// 창을 끄는 동안에는 앞 그림을 늘려 보이고, 멈추면 새 크기로 한 번 칠한다.
    func measure(_ next: CGSize) {
        guard next != size, next.width > 0, next.height > 0 else { return }
        size = next
        redraw(after: .milliseconds(300))
    }

    /// 테마가 바뀌었다. 옛 그림은 바로 치운다.
    func themeChanged() { picture = nil; drawnKey = ""; redraw(after: .milliseconds(50)) }

    private func redraw(after delay: Duration) {
        work?.cancel()
        work = Task { [weak self] in
            do { try await Task.sleep(for: delay) } catch { return }
            self?.draw()
        }
    }

    private func draw() {
        let key = "\(CE.style.key)|\(Int(size.width))x\(Int(size.height))"
        guard size.width > 0, key != drawnKey else { return }
        let renderer = ImageRenderer(content: BackdropArt().frame(width: size.width, height: size.height))
        // 부드러운 빛뿐이라 1배로 충분하다.
        renderer.scale = 1
        renderer.isOpaque = true
        guard let image = renderer.cgImage else { return }
        drawnKey = key; picture = image
    }
}

/// 창 배경의 본디 그림.
struct BackdropArt: View {
    var body: some View {
        ZStack {
            AmbientBackground()
            StageLights()
        }
    }
}

/// 창 배경에서 이 뷰가 놓인 자리만큼. 창의 오른쪽 아래를 기준으로 맞춘다(왼쪽 목록이 접히고 펴져도 같은 자리다).
struct BackdropSlice: View {
    /// 없으면(창 뿌리 밖, 시험) 제자리에 바로 칠한다.
    @Environment(WindowBackdrop.self) private var backdrop: WindowBackdrop?
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    /// 이 뷰의 오른쪽 끝에서 창의 오른쪽 끝까지.
    var trailing: CGFloat = 0

    var body: some View {
        GeometryReader { geo in
            let window = backdrop?.size ?? .zero
            if window.width > 0, window.height > 0 {
                art.frame(width: window.width, height: window.height)
                    .offset(x: geo.size.width + trailing - window.width, y: geo.size.height - window.height)
            } else {
                BackdropArt()
            }
        }
        .clipped()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// 투명도 줄이기는 빛이 없는 단색이라 그림을 쓰지 않는다.
    @ViewBuilder private var art: some View {
        if let picture = backdrop?.picture, !reduceTransparency {
            Image(decorative: picture, scale: 1).resizable().interpolation(.medium)
        } else {
            BackdropArt()
        }
    }
}

/// Web shell stage lights (LocalLight): violet at (60%, 0) min(980, 80%) wide, aspect .42, strength .34; orchid at
/// (66%, 100%) min(860, 70%) wide, aspect .38, strength .28; each a, a × .42 at 45%, 0. Laid out in window
/// coordinates like the web stage, which spans under the rail.
private struct StageLights: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            if !reduceTransparency && CE.isStandard {
                ZStack {
                    light(CE.violet, strength: 0.34, width: min(980, w * 0.8), aspect: 0.42)
                        .position(x: w * 0.6, y: 0)
                    light(CE.orchid, strength: 0.28, width: min(860, w * 0.7), aspect: 0.38)
                        .position(x: w * 0.66, y: h)
                }
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func light(_ color: Color, strength a: Double, width: CGFloat, aspect: CGFloat) -> some View {
        EllipticalGradient(stops: [
            .init(color: color.opacity(a), location: 0),
            .init(color: color.opacity(a * 0.42), location: 0.45),
            .init(color: color.opacity(0), location: 1),
        ])
        .frame(width: width, height: width * aspect)
    }
}
#endif
