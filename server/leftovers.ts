// 0.4.0(S8): 팀이 남긴 프로그램. 팀장이 셸로 띄운 개발 서버·브라우저·Java 가 팀장이 끝난 뒤에도 남아 메모리를 쓴다. 대표가 목록을 열 때만 재고, 누를 때만 끈다.
// 서버는 스스로 끄지 않는다. 대표가 직접 쓰는 것을 끄지 않도록 아래를 모두 만족하는 것만 보인다.
import { homedir, userInfo } from "node:os";
import { basename } from "node:path";
import type { LeftoverList, LeftoverProgram, LeftoverStopResult } from "../shared/types.ts";
import { descendants, stopTrees, systemProcesses, type Proc, type ProcessTable, type StopOptions } from "./process-tree.ts";
import { maskSecrets } from "./secret-mask.ts";
import { ApiError } from "./store.ts";
import { isInside, realish } from "./worktrees.ts";

export const LEFTOVER_MIN_AGE_MS = 30 * 60_000;
const CACHE_MS = 30_000;
const COMMAND_MAX = 300;

/** IAMCEO 와 실행 엔진, 터미널을 붙잡아 두는 것, 원격 접속, 일하는 AI 도구. 이 가운데 하나라도 든 나무는 보이지 않는다. */
const PROTECTED = /(^|[/\s])(herdr|herdr-core|iamceo|tmux|screen|zellij|abduco|dtach|mosh-server|sshd|claude|codex|agy|gemini)(:|\s|$)|iamceo\.ts|mcp-bridge|\/(IAMCEO|Herdr Core)\.app\//i;
/** 창이 있는 앱과 macOS 의 것. 화면 없이 띄운 브라우저만 팀이 띄운 것으로 본다. */
const APP = /^\/(Applications|System|usr\/libexec)\/|^\/Library\/(?!Java\/|Frameworks\/|Developer\/)|(?<!\/Python)\.app\/Contents\//;
const BROWSER = /(Google Chrome|Chromium|chrome-headless-shell|headless_shell|Microsoft Edge|firefox|webkit|playwright)/i;
const DEV_SERVER = /(^|[/\s@])(vite|next|nuxt|astro|webpack|webpack-dev-server|rspack|rsbuild|parcel|remix|react-scripts|vue-cli-service|ng|expo|metro|storybook|start-storybook|turbo|nodemon|ts-node-dev|tsx|wrangler|serve|http-server|live-server|rails|puma|flask|uvicorn|gunicorn|hypercorn|django|manage\.py|php|hugo|jekyll|gatsby|vitest|air)(\.[cm]?js|\.ts)?(@\S+)?(\s|$)/;
/** 포트를 열었으면 개발 서버로 볼 실행기. */
const RUNTIME = /(^|\/)(node|bun|deno|python[\d.]*|ruby|php)(\s|$)/im;

export interface LeftoverDeps {
  listProjects(): { id: string; cwd: string; isHq?: boolean }[];
  /** 작업본 폴더와 그 팀장. */
  listFolders?(): { path: string; memberId: string | null }[];
  /** 켜 둔 프로그램(runs.ts)이 관리하는 뿌리 pid. */
  managed?(): Promise<ReadonlySet<number>> | ReadonlySet<number>;
  table?: ProcessTable;
  /** launchd 가 맡은 프로세스(로그인 항목·서비스·앱). 읽지 못하면 null. */
  launchd?: () => Promise<ReadonlySet<number> | null>;
  now?: () => number;
  minAgeMs?: number;
  userHome?: string;
  stop?: StopOptions;
}

export async function launchdPids(): Promise<ReadonlySet<number> | null> {
  try {
    const child = Bun.spawn(["/bin/launchctl", "list"], { env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 });
    const text = await new Response(child.stdout).text();
    if (await child.exited !== 0) return null;
    return new Set(text.split("\n").flatMap(line => /^\d+\t/.test(line) ? [parseInt(line, 10)] : []));
  } catch { return null; }
}

