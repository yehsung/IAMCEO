import type { TextLang } from "../shared/server-text.ts";

// 사람이 쓰지 않는 글자를 다룬다. 직원·외부 자료가 넣은 제어문자가 줄 경계나 출처 접두어를 속이지 못하게 한다.
const LINE_BREAKS = /\r\n?|[\u000b\u000c\u0085\u2028\u2029]/g;
// C0·C1 제어문자(탭·줄바꿈 제외), 제로폭, 양방향 제어, 화면에 안 보이는 한글 채움 글자, 태그 문자.
const INVISIBLE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;

export function cleanText(text: string): string {
  return text.replace(LINE_BREAKS, "\n").replace(INVISIBLE, "");
}

/**
 * 0.2.7 배포 전 재확인 검토(real-cli-2 지적 4): 글을 JS 글자 수(UTF-16 단위) max 이하로 자르되 코드 포인트 경계에서 자른다.
 * `slice(0, max)` 는 이모지 같은 두 단위 글자(서로게이트 쌍)를 반으로 갈라 짝 없는 반쪽을 남길 수 있다. 그 반쪽은 버린다.
 */
export function clipUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, Math.max(0, max));
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * 0.2.7 묶음 4(D5-10): 대표가 쓴 글(대화·결재 메모·할 일 답)에 섞여 들어온 C0·C1 제어문자(백스페이스 0x08 등)를 저장 전에 지운다.
 * 탭·줄바꿈은 남기고 CR·CRLF 는 줄바꿈으로 맞춘다. cleanText 와 달리 제로폭 결합 문자(이모지의 ZWJ 등)는 건드리지 않는다: 대표가 쓴 글 그대로 보여야 한다.
 */
const OWNER_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
export function stripControls(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(OWNER_CONTROLS, "");
}

/** 한 줄 값이 아니면 까닭을 돌려준다. 이름·제목·버튼 글처럼 전달 글의 머리에 들어가는 값에 쓴다. */
export function oneLineProblem(value: string, max: number): string | null {
  if (value !== cleanText(value) || /[\n\t]/.test(value)) return "줄바꿈이나 제어문자를 넣을 수 없습니다";
  if (value.length > max) return `${max}자를 넘을 수 없습니다`;
  return null;
}

/** 목록 줄의 머리('- 1안…', '• …', '1. …', '2) …', '3안: …'). */
const LIST_LINE = /^(?:[-*•·]\s*|\d+[.)]\s*|\d+안(?:[\s:(：]|$))/u;

/**
 * 0.3.1(3차 실측 사소): 비서 post 의 title 에 든 줄바꿈을 편다(helium 이 결재 카드 title 에 '…골라 주세요.\n- 1안(추천): …' 목록을 넣어 거절됐고 소식이 3.1초 늦었다).
 * 줄바꿈 글자(CR·LF·줄 구분자)와 탭만 다룬다(그 밖의 제어문자는 oneLineProblem 이 그대로 거절한다). 둘째 줄부터 목록 줄이 있으면 첫 줄이 title 이고 나머지 줄은
 * moved(본문 앞에 붙일 것)로, 아니면 줄을 빈칸으로 이어 한 줄로 한다.
 */
export function foldTitleLines(value: string): { title: string; moved: string | null } {
  const lines = value.replace(/\r\n?|[\u000b\u000c\u0085\u2028\u2029]/g, "\n").replace(/\t/g, " ").split("\n").map(line => line.trim()).filter(Boolean);
  if (lines.length <= 1) return { title: lines[0] ?? value.trim(), moved: null };
  const rest = lines.slice(1);
  if (rest.some(line => LIST_LINE.test(line))) return { title: lines[0]!, moved: rest.join("\n") };
  return { title: lines.join(" "), moved: null };
}

