import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.2.12: 키 큰 카드의 테두리 빛은 네 조각(위·아래 띠, 왼쪽·오른쪽 가는 줄)으로 그린다(11-28 iPhone 자료 목록이 열 때마다 굳던 것).
/// 조각들이 테두리를 빈틈·겹침 없이 그대로 덮는지, 칠하는 넓이가 카드 넓이보다 훨씬 작은지 본다.
@MainActor
final class CardRimTests: XCTestCase {
    private let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
    private let width: CGFloat = 1.25

    /// The whole rim, as `strokeBorder` drew it before.
    private func wholeContains(_ point: CGPoint, card: CGSize) -> Bool {
        RimOutline(shape: shape, width: width, card: card, origin: .zero)
            .path(in: CGRect(origin: .zero, size: card)).contains(point)
    }

    private func nearEdge(_ point: CGPoint, card: CGSize) -> Bool {
        let around = [(-0.05, 0.0), (0.05, 0.0), (0.0, -0.05), (0.0, 0.05)].map { wholeContains(CGPoint(x: point.x + $0.0, y: point.y + $0.1), card: card) }
        return Set(around).count > 1
    }

    /// The same point through the piece that covers it (in that piece's own coordinates), and how many pieces cover it.
    private func pieceCoverage(_ point: CGPoint, card: CGSize) -> Int {
        CardRimLights.pieces(card, width: width).filter { piece in
            guard piece.contains(point) else { return false }
            let local = CGPoint(x: point.x - piece.minX, y: point.y - piece.minY)
            return RimOutline(shape: shape, width: width, card: card, origin: piece.origin)
                .path(in: CGRect(origin: .zero, size: piece.size)).contains(local)
        }.count
    }

    func testPiecesDrawExactlyTheWholeRimOfATallCard() {
        for card in [CGSize(width: 358, height: 52_000), CGSize(width: 300, height: CardRimLights.wholeHeight + 1), CGSize(width: 1180, height: 3_000)] {
            var rows: [CGFloat] = []
            // 가장자리 바로 위(경계선 위의 점은 어느 쪽에 넣을지 정해져 있지 않다)는 피한다.
            for y in stride(from: CGFloat(0.11), through: 60, by: 0.37) { rows.append(y); rows.append(card.height - y) }
            for y in stride(from: CGFloat(0.13), to: card.height, by: card.height / 97) { rows.append(y) }
            for y in rows {
                var columns: [CGFloat] = []
                for x in stride(from: CGFloat(0.07), through: 30, by: 0.29) { columns.append(x); columns.append(card.width - x) }
                columns.append(card.width / 2)
                for x in columns {
                    let point = CGPoint(x: x, y: y)
                    let whole = wholeContains(point, card: card)
                    let covered = pieceCoverage(point, card: card)
                    XCTAssertLessThanOrEqual(covered, 1, "overlap at \(point) on \(card)")
                    // 테두리 경계에서 0.05pt 안쪽은 비교하지 않는다: SwiftUI 의 둥근 모서리 경로는 좌표가 수천 pt 를 넘으면
                    // 그만큼 어긋난다(같은 점이 높이 3,000 카드와 9,000 카드에서 다르게 나온다). 조각은 작은 좌표로 그린다.
                    if (covered == 1) != whole, nearEdge(point, card: card) { continue }
                    XCTAssertEqual(covered == 1, whole, "piece rim differs at \(point) on \(card)")
                }
            }
        }
    }

    func testPiecesShadeAFractionOfATallCard() {
        let card = CGSize(width: 358, height: 52_000)
        let shaded = CardRimLights.pieces(card, width: width).reduce(CGFloat(0)) { $0 + $1.width * $1.height }
        XCTAssertLessThan(shaded / (card.width * card.height), 0.03)
    }

    func testPiecesStayInsideASmallCard() {
        let card = CGSize(width: 40, height: CardRimLights.wholeHeight + 10)
        for piece in CardRimLights.pieces(card, width: width) {
            XCTAssertTrue(CGRect(origin: .zero, size: card).contains(piece), "\(piece) outside \(card)")
            XCTAssertGreaterThanOrEqual(piece.width, 0); XCTAssertGreaterThanOrEqual(piece.height, 0)
        }
    }
}