const ASSIGNED = /(^|\s)["']?[A-Za-z_]\w*=(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])*/g;
/** 화면에 보일 짧은 이름. 번역하지 않는다(종류는 kind 로 앱이 적는다). */
export function programLabel(command: string): string {
  const browser = BROWSER.exec(command);
  if (browser) return browser[1]!;
  const dev = DEV_SERVER.exec(command);
  if (dev) return dev[2]!;
  // `이름=값` 은 건너뛴다: 셸 명령 앞의 환경 값에는 비밀이 흔하다.
  const words = command.replace(ASSIGNED, "$1").trim().split(/\s+/), first = basename(words[0] ?? "") || "?";
  if (first === "java") {
    const jar = words.indexOf("-jar"), main = jar >= 0 ? basename(words[jar + 1] ?? "") : words.slice(1).find(word => /^[A-Za-z_][\w$]*(\.[\w$]+)+$/.test(word))?.split(".").at(-1);
    return main ? `java (${main})`.slice(0, 80) : "java";
  }
  const script = /^(node|bun|deno|python[\d.]*|ruby|sh|bash|zsh|npm|npx|pnpm|yarn)$/i.test(first) ? words.slice(1).map(word => word.replace(/^["']+|["']+$/g, "")).find(word => word && !word.startsWith("-")) : undefined;
  return (script ? `${first} ${basename(script)}` : first).slice(0, 80);
}

const idOf = (p: Proc) => `${p.pid}-${Math.floor(Date.parse(`${p.started} UTC`) / 1000).toString(36)}`;
interface Found { item: LeftoverProgram; root: Proc; tree: Proc[] }

export class Leftovers {
  private readonly table: ProcessTable;
  private readonly now: () => number;
  private cached: { at: number; list: LeftoverList } | null = null;
  private measuring: Promise<LeftoverList> | null = null;
  constructor(private readonly deps: LeftoverDeps) { this.table = deps.table ?? systemProcesses; this.now = deps.now ?? Date.now; }

  /** 30초 안에 다시 열면 앞의 값. 함께 물으면 한 번만 잰다. */
  list(): Promise<LeftoverList> {
    if (this.cached && this.now() - this.cached.at < CACHE_MS) return Promise.resolve(this.cached.list);
    return this.measuring ??= (async () => {
      const at = this.now(), found = await this.find();
      const list = { observedAt: new Date(at).toISOString(), items: found.map(f => f.item) };
      this.cached = { at, list };
      return list;
    })().finally(() => { this.measuring = null; });
  }

  /** 새로 재서 아직 같은 조건에 드는 것만 끈다. 그사이 끝났거나 번호가 다른 프로세스의 것이 됐으면 건드리지 않고 skipped 로 답한다. */
  async stop(ids: readonly string[]): Promise<LeftoverStopResult> {
    const wanted = [...new Set(ids)], found = new Map((await this.find()).map(f => [f.item.id, f]));
    const targets = wanted.filter(id => found.has(id));
    const done = await stopTrees(this.table, targets.map(id => { const { root, tree } = found.get(id)!; return { root, known: tree }; }), this.deps.stop);
    this.cached = null;
    const stopped = targets.filter((_, i) => done[i]);
    return { stopped, skipped: wanted.filter(id => !stopped.includes(id)) };
  }

  private async find(): Promise<Found[]> {
    const unread = () => new ApiError(503, "이 Mac에서 실행 중인 프로그램을 읽지 못했습니다. 잠시 뒤 다시 해 주세요", "leftovers_unavailable");
    const [list, launchd, managed] = await Promise.all([this.table.list(), (this.deps.launchd ?? launchdPids)(), this.deps.managed?.() ?? new Set<number>()]);
    if (!list || !launchd) throw unread();
    const uid = userInfo().uid, now = this.now(), minAge = this.deps.minAgeMs ?? LEFTOVER_MIN_AGE_MS;
    const trees = list.flatMap(root => {
      // 부모가 끝나 1번 아래로 간 것만. launchd 가 띄운 것(대표의 로그인 항목·서비스·앱)은 팀이 남긴 것이 아니다.
      if (root.ppid !== 1 || root.uid !== uid || launchd.has(root.pid) || root.pid === process.pid || managed.has(root.pid)) return [];
      if (!(now - root.startedAt >= minAge)) return [];
      if (APP.test(root.command) && !(BROWSER.test(root.command) && root.command.includes("--headless"))) return [];
      const tree = [root, ...descendants(list, [root.pid])];
      // 터미널에 붙은 것이 하나라도 있으면 누가 보고 있는 것이다.
      return tree.some(p => p.tty !== null || p.pid === process.pid || managed.has(p.pid) || p.uid !== uid || PROTECTED.test(p.command)) ? [] : [{ root, tree }];
    });
    if (!trees.length) return [];
    const [folders, listening, commands] = await Promise.all([this.table.folders(trees.map(t => t.root.pid)), this.table.listening(), this.table.commands(trees.map(t => t.root.pid))]);
    if (!folders) throw unread();

    const home = realish(this.deps.userHome ?? homedir());
    const clean = (path: string) => realish(path).normalize("NFC");
    // 본사와 홈 폴더(그 위 포함)를 쓰는 프로젝트는 뺀다: 대표가 쓰는 모든 것이 그 안에 있다.
    const projects = this.deps.listProjects().filter(p => !p.isHq && p.cwd && !isInside(home, realish(p.cwd))).map(p => ({ id: p.id, path: clean(p.cwd) })).sort((a, b) => b.path.length - a.path.length);
    const worktrees = (this.deps.listFolders?.() ?? []).map(f => ({ ...f, path: clean(f.path) }));
    return trees.flatMap(({ root, tree }) => {
      const folder = folders.get(root.pid)?.normalize("NFC");
      const project = folder ? projects.find(p => isInside(folder, p.path)) : undefined;
      if (!folder || !project) return [];
      const pids = new Set(tree.map(p => p.pid)), ports = [...new Set((listening ?? []).filter(l => pids.has(l.pid)).map(l => l.port))].sort((a, b) => a - b);
      const command = commands.get(root.pid) ?? root.command, all = tree.map(p => p.command).join("\n");
      const masked = maskSecrets(command).text, label = maskSecrets(programLabel(masked)).text;
      const kind = BROWSER.test(command) ? "browser" as const : /(^|\/)java(\s|$)/.test(command) ? "java" as const : DEV_SERVER.test(all) || (ports.length > 0 && RUNTIME.test(all)) ? "dev_server" as const : "other" as const;
      return [{ root, tree, item: {
        id: idOf(root), kind, label, projectId: project.id, memberId: worktrees.find(w => isInside(folder, w.path))?.memberId ?? null,
        startedAt: new Date(root.startedAt).toISOString(), processes: tree.length, bytes: tree.reduce((sum, p) => sum + p.bytes, 0), ports,
        command: masked.slice(0, COMMAND_MAX),
      } satisfies LeftoverProgram }];
    }).sort((a, b) => b.item.bytes! - a.item.bytes!);
  }
}
