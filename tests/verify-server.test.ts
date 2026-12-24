// 확인용 시험 서버(scripts/verify-server.ts --db): 배포 백업처럼 -shm 없이 파일만 있는 WAL DB 도 원본을 건드리지 않고 띄운다.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Store } from "../server/store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

test("verify-server --db: 파일만 복사해 온 WAL DB 를 띄우고, 원본과 임시 폴더를 그대로 둔다", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-verify-test-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const scratch = join(dir, "scratch"), alone = join(dir, "alone"), copy = join(alone, "iamceo.db");
  mkdirSync(scratch); mkdirSync(alone);
  const db = openDb(join(dir, "iamceo.db"));
  new Store(db, new Bus()).createProject({ name: "사본 프로젝트", cwd: dir });
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); // 파일 하나에 모두 담기게 한다
  db.close();
  copyFileSync(join(dir, "iamceo.db"), copy);
  const before = readFileSync(copy);
  expect([before[18], before[19]]).toEqual([2, 2]); // SQLite 머리의 읽기·쓰기 형식 번호: 2 = WAL

  const server = Bun.spawn([process.execPath, resolve(import.meta.dir, "../scripts/verify-server.ts"), "--db", copy], {
    env: { ...process.env, TMPDIR: scratch }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const errors = new Response(server.stderr).text();
  try {
    const reader = server.stdout.getReader(), decoder = new TextDecoder();
    let output = "", base: string | undefined;
    while (!(base = /^READY (\S+) .*\n/m.exec(output)?.[1])) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`서버가 뜨지 않았다: ${output}${await errors}`);
      output += decoder.decode(value, { stream: true });
    }
    const response = await fetch(`${base}/api/bootstrap`, { headers: { Authorization: "Bearer code" } });
    const { projects } = await response.json() as { projects: { name: string; cwd: string }[] };
    const project = projects.find((one) => one.name === "사본 프로젝트");
    expect(project).toBeDefined();
    expect(project!.cwd).not.toBe(dir); // 사본의 폴더는 임시 자리로 바뀐다
  } finally { server.kill("SIGTERM"); await server.exited; }
  expect(readFileSync(copy).equals(before)).toBe(true);
  expect(readdirSync(alone)).toEqual(["iamceo.db"]);
  expect(readdirSync(scratch)).toEqual([]);
}, 60_000);
