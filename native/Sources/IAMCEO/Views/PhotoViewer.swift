#if os(iOS)
import SwiftUI
import QuickLook
import UIKit

// 0.5.1 iPhone 의 사진 크게 보기. 넘기기와 확대는 손가락을 그대로 따라야 해서 UIKit 스크롤 뷰 둘(넘기는 것, 확대하는 것)이 맡고,
// 위의 단추 줄만 SwiftUI 다. 사진은 늘 검은 바탕에서 본다(테마와 상관없다).

struct PhotoViewer: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    @State private var photos: PhotoSet
    let onSee: (String) -> Void
    let onClose: () -> Void
    @State private var shown = false
    /// 한 번 누르면 단추 줄이 숨고, 아래로 끄는 동안에도 비킨다.
    @State private var bar = true
    @State private var pulling = false
    @State private var sharing: FileResource?
    @State private var other: URL?

    init(set: PhotoSet, onSee: @escaping (String) -> Void, onClose: @escaping () -> Void) {
        _photos = State(initialValue: set); self.onSee = onSee; self.onClose = onClose
    }

    var body: some View {
        PhotoPager(photos: photos.photos, index: photos.index, pages: photos.pages, calm: calm, actions: PhotoPagerView.Actions(
            move: { photos.move(to: $0) }, retry: { photos.retry() }, openOther: { other = photos.current?.file?.url },
            tap: { withAnimation(.easeOut(duration: 0.18)) { bar.toggle() } },
            pull: { now in withAnimation(.easeOut(duration: 0.18)) { pulling = now } },
            close: { animated in if animated { fadeAway() } else { onClose() } }))
            .ignoresSafeArea()
            .overlay(alignment: .top) { if bar, !pulling { controls.transition(.opacity) } }
            .opacity(shown ? 1 : 0)
            .allowsHitTesting(shown)
            .onAppear {
                photos.start()
                withAnimation(.easeOut(duration: 0.2)) { shown = true }
            }
            .onDisappear { photos.stop() }
            .onChange(of: photos.index) { _, _ in if let id = photos.photo?.id { onSee(id) } }
            .quickLookPreview($other)
            .modifier(ResourceSharing(resource: $sharing))
            .closesForNotification { other = nil }
            .preferredColorScheme(.dark)
            .presentationBackground(.clear)
    }

    private var controls: some View {
        HStack {
            Button { fadeAway() } label: { icon("xmark") }
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel("닫기")
            Spacer()
            Button { sharing = photos.current?.file } label: {
                if photos.current?.done == false { ProgressView().controlSize(.small).tint(.white).frame(width: 44, height: 44) } else { icon("square.and.arrow.up") }
            }
            .disabled(photos.current?.file == nil)
            .accessibilityLabel("공유·저장")
        }
        .overlay {
            if photos.photos.count > 1 {
                // 숫자는 VoiceOver 가 사진의 값으로 읽는다.
                Text(verbatim: "\(photos.index + 1) / \(photos.photos.count)")
                    .font(CEFont.note.weight(.semibold)).monospacedDigit().lineLimit(1)
                    .padding(.horizontal, 12).frame(minHeight: 30)
                    .background(.black.opacity(0.45), in: Capsule())
                    .accessibilityHidden(true)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(.white)
        .padding(.horizontal, CESpace.s)
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.ceSystem(size: 15, weight: .semibold))
            .frame(width: 34, height: 34)
            .background(.black.opacity(0.45), in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private func fadeAway() {
        guard shown else { return }
        withAnimation(.easeOut(duration: 0.18)) { shown = false } completion: { onClose() }
    }
}

private struct PhotoPager: UIViewRepresentable {
    let photos: [Attachment]
    let index: Int
    let pages: [Int: PhotoSet.Page]
    let calm: Bool
    let actions: PhotoPagerView.Actions
    func makeUIView(context: Context) -> PhotoPagerView { PhotoPagerView(photos: photos, index: index) }
    func updateUIView(_ view: PhotoPagerView, context: Context) {
        view.actions = actions; view.calm = calm
        view.show(pages)
    }
}

/// 옆으로 넘기는 바깥 스크롤 뷰. 지금 사진과 바로 앞뒤의 화면만 만든다.
final class PhotoPagerView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    struct Actions {
        var move: (Int) -> Void = { _ in }
        var retry: () -> Void = {}
        var openOther: () -> Void = {}
        var tap: () -> Void = {}
        var pull: (Bool) -> Void = { _ in }
        /// true 면 부르는 쪽이 흐려지며 닫고, false 면 이미 사라졌으니 바로 닫는다.
        var close: (Bool) -> Void = { _ in }
    }
    private static let gap: CGFloat = 20

    let photos: [Attachment]
    private(set) var index: Int
    var actions = Actions()
    var calm = false
    let scroll = UIScrollView()
    private(set) var frames: [Int: PhotoPageView] = [:]
    private var pages: [Int: PhotoSet.Page] = [:]
    private let pull = UIPanGestureRecognizer()
    private var laidOut = CGSize.zero
    /// 크기가 바뀌어 자리를 다시 잡는 중에는 넘긴 것으로 보지 않는다.
    private var placing = false
    private var pitch: CGFloat { bounds.width + Self.gap }

    init(photos: [Attachment], index: Int) {
        self.photos = photos; self.index = index
        super.init(frame: .zero)
        backgroundColor = .black
        scroll.isPagingEnabled = true
        scroll.showsHorizontalScrollIndicator = false; scroll.showsVerticalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.scrollsToTop = false
        scroll.delegate = self
        addSubview(scroll)
        pull.maximumNumberOfTouches = 1
        pull.delegate = self
        pull.addTarget(self, action: #selector(pulled))
        addGestureRecognizer(pull)
        // 아래로 끄는 것인지부터 가린다. 옆으로 끌면 바로 넘기기로 넘어간다.
        scroll.panGestureRecognizer.require(toFail: pull)
        isAccessibilityElement = true
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // MARK: 자리

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.size != laidOut else { return }
        laidOut = bounds.size
        placing = true; defer { placing = false }
        scroll.frame = CGRect(x: -Self.gap / 2, y: 0, width: pitch, height: bounds.height)
        scroll.contentSize = CGSize(width: pitch * CGFloat(photos.count), height: bounds.height)
        scroll.contentOffset = CGPoint(x: pitch * CGFloat(index), y: 0)
        frames.forEach { place($1, at: $0) }
    }
    private func place(_ page: PhotoPageView, at place: Int) {
        // 끌어서 줄어든 채로 기기를 돌려도 크기가 틀어지지 않게 frame 이 아니라 크기와 가운데로 놓는다.
        page.bounds.size = bounds.size
        page.center = CGPoint(x: pitch * CGFloat(place) + Self.gap / 2 + bounds.width / 2, y: bounds.height / 2)
    }

    func show(_ pages: [Int: PhotoSet.Page]) {
        self.pages = pages
        for place in Array(frames.keys) where pages[place] == nil { frames.removeValue(forKey: place)?.removeFromSuperview() }
        for (place, page) in pages {
            let view = frames[place] ?? {
                let made = PhotoPageView()
                made.onTap = { [weak self] in self?.actions.tap() }
                made.onRetry = { [weak self] in self?.actions.retry() }
                made.onOpenOther = { [weak self] in self?.actions.openOther() }
                frames[place] = made
                scroll.addSubview(made)
                self.place(made, at: place)
                return made
            }()
            view.show(page)
        }
        playCurrent()
    }

    /// 움직이는 GIF 는 지금 보는 사진만 움직인다.
    private func playCurrent() {
        for (place, view) in frames {
            let page = pages[place]
            view.play(place == index && !calm && page?.sharp == true && photos[place].mime.lowercased() == "image/gif" ? page?.file?.url : nil)
        }
    }

    // MARK: 넘기기

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard !placing, laidOut != .zero else { return }
        let next = PhotoPaging.page(offset: scroll.contentOffset.x, pitch: pitch, count: photos.count)
        guard next != index else { return }
        index = next
        actions.move(next)
        playCurrent()
    }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settle() }
    /// 지나온 사진은 처음 크기로 되돌려 둔다.
    private func settle() { for (place, page) in frames where place != index { page.zoomOut() } }

    /// VoiceOver 로 넘긴다. 넘기자마자 읽는 '몇 번째'가 새 사진의 것이 되게 움직임 없이 바로 옮긴다.
    @discardableResult func step(_ by: Int) -> Bool {
        let next = index + by
        guard photos.indices.contains(next) else { return false }
        scroll.setContentOffset(CGPoint(x: pitch * CGFloat(next), y: 0), animated: false)
        settle()
        return true
    }

    // MARK: 아래로 끌어 닫기

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === pull else { return super.gestureRecognizerShouldBegin(gesture) }
        let speed = pull.velocity(in: self)
        return speed.y > abs(speed.x) && frames[index]?.zoomed == false && abs(scroll.contentOffset.x - pitch * CGFloat(index)) < 1
    }
    @objc private func pulled() {
        guard let page = frames[index] else { return }
        let moved = pull.translation(in: self), down = max(moved.y, 0), far = min(down / max(bounds.height * 0.6, 1), 1)
        switch pull.state {
        case .began: actions.pull(true)
        case .changed:
            let scale = calm ? 1 : 1 - far * 0.35
            page.transform = CGAffineTransform(translationX: moved.x, y: moved.y).scaledBy(x: scale, y: scale)
            backgroundColor = .black.withAlphaComponent(1 - far * 0.9)
        case .ended where PhotoPaging.closes(pull: moved.y, speed: pull.velocity(in: self).y):
            isUserInteractionEnabled = false
            UIView.animate(withDuration: 0.2, delay: 0, options: .curveEaseOut) {
                if !self.calm { page.transform = page.transform.concatenating(CGAffineTransform(translationX: 0, y: self.bounds.height * 0.5)) }
                page.alpha = 0; self.backgroundColor = .clear
            } completion: { _ in self.actions.close(false) }
        case .ended, .cancelled, .failed:
            actions.pull(false)
            UIView.animate(withDuration: calm ? 0.15 : 0.3, delay: 0, usingSpringWithDamping: calm ? 1 : 0.85, initialSpringVelocity: 0, options: .allowUserInteraction) {
                page.transform = .identity; self.backgroundColor = .black
            }
        default: break
        }
    }

    // MARK: VoiceOver

    override var accessibilityLabel: String? {
        get { photos.indices.contains(index) && !photos[index].name.isEmpty ? photos[index].name : String(localized: "이름 없는 그림") }
        set {}
    }
    override var accessibilityValue: String? {
        get {
            [photos.count > 1 ? String(localized: "사진 \(photos.count)장 중 \(index + 1)번째") : nil, frames[index]?.notice].compactMap { $0 }.joined(separator: ". ")
        }
        set {}
    }
    override var accessibilityTraits: UIAccessibilityTraits {
        get { photos.count > 1 ? [.image, .adjustable] : .image }
        set {}
    }
    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { frames[index]?.accessibilityNoticeAction.map { [$0] } }
        set {}
    }
    override func accessibilityIncrement() { step(1) }
    override func accessibilityDecrement() { step(-1) }
    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        let by = switch direction { case .left, .next: 1; case .right, .previous: -1; default: 0 }
        guard by != 0, step(by) else { return false }
        UIAccessibility.post(notification: .pageScrolled, argument: String(localized: "사진 \(photos.count)장 중 \(index + 1)번째"))
        return true
    }
    override func accessibilityPerformEscape() -> Bool { actions.close(true); return true }
}

