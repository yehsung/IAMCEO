// 0.3.5 자동 검사 T9: 대표가 그대로 쓰라고 준 글(전문·바꾸기)과 자료를 견준다(.pumasi/checks-035/SPEC-0.3.5.md 5절·9-1).
// 글자를 맞추는 규칙은 tests/checks-owner-text.test.ts 가 보고, 여기는 post·ask·file·읽기 API 에 이은 흐름을 본다. 대표 글과 자료는 모두 지어낸 문장이다.
import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Decision, FileDoc, OwnerRequest, OwnerRequestList, RequestItemsResult } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { Store } from "../server/store.ts";
import { exportProjectZip } from "../server/lifecycle/project-data.ts";
import { ensureKeeps, ownerTextAsk, requestItems, reviewPostText } from "../server/flows/text-checks.ts";
import { assigned, checksOn, ok, ONE, posts, refused, reports, requested, rest, SPEED, TWO, type Checks } from "./checks-fixture.ts";
import { httpApi, until, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
const ORDER = "(이 쪽은 설명이 길어 보이니 숫자를 크게 보이게 해줘)";
const PAGES = [
  ["저희 서비스는 문제를 풀며 배우는 앱입니다.", "하루에 다섯 문제씩만 풀면 충분합니다.", "처음 쓰는 분도 일 분 안에 시작할 수 있습니다."],
  ["틀린 문제는 사흘 뒤에 다시 나옵니다.", "그래서 잊을 때쯤 한 번 더 떠올리게 됩니다.", "두 번 맞힌 문제는 목록에서 조용히 사라집니다."],
  ["선생님은 반 전체의 진도를 한눈에 봅니다.", "막힌 학생에게 먼저 말을 걸 수 있습니다.", "숙제는 버튼 하나로 모두에게 나눠 줄 수 있습니다."],
  ["지금 이용자는 천 명입니다.", ORDER, "한 달에 한 번은 이용자와 직접 이야기합니다."],
  ["부모님은 매주 일요일 저녁에 요약을 받습니다.", "요약에는 이번 주에 푼 문제와 틀린 문제가 들어 있습니다.", "길게 읽지 않아도 아이의 상태를 알 수 있습니다."],
  ["앞으로는 말하기 연습도 넣을 계획입니다.", "발음은 녹음한 소리와 나란히 들려줍니다.", "다음 봄에는 학교 열 곳과 함께 시작합니다."],
  ["가격은 한 달에 커피 두 잔 값입니다.", "형제가 함께 쓰면 두 번째부터는 절반만 받습니다.", "언제든 그만둘 수 있고 남은 날은 돌려드립니다."],
  ["저희는 네 명이 이 앱을 만들고 있습니다.", "모두 아이를 가르쳐 본 경험이 있습니다.", "배우는 일이 즐거워지도록 끝까지 다듬겠습니다."],
  ["작년 가을에 처음 열었을 때는 문제가 삼백 개뿐이었습니다.", "지금은 과목마다 단원별로 나뉜 문제를 골라 풀 수 있습니다.", "새 문제는 매주 화요일 아침에 선생님 두 분이 살핀 뒤 올립니다."],
  ["궁금한 점은 앱 안의 물음표를 누르면 바로 물을 수 있습니다.", "답은 하루를 넘기지 않으려고 애쓰고 있습니다.", "끝까지 들어 주셔서 고맙습니다."],
];
const SCRIPT = PAGES.map((lines, i) => [`${i + 1}쪽`, ...lines].join("\n")).join("\n\n") + "\n\n이대로 장표 만들어봐";
const FIRST = PAGES[0]![0]!;
/** 장표 html. edits 는 문장 바꾸기(빈 글이면 뺀다), extra 는 1쪽 둘째 문장 뒤에 끼우는 문장. */
function deck(edits: Record<string, string> = {}, extra: string[] = []): string {
  const line = (s: string) => { const now = edits[s] ?? s; return now ? `<p>${now}</p>` : ""; };
  return `<!doctype html><title>장표</title>${PAGES.map((lines, i) => `<section><h2>${i + 1}쪽</h2>${lines.filter(l => l !== ORDER).map((l, j) => line(l) + (i === 0 && j === 1 ? extra.map(line).join("") : "")).join("")}</section>`).join("\n")}`;
}
/** 절반쯤만 같은 앞선 초안. */
const DRAFT = deck(Object.fromEntries(PAGES.slice(6).flat().map(l => [l, `초안 ${l.length}번째 글이라 나중에 모두 고칩니다.`])));

const idOf = (reply: string) => /#(f_[A-Za-z0-9_-]+)/.exec(reply)![1]!;
async function upload(t: Checks, title: string, args: Record<string, unknown>) {
  const reply = await ok(t.call(t.worker, "file", { title, ...args }));
  await Bun.sleep(3);
  return { id: idOf(reply), reply };
}
/** 대표가 전문을 주고, 팀장이 그 일을 맡았다. */
async function scripted(opts: Parameters<typeof checksOn>[0] = {}, more: Record<string, unknown> = {}) {
  const t = await checksOn({ text: "on", ...opts });
  const draft = await upload(t, "앱 소개 초안", { html: DRAFT });
  const { request, said } = await requested(t, SCRIPT);
  await until(() => t.book.keeps(t.project.id).length > 0, "지킬 글 등록");
  await assigned(t, { text: "앱 소개 장표 만들기", request_id: request.id, items: [{ item: t.book.items(request.id)[0]!.id }], ...more });
  const keep = t.book.keeps(t.project.id)[0]!, item = t.book.items(request.id)[0]!;
  const done = (fileIds: string[], rest: Record<string, unknown> = {}) => t.call(t.worker, "post", { kind: "완료", title: "장표를 만들었습니다", body: "장표 새 판입니다", file_ids: fileIds, results: [{ item: item.id, state: "done", ref: `#${fileIds[0] ?? "첫 화면"}` }], ...rest });
  /** 팀장이 턴을 끝내고 같은 항목을 다시 맡는다. */
  const again = async (text: string) => { await rest_(); await assigned(t, { text, request_id: request.id, items: [{ item: item.id }] }); };
  const rest_ = async () => { await rest(t, t.worker); await rest(t, t.pm); };
  return { ...t, draft, request, said, keep, item, done, again };
}
const lastRun = (t: Checks, keepId: string) => t.book.runs(t.project.id).find(r => r.keepId === keepId && r.place === "post");

describe("전문", () => {
  test("접수 뒤 따로 적고, 지시에 [지킬 글] 이 붙는다. 그대로 쓴 새 판은 통과하고 통과한 때가 남는다", async () => {
    const t = await scripted();
    expect(t.keep).toMatchObject({ kind: "full", sourceId: t.said.id, passedAt: null });
    expect(t.runner.textsTo(t.worker.id).at(-1)!).toContain(`[지킬 글] ${t.keep.id} 전문(대표 글 #${t.said.id}, 29문장). 글자 그대로 쓴다. 괄호로 시킨 1곳은 뺐다.`);
    const file = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희 서비스는", "저희서비스는") }) });
    expect(file.reply).not.toContain("다릅니다");
    const reply = await ok(t.done([file.id]));
    expect(reply).toContain("항목 1개 모두 답함");
    expect(reply).toContain("띄어쓰기가 다른 곳 1(막지 않음)");
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", fileId: file.id, requestId: t.request.id, detail: { diffs: 0, kept: 27, spacing: 1 } });
    expect(t.book.keep(t.keep.id)!.passedAt).not.toBeNull();
    expect(reports(t).at(-1)!).not.toContain("[지킬 글]");
  }, SLOW);

  test("바꾼 문장·빠진 문장·낀 문장을 한 번에 알려 준다. 고친 판은 받고, 괄호로 시킨 곳은 PM 에게만 보인다", async () => {
    const t = await scripted(), gone = PAGES[2]![1]!, added = "이미 절반이 넘는 분이 다시 찾아온 앱입니다.";
    const bad = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리"), [gone]: "" }, [added]) });
    expect(bad.reply).toContain(`대표가 준 글 ${t.keep.id} 과 세 곳 다릅니다.`);
    const refusal = await refused(t.done([bad.id]));
    expect(refusal).toContain(`완료를 저장하지 않았습니다. 자료 #${bad.id} 이 대표가 준 글과 세 곳 다릅니다.\n1) ${t.keep.id}:1 (1쪽) 바뀜\n   대표 글: ${FIRST}\n   지금 글: ${FIRST.replace("저희", "우리")}\n2) ${t.keep.id}:`);
    expect(refusal).toContain(`(3쪽) 빠짐\n   대표 글: ${gone}\n3) ${t.keep.id}:+2 (1쪽) 대표 글에 없던 문장\n   지금 글: ${added}\n대표 글대로 고친 새 판을 file 로 올리고`);
    expect(posts(t).filter(m => m.kind === "완료")).toEqual([]);
    expect(t.book.keep(t.keep.id)).toMatchObject({ returns: 1, passedAt: null });
    // 다른 곳의 글은 저장하지 않는다(번호와 수만).
    const stored = JSON.stringify(["check_runs", "keep_texts", "keep_waivers"].flatMap(table => t.db.query(`SELECT * FROM ${table}`).all()));
    for (const text of [FIRST, gone, added]) expect(stored).not.toContain(text.slice(0, 8));

    const good = await upload(t, "앱 소개", { html: deck({ "지금 이용자는 천 명입니다.": "지금 이용자는 1,000명입니다." }), replaces: bad.id });
    expect(good.reply).not.toContain("다릅니다");
    await ok(t.done([good.id]));
    expect(reports(t).at(-1)!).toContain(`막지 않은 다른 곳 1\n- ${t.keep.id}:`);
    expect(reports(t).at(-1)!).toContain(`   원래: 지금 이용자는 천 명입니다.\n   지금: 지금 이용자는 1,000명입니다.\n   괄호 지시: ${ORDER}`);
  }, SLOW);

  test("낀 문장은 지시 하나에 한 번만 되묻는다. 고친 것 없이 같은 보고면 바로 받되 항목은 열어 둔다", async () => {
    const t = await scripted(), added = "이미 절반이 넘는 분이 다시 찾아온 앱입니다.";
    const file = await upload(t, "앱 소개", { html: deck({}, [added]) });
    expect(await refused(t.done([file.id]))).toContain("대표 글에 없던 문장");
    const reply = await ok(t.done([file.id], { body: "그 문장은 앞 회의에서 나온 말입니다" }));
    expect(reply).toContain("항목 1개 모두 답함");
    expect(reports(t).at(-1)!).toContain(`대표 글과 다른 채 온 곳 1\n- ${t.keep.id}:+2 (1쪽)\n   원래: (없던 문장)\n   지금: ${added}`);
    expect(t.book.item(t.item.id)!.state).toBe("done");

    await t.again("한 번 더 다듬기");
    const bad = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }), replaces: file.id });
    await refused(t.done([bad.id]));
    const same = await ok(t.done([bad.id]));
    expect(same).toContain("고친 것 없이 같은 보고라 '했음'으로 적지 않았습니다");
    expect(t.book.item(t.item.id)!.state).toBe("open");
    expect(reports(t).at(-1)!).toContain(`[서버 검사] 걸린 채 온 보고입니다: 대표 글과 다른 곳 1(${t.keep.id})`);
  }, SLOW);

  test("'답함'이라 해도 전문과 견준다. 돌려보낸 보고를 세 번째에 다시 내도 항목은 열려 있다", async () => {
    const t = await scripted(), bad = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    const answered = { results: [{ item: t.item.id, state: "answered", note: "장표에 담았습니다" }] };
    expect(await refused(t.done([bad.id], answered))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
    expect(await refused(t.done([bad.id], { ...answered, title: "말만 바꾼 보고" }))).toContain("완료를 저장하지 않았습니다");
    // A, B, A: 한 턴의 횟수를 다 써서 받지만 고친 것은 없다.
    expect(await ok(t.done([bad.id], answered))).toContain("고친 것 없이 같은 보고라 '답함'으로 적지 않았습니다");
    expect(t.book.item(t.item.id)!.state).toBe("open");
    expect(reports(t).at(-1)!).toContain(`[항목] 적지 않은 답: ${t.item.id}:`);
  }, SLOW);

  test("통과한 뒤 많이 바뀌면 지킬 글에서 내리고, 새 전문이 오면 앞 전문을 내린다", async () => {
    const t = await scripted();
    await ok(t.done([(await upload(t, "앱 소개", { html: deck() })).id]));
    await t.again("새 흐름으로");
    const file = await upload(t, "앱 소개", { html: deck(Object.fromEntries(PAGES.slice(1, 4).flat().map((l, i) => [l, `새로 쓴 ${i}번째 문장은 흐름이 완전히 다릅니다.`]))) });
    await ok(t.done([file.id]));
    expect(t.book.keep(t.keep.id)).toMatchObject({ on: false, offReason: "많이 바뀜" });
    expect(reports(t).at(-1)!).toContain("통과한 뒤 많이 바뀌어 지킬 글에서 내렸습니다");

    const second = await requested(t, SCRIPT.replace("하루에 다섯", "하루에 여섯")), third = await requested(t, SCRIPT.replace("하루에 다섯", "하루에 일곱"));
    await until(() => t.book.keeps(t.project.id).some(k => k.sourceId === third.said.id), "새 전문 등록");
    await ensureKeeps(t.store, t.project.id, "message", third.said.id);
    expect(t.book.keeps(t.project.id).map(k => k.sourceId)).toEqual([third.said.id]);
    expect(t.db.query("SELECT off_reason FROM keep_texts WHERE source_id = ?").get(second.said.id)).toEqual({ off_reason: "새 전문" });
  }, SLOW);
});

