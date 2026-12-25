// 0.4.0: 팀의 탭이 열어도 되는 주소(순수 함수). 이 Mac 과 집 안의 주소, http(s) 가 아닌 것은 열지 않는다.
// 이름은 공개인데 집 안을 가리키는 주소(DNS)는 여기서 보지 않는다. OwnBrowser 의 allow 에 더 넣는다.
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
