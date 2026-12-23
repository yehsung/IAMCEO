import Foundation

/// 위젯 고르는 화면·설정의 미리 보기·화면 견본에 쓰는 지어낸 값. 서버도 키체인도 만지지 않는다.
enum GlanceSample {
    private static func t(_ ko: String, _ en: String) -> String { GlanceText().language == .en ? en : ko }
    static let host = GlanceHost(name: "Mac", cpuPct: 42, memUsedBytes: 24_400_000_000, memTotalBytes: 34_359_738_368, memPressure: "normal",
                                 diskFreeBytes: 182_000_000_000, diskTotalBytes: 494_384_795_648)
    static var items: [GlanceItem] {
        let shop = t("예시 상점", "Sample Shop"), help = t("문의 자동화", "Support Bot")
        return [
            GlanceItem(id: "1", name: t("결제 연동", "Payments"), project: shop, doing: t("카드 결제 시험을 돌리는 중", "Running card payment tests")),
            GlanceItem(id: "2", name: t("화면", "Screens"), project: shop, doing: t("주문 목록 화면을 고치는 중", "Fixing the order list")),
            GlanceItem(id: "3", name: t("답장 문구", "Replies"), project: help, doing: t("환불 문의 답장 초안을 쓰는 중", "Drafting refund replies")),
            GlanceItem(id: "4", name: t("문의 분류", "Triage"), project: help, doing: t("지난주 문의 214건을 나누는 중", "Sorting 214 tickets from last week")),
            GlanceItem(id: "5", name: t("배포", "Release"), project: shop, doing: t("미리 보기 서버에 올리는 중", "Deploying to the preview server")),
            GlanceItem(id: "6", name: t("시험", "QA"), project: shop, doing: t("주문부터 환불까지 눌러 보는 중", "Clicking through order to refund"))
        ]
    }
    static var headline: String { t("결제 화면 시험을 마치고 배포를 준비하는 중", "Payment tests done, getting ready to release") }
    static func glance(_ work: GlanceWork, host: GlanceHost = host) -> Glance { Glance(observedAt: "2026-12-23T08:30:12.345Z", host: host, work: work, limits: limits) }

    /// `hours` 뒤에 초기화되는(음수면 이미 지난) 창.
    private static func limit(_ percent: Double, resetsIn hours: Double, seen minutes: Double = 1) -> GlanceLimit {
        func iso(_ after: TimeInterval) -> String { Date().addingTimeInterval(after).formatted(.iso8601) }
        return GlanceLimit(usedPct: percent, resetsAt: iso(hours * 3600 + 60), observedAt: iso(-minutes * 60))
    }
    static var limits: [GlanceCLILimits] {
        [GlanceCLILimits(.claude, week: limit(23, resetsIn: 98)), GlanceCLILimits(.codex, five: limit(41, resetsIn: 2), week: limit(84, resetsIn: 50)),
         GlanceCLILimits(.gemini, five: limit(4, resetsIn: 3), week: limit(71, resetsIn: 122))]
    }
    private static func only(_ limits: [GlanceCLILimits]) -> GlanceMoment {
        var glance = glance(GlanceWork(working: 3, resting: 2, headline: headline, items: Array(items.prefix(3))))
        glance.limits = limits
        return GlanceMoment(glance: glance, receivedAt: Date())
    }
    static var oneLimit: GlanceMoment { only([GlanceCLILimits(.claude, week: limit(23, resetsIn: 98))]) }
    static var noLimits: GlanceMoment { only([]) }
    /// 다 찬 창과, 세 시간째 새로 재지 않은 CLI.
    static var fullLimits: GlanceMoment {
        only([GlanceCLILimits(.claude, five: limit(97, resetsIn: 0.7), week: limit(82, resetsIn: 30)),
              GlanceCLILimits(.gemini, five: limit(100, resetsIn: 3, seen: 190), week: limit(71, resetsIn: 122, seen: 190))])
    }
    static var resetLimits: GlanceMoment {
        only([GlanceCLILimits(.claude, five: limit(88, resetsIn: -1), week: limit(23, resetsIn: 98)), GlanceCLILimits(.codex, week: limit(64, resetsIn: -3)),
              GlanceCLILimits(.gemini, five: limit(4, resetsIn: 3), week: limit(71, resetsIn: 122))])
    }
    /// 받은 지 25분. 아직 흐리지 않지만 시각을 보인다.
    static var late: GlanceMoment { GlanceMoment(glance: waiting.glance, receivedAt: Date().addingTimeInterval(-25 * 60)) }

    static var normal: GlanceMoment {
        GlanceMoment(glance: glance(GlanceWork(working: 3, resting: 2, headline: headline, items: Array(items.prefix(3)))), receivedAt: Date())
    }
    static var waiting: GlanceMoment {
        let ask = GlanceItem(id: "d", name: t("결제 연동", "Payments"), project: t("예시 상점", "Sample Shop"),
                             doing: t("환불은 며칠까지 받을까요?", "How many days for refunds?"), state: .waiting)
        return GlanceMoment(glance: glance(GlanceWork(working: 5, waiting: 1, resting: 1, headline: headline, items: [ask] + items.dropFirst())), receivedAt: Date())
    }
    static var disconnected: GlanceMoment {
        GlanceMoment(glance: normal.glance, receivedAt: Date().addingTimeInterval(-47 * 60), trouble: .unreachable)
    }
    /// 저장공간과 메모리가 모자라고 막힌 직원이 있다.
    static var low: GlanceMoment {
        var host = host
        host.cpuPct = 97; host.memUsedBytes = 33_300_000_000; host.memPressure = "critical"; host.diskFreeBytes = 9_400_000_000
        let stuck = GlanceItem(id: "b", name: t("문의 분류", "Triage"), project: t("문의 자동화", "Support Bot"), doing: t("사용 한도에 닿아 멈춤", "Stopped at the usage limit"), state: .blocked)
        return GlanceMoment(glance: glance(GlanceWork(working: 2, blocked: 1, headline: headline, items: [stuck] + items.prefix(2)), host: host), receivedAt: Date())
    }
    static var idle: GlanceMoment { GlanceMoment(glance: glance(GlanceWork(resting: 4)), receivedAt: Date()) }
}
