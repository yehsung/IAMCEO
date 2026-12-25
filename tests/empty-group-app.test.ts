import { expect, test } from "bun:test";
import { join } from "node:path";

// SwiftUI 에서 안이 빌 수 있는 Group 에 .task·.onAppear·.onChange 를 달면, 비어 있는 동안 그 일이 한 번도 돌지 않는다.
// '없으면 안 보인다'와 '읽어야 생긴다'가 맞물리면 화면이 영영 비어 있다(예약, 옛 판 목록, 전달 안내에서 세 번 났다).
// 읽는 일은 늘 있는 바깥 화면에 단다.

/** 비어도 괜찮은 곳과 그 까닭. */
const FINE: Record<string, string> = {
  "Views/ProjectRulesView.swift": "처음에는 늘 보이고, 규칙을 모르는 옛 서버라고 답한 뒤에만 빈다",
};

/** open 자리의 { 와 짝이 되는 } 의 자리. 문자열과 주석은 앞에서 지웠다. */
function close(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("{([".includes(text[i])) depth++;
    else if ("})]".includes(text[i]) && --depth === 0) return i;
  }
  return text.length;
}
/** 글자 안의 괄호가 짝을 흩뜨리지 않게 문자열과 주석을 같은 길이의 빈칸으로 바꾼다. */
function plain(source: string) {
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  return source.replace(/\/\/[^\n]*/g, blank).replace(/"(?:\\\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\\.|[^"\\\n])*"/g, blank);
}
/** 화면 하나도 내지 않을 수 있는 내용인가. */
function canBeEmpty(body: string): boolean {
  let i = 0, solid = false;
  while (i < body.length) {
    const rest = body.slice(i), space = /^[\s;]+/.exec(rest);
    if (space) { i += space[0].length; continue; }
    if (/^#(?:if|else|elseif|endif)\b/.test(rest)) { i += rest.search(/\n|$/); continue; }
    if (/^let\s/.test(rest)) { i += rest.search(/\n|$/); continue; }
    if (/^(?:if|switch)\b/.test(rest)) {
      const isSwitch = rest.startsWith("switch");
      let empty = false, closed = false;
      for (;;) {
        const open = body.indexOf("{", i), end = close(body, open), inner = body.slice(open + 1, end);
        if (isSwitch) { empty = inner.split(/\b(?:case\b[^:]*|default\s*):/).slice(1).some(canBeEmpty); closed = true; i = end + 1; break; }
        if (canBeEmpty(inner)) empty = true;
        i = end + 1;
        const next = /^\s*else\b(\s*if\b)?/.exec(body.slice(i));
        if (!next) break;
        i += next[0].length;
        if (!next[1]) { closed = true; const from = body.indexOf("{", i), to = close(body, from); if (canBeEmpty(body.slice(from + 1, to))) empty = true; i = to + 1; break; }
      }
      if (closed && !empty) solid = true;
      continue;
    }
    if (/^EmptyView\(\)/.test(rest)) { i += 11; continue; }
    solid = true; break;
  }
  return !solid;
}
/** Group 바로 뒤에 달린 것 가운데 화면이 있어야 도는 것. */
function hooks(text: string, from: number) {
  const found: string[] = [];
  let i = from;
  for (;;) {
    const next = /^\s*(?:#(?:if|else|elseif|endif)\b[^\n]*\s*)*\.(\w+)/.exec(text.slice(i));
    if (!next) return found;
    i += next[0].length;
    if (["task", "onAppear", "onChange"].includes(next[1])) found.push(next[1]);
    for (let more; (more = /^\s*(?=[({])/.exec(text.slice(i))); ) i = close(text, i + more[0].length) + 1;
  }
}
const problems = (source: string) => {
  const text = plain(source), found: string[] = [];
  for (const match of text.matchAll(/\bGroup \{/g)) {
    const open = match.index + match[0].length - 1, end = close(text, open), used = hooks(text, end + 1);
    if (used.length && canBeEmpty(text.slice(open + 1, end))) found.push(`${text.slice(0, match.index).split("\n").length}줄: ${used.join(", ")}`);
  }
  return found;
};

test("비어 있을 수 있는 Group 에 읽는 일을 달지 않는다", async () => {
  const root = join(import.meta.dir, "../native/Sources/IAMCEO"), found: string[] = [];
  for await (const path of new Bun.Glob("**/*.swift").scan(root)) {
    if (FINE[path]) continue;
    for (const line of problems(await Bun.file(join(root, path)).text())) found.push(`${path} ${line}`);
  }
  expect(found).toEqual([]);
});

test("검사가 고치기 전 모양을 잡고, 늘 화면이 있는 Group 은 지나친다", () => {
  expect(problems(`Group {\n if a {\n  Text("}")\n }\n}\n.task(id: key) { await read() }`)).toEqual(["1줄: task"]);
  expect(problems(`Group {\n if a { Text("1") } else {\n  let older = x\n  if !older.isEmpty { Text("2") }\n }\n}\n.padding(4)\n.onAppear { read() }`)).toEqual(["1줄: onAppear"]);
  expect(problems(`Group {\n if a { Text("1") } else { Color.clear }\n}\n.onAppear { read() }`)).toEqual([]);
  expect(problems(`Group {\n if a { Text("1") }\n}\n.padding(4)`)).toEqual([]);
});
