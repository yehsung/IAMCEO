// 0.4.0: 우리가 띄운 브라우저가 남아 있으면 끝낸다(끈 뒤, 켜기 바로 앞, 서버가 뜰 때).
//
// 실행 파일이 우리 폴더 안에 있고 우리 프로필을 인자로 든 것만 고른다. 이름이나 번들 ID 로 고르면 대표의 Chrome 이나 개발자의 다른 Chrome for Testing 까지 끄고,
// 프로필 경로만 보면 그 글자를 명령에 적은 셸(`ps | grep …`)이나 그 글이 인자로 든 AI 세션까지 끈다.
import { userInfo } from "node:os";
import { stopTrees, systemProcesses, type Proc, type ProcessTable } from "../process-tree.ts";

/** ps 가 바꿔 적는 글자(한글, 줄바꿈)를 빼고 견줄 만한 앞부분. */
const ascii = (text: string): string => /^[\x20-\x7e]*/.exec(text)![0];

/** roots 는 우리 실행 파일이 있는 폴더들(끝에 / 없이). */
export async function ownBrowsers(table: ProcessTable, roots: readonly string[], profile: string, uid = userInfo().uid): Promise<Proc[]> {
  const flag = `--user-data-dir=${profile}`;
  // 먼저 바뀌지 않는 앞부분으로 좁히고, 남은 것의 명령을 UTF-8 로 다시 읽어 글자까지 견준다.
  const near = (await table.list())?.filter(p => p.uid === uid && p.pid !== process.pid && roots.some(root => p.command.startsWith(ascii(`${root}/`))) && p.command.includes(ascii(flag))) ?? [];
  if (!near.length) return [];
  const commands = await table.commands(near.map(p => p.pid));
  return near.filter(p => {
    const command = commands.get(p.pid) ?? "";
    return roots.some(root => command.startsWith(`${root}/`)) && `${command} `.includes(` ${flag} `);
  });
}

/** 남은 것을 모두 끝낸다. 남지 않았으면(또는 모두 끝냈으면) true. */
export async function sweepBrowsers(roots: readonly string[], profile: string, table: ProcessTable = systemProcesses, graceMs = 2_000): Promise<boolean> {
  const found = await ownBrowsers(table, roots, profile);
  if (!found.length) return true;
  return (await stopTrees(table, found.map(p => ({ root: { pid: p.pid, started: p.started } })), { graceMs, pollMs: 100 })).every(Boolean);
}
