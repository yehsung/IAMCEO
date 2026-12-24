// 0.4.0: 도구 승인 카드의 설명(toolPermission.explainText)은 그 칸을 아는 앱에만 보낸다. 옛 앱과 머리글 없는 도구에는 예전 모양 그대로 간다.
import { appVersionAtLeast, readAppClient } from "./app-version.ts";

/** 카드의 설명을 아는 첫 앱 버전. */
export const EXPLAIN_APP_VERSION = "0.4.0";
export function knowsExplain(headers: Headers): boolean { return appVersionAtLeast(readAppClient(headers), EXPLAIN_APP_VERSION) === true; }
/** JSON 글자에 그 칸이 있는가. 글 속에 적힌 같은 글자는 따옴표가 \" 로 바뀌어 있어 걸리지 않는다. */
const FIELD = '"explainText":';
/** toolPermission 안의 explainText 만 뺀다. 나머지 칸과 차례는 그대로다. */
export function withoutExplain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), function (this: unknown, key, one: unknown) {
    if (key === "toolPermission" && one && typeof one === "object") delete (one as Record<string, unknown>).explainText;
    return one;
  }) as T;
}
export function stripExplain(json: string): string { return json.includes(FIELD) ? JSON.stringify(withoutExplain(JSON.parse(json))) : json; }
/** 이 답을 받을 앱이 모르는 칸이면 뺀다. JSON 이 아닌 답(파일·흐름)은 건드리지 않는다. */
export async function explainFor(req: Request, response: Response | undefined): Promise<Response | undefined> {
  if (!response?.body || !response.headers.get("content-type")?.startsWith("application/json") || knowsExplain(req.headers)) return response;
  const json = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(stripExplain(json), { status: response.status, headers });
}