/// 사진 한 장. 두 손가락으로, 또는 두 번 눌러 확대하고, 확대한 채로 끌면 사진 안을 움직인다.
final class PhotoPageView: UIScrollView, UIScrollViewDelegate {
    var onTap: () -> Void = {}
    var onRetry: () -> Void = {}
    var onOpenOther: () -> Void = {}
    let picture = UIImageView()
    private let waiting = UIActivityIndicatorView(style: .medium)
    private let card = UIStackView()
    private let reason = UILabel()
    private let button = UIButton(configuration: .plain())
    private var pixels = CGSize.zero
    private var fitted = CGSize.zero
    private var laidOut = CGSize.zero
    private var playing: URL?
    /// 멈췄다가 다시 튼 GIF 가 앞서 돌던 것과 겹쳐 돌지 않게 센다.
    private var plays = 0
    private var page: PhotoSet.Page?

    var zoomed: Bool { zoomScale > minimumZoomScale + 0.01 }
    /// 사진 대신, 또는 사진 위에 적은 까닭.
    private(set) var notice: String?

    init() {
        super.init(frame: .zero)
        delegate = self
        showsHorizontalScrollIndicator = false; showsVerticalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        scrollsToTop = false
        decelerationRate = .fast
        // 넘기는 중에는 옆 사진이 비치지 않게 제 칸 안에서만 그린다.
        clipsToBounds = true
        picture.contentMode = .scaleToFill
        addSubview(picture)
        waiting.color = .white; waiting.hidesWhenStopped = true
        addSubview(waiting)
        reason.font = .preferredFont(forTextStyle: .subheadline); reason.adjustsFontForContentSizeCategory = true
        reason.textColor = .white; reason.numberOfLines = 0; reason.textAlignment = .center
        button.addAction(UIAction { [weak self] _ in self?.pressed() }, for: .primaryActionTriggered)
        card.axis = .vertical; card.alignment = .center; card.spacing = 4
        card.isLayoutMarginsRelativeArrangement = true
        card.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 4, trailing: 16)
        card.backgroundColor = UIColor.black.withAlphaComponent(0.6); card.layer.cornerRadius = 12
        card.addArrangedSubview(reason); card.addArrangedSubview(button)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        card.isHidden = true
        addSubview(card)
        let once = UITapGestureRecognizer(target: self, action: #selector(tapped)), twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
        twice.numberOfTapsRequired = 2
        once.require(toFail: twice)
        addGestureRecognizer(once); addGestureRecognizer(twice)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ next: PhotoSet.Page) {
        let was = page
        page = next
        if let image = next.picture, was?.picture !== image {
            let size = CGSize(width: image.width, height: image.height), same = PhotoPaging.sameShape(size, pixels)
            // 같은 모양이면 그림만 바꾼다: 확대한 정도도 보던 자리도 그대로다.
            picture.image = UIImage(cgImage: image)
            pixels = size
            if same { maximumZoomScale = deepest } else { fit() }
        }
        if next.picture == nil, !next.done { waiting.startAnimating() } else { waiting.stopAnimating() }
        notice = next.failure ?? (next.unsupported ? String(localized: "여기서는 미리 볼 수 없는 형식입니다") : nil)
        card.isHidden = notice == nil
        reason.text = notice
        button.configuration?.attributedTitle = AttributedString(buttonTitle, attributes: AttributeContainer([.font: UIFont.preferredFont(forTextStyle: .subheadline).withWeight(.semibold), .foregroundColor: UIColor.white]))
        setNeedsLayout()
    }
    private var buttonTitle: String { page?.failure != nil ? String(localized: "다시 불러오기") : String(localized: "열기") }
    private func pressed() { page?.failure != nil ? onRetry() : onOpenOther() }
    var accessibilityNoticeAction: UIAccessibilityCustomAction? {
        guard notice != nil else { return nil }
        return UIAccessibilityCustomAction(name: buttonTitle) { [weak self] _ in self?.pressed(); return true }
    }

