import { describe, expect, test } from "bun:test";
import { claudeAccountSwitch, claudeFolderTrust, codexFolderTrust } from "../server/runner/core-approval.ts";
import { accountChooseScreen, accountConfirmScreen, idleAfterAccountScreen } from "./fixtures/claude-account-switch.ts";
import { folderTrustPathCases } from "./fixtures/folder-trust-paths.ts";
import { wrappedTrustScreens } from "./fixtures/folder-trust-160.ts";

function screen(cli: "claude" | "codex", rows: readonly string[]): string {
  return cli === "claude"
    ? ` Accessing workspace:\n${rows.join("\n")}\n Quick safety check: Is this a project you created or one you trust?\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel\n`
    : `  Folder access\n${rows.join("\n")}\n  Trust this folder? Codex can read, edit, and run files here. Your trust decision will be saved.\n› 1. Trust and continue\n  2. Quit\n  enter continue · esc quit\n`;
}

for (const cli of ["claude", "codex"] as const) {
  const parse = cli === "claude" ? claudeFolderTrust : codexFolderTrust;
  for (const item of folderTrustPathCases) test(`${cli}: ${item.name}`, () => {
    const rows = [...item.rows];
    if (cli === "codex" && rows[0]!.startsWith(" ")) rows[0] = " " + rows[0];
    const raw = screen(cli, rows);
    const result = parse(raw, item.cwd);
    if (!item.accepted) { expect(result).toBeNull(); return; }
    expect(result).toMatchObject({ selected: 0, prompt: { title: "폴더 신뢰 확인", body: expect.stringContaining(item.cwd + "\n") } });
    for (const other of [item.cwd + "/other", item.cwd.slice(0, -1), item.cwd.replace("/tmp/", "/elsewhere/")]) {
      expect(parse(raw, other)).toBeNull();
    }
    expect(parse(raw.replace("\n", "\r\n"), item.cwd)).not.toBeNull();
    expect(parse("\x1b[0m" + raw, item.cwd)).toBeNull();
    expect(parse(raw.replace(cli === "claude" ? "❯" : "›", " "), item.cwd)).toBeNull();
    expect(parse(raw.replace(cli === "claude" ? "Yes, I trust this folder" : "2. Quit", "Unknown option"), item.cwd)).toBeNull();
  });

  for (const snapshot of wrappedTrustScreens) test(`${cli}: existing ${snapshot.pathRows}-row 160-column snapshot`, () => {
    for (const padded of [false, true]) {
      const raw = padded ? snapshot[cli].split("\n").map(row => row.padEnd(160)).join("\n") : snapshot[cli];
      expect(parse(raw, snapshot.cwd)).toBeNull();
      expect(parse(raw, snapshot.cwd + "/other")).toBeNull();
      expect(parse(raw, snapshot.cwd.slice(0, -1))).toBeNull();
      expect(parse(raw, snapshot.cwd.replace("long project", "longproject"))).toBeNull();
    }
  });
}

describe("0.2.13 Claude '다른 계정 세션' 창(claudeAccountSwitch)", () => {
  test("고르기 창: 놓인 줄과 고를 줄(Continue, and don't ask again = 4번째)", () => {
    for (const selected of [0, 1, 2, 3]) expect(claudeAccountSwitch(accountChooseScreen(selected))).toEqual({ stage: "choose", selected, target: 3 });
  });
  test("확인 창: Go Back 에 놓여 나온다, 고를 줄은 Continue", () => {
    expect(claudeAccountSwitch(accountConfirmScreen(1))).toEqual({ stage: "confirm", selected: 1, target: 0 });
    expect(claudeAccountSwitch(accountConfirmScreen(0))).toEqual({ stage: "confirm", selected: 0, target: 0 });
  });
  test("정확히 그 창일 때만: 줄이 다르거나 많거나 적거나, 고른 줄이 없거나 둘이면 모른다", () => {
    const rows = ["Exit Claude Code", "Change login", "Copy to new@example.com and continue", "Continue, and don't ask again for old@example.com → new@example.com"];
    expect(claudeAccountSwitch(accountChooseScreen(0, [...rows, "Something new"]))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0, rows.slice(0, 3)))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0, [rows[0]!, rows[1]!, rows[3]!, rows[2]!]))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(9))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0).replace("  Change login", "❯ Change login"))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0).replace("Esc to exit", "Esc to cancel"))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0) + "\n  more text below\n")).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0).replace("  Logged in as  new@example.com\n", ""))).toBeNull();
    expect(claudeAccountSwitch(accountConfirmScreen(1).replace("You won't be asked again", "You will be asked"))).toBeNull();
    expect(claudeAccountSwitch(accountConfirmScreen(1).replace("Go Back", "Cancel"))).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0).replace("Exit", "\x1b[1mExit"))).toBeNull();
    expect(claudeAccountSwitch(idleAfterAccountScreen)).toBeNull();
    expect(claudeAccountSwitch(trustLikeScreen)).toBeNull();
  });
  test("위쪽 대화에 같은 글귀가 남아 있어도 화면 맨 아래의 창만 읽는다", () => {
    expect(claudeAccountSwitch(accountChooseScreen(0) + idleAfterAccountScreen)).toBeNull();
    expect(claudeAccountSwitch(accountChooseScreen(0).replace("  지금은 대기 중입니다.", "  This session belongs to another account"))).toEqual({ stage: "choose", selected: 0, target: 3 });
    expect(claudeAccountSwitch(accountChooseScreen(2) + accountConfirmScreen(1))).toEqual({ stage: "confirm", selected: 1, target: 0 });
  });
});
const trustLikeScreen = " Accessing workspace:\n /tmp\n Quick safety check: Is this a project you created or one you trust?\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel\n";
