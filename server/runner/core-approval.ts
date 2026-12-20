import { createHash } from "node:crypto";
import type { ApprovalPrompt } from "../../shared/types.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";

/**
 * 폴더 신뢰 창의 정확한 파서가 돌려주는 것. path 는 창에 보인 폴더(받아들인 경로 가운데 하나)다. 결재 카드 본문의 첫 줄도 이 경로다.
 */
export interface FolderTrustDialog { prompt: ApprovalPrompt; selected: number; path: string }

/**
 * Claude Code's observed plain-text setup menus only. No inferred menus.
 *
 * 2.1.319·2.1.322: `Accessing workspace:` / 경로 / `Quick safety check: …` / (설명·Security guide 줄) / `No, exit` · `Yes, I trust this folder` /
 * `Enter to confirm · Esc to cancel`. 2.1.322 puts an explanation row and a "Security guide" row between the question and the options; rows there
 * that are not one of the two options are not read as options. An empty folder shows no dialog at all (2.1.322).
 *
 * 2.1.353(12-21 실측, tests/fixtures/cli/claude/2.1.353): 가로줄 / `Trust this folder?` / 경로 / `Files here can run code without asking. Learn more` /
 * `No, exit` · `Yes, I trust this folder` / `enter to confirm · esc to cancel`(소문자). git 작업본(worktree) 안에서 띄우면 `Trust this repository?` 판이 뜨고
 * 선택지는 `Yes, I trust this repository`, 경로는 작업본이 아니라 본 저장소 폴더다. 제목 줄과 '예' 선택지의 낱말(folder·repository)이 짝으로 맞아야 한다.
 *
 * cwd: 창 경로로 받아들일 폴더(글자 그대로 한 줄 일치). 목록이면 그 가운데 하나와 맞으면 된다(작업본 팀장의 본 저장소 폴더, core.ts folderTrustPaths).
 */
export function claudeFolderTrust(screen: string, cwd: string | readonly string[]): FolderTrustDialog | null {
  if (screen.includes("\x1b")) return null;
  const rawLines = screen.split(/\r?\n/);
  const lines = rawLines.map((line) => line.trim());
  return claudeTrust322(screen, rawLines, lines, cwd) ?? claudeTrust353(screen, rawLines, lines, cwd);
}

/** 2.1.319·2.1.322 판(위 설명). */
function claudeTrust322(screen: string, rawLines: string[], lines: string[], cwd: string | readonly string[]): FolderTrustDialog | null {
  const heading = lines.indexOf("Accessing workspace:");
  if (heading < 0) return null;
  const question = lines.findIndex((line, i) => i > heading + 1 && line.startsWith("Quick safety check: Is this a project you created or one you trust?"));
  const path = question < 0 ? null : matchesWorkspacePath(rawLines, heading, question, cwd, 1);
  if (path === null) return null;
  const options = lines.flatMap((line, i) => {
    if (i <= question) return [];
    const match = /^(❯\s*)?(No, exit|Yes, I trust this folder)$/.exec(line);
    return match ? [{ index: i, label: match[2]!, selected: !!match[1] }] : [];
  });
  if (options.length !== 2 || options[0]!.label !== "No, exit" || options[1]!.label !== "Yes, I trust this folder" ||
      options.filter((option) => option.selected).length !== 1 || options[1]!.index !== options[0]!.index + 1) return null;
  if (lines.slice(options[1]!.index + 1).filter(Boolean).join("\n") !== "Enter to confirm · Esc to cancel") return null;
  return claudeTrustResult(screen, path, "Is this a project you created or one you trust?", options);
}

/**
 * 2.1.353 판(위 설명). 제목 줄과 설명 줄 사이는 경로 한 줄뿐(빈 줄 빼고), 설명 줄과 선택지 사이는 빈 줄뿐, 선택지 둘은 붙어 있고 하나만 골라져 있으며,
 * 그 아래는 안내 줄 하나뿐이어야 한다. 제목 줄이 여럿이면(다시 그린 창이 위에 남았다) 맨 아래 것을 본다.
 */
