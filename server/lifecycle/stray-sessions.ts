// 0.5.0: DB 만 옛 사본으로 돌아가면(사본으로 되돌리기, 백업 살리기) 그 뒤에 새로 연 세션이 실행 엔진에 켜진 채 남는다.
// 서버는 그 세션을 '이 팀장의 터미널이 둘'로 보아 글을 넣지도, 재우지도, 새로 열지도 못한다(12-26 실제 엔진 0.1.18 로 확인).
// 옛 판을 켜기 전에, 되돌린 DB 가 모르는 IAMCEO 세션만 끝낸다. DB 가 아는 세션은 그대로 이어진다.
import { Database } from "bun:sqlite";
import { say } from "../cli-text.ts";
import type { CoreControl } from "./uninstall.ts";

/** 이 DB 의 직원들이 가리키는 터미널. 서버가 꺼져 있고 홈 잠금을 쥔 채 부른다. */
export function knownTerminals(dbPath: string): Set<string> {
  // 읽기 전용은 -shm 없이 남은 WAL DB 를 못 연다(databaseSchema 와 같은 까닭). 쓰지는 않는다.
  const db = new Database(dbPath, { readwrite: true, create: false });
  try { return new Set(db.query<{ pane_id: string }, []>("SELECT pane_id FROM members WHERE pane_id IS NOT NULL").all().map(row => row.pane_id)); }
  finally { db.close(); }
}

/** 돌려주는 값은 끝낸 수. 끝내지 못하면 엔진을 끈다(직원들은 다음에 켤 때 같은 대화로 다시 열린다). 그것도 안 되면 경고만 남긴다. */
export async function endStraySessions(core: CoreControl, dbPath: string, log: (line: string) => void): Promise<number> {
  let ended = 0;
  try {
    if (!await core.answers()) return 0;
    const known = knownTerminals(dbPath);
    const stray = (await core.terminals()).filter(t => t.state === "live" && t.labels?.["iamceo.member"] && !known.has(t.address));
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
