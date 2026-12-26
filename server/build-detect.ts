// 0.4.0(S3): 셸 명령이 무거운 빌드인지 본다(빌드 줄 build-lane.ts 가 쓴다). 실행하지 않고 읽기만 한다.
//
// 지키는 것
// - 실제로 불리는 이름만 본다. echo "swift build"·grep xcodebuild 는 빌드가 아니다. 앞의 env·nice·time·xcrun·cd … && 는 벗긴다.
// - 명령이 부르는 셸 스크립트를 두 단계까지 읽는다. 변수·cd·함수·인자로 고르는 case 는 풀 수 있는 만큼만 푼다.
// - 모르면 빌드가 아닌 것으로 본다. 줄을 서지 않을 뿐 막히는 것은 없다.
// - 다른 일이 끝나기를 기다리는 되풀이문이 있으면 빌드가 있어도 세우지 않는다. 자리를 쥔 채 남을 기다리면 줄 전체가 멈춘다.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { readShell, type Command, type Word } from "./shell-read.ts";

export interface HeavyBuild {
  /** 화면에 보일 짧은 이름. 'swift build', 'gradlew assembleDebug'. */
  label: string;
  /** 자리를 쥐는 최대 시간. 지나면 자리만 놓는다. */
  holdMs: number;
}
export const BUILD_HOLD_MS = 40 * 60_000;
/** 끝나지 않는 프로그램일 수 있다(빌드한 뒤 계속 돈다). */
export const RUN_HOLD_MS = 10 * 60_000;

const SCRIPT_LEVELS = 2, SCRIPT_BYTES = 256 * 1024, SCRIPTS_MAX = 20, NEST_MAX = 8;
type Value = string | null;

export interface DetectOptions { cwd: string; home?: string; /** 읽을 수 없으면 null. */ readFile?: (path: string) => string | null }

function readScript(path: string): string | null {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > SCRIPT_BYTES) return null;
    const fd = openSync(path, "r");
    try { const head = Buffer.alloc(512), n = readSync(fd, head, 0, 512, 0); if (head.subarray(0, n).includes(0)) return null; } finally { closeSync(fd); }
    return readFileSync(path, "utf8");
  } catch { return null; }
}

function walk(command: string, options: DetectOptions): Found | null {
  if (command.length > SCRIPT_BYTES || !/\S/.test(command)) return null;
  const found: Found = { builds: [], mids: [], runs: false, waits: false, scripts: 0, read: options.readFile ?? readScript, home: options.home ?? process.env.HOME ?? "/" };
  try { new Walk(found, options.cwd, [], null, 0).text(command, 0); }
  catch (error) { console.warn("[build] 명령을 읽지 못해 줄 세우지 않습니다:", (error as Error).message); return null; }
  return found.waits ? null : found;
}
/** 0.5.0: 형 검사나 짧은 시험인가(그 이름). 혼자 돌아야 하는 일이 있을 때만 묻는다(build-lane.ts). */
export function midWork(command: string, options: DetectOptions): string | null { return walk(command, options)?.mids[0] ?? null; }
/** 0.5.0: 빌드만 하는 이름인가. 혼자 돌게 해 달라고 해도 재는 일이 아니므로 보통의 무거운 일로 돌린다. */
export function buildOnly(command: string, options: DetectOptions): boolean {
  const found = walk(command, options);
  return !!found?.builds.length && !found.runs && !found.other && !found.mids.length && found.builds.every(build => /^(?:swift build|xcodebuild(?: (?:build|build-for-testing|archive|analyze|docbuild))?|cargo build|flutter build.*|bundletool .*|gradlew? \S*(?:assemble|bundle|build)\S*)$/.test(build.label));
}

export function heavyBuild(command: string, options: DetectOptions): HeavyBuild | null {
  const found = walk(command, options);
  if (!found?.builds.length) return null;
  const build = found.builds.find(build => build.holdMs === BUILD_HOLD_MS) ?? found.builds[0]!;
  // 빌드한 것을 이어서 켜면 그 프로그램이 끝날 때까지 셸이 산다.
  return found.runs ? { ...build, holdMs: RUN_HOLD_MS } : build;
}

