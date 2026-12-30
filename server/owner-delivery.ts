// 대표 글 하나를 팀원에게 넣을 글로 만드는 곳. 데이터 폴더(home)와 저장소만 있으면 된다: 대표 쪽 흐름(flows/owner.ts)과, 서버가 뜨기 전에 도는
// 전환(secretary-adopt.ts)이 함께 쓴다.
import { constants, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Attachment, Member, Message } from "../shared/types.ts";
import { formatUserMessage, normalizeSpace } from "./delivery-text.ts";
import { sanitizeName } from "./files.ts";
import { gitHubText } from "./github-context.ts";
import { quotedId, quoteLine } from "./message-quote.ts";
import { askLines } from "./owner-asks.ts";
import { briefingBefore } from "./opener-consent.ts";
import { BRIEFING_REPLY_LINE } from "./opener-text.ts";
import { reviewCode, reviewCount } from "./review-notes.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { scheduledContext } from "./schedule-runs.ts";
import type { Store } from "./store.ts";
import { viewedDecisionLine } from "./viewed-file.ts";

/** 그 팀원이 받은 첨부가 놓이는 폴더. */
export const inboxDir = (home: string, memberId: string): string => join(home, "inbox", memberId);

/** 첨부를 그 직원의 폴더로 복제한다. CLI 는 이 폴더만 승인 없이 읽고, 다른 프로젝트의 첨부는 열지 않는다. 복제하지 못한 것은 원래 경로 그대로다. */
export function attachmentsFor(home: string, member: Pick<Member, "id">, attachments: Attachment[]): Attachment[] {
  if (attachments.length === 0) return attachments;
  const dir = inboxDir(home, member.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const give = (a: Attachment): Attachment => {
    // 전에 올라온 첨부의 이름에는 위험한 글자가 남아 있을 수 있다. 전달 글에 들어가는 경로는 이 이름으로 만든다.
    const dest = join(dir, `${a.id}-${sanitizeName(a.name)}`);
    try {
      // 링크가 아니라 복제(APFS 는 공간을 더 쓰지 않는다)로 준다. 링크면 팀장이 받은 파일을 제자리에서 고칠 때 대표의 원본도 바뀌고, 크기가 달라진
      // 원본 때문에 정기 백업까지 실패한다. 예전에 링크로 준 것은 다시 전달할 때 복제로 바꾼다.
      const given = statSync(dest, { throwIfNoEntry: false }), source = given && given.nlink > 1 ? statSync(a.path) : null;
      if (!given || (source && source.ino === given.ino && source.dev === given.dev)) {
        const temp = `${dest}.${process.pid}.tmp`;
        rmSync(temp, { force: true });
        copyFileSync(a.path, temp, constants.COPYFILE_FICLONE);
        renameSync(temp, dest);
      }
      return { ...a, path: dest };
    } catch {
      return a; // 원본이 사라졌으면 그대로 알린다. 읽는 쪽에서 오류가 보인다.
    }
  };
  return attachments.map(a => a.scenes ? { ...give(a), scenes: { ...a.scenes, sheets: a.scenes.sheets.map(give) } } : give(a));
}

/** 대표 말이 아닌 자료를 전달 글 끝에 붙인다. copy 는 총괄에게 보내는 알림 사본: 의견을 단 코드 대신 개수만 적는다. */
export function messageContext(store: Store, message: Message, copy = false): string {
  // 0.5.1: 어느 글에 단 답장인지가 맨 앞이다. 답장이 아닌 글은 그대로다.
  return quoteLine(store, message) + otherContext(store, message, copy);
}
function otherContext(store: Store, message: Message, copy: boolean): string {
  const review = (copy ? reviewCount(store.db, message.id) : scheduledContext(store, message) + openerContext(store, message) + reviewCode(store.db, message.id)) + gitHubText(store.db, message.id, copy);
  if (!message.contextFileId) return review;
  const file = store.getFile(message.contextFileId);
  return file && file.projectId === message.projectId ? `\n[시스템 자료 맥락 · 대표 원문 아님]\n대표가 보던 자료: ${file.title.replace(/[\r\n]+/g, " ")} (${file.id})${copy || message.targetMemberId ? "" : viewedDecisionLine(store, message)}${review}` : review;
}

/** 비서가 먼저 건 말에 대꾸한 글이면 무엇에 대한 대꾸인지. 예약으로 들어온 글은 대꾸가 아니다. */
function openerContext(store: Store, message: Message): string {
  const briefing = message.targetMemberId || scheduledRun(store.db, message.id) ? null : briefingBefore(store.db, message.id);
  if (!briefing) return "";
  // 다 만들고 반영하지 않은 일도 브리핑의 '정할 것'이다.
  const line = quotedId(store.db, message.id) ? BRIEFING_REPLY_LINE.replace("바로 앞 비서 글은", "대표가 답장한 비서 글은") : BRIEFING_REPLY_LINE;
  return briefing.facts.decide?.length || store.listOpenDecisions(message.projectId).some(d => d.kind !== "usage_limit" && d.kind !== "tool_permission") ? line : "";
}

/** 대표 글을 이 팀원에게 넣을 글. direct 는 대표가 그 팀장을 골라 보낸 글인가. given 은 그 팀원의 폴더로 이미 복제한 첨부다(주지 않으면 여기서 복제한다). */
export function ownerMessageText(store: Store, home: string, member: Pick<Member, "id">, message: Message, direct = false, given = attachmentsFor(home, member, message.attachments)): string {
  return formatUserMessage(message.body, given, message.id, direct, store.secretaryModeOn(message.projectId)) + messageContext(store, message) + (direct ? "" : askLines(store, member, message));
}

/** 줄 첨부(attachmentsFor 의 답) 가운데 열 수 없는 것을 알리는 줄. 다 있으면 빈 글이다. */
export function lostAttachments(given: Attachment[]): string {
  const lost = given.filter(a => !existsSync(a.path)).map(a => normalizeSpace(a.name));
  return lost.length ? `\n[시스템] 첨부 원본을 찾지 못했다: ${lost.join(", ")}. 꼭 필요하면 대표에게 다시 달라고 한다.` : "";
}
