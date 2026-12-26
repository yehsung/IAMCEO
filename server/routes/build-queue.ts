// 0.4.0(S3): 빌드 줄. 앱의 GET·PUT /api/build-queue, POST /api/build-queue/:ticket/skip 과 팀장 훅의 /agent/build-slot. 명세는 0.4.0 의 2-3.
import { z } from "zod";
import type { BuildQueueState, BuildTicket, Member } from "../../shared/types.ts";
import { buildLane } from "../build-lane.ts";
import { buildQueueSetting, saveBuildQueueSetting } from "../project-flow.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { ApiError, type Store } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

const SettingSchema = z.strictObject({ enabled: z.boolean().optional(), slots: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), auto: z.boolean().optional() });
const SlotSchema = z.strictObject({ command: z.string().min(1).max(1_000_000), cwd: z.string().min(1).max(4096), toolUseId: z.string().min(1).max(128), background: z.boolean(), subagent: z.boolean().optional() });
const WaitSchema = z.strictObject({ ticket: z.string().min(1).max(64) });

export function buildQueueRoutes({ store, route, parseBody, strictQuery }: RouteKit): Route[] {
  // auto 는 늘 싣는다: 앱이 '자동'을 아는 서버인지 이 칸으로 가른다.
  const queue = () => Response.json({ auto: false, ...(buildLane(store)?.state() ?? { ...buildQueueSetting(store), running: [], waiting: [] }) } satisfies BuildQueueState);
  return [
    route("GET", "/api/build-queue", (_req, url) => {
      strictQuery(url, []);
      return queue();
    }),
    route("PUT", "/api/build-queue", async (req, url) => {
      strictQuery(url, []);
      saveBuildQueueSetting(store, await parseBody(req, SettingSchema));
      buildLane(store)?.changed();
      return queue();
    }),
    route("POST", "/api/build-queue/:ticket/skip", (_req, url, [ticket]) => {
      strictQuery(url, []);
      const lane = buildLane(store);
      if (!lane) throw new ApiError(409, ERROR_CODES.build_queue_off.ko, "build_queue_off");
      return Response.json({ auto: false, ...lane.skip(ticket!) } satisfies BuildQueueState);
    }),
  ];
}

/** 팀장의 CLI 가 묻는 길(http.ts agentRoutes). 줄이 없으면 pass: 명령은 그대로 돈다. */
export function agentBuildRoutes(store: Store, member: Member, { route, parseBody, strictQuery }: Pick<RouteKit, "route" | "parseBody" | "strictQuery">): Route[] {
  return [
    route("POST", "/agent/build-slot", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, SlotSchema);
      return Response.json(buildLane(store)?.request(member, body) ?? { state: "pass" } satisfies BuildTicket);
    }),
    route("POST", "/agent/build-slot/wait", async (req, url) => {
      strictQuery(url, []);
      const { ticket } = await parseBody(req, WaitSchema);
      return Response.json(await buildLane(store)?.wait(member, ticket, req.signal) ?? { state: "pass" } satisfies BuildTicket);
    }),
  ];
}
