// 0.4.0 비서로 바꾼 결과를 밖에 알리는 값: 점검표(doctor.ts)와 업그레이드 예행(lifecycle/rehearse.ts)이 쓴다. DB 를 읽기만 하므로 서버가 꺼져 있어도 된다.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CliProvider, Project } from "../shared/types.ts";
import { adoptFailures } from "./secretary-adopt.ts";
import { ADOPTION_KEY, settingObject, type SecretaryAdoption } from "./secretary-carry.ts";
import { roleCustomizations } from "./roles.ts";
import type { Store } from "./store.ts";

type Db = Pick<Store, "db">;

export interface SecretaryDoctorFacts {
  /** 비서와 일하도록 바꾼 프로젝트 수. */
  adopted: number;
  /** 바꾸지 못한 프로젝트와 마지막 까닭. 보관한 프로젝트는 뺀다. */
  failures: { name: string; error: string }[];
  /** 비서가 쓸 AI 가 준비되지 않은 프로젝트. 떠 있는 서버만 안다. */
  needsAi: { name: string; cli: CliProvider; installed: boolean }[];
  /** 비서가 잇달아 뜨지 못한 프로젝트. 떠 있는 서버만 안다. */
  stuck: { name: string; error: string }[];
  /** 바꾸기 앞의 DB 사본 이름(데이터 폴더 안에 아직 있는 것만). 앞의 버전으로 손수 돌아갈 때 쓴다. */
  backups: string[];
  /** 비서 모드인 프로젝트가 모두 conductor.extra.md 를 이어 읽는다(roles.ts LEAD_EXTRA). */
  readsLeadExtra: boolean;
  /** 서버가 뜰 때 바꾸기 앞의 DB 사본을 만들지 못한 까닭. 디스크가 가득 차면 실패 기록도 DB 에 남지 않으므로 떠 있는 서버의 기억에서 온다. */
  backupError?: string;
}

/** 직접 고친 conductor.md 가 있는데 PM 의 지침(pm.md·pm.extra.md)은 두지 않았는가. 그 글은 PM 에게 옮겨지지 않는다. */
export function leadRulesUnused(store: Db, home: string): boolean {
  if (!Object.values(records(store)).some(record => record?.via === "upgrade")) return false;
  try {
    const roles = roleCustomizations(join(home, "roles"));
    return !!roles.find(role => role.kind === "conductor")?.replacement && !roles.some(role => role.kind === "pm");
  } catch { return false; }
}

const records = (store: Db): Record<string, Partial<SecretaryAdoption> | undefined> => settingObject(store, ADOPTION_KEY) as Record<string, Partial<SecretaryAdoption> | undefined>;

/** 바꾼 적도 바꾸다 실패한 적도 없고 멈춘 비서도 없으면 null(점검표는 지금 그대로다). projects 는 떠 있는 서버가 아는 목록이다. */
export function secretaryDoctorFacts(store: Db, home: string, projects: readonly Project[] = [], backupError?: string): SecretaryDoctorFacts | null {
  const adoptions = records(store), failed = adoptFailures(store), modes = settingObject(store, "secretaryMode") as Record<string, { enabled?: unknown } | undefined>;
  const active = store.db.query<{ id: string; name: string }, []>("SELECT id, name FROM projects WHERE archived = 0 ORDER BY created_at, id").all();
  const failures = active.flatMap(({ id, name }) => failed[id] ? [{ name, error: failed[id].error }] : []);
  const needsAi: SecretaryDoctorFacts["needsAi"] = [], stuck: SecretaryDoctorFacts["stuck"] = [];
  for (const { name, archived, secretary } of projects) {
    const setup = archived ? undefined : secretary?.setup;
    if (setup?.state === "needs_ai") needsAi.push({ name, cli: setup.cli, installed: setup.reason !== "not_installed" });
    else if (setup?.state === "failed") stuck.push({ name, error: setup.error ?? "" });
  }
  const adopted = Object.values(adoptions).filter(record => record && record.via !== "create").length;
  if (!adopted && !failures.length && !needsAi.length && !stuck.length && !backupError) return null;
  const names = [...Object.values(adoptions).map(record => record?.backup), ...Object.values(failed).map(failure => failure.backup)];
  const backups = [...new Set(names.filter((name): name is string => !!name && existsSync(join(home, name))))].sort();
  const on = active.filter(({ id }) => modes[id]?.enabled === true);
  return { adopted, failures, needsAi, stuck, backups, readsLeadExtra: on.length > 0 && on.every(({ id }) => !!adoptions[id]), ...(backupError ? { backupError } : {}) };
}

/** 이 시각 뒤에 비서와 일하도록 바꾼 프로젝트와 바꾸지 못한 프로젝트의 수. */
export function adoptionTally(store: Db, since: string): { adopted: number; failed: number } {
  return {
    adopted: Object.values(records(store)).filter(record => typeof record?.at === "string" && record.at >= since).length,
    failed: Object.values(adoptFailures(store)).filter(failure => failure.at >= since).length,
  };
}
