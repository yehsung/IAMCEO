// 0.4.0: IAMCEO 브라우저를 띄우는 모양(순수 함수와 프로필 파일). 띄우고 끄는 것은 browser.ts.
//
// 바꾸기 전에 볼 것(모두 진짜로 재서 정했다)
// - 관은 /bin/sh 를 거쳐 fd 3·4 로 연다. node:child_process 의 stdio[3]·[4] 로 열면 가끔 관이 끊겨 브라우저가 스스로 끝난다.
// - policy.url_blocklist 에 chrome: 이 걸리면 안 된다. 막힌 주소의 오류 화면에서 chrome: 으로 이동하면 브라우저 전체가 죽는다. 그래서 허용 목록에 chrome: 을 넣는다(사이트는 어차피 열지 못한다).
// - 창 없이 켤 때는 모든 스킴을 막고 웹 주소만 허락한다. 그러지 않으면 mailto: 는 묻지도 않고 대표의 메일 앱을 열고, 다른 앱 주소는 보이지 않는 '앱을 열까요' 창이 그 탭의 누르기를 모두 삼킨다. 스킴을 하나씩 막으면 그 창이 그대로 뜬다.
// - 두 배 화면은 --force-device-scale-factor 로 만든다. CDP 로 화면만 두 배로 흉내 내면(deviceScaleFactor: 2) 다른 사이트의 프레임이 반으로 그려져 누른 자리가 어긋난다.
// - --remote-debugging-port 와 기록을 남기는 플래그(--enable-logging, --v), --no-sandbox 는 쓰지 않는다.
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

/** 이 Mac 과 집 안의 주소. 이름으로도 번호로도 열지 못한다. */
const NEAR = ["127.*", "10.*.*.*", "192.168.*.*", "169.254.*.*", "0.0.0.0", "localhost", "*.localhost", "*.local", "*.ts.net"];
const BLOCKED = ["file://*", "localhost", "127.0.0.1", "0.0.0.0", "[::1]"], WEB = ["http://*", "https://*", "about:*", "data:*", "blob:*", "chrome:*"];

export interface LaunchOptions {
  profile: string;
  /** window 는 대표가 Mac 에서 직접 로그인할 때만. */
  mode: "headless" | "window";
  /** 브라우저의 버전(159.0.8154.112). 주 버전만 사이트에 알린다. */
  version: string;
  lang?: string;
  /** 시험과 스모크에서만: 127.0.0.1 을 열고 *.iamceo.test 를 그리로 보낸다. */
  allowLocal?: boolean;
}

