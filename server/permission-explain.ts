// 0.4.0: 도구 승인 카드가 '무엇에 대한 승인인지'를 한 문장으로 말한다. AI 를 부르지 않고 도구 이름과 명령을 규칙으로 읽어 글 코드(tool.explain.*)를 만든다.
//
// 대표는 이 문장을 보고 허용한다. 그래서 실제보다 가볍게 말하지 않는다.
// - 여러 일을 하는 명령은 가장 위험한 일을 먼저 말하고 '외 n가지'를 붙인다.
// - 모르는 프로그램·다 읽지 못한 글이 있으면 그렇다고 말한다. 아는 일이 위험하지 않은 것뿐이면 아예 '명령을 실행하는 요청'이라고만 한다.
// - 변수·와일드카드가 든 경로는 이름이나 개수를 지어내지 않는다.
// - 카드가 '지우는 명령이 있다'고 하는 판정(riskyWord)과 어긋나지 않게, 문장이 그 일을 말하지 않으면 그 낱말을 덧붙인다.
// - 이름은 가리기를 거친 글에 그대로 보이는 것만 쓴다.
import { domainToUnicode } from "node:url";
import { textRef, type ServerTextCode, type ServerTextParam, type ServerTextRef } from "../shared/server-text.ts";
import type { PushApproval } from "../shared/push.ts";
import { MASK, maskSecrets, redactSecrets } from "./secret-mask.ts";
import { readShell, UNSEEN, type Command, type ShellItem, type Word } from "./shell-read.ts";

// ---- 지우는 명령 찾기(글자 모양) ----
const GIT = String.raw`git\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*`;
const DELETING = [
  new RegExp(String.raw`${GIT}(?:worktree\s+(?:remove|prune)|branch\s+(?:-\S+\s+)*(?:-[dD]\b|--delete\b)|rm\b)`),
  /(?<![\w.-])(?:rm|rmdir|unlink|shred|srm|trash)(?![\w.-])/,
  /drop\s+(?:table|database|schema)|truncate|delete|remove|rmtree|rmsync|rmdirsync|unlink|prune|purge/i,
];
/** 파일을 지운다고 부르기는 어색하지만, 하던 일을 버려 되돌리기 어려운 명령. */
const IRREVERSIBLE = new RegExp(String.raw`${GIT}(?:reset\b[^;|&\n]{0,200}?\s--hard\b|clean\b|stash\s+(?:drop|clear)\b|checkout\b[^;|&\n]{0,200}?\s--(?=\s|$))`);
/**
 * 0.3.4: 명령에서 지우는 낱말을, 없으면 되돌리기 어려운 명령을 찾는다(처음 것). 사실만 적기 위한 글자 찾기라, 스크립트 파일 안이나 풀어 쓴 명령은 모른다.
 * 넉넉하게 잡는다: 지우지 않는데 있다고 말하는 것이 그 반대보다 낫다.
 */
export function riskyWord(command: string): { word: string; undo: boolean } | null {
  const word = (found: RegExpExecArray) => found[0].replace(/\s+/g, " ").slice(0, 60);
  for (const pattern of DELETING) { const found = pattern.exec(command); if (found) return { word: word(found), undo: false }; }
  const found = IRREVERSIBLE.exec(command);
  return found ? { word: word(found), undo: true } : null;
}
export function deletingWord(command: string): string | null { return riskyWord(command)?.word ?? null; }

