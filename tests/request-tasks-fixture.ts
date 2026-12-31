// 0.5.1 시킨 일마다의 줄(OwnerRequest.tasks)을 보는 시험이 함께 쓰는 틀. tests/checks-fixture.ts 위에 얹는다: 비서가 도구로 넘기고 PM 이 받을 때까지를 한 번에 한다.
// 대표 글은 모두 지어낸 문장이다.
import type { OwnerRequest, RequestTask } from "../shared/types.ts";
import { withTasks } from "../server/flows/request-tasks.ts";
import { withItemCounts } from "../server/flows/text-checks.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { type Checks, ok, rest } from "./checks-fixture.ts";
import { ownerSays, until } from "./secretary-fixture.ts";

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
