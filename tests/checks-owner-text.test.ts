// 0.3.5 T4: 대표 글 그대로(전문·바꾸기). 문서 5-8 의 예와 경계. 예문은 모두 지어낸 글이다.
import { describe, expect, test } from "bun:test";
import {
  applySwap, candidate, checkOwnerWords, chooseFile, compareFull, extractText, findSwaps, fingerprint, fullRange, htmlLines, isFullText, judgeFull, judgeSwap,
  mentionedPages, parseSwap, prepare, replacesFull, settleSwaps, TextMemory, textKindOf, units, type Added, type Compared, type CompareOptions, type Diff, type Said, type Swap,
} from "../server/checks/owner-text.ts";
import { fold } from "../server/checks/pieces.ts";

const FRESH = { passed: false, asked: false };
const check = (body: string, result: string, opts?: CompareOptions) => compareFull(body, units(body), prepare(result), opts);
const swapOf = (line: string): Swap => ({ ...parseSwap(line)!, start: 0, end: line.length });
const judged = (line: string, result: string, before = "") => judgeSwap(swapOf(line), before ? prepare(before) : null, prepare(result)).verdict;

const SCRIPT = [
  "1쪽", "저희 서비스는 문제를 풀며 배우는 앱입니다.", "하루에 다섯 문제씩 풀면 됩니다.",
  "2쪽", "틀린 문제는 사흘 뒤에 다시 나옵니다.", "그래서 잊을 때쯤 한 번 더 떠올리게 됩니다.",
  "3쪽", "선생님은 반 전체의 진도를 한눈에 봅니다.", "막힌 학생에게 먼저 말을 걸 수 있습니다.",
].join("\n");

describe("5-8 의 예", () => {
  const one = "저희 서비스는 문제를 풀며 배우는 앱입니다.";
  test("1 띄어쓰기만 다르면 통과하고 수를 센다", () => {
    const c = check(one, "저희서비스는 문제를 풀며 배우는 앱입니다.");
    expect(c).toMatchObject({ total: 1, kept: 1, spacing: 1, diffs: [], added: [] });
    expect(judgeFull(c, FRESH)).toMatchObject({ verdict: "pass", clean: true });
    expect(check(one, "저희 서비스는 문제를\n풀며 배우는 앱입니다.").spacing).toBe(0);
  });
  test("2 '저희'를 '우리'로 바꾸면 돌려보내고 지금 글을 보인다", () => {
    const v = judgeFull(check(one, "우리 서비스는 문제를 풀며 배우는 앱입니다."), FRESH);
    expect(v.verdict).toBe("return");
    expect(v.missing).toMatchObject([{ n: 1, was: one, now: "우리 서비스는 문제를 풀며 배우는 앱입니다." }]);
  });
  test("3 괄호로 시킨 문장은 막지 않고 원래·지금·괄호 지시를 준다", () => {
    const body = "지금 이용자는 천 명입니다. (여기 숫자를 크게 보이게 해줘)", v = judgeFull(check(body, "지금 이용자는 1,000명입니다."), FRESH);
    expect(v).toMatchObject({ verdict: "pass", clean: true, missing: [], tell: [{ was: "지금 이용자는 천 명입니다.", now: "지금 이용자는 1,000명입니다.", because: "paren" }] });
    const d = v.tell[0]!.direction!;
    expect(body.slice(d.start, d.end)).toBe("(여기 숫자를 크게 보이게 해줘)");
  });
  test("4 대표 글에 없던 문장은 지시 하나에 한 번만 되묻는다", () => {
    const result = SCRIPT.replace("하루에 다섯", "이미 62%가 다시 찾아온 앱입니다.\n하루에 다섯"), c = check(SCRIPT, result);
    expect(c.diffs).toEqual([]);
    expect(c.added).toMatchObject([{ n: 1, page: 1, now: "이미 62%가 다시 찾아온 앱입니다." }]);
    expect(SCRIPT.slice(0, c.added[0]!.start).endsWith("배우는 앱입니다.")).toBe(true);
    expect(judgeFull(c, FRESH)).toMatchObject({ verdict: "return", clean: true, ask: [{ n: 1 }] });
    expect(judgeFull(c, { passed: false, asked: true })).toMatchObject({ verdict: "pass", clean: true, ask: [], extra: [{ n: 1 }] });
    // 대표가 전에 쓴 적 있는 문장이면 낀 문장이 아니다.
    expect(check(SCRIPT, result, { known: fold("이미 62%가 다시 찾아온 앱입니다").t }).added).toEqual([]);
  });
  test("5·6·7·9 바꾸기", () => {
    expect(judged("우는 -> 노래하는 으로 전부 고쳐 주세요", "노래하는 방식 / 채우는 값")).toBe("ok");
    expect(judged("손님을 -> 단골 손님을", "단골 손님을 만듭니다")).toBe("ok");
    expect(judged("손님을 -> 단골 손님을", "손님을 만듭니다")).toBe("lost");
    expect(parseSwap("3쪽: 마지막으로 → 끝으로")).toMatchObject({ gone: "마지막으로", keep: "끝으로", page: 3 });
    expect(judged("3쪽: 마지막으로 → 끝으로", "마지막으로 큰")).toBe("left");
    expect(judged("관련 기사도 신문에 실었습니다. -> 관련 기사도 보냈고, 현재 실려 있습니다", "관련 기사도 보내 현재 실려 있습니다")).toBe("lost");
  });
  test("8·10 바꾸기가 아닌 줄", () => {
    for (const s of ["기획 → 개발 → 출시", "기존 방법은 부담 -> 시간 줄이는 논리보다는 재미를 앞세우겠다", "서버 <-> 앱", "그냥 하는 말", "앞 → ", " → 뒤", "가나다 → 라마바 ".padEnd(500, "사")]) {
      expect([s, parseSwap(s)]).toEqual([s, null]);
    }
  });
  test("11 전문 뒤에 짚은 쪽은 막지 않고 보인다", () => {
    const result = SCRIPT.replace("그래서 잊을 때쯤 한 번 더 떠올리게 됩니다.", "잊을 때쯤 다시 떠올립니다.");
    expect(judgeFull(check(SCRIPT, result), FRESH).verdict).toBe("return");
    const v = judgeFull(check(SCRIPT, result, { pages: mentionedPages("2쪽 문장 줄여") }), FRESH);
    expect(v).toMatchObject({ verdict: "pass", clean: true, tell: [{ page: 2, now: "잊을 때쯤 다시 떠올립니다.", because: "pointed" }] });
  });
});

