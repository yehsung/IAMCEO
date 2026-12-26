/** 0.4.0(S3): 무거운 빌드 알아보기(server/build-detect.ts). 이름만 적힌 명령, 스크립트 안의 빌드, 남을 기다리는 스크립트. */
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUILD_HOLD_MS, buildOnly, heavyBuild, midWork, RUN_HOLD_MS } from "../server/build-detect.ts";
import { readShell } from "../server/shell-read.ts";

const root = mkdtempSync(join(tmpdir(), "iamceo-build-detect-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const file = (path: string, text: string) => { const full = join(root, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text); chmodSync(full, 0o755); return full; };
const label = (command: string, cwd = root) => heavyBuild(command, { cwd, home: root })?.label ?? null;

describe("짧은 시험과 빌드만 하는 명령(0.5.0)", () => {
  test.each([["tsc --noEmit", "tsc"], ["cd web && npx vitest run a.test.ts", "vitest"], ["bunx tsc -p .", "tsc"], ["python3 -m pytest -q", "pytest"], ["bun test tests/a.test.ts 2>&1 | tail", "bun test"], ["pnpm exec jest", "jest"],
    ["npm test", null], ["tsc --version", null], ["grep -rn vitest .", null], ["echo 'bun test'", null]])("%s → %s", (command, name) => expect(midWork(command!, { cwd: root, home: root })).toBe(name));
  test.each([["swift build -c release", true], ["cd ios && xcodebuild build | xcbeautify", true], ["./gradlew assembleRelease", true], ["swift build && swift test", false], ["swift build && .build/debug/App --bench", false], ["swift build && python3 bench.py", false], ["bun bench.ts", false]] as const)(
    "%s: 빌드만 %p", (command, only) => expect(buildOnly(command, { cwd: root, home: root })).toBe(only));
});

describe("명령 글", () => {
  test.each([
    ["swift build", "swift build"],
    ["swift build -c release 2>&1 | tail -20", "swift build"],
    ["cd native && swift test --filter Foo", "swift test"],
    ["swift run App", "swift run"],
    ["xcodebuild -project A.xcodeproj -scheme App build", "xcodebuild build"],
    ["xcodebuild -scheme App", "xcodebuild"],
    ["xcodebuild -scheme App clean archive -archivePath /tmp/a", "xcodebuild archive"],
    ["env DEVELOPER_DIR=/X nice -n 10 xcrun --sdk macosx xcodebuild test", "xcodebuild test"],
    ["time swift build", "swift build"],
    ["/usr/bin/time -o time.txt swift build", "swift build"],
    ["/usr/bin/time -l -h -p -o 'time log.txt' swift test", "swift test"],
    ["/usr/bin/time -al -otime.txt xcodebuild build", "xcodebuild build"],
    ["/usr/bin/time -lo time.txt swift build", "swift build"],
    ["/usr/bin/time -ofoo swift build", "swift build"],
    ["gtime -v -f '%e %M' --output time.txt swift build", "swift build"],
    ["gtime --format=%e --output=time.txt swift build", "swift build"],
    ["nice -n 5 time -p -- swift build", "swift build"],
    ["FOO=1 BAR=2 swift build", "swift build"],
    ["caffeinate -i swift test", "swift test"],
    ["timeout 600 swift test", "swift test"],
    ["./gradlew :app:assembleDebug --console plain", "gradlew :app:assembleDebug"],
    ["cd android && ./gradlew clean bundleRelease", "gradlew bundleRelease"],
    ["gradle -p android test", "gradle test"],
    ["bundletool build-apks --bundle=a.aab", "bundletool build-apks"],
    ["java -jar /opt/bundletool-all-1.15.jar build-apks", "bundletool build-apks"],
    ["xcrun simctl boot 'iPhone 17'", "simctl boot"],
    ["cargo build --release", "cargo build"],
    ["cargo +nightly test", "cargo test"],
    ["flutter build ipa", "flutter build ipa"],
    ["bash -lc 'cd x && swift build'", "swift build"],
    ["OUT=$(swift test 2>&1); echo \"$OUT\"", "swift test"],
    ["CMD='swift build'; $CMD -c debug", "swift build"],
    ["ARGS=(swift test --parallel)\n\"${ARGS[@]}\"", "swift test"],
    ["bash <<'EOF'\nswift build\nEOF", "swift build"],
    ["(cd a; xcodebuild test) && echo ok", "xcodebuild test"],
    ["for s in A B; do xcodebuild -scheme $s build; done", "xcodebuild build"],
  ])("%s", (command, expected) => expect(label(command)).toBe(expected));

  test.each([
    "swift --version", "swift package resolve", "swift build --show-bin-path", "swift build --help", "swift test --list-tests",
    "/usr/bin/time -o swift build", "time -o out.txt git status", "gtime --help swift build",
    "xcodebuild -version", "xcodebuild -list -project A.xcodeproj", "xcodebuild -scheme A -showBuildSettings", "xcodebuild -help", "xcodebuild clean",
    "xcrun --find swift", "xcrun simctl list devices", "xcrun simctl io booted screenshot a.png", "xcrun simctl openurl booted https://a", "xcrun simctl shutdown all",
    "./gradlew --stop", "./gradlew tasks", "./gradlew :app:dependencies", "gradle --version", "cargo check", "flutter doctor",
    "tsc --noEmit", "npm run build", "bun test", "echo \"swift build\"", "grep -rn xcodebuild .", "git commit -m 'swift build 고침'", "ssh mac swift build", "command -v swift",
    "rg 'swift test' docs | head", "cat <<'EOF' > build.txt\nswift build\nEOF", "", "   ", "echo 'unterminated",
  ])("빌드가 아니다: %s", command => expect(label(command)).toBeNull());

  test("계속 돌 수 있는 swift run 은 자리를 짧게 쥔다", () => {
    expect(heavyBuild("swift run App", { cwd: root })?.holdMs).toBe(RUN_HOLD_MS);
    expect(heavyBuild("swift run Tool; swift build", { cwd: root })).toEqual({ label: "swift build", holdMs: BUILD_HOLD_MS });
  });
  test("빌드한 것을 이어서 켜도 짧게 쥔다. 켠 뒤에 다시 빌드하면 길게다", () => {
    for (const command of ["swift build && swift run Server", "swift build && .build/debug/App", "cd a && swift build; ./.build/arm64-apple-macosx/debug/App --port 1", "cargo build --release && target/release/tool", "xcodebuild build -derivedDataPath out && ./out/Build/Products/Debug/App.app/Contents/MacOS/App"])
      expect({ command, holdMs: heavyBuild(command, { cwd: root })?.holdMs }).toEqual({ command, holdMs: RUN_HOLD_MS });
    expect(heavyBuild("swift build && .build/debug/App", { cwd: root })?.label).toBe("swift build");
    for (const command of [".build/debug/App; swift build", "swift build && .build/debug/Gen && swift build", "swift build && ls .build/debug"]) expect(heavyBuild(command, { cwd: root })?.holdMs).toBe(BUILD_HOLD_MS);
    expect(heavyBuild(".build/debug/App", { cwd: root })).toBeNull();
  });
});

describe("스크립트 안의 빌드", () => {
  file("ios/build.sh", "#!/usr/bin/env bash\nset -euo pipefail\nDIR=\"$(cd \"$(dirname \"${BASH_SOURCE[0]}\")\" && pwd)\"\ncd \"$DIR/..\"\n# 빌드\nxcodebuild -scheme App -destination \"platform=iOS Simulator,id=$1\" build | tail -5\n");
  file("scripts/release.sh", "#!/bin/bash\nROOT=\"$(cd \"$(dirname \"$0\")/..\" && pwd)\"\nbash \"$ROOT/ios/build.sh\" abc\n");
  file("scripts/ship.sh", "#!/bin/bash\n\"$(dirname \"$0\")/release.sh\"\n");
  file("scripts/common.sh", "say() { echo \"== $*\"; }\nbuild_app() {\n  say build\n  swift build -c release\n}\nrun() { echo \"+ $*\"; \"$@\"; }\n");
  file("scripts/uses-lib.sh", "#!/bin/zsh\nsource \"${0:A:h}/common.sh\"\nbuild_app\n");
  file("scripts/only-lib.sh", "#!/bin/zsh\nsource \"${0:A:h}/common.sh\"\nsay hello\n");
  file("scripts/wrap.sh", "#!/bin/bash\n. ./scripts/common.sh\nrun swift test --parallel\n");
  file("scripts/steps.sh", "#!/usr/bin/env bash\nset -e\nmode=${1:-all}\ncase \"$mode\" in\n  lint) npm run lint ;;\n  ios|all) xcodebuild test ;;\n  *) echo usage; exit 2 ;;\nesac\n");
  file("scripts/args.sh", "#!/bin/bash\nCONFIG=debug\nwhile [ $# -gt 0 ]; do\n  case \"$1\" in\n    -r) CONFIG=release ;;\n  esac\n  shift\ndone\ncd \"$(git rev-parse --show-toplevel)\"\n./gradlew \"assemble$CONFIG\"\n");
  file("tool", "#!/bin/sh\nexec cargo build \"$@\"\n");
  file("bin/py", "#!/usr/bin/env python3\n# swift build\nprint('swift build')\n");
  file("scripts/test.sh", "#!/bin/bash\ncd \"$(dirname \"$0\")/..\"\nbun test\n");
  file("a b/build it.sh", "swift build\n");
  mkdirSync(join(root, ".git"), { recursive: true });

  test.each([
    ["bash ios/build.sh ABC", "xcodebuild build"],
    ["./ios/build.sh ABC 2>&1 | tail", "xcodebuild build"],
    ["cd ios && ./build.sh", "xcodebuild build"],
    ["sh scripts/release.sh", "xcodebuild build"],
    ["D=ios; bash $D/build.sh", "xcodebuild build"],
    ["DIR=\"$(pwd)/ios\" && cd \"$DIR\" && bash build.sh", "xcodebuild build"],
    ["scripts/uses-lib.sh", "swift build"],
    ["bash scripts/wrap.sh", "swift test"],
    ["scripts/steps.sh ios", "xcodebuild test"],
    ["scripts/steps.sh", "xcodebuild test"],
    ["bash scripts/args.sh -r", "gradlew assemblerelease"],
    ["./tool --release", "cargo build"],
    ["bash 'a b/build it.sh'", "swift build"],
    ["~/tool", "cargo build"],
    ["nohup bash ios/build.sh > /tmp/out.log 2>&1 &", "xcodebuild build"],
    ["source scripts/common.sh && build_app", "swift build"],
  ])("%s", (command, expected) => expect(label(command)).toBe(expected));

  test.each(["scripts/ship.sh", "scripts/only-lib.sh", "scripts/steps.sh lint", "bin/py", "bash scripts/test.sh", "bash nothing.sh", "bash $UNKNOWN/build.sh", "cd \"$WHERE\" && ./ios/build.sh", "bash -n ios/build.sh", "cat ios/build.sh", "chmod +x ios/build.sh"])(
    "세 단계 아래, 쓰지 않는 갈래, 읽을 수 없는 것은 줄 세우지 않는다: %s", command => expect(label(command)).toBeNull());

  test("다른 폴더에서 부르면 그 폴더를 기준으로 찾는다", () => {
    expect(label("./build.sh", join(root, "ios"))).toBe("xcodebuild build");
    expect(label("./build.sh", join(root, "scripts"))).toBeNull();
  });

  test("아주 큰 파일과 글이 아닌 파일은 읽지 않는다", () => {
    file("big.sh", `swift build\n${"# 채움\n".repeat(60_000)}`);
    file("bin.sh", "swift build\0\n");
    file("loop.sh", "bash loop.sh\nbash ./loop.sh\n");
    expect(label("bash big.sh")).toBeNull();
    expect(label("bash bin.sh")).toBeNull();
    expect(label("bash loop.sh")).toBeNull();
  });
});

describe("남을 기다리는 되풀이문", () => {
  test.each([
    "until [ -f done ]; do sleep 5; done; swift build",
    "while pgrep -f xcodebuild; do sleep 10; done && xcodebuild test",
    "until mkdir /tmp/lock; do :; done; swift test; rmdir /tmp/lock",
    "while kill -0 123 2>/dev/null; do true; done; swift build",
    "for i in 1 2 3; do curl -s localhost && break; sleep 1; done; swift test",
    "lockf /tmp/a swift build",
  ])("%s", command => expect(label(command)).toBeNull());

  test("스크립트 안에 있어도, 한 단계 더 아래에 있어도 통과시킨다", () => {
    file("wait/lock.sh", "#!/bin/bash\ntake() {\n  while ! mkdir /tmp/x.lock 2>/dev/null; do\n    sleep 2\n  done\n}\ntake\nswift build\nrmdir /tmp/x.lock\n");
    file("wait/outer.sh", "xcodebuild build\nbash \"$(dirname \"$0\")/lock.sh\"\n");
    file("wait/unused.sh", "take() {\n  while true; do sleep 2; done\n}\nswift build\n");
    expect(label("bash wait/lock.sh")).toBeNull();
    expect(label("bash wait/outer.sh")).toBeNull();
    expect(label("bash wait/unused.sh")).toBe("swift build");
  });
  test("기다리지 않는 되풀이문은 막지 않는다", () => {
    expect(label("for f in a b; do mkdir -p $f; done; swift build")).toBe("swift build");
    expect(label("while read -r t; do swift test --filter $t; done < list")).toBe("swift test");
    expect(label("sleep 2; swift build")).toBe("swift build");
  });
});

test("이 저장소의 확인 스크립트는 단계 이름으로 안다", () => {
  const repo = dirname(import.meta.dir);
  expect(label("bash scripts/check.sh swift", repo)).toBe("check.sh swift");
  expect(label("IAMCEO_TEST_JOBS=2 nice -n 15 bash scripts/check.sh all", repo)).toBe("check.sh all");
  expect(label("bash scripts/check.sh", repo)).toBe("check.sh all");
  expect(label(`cd ${repo} && ./scripts/check.sh ios`)).toBe("check.sh ios");
  for (const step of ["ts", "server", "server tests/a.test.ts", "relay"]) expect(label(`bash scripts/check.sh ${step}`, repo)).toBeNull();
  // 다른 저장소의 같은 이름은 안을 읽는다.
  file("other/scripts/check.sh", "echo $1\n");
  expect(label("bash scripts/check.sh all", join(root, "other"))).toBeNull();
});

test("되풀이문 안의 명령에만 표시가 붙는다", () => {
  const commands = readShell("a; while b; do c; (d); done; e; for x in 1; do f; done > out; if g; then h; fi").items.filter(item => typeof item !== "string");
  expect(commands.filter(c => c.loop).map(c => c.words[0]!.text)).toEqual(["b", "c", "d", "f"]);
});
