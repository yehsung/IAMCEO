// 0.5.0: DB 만 옛 사본으로 돌아가면(사본으로 되돌리기, 백업 살리기) 그 뒤에 새로 연 세션이 실행 엔진에 켜진 채 남는다.
// 서버는 그 세션을 '이 팀장의 터미널이 둘'로 보아 글을 넣지도, 재우지도, 새로 열지도 못한다(12-26 실제 엔진 0.1.18 로 확인).
// 옛 판을 켜기 전에, 되돌린 DB 가 모르는 IAMCEO 세션만 끝낸다. DB 가 아는 세션은 그대로 이어진다.
import { Database } from "bun:sqlite";
import { basename, dirname } from "node:path";
import { say } from "../cli-text.ts";
import type { Config } from "../config.ts";
import { normalizeHome } from "../home-owner.ts";
import type { CoreControl, CoreTerminalInfo } from "./uninstall.ts";

/**
 * 이 DB 의 직원들이 가리키는 터미널(주소 → 직원과 세션 세대). 주소만으로는 모자라다: 엔진을 다시 켜면 주소(t1, t2, …)를 처음부터 다시 쓰므로 옛 DB 의 t1 이
 * 지금은 다른 직원의 터미널일 수 있다. 서버가 꺼져 있고 홈 잠금을 쥔 채 부른다.
 */
export function knownTerminals(dbPath: string): Map<string, { member: string; generation: string | null }[]> {
  // 읽기 전용은 -shm 없이 남은 WAL DB 를 못 연다(databaseSchema 와 같은 까닭). 쓰지는 않는다.
  const db = new Database(dbPath, { readwrite: true, create: false }), known = new Map<string, { member: string; generation: string | null }[]>();
  try {
    for (const row of db.query<Record<string, unknown>, []>("SELECT * FROM members WHERE pane_id IS NOT NULL").all()) {
      const pane = String(row.pane_id);
      known.set(pane, [...known.get(pane) ?? [], { member: String(row.id), generation: row.session_generation == null ? null : String(row.session_generation) }]);
    }
  } finally { db.close(); }
  return known;
}

/** 이 홈 안의 기본 소켓을 쓰는가. 따로 정한 소켓은 다른 홈과 함께 쓸 수 있고, 그 홈의 팀장도 이 DB 가 모르는 세션으로 보인다. 링크로 갈리는 같은 자리는 같게 본다. */
export function usesOwnSocket(config: Pick<Config, "home" | "coreSocket">): boolean {
  const socket = config.coreSocket;
  if (!socket) return true;
  const run = dirname(socket);
  return basename(socket) === "core.sock" && basename(run) === "run" && normalizeHome(dirname(run)) === normalizeHome(config.home);
}

export const sharedSocketNotice = (socket: string): string => say(`실행 엔진 소켓을 따로 정해 두어(${socket}) 남은 팀장 세션을 끝내지 않았습니다. 팀장이 글을 받지 못하면 그 실행 엔진을 껐다 켜세요.`,
  `The session engine uses a custom socket (${socket}), so leftover member sessions were not ended. If members do not receive messages, restart that session engine.`);

/** 돌려주는 값은 끝낸 수. 끝내지 못하면 엔진을 끈다(직원들은 다음에 켤 때 같은 대화로 다시 열린다). 그것도 안 되면 경고만 남긴다. */
export async function endStraySessions(core: CoreControl, dbPath: string, log: (line: string) => void): Promise<number> {
  let ended = 0;
  try {
    if (!await core.answers()) return 0;
    const known = knownTerminals(dbPath);
    // 세대 라벨이 없는 터미널(옛 판이 띄움)과 세대를 모르는 옛 DB 는 직원만 견준다.
    const mine = (t: CoreTerminalInfo) => known.get(t.address)?.some(k => k.member === t.labels!["iamceo.member"] && (k.generation === null || (t.labels!["iamceo.generation"] ?? k.generation) === k.generation)) ?? false;
    const stray = (await core.terminals()).filter(t => t.state === "live" && t.labels?.["iamceo.member"] && !mine(t));
    for (const terminal of stray) { await core.kill(terminal.address); ended++; }
    if (ended) log(say(`되돌린 DB 가 모르는 팀장 세션 ${ended}개를 끝냈습니다(그대로 두면 팀장이 글을 받지 못합니다).`,
      `Ended ${ended} session(s) the restored database does not know about (left running, they would keep members from receiving messages).`));
  } catch (error) {
    if (await core.stop().catch(() => false)) log(say("팀장 세션을 하나씩 끝내지 못해 실행 엔진을 껐습니다. 팀장은 서버가 켜지면 같은 대화로 다시 열립니다.",
      "Could not end the sessions one by one, so the session engine was stopped. Members reopen with the same conversation once the server starts."));
    else log(say(`경고: 실행 엔진에 남은 팀장 세션을 끝내지 못했습니다(${error instanceof Error ? error.message : String(error)}). 팀장이 글을 받지 못하면 Mac 을 다시 시작하세요.`,
      `Warning: could not end the sessions left in the session engine (${error instanceof Error ? error.message : String(error)}). If members do not receive messages, restart the Mac.`));
  }
  return ended;
}