describe("전문의 조각", () => {
  const kinds = (body: string) => units(body).map(u => [body.slice(u.start, u.end), u.why, u.soft]);
  test("쪽 머리·번호·짧은 글·섞인 지시는 견주지 않는다", () => {
    expect(kinds("## 3쪽: 시장의 문제\n- 첫째 문장입니다.\n네\n이걸로 장표 만들어봐\n이걸로 원고 확정")).toEqual([
      ["시장의 문제", null, false], ["첫째 문장입니다.", null, false], ["네", "head", false], ["이걸로 장표 만들어봐", "order", false], ["이걸로 원고 확정", "order", false]]);
  });
  test("괄호: 8글자부터 지시, 닫지 않으면 줄 끝까지, 안에 또 있으면 바깥까지", () => {
    expect(kinds("앞 문장입니다. 바로 앞 문장입니다. (여기는 크게 보이게\n다음 줄 문장입니다.")).toEqual([
      ["앞 문장입니다.", null, false], ["바로 앞 문장입니다.", "before", true], ["(여기는 크게 보이게", "paren", false], ["다음 줄 문장입니다.", null, false]]);
    expect(kinds("세 가지(웃음)가 있습니다.")).toEqual([["세 가지(웃음)가 있습니다.", null, false]]);
    expect(kinds("앞 문장입니다. (이 부분은 (작게) 아래에 넣어 달라는 말)")).toEqual([
      ["앞 문장입니다.", "before", true], ["(이 부분은 (작게) 아래에 넣어 달라는 말)", "paren", false]]);
  });
  test("괄호가 잇따라도 앞 문장은 하나고, 다른 쪽 문장까지 거슬러 가지 않는다", () => {
    expect(kinds("첫 문장입니다.\n둘째 문장입니다.\n(이건 배경을 어둡게 하라는 말)\n(이건 글씨를 크게 하라는 말)").map(k => k[1])).toEqual([null, "before", "paren", "paren"]);
    expect(kinds("1쪽\n첫 문장입니다.\n2쪽\n(이 쪽은 배경을 어둡게 하라는 말)\n둘째 문장입니다.").map(k => [k[1], k[2]])).toEqual([[null, false], ["paren", false], [null, true]]);
  });
  test("괄호가 있는 쪽의 다른 문장은 막지 않는다", () => {
    const body = SCRIPT.replace("떠올리게 됩니다.", "떠올리게 됩니다. (이 쪽 내용이 너무 길고 구구절절함)");
    const v = judgeFull(check(body, SCRIPT.replace("틀린 문제는 사흘 뒤에 다시 나옵니다.\n", "")), FRESH);
    expect(v).toMatchObject({ verdict: "pass", clean: true, tell: [{ page: 2, now: null, because: "page" }] });
  });
  test("그림문자·CRLF·조합형 한글이 섞여도 원문 자리가 맞다", () => {
    const body = "1쪽\r\n👍🏽 저희 앱은 문제를 풉니다.\r\n" + "둘째 문장도 있습니다.".normalize("NFD") + " (숫자를 크게 보이게 해줘)\r\n";
    expect(kinds(body).map(k => k[0])).toEqual(["👍🏽 저희 앱은 문제를 풉니다.", "둘째 문장도 있습니다.".normalize("NFD"), "(숫자를 크게 보이게 해줘)"]);
    expect(units("3쪽\n" + "문장입니다. (여기 숫자를 크게 해줘)").map(u => u.page)).toEqual([3, 3]);
    expect(units(("3쪽\n문장입니다.").normalize("NFD")).map(u => u.page)).toEqual([3]);
    expect(check(body, "👍🏽 저희 앱은 문제를 풉니다. 둘째 문장도 있습니다.").diffs).toEqual([]);
  });
  test("짚은 쪽 읽기", () => {
    expect([...mentionedPages("12쪽 문장 줄여. 3~5쪽이랑 7, 9 페이지도")]).toEqual([12, 3, 4, 5, 7, 9]);
    expect([...mentionedPages("10장짜리 자료, 2026-12-01 까지")]).toEqual([]);
  });
});

