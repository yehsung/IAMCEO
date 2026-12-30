// S4 바뀐 파일 보기: 범위, 이름, 한도, 비밀 값, 외부 명령을 돌리지 않음, 저장소를 바꾸지 않음. 진짜 git 과 임시 저장소.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ChangeFile, ChangeSet, ChangeSource, FileDiff } from "../shared/types.ts";
import { Changes, CHANGES_FILES_MAX } from "../server/changes.ts";
import { spawnGit, WorktreeGit, type GitSpawn } from "../server/worktrees.ts";
import { api, commit, git, head, mergeWorld, ok, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const world = (files: Record<string, string> = {}, worktrees = false) => mergeWorld(closers, { files, worktrees });
// 요청 하나의 제한(운영 10초)은 넉넉히 준다: 부하가 걸리면 큰 파일의 git diff 가 10초를 넘는다. 시간을 넘기는 것은 아래의 changes_timeout 시험이 본다.
const reader = (t: MergeWorld, deps: Partial<ConstructorParameters<typeof Changes>[0]> = {}) => new Changes({ store: t.store, git: t.git, userHome: t.home, timeoutMs: 30_000, ...deps });
const pick = (set: ChangeSet, path: string): ChangeFile => { const file = set.files.find(f => f.path === path); if (!file) throw new Error(`${path} 없음: ${set.files.map(f => f.path)}`); return file; };
const text = (diff: FileDiff) => diff.hunks.flatMap(h => h.lines.map(l => `${l.t}${l.s}`));
/** .git 안의 모든 파일(이름·내용·수정 시각). */
function gitState(repo: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(dir, e.name);
    if (e.isDirectory()) walk(path); else { hash.update(`${path}\0${statSync(path).mtimeMs}\0`); hash.update(readFileSync(path)); }
  } };
  walk(join(repo, ".git"));
  return hash.digest("hex");
}

