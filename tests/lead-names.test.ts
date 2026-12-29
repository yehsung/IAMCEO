// 0.5.0: 비서 모드의 PM 은 팀장을 여러 일에 다시 쓴다. 이름은 담당 분야로 짓고, 있는 이름에 번호만 붙인 이름은 받지 않는다.
import { expect, test } from "bun:test";
import { checksOn, ok, refused } from "./checks-fixture.ts";

const SLOW = 60_000;

test("있는 팀장의 이름에 번호만 붙인 이름은 까닭과 함께 거절하고, 범위로 구분한 이름은 받는다", async () => {
  const t = await checksOn(), add = (name: string, handle: string) => t.call(t.pm, "team_add", { name, role: "화면", handle });
  await ok(add("맥 화면", "mac"));
  for (const name of ["맥 화면 2", "맥 화면2", "맥 화면 13"]) {
    const why = await refused(add(name, "twin"));
    expect(why).toContain("'맥 화면' 직원이 이미 있어 번호만 붙인 이름은 쓰지 않습니다");
    expect(why).toContain("맡을 범위가 드러나는 이름으로");
  }
  expect(t.store.getMemberByHandle(t.project.id, "twin")).toBeNull();
  await ok(add("맥 설정 화면", "mac-settings"));
}, SLOW);

test("같은 분야의 팀장이 없으면 숫자로 끝나는 이름도 받는다(판 번호, 규격 이름)", async () => {
  const t = await checksOn();
  await ok(t.call(t.pm, "team_add", { name: "안드로이드 16", role: "앱", handle: "android" }));
  await ok(t.call(t.pm, "team_add", { name: "출시 0.5.0", role: "출시", handle: "release" }));
}, SLOW);