describe("지킬 본문의 자리", () => {
  const text = "가을 새 메뉴를 소개합니다. 밤과 고구마로 만든 음료 세 가지입니다.\n\n주문은 앱에서 할 수 있습니다. 매장에서 받을 때는 이름을 말씀해 주세요.";
  const kept = (body: string) => { const r = fullRange(body); return body.slice(r.start, r.end); };
  test("빈 줄로 나뉜, 뒤의 글을 건네는 말은 뺀다", () => {
    for (const head of ["전문을 다시 넣을게. 이 글 그대로 올려줘", "아래 글 그대로 써줘:", "이 문구로 바꿔 주세요", "본문 보낼게!"]) for (const gap of ["\n\n", "\r\n\r\n", "\n \n\n"]) expect(kept(head + gap + text)).toBe(text);
  });
  test("본문일 수 있는 첫 문단은 그대로 둔다", () => {
    for (const head of ["이 글은 가을 메뉴를 정리한 안내입니다.", "아래 내용을 확인해 주세요.", "안녕하세요, 저희 가게입니다.", "전문가가 고른 메뉴입니다. 천천히 즐겨 주세요.", "산지의 맛 그대로 담았습니다. 주문서에 이름을 써 주세요.", "다음 글을 읽고 답해 주세요."]) expect(kept(`${head}\n\n${text}`)).toBe(`${head}\n\n${text}`);
    expect(kept(text)).toBe(text);
    expect(kept("이 글 그대로 써줘\n가을 새 메뉴를 소개합니다.")).toContain("그대로");
  });
});

