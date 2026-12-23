// 실행되는 코드(bin·server·shared)가 부르는 바깥 꾸러미는 dependencies 에 있어야 한다.
// 개발용으로만 적으면 이 폴더의 시험은 모두 통과하는데 `bun install --production` 으로 깐 서버는 뜨지 않는다.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

test("실행되는 코드가 부르는 꾸러미는 모두 dependencies 에 있다", () => {
  const transpiler = new Bun.Transpiler({ loader: "ts" }), used = new Map<string, string>();
  for (const folder of ["bin", "server", "shared"]) {
    for (const file of new Bun.Glob("**/*.ts").scanSync({ cwd: join(root, folder) })) {
      // 타입만 부르는 줄은 실행할 때 없어지므로 세지 않는다. 첫 줄의 #! 는 Transpiler 가 읽지 못한다.
      const code = readFileSync(join(root, folder, file), "utf8").replace(/^#!.*/, "");
      for (const { path } of transpiler.scanImports(code)) {
        if (path.startsWith(".") || path.startsWith("/") || path === "bun" || path.startsWith("bun:") || isBuiltin(path)) continue;
        used.set(path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/"), `${folder}/${file}`);
      }
    }
  }
  const { dependencies = {} } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  expect(used.has("zod")).toBe(true);
  expect([...used].filter(([name]) => !Object.hasOwn(dependencies, name))).toEqual([]);
});
