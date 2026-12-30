#if DEBUG
import CoreGraphics
import CoreText
import Foundation
import ImageIO

/// 0.5.1 사진 넘겨 보기의 견본. `--demo --secretary-preview --secretary-first` 에 더해 쓴다. 그림은 모두 여기서 그린 가짜 안내 카드다.
/// - `--photo-decision`: 사진 다섯 장이 붙은 결재(`--screen inbox`), 사진 셋과 움직이는 GIF·글 파일이 붙은 비서 글(`--screen chat`), 사진 셋인 자료(`--screen files`)를 넣는다.
/// - `--photo-count <개수>`: 결재에 붙는 사진의 수(1이면 한 장뿐인 화면).
/// - `--photo-missing`: 결재에 서버에 없는 사진 한 장을 더 붙인다.
enum SamplePhotos {
    typealias Object = [String: Any]
    static let shows = LaunchOptions.demo && LaunchOptions.arguments.contains("--photo-decision")
    static let decisionID = "d-sec-photos", messageID = "sa-photos", fileID = "f-sec-photos"
    private static let sizes = [(1290, 1720), (1290, 1290), (1720, 1290), (1290, 2580), (1290, 1720)]

    static func add(to seed: inout SampleSecretaryWorkspace.Seed, now: Date, language: AppLanguage, missing: Bool = LaunchOptions.arguments.contains("--photo-missing")) -> [String: (mime: String, data: Data)] {
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        var blobs: [String: (mime: String, data: Data)] = [:]
        func attach(_ id: String, _ name: String, _ mime: String, _ data: Data?) -> Object {
            let url = "/files/\(id)/\(name)"
            if let data { blobs[url] = (mime, data) }
            return ["id": id, "name": name, "mime": mime, "size": data?.count ?? 0, "url": url, "path": "", "isImage": mime.hasPrefix("image/")]
        }
        func cards(_ prefix: String, _ count: Int) -> [Object] {
            (0..<count).map { place in
                let size = sizes[place % sizes.count]
                return attach("\(prefix)-\(place + 1)", "card-\(place + 1).jpg", "image/jpeg", file([card(place + 1, width: size.0, height: size.1)], type: "public.jpeg"))
            }
        }
        var decisions = seed.state["decisions"] as? [Object] ?? []
        guard var value = decisions.first(where: { $0["id"] as? String == SampleSecretaryWorkspace.openDecisionID }) else { return [:] }
        let at = SampleWorkspace.format(now.addingTimeInterval(-60))
        value["id"] = decisionID; value["createdAt"] = at; value["updatedAt"] = at; value["fileId"] = NSNull(); value["rec"] = "a"
        value["title"] = t("안내 카드 다섯 장을 이대로 쓸까요?", "Use these five guide cards as they are?")
        value["detail"] = t("고객에게 보낼 안내 카드입니다. 하나씩 보고 정해 주세요.", "These guide cards go to customers. Please look through them and decide.")
        value["options"] = [["k": "a", "label": t("이대로 쓰기", "Use them"), "desc": ""], ["k": "b", "label": t("다시 만들기", "Redo them"), "desc": ""]] as [Object]
        value["images"] = cards("s-photo", max(1, LaunchOptions.value(after: "--photo-count").flatMap(Int.init) ?? 5)) + (missing ? [attach("s-photo-gone", "card-6.jpg", "image/jpeg", nil)] : [])
        decisions.append(value)
        seed.state["decisions"] = decisions

        if var message = seed.messages.last(where: { $0["mine"] as? Bool == false && $0["channel"] as? String == nil }) {
            message["id"] = messageID; message["at"] = SampleWorkspace.format(now.addingTimeInterval(-20)); message["kind"] = "답변"; message["title"] = ""
            message["body"] = t("안내 카드 시안이에요. 하나를 눌러 크게 보고 옆으로 넘겨 보세요.", "Here are the guide card drafts. Tap one, then swipe through the rest.")
            message["choices"] = nil; message["replyTo"] = nil; message["decisionId"] = NSNull(); message["memory"] = nil
            let steps = (1...6).map { card($0, width: 480, height: 640) }
            message["attachments"] = [attach("s-note", "copy.txt", "text/plain", Data(t("카드에 들어갈 문구", "Copy for the cards").utf8))] + cards("s-chat", 3)
                + [attach("s-moving", "moving.gif", "image/gif", file(steps, type: "com.compuserve.gif", delay: 0.4))]
            seed.messages.append(message)
            seed.state["messages"] = seed.messages
        }
        let document: Object = [
            "id": fileID, "kind": "image", "projectId": SampleSecretaryWorkspace.projectID, "title": t("안내 카드 시안", "Guide card drafts"), "who": t("답장 문구", "Reply copy"),
            "memberId": "m-reply", "summary": "", "body": "", "path": NSNull(), "attachments": cards("s-file", 3), "createdAt": at, "order": 1,
        ]
        seed.files.append(document)
        seed.state["files"] = (seed.state["files"] as? [Object] ?? []) + [document]
        return blobs
    }

    /// 번호, 동그라미, 가는 줄이 있는 카드. 가는 줄로 줄인 그림과 원본의 선명함을 가린다.
    private static func card(_ number: Int, width: Int, height: Int) -> CGImage? {
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let tones: [(CGFloat, CGFloat, CGFloat)] = [(0.98, 0.86, 0.55), (0.66, 0.85, 0.78), (0.72, 0.78, 0.96), (0.96, 0.74, 0.72), (0.84, 0.76, 0.94), (0.8, 0.88, 0.6)]
        let tone = tones[(number - 1) % tones.count], w = CGFloat(width), h = CGFloat(height)
        context.setFillColor(red: tone.0, green: tone.1, blue: tone.2, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: w, height: h))
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 0.7)
        context.fillEllipse(in: CGRect(x: w * 0.2, y: h / 2 - w * 0.3, width: w * 0.6, height: w * 0.6))
        context.setStrokeColor(red: 0.15, green: 0.15, blue: 0.2, alpha: 1); context.setLineWidth(1)
        for line in 0..<40 { context.stroke(CGRect(x: w * 0.1, y: h * 0.04 + CGFloat(line) * 4, width: w * 0.8, height: 0.5)) }
        context.setLineWidth(12); context.stroke(CGRect(x: 6, y: 6, width: w - 12, height: h - 12))
        let text = NSAttributedString(string: "\(number)", attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("HelveticaNeue-Bold" as CFString, w * 0.36, nil),
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0.15, green: 0.15, blue: 0.2, alpha: 1),
        ])
        let line = CTLineCreateWithAttributedString(text), box = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
        context.textPosition = CGPoint(x: w / 2 - box.midX, y: h / 2 - box.midY)
        CTLineDraw(line, context)
        return context.makeImage()
    }

    private static func file(_ images: [CGImage?], type: String, delay: Double? = nil) -> Data? {
        let data = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(data, type as CFString, images.count, nil) else { return nil }
        if delay != nil { CGImageDestinationSetProperties(target, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary) }
        for image in images.compactMap({ $0 }) {
            let facts: [CFString: Any] = delay.map { [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: $0]] } ?? [kCGImageDestinationLossyCompressionQuality: 0.85]
            CGImageDestinationAddImage(target, image, facts as CFDictionary)
        }
        return CGImageDestinationFinalize(target) ? data as Data : nil
    }
}
#endif