describe("견주기", () => {
  test("따옴표·줄표·말줄임표·굵게 표시·조합형은 같은 글로 본다", () => {
    const body = "“배움”은 반복입니다… 저희는 그렇게 믿습니다 — 정말로요.";
    expect(check(body, "\"배움\"은 **반복입니다**... 저희는 그렇게 믿습니다 - 정말로요.".normalize("NFD")).diffs).toEqual([]);
  });
  test("빠진 문장, 바뀐 문장, 낀 문장을 한 번에 가른다", () => {
    const result = SCRIPT.replace("저희 서비스는", "우리 서비스는").replace("그래서 잊을 때쯤 한 번 더 떠올리게 됩니다.\n", "").replace("막힌 학생에게", "학교 열 곳이 이미 함께하고 있습니다.\n막힌 학생에게");
    const c = check(SCRIPT, result);
    expect(c.diffs.map(d => [d.n, d.page, d.now])).toEqual([[1, 1, "우리 서비스는 문제를 풀며 배우는 앱입니다."], [4, 2, null]]);
    expect(c.added.map(a => a.now)).toEqual(["학교 열 곳이 이미 함께하고 있습니다."]);
  });
  test("메시지·결재 번호를 댄 근거 줄은 낀 문장이 아니다", () => {
    const body = "첫 문장은 이렇게 시작하는 글입니다.\n둘째 문장은 그다음에 오는 글입니다.", added = (line: string) => compareFull(body, units(body), prepare(body.replace("\n", `\n${line}\n`))).added.length;
    expect(added("근거는 대표 답 #d_Ab12Cd34Ef 에 있는 그대로입니다.")).toBe(0);
    expect(added("근거는 대표 답에 있는 그대로입니다.")).toBe(1);
  });
  test("바뀐 문장 옆에 낀 문장은 따로 세고, 둘로 나눈 문장은 짝으로 묶는다", () => {
    const near = check(SCRIPT, SCRIPT.replace("하루에 다섯 문제씩 풀면 됩니다.", "하루에 여섯 문제씩 풀면 됩니다.\n학교 열 곳이 이미 함께하고 있습니다."));
    expect(near.diffs.map(d => d.now)).toEqual(["하루에 여섯 문제씩 풀면 됩니다."]);
    expect(near.added.map(a => a.now)).toEqual(["학교 열 곳이 이미 함께하고 있습니다."]);
    const split = check(SCRIPT, SCRIPT.replace("틀린 문제는 사흘 뒤에 다시 나옵니다.", "틀린 문제는 따로 모읍니다. 사흘 뒤에 다시 나옵니다."));
    expect(split.diffs.map(d => d.now)).toEqual(["틀린 문제는 따로 모읍니다. 사흘 뒤에 다시 나옵니다."]);
    expect(split.added).toEqual([]);
  });
  test("설명이 훨씬 많은 자료(대표 글 25% 미만)에서는 낀 문장을 보지 않고, 부호 없는 이름씨 줄은 문장이 아니다", () => {
    const extra = "학교 열 곳이 이미 함께하고 있습니다.\n", mixed = SCRIPT.replace("2쪽", extra + "2쪽");
    expect(check(SCRIPT, mixed).added).toHaveLength(1);
    expect(check(SCRIPT, mixed + "\n부록 자료 설명 ".repeat(200)).added).toEqual([]);
    expect(check(SCRIPT, SCRIPT.replace("2쪽", "초등 교육 시장의 규모와 잠재 수요\n2쪽")).added).toEqual([]);
    expect(check(SCRIPT, SCRIPT.replace("2쪽", "학교 열 곳이 이미 함께하고 있습니다\n2쪽")).added).toHaveLength(1);
  });
  test("html: <br> 로 나눈 문장, 숨은 글, 이름 붙은 글자", () => {
    const html = `<html><head><style>p{}</style><script>var t="저희 서비스는"</script></head><body>${SCRIPT.split("\n").map(l => `<p>${l.replace("문제를 ", "문제를<br>")}</p>`).join("\n")}</body></html>`;
    const c = check(SCRIPT, htmlLines(html).text);
    expect(c).toMatchObject({ total: 6, kept: 6, diffs: [], added: [], spacing: 0 });
    const cut = html.replace("문제를<br>풀며 배우는 앱입니다", "문제를<br>풀며 익히는 앱입니다");
    expect(check(SCRIPT, htmlLines(cut).text).diffs.map(d => d.now)).toEqual(["저희 서비스는 문제를 풀며 익히는 앱입니다."]);
    expect(check(SCRIPT, htmlLines(html.replace("<p>2쪽", "<p>학교 열 곳이<br>이미 함께하고 있습니다.</p><p>2쪽")).text).added.map(a => a.now)).toEqual(["학교 열 곳이 이미 함께하고 있습니다."]);
  });
  test("풀린 곳은 지금 글이 그대로일 때만 풀린다", () => {
    const result = SCRIPT.replace("저희 서비스는", "우리 서비스는"), d = check(SCRIPT, result).diffs[0]!;
    const waivers = [{ start: d.start, end: d.end, nowHash: d.nowHash }];
    const v = check(SCRIPT, result, { waivers });
    expect(v).toMatchObject({ kept: 6, diffs: [{ waived: true }] });
    expect(judgeFull(v, FRESH)).toMatchObject({ verdict: "pass", clean: true, tell: [] });
    expect(judgeFull(check(SCRIPT, SCRIPT.replace("저희 서비스는", "이 서비스는"), { waivers }), FRESH).verdict).toBe("return");
    expect(fingerprint("우리 서비스")).toBe(fingerprint("우리서비스"));
    const plus = SCRIPT.replace("2쪽", "학교 열 곳이 이미 함께하고 있습니다.\n2쪽"), a = check(SCRIPT, plus).added[0]!;
    expect(judgeFull(check(SCRIPT, plus, { waivers: [{ start: a.start, end: a.end, nowHash: a.nowHash }] }), FRESH)).toMatchObject({ verdict: "pass", ask: [], extra: [] });
  });
});

