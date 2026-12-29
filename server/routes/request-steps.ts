// 0.5.0: 비서 대화의 일 카드를 눌렀을 때 보이는 과정(server/request-steps.ts). 큰 마디와 잔 단계를 나눠 준다.
import type { OwnerRequest, RequestStepsResult, RequestWorkResult } from "../../shared/types.ts";
import type { RequestSteps } from "../request-steps.ts";
import { secretaryBook } from "../secretary-book.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

export function requestStepRoutes({ store, route, strictQuery }: RouteKit, steps: RequestSteps): Route[] {
  const requestOf = (id: string, rid: string): OwnerRequest => {
    store.requireProject(id);
    const request = secretaryBook(store).request(rid);
    if (request?.projectId !== id) throw new ApiError(404, "요청을 찾을 수 없습니다", "request_not_found");
    return request!;
  };
  return [
    route("GET", "/api/projects/:id/requests/:rid/steps", async (_req, url, [id, rid]) => {
      strictQuery(url, ["before"]);
      const page = await steps.list(requestOf(id!, rid!), url.searchParams.get("before"));
      if (!page) throw new ApiError(404, "그 단계를 찾을 수 없습니다", "request_step_not_found");
      return Response.json(page satisfies RequestStepsResult);
    }),
    route("GET", "/api/projects/:id/requests/:rid/steps/:step", async (_req, url, [id, rid, step]) => {
      strictQuery(url, ["from"]);
      const from = url.searchParams.get("from") ?? "0";
      if (!/^\d{1,7}$/.test(from)) throw new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
      const page = await steps.work(requestOf(id!, rid!), step!, Number(from));
      if (!page) throw new ApiError(404, "그 단계를 찾을 수 없습니다", "request_step_not_found");
      return Response.json(page satisfies RequestWorkResult);
    }),
  ];
}
