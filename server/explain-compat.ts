// 새 칸은 그 칸을 아는 앱에만 보낸다. 옛 앱과 머리글 없는 도구에는 예전 모양 그대로 간다.
// - 0.4.0: 도구 승인 카드의 설명(toolPermission.explainText).
// - 0.5.0: 사이트 로그인 카드(Decision.siteLogin)와 그 능력 값 셋. 0.4.0 앱은 이름이 같은 칸을 이미 읽지만 그때의 화면은 Aside 만 안다: 준비하는 중을 모르고, 틀린 안내를 보이고, 눌러도 되지 않는 단추가 있다.
//   GitHub 연결 카드(Decision.githubConnect)와 능력 값 githubConnect 도 같은 판부터다.
//   칸을 빼면 0.4.0 앱도 보통 결재 카드로 보이고 '로그인했어요'로 답할 수 있다.
import { appVersionAtLeast, readAppClient } from "./app-version.ts";

/** 카드의 설명을 아는 첫 앱 버전. */
export const EXPLAIN_APP_VERSION = "0.4.0";
/** 사이트 로그인 카드를 제대로 그리는 첫 앱 버전. */
export const SITE_LOGIN_APP_VERSION = "0.5.0";
/** 이 앱이 아는 칸. */
export interface AppKnows { explain: boolean; login: boolean }
export function appKnows(headers: Headers): AppKnows {
  const client = readAppClient(headers);
  // 앱 번들이 아닌 개발 실행은 버전이 "dev" 다. 지금 코드로 띄운 것이라 로그인 카드를 안다.
  return { explain: appVersionAtLeast(client, EXPLAIN_APP_VERSION) === true, login: !!client && appVersionAtLeast(client, SITE_LOGIN_APP_VERSION) !== false };
}
export function knowsExplain(headers: Headers): boolean { return appKnows(headers).explain; }
/** JSON 글자에 그 칸이 있는가. 글 속에 적힌 같은 글자는 따옴표가 \" 로 바뀌어 있어 걸리지 않는다. */
const EXPLAIN = '"explainText":', LOGINS = ['"siteLogin":{', '"githubConnect":{'];
const OLD: AppKnows = { explain: false, login: true };
/** 모르는 칸만 뺀다: toolPermission 안의 explainText, 결재의 siteLogin·githubConnect(능력 값의 같은 이름은 참·거짓이라 걸리지 않는다). 나머지 칸과 차례는 그대로다. */
export function withoutNew<T>(value: T, knows: AppKnows): T {
  return JSON.parse(JSON.stringify(value), function (this: unknown, key, one: unknown) {
    if (!one || typeof one !== "object") return one;
    if (key === "toolPermission" && !knows.explain) delete (one as Record<string, unknown>).explainText;
    return (key === "siteLogin" || key === "githubConnect") && !knows.login ? undefined : one;
  }) as T;
}
export function stripNew(json: string, knows: AppKnows): string { return !knows.explain && json.includes(EXPLAIN) || !knows.login && LOGINS.some(name => json.includes(name)) ? JSON.stringify(withoutNew(JSON.parse(json), knows)) : json; }
export const withoutExplain = <T>(value: T): T => withoutNew(value, OLD);
export const stripExplain = (json: string): string => stripNew(json, OLD);
/** 이 결재에 이 앱이 모르는 칸이 있는가. */
export const hasNew = (one: { toolPermission?: { explainText?: unknown } | null; siteLogin?: unknown; githubConnect?: unknown }, knows: AppKnows): boolean => !knows.explain && !!one.toolPermission?.explainText || !knows.login && !!(one.siteLogin || one.githubConnect);
/** 이 답을 받을 앱이 모르는 칸이면 뺀다. JSON 이 아닌 답(파일·흐름)은 건드리지 않는다. */
export async function explainFor(req: Request, response: Response | undefined): Promise<Response | undefined> {
  if (!response?.body || !response.headers.get("content-type")?.startsWith("application/json")) return response;
  const knows = appKnows(req.headers);
  if (knows.explain && knows.login) return response;
  const json = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(stripNew(json, knows), { status: response.status, headers });
}
