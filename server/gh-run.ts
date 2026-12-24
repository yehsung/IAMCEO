// GitHub 일을 하는 gh·git 실행 한 곳(0.4.0 둘째 묶음에서 server/github.ts 의 것을 그대로 옮겼다).
//
// 부르는 곳마다 다른 값은 인자로 받는다(지금 부르는 곳은 server/github.ts 뿐이다):
//
//   무엇                     시간 상한        출력            작업 폴더      지켜보기                     실패하면(부르는 쪽)
//   gh auth status           15초             버림            서버의 것      없음                         '로그인해 주세요'
//   gh repo list             15초             200만 바이트     서버의 것      없음                         '목록을 불러올 수 없습니다'
//   gh repo clone·git clone  10분(생성자 값)  버림            준비 폴더      2초마다 폴더 주인·크기 2GB   고정 글(크기 초과만 따로)
//   git config --unset       15초             버림            준비 폴더      위와 같음                    가져오기 실패
//
// 출력 상한을 넘으면 묶음째 끝내고 던진다(잘린 목록을 쓰지 않는다).
// 모두 같은 것: 환경(githubEnvironment), 표준 입력 없음, 표준 오류 버림, 새 프로세스 묶음, 시간이 넘으면 묶음째 SIGKILL,
// 0 이 아닌 종료 값·시간 초과는 "command failed" 를 던진다. 던지는 글에 명령의 출력은 싣지 않는다.
//
// 여기로 모으지 않은 실행 둘은 약속이 다르다. 합치면 동작이 바뀐다:
// - server/worktrees.ts spawnGit(작업본의 git·du·cp·rm·ps): 던지지 않고 결과를 돌려주고, 표준 오류도 읽으며, 4MB 를 넘으면 끝내지 않고 버린다.
//   환경에서 GH_* 를 모두 빼고, 시간이 넘으면 프로세스가 끝나기를 기다리지 않고 돌아온다.
// - server/devtools.ts runCommand(점검표의 판·로그인 읽기): 표준 출력·오류를 합쳐 256KB 까지 읽고, 관을 쥔 자식을 0.3초 뒤 SIGTERM 하며, gh 를 /usr/local/bin 에서도 찾는다.

/** Inherit authentication/PATH, but never inherit Git command, config or trace controls. */
export function githubEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(env).filter(([key]) => !/^(GIT_|GCM_|SSH_ASKPASS|GITHUB_HOST|GH_HOST|GH_REPO|GH_BROWSER|BROWSER)/i.test(key))),
    GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" };
}

/** gh·git 실행 파일. 없으면 null. */
export function ghExecutable(name: "gh" | "git", env: NodeJS.ProcessEnv): string | null {
  const found = Bun.which(name, { PATH: env.PATH ?? "" });
  if (found) return found;
  // launchd's default PATH often omits Homebrew. Tests only see their fake PATH.
  if (!env.IAMCEO_TEST) return Bun.which(name === "gh" ? "/opt/homebrew/bin/gh" : "/usr/bin/git");
  return null;
}

/** 도는 동안 지켜볼 것. 던지면 명령을 묶음째 끝내고 그 오류를 그대로 낸다. */
export interface GhGuard {
  /** 띄우기 직전에 한 번. */
  before: () => Promise<void>;
  /** everyMs 마다, 그리고 명령이 0 으로 끝난 뒤 한 번. */
  check: () => Promise<void>;
  everyMs: number;
}
export interface GhRunOptions {
  /** 서버의 환경. githubEnvironment 로 걸러서 넘긴다. */
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs: number;
  /** 표준 출력을 읽는 상한(바이트). 넘으면 묶음째 끝내고 "output limit" 를 던진다. 없으면 출력을 버리고 빈 글을 돌려준다. */
  outputLimit?: number;
  guard?: GhGuard;
}

