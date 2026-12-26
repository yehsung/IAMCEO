// server/ 의 어느 모듈을 먼저 불러와도 서버가 켜지는가.
// 모듈이 서로 맞물려 불러오면(고리), 고리의 어느 모듈로 들어가느냐에 따라 아직 준비되지 않은 값을 읽어 "Cannot access … before initialization" 으로 죽는다.
// 고리 안의 순서는 처음 들어간 모듈 하나로 정해지고, 고리 밖의 모듈은 늘 제 것을 다 불러온 뒤에 돈다. 그래서 고리에 든 모듈만 하나씩
// 새 작업 스레드(모듈 기억이 따로다)의 첫 모듈로 실제로 불러와 보면 모든 모듈을 본 것과 같다. 하위 프로세스는 띄우지 않는다.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

setDefaultTimeout(120_000);
const ROOT = join(import.meta.dir, "..");

/** 모듈마다 켜질 때 바로 불러오는 모듈. 타입만 가져오는 줄과 import() 는 들지 않는다. */
function importGraph(): Map<string, string[]> {
  const transpiler = new Bun.Transpiler({ loader: "ts" }), graph = new Map<string, string[]>();
  for (const folder of ["bin", "server", "shared"]) {
    for (const file of readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
      const path = join(ROOT, folder, file);
      graph.set(path, transpiler.scanImports(readFileSync(path, "utf8").replace(/^#!.*/, ""))
        .filter(found => found.kind === "import-statement" && found.path.startsWith(".")).map(found => resolve(dirname(path), found.path)));
    }
  }
  return graph;
}

/** 제 자신으로 돌아오는 길이 있는 모듈. */
function inCycles(graph: Map<string, string[]>): string[] {
  return [...graph.keys()].filter(start => {
    const seen = new Set<string>(), left = [...graph.get(start)!];
    for (let next = left.pop(); next; next = left.pop()) {
      if (next === start) return true;
      if (!seen.has(next)) { seen.add(next); left.push(...graph.get(next) ?? []); }
    }
    return false;
  }).sort();
}

/** 새 스레드의 첫 모듈로 불러온다. 되면 null, 안 되면 까닭. */
async function loadFirst(path: string, home: string): Promise<string | null> {
  const worker = new Worker(join(import.meta.dir, "fixtures/load-first.ts"), { env: { ...process.env, IAMCEO_HOME: home } });
  try {
    return await new Promise((done, fail) => {
      worker.onmessage = event => done(event.data as string | null);
      worker.onerror = event => fail(new Error(`${relative(ROOT, path)}: ${event.message}`));
      worker.postMessage(path);
    });
  } finally { worker.terminate(); }
}

test("고리를 찾는 법: 맞물린 모듈만 고르고, 고리를 부르기만 하는 모듈은 빼며, 제 자신을 부르는 모듈도 고른다", () => {
  expect(inCycles(new Map([["a", ["b"]], ["b", ["c"]], ["c", ["b", "d"]], ["d", []], ["e", ["e"]]]))).toEqual(["b", "c", "e"]);
  const graph = importGraph();
  expect(graph.size).toBeGreaterThan(200);
  // 불러오는 줄을 정말 읽었는지(못 읽으면 고리가 없는 것으로 보여 아래 시험이 헛돈다).
  expect(graph.get(join(ROOT, "server/store.ts"))).toContain(join(ROOT, "server/db.ts"));
});

test("고리에 든 모듈은 어느 것을 먼저 불러와도 된다", async () => {
  const failed: Record<string, string> = {}, home = mkdtempSync(join(tmpdir(), "iamceo-load-"));
  for (const path of inCycles(importGraph())) {
    const reason = await loadFirst(path, home);
    if (reason) failed[relative(ROOT, path)] = reason;
  }
  expect(failed).toEqual({});
});
