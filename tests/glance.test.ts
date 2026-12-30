// 0.3.4 위젯의 한 묶음(server/glance.ts, GET /api/glance)과 토큰 등록(PUT·DELETE /api/glance/push).
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { glanceActivityState, type Glance } from "../shared/glance.ts";
import type { CliAccount, Decision, HostStatus, Member, Project, UsageLimitWindow } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { DeviceKeys } from "../server/devices.ts";
import { glanceLimits, glanceLine, summarizeWork } from "../server/glance.ts";
import { readUsageLimits } from "../server/usage.ts";
import { startServer, type RunningServer, type ServerContext } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import type { GlancePush } from "../server/push/glance-sender.ts";
import { PushStore } from "../server/push/store.ts";
import { Store } from "../server/store.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const at = (minute: number) => `2026-12-23T08:${String(minute).padStart(2, "0")}:00.000Z`;
const project = (id: string, extra: Partial<Project> = {}) => ({ id, name: `프로젝트 ${id}`, now: "", nowAt: null, ...extra }) as Project;
const member = (id: string, extra: Partial<Member> = {}) => ({ id, projectId: "p", name: `직원 ${id}`, status: "idle", subagents: 0, now: "", nowAt: null, lastActiveAt: null, blockedReason: null, ...extra }) as Member;
const decision = (id: string, extra: Partial<Decision> = {}) => ({ id, projectId: "p", memberId: null, who: "누구", title: `결재 ${id}`, status: "open", createdAt: at(0), ...extra }) as Decision;

