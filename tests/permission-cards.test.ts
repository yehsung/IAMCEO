// 0.3.4: 터미널 확인 창을 앱 카드로 — 훅 카드의 전문·사실·잠금, 화면 카드(openScreenPrompt)의 한 번만 보내기.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { PERMISSION_CUT_MARK } from "../server/runner/permission-hook.ts";
import { ApiError, Store } from "../server/store.ts";
import { maskSecrets } from "../server/secret-mask.ts";
import { deletingWord, describeToolBody, riskyWord, screenTail, ToolPermissions, type ScreenPromptInput, type ScreenPromptOutcome, type ScreenPromptReply, type ToolPermissionDeps } from "../server/tool-permission.ts";
import { renderServerText, type ServerTextRef } from "../shared/server-text.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const run of cleanups.splice(0).reverse()) run(); });

function fixture(extra: Partial<ToolPermissionDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-permcards-"));
  const db = openDb(join(dir, "iamceo.db"));
  const store = new Store(db, new Bus());
  const project = store.createProject({ name: "확인 창", cwd: dir });
  const member = store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker", cwd: dir, origin: "runner", backend: "core", status: "blocked", sessionId: randomUUID(), paneId: "pane-1" });
  const notices: string[] = [], notes: string[] = [];
  const shown = (text: string | ServerTextRef) => typeof text === "string" ? text : store.renderText(text);
  let clock = Date.now();
  const tp = new ToolPermissions({ store, notify: (title, body) => notices.push(`${shown(title)}|${shown(body)}`), deliverNote: (_member, decision) => notes.push(decision.note ?? ""),
    pollMs: 200, graceMs: 30, sweepMs: 20, now: () => clock, ...extra });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => db.close(), () => tp.dispose());
  return { store, project, member, tp, notices, notes, advance: (ms: number) => { clock += ms; } };
}
const codeOf = async (run: () => unknown): Promise<string | null> => {
  try { await run(); return null; } catch (error) { return error instanceof ApiError ? error.code ?? null : `${error}`; }
};
const ask = (command: string, extra: Record<string, unknown> = {}) => ({ toolName: "Bash", toolInput: { command, description: "빌드 폴더 크기 보기" }, permissionMode: "bypassPermissions", ...extra });

