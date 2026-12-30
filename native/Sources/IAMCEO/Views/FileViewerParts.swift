import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 자료를 보여 주는 여러 화면이 함께 쓰는 부품.

/// Wrapping row (web flex-wrap with align-items center): items keep their size, move to the next line when they do
/// not fit, sit centred on their line, and an item wider than the line is narrowed to it (a one-line label truncates).
/// 줄 맨 앞에 선 글씨 단추(ceGhostLeadingInFlow)는 안쪽 여백만큼 당겨 글자가 줄의 처음과 맞는다.
struct ChipFlow: Layout {
    struct LeadingInset: LayoutValueKey { static let defaultValue: CGFloat = 0 }
    var spacing: CGFloat = 6
    /// Between lines; `spacing` when nil.
    var lineSpacing: CGFloat? = nil

    private struct Line { var items: [(index: Int, size: CGSize)] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func lines(_ limit: CGFloat, _ subviews: Subviews) -> [Line] {
        var lines = [Line()]
        for (index, view) in subviews.enumerated() {
            var size = view.sizeThatFits(.unspecified)
            if size.width > limit {
                size = view.sizeThatFits(ProposedViewSize(width: limit, height: nil))
                size.width = min(size.width, limit)
            }
            if !lines[lines.count - 1].items.isEmpty, lines[lines.count - 1].width + spacing + size.width > limit {
                lines.append(Line())
            }
            var line = lines[lines.count - 1]
            line.width += (line.items.isEmpty ? 0 : spacing) + size.width
            line.height = max(line.height, size.height)
            line.items.append((index, size))
            lines[lines.count - 1] = line
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let all = lines(proposal.width ?? .infinity, subviews)
        let height = all.reduce(0) { $0 + $1.height } + (lineSpacing ?? spacing) * CGFloat(max(0, all.count - 1))
        return CGSize(width: proposal.width ?? all.map(\.width).max() ?? 0, height: all.first?.items.isEmpty == true ? 0 : height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for line in lines(bounds.width, subviews) {
            var x = bounds.minX - (line.items.first.map { subviews[$0.index][LeadingInset.self] } ?? 0)
            for item in line.items {
                subviews[item.index].place(at: CGPoint(x: x, y: y + (line.height - item.size.height) / 2), proposal: ProposedViewSize(item.size))
                x += item.size.width + spacing
            }
            y += line.height + (lineSpacing ?? spacing)
        }
    }
}

extension View {
    /// Quiet surface for attachment tiles and cards (shared with Chat and Inbox). Not glass.
    func fileInset(radius: CGFloat = CERadius.control) -> some View {
        background(CE.isStandard ? Color.black.opacity(0.2) : CE.chipBg, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
    }

    /// Deep well for source-like blocks in the reader (web .fl-path, .vw-code__scroll: rgb(5 4 11 / .5)). Not glass.
    func recessed(radius: CGFloat = CERadius.control, opacity: Double = 0.5) -> some View {
        background(CE.setupWell(opacity), in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
    }
}

/// Web .vw-btn: rounded button in a viewer bar (Mac 34 tall, 13.5/600, radius 11, white .07 → .13 on hover);
/// `on` draws a toggle that is on as a violet drop.
struct ViewerButtonStyle: ButtonStyle {
    var on = false
    func makeBody(configuration: Configuration) -> some View { ViewerBody(configuration: configuration, on: on) }
    private struct ViewerBody: View {
        let configuration: ButtonStyleConfiguration
        let on: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(11), style: .continuous)
            HStack(spacing: 5) {
                // 테두리·강조색이 없는 깔끔은 켜짐을 체크로 알린다.
                if on, CE.borderless { Image(systemName: "checkmark").font(.ceSystem(size: 10, weight: .bold)).accessibilityHidden(true) }
                configuration.label
            }
                .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.secondary.weight(.semibold))
                .lineLimit(1)
                .foregroundStyle(!isEnabled ? CE.ink3 : on ? CE.onSelection : CE.ink)
                .padding(.horizontal, 13)
                .frame(minHeight: 34).frame(height: isMac ? 34 : nil)
                .background(on ? CE.borderless ? CE.selectionFill : CE.violet.opacity(0.42) : CE.wash.opacity(fill), in: shape)
                .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.1))) }
                // iPhone: 44pt touch target around the 34pt button.
                .padding(.vertical, isMac ? 0 : 5)
                .contentShape(Rectangle())
                .ceHover($hovering)
        }
        private var fill: Double {
            guard isEnabled else { return 0.04 }
            return configuration.isPressed ? 0.16 : hovering ? 0.13 : 0.07
        }
    }
}

/// Text-only control that gets a faint rounded fill on hover (web .fl-path__copy, table header buttons).
struct HoverFillStyle: ButtonStyle {
    var radius: CGFloat = 10
    var hover: Double = 0.08
    func makeBody(configuration: Configuration) -> some View { HoverBody(configuration: configuration, radius: radius, hover: hover) }
    private struct HoverBody: View {
        let configuration: ButtonStyleConfiguration
        let radius: CGFloat
        let hover: Double
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
            configuration.label
                .background(CE.wash.opacity(configuration.isPressed ? hover + 0.05 : hovering ? hover : 0), in: shape)
                .contentShape(shape)
                .ceHover($hovering)
        }
    }
}
