// 0.3.0 비서 모드의 공통 조각(.pumasi/secretary/SPEC-0.3.0.md). 여러 모듈이 함께 쓰는 판정과 AI 에게 주는 글만 둔다.
// 설정 저장·조회는 Store(getSecretaryMode·setSecretaryMode·getSecretary·getOwnerFacing·messageChannelFor), 세션 띄우기·잠재우기는
// Orchestrator(setSecretaryMode·ensureSecretary)가 맡는다. AI 에게 주는 글이라 shared/server-text.ts 에 넣지 않는다(그 파일의 원칙).
import type { Member } from "../shared/types.ts";
import { josaKo, particleRoKo, PM_LABEL, type ServerTextParam, type ServerTextRef } from "../shared/server-text.ts";
import { formatSystem } from "./delivery-text.ts";
import { commitFreelyText, pmDirectText, secretaryModeWorkerText } from "./roles.ts";
import type { Store } from "./store.ts";

export { PM_LABEL };

/**
 * 비서 모드의 PM(모드가 켜진 프로젝트의 총괄)인가. PM 은 대표에게 직접 말하지 않는다: 대표에게 알릴 것은 owner_notify 로 남기고 비서가 전한다.
 * 모드가 꺼진 프로젝트의 총괄·본사 AI·비서·팀장은 아니다.
 */
export function isPm(store: Pick<Store, "secretaryModeOn">, member: Pick<Member, "kind" | "projectId">): boolean {
  return member.kind === "conductor" && store.secretaryModeOn(member.projectId);
}

/**
 * 0.3.1(C5·plan-reading-reanswer (3)): 대표(와 비서)가 보는 글에서 이 직원을 부르는 이름. 비서 모드의 PM 이면 'PM', 아니면 저장된 이름 그대로다.
 * 저장된 이름('X 총괄')은 바꾸지 않는다(세션 이름·팀장 지침의 '총괄은 …'·프로젝트 이름 따라 바꾸기가 흔들리지 않게).
 */
export function ownerName(store: Pick<Store, "secretaryModeOn">, member: Pick<Member, "kind" | "projectId" | "name">): string {
  return isPm(store, member) ? PM_LABEL : member.name;
}

/**
 * 0.3.1(C5): 서버 글의 값 가운데 PM 의 저장된 이름과 같은 글자 값을 'PM' 으로 바꾼다(중첩된 코드 값까지). 바꿀 것이 없으면 같은 객체를 돌려준다.
 * 부르는 쪽이 모드가 켜진 프로젝트인지 본다(꺼진 프로젝트는 지나가지 않는다: 글자 그대로).
 */
export function pmLabelRef(ref: ServerTextRef, pmName: string, depth = 0): ServerTextRef {
  if (!ref.params || !pmName || depth > 4) return ref;
  let changed = false;
  const params: Record<string, ServerTextParam> = {};
  for (const [key, value] of Object.entries(ref.params)) {
    let next = value;
    if (typeof value === "string") { if (value === pmName) next = PM_LABEL; }
    else if (value && typeof value === "object" && typeof (value as ServerTextRef).code === "string") next = pmLabelRef(value as ServerTextRef, pmName, depth + 1);
    if (next !== value) changed = true;
    params[key] = next;
  }
  return changed ? { ...ref, params } : ref;
}

/**
 * 0.3.1(C5, ux-design R6): 대표에게 가는 비서 글(post·request.reply·턴 끝 답 글)의 내부 번호. '#' 가 붙거나 안 붙은 msg_·rq_·d_·dl_·r_·f_ 와 정확히 12자
 * (newId: 9바이트 base64url, '-'·'_' 는 x). 12자가 모두 소문자인 것은 낱말이다(d_installation 등, 무작위 번호가 그럴 확률은 10만분의 2): 대문자나 숫자가 하나는 있어야 한다.
 * 앞뒤가 다른 낱말·경로에 붙은 것(build_d_…, files/f_…)은 아니다. 검토 뒤(flows-5): 예전에는 8자 이상이면 잡아 `msg_template`·`rq_handlers`·`dl_firmware` 같은
 * 코드 이름까지 지웠다.
 */
