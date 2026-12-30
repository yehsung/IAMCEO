// 0.4.0 의 새 기능은 켜진 것이 기본이다(server/project-flow.ts V040_READY). 기능이 없는 서버를 보는 시험만 여기서 잠깐 끈다.
import { afterEach } from "bun:test";
import { V040_READY } from "../../server/project-flow.ts";
import { waitsReady } from "../../server/waits.ts";

export type Capability = keyof typeof V040_READY;
const ready = V040_READY as Record<Capability, boolean>, shipped = { ...V040_READY };

/** 능력 값을 바꿀 수 있는 표. 시험 파일 맨 위에서 한 번 부르면 시험이 끝날 때마다 내보낼 값으로 되돌린다. */
export function capabilities(): Record<Capability, boolean> {
  afterEach(() => { Object.assign(ready, shipped); });
  return ready;
}

/** 0.4.0 의 프로젝트 기능이 하나도 없는 서버처럼 일하고 되돌린다. 대표를 부르는 이름(ownerAddress)은 설정에서 바꾸기 전에는 아무것도 바꾸지 않아 그대로 둔다. */
export const withoutNewFeatures = <T>(work: () => T): T => without((Object.keys(shipped) as Capability[]).filter(key => key !== "ownerAddress"), () => withoutWaits(work));
/** 0.5.1 의 적어 둔 기다림(server/waits.ts)이 없는 서버처럼 일하고 되돌린다. */
function withoutWaits<T>(work: () => T): T {
  const before = { ...waitsReady }, back = () => { Object.assign(waitsReady, before); };
  Object.assign(waitsReady, { saved: false, stalled: false });
  let result: T;
  try { result = work(); } catch (error) { back(); throw error; }
  if (result instanceof Promise) return result.finally(back) as T;
  back();
  return result;
}
/** 이 기능들이 없는 서버처럼 일하고 되돌린다. */
export function without<T>(keys: readonly Capability[], work: () => T): T {
  const before = { ...ready }, back = () => { Object.assign(ready, before); };
  for (const key of keys) ready[key] = false;
  let result: T;
  try { result = work(); } catch (error) { back(); throw error; }
  if (result instanceof Promise) return result.finally(back) as T;
  back();
  return result;
}