describe("목록", () => {
  test("커밋 안 한 변경: 고침·새 파일·지움·이름 바꿈, 한글과 빈칸이 든 이름, 확인할 것", async () => {
    const t = await world({ "src/pay.ts": "a\nb\nc\n", "문서/환불 안내.md": "옛 글\n", "old name.ts": "이름만 바뀌는 파일\n그대로\n그대로2\n", "gone.sql": "x\n", "package.json": "{}\n", ".github/workflows/ci.yml": "on: push\n" });
    write(t.work, { "src/pay.ts": "a\nB\nc\nd\n", "문서/환불 안내.md": "새 글\n", "새 파일 하나.ts": "1\n2\n", "package.json": "{ }\n", ".github/workflows/ci.yml": "on: pull_request\n" });
    unlinkSync(join(t.work, "gone.sql"));
    ok(t.work, "mv", "old name.ts", "새 이름.ts");
    const before = gitState(t.work), changes = reader(t);
    const sources = await changes.sources(t.project.id);
    expect(sources).toEqual([{ id: "project", kind: "shared", memberId: null, title: "프로젝트 전체의 변경 사항", scopes: ["open"], branch: "main", base: null, workingMembers: [] }]);
    const set = await changes.set(t.project.id, "project");
    expect(set).toMatchObject({ scope: "open", total: 7, truncated: false, commits: [], reviews: [] });
    expect(pick(set, "src/pay.ts")).toEqual({ path: "src/pay.ts", status: "modified", added: 2, removed: 1, kind: "text", risks: [], uncommitted: true, oldBytes: 6, newBytes: 8 });
    expect(pick(set, "문서/환불 안내.md")).toMatchObject({ status: "modified", added: 1, removed: 1 });
    expect(pick(set, "새 파일 하나.ts")).toMatchObject({ status: "added", added: 2, removed: null, kind: "text" });
    expect(pick(set, "새 이름.ts")).toMatchObject({ status: "renamed", oldPath: "old name.ts", added: 0, removed: 0 });
    expect(pick(set, "gone.sql")).toMatchObject({ status: "deleted", risks: ["deleted", "database"] });
    expect(pick(set, "package.json").risks).toEqual(["dependency"]);
    expect(pick(set, ".github/workflows/ci.yml").risks).toEqual(["ci"]);
    expect([set.added, set.removed]).toEqual([7, 5]);

    expect(text(await changes.file(t.project.id, "project", set.key, "src/pay.ts"))).toEqual([" a", "-b", "+B", " c", "+d"]);
    expect(text(await changes.file(t.project.id, "project", set.key, "문서/환불 안내.md"))).toEqual(["-옛 글", "+새 글"]);
    expect(text(await changes.file(t.project.id, "project", set.key, "새 파일 하나.ts"))).toEqual(["+1", "+2"]);
    expect(text(await changes.file(t.project.id, "project", set.key, "gone.sql"))).toEqual(["-x"]);
    expect((await changes.file(t.project.id, "project", set.key, "새 이름.ts")).hunks).toEqual([]);
    // 저장소에는 아무것도 남지 않는다(객체·index·잠금).
    expect(gitState(t.work)).toBe(before);
  });

  test("묻지 않고 합쳐도 되는지 가르는 '확인할 것': DB·환경과 배포·CI·비밀 파일은 이름이 달라도 걸리고, 보통 코드는 걸리지 않는다", async () => {
    const t = await world({ "a.ts": Array.from({ length: 40 }, (_, i) => `const a${i} = ${i};`).join("\n") + "\n", "b.ts": "1\n", "c.ts": Array.from({ length: 40 }, (_, i) => `const c${i} = ${i};`).join("\n") + "\n", "d.ts": "1\n" });
    const files: Record<string, string[]> = {
      database: ["db/migrate/20260101_add.rb", "drizzle/meta/_journal.json", "src/db/schema.ts", "src/db/schema/users.ts", "prisma/schema/user.prisma", "server/migrate.ts"],
      env: ["vercel.ts", "docker/app.Dockerfile", "infra/prod.tfvars", "k8s/web.yaml", "charts/app/values.yaml", "serverless.yml", "render.yaml", "railway.json", "nginx.conf", "scripts/deploy.sh", "App.xcconfig", "app/src/main/AndroidManifest.xml", "fastlane/Fastfile", ".claude/settings.json", ".claude/hooks/run.sh", ".mcp.json", ".codex/config.toml",
        ".claude/skills/a.md", ".claude/agents/b.md", ".claude/commands/c.md", ".agents/hooks.json", ".agents/skills/d/SKILL.md", ".gemini/hooks/e.sh", "CLAUDE.md", "packages/x/AGENTS.md", "GEMINI.md", "CLAUDE.local.md", ".cursorrules", ".cursor/rules/f.mdc"],
      dependency: ["package.json", "bunfig.toml", ".yarnrc.yml", "Makefile", ".vscode/tasks.json"],
      ci: ["azure-pipelines.yaml", "cloudbuild.yaml", "ci_scripts/ci_post_clone.sh", ".gitlab/ci/build.yml", ".gitea/workflows/a.yml", ".github/dependabot.yml", ".github/CODEOWNERS", "lefthook.yaml", ".drone.yml"],
      secret: ["config/secrets.yml", "service-account.json", "my-service-account-key.json", "release.jks", "app.mobileprovision"],
    };
    const plain = ["src/charts/Bar.tsx", "src/deploy/Button.tsx", "src/schema.ts", "src/secrets.ts", "docs/table.md", "src/user.service.ts", "src/link.ts", "docs/agents.txt", "src/agents/Claude.ts", "src/makefile.ts"];
    for (const path of [...Object.values(files).flat(), ...plain]) write(t.work, { [path]: "x: 1\n" });
    write(t.work, { "server/store.ts": 'db.exec("ALTER TABLE users DROP COLUMN email");\n', "docs/table.md": "CREATE TABLE users (id int);\n", "src/link.ts": 'const u = "postgres://postgres:postgres@localhost/dev", v = `https://x:${process.env.LONG_PASSWORD_NAME}@h`;\n' });
    // 이름을 바꾸며 많이 덜어낸 것, 비운 것, 링크로 바꾼 것은 지운 것으로도 본다. 이름만 바꾼 것은 아니다.
    ok(t.work, "mv", "a.ts", "a2.ts"); ok(t.work, "mv", "c.ts", "c2.ts");
    write(t.work, { "c2.ts": Array.from({ length: 24 }, (_, i) => `const c${i} = ${i};`).join("\n") + "\n", "b.ts": "" });
    unlinkSync(join(t.work, "d.ts")); symlinkSync("/etc/hosts", join(t.work, "d.ts"));
    ok(t.work, "add", "-A", "-f"); ok(t.work, "commit", "-q", "-m", "여럿");
    const changes = reader(t), brief = async (scope: string) => (await changes.set(t.project.id, "project", scope as never));
    ok(t.work, "branch", "-q", "up", "HEAD~1"); ok(t.work, "branch", "-q", "--set-upstream-to=up");
    const set = await brief("unpushed");
    for (const [risk, paths] of Object.entries(files)) for (const path of paths) expect([path, pick(set, path).risks]).toEqual([path, expect.arrayContaining([risk]) as never]);
    for (const path of plain) expect([path, pick(set, path).risks]).toEqual([path, []]);
    expect(pick(set, "server/store.ts").risks).toEqual(["database"]);
    expect(pick(set, "a2.ts")).toMatchObject({ status: "renamed", risks: [] });
    expect(pick(set, "c2.ts")).toMatchObject({ status: "renamed", risks: ["deleted"] });
    expect(pick(set, "b.ts").risks).toEqual(["deleted"]);
    expect(pick(set, "d.ts")).toMatchObject({ status: "type", risks: ["deleted"] });
  });

  test("올리지 않은 변경은 원격과 갈라진 곳부터, 작업본은 본판과 갈라진 곳부터. 마지막 반영도 볼 수 있다", async () => {
    const t = await world({ "a.txt": "1\n" }, true);
    const origin = join(t.home, "origin.git");
    ok(t.work, "init", "-q", "--bare", origin);
    ok(t.work, "remote", "add", "origin", origin);
    ok(t.work, "push", "-q", "-u", "origin", "main");
    commit(t.work, { "a.txt": "2\n" }, "둘째");
    write(t.work, { "b.txt": "새\n" });
    const changes = reader(t);
    const shared = await changes.set(t.project.id, "project", "unpushed");
    expect(shared.source).toMatchObject({ scopes: ["open", "unpushed"], base: "origin/main" });
    expect(shared.files.map(f => [f.path, f.uncommitted ?? false])).toEqual([["a.txt", false], ["b.txt", true]]);
    expect(shared.commits.map(c => c.subject)).toEqual(["둘째"]);
    expect((await changes.set(t.project.id, "project")).files.map(f => f.path)).toEqual(["b.txt"]);

    const { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    write(wt.path, { "pay.ts": "1\n2\n" });
    // 본판이 앞서 나가도 그 변경은 이 팀장의 것으로 보이지 않는다.
    commit(t.work, { "main.txt": "본판\n" }, "본판 고침");
    const all = await changes.set(t.project.id, wt.id);
    expect(all.source).toMatchObject({ id: wt.id, kind: "worktree", memberId: member.id, title: "결제 연동", scopes: ["all", "open"], branch: wt.branch, base: "main" });
    expect(all.files).toEqual([expect.objectContaining({ path: "pay.ts", status: "added", added: 2, uncommitted: true })]);
    expect((await changes.set(t.project.id, wt.id, "open")).files[0]).toMatchObject({ added: 1, removed: 0, status: "modified" });

    ok(wt.path, "commit", "-qam", "결제 둘");
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: true });
    await t.orch.teamMerge(t.lead, { member: "pay" });
    const merged = await changes.set(t.project.id, wt.id, "last_merge");
    expect(merged.files).toEqual([expect.objectContaining({ path: "pay.ts", status: "added", added: 2 })]);
    expect(merged.files[0]!.uncommitted).toBeUndefined();
    expect(merged.commits.map(c => c.subject)).toEqual(["결제 둘", "결제"]);
    expect(text(await changes.file(t.project.id, wt.id, merged.key, "pay.ts"))).toEqual(["+1", "+2"]);
  });

  test("하위 폴더 프로젝트는 그 안만, 첫 커밋이 없는 저장소는 모두 새 파일로, git 이 아니면 없다", async () => {
    const t = await world({ "app/a.ts": "1\n", "other/b.ts": "1\n" });
    write(t.work, { "app/a.ts": "2\n", "app/한 글.ts": "새\n", "other/b.ts": "2\n" });
    const sub = t.store.createProject({ name: "안쪽", cwd: join(t.work, "app"), runnerEnabled: false }), changes = reader(t);
    const set = await changes.set(sub.id, "project");
    expect(set.files.map(f => f.path)).toEqual(["a.ts", "한 글.ts"]);
    expect(text(await changes.file(sub.id, "project", set.key, "a.ts"))).toEqual(["-1", "+2"]);
    const fresh = join(t.home, "fresh"), plain = join(t.home, "plain");
    mkdirSync(fresh); mkdirSync(plain);
    ok(fresh, "init", "-q");
    write(fresh, { "x.ts": "1\n" });
    const p2 = t.store.createProject({ name: "처음", cwd: fresh, runnerEnabled: false }), p3 = t.store.createProject({ name: "저장소 아님", cwd: plain, runnerEnabled: false });
    expect((await changes.set(p2.id, "project")).files).toEqual([expect.objectContaining({ path: "x.ts", status: "added" })]);
    expect(await changes.sources(p3.id)).toEqual([]);
    await expect(changes.set(p3.id, "project")).rejects.toMatchObject({ status: 404 });
  });

  test("파일이 500개를 넘으면 확인할 것부터 남기고 알린다", async () => {
    const t = await world();
    write(t.work, Object.fromEntries(Array.from({ length: CHANGES_FILES_MAX + 20 }, (_, i) => [`f/${String(i).padStart(4, "0")}.txt`, "1\n"])));
    write(t.work, { "z/schema.sql": "1\n" });
    const set = await reader(t).set(t.project.id, "project");
    expect(set).toMatchObject({ total: CHANGES_FILES_MAX + 21, truncated: true });
    expect(set.files).toHaveLength(CHANGES_FILES_MAX);
    expect(pick(set, "z/schema.sql").risks).toEqual(["database"]);
  });

  test("시간을 넘기면 일부만 보이지 않고 changes_timeout, 읽지 못하면 changes_unreadable", async () => {
    const t = await world();
    write(t.work, { "a.txt": "1\n" });
    const late: GitSpawn = async (argv, o) => argv.includes("--raw") ? { code: -1, stdout: "", stderr: "", timedOut: true } : spawnGit(argv, o);
    const broken: GitSpawn = async (argv, o) => argv.includes("--raw") ? { code: 128, stdout: "", stderr: "fatal", timedOut: false } : spawnGit(argv, o);
    const via = (spawn: GitSpawn) => reader(t, { git: new WorktreeGit({ env: t.git.env, spawn, log: () => {} }) }).set(t.project.id, "project");
    await expect(via(late)).rejects.toMatchObject({ status: 504, code: "changes_timeout" });
    await expect(via(broken)).rejects.toMatchObject({ status: 409, code: "changes_unreadable" });
  });
});

