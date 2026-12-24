// 0.4.0: 대표에 대한 기억을 앱에서 보고 고치고 지우는 경로. 적는 것은 비서가 대표 말에서 한다.
import { z } from "zod";
import type { OwnerMemoryList, OwnerMemoryResult } from "../../shared/types.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { editOwnerMemory, listOwnerMemories, MEMORY_LIMIT, MemoryChanged, removeOwnerMemory } from "../owner-memory.ts";
import type { Route, RouteKit } from "./kit.ts";

// 50자와 비밀 값은 owner-memory.ts 가 본다(400 memory_too_long·memory_secret).
const PatchSchema = z.strictObject({ expectedRevision: z.number().int().min(1), text: z.string().trim().min(1).max(2_000) });

export function ownerMemoryRoutes({ store, route, parseBody, strictQuery }: RouteKit): Route[] {
  const result = (memory: OwnerMemoryResult["memory"]) => Response.json({ memory } satisfies OwnerMemoryResult);
  return [
    route("GET", "/api/owner/memories", (_req, url) => {
      strictQuery(url, []);
      return Response.json({ enabled: store.getSettings().ownerMemory !== false, limit: MEMORY_LIMIT, memories: listOwnerMemories(store) } satisfies OwnerMemoryList);
    }),
    route("PATCH", "/api/owner/memories/:id", async (req, url, [id]) => {
      strictQuery(url, []);
      const body = await parseBody(req, PatchSchema);
      try { return result(editOwnerMemory(store, id!, body)); }
      catch (e) {
        if (!(e instanceof MemoryChanged)) throw e;
        return Response.json({ error: ERROR_CODES.memory_changed.ko, code: "memory_changed", memory: e.memory }, { status: 409 });
      }
    }),
    route("DELETE", "/api/owner/memories/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      return result(removeOwnerMemory(store, id!));
    }),
  ];
}
