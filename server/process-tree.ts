// 0.4.0(S8·S9): 이 Mac 의 프로세스를 보고, 확인된 것만 끈다. 남은 프로그램(leftovers.ts)과 켜 둔 프로그램(runs.ts)이 함께 쓴다.
//
// 지키는 것: 신호는 늘 프로세스 하나에 보낸다(묶음 전체에 보내지 않는다). 보내기 바로 앞에서 목록을 새로 읽어 pid 와 시작 시각이 모두 같은 것에만 보낸다.
// 목록을 읽지 못하면 아무것도 끄지 않고 '끄지 못했다'로 답한다.
import { userInfo } from "node:os";

export interface Proc {
  pid: number; ppid: number; pgid: number; uid: number;
  /** 붙은 터미널. 없으면 null. */
  tty: string | null;
  /** 실제 메모리(RSS). */
  bytes: number;
  /** `ps -o lstart=`(LC_ALL=C, TZ=UTC)의 글. lifecycle/step-down.ts processStartedAt 와 같은 모양이다. */
  started: string;
  /** 시작한 때(ms, 1초쯤 어긋난다). 나이는 이것으로 잰다. */
  startedAt: number;
  /** 줄바꿈과 한글은 ps 가 바꿔 적는다. 판정에만 쓰고 보여 줄 글은 commands() 로 읽는다. */
  command: string;
}
export interface ProcRef { pid: number; started: string }
export interface Listening { pid: number; host: string; port: number }

/** 시험은 가짜를 넣는다. 읽지 못하면 null 을 준다. */
export interface ProcessTable {
  /** 살아 있는 프로세스(좀비는 뺀다). pids 를 주면 그것만. */
  list(pids?: readonly number[]): Promise<Proc[] | null>;
  /** 이 사용자의 프로세스가 듣고 있는 TCP 포트. host 는 `*` 이면 모든 주소다. */
  listening(): Promise<Listening[] | null>;
  /** 현재 폴더. */
  folders(pids: readonly number[]): Promise<Map<number, string> | null>;
  /** 화면에 보일 명령 글(UTF-8). */
  commands(pids: readonly number[]): Promise<Map<number, string>>;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
}

/**
 * 명령 하나를 돌려 표준 출력을 준다. 시간을 넘기거나 띄우지 못하면 null. lsof 는 하나라도 못 찾으면 1 로 끝나므로 받을 종료 코드를 따로 적는다.
 * 시간대는 늘 UTC 다: ps 의 시작 시각은 지역 시각 글이라, Mac 의 시간대가 바뀌면 같은 프로세스도 다른 것으로 보인다.
 */
async function read(cmd: string[], locale: string, okCodes: readonly number[] = [0], timeoutMs = 10_000): Promise<string | null> {
  try {
    const child = Bun.spawn(cmd, { env: { LC_ALL: locale, TZ: "UTC", PATH: "/usr/sbin:/usr/bin:/bin:/sbin" }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, timeoutMs);
    try {
      const text = await new Response(child.stdout).text(), code = await child.exited;
      return !late && okCodes.includes(code) ? text : null;
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s*(.*)$/;
export function parseProcesses(text: string, now = Date.now()): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = PS_LINE.exec(line);
    if (!m || m[6]!.startsWith("Z")) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), uid: Number(m[4]), tty: /^\?+$|^-$/.test(m[5]!) ? null : m[5]!, bytes: Number(m[7]) * 1024, started: m[12]!,
      startedAt: now - (((Number(m[8] ?? 0) * 24 + Number(m[9] ?? 0)) * 60 + Number(m[10])) * 60 + Number(m[11])) * 1000, command: m[13]! });
  }
  return out;
}

/** `lsof -F` 가 바꿔 적은 글자(\xNN, \\ 등)를 되돌린다. */
export function unescapeLsof(text: string): string {
  if (!text.includes("\\")) return text;
  const bytes: number[] = [], plain: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "\\": 92 };
  const encoder = new TextEncoder();
  for (let i = 0; i < text.length;) {
    const hex = /^\\x([0-9a-f]{2})/i.exec(text.slice(i, i + 4));
    if (hex) { bytes.push(parseInt(hex[1]!, 16)); i += 4; continue; }
    const next = text[i] === "\\" ? plain[text[i + 1] ?? ""] : undefined;
    if (next !== undefined) { bytes.push(next); i += 2; continue; }
    const char = String.fromCodePoint(text.codePointAt(i)!);
    bytes.push(...encoder.encode(char)); i += char.length;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseListening(text: string): Listening[] {
  const out: Listening[] = [];
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    const m = line[0] === "n" ? /^n(\*|\[[^\]]+\]|[^:]+):(\d+)$/.exec(line) : null;
    if (m && pid) out.push({ pid, host: m[1]!.replace(/^\[|\]$/g, ""), port: Number(m[2]) });
  }
  return out;
}

