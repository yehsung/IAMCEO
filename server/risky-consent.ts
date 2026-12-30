// 0.5.1: 배포·삭제·결제처럼 되돌리기 어려운 결재는 '응', 'ㅇㅇ', '좋아' 같은 짧은 말로 승인되지 않는다. 비서가 대표 말을 옮겨 답하는 길에서만 본다(카드의 버튼은 그대로다).
// 위험한 일인지는 목록 결재와 같은 판정(decision-items.ts riskyItem)이 정한다. 여기서는 둘을 더 본다: 고른 것이 정말 하라는 쪽인지, 대표의 말에 그 일이 드러나는지.
// 확실하지 않으면 드러나지 않은 것으로 본다. 틀려도 한 번 더 묻거나 대표가 카드에서 누르면 된다.
import type { Decision, DecisionItem, DecisionOption } from "../shared/types.ts";
import { isHold, riskyItem } from "./decision-items.ts";
import { normalizeSpace } from "./delivery-text.ts";
import { namesIt, nodOf, saysWait } from "./owner-nods.ts";

/** 견줄 카드. 보통 결재와 목록 결재의 항목이 모두 이 모양이다. */
export type ConsentCard = Pick<Decision, "title" | "options"> & { detail?: string } | Pick<DecisionItem, "title" | "options" | "desc">;
/** 비서가 옮긴 답. */
export interface ConsentAnswer { choice?: string | null; note?: string | null }

