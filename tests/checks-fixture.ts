// 0.3.5 자동 검사의 흐름 시험이 함께 쓰는 틀: 비서 모드 프로젝트에서 대표 글 → 비서 요청 → PM 이 받음 → 팀장에게 맡김까지를 진짜 흐름으로 만든다
// (tests/secretary-fixture.ts 위에 얹는다). 대표 글은 모두 지어낸 문장이다.
import { afterEach } from "bun:test";
import type { Member } from "../shared/types.ts";
import { checksBook } from "../server/checks/book.ts";
import { startServer } from "../server/http.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** 시킨 일이 둘인 대표 글. */
export const TWO = "첫 화면 속도 조절 좀 해줘. 그리고 아래 단추는 왼쪽으로 옮겨 줘";
export const SPEED = { quote: "첫 화면 속도 조절 좀 해줘", text: "속도 조절" };
export const MOVE = { quote: "아래 단추는 왼쪽으로 옮겨 줘", text: "단추 왼쪽으로" };
/** 시킨 일이 하나인 대표 글. */
export const ONE = "환불 버튼을 넣어 주세요";

export type Mode = "off" | "watch" | "on";
export type Checks = Awaited<ReturnType<typeof checksOn>>;

/** shaped: 팀장·PM 의 세션이 새 도구를 받아 간 것으로 적어 둔다(실제로는 MCP 다리가 GET /agent/tools 로 받는다). */
export async function checksOn(opts: { items?: Mode; text?: Mode; shaped?: boolean } = {}) {
  const t = await secretaryOn({ settingRows: { checks: { items: opts.items ?? "on", text: opts.text ?? "off" } } });
  const book = checksBook(t.store), worker = await withWorker(t);
  const shaped = (m: Member) => { if (opts.shaped !== false) book.noteToolShape(m.id, "checks1"); return m; };
  shaped(worker); shaped(t.pm);
  return { ...t, book, worker, shaped };
}

export async function ok(call: Promise<{ text: string; isError?: boolean }>): Promise<string> {
  const result = await call;
  if (result.isError) throw new Error(result.text);
  return result.text;
}
/** 거절이어야 하는 도구 호출의 글. */
export async function refused(call: Promise<{ text: string; isError?: boolean }>): Promise<string> {
  const result = await call;
  if (!result.isError) throw new Error(`거절이어야 합니다: ${result.text}`);
  return result.text;
}

/** 하던 턴을 끝내고 줄 선 것까지 모두 받게 해 쉬게 한다. */
export async function rest(t: Pick<Checks, "runner">, member: Pick<Member, "id">) {
  for (let quiet = 0, i = 0; quiet < 3 && i < 200; i++) {
    if (t.runner.isBusy(member.id)) { t.runner.end(member.id); quiet = 0; } else quiet++;
    await Bun.sleep(10);
  }
}

/** 대표 글로 요청을 만들고 PM 이 받을 때까지 기다린다. */
export async function requested(t: Checks, text: string, sources: string[] = []) {
  await rest(t, t.secretary); await rest(t, t.pm);
  const said = await ownerSays(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id, ...sources] });
  await rest(t, t.secretary);
  await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
  return { request, said };
}

/** PM 이 맡기고, 팀장이 그 지시를 받아 일하는 중이 될 때까지 기다린다. */
export async function assigned(t: Checks, args: Record<string, unknown>, worker: Member = t.worker) {
  const text = String(args.text ?? "할 일");
  const reply = await ok(t.call(t.pm, "team_assign", { member: worker.handle, ...args, text }));
  await until(() => t.runner.isBusy(worker.id) && t.runner.textsTo(worker.id).some(x => x.includes(text)), "팀장이 지시를 받음");
  return reply;
}
/** 이 요청의 살아 있는 항목을 이름으로. */
export const itemOf = (t: Checks, requestId: string, name: string) => t.book.items(requestId).find(i => i.text === name)!;

/** 직원 토큰으로 에이전트 주소를 부른다(MCP 다리와 같은 길). */
export async function agentApi(t: Checks) {
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  closers.push(async () => { await server.stop(); });
  const call = async (member: Member, method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { Authorization: `Bearer ${t.store.getMemberToken(member.id)}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return await res.json();
  };
  return {
    tools: (member: Member) => call(member, "GET", "/agent/tools") as Promise<{ name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[]>,
    call: (member: Member, name: string, args: Record<string, unknown>) => call(member, "POST", "/agent/tool", { name, args }) as Promise<{ text: string; isError?: boolean }>,
  };
}
export const reports = (t: Checks, member: Pick<Member, "id"> = t.pm) => t.store.listDeliveries(t.project.id).filter(d => d.memberId === member.id && d.kind === "report").map(d => d.text);
export const posts = (t: Checks, member: Pick<Member, "id"> = t.worker) => t.store.listMessages(t.project.id).filter(m => m.memberId === member.id);
/** 비서 소식 창에 쌓인 줄과 이미 비서에게 간 글. */
export const news = (t: Checks) => (t.db.query("SELECT text FROM owner_digest_items ORDER BY rowid").all() as { text: string }[]).map(r => r.text);
