// 0.3.5: IAMCEO 가 띄우는 Claude 세션에 넘기는 설정(출력 크기·이름만 싣는 스킬·PM 의 다른 세션 글 거절).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH_OUTPUT_MAX_CHARS, claudeSessionSettings, NAME_ONLY_SKILLS } from "../server/claude-session-settings.ts";
import { serverDoctorFacts } from "../server/doctor.ts";
import { pendingRuleNotices } from "../server/project-rules.ts";
import { builtInRole } from "../server/roles.ts";
import type { AppliedConfig } from "../server/store.ts";
import { secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function folder(file?: string, value?: unknown): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-claude-settings-")));
  dirs.push(dir);
  if (file) { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), typeof value === "string" ? value : JSON.stringify(value)); }
  return dir;
}
const LOCAL = join(".claude", "settings.local.json");

describe("claudeSessionSettings", () => {
  test("출력 크기와 이름만 싣는 스킬을 넘긴다. 다른 세션의 글은 PM 일 때만 거절하고 hold 는 쓰지 않는다", () => {
    const plain = claudeSessionSettings({ claudeHome: folder(), projectDirs: [folder()], refusePeers: false });
    expect(plain.bashOutputMaxChars).toBe(16_000);
    expect(Object.keys(plain.skillOverrides!)).toEqual([...NAME_ONLY_SKILLS]);
    expect(new Set(Object.values(plain.skillOverrides!))).toEqual(new Set(["name-only"]));
    expect(plain).not.toHaveProperty("crossSessionInbound");
    expect(claudeSessionSettings({ claudeHome: folder(), projectDirs: [], refusePeers: true }).crossSessionInbound).toBe("refuse");
    // CLI 가 받는 범위(4천~12만 8천) 안이다.
    expect(BASH_OUTPUT_MAX_CHARS).toBeGreaterThanOrEqual(4_000);
    // 'AI 가 스스로 부르지 말라'는 말이 설명에만 있는 스킬은 설명을 빼지 않는다.
    expect(NAME_ONLY_SKILLS).not.toContain("ship");
    expect(NAME_ONLY_SKILLS).not.toContain("steward");
  });

  test("대표나 프로젝트가 정한 값은 덮지 않는다(꺼 둔 스킬을 다시 켜지 않는다). 읽지 못하는 설정 파일은 없는 것으로 본다", () => {
    const claudeHome = folder("settings.json", { skillOverrides: { loop: "off" } });
    const project = folder(LOCAL, { skillOverrides: { simplify: "on" }, bashOutputMaxChars: 50_000 });
    const got = claudeSessionSettings({ claudeHome, projectDirs: [folder(), project], refusePeers: false });
    expect(got.skillOverrides).not.toHaveProperty("loop");
    expect(got.skillOverrides).not.toHaveProperty("simplify");
    expect(got.skillOverrides).toHaveProperty("init", "name-only");
    expect(got).not.toHaveProperty("bashOutputMaxChars");
    expect(claudeSessionSettings({ claudeHome: folder("settings.json", "{broken"), projectDirs: [], refusePeers: false }).bashOutputMaxChars).toBe(16_000);
  });
});

test("같은 이름으로 직접 만든 스킬은 설명째 싣는다: 대표의 것, 프로젝트의 것, 저장소 맨 위의 것, 명령 파일. 설정의 env 로 정한 출력 크기도 그대로 둔다", () => {
  const claudeHome = folder(join("skills", "init", "SKILL.md"), "---\nname: init\n---\n");
  const repo = folder(join(".claude", "skills", "run", "SKILL.md"), "---\nname: run\n---\n");
  mkdirSync(join(repo, ".git")); mkdirSync(join(repo, "apps", "web", ".claude", "commands"), { recursive: true });
  writeFileSync(join(repo, "apps", "web", ".claude", "commands", "loop.md"), "돌리기\n");
  mkdirSync(join(repo, ".claude", "skills", "simplify")); // SKILL.md 가 없으면 스킬이 아니다
  const got = claudeSessionSettings({ claudeHome, projectDirs: [join(repo, "apps", "web")], refusePeers: false }).skillOverrides!;
  for (const name of ["init", "run", "loop"]) expect(got).not.toHaveProperty(name);
  expect(Object.keys(got)).toHaveLength(NAME_ONLY_SKILLS.length - 3);
  // 저장소가 아니면 위 폴더의 것은 그 세션의 스킬이 아니다.
  const plain = folder(join(".claude", "skills", "run", "SKILL.md"), "x"); mkdirSync(join(plain, "sub"));
  expect(claudeSessionSettings({ claudeHome: folder(), projectDirs: [join(plain, "sub")], refusePeers: false }).skillOverrides).toHaveProperty("run");
  expect(claudeSessionSettings({ claudeHome: folder("settings.json", { env: { BASH_MAX_OUTPUT_LENGTH: "60000" } }), projectDirs: [], refusePeers: false })).not.toHaveProperty("bashOutputMaxChars");
});

