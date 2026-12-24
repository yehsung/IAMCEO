// 0.4.0: 호환 게이트 견본(scripts/compat-decoders/samples/secretary-v040)을 진짜 서버로 다시 만든다.
// 비서 없이 쓰던 서버의 DB(지어낸 글, tests/old-server.ts)를 새 서버로 띄워 비서로 옮긴 뒤, 비서가 쓸 AI 에 로그인이 안 된 때의 응답을 0.2.13 앱 머리글로 받는다.
// 실행기는 없고(세션을 띄우지 않는다) AI 의 상태는 여기서 정한다. 기계 값(홈·저장소 경로)은 견본 값으로 바꾼다. manifest.json 은 손으로 고친다.
//   IAMCEO_TEST=1 bun scripts/compat-decoders/make-adopted-sample.ts
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startOpsRuntime } from "../../bin/iamceo.ts";
import { loadConfig, updateConfigFile } from "../../server/config.ts";
import { Orchestrator } from "../../server/orchestrator.ts";
import { APP_HEADERS, type Project } from "../../shared/types.ts";
import { fillOldServer, historicalDb } from "../../tests/old-server.ts";

if (process.env.IAMCEO_TEST !== "1") throw new Error("IAMCEO_TEST=1 을 넣고 돌린다(실제 AI CLI 를 부르지 않게)");
const OUT = join(import.meta.dir, "samples/secretary-v040");
const HEADERS = { Authorization: "Bearer sample-code", [APP_HEADERS.version]: "0.2.13", [APP_HEADERS.build]: "1", [APP_HEADERS.platform]: "ios", [APP_HEADERS.apiLevel]: "1" };
const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sample-")));
const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
updateConfigFile({ accessCode: "sample-code", hosts: ["127.0.0.1"], claudeBin: "/usr/bin/false", codexBin: "/usr/bin/false", geminiBin: "/usr/bin/false", keepAwake: false, pushRelay: false }, env);
const config = loadConfig(env);
const old = historicalDb(config.dbPath, 33);
fillOldServer(old);
old.query("UPDATE projects SET cwd = ?").run(home);
old.query("UPDATE members SET cwd = ?").run(home);
old.close();
// 직접 고친 총괄 규칙이 있던 사람: 안내 카드에 그 줄이 하나 더 붙는다.
mkdirSync(join(home, "roles"), { recursive: true });
writeFileSync(join(home, "roles", "conductor.md"), "직접 고친 총괄 규칙\n");

let orch!: Orchestrator;
const runtime = await startOpsRuntime(config, {
  maintenanceDelayMs: 2_000_000_000,
  client: { send: async () => ({ state: "unavailable" as const, reason: "sample" }), status: () => [], close() {} },
  createOrchestrator: (settings, store, overrides) => {
    orch = new Orchestrator({ ...overrides?.orchestrator, config: settings, store, runners: new Map() });
    orch.secretaryAiState = async cli => cli === "gemini" ? "ready" : cli === "claude" ? "login_needed" : "not_installed";
    return orch;
  },
});
try {
  const base = `http://127.0.0.1:${runtime.server.port}`, frames: { type: string; project?: Project }[] = [];
  const Socket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
  const socket = new Socket(`${base.replace("http:", "ws:")}/ws?v=2&lite=1`, { headers: HEADERS });
  socket.onmessage = event => { frames.push(JSON.parse(String(event.data))); };
  await new Promise<void>((done, fail) => { socket.onopen = () => done(); socket.onerror = () => fail(new Error("실시간 연결 실패")); });
  const until = async (label: string, ok: () => boolean) => { for (const end = Date.now() + 10_000; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`${label} 시간 초과`); };
  const setup = (id: string) => runtime.store.requireProject(id).secretary?.setup;
  orch.secretaryGate.tick();
  await until("AI 필요", () => setup("shop")?.state === "needs_ai");
  runtime.store.noteSecretaryChanged("shop");
  const frame = () => [...frames].reverse().find(f => f.type === "project" && f.project?.id === "shop" && f.project.secretary?.setup);
  await until("실시간 사건", () => !!frame());

  const scrub = (body: unknown): unknown => JSON.parse(JSON.stringify(body).replaceAll(home, "/Users/sample/.iamceo").replaceAll(process.execPath, "/Users/sample/.bun/bin/bun")
    .replaceAll(resolve(import.meta.dir, "../.."), "/Users/sample/iamceo").replaceAll(homedir(), "/Users/sample"));
  mkdirSync(OUT, { recursive: true });
  const save = (file: string, body: unknown) => writeFileSync(join(OUT, file), JSON.stringify(scrub(body), null, 1) + "\n");
  const get = async (path: string): Promise<unknown> => {
    const res = await fetch(base + path, { headers: HEADERS });
    if (res.status !== 200) throw new Error(`${path} → ${res.status} ${await res.text()}`);
    return res.json();
  };
  const bootstrap = await get("/api/bootstrap") as { secretaryIntro?: true; secretaryIntroLeadRules?: true };
  if (!bootstrap.secretaryIntro || !bootstrap.secretaryIntroLeadRules) throw new Error("안내 카드 칸이 없다");
  save("bootstrap.json", bootstrap);
  save("capabilities.json", await get("/api/capabilities"));
  save("sync-project.json", await get("/api/sync?projectId=shop&lite=1"));
  save("state.json", await get("/api/projects/shop/state?lite=1"));
  save("messages-page-project.json", await get("/api/projects/shop/messages/page?limit=200&scope=project"));
  save("ws-project-setup.json", frame());
  socket.close();
} finally {
  await runtime.stop();
  rmSync(home, { recursive: true, force: true });
}
console.log(`견본을 적었습니다: ${OUT}`);
process.exit(0);