describe("일 상태", () => {
  test("답할 것 → 막힘 → 일하는 중, 새것 먼저, 많아야 여섯. 수는 자르기 전 전부다", () => {
    const { work, waitingIds } = summarizeWork({ projects: [project("p")], decisions: [decision("d1", { createdAt: at(1) }), decision("d2", { createdAt: at(2) })], members: [
      member("w1", { status: "working", executionState: { startedAt: at(3), endedAt: null } as Member["executionState"] }),
      member("w2", { status: "working", executionState: { startedAt: at(5), endedAt: null } as Member["executionState"] }),
      member("w3", { status: "idle", subagents: 2 }), member("w4", { status: "working" }),
      member("e1", { status: "error", lastActiveAt: at(4) }), member("b1", { status: "blocked", blockedReason: "usage_limit", lastActiveAt: at(6) }),
      member("r1"), member("z1", { status: "asleep" }), member("o1", { status: "offline" })] });
    expect(work).toMatchObject({ working: 4, waiting: 2, blocked: 2, resting: 1 });
    expect(work.items.map(item => [item.id, item.state])).toEqual([["d2", "waiting"], ["d1", "waiting"], ["b1", "blocked"], ["e1", "blocked"], ["w2", "working"], ["w1", "working"]]);
    expect(waitingIds).toEqual(["d1", "d2"]);
  });

  test("같은 직원의 승인은 카드로 한 번만 센다. 카드가 없으면 승인 창 앞 직원을 센다", () => {
    const blocked = { status: "blocked" as const, blockedReason: "permission" as const };
    const card = decision("d1", { memberId: "a", kind: "tool_permission", title: "명령 실행: rm -rf ~/secret", toolPermission: { action: "명령 실행", target: "rm -rf ~/secret" } as Decision["toolPermission"] });
    const { work } = summarizeWork({ projects: [project("p")], decisions: [card], members: [member("a", blocked), member("b", { ...blocked, blockedReason: "selection", now: "고르기" })] });
    expect(work.waiting).toBe(2);
    expect(work.blocked).toBe(0);
    expect(work.items.map(item => [item.id, item.name, item.doing])).toEqual([["d1", "직원 a", "명령 실행"], ["b", "직원 b", "고르기"]]);
    expect(JSON.stringify(work)).not.toContain("rm -rf");
    // 알릴지 견주는 ID 는 승인 창이 카드로 바뀌어도, 카드가 여럿이어도 그 직원 하나다.
    const only = (decisions: Decision[], state: Partial<Member>) => summarizeWork({ projects: [project("p")], decisions, members: [member("a", state)] }).waitingIds;
    expect(only([], blocked)).toEqual(["member:a"]);
    expect(only([card], blocked)).toEqual(["member:a"]);
    expect(only([card, { ...card, id: "d9" }], { status: "working" })).toEqual(["member:a"]);
    expect(only([{ ...card, memberId: null }], {})).toEqual(["d1"]);
    // 승인 카드가 아닌 보통 결재를 낸 직원이 승인 창 앞이기도 하면 서로 다른 두 일이다.
    expect(summarizeWork({ projects: [project("p")], decisions: [decision("d2", { memberId: "a" })], members: [member("a", blocked)] }).work.waiting).toBe(2);
  });

  test("사이트 로그인은 요청한 팀장 대신 비서의 이름으로 보인다", () => {
    const card = decision("d1", { memberId: "a", who: "a", siteLogin: { domain: "example.kr" } as Decision["siteLogin"] });
    const shown = (members: Member[]) => summarizeWork({ projects: [project("p")], decisions: [card], members }).work.items.find(item => item.id === "d1")!.name;
    const lead = member("a", { status: "idle" });
    expect(shown([lead, member("s", { kind: "secretary", name: "아잉이", status: "idle" })])).toBe("아잉이");
    expect(shown([lead])).toBe("example.kr");
  });
  test("답할 것에 나온 직원은 막힘·일하는 중에 다시 싣지 않는다(수에는 든다)", () => {
    const { work } = summarizeWork({ projects: [project("p")], decisions: [decision("d1", { memberId: "a" }), decision("d2", { kind: "usage_limit", usageLimit: { cli: "claude", resetsAt: null, memberIds: ["b"], stillLimited: true } })],
      members: [member("a", { status: "working" }), member("b", { status: "blocked", blockedReason: "usage_limit" })] });
    expect(work).toMatchObject({ working: 1, waiting: 2, blocked: 1 });
    expect(work.items.map(item => item.id).sort()).toEqual(["d1", "d2"]);
  });

  test("지금 상황은 가장 최근에 움직인 프로젝트의 것이고, 비었으면 다음 것이다", () => {
    const projects = [project("p", { now: "옛 일", nowAt: at(1) }), project("q", { now: "새 일", nowAt: at(0) }), project("r", { nowAt: at(9) })];
    expect(summarizeWork({ projects, decisions: [], members: [member("a", { projectId: "q", lastActiveAt: at(5) })] }).work.headline).toBe("새 일");
    expect(summarizeWork({ projects, decisions: [], members: [] }).work.headline).toBe("옛 일");
    expect(summarizeWork({ projects: [project("p")], decisions: [], members: [] }).work.headline).toBeNull();
    // 보관한 프로젝트의 직원·결재는 세지 않는다(목록에 없는 프로젝트).
    expect(summarizeWork({ projects: [project("p")], decisions: [decision("d", { projectId: "gone" })], members: [member("a", { projectId: "gone", status: "working" })] }).work).toMatchObject({ working: 0, waiting: 0 });
  });
});

