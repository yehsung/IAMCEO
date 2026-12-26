// DB 사본의 기한. 서버가 스스로 만드는 두 가지만 다룬다:
// - 업데이트(이주) 직전 사본 iamceo.db.pre-v<판>-<시각>-<난수>.bak (db.ts)
// - 비서를 두기 직전 사본 iamceo.db.before-secretary-<시각>.bak (secretary-adopt.ts). 앞의 것에 이름만 하나 더 붙인 것(하드 링크)일 수 있어, 둘 다 지워야 내용이 사라진다.
//
// 지운 프로젝트의 대화가 이 사본에 기한 없이 남지 않게 30일이 지나면 지운다. DB 판이 오래 오르지 않아도 지워지도록 저장소 정리(한 시간마다)가 부른다.
// 이주 전 사본을 최근 셋으로 줄이는 규칙은 db.ts 에 그대로 있다. 되돌리기에 쓰는 자료이므로 하나라도 분명하지 않으면 남긴다.
import { closeSync, constants, existsSync, futimesSync, lstatSync, openSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { soundBackupBetween } from "./backup.ts";
import { isRollingBack, readUpgradeRecord, upgradesRoot } from "./lifecycle/state.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const DB_COPY_KEEP_DAYS = 30;
/** 시계를 맞추며 생기는 차이. 이보다 앞선 시각은 시계가 미래로 갔을 때 적힌 것으로 본다. */
const CLOCK_SKEW = 5 * 60_000;
/** 지금 시계를 믿는 근거로 삼는 정기 백업의 나이. 백업은 하루에 하나라 켜 둔 Mac 에는 이 사이의 것이 늘 있다. */
const PROOF_MIN = 20 * HOUR, PROOF_MAX = 3 * DAY;

interface DbCopy { path: string; name: string; /** 이름에 적힌 시각. */ at: number; mtime: number; ino: number; dev: number }

/** 이름이 정확히 맞는 보통 파일만. 링크·폴더·손으로 만든 사본·다른 DB 의 사본은 보지 않는다. */
export function dbCopies(dbPath: string): DbCopy[] {
  const dir = dirname(dbPath), base = basename(dbPath);
  if (!existsSync(dbPath)) return [];
  return readdirSync(dir).sort().flatMap(name => {
    if (!name.startsWith(`${base}.`)) return [];
    const match = /^(?:pre-v\d+-(\d{13})-[a-f0-9]{8}|before-secretary-(\d{13}))\.bak$/.exec(name.slice(base.length + 1));
    if (!match) return [];
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      return stat.isFile() ? [{ path, name, at: Number(match[1] ?? match[2]), mtime: stat.mtimeMs, ino: stat.ino, dev: stat.dev }] : [];
    } catch { return []; }
  });
}

/**
 * 되돌리기에 아직 쓸 수 있는 사본인가.
 * - 업그레이드 기록이 DB 사본으로 가리키는 파일(이름이 달라도 같은 파일이면 같다)
 * - 끝나지 않은 업그레이드·되돌리기가 있으면 그것이 시작된 뒤에 만든 사본. 그 뒤에 끝까지 간 업그레이드가 있으면 더 쓰지 않는 기록이다.
 * 읽지 못하는 기록은 끝나지 않은 것으로 본다. 시계가 미래로 갔을 때 적힌 '끝까지 간 업그레이드'는 그 뒤의 것인지 알 수 없어 근거로 쓰지 않는다.
 */
function rollbackHold(home: string, now: number): (copy: DbCopy) => boolean {
  const root = upgradesRoot(home), files = new Set<string>();
  let since = Infinity, finished = false;
  if (existsSync(root)) {
    for (const id of readdirSync(root).filter(name => /^u-\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(name)).sort().reverse()) {
      const path = join(root, id, "upgrade.json");
      if (!existsSync(path)) continue;
      const record = readUpgradeRecord(path);
      if (record?.database) try { const stat = lstatSync(realpathSync(record.database)); files.add(`${stat.dev}:${stat.ino}`); } catch { /* 그 사본이 없다. */ }
      const started = Date.parse(id.replace(/^u-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-.*$/, "$1-$2-$3T$4:$5:$6Z"));
      if (!finished && (!record || !["done", "rolled_back", "aborted"].includes(record.phase) || isRollingBack(home, id))) since = Math.min(since, Number.isFinite(started) ? started : 0);
      if (record?.phase === "done" && started <= now + CLOCK_SKEW && !isRollingBack(home, id)) finished = true;
    }
  }
  return copy => files.has(`${copy.dev}:${copy.ino}`) || copy.at >= since;
}

/** 시계가 미래로 가 있던 동안 적힌 파일 시각을 지금으로 고친다. 기한을 지금부터 다시 센다. */
function restamp(copy: DbCopy, now: number): void {
  const fd = openSync(copy.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { futimesSync(fd, now / 1000, now / 1000); } finally { closeSync(fd); }
}

export interface DbCopySweep { removed: string[]; errors: string[] }
export interface DbCopyPlace { dbPath: string; home: string; backupDir: string }

/**
 * 30일이 지난 사본을 지운다. 나이는 이름의 시각과 파일 시각 가운데 늦은 것으로 센다.
 * 시계가 미래로 갔을 때 모두 오래된 것으로 보여 한꺼번에 지워지지 않게, 지금 시계로 하루쯤 전이나 기한이 지난 뒤에 만든 정상 정기 백업이 있을 때만 지운다.
 * 정상 백업이 없으면 이 사본이 마지막 자료일 수 있으므로 역시 남긴다.
 */
export function sweepDbCopies(place: DbCopyPlace, now = Date.now()): DbCopySweep {
  const out: DbCopySweep = { removed: [], errors: [] };
  const expired: { copy: DbCopy; due: number }[] = [];
  for (const copy of dbCopies(place.dbPath)) {
    if (copy.mtime > now + CLOCK_SKEW) { try { restamp(copy, now); } catch { out.errors.push(copy.name); } continue; }
    // 이름이 미래면 그 시각은 믿을 수 없다. 이름은 다른 기록이 가리켜 바꾸지 않고 파일 시각만 본다.
    const due = (copy.at > now + CLOCK_SKEW ? copy.mtime : Math.max(copy.at, copy.mtime)) + DB_COPY_KEEP_DAYS * DAY;
    if (due < now) expired.push({ copy, due });
  }
  if (!expired.length) return out;
  const held = rollbackHold(place.home, now), sound = new Map<number, boolean>();
  for (const { copy, due } of expired) {
    if (held(copy)) continue;
    const from = Math.min(due, now - PROOF_MAX);
    if (!sound.has(from)) sound.set(from, soundBackupBetween(place.backupDir, place.home, from, now - PROOF_MIN));
    if (!sound.get(from)) continue;
    try {
      const stat = lstatSync(copy.path);
      if (!stat.isFile() || stat.ino !== copy.ino || stat.dev !== copy.dev || stat.mtimeMs !== copy.mtime) continue;
      unlinkSync(copy.path);
      out.removed.push(copy.name);
    } catch { out.errors.push(copy.name); }
  }
  if (out.removed.length) console.info(`[db] ${DB_COPY_KEEP_DAYS}일이 지난 DB 사본 ${out.removed.length}개 정리: ${out.removed.join(", ")}`);
  return out;
}
