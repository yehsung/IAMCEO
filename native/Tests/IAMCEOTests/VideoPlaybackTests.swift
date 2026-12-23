import Foundation
import XCTest
@testable import IAMCEO
#if os(iOS)
import AVFoundation
#endif
#if os(macOS)
import AppKit
import AVKit
import SwiftUI
import os
#endif

final class VideoPlaybackSourceTests: XCTestCase {
    private var sourceRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/IAMCEO")
    }

    func testAppSourcesDoNotUseSwiftUIVideoPlayer() throws {
        let files = try XCTUnwrap(FileManager.default.enumerator(at: sourceRoot, includingPropertiesForKeys: nil))
        var checked = 0
        for case let url as URL in files where url.pathExtension == "swift" {
            let source = try String(contentsOf: url, encoding: .utf8)
            XCTAssertNil(source.range(of: #"\bVideoPlayer\s*(?:<[^>]*>)?\s*\("#, options: .regularExpression), url.path)
            checked += 1
        }
        XCTAssertGreaterThan(checked, 0)
    }

    func testCrashDiagnosticIsRegisteredBeforeAppStoreCreation() throws {
        let source = try String(contentsOf: sourceRoot.appendingPathComponent("IAMCEOApp.swift"), encoding: .utf8)
        let initializer = try XCTUnwrap(source.range(of: "    init() {"))
        let body = source[initializer.upperBound...]
        let registration = try XCTUnwrap(body.range(of: "UserDefaults.standard.register(defaults: [\"NSApplicationCrashOnExceptions\": true])"))
        let store = try XCTUnwrap(body.range(of: "let store = AppStore("))
        XCTAssertLessThan(registration.lowerBound, store.lowerBound)
        XCTAssertTrue(body[..<registration.lowerBound].contains("#if os(macOS)"))
    }

    #if os(macOS)
    func testArgumentDomainOverridesRegisteredCrashDefault() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "com.iamceo.video-crash-tests.\(UUID())"))
        let arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { defaults.setVolatileDomain(arguments, forName: UserDefaults.argumentDomain) }
        defaults.setVolatileDomain([:], forName: UserDefaults.argumentDomain)
        defaults.register(defaults: ["NSApplicationCrashOnExceptions": true])
        XCTAssertTrue(defaults.bool(forKey: "NSApplicationCrashOnExceptions"))
        defaults.setVolatileDomain(["NSApplicationCrashOnExceptions": false], forName: UserDefaults.argumentDomain)
        XCTAssertFalse(defaults.bool(forKey: "NSApplicationCrashOnExceptions"))
        XCTAssertEqual(defaults.volatileDomain(forName: UserDefaults.registrationDomain)["NSApplicationCrashOnExceptions"] as? Bool, true)
    }

    func testCommandLineNOOverridesRegisteredCrashDefault() throws {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "-NSApplicationCrashOnExceptions"),
              arguments.indices.contains(flag + 1), arguments[flag + 1] == "NO" else {
            throw XCTSkip("Run the XCTest bundle with -NSApplicationCrashOnExceptions NO to check actual launch arguments")
        }
        let defaults = UserDefaults.standard
        let previous = defaults.volatileDomain(forName: UserDefaults.registrationDomain)
        defer { defaults.setVolatileDomain(previous, forName: UserDefaults.registrationDomain) }
        defaults.register(defaults: ["NSApplicationCrashOnExceptions": true])
        XCTAssertFalse(defaults.bool(forKey: "NSApplicationCrashOnExceptions"))
        XCTAssertNotNil(defaults.volatileDomain(forName: UserDefaults.argumentDomain)["NSApplicationCrashOnExceptions"])
    }
    #endif
}

#if os(iOS)
/// 무음 모드에서도 자료의 영상과 음악에서 소리가 나야 한다. 시뮬레이터에는 무음 스위치가 없어, 소리를 정하는 값(방식)을 본다.
@MainActor
final class MediaSoundTests: XCTestCase {
    func testLaunchedAppPlaysMediaEvenWhenSilenced() async throws {
        // 시험 앱이 켜지며 스스로 정한 값이다. 여기서 부르지 않는다: 켤 때 정하는 줄이 빠지면 이 시험이 떨어져야 한다.
        for _ in 0..<50 where AVAudioSession.sharedInstance().category != .playback { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .playback)
        XCTAssertFalse(AVAudioSession.sharedInstance().categoryOptions.contains(.mixWithOthers))
    }

