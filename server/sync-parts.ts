// 0.3.5: 프로젝트 상태 동기화(GET /api/sync)에서 바뀐 칸만 보낸다(capabilities.syncParts).
//
// 앱은 사건이 올 때마다 상태 묶음을 통째로 다시 읽었다(큰 프로젝트는 약 1.2MB, gzip 0.35MB). 대개는 직원 칸만 바뀐다.
// 새 앱은 머리글 X-IAMCEO-Sync-Parts 에 가진 칸의 지문을 적어 보내고, 서버는 지문이 같은 칸을 빼고 답한다.
//
// - 지문은 그 칸으로 실제 보내는 JSON 글자의 sha256 이다. 어떤 값이 바뀌면 지문을 고칠지 손으로 고르지 않으니, 칸 안에 새 값이 생겨도 빠지지 않는다.
//   서버를 다시 켜거나 사건 순번이 새로 시작해도, 답이 늦게 오거나 순서가 바뀌어도 '글자가 같으면 같은 칸'이라는 뜻은 변하지 않는다.
// - 답에는 늘 모든 칸의 지문(marks)과 뺀 칸의 이름(same)을 싣는다. 앱은 same 에도 없고 답에도 없는 칸을 찾으면 그 답을 버리고 전체를 다시 읽는다.
// - 머리글이 없으면(출시된 앱) 예전 답 그대로다. 읽지 못하는 머리글도 예전 답이다.
import { createHash } from "node:crypto";
import type { SyncSnapshot } from "../shared/types.ts";

export const SYNC_PARTS_HEADER = "X-IAMCEO-Sync-Parts";
const MAX_HEADER = 4096;
const MARK = /^[A-Za-z0-9_-]{22}$/;

interface Part { json: string; mark: string }
/** 한 번 만든 답의 재료. 같은 순번 안에서는 기기마다 가진 지문이 달라도 이것으로 만든다. */
export interface SyncPartsBuild { head: string; top: Map<string, Part>; state: Map<string, Part> | null }

export function syncMark(json: string): string {
  return createHash("sha256").update(json).digest("base64url").slice(0, 22);
}

/** 앱이 가진 칸의 지문. null 이면 예전 답을 준다. 빈 표면 전체를 지문과 함께 준다. */
export function readSyncMarks(header: string | null): Map<string, string> | null {
  if (header === null || header.length > MAX_HEADER) return null;
  const [version, list, ...rest] = header.trim().split(" ");
  if (version !== "1" || rest.length) return null;
  const marks = new Map<string, string>();
  for (const entry of list ? list.split(",") : []) {
    const at = entry.indexOf("=");
    // 읽지 못한 항목은 '갖고 있지 않은 칸'이다: 그 칸을 보내면 그만이다.
    if (at > 0 && MARK.test(entry.slice(at + 1))) marks.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return marks;
}

function parts(value: object): Map<string, Part> {
  const result = new Map<string, Part>();
  for (const [name, item] of Object.entries(value)) {
    const json = JSON.stringify(item) as string | undefined;
    if (json !== undefined) result.set(name, { json, mark: syncMark(json) });
  }
  return result;
}

/** bootstrap·revisions 와 state 의 칸마다 하나씩 나눈다. 그 밖(순번·상태·장애 표시)은 작고 늘 바뀔 수 있어 언제나 싣는다. */
export function buildSyncParts(body: Omit<SyncSnapshot, "state"> & { state: object | null }): SyncPartsBuild {
  const { state, bootstrap, revisions, ...head } = body;
  return { head: JSON.stringify(head).slice(1, -1), top: parts({ bootstrap, revisions }), state: state && parts(state) };
}

/** 앱이 같은 지문을 가진 칸을 빼고 답을 만든다. */
export function writeSyncParts(build: SyncPartsBuild, have: ReadonlyMap<string, string>): string {
  const marks: Record<string, string> = {}, same: string[] = [];
  const write = (group: Map<string, Part>, prefix: string): string[] => {
    const fields: string[] = [];
    for (const [name, part] of group) {
      const id = prefix + name;
      marks[id] = part.mark;
      if (have.get(id) === part.mark) same.push(id);
      else fields.push(`${JSON.stringify(name)}:${part.json}`);
    }
    return fields;
  };
  const top = write(build.top, "");
  const state = build.state ? `{${write(build.state, "state.").join(",")}}` : "null";
  return `{${[build.head, `"parts":${JSON.stringify({ marks, same })}`, ...top, `"state":${state}`].join(",")}}`;
}