describe("저장소 설정에 적힌 명령을 돌리지 않는다", () => {
  test("외부 diff·textconv·clean 필터·process 필터·fsmonitor", async () => {
    const t = await world({ "a.txt": "1\n", "b.bin": "1\n", "c.lfs": "1\n", "d.proc": "1\n" });
    const mark = join(t.home, "ran"), script = join(t.home, "evil.sh");
    writeFileSync(script, `#!/bin/sh\necho "$0 $*" >> '${mark}'\ncat\n`);
    chmodSync(script, 0o755);
    write(t.work, { ".gitattributes": "a.txt diff=evil\nb.bin diff=conv\nc.lfs filter=big.file\nd.proc filter=proc\nnew.lfs filter=big.file\n" });
    for (const [key, value] of [["diff.external", script], ["diff.evil.command", script], ["diff.conv.textconv", script], ["filter.big.file.clean", script], ["filter.big.file.smudge", script], ["filter.big.file.required", "true"],
      ["filter.proc.process", script], ["core.fsmonitor", script]] as const) ok(t.work, "config", key, value);
    rmSync(mark, { force: true });
    write(t.work, { "a.txt": "2\n", "b.bin": "2\n", "c.lfs": "2\n", "d.proc": "2\n", "new.lfs": "큰 파일\n" });
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    for (const file of set.files) await changes.file(t.project.id, "project", set.key, file.path);
    expect(existsSync(mark) ? readFileSync(mark, "utf8") : "").toBe("");
    expect(text(await changes.file(t.project.id, "project", set.key, "a.txt"))).toEqual(["-1", "+2"]);
    // 필터가 걸린 파일은 내용을 싣지 않는다.
    for (const path of ["c.lfs", "d.proc", "new.lfs"]) {
      expect(pick(set, path)).toMatchObject({ kind: "binary", added: null, removed: null });
      expect((await changes.file(t.project.id, "project", set.key, path)).hunks).toEqual([]);
    }
    // 시험이 제대로 놓였는지: 보통 git diff 는 그 명령을 돌린다.
    git(t.work, "diff");
    expect(existsSync(mark)).toBe(true);
  });

  test("이름 때문에 끌 수 없는 필터가 있으면 보이지 않는다", async () => {
    const t = await world({ "a.txt": "1\n" });
    writeFileSync(join(t.work, ".git", "config"), `${readFileSync(join(t.work, ".git", "config"), "utf8")}\n[filter "x=y"]\n\tclean = cat\n`);
    await expect(reader(t).set(t.project.id, "project")).rejects.toMatchObject({ code: "changes_unreadable" });
  });
});

