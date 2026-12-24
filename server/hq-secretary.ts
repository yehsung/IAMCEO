// 0.4.0 본사 비서: 비서 모드를 쓰는 서버에서는 본사 AI 도 대표에게 비서처럼 말한다. 하는 일·권한·알림은 그대로이고, 말투(parts/hq-secretary.md)와 읽음·답 표시, 예약 도구만 더한다.
// 비서 세션·PM·요청판·소식 묶음은 본사에 없다. 그래서 Project.secretary 는 싣지 않고(옛 앱이 비서 모드 화면을 그린다) Project.hqSecretary 만 싣는다.
//
// 처음 켜진 뒤로는 비서 모드를 모두 꺼도 켜진 채로 둔다: 껐다 켤 때마다 본사 세션이 다시 열리지 않게. 앱에 고르는 단추가 없는 값이라 설정 응답에도 싣지 않는다.
//
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { HqSecretary, Member } from "../shared/types.ts";
import { V040_READY } from "./project-flow.ts";
import type { Store } from "./store.ts";

const KEY = "hqSecretary";

export function hqSecretaryOn(store: Pick<Store, "db">): boolean {
  return V040_READY.hqSecretary && !!store.db.query("SELECT 1 FROM settings WHERE key = ?").get(KEY);
}

/**
 * 서버가 뜰 때와 비서 모드를 켰을 때 부른다. 비서 모드가 켜진(보관하지 않은) 프로젝트가 있으면 켠다. 이번에 켰으면 true.
 * always(모든 프로젝트가 비서와 일하는 서버)면 프로젝트가 하나도 없어도 켠다. 본사가 없거나 본사 AI 가 아직 없는 서버에서도 조용히 지난다.
 */
export function turnOnHqSecretary(store: Store, always = false): boolean {
  if (!V040_READY.hqSecretary || hqSecretaryOn(store)) return false;
  const hq = store.db.query<{ id: string }, []>("SELECT id FROM projects WHERE is_hq = 1 AND archived = 0 LIMIT 1").get();
  if (!hq || !always && !store.db.query<{ id: string }, []>("SELECT id FROM projects WHERE is_hq = 0 AND archived = 0").all().some(({ id }) => store.secretaryModeOn(id))) return false;
  store.transaction(() => {
    store.db.query("INSERT INTO settings (key, value) VALUES (?, 'true')").run(KEY);
    store.dressHqSecretary(hq.id);
  });
  return true;
}

/** Project.hqSecretary · ProjectSummary.hqSecretary. 켜진 본사가 아니면 null. */
export function hqSecretaryField(store: Store, project: { id: string; isHq: boolean }): HqSecretary | null {
  if (!project.isHq || !hqSecretaryOn(store)) return null;
  const root = store.db.query<{ id: string }, [string]>("SELECT id FROM members WHERE project_id = ? AND kind = 'root' ORDER BY created_at LIMIT 1").get(project.id);
  return { ...(root ? { memberId: root.id } : {}), character: store.secretaryCharacter(project.id) };
}

/**
 * 대표에게 비서로서 말하는 세션인가: 비서, 또는 켜진 본사의 본사 AI. 대표 대화의 겉모습(내부 번호 지우기, 어느 글의 답인지, 읽음·답 표시, 부르는 이름)에만 쓴다.
 * 비서와 PM 사이의 규칙(혼잣말 거르기, 소식 묶음, 준비 턴, 바로 취소, 고르기 단추)과 푸시 종류는 지금처럼 kind 로 가른다.
 */
export function talksAsSecretary(store: Pick<Store, "db">, member: Pick<Member, "kind">): boolean {
  return member.kind === "secretary" || member.kind === "root" && hqSecretaryOn(store);
}
