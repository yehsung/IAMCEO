import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Raw text (code, table)

private struct FetchedText { let text: String; let truncated: Bool }

/// 코드·표 보기가 정리해 둔 것이 어느 내용의 것인가. 길이만 보면 길이가 같은 새 내용이 와도 옛 내용이 남는다.
struct ViewerSource: Equatable {
    let fileID: String
    let attachmentID: String?
    var text = ""
    var truncated = false
    var tabSeparated = false
}

/// Raw source for code/table: `body` when the server included it (≤1 MB, UTF-8),
/// otherwise the first 512 KB of the original, decoded like the web (UTF-16 BOM → UTF-8 → CP949).
struct RawTextSource<Content: View>: View {
    @Environment(AppStore.self) private var store
    let file: FileDoc
    let attachment: Attachment?
    let loadingText: String
    @ViewBuilder let content: (String, Bool) -> Content
    @Environment(\.readerReady) private var ready
    @State private var fetched: (source: ViewerSource, text: FetchedText)?
    @State private var failure: (source: ViewerSource, text: String)?

    private var source: ViewerSource { ViewerSource(fileID: file.id, attachmentID: attachment?.id) }
    /// U+FFFD in body means the server misread a CP949 file; re-read the original when there is one.
    private var direct: Bool { !file.body.isEmpty && (attachment == nil || !file.body.contains("\u{FFFD}")) }

    var body: some View {
        if direct {
            content(file.body, false)
        } else if let fetched, fetched.source == source {
            content(fetched.text.text, fetched.text.truncated)
        } else if let failure, failure.source == source {
            ViewerNote(text: failure.text, bad: true, retry: attachment != nil && store.api != nil ? {
                self.failure = nil
            } : nil)
        } else {
            ViewerNote(text: loadingText, loading: true)
                .task(id: source) { await fetch() }
        }
    }

    private func fetch() async {
        // 받는 동안 다른 자료로 바뀌어도, 받은 것은 받기 시작한 자료의 것으로만 남는다.
        let source = self.source
        guard let attachment else { failure = (source, String(localized: "원본을 찾을 수 없습니다")); return }
        guard let api = store.api else {
            failure = (source, String(localized: "서버에 연결되면 원본을 불러올 수 있습니다."))
            return
        }
        do {
            let data = try await FileResources.data(attachment, api: api)
            let limit = 512 * 1024
            let truncated = data.count > limit
            let text = FetchedText(text: decodeText(truncated ? data.prefix(limit) : data, truncated: truncated), truncated: truncated)
            await ReaderEntrance.put(ready) { fetched = (source, text) }
        } catch {
            failure = (source, friendlyLoadError(error))
        }
    }
}

// MARK: Code

private let codeLineLimit = 5000

private struct CodeLines {
    let lines: [String]
    let total: Int
    let digits: Int
    init(_ text: String) {
        var all = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        if all.count > 1, all.last == "" { all.removeLast() }
        total = all.count
        lines = Array(all.prefix(codeLineLimit))
        // At least three digits wide, like the web's 5ch gutter.
        digits = max(3, String(lines.count).count)
    }
    /// Padded so every chunk's number column has the same width.
    func number(_ index: Int) -> String {
        let value = String(index + 1)
        return String(repeating: " ", count: max(0, digits - value.count)) + value
    }
    /// Very tall single Text views render poorly; draw in chunks.
    var chunks: [Range<Int>] { stride(from: 0, to: lines.count, by: 200).map { $0..<min($0 + 200, lines.count) } }
    /// One chunk's code. A chunk ending in an empty line keeps that line's height (a Text drops a trailing newline).
    func text(_ range: Range<Int>) -> String {
        let joined = lines[range].joined(separator: "\n")
        return lines[range].last?.isEmpty == true ? joined + " " : joined
    }
}

/// web .vw-code ol: 12.5 mono at line-height 1.6.
private var codeLeading: CGFloat { CELeading.spacing(12.5, 1.6) }
/// web .vw-code li::before: the line-number column's own dark strip (other themes: their chip colour).
private var codeGutterFill: Color { CE.isStandard ? Color(hex: 0x0A0817) : CE.chipBg }

/// Web CodeViewer: a bar (line count · 줄바꿈 · 복사 · 받기), then the source with a fixed line-number column.
struct CodeBlock: View {
    @Environment(\.ceWide) private var wide
    let file: FileDoc
    let attachment: Attachment?
    let text: String
    let truncated: Bool
    @State private var wrapChoice: Bool?
    @State private var copied = false
    @State private var prepared: (source: ViewerSource, lines: CodeLines)?
    /// Height of each drawn code chunk, so the fixed number column stays level with it.
    @State private var chunkHeights: [Int: CGFloat] = [:]
    /// Width of the number column in the wrapped layout (for its dark strip).
    @State private var gutterWidth: CGFloat = 0