describe("판정의 경계", () => {
  const diff = (n: number): Diff => ({ n, start: n, end: n + 1, page: null, was: "가", now: null, nowHash: "", soft: false, because: null, direction: null, waived: false });
  const add = (n: number): Added => ({ n, start: n, end: n, page: null, now: "나", nowHash: String(n), waived: false });
  const made = (total: number, missing: number, added = 0): Compared => ({ total, kept: total - missing, share: 1, spacing: 0,
    diffs: Array.from({ length: missing }, (_, i) => diff(i + 1)), added: Array.from({ length: added }, (_, i) => add(i + 1)) });
  const after = (total: number, missing: number) => { const v = judgeFull(made(total, missing), { passed: true, asked: false }); return [v.verdict, v.missing.length, v.tell.length]; };
  test("한 번 통과한 뒤에는 90% 이상 막고, 80~90% 는 알리고, 80% 아래는 내린다", () => {
    expect(after(100, 10)).toEqual(["return", 10, 0]);
    expect(after(100, 11)).toEqual(["pass", 0, 11]);
    expect(after(100, 20)).toEqual(["pass", 0, 20]);
    expect(after(100, 21)).toEqual(["retire", 0, 21]);
    expect(after(100, 0)).toEqual(["pass", 0, 0]);
    expect(judgeFull(made(100, 60), FRESH)).toMatchObject({ verdict: "return", clean: false });
  });
  test("낀 문장은 10개까지 되묻고 11개부터는 수만 알린다", () => {
    expect(judgeFull(made(20, 0, 10), FRESH)).toMatchObject({ verdict: "return", many: 0 });
    expect(judgeFull(made(20, 0, 10), FRESH).ask).toHaveLength(10);
    expect(judgeFull(made(20, 0, 11), FRESH)).toMatchObject({ verdict: "pass", ask: [], extra: [], many: 11 });
  });
});