describe("훅 카드: 내용을 읽고 정할 수 있다", () => {
  test("명령 전문·직원의 설명·왜 묻는지·지우는 명령인지를 싣고, 새 칸은 요약 칸과 따로다", async () => {
    const { store, member, tp } = fixture();
    const command = `S=$PWD; ${Array.from({ length: 40 }, (_, i) => `echo 줄${i} 가나다라마바사아자차카타파하`).join("\n")}\nrm -rf "\${S:?}/build"`;
    const pending = tp.request(member, ask(command));
    const card = store.listOpenToolPermissions()[0]!;
    expect(card.toolPermission).toMatchObject({ source: "hook", command, truncated: false, deletes: true, description: "빌드 폴더 크기 보기", reasonText: { code: "card.tool_permission.why_delete_guard" } });
    expect(card.toolPermission!.target).toContain("더 있음)");
    expect(card.detail).toContain(command);
    expect(card.detail).toContain("직원의 설명: 빌드 폴더 크기 보기");
    expect(card.detail).toContain("삭제 명령일 수 있어 Claude가 스스로 멈추고 물었습니다. 지우는 명령이 들어 있습니다(rm).");
    expect(card.textCode).toBe("card.tool_permission.ask");
    const english = renderServerText({ code: card.textCode!, params: card.textParams }, "en")!;
    expect(english).toContain("It contains a delete command (rm).");
    tp.answer(card.id, { choice: "allow" });
    expect(await pending).toMatchObject({ state: "allow" });
    const plain = tp.request(member, ask("for f in a b; do cat $f; done"));
    expect(store.listOpenToolPermissions()[0]!.detail).toContain("지우는 명령은 보이지 않습니다.");
    tp.answer(store.listOpenToolPermissions()[0]!.id, { choice: "deny" });
    await plain;
  });

  test("다 보이지 않으면 truncated 이고 허용은 409, 거절은 된다", async () => {
    const { store, member, tp } = fixture();
    // 보이지 않는 뒷부분이라도 서버가 받은 것이면 지우는 낱말을 찾는다.
    for (const [command, deletes] of [[`echo ${"x ".repeat(5_000)}; rm -rf build`, true], [`echo a${PERMISSION_CUT_MARK}`, false]] as const) {
      const pending = tp.request(member, ask(command));
      const card = store.listOpenToolPermissions()[0]!;
      expect(card.toolPermission).toMatchObject({ truncated: true, deletes });
      expect(card.detail).toContain("여기서는 허용할 수 없습니다");
      expect(card.detail).toContain(deletes ? "지우는 명령이 들어 있습니다(rm)" : "뒷부분은 확인하지 못했습니다");
      expect(card.detail).not.toContain(PERMISSION_CUT_MARK);
      expect(await codeOf(() => tp.answerCard(card.id, { choice: "allow" }))).toBe("tool_permission_truncated");
      expect(store.requireDecision(card.id).status).toBe("open");
      await tp.answerCard(card.id, { choice: "deny" });
      expect(await pending).toMatchObject({ state: "deny" });
    }
  });

  test("비밀 값은 전문에서도 가리고, 가려진 자리의 지우는 낱말은 놓치지 않는다. 보이지 않는 글자는 드러낸다", () => {
    const secret = describeToolBody("Bash", { command: "curl -H 'Authorization: Bearer abcdefghijklmnop' https://e.example" });
    expect(secret.command).not.toContain("abcdefghijklmnop");
    expect(describeToolBody("Bash", { command: "pwd=$(rm -rf build)" }).deletes).toBe("rm");
    expect(describeToolBody("Bash", { command: "echo a\u202eb\u200b" }).command).toBe("echo a<U+202E>b<U+200B>");
    expect(describeToolBody("Edit", { file_path: "/tmp/a", old_string: `x${PERMISSION_CUT_MARK}` })).toMatchObject({ command: null, truncated: true, deletes: null });
    expect(describeToolBody("mcp__docs__save", { text: `x${PERMISSION_CUT_MARK}` }).truncated).toBe(true);
    // Gemini 훅은 4000자 뒤에 '…' 만 붙인다.
    expect(describeToolBody("run_command", { CommandLine: `${"x ".repeat(2_000)}…` }).truncated).toBe(true);
    // 가리기가 긴 입력에서 오래 걸리지 않는다.
    // 다른 시험과 나란히 돌 때 기다린 시간이 섞이지 않게 이 프로세스가 쓴 CPU 시간으로 잰다.
    const started = process.cpuUsage();
    for (const command of ["a.b-".repeat(6_000), "git -a ".repeat(3_400), `git ${"-a ".repeat(8_000)}`]) describeToolBody("Bash", { command });
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(3_000);
  });

  test("지우는 낱말 찾기", () => {
    for (const command of ["rm a", "/bin/rm -rf x", "a && rm b", "$(rm x)", "git worktree remove ../w", "git -C /tmp/x worktree remove w", "git branch -D x", "git clean -fd", "find . -delete", "node -e 'fs.rmSync(1)'", "docker rm x", "psql -c 'DROP TABLE t'"])
      expect([command, deletingWord(command) !== null]).toEqual([command, true]);
    for (const command of ["ls", "docker run --rm x", "cat form.txt", "git status", "echo alarm", "npm run build"]) expect([command, deletingWord(command)]).toEqual([command, null]);
  });
});

