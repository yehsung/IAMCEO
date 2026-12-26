// 0.5.0: 이 DB 를 쓰는 서버의 빌드 줄을 꺼내는 곳. build-lane.ts 에서 떼어 둔다: 비서의 판 요약(secretary-conversation.ts → mac-facts.ts)이 줄을 보려고
// build-lane.ts 를 통째로 부르면 system-watch.ts·doctor.ts 를 거쳐 비서로 돌아오는 고리가 생기고, 불러오는 순서에 따라 서버가 켜지지 않는다(tests/import-order.test.ts).
import type { BuildLane } from "./build-lane.ts";
import type { Store } from "./store.ts";

const lanes = new WeakMap<Store["db"], BuildLane>();
/** orchestrator.ts 가 만들어 넣고 runs.ts·경로·mac-facts.ts 가 꺼내 쓴다. */
export function buildLane(store: Pick<Store, "db">): BuildLane | null { return lanes.get(store.db) ?? null; }
export function installBuildLane(store: Pick<Store, "db">, lane: BuildLane): BuildLane { lanes.set(store.db, lane); return lane; }
