// 0.4.0 예약의 허락 판정(server/schedule-consent.ts)을 넣기 전과 뒤에, 예약이 없는 서버의 전달 글이 글자까지 같은지 견주는 틀.
// 대표 글이 근거로 실리는 길을 한 번씩 지나게 하고, 팀장·PM·비서의 줄에 쌓인 글과 도구의 답을 모은다. 번호와 때만 차례 이름으로 바꾼다.
// 기준본(owner-quotes.json)은 이 파일을 판정이 없던 743a635 의 코드에서 돌려 만들었다. 시험은 tests/schedule-consent.test.ts 에 있다.
// 0.4.0: 프로젝트가 처음부터 비서와 시작하므로 PM 에게 가던 '비서 모드가 켜져' 알림 한 줄은 기준본에서 뺐다.
// 0.5.0: 팀이 적은 까닭이 대표나 서버의 말로 읽히지 않게 따옴표로 싸고 '적은 까닭'을 붙인다(server/flows/member.ts closeAsk). 기준본의 닫힘 알림 두 줄만 그에 맞췄다.
import { ownerSays, secretaryOn, started, until, withWorker } from "../secretary-fixture.ts";

/** 번호(접두어_…)는 처음 나온 차례로, 시각은 T 로 바꾼다. */
function plain(): (value: unknown) => unknown {
  const seen = new Map<string, string>();
  return value => JSON.parse(JSON.stringify(value)
    .replace(/\b(msg|rq|d|dl|m|p|td|pr|a|r)_[A-Za-z0-9]{10,}/g, (id, head: string) => { let name = seen.get(id); if (!name) seen.set(id, name = `${head}_${seen.size + 1}`); return name; })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "T").replace(/\b\d\d:\d\d(?=부터|에 )/g, "HH:MM").replace(/\d+분째/g, "N분째")
    .replace(/\/[^\s"\\]*iamceo-sec2[^\s"\\]*/g, "PATH"));
}
const refused = async (run: () => unknown): Promise<unknown> => {
  try { const done = await run(); return done === undefined ? "ok" : done; } catch (e) { return { error: (e as Error).message, code: (e as { code?: string }).code ?? null, status: (e as { status?: number }).status ?? null }; }
};
type T = Awaited<ReturnType<typeof started>>;
const queued = (t: T, ...ids: string[]) => ids.map(id => t.store.db.query("SELECT kind, wake, text FROM deliveries WHERE member_id = ? ORDER BY rowid").all(id));

