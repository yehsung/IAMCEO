// 0.3.1 재실측 문제 1·11(엔진 1): 비서의 턴 끝 글 = 답이 실제 실행기에서 돈다.
// - 실행기(CoreRunner)가 비서 턴 끝 사건에 그 턴의 마지막 모델 글(finalText)을 싣는다. 총괄·팀장은 0.3.0 처럼 늘 빈 글이다.
// - 견본은 실제 기록에서 잘랐다(가짜 실행기가 finalText 를 채워 시험을 지나간 일이 있어서다):
//   tests/fixtures/secretary-final/agy-1.6.1-secretary.jsonl = 12-21 sec031b 시험 서버 비서(agy 1.6.1, gemini-4-neon) 대화 기록 transcript.jsonl 의 52줄
//   (thinking 칸을 빼고 SYSTEM_MESSAGE 를 120자로 자름, 나머지는 그대로).
//   tests/fixtures/secretary-final/claude-2.1.353-turns.jsonl = 12-21 sec031 시험 비서(Claude 2.1.353)와 sec031b 시험 PM 의 세션 기록 가운데
//   user·assistant·턴 끝 줄만(칸은 type·message{id,role,model,content,stop_reason}만, thinking 본문·서명은 비움, 도구 입력 120자·결과 200자로 자름),
//   그리고 이번 고침으로 띄운 시험 서버 C(sec031b/homeC)의 Claude 비서 첫 턴('안녕' → 도구 없이 글, 0.3.1 지침) 네 줄.
// - 찌꺼기 끝 글('.', U+200B, '&#x200B;', '네.')과 보고꼴 혼잣말은 대표에게 남기지 않는다(실측 예문).
// - 글로 답한 턴에는 '보고 보완' 둘째 턴이 붙지 않는다. 정말 아무 말도 안 한 턴은 지금처럼 보고 보완을 묻는다.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { geminiTurnFinalText } from "../server/runner/gemini-transcript.ts";
import { parseClaudeTurnFinal, readClaudeTurnFinal } from "../server/runner/transcript.ts";
import { isSecretaryFiller, secretaryAnswerText, secretaryNewsAnswerText } from "../server/secretary-conversation.ts";
import { SECRETARY_SPOKE } from "../server/agent-tools.ts";
import { CoreRunner, type CoreRunnerDeps } from "../server/runner/core.ts";
import type { RunnerEvent, RunnerMember, StartOpts } from "../server/runner/types.ts";
import { DIGEST_WINDOW_MS } from "../server/secretary-book.ts";
import { startFakeCore } from "./fixtures/core-harness.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "secretary-final");
const AGY = join(FIXTURES, "agy-1.6.1-secretary.jsonl");
const CLAUDE = join(FIXTURES, "claude-2.1.353-turns.jsonl");
const SLOW = 30_000;

/** 견본 줄에서 USER_INPUT 마다 그 봉투의 묶음 표지. */
function agyBundles(text: string): string[] {
  return text.trim().split("\n").map(line => JSON.parse(line)).filter(e => e.type === "USER_INPUT").map(e => /#iamceo_b_[A-Za-z0-9_-]{22}/.exec(e.content)![0]);
}
/** 견본을 시험 홈의 agy 기록 자리에 둔다. */
function agyHome(text: string, conversation = "aaaaaaaa-0000-4000-8000-000000000001"): { home: string; conversation: string; path: string } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-final-")));
  const path = join(home, "brain", conversation, ".system_generated", "logs", "transcript.jsonl");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return { home, conversation, path };
}

