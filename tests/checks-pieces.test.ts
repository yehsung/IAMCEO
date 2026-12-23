// 0.3.5 T3: 대표 글 조각 나누기, 항목이 덮지 않은 말, 원문 자리(UTF-16). 예문은 모두 지어낸 글이다.
import { describe, expect, test } from "bun:test";
import { askPieces, findQuote, fold, hasAsk, letters, noise, pieces, quotePlaces, rangeOf, uncovered } from "../server/checks/pieces.ts";

const cut = (body: string, list = pieces(body)) => list.map(r => body.slice(r.start, r.end));
const left = (body: string, ...quotes: string[]) => cut(body, uncovered(body, quotes.map(q => {
  const r = findQuote(body, q);
  if (!r) throw new Error(`인용 없음: ${q}`);
  return r;
})));

describe("조각 나누기", () => {
  test("줄, 문장 부호 뒤, 이음말 앞에서 자른다", () => {
    expect(cut("첫 화면부터 살펴봐. 버튼도 키워줘 그리고 소리도 켜줘\n글씨 줄여줘 아 맞다 로그인도 고쳐줘")).toEqual(
      ["첫 화면부터 살펴봐.", "버튼도 키워줘", "그리고 소리도 켜줘", "글씨 줄여줘", "아 맞다 로그인도 고쳐줘"]);
    expect(cut("색을 바꿔줘 추가로 간격도 넓혀줘 그담에 배포해줘")).toEqual(["색을 바꿔줘", "추가로 간격도 넓혀줘", "그담에 배포해줘"]);
  });
  test("빈칸 없이 붙은 문장도 자르고, 이름씨 사이의 '그리고'와 주소는 자르지 않는다", () => {
    expect(cut("소리 켜줘.글씨도 키워줘")).toEqual(["소리 켜줘.", "글씨도 키워줘"]);
    expect(cut("사과 그리고 배 그림을 넣어줘")).toEqual(["사과 그리고 배 그림을 넣어줘"]);
    expect(cut("https://example.com/a.b?c=1.5 보고 고쳐줘")).toHaveLength(1);
  });
  test("링크·웃음·번호·짧은 토막은 뜻 없는 조각이고, 짧아도 시키는 말은 남는다", () => {
    for (const s of ["https://example.com/very/long/path", "ㅋㅋㅋㅋ", "3쪽", "1.", "2)", "1-2", "아 진짜", "👍🏽", "ㅇㅇ 좋아"]) expect([s, noise(s)]).toEqual([s, true]);
    for (const s of ["빼", "해줘", "소리 켜고 넣어줘", "왜 이렇게 느린 거야"]) expect([s, noise(s)]).toEqual([s, false]);
    expect(cut("ㅋㅋㅋ\nhttps://example.com/x\n3쪽\n빼\n글씨가 너무 작아", askPieces("ㅋㅋㅋ\nhttps://example.com/x\n3쪽\n빼\n글씨가 너무 작아"))).toEqual(["빼", "글씨가 너무 작아"]);
    expect(askPieces("")).toEqual([]);
    expect(hasAsk("오른쪽으로 옮기고 배포")).toBe(true);
    expect(hasAsk("오늘 날씨가 참 좋다")).toBe(false);
  });
});

describe("덮이지 않은 말", () => {
  test("예 13: 첫 문장만 나누면 나머지가 드러난다", () => {
    const memo = "첫 화면부터 살펴봐. 또한 오른쪽 메뉴 간격이 제법 넓으니 살짝 줄여도 될듯";
    expect(left(memo, "첫 화면부터 살펴봐")).toEqual(["또한 오른쪽 메뉴 간격이 제법 넓으니 살짝 줄여도 될듯"]);
    expect(left(memo, "첫 화면부터 살펴봐", "또한 오른쪽 메뉴 간격이 제법 넓으니 살짝 줄여도 될듯")).toEqual([]);
  });
  test("한 조각을 일부만 인용하면 남은 글자가 6개 이상일 때 드러난다", () => {
    const body = "글자 크기좀 줄여놓고 아래쪽에 닫기 단추 둬";
    expect(left(body, "글자 크기좀 줄여놓고")).toEqual(["아래쪽에 닫기 단추 둬"]);
    expect(left(body, "아래쪽에 닫기 단추 둬")).toEqual(["글자 크기좀 줄여놓고"]);
    // 남은 '해줘'·'꼭' 은 드러내지 않는다.
    expect(left("사운드를 전부 켜줘 꼭", "사운드를 전부 켜")).toEqual([]);
    expect(left("앞 화면 색 고쳐줘, 뒤 화면 글씨도 키워줘, 끝", "뒤 화면 글씨도 키워줘")).toEqual(["앞 화면 색 고쳐줘"]);
  });
  test("항목이 없으면 뜻 있는 조각 전부다", () => {
    expect(cut("소리 켜줘. ㅋㅋ\n글씨 키워줘", uncovered("소리 켜줘. ㅋㅋ\n글씨 키워줘", []))).toEqual(["소리 켜줘.", "글씨 키워줘"]);
  });
});