/** 빌드해서 나온 프로그램이 있는 곳. */
const PRODUCT = /(?:^|\/)(?:\.build|Build\/Products|target\/(?:[\w.-]+\/)?(?:debug|release))\//;
/** runs: 마지막 빌드 뒤에 그 결과를 켰다. */
interface Found { builds: HeavyBuild[]; /** 형 검사·시험 실행기. */ mids: string[]; /** 빌드도 폴더 옮기기도 아닌 명령이 있다. */ other?: boolean; runs: boolean; waits: boolean; scripts: number; read: (path: string) => string | null; home: string }

const ASSIGN = /^([A-Za-z_]\w*)(\+?)=/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** macOS 의 time(-o 파일. 짧은 선택지와 붙여 -lo 로도 쓴다)과 GNU time. */
const TIME = { value: /^(?:-[ahlpqv]*[of]|--output|--format)$/, stop: /^(?:--help|--version|-V)$/ };
/** 뒤에 실제 명령이 오는 것. 값은 뒤의 한 낱말까지 먹는 선택지, positional 은 명령 앞의 맨 낱말 수. */
const WRAPPERS: Record<string, { value?: readonly string[] | RegExp; positional?: number; stop?: RegExp }> = {
  env: { value: ["-u", "-P", "-C"] }, nice: { value: ["-n", "--adjustment"] }, time: TIME, gtime: TIME, nohup: {}, exec: { value: ["-a"] }, command: { stop: /^-[vV]/ }, builtin: {}, noglob: {}, nocorrect: {},
  caffeinate: { value: ["-t", "-w"] }, stdbuf: { value: ["-i", "-o", "-e"] }, arch: { value: ["-arch", "-e", "-d"] }, sudo: { value: ["-u", "-g", "-p"] }, taskpolicy: { value: ["-c", "-d", "-g", "-t", "-l"] },
  timeout: { value: ["-k", "-s"], positional: 1 }, gtimeout: { value: ["-k", "-s"], positional: 1 },
  xcrun: { value: ["--sdk", "-sdk", "--toolchain", "-toolchain"], stop: /^(?:-f|--?find|--?show-|-h$|--help)/ },
};
const HELP = new Set(["--help", "-h", "-help", "--version", "-version"]);
const XCODE_LIGHT = /^-(?:list|version|help|usage|license|show\w+|checkFirstLaunchStatus|runFirstLaunch|exportArchive|exportNotarizedApp|exportLocalizations|importLocalizations|create-xcframework|resolvePackageDependencies|download\w+|importPlatform|dry-run|n)$/;
const XCODE_ACTIONS = new Set(["build", "build-for-testing", "analyze", "archive", "test", "test-without-building", "docbuild", "install"]);
const GRADLE_LIGHT = new Set(["tasks", "help", "projects", "properties", "dependencies", "dependencyInsight", "buildEnvironment", "components", "clean", "wrapper", "init", "signingReport", "javaToolchains", "outgoingVariants"]);
const GRADLE_VALUE = new Set(["-p", "--project-dir", "-x", "--exclude-task", "-b", "--build-file", "-c", "--settings-file", "-I", "--init-script", "-g", "--gradle-user-home", "--console", "--max-workers", "--tests", "--priority", "--warning-mode", "-P", "-D"]);
/** 이 저장소의 확인 스크립트에서 앱을 빌드하는 단계. */
const CHECK_HEAVY = new Set(["all", "swift", "ios", "compat", "build"]);