/** 비서 모드를 끈 프로젝트. */
async function plainProject(): Promise<unknown> {
  const t = await started(), clean = plain(), out: Record<string, unknown> = {};
  const { member: pay } = await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }), { member: docs } = await t.orch.addMember(t.project.id, { name: "문서", handle: "docs" });
  await t.orch.sendUserMessage(t.project.id, { text: "결제 화면을 고치고, 시험을 돌린 다음 배포까지 해 줘" });
  await t.orch.sendUserMessage(t.project.id, { text: "진행" });
  await t.orch.sendUserMessage(t.project.id, { text: "문서만 먼저 손봐 줘", targetMemberId: docs.id });
  const assign = (args: Record<string, unknown>) => refused(async () => (await t.call(t.pm, "team_assign", args)).text);
  out.whole = await assign({ member: "pay", text: "결제 화면 고치기", user_quote: "결제 화면을 고치고, 시험을 돌린 다음 배포까지 해 줘" });
  out.part = await assign({ member: "pay", text: "배포", user_quote: "시험을 돌린 다음 배포까지 해 줘" });
  out.short = await assign({ member: "docs", text: "이어서 진행", user_quote: "진행" });
  out.none = await assign({ member: "pay", text: "다른 일", user_quote: "대표가 하지 않은 말" });
  out.direct = await assign({ member: "docs", text: "문서 손보기", user_quote: "문서만 먼저 손봐 줘" });
  out.urgent = await assign({ member: "pay", text: "급한 일", user_quote: "시험을 돌린 다음 배포까지 해 줘", urgent: true });
  const spawned = await t.call(t.pm, "team_add", { name: "검수", role: "검수", handle: "check", first_instruction: "검수", user_quote: "시험을 돌린 다음 배포까지 해 줘" });
  out.spawn = spawned.text.replace(/\d+분째/g, "N분째");
  out.outside = await refused(async () => (await t.call(t.pm, "team_add", { name: "바깥", role: "바깥", handle: "out", cwd: "/usr/share", user_quote: "/usr/share 에서 해 줘" })).text);
  const card = (title: string) => t.store.createDecision({ projectId: t.project.id, memberId: pay.id, who: pay.name, title, options: [{ k: "a", label: "진행" }, { k: "b", label: "멈춤" }] });
  const first = card("배포할까요?"), second = card("문구를 바꿀까요?"), third = card("색을 바꿀까요?");
  await t.orch.answerDecision(first.id, { choice: "a" });
  out.button = await assign({ member: "docs", text: "버튼 글 인용", user_quote: "진행" });
  out.weak = await refused(async () => (await t.orch.closeAsk(t.pm, { id: second.id, kind: "decided", reason: "이미 정함", userQuote: "진행" })).status);
  const message = t.store.listMessages(t.project.id).find(m => m.body.startsWith("결제 화면"))!;
  out.closed = await refused(async () => (await t.orch.closeAsk(t.pm, { id: second.id, kind: "decided", reason: "이미 정함", userQuote: "결제 화면을 고치고", followUp: { kind: "instruction", memberId: docs.id, text: "정한 대로", sourceMessageId: message.id } })).status);
  out.obsolete = await refused(async () => (await t.orch.closeAsk(t.pm, { id: third.id, kind: "obsolete", reason: "필요 없음", followUp: { kind: "instruction", memberId: docs.id, text: "색은 그대로", sourceMessageId: message.id } })).status);
  out.rule = await refused(async () => (await t.call(t.pm, "rule", { action: "add", text: "시험을 돌린 다음 배포", user_quote: "시험을 돌린 다음 배포까지 해 줘" })).text);
  out.ruleWeak = await refused(async () => (await t.call(t.pm, "rule", { action: "add", text: "진행", user_quote: "진행" })).text);
  out.rows = queued(t, ...t.store.listMembers(t.project.id).map(m => m.id));
  return clean(out);
}

/** 비서 모드를 켠 프로젝트. */
async function secretaryProject(): Promise<unknown> {
  const t = await secretaryOn(), clean = plain(), out: Record<string, unknown> = {}, pay = await withWorker(t);
  const said = await ownerSays(t, "결제 화면을 고치고, 시험을 돌린 다음 배포까지 해 줘");
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], note: "결제 화면", reply: "네, 맡겼어요" });
  out.assign = await refused(async () => (await t.call(t.pm, "team_assign", { member: "pay", text: "결제 화면 고치기", user_quote: "결제 화면을 고치고", request_id: request.id })).text);
  await until(() => t.runner.isBusy(pay.id), "팀장이 받음");
  const more = await t.orch.sendUserMessage(t.project.id, { text: "아 그리고 문구는 그대로 둬" });
  out.amend = (await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id], note: "문구 그대로" })).created;
  const card = t.store.createDecision({ projectId: t.project.id, memberId: pay.id, who: pay.name, title: "배포할까요?", options: [{ k: "a", label: "배포" }, { k: "b", label: "멈춤" }] });
  const yes = await t.orch.sendUserMessage(t.project.id, { text: "응 배포해" });
  out.answer = (await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: yes.id })).status;
  out.picked = await refused(async () => (await t.call(t.pm, "team_assign", { member: "pay", text: "배포", user_quote: "응 배포해" })).text);
  out.record = await refused(async () => (await t.call(t.secretary, "rule", { action: "add", text: "문구는 그대로", source_message_id: more.id, user_quote: "문구는 그대로 둬" })).text);
  const stop = await t.orch.sendUserMessage(t.project.id, { text: "결제 화면 일은 취소해 줘" });
  out.cancel = (await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id], reply: "멈추라고 했어요" })).halt ?? null;
  out.stopped = t.store.listActivity(pay.id).filter(a => a.kind === "system").map(a => a.text);
  out.rows = queued(t, t.secretary.id, t.pm.id, pay.id);
  return clean(out);
}

export async function ownerQuotes(): Promise<unknown> {
  return { plain: await plainProject(), secretary: await secretaryProject() };
}
