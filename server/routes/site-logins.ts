// 0.4.0: 대화창에서 사이트 로그인(/api/site-logins/:id/…, :id 는 결재 번호). 하는 일은 server/site-login/sessions.ts, 모양은 shared/v040.ts.
// 비밀 값은 JSON 이 아니라 바이트 몸으로 받는다(머리 JSON 한 줄, 줄바꿈, 비밀 바이트): JSON 으로 받으면 지울 수 없는 글자로 남는다. 받은 몸은 떼어 낸 뒤 바로 0 으로 덮는다.
// 이 경로의 오류와 기록에는 몸의 글을 싣지 않는다.
import { z } from "zod";
import type { SiteLogins } from "../site-login/sessions.ts";
import { SITE_LOGIN_LIMITS } from "../site-login/sessions.ts";
import { ApiError } from "../store.ts";
import type { WebBrowserInfo } from "../../shared/types.ts";
import type { Route, RouteKit } from "./kit.ts";

const HEAD_MAX = 4_096;
const ORIGIN = z.string().max(300), RATIO = z.number().min(0).max(1);
const SUBMIT = z.strictObject({ attempt: z.string().min(1).max(64), origin: ORIGIN, kind: z.enum(["id", "password", "code"]), id: z.string().max(SITE_LOGIN_LIMITS.idMax).regex(/^[^\p{Cc}]*$/u).optional(), confirmNew: z.literal(true).optional() });
const TEXT = z.strictObject({ origin: ORIGIN, hidden: z.boolean(), confirmNew: z.literal(true).optional() });
const VIEW = z.strictObject({ width: z.number().int().min(320).max(1_600), height: z.number().int().min(320).max(1_600) });
const INPUT = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tap"), x: RATIO, y: RATIO }),
  z.strictObject({ kind: z.literal("scroll"), x: RATIO, y: RATIO, dy: z.number().min(-3).max(3) }),
  z.strictObject({ kind: z.literal("key"), key: z.enum(["enter", "backspace", "tab"]) }),
  z.strictObject({ kind: z.literal("answer"), ok: z.boolean() }),
]);
const bad = (): ApiError => new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");

/** 머리와 비밀 바이트로 나눈다. 틀렸을 때의 오류에 받은 글을 싣지 않는다. 부른 쪽이 secret 을 지운다. */
export async function secretBody<S extends z.ZodType>(req: Request, schema: S): Promise<{ head: z.output<S>; secret: Uint8Array }> {
  if (!/^application\/octet-stream\b/i.test(req.headers.get("content-type") ?? "")) throw bad();
  if (Number(req.headers.get("content-length") ?? 0) > HEAD_MAX + SITE_LOGIN_LIMITS.secretMax + 1) throw bad();
  const body = new Uint8Array(await req.arrayBuffer());
  try {
    const line = body.indexOf(0x0a);
    if (line < 0 || line > HEAD_MAX || body.length - line - 1 > SITE_LOGIN_LIMITS.secretMax) throw bad();
    let json: unknown;
    try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(0, line))); } catch { throw bad(); }
    const head = schema.safeParse(json);
    if (!head.success) throw bad();
    return { head: head.data, secret: body.slice(line + 1) };
  } finally { body.fill(0); }
}

export function siteLoginRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit, { logins, viewerOf }: { logins: SiteLogins | undefined; viewerOf: (req: Request) => string }): Route[] {
  const on = (id: string): SiteLogins => {
    if (!logins) throw new ApiError(501, "지원하지 않습니다", "unsupported");
    activeProject(store.requireDecision(id).projectId);
    return logins;
  };
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const none = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  const keyOf = (req: Request) => (req.headers.get("x-site-login-key") ?? "").slice(0, 64);
  const PATH = "/api/site-logins/:id";
  return [
    route("GET", PATH, async (req, url, [id]) => { strictQuery(url, []); return json(await on(id!).state(id!, viewerOf(req))); }),
    route("DELETE", PATH, async (_req, url, [id]) => { strictQuery(url, []); return json(await on(id!).stop(id!)); }),
    route("POST", `${PATH}/submit`, async (req, url, [id]) => {
      strictQuery(url, []);
      const service = on(id!), { head, secret } = await secretBody(req, SUBMIT);
      return json(await service.submit(id!, head, secret), 202);
    }),
    route("POST", `${PATH}/view`, async (req, url, [id]) => { strictQuery(url, []); return json(await on(id!).view(id!, await parseBody(req, VIEW), viewerOf(req))); }),
    route("GET", `${PATH}/frame`, async (req, url, [id]) => {
      strictQuery(url, ["after"]);
      const after = url.searchParams.get("after") ?? "0";
      if (!/^\d{1,9}$/.test(after)) throw bad();
      const frame = await on(id!).frame(id!, keyOf(req), viewerOf(req), Number(after));
      return frame ? json(frame) : none();
    }),
    route("POST", `${PATH}/input`, async (req, url, [id]) => { strictQuery(url, []); await on(id!).input(id!, keyOf(req), viewerOf(req), await parseBody(req, INPUT)); return none(); }),
    route("POST", `${PATH}/text`, async (req, url, [id]) => {
      strictQuery(url, []);
      const service = on(id!), { head, secret } = await secretBody(req, TEXT);
      await service.text(id!, keyOf(req), viewerOf(req), head, secret);
      return none();
    }),
    route("POST", `${PATH}/check`, async (req, url, [id]) => { strictQuery(url, []); const { sure } = await parseBody(req, z.strictObject({ sure: z.literal(true).optional() })); return json(await on(id!).check(id!, !!sure), 202); }),
    route("POST", `${PATH}/show`, async (_req, url, [id]) => { strictQuery(url, []); return json(await on(id!).show(id!)); }),
  ];
}

/** 0.5.0: 웹 일에 쓸 브라우저의 지금 모습과, IAMCEO 브라우저에 남은 로그인 지우기. 고르는 것은 PUT /api/settings 의 webBrowser 다. */
export function siteBrowserRoutes({ route, strictQuery }: RouteKit, port: { info(): WebBrowserInfo | undefined; clear(): Promise<WebBrowserInfo | undefined> }): Route[] {
  const json = (info: WebBrowserInfo | undefined) => { if (!info) throw new ApiError(501, "지원하지 않습니다", "unsupported"); return Response.json(info, { headers: { "cache-control": "no-store" } }); };
  return [
    route("GET", "/api/site-browser", (_req, url) => { strictQuery(url, []); return json(port.info()); }),
    route("DELETE", "/api/site-browser/logins", async (_req, url) => { strictQuery(url, []); return json(await port.clear()); }),
  ];
}