test("섞인 지시만 맡은 팀장에게는 전문을 붙이지 않는다", async () => {
  const t = await checksOn({ text: "on" });
  await upload(t, "앱 소개 초안", { html: DRAFT });
  const { request } = await requested(t, SCRIPT);
  await until(() => t.book.keeps(t.project.id).length > 0, "지킬 글 등록");
  const items = [{ quote: FIRST, text: "대본" }, { quote: "이대로 장표 만들어봐", text: "장표 만들기" }];
  const other = t.shaped(await withWorker(t, "대본 담당", "words"));
  await assigned(t, { text: "대본 옮기기", request_id: request.id, items: [items[0]] }, other);
  await assigned(t, { text: "장표 틀 만들기", request_id: request.id, items: [items[1]] });
  expect(t.runner.textsTo(other.id).at(-1)!).toContain("[지킬 글]");
  expect(t.runner.textsTo(t.worker.id).at(-1)!).not.toContain("[지킬 글]");
  const [words, frame] = t.book.items(request.id);
  await ok(t.call(t.worker, "post", { kind: "완료", title: "틀", body: "틀만 만들었습니다", results: [{ item: frame!.id, state: "done", ref: "장표 틀" }] }));
  expect(await refused(t.call(other, "post", { kind: "완료", title: "대본", body: "옮겼습니다", results: [{ item: words!.id, state: "done", ref: "대본" }] }))).toContain(`- ${words!.id} 대본 · 지킬 글 kt_`);
}, SLOW);

describe("지킬 본문만 지킨다", () => {
  // 고객에게 보일 안내문: 높여 부탁하는 문장이 많다.
  const NOTICE = ["가을 정기 점검 안내입니다.", "점검은 토요일 새벽 두 시에 시작합니다.", "점검 전에 쓰던 문서를 저장해 주세요.", "앱이 열려 있으면 완전히 닫아 주세요.", "점검이 끝나면 새 판을 내려받아 주세요.",
    "결제 내역은 바뀌지 않습니다.", "이상한 점이 보이면 문의 창에 사진을 올려 주세요.", "답장은 하루 안에 드리겠습니다.", "기다려 주셔서 고맙습니다."];
  const HEAD = "전문을 다시 넣을게. 이 글 그대로 올려줘", BODY = NOTICE.join("\n");
  const page = (lines: readonly string[]) => `<!doctype html>${lines.map(l => `<p>${l}</p>`).join("")}`;
  async function noticed(text: string) {
    const t = await checksOn({ text: "on" }), { request, said } = await requested(t, text);
    const manage = (args: Record<string, unknown>) => t.call(t.pm, "request_items", { request_id: request.id, ...args });
    return { ...t, request, said, manage, full: () => t.book.keeps(t.project.id).find(k => k.kind === "full")! };
  }

  test("앞에 붙인 말은 지킬 글이 아니고, 본문을 시킨 말이 아니라고 적어도 '~해 주세요' 문장까지 모두 견준다", async () => {
    const t = await noticed(`${HEAD}\n\n${BODY}`);
    const reply = await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    expect(reply).toContain(`전문(대표 글 #${t.said.id}, 9문장)`);
    // 본문은 '나누지 않은 말'이 아니다.
    expect(reply).toContain('아직 나누지 않은 말: "전문을 다시 넣을게.", "이 글 그대로 올려줘"');
    expect(reply.split("아직 나누지 않은 말")[1]).not.toContain("주세요");
    await ok(t.manage({ not_ask: [{ quote: BODY, note: "올릴 본문" }] }));
    expect(await ok(t.manage({}))).toContain("9문장");
    await assigned(t, { text: "안내문 올리기", request_id: t.request.id, items: [{ quote: HEAD, text: "안내문 그대로 올리기" }] });
    const item = t.book.items(t.request.id).find(i => i.text === "안내문 그대로 올리기")!;
    const report = (id: string) => t.call(t.worker, "post", { kind: "완료", title: "안내문을 올렸습니다", file_ids: [id], results: [{ item: item.id, state: "done", ref: `#${id}` }] });
    const bad = await upload(t, "안내문", { html: page(NOTICE.map(l => l.replace("완전히 닫아 주세요", "잠시 닫아도 좋습니다").replace("사진을 올려 주세요", "글로 적어도 됩니다"))) });
    const refusal = await refused(report(bad.id));
    expect(refusal).toContain("두 곳 다릅니다");
    expect(refusal).toContain(`대표 글: ${NOTICE[3]}`);
    expect(refusal).toContain(`대표 글: ${NOTICE[6]}`);
    const good = await upload(t, "안내문", { html: page(NOTICE), replaces: bad.id });
    await ok(report(good.id));
    expect(t.book.item(item.id)!.state).toBe("done");
  }, SLOW);

  test("PM 은 시작·끝 인용으로 본문을 다시 정한다. 앞의 것은 내리고, 없는 인용은 거절한다", async () => {
    const t = await noticed(`새 안내문이야\n${BODY}\n글자도 크게 키워 줘`);
    await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    const first = t.full();
    expect(await refused(t.manage({ keep: [{ message_id: t.said.id, from: "없는 첫 문장입니다" }] }))).toContain("그 글에 없는 문장입니다");
    expect(await refused(t.manage({ unkeep: [{ keep: first.id, reason: "앞말", quote: "그 말은 빼" }] }))).toContain("keep 에 message_id 와 from·to");
    expect(await refused(t.manage({ unkeep: [{ keep: first.id, reason: "앞말", quote: "그 말은 빼", text: "새 안내문이야" }] }))).not.toContain("통째로 뺍니다");
    expect(await ok(t.manage({ keep: [{ message_id: t.said.id, from: NOTICE[0], to: NOTICE[8] }] }))).toContain("9문장");
    expect(t.book.keep(first.id)!.on).toBe(false);
    expect(t.said.body.slice(t.full().range.start, t.full().range.end)).toBe(BODY);
    // 본문을 아무 항목도 맡지 않았으면 그것은 남은 말로 보인다.
    expect(await ok(t.manage({ split: [{ quote: "글자도 크게 키워 줘", text: "글자 키우기" }] }))).toContain(`아직 나누지 않은 말: "${NOTICE[0]}"`);
  }, SLOW);

  test("저절로 적는 전문도 앞에 붙인 말을 뺀다. PM 이 다시 정한 범위는 서버를 다시 켜도 그대로다", async () => {
    const t = await checksOn({ text: "on" });
    await upload(t, "앱 소개 초안", { html: DRAFT });
    const { request, said } = await requested(t, `${HEAD}\n\n${SCRIPT}`), kept = () => t.book.keeps(t.project.id).map(k => said.body.slice(k.range.start, k.range.end));
    await until(() => t.book.keeps(t.project.id).length > 0, "지킬 글 등록");
    expect(kept()).toEqual([SCRIPT]);
    const from = PAGES[1]![0]!, to = PAGES[9]![2]!;
    await ok(t.call(t.pm, "request_items", { request_id: request.id, keep: [{ message_id: said.id, from, to }] }));
    const mine = SCRIPT.slice(SCRIPT.indexOf(from), SCRIPT.indexOf(to) + to.length);
    expect(kept()).toEqual([mine]);
    // 다시 켠 서버는 이미 살핀 글인지 기억하지 못한다.
    const db = new Database(t.config.dbPath);
    try { await ensureKeeps(new Store(db, new Bus()), t.project.id, "message", said.id); } finally { db.close(); }
    expect(kept()).toEqual([mine]);
    // PM 이 범위를 정한 글은 서버가 처음 살필 때도 전문을 하나 더 만들지 않는다.
    await Bun.sleep(3);
    const next = t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body: said.body });
    t.book.addKeep({ projectId: t.project.id, sourceKind: "message", sourceId: next.id, body: next.body, kind: "full", range: { start: said.body.indexOf(from), end: said.body.indexOf(to) + to.length }, addedBy: t.pm.id });
    await ensureKeeps(t.store, t.project.id, "message", next.id);
    expect(t.book.keeps(t.project.id).filter(k => k.sourceId === next.id)).toHaveLength(1);
  }, SLOW);

  test("본문을 통째로 인용한 항목은 본문의 '~해 주세요' 문장을 지시로 만들지 않는다. 그 문장만 인용한 항목은 지시다", async () => {
    const t = await noticed(BODY);
    await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    expect(await ok(t.manage({ split: [{ quote: BODY, text: "안내문" }] }))).toContain("9문장");
    expect(await ok(t.manage({ split: [{ quote: NOTICE[6], text: "사진 올리는 자리" }] }))).toContain("8문장");
    // 한 문장만 '시킨 말이 아니다'라고 적은 자리도 지시가 아니다.
    expect(await ok(t.manage({ not_ask: [{ quote: NOTICE[3], note: "안내문의 문장" }] }))).toContain("8문장");
  }, SLOW);

  test("대표 말로 가운데 문장만 뺀다. 뺀 문장은 자료에 남아 있어도, 없어도 되고 다른 문장은 그대로 견준다", async () => {
    const t = await noticed(`${HEAD}\n\n${BODY}`), quote = "결제 내역 이야기는 안내문에서 빼도 괜찮아요";
    await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    const keep = t.full(), drop = (text: string, more: Record<string, unknown> = {}) => t.manage({ unkeep: [{ keep: keep.id, reason: "필요 없음", quote, text, ...more }] });
    // 대표가 그렇게 말하기 전에는 통째로 빼는 것과 같은 잣대로 거절한다.
    expect(await refused(drop(NOTICE[5]!))).toContain("대표 글에 없습니다");
    await assigned(t, { text: "안내문 올리기", request_id: t.request.id, items: [{ quote: HEAD, text: "안내문 그대로 올리기" }] });
    await Bun.sleep(3);
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body: quote });
    expect(await refused(drop("없는 문장이에요"))).toContain("없는 문장입니다");
    expect(await refused(drop("주세요."))).toContain("4곳 있습니다. 앞뒤 문장을 더 넣어 한 곳만 짚으세요");
    // 낱말만 짚어도 문장이 통째로 빠지므로 문장을 통째로 넣게 한다.
    expect(await refused(drop("결제 내역"))).toContain(`문장 단위로만 뺍니다. 빼려면 문장을 통째로 넣으세요: "${NOTICE[5]}"`);
    expect(await refused(drop(BODY))).toContain("지킬 문장이 모두 빠집니다. 통째로 빼려면 text 없이");
    expect(t.book.cuts(keep.id)).toEqual([]);
    const reply = await ok(drop(NOTICE[5]!));
    expect(reply).toContain(`지킬 글 ${keep.id} 에서 이 문장만 뺐습니다: "${NOTICE[5]}". 이미 맡긴 지시에는 앞 글이 실려 있습니다`);
    expect(reply).toContain("8문장). 글자 그대로 쓴다. 대표 말로 뺀 문장 1.");
    // 뺀 문장은 본문이라 '나누지 않은 말'로 다시 떠오르지 않는다.
    expect(reply.split("아직 나누지 않은 말")[1] ?? "").not.toContain("결제 내역");
    expect(t.book.cuts(keep.id)).toMatchObject([{ sourceId: said.id, addedBy: t.pm.id }]);
    expect(await refused(drop(NOTICE[5]!))).toContain("이미 견주지 않는 말입니다");

    const item = t.book.items(t.request.id).find(i => i.text === "안내문 그대로 올리기")!;
    const report = (id: string) => t.call(t.worker, "post", { kind: "완료", title: "안내문을 올렸습니다", body: id, file_ids: [id], results: [{ item: item.id, state: "done", ref: `#${id}` }] });
    const bad = await upload(t, "안내문", { html: page(NOTICE.filter((_, i) => i !== 5 && i !== 7)) });
    const back = await refused(report(bad.id));
    expect(back).toContain("한 곳 다릅니다");
    expect(back).toContain(`대표 글: ${NOTICE[7]}`);
    expect(back).not.toContain(NOTICE[5]!);
    const whole = await upload(t, "안내문", { html: page(NOTICE), replaces: bad.id });
    await ok(report(whole.id));
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "다시 다듬기", request_id: t.request.id, items: [{ item: item.id }] });
    await ok(report((await upload(t, "안내문", { html: page(NOTICE.filter((_, i) => i !== 5)), replaces: whole.id })).id));

    // 범위를 다시 정하면 새 범위 안의 것만 옮긴다. 대표 말로 통째로 뺐다가 다시 더하면 처음부터다.
    await ok(t.manage({ keep: [{ message_id: t.said.id, from: NOTICE[1], to: NOTICE[8] }] }));
    expect(t.full().id).not.toBe(keep.id);
    expect(t.book.cuts(t.full().id)).toHaveLength(1);
    await ok(t.manage({ keep: [{ message_id: t.said.id, from: NOTICE[0], to: NOTICE[4] }] }));
    expect(t.book.cuts(t.full().id)).toEqual([]);
    await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    expect([t.full().id, t.book.cuts(keep.id).length]).toEqual([keep.id, 1]);
    await ok(t.manage({ unkeep: [{ keep: keep.id, reason: "안 씀", quote }] }));
    expect(await ok(t.manage({ keep: [{ message_id: t.said.id }] }))).toEndWith("9문장). 글자 그대로 쓴다.");
    expect(t.book.cuts(keep.id)).toEqual([]);
  }, SLOW);

  test("뺀 자리의 표가 없는 DB 에서도 지킬 글은 그대로고, 문장만 빼기는 할 수 없다고 한다", async () => {
    const t = await noticed(BODY), quote = "결제 내역 이야기는 안내문에서 빼도 괜찮아요";
    t.db.exec("DROP TABLE keep_cuts");
    await ok(t.manage({ keep: [{ message_id: t.said.id }] }));
    await Bun.sleep(3);
    t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body: quote });
    expect(await refused(t.manage({ unkeep: [{ keep: t.full().id, reason: "뺌", quote, text: NOTICE[5] }] }))).toContain("지금 쓸 수 없습니다");
    expect(await ok(t.manage({}))).toContain("9문장");
  }, SLOW);

  test("다른 요청의 글을 지킬 글로 더하면 저절로 견주지 않는다고 말한다", async () => {
    const t = await noticed(BODY), next = await requested(t, "아까 준 안내문 그대로 새 판을 만들어 줘");
    const reply = await ok(t.call(t.pm, "request_items", { request_id: next.request.id, keep: [{ message_id: t.said.id }] }));
    expect(reply).toContain("이번 요청의 글이 아니라 완료 보고 때 저절로 견주지 않습니다");
    expect(await ok(t.manage({ keep: [{ message_id: t.said.id }] }))).not.toContain("저절로 견주지 않습니다");
  }, SLOW);
});