describe("띄우는 세션", () => {
  type T = Awaited<ReturnType<typeof started>>;
  const file = (t: T, id: string) => JSON.parse(readFileSync(join(t.home, "run", `${id}.settings.json`), "utf8")) as Record<string, unknown>;

  test("비서 모드의 PM 만 다른 세션의 글을 거절한다. 팀장과 비서 모드를 끈 총괄은 받는다", async () => {
    const off = await started();
    expect(file(off, off.pm.id)).toMatchObject({ bashOutputMaxChars: 16_000, skillOverrides: { init: "name-only" } });
    expect(file(off, off.pm.id)).not.toHaveProperty("crossSessionInbound");
    expect(off.store.getAppliedConfig(off.pm.id)).not.toHaveProperty("peerInbound");
    const on = await secretaryOn();
    const worker = await withWorker(on);
    expect(file(on, on.pm.id).crossSessionInbound).toBe("refuse");
    expect(on.store.getAppliedConfig(on.pm.id)?.peerInbound).toBe("refuse");
    expect(file(on, worker.id)).not.toHaveProperty("crossSessionInbound");
    expect(file(on, worker.id).bashOutputMaxChars).toBe(16_000);
  });

  test("이 판 전에 띄운 PM 은 쉬는 때 같은 대화로 한 번만 다시 열린다", async () => {
    const t = await secretaryOn();
    const { peerInbound: _, ...old } = t.store.getAppliedConfig(t.pm.id) as AppliedConfig;
    t.store.setAppliedConfig(t.pm.id, old);
    const before = t.runner.starts.filter(s => s.memberId === t.pm.id).length;
    await t.orch.pump(t.pm.id);
    await until(() => t.store.getAppliedConfig(t.pm.id)?.peerInbound === "refuse", "다시 열기");
    await t.orch.pump(t.pm.id);
    const starts = t.runner.starts.filter(s => s.memberId === t.pm.id);
    expect(starts).toHaveLength(before + 1);
    expect(starts.at(-1)!.resume).toBe(true);
  });

  test("이미 비서 모드이던 프로젝트: PM 이 새 판으로 다시 열리면, 떠 있는 팀장은 다시 열거나 깨우지 않고 다음 봉투에서 한 번 'PM 에게는 post·ask 로'를 받는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    t.runner.end(worker.id); await until(() => t.store.requireMember(worker.id).status === "idle", "팀장이 쉼");
    const joined = t.store.createMember({ projectId: t.project.id, handle: "joined", name: "붙임", kind: "worker", origin: "manual", cli: "claude", status: "idle" });
    const codex = t.store.createMember({ projectId: t.project.id, handle: "codex", name: "코덱스", kind: "worker", cli: "codex", status: "idle" });
    const { peerInbound: _, ...old } = t.store.getAppliedConfig(t.pm.id) as AppliedConfig;
    t.store.setAppliedConfig(t.pm.id, old);
    const starts = t.runner.starts.filter(s => s.memberId === worker.id).length, sent = t.runner.textsTo(worker.id).length;
    await t.orch.pump(t.pm.id);
    await until(() => t.store.getAppliedConfig(t.pm.id)?.peerInbound === "refuse", "PM 다시 열기");
    await Bun.sleep(30);
    expect(t.runner.textsTo(worker.id)).toHaveLength(sent);
    expect(t.store.listDeliveries(t.project.id).filter(d => d.memberId === joined.id && d.text.includes("SendMessage"))).toMatchObject([{ wake: false }]);
    expect(pendingRuleNotices(t.store, codex.id)).toEqual([]);
    const line = readFileSync(join(import.meta.dir, "../server/roles/parts/secretary-mode-worker.md"), "utf8").split("\n").find(text => text.includes("SendMessage"))!;
    for (const text of ["첫 일", "둘째 일"]) {
      await t.orch.assign(t.project.id, worker.handle, { text });
      // 가짜 팀장은 post 를 하지 않아 보고 보완 턴이 사이에 낀다: 그 턴도 끝내며 기다린다.
      await until(() => { const got = t.runner.textsTo(worker.id).some(wire => wire.includes(text)); if (t.runner.isBusy(worker.id)) t.runner.end(worker.id); return got; }, text);
    }
    const [first, second] = ["첫 일", "둘째 일"].map(text => t.runner.textsTo(worker.id).find(got => got.includes(text))!);
    expect(first).toContain(line);
    expect(second).not.toContain("SendMessage");
    expect(t.runner.starts.filter(s => s.memberId === worker.id)).toHaveLength(starts);
  });

  test("지침: 비서 모드 팀장은 PM 에게 IAMCEO 도구로만 보고하고, PM 도 그 까닭을 안다. 비서 모드를 끈 팀장의 지침에는 없다", async () => {
    const on = await secretaryOn();
    const worker = await withWorker(on);
    const rules = (t: T, id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)!.rules;
    expect(rules(on, worker.id)).toContain("SendMessage");
    expect(rules(on, on.pm.id)).toContain("SendMessage");
    const off = await started();
    const plain = (await off.orch.addMember(off.project.id, { name: "검색", handle: "search" })).member;
    await off.orch.pump(plain.id);
    expect(rules(off, plain.id)).not.toContain("SendMessage");
  });

  test("점검 재료: 비서 모드를 켠 프로젝트가 있는지를 DB 에서 읽는다(끈 뒤에는 아니다)", async () => {
    const facts = (t: T) => serverDoctorFacts({ config: t.config, detectedTailnet: [], cliVersions: null, runtime: null, probes: { login: async () => "unknown", tailscaleAddress: () => null, service: async () => "unknown", disk: () => null } } as unknown as Parameters<typeof serverDoctorFacts>[0]);
    const t = await secretaryOn({ secretaryAlways: false });
    expect((await facts(t)).secretaryModeInUse).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect((await facts(t)).secretaryModeInUse).toBe(false);
  });

  test("PM 지침은 PM 에게 없는 도구(rule)를 쓰라고 하지 않는다", () => {
    expect(builtInRole("pm")).not.toMatch(/`rule`|\brule\(/);
    expect(builtInRole("conductor")).toMatch(/`rule`|\brule\(/);
  });
});
