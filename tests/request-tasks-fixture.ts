// 0.5.1 시킨 일마다의 줄(OwnerRequest.tasks)을 보는 시험이 함께 쓰는 틀. tests/checks-fixture.ts 위에 얹는다: 비서가 도구로 넘기고 PM 이 받을 때까지를 한 번에 한다.
// 대표 글은 모두 지어낸 문장이다.
import { expect } from "bun:test";
import type { OwnerRequest, RequestTask } from "../shared/types.ts";
import { glanceTasks, withTasks } from "../server/flows/request-tasks.ts";
import { withItemCounts } from "../server/flows/text-checks.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { type Checks, checksOn, ok, rest } from "./checks-fixture.ts";
import { ownerSays, until, withWorker } from "./secretary-fixture.ts";

export const THREE = "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘. 그리고 안내 메일을 보내 줘";
export const COLOR = { text: "로그인 단추 색 바꾸기", quote: "로그인 단추 색을 바꿔 줘" };
export const PAY = { text: "결제 오류 고치기", quote: "결제 오류를 고쳐 줘" };
export const MAIL = { text: "안내 메일 보내기", quote: "안내 메일을 보내 줘" };

export const current = (t: Checks, id: string) => secretaryBook(t.store).request(id)!;
export const seen = (t: Checks, id: string): OwnerRequest => withTasks(t.store, withItemCounts(t.store, current(t, id)));
export const rows = (t: Checks, id: string): RequestTask[] => seen(t, id).tasks ?? [];
export const names = (t: Checks, id: string) => rows(t, id).map(r => `${r.text}:${r.state}`);
export const handed = (t: Checks, id: string) => t.store.listDeliveries(t.project.id).filter(d => d.kind === "request" && d.text.includes(id)).map(d => d.text);

/** 비서가 도구로 넘기고 PM 이 받을 때까지 기다린다. */
export async function asked(t: Checks, body: string, args: Record<string, unknown> = {}) {
  await rest(t, t.secretary); await rest(t, t.pm);
  const said = await ownerSays(t, body);
  const reply = await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [`#${said.id}`], note: "화면 손보기", reply: "네, 맡겼어요.", ...args }));
  const id = /#(rq_\S+)/.exec(reply)![1]!;
  await rest(t, t.secretary);
  await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(id)), "PM 이 요청을 받음");
  return { id, said };
}
export async function amended(t: Checks, id: string, body: string, args: Record<string, unknown> = {}) {
  await rest(t, t.secretary); await rest(t, t.pm);
  const said = await ownerSays(t, body), before = handed(t, id).length;
  await ok(t.call(t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [said.id], reply: "네, 전했어요.", ...args }));
  await rest(t, t.secretary);
  await until(() => handed(t, id).length > before && t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(said.id)), "PM 이 덧붙임을 받음");
  return said;
}
export const split = (t: Checks, id: string, ...items: { quote: string; text: string }[]) => ok(t.call(t.pm, "request_items", { request_id: id, split: items }));

/** 일 셋을 맡긴 요청과 두 팀장. */
export async function three(t?: Checks) {
  t ??= await checksOn();
  const { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), [color, pay, mail] = rows(t, id).map(r => r.id) as [string, string, string];
  const other = await withWorker(t, "문서 정리", "docs");
  t.book.noteToolShape(other.id, "checks1");
  const row = (item: string) => rows(t, id).find(r => r.id === item)!;
  return { t, id, color, pay, mail, other, row };
}

/** 앱의 '절 고르기'(SPEC2 4-1)로 센 열린 요청의 줄 수. */
export function counted(requests: readonly OwnerRequest[]) {
  const lines = { blocked: 0, going: 0, held: 0 };
  let left = 0;
  for (const r of requests) {
    if (!r.tasks) { const at = r.hold ? "held" : r.stage === "blocked" ? "blocked" : "going"; lines[at]++; if (at !== "held") left++; continue; }
    let here = r.tasksRest ? 1 : 0;
    lines.going += here;
    for (const task of r.tasks) {
      if (task.cancelled) continue;
      if (task.blocked) { lines.blocked++; here++; } else if (task.hold) lines.held++; else if (task.state === "open") { lines.going++; here++; }
    }
    lines.blocked += r.looseBlocks?.length ?? 0;
    left += here || (r.looseBlocks?.length ? 1 : 0);
  }
  return { lines, left };
}
/** 요약의 줄 수와 잠금 화면의 남은 일이 앱이 세는 수와 같다. 막혔다는 요청에 까닭이 보이지 않는 경우도 없다. */
export function agrees(t: Checks) {
  const open = secretaryBook(t.store).list(t.project.id, 0).open.map(r => withTasks(t.store, r)), want = counted(open);
  expect(t.store.getProject(t.project.id)!.secretary!.requests!.lines).toEqual(want.lines);
  expect(glanceTasks(t.store, [t.project])?.left ?? 0).toBe(want.left);
  for (const r of open) if (r.stage === "blocked" && r.tasks?.some(task => task.state !== "done" && task.state !== "answered")) expect([r.id, r.tasks.some(task => task.blocked || task.hold?.blocked) || !!r.looseBlocks?.length]).toEqual([r.id, true]);
}
