// 0.5.0 비서 AI 자동 전환의 글: 풀리는 때를 알 때와 모를 때, 고를 AI 가 하나일 때와 여럿일 때, 조사.
import { describe, expect, test } from "bun:test";
import { renderServerText } from "../shared/server-text.ts";
import { aiNoticeText, answerChoices, NOTICE_EVENT, type AiNotice } from "../server/secretary-ai-text.ts";

const at = "2026-12-31T18:02:00.000Z";
const say = (notice: AiNotice, about: Partial<Parameters<typeof aiNoticeText>[1]> = {}, lang: "ko" | "en" = "ko") =>
  renderServerText(aiNoticeText(notice, { from: "gemini", to: "claude", resetsAt: at, ...about }), lang)!;

describe("비서 AI 자동 전환의 글", () => {
  test("모든 글이 두 언어로 다 채워진다", () => {
    for (const notice of Object.keys(NOTICE_EVENT) as AiNotice[]) for (const lang of ["ko", "en"] as const) for (const resetsAt of notice === "soon" ? [at] : [at, null]) {
      const text = say(notice, { resetsAt }, lang);
      expect(text).toBeString(); expect(text).not.toMatch(/[{}]/); expect(text).not.toContain("undefined");
    }
  });
  test("풀리는 때를 모르면 때를 말하지 않는다", () => {
    expect(say("switched", { resetsAt: null })).toBe("Gemini 사용 한도가 차서 지금부터 Claude로 답할게요. 한도가 풀리면 Gemini로 돌아가요.");
    expect(say("switched")).toMatch(/(12월 31일|1월 1일) (오전|오후)/);
  });
  test("고를 AI 가 여럿이면 이름 대신 다른 AI 라고 묻고, 하나면 그 회사까지 말한다", () => {
    expect(say("ask", { to: null, choices: ["claude"] })).toContain("대화와 진행 상황이 Anthropic으로 전송되고, Claude 사용 한도");
    expect(say("ask", { to: null, choices: ["codex"], from: "claude" })).toContain("OpenAI로 전송");
    const many = say("ask", { to: null, choices: ["claude", "codex"] });
    expect(many).toContain("다른 AI로 답할까요"); expect(many).not.toContain("Claude");
  });
  test("카드의 선택지", () => {
    expect(answerChoices(["claude", "codex"]).map(o => [o.k, renderServerText(o.label, "ko"), renderServerText(o.label, "en")])).toEqual([
      ["model:@claude", "비서는 Claude로 답하기", "Assistant answers with Claude"], ["model:@codex", "비서는 Codex로 답하기", "Assistant answers with Codex"],
      ["model:@wait", "풀릴 때까지 기다리기", "Wait for the reset"]]);
  });
});