const INTERNAL_ID = /(?<![A-Za-z0-9_/])#?(?:msg|rq|d|dl|r|f)_(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{12}(?![A-Za-z0-9_])/g;
/** 지우지 않는 자리: 백틱 코드(`…`)와 URL(scheme:// 부터 빈칸 전까지). 그 안의 번호 모양은 코드·주소의 일부다(?tab=d_…, #r_…). */
const PROTECTED = /`[^`\n]*`|\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>"`]+/g;
/** 지우지 않는 자리를 잠시 바꿔 두는 표(사용자 영역 글자 + 번호). 정리 정규식(빈칸·구두점)에 걸리지 않는다. */
const MASK = /\uE000(\d+)\uE001/g;
/** 괄호 하나(안에 괄호가 없다). 안에 내부 번호만 있으면(구두점·'결재' 같은 꼬리표만 남으면) 괄호째 지운다. */
const PARENS = /\s*[(（]([^()（）\n]*)[)）]/g;
/** 번호를 지우고 괄호 안에 남아도 뜻이 없는 것: 빈칸·구두점·번호 꼬리표 낱말. */
const EMPTY_PARENS = /^[\s,.·:;/#\-–—]*(?:(?:요청|결재|전달|기록|자료|글|메시지|번호|id|ID)[\s,.·:;/#\-–—]*)*$/;
/** 줄머리 글머리표(원래 있던 것은 남긴다. 번호를 지운 자리에서 생긴 쉼표·가운뎃점만 지운다). */
const BULLET = /^[·•][ \t]*/;

/**
 * 대표에게 가는 비서 글에서 내부 번호를 지운다(거절하면 모델 호출이 하나 더 들어 느려지므로 지우는 쪽을 고른다, ux-design R6).
 * 괄호 안에 번호만 있으면 괄호째, 그 밖은 번호만 지우고 남은 빈칸·구두점 앞 빈칸을 정리한다. 줄바꿈·마크다운 모양·백틱 코드·URL·줄머리 글머리표는 그대로 둔다.
 * 지운 번호 수를 함께 돌려준다(비서 활동 줄에 남겨 지침 개선에 쓴다).
 */
export function stripInternalIds(text: string): { text: string; removed: number } {
  const kept: string[] = [];
  const masked = text.replace(/[\uE000\uE001]/g, "").replace(PROTECTED, span => { kept.push(span); return `\uE000${kept.length - 1}\uE001`; });
  const removed = masked.match(INTERNAL_ID)?.length ?? 0;
  if (!removed) return { text, removed: 0 };
  const has = (value: string) => value.search(INTERNAL_ID) >= 0;
  // 번호가 든 줄만 고친다(다른 줄의 빈칸·구두점은 손대지 않는다).
  const out = masked.split("\n").map(line => {
    if (!has(line)) return line;
    const indent = line.match(/^[ \t]*/)![0];
    const bullet = BULLET.exec(line.slice(indent.length))?.[0] ?? "";
    const body = line.slice(indent.length + bullet.length)
      .replace(PARENS, (whole, inner: string) => {
        if (!has(inner)) return whole;
        const rest = inner.replace(INTERNAL_ID, "");
        if (EMPTY_PARENS.test(rest)) return "";
        // 번호만 지우고 괄호는 남긴다(앞 빈칸 그대로).
        const lead = whole.slice(0, whole.length - whole.trimStart().length);
        return `${lead}(${rest.replace(/\s{2,}/g, " ").replace(/^[\s,·]+|[\s,·]+$/g, "")})`;
      })
      .replace(INTERNAL_ID, "")
      // 번호를 나열하던 쉼표·가운뎃점이 겹쳐 남은 것
      .replace(/\s*([,·])\s*(?:[,·]\s*)+/g, "$1 ")
      .replace(/[ \t]{2,}/g, " ")
      // 구두점 앞 빈칸
      .replace(/[ \t]+([.,!?:;)·])/g, "$1")
      // 줄 앞뒤에 남은 쉼표·가운뎃점(번호를 지운 자리에서 생긴 것. 원래 글머리표는 위에서 떼어 두었다)
      .replace(/^[ \t]*[,·][ \t]*/, "")
      .replace(/[ \t]*[,·][ \t]*$/, "")
      .trim();
    return body ? indent + bullet + body : "";
  }).join("\n").replace(MASK, (_whole, index: string) => kept[Number(index)] ?? "");
  return { text: out, removed };
}