describe("agy 기록(실제 견본): 이 턴 입력 뒤 마지막 모델 응답 글", () => {
  const text = readFileSync(AGY, "utf8");
  const bundles = agyBundles(text);

  test("글로 답한 턴·도구 뒤 글로 답한 턴·도구 뒤 찌꺼기로 끝난 턴·덜 쓰인 턴", () => {
    const { home, conversation } = agyHome(text);
    try {
      const at = (i: number) => geminiTurnFinalText(home, conversation, [bundles[i]!]);
      // 0: "안녕" → 도구 없이 글로 답함.
      expect(at(0)).toEqual({ state: "done", text: "안녕하세요. 오늘 어떤 일을 도와드릴까요?" });
      // 1: 보고 보완 → post → 빈 출력 오류(ERROR_MESSAGE) → 다시 부른 응답 ' '(찌꺼기).
      expect(at(1)).toEqual({ state: "done", text: " " });
      expect(secretaryAnswerText(at(1).text)).toBeNull();
      // 4: request → 빈 출력 오류 → ' '.
      expect(at(4).state).toBe("done");
      expect(secretaryAnswerText(at(4).text)).toBeNull();
      // 5: "지금 진행중인거 있어?" → 판 요약으로 바로 글.
      expect(at(5).text).toStartWith("지금 1건 진행 중이에요.");
      // 6: post 뒤 도구 결과만 있고 응답이 없다(꼬리를 끊어 멈춘 턴) → 덜 쓰임(pending).
      expect(at(6)).toEqual({ state: "pending", text: "" });
      // 9: request 뒤 도구 결과에서 끊김 → pending.
      expect(at(9).state).toBe("pending");
      // 10: request(덧붙임) 뒤 글로 답함.
      expect(at(10)).toEqual({ state: "done", text: "네, 메뉴 페이지 요청에 아메리카노 4500원 내용을 덧붙였어요." });
      // 11: request(취소) 뒤 글.
      expect(at(11).text).toBe("네, 메뉴 페이지 만드는 일은 멈추라고 전했어요. 정리되면 바로 알려 드릴게요.");
      // 12: rule 뒤 글.
      expect(at(12).text).toBe("네, 앞으로 커밋 메시지는 한국어로 쓰도록 기록해 두었어요.");
      // 13: 일반 지식 글.
      expect(at(13).text).toStartWith("에스프레소는 원두를 고압으로");
      // 모르는 표지·표지 없음.
      expect(geminiTurnFinalText(home, conversation, ["#iamceo_b_ZZZZZZZZZZZZZZZZZZZZZZ"]).state).toBe("pending");
      expect(geminiTurnFinalText(home, conversation, []).state).toBe("none");
      expect(geminiTurnFinalText(home, "bbbbbbbb-0000-4000-8000-000000000002", [bundles[0]!]).state).toBe("none");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  // agy 1.6.5 실측(기록 839줄): 4,096바이트를 넘는 칸은 transcript.jsonl 에 앞뒤만 남고 truncated_fields 에 그 칸 이름이 적힌다. 온전한 글은 같은 폴더의 transcript_full.jsonl 에 같은 step_index 로 있다.
  describe("4,096바이트를 넘어 가운데가 잘린 답", () => {
    const long = Array.from({ length: 130 }, (_, n) => `${n + 1}번째 문장은 꽃집을 소개하는 지어낸 글이에요.`).join("\n");
    const cutOf = (whole: string) => { // agy 처럼 글자 가운데를 자르지 않고 앞뒤를 2KB 쯤씩 남긴다.
      const chars = [...whole], size = (from: number, to: number) => Buffer.byteLength(chars.slice(from, to).join(""));
      let a = 0, b = chars.length;
      while (size(0, a + 1) <= 2_048) a++;
      while (size(b - 1, chars.length) <= 2_048) b--;
      return `${chars.slice(0, a).join("")}\n<truncated ${size(a, b)} bytes>\n${chars.slice(b).join("")}`;
    };
    const mark = `#iamceo_b_${"q".repeat(22)}`, at = "2026-12-29T16:34:55Z";
    const input = { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at, content: `<USER_REQUEST>\n소개 글 써 줘\n${mark}\n</USER_REQUEST>` };
    const answer = { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at, model: "gemini-4-neon", input_tokens: 10, output_tokens: 10 };
    const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
    const cut = { ...answer, content: cutOf(long), truncated_fields: ["content"] };
    const read = (short: string, full: string | null | ((path: string) => void)) => {
      const { home, conversation, path } = agyHome(short), fullPath = path.replace("transcript.jsonl", "transcript_full.jsonl");
      try {
        if (typeof full === "string") writeFileSync(fullPath, full); else full?.(fullPath);
        return geminiTurnFinalText(home, conversation, [mark]);
      } finally { rmSync(home, { recursive: true, force: true }); }
    };

    test("온전한 기록에서 같은 줄을 찾아 처음부터 끝까지 그대로 준다", () => {
      expect(cut.content).toMatch(/\n<truncated \d+ bytes>\n/);
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, response_id: "r", content: long }))).toEqual({ state: "done", text: long });
      // 그 답 뒤에 다음 턴이 이어졌어도, 그 뒤의 줄이 아직 덜 쓰였어도 같다.
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, content: long }) + '{"step_index":2,"sou').text).toBe(long);
    });

    test("온전한 기록이 없거나, 덜 쓰였거나, 줄이 맞지 않거나, 링크면 지금처럼 잘린 글을 바로 준다", () => {
      const asIs = { state: "done", text: cut.content } as const, whole = JSON.stringify({ ...answer, content: long });
      expect(read(jsonl(input, cut), null)).toEqual(asIs);
      expect(read(jsonl(input, cut), jsonl(input))).toEqual(asIs);
      expect(read(jsonl(input, cut), jsonl(input) + whole.slice(0, -40))).toEqual(asIs);
      expect(read(jsonl(input, cut), jsonl(input) + whole)).toEqual(asIs); // 줄바꿈이 아직 없다
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, step_index: 3, content: long }))).toEqual(asIs);
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, content: long.replace("65번째", "예순다섯 번째") }))).toEqual(asIs);
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, content: null as never }))).toEqual(asIs);
      const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-final-else-")));
      try {
        writeFileSync(join(elsewhere, "full.jsonl"), jsonl(input, { ...answer, content: long }));
        expect(read(jsonl(input, cut), path => symlinkSync(join(elsewhere, "full.jsonl"), path))).toEqual(asIs);
      } finally { rmSync(elsewhere, { recursive: true, force: true }); }
      // 끝부분만 읽는 한도(1 MiB)를 넘게 뒤로 밀린 줄은 찾지 않는다.
      expect(read(jsonl(input, cut), jsonl(input, { ...answer, content: long }, { step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", created_at: at, content: "가".repeat(400_000) }))).toEqual(asIs);
    });

    test("답에 진짜로 쓴 '<truncated 10 bytes>' 는 그대로 둔다. 긴 글 안에 있어도 온전한 글을 찾는다", () => {
      const said = "로그에\n<truncated 10 bytes>\n라고 나오면 가운데가 잘린 거예요.";
      expect(read(jsonl(input, { ...answer, content: said }), jsonl(input, { ...answer, content: "다른 글" })).text).toBe(said);
      const wrapped = `${said}\n${long}\n${said}`;
      expect(read(jsonl(input, { ...answer, content: cutOf(wrapped), truncated_fields: ["content"] }), jsonl(input, { ...answer, content: wrapped })).text).toBe(wrapped);
      // 생각이나 도구 칸만 잘린 줄의 글은 이미 온전하다.
      expect(read(jsonl(input, { ...answer, content: said, truncated_fields: ["thinking"] }), jsonl(input, { ...answer, content: "다른 글" })).text).toBe(said);
    });
  });

  test("턴 끝 보고가 기록보다 먼저 와도: 입력·도구 결과까지만 쓰였으면 pending, 응답 줄이 붙으면 done", () => {
    const lines = text.trim().split("\n");
    // 마지막 턴(일반 지식 질문)의 응답 줄을 빼고 둔다.
    const { home, conversation, path } = agyHome(lines.slice(0, -1).join("\n") + "\n");
    try {
      const last = bundles.at(-1)!;
      expect(geminiTurnFinalText(home, conversation, [last])).toEqual({ state: "pending", text: "" });
      // 반쯤 쓴 줄(줄바꿈 전)은 읽지 않는다.
      appendFileSync(path, lines.at(-1)!.slice(0, 40));
      expect(geminiTurnFinalText(home, conversation, [last]).state).toBe("pending");
      writeFileSync(path, lines.join("\n") + "\n");
      expect(geminiTurnFinalText(home, conversation, [last]).state).toBe("done");
      // 이 턴의 입력 줄조차 아직 없으면 앞 턴의 글을 읽지 않는다(pending).
      writeFileSync(path, lines.slice(0, -2).join("\n") + "\n");
      expect(geminiTurnFinalText(home, conversation, [last])).toEqual({ state: "pending", text: "" });
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("Claude 기록(실제 견본): 표지가 든 입력 뒤 마지막 모델 글", () => {
  const text = readFileSync(CLAUDE, "utf8");
  const lines = text.trim().split("\n");
  const bundle = (i: number) => /#iamceo_b_[A-Za-z0-9_-]{22}/.exec(lines.map(l => JSON.parse(l)).filter(e => e.type === "user" && typeof e.message.content === "string")[i]!.message.content)![0];

  test("도구 여러 번 뒤 end_turn 글. 비서의 영어 보고 끝 글은 대표에게 남기지 않는다. PM 턴의 한국어 끝 글은 그대로", () => {
    const first = parseClaudeTurnFinal(text, [bundle(0)]);
    expect(first.state).toBe("done");
    expect(first.text).toStartWith("I posted the answer to the CEO's two questions");
    expect(secretaryAnswerText(first.text)).toBeNull();
    expect(secretaryAnswerText(parseClaudeTurnFinal(text, [bundle(1)]).text)).toBeNull();
    expect(secretaryAnswerText(parseClaudeTurnFinal(text, [bundle(2)]).text)).toBeNull();
    const pm = parseClaudeTurnFinal(text, [bundle(3)]);
    expect(pm.state).toBe("done");
    expect(pm.text).toStartWith("메뉴 페이지 만드는 일은 '화면 문구' 팀장에게 맡겼습니다.");
    expect(parseClaudeTurnFinal(text, [bundle(4)]).text).toStartWith("아메리카노를 4,500원으로 고치라는 지시를");
    // 0.3.1 지침의 Claude 비서(시험 서버 C): 이어받기 + '안녕' → 도구 없이 글로 답함. 그 글이 대표에게 갈 답이다.
    const hello = parseClaudeTurnFinal(text, [bundle(5)]);
    expect(hello).toEqual({ state: "done", text: "안녕하세요. 무엇을 도와드릴까요?" });
    expect(secretaryAnswerText(hello.text)).toBe("안녕하세요. 무엇을 도와드릴까요?");
  });

  test("덜 쓰인 기록은 pending, 도구 앞의 글은 끝 글이 아니다, Esc 로 멈춘 턴은 빈 글", () => {
    // 마지막 턴의 끝 글 앞(도구 결과)까지만.
    const from = lines.findIndex(l => l.includes(bundle(4)));
    const cut = lines.findIndex((l, i) => i > from && JSON.parse(l).type === "assistant" && JSON.parse(l).message.stop_reason === "end_turn");
    const partial = lines.slice(0, cut).join("\n");
    expect(parseClaudeTurnFinal(partial, [bundle(4)])).toEqual({ state: "pending", text: "" });
    // 이 턴의 입력이 아직 없으면 앞 턴 글을 읽지 않는다.
    const before = lines.slice(0, lines.findIndex(l => l.includes(bundle(4)))).join("\n");
    expect(parseClaudeTurnFinal(before, [bundle(4)]).state).toBe("pending");
    // 도구 앞의 '확인해 볼게요' 뒤 도구만 부르고 끝난 턴(stop_reason end_turn, 글 없음): 빈 글.
    const head = lines.slice(0, lines.findIndex(l => l.includes(bundle(4))) + 1);
    const synthetic = [...head,
      JSON.stringify({ type: "assistant", message: { id: "msg_a", role: "assistant", model: "claude", content: [{ type: "text", text: "확인해 볼게요." }], stop_reason: "tool_use" } }),
      JSON.stringify({ type: "assistant", message: { id: "msg_a", role: "assistant", model: "claude", content: [{ type: "tool_use", id: "t1", name: "mcp__iamceo__post", input: {} }], stop_reason: "tool_use" } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: SECRETARY_SPOKE }] } }),
      JSON.stringify({ type: "assistant", message: { id: "msg_b", role: "assistant", model: "claude", content: [{ type: "text", text: "네" }], stop_reason: "end_turn" } }),
      JSON.stringify({ type: "system", subtype: "stop_hook_summary" })];
    expect(parseClaudeTurnFinal(synthetic.join("\n"), [bundle(4)])).toEqual({ state: "done", text: "네" });
    expect(parseClaudeTurnFinal(synthetic.slice(0, -2).join("\n"), [bundle(4)]).state).toBe("pending");
    const interrupted = [...synthetic.slice(0, -2), JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } })];
    expect(parseClaudeTurnFinal(interrupted.join("\n"), [bundle(4)])).toEqual({ state: "done", text: "" });
    // 파일로 읽기(꼬리 1 MiB).
    const dir = mkdtempSync(join(tmpdir(), "iamceo-final-c-"));
    try {
      writeFileSync(join(dir, "s.jsonl"), text);
      expect(readClaudeTurnFinal(join(dir, "s.jsonl"), [bundle(3)]).state).toBe("done");
      expect(readClaudeTurnFinal(join(dir, "none.jsonl"), [bundle(3)]).state).toBe("none");
      // 12-26 실측: 요청 모양을 적은 1 MB 넘는 줄이 입력과 답 사이·답 뒤에 끼고, 턴 도중 압축한 요약에 이 턴의 표지가 옮겨 적혀도 답을 읽는다.
      const seven = `#iamceo_b_${"L".repeat(22)}`, eight = `#iamceo_b_${"M".repeat(22)}`;
      const user = (content: string, extra = {}) => JSON.stringify({ type: "user", message: { role: "user", content }, ...extra });
      const huge = JSON.stringify({ type: "api-request-shape", shape: "x".repeat(1_200_000) });
      const long = [user(`안녕 ${seven}`), huge, user(`요약: ${seven}`, { isCompactSummary: true }),
        JSON.stringify({ type: "assistant", message: { id: "msg_c", role: "assistant", model: "claude", content: [{ type: "text", text: "네, 잘 받았어요." }], stop_reason: "end_turn" } }), huge,
        JSON.stringify({ type: "system", subtype: "turn_duration" })];
      writeFileSync(join(dir, "long.jsonl"), long.join("\n"));
      expect(readClaudeTurnFinal(join(dir, "long.jsonl"), [seven])).toEqual({ state: "done", text: "네, 잘 받았어요." });
      expect(readClaudeTurnFinal(join(dir, "long.jsonl"), [eight]).state).toBe("pending");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("찌꺼기 끝 글·보고꼴 혼잣말(실측 예문)", () => {
  test("턴 끝 찌꺼기는 빈 글로 본다", () => {
    for (const junk of ["​", "&#x200B;", ".", " ", "\n", "네", "네.", "전했어요.", "(전달 완료)", "​​.", "&#8203;"]) {
      expect(isSecretaryFiller(junk)).toBe(true);
      expect(secretaryAnswerText(junk)).toBeNull();
    }
    for (const real of ["알겠어요.", "네, 알겠어요.", "안녕하세요."]) expect(secretaryAnswerText(real)).toBe(real);
    // 답 안의 폭 없는 글자는 지운다.
    expect(secretaryAnswerText("안녕하세요​")).toBe("안녕하세요");
  });

  test("서버 지시를 옮긴 보고꼴(bench-B hydrogen·helium, bench-A)은 거르고, 해요체 답은 남긴다", () => {
    const monologues = [
      "완료: 인사에 답하고 오늘 어떤 일 도와드릴지 여쭤보았어요.",
      "완료: 진행 중인 요청은 없고, 메인 페이지 제목('오늘의 커피 4') 변경이 끝났다고 안내했어요. (커밋 5af91a1)",
      "완료: 지금 진행 중인 일이 없고 팀 모두 쉬는 중이라고 안내했어요.",
      "답변 완료: 에스프레소는 고압으로 진하게 뽑은 커피 원액이고, 아메리카노는 거기에 물을 더한 커피라고 안내했어요.",
      "진행 현황 안내 완료: 메인 페이지 제목을 '오늘의 커피 3'으로 바꾸는 일 1건이 진행 중이에요(PM 정리 중).",
      "기록 완료: 앞으로 커밋 메시지는 한국어로 쓰도록 남겨 두었어요.",
      "결재 완료: 메뉴 페이지 글씨를 조금 키우도록 답했어요.",
      "에스프레소와 아메리카노의 차이를 안내해 드렸어요",
      "인사에 답했어요. 무엇을 도와드릴지 여쭤봤습니다",
      "진행 중인 요청 1건을 안내해 드렸어요",
      "I've handed the CEO's request to the PM (동네 카페 B 총괄). It asks for the Instagram handle.",
    ];
    for (const line of monologues) expect(secretaryAnswerText(line)).toBeNull();
    const answers = [
      "네, 메뉴 페이지 만드는 일은 멈추라고 전했어요. 정리되면 바로 알려 드릴게요.",
      "오늘 16시 55분에 평일 오전 배포로 정하셨다가, 16시 56분에 평일 오후로 바꾸셨어요.",
      "네, 추천대로 첫 화면 큰 제목 아래에 예시 문구로 한 줄 소개를 넣도록 결재 답을 남겼어요.",
      "팀장이 사용법을 안내했어요.",
      "대표님께 말씀드린 대로 PM에게 전했어요.",
    ];
    for (const line of answers) expect(secretaryAnswerText(line)).toBe(line);
  });

  test("검토 talk-6: '완료:' 머리는 대표에게 한 일을 보고할 때만 거른다. 영어는 대표를 3인칭으로 가리킬 때만, PM·팀장이 한 말을 옮긴 줄은 답이다", () => {
    for (const line of [
      "지금 2건이에요.\n완료: 메인 제목 바꾸기\n진행 중: 메뉴 페이지 만들기",
      "완료: 메인 페이지 제목을 오늘의 커피로 바꿨어요.",
      "확인 완료: 오후로 바꿨어요.",
      "I've asked the PM to fix the title. I'll let you know when it's done.",
      "PM이 내일 오후에 배포한다고 안내했어요.",
      "PM에게 오후로 바꾸라고 말씀드렸어요.",
    ]) expect({ line, out: secretaryAnswerText(line) }).toEqual({ line, out: line });
    // 대화 동작 머리('현황 안내 완료:'·'전달 완료:')는 늘 보고꼴이다.
    expect(secretaryAnswerText("전달 완료: PM에게 메인 제목 바꾸기를 맡겼어요.")).toBeNull();
  });

  test("검토 talk-7: 소식 끝 글의 '전하지 않겠다'는 판단 문장은 뺀다(남는 말이 없으면 null). 소식 자체는 남긴다", () => {
    for (const line of ["이미 전한 소식이라 따로 말하지 않을게요.", "(참고) 항목이라 대표님께 전하지 않았어요.", "새로 전할 소식이 없어요.", "단계만 바뀐 소식이라 넘어갈게요.", "No update needed.", "Nothing to tell the owner."]) {
      expect({ line, out: secretaryNewsAnswerText(line) }).toEqual({ line, out: null });
    }
    expect(secretaryNewsAnswerText("끝났어요. 메인 제목을 '오늘의 커피'로 바꿨어요.")).toBe("끝났어요. 메인 제목을 '오늘의 커피'로 바꿨어요.");
    expect(secretaryNewsAnswerText("메인 제목은 끝났어요. 나머지는 이미 말씀드려서 따로 말하지 않을게요.")).toBe("메인 제목은 끝났어요.");
    expect(secretaryNewsAnswerText("PM이 확인을 구해요. 예약 마감을 저녁 8시로 바꿀까요?")).toBe("PM이 확인을 구해요. 예약 마감을 저녁 8시로 바꿀까요?");
  });
});

describe("실행기(CoreRunner, 가짜 core 의 agy): 비서만 턴 끝 글을 싣는다", () => {
  const BUNDLE = "#iamceo_b_BBBBBBBBBBBBBBBBBBBBBB";
  const ITEM = "#iamceo_AAAAAAAAAAAAAAAAAAAAAA";
  async function runOnce(kind: RunnerMember["kind"], prompt: string, deps: CoreRunnerDeps = {}, opt: { cli?: "gemini" | "claude"; interruptAfterMs?: number } = {}) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-final-run-")));
    const claudeHome = join(home, "claude-home"), codexHome = join(home, "codex-home"), geminiHome = join(home, "gemini-home"), run = join(home, "run");
    for (const dir of [claudeHome, codexHome, geminiHome, run]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const core = await startFakeCore({ claudeHome, contextHome: home, geminiHome });
    const member: RunnerMember = { id: "m_sec1", sessionGeneration: 1, projectId: "p_one", cli: opt.cli ?? "gemini", handle: kind === "secretary" ? "secretary" : "gem", name: kind === "secretary" ? "비서" : "결제 연동", cwd: home, sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "bypassPermissions", kind };
    const opts: StartOpts = { systemPromptFile: join(run, `${member.id}.rules.md`), mcpConfigFile: join(run, `${member.id}.mcp.json`), resume: false };
    writeFileSync(opts.systemPromptFile, "너는 시험 비서다.\n");
    writeFileSync(opts.mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: ["bridge"], env: { IAMCEO_TOKEN: "t", IAMCEO_URL: "http://127.0.0.1:1" } } } }), { mode: 0o600 });
    // 운영의 저장소처럼 이 터미널에 마지막으로 쓴 봉투(묶음 표지)를 알려 준다(Claude 는 이것으로만 이 턴의 입력을 찾는다).
    let paneId: string | null = null;
    const recoveryStore = { inputState: () => ({ unresolvedDispatches: [], lease: null }), saveLease() {}, removeLease() {},
      lastWrittenRun: () => paneId ? { ended: false, dispatch: { memberId: member.id, backend: "core", cli: member.cli, identity: { terminalId: paneId, sessionGeneration: 1, sessionId: null }, bundleMarker: BUNDLE, markers: [], baseline: { logs: [] }, dispatchId: "dp_test" } } : null } as never;
    const runner = new CoreRunner({ socketPath: core.socketPath, claudeBin: "/usr/bin/false", codexBin: "/usr/bin/false", geminiBin: "/usr/bin/false", claudeHome, codexHome, geminiHome, contextHome: home },
      { pollMs: 20, rpcTimeoutMs: 2000, sendTimeoutMs: 2000, contextTimeoutMs: 300, hookShadow: false, geminiMcpPrimeMs: 8_000, secretaryFinalWaitMs: 300, recoveryStore, ...deps });
    const events: RunnerEvent[] = [];
    runner.on(e => events.push(e));
    try {
      const started = await runner.start(member, opts);
      paneId = started.paneId;
      const live = { ...member, paneId: started.paneId, sessionId: started.sessionId };
      expect(await runner.send(live, prompt, opts)).toMatchObject({ ok: true });
      let interruptedAt: number | null = null;
      if (opt.interruptAfterMs !== undefined) { await Bun.sleep(opt.interruptAfterMs); interruptedAt = Date.now(); await runner.interrupt(live); }
      const end = Date.now() + 8_000;
      while (!events.some(e => e.type === "turn_end") && Date.now() < end) await Bun.sleep(10);
      const ended = events.find((e): e is Extract<RunnerEvent, { type: "turn_end" }> => e.type === "turn_end")!;
      const sessionId = events.find((e): e is Extract<RunnerEvent, { type: "session" }> => e.type === "session")?.sessionId ?? runner.observationState(member.id)?.identity.sessionId ?? "";
      return { ended, sessionId, endedAfterInterruptMs: interruptedAt === null ? null : Date.now() - interruptedAt };
    } finally { await runner.shutdown(); await core.stop(); rmSync(home, { recursive: true, force: true }); }
  }

  test("비서: 그 턴 봉투의 묶음 표지가 든 입력 뒤 agy 의 응답 글이 turn_end.finalText 로 실린다", async () => {
    const { ended, sessionId } = await runOnce("secretary", `[대표] "안녕"\n#msg_aaaaaaaaaaaa\n${ITEM}\n${BUNDLE}`);
    expect(ended.isError).toBe(false);
    expect(ended.finalText).toBe(`가짜 응답 ${sessionId.slice(0, 8)} 한글확인`);
  }, SLOW);

  test("팀장·총괄은 0.3.0 처럼 늘 빈 글이다(서버가 그 글을 대표·총괄에게 옮기지 않는다)", async () => {
    for (const kind of ["worker", "conductor"] as const) {
      const { ended } = await runOnce(kind, `지시 ${ITEM}\n${BUNDLE}`);
      expect(ended.isError).toBe(false);
      expect(ended.finalText).toBe("");
    }
  }, SLOW);

  test("서버가 멈춘 비서 턴(꼬리 끊기)은 끝 글이 기록에 쓰이기를 기다리지 않는다(기다리던 대표 글이 늦지 않게)", async () => {
    // 가짜 Claude 는 턴 끝 줄을 남기지 않아 기다리면 secretaryFinalWaitMs(3초)를 다 쓴다. 멈춘 턴은 곧바로 빈 글로 끝나야 한다.
    const { ended, endedAfterInterruptMs } = await runOnce("secretary", `[대표] "안녕" @fake:hold\n${ITEM}\n${BUNDLE}`, { secretaryFinalWaitMs: 3_000 }, { cli: "claude", interruptAfterMs: 300 });
    expect(ended.finalText).toBe("");
    expect(endedAfterInterruptMs!).toBeLessThan(2_000);
  }, SLOW);

  test("비서라도 표지가 없는 입력(사람이 친 글 등)의 턴은 빈 글이다", async () => {
    const { ended } = await runOnce("secretary", "표지 없는 글");
    expect(ended.finalText).toBe("");
  }, SLOW);
});

