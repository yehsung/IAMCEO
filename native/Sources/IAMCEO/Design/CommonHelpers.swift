import Foundation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 글을 클립보드에 복사한다. '복사됨' 표시는 부르는 화면이 맡는다.
@MainActor func copyToPasteboard(_ text: String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #else
    UIPasteboard.general.string = text
    #endif
}

/// 파일 크기 글(웹 formatBytes 와 같다): "512 B", "48 KB", "2.3 MB".
func fileSizeText(_ size: Int) -> String {
    if size < 1024 { return "\(size) B" }
    if size < 1024 * 1024 { return "\(Int((Double(size) / 1024).rounded())) KB" }
    return String(format: "%.1f MB", Double(size) / (1024 * 1024))
}
