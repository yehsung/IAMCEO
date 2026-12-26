// 비서 AI 자동 전환의 스위치(설정 칸 secretaryAutoSwitch)의 모양과 고치기. 저장은 settings 표의 줄 하나라 옛 서버는 모르고 지나간다.
import type { CliProvider, SecretaryAutoSwitch, Settings, SettingsPatch } from "../shared/types.ts";

/** 옮겨 갈 차례. 원래 AI 는 뺀다. Antigravity 안의 Claude 는 여기 없다. */
export const SWITCH_ORDER = ["gemini", "claude", "codex"] as const satisfies readonly CliProvider[];

export const NOT_CHOSEN: SecretaryAutoSwitch = { on: null, ais: [] };

/** 아는 값만 남긴다. 켜져 있지 않으면 허락한 AI 도 없다. */
export function normalizeAutoSwitch(value: unknown): SecretaryAutoSwitch {
  const { on, ais } = (value && typeof value === "object" ? value : {}) as { on?: unknown; ais?: unknown };
  if (typeof on !== "boolean") return { on: null, ais: [] };
  return { on, ais: on ? SWITCH_ORDER.filter(cli => Array.isArray(ais) && ais.includes(cli)) : [] };
}

export const autoSwitchOf = (settings: Settings): SecretaryAutoSwitch => settings.secretaryAutoSwitch ?? NOT_CHOSEN;

/**
 * 받은 고침을 저장할 값으로 바꾼다. 바꿀 것이 없으면 그 칸을 뺀다: 받은 설정을 통째로 돌려보내는 화면이 on:null 을 실어 보내고,
 * 이미 켜진 것을 켜라고 하면 허락한 목록을 그대로 둔다. ais 없이 켜면 지금 쓸 수 있는 것을 확인한 AI 만 적는다(하나도 없어도 켠다. 필요할 때 묻는다).
 */
export async function autoSwitchPatch(patch: SettingsPatch, before: Settings, ready: (cli: CliProvider) => Promise<boolean>): Promise<SettingsPatch> {
  const asked = patch.secretaryAutoSwitch;
  if (!asked) return patch;
  const { secretaryAutoSwitch: _, ...rest } = patch;
  if (asked.on === null || (asked.on && !asked.ais && autoSwitchOf(before).on === true)) return rest;
  if (!asked.on || asked.ais) return { ...rest, secretaryAutoSwitch: normalizeAutoSwitch(asked) };
  const usable = await Promise.all(SWITCH_ORDER.map(cli => ready(cli).catch(() => false)));
  return { ...rest, secretaryAutoSwitch: { on: true, ais: SWITCH_ORDER.filter((_cli, i) => usable[i]) } };
}
