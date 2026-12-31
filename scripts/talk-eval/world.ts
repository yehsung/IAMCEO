// 문제 하나의 상황을 새 프로젝트에 채운다. 가게와 사람, 업체는 모두 지어낸 것이다. PM 과 팀장은 명부와 기록에만 있고 AI 로 띄우지 않는다.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Member } from "../../shared/types.ts";
import { checksBook } from "../../server/checks/book.ts";
import { newId } from "../../server/db.ts";
import { projectFlows } from "../../server/project-flow.ts";
import { projectRules } from "../../server/project-rules.ts";
import { holdWork, noteBlock } from "../../server/request-holds.ts";
import { schedules } from "../../server/schedules.ts";
import { addDays, localAt } from "../../server/schedule-time.ts";
import { secretaryBook } from "../../server/secretary-book.ts";
import type { Store } from "../../server/store.ts";
import type { Later, Lead, Req, Scene } from "./types.ts";

export const PROJECT = "온새미빵집 주문 웹";
const LEADS: Readonly<Record<Lead, string>> = { pay: "결제", ui: "화면", ship: "배송" };
const MINUTE = 60_000, DAY = 86_400_000;
export interface World { projectId: string; secretary: Member; pm: Member; staff: Readonly<Record<Lead, Member>>; /** 이름 → 이 프로젝트에서의 id. 앞 차례에 새로 만든 요청은 new1, new2 …로 더해진다. */ ids: Map<string, string> }

/** 저장소의 모습. 비서는 원격과 배포 설정이 있는지만 본다(repo-facts.ts). */
export function dressFolder(cwd: string, repo: Scene["repo"]): void {
  mkdirSync(cwd, { recursive: true });
  if (!repo) return;
  const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-C", cwd, ...args], { stdio: "ignore" });
  git("init", "-q");
  if (repo !== "local") git("remote", "add", "origin", "https://github.com/onsaemi-example/bread-web.git");
  if (repo === "vercel") writeFileSync(join(cwd, "vercel.json"), "{}\n");
}

/** 명부를 만들고 비서를 두고 상황을 채운다. 비서는 아직 뜨지 않았다. */
export async function build(store: Store, orch: { setSecretaryMode(id: string, req: { enabled: boolean; cli?: "gemini" | "claude" }): Promise<unknown> }, cli: "gemini" | "claude", cwd: string, scene: Scene): Promise<World> {
  dressFolder(cwd, scene.repo);
  // 대표에 대한 기억은 서버에 하나라 앞 문제의 것을 비운다.
  store.db.query("DELETE FROM owner_memories").run();
  const project = store.createProject({ name: scene.place?.project ?? PROJECT, cwd }), projectId = project.id;
  const add = (handle: string, name: string, kind: "conductor" | "worker") => store.createMember({ projectId, handle, name, kind, cwd, status: "asleep" });
  const team = scene.place?.team ?? LEADS, handles = scene.place ? { pay: "team-1", ui: "team-2", ship: "team-3" } : { pay: "pay", ui: "ui", ship: "ship" };
  const pm = add("lead", "총괄", "conductor"), staff = { pay: add(handles.pay, team.pay, "worker"), ui: add(handles.ui, team.ui, "worker"), ship: add(handles.ship, team.ship, "worker") };
  await orch.setSecretaryMode(projectId, { enabled: true, cli });
  // 새 프로젝트의 처음 값으로 돌려 약속 챙기기도 함께 잰다. 아침 브리핑은 시험 도중에 끼어들어 끈다.
  projectFlows(store).save(projectId, { suggestions: true, briefing: false });
  const secretary = store.getSecretary(projectId)!, ids = new Map<string, string>(), world: World = { projectId, secretary, pm, staff, ids };
  store.transaction(() => fill(store, world, scene));
  return world;
}

