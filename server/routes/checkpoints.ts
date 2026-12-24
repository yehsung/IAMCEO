// 0.4.0(S6): 지난 지시 목록과 되돌리기·취소. 하는 일은 server/checkpoints.ts 에 있다. 명세는 0.4.0 의 2-6. 에이전트 도구는 만들지 않는다: 대표가 앱에서 누를 때만 한다.
import { z } from "zod";
import type { Checkpoints } from "../checkpoints.ts";
import type { Route, RouteKit } from "./kit.ts";

/** ref 와 임시 파일의 이름에 들어간다. */
const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export function checkpointRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit, checkpoints: Checkpoints | undefined): Route[] {
  if (!checkpoints) return [];
  const headers = { "Cache-Control": "no-store" };
  return [
    route("GET", "/api/members/:id/checkpoints", async (_req, url, [id]) => {
      strictQuery(url, []);
      const member = store.requireMember(id!);
      activeProject(member.projectId);
      return Response.json(await checkpoints.list(member), { headers });
    }),
    route("GET", "/api/checkpoints/:id/plan", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(checkpoints.projectOf("checkpoint", id!));
      return Response.json(await checkpoints.plan(id!), { headers });
    }),
    route("POST", "/api/checkpoints/:id/restore", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(checkpoints.projectOf("checkpoint", id!));
      return Response.json(await checkpoints.restore(id!, await parseBody(req, z.strictObject({ id: requestId, key: z.string().min(1).max(100) }))));
    }),
    route("POST", "/api/restores/:id/undo", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(checkpoints.projectOf("restore", id!));
      return Response.json(await checkpoints.undo(id!, await parseBody(req, z.strictObject({ id: requestId }))));
    }),
  ];
}