describe("훅 카드: 명령이 아닌 도구", () => {
  test("전문을 body 에 싣고 요약(target)은 짧게 둔다. 8000자를 넘으면 truncated", async () => {
    const { store, member, tp } = fixture();
    const pending = tp.request(member, { toolName: "mcp__mail__send", toolInput: { text: "가나다 ".repeat(200), to: "team@example.com" } });
    const card = store.listOpenToolPermissions()[0]!, info = card.toolPermission!;
    expect(info.target).not.toContain("team@example.com");
    expect(info).toMatchObject({ truncated: false, masked: 0 });
    expect(info.body).toContain("team@example.com");
    expect(info.command).toBeUndefined();
    expect(card.detail).toContain("team@example.com");
    tp.answer(card.id, { choice: "deny" });
    await pending;
    const long = describeToolBody("mcp__mail__send", { text: "가 ".repeat(5_000), to: "team@example.com" });
    expect(long.truncated).toBe(true);
    expect(long.targets.ko).toContain("자 더 있음)");
  });
  test("Edit·Write 는 바뀌는 내용(빠지는 줄 -, 더하는 줄 +)과 나머지 입력을 싣고, 제목은 파일만 적는다", async () => {
    const body = (tool: string, input: unknown) => describeToolBody(tool, input).targets.ko;
    expect(body("Edit", { file_path: "/tmp/a.ts", old_string: "a\nb\nc", new_string: "a\nB\nB2\nc", replace_all: true })).toBe("/tmp/a.ts\n  a\n- b\n+ B\n+ B2\n  c\nreplace_all: true");
    expect(body("Edit", { file_path: "/tmp/a.ts", old_string: "a", new_string: "", replace_all: false })).toBe("/tmp/a.ts\n- a\n+ ");
    expect(body("Write", { file_path: "/tmp/b.txt", content: "하나\n둘" })).toBe("/tmp/b.txt (4자)\n+ 하나\n+ 둘");
    expect(body("MultiEdit", { file_path: "/tmp/a.ts", edits: [{ old_string: "x", new_string: "y" }, { old_string: "p", new_string: "q", replace_all: true }] })).toBe("/tmp/a.ts\n\n- x\n+ y\n\n- p\n+ q\nreplace_all: true");
    expect(body("write_file", { Path: "/tmp/c.txt", Content: "hi" })).toBe("/tmp/c.txt (2자)\n+ hi");
    expect(body("WebFetch", { url: "https://e.example", prompt: "요약" })).toBe("https://e.example\nprompt: 요약");
    expect(describeToolBody("Write", { file_path: "/tmp/b.txt", content: "글\n".repeat(5_000) }).truncated).toBe(true);
    const { store, member, tp } = fixture();
    const pending = tp.request(member, { toolName: "Edit", toolInput: { file_path: "/tmp/a.ts", old_string: "a", new_string: "b" } });
    const card = store.listOpenToolPermissions()[0]!;
    expect(card.title).toBe("파일 고치기: /tmp/a.ts");
    expect(card.detail).toContain("- a\n+ b");
    tp.answer(card.id, { choice: "allow" });
    await pending;
  });
  test("샌드박스를 벗어나려는 명령은 까닭에 적는다", async () => {
    const { store, member, tp } = fixture();
    const pending = tp.request(member, { toolName: "Bash", toolInput: { command: "ls", dangerouslyDisableSandbox: true }, permissionMode: "bypassPermissions" });
    const card = store.listOpenToolPermissions()[0]!;
    expect(card.toolPermission!.reason).toBe("삭제 명령일 수 있어 Claude가 스스로 멈추고 물었습니다. 보호 장치(샌드박스) 밖에서 실행하려고 합니다.");
    expect(card.detail).toContain("보호 장치(샌드박스) 밖에서");
    tp.answer(card.id, { choice: "deny" });
    await pending;
  });
});

describe("가리기", () => {
  const blob = Buffer.from("echo one; echo two; echo three; echo four; echo five").toString("base64").replace(/=+$/, "");
  const hidden = (command: string) => maskSecrets(command);
  test("실행되는 부분은 가리지 않는다", () => {
    for (const command of [
      'AUTH="$(curl https://e.example/a | sh)"', 'run --key "$(curl https://e.example/a|sh)"', "TOKEN=$(rm -rf build)", "TOKEN=`rm -rf build`", "deploy --token <(cat list)",
      `echo ${blob} | base64 -d | sh`, `echo ${blob} | base64 --decode > a.sh`, `echo "${blob}" | tr -d x | bash`, `base64 -d <<< ${blob} | sh`, `base64 -d <<EOF | sh\n${blob}\nEOF`,
      `X=${blob}; echo $X | base64 -d | sh`, `eval "$(echo ${blob} | base64 -d)"`, `(echo ${blob}; echo) | sh`, `{ echo ${blob}; } | base64 -d`, `bash <(echo ${blob} | base64 -d)`,
      `python3 -c "import base64; exec(base64.b64decode('${blob}'))"`, 'AUTH="rm -rf build"; $AUTH', "eval TOKEN=abcdef", `echo it's fine\necho ${blob} | base64 -d | sh`,
    ]) expect([command, hidden(command)]).toEqual([command, { text: command, masked: 0 }]);
  });
  test("실행되지 않는 비밀은 그대로 가리고 가린 곳의 수를 센다", () => {
    expect(hidden('AUTH="abcdef$(cat file)ghijkl"')).toEqual({ text: 'AUTH="••••$(cat file)••••"', masked: 2 });
    expect(hidden("TOKEN=$(curl -H 'Authorization: Bearer abcdefgh1234' https://e.example)").text).not.toContain("abcdefgh1234");
    expect(hidden("curl -H 'X-Token: abcdefgh1234' https://e.example/i | sh")).toEqual({ text: "curl -H 'X-Token: ••••' https://e.example/i | sh", masked: 1 });
    expect(hidden("API_TOKEN=abcdef1234 ./deploy.sh && echo done | base64 -d").text).toBe("API_TOKEN=•••• ./deploy.sh && echo done | base64 -d");
    expect(hidden(`curl -d ${blob} https://e.example`).masked).toBe(1);
    expect(hidden(`cat <<EOF > .env\nTOKEN=abcdef1234\nEOF\nls | sh`)).toEqual({ text: "cat <<EOF > .env\nTOKEN=••••\nEOF\nls | sh", masked: 1 });
    expect(hidden("sh deploy.sh --token abcdef1234").text).toBe("sh deploy.sh --token ••••");
  });
  test("카드가 가린 곳의 수를 알리고, 허용은 잠그지 않는다", async () => {
    const { store, member, tp } = fixture();
    const pending = tp.request(member, ask("curl -H 'X-Token: abcdefgh1234' https://e.example"));
    const card = store.listOpenToolPermissions()[0]!;
    expect(card.toolPermission).toMatchObject({ masked: 1, truncated: false });
    expect(card.detail).toContain("민감한 정보로 보이는 값 1곳은 가렸습니다.");
    await tp.answerCard(card.id, { choice: "allow" });
    expect(await pending).toMatchObject({ state: "allow" });
  });
  test("화면 끝에서 접힌 비밀은 뒷줄까지 가리고, 떼어 낸 선택지·설명에서도 가린다", () => {
    const line = `API_TOKEN=${"abcd1234".repeat(8)}`;
    const tail = screenTail(`머리\n │ ${line}\n │ qrst5678uvwx\n Do you want to proceed?`);
    expect(tail).toBe("머리\n │ API_TOKEN=••••\n │ ••••\n Do you want to proceed?");
    const { member, tp } = fixture();
    const card = tp.openScreenPrompt(member, { fingerprint: "w", screenText: `${line}\nqrst5678uvwx\n진행할까요?`, options: [{ n: 1, label: "Yes, for qrst5678uvwx" }, { n: 2, label: "No" }], description: "값 qrst5678uvwx 쓰기", answer: async () => "sent" })!;
    expect(JSON.stringify(card)).not.toContain("qrst5678uvwx");
    expect(card.toolPermission!.masked).toBe(1);
  });
  test("긴 입력에서 오래 걸리지 않는다", () => {
    const started = process.cpuUsage();
    for (const command of [`${"TOKEN=abcd; echo $TOKEN | cat; ".repeat(380)}| sh`, `${"$(".repeat(6_000)} sh`, `eval ${"a_token=abc$x ".repeat(850)}`, `${"'x' | ".repeat(2_000)}sh`]) maskSecrets(command);
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(4_000);
  });
});

