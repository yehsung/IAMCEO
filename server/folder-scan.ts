// 0.3.5(디스크-1·4): 팀장이 남긴 작업 폴더·서브에이전트 기록·큰 자리의 크기를 잰다. 읽기만 한다. 하루 한 번 작업 스레드에서 돌고(파일 수십만 개),
// 사이사이 쉬어 디스크를 붙잡지 않는다. 작업 스레드를 못 쓰면 그날은 재지 않는다: 서버 스레드에서 대신 하지 않는다.
import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

export interface FolderFacts {
  path: string;
  /** 디스크가 실제로 내준 블록의 합. APFS 로 복제한 파일은 겹쳐 세므로 비는 공간은 이보다 작을 수 있다. */
  bytes: number;
  /** 안에서 가장 늦게 바뀐 때(ms). 옛 수정 시각을 물려받은 사본을 오래된 것으로 보지 않게 변경 시각(ctime)도 본다. */
  newest: number;
  /** 앱 보관본(xcarchive·ipa·dSYM)이 들어 있다. */
  archive: boolean;
  /** .git 이 있는 자리들(작업본·저장소). */
  repos: string[];
  /** 다 읽었고, 이 사용자의 것이고, 다른 볼륨이 끼지 않았다. 아니면 옮길 후보가 아니다. */
  sure: boolean;
}
export interface PlaceRequest { id: string; path: string; /** 세지 않는 이름. */ skip?: string[]; /** 이 이름의 파일이 있는 폴더는 세지 않는다. */ skipWith?: string }
export interface RecordFile { path: string; bytes: number }
export interface ScanRequest {
  folders: string[];
  places: PlaceRequest[];
  /** 서브에이전트 기록을 찾을 세션 폴더들과, 이때보다 뒤에 바뀐 것은 고르지 않는 시각. */
  records: { sessions: string[]; before: number } | null;
  uid: number;
  /** 이만큼 읽을 때마다 pauseMs 쉰다. 0 이면 쉬지 않는다(시험). */
  every: number;
  pauseMs: number;
}
export interface ScanResult { folders: FolderFacts[]; places: { id: string; bytes: number }[]; records: RecordFile[]; entries: number }

interface ScanDeps { lstatSync: typeof lstatSync; readdirSync: typeof readdirSync; join: typeof join; basename: typeof basename; pause: (ms: number) => void }

