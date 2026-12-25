import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { isSecretPath, rejectHardLink } from "./secret-paths.ts";
import { ApiError, type Store } from "./store.ts";

export const LOCAL_TEXT_MAX = 2 * 1024 * 1024;
export const LOCAL_IMAGE_MAX = 20 * 1024 * 1024;
const imageMimes: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic" };
const textExtensions = new Set("md markdown txt csv tsv json jsonl yaml yml html htm css scss js jsx ts tsx mjs cjs swift py rb sh bash zsh fish sql xml toml ini conf log c h cpp hpp rs go java kt vue svelte r dart graphql gitignore dockerfile".split(" "));
export interface LocalFileInfo { name: string; path: string; size: number; modifiedAt: string; mime: string; kind: "text" | "image" | "html" | "csv" | "pdf" | "xlsx" | "other"; content?: string; rows?: string[][]; previewAvailable?: boolean; previewNote?: string }
export interface LocalFile {
  info: LocalFileInfo;
  bytes?: Buffer;
  identity: { dev: number; ino: number; mtimeMs: number; ctimeMs: number };
}

function outside(home: string, path: string): boolean {
  const rel = relative(home, path);
  return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
}
function checkPath(home: string, path: string, protectedRoots: readonly string[]): void {
  if (outside(home, path)) throw new ApiError(403, "서버 사용자 홈 밖의 파일은 열 수 없습니다", "local_file_outside_home");
  if (isSecretPath(path, home, protectedRoots)) throw new ApiError(403, "인증 정보가 있는 민감한 파일이나 위치는 열 수 없습니다", "local_file_sensitive");
}

/** Also validate the canonical source used by the attachment publication. */
export function checkLocalImportPath(path: string, userHome = homedir(), protectedRoots: readonly string[] = []): void {
  const home = realpathSync(userHome);
  checkPath(home, path, protectedRoots);
  checkPath(home, realpathSync(path), protectedRoots);
}

const localFileFS = { closeSync, fstatSync, openSync, readSync, realpathSync, statSync };
export type LocalFileFS = typeof localFileFS;

/** 상대 경로를 찾을 폴더의 순서. 기본은 프로젝트 cwd → 같은 프로젝트 팀장들의 cwd.
 *  memberId(0.2.13)는 그 글을 쓴 팀장의 힌트다. 이 프로젝트의 팀장일 때만 그 cwd 를 맨 앞으로 옮긴다.
 *  폴더를 더하지 않고 순서만 바꾸므로 열 수 있는 범위는 그대로다. 모르는 id·다른 프로젝트의 팀장은 힌트가 없던 것처럼 둔다. */
export function localFileRoots(store: Store, projectId: string, memberId?: string): string[] {
  const project = store.requireProject(projectId);
  const members = store.listMembers(projectId);
  const hinted = memberId ? members.find(m => m.id === memberId)?.cwd : undefined;
  // 0.3.0(W13): 끝에 그 프로젝트 작업본 기록(active|removed|kept)의 경로를 더한다(닫힌 팀장의 kept 작업본 파일도 열린다). 기록이 없으면 지금과 같다.
  const worktrees = (store.listWorktrees?.(projectId, ["active", "removed", "kept"]) ?? []).map(w => w.path);
  return [...new Set([...(hinted ? [hinted] : []), project.cwd, ...members.map(m => m.cwd), ...worktrees])];
}

