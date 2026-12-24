// 0.4.0(S8·S9·S10): 팀이 남긴 프로그램(/api/host/leftovers), 켜 둔 프로그램(/api/projects/:id/runs, /api/runs/:id/…), 미리 보기 표(/api/runs/:id/preview). 명세는 0.4.0 의 2-8~2-10.
// 명령을 받는 경로는 없다: 대표의 '켜기'는 팀장이 저장한 명령만 켠다(접속 열쇠가 새도 임의의 명령을 돌리지 못한다).
import { z } from "zod";
import type { ProgramRunList } from "../../shared/types.ts";
import type { Leftovers } from "../leftovers.ts";
import type { PreviewDoor } from "../preview-proxy.ts";
import { RUN_LIMITS, type ProgramRuns } from "../runs.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

export interface ProgramRouteDeps {
  runs: ProgramRuns;
  leftovers: Leftovers;
  preview: PreviewDoor;
  /** 요청이 끝날 때까지 자격이 그대로인가. */
  stillAuthorized: (req: Request) => boolean;
  /** 기기 열쇠로 온 요청이면 그 기기. */
  deviceOf: (req: Request) => string | undefined;
}

export function programRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit, { runs, leftovers, preview, stillAuthorized, deviceOf }: ProgramRouteDeps): Route[] {
  /** 보관한 프로젝트의 것은 없는 것으로 답한다. */
  const run = async (id: string) => { const found = await runs.get(id); activeProject(found.projectId); return found; };
  return [
    route("GET", "/api/host/leftovers", async (_req, url) => {
      strictQuery(url, []);
      return Response.json(await leftovers.list());
    }),
    route("POST", "/api/host/leftovers/stop", async (req, url) => {
      strictQuery(url, []);
      const { ids } = await parseBody(req, z.strictObject({ ids: z.array(z.string().min(1).max(64)).min(1).max(200) }));
      return Response.json(await leftovers.stop(ids));
    }),
    route("GET", "/api/projects/:id/runs", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json({ runs: await runs.list(id!) } satisfies ProgramRunList);
    }),
    route("GET", "/api/runs/:id/logs", async (_req, url, [id]) => {
      strictQuery(url, ["lines"]);
      const lines = url.searchParams.get("lines");
      if (lines !== null && (!/^\d{1,3}$/.test(lines) || Number(lines) < 1 || Number(lines) > RUN_LIMITS.linesMax)) throw new ApiError(400, "조회 개수가 올바르지 않습니다", "invalid_limit");
      await run(id!);
      return Response.json(await runs.logs(id!, lines === null ? undefined : Number(lines)));
    }),
    route("POST", "/api/runs/:id/start", async (_req, url, [id]) => {
      strictQuery(url, []);
      await run(id!);
      return Response.json(await runs.startSaved(id!));
    }),
    route("POST", "/api/runs/:id/stop", async (_req, url, [id]) => {
      strictQuery(url, []);
      await run(id!);
      return Response.json(await runs.stop(id!, "owner"));
    }),
    route("POST", "/api/runs/:id/preview", async (req, url, [id]) => {
      strictQuery(url, []);
      const found = await run(id!);
      return Response.json(await preview.issue(found.id, deviceOf(req), url.hostname, () => stillAuthorized(req) && !!store.getProject(found.projectId)));
    }),
  ];
}
