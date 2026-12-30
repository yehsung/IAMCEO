// 적어 둔 기다림(server/waits.ts)의 시험이 함께 쓰는 틀: 앞서 가는 시계, 요청 하나에 두 팀장이 붙은 프로젝트. 저장소·전달·도구는 진짜이고 실행기만 가짜다.
import { afterEach, beforeEach } from "bun:test";
import { secretaryBook } from "../../server/secretary-book.ts";
import { noteOffered } from "../../server/wait-book.ts";
import { waits, type WaitsPort } from "../../server/waits.ts";
import type { Member } from "../../shared/types.ts";
import { checksOn, ok, requested, rest } from "../checks-fixture.ts";
import { until, withWorker } from "../secretary-fixture.ts";

export const MIN = 60_000, HOUR = 60 * MIN;
const RealDate = Date;
let ahead = 0;
/** 진짜 시계보다 ahead 만큼 앞선 시계. 저장소가 적는 시각도 함께 앞서야 '쉰 지 얼마'가 맞는다. */
class Ahead extends RealDate {
  constructor(...args: unknown[]) { super(...((args.length ? args : [RealDate.now() + ahead]) as [number])); }
  static override now(): number { return RealDate.now() + ahead; }
}
/** 시험 파일 맨 위에서 한 번 부른다. */
export function movingClock(): void {
  beforeEach(() => { ahead = 0; globalThis.Date = Ahead as DateConstructor; });
  afterEach(() => { globalThis.Date = RealDate; });
}
/** 지금부터 몇 시간 뒤의 때(until 에 적는 글). */
export const later = (hours: number): string => new Date(Date.now() + hours * HOUR).toISOString();
/** Mac 이 자는 동안처럼 틱 없이 시간만 간다. */
export const skip = (minutes: number): void => { ahead += minutes * MIN; };

/** 요청 하나를 받은 PM 과, 그 일을 나눠 맡은 두 팀장(그림, 맥 시험). 둘 다 일하는 중이고 PM 은 아직 턴 안에 있다. */
export async function world() {
  const t = await checksOn({ items: "off" }), requests = secretaryBook(t.store), own = waits(t.store);
  own.zone = () => "UTC";
  const painter = t.worker, tester = await withWorker(t, "맥 시험", "mactest");
  // 두 세션 모두 wait 칸이 든 도구를 받아 갔다(실제로는 MCP 다리가 GET /agent/tools 로 받는다).
  for (const member of [painter, tester]) noteOffered(t.store, member.id, Date.now());
  const { request } = await requested(t, "첫 화면 그림을 그려 주세요");
  const give = async (member: Member, text: string, args: Record<string, unknown> = {}) => ok(t.call(t.pm, "team_assign", { member: member.handle, text, ...args }));
  const working = (member: Member, text: string) => until(() => t.runner.isBusy(member.id) && got(member, text) > 0, `${text} 받음`);
  /** 그 글을 받은 횟수. */
  const got = (member: Pick<Member, "id">, text: string): number => t.runner.textsTo(member.id).filter(x => x.includes(text)).length;
  await give(painter, "그림 여섯 장 그리기"); await give(tester, "맥 앱 시험 돌리기");
  await working(painter, "그림 여섯 장 그리기"); await working(tester, "맥 앱 시험 돌리기");
  /** 틱을 돌리며 시간을 보낸다. 한 걸음이 5분을 넘으면 Mac 이 잔 것으로 보므로 짧게 걷는다. */
  const pass = async (minutes: number) => { const step = minutes > 30 ? 4 : 1; for (let left = minutes; left > 0; left -= step) { skip(Math.min(step, left)); await own.tick(); await Bun.sleep(3); } };
  const post = (member: Member, kind: string, title: string, args: Record<string, unknown> = {}) => t.call(member, "post", { kind, title, ...args });
  const done = async (member: Member, kind: "완료" | "막힘" = "완료") => { await ok(post(member, kind, kind === "완료" ? "다 했습니다" : "안 됩니다")); await rest(t, member); };
  const port = Reflect.get(own, "port") as WaitsPort;
  /** 적은 기다림. */
  const rows = (kind: string) => t.db.query("SELECT * FROM member_waits WHERE kind = ? ORDER BY rowid").all(kind) as Record<string, unknown>[];
  const link = (member: Member) => requests.request(request.id)!.links.filter(one => one.memberId === member.id);
  return { ...t, requests, own, port, painter, tester, request, give, working, got, pass, post, done, rows, link, rest: (member: Member) => rest(t, member) };
}
export type World = Awaited<ReturnType<typeof world>>;