describe("시킨 일이 여럿일 때(0.5.1)", () => {
  const source = (working: string[], extra: Partial<Member>[] = []) => ({ projects: [project("p")], decisions: [] as Decision[],
    members: working.map((id, i) => member(id, { status: "working", now: `읽는 중 ${id}`, nowAt: at(9 - i), ...extra[i] })) });
  test("일하는 줄에는 시킨 일의 이름을 싣고, 모르면 지금 글 그대로다. 비밀값은 가린다", () => {
    const { work } = summarizeWork({ ...source(["a", "b"]), tasks: { left: 2, byMember: new Map([["a", "me@example.com 으로 보내기"]]), counted: new Map([["a", "t1"], ["b", "t2"]]) } });
    expect(work.items.map(item => item.doing)).toEqual([glanceLine("me@example.com 으로 보내기", 80), "읽는 중 b"]);
    expect(work.items[0]!.doing).not.toContain("example.com");
    expect("more" in work).toBe(false);
  });
  test("more 는 앞의 두 줄에 없는 남은 일이다. 시킨 일을 하는 줄만 빼고, 0 이면 싣지 않는다", () => {
    const more = (left: number, counted: string[], given = source(["a", "b", "c"]), same = false) => summarizeWork({ ...given, tasks: { left, byMember: new Map(), counted: new Map(counted.map(id => [id, same ? "t1" : `t-${id}`])) } }).work.more;
    expect([more(5, ["a", "b", "c"]), more(5, ["a", "c"]), more(5, []), more(2, ["a", "b"]), more(1, ["a", "b"]), more(0, [])]).toEqual([3, 4, 5, undefined, undefined, undefined]);
    // 두 직원이 한 일을 함께 하면 보이는 일은 하나다.
    expect([more(2, ["a", "b"], undefined, true), more(1, ["a", "b"], undefined, true)]).toEqual([1, undefined]);
    // 답할 것과 막힘 줄은 빼지 않는다.
    expect(more(3, ["a", "b"], { ...source(["a", "b"], [{ status: "blocked" }]), decisions: [decision("d1")] })).toBe(3);
  });
  test("하나만 시켰으면(tasks 없음) 예전과 같고, 실시간 표시에는 있을 때만 more 칸이 있다", () => {
    const { work } = summarizeWork(source(["a"]));
    expect(Object.keys(work)).toEqual(["working", "waiting", "blocked", "resting", "headline", "items"]);
    const glance = (extra: object): Glance => ({ observedAt: at(1), limits: [], work: { ...work, ...extra },
      host: { name: "Mac", cpuPct: null, memUsedBytes: null, memTotalBytes: 100, memPressure: null, diskFreeBytes: null, diskTotalBytes: null, battery: null } } as Glance);
    expect([glanceActivityState(glance({ more: 3 })).more, "more" in glanceActivityState(glance({}))]).toEqual([3, false]);
  });
});

