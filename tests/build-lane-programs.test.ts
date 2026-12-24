/** 0.4.0(S3·S9): 켜 둔 프로그램의 명령이 무거운 빌드면 같은 줄에 선다. 셸이 스스로 기다려 다른 프로그램을 붙잡지 않는다. */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BuildLane, installBuildLane } from "../server/build-lane.ts";
import { saveBuildQueueSetting } from "../server/project-flow.ts";
import { cleanup, fixture, readyFor, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();

test("차례가 될 때까지 켜는 중으로 있다가 앞의 빌드가 끝나면 시작하고, 끄면 자리를 놓는다", async () => {
  const f = await fixture();
  readyFor("buildQueue");
  saveBuildQueueSetting(f.store, { enabled: true });
  const lane = installBuildLane(f.store, new BuildLane({ store: f.store, runDir: join(f.home, "run"), freeBytes: () => null, ownerTurn: () => false, readyNow: () => false, resumed: () => {}, limits: { sweepMs: 100 } }));
  cleanup(() => lane.close());
  const other = f.store.createMember({ projectId: f.project.id, handle: "ios", name: "앱 담당", kind: "worker", cwd: f.work });
  writeFileSync(join(f.work, "gradlew"), "#!/bin/sh\ntouch started\nexec sleep 60\n"); chmodSync(join(f.work, "gradlew"), 0o755);
  const first = lane.request(other, { command: "swift build", cwd: f.work, toolUseId: "t", background: false }) as { ticket: string };
  // 켜기는 기다리지 않고 돌아온다.
  const { run } = await f.runs.start(f.worker, { name: "droid", command: "./gradlew assembleDebug", screen: false });
  expect(run.state).toBe("starting");
  expect(lane.state().waiting).toMatchObject([{ memberId: f.worker.id }]);
  expect((await f.runs.start(f.worker, { name: "light", command: "sleep 60", screen: false })).run.state).toBe("running");
  await f.runs.sweep();
  expect((await f.runs.get(run.id)).state).toBe("starting");
  expect(existsSync(join(f.work, "started"))).toBe(false);
  lane.release(first.ticket);
  await until(() => existsSync(join(f.work, "started")), "빌드 시작");
  await until(async () => { await f.runs.sweep(); return (await f.runs.get(run.id)).state === "running"; }, "켜짐");
  await until(() => lane.state().running.some(one => one.memberId === f.worker.id), "자리");
  await f.runs.stop(run.id, "owner");
  expect(lane.state()).toMatchObject({ running: [], waiting: [] });
}, 60_000);
