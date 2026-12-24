// 0.3.5 자동 검사 T1: '꺼짐 = 0.3.4 그대로' 고정본을 만드는 도구.
//
// 비서 모드를 끈 프로젝트와, 비서 모드는 켰지만 검사(settings 의 checks)가 off 인 프로젝트에서 AI 가 받는 글을 모은다:
// 역할마다의 도구 목록·설명·스키마, 지침, 직원에게 간 지시 글과 봉투, 도구(post·file·ask·owner_notify 등)의 답 글, 저장된 전달·요청·결재의 모양.
// 매번 다른 값(홈·폴더·id·열쇠·시각)은 자리표로 바꾼다. id 는 처음 나온 차례대로 번호를 붙여, 같은 것을 가리키는지까지 견준다. 판 번호는 싣지 않는다.
// 기준 값은 tests/fixtures/checks-off-snapshot.json 이다. 12-23 에 0.3.4(6421b25)의 server/ 그대로에서 떴다.
// 검사와 상관없는 변경으로 바뀌면 다시 쓰고(IAMCEO_WRITE_CHECKS_OFF=1 로 tests/checks-off.test.ts 를 돌린다), 바뀐 칸이 그 변경의 것인지 본다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프·도구). 글은 지어낸 것이다.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Member } from "../../shared/types.ts";
import { listAgentTools } from "../../server/agent-tools.ts";
import type { Store } from "../../server/store.ts";
import { without } from "./capabilities.ts";
import { ownerSays, secretaryOn, setup, started, until, withWorker } from "../secretary-fixture.ts";

export const CHECKS_OFF_PATH = join(import.meta.dir, "checks-off-snapshot.json");

/** 설정 표의 checks 줄. undefined 면 줄을 만들지 않는다. 0.3.4 는 모르는 줄이라 지나친다. 세션이 뜨기 전에 적어 둔다. */
export type ChecksRow = { items: "off" | "watch" | "on"; text: "off" | "watch" | "on" } | undefined;
type ToolText = { description: string; inputSchema: unknown };
export interface ChecksOffCase {
  /** 역할마다의 도구 목록(차례 그대로): 이름·설명·입력 스키마. */
  tools: Record<string, { name: string; description: string; inputSchema: unknown }[]>;
  /** 역할마다의 지침(세션을 띄울 때 쓰는 글). */
  rules: Record<string, string>;
  /** 도구를 부른 차례와 답. 오류면 앞에 '[오류] '. */
  replies: Record<string, string>;
  /** 저장된 전달 글(받는 이마다 만든 차례). */
  deliveries: Record<string, string[]>;
  /** 실제로 들어간 입력(봉투까지, 받는 이마다 들어간 차례). */
  wires: Record<string, string[]>;
  /** 앱·비서가 읽는 요청과 결재의 모양. */
  views: Record<string, unknown>;
}

type Fixture = ReturnType<typeof setup> & { pm: Member };

const rowsOf = (checks: ChecksRow) => checks ? { settingRows: { checks } } : {};

/** 도구 답에서 id 를 꺼낸다(rq_…·f_…·msg_… 등). */
function idIn(reply: string, prefix: string): string {
  const id = reply.match(new RegExp(`${prefix}_[A-Za-z0-9]{12}`))?.[0];
  if (!id) throw new Error(`${prefix}_ id 가 없습니다: ${reply}`);
  return id;
}

