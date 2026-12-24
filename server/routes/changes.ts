// 0.4.0(S4): 바뀐 파일 보기(GET /api/projects/:id/changes…)와 줄 의견 보내기(POST …/changes/review). 읽는 일은 server/changes.ts 가 한다. 명세는 0.4.0 의 2-4.
import { z } from "zod";
import type { ChangeScope, Message, ReviewReq } from "../../shared/types.ts";
import { isMergeScope, isTurnScope, type Changes } from "../changes.ts";
import type { ReviewLine } from "../review-notes.ts";
import { ApiError } from "../store.ts";
import { stripControls } from "../text.ts";
import type { Route, RouteKit } from "./kit.ts";

/** http.ts 가 실행기의 함수만 넘긴다. */
export interface ChangeRouteDeps {
  changes: Changes;
  /** 같은 글 id 로 함께 온 요청을 하나로 묶는다. */
  once<T>(key: string, run: () => Promise<T>): Promise<T>;
  sendReview?(projectId: string, req: ReviewReq, lines: ReviewLine[]): Promise<Message>;
  /** 끝내 실패한 글을 같은 id 로 다시 보낸다. */
  resend(projectId: string, existing: Message): Promise<Message>;
}

const SCOPES = ["open", "unpushed", "all", "last_merge"] as const;
const isScope = (value: string): value is ChangeScope => (SCOPES as readonly string[]).includes(value) || isMergeScope(value) || isTurnScope(value);
const ReviewSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  source: z.string().min(1).max(100),
  scope: z.string().refine(isScope),
  // 반영 카드의 key 에는 커밋 이름 둘이 들어 있다.
  key: z.string().min(1).max(300),
  to: z.string().min(1).max(100).optional(),
  note: z.string().max(4000).optional(),
  items: z.array(z.strictObject({ path: z.string().min(1).max(4096), side: z.enum(["old", "new"]), line: z.number().int().min(1), text: z.string().max(1000) })).min(1).max(30),
});

export function changeRoutes({ store, route, parseBody, strictQuery, activeProject }: RouteKit, { changes, once, sendReview, resend }: ChangeRouteDeps): Route[] {
  const invalid = () => new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
  const need = (url: URL, name: string): string => { const value = url.searchParams.get(name); if (!value) throw invalid(); return value; };
  const headers = { "Cache-Control": "no-store" };
  return [
    route("GET", "/api/projects/:id/changes", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json({ sources: await changes.sources(id!) }, { headers });
    }),
    route("GET", "/api/projects/:id/changes/:source", async (_req, url, [id, source]) => {
      strictQuery(url, ["scope"]);
      activeProject(id!);
      const scope = url.searchParams.get("scope");
      if (scope !== null && !isScope(scope)) throw invalid();
      return Response.json(await changes.set(id!, source!, scope ?? undefined), { headers });
    }),
    route("GET", "/api/projects/:id/changes/:source/file", async (_req, url, [id, source]) => {
      strictQuery(url, ["key", "path", "from"]);
      activeProject(id!);
      const from = url.searchParams.get("from") ?? "0";
      if (!/^\d{1,9}$/.test(from)) throw invalid();
      return Response.json(await changes.file(id!, source!, need(url, "key"), need(url, "path"), Number(from)), { headers });
    }),
    route("GET", "/api/projects/:id/changes/:source/blob", async (_req, url, [id, source]) => {
      strictQuery(url, ["key", "path", "side"]);
      activeProject(id!);
      const side = need(url, "side");
      if (side !== "old" && side !== "new") throw invalid();
      const { mime, bytes } = await changes.blob(id!, source!, need(url, "key"), need(url, "path"), side);
      return new Response(bytes, { headers: { ...headers, "Content-Type": mime, "X-Content-Type-Options": "nosniff" } });
    }),
    route("POST", "/api/projects/:id/changes/review", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, ReviewSchema);
      // 대표 글에 섞인 제어문자는 저장 전에 지운다. 빈 의견은 받지 않는다.
      const review: ReviewReq = { ...body, note: stripControls(body.note ?? "").trim() || undefined, items: body.items.map(item => ({ ...item, text: stripControls(item.text).trim() })) };
      if (review.items.some(item => !item.text)) throw new ApiError(400, "글이나 첨부가 필요합니다", "message_empty");
      return Response.json(await once(`message:${review.id}`, async () => {
        const existing = store.getMessage(review.id);
        if (existing) {
          if (existing.projectId !== id) throw new ApiError(409, "다른 프로젝트에서 쓴 메시지 id 입니다", "message_id_conflict");
          return existing.delivery === "failed" && existing.mine ? resend(id!, existing) : existing;
        }
        if (!sendReview) throw new ApiError(501, "없는 경로입니다", "route_not_found");
        return sendReview(id!, review, await changes.reviewLines(id!, review));
      }));
    }),
  ];
}
