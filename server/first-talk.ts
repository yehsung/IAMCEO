// 0.4.0 비서의 도구 first_talk: 비서가 먼저 거는 말(아침 브리핑·제안)을 대표의 말로 켜고 끄고 시각을 바꾼다. 저장은 앱의 스위치와 같은 길(project-flow.ts)이다.
// 되돌리기 쉬운 설정이라 원문을 받지 않고, 근거인 대표 글이 방금 쓴 것인지만 본다.
import { z } from "zod";
import type { Member, ProjectFlowPatch } from "../shared/types.ts";
import { briefings } from "./opener-consent.ts";
import { projectFlows, V040_READY } from "./project-flow.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { clockText, isTime, localAt, zonedToUtc } from "./schedule-time.ts";
import { ApiError, type Store } from "./store.ts";

/** 근거인 대표 글은 이 안에 쓴 것이어야 한다. */
const SOURCE_FRESH_MS = 12 * 3_600_000;

/** 이 직원이 first_talk 를 받는가. 스위치를 꺼도 도구는 남는다(말로 다시 켤 수 있어야 한다). */
export function mayFirstTalk(store: Pick<Store, "secretaryModeOn">, member: Pick<Member, "kind" | "projectId">): boolean {
  return (V040_READY.briefing || V040_READY.suggestions) && member.kind === "secretary" && store.secretaryModeOn(member.projectId);
}

export const FirstTalkSchema = z.strictObject({
  briefing: z.boolean().optional().describe("아침 브리핑을 켜거나 끈다"),
  briefing_time: z.string().max(5).optional().describe("브리핑 시각 HH:MM, 24시간"),
  suggestions: z.boolean().optional().describe("먼저 하는 제안을 켜거나 끈다"),
  source_message_id: z.string().max(100).describe("그렇게 말한 대표 글 번호"),
});
export type FirstTalkArgs = z.output<typeof FirstTalkSchema>;

export async function runFirstTalk(store: Store, member: Member, a: FirstTalkArgs, now = Date.now()): Promise<string> {
  const id = a.source_message_id.trim().replace(/^#/, ""), message = store.getMessage(id);
  if (!message || message.projectId !== member.projectId || !message.mine || !message.body.trim() || message.channel === "team") throw new ApiError(400, `이 프로젝트에서 대표가 너에게 쓴 글이 아닙니다: ${id}`, "request_source_not_owner");
  if (scheduledRun(store.db, id)) throw new ApiError(409, "예약으로 들어온 글로는 바꿀 수 없습니다. 지금 할 일만 합니다", "schedule_from_run");
  if (now - Date.parse(message.at) > SOURCE_FRESH_MS) throw new ApiError(409, "12시간 안에 대표가 한 말로만 바꿀 수 있습니다. 대표에게 다시 물으세요", "schedule_source_stale");
  if (a.briefing_time !== undefined && !isTime(a.briefing_time)) throw new ApiError(400, `briefing_time 을 읽을 수 없습니다: ${a.briefing_time}. HH:MM(24시간)으로 주세요`, "schedule_time_invalid");
  if (a.briefing === undefined && a.briefing_time === undefined && a.suggestions === undefined) throw new ApiError(400, "briefing·briefing_time·suggestions 가운데 바꿀 것을 주세요", "invalid_body");
  if ((a.briefing !== undefined || a.briefing_time !== undefined) && !V040_READY.briefing || a.suggestions !== undefined && !V040_READY.suggestions) throw new ApiError(400, "이 서버에서는 아직 바꿀 수 없습니다", "invalid_body");
  // 시각만 말했으면 그 시각에 받겠다는 말이다.
  const briefing = a.briefing ?? (a.briefing_time !== undefined ? true : undefined);
  const patch: ProjectFlowPatch = { ...(briefing !== undefined ? { briefing } : {}), ...(a.briefing_time !== undefined ? { briefingTime: a.briefing_time } : {}), ...(a.suggestions !== undefined ? { suggestions: a.suggestions } : {}) };
  const flow = await projectFlows(store).set(member.projectId, patch), ko = store.reportLang() === "ko";
  const says: string[] = [];
  if (briefing === false) says.push(ko ? "아침 브리핑을 껐어요" : "I've turned off the morning briefing");
  if (briefing) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, today = localAt(now, zone).date, clock = clockText(flow.briefingTime, ko ? "ko" : "en");
    const left = zonedToUtc(today, flow.briefingTime, zone) > now && !briefings(store.db, "project_id = ? AND key = ? AND state <> 'waiting'", member.projectId, today).length;
    says.push(ko ? `${left ? "오늘" : "내일"}부터 ${clock}에 정리해 드릴게요` : `I'll send you a briefing at ${clock}, starting ${left ? "today" : "tomorrow"}`);
  }
  if (a.suggestions !== undefined) says.push(ko ? (a.suggestions ? "필요해 보이는 일이 있으면 먼저 여쭤볼게요" : "먼저 제안하지 않을게요") : a.suggestions ? "I'll speak up when something looks worth doing" : "I won't make suggestions anymore");
  return JSON.stringify({ say: says.join(". "), briefing: flow.briefing, briefing_time: flow.briefingTime, suggestions: flow.suggestions });
}