describe("대표 말로 풀기(owner_words)", () => {
  test("짧은 말·없는 말·단추 글·앞선 글·다른 쪽 괄호는 까닭을 대고 거절한다. 맞는 말이면 풀리고, 지금 글이 또 바뀌면 다시 걸린다", async () => {
    const t = await checksOn({ text: "on" });
    await t.orch.sendUserMessage(t.project.id, { text: "첫 문장은 조금 더 부드럽게 써도 괜찮아요" });
    const card = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "말투", options: [{ k: "a", label: "첫 문장을 우리로 시작하는 안으로 갑니다" }], rec: "a" });
    t.orch.answerDecision(card.id, { choice: "a" });
    await rest(t, t.worker);
    await upload(t, "앱 소개 초안", { html: DRAFT });
    const { request, said } = await requested(t, SCRIPT);
    await until(() => t.book.keeps(t.project.id).length > 0, "지킬 글 등록");
    const item = t.book.items(request.id)[0]!, keep = t.book.keeps(t.project.id)[0]!;
    await assigned(t, { text: "장표 만들기", request_id: request.id, items: [{ item: item.id }] });
    const later = "맨 앞 문장은 우리 서비스로 시작해도 좋겠어요";
    t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body: later });
    const first = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    const why = async (quote: string) => {
      t.db.query("DELETE FROM check_runs").run(); t.db.query("UPDATE keep_texts SET returns = 0").run();
      return await refused(t.call(t.worker, "post", { kind: "완료", title: "장표", body: quote, file_ids: [first.id], results: [{ item: item.id, state: "done", ref: "장표" }], owner_words: [{ piece: `${keep.id}:1`, quote }] }));
    };
    expect(await why("우리 서비스로")).toContain(`- ${keep.id}:1 "우리 서비스로": 12자보다 짧습니다`);
    expect(await why("첫 문장은 저희 대신 우리로 바꿔 주세요")).toContain("대표 글에 없습니다");
    expect(await why("첫 문장을 우리로 시작하는 안으로 갑니다")).toContain("단추 글이라 뜻을 알 수 없습니다");
    expect(await why("첫 문장은 조금 더 부드럽게 써도 괜찮아요")).toContain("전문보다 앞서 한 말이거나 다른 쪽의 지시입니다");
    expect(await why(ORDER)).toContain("전문보다 앞서 한 말이거나 다른 쪽의 지시입니다");
    expect(t.book.runs(t.project.id)[0]).toMatchObject({ result: "returned", code: "owner_words_invalid" });
    expect(t.book.waivers(keep.id)).toEqual([]);

    const post = (fileId: string, words: string[] = []) => t.call(t.worker, "post", { kind: "완료", title: "장표", body: `판 ${fileId}`, file_ids: [fileId], results: [{ item: item.id, state: "done", ref: "장표" }], ...(words.length ? { owner_words: words.map(piece => ({ piece, quote: later })) } : {}) });
    t.db.query("DELETE FROM check_runs").run();
    const reply = await ok(post(first.id, [`${keep.id}:1`, "ri_none"]));
    expect(reply).toContain("쓰지 않은 owner_words: ri_none");
    expect(reports(t).at(-1)!).toContain(`   원래: ${FIRST}\n   지금: ${FIRST.replace("저희", "우리")}\n   대표 말: ${later}`);
    expect(t.book.waivers(keep.id)).toMatchObject([{ memberId: t.worker.id }]);

    // 다음 판에서 같은 자리가 그대로면 다시 묻지 않고, 또 바뀌면 다시 걸린다.
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "다른 쪽 다듬기", request_id: request.id, items: [{ item: item.id }] });
    const third = await upload(t, "앱 소개", { html: deck({ [FIRST]: "우리 서비스는 문제를 풀며 크는 앱입니다." }), replaces: first.id });
    expect(await refused(post(third.id))).toContain(`${keep.id}:1 (1쪽) 바뀜`);
    // 앞 판을 이어도 새 판과 견준다: 대표가 보는 것은 새 판이다.
    const old = await refused(post(first.id));
    expect(old).toContain(`${keep.id}:1 (1쪽) 바뀜`);
    expect(old).toContain(`이은 자료에 새 판이 있어 새 판과 견줬습니다: #${first.id} → #${third.id}`);
    // 풀린 글로 되돌린 새 판이면 앞 판을 이어도 받는다.
    const fourth = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }), replaces: third.id });
    expect(await ok(post(first.id))).not.toContain("다릅니다");
    expect(lastRun(t, keep.id)).toMatchObject({ result: "pass", fileId: fourth.id });
    expect(reports(t).at(-1)!).toContain(`#${first.id} → #${fourth.id}`);
    expect(said.id).toBe(keep.sourceId);
  }, SLOW);
});