describe("내보내는 글", () => {
  test("메일·경로·명령·비밀값·주소 속 열쇠를 싣지 않는다", () => {
    const cases: [string, string][] = [
      ["`bun test tests/a.ts` 를 돌리는 중", "… 를 돌리는 중"], ["`main` 에 합치는 중", "main 에 합치는 중"],
      ["/Users/hong/work/shop/src/a.ts 고치는 중", "a.ts 고치는 중"], ["/Users/hong 확인", "~ 확인"], ["server/http.ts 고침", "http.ts 고침"],
      ["읽기/쓰기/지우기 1/2", "읽기/쓰기/지우기 1/2"], ["owner@example.com 으로 보냄", "… 으로 보냄"],
      ["https://u:pw@api.example.com/v1?token=abc 확인", "api.example.com 확인"], ["## **배포** 준비\n둘째 줄", "배포 준비"],
    ];
    for (const [text, line] of cases) expect(glanceLine(text, 80)).toBe(line);
    const secret = glanceLine("TOKEN=abcdef123456 와 sk-abcdefghijklmnop1234 를 넣기", 80);
    for (const value of ["abcdef123456", "sk-abc"]) expect(secret).not.toContain(value);
    expect(glanceLine(null, 80)).toBe("");
  });
  test("JWT·key= 꼴·명령 줄·한글 메일·빈칸 든 경로도 싣지 않는다", () => {
    const cases: [string, string][] = [
      ["토큰 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-x 확인", "토큰 •••• 확인"],
      ["eyJhbGciOiJIUzI1NiJ9 를 넣음", "•••• 를 넣음"],
      ["key=abcd1234efgh 넣기", "key=•••• 넣기"], ["example.com/v1?key=abcd1234&x=1 확인", "example.com/v1?key=••••&x=1 확인"], ['"key": "ab12 cd34" 저장', '"key": "••••" 저장'],
      ["비밀번호: hunter2 로 바꿈", "비밀번호: •••• 로 바꿈"],
      ["$ git push origin main", ""], ["$ git push origin main\n배포 준비", "배포 준비"], ["- ❯ rm -rf build\n정리하는 중", "정리하는 중"], ["실행: $ git push origin main", "실행: …"],
      ["```\ngit push origin main\n```\n올리는 중", "올리는 중"],
      ["kim@회사.한국 으로 보냄", "… 으로 보냄"], ["김철수@example.com 확인", "… 확인"],
      ["/Users/kim/my app/비밀 폴더/a.ts 고치는 중", "a.ts 고치는 중"], ["~/my app/비밀 폴더/a.ts 고침", "a.ts 고침"], ["/Volumes/My Disk/비밀/a.ts 확인", "a.ts 확인"],
      ["/Users/kim/a.ts 와 /Users/kim/x y/b.ts 고침", "a.ts 와 b.ts 고침"],
      // 보통 글은 그대로 둔다.
      ["키: 방향키로 옮기기", "키: 방향키로 옮기기"], ["key: 이름 정하기", "key: 이름 정하기"], ["$100 결제 시험", "$100 결제 시험"], ["$ 20 할인 넣기", "$ 20 할인 넣기"], ["100% 끝남", "100% 끝남"], ["monkey 그림 고치기", "monkey 그림 고치기"],
    ];
    for (const [text, line] of cases) expect([text, glanceLine(text, 80)]).toEqual([text, line]);
  });
  test("띄어쓰기 없는 긴 글에서도 느려지지 않는다", () => {
    const started = performance.now();
    for (const text of ["가".repeat(2_000), "a.".repeat(1_000), "~/" + "a ".repeat(1_000), "key".repeat(660), "eyJ" + "abcdefgh.".repeat(220)]) glanceLine(text, 80);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
  test("길이는 글자 수로 자르고, 이모지를 반으로 가르지 않는다", () => {
    expect([...glanceLine("가".repeat(200), 120)]).toHaveLength(120);
    expect(glanceLine("일" + "🙂".repeat(100), 10)).toBe("일" + "🙂".repeat(8) + "…");
  });
});

describe("AI 계정 한도", () => {
  const NOW = Date.parse("2026-12-23T08:30:00.000Z"), seen = at(20);
  const limit = (provider: UsageLimitWindow["provider"], window: string, windowMinutes: number | null, usedPct: number, extra: Partial<UsageLimitWindow> = {}): UsageLimitWindow =>
    ({ provider, window, windowMinutes, usedPct, resetsAt: null, observedAt: seen, ...extra });
  const read = (limits: UsageLimitWindow[], accounts: HostStatus["accounts"] = []) => glanceLimits({ observedAt: new Date(NOW).toISOString(), limits, accounts });
  const shown = (usedPct: number, resetsAt: string | null = null) => ({ usedPct, resetsAt, observedAt: seen });

  test("창마다 가장 많이 쓴 것 하나(모델별 주간 포함), Claude → Codex → Gemini. 한 창만 있으면 다른 창은 null", () => {
    expect(read([limit("gemini", "gemini-weekly", null, 71), limit("gemini", "gemini-5h", null, 4.1234), limit("codex", "secondary", 10_080, 12), limit("codex", "primary", 300, 30),
      limit("claude", "seven_day", 10_080, 23), limit("claude", "seven_day_opus", 10_080, 64, { resetsAt: "2026-12-27T01:00:00.000Z" })])).toEqual([
      { cli: "claude", five: null, week: shown(64, "2026-12-27T01:00:00.000Z") }, { cli: "codex", five: shown(30), week: shown(12) }, { cli: "gemini", five: shown(4.1234), week: shown(71) }]);
    // 똑같이 썼으면 모델 이름이 없는 창이다.
    expect(read([limit("claude", "seven_day_opus", 10_080, 5, { resetsAt: at(50) }), limit("claude", "seven_day", 10_080, 5)])[0]!.week).toEqual(shown(5));
  });
  test("Gemini 의 다른 회사 모델 묶음·이름 모르는 묶음과, 길이를 모르는 창은 뺀다", () => {
    expect(read([limit("gemini", "3p-5h", null, 90), limit("gemini", "3p-weekly", null, 95), limit("gemini", "gemini-argon-wtu-weekly", null, 99), limit("gemini", "gemini-daily", null, 80),
      limit("codex", "primary", null, 40), limit("codex", "secondary", 1_440, 40)])).toEqual([]);
    expect(read([limit("gemini", "3p-weekly", null, 95), limit("gemini", "gemini-weekly", null, 7)])).toEqual([{ cli: "gemini", five: null, week: shown(7) }]);
  });
  test("로그인 안 됨으로 확인된 CLI 는 뺀다. 모르면 남긴다", () => {
    const limits = [limit("claude", "seven_day", 10_080, 1), limit("codex", "primary", 300, 2)];
    expect(read(limits, [{ cli: "claude", loggedIn: false, plan: null }, { cli: "codex", loggedIn: null, plan: null }]).map(one => one.cli)).toEqual(["codex"]);
  });
  test("초기화된 창은 지난 시각 그대로 싣는다(빼면 '없음'으로 보인다). 아직 지금 것인 창이 있으면 그것이 먼저다", () => {
    expect(read([limit("claude", "seven_day", 10_080, 90, { resetsAt: at(29) })])).toEqual([{ cli: "claude", five: null, week: shown(90, at(29)) }]);
    expect(read([limit("claude", "seven_day", 10_080, 90, { resetsAt: at(29) }), limit("claude", "seven_day_opus", 10_080, 3, { resetsAt: at(50) })])[0]!.week).toEqual(shown(3, at(50)));
  });
  test("초기화 시각을 모르면 창의 길이만큼 지났을 때 초기화된 것으로 싣는다", () => {
    const ago = (hours: number) => ({ observedAt: new Date(NOW - hours * 3_600_000).toISOString() });
    const old = ago(5.1), ended = new Date(Date.parse(old.observedAt) + 5 * 3_600_000).toISOString();
    expect(read([limit("codex", "primary", 300, 88, old)])).toEqual([{ cli: "codex", five: { usedPct: 88, resetsAt: ended, observedAt: old.observedAt }, week: null }]);
    // 쓰지 않은 Gemini 의 5시간 창은 0% 에 초기화 시각이 없다. 주간만 남지 않는다.
    expect(read([limit("gemini", "gemini-5h", null, 0, old), limit("gemini", "gemini-weekly", null, 100, { ...old, resetsAt: "2026-12-27T01:00:00.000Z" })])[0]).toMatchObject({ five: { resetsAt: ended }, week: { usedPct: 100 } });
    expect(read([limit("codex", "primary", 300, 88, ago(4.9)), limit("codex", "secondary", 10_080, 12, ago(60))])[0]).toMatchObject({ five: { usedPct: 88 }, week: { usedPct: 12 } });
  });
  test("3일 넘게 못 본 값은 아직 초기화되지 않은 창만 남긴다. 묵은 큰 값이 새 값을 가리지 않는다", () => {
    const day = 86_400_000, old = new Date(NOW - 3 * day - 1).toISOString(), edge = new Date(NOW - 3 * day).toISOString();
    expect(read([limit("claude", "seven_day", 10_080, 90, { observedAt: old })])).toEqual([]);
    expect(read([limit("claude", "seven_day", 10_080, 90, { observedAt: old, resetsAt: at(29) })])).toEqual([]);
    expect(read([limit("claude", "seven_day", 10_080, 90, { observedAt: edge })])).toHaveLength(1);
    // 다 써서 멈춘 AI 는 새 값이 오지 않는다. 초기화될 때까지 막혀 있다.
    expect(read([limit("gemini", "gemini-weekly", null, 100, { observedAt: old, resetsAt: at(50) })])).toEqual([{ cli: "gemini", five: null, week: { usedPct: 100, resetsAt: at(50), observedAt: old } }]);
    expect(read([limit("claude", "seven_day_opus", 10_080, 90, { observedAt: old }), limit("claude", "seven_day", 10_080, 3)])[0]!.week).toEqual(shown(3));
  });
});

test("content-state 고정 예: 앱의 Codable 과 같은 칸 이름, 시각은 유닉스 초 정수", () => {
  const glance: Glance = { observedAt: "2026-12-23T08:30:12.345Z",
    limits: [{ cli: "claude", five: null, week: { usedPct: 23, resetsAt: null, observedAt: "2026-12-23T08:29:00.000Z" } }],
    host: { name: "Mac-mini", cpuPct: 42.3, memUsedBytes: 71, memTotalBytes: 100, memPressure: "normal", diskFreeBytes: 32, diskTotalBytes: 494, battery: null },
    work: { working: 3, waiting: 1, blocked: 0, resting: 2, headline: "준비", items: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, name: "이름", project: "프로젝트", doing: "하는 일", state: "working" as const, since: i ? null : "2026-12-23T08:20:00.000Z" })) } };
  const state = glanceActivityState(glance);
  const item = { name: "이름", project: "프로젝트", doing: "하는 일", state: "working" };
  expect(JSON.parse(JSON.stringify(state))).toEqual({ observedAt: 1798014612, cpuPct: 42, memPct: 71, memPressure: "normal", diskFreeBytes: 32, diskTotalBytes: 494,
    working: 3, waiting: 1, blocked: 0, resting: 2, headline: "준비",
    items: [{ id: "m0", ...item, since: 1798014000 }, { id: "m1", ...item, since: null }, { id: "m2", ...item, since: null }] });
  expect(glanceActivityState({ ...glance, host: { ...glance.host, cpuPct: null, memUsedBytes: null, diskFreeBytes: null, diskTotalBytes: null } })).toMatchObject({ cpuPct: null, memPct: null, diskFreeBytes: null });
});

