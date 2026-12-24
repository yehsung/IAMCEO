// `iamceo db …`: 서버가 꺼진 데이터 폴더의 DB 판을 다루는 명령. 진입 모듈(bin/iamceo.ts)은 연결만 한다.
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { say } from "../server/cli-text.ts";
import { homeDir } from "../server/config.ts";
import { databaseSchema, waitHomeOwner } from "../server/lifecycle/runtime.ts";
import { LifecycleError } from "../server/lifecycle/launchd.ts";
import { describeRehearsal, rehearseDatabase, type Rehearse } from "../server/lifecycle/rehearse.ts";
import { blockerLine, planStepDown, schedulesLine, secretaryLine, STEP_DOWN_TARGET, StepDownBlocked, stepDownDatabase, type StepDownDeps } from "../server/lifecycle/step-down.ts";

const usage = () => say("쓰는 법: iamceo db step-down 33 [--stop-programs] [--close-cards | --keep-cards] [--dry-run]",
  "Usage: iamceo db step-down 33 [--stop-programs] [--close-cards | --keep-cards] [--dry-run]");

export interface DbCommandDeps extends StepDownDeps {
  home?: string;
  /** 이 실행 파일을 다시 부르는 명령(예행이 새 프로세스에서 돈다). */
  self: string[];
  log?: (line: string) => void;
  /** 터미널에서 예·아니요를 묻는다. 물을 수 없으면(파이프·스크립트) null. */
  confirm?: ((question: string) => Promise<boolean>) | null;
  rehearse?: Rehearse;
  /** 내려가는 중인 서버가 데이터 폴더를 놓을 때까지 기다리는 시간. 기본 30초. */
  waitMs?: number;
}

export async function dbCommand(args: string[], deps: DbCommandDeps): Promise<void> {
  const [verb, ...rest] = args;
  if (verb === "step-down") return stepDown(rest, deps);
  // 배포 스크립트(scripts/deploy-live.sh)가 올리기 전에 새 코드로 부른다. 사람이 부르는 명령이 아니라 도움말에 적지 않는다.
  if (verb === "rehearse" && rest.length === 1) return rehearse(resolve(rest[0]!), deps);
  throw new LifecycleError(usage());
}

async function stepDown(args: string[], deps: DbCommandDeps): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    "stop-programs": { type: "boolean" }, "close-cards": { type: "boolean" }, "keep-cards": { type: "boolean" }, "dry-run": { type: "boolean" } } });
  if (positionals.length !== 1 || positionals[0] !== String(STEP_DOWN_TARGET) || (values["close-cards"] && values["keep-cards"])) throw new LifecycleError(usage());
  const log = deps.log ?? (line => console.log(line)), home = deps.home ?? homeDir(), path = join(home, "iamceo.db");
  if (!existsSync(path)) throw new LifecycleError(say(`데이터가 없습니다: ${path}`, `There is no data yet: ${path}`));
  const plan = planStepDown(path);
  if (!plan) {
    const schema = databaseSchema(path);
    if (schema % 1000 === STEP_DOWN_TARGET) return log(say(`이미 판 ${schema} 입니다. 바꾸지 않았습니다.`, `Already at version ${schema}. Nothing was changed.`));
    throw new LifecycleError(say(`판 ${schema} 의 DB 는 ${STEP_DOWN_TARGET} 으로 내릴 수 없습니다. 바꾸지 않았습니다.`, `A version ${schema} database cannot be lowered to ${STEP_DOWN_TARGET}. Nothing was changed.`));
  }
  const schedules = schedulesLine(plan.schedules), secretary = secretaryLine(plan.secretary);
  const cards = plan.uploads.map(card => `  · ${card.title}`).join("\n");
  if (values["dry-run"]) {
    log(say(`DB 판 ${plan.from} → ${plan.to}. 대화와 표는 그대로 둡니다.`, `Database version ${plan.from} → ${plan.to}. Conversations and tables stay as they are.`));
    for (const blocker of plan.blockers) log(`  · ${blockerLine(blocker)}`);
    if (cards) log(say(`열려 있는 'GitHub에 올리기' 결재:\n${cards}`, `Open GitHub upload decisions:\n${cards}`));
    if (secretary) log(secretary);
    if (schedules) log(schedules);
    return;
  }
  // 물어보기 전에 막는 것부터 본다. 잠금을 쥔 뒤 stepDownDatabase 가 한 번 더 본다.
  if (plan.blockers.some(blocker => blocker.code !== "program_running" || !values["stop-programs"])) throw new StepDownBlocked(plan.blockers);
  if (secretary) log(secretary);
  if (schedules) log(schedules);
  let closeUploads = values["close-cards"] === true;
  if (cards && !closeUploads && !values["keep-cards"]) {
    const question = say(`답을 기다리는 'GitHub에 올리기' 결재가 있습니다.\n${cards}\n이전 버전에서는 이 카드의 답이 다른 올리기의 허락으로 쓰일 수 있습니다. 닫을까요?`,
      `These GitHub upload decisions are waiting for an answer.\n${cards}\nIn the earlier version, an answer to them could be taken as permission for another upload. Close them?`);
    if (!deps.confirm) throw new LifecycleError(`${question}\n${say("닫으려면 --close-cards, 그대로 두려면 --keep-cards 를 붙여 다시 실행하세요.", "Run again with --close-cards to close them or --keep-cards to leave them.")}`);
    closeUploads = await deps.confirm(question);
  }
  // 방금 내린 서버(launchctl bootout)가 아직 정리하고 있을 수 있어 잠시 기다린다.
  const owner = await waitHomeOwner(home, deps.waitMs ?? 30_000, deps.sleep ?? (ms => Bun.sleep(ms))).catch(() => {
    throw new LifecycleError(say(`서버가 켜져 있습니다. 서버를 끈 뒤 다시 실행하세요: ${home}`, `The server is running. Stop it and run this again: ${home}`));
  });
  try {
    const done = await stepDownDatabase(owner, { closeUploads, stopPrograms: values["stop-programs"] }, deps);
    log(say(`DB 를 판 ${done.from} → ${done.to} 로 내렸습니다. 이제 0.3.4 서버가 이 DB 를 엽니다. 대화와 결재는 그대로입니다.${done.stopped ? ` 끈 프로그램 ${done.stopped}개.` : ""}${done.closed ? ` 닫은 결재 ${done.closed}건.` : ""}`,
      `The database is now version ${done.to} (was ${done.from}), so 0.3.4 can open it. Conversations and decisions are unchanged.${done.stopped ? ` Stopped ${done.stopped} program(s).` : ""}${done.closed ? ` Closed ${done.closed} decision(s).` : ""}`));
  } finally { owner.release(); }
}

/** 이 코드로 DB 사본을 이주·기동해 보고, 걸린 시간을 `startup_ms=<밀리초>` 한 줄로 적는다. 원본은 읽기만 한다. */
async function rehearse(source: string, deps: DbCommandDeps): Promise<void> {
  const result = await (deps.rehearse ?? rehearseDatabase)({ command: deps.self, source, timeoutMs: 600_000 });
  if (!result.ok || result.startupMs === null) throw new LifecycleError(say(`미리 돌려 보기 실패(${basename(source)}): ${describeRehearsal(result)}`, `Rehearsal failed (${basename(source)}): ${describeRehearsal(result)}`));
  (deps.log ?? (line => console.log(line)))(`startup_ms=${Math.round(result.startupMs)}`);
}
