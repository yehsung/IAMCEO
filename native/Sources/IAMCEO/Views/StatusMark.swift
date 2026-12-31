import SwiftUI

/// 줄 왼쪽의 상태 그림. 색을 못 가려도 모양으로 안다: 진행은 단계만큼 찬 원, 기다림은 점선 원, 막힘은 느낌표, 끝은 체크, 예약은 시계, 보류는 멈춤.
enum StatusMarkKind: Equatable {
    case progress(Double), waiting, blocked, fresh, done, dropped, scheduled, held

    static func of(_ request: OwnerRequest, fresh: Bool = false) -> StatusMarkKind { of(request.stage, fresh: fresh) }
    static func of(_ stage: OwnerRequestStage, fresh: Bool = false) -> StatusMarkKind {
        switch stage {
        case .received: .waiting
        case .accepted: .progress(0.25)
        case .assigned: .progress(0.5)
        case .inProgress, .unknown: .progress(0.75)
        case .reported: .progress(0.9)
        case .blocked: .blocked
        case .done: fresh ? .fresh : .done
        case .dropped: .dropped
        }
    }
    /// 목록의 줄. 하나만 시킨 일과 여럿 가운데 하나가 같은 단계면 그림도 같다.
    static func of(_ line: RequestBoardLine) -> StatusMarkKind {
        if line.part == .rest { return .waiting }
        return switch line.status {
        case .step(let stage): of(stage)
        case .doing: .progress(0.75)
        case .blocked, .failed: .blocked
        case .held: .held
        case .done, .toldDone: line.section == .fresh ? .fresh : .done
        case .unconfirmed: .waiting
        case .cancelled: .dropped
        }
    }
}

struct StatusMark: View {
    let kind: StatusMarkKind
    /// 줄 제목과 함께 커진다. 아주 큰 글자에서도 글 자리를 다 차지하지 않게 멈춘다.
    @ScaledMetric(relativeTo: .subheadline) private var scaled: CGFloat = 19
    private var side: CGFloat { min(scaled, 34) }

    var body: some View {
        Group {
            switch kind {
            case .progress(let share):
                ZStack {
                    Circle().strokeBorder(CE.live, lineWidth: side * 0.085)
                    StatusPie(share: share).fill(CE.live).padding(side * 0.19)
                }
            case .waiting: Circle().strokeBorder(CE.ink3, style: StrokeStyle(lineWidth: side * 0.085, dash: [side * 0.145, side * 0.143]))
            case .blocked: symbol("exclamationmark.circle.fill", CE.danger)
            case .fresh: symbol("checkmark.circle.fill", CE.success)
            case .done: symbol("checkmark.circle", CE.ink3)
            case .dropped: symbol("minus.circle", CE.ink3)
            case .scheduled: symbol("clock", CE.ink3)
            case .held: symbol("pause.circle", CE.warn)
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }

    private func symbol(_ name: String, _ color: Color) -> some View {
        Image(systemName: name).resizable().scaledToFit().foregroundStyle(color)
    }
}

/// 열두 시에서 시계 방향으로 차는 조각.
private struct StatusPie: Shape {
    var share: Double
    var animatableData: Double { get { share } set { share = newValue } }
    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        var path = Path()
        path.move(to: center)
        path.addArc(center: center, radius: min(rect.width, rect.height) / 2, startAngle: .degrees(-90), endAngle: .degrees(-90 + 360 * min(1, max(0, share))), clockwise: false)
        path.closeSubpath()
        return path
    }
}
