import Foundation

/// Tailscale 주소 판정과 평문 요청 전 확인. 앱과 위젯 확장이 같은 규칙을 쓴다(그래서 이 폴더에 있다).
enum Tailnet {
    /// Tailscale addresses: IPv4 100.64.0.0/10, IPv6 fd7a:115c:a1e0::/48 and MagicDNS names (<device>.<tailnet>.ts.net).
    /// iOS blocks plain HTTP to raw IPs, so pairing prefers the MagicDNS name (ATS exception for ts.net only).
    static func isTailnetHost(_ raw: String) -> Bool {
        let host = raw.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        if host.hasPrefix("fd7a:115c:a1e0:") { return true }
        if host.hasSuffix(".ts.net"), host.split(separator: ".").count >= 4 { return true }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4, host.split(separator: ".").count == 4 else { return false }
        return parts[0] == 100 && (64...127).contains(parts[1]) && parts.allSatisfy { (0...255).contains($0) }
    }

    // MARK: C8 — 평문 요청 전 Tailscale 확인

    /// Tailscale 주소(100.64/10, tailnet IPv6, *.ts.net)로 가는 평문(http·ws) 요청인가. 이 요청은 Tailscale(WireGuard)이
    /// 켜져 있어야만 암호화된다. 꺼진 채 보내면 이름을 속이는 Wi-Fi 에서 접속 코드와 대화가 그대로 나갈 수 있다.
    /// https·wss 는 TLS 가 지키고, 같은 기기(127.0.0.1)와 직접 고른 LAN 주소는 여기 해당하지 않는다.
    static func needsTailnet(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "ws" else { return false }
        return isTailnetHost(url.host ?? "")
    }

    #if os(iOS)
    static let offMessage = String(localized: "이 iPhone의 Tailscale이 꺼져 있어 보내지 않았습니다. Tailscale 앱에서 연결을 켜 주세요.")
    #else
    static let offMessage = String(localized: "이 Mac의 Tailscale이 꺼져 있어 보내지 않았습니다. Tailscale을 켜 주세요.")
    #endif
    /// 이 확인이 막은 요청의 표지(URLError 의 userInfo). 앱은 연결이 끊긴 것과 같이 다루고(다시 시도·끊김 표시) 문장만 이것으로 바꾼다.
    static let offErrorKey = "IAMCEOTailnetOff"

    /// '연결 안 됨'으로 다룬다: 처음 연결은 알아서 다시 시도하고, 연결 중이면 끊김 표시를 띄운다. Tailscale 을 켜면 다시 붙는다.
    static func offError() -> URLError {
        URLError(.notConnectedToInternet, userInfo: [NSLocalizedDescriptionKey: offMessage, offErrorKey: true])
    }

    static func isOffError(_ error: Error) -> Bool {
        (error as? URLError)?.userInfo[offErrorKey] as? Bool == true
    }

    /// 평문으로 Tailscale 주소에 보내기 전에 부른다. Tailscale 이 꺼져 있으면 보내지 않고 offError 를 던진다.
    static func checkBeforeSending(_ url: URL, connected: () -> Bool) throws {
        if needsTailnet(url), !connected() { throw offError() }
    }

    /// 인터페이스 이름과 주소 한 쌍(getifaddrs 의 결과). 판정은 이 목록만 보므로 시험이 직접 넣는다.
    struct InterfaceAddress: Equatable, Sendable {
        let name: String
        let address: String
    }

    /// True when this device itself is on the tailnet, i.e. the Tailscale VPN is on and logged in.
    static func isConnected() -> Bool { isConnected(interfaces: interfaceAddresses()) }

    /// Tailscale 은 켜지면 터널 인터페이스(utun*)에 tailnet 전용 IPv6(fd7a:115c:a1e0::/48)를 단다. 그 주소가 utun 에 있을 때만 켜진 것으로 본다.
    /// 100.64.0.0/10 은 통신사 CGNAT(셀룰러 pdp_ip0·Wi-Fi 에 직접 붙기도 한다)와 Cloudflare WARP(100.96/12, utun)도 쓴다.
    /// 그 주소 하나로 켜진 것으로 보면 Tailscale 이 꺼진 채 평문 요청이 그 망으로 나간다. 그래서 100.x 는 같은 utun 에 fd7a 주소가 함께 있을 때만 근거가 된다
    /// (그때는 fd7a 만으로 이미 켜진 것이다).
    static func isConnected(interfaces: [InterfaceAddress]) -> Bool {
        interfaces.contains { $0.name.hasPrefix("utun") && $0.address.lowercased().hasPrefix("fd7a:115c:a1e0:") }
    }

    /// 이 기기의 IPv4·IPv6 주소(인터페이스 이름과 함께). 링크 범위 표시(%en0)는 뗀다.
    static func interfaceAddresses() -> [InterfaceAddress] {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return [] }
        defer { freeifaddrs(head) }
        var found: [InterfaceAddress] = []
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let entry = cursor {
            defer { cursor = entry.pointee.ifa_next }
            guard let address = entry.pointee.ifa_addr else { continue }
            let family = address.pointee.sa_family
            guard family == UInt8(AF_INET) || family == UInt8(AF_INET6) else { continue }
            var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let length = socklen_t(family == UInt8(AF_INET) ? MemoryLayout<sockaddr_in>.size : MemoryLayout<sockaddr_in6>.size)
            guard getnameinfo(address, length, &buffer, socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let text = String(cString: buffer).split(separator: "%").first.map(String.init) ?? ""
            found.append(InterfaceAddress(name: String(cString: entry.pointee.ifa_name), address: text))
        }
        return found
    }
}
