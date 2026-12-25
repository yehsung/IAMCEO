// 0.5.0: 이 Mac 안의 서버에 접속 코드를 보내기 전에, 그 포트에서 답하는 것이 정말 내 서버인지 본다.
// 이 Mac 을 함께 쓰는 다른 사용자가 서버가 꺼진 사이 같은 포트를 열어 두면, 코드를 먼저 보내는 쪽이 그 코드를 건네주게 된다.
//
// - 앱과 명령줄이 매번 새 무작위 값을 보내고, 서버는 접속 코드로 만든 HMAC 을 돌려준다. 코드는 오가지 않는다. 답은 이 Mac 에서 온 요청에만 준다.
// - 이 경로가 없는 옛 서버이거나 포트를 넘겨 쓰는 연결(ssh 전달)이면 그 포트를 연 프로그램이 이 계정의 것인지 본다(lsof 는 남의 프로그램을 보여 주지 않는다).
// - 답에는 서버가 요청을 받은 이 Mac 의 주소(127.x 또는 ::1)도 들어간다. 다른 사용자가 비어 있는 ::1 쪽 포트를 열고 127.0.0.1 의 진짜 서버에서 답을 옮겨 와도 맞지 않는다.
//   localhost 는 두 주소 가운데 어디로 갈지 모르는 이름이라, 확인한 주소를 골라 그 주소로만 보낸다.
// - 이 Mac 밖의 주소(Tailscale)로 부르는 것은 보지 않는다. 같은 계정으로 도는 프로그램은 막지 못한다(접속 코드 파일도 읽을 수 있다).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { say } from "./cli-text.ts";

export const LOCAL_PROOF_PATH = "/api/local-proof";
export const LOCAL_PROOF_NONCE = /^[A-Za-z0-9_-]{32,64}$/;
/** Mac 앱(LocalServerProof.swift)이 같은 글로 만든다. 바꾸면 함께 바꾼다. */
export function localProof(accessCode: string, nonce: string, port: number, address: string): string {
  return createHmac("sha256", accessCode).update(`iamceo-local-proof-1\n${nonce}\n${port}\n${/^\[?::1\]?$/.test(address) ? "::1" : "127.0.0.1"}`).digest("hex");
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
/** 이 주소의 포트를 이 계정의 프로그램이 열어 두었는가. */
async function ownsPort(port: number, host: string): Promise<boolean> {
  if (process.platform !== "darwin") return true;
  try {
    const child = Bun.spawn(["/usr/sbin/lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
    const names = await new Response(child.stdout).text();
    const place = host.startsWith("[") ? String.raw`\[::1?\]` : String.raw`127\.\d+\.\d+\.\d+`;
    return names.split("\n").some(line => new RegExp(String.raw`^n(?:\*|${place}):${port}$`).test(line));
  } catch { return false; }
}

export interface LocalProofOptions { fetch?: typeof fetch; ownsPort?: (port: number, host: string) => Promise<boolean>; warn?: (line: string) => void }
/**
 * fetch 와 같되, 이 Mac 의 주소에 접속 코드를 실어 보낼 때는 먼저 내 서버인지 확인한다. 아니면 보내지 않고 던진다.
 * 서버가 꺼져 있으면 연결 오류가 그대로 난다.
 */
export function localFetch(options: LocalProofOptions = {}): typeof fetch {
  const request = options.fetch ?? fetch;
  let warned = false;
  /** 그 주소에서 답한 것이 내 서버인가. 연결하지 못하면 던진다. */
  const mine = async (url: URL, code: string, signal: AbortSignal): Promise<boolean> => {
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80)), nonce = randomBytes(24).toString("base64url");
    const response = await request(`${url.origin}${LOCAL_PROOF_PATH}?n=${nonce}`, { redirect: "error", signal });
    const body = response.status === 200 ? await response.json().catch(() => null) as { proof?: unknown } | null : null;
    const want = Buffer.from(localProof(code, nonce, port, url.hostname)), got = Buffer.from(typeof body?.proof === "string" ? body.proof : "");
    return got.length === want.length && timingSafeEqual(got, want) || await (options.ownsPort ?? ownsPort)(port, url.hostname);
  };
  const checked = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input)), code = /^Bearer (.+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1];
    if (!code || !LOOPBACK.test(url.hostname)) return request(input, init);
    const port = url.port || (url.protocol === "https:" ? 443 : 80), signal = init?.signal ?? AbortSignal.timeout(30_000);
    let offline: unknown = null, answered = false;
    for (const host of url.hostname === "localhost" ? ["127.0.0.1", "[::1]"] : [url.hostname]) {
      const place = new URL(url);
      place.hostname = host;
      try {
        if (await mine(place, code, signal)) return request(host === url.hostname ? input : input instanceof Request ? new Request(place, input) : place.href, init);
        answered = true;
      } catch (error) { offline ??= error; }
    }
    if (!answered) throw offline;
    const text = say(`포트 ${port}에서 답한 프로그램이 이 계정의 IAMCEO 서버인지 확인하지 못해 접속 코드를 보내지 않았습니다. 이 Mac의 다른 사용자가 같은 포트를 쓰고 있는지 확인하세요.`,
      `The access code was not sent: the program answering on port ${port} could not be confirmed as this account's IAMCEO server. Check whether another user of this Mac is using the port.`);
    if (!warned) (options.warn ?? console.error)(text);
    warned = true;
    throw new Error(text);
  };
  return checked as typeof fetch;
}
