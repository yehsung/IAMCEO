import AVFoundation

/// iPhone 의 소리 방식. 정하지 않으면 시스템이 앱의 소리를 효과음처럼 다뤄 무음 모드에서 영상과 음악까지 끈다
/// (받아서 사진·파일 앱으로 틀면 소리가 난다). 재생기, 훑어보기(Quick Look), 전체 화면이 모두 같은 값을 쓰도록 앱이 켜질 때 한 번 정한다.
/// 정하는 것만으로는 다른 앱의 음악이 멈추지 않는다. 실제로 재생을 시작할 때만 멈춘다. Mac 에는 이 방식이 없다.
@MainActor
enum MediaSound {
    #if os(iOS)
    private static let players = NSHashTable<AVPlayer>.weakObjects()

    static func prepare() {
        // 오디오 서버와 주고받는 호출이라 첫 화면을 그리는 스레드에서 하지 않는다.
        Task.detached(priority: .userInitiated) {
            do { try AVAudioSession.sharedInstance().setCategory(.playback) } catch { NSLog("[IAMCEO] Audio category: \(error)") }
        }
    }

    static func track(_ player: AVPlayer) { players.add(player) }

    /// 재생을 마치고 닫을 때 듣던 음악이 이어지게 소리를 돌려준다. 다른 자료가 아직 재생 중이면 그대로 둔다.
    static func finish(_ player: AVPlayer?) {
        guard let player else { return }
        let played = player.currentTime().seconds > 0
        player.pause()
        players.remove(player)
        guard played, !players.allObjects.contains(where: { $0.rate != 0 }) else { return }
        Task.detached(priority: .utility) { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
    #else
    static func track(_ player: AVPlayer) {}
    static func finish(_ player: AVPlayer?) { player?.pause() }
    #endif
}