/** 실행 이름과 인자로 판정한다. 모르는 인자는 null 이다. */
function judge(name: string, args: readonly Value[]): HeavyBuild | null {
  const words = args.filter((arg): arg is string => arg !== null), plain = words.filter(word => !word.startsWith("-"));
  if (words.some(word => HELP.has(word))) return null;
  const heavy = (label: string, holdMs = BUILD_HOLD_MS): HeavyBuild => ({ label: label.replace(/[^\w:. -]/g, "").slice(0, 60), holdMs });
  switch (name) {
    case "swift": {
      const sub = args[0];
      if (sub === "build") return words.includes("--show-bin-path") ? null : heavy("swift build");
      if (sub === "test") return words.includes("--list-tests") || words[1] === "list" ? null : heavy("swift test");
      return sub === "run" ? heavy("swift run", RUN_HOLD_MS) : null;
    }
    case "xcodebuild": {
      if (words.some(word => XCODE_LIGHT.test(word))) return null;
      const action = words.findLast(word => XCODE_ACTIONS.has(word));
      // 할 일을 적지 않으면 빌드한다. 지우기만 하는 것은 가볍다.
      return action ? heavy(`xcodebuild ${action}`) : words.includes("clean") ? null : heavy("xcodebuild");
    }
    case "gradle": case "gradlew": {
      if (words.some(word => ["--stop", "--status", "-v", "-m", "--dry-run"].includes(word))) return null;
      const tasks = args.filter((arg, i): arg is string => arg !== null && !arg.startsWith("-") && !GRADLE_VALUE.has(args[i - 1] ?? ""));
      const task = tasks.find(one => !GRADLE_LIGHT.has(one.split(":").at(-1)!));
      return task ? heavy(`${name} ${task}`) : null;
    }
    case "bundletool": return plain[0]?.startsWith("build-") ? heavy(`bundletool ${plain[0]}`) : null;
    case "java": { const jar = args.indexOf("-jar"), file = jar >= 0 ? args[jar + 1] : null; return file && /^bundletool[\w.-]*\.jar$/.test(basename(file)) ? judge("bundletool", args.slice(jar + 2)) : null; }
    case "simctl": return plain[0] === "boot" ? heavy("simctl boot") : null;
    case "cargo": { const sub = plain.find(word => !word.startsWith("+")); return sub === "build" || sub === "b" ? heavy("cargo build") : sub === "test" || sub === "t" ? heavy("cargo test") : null; }
    case "flutter": return plain[0] === "build" ? heavy(`flutter build ${plain[1] ?? ""}`.trim()) : null;
    default: return null;
  }
}

/** 형 검사와 시험 실행기. 패키지 스크립트(npm test 등)는 무엇을 부르는지 몰라 세지 않는다. */
const MID_RUNNERS = new Set(["tsc", "vitest", "jest", "pytest"]);
function judgeMid(name: string, args: readonly Value[]): string | null {
  const words = args.filter((arg): arg is string => arg !== null);
  if (words.some(word => HELP.has(word))) return null;
  if (MID_RUNNERS.has(name)) return name;
  if (name === "bun" && args[0] === "test") return "bun test";
  if (/^python[\d.]*$/.test(name)) return args[0] === "-m" && args[1] === "pytest" ? "pytest" : null;
  const at = name === "npx" || name === "bunx" ? 0 : name === "bun" && args[0] === "x" || ["npm", "pnpm", "yarn"].includes(name) && args[0] === "exec" ? 1 : -1;
  const next = at < 0 ? -1 : args.findIndex((arg, i) => i >= at && arg !== null && !arg.startsWith("-"));
  return next < 0 ? null : MID_RUNNERS.has(args[next]!) ? args[next]! : null;
}

class Walk {
  private vars = new Map<string, Value | Value[]>();
  private readonly functions = new Map<string, string>();
  /** 지금 몸을 읽고 있는 함수(스스로 부르는 함수에서 멈춘다). */
  private readonly calling = new Set<string>();

  constructor(private readonly found: Found, private cwd: string | null, private args: Value[], private readonly script: string | null, private readonly level: number, vars?: Map<string, Value | Value[]>) {
    if (vars) this.vars = new Map(vars);
  }

  text(source: string, nest: number): void {
    if (nest > NEST_MAX) return;
    const { items } = readShell(this.chosen(this.lift(source), nest), SCRIPT_BYTES), folders: (string | null)[] = [];
    for (const item of items) {
      if (item === "in") folders.push(this.cwd);
      else if (item === "out") this.cwd = folders.pop() ?? this.cwd;
      else this.command(item, nest);
      if (this.found.waits) return;
    }
  }