function claudeTrust353(screen: string, rawLines: string[], lines: string[], cwd: string | readonly string[]): FolderTrustDialog | null {
  const heading = lines.findLastIndex((line) => line === "Trust this folder?" || line === "Trust this repository?");
  if (heading < 0) return null;
  const noun = lines[heading] === "Trust this folder?" ? "folder" : "repository";
  const explanation = lines.findIndex((line, i) => i > heading + 1 && line.startsWith("Files here can run code without asking."));
  const path = explanation < 0 ? null : matchesWorkspacePath(rawLines, heading, explanation, cwd, 1);
  if (path === null) return null;
  // 설명 줄 아래 처음 나오는 글 줄이 첫 선택지여야 한다(그 사이에 다른 줄이 있으면 아래 선택지 대조에서 걸린다).
  const first = lines.findIndex((line, i) => i > explanation && line !== "");
  if (first < 0) return null;
  const options = [lines[first]!, lines[first + 1] ?? ""].map((line, i) => {
    const match = /^(❯\s*)?(No, exit|Yes, I trust this (?:folder|repository))$/.exec(line);
    return match ? { index: first + i, label: match[2]!, selected: !!match[1] } : null;
  });
  if (!options[0] || !options[1] || options[0].label !== "No, exit" || options[1].label !== `Yes, I trust this ${noun}` ||
      options.filter((option) => option!.selected).length !== 1) return null;
  if (lines.slice(first + 2).filter(Boolean).join("\n") !== "enter to confirm · esc to cancel") return null;
  return claudeTrustResult(screen, path, lines[heading]!, [options[0], options[1]]);
}

function claudeTrustResult(screen: string, path: string, question: string, options: { label: string; selected: boolean }[]): FolderTrustDialog {
  return {
    selected: options.findIndex((option) => option.selected),
    path,
    prompt: {
      // 0.2.6 Y: 문장은 오류 표의 대표 문장(앱은 영어 화면에서 같은 코드의 영어로 바꾼다. CLIApproval.swift).
      // 본문의 경로는 창에 보인 경로다(2.1.353 의 repository 판은 작업본이 아니라 본 저장소 폴더를 보인다).
      title: ERROR_CODES.approval_folder_trust.ko,
      body: `${path}\n${ERROR_CODES.approval_folder_trust_detail.ko}`,
      question,
      options: options.map((option, i) => ({ n: i + 1, label: option.label, reject: i === 0 })),
      fingerprint: createHash("sha256").update(screen).digest("hex").slice(0, 24),
    },
  };
}

/**
 * 실측한 Codex 판의 폴더 신뢰 창: 둘째 선택지와 맨 아래 안내 줄이 짝으로 맞아야 한다.
 * 0.166: `2. Quit` / `enter continue · esc quit`. 0.172: `2. Back to Agent Command Center` / `enter continue · esc back`
 * (tests/fixtures/cli/codex/0.172.0/folder-trust.txt). 둘째 선택지는 어느 판이든 신뢰하지 않음(reject)이다.
 */
const CODEX_TRUST_MENUS: readonly { reject: string; hint: string }[] = [
  { reject: "Quit", hint: "enter continue · esc quit" },
  { reject: "Back to Agent Command Center", hint: "enter continue · esc back" },
];
/** Observed Codex 0.166·0.172 folder menus; only an explicit owner answer sends keys. cwd 는 claudeFolderTrust 와 같다(받아들일 경로). */
export function codexFolderTrust(screen: string, cwd: string | readonly string[]): FolderTrustDialog | null {
  if (screen.includes("\x1b")) return null;
  const rawLines = screen.split(/\r?\n/);
  const lines = rawLines.map(line => line.trim());
  const heading = lines.indexOf("Folder access");
  if (heading < 0) return null;
  const question = lines.slice(heading + 2).findIndex(line => line.startsWith("Trust this folder?"));
  if (question < 0) return null;
  const start = heading + 2 + question;
  const path = matchesWorkspacePath(rawLines, heading, start, cwd, 2);
  if (path === null) return null;
  const options = lines.flatMap((line, i) => {
    if (i <= start) return [];
    const match = /^(›\s*)?([12])\. (Trust and continue|Quit|Back to Agent Command Center)$/.exec(line);
    return match ? [{ index: i, n: Number(match[2]), label: match[3]!, selected: !!match[1] }] : [];
  });
  const menu = CODEX_TRUST_MENUS.find(item => item.reject === options[1]?.label);
  if (!menu || options.length !== 2 || options.some((o, i) => o.n !== i + 1) || options[0]!.label !== "Trust and continue" ||
      options.filter(o => o.selected).length !== 1 || options[1]!.index !== options[0]!.index + 1 ||
      lines.slice(options[1]!.index + 1).filter(Boolean).join("\n") !== menu.hint) return null;
  const explanation = lines.slice(start, options[0]!.index).filter(Boolean).join(" ");
  if (!explanation.includes("Codex can read, edit, and run files here") || !explanation.endsWith("Your trust decision will be saved.")) return null;
  return { selected: options.findIndex(o => o.selected), path, prompt: {
    title: ERROR_CODES.approval_folder_trust.ko, body: `${path}\n${explanation}`, question: "Trust this folder?",
    options: options.map(o => ({ n: o.n, label: o.label, reject: o.label === menu.reject })),
    fingerprint: createHash("sha256").update(screen).digest("hex").slice(0, 24),
  } };
}