export const systemProcesses: ProcessTable = {
  async list(pids) {
    if (pids && !pids.length) return [];
    // `ps -p` 는 하나도 없으면 1 로 끝난다.
    const text = await read(["/bin/ps", ...(pids ? ["-p", pids.join(",")] : ["-ax"]), "-ww", "-o", "pid=,ppid=,pgid=,uid=,tty=,stat=,rss=,etime=,lstart=,command="], "C", pids ? [0, 1] : [0]);
    if (text === null) return null;
    const list = parseProcesses(text);
    // 모두 읽었는데 비었으면 읽기에 실패한 것이다(이 서버라도 있어야 한다).
    return pids || list.length ? list : null;
  },
  async listening() {
    const text = await read(["/usr/sbin/lsof", "-nP", "-w", "-a", "-u", String(userInfo().uid), "-iTCP", "-sTCP:LISTEN", "-Fpn"], "C", [0, 1]);
    return text === null ? null : parseListening(text);
  },
  async folders(pids) {
    if (!pids.length) return new Map();
    const text = await read(["/usr/sbin/lsof", "-w", "-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"], "en_US.UTF-8", [0, 1]);
    if (text === null) return null;
    const found = new Map<number, string>();
    let pid = 0;
    for (const line of text.split("\n")) {
      if (line[0] === "p") pid = Number(line.slice(1));
      else if (line[0] === "n" && pid) found.set(pid, unescapeLsof(line.slice(1)));
    }
    return found;
  },
  async commands(pids) {
    const text = pids.length ? await read(["/bin/ps", "-p", pids.join(","), "-ww", "-o", "pid=,command="], "en_US.UTF-8", [0, 1]) : null;
    return new Map((text ?? "").split("\n").flatMap(line => { const m = /^\s*(\d+)\s+(.*)$/.exec(line); return m ? [[Number(m[1]), m[2]!] as const] : []; }));
  },
  signal(pid, signal) { process.kill(pid, signal); },
};

/** 부모에서 자식으로 이어진 자손(자기는 빼고). */
export function descendants(list: readonly Proc[], roots: Iterable<number>): Proc[] {
  const kids = new Map<number, Proc[]>();
  for (const p of list) { const found = kids.get(p.ppid); if (found) found.push(p); else kids.set(p.ppid, [p]); }
  const seen = new Set(roots), out: Proc[] = [], queue = [...seen];
  while (queue.length) for (const p of kids.get(queue.pop()!) ?? []) if (!seen.has(p.pid)) { seen.add(p.pid); out.push(p); queue.push(p.pid); }
  return out;
}

/** Claude 가 스스로 띄우는 도우미: 잠자기 막기, 변경 확인용 git, IAMCEO 의 훅·도구 다리. */
const CLI_HELPER = /^(\S*\/)?caffeinate\s|exec 3<&0; "\$@" & watcher=|iamceo-empty-bunfig\.toml|\/\.iamceo\/run\b/;
/**
 * 0.5.0: 이 CLI 가 아직 돌리고 있는 명령(직접 자식만). CLI 를 끝내면 함께 죽는다. 도구 서버(MCP)는 CLI 와 같은 터미널에 붙어 있고, 셸 명령은 터미널 없이 뜬다(12-29 실측).
 */
export const cliCommands = (list: readonly Proc[], cli: number): Proc[] => list.filter(p => p.ppid === cli && p.tty === null && !CLI_HELPER.test(p.command));

