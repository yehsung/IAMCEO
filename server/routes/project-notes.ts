// 0.4.0: 이 프로젝트에서 알아 둘 것을 앱에서 보고 지우는 경로와, 비서 답의 근거(Message.sources)인 결정·요청 하나를 여는 경로.
// 글·결재·자료 하나를 읽는 경로는 전부터 있다(shared/v040.ts MESSAGE_SOURCE_PATHS).
import type { OwnerRequestResult, OwnerRuleResult, ProjectNoteList, ProjectNoteResult } from "../../shared/types.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { withItemCounts } from "../flows/text-checks.ts";
import { activeNotes, NOTE_LIMIT, noteRow, noteShape, removeProjectNote } from "../project-notes.ts";
import { ownerRule } from "../project-rules.ts";
import { secretaryBook } from "../secretary-book.ts";
import { ApiError } from "../store.ts";
import type { Route, RouteKit } from "./kit.ts";

export function projectNoteRoutes({ store, route, strictQuery, activeProject }: RouteKit): Route[] {
  return [
    route("GET", "/api/projects/:id/notes", (_req, url, [id]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      return Response.json({ limit: NOTE_LIMIT, notes: activeNotes(store, id!).map(noteShape) } satisfies ProjectNoteList);
    }),
    route("GET", "/api/projects/:id/notes/:note", (_req, url, [id, note]) => {
      strictQuery(url, []);
      const row = noteRow(store, id!, note!);
      if (!row || row.state === "removed") throw new ApiError(404, ERROR_CODES.memory_not_found.ko, "memory_not_found");
      return Response.json({ note: noteShape(row) } satisfies ProjectNoteResult);
    }),
    route("DELETE", "/api/projects/:id/notes/:note", (_req, url, [id, note]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json({ note: removeProjectNote(store, id!, note!) } satisfies ProjectNoteResult);
    }),
    route("GET", "/api/projects/:id/rules/:rule", (_req, url, [id, rule]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      const found = ownerRule(store, id!, rule!);
      if (!found) throw new ApiError(404, "결정 기록을 찾을 수 없습니다", "rule_not_found");
      return Response.json({ rule: found } satisfies OwnerRuleResult);
    }),
    route("GET", "/api/projects/:id/requests/:rid", (_req, url, [id, rid]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      const request = secretaryBook(store).request(rid!);
      if (request?.projectId !== id) throw new ApiError(404, "요청을 찾을 수 없습니다", "request_not_found");
      return Response.json({ request: withItemCounts(store, request!) } satisfies OwnerRequestResult);
    }),
  ];
}