/** 화면이나 글, 기능의 이름에 든 낱말은 하는 일이 아니다('결제 버튼 색', '푸시 알림 문구', '배포 전에 시험을 더 할까요?', '삭제한 글'). */
const NAMED = "버튼|단추|화면|페이지|문구|글(?:자|씨)?(?=\\s|$|[을를은는이가의도])|아이콘|메뉴|칸|창|색|디자인|안내|노트|이력|내역|목록|기록|로그|알림|테스트|시험|정책|수단|규칙|기준|약관|기능|연동|방식|방법|서비스|모듈|도구|준비|자동화|절차|순서|과정|위치|실패|오류|프로필|메일\\s*(?:문구|제목|내용)|확인\\s*(?:창|문구|화면|단계|버튼|메시지)";
const AS_NAME = new RegExp([
  `(?:배포|삭제|결제|출시|공개|구매|환불|발송|초기화|푸시|되돌리기|보내기|해지|탈퇴)(?:하기)?(?=\\s*(?:${NAMED}|(?:전|후|뒤)에|(?:전|후|뒤)(?:\\s|$)))`,
  "공개(?=\\s*범위)|(?:배포|삭제|결제|출시|공개|구매|환불|발송|초기화)(?:한|된|했던|됐던)(?=\\s)|지운(?=\\s)",
  `(?:보내|지우|비우|되돌리|되살리)는(?=\\s*(?:${NAMED}|시각|시간|때))`,
  "\\b(?:deploy(?:ment)?|delet(?:e|ion)|payment|push|release|purchase|refund|reset|publish|send)(?=\\s+(?:button|screen|page|copy|text|label|icon|menu|notes?|notifications?|history|logs?|tests?|colou?r|polic(?:y|ies)|methods?|rules?|confirmation|dialog|providers?|forms?|flow|automation|scripts?|pipeline))",
].join("|"), "gi");
/** 규칙이나 수단을 정하는 물음('환불 정책을 정할까요?'). 선택지에 '전액 환불'이 있어도 지금 환불하는 것이 아니다. */
const SETS_RULE = /(?:정책|수단|규칙|기준|약관)|(?:결제|환불)\s*(?:방식|방법|서비스|모듈)|\b(?:polic(?:y|ies)|rules?)\b/i;
/** 하지 않는다고 적은 말('배포하지 않기', '삭제 안 함', '지우지 않고'). */
const NOT_DONE = /[가-힣]*(?:배포|삭제|지우|결제|출시|공개|푸시|발송|구매|송금|해지|초기화|되돌리|보내|비우|환불|탈퇴)[가-힣]*?(?:하?지\s*(?:않|말|마|못)[가-힣]*|\s*안\s*(?:함|하|해|할)[가-힣]*|\s*(?:없이|말고))|\b(?:do not|don['’]?t|not|never|without)\s+(?:\w+\s+)?(?:deploy|delet|publish|releas|push|pay|buy|send|remov|reset|refund|revert)\w*/gi;
const acting = (text: string): string => text.replace(NOT_DONE, " ").replace(AS_NAME, " ");
/** 목록 결재의 판정이 모르는 말로 적은 밖으로 내보내는 일과 돈: 스토어 제출, 운영 반영, 게시, 요금제. 이름만 든 물음이 걸리지 않게 하는 일까지 있을 때만 본다. */
const OUTWARD = new RegExp([
  "스토어\\S*\\s*(?:\\S+\\s+)?(?:올리|올릴|제출|등록)|심사\\S*\\s*(?:제출|넣|올리|올릴)|(?:운영|실서버|라이브|프로덕션)\\S*\\s*(?:(?:서버|환경|DB)\\S*\\s*)?(?:올리|올릴|전환|반영|적용|마이그레이션)|게시(?:하|할)",
  "구독(?:하|할|을?\\s*(?:취소|시작))|요금제\\S*\\s*(?:올리|올릴|바꾸|바꿀|변경)|(?:계정|폴더|파일|자료|데이터|백업|기록)\\S*\\s*(?:없애|없앨|제거)",
  "\\bsubmit\\w*\\s+(?:\\w+\\s+){0,4}(?:app store|play store|testflight|review)|\\bgo(?:ing)? live\\b|\\bsubscrib(?:e|ing) to\\b|\\bupgrade\\s+(?:\\w+\\s+){0,2}plan",
].join("|"), "i");
const risky = (text: string): boolean => riskyItem({ title: acting(text), options: [] }) || OUTWARD.test(acting(text));

/** 미루거나 하지 않는 선택지. */
const LATER = /^(?:아니|안\s|하지\s*(?:않|말)|나중|다음에|보류|미루|미룸|기다|멈|중단|그만|거절|반려|내일$|더\s|다시\s*(?:보|확인|검토|생각)|아직)|^(?:no\b|not\b|later|hold|wait|don['’]?t|stop\b|postpone|defer|skip)/i;
/** 지금 그대로 두는 선택지. 뒤에 위험한 일이 이어지면('그대로 두고 배포') 아니다. */
const STAYS = /^(?:취소|그대로|두기|놔두|유지|남기|남겨|보관|건너|생략|고칠|수정|cancel$|keep|leave|as is|needs?\b)/i;
/** 승인하지 않는 선택지인가. '구독을 취소할까요?'의 '취소하기'는 하라는 쪽이다. */
function declines(label: string, title: string): boolean {
  const said = normalizeSpace(label);
  if (LATER.test(said)) return true;
  if (/^(?:취소|cancel)/i.test(said) && /취소|cancel/i.test(title)) return false;
  return (STAYS.test(said) || acting(said) !== said) && !risky(said);
}

/** 하지 말라거나 미루라는 말인가('아니', '취소해', '나중에'). 하라는 말이 섞였으면('아니 그냥 해') 아니다. */
export function turnsDown(words: string, title: string): boolean {
  if (nodOf(words) === "no" || isHold(words) || saysWait(words)) return true;
  return declines(words, title) && !risky(words) && !/그냥|지금|바로|진행|승인|(?:^|\s)(?:해|하자)(?:\s?줘|요)?[.!~]*$/.test(words);
}
/** 일의 이름은 나왔지만 하라는 말이 아니다: 되묻거나('배포하면 어떻게 돼?') 그 앞의 일을 시켰거나('배포 전에 색만 바꿔 줘') 미뤘다. */
export const unsettled = (words: string): boolean => /[?？]\s*$/.test(words) && !ASKS_KINDLY.test(words) || /전에|하면(?!\s*(?:돼|됩))|나중|아직|보류|멈춰|하지\s*(?:마|말)|\b(?:before|later|not yet|hold)\b/i.test(words);

/** 글로 답할 것을 묻는 카드('언제 배포할까요?'). */
const ASKS_OPEN = /언제|어디|무엇|뭐|몇|얼마|어느|어떤|어떻게|누구|시각|날짜|\b(?:when|where|what|which|how|who)\b/i;
/** 무엇을 정했는지 말해 주지 않는 말. 이것뿐이면 '추천대로 해 주세요'처럼 길어도 '응'과 같다. */
const GENERIC = /추천|제안|말씀|[그이]대로|그렇게|이렇게|계획대로|진행|시작|승인|하면|주시면|주세요|합니다|하세요|부탁|드려요?|됩니다|괜찮|좋[가-힣]*|해\s*줘요?|해요?|돼요?|응|네|빨리|지금|바로|그냥|얼른|recommend\w*|please|go ahead|proceed|sounds good/gi;

/** 무엇을 하는지 제목에 없는 카드('이대로 진행할까요?'). 이때만 본문을 본다: 본문은 길어서 지나가는 말에도 걸린다. */
const VAGUE = /^(?:이대로|그대로|이렇게|계획대로|지금|바로|계속|정말|\s)*(?:진행|시작|승인|적용|실행|할까|해도|proceed|continue|go ahead|approve)[^\s]*(?:\s*(?:할까요|될까요|돼요|괜찮을까요|주세요))?[\s?.!]*$/i;
const optionOf = (card: ConsentCard, k: string | null | undefined): DecisionOption | undefined => k ? card.options.find(o => o.k === k.trim()) : undefined;
/** 카드에서 하려는 일을 적은 글. */
function actText(card: ConsentCard, option: DecisionOption | undefined): string {
  const body = "detail" in card ? card.detail : "desc" in card ? card.desc : "";
  const chosen = SETS_RULE.test(card.title) && !risky(card.title) ? [] : [option?.label, option?.desc];
  return [card.title, VAGUE.test(card.title.trim()) ? body : "", ...chosen].filter(Boolean).join("\n");
}
/** 이 답이 되돌리기 어려운 일을 하라는 승인인가. 거절, 보류와 안전한 선택지는 아니다. */
export function approvesRisky(card: ConsentCard, answer: ConsentAnswer): boolean {
  const option = optionOf(card, answer.choice);
  // 없는 선택지와 빈 답은 답을 받는 쪽이 거절한다.
  if (answer.choice ? !option : !answer.note?.trim()) return false;
  if (option ? declines(option.label, card.title) : turnsDown(answer.note!, card.title)) return false;
  return !!(card as Partial<DecisionItem>).irreversible || risky(actText(card, option));
}

// ---- 대표의 말 ----
/** 같은 일을 가리키는 말의 묶음: 카드는 '삭제', 대표는 '지워'라고 한다. noun 은 '…해'가 붙는 말, verb 는 활용한 말의 앞부분이다. */
interface Act { kind: string; noun: RegExp; verb?: RegExp; english: RegExp }
const act = (kind: string, noun: string, verb: string, english: string): Act =>
  ({ kind, noun: new RegExp(noun, "g"), ...(verb ? { verb: new RegExp(verb, "g") } : {}), english: new RegExp(`\\b(?:${english})\\w*`, "gi") });
const ACTS: readonly Act[] = [
  act("out", "배포|출시|푸시|공개|게시|발행|제출", "내보내|내보낼|올려|올리|올릴", "deploy|releas|ship|publish|push|launch|submit"),
  act("delete", "삭제|제거|폐기|초기화", "지워|지우|지울|지움|지웁|비워|비우|비울|없애|없앨", "delet|remov|eras|wip|drop|reset"),
  act("pay", "결제|구매|구입|송금|이체|환불|구독", "(?:^|\\s)사(?=도\\s|자|세요|라|요|\\s?줘)", "pay|buy|purchas|transfer|refund"),
  act("end", "해지|탈퇴|취소", "", "cancel|terminat|unsubscrib"),
  act("send", "발송|전송", "보내|보낼", "send"),
  act("back", "복구|롤백|되돌리기", "되돌려|되돌리|되돌릴|되살려|되살리|되살릴", "revert|restor|undo|roll\\s?back"),
];
const actsIn = (text: string): Set<string> => new Set(ACTS.filter(a => [a.noun, a.verb, a.english].some(words => words && text.search(words) >= 0)).map(a => a.kind));

const FINE = "(?:돼|되(?!는|나|냐|니|려|었)|됩|됨|된|될(?!까|지|는지)(?:\\s*(?:거|것|듯))?(?:\\s*같)?|좋|괜찮|상관\\s*없|무방|문제\\s*없)[가-힣]*";
const GIVE = `(?:줘|주|줄|둬|두|버려|버리|봐)[가-힣]*(?:\\s*${FINE})?`, MAY = `도\\s*${FINE}`;
/** 승인하는 말. */
const APPROVE = "(?:승인|허락|허가|찬성|동의|진행|시작|실행|확정|부탁|오케이|좋|가자|ㅇㅋ|ㅇㅇ|ㄱㄱ)[가-힣]*(?:\\s*(?:해|하|할|합|드려|돼|됩)[가-힣]*)?(?:\\s*(?:줘|주|돼|됩)[가-힣]*)?";
const DO = `(?:하(?:기|자|죠|세요|시죠|십시오|렴)|합시다|합니다|할게요?|할께요?|하면\\s*${FINE}|가(?:자|죠|요|시죠)|해(?:요|라|${MAY}|\\s*${GIVE})?|시켜(?:\\s*${GIVE})?|하셔${MAY}|하시면\\s*${FINE}|하는\\s*(?:걸로|것으로|게)(?:\\s*(?:해|하자|하죠|하시죠|합시다|가자|${FINE}))?|하도록\\s*(?:해|하자|하죠|하세요|합시다)[가-힣]*|고고|ㄱ+|네|응|가즈아)`;
/** 일의 이름 뒤에 와도 그 일을 하라는 말인 것: '배포', '배포 승인해', '배포는 오늘 저녁으로 해 주세요'. '배포 전에 색만 바꿔 줘', '배포하면 어떻게 돼'는 아니다. */
const NOUN_TAIL = new RegExp(`^\\s*(?:을|를|은|는|도|만|까지|건|으?로)?\\s*(?:(?:\\S+(?:으로|로|에|만|까지)|지금|바로|그냥|이제|오늘|내일|추천대로|그대로|이대로|그렇게|먼저|일단|다|쭉)\\s+){0,3}(?:${DO}|${APPROVE}|ok(?:ay)?|go)?$`, "i");
const VERB_TAIL = new RegExp(`^(?:기|자|죠|세요|시죠|십시오|렴|요|라|게요?|시다|셔?${MAY}|시?면\\s*${FINE}|\\s*${GIVE}|(?:는|고)\\s*(?:거|걸|것|건)?[가-힣]*\\s*(?:${DO}|${APPROVE}))?$`);
/** 일의 앞에 와도 되는 영어: 'yes please deploy it', 'go ahead and ship', 'I approve the release'. */
const ENGLISH_HEAD = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|just|go ahead|let['’]?s|let us|you can|you may|can you|could you|would you|i|we|approved?|approving|confirm(?:ed)?|proceed|do|now|the|that|this|it|and|with|to)\b\s*)*$/i;
/** 되묻는 말이 아니라 부탁하는 말의 물음표. */
const ASKS_KINDLY = /줄래|주실래|줄\s*수|주시겠|\b(?:can|could|would|will) you\b/i;
/** 안 한다거나 아직이라는 말이 그 일 바로 앞에 있다. */
const HELD_BACK = /(?:^|\s)(?:안|못|아직|절대|말고)\s*$/;
/** 그 일의 이름 뒤에서 미루거나 묻거나 하지 않는다는 말('배포는 나중에 해', '배포 안 해도 돼', '배포 언제 해'). */
const NOT_NOW = /(?:^|\s)(?:안|못)\s|나중|다음에|이따|아직|언제|왜|어떻게|내가|제가|직접|않|말고|빼고/;
/** 오늘이 아닌 날. '배포는 내일 해'는 지금 하라는 승인이 아니다. 카드가 그날을 물었거나 고른 선택지가 그날이면('내일 아침') 승인이다. */
const OTHER_DAY = /내일|모레|글피|다음\s*(?:주|달|번)|주말|[월화수목금토일]요일|\d+\s*일(?=\s|에|날|$)|\b(?:tomorrow|weekend|next\s+(?:week|month|time)|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/gi;
const daysIn = (text: string): string[] => (text.match(OTHER_DAY) ?? []).map(day => day.replace(/\s/g, "").toLowerCase());
/** 어느 카드에나 있는 단추의 낱말. 이것을 말한 것은 '응'과 같다. */
const PLAIN_LABEL = /^(?:시작|실행|적용|확정|계속|동의|허락|허가|추천|바로|지금|그대로|이대로|하기|할게|좋아|proceed|go|start|continue)/i;
/** 짚는 말이 아닌 채움말. 이것만 앞에 있으면 '지워 줘'의 대상은 카드가 물은 것이다. */
const FILLER = /^(?:그|이|저)(?:거|건|걸|것[가-힣]*)?$|^(?:그럼|그러면|다|싹|싹\s*다|좀|빨리|얼른|우선|먼저|둘|모두|전부|지금|바로|이제|그냥|오늘|일단|확인|했으니|네|응|어|ㅇㅇ|좋아|오케이|ok)$/i;

/** 한 마디씩. '색 바꾸고 배포해', '응, 그리고 …'를 나눠 본다. 물음표는 그 마디에 남긴다. */
const clausesOf = (words: string): string[] => normalizeSpace(words.replace(/\n+/g, ", "))
  .split(/(?<=[?？])|[!,;~…]+|\.(?=\s|$)|그리고|그런데|근데|하지만|(?<=[가-힣](?:고|말고|니까|으니))\s(?!싶|있|나)|\b(?:and|but|then)\b/i).map(c => c.trim()).filter(Boolean);

/** 카드의 이름에서 어느 것인지 알려 주지 못하는 낱말을 뺀 것. */
const namesOf = (text: string): string[] => acting(text).split(/[\s'"「」()?!,]+/).filter(word => Array.from(word).length > 1 && !nodOf(word));
const COMMON = "지금 바로 오늘 이번 모두 전부 전체 다시 이대로 그대로 계속 추천 할까요 새로";
/** 고르는 말의 끝: '저녁으로', '10%만 해 줘', '파란색으로 가자'. */
const PICKS = new RegExp(`(?:(?:으로|로|만|거|걸|안)\\s*)(?:${DO}|${APPROVE}|할게|가자)?[.]?$|(?:^|\\s)(?:${DO}|${APPROVE})$`, "i");

/** 고른 단추의 말을 그대로 하라는 일로 본 것: '전환하기'를 고른 카드의 '전환해'. */
const labelAct = (label: readonly string[]): Act[] => label.map(word => word.replace(/(?:하기|하자|합니다|할게요?)$/, "")).filter(stem => /^[가-힣A-Za-z]{2,}$/.test(stem)).map(stem => act("label", stem, "", stem));

/** 이 마디가 kinds 의 일을 하라는 말인가. goesOn: '배포하고'처럼 다음 말로 이어지는 마디도 받는다. */
function orders(clause: string, kinds: ReadonlySet<string>, names: readonly string[], goesOn: boolean, acts: readonly Act[] = ACTS): boolean {
  if (/[?？]$/.test(clause) && !ASKS_KINDLY.test(clause)) return false;
  const said = clause.replace(AS_NAME, " ").replace(/[?？.]+$/, "").replace(/(?:요\s*)?[ㅋㅎㅠㅜ^]+$/, "").trimEnd();
  for (const { kind, noun, verb, english } of acts) {
    if (!kinds.has(kind)) continue;
    for (const [words, tail] of [[noun, NOUN_TAIL], [verb, VERB_TAIL]] as const) for (const at of words ? said.matchAll(words) : []) {
      const before = said.slice(0, at.index), after = said.slice(at.index + at[0].length);
      if (HELD_BACK.test(before) || NOT_NOW.test(after) || !tail.test(after) && !(goesOn && (words === noun ? /^하고$/ : /^고$/).test(after))) continue;
      // '버튼도 없애 줘'의 없앨 것은 카드가 물은 것이 아니다. 앞말이 있으면 카드의 이름이거나 '그거'여야 한다.
      const object = before.split(/\s+/).filter(word => word && !FILLER.test(word) && !nodOf(word));
      if (words === noun || !object.length || /(?:^|\s)[그이저]\s/.test(before) || namesIt(before, names)) return true;
    }
    for (const at of said.matchAll(english)) if (ENGLISH_HEAD.test(said.slice(0, at.index)) && !/\b(?:not|later|before|after|when|until|if|except|instead|wait|fail\w*|broke\w*|is|was|were|did|has|looks?|went)\b/i.test(said.slice(at.index))) return true;
  }
  return false;
}

/** 대표의 말에 이 카드의 무엇을 승인하는지 드러나는가: 그 일을 하라고 했거나('배포 승인해', '지워도 돼'), 고른 선택지를 말했거나('저녁으로 해'), 제목을 대고 승인했다. */
export function namesApproval(words: string, card: ConsentCard, answer: ConsentAnswer): boolean {
  const option = optionOf(card, answer.choice), text = actText(card, option), names = namesOf([card.title, option?.label].filter(Boolean).join(" "));
  const kinds = actsIn(acting(text)), days = daysIn(text), clauses = clausesOf(words).filter(c => ASKS_OPEN.test(card.title) || daysIn(c).every(day => days.includes(day)));
  // 묶음에 없는 말로 적은 위험한 일('영구', 'irreversible')이면 어느 일이든 하라는 말을 받는다.
  if (clauses.some(c => orders(c, kinds.size ? kinds : new Set(ACTS.map(a => a.kind)), names, !/[?？]/.test(words)))) return true;
  // 글로 답하는 카드('언제 배포할까요?')에 대표가 쓴 말을 그대로 옮긴 답이다. 맞장구가 섞였으면 무엇을 두고 한 말인지 모른다.
  const note = normalizeSpace(answer.note ?? "");
  if ((!option || option.needsNote) && note && !nodOf(note) && (ASKS_OPEN.test(card.title) || Array.from(note.replace(GENERIC, "").replace(/\s/g, "")).length >= 6) && normalizeSpace(words).includes(note) && !clauses.some(c => nodOf(c))) return true;
  const label = option ? namesOf(option.label) : [];
  // 그 일의 이름만으로는 고른 것이 아니다('배포 안 해도 돼', '배포 준비만 해'). 위에서 하라는 말인지 이미 보았다. 이름 말고 다른 낱말이 있으면 그것으로 짚는다.
  const picked = label.filter(word => !actsIn(word).size && !PLAIN_LABEL.test(word)), stems = labelAct(picked);
  if (stems.length && clauses.some(c => orders(c, new Set(["label"]), names, false, stems))) return true;
  // '배포 버튼 색 좋아'의 배포는 버튼의 이름이라 고른 것이 아니다.
  return clauses.map(clause => clause.replace(AS_NAME, " ").trim()).some(clause => !nodOf(clause) && !/[?？]$/.test(clause) && !/(?:말고|빼고|하지\s*마|않)/.test(clause) && (!unsettled(clause) || !!option && unsettled(option.label))
    && (label.some(word => !PLAIN_LABEL.test(word)) && clause === normalizeSpace(option!.label) || picked.length > 0 && !NOT_NOW.test(clause) && namesIt(clause, picked, COMMON) && PICKS.test(clause)
      || namesIt(clause, namesOf(card.title), COMMON) && /승인|허락|허가|진행|\b(?:approved?|proceed|go ahead)\b/i.test(clause) && !/(?:나중|아직|보류|전에|멈)/.test(clause)));
}

/** 여러 결재가 함께 열려 있을 때 이 말이 이 카드를 가리키는가. others 는 같은 말로 승인될 수 있는 다른 카드, asked 는 비서가 바로 앞에서 이 카드를 물었는가. */
export function pointsHere(words: string, card: ConsentCard, others: readonly ConsentCard[], asked: boolean): boolean {
  if (!others.length || /(?:^|\s)(?:둘|셋|다)\s*(?:다\s*)?(?:배포|삭제|지[워우울]|비[워우울]|결제|출시|올|승인|진행|해|보내|공개|푸시)|모두|전부|\b(?:both|all)\b/i.test(words)) return true;
  const mine = namesOf(card.title), theirs = others.flatMap(o => namesOf(o.title));
  if (namesIt(words, mine, theirs.join(" "))) return true;
  return asked && !namesIt(words, theirs, mine.join(" "));
}

/**
 * 이 말로 되돌리기 어려운 결재를 '정해졌다'고 닫아도 되는가(ask_close decided). 무엇을 골랐는지 싣지 않는 길이라 그 일을 하라는 말이거나, 하지 않는다는 말이거나, 안전한 선택지를 짚은 말이면 된다.
 * 목록 결재는 남은 항목 가운데 되돌리기 어려운 것마다 본다.
 */
export function settlesRisky(words: string, decision: Pick<Decision, "title" | "options" | "items"> & { detail?: string }): boolean {
  const cards: ConsentCard[] = decision.items ? decision.items.filter(item => !item.answer) : [decision];
  return cards.every(card => {
    const answers: ConsentAnswer[] = card.options.length ? card.options.map(o => ({ choice: o.k })) : [{ note: card.title }];
    if (!answers.some(answer => approvesRisky(card, answer)) || turnsDown(words, card.title)) return true;
    return answers.some(answer => namesApproval(words, card, answer));
  });
}
