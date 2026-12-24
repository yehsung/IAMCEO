#!/usr/bin/env bun
// 공개한 판마다 그 판의 진짜 코드로 DB 를 만들고, 지금 코드로 열어 비서와 일하는 서버로 옮겨 본다. 출시 앞에 손으로 한 번 돌린다(몇 초).
//   bun scripts/old-server-db.ts                 공개한 판 17개 모두
//   bun scripts/old-server-db.ts v0.2.13         그 판만(여러 개 적어도 된다)
//   bun scripts/old-server-db.ts --keep <폴더> v0.2.13   옮기기 전의 DB 를 그 폴더에 남긴다(격리 서버에 앱을 붙여 볼 때)
// 태그의 코드와 DB 는 임시 폴더에만 두고 끝나면 지운다. 라이브 서버와 AI CLI 는 건드리지 않는다.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { Bus } from "../server/bus.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { adoptAll } from "../server/secretary-adopt.ts";
import { adoptionOf } from "../server/secretary-carry.ts";
import { Store } from "../server/store.ts";
import { fillOldServer, hasTag, keepsake, oldCode, RELEASED_TAGS } from "../tests/old-server.ts";

const args = process.argv.slice(2), keepAt = args.indexOf("--keep");
const keep = keepAt >= 0 ? args.splice(keepAt, 2)[1] : undefined;
if (keepAt >= 0 && !keep) { console.error("--keep 뒤에 폴더를 적어 주세요"); process.exit(2); }
const tags = args.length ? args : [...RELEASED_TAGS];
const missing = tags.filter(tag => !hasTag(tag));
if (missing.length) { console.error(`이 저장소에 없는 태그입니다: ${missing.join(", ")} (git fetch --tags)`); process.exit(2); }

let failed = 0;
for (const tag of tags) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-old-db-"))), path = join(home, "iamceo.db"), code = oldCode(tag);
  try {
    const version = code.open(path);
    const old = new Database(path);
    old.exec("PRAGMA foreign_keys = ON");
    fillOldServer(old, { oldBackend: tag === "v0.1.0" });
    const before = keepsake(old);
    old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    old.close();
    if (keep) { mkdirSync(keep, { recursive: true }); copyFileSync(path, resolve(keep, `iamceo-${tag}.db`)); }

    const since = Date.now(), db = openDb(path), store = new Store(db, new Bus(), new PushEventRecorder(new PushStore(db)));
    const started = performance.now(), result = adoptAll({ store, home, dbPath: path, since, always: true }), ms = performance.now() - started;
    const wrong: string[] = [];
    const check = (label: string, ok: boolean) => { if (!ok) wrong.push(label); };
    const after = keepsake(db);
    for (const [table, rows] of Object.entries(before)) check(`${table} 가 그대로가 아님`, Bun.deepEquals(after[table], rows));
    check(`실패: ${result.failed.map(f => `${f.projectId} ${f.error}`).join(", ")}`, !result.failed.length && !result.backupError);
    check(`옮긴 프로젝트가 다름: ${result.adopted.join(",")}`, Bun.deepEquals([...result.adopted].sort(), ["blog", "empty", "shop"]));
    for (const id of ["shop", "blog", "empty"]) check(`${id} 의 비서가 하나가 아님`, store.listMembers(id).filter(m => m.kind === "secretary").length === 1);
    check("보관한 프로젝트가 바뀜", !store.secretaryModeOn("old") && !store.getSecretary("old"));
    const secretary = store.getSecretary("shop")!;
    check("줄 선 대표 글이 비서에게 차례대로 가지 않음", store.listPending(secretary.id).map(d => d.refId).join() === "m_wait1,m_wait2");
    check("총괄 앞의 다른 줄이 바뀜", store.listPending("lead").filter(d => d.id.startsWith("d_")).map(d => d.id).join() === "d_report,d_answer,d_todo,d_system");
    // 0.1.0 에는 실행 기록이 없어 '일하는 중'을 알 수 없다. 0.2.0 부터는 받아 둔 글이 하나다.
    check("총괄이 받아 둔 글을 잘못 셈", adoptionOf(store, "shop")?.carried.join() === (tag === "v0.1.0" ? "" : "m_now"));
    const backup = adoptionOf(store, "shop")?.backup;
    check("전환 앞의 사본이 없음", !!backup);
    db.close();
    if (backup) {
      copyFileSync(join(home, backup), join(home, "back.db"));
      check("사본을 그 판의 코드로 열 수 없음", code.open(join(home, "back.db")) === version);
    }
    failed += wrong.length ? 1 : 0;
    console.log(`${wrong.length ? "실패" : "통과"} ${tag.padEnd(8)} DB 판 ${version} → ${MIGRATIONS.length}, 전환 ${ms.toFixed(0)} ms${wrong.map(line => `\n     ${line}`).join("")}`);
  } catch (e) {
    failed++;
    console.log(`실패 ${tag.padEnd(8)} ${(e as Error).message}`);
  } finally {
    code.remove();
    rmSync(home, { recursive: true, force: true });
  }
}
console.log(failed ? `${tags.length}개 가운데 ${failed}개 실패` : `${tags.length}개 모두 통과`);
process.exit(failed ? 1 : 0);
