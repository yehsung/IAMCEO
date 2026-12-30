#if os(iOS)
import MetricKit
import SwiftUI
import UIKit

/// iOS 가 다음에 켰을 때 주는 멈춤·꺼짐의 호출 기록을 이 기기에 남긴다. 직접 뜨지 않는다: 돌고 있는 메인 스레드를 세우고 읽는 일은 앱을 또 멈출 수 있다.
/// 주소와 이미지 식별자, 앱·iOS 판만 옮긴다. 예외 글(exceptionReason)에는 내용이 섞일 수 있어 버린다. 어디로도 보내지 않는다.
final class StuckReports: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    static let shared = StuckReports()
    // listen 이 구독 앞에 한 번만 넣는다.
    private var files: StuckFiles?

    @MainActor func listen(_ files: StuckFiles) {
        guard self.files == nil else { return }
        self.files = files
        if #available(iOS 27.0, *) {
            Task.detached(priority: .utility) {
                let manager = MetricManager()
                for await report in manager.diagnosticReports { if let record = Self.record(report) { files.add(record) } }
            }
        } else {
            MXMetricManager.shared.add(self)
        }
    }

    /// 이 앱이 본 멈춤.
    @MainActor static func record(_ note: StuckNote) -> StuckRecord {
        StuckRecord(kind: "stuck", at: note.at, app: note.app ?? AppVersion.version, build: note.build ?? AppVersion.build ?? "", system: note.system ?? UIDevice.current.systemVersion, device: "",
                    screen: note.screen, moving: note.moving, seconds: note.seconds, cpuPercent: note.cpuPercent, closedByApp: note.closed)
    }

    // MARK: iOS 27 부터

    @available(iOS 27.0, *)
    private static func record(_ report: DiagnosticReport) -> StuckRecord? {
        let place = report.environment
        var record = StuckRecord(kind: "", at: report.timeRange.end, app: place.applicationVersion, build: place.applicationBuildVersion,
                                 system: "\(place.osVersion.number) (\(place.osVersion.buildNumber))", device: place.deviceType)
        let tree: CallStackTree
        switch report.result {
        case .crash(let crash):
            record.kind = "crash"
            record.signal = crash.signal
            record.exceptionType = crash.exceptionType
            record.exceptionCode = crash.exceptionCode
            record.watchdog = crash.terminationCategory == .watchdog || isWatchdog(crash.terminationReason?.rawValue)
            tree = crash.callStackTree
        case .hang(let hang):
            record.kind = "hang"
            record.seconds = Int(hang.hangDuration.converted(to: .seconds).value)
            tree = hang.callStackTree
        default: return nil
        }
        var writer = StuckStackWriter()
        for thread in tree.callStackThreads {
            writer.add(Array(thread.rootFrames), blamed: thread.threadAttributed ?? false, frame: {
                StuckStackWriter.Frame(uuid: $0.binaryUUID?.uuidString, name: $0.binaryName(from: tree), address: $0.address,
                                       offset: $0.offsetIntoBinaryTextSegment, samples: $0.sampleCount)
            }, children: { Array($0.subFrames) })
        }
        record.images = writer.images
        record.stacks = writer.stacks
        return record
    }

    // MARK: iOS 26 까지

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        guard let files else { return }
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                var record = Self.record("crash", crash, tree: crash.callStackTree, at: payload.timeStampEnd)
                record.signal = crash.signal?.intValue
                record.exceptionType = crash.exceptionType?.intValue
                record.exceptionCode = crash.exceptionCode?.uint64Value
                record.watchdog = Self.isWatchdog(crash.terminationReason)
                files.add(record)
            }
            for hang in payload.hangDiagnostics ?? [] {
                var record = Self.record("hang", hang, tree: hang.callStackTree, at: payload.timeStampEnd)
                record.seconds = Int(hang.hangDuration.converted(to: .seconds).value)
                files.add(record)
            }
        }
    }
    private static func record(_ kind: String, _ diagnostic: MXDiagnostic, tree: MXCallStackTree, at: Date) -> StuckRecord {
        var writer = StuckStackWriter()
        writer.add(json: tree.jsonRepresentation())
        return StuckRecord(kind: kind, at: at, app: diagnostic.applicationVersion, build: diagnostic.metaData.applicationBuildVersion,
                           system: diagnostic.metaData.osVersion, device: diagnostic.metaData.deviceType, images: writer.images, stacks: writer.stacks)
    }
    private static func isWatchdog(_ reason: String?) -> Bool { reason?.lowercased().contains("8badf00d") == true }
}

/// 설정 › 앱 버전 아래의 한 줄. 남은 기록이 있을 때만 보인다.
struct StuckRecordRow: View {
    /// 파일은 기록이 생길 때 처음 만들어진다.
    @State private var file = StuckFiles.standard.map(\.recordsURL).flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
    var body: some View {
        if let file {
            RowDivider(inset: 0)
            SettingsRow(String(localized: "멈춤 기록"), hint: String(localized: "앱이 멈추거나 꺼진 자리만 적혀 있어요. 글과 이름은 없고, 공유하기 전에는 이 iPhone 밖으로 나가지 않아요."), hintBelowOnPhone: true) {
                ShareLink(item: file) { Text("공유") }.ceSecondaryButton().ceCompactControl().fixedSize()
            }
        }
    }
}
#endif
