// 0.4.0: 프로젝트마다 고르는 새 기능(GET·PUT /api/projects/:id/flow)과 빌드 줄의 설정(GET·PUT /api/build-queue). 명세는 0.4.0 의 1-5.
import { z } from "zod";
import type { BuildQueueState, ProjectFlowResult } from "../../shared/types.ts";
import { buildQueueSetting, FlowRefused, projectFlows, PROVISIONAL_WAIT_MINUTES, saveBuildQueueSetting } from "../project-flow.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

const FlowSchema = z.strictObject({
  interject: z.boolean().optional(), provisional: z.boolean().optional(),
  provisionalWaitMinutes: z.number().int().min(PROVISIONAL_WAIT_MINUTES.min).max(PROVISIONAL_WAIT_MINUTES.max).optional(),
  checkpoints: z.boolean().optional(), github: z.boolean().optional(), programs: z.boolean().optional(),
  briefing: z.boolean().optional(), briefingTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(), suggestions: z.boolean().optional(),
});
const BuildQueueSchema = z.strictObject({ enabled: z.boolean().optional(), slots: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() });

export function flowRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit): Route[] {
  const flows = projectFlows(store);
  const result = (id: string) => Response.json({ flow: flows.get(id), project: store.requireProject(id) } satisfies ProjectFlowResult);
  // 줄(running·waiting)과 POST …/skip 은 빌드 줄 갈래가 채운다. 지금은 설정만 읽고 쓴다.
  const queue = () => Response.json({ ...buildQueueSetting(store), running: [], waiting: [] } satisfies BuildQueueState);
  return [
    route("GET", "/api/projects/:id/flow", (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return result(id!);
    }),
    route("PUT", "/api/projects/:id/flow", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, FlowSchema);
      try { await flows.set(id!, body); }
      catch (e) {
        if (e instanceof FlowRefused) throw new ApiError(e.code === "github_not_ready" ? 409 : 400, e.message, e.code);
        throw e;
      }
      return result(id!);
    }),
    route("GET", "/api/build-queue", (_req, url) => {
      strictQuery(url, []);
      return queue();
    }),
    route("PUT", "/api/build-queue", async (req, url) => {
      strictQuery(url, []);
      saveBuildQueueSetting(store, await parseBody(req, BuildQueueSchema));
      return queue();
    }),
  ];
}