    func testClosingAPlayerThatNeverPlayedOnlyPausesIt() {
        let player = AVPlayer(url: URL(fileURLWithPath: "/private/tmp/iamceo-missing-\(UUID()).m4a"))
        MediaSound.track(player)
        MediaSound.finish(player)
        MediaSound.finish(nil)
        XCTAssertEqual(player.rate, 0)
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .playback)
    }
}
#endif

#if os(macOS)
@MainActor
final class VideoPlaybackTests: XCTestCase {
    /// A missing local asset exercises native player creation without accessing the app, credentials or a server.
    private func player() -> PauseTrackingPlayer {
        PauseTrackingPlayer(url: URL(fileURLWithPath: "/private/tmp/iamceo-video-crash-missing-\(UUID()).mp4"))
    }

    func testNativePlayerInWindowUpdatesWithoutAutoplayAndStopsOnRemoval() async throws {
        let first = player()
        let hosting = NSHostingView(rootView: AnyView(MediaPlayerView(player: first)))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 320, height: 180),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = hosting
        defer { window.orderOut(nil); window.contentView = nil }
        try await waitFor(hosting) { self.findPlayer(in: hosting) != nil }
        let native = try XCTUnwrap(findPlayer(in: hosting))
        XCTAssertTrue(native.window === window)
        XCTAssertTrue(native.player === first)
        XCTAssertEqual(native.controlsStyle, .inline)
        XCTAssertEqual(first.rate, 0, "Mounting must not start playback")

        let pauses = first.pauseCount
        hosting.rootView = AnyView(MediaPlayerView(player: first))
        hosting.layoutSubtreeIfNeeded()
        // 같은 재생기는 '멈추지 않는지' 보는 쪽이라 넉넉히 기다린다.
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertTrue(findPlayer(in: hosting) === native)
        XCTAssertEqual(first.pauseCount, pauses, "An unchanged player must keep playback state")

        let second = player()
        hosting.rootView = AnyView(MediaPlayerView(player: second))
        try await waitFor(hosting) { native.player === second }
        XCTAssertTrue(findPlayer(in: hosting) === native)
        XCTAssertGreaterThan(first.pauseCount, pauses, "Switching files must pause the previous player")
        XCTAssertEqual(second.rate, 0)

        let secondPauses = second.pauseCount
        hosting.rootView = AnyView(EmptyView())
        try await waitFor(hosting) { native.player == nil }
        XCTAssertGreaterThan(second.pauseCount, secondPauses)
        XCTAssertNil(findPlayer(in: hosting))
    }

    func testDismantlePausesAndDetachesPlayer() {
        let player = player()
        let view = AVPlayerView()
        view.player = player
        let pauses = player.pauseCount
        MediaPlayerView.dismantleNSView(view, coordinator: ())
        XCTAssertGreaterThan(player.pauseCount, pauses)
        XCTAssertNil(view.player)
        // Repeated teardown must remain safe.
        MediaPlayerView.dismantleNSView(view, coordinator: ())
        XCTAssertNil(view.player)
    }

    // 공용 pollUntil(TestSupport)을 부르는 얇은 껍데기. 기한은 느린 CI 러너에 맞춘 공용 기본값(10초)을 쓴다.
    private func waitFor(_ hosting: NSView, _ condition: () -> Bool) async throws {
        await pollUntil("Native player lifecycle did not settle", every: .milliseconds(10)) {
            hosting.layoutSubtreeIfNeeded()
            return condition()
        }
    }

    private func findPlayer(in view: NSView) -> AVPlayerView? {
        if let player = view as? AVPlayerView { return player }
        for child in view.subviews {
            if let player = findPlayer(in: child) { return player }
        }
        return nil
    }
}

private final class PauseTrackingPlayer: AVPlayer {
    private nonisolated let pauses = OSAllocatedUnfairLock(initialState: 0)
    var pauseCount: Int { pauses.withLock { $0 } }

    override func pause() {
        pauses.withLock { $0 += 1 }
        super.pause()
    }
}
#endif