describe("못 견준 때", () => {
  test("자료가 없으면 자료를 달라고 하고, 글자를 뽑을 수 없는 자료는 받고 '같음'이라 하지 않는다", async () => {
    const t = await scripted();
    expect(await refused(t.done([]))).toContain("견줄 자료가 없습니다");
    expect(t.book.runs(t.project.id)[0]).toMatchObject({ result: "returned", code: "item_needs_file" });
    await Bun.write(join(t.work, "deck.pptx"), "PK 그림뿐인 장표");
    const file = await upload(t, "앱 소개 원본", { path: join(t.work, "deck.pptx") });
    await ok(t.done([file.id]));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "few_letters", fileId: file.id });
    expect(t.book.keep(t.keep.id)!.passedAt).toBeNull();
    expect(reports(t).at(-1)!).toContain("견주지 못했습니다. 자료에서 글자를 뽑을 수 없습니다");
  }, SLOW);

  test("다른 글이면 한 번만 되묻는다", async () => {
    const t = await scripted();
    const file = await upload(t, "회의 기록", { content: "회의에서 나온 이야기를 모두 옮겨 적은 자료입니다. ".repeat(20) });
    expect(await refused(t.done([file.id]))).toContain("절반도 없습니다");
    await ok(t.done([file.id], { body: "이 자료가 맞습니다" }));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "other_text" });
    expect(reports(t).at(-1)!).toContain("대표 글과 다른 글입니다");
  }, SLOW);

  test("옛 도구를 든 세션은 견주지 않고 받는다", async () => {
    const t = await scripted({ shaped: false });
    const file = await upload(t, "앱 소개", { html: deck({ [FIRST]: "다른 문장으로 바꿔 놓았습니다." }) });
    await ok(t.done([file.id]));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "old_tools" });
  }, SLOW);

  test("첨부가 디스크에서 사라졌거나 글자 모양이 깨졌거나 자료가 지워졌어도 보고는 저장된다", async () => {
    const t = await scripted(), big = `${SCRIPT}\n${"덧붙인 줄입니다.\n".repeat(60_000)}`;
    await Bun.write(join(t.work, "big.txt"), big);
    t.store.patchSettings({ checks: { text: "off" } }); // 올릴 때 읽은 글을 기억하지 않게
    const gone = await upload(t, "큰 대본", { path: join(t.work, "big.txt") });
    t.store.patchSettings({ checks: { text: "on" } });
    const doc = t.store.getFile(gone.id)!;
    expect(doc.body).toBe("");
    for (const a of doc.attachments) rmSync(a.path, { force: true });
    await ok(t.done([gone.id]));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "few_letters" });

    await t.again("깨진 파일");
    await Bun.write(join(t.work, "broken.txt"), new Uint8Array([0xff, 0xfe, 0xb0, 0xa1, ...Array.from({ length: 4000 }, (_, i) => (i * 37) % 256)]));
    const broken = await upload(t, "깨진 대본", { path: join(t.work, "broken.txt") });
    await refused(t.done([broken.id]));
    await ok(t.done([broken.id], { body: "다시 올렸습니다" }));

    await t.again("없는 자료");
    const kept = await upload(t, "앱 소개", { html: deck() });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "장표", body: "끝", file_ids: [kept.id], results: [{ item: t.item.id, state: "done", ref: "f_none 과 화면" }] }));
    expect(posts(t).filter(m => m.kind === "완료")).toHaveLength(3);
    // 견준 자료가 그 뒤 없어지면 읽을 때 '같음'이 아니라 '못 견줌'이다.
    t.db.exec("PRAGMA foreign_keys = OFF"); t.db.query("DELETE FROM files WHERE id = ?").run(kept.id); t.db.exec("PRAGMA foreign_keys = ON");
    const api = await httpApi(t);
    expect((await (await api("GET", `/api/projects/${t.project.id}/requests/${t.request.id}/items`)).json() as RequestItemsResult).texts).toMatchObject([{ keepId: t.keep.id, compared: "not_compared", reason: "no_file", diffs: [] }]);
  }, SLOW);

  test("견주다 고장 나도 보고·자료·카드는 그대로 간다", async () => {
    const t = await scripted(), warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const broken = spyOn(t.store, "getFileHtml").mockImplementation(() => { throw new TypeError("시험 고장"); });
      const file = await upload(t, "앱 소개", { html: deck({ [FIRST]: "바뀐 첫 문장입니다." }) });
      await ok(t.done([file.id]));
      broken.mockRestore();
      expect(posts(t).filter(m => m.kind === "완료")).toHaveLength(1);
      expect(t.book.item(t.item.id)!.state).toBe("done");
      expect(t.book.runs(t.project.id).filter(r => r.result === "broken").map(r => r.place).sort()).toEqual(["file", "post"]);
    } finally { warn.mockRestore(); }
  }, SLOW);

  test("2MB 자료 여럿을 읽어도 서버를 오래 붙잡지 않는다", async () => {
    const t = await checksOn({ text: "on" }), filler = "<p>긴 자료를 채우는 평범한 문장입니다.</p>";
    for (let i = 0; i < 6; i++) t.store.createFile({ projectId: t.project.id, title: `큰 자료 ${i}`, who: t.worker.name, memberId: t.worker.id, kind: "artifact", html: `<h1>${i}</h1>${filler.repeat(20_000)}` });
    await Bun.sleep(5);
    const message = t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body: SCRIPT });
    let longest = 0, last = performance.now(), on = true;
    const beat = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (on) setTimeout(beat, 0); };
    beat();
    const read = spyOn(t.store, "getFileHtml");
    await ensureKeeps(t.store, t.project.id, "message", message.id);
    on = false;
    expect(read).toHaveBeenCalledTimes(6);
    expect(t.book.keeps(t.project.id)).toEqual([]);
    console.log(`가장 길게 멈춘 때 ${longest.toFixed(1)}ms`);
    // 자료 하나를 뽑는 동안만 멈춘다. 느린 기계를 헤아려 넉넉히 둔다(여섯을 한 번에 하면 넘는다).
    expect(longest).toBeLessThan(400);
  }, SLOW);
});

describe("결재 답을 근거로(ask 의 owner_text)", () => {
  const NOW = FIRST.replace("저희", "우리"), CARD = { title: "첫 문장을 바꿔도 될까요", detail: "첫 문장이 조금 딱딱합니다", options: [{ k: "new", label: "바꾼 글로" }, { k: "old", label: "원래대로" }], rec: "new" };
  async function asking(opts: Parameters<typeof checksOn>[0] = {}) {
    const t = await scripted(opts), file = await upload(t, "앱 소개", { html: deck({ [FIRST]: NOW }) });
    const ask = (more: Record<string, unknown> = {}) => t.call(t.worker, "ask", { ...CARD, file_id: file.id, owner_text: [{ piece: `${t.keep.id}:1`, option: "new" }], ...more });
    const cards = () => t.store.listOpenDecisions(t.project.id).filter(d => d.memberId === t.worker.id);
    return { ...t, file, ask, cards };
  }

  test("카드 배경에 서버가 대표 글과 바꾼 글을 붙인다. 그 선택지를 고르면 완료 때 되묻지 않고, 글이 또 바뀌면 다시 막는다", async () => {
    const t = await asking();
    expect(await ok(t.ask())).not.toContain("owner_text");
    const card = t.cards()[0]!;
    expect(card.detail).toBe(`첫 문장이 조금 딱딱합니다\n\n대표님 글: ${FIRST}\n바꾼 글: ${NOW}`);
    expect(posts(t).find(m => m.decisionId === card.id)!.body).toBe(card.detail);
    // 답하기 전에는 풀리지 않는다.
    expect(await refused(t.done([t.file.id]))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
    await t.orch.answerDecision(card.id, { choice: "new" });
    expect(t.book.waivers(t.keep.id)).toMatchObject([{ sourceKind: "decision_choice", sourceId: card.id, quote: { start: 0, end: "바꾼 글로".length }, memberId: t.worker.id }]);
    await ok(t.done([t.file.id], { body: "답대로 했습니다" }));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", detail: { diffs: 0, waived: 1 } });
    expect(reports(t).at(-1)!).toContain(`   원래: ${FIRST}\n   지금: ${NOW}\n   대표 말: 바꾼 글로`);
    expect((await requestItems(t.store, t.request)).texts[0]!.diffs).toEqual([{ was: FIRST, now: NOW, page: 1, ownerWords: "바꾼 글로" }]);

    await t.again("한 번 더 다듬기");
    const other = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "이곳") }), replaces: t.file.id });
    expect(await refused(t.done([other.id]))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
  }, SLOW);

  test("다른 선택지를 고르거나 카드를 다시 열면 풀리지 않고, 답을 바꾸면 새 답대로다", async () => {
    const t = await asking();
    await ok(t.ask());
    const card = t.cards()[0]!;
    await t.orch.answerDecision(card.id, { choice: "old" });
    expect(t.book.waivers(t.keep.id)).toEqual([]);
    expect(await refused(t.done([t.file.id]))).toContain("바뀜");

    // 비서가 대표 글로 답한 것도 대표의 답이다. 대표가 앱에서 바꾸면 앞 답으로 푼 곳을 다시 막는다.
    await ok(t.ask({ title: "다시 여쭙니다" }));
    const again = t.cards()[0]!;
    await rest(t, t.secretary);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "첫 문장은 바꾼 글로 해 주세요" });
    await until(() => t.runner.isBusy(t.secretary.id), "비서가 받음");
    await ok(t.call(t.secretary, "decision_answer", { decision_id: again.id, choice: "new", source_message_id: said.id }));
    expect(t.book.waivers(t.keep.id)).toHaveLength(1);
    const now = t.store.requireDecision(again.id);
    await t.orch.reanswerDecision(again.id, { expectedVersion: now.updatedAt, choice: "old" });
    expect(t.book.waivers(t.keep.id)).toEqual([]);

    await ok(t.ask({ title: "한 번 더 여쭙니다" }));
    const third = t.cards()[0]!;
    await t.orch.answerDecision(third.id, { choice: "new" });
    expect(t.book.waivers(t.keep.id)).toHaveLength(1);
    t.book.answerWithdrawn(t.store.requireDecision(third.id));
    expect(t.book.waivers(t.keep.id)).toEqual([]);
  }, SLOW);

  test("같은 문장을 물은 카드가 두 장이면 나중에 고른 답이 이긴다", async () => {
    const t = await asking();
    await ok(t.ask());
    await ok(t.ask({ title: "같은 문장을 다시 여쭙니다" }));
    const [first, second] = t.cards();
    await t.orch.answerDecision(first!.id, { choice: "new" });
    expect(t.book.waivers(t.keep.id)).toMatchObject([{ sourceId: first!.id }]);
    await t.orch.answerDecision(second!.id, { choice: "old" });
    expect(t.book.waivers(t.keep.id)).toEqual([]);
    expect(await refused(t.done([t.file.id]))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
    // 거꾸로 나중에 '바꾼 글로'라고 했으면 그 답으로 풀린다. 앞 카드를 다시 열어도 그대로다.
    await ok(t.ask({ title: "세 번째로 여쭙니다" }));
    await ok(t.ask({ title: "네 번째로 여쭙니다" }));
    const [third, fourth] = t.cards();
    await t.orch.answerDecision(third!.id, { choice: "new" });
    await t.orch.answerDecision(fourth!.id, { choice: "new" });
    t.book.answerWithdrawn(t.store.requireDecision(third!.id));
    expect(t.book.waivers(t.keep.id)).toMatchObject([{ sourceId: fourth!.id }]);
  }, SLOW);

  test("지금 자료에서 다르지 않은 조각·없는 선택지·자료 없는 카드·여러 결정 카드는 거절하고 카드를 올리지 않는다. 빠진 문장과 낀 문장도 받는다", async () => {
    const t = await asking(), piece = (p: string, option = "new") => ({ owner_text: [{ piece: p, option }] });
    expect(await refused(t.ask(piece(`${t.keep.id}:2`)))).toContain("대표 글과 다르지 않습니다");
    expect(await refused(t.ask(piece(`${t.keep.id}:1`, "none")))).toContain("이 카드에 없는 선택지입니다");
    expect(await refused(t.ask(piece("1번 문장")))).toContain("조각 번호가 아닙니다");
    expect(await refused(t.ask({ file_id: undefined }))).toContain("file_id 로 이으세요");
    const other = await upload(t, "다른 글", { html: `<p>${"전혀 다른 이야기를 담은 글입니다. ".repeat(30)}</p>` });
    expect(await refused(t.ask({ file_id: other.id }))).toContain("견줄 수 없습니다. 대표 글과 다른 글입니다");
    const item = (title: string) => ({ title, options: [{ k: "a", label: "하나" }, { k: "b", label: "둘" }], rec: "a", rec_reason: "낫습니다" });
    expect(await refused(t.ask({ options: undefined, rec: undefined, items: [item("하나"), item("둘")] }))).toContain("여러 결정을 담은 카드");
    expect(t.cards()).toEqual([]);

    const added = "이미 절반이 넘는 분이 다시 찾아온 앱입니다.", gone = PAGES[2]![1]!;
    const file = await upload(t, "앱 소개", { html: deck({ [gone]: "" }, [added]), replaces: t.file.id });
    const n = /(kt_\S+:\d+) \(3쪽\) 빠짐/.exec(file.reply)![1]!;
    await ok(t.ask({ file_id: file.id, owner_text: [{ piece: n, option: "new" }, { piece: `${t.keep.id}:+2`, option: "new" }] }));
    const card = t.cards()[0]!;
    expect(card.detail).toContain(`대표님 글: ${gone}\n바꾼 글: (없음)\n\n대표님 글: (없음)\n바꾼 글: ${added}`);
    await t.orch.answerDecision(card.id, { choice: "new" });
    await ok(t.done([file.id]));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", detail: { waived: 2 } });
  }, SLOW);

  test("적기만 하는 때(watch)와 표가 없는 DB 에서는 카드를 막지 않고 그 칸만 쓰지 않는다. 견주다 고장 나도 카드는 올라간다", async () => {
    const watch = await asking({ text: "watch" });
    expect(await ok(watch.ask())).toContain("owner_text 는 쓰지 않았습니다");
    expect(watch.cards()[0]!.detail).toBe(CARD.detail);
    const old = await asking();
    old.db.exec("DROP TABLE decision_pieces");
    expect(await ok(old.ask())).toContain("owner_text 는 쓰지 않았습니다");
    await old.orch.answerDecision(old.cards()[0]!.id, { choice: "new" });
    expect(old.book.waivers(old.keep.id)).toEqual([]);
    const broken = await asking(), warn = spyOn(console, "warn").mockImplementation(() => {}), look = spyOn(broken.store, "getFile").mockImplementation(() => { throw new TypeError("시험 고장"); });
    try {
      const pieces = await ownerTextAsk(broken.store, broken.worker, { detail: "배경", fileId: broken.file.id, options: CARD.options, ownerText: [{ piece: `${broken.keep.id}:1`, option: "new" }] });
      expect(pieces).toMatchObject({ detail: "배경", note: expect.stringContaining("견주지 못했습니다") });
    } finally { look.mockRestore(); warn.mockRestore(); }
  }, SLOW);

  test("바꾼 글이 길어도 카드에서는 자르지 않는다(대표가 못 본 글은 받아들일 수 없다)", async () => {
    const t = await asking(), long = `${"아주 긴 설명을 덧붙이고 ".repeat(40)}끝까지 보여야 하는 문장입니다.`;
    const file = await upload(t, "앱 소개", { html: deck({}, [long]), replaces: t.file.id });
    await ok(t.ask({ file_id: file.id, owner_text: [{ piece: /kt_\S+:\+\d+/.exec(file.reply)![0], option: "new" }] }));
    expect(t.cards()[0]!.detail).toEndWith(`바꾼 글: ${long}`);
  }, SLOW);

  test("보고 언어가 영어면 두 줄도 영어로 붙는다", async () => {
    const t = await asking();
    t.store.patchSettings({ reportLanguage: "en" });
    await ok(t.ask());
    expect(t.cards()[0]!.detail).toEndWith(`Your text: ${FIRST}\nChanged text: ${NOW}`);
  }, SLOW);
});

