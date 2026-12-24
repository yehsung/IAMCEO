// 0.4.0 예약의 허락 판정(server/schedule-consent.ts): 대표 글로 근거를 만드는 자리는 하나뿐이고, 예약이 없는 서버의 전달 글은 판정이 없던 때와 글자까지 같다.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import before from "./fixtures/owner-quotes.json";
import { ownerQuotes } from "./fixtures/owner-quotes.ts";

describe("예약이 없는 서버", () => {
  test("대표 글이 근거로 실리는 길의 전달 글과 도구 답이 앞 판과 글자까지 같다", async () => {
    expect(await ownerQuotes()).toEqual(before as never);
  }, 30_000);

  test("대표 글로 근거를 만드는 곳은 ownerMessageSource 뿐이다", () => {
    const server = join(import.meta.dir, "../server");
    const direct = readdirSync(server, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".ts") && file !== "schedule-consent.ts")
      .filter(file => /\{ id: \w+\.id, text: \w+\.body\b/.test(readFileSync(join(server, file), "utf8")));
    expect(direct).toEqual([]);
  });
});