/**
 * Only a complete, unpadded single row can establish the workspace path. 받아들일 경로(cwd, 목록이면 그 가운데 하나)와 글자 그대로 맞으면 그 경로,
 * 아니면 null.
 */
function matchesWorkspacePath(lines: string[], heading: number, question: number, cwd: string | readonly string[], indent: number): string | null {
  const rows = lines.slice(heading + 1, question);
  while (rows.length && /^ *$/.test(rows[0]!)) rows.shift();
  while (rows.length && /^ *$/.test(rows.at(-1)!)) rows.pop();
  if (rows.length !== 1) return null;
  const path = rows[0]!;
  // terminal.read does not distinguish padding from a real filename space, or
  // soft wraps from separate rows. Trimming/joining could approve another cwd.
  // Even an exact row at the 160-cell edge could have a clipped continuation.
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(path) || /\s$/u.test(path) || Bun.stringWidth(path) >= 160) return null;
  const accepted = typeof cwd === "string" ? [cwd] : cwd;
  return accepted.find(candidate => candidate.startsWith("/") && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(candidate) && !/\s$/u.test(candidate) &&
    (path === candidate || path === " ".repeat(indent) + candidate)) ?? null;
}

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b./g;
// repository: Claude Code 2.1.353 이 git 작업본에서 띄우면 'Trust this repository?' 로 묻는다(안내에만 쓴다).
const TRUST_WORDING = /\btrust(?:ed|ing)?\b[^\n]{0,80}\b(?:folder|directory|workspace|files|project|repository)\b|\b(?:folder|directory|workspace|project|repository)\b[^\n]{0,80}\btrust(?:ed)?\b|^\s*Accessing workspace:\s*$|^\s*Folder access\s*$/im;
/** An option row carrying the selection mark of a CLI menu (Claude `❯`, Codex `›`), optionally inside a drawn box. */
const SELECTED_OPTION = /^\s*[│┃]?\s*[❯›]\s*\S/;
/**
 * Guidance only. Says that the bottom of the screen reads like a folder-trust dialog of some CLI version, so the
 * owner can be told to open the terminal and answer it. It never yields options or keys: only the exact parsers
 * above may answer a dialog.
 *
 * Trust wording alone is not a dialog: a start banner's path (`directory: ~/workspace/trust-api`) or a sentence in
 * the conversation reads the same. A dialog is a menu, so a selected option row must sit among the last rows, below
 * the wording. A composer also starts with that mark, so the caller must first rule out a visible input box
 * (`trustDialogLike` in core.ts): a real folder-trust dialog has none.
 *
 * selectedOption: 고른 줄의 모양. 기본은 Claude·Codex 의 표시(❯·›)다. Antigravity CLI 는 `> 1. …` 로 그려 부르는 쪽이 그 모양을 넘긴다.
 */
export function looksLikeFolderTrust(screen: string, selectedOption: RegExp = SELECTED_OPTION): boolean {
  const lines = screen.replace(ANSI, "").split(/\r?\n/).filter(line => line.trim()).slice(-40);
  const selected = lines.findLastIndex(line => selectedOption.test(line));
  if (selected < 1 || lines.length - 1 - selected > 8) return false;
  return TRUST_WORDING.test(lines.slice(0, selected).join("\n"));
}