describe("앞 요청의 글을 새 요청에 잇기", () => {
  const NEXT = "지난번에 준 대본 그대로 새 장표를 만들어 줘. 그리고 표지 색은 파랗게 해 줘";
  /** 앞 요청에서 전문이 통과했고, 대표가 그 글을 가리키며 새 일을 시켰다. */
  async function followed() {
    const t = await scripted(), first = await upload(t, "앱 소개", { html: deck() });
    await ok(t.done([first.id]));
    await rest(t, t.worker);
    const next = await requested(t, NEXT);
    const keepTool = (args: Record<string, unknown>) => t.call(t.pm, "request_items", { request_id: next.request.id, ...args });
    const report = (id: string, item: string, body = id) => t.call(t.worker, "post", { kind: "완료", title: "새 장표", body, file_ids: [id], results: [{ item, state: "done", ref: "새 장표" }] });
    return { ...t, first, next: next.request, keepTool, report };
  }

  test("앞에서 통과한 글도 이은 항목에서는 다시 견준다. 지시에 [지킬 글] 이 붙고 요청 상세에는 그 요청의 결과만 보인다", async () => {
    const t = await followed();
    await ok(t.keepTool({ split: [{ quote: "지난번에 준 대본 그대로 새 장표를 만들어 줘", text: "새 장표" }, { quote: "표지 색은 파랗게 해 줘", text: "표지 색" }] }));
    const item = t.book.items(t.next.id).find(i => i.text === "새 장표")!, color = t.book.items(t.next.id).find(i => i.text === "표지 색")!;
    const reply = await ok(t.keepTool({ keep: [{ message_id: t.said.id, items: [item.id] }] }));
    expect(reply).toContain(`[지킬 글] ${t.keep.id} 전문(대표 글 #${t.said.id}, 29문장)`);
    expect(reply).toContain(`이은 항목: ${item.id} 새 장표.`);
    expect(reply).toContain("완료 보고 때 서버가 견줍니다");
    expect(reply).not.toContain("저절로 견주지 않습니다");
    // 새로 만들지 않고 잇기만 했다.
    expect(t.book.keeps(t.project.id).map(k => k.id)).toEqual([t.keep.id]);
    await assigned(t, { text: "새 장표 만들기", request_id: t.next.id, items: [{ item: item.id }] });
    expect(t.runner.textsTo(t.worker.id).at(-1)!).toContain(`[지킬 글] ${t.keep.id} 전문`);
    // 앞 요청에서 통과했으니 많이 바뀌면 지킬 글에서 내리던 잣대로 보지 않는다.
    const bad = await upload(t, "새 장표", { html: deck(Object.fromEntries(PAGES.slice(1, 4).flat().map((l, i) => [l, `새로 쓴 ${i}번째 문장은 흐름이 완전히 다릅니다.`]))) });
    expect(await refused(t.report(bad.id, item.id))).toContain("다릅니다");
    expect(t.book.keep(t.keep.id)!.on).toBe(true);
    const good = await upload(t, "새 장표", { html: deck({ [FIRST]: "" }), replaces: bad.id });
    expect(await refused(t.report(good.id, item.id))).toContain(`대표 글: ${FIRST}`);
    await ok(t.report(good.id, item.id, "그대로 다시 냅니다"));
    const texts = async (request: OwnerRequest) => (await requestItems(t.store, request)).texts;
    expect(await texts(t.next)).toMatchObject([{ keepId: t.keep.id, compared: "different", fileId: good.id }]);
    expect(await texts(t.request)).toMatchObject([{ keepId: t.keep.id, compared: "same", fileId: t.first.id }]);
    // 잇지 않은 항목에는 붙지 않는다.
    expect(t.book.keepsLinked(color.id)).toEqual([]);
  }, SLOW);

  test("이은 글을 두 직원이 나눠 맡으면 자료에 있는 문장이 바뀐 것만 막는다. 다른 직원 몫이 없다고 돌려보내지 않는다", async () => {
    const t = await followed(), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    await ok(t.keepTool({ split: [{ quote: "지난번에 준 대본 그대로", text: "앞쪽" }, { quote: "새 장표를 만들어 줘", text: "뒤쪽" }] }));
    const [front, back] = ["앞쪽", "뒤쪽"].map(name => t.book.items(t.next.id).find(i => i.text === name)!);
    await ok(t.keepTool({ keep: [{ message_id: t.said.id, items: [front!.id, back!.id] }] }));
    await assigned(t, { text: "앞쪽 만들기", request_id: t.next.id, items: [{ item: front!.id }] });
    await assigned(t, { text: "뒤쪽 만들기", request_id: t.next.id, items: [{ item: back!.id }] }, other);
    const only = (count: number, edits: Record<string, string> = {}) => deck({ ...Object.fromEntries(PAGES.slice(count).flat().map(l => [l, ""])), ...edits });
    const bad = await upload(t, "앞쪽", { html: only(5, { [FIRST]: FIRST.replace("저희", "우리") }) });
    const refusal = await refused(t.report(bad.id, front!.id));
    expect(refusal).toContain("한 곳 다릅니다");
    expect(refusal).toContain(`대표 글: ${FIRST}`);
    // 두 쪽뿐이라 전문의 절반이 안 되어도 받는다.
    const good = await upload(t, "앞쪽", { html: only(2), replaces: bad.id });
    await ok(t.report(good.id, front!.id));
    expect(t.book.item(front!.id)!.state).toBe("done");
    expect(reports(t).at(-1)!).toContain("다른 직원과 나눠 맡은 글이라 이 자료에 있어야 할 문장만 견줬습니다(자료에 없는 나머지 문장");
    expect(reports(t).at(-1)!).not.toContain("걸린 채 온");
    // 전체를 담은 자료가 그대로면 통과다.
    const whole = idOf(await ok(t.call(other, "file", { title: "새 장표", html: deck() })));
    await ok(t.call(other, "post", { kind: "완료", title: "뒤쪽", body: "모두 담았습니다", file_ids: [whole], results: [{ item: back!.id, state: "done", ref: "새 장표" }] }));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", fileId: whole, requestId: t.next.id });
  }, SLOW);

  test("다른 프로젝트의 항목·없는 항목·닫힌 항목에는 잇지 않는다. 이미 맡긴 항목에 이으면 직원에게 알리라고 한다", async () => {
    const t = await followed(), keep = (items: string[]) => t.keepTool({ keep: [{ message_id: t.said.id, items }] });
    expect(await refused(keep([t.item.id]))).toContain("열린 항목이 아닙니다");
    expect(await refused(keep(["ri_none"]))).toContain("열린 항목이 아닙니다");
    const other = t.store.createProject({ name: "다른 일", cwd: t.work }), said = t.store.createMessage({ projectId: other.id, mine: true, kind: "지시", body: ONE });
    const [foreign] = t.book.addSource({ projectId: other.id, requestId: null, sourceKind: "message", sourceId: said.id, body: ONE }).created;
    expect(await refused(keep([foreign!]))).toContain("열린 항목이 아닙니다");
    const whole = t.book.items(t.next.id)[0]!;
    await assigned(t, { text: "새 장표 만들기", request_id: t.next.id, items: [{ item: whole.id }] });
    expect(await ok(keep([whole.id]))).toContain("이미 간 지시에는 이 글이 실리지 않았습니다. 직원에게 알리세요");
  }, SLOW);

  test("이은 항목을 다시 나누거나 범위를 다시 정해도 이은 것이 따라간다. 시킨 말이 아니라고 적은 자리에는 남지 않는다", async () => {
    const t = await followed(), whole = t.book.items(t.next.id)[0]!, holders = () => t.book.linkedItems(t.book.keeps(t.project.id)[0]!.id).map(i => i.text);
    await ok(t.keepTool({ keep: [{ message_id: t.said.id, items: [whole.id] }] }));
    await ok(t.keepTool({ not_ask: [{ quote: "표지 색은 파랗게 해 줘", note: "나중에" }] }));
    await ok(t.keepTool({ split: [{ quote: "지난번에 준 대본 그대로 새 장표를 만들어 줘", text: "새 장표" }] }));
    expect(holders()).toEqual(["새 장표"]);
    await ok(t.keepTool({ keep: [{ message_id: t.said.id, from: FIRST, to: PAGES[8]![2] }] }));
    expect(t.book.keeps(t.project.id).map(k => k.id)).not.toContain(t.keep.id);
    expect(holders()).toEqual(["새 장표"]);
    // 범위를 말하지 않고 또 이으면 정해 둔 범위를 지킨다.
    const [now] = t.book.keeps(t.project.id), item = t.book.items(t.next.id).find(i => i.text === "새 장표")!;
    await ok(t.keepTool({ keep: [{ message_id: t.said.id, items: [item.id] }] }));
    expect(t.book.keeps(t.project.id)).toMatchObject([{ id: now!.id, range: now!.range }]);
  }, SLOW);

  test("잇는 표가 없는 DB 에서는 잇지 못한다고 말하고 나머지는 그대로다", async () => {
    const t = await checksOn({ text: "on" });
    t.db.exec("DROP TABLE keep_links");
    const { request, said } = await requested(t, SCRIPT), item = t.book.items(request.id)[0]!;
    expect(await refused(t.call(t.pm, "request_items", { keep: [{ message_id: said.id, items: [item.id] }] }))).toContain("지금 쓸 수 없습니다");
    expect(t.book.keeps(t.project.id)).toEqual([]);
    expect(await ok(t.call(t.pm, "request_items", { request_id: request.id, keep: [{ message_id: said.id }] }))).toContain("전문(대표 글");
    expect((await requestItems(t.store, request)).texts).toEqual([]);
  }, SLOW);
});

