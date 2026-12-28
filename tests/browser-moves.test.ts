// 0.5.0: 끌기·올리기·되묻는 창·쪽 넘기기의 판단(moves.ts). 진짜 화면에서 되는지는 scripts/browser-team-smoke.ts 의 '옮기기·물음·올리기·쪽 넘기기'가 본다.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserSchema } from "../server/agent-tools.ts";
import { again as same, around, dialogReply, joined, joinPage, labels, leapt, pagerOf, pressed, stitch, turnAt, turnOf, uploadable } from "../server/site-browser/moves.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-moves-"))), cwd = join(root, "일");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "글"); };
const lines = (...texts: string[]) => texts.map(text => ({ text }));

describe("올리기", () => {
  test("작업 폴더 안의 보통 파일과 받아 둔 파일만 올린다", () => {
    for (const path of ["표.csv", "문서/계약.pdf", ".iamceo/work/2026-12-28-browser/양식.csv"]) { put(join(cwd, path)); expect(uploadable(cwd, path)).toEqual({ path: join(cwd, path), bytes: 3 }); }
    expect(uploadable(cwd, join(cwd, "표.csv"))).toMatchObject({ bytes: 3 });
  });
  test("밖의 것, 밖을 가리키는 바로가기, 폴더, 숨은 것, 열쇠는 올리지 않는다", () => {
    put(join(root, "밖.txt")); symlinkSync(join(root, "밖.txt"), join(cwd, "안처럼.txt"));
    for (const path of [".env", ".env.local", ".git/config", ".iamceo/run/x", ".iamceo/work/.env", "키/server.pem", "키/id_rsa", "AuthKey.p8", "credentials.json"]) put(join(cwd, path));
    for (const path of ["../밖.txt", join(root, "밖.txt"), "안처럼.txt", "문서", "없음.txt", ".env", ".env.local", ".git/config", ".iamceo/run/x", ".iamceo/work/.env", "키/server.pem", "키/id_rsa", "AuthKey.p8", "credentials.json"]) expect([path, typeof uploadable(cwd, path)]).toEqual([path, "string"]);
  });
});
describe("되묻는 창", () => {
  test("적어 둔 답만 차례로 하고, 모르는 물음은 취소한다", () => {
    expect(dialogReply("confirm", "지울까요?", "확인", false).ok).toBe(true); expect(dialogReply("confirm", "지울까요?", "취소", true).ok).toBe(false);
    expect(dialogReply("confirm", "지울까요?", undefined, false).ok).toBe(false); expect(dialogReply("confirm", "지울까요?", undefined, true).ok).toBe(true);
    expect(dialogReply("prompt", "까닭은?", "쓰지 않음", false)).toMatchObject({ ok: true, text: "쓰지 않음" }); expect(dialogReply("confirm", "지울까요?", "쓰지 않음", false).ok).toBe(false);
  });
  test("비밀번호를 묻는 창에는 글을 적지 않는다", () => { for (const said of ["비밀번호를 입력하세요", "인증 번호", "Enter your PIN"]) expect(dialogReply("prompt", said, "1234", true)).toMatchObject({ ok: false }); });
});
describe("쪽 넘기기", () => {
  test("넘기는 단추만 되풀이해 누른다", () => {
    for (const name of ["다음", "다음 >", "더 보기", "후기 더 보기 (20/180)", "Load more", "Next", "›", "3"]) expect([name, !!turnOf(name)]).toEqual([name, true]);
    for (const name of ["다음 단계", "결제하기", "신청", "삭제", "더 구매하기", "보내기", "다음에 주문", ""]) expect([name, !!turnOf(name)]).toEqual([name, false]);
  });
  test("줄에서 누를 것의 이름을 읽고, 누를 수 없으면 끝이다", () => {
    expect(labels(lines("[e1] 이전 [e2] 1 (고름) [e3] 단추 다음 (못 누름) | [e4] 끝"))).toEqual([{ n: "e1", name: "이전", off: false }, { n: "e2", name: "1", off: false }, { n: "e3", name: "다음", off: true }, { n: "e4", name: "끝", off: false }]);
    const next = turnOf("다음")!; expect(turnAt(lines("[e3] 단추 다음 (못 누름)"), next)).toBeNull(); expect(turnAt(lines("[e3] 다음", "글", "[e9] 다음"), next)).toBe("e9");
  });
  test("쪽 번호가 늘어선 줄을 읽어 바로 다음 쪽을 먼저 누른다", () => {
    const seq = (text: string) => { const turn = turnOf("다음 ▶")!; return turnAt(lines(text), turn); };
    expect(seq("1 · [e2] 2 · [e3] 3 · [e4] 4 · [e5] 5 [e6] 다음 ▶")).toBe("e2"); expect(seq("[e1] 1 · [e4] 4 · 5 [e6] 다음 ▶")).toBe("e6"); expect(seq("[e1] ◀ 이전 6 · [e7] 7 [e9] 다음 ▶")).toBe("e7");
    const turn = turnOf("다음 ▶")!; turnAt(lines("1 [e2] 2 [e3] 다음 ▶"), turn); expect(turnAt(lines("[e1] ◀ 이전 11 · [e2] 12"), turn)).toBe("e2"); expect(turnAt(lines("[e1] ◀ 이전 [e2] 11 · 12"), turn)).toBeNull();
    expect(turnAt(lines("[e1] 1", "[e2] 2 (고름)", "[e3] 3", "[e4] 단추 다음"), turnOf("다음")!)).toBe("e3"); expect(turnAt(lines("[e1] 4 · 5 [e2] 단추 다음 (못 누름)"), turnOf("다음")!)).toBeNull();
    const number = turnOf("2")!; expect(turnAt(lines("1 [e2] 2 [e3] 다음"), number)).toBe("e2"); expect(turnAt(lines("[e2] 4 · 5 [e3] 다음"), number)).toBe("e3");
    expect(pagerOf(lines("연필 | 12", "[e1] 3학년 2반", "2026.12.28"))).toBeNull();
  });
  test("지금 쪽을 알 수 없는데 번호를 모두 건너뛰면 안다", () => {
    const a = lines("[e1] 1 [e2] 2 [e3] 3 [e4] 다음"), b = lines("[e5] 이전 [e6] 4 [e7] 5 [e8] 6 [e9] 다음"); expect(leapt(a, b, turnOf("다음")!)).toBe(true); expect(leapt(a, a, turnOf("다음")!)).toBe(false);
  });
  test("둘레의 글이 같은 것만 같은 것으로 본다", () => {
    const near = around(lines("줄 1번", "[e1] 고르기", "줄 2번", "[e2] 고르기")), again = around(lines("줄 1번", "[e8] 고르기", "줄 2번", "[e9] 고르기")); expect(near.get("e2")).toEqual(again.get("e9")!); expect(near.get("e1")).not.toEqual(near.get("e2")!);
    const refs = (...texts: string[]) => new Map([...around(lines(...texts))].map(([n, side]) => [n, { role: "button", around: side }])), old = refs("머리", "줄 3번", "[e1] 고르기", "줄 4번", "[e2] 고르기", "줄 5번", "[e3] 고르기"), find = (now: ReturnType<typeof refs>, n: string) => same(now, old.get(n)!, old.values());
    const moved = refs("머리", "줄 1번", "[e4] 고르기", "줄 2번", "[e5] 고르기", "줄 3번", "[e6] 고르기", "줄 4번", "[e7] 고르기", "줄 5번", "[e8] 고르기"); expect([find(moved, "e1"), find(moved, "e3")]).toEqual(["e6", "e8"]);
    expect(find(refs("머리", "줄 8번", "[e4] 고르기", "줄 9번", "[e5] 고르기"), "e2")).toBeNull();
    const twins = refs("같은 줄", "[e1] 고르기", "같은 줄", "[e2] 고르기", "같은 줄", "[e3] 고르기", "같은 줄", "[e4] 고르기", "같은 줄", "[e5] 고르기", "같은 줄", "[e6] 고르기"); expect(same(twins, twins.get("e3")!, twins.values())).toBeNull();
  });
  const page = (n: number, rows: string[]) => lines("[e1] 홈", "### 공고", "표 (4줄)", "번호 | 값", ...rows, `[e${n}] 다음`, "바닥 글"), next = turnOf("다음")!;
  test("쪽이 바뀌면 그 쪽의 줄만 잇고, 앞 쪽과 우연히 같은 줄도 버리지 않는다", () => {
    const a = page(5, ["1 | 가", "2 | 나", "3 | 끝"]), b = page(6, ["1 | 가", "5 | 라", "3 | 끝"]), parts = [[...a]]; expect(joinPage(parts, a, b, next)).toBe(false);
    const out = joined(parts).map(l => l.text); expect(out.filter(t => /^\d/.test(t))).toEqual(["1 | 가", "2 | 나", "3 | 끝", "1 | 가", "5 | 라", "3 | 끝"]); expect(out.filter(t => t.includes("홈"))).toHaveLength(1);
  });
  test("쪽마다 카드가 이어지면 첫 카드의 별점과 끝 카드의 단추가 앞 쪽과 같아도 버리지 않는다", () => {
    const card = (star: number, id: string) => [`(별점 ${star}점)`, id, "[e3] 담당 지정"], see = (...cards: string[][]) => lines("[e1] 홈", "후기", ...cards.flat(), "[e9] 다음", "바닥 글"), a = see(card(5, "V1"), card(1, "V2")), b = see(card(5, "V3"), card(2, "V4")), parts = [[...a]];
    joinPage(parts, a, b, next); const out = joined(parts).map(l => l.text.replace(/^\[e\d+\] /, "")); expect(out.filter(t => t.startsWith("(별점"))).toEqual(["(별점 5점)", "(별점 1점)", "(별점 5점)", "(별점 2점)"]); expect(out.filter(t => t === "담당 지정")).toHaveLength(4); expect(out.filter(t => t === "홈")).toHaveLength(1);
  });
  test("누른 단추의 줄만 뺀다: 카드마다 있는 같은 이름의 단추와 그 줄의 글은 둔다", () => {
    const more = turnOf("더 보기")!; expect(pressed(lines("후기 1", "[e1] 더 보기", "후기 2", "[e2] 더 보기", "바닥"), more).map(l => l.text)).toEqual(["후기 1", "[e1] 더 보기", "후기 2", "바닥"]);
    expect(pressed(lines("후기 1 [e1] 더 보기", "바닥"), more)).toHaveLength(2); expect(pressed(lines("후기 1", "바닥"), more)).toHaveLength(2);
  });
  test("머리글과 꼬리글이 화면마다 바뀌어도 모은 줄을 자르지 않는다", () => {
    for (let seed = 1; seed <= 80; seed++) {
      let s = seed * 104_729; const pick = (n: number) => (s = (s * 1_103_515_245 + 12_345) & 0x7fffffff) % n, n = 20 + pick(80), see = (at: number) => lines("상점", ...(pick(2) ? [`${pick(9)}명이 보는 중`] : []), ...Array.from({ length: Math.min(9, n - at) }, (_, i) => [`물건 ${at + i}`, "담기"]).flat(), ...(pick(2) ? [`남은 시간 ${pick(60)}초`, "불러오는 중"] : []), "바닥 글");
      let window = see(0), got = window; for (let at = 0; at + 9 < n;) { at = Math.min(n - 9, at + 1 + pick(8)); const next = see(at); got = stitch(got, window, next); window = next; }
      const text = got.map(l => l.text); expect([...new Set(text.filter(t => t.startsWith("물건")))]).toEqual(Array.from({ length: n }, (_, i) => `물건 ${i}`)); expect(text.filter(t => t === "담기").length).toBeGreaterThanOrEqual(n);
    }
  });
  test("이어 붙는 화면은 한 번만 준다: 센 수가 바뀌거나 마지막에 단추가 사라져도", () => {
    const more = turnOf("더 보기 (2/5)")!, a = lines("글 1", "글 2", "[e1] 단추 더 보기 (2/5)"), b = lines("글 1", "글 2", "글 3", "글 4", "[e2] 단추 더 보기 (4/5)"), c = lines("글 1", "글 2", "글 3", "글 4", "글 5", "글 6"), parts = [[...a]];
    expect([joinPage(parts, a, b, more), joinPage(parts, b, c, more)]).toEqual([true, true]); expect(joined(parts)).toEqual(c);
  });
});
test("도구는 빠진 칸을 받지 않는다", () => {
  const ok = (value: unknown) => BrowserSchema.safeParse(value).success;
  expect([ok({ action: "drag", n: "g1", to: "2호차" }), ok({ action: "upload", n: "e1", files: ["a.csv"] }), ok({ action: "read", all: true, next: "다음" })]).toEqual([true, true, true]);
  expect([ok({ action: "drag", n: "g1" }), ok({ action: "upload", n: "e1" }), ok({ action: "read", next: "다음" }), ok({ action: "upload", files: ["a"] })]).toEqual([false, false, false, false]);
});