describe("바꾸기", () => {
  test("앞말이 보던 자료에 있을 때만 바꾸기다", () => {
    const seen = prepare("밤에 우는 방식\n채우는 값"), body = "이거 봐\r\n우는 → 노래하는\r\n없는 말 → 새 말\r\n- 방식 → 제거";
    const found = findSwaps(body, seen);
    expect(found).toMatchObject([{ gone: "우는", keep: "노래하는" }, { gone: "방식", keep: null }]);
    expect(body.slice(found[0]!.start, found[0]!.end)).toBe("우는 → 노래하는");
    expect(findSwaps("우는 → 노래하는", prepare("채우는 값"))).toEqual([]);
  });
  test("꼬리말과 없애라는 말", () => {
    expect(parseSwap("\"개인\" => \"가정\"으로 바꿔줘")).toMatchObject({ gone: "개인", keep: "가정" });
    expect(parseSwap("개인 --> 가정 이 자연스러울 듯")).toMatchObject({ gone: "개인", keep: "가정" });
    expect(parseSwap("개인 -> 가정으로 전부 통일해줘!!")).toMatchObject({ keep: "가정", all: true });
    expect(parseSwap("나중에 -> 문제를 바로 해결합니다")).toMatchObject({ keep: "문제를 바로 해결합니다" });
    expect(parseSwap("좋은 앱 -> 빼어난 앱")).toMatchObject({ keep: "빼어난 앱" });
    for (const s of ["군더더기 -> 삭제해줘", "군더더기 → 빼", "군더더기 → 빼는 게 좋을 듯"]) expect(parseSwap(s)).toMatchObject({ gone: "군더더기", keep: null });
    expect(judged("군더더기 → 빼", "깔끔한 글")).toBe("ok");
    expect(judged("군더더기 → 빼", "군더더기 글")).toBe("left");
    expect(judged("우는 -> 노래하는.", "노래하는 방식")).toBe("ok");
  });
  test("'다 바꿔'인데 하나만 남으면 알리기만, 둘이면 돌려보낸다", () => {
    const line = "우는 -> 노래하는 으로 전부 고쳐 주세요", before = "우는 일, 우는 법, 우는 값";
    expect(judged(line, "노래하는 일, 노래하는 법, 우는 값", before)).toBe("few");
    expect(judged(line, "노래하는 일, 우는 법, 우는 값", before)).toBe("left");
    expect(judged(line, "노래하는 일, 우는 법", "우는 일, 우는 법")).toBe("left");
    expect(judged("우는 -> 노래하는", "노래하는 일, 노래하는 법, 우는 값", before)).toBe("left");
    // 쪽을 짚은 바꾸기는 다른 쪽에 같은 말이 남아 있을 수 있다.
    expect(judged("3쪽: 우는 -> 노래하는", "노래하는 일, 우는 법", "우는 일, 우는 법")).toBe("few");
    const r = judgeSwap(swapOf(line), null, prepare("밤에 우는 방식과 낮에 우는 방식"));
    expect(r).toMatchObject({ verdict: "left", left: 2 });
    expect(r.sample).toContain("우는 방식");
  });
  test("화살표 줄과 '바꾼 내용' 아래는 세지 않고, 다음 제목부터 다시 센다", () => {
    const line = "우는 -> 노래하는";
    expect(judged(line, "# 본문\n노래하는 방식\n- 우는 → 노래하는\n## 바꾼 내용\n우는 이라는 말을 고침")).toBe("ok");
    expect(judged(line, "## 바꾼 내용\n우는 이라는 말을 고침\n# 본문\n노래하는 방식, 우는 방식")).toBe("left");
    expect(judged(line, "변경 내용을 저장합니다.\n노래하는 방식, 우는 방식")).toBe("left");
    expect(judged(line, htmlLines("<h2>바꾼 내용</h2><p>우는 말을 고침</p><h2>본문</h2><p>노래하는 방식</p>").text)).toBe("ok");
    expect(judged(line, htmlLines("<h2>바꾼 내용</h2><p>고침</p><h2>본문</h2><p>우는 방식</p>").text)).toBe("left");
  });
  test("A→B→C 와 되돌리기는 나중 것만 본다", () => {
    const [a, b, c] = ["우는 → 노래하는", "노래하는 → 확인하는", "확인하는 → 우는"].map(swapOf);
    expect(settleSwaps([a!, b!])).toEqual([null, b!]);
    expect(settleSwaps([a!, swapOf("노래하는 → 우는")])[0]).toBeNull();
    expect(settleSwaps([a!, b!, c!])).toEqual([null, null, c!]);
    expect(settleSwaps([a!, swapOf("우는 → 살피는")])[0]).toBeNull();
    expect(settleSwaps([swapOf("우는 법 → 노래하는 방식"), swapOf("방식 → 방법")])[0]).toMatchObject({ keep: "노래하는 방법" });
    expect(settleSwaps([a!, swapOf("화면 → 도구")])).toEqual([a!, swapOf("화면 → 도구")]);
  });
  test("전문 뒤에 온 바꾸기는 전문에 덮어 견준다", () => {
    const swaps = [swapOf("앱입니다 → 도구입니다")];
    expect(check(SCRIPT, SCRIPT.replace("앱입니다", "도구입니다"), { swaps })).toMatchObject({ total: 5, kept: 5, diffs: [], added: [] });
    expect(check(SCRIPT, SCRIPT, { swaps }).diffs).toEqual([]);
    const v = judgeFull(check(SCRIPT, SCRIPT.replace("배우는 앱입니다", "익히는 도구입니다"), { swaps }), FRESH);
    expect(v).toMatchObject({ verdict: "pass", clean: true, tell: [{ because: "swap" }] });
    expect(applySwap("단골 손님을 만나고 손님을 늘립니다. 옛손님을", { gone: "손님을", keep: "단골 손님을" })).toBe("단골 손님을 만나고 단골 손님을 늘립니다. 옛손님을");
  });
});

