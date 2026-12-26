// 0.4.0(S8·S9·S10): 켜 둔 프로그램·미리 보기 문·남은 프로그램을 한 서버(http.ts startServer)에 묶는다. http.ts 는 여기 있는 것만 부른다.
import type { Config } from "./config.ts";
import { isTailscaleV4 } from "./config.ts";
import { runStartCardHandler } from "./cards/run-start.ts";
import { readLoginShellEnv, readLoginShellPath } from "./devtools.ts";
import { Leftovers, type LeftoverDeps } from "./leftovers.ts";
import { PreviewDoor } from "./preview-proxy.ts";
import { flowOn, projectFlows, V040_READY } from "./project-flow.ts";
import { installProgramRuns, programRuns, ProgramRuns, type ProgramRunsDeps } from "./runs.ts";
import { serverCards } from "./server-cards.ts";
import type { Store } from "./store.ts";

/** 시험이 프로세스 목록·시계·포트를 넣는 자리. */
export interface ProgramServiceDeps { runs?: Partial<ProgramRunsDeps>; leftovers?: Partial<LeftoverDeps> }

export class ProgramServices {
  readonly runs: ProgramRuns;
  readonly preview: PreviewDoor;
  readonly leftovers: Leftovers;

  constructor(private readonly store: Store, config: Pick<Config, "home">, net: {
    /** 이 서버가 묶은 포트(아직이면 0). */
    port: () => number;
    /** 이 서버가 듣고 있는 주소. */
    hosts: () => readonly string[];
    /** 확인된 Tailscale 주소. */
    detect: () => readonly string[];
    /** 맡긴 일이 끝나 깨우는 글을 넣었다. */
    wake?: (memberId: string) => void;
  }, deps: ProgramServiceDeps = {}) {
    this.runs = new ProgramRuns(store, { home: config.home, reserved: () => [net.port(), this.preview?.proxyPort ?? 0],
      // 시험(IAMCEO_TEST)에서는 진짜 로그인 셸을 부르지 않는다.
      loginPath: process.env.IAMCEO_TEST === "1" ? undefined : () => readLoginShellPath(), loginEnv: process.env.IAMCEO_TEST === "1" ? undefined : () => readLoginShellEnv(), wake: net.wake, ...deps.runs });
    this.preview = new PreviewDoor({ runs: this.runs, serverPort: net.port, wanted: () => net.port() > 0 && this.wanted(), hosts: () => {
      const hosts = net.hosts(), every = hosts.some(host => host === "0.0.0.0" || host === "::" || host === "localhost");
      const loopback = every ? ["127.0.0.1"] : hosts.filter(host => host === "127.0.0.1" || host === "::1");
      // Tailscale 대역의 주소가 설정에 있어도 이 Mac 의 Tailscale 이 준 것으로 확인될 때만 연다(통신사·공유기도 같은 대역을 준다).
      const tailscale = every || hosts.some(isTailscaleV4) ? net.detect().filter(host => isTailscaleV4(host) && (hosts.includes(host) || hosts.includes("0.0.0.0") || hosts.includes("::"))) : [];
      return [...loopback, ...tailscale];
    } });
    this.leftovers = new Leftovers({ listProjects: () => store.listProjects(), listFolders: () => store.listAllWorktrees(["active", "closing", "kept"]).map(wt => ({ path: wt.path, memberId: wt.memberId })),
      managed: () => this.runs.managed(), ...deps.leftovers });
    this.runs.onStopped(id => this.preview.dropRun(id));
    serverCards(store).register(runStartCardHandler(this.runs));
    projectFlows(store).onChange(() => { void this.sync(); });
    installProgramRuns(store, this.runs);
  }

  private wanted(): boolean { return V040_READY.preview && this.store.listProjects().some(project => flowOn(this.store, project.id, "programs")); }
  /** 듣는 주소나 설정이 바뀌었다. 비서 모드·작업본·보관을 바꾼 뒤에도 부른다(http.ts thenPreview): 고르지 않은 '프로그램 켜기'의 값이 따라 바뀌는데 그때는 onChange 가 오지 않는다. */
  sync(): Promise<void> { return this.preview.sync().catch(error => { console.warn("[preview] 미리 보기 문을 맞추지 못했습니다:", (error as Error).message); }); }
  /** 능력 값 preview. 켠 프로젝트가 없거나 여는 중이라 아직 열지 않은 것은 되는 것으로 보고, 열려고 했는데 열지 못했으면 false. */
  capability(): { preview: boolean } { return { preview: V040_READY.preview && !this.preview.failed }; }

  async close(): Promise<void> {
    await this.preview.close();
    await this.runs.close();
    if (programRuns(this.store) === this.runs) installProgramRuns(this.store, null);
  }
}
