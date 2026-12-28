// 0.5.0: 팀의 탭이 열어도 되는 주소. 이 Mac 과 집 안의 주소, http(s) 가 아닌 것은 열지 않는다(teamUrl, 순수 함수).
// 이름은 공개인데 집 안을 가리키는 주소는 보내기 전에 이름을 풀어 보고(outside), 그사이 이름이 바뀐 것은 답이 온 IP 로 본다(homeIp).
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isLocalTest, isPrivateHost } from "../site-login/address.ts";

/** 팀의 탭이 열어도 되는 주소면 그 URL. 로그인과 달리 http 도 된다. */
export function teamUrl(raw: string, options: { allowLocal?: boolean } = {}): URL | null {
  const text = raw.trim();
  if (!text || text.length > 2_000) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:" || url.username || url.password) return null;
  if (options.allowLocal && isLocalTest(url.hostname)) return url;
  return isPrivateHost(url.hostname) ? null : url;
}

/** 다른 앱을 여는 주소면 그 스킴(mailto, kakaotalk). 웹 주소와 브라우저의 주소면 빈 글. */
export function appScheme(raw: string): string { const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase() ?? ""; return /^(?:https?|wss?|about|data|blob|javascript|file|filesystem|view-source|chrome|chrome-error|devtools)$/.test(scheme) ? "" : scheme; }

/** 이 Mac 이나 집 안의 IP 인가. 198.18/15 는 막지 않는다: 일부 VPN 이 공개 사이트에 준다. */
export function homeIp(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase(), v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (v4) { const a = Number(v4[1]), b = Number(v4[2]); return a === 0 || a === 127 || a === 10 || a === 172 && b >= 16 && b < 32 || a === 192 && b === 168 || a === 169 && b === 254 || a === 100 && b >= 64 && b < 128; }
  return isIP(ip) === 6 && (/^(?:::1?$|f[cd]|fe[89ab])/.test(ip) || /^::ffff:/.test(ip));
}
type Lookup = (host: string) => Promise<{ address: string }[]>;
/** 이름을 풀어 집 안이면 false. 풀지 못하거나 2초를 넘으면 true: 프록시만 있는 망이다. 같은 이름은 30초 동안 다시 묻지 않는다. */
export function outside(find: Lookup = host => lookup(host, { all: true }), ms = 2_000): (url: URL) => Promise<boolean> {
  const known = new Map<string, { at: number; ok: Promise<boolean> }>();
  return url => {
    const host = url.hostname, was = known.get(host);
    if (was && Date.now() - was.at < 30_000) return was.ok;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ok = Promise.race([find(host).then(list => !list.some(({ address }) => homeIp(address)), () => true), new Promise<boolean>(done => { timer = setTimeout(() => done(true), ms); })]).finally(() => clearTimeout(timer));
    if (known.size > 500) known.clear();
    known.set(host, { at: Date.now(), ok });
    return ok;
  };
}
/** 시스템 프록시가 켜져 있는가. 켜져 있으면 답이 온 IP 가 프록시의 것이라 볼 수 없다. 모르면 켜진 것으로 본다. */
export function proxyOn(): boolean {
  try {
    const { stdout, exitCode } = Bun.spawnSync(["/usr/sbin/scutil", "--proxy"], { stdin: "ignore", stderr: "ignore", timeout: 3_000 });
    return exitCode !== 0 || /\b(?:HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable)\s*:\s*1\b/.test(stdout.toString());
  } catch { return true; }
}