    // MARK: 자리와 확대

    private var deepest: CGFloat { PhotoPaging.deepestZoom(fitted: fitted, pixels: pixels, view: bounds.size, scale: traitCollection.displayScale) }

    private func fit() {
        minimumZoomScale = 1; maximumZoomScale = 1; zoomScale = 1
        fitted = PhotoPaging.fitted(pixels, in: bounds.size)
        picture.frame = CGRect(origin: .zero, size: fitted)
        contentSize = fitted
        contentOffset = .zero
        maximumZoomScale = deepest
        center()
    }
    /// 화면보다 작은 쪽은 가운데 둔다.
    private func center() {
        picture.frame.origin = CGPoint(x: max((bounds.width - picture.frame.width) / 2, 0), y: max((bounds.height - picture.frame.height) / 2, 0))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != laidOut { laidOut = bounds.size; fit() }
        center()
        // 까닭과 도는 표시는 사진과 함께 움직이거나 커지지 않는다.
        let middle = CGPoint(x: bounds.midX, y: bounds.midY)
        waiting.center = middle
        guard !card.isHidden else { return }
        let room = CGSize(width: min(bounds.width - 32, 360), height: UIView.layoutFittingCompressedSize.height)
        let size = card.systemLayoutSizeFitting(room, withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
        let low = bounds.maxY - (window?.safeAreaInsets.bottom ?? 0) - 24 - size.height
        card.frame = CGRect(x: middle.x - size.width / 2, y: picture.image == nil ? middle.y - size.height / 2 : low, width: size.width, height: size.height)
    }

    func zoomOut() { if zoomed { zoomScale = 1 } }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture.image == nil ? nil : picture }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === panGestureRecognizer else { return super.gestureRecognizerShouldBegin(gesture) }
        // 처음 크기이거나 끄는 쪽 끝에 닿아 있으면 옆 사진으로 넘긴다.
        return zoomed && PhotoPaging.movesInside(drag: panGestureRecognizer.velocity(in: self), offset: contentOffset, content: contentSize, view: bounds.size)
    }

    @objc private func tapped() { onTap() }
    @objc private func tappedTwice(_ gesture: UITapGestureRecognizer) {
        guard picture.image != nil else { return }
        let still = UIAccessibility.isReduceMotionEnabled
        guard !zoomed else { setZoomScale(1, animated: !still); return }
        let scale = min(PhotoPaging.tapZoom(fitted: fitted, view: bounds.size), maximumZoomScale)
        let at = gesture.location(in: picture), size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
        zoom(to: CGRect(x: at.x - size.width / 2, y: at.y - size.height / 2, width: size.width, height: size.height), animated: !still)
    }

    // MARK: 움직이는 GIF

    func play(_ url: URL?) {
        guard url != playing else { return }
        playing = url; plays += 1
        let turn = plays
        guard let url else {
            if let still = page?.picture { picture.image = UIImage(cgImage: still) }
            return
        }
        CGAnimateImageAtURLWithBlock(url as CFURL, nil) { [weak self] _, frame, stop in
            MainActor.assumeIsolated {
                guard let self, self.plays == turn, self.window != nil else { stop.pointee = true; return }
                self.picture.image = UIImage(cgImage: frame)
            }
        }
    }
}

private extension UIFont {
    func withWeight(_ weight: Weight) -> UIFont {
        UIFont(descriptor: fontDescriptor.addingAttributes([.traits: [UIFontDescriptor.TraitKey.weight: weight]]), size: pointSize)
    }
}
#endif
