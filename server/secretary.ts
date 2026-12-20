// 0.3.0 비서 모드의 공통 조각(.pumasi/secretary/SPEC-0.3.0.md). 여러 모듈이 함께 쓰는 판정과 AI 에게 주는 글만 둔다.
// 설정 저장·조회는 Store(getSecretaryMode·setSecretaryMode·getSecretary·getOwnerFacing·messageChannelFor), 세션 띄우기·잠재우기는
// Orchestrator(setSecretaryMode·ensureSecretary)가 맡는다. AI 에게 주는 글이라 shared/server-text.ts 에 넣지 않는다(그 파일의 원칙).
import type { Member } from "../shared/types.ts";
import { formatSystem } from "./delivery-text.ts";
import { secretaryModeWorkerText } from "./roles.ts";
import type { Store } from "./store.ts";

/**
 * 비서 모드의 PM(모드가 켜진 프로젝트의 총괄)인가. PM 은 대표에게 직접 말하지 않는다: 대표에게 알릴 것은 owner_notify 로 남기고 비서가 전한다.
 * 모드가 꺼진 프로젝트의 총괄·본사 AI·비서·팀장은 아니다.
 */
export function isPm(store: Pick<Store, "secretaryModeOn">, member: Pick<Member, "kind" | "projectId">): boolean {
  return member.kind === "conductor" && store.secretaryModeOn(member.projectId);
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

/** 보고 보완 글(예전 머리와 PM 머리 모두)이 잇는 앞 실행 id. */
export const REPORT_SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의 결과(?:만 post로|를 owner_notify로)/;

/**
 * 비서 모드를 켜거나 껐을 때 이미 깨어 있는 팀장에게 다음 봉투와 함께 싣는 안내(깨우지 않는 시스템 글, project-rules.ts takeRuleNotice).
 * 떠 있는 세션은 지침 파일을 다시 읽지 않아, 켜진 뒤의 '[대표 답(비서 전달) …]' 읽는 법(지침의 '비서 모드' 절)을 다시 열릴 때까지 몰랐다.
 * 켜짐은 지침과 같은 문장(parts/secretary-mode-worker.md)을, 꺼짐은 그 절을 더 따르지 않는다는 것을 싣는다. conductor 는 총괄(PM) 이름.
 */
export function secretaryModeWorkerNotice(enabled: boolean, conductor: string): string {
  return enabled
    ? formatSystem(`이 프로젝트가 비서 모드로 바뀌었습니다. 지침에는 아직 없으니 지금부터 아래를 함께 따른다(세션이 다시 열리면 지침의 '비서 모드' 절에 들어 있다).\n${secretaryModeWorkerText(conductor)}`)
    : formatSystem(`이 프로젝트의 비서 모드가 꺼졌습니다. 대표는 다시 총괄(${conductor})에게 직접 말한다. 지침이나 앞 안내의 '비서 모드' 내용은 더 따르지 않는다(네 post 는 다시 대표 대화에 남는다). 입력 구분·승인·보고는 그대로다.`);
}
