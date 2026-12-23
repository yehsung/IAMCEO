// 감독자용 배포 도구(scripts/deploy-live.sh, scripts/install-mac.sh)의 --dry-run 과 앞선 상태 확인.
// 임시 홈·임시 git 저장소·가짜 실행 파일만 쓴다. 진짜 서비스·앱·키체인은 부르지 않는다(실제 실행은 여기서 시험하지 않는다).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
// 짧은 프로세스를 많이 띄운다. 바쁜 Mac 에서 파일만 따로 돌려도(기본 5초) 떨어지지 않게 한다.
setDefaultTimeout(30_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

/** 상태를 바꾸는 명령은 부르면 실패하고 기록이 남는다. */
const MUST_NOT_RUN = ["launchctl", "sqlite3", "curl", "osascript", "open", "ditto", "mv", "cp", "rm", "mkdir", "lsof"];
function sandbox() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dep-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin"), home = join(dir, "home");
  mkdirSync(bin); mkdirSync(home);
  const script = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o700); };
  for (const name of MUST_NOT_RUN) script(name, `echo "${name} $*" >> "${dir}/ran.log"; exit 91`);
  script("pgrep", "exit 1");
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const run = (name: string, args: string[], extra: Record<string, string> = {}) => {
    const result = Bun.spawnSync(["/bin/bash", join(root, "scripts", name), ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  };
  const ran = () => existsSync(join(dir, "ran.log")) ? readFileSync(join(dir, "ran.log"), "utf8") : "";
  const tree = () => (readdirSync(dir, { recursive: true }) as string[]).filter(path => !path.includes(".git/")).sort();
  return { dir, bin, home, script, put, run, ran, tree };
}

function liveFixture() {
  const box = sandbox();
  const live = join(box.dir, "live");
  mkdirSync(live);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "user.name=Fixture", "-c", "user.email=1+fixture@users.noreply.github.com", "-C", live, ...args], { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  box.put(join(live, "bin/iamceo.ts"), "// one"); git("add", "."); git("commit", "-qm", "one");
  const old = git("rev-parse", "HEAD");
  git("checkout", "-qb", "next"); box.put(join(live, "bin/iamceo.ts"), "// two"); git("commit", "-qam", "two");
  const next = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  const data = join(box.home, "data");
  box.put(join(data, "iamceo.db"), "not opened");
  box.put(join(data, "config.json"), JSON.stringify({ port: 7990, accessCode: "do-not-print" }));
  const plist = join(box.home, "Library/LaunchAgents/com.iamceo.server.plist");
  const service = (program: string[]) => box.put(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>com.iamceo.server</string>
<key>ProgramArguments</key><array>${program.map(item => `<string>${item}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict><key>IAMCEO_HOME</key><string>${data}</string></dict></dict></plist>`);
  service(["/opt/bun", join(live, "bin/iamceo.ts"), "serve"]);
  return { ...box, live, git, old, next, data, service };
}

test("deploy-live --dry-run: 백업·합치기·다시 시작을 차례대로 보이기만 하고 아무것도 바꾸지 않는다", () => {
  const f = liveFixture(), before = f.tree();
  const result = f.run("deploy-live.sh", [f.old.slice(0, 7), "next", "--dry-run"]);
  expect(result.code, result.output).toBe(0);
  const at = (needle: string) => { const index = result.output.indexOf(needle); expect(index, needle).toBeGreaterThanOrEqual(0); return index; };
  const order = [at("[dry-run] 백업:"), at("[dry-run] git -C"), at("[dry-run] launchctl kickstart -k gui/"), at("[dry-run] http://127.0.0.1:7990/"), at("[dry-run] 확인:"), at("[dry-run] 되돌리기")];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // 자료 그림을 옮긴 DB 는 옛 서버가 열지 않는다. 되돌리는 명령보다 먼저 알린다.
  expect(at("iamceo files pictures put-back 을 먼저")).toBeLessThan(at("reset --keep"));
  expect(result.output).toContain(`${f.old.slice(0, 7)} → ${f.next.slice(0, 7)} (커밋 1개)`);
  // 할 일은 모두 dry-run 표시가 붙는다('== ' 는 실제로 할 때의 표시다).
  expect(result.output).not.toMatch(/^== /m);
  expect(result.output).not.toContain("do-not-print");
  expect(f.ran()).toBe("");
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  expect(f.tree()).toEqual(before);
});

test("deploy-live: 라이브가 적은 커밋이 아니거나, 바뀐 파일이 있거나, 앞으로만 합칠 수 없거나, 다른 폴더면 백업 전에 멈춘다", () => {
  const f = liveFixture();
  const refuse = (args: string[], why: string) => {
    // --dry-run 이 없어도 확인에서 멈춘다.
    const result = f.run("deploy-live.sh", args);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain(why);
    expect(f.ran()).toBe("");
  };
  refuse([f.next.slice(0, 7), "next"], "라이브의 커밋이 다릅니다");
  refuse(["main", "next"], "7자리 이상");
  refuse([f.old, "no-such-branch"], "올릴 커밋을 찾지 못했습니다");
  refuse([f.old, f.old], "이미 그 커밋입니다");
  refuse([f.old, "next", "--live", f.home], "다릅니다");
  writeFileSync(join(f.live, "stray.txt"), "");
  refuse([f.old, "next"], "커밋하지 않은 변경");
  rmSync(join(f.live, "stray.txt"));
  // 라이브에만 있는 커밋: next 로 앞으로만 합칠 수 없다.
  f.put(join(f.live, "only-live.txt"), ""); f.git("add", "."); f.git("commit", "-qm", "live only");
  refuse([f.git("rev-parse", "HEAD"), "next"], "앞으로만 합칠 수 없습니다");
  f.git("checkout", "-q", "next");
  refuse([f.next, "main"], "main 이 아닙니다");
  // 앱에 든 서버(소스 폴더가 아님)는 이 도구의 몫이 아니다.
  f.service(["/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo", "serve"]);
  refuse([f.old, "next"], "소스 폴더에서 돌지 않습니다");
  expect(f.run("deploy-live.sh", []).code).toBe(2);
});

/** codesign 흉내: 앱마다 옆에 둔 sig 파일(팀, 서명 조건)을 읽는다. 권한은 서버 실행 파일 옆의 rights. */
function appFixture() {
  const box = sandbox();
  const app = (path: string, o: { version: string; team: string; bundle?: string }) => {
    box.put(join(path, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${o.bundle ?? "com.example.app"}</string><key>CFBundleShortVersionString</key><string>${o.version}</string></dict></plist>`);
    box.put(join(path, "Contents/MacOS/IAMCEO"), "app");
    box.put(join(path, "Contents/Resources/runtime/iamceo"), "server");
    box.put(join(path, "Contents/team"), o.team);
    return path;
  };
  box.script("codesign", `for last; do :; done
base=\${last%/Contents/*}
case "$*" in
  *--force*|*--sign*) echo "codesign $*" >> "${box.dir}/ran.log"; exit 91 ;;
  *--entitlements*) [ "$(cat "$base/Contents/team")" = "not set" ] || printf '<plist>rights</plist>' ;;
  "-d -r- "*) echo "designated => team $(cat "$base/Contents/team")" >&2 ;;
  "-dv "*) echo "TeamIdentifier=$(cat "$base/Contents/team")" >&2 ;;
  "--verify "*) exit 0 ;;
  *) exit 90 ;;
esac`);
  box.script("security", `echo '  1) 00 "Developer ID Application: Someone Else (OTHERTEAM1)"'; echo '  2) 00 "Developer ID Application: Fixture (FIXTURETM1)"'`);
  return { ...box, app, installed: app(join(box.dir, "Apps/IAMCEO.app"), { version: "0.9.0", team: "FIXTURETM1" }) };
}

test("install-mac --dry-run: 서명 → 서명 조건 확인 → 앞 앱 백업과 교체 → 열기 차례를 보이기만 한다", () => {
  const f = appFixture();
  const built = f.app(join(f.dir, "built/IAMCEO.app"), { version: "0.9.1", team: "not set" });
  const before = f.tree();
  const result = f.run("install-mac.sh", [built, "--dry-run", "--installed", f.installed]);
  expect(result.code, result.output).toBe(0);
  const at = (needle: string) => { const index = result.output.indexOf(needle); expect(index, needle).toBeGreaterThanOrEqual(0); return index; };
  const order = [at("설치된 앱 0.9.0 → 새 앱 0.9.1"), at("[dry-run] 서명("), at("[dry-run] 확인: 서명이 온전하고"), at("[dry-run] 확인: 앱에 든 서버"), at("[dry-run] 앞 앱을"), at("[dry-run] 앱 열고")];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(result.output).not.toMatch(/^== /m);
  expect(f.ran()).toBe("");
  expect(f.tree()).toEqual(before);
  // 이미 같은 조건으로 서명된 앱은 다시 서명하지 않는다.
  const signed = f.app(join(f.dir, "signed/IAMCEO.app"), { version: "0.9.1", team: "FIXTURETM1" });
  const again = f.run("install-mac.sh", [signed, "--dry-run", "--installed", f.installed]);
  expect(again.code, again.output).toBe(0);
  expect(again.output).toContain("이미 설치된 앱과 같은 조건으로 서명돼 있습니다");
  expect(again.output).not.toContain("서명(");
  expect(f.ran()).toBe("");
});

test("install-mac: 판·앱이 다르거나, 설치된 앱이 없거나 배포 서명이 아니거나, 같은 팀의 인증서가 없으면 아무것도 하지 않고 멈춘다", () => {
  const f = appFixture();
  const built = f.app(join(f.dir, "built/IAMCEO.app"), { version: "0.9.1", team: "not set" });
  const refuse = (args: string[], why: string) => {
    const result = f.run("install-mac.sh", args);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain(why);
    expect(f.ran()).toBe("");
  };
  refuse([built, "--installed", f.installed, "--version", "0.9.2"], "앱의 판이 다릅니다");
  refuse([built, "--installed", join(f.dir, "Apps/none.app")], "설치된 앱이 없습니다");
  refuse([f.installed, "--installed", f.installed], "같은 폴더");
  refuse([f.app(join(f.dir, "other/IAMCEO.app"), { version: "0.9.1", team: "not set", bundle: "com.example.other" }), "--installed", f.installed], "다른 앱");
  refuse([built, "--installed", f.app(join(f.dir, "adhoc/IAMCEO.app"), { version: "0.9.0", team: "not set" })], "배포 서명이 없어");
  f.script("security", `echo '  1) 00 "Developer ID Application: Someone Else (OTHERTEAM1)"'`);
  refuse([built, "--installed", f.installed], "인증서가 없습니다");
  expect(f.run("install-mac.sh", []).code).toBe(2);
});

test("배포 도구에 이 Mac 의 값(팀 ID, 홈 경로, 프로세스 번호)이 없다", () => {
  for (const name of ["deploy-live.sh", "install-mac.sh"]) {
    const source = readFileSync(join(root, "scripts", name), "utf8");
    expect(source, name).not.toMatch(/\/Users\/|\/private\/tmp\//);
    expect(source, name).not.toMatch(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10}\b/);
    expect(source, name).not.toMatch(/\bps [^\n]*-p \d|\bkill (-\w+ )?\d/);
  }
});
