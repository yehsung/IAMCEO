/** 확인용 스크립트(smoke-db·verify-server)가 DB 원본을 읽기만 하며 사본을 뜨는 방법. */
import { Database } from "bun:sqlite";
import { copyFileSync, statSync } from "node:fs";

export function copyDatabase(source: string, target: string): void {
  try {
    const original = new Database(source, { readonly: true });
    try { original.query("VACUUM INTO ?").run(target); } finally { original.close(); }
  } catch (error) {
    // A WAL-mode file copied without its -shm cannot be opened read-only. With no pending WAL the file
    // alone is the whole database: copy the bytes instead of opening the source for writing.
    if ((error as { code?: string }).code !== "SQLITE_CANTOPEN" || (statSync(`${source}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) throw error;
    copyFileSync(source, target);
  }
}