/** Resolve only project/member working directories; inspect both the named path and its real target. */
export function readLocalFile(store: Store, projectId: string, input: string, userHome = homedir(), protectedRoots: readonly string[] = [], fs: LocalFileFS = localFileFS, memberId?: string): LocalFile {
  const { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } = fs;
  store.requireProject(projectId);
  if (!input.trim() || input.includes("\0") || input.length > 8192) throw new ApiError(400, "파일 경로가 올바르지 않습니다", "local_file_invalid_path");
  const home = realpathSync(userHome);
  const paths = input.startsWith("~/") ? [resolve(home, input.slice(2))] : isAbsolute(input) ? [resolve(input)] : localFileRoots(store, projectId, memberId)
    // 홈 밖의 작업 폴더에서는 열 수 있는 파일이 없다. 거기서 거절하지 않고 다음 폴더에서 찾는다.
    .map(cwd => ({ cwd, path: resolve(cwd, input) })).filter(at => !outside(home, at.path) || !outside(home, at.cwd)).map(at => at.path);
  for (const path of [...new Set(paths)]) {
    checkPath(home, path, protectedRoots);
    let real: string;
    try { real = realpathSync(path); } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw new ApiError(403, "파일을 읽을 권한이 없습니다", "local_file_permission");
    }
    checkPath(home, real, protectedRoots);
    if (!statSync(real).isFile()) throw new ApiError(403, "디렉터리나 특수 파일은 열 수 없습니다", "local_file_not_regular");
    let fd: number;
    try { fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw new ApiError(403, "파일을 읽을 수 없습니다", "local_file_unreadable"); }
    try {
      const stat = fstatSync(fd);
      rejectHardLink(stat);
      // One observation supplies both the policy path and the identity comparison.
      const currentPath = realpathSync(path);
      checkPath(home, currentPath, protectedRoots);
      const current = statSync(currentPath);
      if (!stat.isFile() || stat.ino !== current.ino || stat.dev !== current.dev) throw new ApiError(403, "검사 중 파일이 바뀌었습니다. 다시 열어 주세요", "local_file_changed");
      const identity = { dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
      const ext = extname(real).toLowerCase();
      const image = imageMimes[ext];
      const pdf = ext === ".pdf";
      const xlsx = ext === ".xlsx";
      const knownBinary = /\.(mp4|mov|m4v|webm|avi|mkv|mp3|wav|m4a|ogg|pdf|zip|gz|tar|7z|dmg|exe|sqlite|db|woff2?|ttf|docx|xlsx|pptx)$/i.test(real);
      const text = textExtensions.has(ext.slice(1)) || (!image && !knownBinary && stat.size <= LOCAL_TEXT_MAX);
      const info: LocalFileInfo = { name: basename(real), path: real, size: stat.size, modifiedAt: stat.mtime.toISOString(), mime: image ?? (pdf ? "application/pdf" : xlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : text ? ((Bun.file(real).type && Bun.file(real).type !== "application/octet-stream" ? Bun.file(real).type : "text/plain; charset=utf-8")) : "application/octet-stream"), kind: image ? "image" : pdf ? "pdf" : xlsx ? "xlsx" : text ? [".html", ".htm"].includes(ext) ? "html" : [".csv", ".tsv"].includes(ext) ? "csv" : "text" : "other" };
      if (xlsx) { info.previewAvailable = false; info.previewNote = "미리보기 불가 · 파일을 열어 확인해 주세요"; }
      if (!text && !image && !pdf) return { info, identity };
      const limit = pdf ? 50 * 1024 * 1024 : image ? LOCAL_IMAGE_MAX : LOCAL_TEXT_MAX;
      if (stat.size > limit) throw new ApiError(413, pdf ? "PDF는 50MB 까지 미리 볼 수 있습니다" : image ? "이미지는 20MB 까지 미리 볼 수 있습니다" : "텍스트는 2MB 까지 열 수 있습니다", "local_file_too_large");
      // Read at most limit+1 even when a file grows after stat.
      const bytes = Buffer.alloc(Math.min(stat.size + 1, limit + 1));
      let count = 0, n = 0;
      while (count < bytes.length && (n = readSync(fd, bytes, count, bytes.length - count, null)) > 0) count += n;
      const after = fstatSync(fd);
      rejectHardLink(after);
      if (count !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new ApiError(409, "읽는 중 파일이 바뀌었습니다. 다시 열어 주세요", "local_file_changed");
      const content = bytes.subarray(0, count);
      if (image || pdf) return { info, bytes: content, identity };
      try {
        info.content = new TextDecoder("utf-8", { fatal: true }).decode(content);
        if (info.content.includes("\0")) throw new Error("binary");
        if (info.kind === "csv") info.rows = csvRows(info.content, ext === ".tsv" ? "\t" : ",");
        if (!textExtensions.has(ext.slice(1))) info.mime = "text/plain; charset=utf-8";
      } catch { delete info.content; info.kind = "other"; info.mime = "application/octet-stream"; }
      return { info, identity };
    } finally { closeSync(fd); }
  }
  throw new ApiError(404, "파일을 찾을 수 없습니다", "LOCAL_FILE_NOT_FOUND");
}

/** Quoted cells, escaped quotes, CRLF and embedded newlines are preserved. */
export function csvRows(text: string, delimiter = ","): string[][] {
  if (!text) return [];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' && (quoted || cell === "")) {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === delimiter) { row.push(cell); cell = ""; }
    else if (!quoted && (c === "\n" || c === "\r")) {
      row.push(cell); rows.push(row); row = []; cell = "";
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else cell += c;
  }
  if (cell || row.length || !/[\r\n]$/.test(text)) { row.push(cell); rows.push(row); }
  return rows;
}