describe("서버: 실제 끝 글로 답한 턴에는 보고 보완이 붙지 않는다", () => {
  const agy = readFileSync(AGY, "utf8");
  const finals = (() => {
    const { home, conversation } = agyHome(agy);
    try { return agyBundles(agy).map(b => geminiTurnFinalText(home, conversation, [b]).text); } finally { rmSync(home, { recursive: true, force: true }); }
  })();
  type On = Awaited<ReturnType<typeof secretaryOn>>;
  const endWith = (t: On, finalText: string) => { t.runner.busy.delete(t.secretary.id); t.runner.cb({ type: "turn_end", memberId: t.secretary.id, finalText, isError: false }); };
  const supplements = (t: On) => t.runner.textsTo(t.secretary.id).filter(x => x.includes("보고 보완"));
  const secretaryMessages = (t: On) => t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.memberId === t.secretary.id);
  async function busyWith(t: On, text: string) {
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
    const said = await ownerSays(t, text);
    await until(() => t.runner.isBusy(t.secretary.id) && t.runner.textsTo(t.secretary.id).some(x => x.includes(`#${said.id}`)), "비서가 받음");
    return said;
  }

  test("'안녕' → agy 가 글로 답한 턴: 답변 글(replyTo)이 남고 보고 보완 둘째 턴이 없다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    const said = await busyWith(t, "안녕");
    endWith(t, finals[0]!);
    await until(() => secretaryMessages(t).some(m => m.body === finals[0]), "답 글");
    expect(secretaryMessages(t).find(m => m.body === finals[0])).toMatchObject({ kind: "답변", replyTo: said.id, title: "" });
    await Bun.sleep(150);
    expect(supplements(t)).toEqual([]);
    expect(t.store.requireMessage(said.id).reply?.state).toBe("replied");
  }, SLOW);

  test("post 로 답한 뒤 찌꺼기(' ')로 끝난 턴: 끝 글은 남기지 않고 보고 보완도 없다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    await busyWith(t, "안녕");
    await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "진행", title: "안녕하세요. 오늘 어떤 일을 도와드릴까요?" });
    const count = secretaryMessages(t).length;
    endWith(t, finals[1]!);
    await Bun.sleep(200);
    expect(secretaryMessages(t)).toHaveLength(count);
    expect(supplements(t)).toEqual([]);
  }, SLOW);

  test("rule 뒤 글로 답한 턴: 답 글에 기록함 칩(memory)이 붙고 보고 보완이 없다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    const said = await busyWith(t, "앞으로 커밋 메시지는 한국어로 써");
    const ruled = await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "rule", { action: "add", kind: "rule", text: "커밋 메시지는 한국어로 쓴다", source_message_id: said.id });
    expect(ruled.isError).toBeUndefined();
    endWith(t, finals[12]!);
    await until(() => secretaryMessages(t).some(m => m.body === finals[12]), "답 글");
    expect(secretaryMessages(t).find(m => m.body === finals[12])?.memory?.text).toContain("한국어");
    await Bun.sleep(150);
    expect(supplements(t)).toEqual([]);
  }, SLOW);

  test("정말 아무 말도 안 한 턴(찌꺼기 '.' 만)은 지금처럼 보고 보완을 묻는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    await busyWith(t, "안녕");
    const count = secretaryMessages(t).length;
    endWith(t, ".");
    await until(() => supplements(t).length > 0, "보고 보완");
    expect(secretaryMessages(t)).toHaveLength(count);
  }, SLOW);

  test("소식만 받은 턴의 찌꺼기 끝 글('.')은 대표 칸에 남기지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
    t.store.createTodo({ projectId: t.project.id, title: "결제 화면 확인" });
    await t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    await until(() => t.runner.isBusy(t.secretary.id) && t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]")), "소식 턴");
    const count = secretaryMessages(t).length;
    endWith(t, ".");
    await Bun.sleep(200);
    expect(secretaryMessages(t)).toHaveLength(count);
  }, SLOW);

  test("검토 talk-7: 소식만 받은 턴의 '전하지 않을게요' 끝 글은 대표 칸에 남지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
    t.store.createTodo({ projectId: t.project.id, title: "결제 화면 확인" });
    await t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    await until(() => t.runner.isBusy(t.secretary.id) && t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]")), "소식 턴");
    const count = secretaryMessages(t).length;
    endWith(t, "이미 전한 소식이라 따로 말하지 않을게요.");
    await Bun.sleep(200);
    expect(secretaryMessages(t)).toHaveLength(count);
  }, SLOW);

  test("검토 talk-8: 대표 글엔 request.reply 로 답하고 함께 온 소식은 끝 글 한 줄로 전하면, 그 끝 글이 소식 답으로 남는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    await busyWith(t, "안녕하세요");
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const asked = await t.orch.sendUserMessage(t.project.id, { text: "메뉴 페이지 하나 만들어 줘" });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && t.runner.textsTo(t.secretary.id).some(x => x.includes(`#${asked.id}`) && x.includes("[소식]")), "대표 글 + 소식 봉투");
    const made = await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "request", { action: "create", source_message_ids: [asked.id], reply: "네, PM에게 맡겼어요." });
    expect(made.isError).toBeUndefined();
    endWith(t, "그리고 도메인 결제 할 일이 생겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "그리고 도메인 결제 할 일이 생겼어요."), "소식 끝 글");
    expect(secretaryMessages(t).find(m => m.body === "그리고 도메인 결제 할 일이 생겼어요.")).toMatchObject({ replyTo: asked.id });
    // 소식이 없던 턴(또는 '네')이면 예전처럼 버린다.
    await busyWith(t, "고마워요");
    await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "진행", title: "네, 언제든 말씀하세요" });
    const count = secretaryMessages(t).length;
    endWith(t, "인사에 답하고 끝냈습니다.");
    await Bun.sleep(200);
    expect(secretaryMessages(t)).toHaveLength(count);
  }, SLOW);

  test("검토 talk-4: 비서의 보고 보완 글은 대화로 말하게 하고(Gemini·Claude 는 턴 끝 글), 보고꼴뿐인 post 는 대표 칸에 남지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    await busyWith(t, "안녕");
    endWith(t, ".");
    await until(() => supplements(t).length > 0, "보고 보완");
    const supplement = supplements(t).at(-1)!;
    expect(supplement).toContain("의 결과를 대표에게 말해 주세요.");
    expect(supplement).toContain("턴 끝 글 한두 문장(해요체)");
    expect(supplement).not.toContain("결과만 post로");
    expect(supplement).not.toContain("완료·막힘 또는 질문/위임 대기 상태를 명시하세요");
    const count = secretaryMessages(t).length;
    const refused = await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "완료", title: "완료: 인사에 답하고 오늘 어떤 일 도와드릴지 여쭤보았어요." });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("대표에게 할 말을 해요체로 다시 쓰세요");
    expect(secretaryMessages(t)).toHaveLength(count);
    // 보완 턴에서 글로 답하면 그 글이 답이고, 더 묻지 않는다.
    endWith(t, "안녕하세요. 무엇을 도와드릴까요?");
    await until(() => secretaryMessages(t).some(m => m.body === "안녕하세요. 무엇을 도와드릴까요?"), "답 글");
    await Bun.sleep(150);
    expect(supplements(t)).toHaveLength(1);
  }, SLOW);

  test("모드를 끈 뒤 끝난 비서 턴의 글은 0.3.0 처럼 아무 데도 남지 않는다", async () => {
    const t = await secretaryOn({ secretaryAlways: false, timings: { secretaryChat: { gatherMs: 0 } } });
    await busyWith(t, "안녕");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    const before = t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.memberId === t.secretary.id && m.kind === "답변").length;
    endWith(t, finals[0]!);
    await Bun.sleep(200);
    expect(t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.memberId === t.secretary.id && m.kind === "답변")).toHaveLength(before);
  }, SLOW);
});


