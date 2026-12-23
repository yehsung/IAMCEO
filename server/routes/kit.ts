// http.ts 가 기능별 경로 파일(server/routes/*.ts)에 빌려 주는 것. 새 경로 파일은 `xxxRoutes(kit)` 하나를 내보내고 http.ts 의 apiRoutes 가 펼쳐 넣는다.
// 이 파일과 경로 파일은 orchestrator.ts 를 타입으로도 부르지 않는다. 실행기가 필요하면 http.ts 가 그 함수만 넘긴다.
import type { z } from "zod";
import type { Store } from "../store.ts";

export type RouteHandler = (req: Request, url: URL, params: string[]) => Response | Promise<Response>;
export interface Route { method: string; pattern: RegExp; handler: RouteHandler }

export interface RouteKit {
  store: Store;
  /** 경로의 `:이름` 은 영어 소문자만. params 는 나온 순서다. */
  route(method: string, path: string, handler: RouteHandler): Route;
  /** JSON 몸을 읽고 검사한다(틀리면 400 invalid_json·invalid_body). 몸은 z.strictObject 로 적는다. */
  parseBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>>;
  /** 적힌 것 말고 다른 조회 조건이 있거나 두 번 오면 400. */
  strictQuery(url: URL, allowed: string[]): void;
  /** 없거나 보관한 프로젝트면 404. */
  activeProject(id: string): void;
}