/** 직원 이름은 `[총괄] <이름>에게`·`[보고 <이름>]` 안에 그대로 들어간다. 접두어를 닫거나 흉내 낼 글자를 받지 않는다. */
const NAME_FORBIDDEN = /[\[\]"'`<>]/;
export const MAX_NAME = 40;
export const MAX_ROLE = 300;
export const MAX_PROJECT_NAME = 100;

export function nameProblem(value: string): string | null {
  const line = oneLineProblem(value, MAX_NAME);
  if (line) return line;
  if (NAME_FORBIDDEN.test(value.normalize("NFKC"))) return `다음 글자는 쓸 수 없습니다: [ ] " ' \` < >`;
  return null;
}

// 대화 작성자·`[보고 <이름>]` 에서 대표나 서버처럼 보이는 이름. '서버 담당'·'보고서 담당' 같은 이름은 그대로 받는다.
const RESERVED_NAMES = new Set(["총괄", "본사AI", "시스템", "보고", "서버"]);
const RESERVED_NAME_PREFIX = /^(?:대표|代表)/;
/**
 * 서버가 정하는 자리의 핸들. 0.3.0: 비서의 핸들 'secretary' 는 여기 넣지 않는다(모드가 꺼진 프로젝트에서 팀장 핸들 'secretary' 가 막히지 않게,
 * 0.2.14 와 같다). 비서를 만들 때 이미 쓰인 핸들이면 'secretary-2' 처럼 빈 것을 고른다(Orchestrator.beginSecretary).
 */
export const RESERVED_HANDLES = new Set(["lead", "root"]);

/** 직원 이름 검사. 총괄·본사 AI 자신의 이름은 서버가 정하므로 여기를 지나지 않는다. */
export function workerNameProblem(value: string): string | null {
  const basic = nameProblem(value);
  if (basic) return basic;
  const plain = value.normalize("NFKC").replace(/\s+/g, "");
  return RESERVED_NAME_PREFIX.test(plain) || RESERVED_NAMES.has(plain) || (plain.endsWith("총괄") && !plain.startsWith("직원")) ? `대표·PM·서버로 보이는 이름은 팀장 이름으로 쓸 수 없습니다: ${value}` : null;
}

/** 가져오기처럼 거부할 수 없는 경로에서 이름을 안전하게 깎는다. */
export function cleanName(raw: string, fallback: string): string {
  const name = cleanText(raw).normalize("NFKC").replace(/[\[\]"'`<>\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return name || fallback;
}

export function cleanRole(raw: string): string {
  return cleanText(raw).replace(/\s+/g, " ").trim().slice(0, MAX_ROLE);
}

export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 총괄은 프로젝트마다 하나라 프로젝트 이름을 붙여야 세션 이름이 겹치지 않는다.
 * 0.2.6 Y: 서버가 정하는 기본 이름이라 만들 때의 보고 언어를 따른다(한국어 'X 총괄', 영어 'X Lead'). 이미 있는 이름은 바꾸지 않는다.
 */
export function conductorName(projectName: string, lang: TextLang = "ko"): string {
  return `${projectName} ${DEFAULT_NAMES[lang].lead}`.slice(0, MAX_NAME);
}

/** 0.2.6 Y: 서버가 처음 만드는 이름. 본사 프로젝트(hq)·본사 AI 와 그 역할, 프로젝트 총괄의 이름 꼬리와 역할. */
export const DEFAULT_NAMES = {
  ko: { hq: "본사", hqAgent: "본사 AI", hqRole: "프로젝트 만들기와 잡다한 일", lead: "총괄", leadRole: "총괄" },
  en: { hq: "HQ", hqAgent: "HQ AI", hqRole: "Creating projects and odd jobs", lead: "Lead", leadRole: "Lead" },
} as const satisfies Record<TextLang, Record<string, string>>;

/** 0.3.0: 비서 모드의 비서 이름과 역할(만들 때의 보고 언어). 사람 이름·이니셜이 아니라 맡은 일로 짓는다. 0.3.4: 이름은 프로젝트를 붙인 secretaryName 으로 쓴다. */
export const SECRETARY_NAMES = {
  ko: { name: "비서", role: "대표와 대화하고 요청을 PM에게 넘김" },
  en: { name: "Assistant", role: "Talks with the owner and hands requests to the PM" },
} as const satisfies Record<TextLang, Record<string, string>>;

/**
 * 0.3.4: 비서도 프로젝트마다 하나라 총괄처럼 프로젝트 이름을 붙인다('가게 비서' / 'Shop Assistant'). n 이 2 이상이면 겹친 이름의 번호('가게 비서 2').
 * 프로젝트 이름은 100자까지고 이름에 못 쓰는 글자도 들 수 있다: 그 글자를 빼고 프로젝트 쪽을 줄여 '비서'가 늘 남고 이름 검사(nameProblem)를 지난다.
 */
export function secretaryName(projectName: string, lang: TextLang = "ko", n = 1): string {
  const tail = `${SECRETARY_NAMES[lang].name}${n > 1 ? ` ${n}` : ""}`;
  const head = cleanName(projectName, "").slice(0, MAX_NAME - tail.length - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return head ? `${head} ${tail}` : tail;
}

/** 0.3.4 전에 서버가 붙이던 비서 이름('비서'·'Assistant', 겹치면 ' 2'). 그 언어, 아니면 null. */
export function legacySecretaryLang(name: string): TextLang | null {
  for (const lang of ["ko", "en"] as const) if (name.replace(/ \d+$/, "") === SECRETARY_NAMES[lang].name) return lang;
  return null;
}

/** 비서의 지금 이름이 서버가 붙인 기본 이름(이 프로젝트 이름의 것이거나 옛 것)이면 그 언어. 직접 바꾼 이름이면 null. */
export function defaultSecretaryLang(name: string, projectName: string): TextLang | null {
  const n = Number(/ (\d{1,6})$/.exec(name)?.[1] ?? 1);
  for (const lang of ["ko", "en"] as const) if (name === secretaryName(projectName, lang) || name === secretaryName(projectName, lang, n)) return lang;
  return legacySecretaryLang(name);
}

/**
 * 0.2.6 Y: 새로 설치한 서버의 첫 실행 언어. IAMCEO_LANG 만 본다(앱이 '이 Mac에서 시작'으로 서비스를 등록할 때 앱 화면 언어를,
 * 명령줄 iamceo service install 은 새 데이터 폴더일 때 그 터미널의 언어를 서비스 환경에 적는다). 없으면 예전처럼 한국어다.
 * LANG 은 보지 않는다: launchd 로 뜬 서버에는 보통 없고, 한국어 사용자의 Mac 에도 en_US 인 경우가 흔하다.
 */
export function firstRunLang(env: NodeJS.ProcessEnv = process.env): TextLang {
  const value = (env.IAMCEO_LANG ?? "").trim().toLowerCase();
  return value && !value.startsWith("ko") ? "en" : "ko";
}

export function conductorHandle(projectName: string): string {
  const slug = projectName.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^[^a-z]+/, "").slice(0, 26).replace(/-+$/, "");
  return slug ? `${slug}-lead` : "lead";
}