describe("일부만 끝났거나 답만 한 보고", () => {
  /** 전문을 쪽마다 한 항목으로 나눠 맡겼다. */
  async function paged(count: number, opts: Parameters<typeof checksOn>[0] = {}, extra: Record<string, unknown>[] = []) {
    const t = await checksOn({ text: "on", ...opts });
    await upload(t, "앱 소개 초안", { html: DRAFT });
    const { request } = await requested(t, SCRIPT);
    await until(() => t.book.keeps(t.project.id).length > 0, "지킬 글 등록");
    const piece = (i: number) => ({ quote: PAGES[i]!.join("\n"), text: `${i + 1}쪽` });
    await assigned(t, { text: "앱 소개 장표 만들기", request_id: request.id, items: [...Array.from({ length: count }, (_, i) => piece(i)), ...extra] });
    const keep = t.book.keeps(t.project.id)[0]!, items = () => t.book.items(request.id), page = (i: number) => items().find(x => x.text === `${i + 1}쪽`)!;
    const post = (states: Record<number, string>, fileIds: string[] = [], more: Record<string, unknown> = {}) => t.call(t.worker, "post", { kind: "완료", title: `장표 ${Object.keys(states).join("·")}`, body: "보고입니다", file_ids: fileIds,
      results: Object.entries(states).map(([i, state]) => ({ item: page(Number(i)).id, state, ...(state === "done" ? { ref: "장표" } : { note: "확인했습니다" }) })), ...more });
    return { ...t, request, keep, page, piece, post };
  }

  test("여섯 항목 가운데 둘만 끝낸 보고는 끝낸 문장만 견줘 PM 에게 알린다. 나머지를 끝낸 보고에서 모두 견준다", async () => {
    const t = await paged(6), half = await upload(t, "앱 소개", { html: deck(Object.fromEntries(PAGES.slice(2).flat().map(l => [l, ""]))) });
    const reply = await ok(t.post({ 0: "done", 1: "done" }, [half.id]));
    expect(reply).toContain("항목 6개 중 2개 답함");
    expect(reports(t).at(-1)!).toContain(`[지킬 글] ${t.keep.id}: 항목 6개 중 2개만 끝났습니다. 끝낸 문장만 견줬습니다. 대표 글과 같습니다`);
    // '같음'으로 적지 않는다: 아직 견주지 않은 문장이 남았다.
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "partial", fileId: null, detail: { items: 6, answered: 2, same: true } });
    expect((await requestItems(t.store, t.request)).texts).toMatchObject([{ keepId: t.keep.id, compared: "not_compared", reason: "no_file" }]);
    expect(t.book.keep(t.keep.id)).toMatchObject({ passedAt: null, returns: 0 });
    // 다음 턴에서 마저 끝냈다. 앞 지시에서 끝낸 것까지 헤아려 이제 모두 끝났으니 견준다.
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "나머지도 마저", request_id: t.request.id, items: [2, 3, 4, 5].map(i => ({ item: t.page(i).id })) });
    const bad = await upload(t, "앱 소개", { html: deck({ [PAGES[4]![0]!]: "" }), replaces: half.id }), left = { 2: "done", 3: "done", 4: "done", 5: "done" };
    expect(await refused(t.post(left, [bad.id]))).toContain(`대표 글: ${PAGES[4]![0]}`);
    const good = await upload(t, "앱 소개", { html: deck(), replaces: bad.id });
    await ok(t.post(left, [good.id]));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", fileId: good.id });
    expect((await requestItems(t.store, t.request)).texts).toMatchObject([{ compared: "same", fileId: good.id }]);
  }, SLOW);

  test("'못 함'이 섞이면 일부다. 같은 턴에 마저 끝내면 앞 보고에 이은 자료로 견준다", async () => {
    const t = await paged(3), file = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    await ok(t.post({ 0: "done", 1: "done" }, [file.id]));
    await ok(t.post({ 2: "not_done" }));
    expect(t.book.runs(t.project.id).filter(r => r.place === "post" && r.keepId).map(r => [r.result, r.detail.part, r.detail.diffs])).toEqual([["shown", true, 1]]);
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "남은 쪽 마저", request_id: t.request.id, items: [{ item: t.page(2).id }] });
    // 마지막 보고에 자료를 잇지 않았어도 앞 보고의 자료를 본다.
    expect(await refused(t.post({ 2: "done" }))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
  }, SLOW);

  test("글과 상관없는 지시를 '못 함'이라 해도 다 쓴 글은 견준다", async () => {
    const t = await scripted({}, { items: [{ quote: "이대로 장표 만들어봐", text: "장표" }] }), said = t.item;
    expect(said.text).toBe("장표");
    // 같은 글에서 나눈 다른 지시(쪽 머리)도 이 직원이 맡았다.
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "쪽 번호도", request_id: t.request.id, items: [{ item: said.id }, { quote: "10쪽", text: "쪽 번호" }] });
    const other = t.book.items(t.request.id).find(i => i.text === "쪽 번호")!, file = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    expect(await refused(t.done([file.id], { results: [{ item: said.id, state: "done", ref: "장표" }, { item: other.id, state: "not_done", note: "자리가 없습니다" }] }))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
  }, SLOW);

  test("답 없이 온 완료: 이미 답한 것이 있으면 나머지는 '아직'이라 견주지 않는다", async () => {
    const t = await paged(3), half = await upload(t, "앱 소개", { html: deck({ [PAGES[2]![0]!]: "" }) });
    await ok(t.post({ 0: "done" }, [half.id]));
    const before = t.book.runs(t.project.id).filter(r => r.keepId && r.place === "post").length;
    await ok(t.post({}, [half.id], { title: "이어서 하고 있습니다" }));
    expect(t.book.runs(t.project.id).filter(r => r.keepId && r.place === "post")).toHaveLength(before);
  }, SLOW);

  test("확인만 하고 '답함'이라 한 보고는 자료를 내놓으라고 하지 않는다. 이은 옛 자료가 달라도 돌려보내지 않고 PM 에게 보인다", async () => {
    const t = await scripted(), answered = { results: [{ item: t.item.id, state: "answered", note: "지금 장표와 비교해 봤습니다" }] };
    await ok(t.done([], answered));
    expect(reports(t).at(-1)!).toContain(`[지킬 글] ${t.keep.id}: 답만 있고 견줄 자료가 없습니다`);
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "answer_only", fileId: null });
    // 앞 턴에 만든 자료를 이어 확인 결과만 답했다.
    const old = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    await t.again("지금 장표가 대본과 같은지 확인");
    await ok(t.done([old.id], answered));
    expect(reports(t).at(-1)!).toContain(`대표 글과 다른 채 온 곳 1\n- ${t.keep.id}:1 (1쪽)`);
    expect(t.book.keep(t.keep.id)).toMatchObject({ on: true, returns: 0 });
    // '했음'에는 여전히 자료가 있어야 하고, 확인만 했을 때 쓰는 답을 알려 준다.
    await t.again("장표 다시 만들기");
    const back = await refused(t.done([]));
    expect(back).toContain("견줄 자료가 없습니다");
    expect(back).toContain("확인만 했으면 state를 answered로 적으세요");
  }, SLOW);

  test("'답함'이라면서 그 턴에 글을 새로 올렸으면 견준다. 보고에 잇지 않아도 본다. 확인 보고서처럼 다른 글이면 답으로 받는다", async () => {
    const t = await scripted(), answered = { results: [{ item: t.item.id, state: "answered", note: "장표에 담았습니다" }] };
    await t.again("장표 만들기");
    await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    expect(await refused(t.done([], answered))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
    await t.again("대본과 같은지 확인만");
    const note = await upload(t, "확인 결과", { html: `<h1>확인 결과</h1>${"<p>장표와 대본을 한 쪽씩 나란히 놓고 살펴본 기록입니다.</p>".repeat(12)}` });
    await ok(t.done([note.id], answered));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "answer_only" });
  }, SLOW);

  test("통과한 글은 뒤에 답만 한 보고로 결과가 지워지지 않고, 다시 연 항목을 끝내면 다시 견준다", async () => {
    const t = await scripted(), good = await upload(t, "앱 소개", { html: deck() });
    await ok(t.done([good.id]));
    await t.again("몇 쪽인지 답하기");
    await ok(t.done([], { results: [{ item: t.item.id, state: "answered", note: "열 쪽입니다" }] }));
    expect((await requestItems(t.store, t.request)).texts).toMatchObject([{ compared: "same", fileId: good.id }]);
    await t.again("첫 쪽 다듬기");
    const bad = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }), replaces: good.id });
    expect(await refused(t.done([bad.id]))).toContain(`${t.keep.id}:1 (1쪽) 바뀜`);
  }, SLOW);

  test("한 전문을 두 직원이 쪽을 나눠 맡으면 맡은 문장만 견주고 PM 에게 알린다", async () => {
    const t = await paged(5), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    await assigned(t, { text: "뒤쪽 장표", request_id: t.request.id, items: [5, 6, 7, 8, 9].map(t.piece) }, other);
    const front = await upload(t, "앞쪽", { html: deck(Object.fromEntries(PAGES.slice(5).flat().map(l => [l, ""]))) });
    await ok(t.post({ 0: "done", 1: "done", 2: "done", 3: "done", 4: "done" }, [front.id]));
    expect(reports(t).at(-1)!).toContain(`[지킬 글] ${t.keep.id}: 다른 직원과 나눠 맡은 글이라 이 자료에 있어야 할 문장만 견줬습니다(자료에 없는 나머지 문장 15). 다 모이면 전체를 직접 견주세요`);
    expect(lastRun(t, t.keep.id)).toMatchObject({ code: "partial" });
  }, SLOW);

  const wrong = (s: string) => `${s.slice(0, 2)}이것은${s.slice(3)}`;
  const five = { 0: "done", 1: "done", 2: "done", 3: "done", 4: "done" }, A = PAGES[0]![1]!, B = PAGES[4]![0]!, LAST = PAGES[5]![0]!;

  test("'못 함'이 섞인 보고는 뒤에 다시 볼 때가 없다: 끝낸 문장은 그 자리에서 견주고, 못 한 항목의 빠진 문장은 넘어간다", async () => {
    const t = await paged(6), bad = await upload(t, "앱 소개", { html: deck({ [A]: wrong(A), [B]: "", ...Object.fromEntries(PAGES[5]!.map(l => [l, ""])) }) });
    const back = await refused(t.post({ ...five, 5: "not_done" }, [bad.id]));
    expect(back).toContain("두 곳 다릅니다");
    expect(back).toContain(`대표 글: ${A}`);
    expect(back).toContain(`대표 글: ${B}`);
    expect(back).not.toContain(LAST);
    const good = await upload(t, "앱 소개", { html: deck(Object.fromEntries(PAGES[5]!.map(l => [l, ""]))), replaces: bad.id });
    await ok(t.post({ ...five, 5: "not_done" }, [good.id]));
    expect(reports(t).at(-1)!).toContain("못 한 항목이 있어 이 자료에 있어야 할 문장만 견줬습니다(자료에 없는 나머지 문장 3)");
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "partial" });
    expect(t.book.keep(t.keep.id)!.passedAt).toBeNull();
  }, SLOW);

  test("일부만 끝낸 보고에서 바뀐 문장은 막지 않되 PM·직원·앱에 보인다. 마지막 답이 '답함'이어도 앞 보고의 자료로 견준다", async () => {
    const t = await paged(6), bad = await upload(t, "앱 소개", { html: deck({ [A]: wrong(A), [B]: wrong(B), [LAST]: "" }) });
    const reply = await ok(t.post(five, [bad.id]));
    expect(reply).toContain(`남은 항목이 있어 막지 않았지만 자료 #${bad.id} 이 대표 글과 두 곳 다릅니다`);
    expect(reports(t).at(-1)!).toContain(`대표 글과 다른 채 온 곳 2\n- ${t.keep.id}:`);
    expect(reports(t).at(-1)!).not.toContain(LAST);
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "shown", detail: { diffs: 2, part: true } });
    // 아직 안 한 문장은 앱에서 '빠짐'으로 보이지 않는다.
    expect((await requestItems(t.store, t.request)).texts).toMatchObject([{ compared: "different", diffs: [{ was: A, now: wrong(A) }, { was: B, now: wrong(B) }] }]);
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "여섯째 쪽도", request_id: t.request.id, items: [{ item: t.page(5).id }] });
    const back = await refused(t.post({ 5: "answered" }));
    expect(back).toContain(`대표 글: ${A}`);
    expect(back).toContain(`대표 글: ${LAST}`);
    // 확인 기록을 이어도 앞 보고의 자료를 본다.
    const note = await upload(t, "확인 결과", { html: `<h1>확인 결과</h1>${"<p>장표와 대본을 한 쪽씩 나란히 놓고 살펴본 기록입니다.</p>".repeat(12)}` });
    expect(await refused(t.post({ 5: "answered" }, [note.id]))).toContain(`대표 글: ${A}`);
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "고쳐서 다시", request_id: t.request.id, items: [{ item: t.page(5).id }] });
    const good = await upload(t, "앱 소개", { html: deck(), replaces: bad.id });
    await ok(t.post({ 5: "answered" }));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", fileId: good.id });
    // 다 견준 뒤의 물음에는 앞 자료를 다시 들추지 않는다.
    await rest(t, t.worker); await rest(t, t.pm);
    await assigned(t, { text: "몇 쪽인지", request_id: t.request.id, items: [{ item: t.page(5).id }] });
    await upload(t, "앱 소개", { html: "<p>비움</p>", replaces: good.id });
    await ok(t.post({ 5: "answered" }));
    expect(lastRun(t, t.keep.id)).toMatchObject({ code: "answer_only" });
  }, SLOW);

  test("PM 이 남은 항목을 채워 끝내면 전체를 견준 적이 없다고 알린다. 다 견준 요청에는 알리지 않는다", async () => {
    const t = await paged(6), finish = (results: unknown[] = []) => t.call(t.pm, "owner_notify", { kind: "완료", title: "장표를 만들었습니다", request_id: t.request.id, results });
    const spare = [{ quote: "이대로 장표 만들어봐", note: "글을 두고 한 말" }, { quote: ORDER, note: "직접 확인함" }];
    await ok(t.call(t.pm, "request_items", { request_id: t.request.id, not_ask: spare }));
    await ok(t.post(five, [(await upload(t, "앱 소개", { html: deck({ [A]: wrong(A) }) })).id]));
    const reply = await ok(finish([{ item: t.page(5).id, state: "done", ref: "여섯째 쪽" }]));
    expect(reply).toContain(`대표가 그대로 쓰라고 준 글 전체를 견준 적이 없습니다: ${t.keep.id}(일부만 견줬고 다른 곳 1). 끝난 자료를 대표 글과 직접 견주세요`);
    expect(t.orch.ownerRequest(t.project.id, t.request.id).stage).toBe("done");
    const whole = await paged(1);
    await ok(whole.call(whole.pm, "request_items", { request_id: whole.request.id, not_ask: spare }));
    await ok(whole.post({ 0: "done" }, [(await upload(whole, "앱 소개", { html: deck() })).id]));
    expect(lastRun(whole, whole.keep.id)).toMatchObject({ result: "pass" });
    expect(await ok(whole.call(whole.pm, "owner_notify", { kind: "완료", title: "장표를 만들었습니다", request_id: whole.request.id }))).not.toContain("견준 적이 없습니다");
  }, SLOW);

  test("한 항목만 다른 직원에게 다시 맡겨 전체 새 판이 오면 그 문장도, 앞 직원이 끝낸 문장도 견준다. 맡은 쪽만 올린 자료는 받는다", async () => {
    const t = await paged(10), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    const first = await upload(t, "앱 소개", { html: deck() });
    await ok(t.post(Object.fromEntries(PAGES.map((_, i) => [i, "done"])), [first.id]));
    expect(t.book.keep(t.keep.id)!.passedAt).not.toBeNull();
    await assigned(t, { text: "셋째 쪽만 다시", request_id: t.request.id, items: [{ item: t.page(2).id }] }, other);
    const mine = PAGES[2]![1]!, put = async (html: string, title = "앱 소개") => idOf(await ok(t.call(other, "file", { title, html })));
    const report = (id: string) => t.call(other, "post", { kind: "완료", title: "셋째 쪽", body: id, file_ids: [id], results: [{ item: t.page(2).id, state: "done", ref: "셋째 쪽" }] });
    expect(await refused(report(await put(deck({ [mine]: wrong(mine) }))))).toContain(`대표 글: ${mine}`);
    expect(await refused(report(await put(deck({ [A]: wrong(A) }))))).toContain(`대표 글: ${A}`);
    await rest(t, other); await rest(t, t.pm);
    await assigned(t, { text: "셋째 쪽만 따로", request_id: t.request.id, items: [{ item: t.page(2).id }] }, other);
    await ok(report(await put(PAGES[2]!.map(l => `<p>${l}</p>`).join(""), "셋째 쪽")));
    expect(reports(t).at(-1)!).toContain("자료에 없는 나머지 문장 25");
    // 한 쪽만 담은 자료라도 맡은 문장이 바뀌었으면 막는다.
    await rest(t, other); await rest(t, t.pm);
    await assigned(t, { text: "셋째 쪽 한 번 더", request_id: t.request.id, items: [{ item: t.page(2).id }] }, other);
    expect(await refused(report(await put(PAGES[2]!.map(l => `<p>${l === mine ? wrong(l) : l}</p>`).join(""), "셋째 쪽")))).toContain("한 곳 다릅니다");
  }, SLOW);

  test("다른 직원이 아직 하는 문장은 바뀌었어도 막지 않고 PM 에게 보인다. 그 자리의 '만드는 중' 같은 글은 다른 곳으로 치지 않는다", async () => {
    const t = await paged(5), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    await assigned(t, { text: "뒤쪽 장표", request_id: t.request.id, items: [5, 6, 7, 8, 9].map(t.piece) }, other);
    const holder = Object.fromEntries(PAGES[7]!.map((l, i) => [l, i ? "" : "이 쪽은 지금 다른 팀이 준비하고 있어 비워 둡니다."]));
    await ok(t.post(five, [(await upload(t, "앱 소개", { html: deck({ [LAST]: wrong(LAST), ...holder }) })).id]));
    const report = reports(t).at(-1)!;
    expect(report).toContain(`막지 않은 다른 곳 1\n- ${t.keep.id}:`);
    expect(report).toContain(`지금: ${wrong(LAST)}`);
    expect(report).not.toContain("비워 둡니다");
    expect(report).toContain("자료에 없는 나머지 문장 3");
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "shown", detail: { diffs: 1, part: true } });
  }, SLOW);

  test("'답함'은 이번에 만든 자료가 대표 글을 틀리게 담았을 때만 돌려보낸다: 확인 기록·작업 일지·대조표를 올려도 이은 앞 자료 때문에 막지 않는다", async () => {
    const t = await scripted(), old = await upload(t, "앱 소개", { html: deck({ [FIRST]: FIRST.replace("저희", "우리") }) });
    const answered = { results: [{ item: t.item.id, state: "answered", note: "한 곳이 다릅니다" }] };
    await t.again("화면이 글과 같은지 확인만");
    const note = await upload(t, "확인 기록", { html: `<h1>확인 기록</h1>${"<p>장표와 대본을 한 쪽씩 나란히 놓고 살펴본 기록입니다.</p>".repeat(12)}` });
    await ok(t.done([note.id, old.id], answered));
    expect(reports(t).at(-1)!).toContain(`자료 #${old.id}: 대표 글과 다른 채 온 곳 1\n- ${t.keep.id}:1 (1쪽)`);
    await t.again("한 번 더 확인만");
    await upload(t, "작업 일지", { html: `<p>${"오늘 한 일을 시간 차례로 적은 일지입니다. ".repeat(12)}</p>` });
    await ok(t.done([old.id], answered));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "shown", fileId: old.id, detail: { diffs: 1 } });
    await t.again("대조표로 정리");
    const table = await upload(t, "대조표", { html: deck({}, ["이 문장은 지금 장표에서 첫 낱말이 다르게 쓰였습니다."]) });
    await ok(t.done([table.id], answered));
    expect(reports(t).at(-1)!).toContain("(없던 문장)");
    // 앞 자료를 이어 두고 새 판을 틀리게 만들었으면 여전히 막는다.
    await t.again("장표 만들기");
    await upload(t, "새 장표", { html: deck({ [A]: wrong(A) }) });
    expect(await refused(t.done([note.id], answered))).toContain(`대표 글: ${A}`);
    expect(t.book.keep(t.keep.id)).toMatchObject({ on: true, returns: 1 });
  }, SLOW);

  test("항목이 많아도 지킬 글은 보고 하나에 한 번만 조각낸다", async () => {
    const t = await paged(10), file = await upload(t, "앱 소개", { html: deck() }), cuts = spyOn(t.book, "cuts");
    try {
      const review = await reviewPostText(t.store, t.worker, { kind: "완료", title: "장표", fileIds: [file.id], results: PAGES.map((_, i) => ({ item: t.page(i).id, state: "done" as const, ref: "장표" })) });
      expect(review!.runs).toMatchObject([{ result: "pass" }]);
      expect(cuts).toHaveBeenCalledTimes(1);
    } finally { cuts.mockRestore(); }
  }, SLOW);

  test("watch 는 적기만 한다", async () => {
    const t = await paged(6, { text: "watch" });
    await ok(t.post({ 0: "done", 1: "done" }));
    expect(reports(t).at(-1)!).not.toContain("[지킬 글]");
    expect(lastRun(t, t.keep.id)).toMatchObject({ mode: "watch", result: "not_compared", code: "partial" });
    await ok(t.post({ 2: "answered" }));
    expect(t.book.runs(t.project.id).filter(r => r.result === "returned")).toEqual([]);
  }, SLOW);
});