    /// Phone wraps by default; desk scrolls sideways.
    private var wrap: Bool { wrapChoice ?? !wide }
    private var source: ViewerSource { ViewerSource(fileID: file.id, attachmentID: attachment?.id, text: text, truncated: truncated) }

    var body: some View {
        let source = self.source
        let model = prepared.flatMap { $0.source == source ? $0.lines : nil } ?? (text.utf8.count <= 200_000 ? CodeLines(text) : nil)
        VStack(alignment: .leading, spacing: 8) {
            ViewerBar(text: model.map(countLine) ?? "") {
                // Web .vw-btn: quiet rounded buttons; 줄바꿈 is a toggle drawn as a violet drop when on.
                Button("줄바꿈") { wrapChoice = !wrap }
                    .buttonStyle(ViewerButtonStyle(on: wrap))
                    .accessibilityAddTraits(wrap ? .isSelected : [])
                Button {
                    copyToPasteboard(text)
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                } label: {
                    Text(copied ? "복사됨" : truncated ? "보이는 만큼 복사" : "복사")
                }
                .buttonStyle(ViewerButtonStyle())
                SaveButton(attachment: attachment, text: attachment == nil ? text : nil, name: saveName, label: saveLabel(model))
            }
            Group {
                if let model {
                    if wrap { wrapped(model) } else { scrolling(model) }
                } else {
                    ViewerNote(text: String(localized: "내용을 정리하는 중입니다"), loading: true).padding(.horizontal, 12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .recessed(opacity: 0.55)
        }
        .task(id: source) { if prepared?.source != source { prepared = (source, CodeLines(text)) } }
    }

    private func countLine(_ model: CodeLines) -> String {
        var line = String(localized: "\(truncated ? String(localized: "앞부분 ") : "")\(model.total.formatted())줄")
        if model.total > model.lines.count { line += String(localized: " · 앞 \(model.lines.count.formatted())줄만 표시") }
        return line
    }

    /// The original's name, or the title as a .txt when the source came only as text (web saveText).
    private var saveName: String {
        if let attachment, !attachment.name.isEmpty { return attachment.name }
        let title = file.title.isEmpty ? String(localized: "코드") : file.title
        return title.replacing(#/[\\/:*?"<>|]/#, with: " ") + ".txt"
    }

    private func saveLabel(_ model: CodeLines?) -> String {
        guard let attachment else { return String(localized: "받기") }
        let cut = truncated || (model.map { $0.total > $0.lines.count } ?? false)
        return cut ? String(localized: "전체 받기 (\(fileSizeText(attachment.size)))") : String(localized: "받기")
    }

    /// Sideways scrolling; the number column stays put beside it (web: a sticky column).
    private func scrolling(_ model: CodeLines) -> some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .trailing, spacing: codeLeading) {
                ForEach(model.chunks, id: \.lowerBound) { range in
                    Text(range.map(model.number).joined(separator: "\n"))
                        .lineSpacing(codeLeading)
                        .frame(height: chunkHeights[range.lowerBound], alignment: .top)
                }
            }
            .foregroundStyle(CE.ink3)
            .padding(.leading, 6).padding(.trailing, 9).padding(.vertical, 10)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(codeGutterFill)
            .accessibilityHidden(true)
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: codeLeading) {
                    ForEach(model.chunks, id: \.lowerBound) { range in
                        Text(model.text(range))
                            .lineSpacing(codeLeading)
                            .foregroundStyle(CE.ink)
                            .textSelection(.enabled)
                            .fixedSize()
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                                if abs((chunkHeights[range.lowerBound] ?? 0) - height) > 0.5 { chunkHeights[range.lowerBound] = height }
                            }
                    }
                }
                .padding(.leading, 4).padding(.trailing, 14).padding(.vertical, 10)
            }
        }
        .font(CEFont.mono)
    }

    private func wrapped(_ model: CodeLines) -> some View {
        LazyVStack(alignment: .leading, spacing: codeLeading) {
            ForEach(Array(model.lines.enumerated()), id: \.offset) { index, line in
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(model.number(index)).foregroundStyle(CE.ink3)
                        .padding(.leading, 6).padding(.trailing, 9)
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                            if abs(gutterWidth - width) > 0.5 { gutterWidth = width }
                        }
                        .accessibilityHidden(true)
                    Text(line.isEmpty ? " " : line)
                        .foregroundStyle(CE.ink)
                        .lineSpacing(codeLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 4).padding(.trailing, 14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .font(CEFont.mono)
        .textSelection(.enabled)
        .padding(.vertical, 10)
        .background(alignment: .leading) { codeGutterFill.frame(width: gutterWidth) }
    }
}

// MARK: Table (csv / tsv)

/// Rows drawn at once (web TABLE_ROW_LIMIT). Sorting uses every row read, then draws the first of them.
private let tableRowLimit = 500

/// web .vw-table: 13.5 cells at 1.45, 13/650 header. iPhone follows the text size setting.
@MainActor private var tableCellSize: CGFloat {
    #if os(macOS)
    13.5
    #else
    UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13.5)
    #endif
}
@MainActor private var tableHeadSize: CGFloat {
    #if os(macOS)
    13
    #else
    UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13)
    #endif
}

