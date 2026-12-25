// 0.5.0 보안 점검: 접속 코드와 열쇠가 기억·알림·진단 파일로 새지 않는다. 값은 모두 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { generateAccessCode } from "../server/config.ts";
import { redact } from "../server/diagnose.ts";
import { glanceLine } from "../server/glance.ts";
import { previewText } from "../server/push/preview.ts";
import { hasSecret, hideSecrets } from "../server/said-secrets.ts";
import { maskAccessCode, maskSecrets } from "../server/secret-mask.ts";

afterEach(() => maskAccessCode(() => ""));
const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NSJ9", "c2lnbmF0dXJlLXZhbHVl"].join(".");
const deviceKey = ["dk1", "dev_abc123", "Q".repeat(20) + "x9"].join("."), noticeKey = ["nk1", "dev_abc123", "R".repeat(20) + "x9"].join(".");

describe("접속 코드", () => {
  test("이름과 함께 적은 코드는 어느 값이든 가리고 기억에 적지 않는다", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateAccessCode();
      for (const text of [`접속 코드는 ${code} 야`, `접속코드: ${code}`, `access code is ${code}`, `accessCode=${code}`, `접속 키 ${code} 기억해 줘`, `${code} 가 접속 코드야`]) {
        expect([text, hideSecrets(text).includes(code), hasSecret(text), glanceLine(text, 200).includes(code)]).toEqual([text, false, true, false]);
      }
    }
    expect(hideSecrets("접속 코드 ab2c d3ef gh4j k5mn 이야")).not.toContain("d3ef");
  });
  test("코드가 없는 말은 그대로 둔다", () => {
    for (const text of ["접속 코드를 어디서 봐?", "접속 코드를 바꿔 줘", "access code 화면을 고쳐 줘", "접속 코드 입력칸이 좁다", "access key rotation documentation", "the access code page must also show when this code ends"]) {
      expect([text, hideSecrets(text), hasSecret(text)]).toEqual([text, text, false]);
    }
  });
  test("지금 쓰는 코드는 이름 없이 적어도 가린다", () => {
    const code = generateAccessCode();
    maskAccessCode(() => code);
    expect(hideSecrets(`폰에 ${code} 를 넣었어`)).not.toContain(code);
    expect(hasSecret(`폰에 ${code} 를 넣었어`)).toBe(true);
    expect(glanceLine(`폰에 ${code} 를 넣었어`, 200)).not.toContain(code);
    expect(previewText("", `폰에 ${code} 를 넣었어요`)).toBeNull();
    maskAccessCode(() => "code");
    expect(hideSecrets("this code works")).toBe("this code works");
  });
});

describe("열쇠 모양", () => {
  test("기기·알림·팀장 열쇠와 로그인 토큰을 가린다. 셸로 이어지는 값은 승인 카드에 그대로 보인다", () => {
    for (const secret of [deviceKey, noticeKey, jwt, "tk_" + "a1B2".repeat(6)]) {
      expect(maskSecrets(`값 ${secret} 끝`).text).toBe("값 •••• 끝");
      expect(maskSecrets(`echo ${secret} | sh`).text).toContain(secret);
    }
  });
  test("위젯 글은 자른 자리에 걸친 값도 가린다", () => {
    const secret = "ghp_" + "a1B2c3D4".repeat(5);
    for (let pad = 1_950; pad < 2_000; pad += 7) expect(glanceLine(`${"가".repeat(pad)} ${secret}`, 3_000)).not.toContain("ghp_");
  });
});

describe("진단 파일", () => {
  const pem = ["-----BEGIN PRIVATE KEY-----", "MIIB" + "aB3/".repeat(15), "zz" + "Qw9+".repeat(5), "-----END PRIVATE KEY-----"].join("\n"), email = ["someone", "mail.example"].join("@");
  test("이름을 모르는 비밀도 모양으로 가리고, 셸로 이어지는 글도 가린다", () => {
    const text = redact([`a ${deviceKey}`, `b ${jwt}`, `c ${email}`, `d echo ghp_${"a1B2".repeat(9)} | sh`, pem, "e 보통 기록 iamceo@1.2.3"].join("\n"), []);
    for (const secret of [deviceKey, jwt, email, "ghp_", "MIIB", "Qw9+"]) expect(text).not.toContain(secret);
    expect(text).toContain("e 보통 기록 iamceo@1.2.3");
    // 끝이 잘린 개인 키 뒤의 보통 기록은 남는다.
    const cut = redact([...pem.split("\n").slice(0, 3), "[server] 다음 줄"].join("\n"), []);
    expect(cut).not.toContain("Qw9+"); expect(cut).toContain("[server] 다음 줄");
  });
  test("JSON 은 구조가 그대로이고 빌드 번호는 남는다", () => {
    const build = "0123456789abcdef".repeat(4), text = JSON.stringify({ buildId: build, note: `x "${deviceKey}" y`, list: [email, 3, null, true] }, null, 2) + "\n";
    expect(JSON.parse(redact(text, [], [build]))).toEqual({ buildId: build, note: 'x "[가림]" y', list: ["[가림]", 3, null, true] });
    const plain = JSON.stringify({ a: 1, b: ["글"] }, null, 2) + "\n";
    expect(redact(plain, [])).toBe(plain);
  });
});

test("띄어쓰기 없이 아주 긴 줄도 바로 가린다: 위젯 글과 진단 파일을 만드는 동안 서버가 멈추지 않는다", () => {
  for (const unit of ["a-", "a.", "eyJabcdefgh-", "token-", "-", "a@b.", "dk1."]) {
    const long = unit.repeat(120_000 / unit.length | 0), began = performance.now();
    redact(long, []); glanceLine(long, 200); hideSecrets(long.slice(0, 20_000));
    expect([unit, performance.now() - began < 4_000]).toEqual([unit, true]);
  }
  // 긴 글 끝에 붙은 값과 주소는 그대로 가린다.
  const long = "a-".repeat(5_000);
  expect(redact(`${long} api-token=abcd1234efgh someone@mail.example`, [])).not.toMatch(/abcd1234efgh|mail\.example/);
  expect(redact(`${"a.".repeat(200)}someone@mail.example`, [])).not.toContain("mail.example");
}, 30_000);
