// 0.4.0: 비서가 대표를 부르는 이름. 이름의 규칙과 문장은 앱과 함께 읽는 tests/fixtures/owner-address.json 으로 본다.
import { describe, expect, test } from "bun:test";
import { OWNER_ADDRESS_MAX, ownerAddressNotice, ownerAddressRule, parseOwnerAddress, withOwnerAddress } from "../server/owner-address.ts";
import { takeRuleNotice } from "../server/project-rules.ts";
import { renderRole } from "../server/roles.ts";
import { secretaryAnswerText, secretaryNewsAnswerText } from "../server/secretary-conversation.ts";
import { mustRender, SERVER_TEXTS, textRef, type ServerTextCode } from "../shared/server-text.ts";
import cases from "./fixtures/owner-address.json";
import { httpApi, ownerSays, secretaryOn, setup, until, withWorker } from "./secretary-fixture.ts";

const NAMED = "대표를 부르는 이름";
const RULE_HEAD = "## 대표를 부르는 말";
type T = Awaited<ReturnType<typeof secretaryOn>>;
const noticeFor = (t: T, id: string) => takeRuleNotice(t.store, t.store.requireMember(id))?.text ?? null;
const compacted = (t: T, id: string) => t.runner.cb({ type: "activity", memberId: id, kind: "system", notice: true, text: textRef("activity.claude_idle_compacted") });
const settingRow = (t: Pick<T, "store">) => t.store.db.query("SELECT value FROM settings WHERE key = 'ownerAddress'").get();

describe("이름의 규칙", () => {
  test("받는 이름은 다듬어 저장하고, 빈 글자와 대표님은 처음 값, 나머지는 거절한다", () => {
    expect(cases.max).toBe(OWNER_ADDRESS_MAX);
    for (const one of cases.accepted) expect({ in: one.in, out: parseOwnerAddress(one.in) }).toEqual({ in: one.in, out: one.out });
    for (const one of cases.reset) expect({ in: one, out: parseOwnerAddress(one) }).toEqual({ in: one, out: null });
    for (const one of cases.rejected) expect({ in: one.in, why: one.why, out: parseOwnerAddress(one.in) }).toEqual({ in: one.in, why: one.why, out: undefined });
    expect(parseOwnerAddress(3)).toBeUndefined();
  });
});

describe("서버 문장", () => {
  const codes = (Object.keys(SERVER_TEXTS) as ServerTextCode[]).filter(code => SERVER_TEXTS[code].ko.includes("대표님"));

  test("대표님이 든 문장 전부가 공용 사례에 있고, 이름과 조사가 맞다. 영어는 그대로다", () => {
    expect(cases.texts.map(one => one.code).sort()).toEqual([...codes].sort());
    for (const one of cases.texts) {
      const params = one.params as Record<string, string>;
      expect(mustRender({ code: one.code, params }, "ko")).toBe(one.initial);
      const english = mustRender({ code: one.code, params }, "en");
      for (const [name, text] of Object.entries(one.named)) {
        expect({ code: one.code, name, text: mustRender({ code: one.code, params: { ...params, ownerAddress: name } }, "ko") }).toEqual({ code: one.code, name, text });
        expect(mustRender({ code: one.code, params: { ...params, ownerAddress: name } }, "en")).toBe(english);
      }
    }
  });

  test("대표나 팀장이 쓴 글 속의 대표님은 바꾸지 않는다", () => {
    const shown = mustRender({ code: "chat.owner_message_late", params: { name: "대표님 일정", id: "del_1", ownerAddress: "대장" } }, "ko");
    expect(shown).toContain("대표님 일정에게 보낸 대장 메시지가");
  });

  test("값은 대표를 부르는 문장에만 더한다. 이름을 바꾸지 않았으면 받은 것 그대로다", () => {
    const calls = { code: "chat.owner_message_late", params: { name: "결제", id: "del_1" } }, other = { code: "activity.start_cancelled" };
    expect(withOwnerAddress(calls, undefined)).toBe(calls);
    expect(withOwnerAddress(other, "대장")).toBe(other);
    expect(withOwnerAddress(calls, "대장").params).toEqual({ name: "결제", id: "del_1", ownerAddress: "대장" });
  });
});

