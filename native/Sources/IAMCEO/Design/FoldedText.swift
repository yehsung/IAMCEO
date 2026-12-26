import SwiftUI

/// 줄 수를 정해 둔 한 줄 안내(연결 띠, 입력칸 위의 안내). iPhone 에는 전체 글을 볼 도움말이 없으므로 누르면 다 펴지고, 접근성 글자 크기에서는 접지 않는다.
/// Mac 은 부른 쪽의 `.help` 가 전체 글을 보인다.
struct UnfoldingText: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let text: String
    let limit: Int
    @State private var open = false

    init(_ text: String, limit: Int) { self.text = text; self.limit = limit }

    static func lines(_ limit: Int, open: Bool, largeText: Bool, mac: Bool) -> Int? { !mac && (open || largeText) ? nil : limit }

    var body: some View {
        let label = Text(text).lineLimit(Self.lines(limit, open: open, largeText: typeSize.isAccessibilitySize, mac: isMac)).truncationMode(.tail)
        if isMac { label } else {
            label.contentShape(Rectangle())
                .onTapGesture { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { open.toggle() } }
                .onChange(of: text) { _, _ in open = false }
        }
    }
}

/// `limit` 줄로 접은 글과 펴는 단추. 글자 수로 어림하지 않고 한 줄을 더 줬을 때 높아지는지로 잘렸는지를 본다.
struct ClampedText<Content: View, More: View>: View {
    let limit: Int
    let open: Bool
    var spacing: CGFloat = 4
    @ViewBuilder let text: Content
    @ViewBuilder let more: More
    @State private var shown: CGFloat = 0
    @State private var next: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            text.lineLimit(open ? nil : limit).fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                .background(alignment: .topLeading) {
                    if !open {
                        text.lineLimit(limit + 1).fixedSize(horizontal: false, vertical: true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { next = $0 }
                            .hidden().accessibilityHidden(true).allowsHitTesting(false)
                    }
                }
            if open || next > shown + 1 { more }
        }
    }
}
