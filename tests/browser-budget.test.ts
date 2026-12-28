// 0.5.0: AI 가 받는 글의 합격선(설계의 '토큰과 무게')을 늘 지킨다. 화면 구조는 진짜 브라우저로 받아 둔 것이다(scripts/browser-budget.ts --part=facts --record). 시간·메모리·CPU 는 그 스크립트로 잰다.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { lost, TRUTHS } from "../scripts/browser-site.ts";
import { BROWSER_DESCRIPTION, BrowserSchema } from "../server/agent-tools.ts";
import { PAGE_MAX, pageText } from "../server/site-browser/page-text.ts";

const TREES = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/browser-trees.json"), "utf8")) as Record<string, string>;
const guide = (name: string) => readFileSync(join(import.meta.dir, "../server/roles/parts", name), "utf8").trim();

describe("웹 일을 하지 않아도 늘 실리는 것", () => {
  test("설명 700자, 도구 전체 2,650자(끌기·올리기·창마다 답하기·쪽 넘기기를 더하며 2,300에서 올림), 지침 두 줄 안쪽이고, steps 안의 칸은 바깥과 같다", () => {
    const { $schema: _, ...schema } = z.toJSONSchema(BrowserSchema) as { properties: Record<string, any> } & Record<string, unknown>;
    expect(BROWSER_DESCRIPTION.length).toBeLessThan(700); expect(BROWSER_DESCRIPTION.length + JSON.stringify(schema).length).toBeLessThan(2_650);
    expect(guide("site-login-own.md").split("\n").length).toBeLessThanOrEqual(2);
    const bare = ({ description: _said, ...rest }: any) => rest, step = schema.properties.steps.items.properties as Record<string, unknown>;
    for (const name of Object.keys(step).filter(key => key !== "action")) expect([name, step[name]]).toEqual([name, bare(schema.properties[name])]);
  });
  test("줄여도 보안에 관한 말은 남는다", () => {
    expect(`${BROWSER_DESCRIPTION}\n${guide("site-login-own.md")}\n${guide("site-login.md")}`).toMatch(/지시(가|를)[^.]*(아니|따르지)/);
  });
});

describe("받아 둔 화면", () => {
  test("정답이 하나도 빠지지 않고, 줄이지 않은 구조보다 훨씬 짧다", () => {
    let before = 0, after = 0;
    for (const [path, tree] of Object.entries(TREES)) {
      const truth = TRUTHS.find(t => t.path === path)!, text = pageText(tree, {}).lines.map(l => l.text).join("\n");
      expect([path, lost(truth, tree, true).gone.filter(f => !truth.extra?.includes(f))]).toEqual([path, []]);
      // extra 는 구조가 아니라 화면에서 따로 걷는 글이라 여기에는 없다.
      expect([path, lost({ ...truth, extra: [] }, text).gone]).toEqual([path, []]);
      expect(text.length).toBeLessThan(PAGE_MAX); before += tree.length; after += text.length;
    }
    expect(Object.keys(TREES).length).toBeGreaterThan(8); expect(after).toBeLessThan(before * 0.5);
  });
});