describe("전문 고르기와 자료 고르기", () => {
  const long = Array.from({ length: 30 }, (_, i) => `${i + 1}번째 문장은 저희가 어떻게 문제를 ${i + 3}가지로 나누어 가르치는지 차근차근 말합니다.`);
  const file = (id: string, text: string, scriptLetters = 0) => candidate(id, { text, scriptLetters });
  test("전문은 길이·줄 수·앞선 자료와의 겹침을 모두 넘어야 한다", () => {
    const body = long.join("\n"), seen = (n: number) => () => [fold(long.slice(0, n).join("\n")).t];
    expect(isFullText(body, seen(12))).toBe(true);
    expect(isFullText(body, seen(11))).toBe(false);
    expect(isFullText(body, () => [])).toBe(false);
    let asked = 0;
    expect(isFullText(long.slice(0, 5).join("\n"), () => { asked++; return []; })).toBe(false);
    expect(isFullText(body.replaceAll("\n", " "), () => { asked++; return []; })).toBe(false);
    expect(asked).toBe(0);
    expect(replacesFull(body, long.slice(0, 15).join("\n"))).toBe(true);
    expect(replacesFull(body, SCRIPT)).toBe(false);
  });
  test("지킬 문장이 절반 이상 든 자료 가운데 대표 글의 몫이 큰 것을 고른다", () => {
    const body = long.join("\n"), us = units(body);
    const pick = (...files: Parameters<typeof chooseFile<string>>[2]) => { const r = chooseFile(body, us, files); return "file" in r ? r.file : r.reason; };
    expect(pick(file("설명", body + "\n설명이 아주 많이 붙은 자료입니다.".repeat(50)), file("대본", body))).toBe("대본");
    expect(pick(file("절반", long.slice(0, 15).join("\n")))).toBe("절반");
    expect(pick(file("조금", long.slice(0, 14).join("\n")))).toBe("other_text");
    expect(pick()).toBe("no_file");
    expect(pick(candidate("장표.pptx", null))).toBe("few_letters");
    expect(pick(file("짧음", "제목뿐"))).toBe("few_letters");
    expect(pick(file("화면", "글자가 조금 있는 화면입니다. ".repeat(20), 900))).toBe("few_letters");
    const mail = "안녕하세요, 저희 모임에 초대합니다.\n토요일 오후 두 시에 뵙겠습니다.", short = chooseFile(mail, units(mail), [file("메일", mail)]);
    expect("file" in short && short.file).toBe("메일");
  });
  test("html 글자 뽑기: 숨은 글은 빼고 script 안 한글을 센다", () => {
    const x = extractText("html", "앞<p>하나&nbsp;&amp;amp; 둘</p><svg><text>그림 글</text></svg><noscript>없음</noscript><template><p>틀</p></template><script>const a = '가나다';</script>&#xAC00;&#44033;&#0;<h2>제목</h2>끝");
    expect(x.scriptLetters).toBe(3);
    expect(x.text.replace(/[\s\u2060]+/g, "|")).toBe("앞|하나|&amp;|둘|가각|제목|끝");
    expect(extractText("html", "")).toEqual({ text: "", scriptLetters: 0 });
    expect([textKindOf("artifact", null), textKindOf("document", null), textKindOf("table", "a.csv"), textKindOf("code", "a.txt"), textKindOf("file", "a.pptx"), textKindOf("pdf", "a.pdf"), textKindOf("table", "a.xlsx")])
      .toEqual(["html", "text", "text", "text", null, null, null]);
  });
  test("뽑은 글은 최근 것부터 정한 수와 크기만큼만 기억한다", () => {
    let made = 0;
    const m = new TextMemory(2, 10), get = (id: string, text = "가나다") => m.get(id, () => { made++; return { text, scriptLetters: 0 }; }).text;
    get("a"); get("b"); get("a"); get("c"); expect(made).toBe(3);
    get("a"); expect(made).toBe(3);
    get("b"); expect(made).toBe(4);
    get("큰", "가".repeat(11)); get("b"); expect(made).toBe(5);
    get("d", "가".repeat(9)); get("b"); expect(made).toBe(7);
  });
});

