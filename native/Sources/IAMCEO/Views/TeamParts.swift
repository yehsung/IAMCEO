import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 팀 화면의 여러 파일이 함께 쓰는 글꼴·배치·안내 글.

enum TeamFont {
    #if os(macOS)
    static var fact: Font { .ceSystem(size: 14) }
    static var label: Font { .ceSystem(size: 13) }
    static var role: Font { .ceSystem(size: 13) }
    #else
    static var fact: Font { .subheadline }
    static var label: Font { .footnote }
    static var role: Font { .footnote }
    #endif
}

/// Wraps children onto new lines when they do not fit (pills, action buttons, the office summary).
struct TeamWrapLayout: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = measure(view, maxWidth: maxWidth)
            if x > 0 && x + spacing + size.width > maxWidth {
                y += lineHeight + lineSpacing
                x = size.width; lineHeight = size.height
            } else {
                x += (x > 0 ? spacing : 0) + size.width
                lineHeight = max(lineHeight, size.height)
            }
            widest = max(widest, x)
        }
        return CGSize(width: maxWidth.isFinite ? min(widest, maxWidth) : widest, height: y + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let maxWidth = bounds.width
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0
        var line: [(LayoutSubview, CGSize, CGFloat)] = []
        func flush() {
            for (view, size, originX) in line {
                view.place(at: CGPoint(x: bounds.minX + originX, y: bounds.minY + y + (lineHeight - size.height) / 2), proposal: ProposedViewSize(size))
            }
            line.removeAll()
        }
        for view in subviews {
            let size = measure(view, maxWidth: maxWidth)
            if x > 0 && x + spacing + size.width > maxWidth {
                flush()
                y += lineHeight + lineSpacing
                x = 0; lineHeight = 0
            }
            let originX = x > 0 ? x + spacing : 0
            line.append((view, size, originX))
            x = originX + size.width
            lineHeight = max(lineHeight, size.height)
        }
        flush()
    }

    private func measure(_ view: LayoutSubview, maxWidth: CGFloat) -> CGSize {
        let ideal = view.sizeThatFits(.unspecified)
        guard maxWidth.isFinite, ideal.width > maxWidth else { return ideal }
        return view.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
    }
}

/// Web .tm-note for an empty or loading state: centred, 14 above and below.
func teamEmptyNote(_ text: String) -> some View {
    Text(text).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.spacing(13.5, 1.5))
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
}

/// Web .tm-error / .form__error: 13.5 / 1.45, danger.
func teamFailure(_ text: String) -> some View {
    Label(text, systemImage: "exclamationmark.circle").font(CEFont.note).foregroundStyle(CE.danger).lineSpacing(CELeading.note)
        .fixedSize(horizontal: false, vertical: true)
}

/// Observation-aware status using the shared tokens, also used by the terminal sheet. Web .status.tm-status: 24 tall,
/// padding 0 9 0 8, dot 8, 12.5/600, a fill per state (none for asleep/offline, which keep only the hollow ring).
struct TeamMemberStatusBadge: View {
    let member: Member
    var body: some View {
        let info = MemberStatusInfo(member)
        HStack(spacing: 6) {
            StatusDot(tone: info.tone, pulsing: info.live, size: 8)
            Text(info.label).font(CEFont.meta.weight(.semibold))
                .foregroundStyle(info.tone == .neutral || info.tone == .dim ? CE.ink2 : info.tone.color)
                .lineLimit(1)
        }
        .padding(.leading, 8).padding(.trailing, 9).frame(minHeight: 24)
        .background(Self.fill(info.tone), in: CECapsule())
        .help(info.explanation)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("CLI 상태 \(info.label). \(info.explanation)")
    }

    private static func fill(_ tone: Tone) -> Color {
        if CE.borderless { return tone == .dim ? Color.clear : tone == .neutral ? CE.wash.opacity(0.06) : tone.color.opacity(0.14) }
        return switch tone {
        case .live, .accent: CE.violet.opacity(0.2)
        case .attention: CE.attention.opacity(0.15)
        case .approval: CE.approval.opacity(0.17)
        case .danger: CE.error.opacity(0.15)
        case .success: CE.success.opacity(0.14)
        case .neutral: CE.wash.opacity(0.06)
        case .dim: Color.clear
        }
    }
}

/// Selection uses only this employee's currently open decisions.
enum UXTeamTerminal {
    static func openDecision(for memberID: String, in decisions: [Decision]) -> Decision? {
        decisions.first { $0.memberId == memberID && $0.status == "open" }
    }
}
