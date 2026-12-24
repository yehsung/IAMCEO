// 0.4.0: 대표 글이 맞장구뿐인가(server/owner-nods.ts). 다른 말이 한 마디라도 섞이면 맞장구가 아니다.
import { expect, test } from "bun:test";
import { nodOf, nodToOffer, pointsTo, saysWait, takesIt } from "../server/owner-nods.ts";

const CASES: Record<string, readonly string[]> = {
  yes: ["응", "네", "예", "ㅇㅇ", "ㅇㅋ", "ㅇㅋㅋㅋ", "ㅇㅇㅋㅋ", "좋아", "좋아요!", "그래", "그렇게 해 줘", "그렇게 해주세요.", "네, 좋습니다", "응 고마워", "고마워 그렇게 해", "ㅇㅇ ㄱㄱ", "오케이~", "OK", "ok, go ahead", "Sure!", "👍", "네 ㅎㅎ", "아 네네", "해 줘", "진행해 줘", "진행", "승인", "승인할게요", "하자", "그대로 해", "그대로 진행해 줘", "이대로 하자", "네 진행해 주세요", "proceed"],
  no: ["아니", "아니야", "괜찮아", "괜찮아요~", "됐어", "하지 마", "하지 마세요", "네 괜찮아요", "아니 됐어", "아 괜찮아요", "No thanks", "🙅", "안 해도 돼"],
  thanks: ["고마워", "고마워!!", "정말 고마워요 ㅎㅎ", "알겠어", "수고했어", "감사합니다", "thanks", "Thank you so much", "🙏", "ㅋㅋㅋ", "확인", "확인했어요"],
};
test("맞장구 표", () => {
  for (const [want, texts] of Object.entries(CASES)) for (const text of texts) expect({ text, nod: nodOf(text) }).toEqual({ text, nod: want as never });
});
test("다른 말이 섞이면 맞장구가 아니다", () => {
  for (const text of ["", "  ", "보고는 짧게 해 줘", "추천대로 해", "응 그런데 색은 바꿔 줘", "네이버에 올려 줘", "아이콘 바꿔", "좋아요 버튼 만들어 줘", "그래프 그려 줘", "어디까지 됐어?", "확인해 줘", "다음", "정말", "2번", "응 앞으로 짧게 해 줘", "배포 진행해 줘", "그대로 둬", "승인 카드 보여 줘", "no problem with the build", "응".repeat(41)]) {
    expect({ text, nod: nodOf(text) }).toEqual({ text, nod: null });
  }
});
test("'그대로 해'는 제안에 좋다는 답이 아니고, '응'만으로는 추천을 받는 말이 아니다", () => {
  expect(["그대로 해", "이대로 진행해 줘", "그렇게 해", "진행해 줘"].map(nodToOffer)).toEqual([null, null, "yes", "yes"]);
  for (const text of ["그렇게 해 줘", "응 그렇게 해", "네, 그대로 진행해 주세요", "승인", "하자", "Go ahead"]) expect({ text, it: takesIt(text) }).toEqual({ text, it: true });
  for (const text of ["응", "좋아", "고마워", "괜찮아", "해 줘"]) expect({ text, it: takesIt(text) }).toEqual({ text, it: false });
});
test("여럿 가운데 어느 것인지 드러내는 말", () => {
  const names = ["운영에 배포할까요", "a", "네, 진행", "b", "색은 회색"];
  for (const text of ["배포해 줘", "회색으로", "색은 그걸로", "b로", "첫 번째 것", "추천대로", "둘 다", "both"]) expect({ text, it: pointsTo(text, names) }).toEqual({ text, it: true });
  for (const text of ["진행하지 뭐", "빨리 해 줘", "그걸로", "바로 부탁", "배경은 빼고", "building"]) expect({ text, it: pointsTo(text, names) }).toEqual({ text, it: false });
});
test("긴 글도 바로 끝난다", () => {
  const start = performance.now();
  nodOf(`${"네".repeat(39)}가`);
  nodOf("어".repeat(5_000));
  expect(performance.now() - start).toBeLessThan(50);
});

test("기다리라는 말과 '나중에'·'기다리지 마'를 가른다", () => {
  for (const text of ["기다려", "그건 기다려 줘", "잠깐 기다려요", "멈춰 줘", "그 결재는 보류", "시작하지 마", "시작하지 말아 줘", "Wait", "Hold it"]) expect({ text, it: saysWait(text) }).toEqual({ text, it: true });
  for (const text of ["나중에", "괜찮아", "잠깐만", "응", "기다리지 마", "안 기다려도 돼", "기다려 줄 필요 없어", "보류하지 마", "don't wait", "No need to wait"]) expect({ text, it: saysWait(text) }).toEqual({ text, it: false });
});