describe("설정", () => {
  test("PUT /api/settings: 다듬은 값, 되돌리기, 거절. 바꾸지 않은 서버의 설정에는 칸이 없다", async () => {
    const t = setup();
    const api = await httpApi(t);
    const before = await (await api("GET", "/api/settings")).text();
    expect(before).not.toContain("ownerAddress");
    const put = async (ownerAddress: string) => { const r = await api("PUT", "/api/settings", { ownerAddress }); return { status: r.status, body: await r.json() as Record<string, unknown> }; };
    const revision = () => t.store.settingsRevision();
    const at = revision();
    expect(await put(" 대장님 ")).toMatchObject({ status: 200, body: { ownerAddress: "대장님" } });
    expect(revision()).toBe(at + 1);
    expect(await (await api("GET", "/api/settings")).json()).toMatchObject({ ownerAddress: "대장님" });
    expect(await put("[대장]")).toMatchObject({ status: 400, body: { code: "owner_address_invalid" } });
    expect((await put("가".repeat(201))).status).toBe(400);
    expect(t.store.getSettings().ownerAddress).toBe("대장님");
    // 다른 설정을 고쳐도 이름은 남는다.
    expect((await (await api("PUT", "/api/settings", { reportLanguage: "en" })).json() as Record<string, unknown>).ownerAddress).toBe("대장님");
    expect((await (await api("PUT", "/api/settings", { reportLanguage: "ko" })).json() as Record<string, unknown>).ownerAddress).toBe("대장님");
    for (const reset of cases.reset) {
      await put("민수");
      const done = await put(reset);
      expect(done.status).toBe(200);
      expect(done.body).not.toHaveProperty("ownerAddress");
      expect(settingRow(t)).toBeNull();
    }
    // 한 번 바꿨다가 되돌린 서버의 설정은 처음과 글자까지 같다(revision 은 다른 칸이면 뺀다).
    const plain = (text: string) => text.replace(/"revision":\d+/g, '"revision":0');
    expect(plain(await (await api("GET", "/api/settings")).text())).toBe(plain(before));
  });

  test("저장한 글: 그때의 이름을 값으로 함께 둔다. 이름을 또 바꿔도 앞 글은 그대로고, 바꾸지 않은 서버는 값도 문장도 예전 그대로다", () => {
    const t = setup();
    const late = () => t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "알림", title: "", body: "", text: textRef("chat.owner_message_late", { name: "결제", id: "del_1" }) });
    const read = (id: string) => t.store.requireMessage(id);
    const plain = late();
    expect(read(plain.id).textParams).toEqual({ name: "결제", id: "del_1" });
    expect(read(plain.id).body).toContain("보낸 대표님 메시지가");
    t.store.patchSettings({ ownerAddress: "대장" });
    const named = late();
    expect(read(named.id)).toMatchObject({ textCode: "chat.owner_message_late", textParams: { name: "결제", id: "del_1", ownerAddress: "대장" }, title: "대장 메시지 전달 지연" });
    expect(read(named.id).body).toContain("보낸 대장 메시지가");
    t.store.patchSettings({ ownerAddress: "민수" });
    expect(read(named.id).body).toContain("보낸 대장 메시지가");
    expect(read(plain.id).body).toContain("보낸 대표님 메시지가");
  });
});

describe("지침", () => {
  const vars = { PROJECT: "시범 웹", NAME: "비서", ROLE: "", CWD: "/private/tmp/x", RULES: "", DECISIONS: "" } as unknown as Parameters<typeof renderRole>[1];
  test("조각은 끝에만 붙고 앞은 글자까지 같다", () => {
    const base = renderRole("secretary", vars), named = renderRole("secretary", { ...vars, OWNER_ADDRESS: "대장님" });
    expect(base).not.toContain(RULE_HEAD);
    expect(named).toBe(`${base.trimEnd()}\n\n${ownerAddressRule("대장님")}\n`);
    expect(ownerAddressRule("대장님")).toContain("「대장님」이라고 한다");
    expect(ownerAddressRule("민수")).toContain("「민수」라고 한다");
  });

  test("이름을 바꾼 서버의 비서만 조각을 받는다. PM 과 팀장의 지침은 그대로다", async () => {
    const plain = await secretaryOn();
    await withWorker(plain);
    expect(plain.runner.starts.some(s => s.rules.includes(RULE_HEAD))).toBe(false);
    const t = setup();
    t.store.patchSettings({ ownerAddress: "대장님" });
    const pm = await t.orch.startConductor(t.project.id);
    await t.orch.pump(pm.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => t.runner.starts.some(s => s.memberId === secretary.id) && t.store.getAppliedConfig(pm.id)?.roleMode === "pm", "비서와 PM 띄움");
    expect(t.runner.starts.filter(s => s.memberId === secretary.id).every(s => s.rules.includes("「대장님」이라고"))).toBe(true);
    expect(t.runner.starts.filter(s => s.memberId === pm.id).some(s => s.rules.includes("대장님"))).toBe(false);
    expect(t.store.getAppliedConfig(secretary.id)?.ownerAddress).toBe("대장님");
    expect(t.store.getAppliedConfig(pm.id)).not.toHaveProperty("ownerAddress");
  });
});

