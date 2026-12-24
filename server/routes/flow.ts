// 0.4.0: 프로젝트마다 고르는 새 기능(GET·PUT /api/projects/:id/flow). 명세는 0.4.0 의 1-5. 빌드 줄의 설정은 build-queue.ts 에 있다.
import { z } from "zod";
import type { ProjectFlowResult } from "../../shared/types.ts";
import { FlowRefused, projectFlows, PROVISIONAL_WAIT_MINUTES } from "../project-flow.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

const FlowSchema = z.strictObject({
  interject: z.boolean().optional(), provisional: z.boolean().optional(),
  provisionalWaitMinutes: z.number().int().min(PROVISIONAL_WAIT_MINUTES.min).max(PROVISIONAL_WAIT_MINUTES.max).optional(),
  checkpoints: z.boolean().optional(), github: z.boolean().optional(), programs: z.boolean().optional(),
  briefing: z.boolean().optional(), briefingTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(), suggestions: z.boolean().optional(), commitWithoutAsking: z.boolean().optional(),
});

export function flowRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit): Route[] {
  const flows = projectFlows(store);
  const result = (id: string) => Response.json({ flow: flows.get(id), project: store.requireProject(id) } satisfies ProjectFlowResult);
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
  ];
}