// ---- HTTP ----
const DEVICE = "0b6f3c1e-7d2a-4f5b-8e9c-1a2b3c4d5e6f";
async function boot(options: { sender?: boolean; environments?: string[]; ready?: () => boolean; accounts?: CliAccount[] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-glance-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "shared-code", hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), bus = new Bus(), store = new Store(openDb(config.dbPath), bus);
  const orch = new Proxy({}, { get: () => undefined }) as OrchestratorApi;
  const sent: GlancePush[] = [], commands: string[][] = [];
  const context: ServerContext = { config, store, bus, orch, detectHosts: () => [],
    push: { store: new PushStore(store.db), providers: () => [] },
    hostStatus: { run: async argv => { commands.push(argv); return null; }, sleep: async () => undefined, hostName: () => "Mac-mini.local", ...(options.accounts ? { accounts: () => options.accounts! } : {}) },
    ...(options.ready ? { daemon: () => ({ ready: options.ready!(), buildId: "b", version: "0" }) } : {}),
    ...(options.sender === false ? {} : { glanceSender: { available: environment => (options.environments ?? ["production"]).includes(environment),
      send: async push => { sent.push(push); return { state: "accepted", reason: "accepted" }; }, close: () => undefined } }) };
  let server: RunningServer = await startServer(context);
  while (server.port === 7878) { await server.stop(); server = await startServer(context); }
  cleanups.push(async () => { await server.stop(); store.db.close(); rmSync(home, { recursive: true, force: true }); });
  const call = async (method: string, path: string, body?: unknown, code: string | null = "shared-code") => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { ...(code ? { Authorization: `Bearer ${code}` } : {}), "Accept-Language": "en-US", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, body: await response.json() as any };
  };
  const rows = () => store.db.query<Record<string, unknown>, []>("SELECT device_id,kind,token,language,auth_device_id,activity_id FROM glance_subscriptions ORDER BY kind").all();
  return { call, store, sent, commands, rows, home };
}
const activity = (extra: Record<string, unknown> = {}) => ({ deviceId: DEVICE, kind: "activity", token: "AA01", environment: "production", activityId: "act-1", activityStartedAt: Math.floor(Date.now() / 1000) - 60, ...extra });