/// Web TableViewer: a bar (rows · columns · 받기), then a bounded scroll box whose header row stays in view. Columns
/// are as wide as their text up to 420 (longer text wraps); numbers line up on the right in tabular digits.
struct TableBlock: View {
    @Environment(\.readerViewport) private var viewport
    @Environment(\.readerReady) private var ready
    let file: FileDoc
    let attachment: Attachment?
    let text: String
    let truncated: Bool
    let tabSeparated: Bool
    @State private var parsed: (source: ViewerSource, table: ParsedTable)?
    @State private var sort: (column: Int, ascending: Bool)?
    @State private var sortedRows: [[String]]?
    /// Column widths measured from the header and the first rows.
    @State private var widths: [CGFloat]?
    /// The theme the widths were measured in (theme fonts differ in size and design, so a switch measures again).
    @State private var widthsTheme: String?
    @State private var boxWidth: CGFloat = 0
    /// Taller than its cap: the box scrolls vertically too and the header row stays pinned.
    @State private var tall = false

    private var source: ViewerSource {
        ViewerSource(fileID: file.id, attachmentID: attachment?.id, text: text, truncated: truncated, tabSeparated: tabSeparated)
    }
    /// 너비는 테마가 바뀔 때도 다시 잰다.
    private struct Job: Equatable { let source: ViewerSource, theme: String }

    var body: some View {
        let source = self.source
        VStack(alignment: .leading, spacing: 8) {
            if let parsed, parsed.source == source {
                let table = parsed.table
                ViewerBar(text: summary(table)) {
                    if let attachment {
                        SaveButton(attachment: attachment, name: attachment.name,
                                   label: cut(table) ? String(localized: "전체 받기 (\(fileSizeText(attachment.size)))") : String(localized: "받기"))
                    }
                }
                if table.header.isEmpty {
                    ViewerNote(text: String(localized: "비어 있는 표입니다"))
                } else if let widths {
                    grid(table, widths: fill(widths))
                } else {
                    ViewerNote(text: String(localized: "표를 정리하는 중입니다"), loading: true)
                }
            } else if text.utf8.count > Self.backgroundParseBytes {
                ViewerNote(text: String(localized: "표를 정리하는 중입니다"), loading: true)
            }
        }
        .task(id: Job(source: source, theme: CE.style.key)) { await prepare(source) }
    }

    /// 이보다 큰 표는 메인 스레드 밖에서 읽는다(1MB 표는 수백 ms가 걸린다).
    private static let backgroundParseBytes = 64 * 1024

    private func prepare(_ source: ViewerSource) async {
        let table: ParsedTable
        if let parsed, parsed.source == source {
            table = parsed.table
        } else if text.utf8.count <= Self.backgroundParseBytes {
            table = parseTable(text, tab: tabSeparated, truncated: truncated)
        } else {
            let text = self.text, tab = tabSeparated, cut = truncated
            table = await Task.detached(priority: .userInitiated) { parseTable(text, tab: tab, truncated: cut) }.value
            guard !Task.isCancelled else { return }
        }
        // 칸이 밀리는 동안에는 큰 표를 놓지 않는다.
        var waited = false
        await ReaderEntrance.put(ready) { waited = true }
        guard waited, !Task.isCancelled else { return }
        // 다른 내용이면 옛 표의 정렬과 열 너비를 물려받지 않는다.
        if parsed?.source != source { sort = nil; sortedRows = nil; widths = nil; widthsTheme = nil }
        parsed = (source, table)
        tall = table.rows.count > 40
        let theme = CE.style
        guard widths == nil || widthsTheme != theme.key, !table.header.isEmpty else { return }
        let header = table.header, numeric = table.numeric
        let sample = Array(table.rows.prefix(1500))
        // Measured in the fonts the cells draw with (.ceSystem: the theme's Mac scale and body design) and the theme's letter spacing.
        let cellSize = tableCellSize * theme.fixedFontScale, headSize = tableHeadSize * theme.fixedFontScale
        let rounded = theme.bodyDesign == .rounded, tracking = theme.tracking ?? 0
        let measured: [CGFloat]
        if sample.count * header.count <= 4000 {
            measured = measureTableColumns(header: header, rows: sample, numeric: numeric, cellSize: cellSize, headSize: headSize, rounded: rounded, tracking: tracking)
        } else {
            measured = await Task.detached(priority: .userInitiated) {
                measureTableColumns(header: header, rows: sample, numeric: numeric, cellSize: cellSize, headSize: headSize, rounded: rounded, tracking: tracking)
            }.value
            guard !Task.isCancelled else { return }
        }
        widths = measured
        widthsTheme = theme.key
    }

