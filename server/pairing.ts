import { randomBytes, randomInt } from "node:crypto";

/** 헷갈리는 글자(0·O·1·I·L)를 뺀 32자. 8자리 = 40비트. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const PAIR_CODE_LENGTH = 8;
export const PAIR_CODE_TTL_MS = 5 * 60_000;
const MAX_OPEN_CODES = 5;
const FAIL_WINDOW_MS = 5 * 60_000;
const MAX_FAILS = 10;
/** 실패를 따로 세는 주소 수. 창이 지난 주소는 지우고, 그래도 넘치면 가장 오래된 것부터 잊는다. */
export const MAX_FAIL_ADDRESSES = 1_024;

export type ClaimResult = "ok" | "invalid" | "limited";
export type PairStatus = "pending" | "claimed" | "connected" | "expired";

/**
 * 폰 짝 맺기. Mac 화면의 QR 에는 5분 동안 한 번만 쓰는 코드만 담고, 접속 코드는 그 코드를 낸 기기에만 돌려준다.
 * 서버가 다시 켜지면 코드는 사라진다(화면에서 새 QR 을 만들면 된다).
 */
export class Pairing {
  private readonly codes = new Map<string, { expiresAt: number; status: PairStatus; confirmationToken?: string; owner?: string }>();
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** 전역 인증 회전 시 QR과 교환·완료 기록을 모두 폐기한다. 실패 제한은 유지한다. */
  invalidate(): void {
    this.codes.clear();
  }

  /** 그 자격이 만든 QR 만 폐기한다(기기 하나를 끊을 때). owner 는 start 에 준 이름이다. */
  invalidateOwner(owner: string): void {
    for (const [code, entry] of this.codes) if (entry.owner === owner) this.codes.delete(code);
  }

  /** 교환은 됐지만 그 뒤를 잇지 못한 코드(열쇠 저장 실패)를 버린다. Mac 화면은 '시간이 지남'으로 보고 새 QR 을 만든다. */
  discard(raw: string): void {
    this.codes.delete(normalizePairCode(raw));
  }

