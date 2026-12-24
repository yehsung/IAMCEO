// 0.4.0: 예약을 보고, 켜고 끄고, 시각을 고치고, 지우는 앱의 경로. 새로 만드는 것은 비서에게 말해서 한다.
import { z } from "zod";
import type { Schedule, ScheduleList, ScheduleResult } from "../../shared/types.ts";
import { ScheduleRefused, schedules } from "../schedules.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

// 날짜·시각·요일이 맞는지는 schedules.ts 가 본다(400 schedule_time_invalid).
const PatchSchema = z.strictObject({
  expectedRevision: z.number().int().min(1),
  state: z.enum(["active", "paused"]).optional(),
  when: z.strictObject({
    repeat: z.enum(["once", "daily", "weekdays", "weekly", "monthly"]), date: z.string().max(20).optional(), weekdays: z.array(z.number()).max(7).optional(), monthDay: z.number().optional(), time: z.string().max(20),
  }).optional(),
}).refine(body => body.state !== undefined || body.when !== undefined);

export function scheduleRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit): Route[] {
  const book = schedules(store);
  const list = (items: ScheduleList["schedules"]) => Response.json({ schedules: items } satisfies ScheduleList);
  /** 고친 것과 비서에게 알리는 글을 한 거래에 쓴다. */
  const write = (change: () => { schedule: Schedule; changed: boolean; retimed?: boolean }): Response => {
    try {
      return Response.json(store.transaction(() => {
        const { schedule, changed, retimed } = change();
        if (changed) book.tellAppChange(schedule, !!retimed);
        return { schedule } satisfies ScheduleResult;
      }));
    } catch (e) {
      if (!(e instanceof ScheduleRefused)) throw e;
      if (e.schedule) return Response.json({ error: e.message, code: e.code, schedule: e.schedule }, { status: e.status });
      throw new ApiError(e.status, e.message, e.code);
    }
  };
  return [
    route("GET", "/api/projects/:id/schedules", (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return list(book.list(id!));
    }),
    route("GET", "/api/schedules", (_req, url) => {
      strictQuery(url, []);
      return list(book.listAll());
    }),
    route("PATCH", "/api/schedules/:id", async (req, url, [id]) => {
      strictQuery(url, []);
      const body = await parseBody(req, PatchSchema);
      return write(() => book.change(id!, body));
    }),
    route("DELETE", "/api/schedules/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      return write(() => book.remove(id!));
    }),
  ];
}
