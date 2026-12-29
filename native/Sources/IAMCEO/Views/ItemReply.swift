import SwiftUI

// MARK: - 0.5.0 항목에 답하기
//
// 비서 글의 한 항목을 골라 '이 항목으로 대화'를 누르면 입력칸 위에 그 항목의 이름이 붙는다(결재 답 표시 `DecisionReplies` 와 같은 자리).
// 보내면 글 앞에 인용 한 줄(`> 항목 이름`)로 들어간다. 서버와 AI 는 보통 글로 읽고, 앱은 말풍선 안에 작은 인용으로 그린다.

/// 입력칸마다(초안 열쇠) 붙여 둔 항목. 앱을 끄면 사라진다.
@MainActor @Observable final class ItemReplies {
    struct Mark: Equatable, Sendable {
        let messageID: String, name: String
    }
    var marks: [String: Mark] = [:]
}

enum ItemReplyQuote {
    /// 보낼 글. `name` 은 한 줄이다(MarkdownSections.Item.name).
    static func text(name: String, body: String) -> String {
        let body = body.trimmingCharacters(in: .whitespacesAndNewlines)
        return body.isEmpty ? "> \(name)" : "> \(name)\n\n\(body)"
    }
    /// 첫 줄만 인용이고 빈 줄 다음에 글이 오는 내 글(직접 쓴 것도 같다). 그 밖의 인용은 nil(지금처럼 그린다).
    static func parts(_ text: String) -> (name: String, body: String)? {
        guard text.hasPrefix("> ") else { return nil }
        let lines = text.split(separator: "\n", maxSplits: 2, omittingEmptySubsequences: false)
        let name = lines[0].dropFirst(2).trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, lines.count == 1 || lines[1].allSatisfy(\.isWhitespace) else { return nil }
        return (name, lines.count > 2 ? lines[2].trimmingCharacters(in: .whitespacesAndNewlines) : "")
    }
}

/// 입력칸 안 위쪽의 표시: 어느 항목에 답하는지와 빼기.
struct ItemReplyRow: View {
    let mark: ItemReplies.Mark
    let remove: () -> Void
    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "arrowshape.turn.up.left.fill").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.accent)
                Text(mark.name).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.tail)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(String(localized: "답장할 항목: \(mark.name)"))
            Spacer(minLength: 0)
            Button(action: remove) {
                Image(systemName: "xmark").font(.ceSystem(size: 10, weight: .bold))
            }
            .buttonStyle(ChipRemoveStyle())
            .contentShape(Rectangle().inset(by: isMac ? 0 : -8))
            .help("답장 표시 빼기")
            .accessibilityLabel("답장 표시 빼기")
        }
        .padding(.leading, 8)
        .frame(minHeight: 32)
        .layoutProbe("composer.item")
    }
}

/// 내 말풍선 안의 인용. 대표가 직접 쓴 인용도 이 모양이라 자르지 않고, 꾸밈과 링크도 본문처럼 보인다.
struct ItemReplyQuoteLine: View {
    let name: String
    var selectable = true
    var body: some View {
        Text(ChatBodyText.inline(name)).font(CEFont.meta.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            .chatSelectable(selectable)
            .modifier(LocalFilePresentation())
            .padding(.leading, 9)
            .overlay(alignment: .leading) { Capsule().frame(width: 2.5).accessibilityHidden(true) }
            .opacity(0.8)
            .layoutProbe("mine.quote")
    }
}
