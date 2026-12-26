// 0.5.0 대화 기록에서 봉투가 남아 있는지와 그 뒤의 압축을 읽는다(server/runner/conversation-log.ts). 줄 모양은 진짜 CLI 의 것이고 글은 지어낸 것이다.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { traceEnvelope } from "../server/runner/conversation-log.ts";
import { GEMINI_CHECKPOINT_HEAD } from "../server/runner/gemini-transcript.ts";
import type { CliProvider } from "../shared/types.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-trace-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const A = "#iamceo_b_aaaa", B = "#iamceo_b_bbbb";
const shapes: Record<CliProvider, { said: (text: string) => object; squeezed: object; quoted: (text: string) => object }> = {
  claude: { said: text => ({ type: "user", message: { role: "user", content: text } }), squeezed: { type: "system", subtype: "compact_boundary" }, quoted: text => ({ type: "user", isCompactSummary: true, message: { role: "user", content: text } }) },
  codex: { said: text => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }), squeezed: { type: "compacted", payload: {} }, quoted: text => ({ type: "response_item", payload: { type: "function_call_output", output: text } }) },
  gemini: { said: text => ({ type: "USER_INPUT", content: text }), squeezed: { type: "CHECKPOINT", source: "SYSTEM", status: "DONE", content: `${GEMINI_CHECKPOINT_HEAD} 앞의 것` }, quoted: text => ({ type: "TOOL_OUTPUT", content: text }) },
};
let n = 0;
const file = (entries: object[], tail = "") => { const path = join(root, `${n++}.jsonl`); writeFileSync(path, entries.map(entry => `${JSON.stringify(entry)}\n`).join("") + tail); return path; };

for (const cli of ["claude", "codex", "gemini"] as const) test(`${cli}: 봉투가 남았는지, 그 뒤에 압축이 있었는지`, () => {
  const { said, squeezed, quoted } = shapes[cli], trace = (entries: object[], marker = B, tail = "") => traceEnvelope(cli, root, file(entries, tail), marker);
  expect(trace([said(`첫 말 ${A}`), said(`둘째 말 ${B}`)])).toEqual({ kept: true, compacted: false });
  expect(trace([said(`첫 말 ${A}`)])).toEqual({ kept: false, compacted: false });
  // 봉투 앞의 압축은 이미 다룬 것이다. 뒤의 것만 센다.
  expect(trace([said(`첫 말 ${A}`), squeezed, said(`둘째 말 ${B}`)])).toEqual({ kept: true, compacted: false });
  expect(trace([said(`둘째 말 ${B}`), squeezed, quoted(`옮겨 적은 ${B}`)])).toEqual({ kept: true, compacted: true });
  // 다른 글에 옮겨 적힌 표식은 받은 봉투가 아니다. 반쯤 쓴 줄도 읽지 않는다.
  expect(trace([quoted(`옮겨 적은 ${B}`)])).toEqual({ kept: false, compacted: false });
  expect(trace([said(`첫 말 ${A}`)], B, JSON.stringify(said(`둘째 말 ${B}`)))).toEqual({ kept: false, compacted: false });
});
test("기록이 없거나 뿌리 밖이면 남지 않은 것으로 본다", () => {
  expect(traceEnvelope("claude", root, null, A)).toEqual({ kept: false, compacted: false });
  expect(traceEnvelope("claude", root, "/etc/hosts", A)).toEqual({ kept: false, compacted: false });
  expect(traceEnvelope("claude", root, join(root, "없음.jsonl"), A)).toEqual({ kept: false, compacted: false });
});