/** 알림·기록에 쓸 한 줄 요약. 예: "폴더 신뢰 확인: /work/app · 이 폴더에서 AI가 파일을 읽고 고치고 실행할 수 있게 됩니다" */
export function approvalSummary(a: ApprovalPrompt, max = 160): string {
  const lines = a.body.split("\n").map((l) => l.trim()).filter((l) => l && !/^Tip:/.test(l));
  // 명령·파일 이름처럼 가장 구체적인 줄은 보통 마지막 쪽이다. 짧은 창이면 다 붙인다.
  const detail = lines.length <= 2 ? lines.join(" · ") : lines[lines.length - 1]!;
  const s = [a.title, detail].filter(Boolean).join(": ");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 0.2.13: Claude Code's account-switch prompt on resume, and which row IAMCEO picks. */
export interface ClaudeAccountSwitch { stage: "choose" | "confirm"; selected: number; target: number }

/**
 * Claude Code 2.1.341 asks this when it reopens a session that was started under a different Claude account than the
 * one now logged in. Observed 2026-12-11: after IAMCEO reopened sessions in the same conversation, six members waited
 * on this prompt, and IAMCEO did not recognize it ("status unknown").
 *   choose:  "This session belongs to another account" / Started as … / Logged in as … / Exit Claude Code · Change login ·
 *            Copy to … and continue · Continue, and don't ask again for … → … / "Enter to confirm · Esc to exit"
 *   confirm: "Continue this session as …?" / explanation (… You won't be asked again …) / Continue · Go Back /
 *            "Enter to confirm · Esc to cancel"
 * IAMCEO always reopens in the same conversation, including after an account switch (the owner chose this on
 * 2026-12-11). So it picks "Continue, and don't ask again" (target 3), then "Continue" (target 0).
 * Only an exact match counts: anything else on the screen, a different row order, more or fewer rows, or not exactly
 * one selected row returns null. The caller sends no key for null.
 */
export function claudeAccountSwitch(screen: string): ClaudeAccountSwitch | null {
  if (screen.includes("\x1b")) return null;
  const lines = screen.split(/\r?\n/).map((line) => line.trim());
  const rowsAfter = (start: number) => lines.slice(start + 1).filter(Boolean);
  const pick = (rows: string[], patterns: RegExp[], footer: string): number | null => {
    if (rows.length !== patterns.length + 1 || rows.at(-1) !== footer) return null;
    let selected = -1;
    for (let i = 0; i < patterns.length; i++) {
      const match = /^(❯\s*)?(.+)$/.exec(rows[i]!)!;
      if (!patterns[i]!.test(match[2]!)) return null;
      if (match[1]) { if (selected >= 0) return null; selected = i; }
    }
    return selected >= 0 ? selected : null;
  };
  const choose = lines.lastIndexOf("This session belongs to another account");
  const confirm = lines.findLastIndex((line) => /^Continue this session as \S.*\?$/.test(line));
  if (choose >= 0 && choose > confirm) {
    const rows = rowsAfter(choose);
    if (!/^Started as\s+\S/.test(rows[0] ?? "") || !/^Logged in as\s+\S/.test(rows[1] ?? "")) return null;
    const selected = pick(rows.slice(2), [/^Exit Claude Code$/, /^Change login$/, /^Copy to \S.* and continue$/, /^Continue, and don't ask again for \S.*$/], "Enter to confirm · Esc to exit");
    return selected === null ? null : { stage: "choose", selected, target: 3 };
  }
  if (confirm >= 0) {
    const rows = rowsAfter(confirm);
    const options = rows.findIndex((row) => /^(❯\s*)?Continue$/.test(row));
    if (options < 1 || !rows.slice(0, options).join(" ").includes("You won't be asked again")) return null;
    const selected = pick(rows.slice(options), [/^Continue$/, /^Go Back$/], "Enter to confirm · Esc to cancel");
    return selected === null ? null : { stage: "confirm", selected, target: 0 };
  }
  return null;
}
