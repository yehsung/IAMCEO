// 0.4.0: 대표 글이 맞장구뿐인가(server/owner-nods.ts). 다른 말이 한 마디라도 섞이면 맞장구가 아니다.
import { expect, test } from "bun:test";
import { nodOf } from "../server/owner-nods.ts";

const CASES: Record<string, readonly string[]> = {
  yes: ["응", "네", "예", "ㅇㅇ", "ㅇㅋ", "ㅇㅋㅋㅋ", "ㅇㅇㅋㅋ", "좋아", "좋아요!", "그래", "그렇게 해 줘", "그렇게 해주세요.", "네, 좋습니다", "응 고마워", "고마워 그렇게 해", "ㅇㅇ ㄱㄱ", "오케이~", "OK", "ok, go ahead", "Sure!", "👍", "네 ㅎㅎ", "아 네네", "해 줘"],
  no: ["아니", "아니야", "괜찮아", "괜찮아요~", "됐어", "하지 마", "하지 마세요", "네 괜찮아요", "아니 됐어", "아 괜찮아요", "No thanks", "🙅", "안 해도 돼"],
  thanks: ["고마워", "고마워!!", "정말 고마워요 ㅎㅎ", "알겠어", "수고했어", "감사합니다", "thanks", "Thank you so much", "🙏", "ㅋㅋㅋ", "확인", "확인했어요"],
};
test("맞장구 표", () => {
  for (const [want, texts] of Object.entries(CASES)) for (const text of texts) expect({ text, nod: nodOf(text) }).toEqual({ text, nod: want as never });
});
test("다른 말이 섞이면 맞장구가 아니다", () => {
  for (const text of ["", "  ", "보고는 짧게 해 줘", "추천대로 해", "응 그런데 색은 바꿔 줘", "네이버에 올려 줘", "아이콘 바꿔", "좋아요 버튼 만들어 줘", "그래프 그려 줘", "어디까지 됐어?", "확인해 줘", "다음", "정말", "2번", "응 앞으로 짧게 해 줘", "no problem with the build", "응".repeat(41)]) {
    expect({ text, nod: nodOf(text) }).toEqual({ text, nod: null });
  }
});
test("긴 글도 바로 끝난다", () => {
  const start = performance.now();
  nodOf(`${"네".repeat(39)}가`);
  nodOf("어".repeat(5_000));
  expect(performance.now() - start).toBeLessThan(50);
});
