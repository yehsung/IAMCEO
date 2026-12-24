// 비서가 먼저 거는 말의 시험이 함께 쓰는 틀: 능력 켜기, 브리핑 시각 맞추기, 틱 한 번, 요청·결재 한 줄, 비서 턴 끝내기. 시험 글은 지어낸 것이다.
import { afterEach, beforeEach } from "bun:test";
import type { RunnerEvent } from "../../server/runner/types.ts";
import { briefings } from "../../server/opener-consent.ts";
import { openers, type OpenersPort } from "../../server/openers.ts";
import { PROJECT_FLOW_KEY, V040_READY } from "../../server/project-flow.ts";
import { secretaryBook } from "../../server/secretary-book.ts";
import type { Store } from "../../server/store.ts";
import type { SuggestionFacts } from "../../server/suggestions.ts";
import type { Decision, Member, OwnerRequestStage } from "../../shared/types.ts";
import { secretaryOn, until } from "../secretary-fixture.ts";

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const iso = (ms: number): string => new Date(ms).toISOString();
/** 이 파일의 시험 동안 능력을 켠다. */
export function turnOn(...keys: string[]): void {
  const ready = V040_READY as Record<string, boolean>;
  beforeEach(() => { for (const key of keys) ready[key] = true; });
  afterEach(() => { for (const key of keys) ready[key] = false; });
}