    private func summary(_ table: ParsedTable) -> String {
        var line = truncated ? String(localized: "앞부분 \(table.rows.count.formatted())행") : String(localized: "\(table.rows.count.formatted())행")
        line += String(localized: " · \(table.header.count)열")
        if table.rows.count > tableRowLimit { line += String(localized: " · 앞 \(tableRowLimit.formatted())행만 표시") }
        if table.hiddenColumns > 0 { line += String(localized: " · 전체 \(table.header.count + table.hiddenColumns)열 중 앞 \(table.header.count)열만 표시") }
        return line
    }

    private func cut(_ table: ParsedTable) -> Bool { truncated || table.rows.count > tableRowLimit || table.hiddenColumns > 0 }

    /// A narrow table still spans the box (web min-width 100%): the spare width is shared out by column width.
    private func fill(_ widths: [CGFloat]) -> [CGFloat] {
        let total = widths.reduce(0, +)
        // Mac 깔끔은 테두리가 없어 상자 끝까지 채우고, 내림으로 남은 몫은 마지막 열이 가진다(머리 줄이 끝에서 끊겨 보이지 않게).
        let room = boxWidth - (CE.macClean ? 0 : 2)
        guard total > 0, room > total else { return widths }
        var filled = widths.map { ($0 * room / total).rounded(.down) }
        if CE.macClean, let last = filled.indices.last { filled[last] += room - filled.reduce(0, +) }
        return filled
    }

    private func grid(_ table: ParsedTable, widths: [CGFloat]) -> some View {
        let rows = Array((sortedRows ?? table.rows).prefix(tableRowLimit))
        // web max-height min(72vh, 780px).
        let cap = viewportLimit(viewport, 0.9, cap: 780, floor: 260)
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let cellSize = tableCellSize
        return ScrollView(tall ? [.horizontal, .vertical] : .horizontal) {
            // Pinned only while the box scrolls itself (web th sticky inside .vw-table__scroll).
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: tall ? [.sectionHeaders] : []) {
                Section {
                    ForEach(rows.indices, id: \.self) { index in
                        TableRowView(cells: rows[index], widths: widths, numeric: table.numeric,
                                     last: index == rows.count - 1, cellSize: cellSize)
                    }
                } header: {
                    headerRow(table, widths: widths)
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                if height > cap + 1, !tall { tall = true }
            }
        }
        .frame(height: tall ? cap : nil)
        .scrollBounceBehavior(.basedOnSize)
        .background(CE.sheetFill(CE.setupWell()))
        .clipShape(shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.line)) }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            if abs(boxWidth - width) > 0.5 { boxWidth = width }
        }
    }

    /// web th button: 13/650 ink-1 on #1a1533, a hairline below, and an always-reserved slot for the sort arrow so
    /// the column does not jump when it is sorted.
    private func headerRow(_ table: ParsedTable, widths: [CGFloat]) -> some View {
        HStack(spacing: 0) {
            ForEach(table.header.indices, id: \.self) { index in
                let title = table.header[index].isEmpty ? String(localized: "열 \(index + 1)") : table.header[index]
                let numeric = table.numeric[index]
                let sorted = sort?.column == index ? sort?.ascending : nil
                Button { toggleSort(index, table: table) } label: {
                    HStack(spacing: 5) {
                        if numeric { Spacer(minLength: 0) }
                        Text(title).lineLimit(1)
                        Image(systemName: sorted == false ? "arrow.down" : "arrow.up")
                            .font(.ceSystem(size: 10, weight: .bold))
                            .foregroundStyle(CE.accent)
                            .opacity(sorted == nil ? 0 : 1)
                            .frame(width: 13)
                        if !numeric { Spacer(minLength: 0) }
                    }
                    .font(.ceSystem(size: tableHeadSize, weight: .semibold))
                    .foregroundStyle(CE.ink)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .frame(width: widths[index])
                    .frame(minHeight: isMac ? 40 : 44)
                }
                .buttonStyle(HoverFillStyle(radius: 0, hover: 0.06))
                .help("눌러서 정렬")
                .accessibilityLabel("\(title) 열 정렬")
                .accessibilityValue(sorted == nil ? "" : sorted == true ? "오름차순" : "내림차순")
            }
        }
        .background(CE.isStandard ? Color(hex: 0x1A1533) : CE.surfaceAlt)
        .overlay(alignment: .bottom) { Rectangle().fill(CE.isStandard ? CE.wash.opacity(0.14) : CE.macClean ? CE.line : CE.lineStrong).frame(height: 1) }
    }

    /// Header tap cycles ascending → descending → original order. Empty cells always sink.
    private func toggleSort(_ column: Int, table: ParsedTable) {
        if let sort, sort.column == column {
            self.sort = sort.ascending ? (column, false) : nil
        } else {
            sort = (column, true)
        }
        guard let sort else { sortedRows = nil; return }
        sortedRows = sortedTableRows(table.rows, column: column, numeric: table.numeric[column], ascending: sort.ascending)
    }
}