describe("바꾸기", () => {
  const NOTE = "느린 -> 차분한 으로 전부 고쳐 주세요";
  const page = (word: string) => `<h1>소개</h1><p>${word} 음악이 흐르는 화면입니다.</p><p>아이가 ${word} 속도로 따라올 수 있습니다.</p>${"<p>그 밖의 안내 문장은 그대로 두었습니다.</p>".repeat(12)}`;
  async function swapped(opts: Parameters<typeof checksOn>[0] = {}) {
    const t = await checksOn({ text: "on", ...opts }), old = await upload(t, "소개 화면", { html: page("느린") });
    await rest(t, t.secretary); await rest(t, t.pm);
    const said = await t.orch.sendUserMessage(t.project.id, { text: NOTE, contextFileId: old.id });
    await until(() => t.runner.isBusy(t.secretary.id), "비서가 받음");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    await rest(t, t.secretary);
    await until(() => t.runner.isBusy(t.pm.id) && t.book.keeps(t.project.id).length > 0, "PM 이 받음");
    const item = t.book.items(request.id)[0]!, keep = t.book.keeps(t.project.id)[0]!;
    await assigned(t, { text: "낱말 바꾸기", request_id: request.id, items: [{ item: item.id }] });
    const done = (id: string, body = "바꿨습니다") => t.call(t.worker, "post", { kind: "완료", title: "낱말", body, file_ids: [id], results: [{ item: item.id, state: "done", ref: "소개 화면" }] });
    return { ...t, old, request, item, keep, done };
  }

  test("앞말이 남으면 돌려보내고, 다 바꾸면 받는다. 닫힌 뒤에 되돌아가면 file 의 답으로만 알린다", async () => {
    const t = await swapped();
    expect(t.keep).toMatchObject({ kind: "swap", contextFileId: t.old.id });
    expect(t.runner.textsTo(t.worker.id).at(-1)!).toContain(`[지킬 글] ${t.keep.id} 바꾸기(대표 글 #${t.keep.sourceId}): "${NOTE}". 글자 그대로 바꾼다.`);
    expect(await refused(t.done(t.old.id))).toContain(`${t.keep.id}:swap '느린' 이 2곳 남았습니다(대표: 느린 → 차분한). 예: "…`);
    const good = await upload(t, "소개 화면", { html: page("차분한"), replaces: t.old.id });
    expect(good.reply).not.toContain(":swap");
    await ok(t.done(good.id));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "pass", detail: { diffs: 0, verdict: "ok" } });
    const back = await upload(t, "소개 화면", { html: page("느린"), replaces: good.id });
    expect(back.reply).toContain(`${t.keep.id}:swap '느린' 이 2곳 남았습니다`);
  }, SLOW);

  test("끝난 바꾸기는 뒷말이 없는 자료를 알리지 않는다. 아직 열린 바꾸기는 알린다", async () => {
    const t = await swapped(), other = page("새로운");
    const open = await upload(t, "소개 화면", { html: other, replaces: t.old.id });
    expect(open.reply).toContain(`${t.keep.id}:swap '차분한' 이 없습니다`);
    const good = await upload(t, "소개 화면", { html: page("차분한"), replaces: open.id });
    await ok(t.done(good.id));
    const later = await upload(t, "소개 화면", { html: other, replaces: good.id });
    expect(later.reply).not.toContain(":swap");
    expect(t.book.runs(t.project.id).find(r => r.fileId === later.id)).toMatchObject({ result: "pass", detail: { verdict: "lost" } });
    // 그 자료를 결재 카드로 올려도 앱의 항목 목록에 다르다고 싣지 않는다.
    await ok(t.call(t.worker, "ask", { title: "이 화면으로 갈까요", detail: "새 화면입니다", options: [{ k: "a", label: "이대로" }, { k: "b", label: "다시" }], rec: "a", file_id: later.id }));
    await until(() => t.book.runs(t.project.id).some(r => r.place === "ask"), "카드의 자료를 견줌");
    expect(t.book.runs(t.project.id).find(r => r.place === "ask")).toMatchObject({ result: "pass", detail: { verdict: "lost" } });
    expect((await requestItems(t.store, t.request)).texts).toEqual([]);
  }, SLOW);

  test("그림이나 짧은 화면만 붙인 보고는 돌려보내지 않고 못 견줌으로 적는다", async () => {
    const t = await swapped();
    const shots = await upload(t, "바꾼 화면 캡처", { html: `<!doctype html><h1>화면 캡처</h1><img src="data:image/png;base64,iVBORw0KGgo=">` });
    await ok(t.done(shots.id));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "few_letters" });
  }, SLOW);

  test("보던 자료가 지워졌어도 그림뿐인 보고는 못 견줌이다. 글이 있는 다른 자료면 되묻는다", async () => {
    const t = await swapped();
    t.db.exec("PRAGMA foreign_keys = OFF"); t.db.query("DELETE FROM files WHERE id = ?").run(t.old.id); t.db.exec("PRAGMA foreign_keys = ON");
    const other = await upload(t, "다른 글", { html: page("새로운") });
    expect(await refused(t.done(other.id))).toContain(t.keep.id);
    await ok(t.done((await upload(t, "바꾼 화면 캡처", { html: `<!doctype html><h1>화면 캡처</h1><img src="data:image/png;base64,iVBORw0KGgo=">` })).id));
    expect(lastRun(t, t.keep.id)).toMatchObject({ result: "not_compared", code: "few_letters" });
  }, SLOW);

  test("결재 카드의 자료를 보고 쓴 메모의 바꾸기도 견준다", async () => {
    const t = await checksOn({ text: "on" }), old = await upload(t, "소개 화면", { html: page("느린") });
    const card = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "이 화면으로 갈까요", options: [{ k: "a", label: "이대로" }], rec: "a", fileId: old.id });
    t.orch.answerDecision(card.id, { choice: "a", note: "느린 -> 차분한" });
    await until(() => t.book.keeps(t.project.id).length > 0 && t.runner.isBusy(t.worker.id), "메모의 지킬 글");
    const item = t.book.itemsOfSource("decision_note", card.id)[0]!, done = (id: string) => t.call(t.worker, "post", { kind: "완료", title: "낱말", body: id, file_ids: [id], results: [{ item: item.id, state: "done", ref: "소개 화면" }] });
    expect(await refused(done(old.id))).toContain(":swap '느린' 이 2곳 남았습니다");
    await ok(done((await upload(t, "소개 화면", { html: page("차분한"), replaces: old.id })).id));
  }, SLOW);

  test("같은 자료에 온 나중 바꾸기가 이긴다. 자료의 글을 옮긴 화살표 줄은 바꾸기가 아니다", async () => {
    const t = await swapped();
    const good = await upload(t, "소개 화면", { html: page("차분한"), replaces: t.old.id });
    const says = async (body: string, contextFileId: string) => {
      await Bun.sleep(3);
      const m = t.store.createMessage({ projectId: t.project.id, mine: true, kind: "지시", body, contextFileId });
      await ensureKeeps(t.store, t.project.id, "message", m.id);
      return m.id;
    };
    const next = await says("차분한 -> 고요한", good.id);
    expect(t.book.keeps(t.project.id).map(k => k.sourceId)).toEqual([next]);
    expect(t.book.keep(t.keep.id)).toMatchObject({ on: false, offReason: "새 바꾸기" });
    const table = t.store.createFile({ projectId: t.project.id, title: "표", who: "가", memberId: t.worker.id, kind: "document", body: "처음 -> 나중\n처음 화면" });
    await says("처음 -> 나중", table.id);
    expect(t.book.keeps(t.project.id).map(k => k.sourceId)).toEqual([next]);
  }, SLOW);
});