type Base = Awaited<ReturnType<typeof secretaryOn>>;
/** 브리핑 시각이 minutesAgo 분 전인 프로젝트. 판을 올린 뒤의 첫 기동은 이미 지난 것으로 둔다. */
export async function world(minutesAgo = 5, opts: Parameters<typeof secretaryOn>[0] = {}) { return helpers(await secretaryOn(opts), minutesAgo); }
export function helpers<T extends Base>(t: T, minutesAgo = 5) {
  const own = openers(t.store), db = t.store.db, book = secretaryBook(t.store);
  own.zone = () => "UTC";
  db.query("INSERT OR IGNORE INTO settings (key, value) VALUES ('openersReady', 'true')").run();
  const flow = (projectId: string, value: Record<string, unknown>) => {
    const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(PROJECT_FLOW_KEY), all = row ? JSON.parse(row.value) : {};
    db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(PROJECT_FLOW_KEY, JSON.stringify({ ...all, [projectId]: { ...all[projectId], ...value } }));
  };
  const dueAgo = (minutes: number, projectId = t.project.id) => { flow(projectId, { briefingTime: iso(own.now() - minutes * MIN).slice(11, 16) }); };
  dueAgo(minutesAgo);
  db.query("DELETE FROM secretary_openers").run();
  const rows = (projectId = t.project.id) => briefings(db, "project_id = ? ORDER BY key", projectId);
  const states = (projectId = t.project.id) => rows(projectId).map(row => row.state);
  let n = 0;
  /** 요청 하나. at 은 그 단계가 된 때. */
  const request = (summary: string, stage: OwnerRequestStage, at = Date.now(), note: string | null = null, projectId = t.project.id) => {
    const source = t.store.createMessage({ projectId, mine: true, who: "나", kind: "나", title: "", body: `${summary} 해 줘 ${++n}` });
    db.query("UPDATE messages SET at = ? WHERE id = ?").run(iso(at - HOUR), source.id);
    const id = book.insertRequest({ projectId, sourceMessageIds: [source.id], secretaryId: null, pmId: null, summary, quote: source.body, note: null, recordMessageId: null, deliveryId: null, at: iso(at - HOUR) });
    if (stage !== "received") book.setStage(id, stage, note, iso(at));
    return id;
  };
  const decision = (title: string, extra: Record<string, unknown> = {}): Decision => t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: t.pm.name, title, detail: "고를 것", options: [{ k: "a", label: "짧은 쪽" }, { k: "b", label: "긴 쪽" }], rec: "a", ...extra } as Parameters<typeof t.store.createDecision>[0]);
  /** 비서가 받은 브리핑 전달 글들. */
  const sent = (memberId = t.secretary.id) => t.runner.textsTo(memberId).filter(text => text.includes("[소식] 아침 브리핑"));
  const finish = (memberId: string, finalText = "", extra: Partial<Extract<RunnerEvent, { type: "turn_end" }>> = {}) => { t.runner.busy.delete(memberId); t.runner.cb({ type: "turn_end", memberId, finalText, isError: false, ...extra }); };
  /** 틱 한 번 뒤 비서가 브리핑을 받을 때까지. */
  const brief = async () => { const before = sent().length; own.tick(); await until(() => sent().length > before && t.runner.isBusy(t.secretary.id), "브리핑을 받음"); await until(() => rows().some(r => r.state === "queued") && t.store.listPendingExecutions().some(r => r.memberId === t.secretary.id && r.phase !== "starting"), "받은 실행"); };
  const settled = () => until(() => !t.runner.isBusy(t.secretary.id) && t.store.requireMember(t.secretary.id).status === "idle" && !t.store.listPending(t.secretary.id).some(d => d.wake), "비서가 쉼");
  const says = () => t.store.listMessages(t.project.id).filter(m => !m.mine && m.memberId === t.secretary.id);
  const deliver = (memberId: string, kind: "news" | "instruction", text: string, at: number) => {
    const d = t.store.enqueue({ projectId: t.project.id, memberId, kind, wake: true, text });
    db.query("UPDATE deliveries SET status = 'delivered', delivered_at = ?, created_at = ? WHERE id = ?").run(iso(at), iso(at), d.id);
    return d.id;
  };
  let run = 0;
  /** 비서가 그 요청들의 소식을 한 턴에 받아 대표 칸에 글 하나로 전했다. */
  const told = (requestIds: readonly string[], at: number) => {
    const d = deliver(t.secretary.id, "news", "소식", at), digest = `dg_${++run}`;
    db.query("INSERT INTO owner_digests (id, project_id, secretary_id, state, opened_at, sent_at, delivery_id) VALUES (?, ?, ?, 'sent', ?, ?, ?)").run(digest, t.project.id, t.secretary.id, iso(at), iso(at), d);
    requestIds.forEach((id, seq) => db.query("INSERT INTO owner_digest_items (digest_id, seq, kind, wake, request_id, text, created_at) VALUES (?, ?, 'request_done', 1, ?, '끝', ?)").run(digest, seq, id, iso(at)));
    db.query("INSERT INTO execution_journal (run_id, member_id, project_id, generation, terminal_identity_json, delivery_ids_json, phase, input_received_at, ended_at, result, created_at, updated_at) VALUES (?, ?, ?, 0, '{}', ?, 'ended', ?, ?, 'success', ?, ?)")
      .run(`run_told_${run}`, t.secretary.id, t.project.id, JSON.stringify([d]), iso(at), iso(at + 2000), iso(at), iso(at + 2000));
    return t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "완료", body: "그 일이 끝났어요", at: iso(at + 1000) });
  };
  const ownerWrote = (body: string, at = Date.now()) => t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body, at: iso(at) });
  /** 팀장이 자기 작업본에서 다 만들었고(보고 때 at) 아직 반영하지 않은 요청. */
  const built = (summary: string, worker: Member, at: number) => {
    const id = request(summary, "received", at - HOUR);
    book.addLink(id, deliver(worker.id, "instruction", "만들기", at - HOUR), worker.id, iso(at - HOUR));
    book.markLink(id, deliver(worker.id, "instruction", "보고", at), "완료", "", iso(at));
    db.query("UPDATE owner_request_links SET reported_kind = '완료', reported_at = ? WHERE request_id = ?").run(iso(at), id);
    book.setStage(id, "reported", undefined, iso(at));
    if (!t.store.getWorktreeForMember(worker.id)) {
      const wt = t.store.createWorktree({ id: `wt_${worker.handle}`, projectId: t.project.id, memberId: worker.id, memberName: worker.name, handle: worker.handle, dir: worker.handle, path: `${t.work}/${worker.handle}`, branch: `iamceo/${worker.handle}`, baseRef: "main", baseSha: "0000000", state: "active", setup: null });
      db.query("UPDATE member_worktrees SET created_at = 0 WHERE id = ?").run(wt.id);
      t.store.patchWorktree(wt.id, { lastAhead: 2, lastDirty: 0, lastCheckedAt: Date.now() });
    }
    return id;
  };
  const port = Reflect.get(own, "port") as OpenersPort;
  return { ...t, own, book, port, flow, dueAgo, rows, states, request, decision, sent, finish, brief, settled, says, deliver, told, ownerWrote, built };
}

export const CHOICES = ["그렇게 해 줘", "괜찮아", "제안 그만 받기"];
/** 비서가 한 제안 하나를 남은 것으로 적는다(신호와 때를 거치지 않는다). */
export function offer(store: Store, projectId: string, facts: Partial<SuggestionFacts> & Pick<SuggestionFacts, "question">, at = Date.now()): { messageId: string; rowId: string } {
  const secretary = store.getSecretary(projectId)!, signal = facts.signal ?? "quiet", rowId = `op_${Math.random().toString(36).slice(2)}`;
  const message = store.createMessage({ projectId, memberId: secretary.id, who: secretary.name, kind: "알림", body: `${facts.question}\n고를 것: ${CHOICES.join(" · ")}`, choices: CHOICES, at: iso(at) });
  store.db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, message_id, created_at, updated_at) VALUES (?, ?, 'suggestion', ?, ?, 'sent', ?, ?, ?, ?)")
    .run(rowId, projectId, `${signal}:${rowId}`, iso(at).slice(0, 10), JSON.stringify({ signal, choices: CHOICES, ...facts }), message.id, at, at);
  return { messageId: message.id, rowId };
}