  /** 함수의 몸을 떼어 둔다. 부를 때만 읽는다(쓰지 않는 함수 때문에 줄을 서지 않는다). 모양을 모르면 그대로 둔다. */
  private lift(source: string): string {
    const lines = source.split("\n"), out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const head = /^(\s*)(?:function\s+([\w:.-]+)\s*(?:\(\s*\))?|([\w:.-]+)\s*\(\s*\))\s*\{(.*)$/.exec(lines[i]!);
      const name = head?.[2] ?? head?.[3];
      if (!head || !name) { out.push(lines[i]!); continue; }
      const whole = /^(.*)\}\s*;?\s*$/.exec(head[4]!);
      if (whole) { this.functions.set(name, whole[1]!); continue; }
      const end = lines.findIndex((line, at) => at > i && line.startsWith(`${head[1]}}`));
      if (end < 0) { out.push(lines[i]!); continue; }
      this.functions.set(name, [head[4]!, ...lines.slice(i + 1, end)].join("\n"));
      // 닫는 괄호 뒤의 글(파이프 등)은 함수를 부르는 것이 아니다.
      i = end;
    }
    return out.join("\n");
  }

  /** 값을 아는 case 는 맞는 갈래만 남긴다. `check.sh ts` 가 다른 갈래의 빌드 때문에 줄을 서지 않게. 되풀이문 안의 것과 값을 모르는 것은 그대로 둔다. */
  private chosen(source: string, nest: number): string {
    let text = source;
    for (let from = 0, tries = 0; tries < 10; tries++) {
      const rest = text.slice(from), head = /^[ \t]*case[ \t]+("[^"\n]*"|[^\s"]+)[ \t]+in\b/m.exec(rest);
      if (!head) break;
      const start = from + head.index, body = start + head[0].length, close = /^[ \t]*esac\b/m.exec(text.slice(body)) ?? /\besac\b/.exec(text.slice(body));
      from = body;
      if (!close) break;
      const inside = text.slice(body, body + close.index), before = text.slice(0, start);
      const count = (re: RegExp) => before.match(re)?.length ?? 0;
      if (/^[ \t]*case\b/m.test(inside) || count(/^[ \t]*(?:while|until|for)\b/gm) > count(/\bdone\b/g)) continue;
      // 여기까지의 변수를 알기 위해 앞부분만 읽어 본다(찾은 것은 버린다).
      const probe = new Walk({ ...this.found, builds: [], mids: [], waits: false, read: () => null }, this.cwd, [...this.args], this.script, SCRIPT_LEVELS, this.vars);
      probe.text(before, nest + 1);
      const word = readShell(head[1]!).items.find((item): item is Command => typeof item !== "string")?.words[0], value = word ? probe.expand(word)[0] : null;
      if (value === null || value === undefined) continue;
      let branch: string | null = "";
      for (const part of inside.split(/;;&?|;&/)) {
        if (!part.replace(/^\s*#.*$/gm, "").trim()) continue;
        const arm = /^(?:\s*#.*\n)*\s*\(?\s*((?:"[^"\n]*"|'[^'\n]*'|[^()"'\n])+?)\s*\)/.exec(part);
        if (!arm) { branch = null; break; }
        if (arm[1]!.split("|").some(pattern => matches(value, pattern.trim().replace(/^(["'])(.*)\1$/, "$2")))) { branch = part.slice(arm[0].length); break; }
      }
      if (branch === null) continue;
      text = `${before}\n${branch}\n${text.slice(body + close.index + close[0].length)}`;
      from = start;
    }
    return text;
  }

  // ---- 글 풀기 ----
  /** 낱말 하나가 되는 값들. 모르는 값은 null 하나다. */
  expand(word: Word): Value[] {
    if (!word.dyn) return [!word.quoted && /^~(?=\/|$)/.test(word.text) ? this.found.home + word.text.slice(1) : word.text];
    const list = /^\$(?:([@*])|\{([@*])\}|\{([A-Za-z_]\w*)\[[@*]\]\})$/.exec(word.text);
    if (list) {
      if (!list[3]) return this.args;
      const value = this.vars.get(list[3]);
      return Array.isArray(value) ? value : [value ?? null];
    }
    const value = this.fill(word.text);
    if (value === null) return [null];
    // 인용하지 않은 변수는 빈칸에서 나뉜다: CMD="swift build"; $CMD
    return word.quoted ? [value] : value.split(/\s+/).filter(Boolean);
  }

  private fill(text: string): Value {
    let out = "";
    for (let i = 0; i < text.length;) {
      const c = text[i]!, next = text[i + 1] ?? "";
      if (c === "`") {
        const end = text.indexOf("`", i + 1), value = end < 0 ? null : this.output(text.slice(i + 1, end));
        if (value === null) return null;
        out += value; i = end + 1; continue;
      }
      if (c !== "$") { out += c; i++; continue; }
      if (next === "(" || next === "{") {
        const end = closing(text, i + 1);
        if (end < 0) return null;
        const body = text.slice(i + 2, end), value = next === "(" ? body.startsWith("(") ? null : this.output(body) : this.param(body);
        if (value === null) return null;
        out += value; i = end + 1; continue;
      }
      const name = /^(?:[A-Za-z_]\w*|\d)/.exec(text.slice(i + 1))?.[0];
      const value = name ? this.value(name) : null;
      if (value === null) return null;
      out += value; i += 1 + name!.length;
    }
    return out;
  }

  private value(name: string): Value {
    if (/^\d+$/.test(name)) return name === "0" ? this.script : Number(name) <= this.args.length ? this.args[Number(name) - 1]! : "";
    const saved = this.vars.get(name);
    if (saved !== undefined) return Array.isArray(saved) ? saved[0] ?? null : saved;
    return name === "PWD" ? this.cwd : name === "HOME" ? this.found.home : name === "BASH_SOURCE" || name === "ZSH_SCRIPT" ? this.script : null;
  }

  private param(body: string): Value {
    const parts = /^([A-Za-z_]\w*|\d+)(\[0\])?([\s\S]*)$/.exec(body);
    if (!parts) return null;
    const [, name, , rest] = parts, value = this.value(name!);
    if (!rest) return value;
    const fallback = /^:?[-=]([\s\S]*)$/.exec(rest);
    // 이 스크립트가 정하지 않은 이름은 환경에서 올 수 있지만, 대개 비어 있어 기본값이 쓰인다.
    if (fallback) return value || this.fill(fallback[1]!.replace(/^"([^"]*)"$/, "$1"));
    if (value === null) return null;
    if (/^:\?/.test(rest)) return value;
    if (rest === "%/*") return value.includes("/") ? value.slice(0, value.lastIndexOf("/")) : value;
    if (rest === "##*/") return basename(value);
    // zsh: ${0:A:h}
    return /^:[aA]:h$/.test(rest) ? dirname(value) : null;
  }

  /** $( … ) 의 결과. 폴더를 구하는 흔한 것만 안다. */
  private output(source: string): Value {
    let cwd = this.cwd, result: Value = null, depth = 0;
    for (const item of readShell(source).items) {
      if (item === "in") { depth++; continue; }
      if (item === "out") { depth--; continue; }
      if (depth) continue;
      const words = item.words.filter((word, i) => !(ASSIGN.test(word.src) && item.words.slice(0, i).every(before => ASSIGN.test(before.src)))).flatMap(word => this.expand(word));
      const [name, ...args] = words, target = args.filter(arg => arg === null || !arg.startsWith("-"))[0];
      if (name === "cd") { if (target === null || target === undefined || cwd === null && !isAbsolute(target)) return null; cwd = resolve(cwd ?? "/", target); }
      else if (name === "pwd") result = cwd;
      else if (name === "dirname") result = target ? dirname(target) : null;
      else if (name === "basename") result = target ? basename(target) : null;
      else if (name === "realpath" || name === "readlink") result = target && (cwd !== null || isAbsolute(target)) ? resolve(cwd ?? "/", target) : null;
      else if (name === "echo") { if (args.includes(null)) return null; result = args.join(" "); }
      else if (name === "git" && args.includes("rev-parse") && args.includes("--show-toplevel")) { const at = args.indexOf("-C"), dir = at >= 0 ? args[at + 1]! : "."; result = dir !== null && cwd !== null ? gitRoot(resolve(cwd, dir)) : null; }
      else return null;
      if (item.upstream.length) return null;
    }
    return result;
  }

  // ---- 명령 하나 ----
  private assign(word: Word): void {
    const parts = ASSIGN.exec(word.src);
    if (!parts) return;
    const [whole, name, plus] = parts, raw = word.src.slice(whole.length), before = this.vars.get(name!);
    if (raw.startsWith("(")) {
      const inner = readShell(raw.slice(1, raw.endsWith(")") ? -1 : undefined)).items.filter((item): item is Command => typeof item !== "string" );
      const list = inner.flatMap(command => command.words).flatMap(one => this.expand(one));
      this.vars.set(name!, plus && Array.isArray(before) ? [...before, ...list] : list);
      return;
    }
    const value = word.dyn ? this.fill(word.text.slice(whole.length)) : word.text.slice(whole.length);
    this.vars.set(name!, plus && typeof before === "string" && value !== null ? before + value : value);
  }

  private command(item: Command, nest: number): void {
    let words = item.words;
    const start = words.findIndex(word => !ASSIGN.test(word.src));
    if (start < 0) { for (const word of words) this.assign(word); return; }
    words = words.slice(start);
    if (/^(?:export|local|readonly|declare|typeset)$/.test(words[0]!.text)) { for (const word of words.slice(1)) this.assign(word); return; }
    this.run(words.flatMap(word => this.expand(word)), item, nest);
  }

  private run(list: Value[], item: Command, nest: number): void {
    let words = list;
    for (let guard = 0; guard < 10; guard++) {
      const wrapper = words[0] ? WRAPPERS[basename(words[0])] : undefined;
      if (!wrapper) break;
      const isEnv = basename(words[0]!) === "env";
      let at = 1;
      for (; at < words.length; at++) {
        const word = words[at]!;
        if (word === null) break;
        if (wrapper.stop?.test(word)) return;
        if (word.startsWith("-")) { if (wrapper.value instanceof RegExp ? wrapper.value.test(word) : wrapper.value?.includes(word)) at++; continue; }
        if (!(isEnv && ASSIGN.test(word))) break;
      }
      words = words.slice(at + (wrapper.positional ?? 0));
    }
    const [name, ...args] = words;
    if (!name) return;
    const body = this.functions.get(name);
    if (body !== undefined) {
      if (this.calling.has(name)) return;
      const outer = this.args;
      this.calling.add(name); this.args = args;
      this.text(body, nest + 1);
      this.calling.delete(name); this.args = outer;
      return;
    }
    const base = basename(name);
    if (waits(base, args, item.loop === true)) { this.found.waits = true; return; }
    if (base === "cd" || base === "pushd") {
      const target = args.find(arg => arg === null || !arg.startsWith("-") || arg === "-");
      this.cwd = target === undefined ? this.found.home : target === null || target === "-" || this.cwd === null && !isAbsolute(target) ? null : resolve(this.cwd ?? "/", target);
      return;
    }
    if (base === "shift") { this.args = this.args.slice(Number(args[0] ?? 1) || 1); return; }
    if (base === "set") { const at = args.indexOf("--"); if (at >= 0) this.args = args.slice(at + 1); return; }
    if (base === "eval") { if (!args.includes(null)) this.text(args.join(" "), nest + 1); return; }
    if (base === "source" || base === ".") { if (args[0]) this.open(args[0], args.length > 1 ? args.slice(1) : this.args, true, true, nest); return; }
    if (SHELLS.has(base)) { this.shell(args, item, nest); return; }
    const build = judge(base, args);
    if (build) { this.found.builds.push(build); this.found.runs = build.holdMs === RUN_HOLD_MS; return; }
    const mid = judgeMid(base, args);
    if (mid) { this.found.mids.push(mid); return; }
    if (!/^(?:echo|printf|true|:|mkdir|rm|tail|head|grep|tee|cat|xcbeautify|xcpretty)$/.test(base)) this.found.other = true;
    if (PRODUCT.test(name)) { this.found.runs = this.found.builds.length > 0; return; }
    if ((name.includes("/") || /\.(?:sh|bash|zsh|command)$/.test(name)) && !/^gradlew?$/.test(base)) this.open(name, args, false, false, nest);
  }

  /** bash x.sh · sh -c '…' · bash <<EOF */
  private shell(args: Value[], item: Command, nest: number): void {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === null) return;
      if (/^[-+][A-Za-z]*[oO]$/.test(arg)) { i++; continue; }
      if (/^-[a-z]*n[a-z]*$/.test(arg)) return;
      if (/^-[a-z]*c[a-z]*$/.test(arg)) {
        const code = args[i + 1];
        if (code) new Walk(this.found, this.cwd, args.slice(i + 3), args[i + 2] ?? this.script, this.level, this.vars).text(code, nest + 1);
        return;
      }
      if (arg.startsWith("-") && arg !== "-") continue;
      if (arg !== "-") this.open(arg, args.slice(i + 1), false, true, nest);
      return;
    }
    if (item.input) new Walk(this.found, this.cwd, [], null, this.level, this.vars).text(item.input.text, nest + 1);
  }

  /** 스크립트 파일을 읽는다. sure 면 셸이 읽는 것이 분명하고, 아니면 첫 줄로 확인한다. */
  private open(name: string, args: Value[], sourced: boolean, sure: boolean, nest: number): void {
    if (this.cwd === null && !isAbsolute(name)) return;
    const path = resolve(this.cwd ?? "/", name);
    if (basename(path) === "check.sh" && basename(dirname(path)) === "scripts" && ownRepository(dirname(dirname(path)))) {
      // 이 저장소의 확인 스크립트는 단계 이름으로 안다(제 안에 이 Mac 의 잠금을 기다리는 되풀이문이 있다).
      const step = args.length ? args[0] : "all";
      if (step && CHECK_HEAVY.has(step)) { this.found.builds.push({ label: `check.sh ${step}`, holdMs: BUILD_HOLD_MS }); this.found.runs = false; }
      return;
    }
    if (this.level >= SCRIPT_LEVELS || ++this.found.scripts > SCRIPTS_MAX) return;
    const text = this.found.read(path);
    if (text === null || !sure && !/\.(?:sh|bash|zsh|command)$/.test(path) && !/^#!.*\b(?:ba|z|da|k)?sh\b/.test(text.slice(0, 200))) return;
    const inner = new Walk(this.found, this.cwd, args, path, this.level + 1, this.vars);
    inner.text(text, nest + 1);
    if (sourced) { this.cwd = inner.cwd; this.vars = inner.vars; for (const [key, value] of inner.functions) this.functions.set(key, value); }
  }
}

/** 남의 일이 끝나기를 기다리는 명령인가. 되풀이문 안의 sleep·잠금 폴더 만들기·프로세스 살피기, 그리고 잠금을 기다리는 명령. */
function waits(name: string, args: readonly Value[], loop: boolean): boolean {
  if (name === "flock" || name === "lockf") return true;
  if (!loop) return false;
  return name === "sleep" || name === "pgrep" || name === "shlock" || name === "mkdir" && !args.some(arg => /^-\w*p/.test(arg ?? "")) || name === "kill" && args.includes("-0") || name === "read" && args.some(arg => /^-\w*t/.test(arg ?? ""));
}

function ownRepository(root: string): boolean {
  try { return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown }).name === "iamceo"; } catch { return false; }
}
function gitRoot(from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) { if (existsSync(join(dir, ".git"))) return dir; if (dirname(dir) === dir) return null; }
}
/** open 자리의 괄호와 짝인 닫는 괄호. 인용부호 안은 세지 않는다. */
function closing(text: string, open: number): number {
  const a = text[open]!, b = a === "(" ? ")" : "}";
  let depth = 0, quote = "";
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") { i++; continue; }
    if (quote) { if (c === quote) quote = ""; else if (quote === '"' && c === "$" && /[({]/.test(text[i + 1] ?? "")) { const end = closing(text, i + 1); if (end < 0) return -1; i = end; } continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === a) depth++;
    else if (c === b && !--depth) return i;
  }
  return -1;
}
/** case 의 무늬. */
function matches(value: string, pattern: string): boolean {
  return new RegExp(`^${pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[\\s\\S]*").replace(/\?/g, "[\\s\\S]")}$`).test(value);
}