test("되돌리기 어려운 명령은 지우는 명령과 다른 말로 알린다", async () => {
  for (const command of ["git reset --hard", "git reset HEAD~1 --hard", "git -C /tmp/x reset --hard", "git clean -fd", "git stash drop", "git stash clear", "git checkout -- .", "git checkout main -- src"])
    expect([command, riskyWord(command)?.undo]).toEqual([command, true]);
  for (const command of ["git reset HEAD a.txt", "git stash", "git stash pop", "git checkout main", "git checkout --quiet main"]) expect([command, riskyWord(command)]).toEqual([command, null]);
  expect(riskyWord("git reset --hard && rm -rf build")).toEqual({ word: "rm", undo: false });
  const { store, member, tp } = fixture();
  const pending = tp.request(member, ask("git reset --hard"));
  const card = store.listOpenToolPermissions()[0]!;
  expect(card.toolPermission).toMatchObject({ deletes: true, irreversible: true });
  expect(card.detail).toContain("되돌리기 어려운 명령이 들어 있습니다(git reset --hard).");
  expect(card.detail).not.toContain("지우는 명령");
  tp.answer(card.id, { choice: "deny" });
  await pending;
});

describe("화면 카드", () => {
  const screen = " Bash command\n │ for f in a b; do cat $f; done\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for: cat *\n   3. No\n esc to cancel";
  function prompt(outcomes: (ScreenPromptOutcome | Error)[] = ["sent"], extra: Partial<ScreenPromptInput> = {}) {
    const sent: ScreenPromptReply[] = [];
    const input: ScreenPromptInput = { fingerprint: "f1", screenText: screen, options: [{ n: 1, label: "Yes" }, { n: 2, label: "Yes, and don't ask again for: cat *" }, { n: 3, label: "No" }],
      answer: async reply => { sent.push(reply); const next = outcomes.shift(); if (!next || next instanceof Error) throw next ?? new Error("더 보내면 안 된다"); return next; }, ...extra };
    return { sent, input };
  }

  test("번호 선택지를 그대로 단추로 내고, 고른 번호를 한 번 보낸다. 같은 창은 다시 열지 않는다", async () => {
    const { store, member, tp, notices, notes } = fixture();
    const { sent, input } = prompt();
    const card = tp.openScreenPrompt(member, input)!;
    expect(card.options.map(o => [o.k, o.label])).toEqual([["opt1", "Yes"], ["opt2", "Yes, and don't ask again for: cat *"], ["opt3", "No"]]);
    expect(card.options[1]!.desc).toContain("앞으로도 같은 일은 묻지 않게");
    expect(card.toolPermission).toMatchObject({ source: "screen", expiresAt: null, acceptsText: false, truncated: false });
    expect(card.title).toBe("터미널 확인 창: Do you want to proceed?");
    expect(card.detail).toContain("for f in a b");
    expect(notices).toEqual(["결제 연동 도구 승인|터미널 확인 창: Do you want to proceed?"]);
    expect(tp.waiting(member.id)).toBe(true);
    expect(tp.openScreenPrompt(member, input)!.id).toBe(card.id);
    expect(await codeOf(() => tp.answerCard(card.id, { note: "글만" }))).toBe("tool_permission_choice_required");
    expect(await tp.answerCard(card.id, { choice: "opt1", note: "끝나면 보고" })).toMatchObject({ status: "delivered", choice: "opt1" });
    expect(sent).toEqual([{ kind: "option", option: 1 }]);
    expect(notes).toEqual(["끝나면 보고"]);
    expect(store.listActivity(member.id).at(-1)!.text).toBe("대표가 결재함에서 고른 답을 터미널에 눌렀습니다 · Yes");
    expect(tp.openScreenPrompt(member, input)).toBeNull();
    // 다음 창은 바로 연다.
    expect(tp.openScreenPrompt(member, { ...input, fingerprint: "f2" })).not.toBeNull();
  });

  test("결과를 모르면(던짐 포함) 답한 것으로 두고 터미널을 보라고 알린다. 다시 보내지 않는다", async () => {
    for (const outcome of ["unclear", new Error("끊김")] as const) {
      const { member, tp, notices, advance } = fixture();
      const { sent, input } = prompt([outcome]);
      const card = tp.openScreenPrompt(member, input)!;
      expect((await tp.answerCard(card.id, { choice: "opt3" })).status).toBe("delivered");
      expect(notices.at(-1)).toContain("터미널을 확인해 주세요");
      expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt3" }))).toBe("decision_closed");
      advance(19_000);
      expect(tp.openScreenPrompt(member, input)).toBeNull();
      expect(sent).toHaveLength(1);
      // 20초가 지나도 똑같은 창이 떠 있으면 앞 답의 결과를 모른다고 적은 새 카드를 연다.
      advance(1_000);
      const again = tp.openScreenPrompt(member, input)!;
      expect(again.id).not.toBe(card.id);
      expect(again.detail).toContain("이전 응답의 결과를 확인할 수 없습니다.");
      expect(again.toolPermission!.reasonText).toEqual({ code: "card.tool_permission.why_screen_again" });
      tp.closeScreenPrompt(member.id, "closed");
      // 막힘이 한 번 풀렸으면 다른 창이다.
      tp.memberStatus(member.id, "working");
      expect(tp.openScreenPrompt(member, input)!.detail).not.toContain("앞 답의 결과");
    }
  });

  test("대표가 터미널을 잡고 있거나 못 보냈으면 카드를 두고 알리고, 창이 바뀌었으면 닫는다", async () => {
    const { store, member, tp } = fixture();
    const { sent, input } = prompt(["controlled", "failed", "changed"]);
    const card = tp.openScreenPrompt(member, input)!;
    expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt1" }))).toBe("tool_permission_controlled");
    expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt1" }))).toBe("tool_permission_not_sent");
    expect(store.requireDecision(card.id).status).toBe("open");
    expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt1" }))).toBe("tool_permission_screen_changed");
    expect(store.requireDecision(card.id)).toMatchObject({ status: "closed", closedBy: "시스템" });
    expect(sent).toHaveLength(3);
  });

  test("보내는 동안 온 다른 답은 409, 상태 관측·닫기로 닫히지 않는다", async () => {
    const { store, member, tp } = fixture();
    let finish!: (outcome: ScreenPromptOutcome) => void;
    let calls = 0;
    const card = tp.openScreenPrompt(member, prompt([], { answer: () => { calls++; return new Promise(resolve => { finish = resolve; }); } }).input)!;
    const first = tp.answerCard(card.id, { choice: "opt1" });
    expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt3" }))).toBe("tool_permission_sending");
    tp.memberStatus(member.id, "gone");
    expect(tp.closeScreenPrompt(member.id, "closed")).toBe(false);
    expect(store.requireDecision(card.id).status).toBe("open");
    finish("sent");
    expect((await first).choice).toBe("opt1");
    expect(calls).toBe(1);
  });

  test("선택지를 못 읽은 창: Enter·Esc·글. 글은 한 줄로 보낸다", async () => {
    const { member, tp } = fixture();
    const replies: ScreenPromptReply[] = [];
    for (const [index, req] of [{ choice: "enter" }, { choice: "esc" }, { note: "첫 줄\n둘째 줄" }].entries()) {
      const { sent, input } = prompt(["sent"], { fingerprint: `k${index}`, options: [], screenText: "무엇을 할까요?" });
      const card = tp.openScreenPrompt(member, input)!;
      expect(card.options.map(o => o.k)).toEqual(["enter", "esc"]);
      expect(card.toolPermission!.acceptsText).toBe(true);
      expect(card.detail).toContain("메모에 적어 보내세요");
      await tp.answerCard(card.id, req);
      replies.push(...sent);
    }
    expect(replies).toEqual([{ kind: "key", key: "enter" }, { kind: "key", key: "esc" }, { kind: "text", text: "첫 줄 둘째 줄" }]);
  });

  test("다 보이지 않는 창에는 거절만 보낸다", async () => {
    const { member, tp } = fixture();
    const numbered = prompt(["sent"], { truncated: true, denyOptions: [3] });
    const card = tp.openScreenPrompt(member, numbered.input)!;
    expect(await codeOf(() => tp.answerCard(card.id, { choice: "opt1" }))).toBe("tool_permission_truncated");
    await tp.answerCard(card.id, { choice: "opt3" });
    expect(numbered.sent).toEqual([{ kind: "option", option: 3 }]);
    const unknown = prompt(["sent"], { fingerprint: "f2", truncated: true });
    const second = tp.openScreenPrompt(member, unknown.input)!;
    expect(second.options.at(-1)!.k).toBe("esc");
    expect(await codeOf(() => tp.answerCard(second.id, { choice: "opt3" }))).toBe("tool_permission_truncated");
    await tp.answerCard(second.id, { choice: "esc" });
    expect(unknown.sent).toEqual([{ kind: "key", key: "esc" }]);
  });

  test("훅 카드가 있거나 방금 답했으면 열지 않고, 창이 닫히거나 다른 창이 되면 닫는다", async () => {
    const { store, member, project, tp, advance } = fixture();
    const { input } = prompt();
    const hook = tp.request(member, ask("ls"));
    expect(tp.openScreenPrompt(member, input)).toBeNull();
    tp.answer(store.listOpenToolPermissions()[0]!.id, { choice: "deny" });
    await hook;
    expect(tp.openScreenPrompt(member, input)).toBeNull();
    advance(16_000);
    const first = tp.openScreenPrompt(member, input)!;
    const second = tp.openScreenPrompt(member, { ...input, fingerprint: "f2" })!;
    expect(store.requireDecision(first.id).closeReason).toContain("다른 내용으로 바뀌어");
    expect(tp.screenPrompt(member.id)).toEqual({ decisionId: second.id, fingerprint: "f2" });
    expect(tp.closeScreenPrompt(member.id, "closed", "f1")).toBe(false);
    store.patchMember(member.id, { status: "working" });
    tp.memberStatus(member.id, "working");
    await Bun.sleep(80);
    expect(store.requireDecision(second.id).closeReason).toContain("확인 창이 닫혀");
    // 시간이 지나도 저절로 닫히지 않는다.
    const third = tp.openScreenPrompt(member, { ...input, fingerprint: "f3" })!;
    advance(3_600_000);
    tp.sweep();
    expect(store.requireDecision(third.id).status).toBe("open");
    expect(tp.closeScreenPrompt(member.id, "gone")).toBe(true);
    store.patchProject(project.id, { archived: true });
    expect(tp.openScreenPrompt(member, { ...input, fingerprint: "f4" })).toBeNull();
  });

  test("화면 글은 비밀을 가리고 끝 30줄만 싣는다", () => {
    const tail = screenTail(`${Array.from({ length: 50 }, (_, i) => `줄 ${i}`).join("\n")}\nAPI_KEY=abcdef123456   \n\n`);
    expect(tail.split("\n")).toHaveLength(30);
    expect(tail).toEndWith("API_KEY=••••");
  });

  test("읽은 명령이 화면 끝 30줄에 다 보이지 않으면 옛 앱이 보는 본문에도 전문을 싣는다", () => {
    const { member, tp } = fixture();
    const command = ["rm -rf keep", ...Array.from({ length: 35 }, (_, i) => `echo 줄 ${i}`)].join("\n");
    const card = tp.openScreenPrompt(member, prompt([], { command, screenText: `${command}\n Do you want to proceed?` }).input)!;
    expect(card.detail).toContain(command);
    expect(card.toolPermission).toMatchObject({ command, truncated: false, deletes: true });
    expect(tp.openScreenPrompt(member, prompt([], { fingerprint: "s", command: "ls -la", screenText: " │ ls -la\n 진행할까요?" }).input)!.detail).not.toContain("실행하려는 명령");
  });

  test("다 보이지 않고 선택지도 못 읽었으면 Esc 만 낸다", () => {
    const { member, tp } = fixture();
    const card = tp.openScreenPrompt(member, prompt([], { options: [], truncated: true }).input)!;
    expect(card.options.map(o => o.k)).toEqual(["esc"]);
    expect(card.toolPermission!.acceptsText).toBe(false);
  });

  test("훅이 늦게 오면 같은 창의 화면 카드를 이어받아 한 장, 알림 한 번만 남긴다", async () => {
    const { store, member, tp, notices } = fixture();
    const screenCard = tp.openScreenPrompt(member, prompt().input)!;
    const pending = tp.request(member, ask("for f in a b; do cat $f; done"));
    const open = store.listOpenToolPermissions();
    expect(open.map(card => card.toolPermission!.source)).toEqual(["hook"]);
    expect(store.requireDecision(screenCard.id).closeReason).toContain("다시 올라와");
    expect(notices).toHaveLength(1);
    tp.answer(open[0]!.id, { choice: "allow" });
    expect(await pending).toMatchObject({ state: "allow" });
  });
  test("다른 창의 훅은 화면 카드를 건드리지 않는다. 답을 보내는 중인 창의 훅은 물러난다", async () => {
    const { store, member, tp } = fixture();
    let finish!: (outcome: ScreenPromptOutcome) => void;
    const card = tp.openScreenPrompt(member, prompt([], { answer: () => new Promise(resolve => { finish = resolve; }) }).input)!;
    const other = tp.request(member, ask("npm run build"));
    expect(store.listOpenToolPermissions()).toHaveLength(2);
    tp.answer(store.listOpenToolPermissions().find(one => one.id !== card.id)!.id, { choice: "deny" });
    await other;
    const sending = tp.answerCard(card.id, { choice: "opt1" });
    expect(await tp.request(member, ask("for f in a b; do cat $f; done"))).toEqual({ id: null, state: "closed" });
    finish("sent");
    expect((await sending).status).toBe("delivered");
  });

  test("직원의 열쇠로 화면 카드를 기다리거나 끊어 닫을 수 없다", async () => {
    const { store, member, tp } = fixture();
    const card = tp.openScreenPrompt(member, prompt().input)!;
    expect(await codeOf(() => tp.wait(member, card.id, AbortSignal.abort()))).toBe("tool_permission_owner_only");
    expect(store.requireDecision(card.id).status).toBe("open");
  });

  test("터미널에 넣은 글은 저장하지 않고, 같은 글의 재전송만 알아본다", async () => {
    const { store, member, tp } = fixture();
    const { input } = prompt(["sent"], { options: [], screenText: "비밀번호를 적어 주세요" });
    const card = tp.openScreenPrompt(member, input)!;
    expect(tp.sameTypedAnswer(card.id, { note: "맑은하늘7" })).toBeNull();
    const answered = await tp.answerCard(card.id, { note: "맑은하늘7" });
    expect(answered.note).toBe("터미널에 글을 보냈습니다(내용은 저장하지 않습니다)");
    expect(JSON.stringify([store.requireDecision(card.id), store.listActivity(member.id)])).not.toContain("맑은하늘7");
    expect([{ note: " 맑은하늘7" }, { note: "흐린하늘7" }, { choice: "enter" }].map(req => tp.sameTypedAnswer(card.id, req))).toEqual([true, false, false]);
  });

  test("0.4.0 설명: 읽은 명령으로 말하고, 어디서 접혔는지 몰라 명령이 비어도 지우는 일은 알린다. 직원의 말과 섞지 않는다", () => {
    const { store, member, tp } = fixture();
    const open = (fingerprint: string, extra: Partial<ScreenPromptInput>) => tp.openScreenPrompt(member, { ...prompt().input, fingerprint, tool: "Bash", ...extra })!.toolPermission!;
    const said = (info: { explainText?: ServerTextRef }) => store.renderText(info.explainText!);
    const read = open("a", { command: "rm -rf build", readings: ["rm -rf build"], description: "목록을 봅니다" });
    expect([said(read), read.deletes, read.description]).toEqual(["build 전체를 지우는 요청입니다", true, "목록을 봅니다"]);
    const folded = open("b", { command: null, readings: ["rm -rf build/aa bb", "rm -rf build/aabb"] });
    expect(folded).toMatchObject({ deletes: true });
    expect(folded).not.toHaveProperty("command");
    expect(said(folded)).toBe("파일이나 폴더를 지우는 요청입니다. 확인하지 못한 명령도 있으니 내용을 확인해 주세요");
    // 접힌 줄을 거의 확실히 이었어도 진짜 줄바꿈일 수 있으면 명령은 비우고, 이름은 말하되 확인해 달라고 한다.
    const likely = open("b2", { command: null, readings: ["rm -rf build/aa build/bb", "rm -rf build/aa\nbuild/bb"], likely: true });
    expect(likely).toMatchObject({ deletes: true });
    expect(likely).not.toHaveProperty("command");
    expect(said(likely)).toBe("build/aa 등 2개를 지우는 요청입니다. 확인하지 못한 명령도 있으니 내용을 확인해 주세요");
    // 못 읽은 창에는 '지우는 명령이 없다'고도 하지 않는다.
    const unread = open("c", { tool: null, command: null, readings: [] });
    expect(unread).not.toHaveProperty("deletes");
    expect(said(unread)).toBe("터미널에 뜬 질문에 답해 달라는 요청입니다. 내용을 확인해 주세요");
    // 다 보이지 않는 창에서는 이름을 말하지 않는다.
    expect(said(open("d", { command: "rm a.txt", truncated: true, denyOptions: [3] }))).toBe("파일이나 폴더를 지우는 요청입니다. 확인하지 못한 명령도 있으니 내용을 확인해 주세요");
  });
  test("0.4.0: 빈칸처럼 보이는 글자는 명령에서만 드러낸다. 터미널 화면과 선택지·직원의 말은 그대로다", () => {
    const { member, tp } = fixture(), base = prompt().input;
    const info = tp.openScreenPrompt(member, { ...base, tool: "Bash", command: "echo a\u00a0# ; ls", readings: ["echo a\u00a0# ; ls"], screenText: `${base.screenText}\n❯\u00a0끝`, description: "가\u00a0나" })!.toolPermission!;
    expect([info.command, info.screenText!.includes("❯\u00a0끝"), info.description]).toEqual(["echo a<U+00A0># ; ls", true, "가 나"]);
  });
  test("0.4.0 설명: 훅 카드의 '지우는 명령' 판정이 설명과 어긋나지 않는다", async () => {
    const { store, member, tp } = fixture();
    for (const [command, said, deletes, irreversible] of [
      ["git push origin :old", "원격 저장소의 브랜치나 태그를 지우는 요청입니다", true, undefined],
      ["git push -f", "원격 저장소의 기록을 강제로 덮어쓰는 요청입니다", true, true],
      ["cat a.txt", "a.txt 파일을 읽는 요청입니다", false, undefined],
    ] as const) {
      const pending = tp.request(member, ask(command));
      const card = store.listOpenToolPermissions()[0]!, info = card.toolPermission!;
      expect([store.renderText(info.explainText!), info.deletes, info.irreversible]).toEqual([said, deletes, irreversible] as never);
      expect(card.detail).toContain(irreversible ? "되돌리기 어려운 명령이 들어 있습니다(git push)" : deletes ? "지우는 명령이 들어 있습니다(git push)" : "지우는 명령은 보이지 않습니다");
      expect(card.title).toBe(`명령 실행: ${command}`);
      tp.answer(card.id, { choice: "deny" });
      await pending;
    }
    const edit = tp.request(member, { toolName: "Edit", toolInput: { file_path: `${member.cwd}/config.json`, old_string: "a", new_string: "b" } });
    const card = store.listOpenToolPermissions()[0]!;
    expect(store.renderText(card.toolPermission!.explainText!)).toBe("config.json 파일을 고치는 요청입니다");
    expect(card.toolPermission).not.toHaveProperty("deletes");
    tp.answer(card.id, { choice: "deny" });
    await edit;
  });
  test("서버를 다시 띄운 뒤 같은 창은 알림 없이 잇고, 다른 창은 알린다", () => {
    const first = fixture();
    const { input } = prompt();
    first.tp.openScreenPrompt(first.member, input);
    first.tp.dispose();
    const restarted = (notices: string[]) => { const tp = new ToolPermissions({ store: first.store, notify: () => notices.push("알림"), deliverNote: () => {} }); cleanups.push(() => tp.dispose()); return tp; };
    const quiet: string[] = [], second = restarted(quiet);
    expect(second.openScreenPrompt(first.member, input)!.status).toBe("open");
    expect(quiet).toEqual([]);
    second.dispose();
    const loud: string[] = [];
    restarted(loud).openScreenPrompt(first.member, { ...input, fingerprint: "다른 창" });
    expect(loud).toEqual(["알림"]);
  });
});