describe("대표 말로 풀기", () => {
  const body = "1쪽\n첫 문장입니다.\n둘째 문장입니다. (여기 숫자를 아주 크게 보이게 해줘)\n2쪽\n셋째 문장입니다.";
  const said = (id: string, text: string, at: string, button = false): Said => ({ id, kind: "message", body: text, at, button });
  const keep = { said: said("m1", body, "2026-01-02T00:00:00Z"), units: units(body) };
  const ask = (quote: string, n: number, ...others: Said[]) => { const r = checkOwnerWords(quote, n, keep, others); return r.ok ? r.said.id : r.why; };
  test("12자, 같은 쪽, 전문보다 뒤, 단추 글 아님", () => {
    const later = said("m2", "첫 문장은 더 짧게 줄여서 써도 괜찮아", "2026-01-03T00:00:00Z");
    expect(ask("첫 문장은 더 짧게 줄여서 써", 1, later)).toBe("short"); // 11자
    expect(ask("첫 문장은 더 짧게 줄여서 써도", 1, later)).toBe("m2");
    expect(ask("첫 문장은 아예 빼 버려도 괜찮아", 1, later)).toBe("missing");
    expect(ask("첫 문장은 더 짧게 줄여서 써도", 1, { ...later, at: "2026-01-01T00:00:00Z" })).toBe("place");
    expect(ask("첫 문장은 더 짧게 줄여서 써도", 1, { ...later, button: true })).toBe("button");
    const order = "여기 숫자를 아주 크게 보이게";
    expect(ask(order, 1)).toBe("m1");
    expect(ask(order, 4)).toBe("place");
    expect(ask("첫 문장입니다. 둘째 문장입니다", 1)).toBe("place"); // 지시가 아니라 지킬 글이다
  });
  test("쪽이 없는 글은 바로 앞뒤 문장까지만", () => {
    const text = "첫 문장입니다.\n둘째 문장입니다. (여기 숫자를 아주 크게 보이게 해줘)\n셋째 문장입니다.\n넷째 문장입니다.", k = { said: said("m1", text, "2026-01-02T00:00:00Z"), units: units(text) };
    expect([1, 2, 4, 5].map(n => checkOwnerWords("여기 숫자를 아주 크게 보이게", n, k, []).ok)).toEqual([false, true, true, false]);
  });
});

test("긴 글과 이상한 글에서도 서버를 오래 붙잡지 않는다", () => {
  const timed = (name: string, limit: number, run: () => void) => { const from = performance.now(); run(); expect([name, performance.now() - from < limit]).toEqual([name, true]); };
  const body = Array.from({ length: 200 }, (_, i) => `${i % 8 ? "" : `${i / 8 + 1}쪽\n`}${i}번째 줄은 학생이 ${i * 7}가지 문제를 풀며 배우는 까닭을 말합니다.`).join("\n");
  const html = `<html><body>${body.split("\n").map(l => `<div class="slide"><p>${l.replace("학생이", "아이가")}</p></div>`).join("\n")}${"<p>다른 설명이 길게 이어지는 자료입니다.</p>\n".repeat(75_000)}</body></html>`;
  expect(html.length).toBeGreaterThan(2_000_000);
  timed("html 2MB", 5000, () => { const doc = prepare(htmlLines(html).text); compareFull(body, units(body), doc); judgeSwap(swapOf("설명이 → 풀이가"), null, doc); });
  for (const unit of [" ", "\n", "(", "()", "-", "->", "1쪽 ", "1,", "로 해", "**", "해줘!", "\v", "&", "&#", "<", "<p>", "바꾼 내용 ", "빼는 게 ", "\""]) {
    const odd = "가" + unit.repeat(60_000) + "x";
    timed(unit, 5000, () => {
      const us = units(odd), doc = prepare(htmlLines(odd).text);
      compareFull(odd, us.slice(0, 2000), doc); compareFull(SCRIPT, units(SCRIPT), prepare(SCRIPT.replaceAll("\n", odd)));
      findSwaps(odd, doc); parseSwap("가나 → " + odd.slice(0, 390)); mentionedPages(odd); doc.notes();
    });
  }
}, 120_000);
