// 0.4.0: 대화창에서 사이트 로그인 — 주소 검사(순수 함수). 카드에 보이는 주소와 비밀번호를 넣어도 되는 주소를 여기서만 정한다.
//
// - https 만 받는다. IP 주소, 이 Mac 이나 집 안의 이름(localhost·*.local·*.ts.net), 계정이 든 주소는 받지 않는다.
// - allowLocal(127.0.0.1 과 그리로 가는 *.iamceo.test)은 시험이 조립할 때 주는 값이다. 환경 변수나 요청으로는 열 수 없다.
import { stripControls } from "../text.ts";

export interface AddressOptions { allowLocal?: boolean }
export const ADDRESS_MAX = 2_000;
export const isLocalTest = (host: string): boolean => host === "127.0.0.1" || host.endsWith(".iamceo.test");

const PRIVATE_NAME = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|example|onion|ts\.net|home\.arpa)$/;
const isIp = (host: string): boolean => host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);

/** IP 주소이거나 이 Mac·집 안의 이름인가. 점이 없는 이름도 그렇게 본다. */
export const isPrivateHost = (hostname: string): boolean => { const host = hostname.replace(/\.$/, ""); return !host.includes(".") || isIp(host) || PRIVATE_NAME.test(host); };

/** 받을 수 있는 주소면 그 URL, 아니면 null. */
export function siteUrl(raw: string, options: AddressOptions = {}): URL | null {
  const text = raw.trim();
  if (!text || text.length > ADDRESS_MAX || /[\s\p{C}\\]/u.test(text)) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.username || url.password) return null;
  if (options.allowLocal && isLocalTest(url.hostname) && (url.protocol === "http:" || url.protocol === "https:")) return url;
  const host = url.hostname.replace(/\.$/, "");
  if (url.protocol !== "https:" || isPrivateHost(host) || host !== url.hostname) return null;
  return url;
}

/** 이 화면(origin)에 비밀 값을 넣어도 되는가. 브라우저가 준 location.origin 을 본다. */
export function safeOrigin(origin: string, options: AddressOptions = {}): boolean {
  const url = siteUrl(origin, options);
  return !!url && url.origin === origin;
}

export const hostOf = (origin: string): string => { try { return new URL(origin).host; } catch { return ""; } };

/** 두 겹인 끝. 모두 적은 목록(Public Suffix List)은 아니다: 여기 없으면 아래의 규칙으로 본다. */
const DOUBLE = new Set(["co.kr", "go.kr", "or.kr", "ac.kr", "re.kr", "ne.kr", "pe.kr", "mil.kr", "hs.kr", "ms.kr", "es.kr", "sc.kr", "kg.kr", "ai.kr", "io.kr", "it.kr", "me.kr",
  "seoul.kr", "busan.kr", "daegu.kr", "incheon.kr", "gwangju.kr", "daejeon.kr", "ulsan.kr", "gyeonggi.kr", "gangwon.kr", "chungbuk.kr", "chungnam.kr", "jeonbuk.kr", "jeonnam.kr", "gyeongbuk.kr", "gyeongnam.kr", "jeju.kr",
  // 남의 화면이 함께 사는 곳: 앞 이름까지 보여야 누구의 것인지 안다.
  "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "herokuapp.com", "azurewebsites.net", "cloudfront.net", "blogspot.com", "appspot.com", "onrender.com", "fly.dev", "ngrok.io", "ngrok-free.app", "ngrok.app", "trycloudflare.com", "surge.sh", "r2.dev", "replit.app", "repl.co", "glitch.me", "deno.dev", "lovable.app", "stackblitz.io", "webcontainer.io", "gitbook.io", "godaddysites.com", "weebly.com", "wordpress.com", "cafe24.com", "imweb.me", "tistory.com", "notion.site", "framer.app", "webflow.io", "myshopify.com", "wixsite.com"]);

/** 큰 회사의 저장소와 서버를 여러 사람이 빌려 쓰는 곳. 주인의 이름이 몇 번째에 있는지 저마다 달라 주소를 모두 보인다. */
const RENTED = /\.(?:amazonaws\.com(?:\.cn)?|windows\.net|azure\.com|cloudapp\.net|azurestaticapps\.net|googleusercontent\.com|run\.app|digitaloceanspaces\.com|ondigitalocean\.app|backblazeb2\.com|oraclecloud\.com|ncloud\.com|ncloudstorage\.com)$/;

/** 누가 가진 주소인지 정하는 끝부분(예: login.go.example.co.kr → example.co.kr). 늘 host 의 끝과 같은 글이다. 포트는 뺀다. */
export function registrableDomain(host: string): string {
  const name = host.replace(/:\d+$/, "");
  if (isIp(name) || RENTED.test(name)) return name;
  const labels = name.split("."), last = labels.at(-1) ?? "", second = labels.at(-2) ?? "";
  if (labels.length <= 2) return name;
  // 나라 끝(두 글자) 앞의 짧은 이름(com·co·gov·ac …)은 대개 그 나라의 두 겹 끝이다.
  const double = DOUBLE.has(`${second}.${last}`) || last.length === 2 && second.length <= 3;
  return labels.slice(double ? -3 : -2).join(".");
}

const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/giu;
const NAME = /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:xn--[a-z0-9-]+|[a-z]{2,24}|한국|닷컴|닷넷)(?![\p{L}\p{N}-])(?::\d+)?(?:\/\S*)?/giu;
const SPACED = /([a-z0-9-])\s*\.\s*(?=(?:com|net|org|kr|co|go|or|io|app|dev|me|ai|cc|info|biz|xyz|site|shop|online|top|click|link)(?![a-z0-9]))/giu;
/** 팀장이 적은 까닭에서 주소와 링크를 뺀 한 줄. 카드에 서버가 읽지 않은 주소가 보이면 안 된다. 비면 "". */
export function cleanReason(raw: string, max = 80): string {
  // 전각 글자와 '。', 끝 이름 앞의 빈칸으로 주소를 숨겨 적은 것도 주소로 본다.
  const text = stripControls(raw).normalize("NFKC").replace(/[。｡]/g, ".").replace(SPACED, "$1.").replace(LINK, " ").replace(NAME, " ").replace(/[*_`#<>[\]|]/g, " ").replace(/\s+/g, " ").trim();
  return Array.from(text).slice(0, max).join("");
}