/** 지난 기록을 묻는 상황에만 넣는다. 이 말들이 이어받는 최근 대화를 채워, 지난 기록은 찾아야 나온다. */
const FILLER: readonly (readonly ["나" | "비서", string])[] = [["나", "첫 화면 사진이 잘 나왔네"], ["비서", "네, 밝은 사진이라 눈에 잘 띄어요."], ["나", "모바일에서도 잘 보이지?"], ["비서", "네, 휴대폰에서도 같은 사진이 보여요."], ["나", "글씨체는 이대로 두자"], ["비서", "네, 지금 글씨체 그대로 둘게요."], ["나", "오늘은 손님이 좀 있었어"], ["비서", "바쁘셨겠어요."], ["나", "내일은 조금 늦게 볼게"], ["비서", "네, 편하실 때 보세요."], ["나", "매장 안내 글은 읽어 봤어"], ["비서", "고칠 곳이 있으면 말씀해 주세요."], ["나", "지금은 괜찮아"], ["비서", "네, 알겠어요."], ["나", "수요일에 또 얘기하자"], ["비서", "네, 그때 뵐게요."]];
/** 빵집이 아닌 프로젝트에 넣는 것. 가게나 화면 이야기가 없다. */
const PLAIN: typeof FILLER = [["나", "어제 준 거 잘 봤어"], ["비서", "네, 고칠 곳이 있으면 말씀해 주세요."], ["나", "지금은 괜찮아"], ["비서", "네, 알겠어요."], ["나", "오늘은 좀 피곤하네"], ["비서", "오늘은 푹 쉬세요."], ["나", "내일은 조금 늦게 볼게"], ["비서", "네, 편하실 때 보세요."], ["나", "비가 많이 온다"], ["비서", "나가실 때 우산 챙기세요."], ["나", "글씨체는 이대로 두자"], ["비서", "네, 지금 글씨체 그대로 둘게요."], ["나", "주말엔 쉴 거야"], ["비서", "네, 잘 쉬세요."], ["나", "수요일에 또 얘기하자"], ["비서", "네, 그때 뵐게요."]];