export interface TreeTarget {
  root: ProcRef;
  /** 앞서 이 나무에서 본 것. 부모가 먼저 끝나 떨어져 나간 자손도 이것으로 알아본다. */
  known?: readonly ProcRef[];
  /**
   * 뿌리가 자기 묶음의 맨 앞으로 띄운 것이다(우리가 띄운 프로그램만). 같은 묶음에 남은 것도 자손으로 본다. leader 는 뿌리나 그 묶음의 known 이
   * 하나라도 살아 있는 동안만(그동안은 번호가 다시 쓰이지 않는다), held 는 뿌리가 끝난 뒤에도(끝나는 것을 이 서버가 바로 받은 것만. 나중에 안 것이면 그 번호를 남이 다시 썼을 수 있다).
   */
  group?: "leader" | "held";
  /** 뿌리가 끝난 것을 이 서버가 직접 받았다. 그 번호에 다른 프로세스가 있으면 남의 것이다. */
  ended?: boolean;
  /** 뿌리를 띄운 때. 뿌리가 이미 끝났으면 묶음에서 이보다 먼저 시작한 것은 우리 것이 아니다. */
  startedAt?: number;
}

/**
 * 지금 살아 있는 그 나무. 뿌리와 known 은 pid·시작 시각이 모두 같은 것만이고, 그 자손을 더한다.
 * 같은 번호의 다른 프로세스가 있으면 그 묶음은 남의 것이다.
 */
export function liveTree(list: readonly Proc[], target: TreeTarget): Proc[] {
  const byPid = new Map(list.map(p => [p.pid, p])), found = new Map<number, Proc>();
  for (const ref of [target.root, ...target.known ?? []]) { const p = byPid.get(ref.pid); if (p && p.started === ref.started) found.set(p.pid, p); }
  if (target.group && (found.has(target.root.pid) || (!byPid.has(target.root.pid) && (target.group === "held" || [...found.values()].some(p => p.pgid === target.root.pid))))) {
    const since = (found.get(target.root.pid)?.startedAt ?? target.startedAt ?? Infinity) - 3_000;
    for (const p of list) if (p.pgid === target.root.pid && p.startedAt >= since) found.set(p.pid, p);
  }
  for (const p of descendants(list, found.keys())) found.set(p.pid, p);
  return [...found.values()].filter(p => p.pid > 1 && p.pid !== process.pid);
}

export interface StopOptions { graceMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<unknown> }
/**
 * 나무들을 끈다: 모두에게 SIGTERM, graceMs 뒤에도 남은 것에 SIGKILL. 그사이 새로 생긴 자손도 다시 찾아 끈다. 모두 끝난 것을 확인한 나무만 true.
 * 이미 끝난 나무(하나도 없음)도 true 다. 다만 처음부터 뿌리의 번호에 시작 시각이 다른 프로세스가 있으면 끝난 것인지 알 수 없어 신호 없이 false 다.
 */
export async function stopTrees(table: ProcessTable, targets: readonly TreeTarget[], options: StopOptions = {}): Promise<boolean[]> {
  const grace = options.graceMs ?? 5_000, poll = options.pollMs ?? 250, sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const known = targets.map(target => [...target.known ?? []]), done = targets.map(() => false), asked = new Set<string>(), unsure = targets.map(() => false);
  const uid = userInfo().uid;
  let looked = false;
  const send = (p: Proc, signal: "SIGTERM" | "SIGKILL") => {
    if (p.uid !== uid) return;
    try { table.signal(p.pid, signal); } catch { /* 이미 끝났거나 끌 수 없다. 다음 목록이 말해 준다 */ }
  };
  for (let waited = 0, kills = 0, began = Date.now(); ; waited += Math.max(poll, Date.now() - began), began = Date.now()) {
    const list = await table.list();
    if (!list) return done;
    const force = waited >= grace, first = !looked;
    looked = true;
    targets.forEach((target, i) => {
      if (done[i] || unsure[i]) return;
      const live = liveTree(list, { ...target, known: known[i]! });
      if (!live.length) {
        if (first && !target.ended && list.some(p => p.pid === target.root.pid)) unsure[i] = true; else done[i] = true;
        return;
      }
      known[i] = live.map(p => ({ pid: p.pid, started: p.started }));
      for (const p of live) {
        const key = `${p.pid} ${p.started}`;
        if (force) send(p, "SIGKILL");
        else if (!asked.has(key)) { asked.add(key); send(p, "SIGTERM"); }
      }
    });
    if (done.every((ok, i) => ok || unsure[i]) || (force && ++kills > 8)) return done;
    await sleep(poll);
  }
}
