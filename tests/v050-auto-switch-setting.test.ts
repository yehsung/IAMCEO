// 0.5.0 비서 AI 자동 전환의 스위치: 처음 값, 켜고 끄기, 허락한 AI 채우기, 받은 설정을 통째로 돌려보낼 때.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { CliProvider, SecretaryAiState, SecretaryAutoSwitch, Settings } from "../shared/types.ts";
import { normalizeAutoSwitch } from "../server/secretary-auto-setting.ts";
import { httpApi, setup } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
async function world(states: Partial<Record<CliProvider, SecretaryAiState>> = {}) {
  const t = await setup(); let asked = 0;
  t.orch.secretaryAiState = async cli => { asked++; return states[cli] ?? "not_installed"; };
  const api = await httpApi(t);
  const settings = async () => (await (await api("GET", "/api/settings")).json()) as Settings;
  const put = async (secretaryAutoSwitch: unknown, rest: object = {}) => { const r = await api("PUT", "/api/settings", { secretaryAutoSwitch, ...rest }); return { status: r.status, value: ((await r.json()) as Settings).secretaryAutoSwitch }; };
  return { ...t, api, settings, put, asked: () => asked };
}

describe("비서 AI 자동 전환 스위치", () => {
  test("처음은 고른 적 없음이고 늘 싣는다", async () => {
    expect((await (await world()).settings()).secretaryAutoSwitch).toEqual({ on: null, ais: [] });
  });
  test("켜면 지금 로그인된 AI 만 적는다. 확인하지 못한 AI 는 넣지 않는다", async () => {
    const w = await world({ gemini: "ready", claude: "ready", codex: "unknown" });
    expect((await w.put({ on: true })).value).toEqual({ on: true, ais: ["gemini", "claude"] });
    expect((await w.settings()).secretaryAutoSwitch).toEqual({ on: true, ais: ["gemini", "claude"] });
  });
  test("하나도 확인하지 못해도 켜진다", async () => {
    const w = await world(); w.orch.secretaryAiState = async () => { throw new Error("읽지 못함"); };
    expect(await w.put({ on: true })).toEqual({ status: 200, value: { on: true, ais: [] } });
  });
  test("이미 켜져 있으면 다시 켜도 허락한 AI 가 그대로다", async () => {
    const w = await world({ gemini: "ready", claude: "ready", codex: "ready" });
    await w.put({ on: true, ais: ["claude", "gemini", "claude"] });
    const revision = w.store.settingsRevision(), asked = w.asked();
    expect((await w.put({ on: true })).value).toEqual({ on: true, ais: ["gemini", "claude"] });
    expect(w.asked()).toBe(asked);
    expect(w.store.settingsRevision()).toBeGreaterThanOrEqual(revision);
  });
  test("끄면 허락한 AI 가 비고, 켠 적이 없어도 끌 수 있다", async () => {
    const w = await world({ claude: "ready" });
    expect((await w.put({ on: false, ais: ["claude"] })).value).toEqual({ on: false, ais: [] });
  });
  test("on:null 은 무시하고 함께 온 다른 설정은 저장한다", async () => {
    const w = await world({ claude: "ready" });
    await w.put({ on: true });
    const whole = await w.settings();
    expect(await w.put({ on: null, ais: [] }, { idleSleepHours: 12 })).toEqual({ status: 200, value: { on: true, ais: ["claude"] } });
    expect((await w.settings()).idleSleepHours).toBe(12);
    expect((await w.api("PUT", "/api/settings", { secretaryAutoSwitch: whole.secretaryAutoSwitch, idleSleepHours: 24 })).status).toBe(200);
  });
  test("모르는 칸과 모르는 AI 는 400", async () => {
    const w = await world();
    for (const bad of [{ on: "yes" }, { on: true, ais: ["llama"] }, { on: true, extra: 1 }, { ais: [] }]) expect((await w.put(bad)).status).toBe(400);
  });
  test("저장된 값이 이상하면 고른 적 없음으로 읽는다", () => {
    const empty: SecretaryAutoSwitch = { on: null, ais: [] };
    for (const value of [undefined, null, "on", [], { on: "true" }]) expect(normalizeAutoSwitch(value)).toEqual(empty);
    expect(normalizeAutoSwitch({ on: true, ais: ["codex", "x", "gemini"] })).toEqual({ on: true, ais: ["gemini", "codex"] });
  });
});