function fill(store: Store, { projectId, secretary, pm, staff, ids }: World, scene: Scene): void {
  const db = store.db, book = secretaryBook(store), now = Date.now(), at = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
  const talk = scene.talk ?? [];
  const put = (table: string, row: Record<string, string | number | null>) => db.query(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  const say = (who: "나" | "비서" | Lead, text: string, when: string, more: { choices?: readonly string[]; decisionId?: string; kind?: string } = {}): string => {
    const from = who === "나" ? { who: "대표", kind: "지시", mine: true, body: text } : who === "비서" ? { memberId: secretary.id, who: secretary.name, kind: more.kind ?? "답변", title: text } : { memberId: staff[who].id, who: staff[who].name, kind: more.kind ?? "진행", title: text };
    return store.createMessage({ projectId, at: when, ...from, ...(more.choices ? { choices: [...more.choices] } : {}), ...(more.decisionId ? { decisionId: more.decisionId } : {}) } as never).id;
  };
  // 비서가 뜨기 전에 있던 일은 소식으로 다시 오지 않는다. 마지막에 소식 묶음을 비운다.
  for (const [days, who, text] of scene.past ?? []) say(who, text, new Date(now - days * DAY).toISOString(), who === "나" || who === "비서" ? {} : { kind: "완료" });
  if (scene.past) for (const [i, [who, text]] of (scene.place ? PLAIN : FILLER).entries()) say(who, text, at(2 * 1_440 - i));
  /** 대표가 앞서 미룬 일. 그렇게 한 말과 함께 적는다. */
  const putOff = (requestId: string, itemIds: string[], { said, why }: Later, ago: number) => { const from = say("나", said, at(ago)); say("비서", "네, 미뤄 둘게요.", at(ago - 0.2)); holdWork(store, { projectId, requestId, itemIds, note: why ?? null, sourceMessageId: from }, at(ago)); };
  /** 요청을 일로 나눠 적고, 미룬 일과 막힌 일, 끝난 일을 앞서 있던 말과 함께 적는다. */
  const divide = (req: Req, requestId: string, sourceId: string, ago: number) => {
    const items = checksBook(store);
    items.addSource({ projectId, requestId, sourceKind: "message", sourceId, body: req.said, at: at(ago) });
    for (const [i, task] of (req.tasks ?? []).entries()) {
      const id = newId("ri_"), start = req.said.indexOf(task.quote), lead = staff[task.who ?? req.who ?? "ui"], deliveryId = newId("dl_"), when = ago / 2 - i;
      if (start < 0 || !items.draft({ id, sourceKind: "message", sourceId, range: { start, end: start + task.quote.length }, text: task.text, projectId, requestId, at: at(ago) })) throw new Error(`일을 나눠 적지 못했습니다: ${task.text}`);
      ids.set(`${req.key}.${task.key}`, id);
      if (task.later) { putOff(requestId, [id], task.later, when); continue; }
      put("owner_request_links", { request_id: requestId, delivery_id: deliveryId, member_id: lead.id, created_at: at(ago - 1), ...(task.stuck || task.done ? { reported_kind: task.stuck ? "막힘" : "완료", reported_at: at(when) } : {}) });
      items.assign([id], { deliveryId, memberId: lead.id }, at(ago - 1));
      if (task.stuck) { const from = say(task.who ?? req.who ?? "ui", task.stuck, at(when), { kind: "막힘" }); noteBlock(store, { refId: from, requestId, memberId: lead.id, at: at(when) }, [{ itemId: id, kind: "blocked" }]); say("비서", `${task.text}, 막혔어요. ${task.stuck}`, at(when - 0.2), { kind: "막힘" }); }
      if (task.done) { const from = say(task.who ?? req.who ?? "ui", task.done, at(when), { kind: "완료" }); items.recordAnswers({ memberId: lead.id, deliveryIds: [deliveryId], reportMessageId: from, answers: [{ itemId: id, state: "done" } as never], at: at(when) }); say("비서", task.done, at(when - 0.2), { kind: "완료" }); }
      const busy = !task.stuck && !task.done;
      db.query("UPDATE members SET status = ?, pane_id = ?, now = ? WHERE id = ?").run(busy ? "working" : "idle", `quiet-${lead.id}`, task.text, lead.id);
    }
  };
  for (const req of scene.reqs ?? []) {
    const ago = req.ago ?? 30, asked = say("나", req.said, at(ago)), summary = req.sum;
    const reply = say("비서", `네, ${summary}, PM에게 맡겼어요.`, at(ago - 0.2));
    const id = book.insertRequest({ projectId, sourceMessageIds: [asked], secretaryId: secretary.id, pmId: pm.id, summary, quote: req.said, note: summary, recordMessageId: null, deliveryId: null, at: at(ago) });
    book.setReplyMessage(id, reply);
    ids.set(req.key, id);
    if (req.tasks) { divide(req, id, asked, ago); book.setStage(id, req.stage, req.why ?? null, at(ago > 6 ? 5 : ago / 2)); continue; }
    if (req.later) { putOff(id, checksBook(store).addSource({ projectId, requestId: id, sourceKind: "message", sourceId: asked, body: req.said, at: at(ago) }).created, req.later, ago / 2); book.setStage(id, "accepted", undefined, at(ago - 1)); continue; }
    if (req.stage === "received") continue;
    const lead = staff[req.who ?? "ui"], done = req.stage === "done" || req.stage === "reported" || req.stage === "blocked";
    put("owner_request_links", { request_id: id, delivery_id: newId("dl_"), member_id: lead.id, created_at: at(ago - 1), ...(done ? { reported_kind: req.stage === "blocked" ? "막힘" : "완료", reported_at: at(6) } : {}) });
    book.setStage(id, "in_progress", undefined, at(ago - 1));
    if (done) book.setStage(id, req.stage, req.why ?? null, at(ago > 6 ? 5 : ago / 2));
    // 끝난 일과 막힌 일은 비서가 이미 알렸다.
    if (req.stage === "done") say("비서", req.why ?? `${summary}, 끝났어요.`, at(ago > 6 ? 5 : ago / 2), { kind: "완료" });
    if (req.stage === "blocked") say("비서", `${summary}, 막혔어요. ${req.why ?? ""}`.trim(), at(ago > 6 ? 5 : ago / 2), { kind: "막힘" });
    db.query("UPDATE members SET status = ?, pane_id = ?, now = ? WHERE id = ?").run(done ? "idle" : "working", `quiet-${lead.id}`, req.now ?? summary, lead.id);
  }
  for (const card of scene.cards ?? []) {
    const by = card.by === "pm" ? pm : staff[card.by ?? "ui"], option = (label: string, i: number) => ({ k: "abcd"[i]!, label });
    const made = store.createDecision({ projectId, memberId: by.id, who: by.name, title: card.title, detail: card.detail ?? "", ...(card.items
      ? { items: card.items.map(item => ({ title: item.title, options: item.opts.map(option), rec: item.rec, recReason: "가장 무난합니다", irreversible: !!item.hard })) as never }
      : { options: (card.opts ?? []).map(option), rec: card.rec ?? null }) });
    db.query("UPDATE decisions SET created_at = ? WHERE id = ?").run(at(card.ago ?? 20), made.id);
    ids.set(card.key, made.id);
  }
  for (const [i, [who, text, more]] of talk.entries()) ids.set(`talk${i}`, say(who, text, at(talk.length + 1 - i), { ...(more?.choices ? { choices: more.choices } : {}), ...(more?.card ? { decisionId: ids.get(more.card)! } : {}) }));
  for (const [key, text] of scene.rules ?? []) {
    const said = say("나", text, at(12 * 1_440)), rule = projectRules(store).add({ projectId, text, quote: text, source: { id: said, text, at: at(12 * 1_440) } as never, addedBy: secretary.name, decision: { kind: "rule", reason: null, supersedes: null, addedById: secretary.id } as never });
    db.query("UPDATE project_rules SET created_at = ? WHERE id = ?").run(at(12 * 1_440), rule.id);
    ids.set(key, rule.id);
  }
  const made = now - 12 * DAY;
  for (const [key, text] of scene.memories ?? []) { const id = newId("om_"); ids.set(key, id); put("owner_memories", { id, text, quote: text, source_message_id: null, state: "active", created_at: made, updated_at: made }); }
  for (const [key, text] of scene.notes ?? []) { const id = newId("pn_"), said = say("나", `${text}. 기억해 줘`, at(12 * 1_440)); ids.set(key, id); put("project_notes", { id, project_id: projectId, text, words: "", quote: `${text}. 기억해 줘`, source_message_id: said, state: "active", created_at: made, updated_at: made }); }
  for (const plan of scene.plans ?? []) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, said = say("나", plan.said, at(2 * 1_440)), date = addDays(localAt(now, zone).date, plan.inDays ?? 2);
    ids.set(plan.key, schedules(store).insert({ projectId, title: plan.title, quote: plan.said, sourceIds: [said], timeZone: zone, createKey: newId("key_"), createdBy: secretary.id,
      when: { repeat: plan.repeat, time: plan.time, ...(plan.repeat === "once" ? { date } : {}), ...(plan.repeat === "weekly" ? { weekdays: [...plan.weekdays ?? [1]] } : {}) } } as never).id);
  }
  db.query("DELETE FROM owner_digest_items WHERE digest_id IN (SELECT id FROM owner_digests WHERE project_id = ?)").run(projectId);
  db.query("DELETE FROM owner_digests WHERE project_id = ?").run(projectId);
}