describe("GET /api/glance", () => {
  test("인증한 요청에만 no-store 로 준다. 계정·경로가 없고, capabilities 가 알린다", async () => {
    const f = await boot();
    const saved = f.store.createProject({ name: "예시", cwd: "/fixture/hidden-folder" });
    f.store.createDecision({ projectId: saved.id, who: "총괄", title: "색을 골라 주세요", detail: "", options: [] } as unknown as Parameters<Store["createDecision"]>[0]);
    expect((await f.call("GET", "/api/glance", undefined, null)).status).toBe(401);
    expect((await f.call("GET", "/api/glance?x=1")).status).toBe(400);
    const response = await f.call("GET", "/api/glance");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(response.body)).toEqual(["observedAt", "host", "work", "limits"]);
    expect(response.body.limits).toEqual([]);
    expect(Object.keys(response.body.host)).toEqual(["name", "cpuPct", "memUsedBytes", "memTotalBytes", "memPressure", "diskFreeBytes", "diskTotalBytes", "battery"]);
    expect(response.body.host.name).toBe("Mac-mini");
    expect(response.body.work).toMatchObject({ waiting: 1, items: [{ doing: "색을 골라 주세요", project: "예시", state: "waiting" }] });
    for (const hidden of ["hidden-folder", f.home, "shared-code"]) expect(JSON.stringify(response.body)).not.toContain(hidden);
    expect((await f.call("GET", "/api/capabilities")).body.capabilities).toMatchObject({ glance: true, glancePush: true });
  });
  test("한도는 서버가 모아 둔 값이다. 메일·요금제·조직은 싣지 않는다", async () => {
    const f = await boot({ accounts: [{ cli: "claude", installed: true, loggedIn: true, plan: "숨길-요금제", email: "owner@hidden.example", org: "숨길 조직" } as unknown as CliAccount] });
    const observedAt = new Date(Date.now() - 60_000).toISOString(), resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    f.store.db.query("INSERT INTO usage_limits (provider, window_id, window_minutes, used_pct, resets_at, observed_at) VALUES ('claude','seven_day',10080,23,?,?)").run(resetsAt, observedAt);
    const { body } = await f.call("GET", "/api/glance");
    expect(body.limits).toEqual([{ cli: "claude", five: null, week: { usedPct: 23, resetsAt, observedAt } }]);
    // 초기화가 지나도 위젯에는 남고, 다른 조회에서는 예전처럼 빠진다.
    const past = new Date(Date.now() - 1000).toISOString();
    f.store.db.query("UPDATE usage_limits SET resets_at=?").run(past);
    expect(readUsageLimits(f.store.db)).toEqual([]);
    expect((await f.call("GET", "/api/glance")).body.limits).toEqual([{ cli: "claude", five: null, week: { usedPct: 23, resetsAt: past, observedAt } }]);
    for (const hidden of ["숨길", "hidden.example"]) expect(JSON.stringify(body)).not.toContain(hidden);
  });
  test("서버가 상태를 되살리는 동안은 503", async () => {
    const f = await boot({ ready: () => false });
    expect(await f.call("GET", "/api/glance")).toMatchObject({ status: 503, body: { code: "STARTING" } });
  });
});