/** 요청·결재 번호 바로 뒤에 조사나 '이에요'가 붙은 자리. 백틱으로 감쌌어도 같다. */
const NAMED_ID = /(?<![A-Za-z0-9_/`])`?#?((?:rq|d)_(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{12})`?(이에요|예요|이예요|입니다|이고|고|이며|이라고|라고|으로|로|은|는|이|가|을|를|과|와|의|에|도|만)(?![가-힣])/g;
const PAIRS: readonly (readonly [withFinal: string, without: string])[] = [["이에요", "예요"], ["이고", "고"], ["이라고", "라고"], ["이며", "며"], ["과", "와"]];
const endsWithFinal = (word: string): boolean => josaKo(word, "은").endsWith("은");
/**
 * 0.5.0: 비서가 요청·결재 번호를 이름처럼 썼으면('요청 번호는 rq_…예요') 그 이름 「…」으로 바꾼다. 번호만 지우면 '요청 번호는 이에요'처럼 말이 깨졌다.
 * nameOf 가 이름을 주는 것만 바꾸고, 뒤에 조사가 없는 번호는 그대로 두어 stripInternalIds 가 지운다.
 */
export function nameInternalIds(text: string, nameOf: (id: string) => string | null): string {
  return text.replace(NAMED_ID, (whole, id: string, after: string) => {
    const name = nameOf(id)?.replace(/[「」\n]/g, " ").trim();
    if (!name) return whole;
    const label = (tail: string) => `「${name}」${tail}`;
    if (after === "으로" || after === "로") { const ro = particleRoKo(name); return label(ro === "(으)로" ? after : ro); }
    for (const kind of ["이", "을", "은"] as const) {
      const other = { 이: "가", 을: "를", 은: "는" }[kind];
      if (after === kind || after === other) return label(endsWithFinal(name) ? kind : other);
    }
    const pair = PAIRS.find(([a, b]) => after === a || after === b || a === "이에요" && after === "이예요");
    return label(pair ? pair[endsWithFinal(name) ? 0 : 1] : after);
  });
}

/** 0.3.1(재실측 문제 15): 자료 id(INTERNAL_ID 의 f_ 꼴). */
const FILE_ID = /(?<![A-Za-z0-9_/])#?f_(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{12}(?![A-Za-z0-9_])/g;

/**
 * 0.3.1(재실측 문제 15): 대표가 보는 글의 자료 id(f_…)를 그 자료 이름 「…」으로 바꾼다(titleOf 가 이름을 주는 것만). 백틱 코드·URL 안은 그대로다.
 * 바꾼 것이 없으면 글 그대로다. 나머지 내부 번호 지우기는 부르는 쪽이 stripInternalIds 로 한다.
 */
export function labelFileIds(text: string, titleOf: (id: string) => string | null): string {
  if (!text.includes("f_")) return text;
  const kept: string[] = [];
  const masked = text.replace(/[\uE000\uE001]/g, "").replace(PROTECTED, span => { kept.push(span); return `\uE000${kept.length - 1}\uE001`; });
  let changed = false;
  const out = masked.replace(FILE_ID, whole => {
    const title = titleOf(whole.replace(/^#/, ""));
    if (!title) return whole;
    changed = true;
    return `「${title.replace(/[「」\n]/g, " ").trim()}」`;
  });
  return changed ? out.replace(MASK, (_whole, index: string) => kept[Number(index)] ?? "") : text;
}

/**
 * 0.3.1(재실측 문제 19): 쉬는 팀원의 '마지막 일'(Member.now: '사이트 버튼 색을 초록으로 바꾸는 중')을 끝난 꼴로('…바꾸는 일'). 진행형 끝('-는 중'·'-고 있어요'·
 * '명사 중')만 고친다. 진행형이 아니면(이미 '멈췄습니다' 같은 끝난 말) null. 판 요약이 '마지막 일 「…」 끝남'으로 싣는다(비서가 끝난 일을 '하는 중'으로 읽지 않게).
 */
export function finishedWork(text: string): string | null {
  const t = text.trim().replace(/[.。…]+$/, "").trim();
  const tail = "(?:이에요|이예요|입니다|이다|임|이야)?";
  const progressive = new RegExp(`는\\s*중${tail}$`);
  if (progressive.test(t)) return t.replace(progressive, "는 일");
  const ongoing = /고\s*있(?:어요|습니다|다|음|어)$/;
  if (ongoing.test(t)) return `${beforeNeun(t.replace(ongoing, "").trimEnd())}는 일`;
  const noun = new RegExp(`([가-힣A-Za-z0-9])\\s*중${tail}$`);
  if (noun.test(t)) return t.replace(noun, "$1");
  return null;
}

/** '는' 앞에서 어간 끝의 ㄹ 이 빠진다('만들고 있어요' → '만드는'). */
function beforeNeun(stem: string): string {
  const code = stem.charCodeAt(stem.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 === 8 ? stem.slice(0, -1) + String.fromCharCode(0xac00 + code - 8) : stem;
}

/** 서버가 총괄에게 '대표에게 이대로 알리세요'라고 쓰던 자리에서 PM 에게 쓰는 말(S6). */
export const PM_TELL_OWNER = "대표에게 직접 말하지 말고, 대표가 알아야 할 것은 owner_notify 로 남기세요.";

/** 총괄에게 '대표에게 알려라'라고 쓰는 자리의 말. PM 이면 PM_TELL_OWNER, 아니면 legacy 그대로(모드가 꺼진 프로젝트는 한 글자도 바뀌지 않는다). */
export function tellOwnerLine(store: Pick<Store, "secretaryModeOn">, lead: Pick<Member, "kind" | "projectId">, legacy: string): string {
  return isPm(store, lead) ? PM_TELL_OWNER : legacy;
}

/**
 * 비서 모드의 PM 에게 보내는 보고 보완 글의 머리(Orchestrator.requestMissingReport). 비서 요청을 받은 턴·팀장 완료로 '보고됨'이 된 요청의 보고를 받은
 * 턴이 owner_notify 없이 끝났을 때 쓴다. 예전 머리('…의 결과만 post로 알려 주세요')는 PM 을 post 쪽으로 이끌었는데, PM 의 post 는 팀 소식이라
 * 대표에게 가지 않는다. '보고 보완: 실행 <run>의 결과' 까지는 같아 보완 턴의 보고가 원 실행으로 이어진다(Store.hasReportMessage·REPORT_SUPPLEMENT_SOURCE).
 */
export function pmNotifySupplementHead(runId: string): string {
  return `보고 보완: 실행 ${runId}의 결과를 owner_notify로 남겨 주세요.`;
}

/** PM 보고 보완 글이 잇는 앞 실행 id. */
export const PM_NOTIFY_SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의 결과를 owner_notify로/;

/**
 * 검토 뒤(talk-4): 비서(모드 켜짐)에게 보내는 보고 보완 글. 예전 글('결과만 post로 … 완료·막힘 또는 질문/위임 대기 상태를 명시하세요')을 따라
 * 비서가 대표 칸에 '완료: 인사에 답하고 … 여쭤보았어요' 같은 보고꼴 글을 남겼다. 대표에게 할 말을 대화로 쓰게 한다.
 * 턴 끝 글을 실행기가 읽은 CLI(Gemini·Claude)는 턴 끝 글로, Codex 는 post 로 쓰게 한다. 0.4.0 부터 Codex 의 끝 글도 읽지만, 이 글이 나갔다는 것은 그 턴의 끝 글을
 * 못 읽었거나 비었다는 뜻이라 기록 파일에 기대지 않는 post 가 확실하다(보통의 턴에는 이 글이 나가지 않는다).
 * '보고 보완: 실행 <run>의 결과' 까지는 같아 보완 턴의 말이 원 실행으로 이어진다(REPORT_SUPPLEMENT_SOURCE).
 */
export function secretarySupplementText(runId: string, finalTextRead: boolean): string {
  const how = finalTextRead ? "턴 끝 글 한두 문장(해요체)" : "`post`(kind 진행) 한두 문장(해요체)";
  return `보고 보완: 실행 ${runId}의 결과를 대표에게 말해 주세요. 대표 글에 아직 답이 남지 않았어요. 대표에게 할 말을 ${how}으로 쓰세요. '완료:' 같은 보고 꼴이나 '…라고 안내했어요' 같은 혼잣말로 쓰지 말고, 한 일을 다시 하지 마세요.`;
}

/** 보고 보완 글(예전 머리·PM 머리·비서 머리)이 잇는 앞 실행 id. */
export const REPORT_SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의 결과(?:만 post로|를 owner_notify로|를 대표에게)/;

/**
 * 비서 모드를 켜거나 껐을 때 이미 깨어 있는 팀장에게 다음 봉투와 함께 싣는 안내(깨우지 않는 시스템 글, project-rules.ts takeRuleNotice).
 * 떠 있는 세션은 지침 파일을 다시 읽지 않아, 켜진 뒤의 '[대표 답(비서 전달) …]' 읽는 법(지침의 '비서 모드' 절)을 다시 열릴 때까지 몰랐다.
 * 켜짐은 지침과 같은 문장(parts/secretary-mode-worker.md)을, 꺼짐은 그 절을 더 따르지 않는다는 것을 싣는다. conductor 는 총괄(PM) 이름.
 * askCommit 은 커밋도 승인받는 프로젝트인가(그 줄을 뺀다).
 */
export function secretaryModeWorkerNotice(enabled: boolean, conductor: string, askCommit = false): string {
  return enabled
    ? formatSystem(`이 프로젝트가 비서 모드로 바뀌었습니다. 지침에는 아직 없으니 지금부터 아래를 함께 따른다(세션이 다시 열리면 지침의 '비서 모드' 절에 들어 있다).\n${secretaryModeWorkerText(conductor, askCommit)}`)
    : formatSystem(`이 프로젝트의 비서 모드가 꺼졌습니다. 대표는 다시 총괄(${conductor})에게 직접 말한다. 지침이나 앞 안내의 '비서 모드' 내용은 더 따르지 않는다(네 post 는 다시 대표 대화에 남는다). 입력 구분·승인·보고는 그대로다.`);
}

/** 0.4.0: '묻지 않고 커밋'을 켜거나 껐다. 떠 있는 팀장과 PM 의 지침은 띄울 때 그대로라 다음 봉투에 한 번 싣는다. 자기 작업본의 커밋은 작업본 지침이 따로 정한다. */
export function commitRuleNotice(askCommit: boolean): string {
  return formatSystem(askCommit
    ? "대표가 이 프로젝트의 커밋 규칙을 바꿨습니다. '맡은 일 안의 커밋은 승인 없이 한다'는 지침은 더 따르지 않는다. 커밋도 대표가 커밋하라고 했거나 승인한 때만 한다. 자기 작업본(`.worktrees/`)의 브랜치에 하는 커밋은 작업본 지침 그대로다."
    : `대표가 이 프로젝트의 커밋 규칙을 바꿨습니다. 지금부터 아래를 따른다.\n${commitFreelyText()}`);
}

/** 0.3.5: 비서 모드가 이미 켜진 채 새 판으로 올라 PM 이 직접 글을 거절하기 시작했다. 떠 있던 팀장의 지침에는 그 줄이 없어 다음 봉투에 한 번 싣는다. */
export function pmDirectNotice(conductor: string): string {
  return formatSystem(`이 프로젝트의 PM(${conductor})은 이제 다른 세션이 직접 보낸 글을 받지 않습니다. 지침에는 아직 없으니 지금부터 아래를 따른다.\n${pmDirectText()}`);
}
