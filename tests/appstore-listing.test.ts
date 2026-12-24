// 0.2.5 W: App Store 등록 정보(docs/appstore/ko.md·en.md)의 글이 App Store Connect 의 한도와 약속을 지키는지.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../docs/appstore");
const FIELDS = ["name", "subtitle", "promotionalText", "description", "keywords", "whatsNew"] as const;
type Field = (typeof FIELDS)[number];
/** App Store Connect 의 글자 수 한도(문자). */
const LIMITS: Record<Field, number> = { name: 30, subtitle: 30, promotionalText: 170, description: 4000, keywords: 100, whatsNew: 4000 };

/** `## <칸>` 아래 첫 ```text 상자의 글. */
export function parseListing(markdown: string): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {};
  for (const section of markdown.split(/^## /m).slice(1)) {
    const field = section.split("\n", 1)[0].trim() as Field;
    const block = /```text\n([\s\S]*?)\n```/.exec(section);
    if ((FIELDS as readonly string[]).includes(field) && block) out[field] = block[1];
  }
  return out;
}

const listings = {
  ko: parseListing(readFileSync(resolve(ROOT, "ko.md"), "utf8")),
  en: parseListing(readFileSync(resolve(ROOT, "en.md"), "utf8")),
};

describe("App Store 등록 정보", () => {
  for (const [lang, listing] of Object.entries(listings)) {
    test(`${lang}: 모든 칸이 있고 한도를 넘지 않는다`, () => {
      for (const field of FIELDS) {
        const text = listing[field];
        expect(text, `${lang}.${field}`).toBeDefined();
        expect(text!.trim().length, `${lang}.${field}`).toBeGreaterThan(0);
        // App Store Connect 는 글자(UTF-16 단위가 아니라 문자) 수로 센다.
        expect([...text!].length, `${lang}.${field}`).toBeLessThanOrEqual(LIMITS[field]);
      }
      expect([...listing.name!].length).toBeGreaterThanOrEqual(2);
      // 키워드: 쉼표로 나누고 쉼표 뒤에 띄어 쓰지 않는다(빈 칸·중복 없음). 한국어도 바이트로 세는 경우를 생각해 100바이트 안으로.
      const keywords = listing.keywords!.split(",");
      expect(keywords.every(word => word.length > 0 && word === word.trim())).toBe(true);
      expect(new Set(keywords.map(word => word.toLowerCase())).size).toBe(keywords.length);
      expect(Buffer.byteLength(listing.keywords!, "utf8")).toBeLessThanOrEqual(100);
    });

    test(`${lang}: 키워드에 상표·다른 앱 이름이 없고, iPhone 알림은 조건(Mac 서버 판)과 중계를 함께 밝힌다`, () => {
      // 심사 지침 2.3.7: 키워드에 상표나 다른 앱의 이름을 넣지 않는다.
      expect(listing.keywords!).not.toMatch(/claude|codex|anthropic|openai|tailscale|github|chatgpt|cursor/i);
      // 0.2.5 부터 App Store 판도 알림 중계로 알림을 받는다(PRIVACY.md 1·2절). 새로운 기능에서 알림을 말하는 줄은 Mac 서버 판 조건을, 설명은 중계를 밝힌다.
      const notificationLines = listing.whatsNew!.split("\n").filter(line => lang === "ko" ? /알림/.test(line) : /notification/i.test(line));
      for (const line of notificationLines) expect(line).toMatch(lang === "ko" ? /서버[^\n]*0\.\d+\.\d+ 이상/ : /server[^\n]*0\.\d+\.\d+ or later/i);
      expect(listing.description!).toMatch(lang === "ko" ? /중계/ : /relay/);
      // "운영하는 서버가 없다"는 말은 중계와 어긋난다.
      expect(listing.description!).not.toMatch(/IAMCEO가 운영하는 서버도 없|no IAMCEO cloud/);
      // 이름은 IAMCEO 로 시작한다. 미국 스토어에는 다른 계정의 'IAMCEO' 가 있어 영어 이름에는 설명을 붙인다(App Store Connect 가 같은 이름을 거절).
      expect(listing.name).toBe(lang === "ko" ? "IAMCEO" : "IAMCEO: AI Coding Team");
    });
  }

  test("영어 등록 정보에는 한글이 없다(언어 선택지 이름 '한국어'만 빼고)", () => {
    for (const field of FIELDS) expect(listings.en[field]!.replaceAll("한국어", ""), field).not.toMatch(/[가-힣]/);
  });

  test("두 언어의 새로운 기능은 같은 항목 수이고, 설명은 샘플과 언어 선택을 알린다", () => {
    const bullets = (text: string) => text.split("\n").filter(line => line.startsWith("• ")).length;
    expect(bullets(listings.ko.whatsNew!)).toBe(bullets(listings.en.whatsNew!));
    expect(listings.en.description).toContain("Explore the sample");
    expect(listings.ko.description).toContain("샘플로 둘러보기");
    expect(listings.en.description).toContain("Settings → General → Language");
    expect(listings.ko.description).toContain("설정 → 일반 → 언어");
  });

  test("쓴 글이 AI 회사로 간다는 것을 두 언어의 설명과 심사 메모가 밝히고, 심사 메모는 4,000바이트를 넘지 않는다", () => {
    expect(listings.ko.description).toMatch(/고른 AI 회사로 전송됩니다|선택한 AI 회사로 전송됩니다/);
    expect(listings.en.description).toMatch(/to the company behind the AI you chose/);
    const notes = /```text\n([\s\S]*?)\n```/.exec(readFileSync(resolve(ROOT, "README.md"), "utf8"))![1];
    expect(Buffer.byteLength(notes, "utf8")).toBeLessThanOrEqual(4000);
    expect(notes).toContain("THIRD-PARTY AI (Guideline 5.1.2(i))");
    expect(notes).toMatch(/Anthropic, OpenAI or Google/);
  });

  test("읽는 함수는 칸 이름과 글 상자만 본다", () => {
    expect(parseListing("## name\n\n설명\n\n```text\nX\n```\n\n## other\n```text\nY\n```\n")).toEqual({ name: "X" });
  });
});