describe("PUT·DELETE /api/glance/push", () => {
  test("직접 보내지 못하는 서버는 glancePush false 이고 409. 환경마다 따로 본다", async () => {
    const relayOnly = await boot({ sender: false });
    expect((await relayOnly.call("GET", "/api/capabilities")).body.capabilities.glancePush).toBe(false);
    expect(await relayOnly.call("PUT", "/api/glance/push", activity())).toMatchObject({ status: 409, body: { code: "glance_push_unavailable" } });
    expect(await relayOnly.call("DELETE", `/api/glance/push?deviceId=${DEVICE}`)).toMatchObject({ status: 200, body: { removed: 0 } });
    const f = await boot();
    expect((await f.call("PUT", "/api/glance/push", activity({ environment: "sandbox" }))).status).toBe(409);
    expect(f.rows()).toEqual([]);
  });

  test("등록·바꾸기·해제. 토큰은 답과 오류에 되돌리지 않는다", async () => {
    const f = await boot();
    expect(await f.call("PUT", "/api/glance/push", activity())).toMatchObject({ status: 200, body: { state: "registered" } });
    expect((await f.call("PUT", "/api/glance/push", { deviceId: DEVICE.toUpperCase(), kind: "activity_start", token: "bb02", environment: "production" })).status).toBe(200);
    expect((await f.call("PUT", "/api/glance/push", { deviceId: DEVICE, kind: "widget", token: "cc03", environment: "production" })).status).toBe(200);
    expect(f.rows()).toEqual([
      { device_id: DEVICE, kind: "activity", token: "aa01", language: "en", auth_device_id: null, activity_id: "act-1" },
      { device_id: DEVICE, kind: "activity_start", token: "bb02", language: "en", auth_device_id: null, activity_id: null },
      { device_id: DEVICE, kind: "widget", token: "cc03", language: "en", auth_device_id: null, activity_id: null }]);
    expect((await f.call("PUT", "/api/glance/push", activity({ token: "aa99" }))).status).toBe(200);
    expect(f.rows()[0]!.token).toBe("aa99");
    // 더 옛 활동의 늦은 토큰은 받지 않는다.
    expect((await f.call("PUT", "/api/glance/push", activity({ activityId: "act-0", activityStartedAt: Math.floor(Date.now() / 1000) - 4000 }))).body).toEqual({ state: "superseded" });
    for (const bad of [{ token: "zz-secret-token" }, { activityId: undefined }, { activityStartedAt: "now" }, { kind: "widget" }, { kind: "other" }, { deviceId: "x" }, { extra: 1 }]) {
      const response = await f.call("PUT", "/api/glance/push", activity(bad));
      expect(response).toMatchObject({ status: 400, body: { code: "invalid_body" } });
      expect(JSON.stringify(response.body)).not.toContain("zz-secret-token");
    }
    expect((await f.call("DELETE", `/api/glance/push?deviceId=${DEVICE}&kind=activity&activityId=other`)).body).toEqual({ ok: true, removed: 0 });
    expect((await f.call("DELETE", `/api/glance/push?deviceId=${DEVICE}&kind=live`)).body).toEqual({ ok: true, removed: 2 });
    expect(f.rows().map(row => row.kind)).toEqual(["widget"]);
    expect((await f.call("DELETE", `/api/glance/push?deviceId=${DEVICE}`)).body).toEqual({ ok: true, removed: 1 });
    expect((await f.call("DELETE", "/api/glance/push")).status).toBe(400);
    expect((await f.call("PUT", "/api/glance/push", activity(), null)).status).toBe(401);
  });

  test("끊긴 기기의 등록은 바로 지우고 떠 있던 활동을 내용 없이 끝낸다. 남의 등록은 그대로다", async () => {
    const f = await boot(), keys = new DeviceKeys(f.store.db);
    const phone = keys.issue({ name: "폰", address: null, platform: "ios" })!;
    f.store.createProject({ name: "숨길 이름", cwd: "/fixture" });
    expect((await f.call("PUT", "/api/glance/push", activity(), phone.key)).status).toBe(200);
    const other = "1b6f3c1e-7d2a-4f5b-8e9c-1a2b3c4d5e6f";
    await f.call("PUT", "/api/glance/push", { deviceId: other, kind: "widget", token: "dd04", environment: "production" });
    expect((await f.call("DELETE", `/api/devices/${phone.id}`)).status).toBe(200);
    expect(f.rows().map(row => row.device_id)).toEqual([other]);
    for (let i = 0; i < 100 && !f.sent.length; i++) await Bun.sleep(10);
    expect(f.sent).toHaveLength(1);
    const { aps } = JSON.parse(f.sent[0]!.body);
    expect(aps).toMatchObject({ event: "end", "content-state": { headline: null, items: [], working: 0 } });
    // 공용 접속 코드를 바꾸면 그 코드로 올린 것도 지운다.
    expect((await f.call("POST", "/api/auth/rotate")).status).toBe(200);
    expect(f.rows()).toEqual([]);
  });
});

test("등록 표는 판 번호를 올리지 않고 더한다(이전 판 서버가 같은 DB 를 연다)", () => {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-glance-db-")), path = join(dir, "a.db");
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  openDb(path).close();
  const old = new Database(path);
  old.exec("DROP TABLE glance_subscriptions");
  old.close();
  const db = openDb(path);
  expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
  expect(db.query("SELECT COUNT(*) AS n FROM glance_subscriptions").get()).toEqual({ n: 0 });
  db.close();
});