describe("원문 자리", () => {
  const plain = "그림문자 넣어줘 그리고 배경도 바꿔줘";
  test("그림문자·CRLF·조합형 한글이 섞여도 자리가 맞다", () => {
    const body = "👨‍👩‍👧 가족 그림 넣어줘\r\n\r\n🏳️‍🌈 깃발도 키워줘 그리고 👍🏽 단추 고쳐줘";
    expect(cut(body)).toEqual(["👨‍👩‍👧 가족 그림 넣어줘", "🏳️‍🌈 깃발도 키워줘", "그리고 👍🏽 단추 고쳐줘"]);
    expect(left(body, "가족 그림 넣어줘", "깃발도 키워줘")).toEqual(["그리고 👍🏽 단추 고쳐줘"]);
    const nfd = plain.normalize("NFD");
    expect(nfd.length).toBeGreaterThan(plain.length);
    expect(cut(nfd)).toEqual(cut(plain).map(s => s.normalize("NFD")));
    expect(left("👍🏽 " + nfd, "그림문자 넣어줘")).toEqual(["그리고 배경도 바꿔줘".normalize("NFD")]);
    expect(letters(nfd)).toBe(letters(plain));
  });
  test("fold 의 자리는 한 글자도 어긋나지 않는다", () => {
    const body = "“가”… 👍🏽 " + "각".normalize("NFD") + "\r\n— 끝\u200b말 **굵게**";
    const f = fold(body);
    expect(f.t).toBe("\"가\"...👍🏽각-끝말굵게");
    const at = (s: string) => { const i = f.t.indexOf(s), r = rangeOf(f, i, i + s.length); return body.slice(r.start, r.end); };
    expect(at("각")).toBe("각".normalize("NFD"));
    expect(at("👍🏽")).toBe("👍🏽");
    expect(at("...")).toBe("…");
    expect(at("끝말")).toBe("끝\u200b말");
    expect(at("굵게")).toBe("굵게");
    for (let i = 1; i < f.t.length; i++) expect(f.start[i]! >= f.start[i - 1]!).toBe(true);
  });
  test("인용은 빈칸·따옴표·감싼 따옴표가 달라도 찾고, 없는 말은 null 이다", () => {
    const body = "앞말.  아래쪽에\r\n닫기   단추 둬. ‘큰’ 단추";
    expect(cut(body, quotePlaces(body, "\"아래쪽에 닫기 단추 둬\""))).toEqual(["아래쪽에\r\n닫기   단추 둬"]);
    expect(cut(body, quotePlaces(body, "'큰' 단추"))).toEqual(["‘큰’ 단추"]);
    expect(findQuote(body, "오른쪽에 닫기 단추 둬")).toBeNull();
    expect(findQuote(body, "  ")).toBeNull();
  });
  test("같은 말이 두 곳이면 아직 덮이지 않은 첫 자리다", () => {
    const body = "소리 켜줘. 글씨 키워줘. 소리 켜줘.";
    const [a, b] = quotePlaces(body, "소리 켜줘");
    expect(findQuote(body, "소리 켜줘")).toEqual(a!);
    expect(findQuote(body, "소리 켜줘", [a!])).toEqual(b!);
    expect(findQuote(body, "소리 켜줘", [a!, b!])).toEqual(a!);
  });
});

test("이상한 글에서도 글 길이에 비례해 끝난다", () => {
  for (const unit of [" ", "1 ", "(", "-", "* ", "가. ", "다 ", "\r", "__", "https://", "👍🏽", "각".normalize("NFD"), "그리고 "]) {
    const body = "다" + unit.repeat(100_000) + "x";
    const from = performance.now();
    uncovered(body, []); quotePlaces(body, "없는 말입니다"); fold(body);
    expect([unit, performance.now() - from < 3000]).toEqual([unit, true]);
  }
});