/// One table row (web td: padding 8 12, top-aligned, wraps; numbers right-aligned in tabular digits; row hover .03).
private struct TableRowView: View {
    let cells: [String]
    let widths: [CGFloat]
    let numeric: [Bool]
    let last: Bool
    let cellSize: CGFloat
    @State private var hovering = false

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(widths.indices, id: \.self) { column in
                let number = column < numeric.count && numeric[column]
                cell(column < cells.count ? cells[column] : "", number: number)
                    .frame(width: widths[column], alignment: number ? .topTrailing : .topLeading)
            }
        }
        .background(CE.wash.opacity(hovering ? 0.03 : 0))
        .overlay(alignment: .bottom) { if !last { Rectangle().fill(CE.line).frame(height: 1) } }
        .ceHover($hovering)
    }

    private func cell(_ value: String, number: Bool) -> some View {
        (number ? Text(value).monospacedDigit() : Text(value))
            .font(.ceSystem(size: cellSize))
            .foregroundStyle(CE.ink)
            .lineSpacing(CELeading.spacing(cellSize, 1.45))
            .multilineTextAlignment(number ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .padding(.horizontal, 12).padding(.vertical, 8)
    }
}

#if os(macOS)
private typealias PlatformFont = NSFont
#else
private typealias PlatformFont = UIFont
#endif

/// Column widths like the web's auto table layout: the widest line of each column (text columns capped at 420,
/// numbers never wrap) or its header with the sort slot, whichever is wider. Pure, so it can run off the main thread.
private func measureTableColumns(header: [String], rows: [[String]], numeric: [Bool], cellSize: CGFloat, headSize: CGFloat, rounded: Bool = false, tracking: CGFloat = 0) -> [CGFloat] {
    func design(_ font: PlatformFont) -> PlatformFont {
        guard rounded, let descriptor = font.fontDescriptor.withDesign(.rounded) else { return font }
        #if os(macOS)
        return NSFont(descriptor: descriptor, size: font.pointSize) ?? font
        #else
        return UIFont(descriptor: descriptor, size: font.pointSize)
        #endif
    }
    let textFont = design(PlatformFont.systemFont(ofSize: cellSize))
    let digitFont = design(PlatformFont.monospacedDigitSystemFont(ofSize: cellSize, weight: .regular))
    let headFont = design(PlatformFont.systemFont(ofSize: headSize, weight: .semibold))
    func width(_ value: String, _ font: PlatformFont) -> CGFloat {
        var widest: CGFloat = 0
        for line in value.split(whereSeparator: \.isNewline) {
            let attributes: [NSAttributedString.Key: Any] = tracking == 0 ? [.font: font] : [.font: font, .kern: tracking]
            widest = max(widest, (String(line) as NSString).size(withAttributes: attributes).width)
        }
        return widest.rounded(.up) + 2
    }
    return header.indices.map { column in
        let number = column < numeric.count && numeric[column]
        let title = header[column].isEmpty ? String(localized: "열 \(column + 1)") : header[column]
        // label · 5 · 13 arrow slot · 12 + 12 padding
        let head = width(title, headFont) + 5 + 13 + 24
        var widest: CGFloat = 0
        for row in rows where column < row.count {
            widest = max(widest, width(row[column], number ? digitFont : textFont))
            if !number && widest >= 396 { break }
        }
        let body = number ? widest + 24 : min(widest + 24, 420)
        return max(head, body, 56)
    }
}