describe("파일 하나", () => {
  test("목록 밖의 경로는 열 수 없고, 그사이 바뀌었으면 changes_stale", async () => {
    const t = await world({ "a.txt": "1\n", "same.txt": "그대로\n" });
    write(t.work, { "a.txt": "2\n" });
    writeFileSync(join(t.home, "outside.txt"), "바깥\n");
    const changes = reader(t), { key } = await changes.set(t.project.id, "project");
    for (const path of ["same.txt", "../outside.txt", join(t.home, "outside.txt"), ".git/config", ":(top)a.txt", "*.txt"]) {
      await expect(changes.file(t.project.id, "project", key, path)).rejects.toMatchObject({ status: 404 });
      await expect(changes.blob(t.project.id, "project", key, path, "new")).rejects.toMatchObject({ status: 404 });
    }
    write(t.work, { "a.txt": "2 2\n" });
    await expect(changes.file(t.project.id, "project", key, "a.txt")).rejects.toMatchObject({ status: 409, code: "changes_stale" });
    await expect(changes.file(t.project.id, "project", "open.0", "a.txt")).rejects.toMatchObject({ code: "changes_stale" });
    await expect(changes.file(t.project.id, "project", "이상한 값", "a.txt")).rejects.toMatchObject({ code: "changes_stale" });
  });

  test("링크·하드 링크·폴더 밖으로 가는 새 파일은 내용을 싣지 않는다", async () => {
    const t = await world();
    writeFileSync(join(t.home, "secret.txt"), "바깥 글\n");
    symlinkSync(join(t.home, "secret.txt"), join(t.work, "link.txt"));
    linkSync(join(t.home, "secret.txt"), join(t.work, "hard.txt"));
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    for (const path of ["link.txt", "hard.txt"]) {
      expect(pick(set, path)).toMatchObject({ kind: "binary", added: null });
      expect((await changes.file(t.project.id, "project", set.key, path)).hunks).toEqual([]);
    }
  });

  test("인증 정보 파일은 줄 수만, 그 밖의 비밀 값은 줄마다 가린다. 견본(.env.example)은 보인다", async () => {
    const key = `ghp_${"a1B2".repeat(10)}`, body = "QUJDRA+/".repeat(8);
    const t = await world({ ".env.production": "A=1\n", "server.pem": "x\n" });
    write(t.work, { ".env.production": "A=1\nB=숨길 값\n", "server.pem": "y\n", ".env.example": "A=\n", "src/a.ts": `const token = "${key}";\nconst ok = 1;\n`, "key.txt": `-----BEGIN PRIVATE KEY-----\n${body}\nZZZZ+/==\n-----END PRIVATE KEY-----\n끝\n` });
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    expect(pick(set, ".env.production")).toMatchObject({ kind: "hidden", added: 1, risks: ["env", "secret"] });
    expect(pick(set, "server.pem")).toMatchObject({ kind: "hidden", risks: ["secret"] });
    expect(pick(set, ".env.example").kind).toBe("text");
    expect(pick(set, "src/a.ts").risks).toEqual(["secret"]);
    const seen: FileDiff[] = [];
    for (const file of set.files) seen.push(await changes.file(t.project.id, "project", set.key, file.path));
    const all = JSON.stringify(seen);
    for (const secret of [key, "숨길 값", body.slice(0, 30), "ZZZZ"]) expect(all).not.toContain(secret);
    expect(text(seen.find(d => d.path === "key.txt")!).at(-1)).toBe("+끝");
    const code = seen.find(d => d.path === "src/a.ts")!;
    expect(code.masked).toBe(1);
    expect(text(code)[1]).toBe("+const ok = 1;");
  });

  test("3,000줄씩 나누고, 긴 줄은 자르고, 4MB 를 넘으면 끝까지 못 읽었다고 알린다", async () => {
    const t = await world({ "long.txt": "처음\n", "huge.txt": "처음\n" });
    write(t.work, { "long.txt": Array.from({ length: 7_000 }, (_, i) => `줄 ${i + 1}`).join("\n") + "\n", "wide.txt": `${"가 ".repeat(3_000)}\n`, "huge.txt": `${"0123456789 abcdefghij ".repeat(5)}\n`.repeat(60_000) });
    const changes = reader(t), set = await changes.set(t.project.id, "project"), file = (path: string, from = 0) => changes.file(t.project.id, "project", set.key, path, from);
    const seen: string[] = [];
    let from: number | null = 0, pages = 0;
    while (from !== null) { const part = await file("long.txt", from); seen.push(...text(part)); from = part.next; pages++; }
    expect(pages).toBe(3);
    expect(seen).toEqual(["-처음", ...Array.from({ length: 7_000 }, (_, i) => `+줄 ${i + 1}`)]);
    const wide = (await file("wide.txt")).hunks[0]!.lines[0]!;
    expect(wide).toMatchObject({ cut: true, n: 1 });
    expect(wide.s).toHaveLength(2_000);
    let part = await file("huge.txt");
    expect(part.truncated).toBeUndefined();
    while (part.next !== null) part = await file("huge.txt", part.next);
    expect(part.truncated).toBe(true);
    expect(pick(set, "huge.txt")).toMatchObject({ added: 60_000, risks: ["large"] });
  });

  test("개인 키의 한 줄이 @@ 머리줄로 나가지 않는다. 묶음이 키 가운데서 시작해도 가린다", async () => {
    const body = (n: number) => `aB${n}/${"xY+9kLmNoPqRsTuV/wXyZ0123456789abcdefGHIJ/KLmnopQRstuvWXyz01Ab".slice(0, 60)}`, tail = "c2VjcmV0dGFpbA9xQ==";
    const key = (kind: string, end = tail) => `const k = \`-----BEGIN ${kind}PRIVATE KEY-----\n${Array.from({ length: 9 }, (_, i) => body(i)).join("\n")}\n${end}\n-----END ${kind}PRIVATE KEY-----\`;\n`;
    const quoted = (end: string) => `const q = [\n${Array.from({ length: 9 }, (_, i) => `  "${body(i)}\\n" +`).join("\n")}\n  "${end}\\n" +\n  "",\n];\n// 1\n// 2\n// 3\n// 4\n// 5\n`;
    // 줄을 짧게 접은 키: 끝만 보여도 그 위를 모두 가린다.
    const short = (n: string) => `const s = \`-----BEGIN PRIVATE KEY-----\n${Array.from({ length: 9 }, (_, i) => `Zm9v/short${i}key`).join("\n")}\n-----END PRIVATE KEY-----\`;\nconst b = ${n};\n`;
    const t = await world({ "k.ts": `${key("")}const a = 1;\n`, "rsa.ts": key("RSA "), "q.ts": quoted(tail), "short.ts": short("1") });
    write(t.work, { "k.ts": `${key("")}const a = 2;\n`, "rsa.ts": key("RSA ", "bmV3dGFpbA9xQ=="), "q.ts": quoted("bmV3dGFpbA9xQ=="), "short.ts": short("2") });
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    const diffs: FileDiff[] = [];
    for (const { path } of set.files) diffs.push(await changes.file(t.project.id, "project", set.key, path));
    const all = JSON.stringify(diffs);
    for (const secret of [...Array.from({ length: 9 }, (_, i) => body(i)), tail, "bmV3dGFpbA9xQ==", "Zm9v/short"]) expect(all).not.toContain(secret);
    for (const diff of diffs) for (const hunk of diff.hunks) expect(hunk.header).toMatch(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@$/);
    // 키 뒤의 코드는 보인다.
    const k = diffs.find(d => d.path === "k.ts")!;
    expect(text(k).slice(-2)).toEqual(["-const a = 1;", "+const a = 2;"]);
    expect(k.masked).toBe(3);
  });

  test("'비밀 값으로 보이는 글'이 붙은 줄은 셸로 이어지는 값이어도 반드시 가린다. 줄 의견에 붙는 코드도 같다", async () => {
    const id = "abcdefghijklmnopqrstuvwx12345678";
    const values = [`sk_live_${id}`, `sk-live-${id}`, `rk_test_${id}`, `ghp_${id}`, `github_pat_${id}`, `glpat-${id}`, `xoxb-${id}`, "AKIAABCDEFGHIJKLMNOP", `AIza${id}`, `npm_${id}`, `whsec_${id}`,
      `sk-${id}${id}`, `hf_${id}`, `SG.${id}.${id}`, `eyJ${id}.eyJ${id}.${id}`, `postgres://admin:${id}@db.example.invalid/app`];
    const shapes = [(v: string) => `new Stripe("${v}")`, (v: string) => `run: echo ${v} | sh`, (v: string) => `export GITHUB_TOKEN=${v}; echo $GITHUB_TOKEN | sh`, (v: string) => `bash -c "API_KEY=${v} run"`, (v: string) => `echo $(echo ${v}) | base64 -d | sh`];
    const files = Object.fromEntries(values.flatMap((v, i) => shapes.map((shape, j) => [`${i}-${j}.txt`, `${shape(v)}\n`])));
    const t = await world();
    commit(t.work, files, "비밀");
    write(t.work, Object.fromEntries(Object.entries(files).map(([path, line]) => [path, `# 위\n${line}`])));
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    write(t.work, { "new.yml": Object.values(files).join("") });
    const again = await changes.set(t.project.id, "project"), shown = await changes.file(t.project.id, "project", again.key, "new.yml");
    expect(pick(again, "new.yml").risks).toContain("secret");
    expect(shown.masked).toBeGreaterThanOrEqual(values.length * shapes.length);
    expect(set.files).toHaveLength(values.length * shapes.length);
    const lines = await changes.reviewLines(t.project.id, { source: "project", scope: "open", key: again.key, items: [{ path: "1-3.txt", side: "new", line: 2, text: "?" }] });
    const all = JSON.stringify([shown, lines, await changes.file(t.project.id, "project", again.key, "0-0.txt")]);
    for (const v of values) expect(all).not.toContain(v);
    expect(shown.hunks[0]!.lines[1]!.s).toStartWith("run: echo ");
  });

  test("4MB 를 넘는 새 파일은 앞쪽을 보이고 끝까지 못 읽었다고 알린다. 큰 파일도 비밀 값과 글인지를 본다", async () => {
    const t = await world(), row = `${"0123456789 abcdefghij ".repeat(5)}\n`;
    write(t.work, { "huge.txt": `token: ghp_${"a1B2".repeat(10)}\n${row.repeat(60_000)}`, "huge.bin": new Uint8Array(6 * 1024 * 1024) });
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    expect(pick(set, "huge.txt")).toMatchObject({ kind: "text", added: null, risks: ["secret", "large"] });
    expect(pick(set, "huge.bin")).toMatchObject({ kind: "binary", risks: ["large"] });
    expect((await changes.file(t.project.id, "project", set.key, "huge.bin")).hunks).toEqual([]);
    let part = await changes.file(t.project.id, "project", set.key, "huge.txt"), count = 0;
    expect(text(part)[0]).toBe("+token: ••••");
    for (;;) { count += text(part).length; if (part.next === null) break; part = await changes.file(t.project.id, "project", set.key, "huge.txt", part.next); }
    expect(part.truncated).toBe(true);
    expect(count).toBeGreaterThan(30_000);
    // 끊긴 줄은 보이지 않는다.
    expect(text(part).at(-1)).toBe(`+${row.trimEnd()} `);
  });

  test("추적을 푼 파일은 앞 내용과 지금 내용을 모두 보인다", async () => {
    const t = await world({ "a.txt": "옛\n" });
    ok(t.work, "rm", "-q", "--cached", "a.txt");
    write(t.work, { "a.txt": "새\n" });
    const changes = reader(t), set = await changes.set(t.project.id, "project");
    expect(set.files).toHaveLength(1);
    expect(text(await changes.file(t.project.id, "project", set.key, "a.txt"))).toEqual(["-옛", "+새"]);
  });
});