/** 일부러 바깥 이름을 쓰지 않는다: 이 함수의 소스가 그대로 작업 스레드의 프로그램이 된다(server/backup.ts backupTask 와 같은 방식). */
export function scanFolders(deps: ScanDeps, request: ScanRequest): ScanResult {
  const { lstatSync, readdirSync, join, basename, pause } = deps;
  let entries = 0;
  const step = () => { entries++; if (request.every > 0 && entries % request.every === 0) pause(request.pauseMs); };

  const folder = (root: string): FolderFacts | null => {
    const facts: FolderFacts = { path: root, bytes: 0, newest: 0, archive: false, repos: [], sure: true };
    let dev: number;
    try { const top = lstatSync(root); if (!top.isDirectory()) return null; dev = top.dev; } catch { return null; }
    const pending = [root];
    for (let path; (path = pending.pop()) !== undefined;) {
      step();
      try {
        const stat = lstatSync(path);
        facts.bytes += stat.blocks * 512;
        facts.newest = Math.max(facts.newest, stat.mtimeMs, stat.ctimeMs);
        if (stat.dev !== dev || stat.uid !== request.uid) { facts.sure = false; continue; }
        if (/\.(xcarchive|ipa|dsym)(\.zip)?$/i.test(path)) facts.archive = true;
        // Xcode 가 받아 둔 패키지(SourcePackages)는 다시 받는 사본이라 저장소로 보지 않는다.
        const packages = path.includes("/SourcePackages/");
        if (basename(path) === ".git" && !packages) facts.repos.push(path.slice(0, -5));
        if (!stat.isDirectory()) continue;
        const names = readdirSync(path);
        // 작업 폴더 없는 저장소(bare)는 푸시했는지 가릴 길이 없다. 건드리지 않는다.
        if (!packages && basename(path) !== ".git" && names.includes("HEAD") && names.includes("objects") && names.includes("refs")) facts.sure = false;
        for (const name of names) pending.push(join(path, name));
      } catch { facts.sure = false; }
    }
    return facts;
  };

  const place = (request: PlaceRequest): number => {
    let bytes = 0;
    const skip = new Set(request.skip ?? []), pending = [request.path];
    for (let path; (path = pending.pop()) !== undefined;) {
      step();
      try {
        const stat = lstatSync(path);
        if (!stat.isDirectory()) { bytes += stat.blocks * 512; continue; }
        const names = readdirSync(path);
        if (request.skipWith && names.includes(request.skipWith)) continue;
        for (const name of names) if (!skip.has(name)) pending.push(join(path, name));
      } catch { /* 읽지 못한 것은 세지 않는다 */ }
    }
    return bytes;
  };

  // <세션>/subagents 의 agent-*.jsonl·agent-*.meta.json 과 <세션>/subagents/workflows/wf_*/ 의 같은 파일·journal.jsonl 만. 모르는 이름은 건드리지 않는다.
  const records = (sessions: string[], before: number): RecordFile[] => {
    const out: RecordFile[] = [];
    const agent = /^agent-[A-Za-z0-9_-]+(\.jsonl|\.meta\.json)$/, run = /^wf_[A-Za-z0-9_-]+$/;
    const old = (path: string): RecordFile | null => {
      step();
      const stat = lstatSync(path);
      return stat.isFile() && stat.uid === request.uid && stat.nlink === 1 && Math.max(stat.mtimeMs, stat.ctimeMs) < before ? { path, bytes: stat.blocks * 512 } : null;
    };
    const list = (path: string): string[] => { try { return lstatSync(path).isDirectory() ? readdirSync(path) : []; } catch { return []; } };
    for (const session of sessions) {
      const root = join(session, "subagents"), names = list(root);
      const pairs = new Map<string, string[]>();
      for (const name of names) { const m = agent.exec(name); if (m) { const key = name.slice(0, -m[1]!.length); pairs.set(key, [...(pairs.get(key) ?? []), name]); } }
      // 한 서브에이전트의 두 파일은 함께, 워크플로 하나는 통째로 오래됐을 때만 고른다.
      for (const pair of pairs.values()) {
        try { const files = pair.map(name => old(join(root, name))); if (files.every(file => file !== null)) out.push(...files as RecordFile[]); } catch { /* 그대로 둔다 */ }
      }
      for (const name of names.includes("workflows") ? list(join(root, "workflows")) : []) {
        if (!run.test(name)) continue;
        const dir = join(root, "workflows", name), inside = list(dir);
        if (!inside.length || !inside.every(file => agent.test(file) || file === "journal.jsonl")) continue;
        try { const files = inside.map(file => old(join(dir, file))); if (files.every(file => file !== null)) out.push(...files as RecordFile[]); } catch { /* 그대로 둔다 */ }
      }
    }
    return out;
  };

  return {
    folders: request.folders.map(folder).filter((facts): facts is FolderFacts => facts !== null),
    places: request.places.map(item => ({ id: item.id, bytes: place(item) })),
    records: request.records ? records(request.records.sessions, request.records.before) : [],
    entries,
  };
}

/** 시험용: 부르는 스레드에서 쉬지 않고 잰다. */
export function scanHere(request: ScanRequest): ScanResult { return scanFolders({ lstatSync, readdirSync, join, basename, pause: () => {} }, request); }

let url: string | undefined;
/** 작업 스레드에서 잰다. 띄우지 못하거나 도중에 죽으면 실패한다. */
export function scanInWorker(request: ScanRequest): Promise<ScanResult> {
  url ??= URL.createObjectURL(new Blob([`import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
const scan = ${scanFolders.toString()};
const cell = new Int32Array(new SharedArrayBuffer(4));
const pause = (ms) => { if (ms > 0) Atomics.wait(cell, 0, 0, ms); };
self.onmessage = (event) => {
  let reply;
  try { reply = { ok: true, value: scan({ lstatSync, readdirSync, join, basename, pause }, event.data) }; }
  catch (error) { reply = { ok: false, error: String(error?.message ?? error) }; }
  postMessage(reply);
};
`], { type: "text/javascript" }));
  return new Promise((resolve, reject) => {
    const worker = new Worker(url!);
    // 재는 일이 서버의 종료를 붙잡지 않는다.
    (worker as unknown as { unref?: () => void }).unref?.();
    const done = (finish: () => void) => { worker.onmessage = null; worker.terminate(); finish(); };
    worker.onmessage = (event: MessageEvent<{ ok: true; value: ScanResult } | { ok: false; error: string }>) => {
      const reply = event.data;
      done(() => reply.ok ? resolve(reply.value) : reject(new Error(reply.error)));
    };
    worker.onerror = () => done(() => reject(new Error("folder scan worker failed")));
    worker.addEventListener("close", () => reject(new Error("folder scan worker stopped")));
    worker.postMessage(request);
  });
}
