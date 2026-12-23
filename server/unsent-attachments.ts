// 올려 두고 어디에도 보내지 않은 첨부(A-10). 예전에는 첨부 줄이 있으면 늘 '쓰는 중'으로 보아 영영 남았다.
// 찾기만 한다. 옮기는 것은 대표가 고른 뒤 work-folders.ts 가 한다. 하나라도 확실하지 않으면 '가리킨다'로 본다.
import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { attachmentColumns, attachmentRefs } from "./attachment-refs.ts";

/** 폰의 쓰다 만 글이 가리킬 수 있어 넉넉히 둔다. */
export const UNSENT_QUIET_MS = 30 * 86_400_000;
export interface UnsentAttachment { id: string; /** uploads/<id> 폴더. */ dir: string; bytes: number }

/** 첨부 자신과 검색 색인(원문이 다른 표에 있다). */
const SKIP_TABLES = /^(?:attachments|sqlite_.*|file_search_.*)$/;
const rest = () => new Promise<void>(resolve => setImmediate(resolve));
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * before 보다 먼저 올렸고 DB 의 어느 표·어느 글도, 어느 팀장의 받은 폴더도 가리키지 않는 첨부.
 * 표를 조금씩 나눠 읽고 사이마다 서버에 차례를 돌려준다. 새 표·새 칸도 저절로 본다.
 */
export async function unsentAttachments(db: Database, options: { uploadsDir: string; inboxDir: string; before: number }): Promise<UnsentAttachment[]> {
  const left = new Map(db.query<{ id: string; path: string }, [string]>("SELECT id, path FROM attachments WHERE created_at < ? ORDER BY created_at, id").all(new Date(options.before).toISOString())
    .filter(({ id, path }) => /^[A-Za-z0-9_-]{8,}$/.test(id) && dirname(path) === join(options.uploadsDir, id)).map(row => [row.id, row.path]));
  const received = inboxNames(options.inboxDir);
  if (!received) return [];
  for (const name of received) for (let at = name.indexOf("-"); at >= 0; at = name.indexOf("-", at + 1)) left.delete(name.slice(0, at));
  // 거의 모두 여기서 빠진다. 남은 몇 개만 아래에서 온 DB 를 뒤진다(DB 1.1GB 에서 CPU 4~5초, 한 번에 붙잡는 때는 대개 40ms 아래).
  for (const { table, column, shape } of attachmentColumns(db)) {
    const page = db.query<{ at: number; value: unknown }, [number]>(`SELECT rowid AS at, ${column} AS value FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 500`);
    for (let rows = page.all(0); rows.length; rows = page.all(rows.at(-1)!.at)) {
      for (const { value } of rows) for (const { id } of attachmentRefs(shape, value)) left.delete(id);
      await rest();
    }
  }
  for (const { name: table, wr } of db.query<{ name: string; wr: number }, []>("SELECT name, wr FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all()) {
    if (SKIP_TABLES.test(table) || !left.size) continue;
    const columns = db.query<{ name: string; type: string }, [string]>("SELECT name, type FROM pragma_table_info(?)").all(table).filter(({ type }) => !/^(?:INT|REAL|BOOL)/i.test(type));
    if (!columns.length) continue;
    // SQLite 의 instr 는 긴 한글에서 열 배 느려 글을 받아 와 찾는다. 자료의 html 은 하나가 수 MB 라 하나씩. rowid 가 없는 표(작은 표뿐이다)는 한 번에.
    const list = columns.map(({ name }) => quote(name)).join(", ");
    const page = db.query<unknown[], [number]>(wr ? `SELECT 1, ${list} FROM ${quote(table)} WHERE ?1 < 1` : `SELECT rowid, ${list} FROM ${quote(table)} WHERE rowid > ?1 ORDER BY rowid LIMIT ${table === "files" ? 1 : 100}`);
    for (let rows = page.values(-1); rows.length; rows = page.values(rows.at(-1)![0] as number)) {
      for (const [, ...values] of rows) for (const value of values) {
        const text = typeof value === "string" ? value : value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : "";
        if (text) for (const id of left.keys()) if (text.includes(id)) left.delete(id);
      }
      await rest();
    }
  }
  return [...left].flatMap(([id, path]) => {
    try {
      const dir = dirname(path), stat = lstatSync(path);
      return lstatSync(dir).isDirectory() && stat.isFile() && readdirSync(dir).length === 1 ? [{ id, dir, bytes: stat.size }] : [];
    } catch { return []; } // 파일이 없으면 치울 것도 없다
  });
}

/** 옮기기 바로 앞뒤에 다시 본다: 보내면 가장 먼저 적히는 칸만 한 번에. */
export function attachmentSent(db: Database, id: string): boolean {
  return attachmentColumns(db).some(({ table, column }) => !!db.query(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0 LIMIT 1`).get(id));
}

/** 팀장마다의 받은 폴더에 든 이름들. 폴더 모양이 예상과 다르면 null(아무것도 고르지 않는다). */
function inboxNames(inboxDir: string): string[] | null {
  try {
    if (!lstatSync(inboxDir).isDirectory()) return null;
    return readdirSync(inboxDir).flatMap(member => {
      const dir = join(inboxDir, member);
      const stat = lstatSync(dir);
      if (stat.isDirectory()) return readdirSync(dir);
      if (stat.isSymbolicLink()) throw new Error("linked inbox");
      return [];
    });
  } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null; }
}