/** 작업본을 켠 프로젝트처럼 보이는 저장소(도구 목록만 볼 때). 나머지는 진짜 저장소다. */
export function withWorktrees(store: Store): Store {
  return new Proxy(store, { get(target, key) {
    if (key === "worktreeModeOn" || key === "worktreeInUse") return () => true;
    const value = Reflect.get(target, key, target) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

const DECK = [
  "<!doctype html><html><body><h1>소개</h1>",
  "<p>저희 서비스는 문제를 풀며 배우는 앱입니다.</p>",
  "<p>지금 이용자는 천 명입니다.</p>",
  "</body></html>",
].join("\n");

/** 두 경우가 함께 쓰는 자취 모음. */
function recorder(t: Fixture) {
  const labels = new Map<string, string>();
  const replies: Record<string, string> = {};
  const call = async (label: string, member: Member, name: string, args: Record<string, unknown>): Promise<string> => {
    const result = await t.call(member, name, args);
    if (replies[label] !== undefined) throw new Error(`같은 이름의 차례: ${label}`);
    replies[label] = `${result.isError ? "[오류] " : ""}${result.text}`;
    return result.text;
  };
  const toolsOf = (member: Member, store: Store = t.store) => listAgentTools(t.store.requireMember(member.id), { store }).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  const rulesOf = (member: Member) => (t.orch as unknown as { rulesFor(member: Member, project: unknown): string }).rulesFor(t.store.requireMember(member.id), t.store.requireProject(member.projectId));
  const finish = (tools: ChecksOffCase["tools"], rules: ChecksOffCase["rules"], views: ChecksOffCase["views"]): ChecksOffCase => {
    const byMember = (rows: { memberId: string; text: string }[]) => Object.fromEntries([...labels].map(([id, label]) => [label, rows.filter(r => r.memberId === id).map(r => r.text)]));
    const out: ChecksOffCase = { tools, rules, replies, deliveries: byMember(t.store.listDeliveries(t.project.id)), wires: byMember(t.runner.sent), views };
    return settle(out, t, labels);
  };
  return { labels, call, toolsOf, rulesOf, finish };
}

/** 매번 다른 값을 자리표로. id 번호는 이 묶음 안에서 처음 나온 차례다. */
function settle(value: ChecksOffCase, t: Fixture, labels: Map<string, string>): ChecksOffCase {
  const fixed: [string, string][] = [];
  for (const [path, label] of [[t.home, "<HOME>"], [t.work, "<WORK>"], [realpathSync(join(import.meta.dir, "..", "..")), "<REPO>"]] as const) {
    fixed.push([path, label]);
    if (path.startsWith("/private/")) fixed.push([path.slice("/private".length), label]);
  }
  for (const [id, label] of labels) fixed.push([id, `<${label}>`]);
  fixed.push([t.project.id, "<PROJECT>"]);
  const seen = new Map<string, string>(), counts = new Map<string, number>();
  const clean = (raw: string): string => {
    let text = raw;
    for (const [from, to] of fixed) text = text.split(from).join(to);
    return text
      .replace(/#iamceo_b_[A-Za-z0-9_-]{22}/g, "#iamceo_b_<BATCH>").replace(/#iamceo_[A-Za-z0-9_-]{22}/g, "#iamceo_<MARK>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>")
      .replace(/msg_delegation_ack_[0-9a-f]{32}/g, "<ack>").replace(/\d\d-\d\d\([일월화수목금토]\)/g, "<DATE>")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<TIME>").replace(/(?<!\d)\d\d:\d\d(?!\d)/g, "<CLOCK>").replace(/\d+분째/g, "<n>분째")
      // 글의 순번은 상태 사건까지 세는 수라 사건이 겹치는 차례에 따라 달라진다.
      .replace(/순번 \d+/g, "순번 <n>").replace(/"sequence":\d+/g, '"sequence":"<n>"')
      .replace(/(?<![A-Za-z0-9])([a-z]{1,5})_[A-Za-z0-9]{12}(?![A-Za-z0-9])/g, (id, prefix: string) => {
        if (!seen.has(id)) {
          counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
          seen.set(id, `<${prefix}:${counts.get(prefix)}>`);
        }
        return seen.get(id)!;
      });
  };
  const walk = (item: unknown): unknown => typeof item === "string" ? clean(item)
    : Array.isArray(item) ? item.map(walk)
    : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]))
    : item;
  return walk(value) as ChecksOffCase;
}

const busy = (t: Fixture, member: Member) => until(() => t.runner.isBusy(member.id), `${member.name} 이(가) 일하는 중`);
const got = (t: Fixture, member: Member, part: string) => until(() => t.runner.textsTo(member.id).some(x => x.includes(part)), `${member.name} 이(가) 받음: ${part}`);
/** 받을 것을 다 받고 쉴 때까지 턴을 끝낸다. 겹쳐 묶이는 차례가 시험마다 달라지지 않게 한 사건마다 부른다. */
const rest = (t: Fixture, member: Member) => until(() => {
  if (t.runner.isBusy(member.id)) { t.runner.end(member.id); return false; }
  return t.store.listPending(member.id).every(d => !d.wake);
}, `${member.name} 쉼`);

/** 직원 쪽의 자취(두 경우가 같은 차례를 밟는다): 자료 올리기·판 갈이·결재·보고·보고 읽기·틀린 인자. 직원이 지시를 받아 일하는 중이어야 한다. 올린 결재의 id 를 돌려준다. */
async function workerSteps(t: Fixture, r: ReturnType<typeof recorder>, worker: Member): Promise<string> {
  mkdirSync(join(t.work, "out"), { recursive: true });
  writeFileSync(join(t.work, "out", "note.md"), "# 정리\n\n저희 서비스는 문제를 풀며 배우는 앱입니다.\n");
  const v1 = await r.call("file html", worker, "file", { title: "소개 장표", summary: "첫 판", html: DECK });
  const first = idIn(v1, "f");
  const v2 = await r.call("file 같은 제목", worker, "file", { title: "소개 장표", html: DECK.replace("천 명", "1,000명") });
  const file = idIn(v2, "f");
  const v3 = await r.call("file replaces", worker, "file", { title: "소개 장표", html: DECK.replace("저희", "우리"), replaces: file });
  await r.call("file md 경로", worker, "file", { title: "정리", path: "out/note.md" });
  await r.call("file 이미 바뀐 판", worker, "file", { title: "소개 장표", html: DECK, replaces: first });
  await r.call("file 제목 없음", worker, "file", { content: "글" });
  const latest = idIn(v3, "f");
  await r.call("ask 자료와 함께", worker, "ask", { title: "첫 문장을 정해 주세요", detail: "소개 장표의 첫 문장입니다.", options: [{ k: "a", label: "지금 글 그대로" }, { k: "b", label: "짧게 줄이기", desc: "한 줄로 줄입니다" }], rec: "a", file_id: latest });
  const decision = t.store.listOpenDecisionsByMember(worker.id)[0]!.id;
  await r.call("ask 틀린 추천", worker, "ask", { title: "무엇으로 할까요", detail: "둘 중 하나입니다.", options: [{ k: "a", label: "하나" }], rec: "z" });
  await r.call("post 진행", worker, "post", { kind: "진행", title: "소개 장표를 만들고 있습니다" });
  await r.call("post 알림", worker, "post", { kind: "알림", title: "참고 자료를 찾았습니다", body: "두 개입니다.", file_ids: [latest] });
  const done = await r.call("post 완료", worker, "post", { kind: "완료", title: "소개 장표를 만들었습니다", body: "첫 문장은 결재로 물었습니다.\n- 자료 하나", file_ids: [latest], decision_id: decision });
  const report = idIn(done, "msg");
  await r.call("post 정정", worker, "post", { kind: "완료", title: "소개 장표를 고쳤습니다", corrects_message_id: report });
  await r.call("post 제목 없음", worker, "post", { kind: "완료" });
  await r.call("post 모르는 종류", worker, "post", { kind: "끝", title: "끝" });
  await r.call("post 없는 자료", worker, "post", { kind: "완료", title: "없는 자료를 이은 보고", file_ids: ["f_none"] });
  await r.call("post report_id", worker, "post", { report_id: report });
  await r.call("post report_id 와 다른 칸", worker, "post", { report_id: report, kind: "완료" });
  await r.call("request_items 는 없는 도구", worker, "request_items", {});
  return decision;
}

/** 비서 모드를 끈 프로젝트: 총괄·직원 둘·직접 띄운 직원. */
export async function capturePlain(checks: ChecksRow): Promise<ChecksOffCase> {
  const t = await started(rowsOf(checks));
  const r = recorder(t);
  const lead = t.pm;
  r.labels.set(lead.id, "lead");
  const worker = (await t.orch.addMember(t.project.id, { name: "소개 장표", handle: "deck" })).member;
  await t.orch.pump(worker.id);
  r.labels.set(worker.id, "deck");
  const manual = t.store.createMember({ projectId: t.project.id, handle: "manual", name: "직접 직원", kind: "worker", origin: "manual", status: "idle" });
  r.labels.set(manual.id, "manual");
  await t.orch.sendUserMessage(t.project.id, { text: "소개 장표를 만들어 줘. 그리고 첫 문장은 짧게 해 줘" });
  await got(t, lead, "소개 장표를 만들어 줘");
  await r.call("team_assign", lead, "team_assign", { member: "deck", text: "소개 장표를 만든다.\n끝: 자료로 올린다", user_quote: "소개 장표를 만들어 줘" });
  await got(t, worker, "소개 장표를 만든다");
  await r.call("team_assign 대기열", lead, "team_assign", { member: "deck", text: "첫 문장을 줄인다", user_quote: "없는 인용입니다 정말로 없습니다" });
  await r.call("team_assign 요청 칸", lead, "team_assign", { member: "deck", text: "첫 문장을 줄인다", request_id: "rq_none" });
  await r.call("owner_notify 는 없는 도구", lead, "owner_notify", { kind: "알림", title: "소식" });
  await r.call("request_items 는 총괄에게도 없다", lead, "request_items", {});
  await r.call("team_add", lead, "team_add", { name: "글 다듬기", role: "글을 다듬는다", handle: "copy", first_instruction: "첫 문장 후보 셋을 쓴다", user_quote: "첫 문장은 짧게 해 줘" });
  const copy = t.store.listMembers(t.project.id).find(m => m.handle === "copy")!;
  r.labels.set(copy.id, "copy");
  await got(t, copy, "첫 문장 후보 셋을 쓴다");
  await r.call("총괄 post 완료", lead, "post", { kind: "완료", title: "맡겼습니다" });
  // 총괄의 턴은 직원의 보고가 다 모인 뒤에 끝낸다(한 봉투에 몇 건이 묶이는지가 달라지지 않게).
  const decision = await workerSteps(t, r, worker);
  await rest(t, lead);
  // 결재를 올린 직원은 답(메모 있음)을 기다린다. 답이 오면 줄 서 있던 지시와 함께 들어간다.
  await t.orch.answerDecision(decision, { choice: "b", note: "그리고 이용자 수도 넣어 줘" });
  t.runner.end(worker.id);
  await got(t, worker, "이용자 수도 넣어 줘");
  await busy(t, worker);
  await r.call("post 막힘", worker, "post", { kind: "막힘", title: "이용자 수를 모릅니다" });
  await rest(t, worker);
  await rest(t, lead);
  // 보고 없이 끝난 턴(자동 알림).
  t.runner.cb({ type: "turn_end", memberId: copy.id, finalText: "후보 셋을 적었습니다\n1. 짧은 문장", isError: false });
  t.runner.busy.delete(copy.id);
  await until(() => t.store.listDeliveries(t.project.id).some(d => d.memberId === lead.id && d.text.includes("(자동) 알림")), "자동 알림");
  await rest(t, lead);
  await r.call("직접 직원 post 완료", manual, "post", { kind: "완료", title: "직접 한 일을 끝냈습니다" });
  await rest(t, lead);
  await r.call("board", lead, "board", {});
  return r.finish(
    // 작업본을 켠 프로젝트의 team_merge 에는 0.4.0 의 반영 카드 칸이 있다. 여기서는 카드가 없는 모양을 견주고, 카드의 칸은 checks-off.test.ts 의 T3 가 본다.
    { lead: r.toolsOf(lead), "lead 작업본": without(["mergeCards"], () => r.toolsOf(lead, withWorktrees(t.store))), worker: r.toolsOf(worker), manual: r.toolsOf(manual) },
    { lead: r.rulesOf(lead), worker: r.rulesOf(worker) },
    { decision: t.store.getDecision(decision) },
  );
}

/** 비서 모드를 켠 프로젝트: 비서·PM·직원 둘·직접 띄운 직원. checks 는 off 여야 한다. */
export async function captureSecretary(checks: ChecksRow): Promise<ChecksOffCase> {
  const t = await secretaryOn({ ...rowsOf(checks), secretaryAlways: false });
  const r = recorder(t);
  const { pm, secretary } = t;
  r.labels.set(secretary.id, "secretary").set(pm.id, "pm");
  const worker = await withWorker(t, "소개 장표", "deck");
  r.labels.set(worker.id, "deck");
  const manual = t.store.createMember({ projectId: t.project.id, handle: "manual", name: "직접 직원", kind: "worker", origin: "manual", status: "idle" });
  r.labels.set(manual.id, "manual");
  /** 소식 창을 지금 닫아 비서에게 보낸다(시간을 기다리지 않는다). */
  const flush = () => t.orch.flushOwnerDigests(undefined, Date.now() + 3_600_000);

  // 요청 1: 시킨 일이 둘이고 그림이 붙은 글.
  const image = t.store.createAttachment({ id: "a_picture00001", name: "화면.png", mime: "image/png", size: 4, path: join(t.home, "inbox", "a_picture00001.png") });
  mkdirSync(join(t.home, "inbox"), { recursive: true });
  writeFileSync(image.path, "png!");
  const said = await t.orch.sendUserMessage(t.project.id, { text: "소개 장표를 만들어 줘. 그리고 첫 문장은 짧게 해 줘", attachmentIds: [image.id] });
  await got(t, secretary, "소개 장표를 만들어 줘");
  await busy(t, secretary);
  await r.call("request create", secretary, "request", { action: "create", source_message_ids: [`#${said.id}`], note: "소개 장표 만들기", reply: "네, 맡겼어요." });
  const first = t.orch.ownerRequests(t.project.id).open[0]!.id;
  await got(t, pm, `#${first}]`);
  await rest(t, secretary);
  await r.call("team_assign", pm, "team_assign", { member: "deck", text: "소개 장표를 만든다.\n끝: 자료로 올린다", user_quote: "소개 장표를 만들어 줘" });
  await got(t, worker, "소개 장표를 만든다");
  await r.call("team_assign 대기열", pm, "team_assign", { member: "deck", text: "첫 문장을 줄인다", request_id: first });
  await r.call("team_assign 없는 요청", pm, "team_assign", { member: "deck", text: "첫 문장을 줄인다", request_id: "rq_none" });
  await r.call("team_assign 그냥", pm, "team_assign", { member: "manual", text: "참고 자료를 찾는다" });
  await r.call("team_add", pm, "team_add", { name: "글 다듬기", role: "글을 다듬는다", handle: "copy", first_instruction: "첫 문장 후보 셋을 쓴다", request_id: first });
  const copy = t.store.listMembers(t.project.id).find(m => m.handle === "copy")!;
  r.labels.set(copy.id, "copy");
  await got(t, copy, "첫 문장 후보 셋을 쓴다");
  await r.call("request_items 는 없는 도구(PM)", pm, "request_items", {});
  await r.call("owner_notify 알림", pm, "owner_notify", { kind: "알림", title: "장표를 만들고 있습니다" });
  flush();
  await rest(t, secretary);
  const decision = await workerSteps(t, r, worker);
  flush();
  await rest(t, secretary);
  await rest(t, pm);

  // 요청 1 에 덧붙임. PM 이 아직 못 받은 덧붙임이 있으면 완료를 돌려보낸다.
  await t.orch.sendUserMessage(t.project.id, { text: "장표는 어디까지 됐어?", targetMemberId: pm.id });
  await got(t, pm, "장표는 어디까지 됐어?");
  await busy(t, pm);
  const more = await ownerSays(t, "장표에 이용자 수도 넣어 줘");
  await r.call("request amend", secretary, "request", { action: "amend", request_id: first, source_message_ids: [more.id] });
  await r.call("owner_notify 덧붙임이 기다림", pm, "owner_notify", { kind: "완료", title: "장표가 끝났습니다", request_id: first });
  await rest(t, secretary);
  await rest(t, pm);

  // 비서가 대표 말로 결재에 답한다.
  const pick = await ownerSays(t, "첫 문장은 짧게 줄이기로 해 줘");
  await r.call("decision_answer", secretary, "decision_answer", { decision_id: decision, choice: "b", note: "짧게", source_message_id: pick.id });
  await rest(t, secretary);
  t.runner.end(worker.id);
  await got(t, worker, "짧게 줄이기");
  await busy(t, worker);
  await r.call("post 막힘", worker, "post", { kind: "막힘", title: "이용자 수를 모릅니다", body: "숫자를 알려 주셔야 합니다" });
  flush();
  await rest(t, secretary);
  await rest(t, worker);
  await rest(t, pm);

  // 보고 없이 끝난 턴(자동 알림).
  t.runner.cb({ type: "turn_end", memberId: copy.id, finalText: "후보 셋을 적었습니다\n1. 짧은 문장", isError: false });
  t.runner.busy.delete(copy.id);
  await until(() => t.store.listDeliveries(t.project.id).some(d => d.memberId === pm.id && d.text.includes("(자동) 알림")), "자동 알림");
  await rest(t, pm);
  // 보고 보완 턴까지 끝난 뒤에 잠재운다.
  await rest(t, copy);
  await r.call("team_sleep", pm, "team_sleep", { member: "copy" });
  await r.call("team_resume", pm, "team_resume", { member: "copy", first_instruction: "후보를 하나로 줄인다", request_id: first });
  await got(t, copy, "후보를 하나로 줄인다");

  // PM 의 결재·막힘·완료. 완료는 요청을 닫는다.
  await r.call("PM ask", pm, "ask", { title: "이용자 수를 알려 주세요", detail: "장표에 넣을 숫자입니다." });
  const asked = t.store.listOpenDecisionsByMember(pm.id)[0]!.id;
  await r.call("owner_notify 결재", pm, "owner_notify", { kind: "결재", title: "이용자 수가 필요합니다", decision_id: asked, request_id: first });
  flush();
  await rest(t, secretary);
  await t.orch.answerDecision(asked, { note: "천 명이야. 그리고 표지도 바꿔 줘" });
  await r.call("owner_notify 막힘", pm, "owner_notify", { kind: "막힘", title: "표지 그림이 없습니다", body: "그림을 주셔야 합니다", request_id: first });
  flush();
  await rest(t, secretary);
  await r.call("owner_notify 급한 알림", pm, "owner_notify", { kind: "알림", title: "지금 장표를 보내지 마세요", urgent: true });
  flush();
  await rest(t, secretary);
  await r.call("비서 board", secretary, "board", {});
  await r.call("owner_notify 요청 없는 완료", pm, "owner_notify", { kind: "완료", title: "참고 자료를 정리했습니다" });
  await r.call("owner_notify 완료", pm, "owner_notify", { kind: "완료", title: "소개 장표가 끝났습니다", body: "첫 문장을 줄이고 숫자를 넣었습니다", request_id: first });
  await r.call("owner_notify 또 완료", pm, "owner_notify", { kind: "완료", title: "소개 장표가 끝났습니다", request_id: first });
  await r.call("owner_notify 없는 요청", pm, "owner_notify", { kind: "완료", title: "끝", request_id: "rq_none" });
  await r.call("owner_notify 제목 없음", pm, "owner_notify", { kind: "완료", request_id: first });
  flush();
  await rest(t, secretary);
  await rest(t, pm);

  // 요청 2: 한 줄짜리를 취소한다.
  const one = await ownerSays(t, "로고 색을 바꿔 줘");
  await r.call("request create 한 줄", secretary, "request", { action: "create", source_message_ids: [one.id] });
  const second = t.orch.ownerRequests(t.project.id).open[0]!.id;
  await rest(t, secretary);
  await rest(t, pm);
  const stop = await ownerSays(t, "로고 색은 그만둬 줘");
  await r.call("request cancel", secretary, "request", { action: "cancel", request_id: second, source_message_ids: [stop.id] });
  await r.call("requests", secretary, "requests", {});
  await r.call("requests 하나", secretary, "requests", { request_id: first });
  await r.call("비서 post", secretary, "post", { kind: "진행", title: "로고 색은 그만두라고 전했어요" });
  await r.call("비서 request_items 는 없는 도구", secretary, "request_items", {});
  await rest(t, secretary);
  await rest(t, pm);
  return r.finish(
    { secretary: r.toolsOf(secretary), pm: r.toolsOf(pm), "pm 작업본": r.toolsOf(pm, withWorktrees(t.store)), worker: r.toolsOf(worker), manual: r.toolsOf(manual) },
    { secretary: r.rulesOf(secretary), pm: r.rulesOf(pm), worker: r.rulesOf(worker) },
    { requests: t.orch.ownerRequests(t.project.id), decisions: [decision, asked].map(id => t.store.getDecision(id)) },
  );
}

/** 기준 파일의 모양. 같은 도구 글이 역할마다 되풀이되므로 한 번만 적고 `이름:지문` 으로 가리킨다. */
interface ChecksOffFile {
  toolTexts: Record<string, ToolText>;
  cases: Record<string, Omit<ChecksOffCase, "tools"> & { tools: Record<string, string[]> }>;
}

export function readChecksOff(name: "plain" | "secretary"): ChecksOffCase {
  const file = JSON.parse(readFileSync(CHECKS_OFF_PATH, "utf8")) as ChecksOffFile;
  const { tools, ...rest } = file.cases[name]!;
  return { ...rest, tools: Object.fromEntries(Object.entries(tools).map(([role, keys]) => [role, keys.map(key => ({ name: key.slice(0, key.lastIndexOf(":")), ...file.toolTexts[key]! }))])) };
}

/** 기준 파일을 다시 쓴다(tests/checks-off.test.ts 가 IAMCEO_WRITE_CHECKS_OFF=1 일 때만 부른다). */
export function writeChecksOff(cases: Record<"plain" | "secretary", ChecksOffCase>): void {
  const file: ChecksOffFile = { toolTexts: {}, cases: {} };
  for (const [name, { tools, ...rest }] of Object.entries(cases)) {
    file.cases[name] = { ...rest, tools: Object.fromEntries(Object.entries(tools).map(([role, list]) => [role, list.map(({ name: tool, ...text }) => {
      const key = `${tool}:${createHash("sha256").update(JSON.stringify(text)).digest("hex").slice(0, 12)}`;
      file.toolTexts[key] = text;
      return key;
    })])) };
  }
  writeFileSync(CHECKS_OFF_PATH, `${JSON.stringify(file, null, 1)}\n`);
}