/** headless 의 원래 UA 는 HeadlessChrome 이라 여느 화면과 다르게 주는 사이트가 있다. navigator.webdriver 는 숨기지 않는다. */
export const userAgent = (version: string): string => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split(".")[0] || "0"}.0.0.0 Safari/537.36`;

export function launchArgs({ profile, mode, version, lang = "ko", allowLocal }: LaunchOptions): string[] {
  const near = NEAR.filter(host => !(allowLocal && host === "127.*"));
  return [
    `--user-data-dir=${profile}`, "--remote-debugging-pipe", ...(mode === "headless" ? ["--headless=new", "--force-device-scale-factor=2"] : ["--no-startup-window"]), "--use-mock-keychain",
    "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-extensions", ...(mode === "headless" ? ["--disable-component-extensions-with-background-pages"] : []),
    "--disable-breakpad", "--disable-crash-reporter", "--disable-gpu", "--mute-audio", "--no-pings", "--metrics-recording-only", "--disable-domain-reliability",
    // 얼린 탭의 프로세스는 macOS 의 가장 낮은 우선순위로 내려가는데, 깨우거나 다른 화면을 열어도 돌아오지 않는다. 15초 쉰 탭은 그 뒤로 같은 계산이 5~7배 걸리고 길게는 17초를 멈춘다(재 봄). 얼린 탭은 CPU 를 쓰지 않으므로 내리지 않아도 된다.
    "--disable-renderer-backgrounding",
    "--disk-cache-dir=/dev/null/x", "--window-size=1280,900", `--lang=${lang}`,
    // 끄지 않으면 WebRTC 를 쓰는 화면이 mDNS 소켓을 열어 macOS 가 '로컬 네트워크' 권한을 물을 수 있다. 아래 webrtc 설정과 함께 있어야 이 Mac 의 주소도 가지 않는다.
    // 창이 없으면 주소창과 새로고침 단추를 그리는 화면(웹으로 만들어져 프로세스를 하나씩 쓴다)도 쓸 일이 없다. 끄면 화면 하나를 연 브라우저가 약 410MB 에서 260MB 로 준다. 읽는 글과 시간은 같다(재 봄: docs/spec.md).
    // ProcessPerSite…: Chrome 은 같은 사이트의 탭 둘을 한 프로세스에 넣을 때가 있다. 그러면 한 직원의 화면이 멈추거나 죽을 때 같은 사이트를 보는 다른 직원의 화면도 함께 멈춘다(재 봄: 14번 가운데 3번은 10초 넘게, 길게는 29초).
    `--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider,WebRtcHideLocalIpsWithMdns${mode === "headless" ? ",WebUIReloadButton,WebUIOmniboxPopup,WebUIOmniboxAimPopup,ProcessPerSiteUpToMainFrameThreshold" : ""}`,
    `--host-resolver-rules=${[...allowLocal ? ["MAP *.iamceo.test 127.0.0.1"] : [], ...near.map(host => `MAP ${host} ~NOTFOUND`)].join(", ")}`,
    `--user-agent=${userAgent(version)}`, ...(mode === "headless" ? ["about:blank"] : []),
  ];
}

/** 경로와 값은 모두 인자로 넘긴다: 셸이 풀어 읽는 글이 없다. exec 라 pid 는 브라우저의 것이다. */
export const launchCommand = (bin: string, args: readonly string[]): string[] => ["/bin/sh", "-c", 'exec "$0" "$@" 3<&0 4>&1 </dev/null >/dev/null', bin, ...args];

/** 서버의 다른 환경 변수(접속 코드, API 열쇠)는 넘기지 않는다. */
export function launchEnv(base: Record<string, string | undefined> = process.env): Record<string, string> {
  let name = base.USER ?? "";
  if (!name) try { name = userInfo().username; } catch { /* 이름을 모르면 비운다 */ }
  return { HOME: base.HOME || homedir(), USER: name, LOGNAME: name, TMPDIR: base.TMPDIR || tmpdir(), LANG: base.LANG || "ko_KR.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
}

export const preferences = (allowLocal = false, mode: LaunchOptions["mode"] = "headless") => ({
  credentials_enable_service: false, credentials_enable_autosignin: false,
  profile: { password_manager_enabled: false, password_manager_leak_detection: false },
  autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
  signin: { allowed: false, allowed_on_next_startup: false },
  net: { network_prediction_options: 2 },
  history: { saving_disabled: true },
  // http 만 되는 사이트를 팀이 읽을 수 있게 한다. 로그인은 https 만 받는다(address.ts).
  https_only_mode_enabled: false, https_first_balanced_mode_enabled: false,
  webrtc: { ip_handling_policy: "disable_non_proxied_udp" },
  // 창으로 켤 때는 대표가 간편 인증 앱을 열 수 있어야 한다. 같은 프로필이라 앞서 적은 값을 빈 목록으로 덮는다.
  policy: { url_blocklist: [...mode === "headless" ? ["*"] : [], ...BLOCKED.filter(host => !(allowLocal && host === "127.0.0.1"))], url_allowlist: mode === "headless" ? WEB : [] },
  // PDF 뷰어의 글은 구조에 나오지 않는다. 파일로 받아 작업 폴더에 둔다(browser.ts). 창에서는 그대로 보인다.
  plugins: { always_open_pdf_externally: mode === "headless" },
});
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
export function mergePreferences(old: unknown, ours: Json): Json {
  const out: Json = isObject(old) ? { ...old } : {};
  for (const [key, value] of Object.entries(ours)) out[key] = isObject(value) ? mergePreferences(out[key], value) : value;
  return out;
}

/** Default 안에서 지울 것. 지울 것만 적었다: 브라우저가 새 파일을 만들어도 로그인(Cookies·Local Storage·IndexedDB)이 지워지지 않는다. */
const TRACES = /^(?:History|Visited Links|Top Sites|Shortcuts|Favicons|Login Data|Web Data|Account Web Data|Network Action Predictor)|^(?:Cache|Sessions_Encrypted)$/;
export const isTrace = (name: string): boolean => TRACES.test(name);

/** 켜기 바로 앞과 끈 뒤에 부른다(브라우저가 꺼져 있을 때만). 화면의 상태·방문 기록·양식에 넣은 값이 디스크에 남지 않게 한다. */
export function scrubProfile(profile: string): void {
  const main = join(profile, "Default"), sessions = join(main, "Sessions");
  mkdirSync(main, { recursive: true, mode: 0o700 });
  chmodSync(profile, 0o700);
  // 폴더 자리에 빈 파일을 두면 브라우저가 화면의 상태를 적지 못한다. 읽기 전용 폴더로 두면 끌 때 끝나지 않은 적이 있다.
  const found = lstatSync(sessions, { throwIfNoEntry: false });
  if (!found?.isFile() || found.size) { rmSync(sessions, { recursive: true, force: true }); writeFileSync(sessions, "", { mode: 0o400 }); }
  for (const name of readdirSync(main)) if (isTrace(name)) rmSync(join(main, name), { recursive: true, force: true });
  rmSync(join(profile, "segmentation_platform"), { recursive: true, force: true });
}
export function writePreferences(profile: string, allowLocal = false, mode: LaunchOptions["mode"] = "headless"): void {
  const main = join(profile, "Default"), path = join(main, "Preferences"), temp = `${path}.iamceo`;
  mkdirSync(main, { recursive: true, mode: 0o700 });
  let old: unknown = null;
  try { old = JSON.parse(readFileSync(path, "utf8")); } catch { /* 처음이거나 깨졌다: 새로 만든다 */ }
  writeFileSync(temp, JSON.stringify(mergePreferences(old, preferences(allowLocal, mode))), { mode: 0o600 });
  renameSync(temp, path);
}
