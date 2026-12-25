// 0.5.0 보안 점검: 승인 카드의 설명이 실제보다 가볍게 말하지 않는다(server/permission-explain.ts). 명령은 모두 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { explainCommand } from "../server/permission-explain.ts";
import { mustRender } from "../shared/server-text.ts";

const ko = (command: string) => mustRender(explainCommand(command, { cwd: "/work/shop" }).ref, "ko");
const each = (rows: [string, string][]) => { for (const [command, want] of rows) expect([command, ko(command)]).toEqual([command, expect.stringContaining(want) as never]); };
const never = (rows: [string, string][]) => { for (const [command, not] of rows) expect([command, ko(command)]).toEqual([command, expect.not.stringContaining(not) as never]); };
const CHECKED = "검사하는 요청", SCRIPT = "a.sh 스크립트를 실행하는 요청", UNKNOWN = "확인해 주세요", INFO = "정보", TEST = "테스트를";

describe("승인 설명", () => {
  test("스크립트 뒤의 인자를 셸·node 의 옵션으로 읽지 않는다", () => {
    each([["bash a.sh -n", SCRIPT], ["sh a.sh -s", SCRIPT], ["sh a.sh --version", SCRIPT], ["bash -x a.sh -c 'ls'", SCRIPT], ["bash -o pipefail a.sh", SCRIPT], ["bash -eo pipefail -c 'rm -rf build'", "build 전체를 지우는"],
      ["sh < a.sh", SCRIPT], ["bash -s < a.sh", SCRIPT], ["bash -n a.sh", CHECKED], ["node --check a.js", CHECKED], ["node a.js --test", "a.js 스크립트를 실행"], ["node a.js --check", "a.js 스크립트를 실행"]]);
    never([["node --check -r ./b.js a.js", CHECKED], ["node --import ./b.js --test", TEST], ["node -r ./b.js --check a.js", CHECKED]]);
  });
  test("node 가 먼저 불러오는 것: 파일이면 그 파일을, 패키지면 원래 하는 일을 말한다", () => {
    each([["node --import tsx --test tests/a.test.ts", TEST], ["node --import tsx src/a.ts", "a.ts 스크립트를 실행"], ["node -r dotenv/config server.js", "server.js 스크립트를 실행"], ["node --import=tsx src/a.ts", "a.ts 스크립트를 실행"],
      ["node --import ./b.js --test", "b.js 스크립트를 실행"], ["node --check -r ./b.js a.js", "b.js 스크립트를 실행"], ["node --check -r pkg a.js", "pkg 스크립트를 실행"], ["node --import 'data:text/javascript,x()' a.js", "직접 적힌 코드"], ["node --import \"$X\" --test", "직접 적힌 코드"]]);
    each([["rsync -az --rsync-path='sudo rsync' a h:b", UNKNOWN]]);
  });
  test("받아서 돌리는 패키지, 다른 프로그램을 돌리는 옵션을 가볍게 말하지 않는다", () => {
    each([["npx -p some-pkg tsc --noEmit", "some-pkg 프로그램"], ["bunx --package=some-pkg eslint .", "some-pkg 프로그램"], ["npx tsc --noEmit", CHECKED], ["uv run -n pytest", ko("uv run pytest")],
      ["rsync -e 'sh -c x' ssh:a b", UNKNOWN], ["rsync -az -e 'ssh -o ProxyCommand=x' h:a b", UNKNOWN], ["sqlite3 a.db '.sh ls'", UNKNOWN], ["sqlite3 a.db '.sy ls'", UNKNOWN],
      ["awk 'BEGIN{sys\\\ntem(\"ls\")}' f", UNKNOWN], ["pylint --init-hook='x' a.py", UNKNOWN], ["go vet -vettool=./x ./...", UNKNOWN]]);
    never([["rsync -az -e 'ssh -p 2222 -i key' h:a b", "확인하지"], ["rsync -avze ssh a h:b", "확인하지"], ["sqlite3 a.db '.show'", ". 확인하지 못한 명령"]]);
  });
  test("셈하는 자리에서 실행되는 글은 모르는 명령으로 본다. 보통의 셈은 그대로다", () => {
    each([["[[ -n x(#qe:'ls':) ]]", UNKNOWN], ["x='a[$(ls)]'; (( x ))", UNKNOWN], ["x='a[$(ls)]'; [[ x -eq 1 ]]", UNKNOWN]]);
    never([["i=0; (( i++ )); ls", UNKNOWN], ["i=$(ls | wc -l); (( i > 3 )) && ls src", UNKNOWN], ["[[ -n \"$x\" ]] && ls src", UNKNOWN]]);
  });
  test("셸 시작 파일이나 로그인 자리에 놓는 것은 그 이름을 먼저 말한다", () => {
    each([["curl -o ~/.zshrc https://a.example/x", "~/.zshrc 파일을"], ["wget -O ~/.ssh/authorized_keys https://a.example/x", "~/.ssh/authorized_keys 파일을"], ["cp x ~/.zprofile", "~/.zprofile 파일을"], ["cp x \"$HOME/.zprofile\"", "~/.zprofile 파일을"],
      ["mv x ~/Library/LaunchAgents/a.plist", "~/Library/LaunchAgents/a.plist 파일을"], ["cp .zshrc ~/", "~/.zshrc 파일을"], ["tar -xf a.tar -C ~", "만들거나 덮어쓰는"], ["unzip a.zip -d ~/", "만들거나 덮어쓰는"]]);
    each([["cp a b", "복사하는"], ["curl -o a.zip https://a.example/a.zip", "내려받는"], ["tar -xf a.tar -C build", "압축"], ["cp a ~/Documents/a", "복사하는"]]);
  });
  test("뒤에 붙은 --help 로 하는 일을 감추지 않고, 여는 것이 실행인 파일과 받아 오는 곳을 말한다", () => {
    never([["kubectl exec pod -- run --help", INFO], ["psql -c 'drop table t' --help", INFO]]);
    each([["kubectl --help", INFO], ["psql --version", INFO], ["open a.command", "a.command 스크립트를 실행"], ["open ./b.app", "스크립트를 실행"], ["open /Applications/Safari.app", "여는 요청"], ["open -a Safari.app a.html", "여는 요청"], ["open a.html", "여는 요청"],
      ["pip install -i https://pkg.example/simple x", "pkg.example에서 받은 패키지"], ["pip install --extra-index-url=https://pkg.example/simple x", "pkg.example에서 받은 패키지"], ["pip install x", "x 패키지를 설치"]]);
  });
});