/** args 를 그대로(셸 없이) 띄워 끝날 때까지 기다리고 표준 출력을 돌려준다. 실패는 던진다. */
export async function runGh(args: string[], { env, cwd, timeoutMs, outputLimit, guard }: GhRunOptions): Promise<string> {
  if (guard) await guard.before();
  const child = Bun.spawn(args, { env: githubEnvironment(env), cwd, stdin: "ignore", stdout: outputLimit !== undefined ? "pipe" : "ignore", stderr: "ignore", detached: true });
  let timedOut = false, monitorError: Error | undefined;
  let checking: Promise<void> | undefined;
  const killGroup = () => {
    // gh spawns git. Stop the whole job before cleaning its reserved directory.
    try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* already exited */ } }
  };
  const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);
  const monitor = guard ? setInterval(() => {
    if (checking) return;
    checking = guard.check().catch(error => { monitorError = error; killGroup(); }).finally(() => { checking = undefined; });
  }, guard.everyMs) : undefined;
  try {
    const read = async () => {
      if (outputLimit === undefined) return "";
      const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = []; let size = 0;
      while (true) {
        const item = await reader.read(); if (item.done) break;
        size += item.value.length;
        if (size > outputLimit) { killGroup(); await child.exited; throw new Error("output limit"); }
        chunks.push(item.value);
      }
      return Buffer.concat(chunks).toString("utf8");
    };
    const [output, code] = await Promise.all([read(), child.exited]);
    await checking;
    if (monitorError) throw monitorError;
    if (timedOut || code !== 0) throw new Error("command failed");
    await guard?.check();
    if (timedOut) throw new Error("command failed");
    return output;
  } catch (error) {
    killGroup();
    await child.exited;
    throw error;
  } finally { clearTimeout(timer); clearInterval(monitor); await checking; }
}

// ---- 0.4.0(S7): 결과를 보고 정해야 하는 실행(server/github-link.ts·github-watch.ts) ----
// runGh 와 다른 것: 던지지 않고 종료 값·출력·표준 오류를 돌려준다. 표준 오류에는 주소가 섞일 수 있어 그대로 보이거나 적지 않는다(gitFailureLine 을 거친다).
//   gh api(조회·PR 만들기) 20초 · 검사 기록 60초(끝만 남긴다) · git fetch·push 120초

/** githubEnvironment 에서 IAMCEO 의 값까지 뺀 환경. 사용자의 pre-push 훅도 이 환경을 받는다. */
export function outsideEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(githubEnvironment(env)).filter(([key]) => !/^(?:IAMCEO|HC)_/i.test(key)));
}

export interface GhResult { code: number; stdout: string; stderr: string; timedOut: boolean }

/** args 를 셸 없이 띄워 결과를 돌려준다. keep 이 "tail" 이면 끝 limit 바이트만, 아니면 처음 limit 바이트만 남긴다. 시간이 넘으면 묶음째 끝낸다. */
export async function captureGh(args: string[], { env, cwd, timeoutMs, limit = 4 * 1024 * 1024, keep = "head" }: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number; limit?: number; keep?: "head" | "tail" }): Promise<GhResult> {
  let child: ReturnType<typeof Bun.spawn>;
  try { child = Bun.spawn(args, { env: outsideEnvironment(env), cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true }); }
  catch { return { code: -1, stdout: "", stderr: "spawn failed", timedOut: false }; }
  let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
  const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } };
  const read = (stream: ReadableStream<Uint8Array>) => {
    let held = Buffer.alloc(0);
    const done = (async () => {
      try {
        const reader = stream.getReader();
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          const part = next.value;
          if (keep === "head" ? held.length < limit : true) held = Buffer.concat([held, part]);
          if (held.length > limit) held = keep === "head" ? held.subarray(0, limit) : Buffer.from(held.subarray(-limit));
        }
      } catch { /* 읽기를 그만두었다 */ }
    })();
    return { done, text: () => held.toString("utf8") };
  };
  const out = read(child.stdout as ReadableStream<Uint8Array>), err = read(child.stderr as ReadableStream<Uint8Array>);
  const deadline = new Promise<void>(done => { timer = setTimeout(() => { timedOut = true; kill(); done(); }, timeoutMs); });
  await Promise.race([child.exited, deadline]);
  clearTimeout(timer);
  // 훅이 뒤에 남긴 프로세스가 관을 쥐고 있어도 끝난 명령을 기다리지 않는다.
  await Promise.race([Promise.all([out.done, err.done]), Bun.sleep(1_000)]);
  return { code: timedOut ? -1 : await child.exited, stdout: out.text(), stderr: err.text(), timedOut };
}
