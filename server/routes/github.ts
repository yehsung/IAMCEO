// 0.5.0: 이 Mac 의 GitHub 로그인(/api/github/login)도 여기다. 대표의 앱만 부른다: 직원 토큰은 http.ts 가 403 으로 막는다.
// 0.4.0(S7): GitHub 연결의 상태·이슈·리뷰 의견·맞추기. 올리기와 PR 은 여기 없다: 대표가 결재 카드를 눌러야만 한다. 명세는 0.4.0 의 1-5·2-7.
import { z } from "zod";
import type { GitHubSyncResult, Message } from "../../shared/types.ts";
import type { GitHubLink } from "../github-link.ts";
import { ApiError } from "../store.ts";
import { stripControls } from "../text.ts";
import type { Route, RouteKit } from "./kit.ts";

export interface GitHubRouteDeps {
  github: GitHubLink | undefined;
  once<T>(key: string, run: () => Promise<T>): Promise<T>;
  resend(projectId: string, existing: Message): Promise<Message>;
}
const ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), NOTE = z.string().max(4_000).optional();

export function githubRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit, { github, once, resend }: GitHubRouteDeps): Route[] {
  const link = () => { if (!github) throw new ApiError(501, "없는 경로입니다", "route_not_found"); return github; };
  const headers = { "Cache-Control": "no-store" }, note = (text: string | undefined) => stripControls(text ?? "").trim();
  /** 같은 글 id 로 두 번 보내지 않는다. */
  const send = (projectId: string, id: string, work: () => Promise<Message>) => once(`message:${id}`, async () => {
    const existing = store.getMessage(id);
    if (!existing) return work();
    if (existing.projectId !== projectId) throw new ApiError(409, "다른 프로젝트에서 쓴 메시지 id 입니다", "message_id_conflict");
    return existing.delivery === "failed" && existing.mine ? resend(projectId, existing) : existing;
  });
  return [
    // 0.5.0: 답에는 기기 코드가 들어 있다(waiting 일 때만). 저장하지 않는다.
    route("POST", "/api/github/login", async (_req, url) => { strictQuery(url, []); return Response.json(link().connect.start(), { headers }); }),
    route("GET", "/api/github/login", async (_req, url) => { strictQuery(url, []); return Response.json(link().connect.state(), { headers }); }),
    route("DELETE", "/api/github/login", async (_req, url) => { strictQuery(url, []); return Response.json(await link().connect.cancel(), { headers }); }),
    route("GET", "/api/projects/:id/github", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json(await link().status(id!), { headers });
    }),
    route("GET", "/api/projects/:id/github/issues", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json({ issues: await link().issues(id!) }, { headers });
    }),
    route("POST", "/api/projects/:id/github/issues/:number/assign", async (req, url, [id, number]) => {
      strictQuery(url, []);
      activeProject(id!);
      if (!/^[1-9]\d{0,8}$/.test(number!)) throw new ApiError(404, "없는 항목입니다", "not_found");
      const body = await parseBody(req, z.strictObject({ id: ID, note: NOTE }));
      return Response.json(await send(id!, body.id, () => link().assignIssue(id!, Number(number), { id: body.id, note: note(body.note) })));
    }),
    route("GET", "/api/projects/:id/github/targets/:target/threads", async (_req, url, [id, target]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json({ threads: await link().threads(id!, target!) }, { headers });
    }),
    route("POST", "/api/projects/:id/github/targets/:target/threads/assign", async (req, url, [id, target]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({ id: ID, threads: z.array(z.string().min(1).max(200)).min(1).max(30), note: NOTE }));
      return Response.json(await send(id!, body.id, () => link().assignThreads(id!, target!, { id: body.id, threads: body.threads, note: note(body.note) })));
    }),
    route("POST", "/api/projects/:id/github/targets/:target/sync-base", async (_req, url, [id, target]) => {
      strictQuery(url, []);
      activeProject(id!);
      const result = await once(`github-sync:${target}`, () => link().syncBase(id!, target!));
      return Response.json({ ...result, status: await link().status(id!) } satisfies GitHubSyncResult);
    }),
  ];
}
