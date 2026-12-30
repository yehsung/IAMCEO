// 0.5.0 영어 문구: 영어 화면·영어 터미널에 한국어가 새지 않는지, 날짜 앞의 on 이 맞는지 본다. 한국어 글은 예전 그대로다.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { mustRender, textRef } from "../shared/server-text.ts";
import { serverError } from "../server/cli-text.ts";
import { describeWhen, inSentence } from "../server/schedule-time.ts";
import { detailParam } from "../server/text-refs.ts";

const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
const before = process.env.IAMCEO_LANG;
afterEach(() => { if (before === undefined) delete process.env.IAMCEO_LANG; else process.env.IAMCEO_LANG = before; });

describe("코드 없이 문장만 가는 글", () => {
  // 앱은 문장이 이 표의 ko 와 같을 때만 영어로 바꾼다. 서버 쪽 문장을 고치면 여기서 걸린다.
  const SOURCES: Record<string, string> = {
    note_connection_: "server/store.ts", note_engine_missing: "server/orchestrator.ts", note_preview_: "server/delivery-recovery.ts", note_send_or_dismiss: "server/delivery-recovery.ts",
    note_restored_message: "server/restore.ts", note_todo_dropped: "server/flows/owner.ts", note_no_preview: "server/local-files.ts", note_my_iphone: "server/push/store.ts", note_terminal_: "server/terminal-stream.ts",
  };
  test("표의 한국어는 서버가 보내는 문장과 글자까지 같다", () => {
    let seen = 0;
    for (const [code, text] of Object.entries(ERROR_CODES)) {
      const source = Object.entries(SOURCES).find(([prefix]) => code.startsWith(prefix))?.[1];
      if (!source) continue;
      seen++;
      expect({ code, found: read(source).includes(text.ko) }).toEqual({ code, found: true });
    }
    expect(seen).toBe(23);
  });
  test("이름이 낀 두 안내의 꼴을 앱이 안다", () => {
    const server = read("server/orchestrator.ts"), app = read("native/Sources/IAMCEO/Services/ServerErrorDisplay.swift");
    expect(server).toContain('`${josa(member.name, "이")} 닫혔습니다`');
    expect(server).toContain("`${member.name}이 wait 를 부르면 전달됩니다`");
    for (const tail of ["이 닫혔습니다", "가 닫혔습니다", "이 wait 를 부르면 전달됩니다"]) expect(app).toContain(`"${tail}"`);
  });
});

describe("글에 넣는 까닭", () => {
  const show = (detail: string, lang: "ko" | "en") => mustRender(textRef("activity.compact_failed", { detail: detailParam(detail) }), lang);
  test("아는 문장은 두 언어로, 모르는 문장은 받은 그대로. 한국어는 늘 받은 그대로", () => {
    const known = ERROR_CODES.interrupt_no_turn.ko;
    expect(show(known, "ko")).toBe(`압축 실패: ${known}`);
    expect(show(known, "en")).toBe(`Compaction failed: ${ERROR_CODES.interrupt_no_turn.en}`);
    expect(show("CLI said no", "en")).toBe("Compaction failed: CLI said no");
    expect(show("CLI said no", "ko")).toBe("압축 실패: CLI said no");
  });
  test("코드로 옮긴 활동 줄의 한국어는 예전 글과 같다", () => {
    const params = { n: "2", label: "Yes", summary: "Bash" };
    expect(mustRender(textRef("activity.approval_chosen", params), "ko")).toBe("대표가 승인 창에서 2번 'Yes' 을 골랐습니다 · Bash");
    expect(mustRender(textRef("activity.approval_chosen", params), "en")).toBe("You chose 2. 'Yes' at the approval prompt · Bash");
    expect(mustRender(textRef("activity.compact_failed", { detail: textRef("why.compact_stopped") }), "ko")).toBe("압축 실패: 대표가 압축을 중단했습니다");
    expect(mustRender(textRef("activity.compact_failed", { detail: textRef("why.compact_ended") }), "ko")).toBe("압축 실패: AI 도구가 압축이 끝났거나 실패했다고 알렸습니다");
    expect(mustRender(textRef("activity.compact_wait_released"), "ko")).toBe("사용자 확인으로 압축 대기를 해제했습니다");
    expect(mustRender(textRef("word.error"), "ko")).toBe("오류");
  });
});

describe("명령줄의 서버 오류", () => {
  const body = { error: ERROR_CODES.project_not_found.ko, code: "project_not_found" };
  test("영어 터미널은 코드의 영어 문장, 한국어 터미널은 받은 문장", () => {
    process.env.IAMCEO_LANG = "en";
    expect(serverError(body, 404)).toBe(ERROR_CODES.project_not_found.en);
    expect(serverError({ error: "이름이 낀 문장", code: "project_not_found" }, 404)).toBe("이름이 낀 문장");
    expect(serverError(null, 500)).toBe("Server error (500)");
    process.env.IAMCEO_LANG = "ko";
    expect(serverError(body, 404)).toBe(ERROR_CODES.project_not_found.ko);
  });
});

describe("영어 날짜 앞의 on", () => {
  test("today·tomorrow 앞에는 붙이지 않는다. 한국어는 그대로", () => {
    expect(inSentence("tomorrow at 9:00 AM", "en")).toBe("tomorrow at 9:00 AM");
    expect(inSentence("today at 9:00 AM", "en")).toBe("today at 9:00 AM");
    expect(inSentence("Mon, Dec 28 at 9:00 AM", "en")).toBe("on Mon, Dec 28 at 9:00 AM");
    expect(inSentence("12월 28일 오전 9시", "ko")).toBe("12월 28일 오전 9시");
  });
  test("한 번만 하는 예약의 말", () => {
    const now = Date.parse("2026-12-25T00:00:00Z"), next = Date.parse("2026-12-31T00:00:00Z");
    const say = describeWhen({ repeat: "once", date: "2026-12-31", time: "09:00", timeZone: "Asia/Seoul" } as never, next, now, "en", { title: "Stock count" });
    expect(say).toStartWith("I'll do \"Stock count\" on ");
  });
});