const show = (text: string, chars: RegExp) => text.replace(/\r\n/g, "\n").replace(chars, char => `<U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
const UNSEEN_CHARS = new RegExp(`[${UNSEEN}]`, "g");
/** 보이지 않거나 빈칸처럼 보이거나 글 순서를 뒤집는 글자를 눈에 보이게 바꾼다: 대표가 읽는 명령·이름과 실제가 달라 보이지 않게. 줄바꿈과 탭은 둔다. */
export function visible(text: string): string { return show(text, UNSEEN_CHARS); }
/** 화면과 사람이 쓴 글에 쓴다. 터미널이 꾸밈으로 그리는 빈칸 글자(U+00A0 등)는 그대로 둔다. */
export function visibleText(text: string): string { return show(text, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g); }
export function homeShort(path: string): string {
  const home = process.env.HOME;
  return home && home.length > 1 && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

// ---- 하는 일의 갈래 ----
type Kind = Extract<ServerTextCode, `tool.explain.${string}`> extends `tool.explain.${infer K}` ? K : never;
/**
 * [위험한 차례, 지우는 일(delete)·되돌리기 어려운 일(undo), 알림에 쓸 큰 갈래]. 차례가 60 아래면 모르는 명령이 섞였을 때 앞세우지 않는다.
 * 표에 없는 코드(이름이 든 꼴)는 아래 say 가 고른다.
 */
const KINDS = {
  disk: [100, "delete", "delete"], remote_script: [97, null, "run"], delete: [95, "delete", "delete"], db_delete: [94, "delete", "delete"], service_delete: [93, "delete", "delete"],
  sync_delete: [92, "delete", "delete"], delete_found: [91, "delete", "delete"], git_clean: [90, "delete", "delete"], git_worktree_remove: [89, "delete", "delete"],
  git_reset_to: [88, "undo", "delete"], git_reset: [88, "undo", "delete"], git_discard: [87, "undo", "delete"], git_push_force: [86, "undo", "delete"], git_remote_delete: [85, "delete", "delete"], empty: [84, "delete", "delete"],
  git_stash_drop: [83, "undo", "delete"], git_ref_delete: [82, "delete", "delete"], git_history: [81, "undo", "git"], system_delete: [80.5, "delete", "delete"], keychain: [80, null, "system"], power: [79, null, "system"], system: [78, null, "system"],
  publish: [76, null, "publish"], github_merge: [75, null, "publish"], package_remove: [74, "delete", "delete"], cloud_change: [73, null, "publish"], ssh: [72, null, "send"], send: [71, null, "send"], copy_remote: [70, null, "send"],
  git_push: [69, null, "push"], github_change: [68, null, "publish"], db: [67, null, "run"], db_change: [66, null, "run"], permission: [64, null, "system"], service: [63, null, "system"], kill: [62, null, "system"],
  run_code: [58, null, "run"], run_fetched: [57, null, "run"], container: [56, null, "run"], install: [55, null, "install"], run_script: [54, null, "run"], git_checkout: [52, null, "git"], move: [50, null, "edit"], edit: [49, null, "edit"], write: [48, null, "edit"],
  git_config: [47, null, "git"], git_commit: [46, null, "git"], git_change: [45, null, "git"], copy: [44, null, "edit"], archive: [43, null, "edit"], link: [42, null, "edit"], download: [40, null, "get"], git_get: [39, null, "get"],
  test: [35, null, "run"], build: [34, null, "run"], open: [30, null, "run"], mkdir: [28, null, "edit"], touch: [27, null, "edit"], code_check: [25, null, "run"], get: [22, null, "get"], db_read: [20, null, "read"], cloud_look: [15, null, "read"], github_look: [14, null, "read"],
  read: [12, null, "read"], search: [10, null, "read"], git_look: [9, null, "read"], info: [8, null, "read"], wait: [2, null, "run"], print: [1, null, "run"],
} as const satisfies Partial<Record<Kind, readonly [number, "delete" | "undo" | null, PushApproval]>>;
type Doing = keyof typeof KINDS;
/** 이 아래의 일은 '외 n가지'에 세지 않는다. */
const TRIVIAL = 5;
/** 모르는 명령이 섞였을 때 앞세울 만큼 분명히 알릴 일. */
const NOTABLE = 60;

interface Act {
  kind: Doing;
  /** 대상 낱말. null 은 무엇인지 모르는 대상(변수 폴더, xargs 로 받는 것). */
  names: (Word | null)[];
  /** 대상이 있는 폴더(앞의 cd). "" 는 처음 폴더, null 은 모름. */
  dir: string | null;
  /** 폴더째 지운다(rm -r), 폴더다(rmdir). */
  tree?: boolean; folder?: boolean;
  /** 주소·이름처럼 이미 만든 값. */
  label?: string | null;
  /** label 이 명령에 적힌 그대로의 글. 가린 글에 이 글이 보이지 않으면 label 을 말하지 않는다. */
  raw?: string;
  /** 안에서 무엇을 하는지 모른다. look 은 무엇을 하는지는 알지만 대상이 변수라 가벼운 일로만 말할 수 없는 것. */
  hidden?: "script" | "code" | "look";
  /** 다른 컴퓨터에서 하는 일. */
  remote?: boolean;
  /** 셸이나 로그인이 읽는 자리에 놓는다. 옮기기·복사보다 앞세운다. */
  startup?: true;
  /** 카드의 '지우는 명령' 줄에 적을 낱말. */
  word: string;
}

export interface ExplainContext {
  cwd?: string | null;
  /** 명령의 뒷부분을 받지 못했다. */
  cut?: boolean;
  /** 화면에서 비밀로 보여 가린 글 조각. 이 조각이 든 이름은 말하지 않는다. */
  secrets?: readonly string[];
}
export interface Explanation {
  ref: ServerTextRef;
  /** 읽은 일 가운데 지우는 일이나 되돌리기 어려운 일이 있으면 그 명령. 카드의 '지우는 명령' 줄을 문장에 맞추는 데 쓴다. */
  risk: { word: string; undo: boolean } | null;
}

// ---- 이름 ----
const MAX_NAME = 40;
function shorten(path: string): string {
  const chars = Array.from(path);
  if (chars.length <= MAX_NAME) return path;
  const parts = path.split("/").filter(Boolean), last = parts.at(-1) ?? path;
  if (Array.from(last).length > MAX_NAME - 4) return `…${Array.from(last).slice(-(MAX_NAME - 4)).join("")}`;
  // 폴더 밖(/, ~, ..)인지는 줄여도 보이게 둔다.
  const head = path.startsWith("/") ? "/" : /^(?:~|\.\.)\//.test(path) ? `${parts[0]}/` : "";
  let tail = last;
  for (let i = parts.length - 2; i > 0 && Array.from(tail).length + parts[i]!.length < MAX_NAME - 6; i--) tail = `${parts[i]}/${tail}`;
  return `${head}…/${tail}`;
}
/** 이름이 문장의 일부로 읽히지 않게, 보통 파일 이름에 없는 글자가 있으면 따옴표로 감싼다. */
function quoted(name: string): string {
  const flat = visible(name).replace(/\s+/g, " ").trim();
  return /^[\p{L}\p{N}\p{M}_.\-/~@+=%*?[\]{}…,#]+$/u.test(flat) ? flat : `'${flat.replace(/['‘’]/g, "’")}'`;
}
const hide = (text: string, secrets: readonly string[] = []) => secrets.reduce((out, piece) => piece ? out.replaceAll(piece, MASK) : out, text);
class Namer {
  private readonly shown: string;
  /** shown 에서 화면이 가린 조각도 뺀 글. */
  private readonly bare: string;
  /** partial: 글을 끝까지 읽지 못했다. 이름이 잘렸을 수 있어 말하지 않는다. */
  constructor(text: string, private readonly cwd: string | null, private readonly partial = false, private readonly secrets: readonly string[] = []) { this.shown = maskSecrets(visible(text)).text; this.bare = hide(this.shown, secrets); }
  /** 가린 글에 그대로 보이는 낱말만 이름으로 쓴다. */
  safe(word: Word): boolean { const src = visible(word.src); return this.shown.includes(src) && !this.secrets.some(piece => piece && word.text.includes(piece)) && maskSecrets(src).masked === 0 && maskSecrets(visible(word.text)).masked === 0; }
  /** 호스트 이름. 비밀로 보여 가린 부분이 들어 있으면 null. */
  site(site: Pick<Act, "label" | "raw">): string | null { return site.label && site.raw && this.bare.includes(visible(site.raw)) && maskSecrets(site.label).masked === 0 ? site.label : null; }
  path(path: string, dir: string | null): string {
    let full = path;
    if (dir && !/^[/~]/.test(path)) full = `${dir.replace(/\/$/, "")}/${path.replace(/^\.\//, "")}`;
    if (this.cwd && this.cwd !== "/" && full.startsWith(`${this.cwd}/`)) full = full.slice(this.cwd.length + 1);
    full = homeShort(full).replace(/^\.\/(?=.)/, "").replace(/(?<=.)\/+$/, "").replace(/\/{2,}/g, "/");
    return quoted(shorten(full));
  }
  /** 이름을 말할 수 없으면 null. 와일드카드가 든 것은 pattern 일 때만 준다. */
  name(word: Word | null, dir: string | null, pattern = false): string | null {
    if (this.partial || !word || word.dyn || word.glob !== pattern || !word.text.trim() || !this.safe(word)) return null;
    return this.path(word.text, dir);
  }
}
type Site = { label: string; raw: string };
/** 주소의 호스트. 주소가 아니거나 호스트에 변수가 있으면 null. */
function hostOf(text: string): Site | null {
  const bare = /^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(text) || /^localhost(?::\d+)?(?:\/|$)/i.test(text);
  if (!/^https?:\/\//i.test(text) && !bare) return null;
  if (/^(?:https?:\/\/)?[^/?#]*[$`]/i.test(text)) return null;
  // 역슬래시·빈칸이 든 주소는 프로그램마다 호스트를 다르게 읽는다.
  if (/^(?:https?:\/\/)?[^/?#]*[\\\s]/i.test(text)) return null;
  try {
    const { hostname } = new URL(bare ? `https://${text}` : text);
    // 비슷한 글자로 속이는 주소는 xn-- 꼴 그대로 보인다. 한글 주소만 풀어 보인다.
    const plain = domainToUnicode(hostname), label = shorten(/^[\x20-\x7e가-힣]+$/.test(plain) ? plain : hostname);
    const raw = /^(?:https?:\/\/)?(?:[^/?#]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(text)?.[1] ?? "";
    return label && raw ? { label, raw } : null;
  } catch { return null; }
}
/** 주소에 든 변수나 다른 명령의 결과는 밖으로 나간다. 변수로 시작해 어디로 가는지 모르면 look. */
function carries(word: Word): "send" | "look" | null {
  if (word.inner.length) return "send";
  if (!word.dyn || /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::[^/?#@]*)?(?:[/?#]|$)/i.test(word.text)) return null;
  return /^\$/.test(word.text) ? "look" : "send";
}
/** git 의 원격 주소처럼 주소 모양일 때만 본다. 사용자 이름·토큰 자리(…@)의 변수는 로그인이라 빼고 본다. */
function remoteCarries(word: Word): "send" | "look" | null {
  const url = /^[\w+.-]+:\/\/(?:[^/?#]*@)?([\s\S]*)$/.exec(word.text)?.[1] ?? /^[^/\s$]+:([\s\S]*)$/.exec(word.text)?.[1];
  if (url !== undefined) return word.dyn && /[$`]/.test(url) ? "send" : null;
  return word.inner.length ? "look" : null;
}

// ---- 명령 읽기 ----
const BIN = /^(?:(?:\/usr)?(?:\/local)?\/s?bin|\/opt\/homebrew\/(?:s?bin|opt\/(?!\.{1,2}\/)[^/]+\/(?:libexec\/)?(?:gnu)?bin))\/[^/]+$/;
const list = (text: string) => new Set(text.split(" "));
/** 옆으로 새지 않는, 아무 일도 하지 않는 것(셸 안의 설정·흐름). */
const QUIET = list(": true false test [ [[ exit return break continue shift set unset setopt unsetopt shopt local declare typeset readonly integer float read hash wait disown jobs bg fg pbcopy mktemp umask ulimit getopts let clear tput stty");
/** 받은 이름의 변수에 값을 넣는 것. */
const ASSIGNS = list("local declare typeset readonly integer float read getopts export");
/** 셈하면서 글 안의 $( ) 를 실행하는 것(인용부호로 감싸도). */
const COUNTS = list("test [ [[ let integer float local declare typeset readonly shift return exit");
/** 뒤의 명령을 읽는 방법을 바꾸지 않는 셸 설정. */
const SHELL_OPTION = /^(?:no)?(?:errexit|nounset|xtrace|verbose|pipefail|nomatch|nullglob|extendedglob|extglob|globstar|dotglob|globdots|localoptions|failglob|nocaseglob|monitor|noglob|glob|clobber|errtrace|errreturn|allexport)$/;
function plainOptions(name: string, args: Word[]): boolean {
  if (args.some(arg => arg.dyn) && name !== "set") return false;
  if (name !== "set") return args.every(arg => /^-[suqpo]+$/.test(arg.text) || SHELL_OPTION.test(arg.text.toLowerCase().replaceAll("_", "")));
  for (let i = 0; i < args.length; i++) {
    const text = args[i]!.text;
    if (text === "--" || !/^[-+]./.test(text)) return true;
    if (!/^[-+][abefhmnuvxCEHPTo]+$/.test(text)) return false;
    if (text.includes("o") && args[i + 1] && !SHELL_OPTION.test(args[++i]!.text.toLowerCase().replaceAll("_", ""))) return false;
  }
  return true;
}
const INFO = list("pwd which type whereis whoami id groups uname hostname date cal ps top htop lsof printenv df uptime sw_vers vm_stat ifconfig netstat ping dig nslookup host locale arch_info nproc free w who last getconf man tldr system_profiler ioreg iostat nettop");
const READS = list("cat bat less more head tail wc nl od hexdump strings file stat md5 md5sum shasum sha1sum sha256sum cksum diff cmp comm jq sort uniq cut tr paste column fold rev tac look ls tree du eza exa realpath readlink basename dirname pbpaste base64 xxd iconv expand unexpand seq mdls otool nm lipo");
/** 첫 인자가 파일이 아니라 규칙인 것. */
const PATTERN_FIRST = list("jq cut tr");
/** 값을 따로 받는 옵션(이름으로 읽지 않는다). */
const READ_VALUES: Record<string, string> = { head: "n c", tail: "n c", cut: "d f c b", sort: "k t S T o key field-separator buffer-size temporary-directory output", jq: "arg argjson indent", column: "t s c", ls: "", tree: "L I P", du: "d", diff: "U C", stat: "f c", xxd: "l s c", fold: "w", nl: "w b" };
const SHELLS = list("sh bash zsh dash ksh fish tcsh csh");
const CODE = /^(?:python[\d.]*|pypy3?|node|deno|ruby|perl|php|osascript|rscript|lua|swift|tclsh)$/;
/** 값이 프로그램을 고르거나 다른 프로그램을 돌리게 하는 변수. */
const BAD_ENV = /^(?:LD_\w+|DYLD_\w+|IFS|BASH_ENV|ENV|ZDOTDIR|PROMPT\w*|PS[0-4]|SHELL|GIT_(?:SSH\w*|EXTERNAL_DIFF|CONFIG\w*|EXEC_PATH|PROXY_COMMAND|TEMPLATE_DIR)|\w*(?:PAGER|EDITOR|ASKPASS|BROWSER)|VISUAL|LESS|LESSOPEN|LESSCLOSE|LESSKEY\w*|MORE|MANOPT|NODE_(?:OPTIONS|PATH)|PYTHON(?:STARTUP|PATH|HOME)|PERL5(?:LIB|OPT)|RUBY(?:OPT|LIB)|TAR_OPTIONS|MAKEFLAGS|JAVA_TOOL_OPTIONS|RUSTC\w*|CURL_HOME|WGETRC|RIPGREP_CONFIG_PATH|XDG_CONFIG_HOME|HOME)$/;
/** 셸이 명령 이름을 찾는 표. zsh 는 소문자 path·functions[이름] 같은 대입으로 명령을 바꿔치기할 수 있다. */
const COMMAND_TABLE = /^(?:f?path|FPATH|module_path|(?:dis_)?(?:functions|[gs]?aliases|builtins)|commands|options|\w+_functions|BASH_ALIASES|BASH_CMDS)$/;
/** 이 대입(이름=값)이 뒤에 오는 명령을 다른 것으로 바꿀 수 있는가. */
function tampers(text: string): boolean {
  const [, name = "", value = ""] = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=([\s\S]*)$/.exec(text) ?? [];
  if (name === "PATH") return !value.split(":").every(part => PATH_SAFE.test(part) && !part.includes(".."));
  if (/(?:PAGER|EDITOR|VISUAL)$/.test(name) && /^(?:|cat|less|more|true|:|vi|vim|nano)$/.test(value)) return false;
  return BAD_ENV.test(name) || COMMAND_TABLE.test(name) || /^(?:PATH|path|functions|aliases|commands)$/.test(value);
}
/** 변수 이름을 받는 명령(read·declare 등)의 인자가 그런 변수를 바꾸는가. 이름이 무엇일지 모르면 그렇다고 본다. */
function rebinds(arg: Word): boolean {
  const name = arg.text.split("=")[0]!;
  return /[$`]/.test(name) || (arg.text.includes("=") ? tampers(arg.text) : name === "PATH" || BAD_ENV.test(name) || COMMAND_TABLE.test(name));
}
/** 다른 프로그램을 돌리게 하는 옵션으로 보이는 긴 이름. 보기만 하는 프로그램에 붙으면 보는 일이라고만 말하지 않는다. */
const RUNS_OPTION = /^--(?:[\w-]*-)?(?:exec|execute|command|cmd|program|prog|pager|askpass|shell|hook|plugin|editor|eval|pre)(?:[-=]|$)/;
const PATH_SAFE = /^(?:\$\{?PATH\}?|\/(?:usr|opt\/homebrew|bin|sbin)(?:\/[\w./@-]*)?|(?:~|\$\{?HOME\}?|\/Users\/[\w.-]+)\/\.(?:bun|cargo|local|nvm|deno|volta|pyenv|rbenv|asdf)\/[\w./-]*)$/;
const ASSIGN = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

interface Args { flags: string[]; rest: Word[]; values: Map<string, Word>; /** 값을 받은 옵션 모두(같은 옵션을 여러 번 쓴 것도). */ pairs: [string, Word][]; dyn: boolean }
/** 옵션과 나머지를 나눈다. takes: 값을 따로 받는 옵션 이름(- 를 뺀 것). 짧은 옵션 묶음(-rf)은 글자마다 나눈다. */
function split(args: Word[], takes = "", whole = false): Args {
  const need = list(takes), out: Args = { flags: [], rest: [], values: new Map(), pairs: [], dyn: args.some(arg => arg.dyn) };
  const give = (name: string, word: Word) => { out.values.set(name, word); out.pairs.push([name, word]); };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!, text = arg.text;
    if (text === "--") { out.rest.push(...args.slice(i + 1)); break; }
    if (!text.startsWith("-") || text === "-") { out.rest.push(arg); continue; }
    const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(text);
    if (long || whole) {
      const name = long?.[1] ?? text.slice(1);
      out.flags.push(name);
      if (long?.[2] !== undefined) give(name, { ...arg, text: long[2] }); else if (need.has(name) && args[i + 1]) give(name, args[++i]!);
      continue;
    }
    for (let at = 1; at < text.length; at++) {
      const letter = text[at]!;
      out.flags.push(letter);
      if (!need.has(letter)) continue;
      const value = text.slice(at + 1);
      if (value) give(letter, { ...arg, text: value.replace(/^=/, "") }); else if (args[i + 1]) give(letter, args[++i]!);
      break;
    }
  }
  return out;
}
const has = (args: Args, ...names: string[]) => names.some(name => args.flags.includes(name));

class Reading {
  readonly acts: Act[] = [];
  /** 모르는 프로그램이나 읽지 못한 부분이 있다. */
  unknown = false;
  /** 모르는 프로그램의 이름. vague: 그 밖에도 읽지 못한 부분이 있다. */
  readonly strangers = new Set<Word>();
  vague = false;
  private remote = false;
  admin = false;
  /** 지금 폴더: "" 는 처음 폴더, null 은 모름. */
  private dir: string | null = "";
  private readonly downloads = new Set<string>();

  run(text: string, depth = 0): void {
    if (depth > 6) { this.unknown = true; return; }
    const { items, unsure, odd } = readShell(text);
    // 셈하는 자리에서는 변수에 글로 담아 둔 $( ) 도 실행된다. 그런 값을 담은 변수가 셈에 다시 나오면 모르는 명령이다.
    for (const item of items) if (typeof item !== "string") for (const word of item.words) {
      if (word.dyn || !ASSIGN.test(word.src) || !/\$\(|`/.test(word.text)) continue;
      const variable = /^\w+/.exec(word.src)![0];
      if (/\(\(|\$\[|\[\[|\blet\b/.test(text) && text.split(new RegExp(`\\b${variable}\\b`)).length > 2) this.unknown = true;
    }
    if (odd) this.unknown = true;
    if (unsure) this.unknown = this.vague = true;
    this.items(items, depth);
  }
  private items(items: ShellItem[], depth: number): void {
    const dirs: (string | null)[] = [];
    for (const item of items) {
      if (item === "in") dirs.push(this.dir); else if (item === "out") this.dir = dirs.length ? dirs.pop()! : this.dir; else this.command(item, depth);
    }
  }
  private add(kind: Doing, word: string, more: Partial<Act> = {}): void {
    // 디스크 장치에 쓰면 디스크를 덮어쓰는 것이다.
    if (/^(?:write|edit|copy|move)$/.test(kind) && more.names?.some(name => /^\/dev\/(?:r?disk|sd|hd|nvme|mapper|dm-)/.test(name?.text ?? ""))) kind = "disk";
    this.acts.push({ kind, word, names: [], dir: this.dir, ...(this.remote ? { remote: true } : {}), ...more });
  }

  private command(command: Command, depth: number): void {
    for (const { op, target } of command.redirects) {
      const text = target.text, net = /^\/dev\/(?:tcp|udp)\/([^/]+)/.exec(text);
      // bash 에서 /dev/tcp/호스트/포트 는 파일이 아니라 네트워크 연결이다.
      if (net) { this.add(op === "<" ? "get" : "send", `${op} /dev/tcp`, target.dyn ? {} : hostOf(net[1]!) ?? {}); continue; }
      if (op === "<") continue;
      if (/^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/.test(text)) continue;
      if (/^\/dev\//.test(text)) { this.add("disk", `> ${text}`); continue; }
      this.downloads.add(text);
      this.add(op === ">>" || op === "&>>" ? "edit" : "write", op, { names: [target] });
    }
    let words = command.words;
    while (words[0] && ASSIGN.test(words[0].src)) {
      if (tampers(words[0].text)) this.unknown = true;
      words = words.slice(1);
    }
    if (words.length) this.program(words, command, depth, false);
  }

  /** piped: 대상을 다른 명령에서 받는다(xargs, find -exec). 무엇인지 모른다. */
  private program(words: Word[], command: Command, depth: number, piped: boolean): void {
    const head = words[0]!, args = words.slice(1);
    if (head.dyn || head.glob && !/^\[\[?$/.test(head.text) || !head.text) { this.unknown = true; return; }
    let name = head.text;
    if (name.includes("/")) {
      // 아는 자리가 아닌 프로그램은 이름이 같아도 다른 것일 수 있다.
      if (!BIN.test(name)) { this.script(head, name); return; }
      name = name.slice(name.lastIndexOf("/") + 1);
    }
    // macOS 의 파일 이름은 대소문자를 가리지 않는다(RM 도 rm 이다).
    name = name.toLowerCase();
    const again = (rest: Word[]) => { if (rest.length) this.program(rest, command, depth, piped); else this.unknown = true; };
    const targets = (rest: Word[]): (Word | null)[] => piped ? [...rest, null] : rest;
    const files = (kind: Doing, rest: Word[], more: Partial<Act> = {}) => { if (rest.length || piped) this.add(kind, name, { names: targets(rest), ...more }); else this.unknown = true; };

    // 뒤의 명령을 그대로 돌리는 것.
    const wrapped = this.unwrap(name, args);
    if (wrapped) {
      if (wrapped === "unknown") { this.unknown = true; return; }
      if (name === "env" && !wrapped.length) { this.add("info", name); return; }
      again(wrapped); return;
    }
    if (name === "xargs") {
      const rest = afterOptions(args, "n P I L s J R E d a max-args max-procs replace delimiter arg-file");
      if (rest.length) this.program(rest, command, depth, true);
      return;
    }
    if (SHELLS.has(name)) { this.shell(name, args, command, depth, piped); return; }
    if (name === "eval") { if (this.fetched(args, command)) return; if (args.some(arg => arg.dyn)) this.unknown = true; this.run(args.map(arg => arg.text).join(" "), depth + 1); return; }
    if (name === "trap") {
      // -l·-p 는 보기만, - 는 되돌리기다. 그 밖의 첫 글은 나중에 실행되는 명령이다.
      if (/^-(?:[lp]+)?$/.test(args[0]?.text ?? "-")) return;
      const code = args[0]!.text === "--" ? args[1] : args[0]!;
      if (!code || code.text.startsWith("-") && code.text !== "-") this.unknown = true; else if (code.text !== "-") this.run(code.text, depth + 1);
      return;
    }
    if (name === "source" || name === ".") { if (this.fetched(args, command)) return; if (args[0] && !args[0].dyn) this.script(args[0], args[0].text); else this.add("run_script", name, { hidden: "script" }); return; }
    if (name === "alias" || name === "enable" || name === "autoload" || name === "zmodload" || name === "bindkey") { this.unknown = true; return; }
    if (name === "export") { if (args.some(arg => arg.text.includes("=") || arg.dyn ? rebinds(arg) : false)) this.unknown = true; return; }
    if (name === "cd" || name === "pushd" || name === "popd") { this.move(name, args); return; }
    if (CODE.test(name) && name !== "swift") { this.interpreter(name, args, command, piped); return; }

    if (QUIET.has(name)) {
      if (ASSIGNS.has(name) && args.some(rebinds) || COUNTS.has(name) && args.some(arg => !arg.dyn && /\$\(|`/.test(arg.text))) this.unknown = true;
      // hash 이름=경로·hash -p 경로 이름 은 그 이름의 명령을 바꿔치기한다.
      if (name === "hash" && args.some(arg => arg.dyn || arg.text.includes("=") || /^-\w*p/.test(arg.text))) this.unknown = true;
      if (/^(?:set|setopt|unsetopt|shopt)$/.test(name) && !plainOptions(name, args)) this.unknown = true;
      return;
    }
    if (name === "echo" || name === "print" || name === "printf" || name === "say") {
      const at = args.findIndex(arg => /^-\w*v/.test(arg.text));
      // printf -v 는 변수에 쓰고, zsh 의 print -P 는 글 안의 $( ) 를 실행한다. 숫자로 셈하는 printf 도 그렇다.
      if (/^print/.test(name) && at === 0 && [args[0]!.text.replace(/^-\w*?v/, ""), args[1]?.text ?? ""].some(text => rebinds({ ...args[0]!, text }))) this.unknown = true;
      if (name === "print" && args.some(arg => /^-\w*[Pz]/.test(arg.text)) || name === "printf" && args.some(arg => !arg.dyn && /\[[^\]]*(?:\$\(|`)/.test(arg.text))) this.unknown = true;
      this.add("print", name); return;
    }
    if (name === "sleep") { this.add("wait", name); return; }
    if (/^(?:dig|host|nslookup|ping)$/.test(name) && args.some(arg => arg.dyn)) {
      // 찾는 이름에 넣은 값은 그 이름을 다루는 서버로 나간다.
      this.add(args.some(arg => arg.inner.length || arg.dyn && !/^\$\{?\w+\}?$/.test(arg.text)) ? "send" : "info", name, { hidden: "look" }); return;
    }
    if (INFO.has(name)) {
      if (args.some(arg => RUNS_OPTION.test(arg.text)) || name === "man" && args.some(arg => /^-\w*[PHC]/.test(arg.text))) this.unknown = true;
      this.add(name === "ifconfig" && args.length > 1 || name === "hostname" && args.some(arg => !arg.text.startsWith("-")) || name === "date" && args.some(arg => /^(?:-u?s$|--set|\d)/.test(arg.text)) && !args.some(arg => /^-\w*[jrvdf]/.test(arg.text)) ? "system" : "info", name); return;
    }
    if (READS.has(name)) { this.reads(name, args, piped); return; }
    const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : /^(?:mkfs|newfs)[._]/.test(name) ? HANDLERS.mkfs : undefined;
    if (handler) { handler({ name, args, files, add: (kind, more) => this.add(kind, name, more), unknown: () => { this.unknown = true; }, again, targets, command, piped,
      nested: (rest, given) => { if (rest.length) this.program(rest, command, depth, given); else this.unknown = true; }, text: value => this.run(value, depth + 1), away: value => {
        const { dir, remote } = this;
        this.dir = null; this.remote = true; this.run(value, depth + 1); this.dir = dir; this.remote = remote;
      }, downloads: this.downloads }); return; }
    this.unknown = true; this.strangers.add(head);
  }

  /** 뒤의 명령을 돌리는 프로그램이면 그 명령. */
  private unwrap(name: string, args: Word[]): Word[] | "unknown" | null {
    switch (name) {
      case "sudo": case "doas": {
        this.admin = true;
        if (args.some(arg => /^-(?:\w*[is]\w*|-login|-shell)$/.test(arg.text) && args.indexOf(arg) === 0) && args.length === 1) return "unknown";
        let rest = afterOptions(args, "u g h p C r t T U D user group prompt host");
        while (rest[0] && ASSIGN.test(rest[0].src)) { if (tampers(rest[0].text)) this.unknown = true; rest = rest.slice(1); }
        return rest.length ? rest : "unknown";
      }
      case "env": {
        let rest = afterOptions(args, "u C P unset chdir");
        // -S 는 글 하나를 여러 낱말로 나누어 돌리고, -P 는 프로그램을 찾는 자리를 바꾼다.
        if (args.slice(0, args.length - rest.length).some(arg => /^(?:-\w*[SP]|--s)/.test(arg.text))) return "unknown";
        while (rest[0] && ASSIGN.test(rest[0].src)) { if (tampers(rest[0].text)) this.unknown = true; rest = rest.slice(1); }
        return rest;
      }
      case "command": case "builtin": if (args[0] && /^-[vV]$/.test(args[0].text)) { this.add("info", name); return [{ text: ":", src: ":", dyn: false, glob: false, quoted: false, inner: [] }]; } return afterOptions(args, "");
      case "exec": return args.length ? afterOptions(args, "a") : [{ text: ":", src: ":", dyn: false, glob: false, quoted: false, inner: [] }];
      case "nohup": case "noglob": case "nocorrect": case "time": case "setsid": case "stdbuf": case "arch": case "unbuffer": return afterOptions(args, "o f i e d");
      case "nice": case "ionice": return afterOptions(args, "n c p adjustment");
      case "caffeinate": { const rest = afterOptions(args, "t w"); return rest.length ? rest : "unknown"; }
      case "timeout": case "gtimeout": return afterOptions(args, "s k signal kill-after").slice(1);
      case "xcrun": return /^(?:simctl|altool|notarytool|stapler|devicectl)$/.test(args.find(arg => !arg.text.startsWith("-"))?.text ?? "") ? null : afterOptions(args, "sdk toolchain");
      case "uv": case "poetry": case "pipenv": case "bundle": case "conda": case "rye": case "hatch": case "mise": {
        const at = args.findIndex(arg => !arg.text.startsWith("-"));
        return args[at]?.text === "run" || name === "bundle" && args[at]?.text === "exec" || name === "mise" && args[at]?.text === "exec" ? afterOptions(args.slice(at + 1), name === "uv" ? "p with with-requirements with-editable python group extra env-file directory project index default-index" : "n p with python group extra name prefix") : null;
      }
      default: return null;
    }
  }

  private move(name: string, args: Word[]): void {
    const to = split(args).rest[0];
    if (name === "popd" || to?.text === "-" || to && (to.dyn || to.glob)) { this.dir = null; return; }
    if (!to) { this.dir = "~"; return; }
    if (/^[/~]/.test(to.text)) this.dir = to.text; else if (this.dir !== null && to.text !== ".") this.dir = this.dir ? `${this.dir.replace(/\/$/, "")}/${to.text}` : to.text;
  }
  private script(word: Word, path: string): void {
    // 앞에서 내려받은 파일이면 인터넷에서 받은 것을 바로 돌리는 것이다.
    if (this.downloads.has(path) || this.downloads.has(path.replace(/^\.\//, ""))) { if (this.acts.some(act => act.kind === "download" || act.kind === "get")) { this.add("remote_script", path); return; } }
    this.add("run_script", path, { names: [word], hidden: "script" });
  }
  /** 인터넷에서 받은 것을 실행하는가. */
  private fetched(args: Word[], command: Command): boolean {
    const from = [...args.flatMap(arg => arg.inner), ...command.upstream, ...command.redirects.flatMap(one => one.target.inner)].find(fetches);
    if (!from) return false;
    this.add("remote_script", "curl", from.words.map(word => hostOf(word.text)).find(Boolean) ?? {});
    return true;
  }
  /** 앞의 명령이 흘려보내는 글. echo·printf 의 글이나 히어독만 안다. */
  private fed(command: Command): { text: string; dyn: boolean } | null {
    if (command.input) return command.input;
    const from = command.upstream.length === 1 ? command.upstream[0]! : null, head = from?.words[0]?.text;
    if (head === "cat" && from!.words.length === 1) return from!.input;
    if (head !== "echo" && head !== "printf") return null;
    const words = from!.words.slice(1).filter(word => !/^-[neE]+$/.test(word.text));
    return { text: words.map(word => word.text).join(" ").replace(/\\n/g, "\n"), dyn: words.some(word => word.dyn || word.text.includes("\\")) };
  }
  private shell(name: string, args: Word[], command: Command, depth: number, piped: boolean): void {
    if (this.fetched(args, command)) return;
    // 스크립트나 -c 의 글보다 앞에 적힌 것만 셸의 옵션이다. 그 뒤는 스크립트가 받는 인자다.
    let i = 0, given = args;
    for (; i < args.length && /^[-+]./.test(args[i]!.text); i++) {
      const text = args[i]!.text;
      if (text === "--") break;
      if (/^--(?:rcfile|init-file|init-command)/.test(text) || name === "fish" && /^-C/.test(text)) this.unknown = true;
      if (/^[-+]\w*[oO]\w*$/.test(text) || /^--(?:rcfile|init-file|init-command)$/.test(text)) i++;
    }
    given = args.slice(0, i);
    if (/^--?$/.test(args[i]?.text ?? "")) i++;
    const on = (letter: string) => given.some(arg => new RegExp(`^-\\w*${letter}\\w*$`).test(arg.text)), file = args[i];
    if (on("c")) {
      if (!file) { this.unknown = true; return; }
      if (file.dyn || piped) this.unknown = true;
      this.run(file.text, depth + 1); return;
    }
    if (file && !on("s")) {
      if (on("n")) this.add("code_check", name); else if (file.dyn || file.glob) this.add("run_script", name, { hidden: "script" }); else this.script(file, file.text);
      return;
    }
    if (args[0]?.text === "--version") { this.add("info", name); return; }
    // `sh < 파일` 은 그 파일을 실행한다.
    const from = command.redirects.filter(one => one.op === "<").at(-1)?.target;
    if (from) { if (from.dyn || from.glob) this.add("run_script", name, { hidden: "script" }); else this.script(from, from.text); return; }
    const text = this.fed(command);
    if (!text) { this.add("run_code", name, { hidden: "code" }); return; }
    if (text.dyn) this.unknown = true;
    this.run(text.text, depth + 1);
  }
  private interpreter(name: string, args: Word[], command: Command, piped: boolean): void {
    if (args.length === 1 && /^(?:-v|-V|--version|--help|-h)$/.test(args[0]!.text)) { this.add("info", name); return; }
    if (this.fetched(args.filter(arg => /^[<$`]/.test(arg.text)), command)) return;
    if (name === "deno") { const sub = args[0]?.text; if (sub === "test") { this.add("test", name); return; } if (sub === "lint" || sub === "check") { this.add("code_check", name); return; } if (sub === "run") args = args.slice(1); else if (sub && !/[./]/.test(sub)) { this.unknown = true; return; } }
    if (name === "node") {
      // 먼저 불러오는 모듈(--import tsx)을 따로 모은다. 검사만 하는 때에도 실행된다.
      const loads: Word[] = [], given: Word[] = [];
      let i = 0;
      for (; i < args.length && /^-./.test(args[i]!.text); i++) {
        const load = /^(?:-r|--require|--import|--loader|--experimental-loader)(?:=(.*))?$/s.exec(args[i]!.text);
        if (!load) given.push(args[i]!); else if (load[1] !== undefined) loads.push({ ...args[i]!, text: load[1] }); else if (args[++i]) loads.push(args[i]!);
      }
      args = [...given, ...args.slice(i)];
      const check = given.some(arg => /^(?:-c|--check)$/.test(arg.text));
      for (const load of loads) {
        if (load.dyn || /^[a-z]+:(?!\/\/)/i.test(load.text) && !load.text.startsWith("node:")) this.add("run_code", name, { hidden: "code" });
        // 패키지 이름이면 그 뒤에 하는 일을 말한다. 파일이면 그 파일도 실행된다.
        else if (check || /^(?:\.{0,2}\/|~|file:)|:\/\//.test(load.text)) this.script(load, load.text);
      }
      if (given.some(arg => arg.text === "--test")) { this.add("test", name); return; }
      if (check) { if (!loads.length) this.add("code_check", name); return; }
    }
    if (name === "perl" && args.some(arg => /^-\w*i/.test(arg.text))) this.add("edit", name, { names: split(args, "e E").rest });
    if (args.some((arg, i) => /^(?:-\w*[ce]|-p|-pe|-r|-E|--eval|--print)$/.test(arg.text) && args.slice(0, i).every(before => /^-/.test(before.text)))) { this.add("run_code", name, { hidden: "code" }); return; }
    const module = args.findIndex(arg => arg.text === "-m");
    if (module >= 0 && args.slice(0, module).every(arg => /^-/.test(arg.text)) && args[module + 1]) {
      const what = args[module + 1]!, rest = args.slice(module + 2);
      if (/^(?:pytest|unittest)$/.test(what.text)) this.add("test", name);
      else if (/^(?:py_compile|compileall|mypy|flake8|pylint)$/.test(what.text) && !rest.some(arg => /^--init-h/.test(arg.text))) this.add("code_check", name);
      else if (what.text === "json.tool") { const files = split(rest, "indent").rest; this.add(files[1] ? "write" : "read", name, { names: files.slice(-1) }); }
      else if (what.text === "venv") { const parts = split(rest, "prompt"); this.add(has(parts, "clear") ? "delete" : "mkdir", has(parts, "clear") ? "venv --clear" : name, { names: parts.rest, tree: true }); }
      else if (what.text === "pip") this.program([{ ...what, text: "pip" }, ...rest], command, 0, piped);
      else this.add("run_script", name, { names: [what], hidden: "script" });
      return;
    }
    const file = args.find(arg => !arg.text.startsWith("-"));
    if (!file) { this.add("run_code", name, { hidden: "code" }); return; }
    if (file.dyn || file.glob) this.add("run_script", name, { hidden: "script" }); else this.script(file, file.text);
  }
  private reads(name: string, args: Word[], piped: boolean): void {
    const parts = split(args, READ_VALUES[name] ?? "");
    // 옵션으로 다른 프로그램을 돌리게 할 수 있다. 긴 옵션은 줄여 쓸 수도 있다(sort --comp).
    if (args.some(arg => RUNS_OPTION.test(arg.text) || name === "sort" && /^--co/.test(arg.text) || name === "less" && /^(?:-\w*[kK]|--lesskey)/.test(arg.text))) this.unknown = true;
    const to = name === "sort" ? parts.pairs.filter(([flag]) => flag === "o" || flag.startsWith("ou")).at(-1)?.[1] ?? null : null;
    if (name === "sort" && (to || parts.flags.some(flag => flag === "o" || flag.startsWith("ou")))) { this.add("write", name, { names: [to && !to.src.startsWith("-") ? to : to && { ...to, src: to.text }] }); return; }
    // 둘째 파일이나 -o 로 준 파일에는 쓴다.
    if ((name === "xxd" || name === "uniq") && parts.rest[1]) { this.add("write", name, { names: [parts.rest[1]] }); return; }
    if (/^(?:base64|iconv|tree|lipo|otool)$/.test(name) && has(parts, "o", "output") || name === "lipo") { this.add("write", name, { names: [null] }); return; }
    if (name === "less" && args.some(arg => arg.text.startsWith("+"))) { this.unknown = true; return; }
    const rest = PATTERN_FIRST.has(name) ? parts.rest.slice(name === "tr" ? 2 : name === "cut" ? 0 : 1) : parts.rest;
    const folder = /^(?:ls|tree|du|eza|exa)$/.test(name);
    // 앞의 명령이 준 글만 거르는 것은 따로 말할 일이 아니다.
    if (!rest.length && !piped && !folder) { if (name === "pbpaste") this.add("read", name); return; }
    if (/^(?:basename|dirname|seq)$/.test(name)) return;
    this.add("read", name, { names: piped ? [...rest, null] : rest, folder });
  }
}
/** 앞의 옵션(과 그 값)을 뺀 나머지. takes: 값을 따로 받는 옵션. */
function afterOptions(args: Word[], takes: string): Word[] {
  const need = list(takes);
  let i = 0;
  for (; i < args.length && /^-./.test(args[i]!.text); i++) {
    const text = args[i]!.text;
    if (text === "--") { i++; break; }
    const long = /^--([\w-]+)$/.exec(text)?.[1];
    if (long ? need.has(long) : !text.startsWith("--") && need.has(text.at(-1)!) && (text.length === 2 || !need.has(text[1]!))) i++;
  }
  return args.slice(i);
}
const fetches = (command: Command) => /^(?:curl|wget|fetch|http|https|aria2c)$/.test((command.words[0]?.text ?? "").replace(/^.*\//, "")) || command.words.some(word => word.inner.some(inner => /^(?:curl|wget)$/.test(inner.words[0]?.text ?? "")));

interface Use {
  name: string; args: Word[]; command: Command; piped: boolean; downloads: Set<string>;
  add(kind: Doing, more?: Partial<Act>): void;
  /** 대상 파일이 있는 일. 대상이 하나도 없으면 모르는 명령이다. */
  files(kind: Doing, rest: Word[], more?: Partial<Act>): void;
  unknown(): void;
  /** 나머지를 명령으로 다시 읽는다. */
  again(rest: Word[]): void;
  /** 다른 곳에서 대상을 받는 명령으로 읽는다(find -exec). */
  nested(rest: Word[], given: boolean): void;
  /** 글을 셸 명령으로 읽는다. */
  text(value: string): void;
  /** 다른 컴퓨터에서 도는 명령으로 읽는다. */
  away(value: string): void;
  targets(rest: Word[]): (Word | null)[];
}
type Handler = (use: Use) => void;
/** 옵션을 뺀 낱말들(하위 명령 찾기). */
const plain = (args: Word[], takes = "") => split(args, takes, true).rest.map(word => word.dyn ? "$" : word.text);

const git: Handler = ({ args: all, add: put, unknown }) => {
  let args = all;
  while (args[0] && /^-/.test(args[0].text)) {
    const text = args[0].text;
    // -c 로 준 설정은 별칭·훅으로 다른 프로그램을 돌릴 수 있다.
    if (/^(?:-c|--config-env|--exec-path=)/.test(text) && !/^(?:core\.quotepath|color\.|user\.|advice\.|core\.pager=cat$|commit\.gpgsign=)/i.test(args[1]?.text ?? "")) unknown();
    if (/^--(?:version|help)$/.test(text)) { put("info"); return; }
    args = args.slice(/^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env)$/.test(text) ? 2 : 1);
  }
  // clean -e 의 값에 든 글자를 옵션(-n 등)으로 읽지 않는다.
  const sub = args[0], parts = split(args.slice(1), sub?.text === "clean" ? "e exclude" : ""), { rest } = parts, first = rest[0]?.text ?? "", again = rest.map(word => word.text);
  if (!sub || sub.dyn) { unknown(); return; }
  const add: Use["add"] = (kind, more) => put(kind, { word: `git ${sub.text}`, ...more });
  if (parts.dyn && /^(?:push|branch|reset|clean|stash|tag|remote|worktree)$/.test(sub.text) && args.slice(1).some(arg => arg.dyn && !arg.quoted)) unknown();
  /** 원격 주소에 다른 명령의 결과나 변수를 넣으면 그 값이 밖으로 나간다. */
  const remote = (): boolean => {
    const carried = args.slice(1).map(remoteCarries);
    if (carried.includes("send")) { add("send"); return true; }
    if (carried.includes("look")) { add(sub.text === "ls-remote" ? "git_look" : "git_get", { hidden: "look" }); return true; }
    return false;
  };
  switch (sub.text) {
    case "log": case "diff": case "show": case "status": case "blame": case "shortlog": case "describe": case "rev-parse": case "rev-list": case "ls-files": case "ls-tree": case "ls-remote": case "cat-file": case "grep":
    case "name-rev": case "merge-base": case "merge-tree": case "whatchanged": case "cherry": case "count-objects": case "check-ignore": case "var": case "version": case "help": case "for-each-ref": case "show-ref": case "diff-tree": case "range-diff": case "fsck":
      // 긴 옵션은 줄여 쓸 수 있다. ls-remote 의 --upload-pack·--exec 는 그 프로그램을 돌린다.
      if (args.some(arg => /^(?:--(?:out|ext|textc|open|up|exe)|-O|ext::)/.test(arg.text))) unknown();
      if (sub.text === "ls-remote" && remote()) return;
      add("git_look"); return;
    case "clean": add(has(parts, "n", "dry-run") ? "git_look" : "git_clean"); return;
    case "reset": add(has(parts, "hard", "merge", "keep") ? rest.some(word => word.text !== "HEAD") ? "git_reset_to" : "git_reset" : "git_change"); return;
    case "checkout":
      if (has(parts, "b", "B", "orphan") && !has(parts, "f", "force")) { add("git_change"); return; }
      add(args.some(arg => arg.text === "--") || has(parts, "f", "force", "p", "patch", "ours", "theirs") || rest.length > 1 || first === "." || /\.\w{1,6}$/.test(first) ? "git_discard" : "git_checkout"); return;
    case "restore": add(has(parts, "staged", "S") && !has(parts, "worktree", "W") ? "git_change" : "git_discard"); return;
    case "switch": add(has(parts, "f", "force", "discard-changes") ? "git_discard" : "git_change"); return;
    case "stash": add(first === "drop" || first === "clear" ? "git_stash_drop" : first === "list" || first === "show" ? "git_look" : "git_change"); return;
    case "branch": case "tag":
      add(has(parts, "d", "D", "delete") ? "git_ref_delete" : has(parts, "f", "force") ? "git_history" : !rest.length || has(parts, "l", "list", "contains", "merged", "no-merged", "points-at") ? "git_look" : "git_change"); return;
    case "remote": if (rest.some(remoteCarries)) unknown(); add(!rest.length || first === "show" || first === "get-url" ? "git_look" : first === "update" || first === "prune" ? "git_get" : "git_config"); return;
    case "push": {
      if (args.some(arg => /^--(?:rec|exe)/.test(arg.text) || /^ext::/.test(arg.text))) unknown();
      const wipes = has(parts, "delete", "d", "prune", "mirror") || rest.slice(1).some(word => word.text.startsWith(":"));
      if (args.slice(1).some(arg => /^-\w*f|^--(?:force|mirror)/.test(arg.text)) || rest.some(word => word.text.startsWith("+"))) add("git_push_force");
      else if (!wipes) add("git_push");
      if (wipes) add("git_remote_delete");
      return;
    }
    case "commit": add(has(parts, "amend") ? "git_history" : "git_commit"); return;
    case "rebase": if (has(parts, "x", "exec")) unknown(); add("git_history"); return;
    case "filter-branch": case "filter-repo": unknown(); add("git_history"); return;
    case "replace": case "update-ref": case "prune": case "repack": add("git_history"); return;
    case "reflog": add(first === "expire" || first === "delete" ? "git_history" : "git_look"); return;
    case "gc": add(has(parts, "prune") ? "git_history" : "git_change"); return;
    case "rm": if (has(parts, "cached")) add("git_change"); else add("delete", { names: rest, tree: has(parts, "r") }); return;
    case "mv": add("move", { names: rest }); return;
    case "worktree": add(first === "remove" || first === "prune" ? "git_worktree_remove" : first === "list" ? "git_look" : "git_change"); return;
    case "clone": case "pull": case "fetch": if (args.some(arg => /^(?:-u|--up|-c|--conf|--te|--exe)/.test(arg.text) || /^ext::/.test(arg.text))) unknown(); if (!remote()) add("git_get"); return;
    case "lfs": add(first === "push" ? "git_push" : /^(?:pull|fetch|checkout)$/.test(first) ? "git_get" : /^(?:ls-files|status|env)$/.test(first) ? "git_look" : "git_change"); return;
    case "submodule": if (first === "foreach") unknown(); add(!rest.length || first === "status" ? "git_look" : first === "update" ? "git_get" : "git_change"); return;
    case "config": add(has(parts, "get", "get-all", "get-regexp", "l", "list") || again.length === 1 || first === "get" || first === "list" ? "git_look" : "git_config"); return;
    // --reset·-u 는 작업 폴더의 파일을 그 기록으로 덮어쓴다.
    case "read-tree": add(has(parts, "reset", "u") ? "git_reset" : "git_change"); return;
    case "add": case "merge": case "cherry-pick": case "revert": case "am": case "apply": case "init": case "notes": case "sparse-checkout": case "stage": case "write-tree": case "commit-tree": case "update-index": case "pack-refs": case "maintenance":
      add("git_change"); return;
    default: unknown();
  }
};

const searcher: Handler = ({ args, add, unknown }) => { if (args.some(arg => RUNS_OPTION.test(arg.text))) unknown(); add("search"); };
/** 프로그램 하나를 고정된 갈래로. 고치는 옵션이면 edit. */
const lint = (writes: RegExp): Handler => ({ args, add, unknown }) => { if (args.some(arg => /^--init-h/.test(arg.text))) unknown(); add(args.some(arg => writes.test(arg.text)) ? "edit" : "code_check"); };
const always = (kind: Doing): Handler => ({ add }) => add(kind);
const hidden = (kind: Doing, how: "script" | "code"): Handler => ({ add }) => add(kind, { hidden: how });

const packages: Handler = ({ name, args, add, unknown, again, text }) => {
  const parts = split(args, "filter C dir prefix cwd registry w workspace F r requirement i index-url", true), sub = parts.rest[0]?.text ?? "", rest = parts.rest.slice(1);
  if (!parts.rest.length) { if (has(parts, "version", "v", "help", "V")) add("info"); else if (name === "yarn") add("install"); else if (name === "npm" || name === "pnpm") add("info"); else unknown(); return; }
  if (parts.rest[0]!.dyn) { unknown(); return; }
  const named = (kind: Doing) => add(kind, { names: rest });
  if (name === "bun" && has(parts, "e", "eval", "p", "print")) { add("run_code", { hidden: "code" }); return; }
  switch (sub) {
    case "install": case "i": case "add": case "ci": case "update": case "up": case "upgrade": case "link": case "dedupe": case "import": named("install"); return;
    case "uninstall": case "remove": case "rm": case "un": case "unlink": case "prune": named("package_remove"); return;
    case "publish": add("publish"); return;
    case "unpublish": case "deprecate": add("service_delete"); return;
    case "test": case "t": case "tst": add("test"); return;
    case "ls": case "list": case "view": case "info": case "show": case "outdated": case "why": case "explain": case "root": case "prefix": case "whoami": case "search": case "bin": add("info"); return;
    case "pack": add("write", { names: [null] }); return;
    case "version": add(rest.length ? "edit" : "info"); return;
    case "audit": add(rest[0]?.text === "fix" ? "install" : "info"); return;
    case "exec": case "x": case "dlx": if (name === "npm" && sub === "x" || sub === "exec" || sub === "dlx" || sub === "x") { fetched(args.slice(args.indexOf(parts.rest[0]!) + 1), add, again, text); } return;
    case "build": if (name === "bun") { add("build"); return; } break;
    case "run": case "run-script": if (rest[0] && !rest[0].dyn) add("run_script", { names: [rest[0]], hidden: "script" }); else add("run_script", { hidden: "script" }); return;
    case "start": case "stop": case "restart": break;
    case "login": case "logout": case "config": case "set": case "cache": case "store": case "token": case "owner": case "access": case "init": case "create": case "pm": case "self-update": unknown(); return;
    default: if (name === "npm") { unknown(); return; }
  }
  add("run_script", { names: [parts.rest[0]!], hidden: "script" });
};
/** npx 처럼 패키지의 프로그램을 돌리는 것. 아는 개발 도구면 그 일로 말한다. */
function fetched(rest: Word[], add: Use["add"], again: Use["again"], text: Use["text"]): void {
  // -c 로 준 글은 셸 명령이다.
  const call = rest.findIndex(arg => /^(?:-c|--call)(?:=|$)/.test(arg.text));
  if (call >= 0 && rest.slice(0, call).every(arg => /^-/.test(arg.text) || !DEV_TOOLS.has(arg.text))) {
    const code = rest[call]!.text.includes("=") ? rest[call]!.text.replace(/^[^=]*=/, "") : rest[call + 1]?.text;
    add("run_fetched", { hidden: "code" }); if (code) text(code); return;
  }
  const words = afterOptions(rest, "p package c call"), tool = words[0];
  if (!tool || tool.dyn) { add("run_fetched", { hidden: "code" }); return; }
  // -p 로 준 패키지를 받아 그 안의 프로그램을 돌린다. 도구 이름이 같아도 그 패키지의 것이다(uvx 의 -p 는 파이썬 버전이다).
  const from = split(rest.slice(0, rest.length - words.length), "p package").pairs.map(([, word]) => word).filter(word => !/^(?:c?python|pypy)?[\d.]*$/.test(word.text));
  if (from.length) { add("run_fetched", { names: from, hidden: "code" }); return; }
  if (DEV_TOOLS.has(tool.text)) { again(words); return; }
  add("run_fetched", { names: [tool], hidden: "code" });
}
const npx: Handler = ({ args, add, again, text }) => fetched(args, add, again, text);
const DEV_TOOLS = list("tsc eslint prettier biome vitest jest mocha playwright vite next webpack esbuild rollup turbo ruff black mypy pytest stylelint svelte-check vue-tsc vercel firebase wrangler netlify supabase rimraf");

/** 언어마다의 패키지 도구: 설치·제거·보기만 가른다. */
const installer: Handler = ({ name, args, add, unknown }) => {
  const parts = split(args, "r requirement i index-url extra-index-url f find-links default-index index c constraint t target n name", true), from = /^(?:pip3?|pipx|uv)$/.test(name) ? parts.pairs.filter(([flag, word]) => /^(?:i|index-url|extra-index-url|f|find-links|default-index|index)$/.test(flag) && /:\/\//.test(word.text) && !/^https:\/\/pypi\.org\//.test(word.text)).map(([, word]) => word) : [], sub = parts.rest[0]?.text ?? "", names = parts.rest.slice(1), [act = ""] = names.map(word => word.text);
  if (name === "brew" && sub === "bundle" && /^(?:cleanup|check|list|dump|exec)$/.test(act)) {
    if (act === "exec") unknown(); else if (act === "dump") add("write", { names: [null] }); else add(act === "cleanup" ? "package_remove" : "info", act === "cleanup" ? { word: "brew bundle cleanup" } : {});
  }
  // 설정을 읽는 것(list·get, 이름 하나)이 아니면 설정을 바꾸는 것이다.
  else if (sub === "config") add(names.length <= (/^(?:list|ls|get|get-value|show|debug)$/.test(act) ? 3 : name === "conda" ? 0 : 1) && !/^(?:set|unset|edit|rm|remove)$/.test(act) && !has(parts, "unset", "set", "add", "append", "prepend", "remove", "remove-key", "delete", "e", "editor") ? "info" : "system");
  else if (sub === "env" && /^(?:remove|create|update|use)$/.test(act)) add(act === "remove" ? "package_remove" : "install", { names: [null] });
  else if (/^(?:install|add|sync|download|update|upgrade|get|reinstall|tap|ensurepath|inject|lock|bundle|restore|require)$/.test(sub) && from.length) add("install", { names: from.length === 1 ? from : [null] });
  else if (/^(?:install|add|sync|download|update|upgrade|get|reinstall|tap|ensurepath|inject|lock|bundle|restore|require)$/.test(sub)) add("install", { names: sub === "bundle" || has(parts, "r", "requirement") ? [null] : names });
  else if (/^(?:uninstall|remove|purge|autoremove|rm|cleanup|untap|prune)$/.test(sub)) add("package_remove");
  else if (name === "brew" && sub === "services") add(/^(?:list|info)?$/.test(names[0]?.text ?? "") ? "info" : "service");
  else if (!sub || /^(?:list|show|freeze|search|info|outdated|doctor|deps|uses|leaves|home|desc|check|tree|help|env)$/.test(sub)) add("info");
  else if (name === "bundle" || name === "pod" && !sub) add("install"); else unknown();
};

/** 서버·클라우드 도구: 지우기·배포·보기·그 밖. */
const cloud: Handler = ({ name, args, add }) => {
  const words = plain(args, "project profile region n namespace f context cluster p target token o output"), text = words.join(" ");
  // 서비스 이름이 앞에 오는 도구(aws logs …, az monitor log-analytics …)에서는 그 이름을 하는 일로 읽지 않는다.
  const service = /^(?:aws|gcloud|az)$/.test(name), planned = /^(?:terraform|tofu)$/.test(name) && words[0] === "plan";
  if (words.some((word, i) => (!service || i > 0) && /^(?:delete|destroy|rm|rmi|remove|uninstall|rb|purge|prune|terminate|drop|reset|flush)(?:-|$|:)|:(?:delete|destroy|remove)/.test(word)) || !planned && args.some(arg => /^--?(?:delete|destroy|prune)(?:[-=]|$)(?!false)/.test(arg.text))
    || name === "gsutil" && words.includes("rsync") && args.some(arg => /^-\w*d/.test(arg.text))) { add("service_delete"); return; }
  if (/^(?:deploy|publish|promote|release|up|sync)\b|\bdeploy\b/.test(text) || args.some(arg => arg.text === "--prod")) { add("publish"); return; }
  // 보는 일은 하는 일보다 앞에 나올 때만(kubectl exec x -- ls 는 보는 것이 아니다).
  const acts = words.findIndex((word, i) => (!service || i > 0) && /^(?:exec|run|invoke|apply|create|set|patch|put|update|send|cp|mv|scale|edit|start|stop|restart|upgrade|install|rollout|label|annotate|config|login|logout|import|push|enable|disable|add|attach|debug|proxy|ssh|console)(?:-|$|:)/.test(word));
  if (/^--(?:version|help)$/.test(args[0]?.text ?? "")) { add("info"); return; }
  const look = /^(?:(?:ls|list|get|describe|logs?|status|plan|show|whoami|inspect|version|info|diff|validate|top|help|tail)$|(?:ls|list|get|describe|show|status|batch-get)-)|:list$/;
  if (service ? acts < 0 && words.slice(1, 6).some(word => look.test(word)) || words[0] === "version" || words[0] === "help" : words.slice(0, acts < 0 ? 3 : Math.min(acts, 3)).some(word => look.test(word))) { add("cloud_look"); return; }
  add("cloud_change", { hidden: "code" });
};
const vercel: Handler = use => { if (!plain(use.args).length && !use.args.some(arg => /^--(?:version|help)$/.test(arg.text))) use.add("publish"); else cloud(use); };
const docker: Handler = ({ args, add, unknown }) => {
  let words = plain(args, "f file p project-name H host context profile");
  if (words[0] === "compose") words = ["compose", ...words.slice(1)];
  const text = words.slice(0, 3).join(" ");
  if (/\b(?:rm|rmi|prune|remove)\b/.test(text) || args.some(arg => arg.text === "-v" || arg.text === "--volumes") && /\bdown\b/.test(text)) add("service_delete");
  else if (/\bpush\b/.test(text)) add("publish");
  else if (/^(?:compose )?(?:stop|kill|down|pause|restart)\b|^container (?:stop|kill)/.test(text)) add("kill");
  else if (/^(?:compose )?(?:run|exec|up|start|create)\b|^container (?:run|exec|start)/.test(text)) add("container", { hidden: "code" });
  else if (/^(?:compose )?build|^(?:buildx|builder) (?:build|bake)|^image build/.test(text)) add("build");
  else if (/^(?:compose )?pull|^image pull/.test(text)) add("download");
  else if (/^(?:compose )?(?:ps|images|logs|inspect|version|info|stats|top|port|config|ls|history|diff|events)\b|^(?:container|image|volume|network|system|context) (?:ls|list|inspect|df|info|show)/.test(text)) add("info");
  else unknown();
};
const github: Handler = ({ args, add, unknown }) => {
  const parts = split(args, "R repo X method f F field raw-field H header q jq t template input json L limit s state", true), [group = "", action = ""] = parts.rest.map(word => word.text);
  if (group === "api") {
    const method = (parts.values.get("X") ?? parts.values.get("method"))?.text.toUpperCase() ?? args.map(arg => /^-X(\w+)$/.exec(arg.text)?.[1]).find(Boolean)?.toUpperCase();
    if (method === "DELETE") add("service_delete"); else if (method && method !== "GET" || !method && has(parts, "f", "F", "field", "raw-field", "input")) add("github_change"); else add("github_look");
    if (args.some(arg => arg.text === "graphql")) unknown();
    return;
  }
  if (/^delete/.test(action)) add("service_delete");
  else if (group === "pr" && action === "merge") add("github_merge");
  else if (group === "release" && /^(?:create|upload|edit)$/.test(action)) add("publish");
  else if (group === "pr" && action === "checkout") add("git_checkout");
  else if (action === "clone") add("git_get");
  else if (action === "download") add("download");
  else if (/^(?:status|search|browse|version)$/.test(group) || /^(?:view|list|status|diff|checks|watch)$/.test(action)) add("github_look");
  else if (/^(?:pr|issue|release|repo|run|workflow|gist|label|secret|variable|cache|project)$/.test(group) && action) add("github_change");
  else unknown();
};

/** 로그인에 흔히 쓰는 머리글. 여기에 든 변수는 '데이터를 보낸다'고 따로 말하지 않는다. */
const LOGIN_HEADER = /^\s*(?:(?:proxy-)?authorization|cookie|[\w-]*(?:token|key|auth|secret)[\w-]*)\s*:/i;
/** 머리글로 파일이나 변수의 값을 보내는가. */
const headerCarries = (word: Word) => word.text.startsWith("@") || word.dyn && !LOGIN_HEADER.test(word.text) ? word.dyn && /^\$\{?\w+\}?$/.test(word.text) ? "look" as const : "send" as const : null;
const curl: Handler = ({ args, add, downloads, unknown }) => {
  const parts = split(args, "X d F T o H u A e b c K m w x C E y z r D Q t P U request data data-raw data-binary data-urlencode form form-string upload-file json output header user user-agent referer cookie cookie-jar config max-time connect-timeout write-out proxy cert key cacert url retry retry-delay range resolve url-query variable expand-url expand-data expand-header expand-output dump-header trace trace-ascii stderr libcurl etag-save oauth2-bearer proxy-header output-dir");
  const url = [...parts.rest, parts.values.get("url")].filter((word): word is Word => !!word), site = url.length === 1 ? hostOf(url[0]!.text) ?? {} : {};
  const method = (parts.values.get("X") ?? parts.values.get("request"))?.text.toUpperCase();
  // 설정 파일이 할 일을 정한다.
  if (has(parts, "K", "config")) unknown();
  const output = parts.values.get("o") ?? parts.values.get("output"), saves = !!output && output.text !== "/dev/null" && output.text !== "-" || has(parts, "O", "remote-name", "remote-name-all")
    || parts.pairs.some(([flag, word]) => /^(?:c|D|cookie-jar|dump-header|trace|trace-ascii|stderr|libcurl|etag-save)$/.test(flag) && !/^(?:-|%|\/dev\/\w+)$/.test(word.text));
  if (output) downloads.add(output.text);
  if (saves) landing(output, add);
  landing(parts.values.get("output-dir"), add, true);
  if (has(parts, "O", "remote-name")) for (const one of url) downloads.add(one.text.split(/[?#]/)[0]!.split("/").at(-1)!);
  // 주소에 든 변수, 머리글로 보내는 파일·변수, 쿠키 파일의 내용도 밖으로 나간다.
  const carried = [...url.map(carries), ...parts.pairs.map(([flag, word]) => /^(?:H|header|proxy-header)$/.test(flag) ? headerCarries(word) : /^(?:A|e|x|user-agent|referer|proxy)$/.test(flag) && word.dyn ? "send" as const
    : /^(?:b|cookie)$/.test(flag) && !word.text.includes("=") && !word.dyn ? "send" as const : null)];
  if (method === "DELETE") add("service_delete");
  // 주소나 머리글에 다른 명령의 결과를 넣으면 그 내용이 밖으로 나간다.
  else if (args.some(arg => arg.inner.length) || carried.includes("send")) add("send", site);
  else if (method && !/^(?:GET|HEAD|OPTIONS)$/.test(method) || parts.flags.some(flag => /^(?:d|F|T|dat.*|form.*|upload-file|json|url-q.*|variable|expand-.*)$/.test(flag))) add("send", site);
  else add(saves ? "download" : "get", { ...site, ...(carried.includes("look") ? { hidden: "look" } : {}) });
};
const wget: Handler = ({ args, add, downloads, unknown }) => {
  const parts = split(args, "O o P U T t e a i header user-agent referer post-data post-file body-data body-file method output-document output-file directory-prefix execute input-file"), url = parts.rest, site = url.length === 1 ? hostOf(url[0]!.text) ?? {} : {};
  // -e·--config 는 설정으로, --use-askpass 는 바로 다른 프로그램을 돌릴 수 있다.
  if (has(parts, "e") || args.some(arg => /^--(?:exe|conf|use-a)/.test(arg.text) || RUNS_OPTION.test(arg.text))) unknown();
  const output = parts.values.get("O") ?? parts.values.get("output-document");
  landing(output, add); landing(parts.values.get("P") ?? parts.values.get("directory-prefix"), add, true);
  if (output) downloads.add(output.text); else for (const one of url) downloads.add(one.text.split(/[?#]/)[0]!.split("/").at(-1)!);
  const carried = [...url.map(carries), ...parts.pairs.map(([flag, word]) => flag === "header" ? headerCarries(word) : /^(?:U|user-agent|referer)$/.test(flag) && word.dyn ? "send" as const : null)];
  if (parts.flags.some(flag => /^(?:po|bo|me)/.test(flag)) || args.some(arg => arg.inner.length) || carried.includes("send")) add("send", site);
  else add(output?.text === "-" || has(parts, "spider") ? "get" : "download", { ...site, ...(carried.includes("look") ? { hidden: "look" } : {}) });
};

/** 셸이나 로그인이 읽는 자리(홈의 점 파일, ~/.ssh, 저절로 켜지는 것)에 놓거나 홈 폴더 전체에 푸는 것은 받는 일보다 그 자리를 먼저 말한다. */
function landing(to: Word | undefined, add: Use["add"], spread = false): void {
  if (!to) return;
  const text = to.text.replace(/^(?:\$HOME|\$\{HOME\}|\/Users\/[^/$`]+)(?=\/|$)/, "~").replace(/^file:\/\//, "");
  if (/^~\/(?:\.(?!\.?(?:\/|$)|cache\/|Trash\/|npm\/|local\/share\/)|Library\/(?:LaunchAgents|Application Scripts)(?:\/|$))/.test(text) || /^\/(?:private\/)?etc\/|^\/Library\/Launch/.test(text)) add("write", { startup: true, names: [to.dyn && !/[$`]/.test(text) ? { ...to, text, dyn: false } : to] });
  else if (spread && /^~\/?$/.test(text)) add("write", { names: [null], hidden: "look" });
}
const SQL_DELETE = /\b(?:drop|truncate|delete)\b|\bflush(?:all|db)\b|\bdel\b|\bunlink\b|dropDatabase|dropIndex|deleteMany|deleteOne|findOneAndDelete|\.(?:drop|remove)\(/i;
const SQL_CHANGE = /\b(?:findOneAnd(?:Update|Replace)|findAndModify|(?:update|insert)(?:One|Many)|replaceOne|bulkWrite|renameCollection|createIndex|into|insert|update|alter|create|replace|grant|revoke|vacuum|attach|reindex|copy|call|do|merge|set|begin|commit)\b|\bpragma\s+[\w.]+\s*[=(]|^\s*\.(?!schema|tables|headers|mode|indexes|databases|dbinfo|width|print|echo|timeout)/im;
/** 값을 계산해 보기만 하는 잘 알려진 함수와, 괄호가 뒤에 올 수 있는 낱말. 그 밖의 함수는 이름만으로 무엇을 하는지 모른다(select 로도 지우거나 파일에 쓸 수 있다). */
const SQL_PLAIN = list("count sum min max avg total abs round ceil ceiling floor mod power sqrt length char_length lower upper initcap trim ltrim rtrim left right substr substring instr strpos position concat concat_ws coalesce ifnull nullif iif greatest least now date time datetime timestamp strftime unixepoch julianday date_trunc date_part extract age to_char to_date to_timestamp current_timestamp cast convert typeof hex printf format group_concat string_agg array_agg array_length unnest generate_series json json_extract json_each json_array_length json_object json_build_object json_agg jsonb_agg row_to_json row_number rank dense_rank lag lead first_value last_value ntile over partition filter within distinct in exists any all some as from join on using where having and or not then when else case select union intersect except by limit offset values with recursive between like version current_database current_schema database user pg_size_pretty pg_total_relation_size pg_relation_size pg_table_size pg_database_size varchar char decimal numeric interval pragma_table_info explain analyze verbose materialized lateral");
const strangeSql = (said: string) => /\bselect\b/i.test(said) && [...said.replace(/'[^']*'/g, "''").matchAll(/(?<![\w.$])([A-Za-z_][\w.$]*)"?\s{0,20}\(/g)].some(([, one]) => !SQL_PLAIN.has(one!.toLowerCase()));
const database: Handler = ({ name, args, command, add, unknown }) => {
  if (name === "dropdb" || name === "dropuser") { add("db_delete"); return; }
  if (/^(?:createdb|createuser|pg_restore)$/.test(name)) { add("db_change"); return; }
  if (name === "pg_dump" || name === "mysqldump" || name === "pg_isready") { add("db_read"); return; }
  if (/^--(?:version|help)$/.test(args[0]?.text ?? "")) { add("info"); return; }
  const said = [...args.map(arg => arg.text), command.input?.text ?? ""].join("\n");
  const seen = !args.some(arg => arg.dyn && !arg.src.startsWith('"/') && /\s/.test(arg.text)) && !args.some(arg => /^(?:-f|--file)/.test(arg.text)) && !command.redirects.some(one => one.op === "<") && !command.upstream.length && !command.input?.dyn;
  // psql 의 \\g |명령·\\o·\\w·\\i·\\gexec 도 파일이나 프로그램을 다룬다.
  if (/^\s*\.(?:sh(?:e(?:ll?)?)?|sy(?:s(?:t(?:em?)?)?)?|lo(?:ad?)?)(?=\s|$)|^\s*\.(?:o|im|re)\w*\s[^\n]*\||\\(?:!|gexec|g\s*\||o\b|w\b|ir?\b|e\b|copy\b)|\bload_extension\b/im.test(said)) unknown();
  if (SQL_DELETE.test(said)) add("db_delete");
  else if (SQL_CHANGE.test(said)) add(seen ? "db_change" : "db", { hidden: seen ? undefined : "code" });
  else add(seen && /\bselect\b|\bexplain\b|\bshow\b|\bpragma\b|^\s*\.(?:schema|tables|indexes)|\\d|\bget\b|\bkeys\b|\bfind/im.test(said) ? "db_read" : "db", seen && /\bselect\b/i.test(said) ? strangeSql(said) ? { hidden: "look" } : {} : { hidden: "code" });
};

const find: Handler = ({ name, args, add, nested, unknown, files }) => {
  const at = args.findIndex(arg => /^[-(!]/.test(arg.text)), before = args.slice(0, at < 0 ? undefined : at), roots = name === "fd" ? before.slice(1) : before;
  let acted = false;
  for (let i = 0; i < args.length; i++) {
    const text = args[i]!.text;
    // fd 는 짧은 옵션을 묶거나(-Hx) 값을 붙여(--exec=프로그램) 쓸 수 있다. 값을 받는 글자 뒤는 그 값이다.
    const run = name === "fd" ? /^(?:-[^-detEcjSo]*?[xX]|--exec(?:-batch)?(?:=|$))/.exec(text) : null;
    if (name === "fd" ? run : /^-(?:exec|execdir|ok|okdir)$/.test(text)) {
      const end = name === "fd" ? -1 : args.findIndex((arg, k) => k > i && (arg.text === ";" || arg.text === "+")), stop = end < 0 ? args.length : end;
      const joined = run ? text.slice(run[0].length).replace(/^=/, "") : "";
      const inner = [...(joined ? [{ ...args[i]!, text: joined, src: joined }] : []), ...args.slice(i + 1, stop)].filter(arg => !/^\{[./]*\}$/.test(arg.text));
      if (/^(?:\/bin\/)?(?:rm|rmdir|unlink)$/.test(inner[0]?.text ?? "") && inner.slice(1).every(arg => /^-/.test(arg.text))) add("delete_found", { word: inner[0]!.text, names: roots }); else nested(inner, true);
      acted = true; i = stop;
    } else if (name === "find" && text === "-delete") {
      // 고르는 조건이 없으면 그 폴더의 전부다.
      const every = args.slice(before.length).every((arg, k, rest) => /^-(?:delete|depth|print0?|mindepth|maxdepth|type)$/.test(arg.text) || /^-(?:mindepth|maxdepth|type)$/.test(rest[k - 1]?.text ?? ""));
      add(every ? "delete" : "delete_found", { word: "find -delete", names: roots, tree: true }); acted = true;
    }
    else if (name === "find" && /^-(?:fprint0?|fprintf|fls)$/.test(text)) { files("write", args.slice(i + 1, i + 2)); acted = true; }
    else if (args[i]!.dyn && !args[i]!.quoted && i >= before.length) unknown();
  }
  if (!acted) add("search");
};

/** rm 계열. */
const remove: Handler = ({ name, args, files }) => {
  const parts = split(args, name === "shred" ? "n s" : "");
  files("delete", parts.rest, { tree: has(parts, "r", "R", "recursive") || name === "trash" || name === "rimraf", folder: name === "rmdir" });
};
/** sed 가 파일에 쓰는 명령(w)과 프로그램을 돌리는 명령(e)을 찾는다. 다 읽지 못하면 lost. brackets: [ ] 안의 구분 글자는 끝으로 보지 않는다. */
function sedDoes(script: string, brackets: boolean): { exec: boolean; lost: boolean; writes: string[] } {
  const out = { exec: false, lost: false, writes: [] as string[] };
  let i = 0;
  const skip = (chars: RegExp) => { while (i < script.length && chars.test(script[i]!)) i++; };
  const line = () => { const from = i; while (i < script.length && script[i] !== "\n") i++; return script.slice(from, i).trim(); };
  /** 구분 글자까지. 역슬래시로 적은 것은 건너뛴다. */
  const part = (end: string, pattern: boolean): boolean => {
    for (; i < script.length; i++) {
      const c = script[i]!;
      if (c === "\\") i++; else if (c === end) { i++; return true; } else if (pattern && brackets && c === "[") { const close = script.indexOf("]", i + (script[i + 1] === "^" ? 3 : 2)); if (close > 0) i = close; }
    }
    return false;
  };
  const address = (): boolean => {
    const c = script[i] ?? "";
    if (/[0-9$+~]/.test(c)) { i++; skip(/[0-9~]/); return true; }
    if (c !== "/" && c !== "\\") return true;
    const end = c === "/" ? c : script[i + 1] ?? "";
    i += c === "/" ? 1 : 2;
    const ok = part(end, true); skip(/[IM]/); return ok;
  };
  while (!out.lost) {
    skip(/[\s;{}]/);
    if (i >= script.length) break;
    if (script[i] === "#") { line(); continue; }
    let ok = address(); skip(/[ \t]/);
    if (script[i] === ",") { i++; skip(/[ \t]/); ok &&= address(); }
    skip(/[ \t!]/);
    if (script[i] === "{") continue;
    const c = script[i++] ?? "";
    if (c === "s" || c === "y") {
      const end = script[i++] ?? "";
      ok &&= !!end && part(end, c === "s") && part(end, false);
      while (ok && c === "s" && /[gpimIMe0-9]/.test(script[i] ?? "")) if (script[i++] === "e") out.exec = true;
      if (ok && c === "s" && script[i] === "w") { i++; out.writes.push(line()); }
    } else if (c === "w" || c === "W") out.writes.push(line());
    else if (c === "e") { out.exec = true; line(); }
    else if (c === "r" || c === "R" || c === "v") line();
    else if (/[aic]/.test(c)) { while (i < script.length && script[i] !== "\n") i += script[i] === "\\" ? 2 : 1; }
    else if (/[btT:]/.test(c)) skip(/[^;\n}]/);
    else if (/[qQlL]/.test(c)) skip(/[ 0-9]/);
    else if (!c || !/[dDgGhHnNpPxzF=]/.test(c)) ok = false;
    if (!ok) out.lost = true;
  }
  return out;
}
const sed: Handler = ({ args, files, add, unknown }) => {
  // macOS 의 -I 도 제자리에서 고친다. GNU 는 --in-place 를 줄여 쓸 수 있다.
  const IN_PLACE = /^(?:-[nErsuaz]*[iI]|--i)/, inPlace = args.some(arg => IN_PLACE.test(arg.text));
  const parts = split(args.filter(arg => !IN_PLACE.test(arg.text)), "e f expression file"), given = parts.pairs.length > 0;
  let rest = parts.rest.filter(word => word.text !== "");
  // macOS 의 -i 는 뒤 낱말을 백업 확장자로 받는다(-i .bak).
  if (inPlace && rest.length > (given ? 1 : 2) && /^(?:[._~][\w.~-]*|bak|orig)$/.test(rest[0]!.text)) rest = rest.slice(1);
  const scripts = given ? parts.pairs.map(([, word]) => word) : rest.slice(0, 1), names = given ? rest : rest.slice(1);
  const text = scripts.map(word => word.dyn ? word.text.replace(/\$\([^()]*\)|\$\{\w+\}|\$\w+/g, "1") : word.text).join("\n");
  const does = [sedDoes(text, false), ...(text.includes("[") ? [sedDoes(text, true)] : [])];
  if (parts.flags.some(flag => /^(?:f|file)$/.test(flag)) || does.some(one => one.exec) || does.every(one => one.lost)) unknown();
  for (const to of new Set(does.flatMap(one => one.writes))) if (!/^\/dev\/(?:stdout|stderr)$/.test(to)) files("write", [{ text: to, src: to, dyn: scripts.some(word => word.dyn), glob: false, quoted: true, inner: [] }]);
  if (inPlace) files("edit", names); else if (names.length) add("read", { names });
};
const awk: Handler = ({ args, add, unknown }) => {
  const parts = split(args, "F v f"), rest = has(parts, "f") ? parts.rest : parts.rest.slice(1);
  if (has(parts, "f", "i") || /system\s*\(|getline|\|\s*["']|["']\s*\||print[^;}]*>|\bprintf?\b[^;}\n]{0,200}(?<!\|)\|(?!\|)/.test((parts.rest[0]?.text ?? "").replace(/\\\r?\n/g, ""))) unknown();
  if (rest.length) add("read", { names: rest });
};
const copy = (kind: Doing): Handler => ({ args, add, unknown }) => {
  const parts = split(args, "t target-directory S"), { rest } = parts, into = parts.values.get("t") ?? parts.values.get("target-directory"), to = into ?? (rest.length > 1 ? rest.at(-1) : undefined);
  if (rest[0]?.text === "/dev/null" && kind === "copy" && rest[1]) { add("empty", { names: [rest[1]] }); return; }
  if (rest.at(-1)?.text === "/dev/null" && kind === "move") { add("delete", { names: rest.slice(0, -1), tree: true }); return; }
  landing(to, add);
  // 점 파일을 홈 폴더에 그대로 놓는다(cp .zshrc ~).
  const dot = to && /^(?:~|\$HOME|\$\{HOME\})\/?$/.test(to.text) ? (into ? rest : rest.slice(0, -1)).find(word => !word.dyn && /(?:^|\/)\.[\w-][^/]*\/?$/.test(word.text)) : undefined;
  if (dot) add("write", { startup: true, names: [{ ...dot, text: `~/${dot.text.replace(/\/$/, "").split("/").at(-1)}` }] });
  if (rest.length) add(kind, { names: rest }); else unknown();
};

/** --rm 은 원본을 지운다. */
const shrink: Handler = ({ name, args, add }) => { if (args.some(arg => arg.text === "--rm")) add("delete", { names: split(args, "o T").rest, word: `${name} --rm` }); add("archive"); };
/** 여는 주소에 든 명령의 결과나 변수도 그 주소로 나간다. */
const open: Handler = ({ name, args, add }) => {
  if (args.some(arg => /^--install-extension/.test(arg.text))) { add("install", { names: [null] }); return; }
  if (args.some(arg => /:\/\//.test(arg.text) && arg.dyn && carries(arg) === "send")) { const url = args.filter(arg => /:\/\//.test(arg.text)); add("send", url.length === 1 ? hostOf(url[0]!.text) ?? {} : {}); return; }
  // 앱이나 셸 명령 파일은 여는 것이 곧 실행이다. 응용 프로그램 폴더에 있는 앱은 평소처럼 연다.
  const runs = name === "open" ? args.filter(arg => /\.(?:command|tool|app|terminal|workflow|scpt|applescript|pkg|mpkg)\/?$/i.test(arg.text) && !/^(?:\/System)?(?:~|\/Users\/[^/]+)?\/Applications\/|^[^/]*:\/\/|\.\./.test(arg.text) && !/^(?:-\w*a)$/.test(args[args.indexOf(arg) - 1]?.text ?? "")) : [];
  if (runs.length) { add("run_script", { names: runs, hidden: "script" }); return; }
  add("open", args.some(arg => arg.inner.length) && name === "open" ? { hidden: "look" } : {});
};
const PLAIN_CHMOD = "chmod +x";
const HANDLERS: Record<string, Handler> = {
  git, gh: github, npm: packages, pnpm: packages, yarn: packages, bun: packages, npx, bunx: npx, pnpx: npx, uvx: npx,
  rm: remove, rmdir: remove, unlink: remove, shred: remove, srm: remove, trash: remove, rimraf: remove,
  truncate: ({ args, files }) => files("empty", split(args, "s size r").rest),
  find, fd: find,
  grep: ({ add }) => add("search"), egrep: always("search"), fgrep: always("search"), ag: searcher, ack: searcher, mdfind: always("search"), locate: always("search"),
  rg: ({ args, add, unknown }) => { if (args.some(arg => /^--(?:pre|hostname-bin)/.test(arg.text))) unknown(); add("search"); },
  sed, gsed: sed, awk, gawk: awk, mawk: awk, nawk: awk,
  tee: ({ args, add }) => { const parts = split(args); if (parts.rest.length) add(has(parts, "a", "append") ? "edit" : "write", { names: parts.rest }); },
  yq: ({ args, add, files }) => { const parts = split(args); if (has(parts, "i", "inplace")) files("edit", parts.rest.slice(1)); else add("read", { names: parts.rest.slice(1) }); },
  mv: copy("move"), cp: copy("copy"), ditto: copy("copy"), install: copy("copy"), ln: copy("link"),
  mkdir: ({ args, files }) => files("mkdir", split(args, "m mode").rest),
  touch: ({ args, files }) => files("touch", split(args, "t r d A").rest),
  tar: ({ args, add, unknown }) => {
    if (args.some(arg => /^--(?:to-command|checkpoint-action|use-compress-program|rsh-command)|^-I$/.test(arg.text))) unknown();
    add(/^-?\w*t/.test(args[0]?.text ?? "") && !/[xc]/.test(args[0]?.text ?? "") ? "read" : "archive");
    if (args.some(arg => arg.text === "--remove-files")) add("delete");
    const at = args.findIndex(arg => /^(?:-C|--directory)$/.test(arg.text)), joined = args.find(arg => /^(?:-C.|--directory=)/.test(arg.text));
    if (args.some((arg, i) => /^--(?:extract|get)$/.test(arg.text) || (i ? /^-\w*x/ : /^-?\w*x/).test(arg.text))) landing(at >= 0 ? args[at + 1] : joined && { ...joined, text: joined.text.replace(/^(?:-C|--directory=)/, "") }, add, true);
  },
  unzip: ({ args, add }) => { if (args.some(arg => /^-\w*[lt]/.test(arg.text))) { add("read"); return; } landing(split(args, "d x P").values.get("d"), add, true); add("archive"); },
  zip: ({ args, add, unknown }) => {
    const { rest } = split(args, "b t n x i"), short = args.filter(arg => /^-\w/.test(arg.text)).map(arg => arg.text);
    // -TT·--unzip-command 는 확인에 쓸 프로그램이다.
    if (short.some(text => /TT/.test(text)) || args.some(arg => /^--unz/.test(arg.text) || RUNS_OPTION.test(arg.text))) unknown();
    // -m 은 넣은 파일을 지우고, -d 는 압축 파일 안의 것을 지운다.
    if (short.some(text => /^-[^btnx]*m/.test(text)) || args.some(arg => /^--mov/.test(arg.text))) add("delete", { names: rest.slice(1), tree: true, word: "zip -m" });
    if (short.some(text => /^-[^btnx]*d/.test(text)) || args.some(arg => /^--del/.test(arg.text))) add("edit", { names: rest.slice(0, 1) }); else add("archive");
  },
  gzip: always("archive"), gunzip: always("archive"), bzip2: always("archive"), xz: shrink, zstd: shrink,
  chmod: ({ args, add }) => add("permission", args.length > 1 && /^(?:[ugoa]*\+x|0?7[45][45])$/.test(args[0]!.text) ? { word: PLAIN_CHMOD } : {}), chown: always("permission"), chgrp: always("permission"), chflags: always("permission"), xattr: ({ args, add }) => add(split(args).flags.some(flag => /^[wdc]$/.test(flag)) ? "permission" : "info"),
  kill: ({ args, add }) => add(args[0]?.text === "-0" || args[0]?.text === "-l" ? "info" : "kill"), pkill: always("kill"), killall: always("kill"), pgrep: always("info"),
  launchctl: ({ args, add }) => add(/^(?:list|print|blame|version|print-disabled)$/.test(args[0]?.text ?? "") ? "info" : "service"),
  systemctl: ({ args, add }) => add(/^(?:status|list-.*|show|is-.*|cat)$/.test(plain(args)[0] ?? "") ? "info" : "service"), service: always("service"),
  shutdown: always("power"), reboot: always("power"), halt: always("power"), poweroff: always("power"),
  defaults: ({ args, add }) => { const words = args.filter(arg => !/^-(?:currentHost|host)$/.test(arg.text)).map(arg => arg.text), [sub = ""] = words; add(/^(?:read|read-type|find|domains|help)$/.test(sub) ? "info" : /^delete/.test(sub) ? "system_delete" : "system", /^delete/.test(sub) ? { word: "defaults delete" } : {}); },
  crontab: ({ args, add }) => { const { flags } = split(args, "u"); add(flags.includes("r") ? "system_delete" : flags.includes("l") ? "info" : "system", flags.includes("r") ? { word: "crontab -r" } : {}); }, sysctl: ({ args, add }) => add(args.some(arg => arg.text === "-w" || arg.text.includes("=")) ? "system" : "info"),
  networksetup: ({ args, add }) => add(/^-(?:get|list|show)/.test(args[0]?.text ?? "") ? "info" : "system"), pmset: ({ args, add }) => add(args[0]?.text === "-g" ? "info" : "system"),
  scutil: always("system"), spctl: always("system"), csrutil: always("system"), nvram: always("system"), systemsetup: always("system"), tmutil: always("system"), dscl: always("system"), passwd: always("system"), visudo: always("system"), at: always("system"),
  security: always("keychain"),
  diskutil: ({ args, add }) => add(/^(?:list|info|activity)$/.test(args[0]?.text ?? "") ? "info" : "disk"), fdisk: always("disk"),
  mkfs: always("disk"), newfs: always("disk"),
  dd: ({ args, add }) => { const to = args.find(arg => arg.text.startsWith("of=")); add(!to ? "read" : to.dyn || /^of=\/dev\//.test(to.text) ? "disk" : "write"); },
  ssh: ({ args, add, away }) => {
    const rest = afterOptions(args, "p i l o F J L R D b c E e I m O Q S W w B"), host = rest[0];
    add("ssh", { hidden: "code", ...(host && !host.dyn && /^[\w.@-]+$/.test(host.text) ? { label: shorten(host.text.replace(/^.*@/, "")), raw: host.text.replace(/^.*@/, "") } : {}) });
    if (rest.length > 1) away(rest.slice(1).map(word => word.text).join(" "));
  },
  scp: always("copy_remote"), sftp: always("copy_remote"),
  rsync: ({ args, add, unknown }) => {
    const via = split(args, "e T f M B rsh rsync-path").pairs;
    if (via.some(([flag, word]) => /^(?:e|rsh)$/.test(flag) ? word.dyn || !/^(?:\/usr\/bin\/)?ssh(?=\s|$)/.test(word.text) || /command|\s-\w*F/i.test(word.text) : flag === "rsync-path" && !/^(?:\/[\w/.-]+\/)?rsync$/.test(word.text))
      || args.some(arg => /^--rs(?!h(?:=|$)|ync-path(?:=|$))/.test(arg.text))) unknown();
    if (args.some(arg => /^--(?:del|remove-source-files)/.test(arg.text))) add("sync_delete");
    add(args.some(arg => /^[^/\s]+:/.test(arg.text)) ? "copy_remote" : "copy");
  },
  curl, wget,
  psql: database, mysql: database, sqlite3: database, mongosh: database, mongo: database, "redis-cli": database, dropdb: database, dropuser: database, createdb: database, createuser: database, pg_restore: database, pg_dump: database, mysqldump: database, pg_isready: database,
  docker, podman: docker, "docker-compose": use => docker({ ...use, args: [{ text: "compose", src: "compose", dyn: false, glob: false, quoted: false, inner: [] }, ...use.args] }),
  kubectl: cloud, helm: cloud, terraform: cloud, tofu: cloud, aws: cloud, gcloud: cloud, gsutil: cloud, az: cloud, firebase: cloud, fly: cloud, flyctl: cloud, supabase: cloud, wrangler: cloud, netlify: cloud, heroku: cloud, railway: cloud, doctl: cloud, cdk: cloud, pulumi: cloud, serverless: cloud, vercel,
  brew: installer, pip: installer, pip3: installer, pipx: installer, uv: installer, poetry: installer, pipenv: installer, conda: installer, gem: installer, apt: installer, "apt-get": installer, pod: installer, composer: installer, bundle: installer,
  tsc: ({ args, add }) => add(args.some(arg => arg.text === "--noEmit") ? "code_check" : "build"), "vue-tsc": always("code_check"), "svelte-check": always("code_check"), mypy: always("code_check"), swiftlint: lint(/^(?:--fix|--autocorrect|autocorrect)$/), shellcheck: always("code_check"),
  eslint: lint(/^--fix/), stylelint: lint(/^--fix/), biome: lint(/^--(?:write|apply|fix)/), prettier: lint(/^(?:--write|-w)$/), ruff: ({ args, add }) => add(args[0]?.text === "format" && !args.some(arg => arg.text === "--check") || args.some(arg => /^--fix/.test(arg.text)) ? "edit" : "code_check"),
  black: ({ args, add }) => add(args.some(arg => /^--(?:check|diff)$/.test(arg.text)) ? "code_check" : "edit"), gofmt: lint(/^-w$/), swiftformat: ({ args, add }) => add(args.some(arg => arg.text === "--lint") ? "code_check" : "edit"),
  vitest: always("test"), jest: always("test"), pytest: always("test"), mocha: always("test"), playwright: ({ args, add }) => add(args[0]?.text === "install" ? "install" : "test"), rspec: always("test"),
  vite: ({ args, add }) => args[0]?.text === "build" ? add("build") : add("run_script", { hidden: "script" }), next: ({ args, add }) => args[0]?.text === "build" ? add("build") : add("run_script", { hidden: "script" }),
  webpack: always("build"), esbuild: always("build"), rollup: always("build"), turbo: hidden("run_script", "script"), ninja: always("build"), cmake: ({ args, add, unknown }) => { if (args.some(arg => /^-[EP]$/.test(arg.text))) unknown(); else add("build"); }, xcodegen: always("write"),
  make: ({ args, add }) => { const target = split(args, "C f j").rest; add("run_script", { names: target.length === 1 ? target : [], hidden: "script" }); },
  just: hidden("run_script", "script"), gradle: hidden("run_script", "script"), mvn: hidden("run_script", "script"), rake: hidden("run_script", "script"),
  xcodebuild: ({ args, add }) => { const words = args.map(arg => arg.text); if (words.includes("clean")) add("delete", { word: "clean" }); add(words.some(word => /^test/.test(word)) ? "test" : words.some(word => /^-(?:version|list|showsdks|showBuildSettings|showdestinations)$/.test(word)) ? "info" : words.includes("-exportArchive") ? "publish" : "build"); },
  swift: ({ args, add, unknown }) => { const sub = args[0]?.text ?? ""; if (sub === "test") add("test"); else if (sub === "build") add("build"); else if (sub === "--version") add("info"); else if (sub === "run" || /\.swift$/.test(sub)) add("run_script", { hidden: "script" }); else if (sub === "package") add(/^(?:reset|clean|purge-cache)$/.test(args[1]?.text ?? "") ? "package_remove" : "install"); else unknown(); },
  swiftc: always("build"), rustc: always("build"), gcc: always("build"), clang: always("build"), cc: always("build"), javac: always("build"),
  cargo: ({ args, add, unknown }) => { const sub = plain(args)[0] ?? ""; if (sub === "clippy" && args.some(arg => arg.text === "--fix")) { add("edit"); return; } if (sub === "fmt" && args.some(arg => arg.text === "--check")) { add("code_check"); return; } const kind: Record<string, Doing> = { build: "build", b: "build", test: "test", t: "test", check: "code_check", clippy: "code_check", fmt: "edit", fix: "edit", install: "install", add: "install", update: "install", fetch: "install", remove: "package_remove", uninstall: "package_remove", clean: "delete", publish: "publish", doc: "build", tree: "info", search: "info", metadata: "info" }; if (sub === "run" || sub === "r") add("run_script", { hidden: "script" }); else if (kind[sub]) add(kind[sub]!); else unknown(); },
  go: ({ args, add, unknown }) => { const sub = args[0]?.text ?? ""; if (args.some(arg => /^--?(?:vettool|toolexec|exec)(?:=|$)/.test(arg.text))) unknown(); if (sub === "env" && args.some(arg => /^--?[wu]$/.test(arg.text))) { add("system"); return; } const kind: Record<string, Doing> = { build: "build", test: "test", vet: "code_check", fmt: "edit", get: "install", install: "install", mod: "install", version: "info", env: "info", list: "info", clean: "delete" }; if (sub === "run") add("run_script", { hidden: "script" }); else if (kind[sub]) add(kind[sub]!); else unknown(); },
  xcrun: ({ args, add, unknown }) => { const [tool, sub = ""] = plain(args); if (tool === "simctl") add(/^(?:erase|delete|uninstall)$/.test(sub) ? "delete" : /^(?:list|get_app_container)$/.test(sub) ? "info" : "run_script", /^(?:erase|delete|uninstall|list|get_app_container)$/.test(sub) ? {} : { hidden: "script" }); else if (tool === "altool" || tool === "notarytool") add("publish"); else unknown(); },
  open, code: open, cursor: open,
};

// ---- 문장 만들기 ----
/** 폴더 하나를 통째로 가리키는 말. all: 그 안의 모든 것(별표). */
function place(word: Word, dir: string | null): "root" | "home" | "up" | "here" | null {
  let text = word.text.trim();
  const every = /(^|\/)(?:\*|\*\*|\.\*|\{\*,\.\*\}|\.\[\^?!?\.\]\*)$/.exec(text);
  if (every) text = text.slice(0, every.index) || (text.startsWith("/") ? "/" : ".");
  text = text.replace(/(?<=.)\/+\.?$/, "") || "/";
  const home = process.env.HOME;
  if (/^\/+$/.test(text)) return "root";
  if (/^(?:~|\$HOME|\$\{HOME(?::[?-][^}]*)?\}|~\w*|\/Users|\/Users\/[^/]+|\/home|\/home\/[^/]+)$/.test(text) || home && text === home) return "home";
  if (/^(?:\.\.\/)*\.\.$/.test(text) || text === "." && dir && /^(?:\.\.\/)*\.\.\/?$/.test(dir)) return "up";
  if (text === "." || /^\$\{?PWD\}?$/.test(text)) return dir === "" ? "here" : dir && /^(?:~|\/Users\/[^/]+)\/?$/.test(dir) ? "home" : dir === "/" ? "root" : null;
  return null;
}
type Sentence = { code: Kind; params?: Record<string, string> };
const PLACES = { root: "delete_root", home: "delete_home", up: "delete_up", here: "delete_here" } as const;

function sayDelete(acts: Act[], namer: Namer): { sentence: Sentence; more: number } {
  if (acts.every(act => act.remote)) return { sentence: { code: "delete_remote" }, more: 0 };
  const all = acts.filter(act => !act.remote).flatMap(act => act.names.map(word => ({ word, act })));
  for (const which of ["root", "home", "up", "here"] as const) if (all.some(({ word, act }) => word && place(word, act.dir) === which)) return { sentence: { code: PLACES[which] }, more: all.length - 1 };
  // cd 한 폴더 안의 전부(cd x && rm -rf *).
  for (const { word, act } of all) if (word && act.dir && /^(?:\.\/)?(?:\*|\.)$/.test(word.text)) {
    const inside = namer.name({ ...word, glob: false, text: act.dir, src: act.dir }, "");
    return { sentence: inside ? { code: "delete_tree_folder", params: { name: inside } } : { code: "delete" }, more: all.length - 1 };
  }
  const seen = new Map<string, { word: Word | null; act: Act; name: string | null }>();
  for (const one of all) seen.set(one.word ? `${one.act.dir}/${one.word.text}` : `?${seen.size}`, { ...one, name: namer.name(one.word, one.act.dir) });
  const items = [...seen.values()], named = items.filter(item => item.name !== null), first = named[0];
  if (!items.length) return { sentence: { code: "delete" }, more: 0 };
  if (items.length === 1) {
    const { word, act, name } = items[0]!;
    if (name) return { sentence: { code: act.folder ? "delete_folder" : act.tree ? /\/$/.test(word!.text) ? "delete_tree_folder" : "delete_tree" : "delete_file", params: { name } }, more: 0 };
    const pattern = namer.name(word, act.dir, true);
    return { sentence: pattern ? { code: "delete_match", params: { pattern } } : { code: "delete" }, more: 0 };
  }
  if (named.length < items.length) return { sentence: first ? { code: "delete_several", params: { name: first.name! } } : { code: "delete" }, more: 0 };
  const folders = new Set(items.map(({ word, act }) => act.tree || act.folder || act.dir || !word!.text.includes("/") ? null : word!.text.slice(0, word!.text.lastIndexOf("/"))));
  const [folder] = folders, inside = folders.size === 1 && folder ? namer.path(folder, "") : null;
  return { sentence: inside ? { code: "delete_in", params: { folder: inside, count: String(items.length) } } : { code: "delete_many", params: { name: first!.name!, count: String(items.length) } }, more: 0 };
}

const NAMED: Partial<Record<Doing, Kind>> = { empty: "empty_named", install: "install_named", run_fetched: "run_fetched_named", run_script: "run_script_named", write: "write_named", edit: "edit_named", mkdir: "mkdir_named", touch: "touch_named", read: "read_named" };
const LABELED: Partial<Record<Doing, Kind>> = { remote_script: "remote_script_from", send: "send_to", ssh: "ssh_to", get: "get_from", download: "download_from" };
function say(act: Act, namer: Namer): Sentence {
  const labeled = LABELED[act.kind];
  const site = labeled ? namer.site(act) : null;
  if (labeled && site) return { code: labeled, params: { host: site } };
  if (act.kind === "delete_found") {
    const folder = act.names.length === 1 ? namer.name(act.names[0]!, act.dir) : null;
    return folder && !/^\.{1,2}$/.test(folder) ? { code: "delete_found_in", params: { folder } } : { code: "delete_found" };
  }
  // 주소로 준 패키지는 이름이 아니라 어디서 오는지를 말한다.
  if (act.kind === "install" && act.names.some(word => /:\/\//.test(word?.text ?? ""))) {
    const from = act.names.length === 1 ? hostOf(act.names[0]!.text.replace(/^(?:[\w.-]+@)?git\+/, "")) : null, host = from && namer.site(from);
    return host ? { code: "install_from", params: { host } } : { code: "install" };
  }
  const named = NAMED[act.kind], name = named && act.names.length === 1 ? namer.name(act.names[0]!, act.kind === "install" || act.kind === "run_fetched" ? "" : act.dir) : null;
  if (!named || !name) return { code: act.kind };
  return act.kind === "read" && (act.folder || /^\.{1,2}$/.test(name)) ? /^\.{1,2}$/.test(name) ? { code: "read" } : { code: "list_named", params: { name } } : { code: named, params: { name } };
}

/** 잠깐 쓰는 기록 파일로 보내는 것은 앞세우지 않는다(시험 결과를 /tmp 에 적는 것 등). */
function rank(act: Act): number {
  const only = act.names.length === 1 ? act.names[0] : null;
  // '이 컴퓨터의' 일로 말하는 갈래는 다른 컴퓨터의 일이면 앞세우지 않는다(ssh 문장이 앞선다).
  if (act.remote && /^(?:system|service|kill)$/.test(act.kind)) return KINDS.ssh[0] - 0.5;
  // 실행할 수 있게 하는 것만으로는 바뀌는 것이 없다. 뒤에 돌리는 스크립트를 앞세운다.
  if (act.word === PLAIN_CHMOD) return 29;
  if (act.startup && !act.remote) return KINDS.git_checkout[0] + 1;
  if ((act.kind === "write" || act.kind === "edit") && /^(?:&?>|tee$)/.test(act.word) && only && !only.text.includes("..") && (/^(?:\/private)?\/tmp\//.test(only.text) || /\.(?:log|out|err)$/.test(only.text) || /^\$\{?TMPDIR/.test(only.text))) return 7;
  return KINDS[act.kind][0];
}

function compose(what: Sentence, notes: { more?: number; admin?: boolean; word?: string | null; check?: Extract<Kind, `check${string}`> | null } = {}): ServerTextRef {
  const code = (kind: Kind, params?: Record<string, ServerTextParam>) => textRef(`tool.explain.${kind}` as ServerTextCode, params);
  const base = code(what.code, what.params);
  if (!notes.more && !notes.admin && !notes.word && !notes.check) return base;
  return code("full", { what: base, more: notes.more ? code("more", { count: String(notes.more) }) : "", admin: notes.admin ? code("admin") : "",
    word: notes.word ? code("word", { word: notes.word }) : "", check: notes.check ? code(notes.check) : "" });
}

/** 같은 문장에 '확인하지 못한 명령도 있다'를 붙인다. */
function withRest(ref: ServerTextRef): ServerTextRef {
  const check = textRef("tool.explain.check_rest");
  return ref.code === "tool.explain.full" ? { ...ref, params: { ...ref.params, check } } : textRef("tool.explain.full", { what: ref, more: "", admin: "", word: "", check });
}

/** 명령 하나를 읽어 가장 위험한 일을 고른다. */
function explainOne(text: string, context: ExplainContext): Explanation & { rank: number } {
  const reading = new Reading();
  reading.run(text);
  if (context.cut) reading.unknown = true;
  const namer = new Namer(text, context.cwd ?? null, reading.vague || !!context.cut, context.secrets), acts = reading.acts.map((act, i) => ({ act, i })).sort((a, b) => rank(b.act) - rank(a.act) || a.i - b.i).map(({ act }) => act);
  const worst = acts.find(act => KINDS[act.kind][1] === "delete") ?? acts.find(act => KINDS[act.kind][1] === "undo");
  const found = worst ? { word: hide(redactSecrets(visible(worst.word)), context.secrets).slice(0, 60), undo: KINDS[worst.kind][1] === "undo" } : null;
  const risk = acts.some(act => KINDS[act.kind][1]) ? null : riskyWord(text), word = risk ? hide(redactSecrets(visible(risk.word)), context.secrets) : null;
  const top = acts[0], topRank = top ? rank(top) : 0;
  if (!top || topRank <= TRIVIAL && acts.length === 0 || reading.unknown && topRank < NOTABLE) {
    const stranger = !acts.length && !reading.vague && reading.strangers.size === 1 ? [...reading.strangers][0]! : null, named = stranger && /^[\w.+-]{1,40}$/.test(stranger.text) && namer.safe(stranger);
    return { ref: compose(named ? { code: "command_named", params: { name: stranger.text } } : { code: "command" }, { admin: reading.admin, word, check: "check" }), risk: found, rank: topRank };
  }
  const same = top.kind === "delete" ? acts.filter(act => act.kind === "delete") : [top];
  const { sentence, more } = top.kind === "delete" ? sayDelete(same, namer) : { sentence: say(top, namer), more: 0 };
  const key = (one: Sentence) => JSON.stringify([one.code, one.params ?? null]);
  // 같은 갈래라도 대상이 다르면 따로 센다. 이름을 모르는 같은 말은 한 가지로 친다.
  const others = new Set(acts.filter(act => !same.includes(act) && rank(act) > TRIVIAL).map(act => key(say(act, namer))));
  others.delete(key(sentence));
  // 받아서 바로 실행하는 명령의 '받기'는 이미 말했다.
  if (top.kind === "remote_script") for (const act of acts) if (act.kind === "get" || act.kind === "download") others.delete(key(say(act, namer)));
  // 앞세운 일 말고도 안을 모르는 스크립트·코드가 있으면 다 확인하지 못한 것이다.
  const check = reading.unknown || acts.some(act => act !== top && act.hidden) ? "check_rest" : top.hidden === "script" ? "check_script" : top.hidden === "code" ? "check_code" : top.hidden ? "check" : null;
  return { ref: compose(sentence, { more: others.size + more, admin: reading.admin, word, check }), risk: found, rank: topRank };
}

/**
 * 명령을 설명한다. 화면에서 접힌 줄을 어디서 이을지 모르면 가능한 글을 모두 준다(첫째가 가장 그럴듯한 글).
 * sure: 첫째 글이 전문이라고 본다. 다른 글이 더 위험하게 읽힐 때만 그쪽으로 말한다. 아니면 글끼리 뜻이 갈리기만 해도 이름·개수 없이 더 위험한 쪽을 말하고, 다 확인하지 못했다고 붙인다.
 * "likely": 첫째 글이 거의 맞지만(접힌 줄의 모양이 다 맞는다) 진짜 줄바꿈일 수도 있다. 다른 글이 더 위험하지 않으면 첫째 글대로 말하되, 늘 다 확인하지 못했다고 붙인다.
 */
export function explainCommand(readings: string | readonly string[], context: ExplainContext = {}, sure: boolean | "likely" = true): Explanation {
  const texts = typeof readings === "string" ? [readings] : readings, all = texts.map(text => explainOne(text, context)), first = all[0]!;
  const top = all.reduce((best, one) => one.rank > best.rank ? one : best), risk = all.find(one => one.risk && !one.risk.undo)?.risk ?? all.find(one => one.risk)?.risk ?? null;
  const same = (one: Explanation) => JSON.stringify(one.ref) === JSON.stringify(first.ref);
  if (all.every(same) || sure === true && (top.rank < NOTABLE || top.rank <= first.rank)) return { ref: first.ref, risk: first.risk };
  if (sure === "likely" && first.rank > TRIVIAL && groupKind(first.ref) && (top.rank < NOTABLE || top.rank <= first.rank)) return { ref: withRest(first.ref), risk };
  const kind = groupKind(top.ref), seen = texts.map(riskyWord).find(Boolean), admin = all.some(one => JSON.stringify(one.ref).includes('"tool.explain.admin"'));
  const word = kind && KINDS[kind][1] ? null : seen ? redactSecrets(visible(seen.word)) : null;
  return { ref: kind && top.rank >= NOTABLE ? compose({ code: kind }, { admin, word, check: "check_rest" }) : compose({ code: "command" }, { admin, word, check: "check" }), risk };
}

/** 두 글을 같은 일로 설명하는가(이름·개수·확인 문구까지). 화면에서 접힌 줄을 이은 글과 줄을 나눈 글을 견주는 데 쓴다. */
export function sameMeaning(a: string, b: string): boolean {
  return a === b || JSON.stringify(explainOne(a, {}).ref) === JSON.stringify(explainOne(b, {}).ref);
}

/** 문장의 큰 갈래(이름이 든 꼴은 이름 없는 꼴로). */
function groupKind(ref: ServerTextRef | undefined): Doing | null {
  const base = ref?.code === "tool.explain.full" ? ref.params?.what as ServerTextRef | undefined : ref, code = base?.code.replace(/^tool\.explain\./, "") ?? "";
  if (Object.hasOwn(KINDS, code)) return code as Doing;
  if (code.startsWith("delete_")) return code.startsWith("delete_found") ? "delete_found" : "delete";
  if (code === "list_named") return "read";
  const plainCode = code.replace(/_(?:named|from|to)$/, "");
  return Object.hasOwn(KINDS, plainCode) ? plainCode as Doing : null;
}
/** 알림에 실을 갈래. 이름·주소·명령은 싣지 않는다. 모르면 null(알림은 예전 글). */
export function approvalGroup(ref: ServerTextRef | undefined): PushApproval | null {
  const kind = groupKind(ref);
  if (!kind || !ref) return null;
  const said = (key: string) => (ref.code === "tool.explain.full" ? ref.params?.[key] as ServerTextRef | string | undefined : undefined) || null;
  const check = said("check"), group = KINDS[kind][2];
  // 다 확인하지 못했는데 가벼운 일만 말하지 않는다.
  if (group !== "delete" && (said("word") || check && typeof check === "object" && /^tool\.explain\.check(?:_rest)?$/.test(check.code))) return null;
  return group;
}

// ---- 명령이 아닌 도구 ----
const str = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
/** 도구 이름 → 문장 코드와, 이름이 든 꼴·그 이름이 든 칸. */
const TOOLS: Record<string, { code: Kind; named?: Kind; keys?: readonly string[]; url?: boolean }> = (() => {
  const path = ["file_path", "notebook_path", "path", "Path", "TargetFile", "AbsolutePath", "FilePath"];
  const edit = { code: "edit", named: "edit_named", keys: path } as const, write = { code: "write", named: "write_named", keys: path } as const, read = { code: "read", named: "read_named", keys: path } as const;
  const page = { code: "web_page", named: "web_page_from", keys: ["url", "Url"], url: true } as const, subtask = { code: "subtask" } as const, search = { code: "search" } as const;
  return { Edit: edit, MultiEdit: edit, NotebookEdit: edit, edit_file: edit, replace_file_content: edit, multi_replace_file_content: edit, sed_file: edit, notebook_edit: edit,
    Write: write, write_file: write, write_to_file: write, Read: read, read_file: read, view_file: read, LS: { code: "read", named: "list_named", keys: path }, Glob: search, Grep: search,
    WebFetch: page, read_url_content: page, open_browser_url: page, browser_subagent: { code: "web_page" }, WebSearch: { code: "web_search" }, search_web: { code: "web_search" },
    Task: subtask, Agent: subtask, invoke_subagent: subtask, Skill: { code: "skill", named: "skill_named", keys: ["skill", "name", "command"] }, BashOutput: { code: "output" }, KillShell: { code: "kill" }, KillBash: { code: "kill" } };
})();
/** 연결 도구의 이름이 지우거나 보내는 일을 뜻하면 그 낱말. */
const MCP_DELETE = /(?:^|[_\-.]|(?<=[a-z]))(delete|remove|destroy|drop|purge|erase|trash|truncate|wipe|clear)/i;

function toolSentence(code: Kind, params?: Record<string, string>, word?: string | null): Explanation {
  return { ref: compose({ code, params }, { word }), risk: null };
}
/** 도구 이름과 입력을 설명한다. 명령을 돌리는 도구는 부르는 쪽이 explainCommand 로 보낸다. */
export function explainTool(toolName: string, toolInput: unknown, context: ExplainContext = {}): Explanation {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  const tool = Object.hasOwn(TOOLS, toolName) ? TOOLS[toolName]! : null;
  if (tool) {
    const value = tool.keys?.map(key => str(input[key])).find(Boolean) ?? null;
    if (!value || !tool.named) return toolSentence(tool.code);
    if (tool.url) { const site = hostOf(value), host = site && new Namer(value, null, false, context.secrets).site(site); return host ? toolSentence(tool.named, { host }) : toolSentence(tool.code); }
    const name = maskSecrets(visible(value)).masked ? null : context.secrets?.some(piece => piece && value.includes(piece)) ? null : new Namer(value, context.cwd ?? null).path(value, "");
    return name ? toolSentence(tool.named, { name }) : toolSentence(tool.code);
  }
  const label = (text: string) => { const shown = hide(redactSecrets(visible(text)), context.secrets).replace(/\s+/g, " "); return quoted(Array.from(shown).length > MAX_NAME ? `${Array.from(shown).slice(0, MAX_NAME - 1).join("")}…` : shown); };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return toolSentence("mcp", { server: label(mcp[1]!), tool: label(mcp[2]!) }, MCP_DELETE.exec(mcp[2]!)?.[1] ?? null);
  return { ref: compose({ code: "tool", params: { tool: label(toolName) } }, { check: "check" }), risk: null };
}

/** 화면에서 읽은 확인 창. tool 이 있으면 그 도구로, 없으면 창의 글로 가른다. */
export function explainScreen(screen: { tool: string; text: string; readings: readonly string[]; sure?: boolean | "likely"; path?: string | null }, context: ExplainContext = {}): Explanation {
  if (screen.tool === "Bash" || screen.tool === "run_command" || !screen.tool && screen.readings.length) return screen.readings.length ? explainCommand(screen.readings, context, screen.sure) : { ref: compose({ code: "command" }, { check: "check" }), risk: null };
  if (screen.tool) return explainTool(screen.tool, screen.path ? { file_path: screen.path } : {}, context);
  const lines = screen.text.split("\n").map(line => line.replace(/^[\s│┃|>❯›]+/, "").trim()).filter(Boolean), first = lines[0] ?? "";
  // Codex 의 연결 도구 승인 창(0.172.0 실측).
  const mcp = lines.map(line => /^Allow the (\S+) MCP server to run tool "([^"]+)"\?$/.exec(line)).find(Boolean);
  if (mcp) return explainTool(`mcp__${mcp[1]}__${mcp[2]}`, {}, context);
  if (lines.some(line => /^(?:Do you trust (?:the (?:contents|files)|this folder)|Is this a project you (?:created|trust)|Trust this folder\?)/i.test(line))) return toolSentence("trust");
  if (/^(?:←\s*)?[☐☒✔]/.test(first)) return toolSentence("question");
  return { ref: compose({ code: "prompt" }, { check: "check" }), risk: null };
}