describe("떠 있는 비서", () => {
  test("이름이 바뀌면 다시 열거나 깨우지 않고 다음 봉투에 한 번만 알린다", async () => {
    const t = await secretaryOn();
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "쉼");
    const starts = t.runner.starts.length, sent = t.runner.sent.length;
    await t.orch.updateSettings({ ownerAddress: "대장님" });
    await t.orch.updateSettings({ ownerAddress: "민수" });
    await t.orch.updateSettings({ ownerAddress: "민수" });
    await t.orch.pump(t.secretary.id);
    expect(t.runner.starts.length).toBe(starts);
    expect(t.runner.sent.length).toBe(sent);
    await ownerSays(t, "지금 어때요?");
    const envelope = t.runner.textsTo(t.secretary.id).at(-1)!;
    expect(envelope).toContain(`[시스템] ${ownerAddressNotice("민수")}`);
    expect(envelope).not.toContain("대장님");
    expect(envelope.split(NAMED).length).toBe(2);
    expect(noticeFor(t, t.secretary.id)).toBeNull();
    expect(noticeFor(t, t.pm.id) ?? "").not.toContain(NAMED);
    await t.orch.updateSettings({ ownerAddress: "" });
    expect(noticeFor(t, t.secretary.id)).toContain("다시 '대표님'이라고 한다");
  });

  test("이름을 바꾼 뒤 압축하면 다음 봉투에 지금 이름을 다시 알린다. 지침의 이름과 같으면 알리지 않는다", async () => {
    const t = await secretaryOn();
    compacted(t, t.secretary.id);
    expect(noticeFor(t, t.secretary.id) ?? "").not.toContain(NAMED);
    await t.orch.updateSettings({ ownerAddress: "대장님" });
    expect(noticeFor(t, t.secretary.id)).toContain("「대장님」");
    expect(noticeFor(t, t.secretary.id)).toBeNull();
    compacted(t, t.secretary.id);
    expect(noticeFor(t, t.secretary.id)).toContain("「대장님」");
    // 처음 값으로 되돌리면 지침(띄울 때의 이름)과 같아진다.
    await t.orch.updateSettings({ ownerAddress: "대표님" });
    noticeFor(t, t.secretary.id);
    compacted(t, t.secretary.id);
    expect(noticeFor(t, t.secretary.id) ?? "").not.toContain(NAMED);
  });
});

test("비서를 띄우는 사이에 이름이 바뀌면 지침에 든 앞 이름과 다르므로 다음 봉투에서 알린다", async () => {
  const t = setup();
  t.store.patchSettings({ ownerAddress: "대장님" });
  const pm = await t.orch.startConductor(t.project.id);
  await t.orch.pump(pm.id);
  const start = t.runner.start.bind(t.runner);
  t.runner.start = async (m, o) => {
    if (t.store.requireMember(m.id).kind === "secretary") t.store.patchSettings({ ownerAddress: "민수" });
    return start(m, o);
  };
  await t.orch.setSecretaryMode(t.project.id, { enabled: true });
  const secretary = t.store.getSecretary(t.project.id)!;
  await until(() => !!t.store.getAppliedConfig(secretary.id), "비서 띄움");
  expect(t.store.getAppliedConfig(secretary.id)?.ownerAddress).toBe("대장님");
  const told = () => takeRuleNotice(t.store, t.store.requireMember(secretary.id))?.text ?? t.runner.textsTo(secretary.id).join("\n");
  expect(told()).toContain("「민수」라고");
});

test("혼잣말 거르기: 바꾼 이름으로 쓴 혼잣말도 거른다. 남기는 글의 이름은 그대로다", () => {
  for (const name of ["대장님", "민수", "김 대표", "O'Neil"]) {
    expect({ name, out: secretaryAnswerText(`${name}께 답을 남겼습니다.`, name) }).toEqual({ name, out: null });
    expect(secretaryNewsAnswerText(`${name}에게 답변했습니다.`, name)).toBeNull();
    expect(secretaryAnswerText(`${name}, 결제 화면은 내일 끝나요.`, name)).toBe(`${name}, 결제 화면은 내일 끝나요.`);
  }
  expect(secretaryAnswerText("대표님께 답을 남겼습니다.", "대장님")).toBeNull();
  expect(secretaryAnswerText("대장님께 답을 남겼습니다.")).toBe("대장님께 답을 남겼습니다.");
});