describe("표시만 하는 자리", () => {
  test("결재 카드는 막지 않고 견준 결과를 싣는다. 요청과 항목 목록에도 다른 곳이 보인다", async () => {
    const t = await scripted(), api = await httpApi(t), changed = FIRST.replace("저희", "우리");
    const get = async <T>(path: string) => { const res = await api("GET", path); expect(res.status).toBe(200); return await res.json() as T; };
    expect((await get<{ capabilities: { requestItems?: boolean } }>("/api/capabilities")).capabilities.requestItems).toBe(true);
    const file = await upload(t, "앱 소개", { html: deck({ [FIRST]: changed, "지금 이용자는 천 명입니다.": "지금 이용자는 1,000명입니다." }) });
    const events: Decision[] = [];
    t.bus.subscribe(e => { if (e.type === "decision") events.push(e.decision); });
    await ok(t.call(t.worker, "ask", { title: "이 장표로 갈까요", detail: "새 장표입니다", options: [{ k: "a", label: "이대로" }], rec: "a", file_id: file.id }));
    await until(() => events.some(d => d.textCheck), "카드 표시");
    expect(events.at(-1)!.textCheck).toEqual({ diffs: 1, compared: true, requestId: t.request.id });
    expect((await get<Decision[]>(`/api/projects/${t.project.id}/decisions?status=open`))[0]!.textCheck?.diffs).toBe(1);

    const list = await get<OwnerRequestList>(`/api/projects/${t.project.id}/requests`);
    expect(list.open[0]).toMatchObject({ id: t.request.id, textDiffs: 1 } satisfies Partial<OwnerRequest>);
    const { items, texts } = await get<RequestItemsResult>(`/api/projects/${t.project.id}/requests/${t.request.id}/items`);
    expect(items).toEqual([]); // 아직 나누지 않은 통째 항목은 싣지 않는다
    expect(texts).toEqual([{ keepId: t.keep.id, fileId: file.id, fileName: "앱 소개", compared: "different", diffs: [
      { was: FIRST, now: changed, page: 1 }, { was: "지금 이용자는 천 명입니다.", now: "지금 이용자는 1,000명입니다.", page: 4, ownerWords: ORDER }] }]);
    // 새 판이 열린 카드에 이어지면 카드의 표시도 새로 한다.
    events.length = 0;
    const good = await upload(t, "앱 소개", { html: deck(), replaces: file.id });
    expect(events.at(-1)).toMatchObject({ fileId: good.id, textCheck: { diffs: 0, compared: true } });
    // 끄면 견준 적이 있어도 싣지 않는다.
    t.store.patchSettings({ checks: { text: "off" } });
    expect((await get<Decision[]>(`/api/projects/${t.project.id}/decisions?status=open`))[0]).not.toHaveProperty("textCheck");
    expect((await get<RequestItemsResult>(`/api/projects/${t.project.id}/requests/${t.request.id}/items`)).texts).toEqual([]);
    expect((await api("GET", `/api/projects/${t.project.id}/requests/rq_none/items`)).status).toBe(404);
    expect((await api("GET", `/api/projects/${t.project.id}/requests/${t.request.id}/items?x=1`)).status).toBe(400);
  }, SLOW);

  test("watch 는 적기만 한다: 보고를 받고, 직원·PM·앱에 아무 줄도 없다", async () => {
    const t = await scripted({ text: "watch" }), api = await httpApi(t);
    const file = await upload(t, "앱 소개", { html: deck({ [FIRST]: "바뀐 첫 문장은 이렇게 시작합니다." }) });
    expect(file.reply).not.toContain("다릅니다");
    const reply = await ok(t.done([file.id]));
    expect(reply + reports(t).at(-1)!).not.toMatch(/다릅니다|\[지킬 글\]|\[서버 검사\]/);
    expect(t.book.runs(t.project.id).filter(r => r.mode === "watch").map(r => [r.place, r.result, r.code]).sort()).toEqual([["file", "shown", null], ["post", "returned", "owner_text_changed"], ["post", "shown", null]]);
    expect(t.book.keep(t.keep.id)!.returns).toBe(0);
    const list = await (await api("GET", `/api/projects/${t.project.id}/requests`)).json() as OwnerRequestList;
    expect([...list.open, ...list.closed][0]).not.toHaveProperty("textDiffs");
  }, SLOW);

  test("항목 목록: 이름·대표 말·답, 넘어간 말. 요청에는 수와 남은 이름", async () => {
    const t = await checksOn({ text: "on" }), api = await httpApi(t), { request } = await requested(t, TWO);
    await assigned(t, { text: "고치기", request_id: request.id, items: [SPEED, { quote: "아래 단추는 왼쪽으로 옮겨 줘", text: "단추 왼쪽으로" }] });
    const [speed, move] = t.book.items(request.id);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "일부", body: "하나 끝", results: [{ item: speed!.id, state: "done", ref: "첫 화면" }] }));
    const at = `/api/projects/${t.project.id}/requests`, list = await (await api("GET", at)).json() as OwnerRequestList;
    expect(list.open[0]).toMatchObject({ itemCounts: { total: 2, done: 1, notDone: 0, open: 1 }, openItemNames: ["단추 왼쪽으로"] });
    const got = await (await api("GET", `${at}/${request.id}/items`)).json() as RequestItemsResult;
    expect(got.items.map(i => [i.id, i.text, i.quote, i.state, i.members])).toEqual([[speed!.id, "속도 조절", SPEED.quote, "done", [t.worker.name]], [move!.id, "단추 왼쪽으로", "아래 단추는 왼쪽으로 옮겨 줘", "open", [t.worker.name]]]);
    expect(got.texts).toEqual([]);
  }, SLOW);

  test("지킬 글이 없는 보고는 자료를 읽지 않는다", async () => {
    const t = await checksOn({ text: "on" }), { request } = await requested(t, ONE);
    await assigned(t, { text: "환불 단추", request_id: request.id, items: [{ item: t.book.items(request.id)[0]!.id }] });
    const file: FileDoc = t.store.createFile({ projectId: t.project.id, title: "화면", who: t.worker.name, memberId: t.worker.id, kind: "artifact", html: deck() }), read = spyOn(t.store, "getFileHtml");
    expect(await reviewPostText(t.store, t.worker, { kind: "완료", title: "끝", fileIds: [file.id], results: [{ item: t.book.items(request.id)[0]!.id, state: "done", ref: file.id }] })).toBeNull();
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  }, SLOW);
});

test("내보내기에 항목과 답이 실린다. 항목이 없는 프로젝트는 예전 파일 그대로다", async () => {
  const t = await checksOn(), { request } = await requested(t, ONE);
  const zip = async () => {
    const made = await exportProjectZip(t.store, t.config, t.project.id);
    const file = join(t.home, "out.zip");
    await Bun.write(file, await new Response(made.stream).arrayBuffer());
    const read = (name: string) => Bun.spawnSync(["/usr/bin/unzip", "-p", file, name]).stdout.toString();
    return { names: Bun.spawnSync(["/usr/bin/unzip", "-Z1", file]).stdout.toString().trim().split("\n"), read };
  };
  const full = await zip();
  expect(full.names).toContain("request-items.json");
  expect(JSON.parse(full.read("request-items.json"))).toMatchObject([{ requestId: request.id, quote: ONE, state: "open", links: [] }]);
  expect(JSON.parse(full.read("manifest.json")).counts.requestItems).toBe(1);
  t.db.query("DELETE FROM request_items").run();
  const plain = await zip();
  expect(plain.names).not.toContain("request-items.json");
  expect(JSON.parse(plain.read("manifest.json")).counts).not.toHaveProperty("requestItems");
}, SLOW);