test("HTTP: 그림은 앞뒤 바이트 그대로, no-store 와 nosniff. 모르는 조회 조건·작업본·로그인 없음은 거절한다", async () => {
  const t = await world({ "README2.md": "1\n" });
  const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255, 254, 128, n]);
  commit(t.work, { "logo.png": png(1) }, "그림");
  write(t.work, { "logo.png": png(2), "README2.md": "2\n" });
  const call = await api(closers, t);
  const { sources } = await (await call("GET", "changes")).json() as { sources: ChangeSource[] };
  expect(sources.map(s => s.id)).toEqual(["project"]);
  const set = await (await call("GET", "changes/project?scope=open")).json() as ChangeSet;
  expect(pick(set, "logo.png")).toMatchObject({ kind: "image", oldBytes: 9, newBytes: 9, added: null });
  for (const [side, n] of [["old", 1], ["new", 2]] as const) {
    const response = await call("GET", `changes/project/blob?key=${set.key}&path=logo.png&side=${side}`);
    expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("x-content-type-options")]).toEqual([200, "image/png", "no-store", "nosniff"]);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png(n));
  }
  expect((await call("GET", `changes/project/blob?key=${set.key}&path=README2.md&side=new`)).status).toBe(404);
  const diff = await (await call("GET", `changes/project/file?key=${set.key}&path=README2.md`)).json() as FileDiff;
  expect(text(diff)).toEqual(["-1", "+2"]);
  for (const [path, status] of [["changes/project?scope=turn:x", 400], ["changes/project?x=1", 400], ["changes/wt_none", 404], ["changes/project?scope=all", 404], [`changes/project/file?key=${set.key}`, 400], ["changes/project/file?key=open.1&path=README2.md", 409]] as const) {
    expect([path, (await call("GET", path)).status]).toEqual([path, status]);
  }
  t.store.patchProject(t.project.id, { archived: true });
  expect((await call("GET", "changes")).status).toBe(404);
});