  start(owner?: string): { code: string; expiresAt: number } {
    this.prune();
    while ([...this.codes.values()].filter((entry) => entry.status === "pending").length >= MAX_OPEN_CODES || this.codes.size >= 128) {
      const oldest = this.codes.size >= 128 ? this.codes.keys().next().value
        : [...this.codes].find(([, entry]) => entry.status === "pending")?.[0];
      if (oldest === undefined) break;
      this.codes.delete(oldest);
    }
    let code = "";
    do {
      code = Array.from({ length: PAIR_CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    } while (this.codes.has(code));
    const expiresAt = this.now() + PAIR_CODE_TTL_MS;
    this.codes.set(code, { expiresAt, status: "pending", ...(owner ? { owner } : {}) });
    return { code, expiresAt };
  }

  private recentFailures(from: string): number[] {
    const t = this.now();
    return (this.failures.get(from) ?? []).filter((at) => t - at < FAIL_WINDOW_MS);
  }

  /** 이 주소가 지금 막혀 있는가. 본문을 읽기 전에 본다(세지 않는다). */
  limited(from: string): boolean { return this.recentFailures(from).length >= MAX_FAILS; }

  private rememberFailures(from: string, recent: number[]): void {
    // 다시 넣어 가장 최근에 틀린 주소를 맨 뒤로 보낸다.
    this.failures.delete(from);
    if (this.failures.size >= MAX_FAIL_ADDRESSES) {
      const t = this.now();
      for (const [address, times] of this.failures) if (t - times.at(-1)! >= FAIL_WINDOW_MS) this.failures.delete(address);
      while (this.failures.size >= MAX_FAIL_ADDRESSES) this.failures.delete(this.failures.keys().next().value!);
    }
    this.failures.set(from, recent);
  }

  /** 실패를 기억하는 주소 수(시험·점검용). */
  get trackedFailures(): number { return this.failures.size; }

  /** 교환은 한 번만 허용하되, 교환과 실제 인증 완료를 구분해 보존한다. */
  claim(raw: string, from: string): ClaimResult {
    const t = this.now();
    const recent = this.recentFailures(from);
    if (recent.length >= MAX_FAILS) return "limited";
    this.prune();
    const code = normalizePairCode(raw);
    const entry = this.codes.get(code);
    if (code.length === PAIR_CODE_LENGTH && entry?.status === "pending") {
      entry.status = "claimed";
      entry.confirmationToken = randomBytes(32).toString("hex");
      this.failures.delete(from);
      return "ok";
    }
    recent.push(t);
    this.rememberFailures(from, recent);
    return "invalid";
  }

  status(raw: string): { code: string; status: PairStatus } {
    this.prune();
    const code = normalizePairCode(raw);
    return { code, status: this.codes.get(code)?.status ?? "expired" };
  }

  confirmationToken(raw: string): string | undefined {
    this.prune();
    return this.codes.get(normalizePairCode(raw))?.confirmationToken;
  }

  /** 인증된 ACK와 교환 응답에만 실린 증거가 함께 있어야 완료한다. 중복 ACK는 무해하다. */
  acknowledge(raw: string, confirmationToken: string): boolean {
    this.prune();
    const entry = this.codes.get(normalizePairCode(raw));
    if (!entry || entry.status === "pending" || !entry.confirmationToken || entry.confirmationToken !== confirmationToken) return false;
    entry.status = "connected";
    return true;
  }

  private prune(): void {
    const t = this.now();
    for (const [code, entry] of this.codes) if (entry.expiresAt <= t) this.codes.delete(code);
  }
}

export function normalizePairCode(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/** 폰이 닿을 수 있는 Tailscale 주소만 고른다(100.64.0.0/10, fd7a:115c:a1e0::/48). */
export function tailnetUrls(urls: string[]): string[] {
  return urls.filter((url) => {
    try {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (host.startsWith("fd7a:115c:a1e0:")) return true;
      const parts = host.split(".").map(Number);
      return parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
    } catch {
      return false;
    }
  });
}

type Reverse = (ip: string) => Promise<string[]>;

const defaultReverse: Reverse = async (ip) => {
  const { Resolver } = await import("node:dns/promises");
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  resolver.setServers(["100.100.100.100"]); // Tailscale MagicDNS
  return resolver.reverse(ip);
};

/** 찾은 이름만 기억한다. 못 찾은 결과를 기억하면 잠깐의 실패(DNS 가 1.5초 안에 답하지 않음)나 막 켠 MagicDNS 때문에 5분 동안 쓸 수 없는 QR 이 나온다. */
const nameCache = new Map<string, { name: string; at: number }>();
const NAME_TTL_MS = 5 * 60_000;

/**
 * 폰(iOS)은 100.x 주소로 가는 평문 HTTP 를 막는다(ATS). MagicDNS 이름(<기기>.<tailnet>.ts.net)은 앱이 ts.net 에만
 * 예외를 걸 수 있으므로, Tailscale IPv4 주소마다 그 이름 주소를 앞에 붙인다. 이름을 못 찾으면 IP 주소만 남긴다.
 */
export async function withMagicDnsNames(urls: string[], reverse: Reverse = defaultReverse, now: () => number = Date.now): Promise<string[]> {
  const named: string[] = [];
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    const ip = parsed.hostname;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) continue;
    let cached = nameCache.get(ip);
    if (!cached || now() - cached.at > NAME_TTL_MS) {
      const names = await reverse(ip).catch(() => [] as string[]);
      const name = names.map((n) => n.replace(/\.$/, "").toLowerCase()).find((n) => n.endsWith(".ts.net"));
      cached = name ? { name, at: now() } : undefined;
      if (cached) nameCache.set(ip, cached); else nameCache.delete(ip);
    }
    if (cached) named.push(`${parsed.protocol}//${cached.name}${parsed.port ? `:${parsed.port}` : ""}`);
  }
  return [...new Set([...named, ...urls])];
}
