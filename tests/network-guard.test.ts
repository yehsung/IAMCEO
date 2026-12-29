import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { networkCommands, ownsWifi } from "../bin/iamceo.ts";
import { judge, NetworkGuard, offFailure, parseLoss, parseNear, parsePorts, parseRoute, RECONNECT_SCRIPT, systemNetworkCommands, wifiLoss, type NetworkCommands } from "../server/network-guard.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0)) fn(); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), "iamceo-net-")); cleanup.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const until = async (what: string, ok: () => boolean, ms = 10_000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`); await Bun.sleep(10); } };
const MIN = 60_000;

const PORTS = "\nHardware Port: Ethernet\nDevice: en8\nEthernet Address: 02:00:00:00:00:01\n\nHardware Port: Wi-Fi\nDevice: en9\nEthernet Address: 02:00:00:00:00:02\n";
const pingOut = (loss: number) => `--- 192.0.2.1 ping statistics ---\n20 packets transmitted, ${20 - loss / 5} packets received, ${loss.toFixed(1)}% packet loss\n${loss < 100 ? "round-trip min/avg/max/stddev = 1.0/4.5/9.0/1.0 ms\n" : ""}`;

const nearOut = (loss: number) => `PING 192.0.2.7 (192.0.2.7): 56 data bytes\n${"36 bytes from 192.0.2.1: Time to live exceeded\nVr HL TOS\n".repeat(20 - loss / 5)}\n20 packets transmitted, 0 packets received, 100.0% packet loss\n`;

/** 가짜 Mac 한 대. near 를 주지 않으면 공유기까지의 손실도 loss 와 같다. 셸(detach)이 한 일은 cycle 로 정한다. */
function mac(home = tempDir()) {
  const net = { dev: "en9" as string | null, loss: 0, near: null as number | null, online: true, power: "On" };
  const calls: string[][] = [], recovered: ({ from: string; to: string } | null)[] = [], failed: string[] = [];
  const marker = join(home, "wifi-reconnect"), saved = new Map<string, string>();
  let now = Date.parse("2026-12-29T00:00:00Z"), enabled = true;
  let cycle: (mode: string) => void = () => { writeFileSync(`${marker}.log`, "off=0\nseen=Wi-Fi Power (en9): Off\n\n"); rmSync(marker, { force: true }); net.loss = 0; };
  const commands: NetworkCommands = {
    read: async argv => {
      expect(argv).not.toContain("-setairportpower");
      if (argv[0] === "/sbin/route") return net.dev ? { code: 0, out: `   route to: default\n    gateway: 192.0.2.1\n  interface: ${net.dev}\n` } : { code: 1, out: "" };
      // 공유기(집 안 기기)에 바로 보내면 안 된다. macOS 가 백그라운드 서비스에게는 막는다.
      if (argv[0] === "/sbin/ping") {
        expect(["1.1.1.1", "8.8.8.8"]).toContain(argv.at(-1)!);
        return argv.includes("-m") ? { code: 2, out: nearOut(net.near ?? net.loss) } : { code: net.loss === 100 ? 2 : 0, out: pingOut(net.loss) };
      }
      if (argv.includes("-getairportpower")) return { code: 0, out: `Wi-Fi Power (${argv.at(-1)}): ${net.power}\n` };
      return { code: 0, out: PORTS };
    },
    connect: async () => net.online,
    detach: argv => { calls.push(argv); cycle(argv.at(-3)!); },
  };
  const make = () => new NetworkGuard({ store: { loadApiRecovery: <T>(key: string) => saved.has(key) ? JSON.parse(saved.get(key)!) as T : null, saveApiRecovery: (key, value) => { saved.set(key, JSON.stringify(value)); } },
    home, commands, enabled: () => enabled, recovered: note => { recovered.push(note); }, failed: (_from, error) => { failed.push(error); }, now: () => now, sleep: async ms => { now += ms; } });
  let guard = make();
  return { net, calls, recovered, failed, marker, commands, get guard() { return guard; }, restart() { guard.stop(); guard = make(); }, get now() { return now; }, set now(v: number) { now = v; }, set enabled(v: boolean) { enabled = v; }, set cycle(v: typeof cycle) { cycle = v; },
    async ticks(n: number, every = MIN) { for (let i = 0; i < n; i++) { await guard.tick(); now += every; } } };
}

describe("명령 출력과 판정", () => {
  test("경로·장치·손실을 읽는다", () => {
    expect(parseRoute("   route to: default\n    gateway: 192.0.2.1\n  interface: en9\n")).toEqual({ dev: "en9" });
    expect(parseRoute("    gateway: index: 17\n  interface: utun4\n")).toEqual({ dev: "utun4" });
    expect(parseRoute("")).toBeNull();
    expect([...parsePorts(PORTS)]).toEqual([["en8", false], ["en9", true]]);
    expect([parseLoss(pingOut(35)), parseLoss("")]).toEqual([35, null]);
    // 한 칸짜리 ping 은 늘 100% 로 끝난다. 공유기가 답한 수를 센다. 한 번도 답하지 않으면 모른다.
    expect([parseNear(nearOut(0)), parseNear(nearOut(35)), parseNear(nearOut(100)), parseNear("ping: sendto: No route to host")]).toEqual([0, 35, null, null]);
  });
  test("공유기까지와 바깥까지를 함께 보고 Wi-Fi 손실을 정한다", () => {
    // 공유기까지 멀쩡하면 바깥이 나빠도 Wi-Fi 탓이 아니다. 인터넷이 아예 안 되면 상태는 upstream 이 된다.
    expect([wifiLoss(0, [60, 60], true), wifiLoss(5, [100, 100], false)]).toEqual([0, 5]);
    // 답을 드물게 하는 공유기: 바깥이 멀쩡하면 손실이 아니다.
    expect([wifiLoss(55, [0, 0], true), wifiLoss(55, [100, null], true)]).toEqual([0, null]);
    // 한 회사만 느린 것은 손실이 아니다. 둘 다 나쁘면 덜 나쁜 쪽이다.
    expect([wifiLoss(null, [0, 70], true), wifiLoss(null, [40, 70], true), wifiLoss(50, [45, 60], true)]).toEqual([0, 40, 45]);
    // 바깥이 ping 을 막는 곳에서는 인터넷이 되는지만 본다. 아예 끊겼으면 공유기까지의 손실을 쓴다.
    expect([wifiLoss(null, [100, 100], true), wifiLoss(null, [100, 100], false), wifiLoss(60, [100, 100], false)]).toEqual([null, null, 60]);
  });
  test("공유기 손실과 인터넷으로 상태를 정한다", () => {
    const of = (loss: number | null, online: boolean, kind: "wifi" | "wired" | "unknown" = "wifi") => judge({ kind, loss, online });
    expect([of(0, true), of(15, true), of(20, true), of(20, false), of(0, false)]).toEqual(["good", "good", "bad", "bad", "upstream"]);
    // ping 에 답하지 않는 공유기는 인터넷이 되는지만 본다.
    expect([of(100, true), of(100, false), of(null, true), of(null, false)]).toEqual(["good", "offline", "good", "offline"]);
    expect([of(null, true, "wired"), of(null, false, "wired"), of(null, true, "unknown")]).toEqual(["good", "offline", "good"]);
  });
  test("끄지 못한 까닭을 가른다", () => {
    expect(offFailure("off=0\nseen=Wi-Fi Power (en9): Off\n\n")).toBeNull();
    expect(offFailure("off=1\nseen=Wi-Fi Power (en9): On\n** Error: needs administrator privileges.\n")).toBe("needs administrator privileges.");
    // 성공이라고 해도 켜진 채면 꺼지지 않은 것이다.
    expect(offFailure("off=0\nseen=Wi-Fi Power (en9): On\n\n")).toBe("networksetup off=0");
    expect(offFailure("off=137\nseen=Wi-Fi Power (en9): Off\n\n")).toBeNull();
    expect(offFailure("")).toBeNull();
  });
});

describe("껐다 켤 때", () => {
  test("손실 20% 이상이 연달아 세 번일 때만 한 번 하고, 나아지면 언제부터 언제까지였는지 알린다", async () => {
    const f = mac(), from = new Date(f.now + 2 * MIN).toISOString();
    await f.guard.tick(); expect(f.guard.link()).toMatchObject({ kind: "wifi", loss: 0, state: "good", lastReconnectAt: null, lastReconnectWorked: null, autoReconnect: true });
    f.now += MIN; f.net.loss = 40; await f.ticks(1); f.net.loss = 0; await f.ticks(1); f.net.loss = 40; f.now = Date.parse(from);
    await f.ticks(2); expect(f.calls).toHaveLength(0); expect(f.guard.link()!.state).toBe("good");
    await f.guard.tick();
    expect(f.calls.map(argv => argv.slice(0, 2).concat(argv.slice(3)))).toEqual([["/bin/sh", "-c", "iamceo-wifi", "/usr/sbin/networksetup", "en9", f.marker, `${f.marker}.log`, "cycle", "1", "1"]]);
    expect(f.guard.link()).toMatchObject({ state: "good", loss: 0, lastReconnectWorked: true });
    expect(f.recovered).toEqual([{ from, to: f.guard.link()!.lastReconnectAt! }]);
  });
  test("나아지지 않으면 10분, 30분, 60분을 두고 하루 여섯 번까지, 여섯 번 모두 소용없었으면 하루 한 번만", async () => {
    const f = mac(), start = f.now, at: number[] = [];
    f.net.loss = 50; f.cycle = () => { at.push(Math.round((f.now - start) / MIN)); rmSync(f.marker, { force: true }); };
    await f.ticks(48 * 60);
    const gaps = at.slice(1).map((v, i) => v - at[i]!);
    expect(at[0]).toBe(2);
    expect(gaps.slice(0, 5).every((gap, i) => gap >= [10, 30, 60, 60, 60][i]! && gap <= [10, 30, 60, 60, 60][i]! + 2)).toBe(true);
    expect(gaps[5]).toBeGreaterThanOrEqual(24 * 60);
    expect(at.length).toBeLessThanOrEqual(8);
    expect(f.guard.link()).toMatchObject({ state: "bad", lastReconnectWorked: false });
    expect(f.recovered).toEqual([]);
  });
  test("다시 켜도 간격과 하루 횟수를 잇는다", async () => {
    const f = mac(); f.net.loss = 50; f.cycle = () => rmSync(f.marker, { force: true });
    await f.ticks(3); expect(f.calls).toHaveLength(1);
    f.restart(); await f.ticks(5); expect(f.calls).toHaveLength(1);
    await f.ticks(8); expect(f.calls).toHaveLength(2);
  });
  test.each([
    ["유선이 기본 경로", (f: ReturnType<typeof mac>) => { f.net.dev = "en8"; f.net.online = false; }, "offline"],
    ["VPN 이 기본 경로", (f: ReturnType<typeof mac>) => { f.net.dev = "utun4"; f.net.online = false; }, "offline"],
    ["공유기는 멀쩡하고 인터넷만 안 됨", (f: ReturnType<typeof mac>) => { f.net.loss = 0; f.net.online = false; }, "upstream"],
    ["공유기까지는 멀쩡하고 바깥만 많이 사라짐", (f: ReturnType<typeof mac>) => { f.net.loss = 60; f.net.near = 0; }, "good"],
    ["답을 드물게 하는 공유기", (f: ReturnType<typeof mac>) => { f.net.near = 60; }, "good"],
    ["답하지 않는 공유기인데 인터넷은 됨", (f: ReturnType<typeof mac>) => { f.net.loss = 100; }, "good"],
    ["설정을 끔", (f: ReturnType<typeof mac>) => { f.net.loss = 50; f.enabled = false; }, "bad"],
    ["사람이 Wi-Fi 를 꺼 둠", (f: ReturnType<typeof mac>) => { f.net.loss = 50; f.net.power = "Off"; }, "bad"],
    ["경로가 처음부터 없음", (f: ReturnType<typeof mac>) => { f.net.dev = null; f.net.online = false; }, "offline"],
    ["껐다 켤 수 없는 서버", (f: ReturnType<typeof mac>) => { f.net.loss = 50; delete f.commands.detach; }, "bad"],
  ] as const)("하지 않는다: %s", async (_name, arrange, state) => {
    const f = mac(); arrange(f); await f.ticks(8);
    expect(f.calls).toHaveLength(0); expect(existsSync(f.marker)).toBe(false); expect(f.guard.link()!.state).toBe(state);
  });
  test("멀쩡하던 Wi-Fi 가 갑자기 완전히 끊겨도 되살린다. 사람이 껐으면 두고, 뽑힌 유선은 Wi-Fi 로 치지 않는다", async () => {
    const f = mac(); await f.ticks(2); f.net.dev = null; f.net.online = false;
    f.cycle = () => { rmSync(f.marker, { force: true }); Object.assign(f.net, { dev: "en9", online: true }); };
    await f.ticks(2); expect(f.calls).toHaveLength(0); await f.ticks(2);
    expect(f.calls).toHaveLength(1); expect(f.guard.link()).toMatchObject({ state: "good", lastReconnectWorked: true });
    const off = mac(); await off.ticks(2); Object.assign(off.net, { dev: null, online: false, power: "Off" }); await off.ticks(8); expect(off.calls).toHaveLength(0);
    const wired = mac(); wired.net.dev = "en8"; await wired.ticks(2); Object.assign(wired.net, { dev: null, online: false }); await wired.ticks(8); expect(wired.calls).toHaveLength(0);
  });
  test("답하지 않는 공유기의 100%는 손실로 싣지 않는다", async () => {
    const f = mac(); f.net.loss = 100; await f.ticks(1); expect(f.guard.link()).toMatchObject({ state: "good", loss: null });
  });
  test("저절로 좋아진 것은 두 번 이어 확인하고, 껐다 켠 덕이라고 하지 않는다", async () => {
    const f = mac(); f.enabled = false; f.net.loss = 50; await f.ticks(3); expect(f.guard.bad()).toBe(true);
    f.net.loss = 0; await f.ticks(1); expect(f.guard.bad()).toBe(true); expect(f.recovered).toEqual([]);
    await f.ticks(1); expect(f.guard.bad()).toBe(false); expect(f.recovered).toEqual([null]);
  });
  test("오래 재지 못한 판정으로는 장애를 붙잡지 않고, 잠들었던 사이는 이어 세지 않는다", async () => {
    const f = mac(); f.enabled = false; f.net.loss = 50; await f.ticks(3); f.now += 10 * MIN; expect(f.guard.bad()).toBe(false);
    const g = mac(); g.net.loss = 50; await g.ticks(2); g.now += 60 * MIN; await g.ticks(2); expect(g.calls).toHaveLength(0);
  });
});

describe("반드시 다시 켜진다", () => {
  test("켜기 실패: 표시가 남아 있으면 또 끄지 않고 켜기만 되풀이한다", async () => {
    const f = mac(), modes: string[] = [];
    f.net.loss = 50; f.cycle = mode => { modes.push(mode); f.net.power = "Off"; f.net.dev = null; f.net.online = false; };
    await f.ticks(15);
    expect(modes[0]).toBe("cycle"); expect(modes.length).toBeGreaterThan(3); expect(new Set(modes.slice(1))).toEqual(new Set(["on"]));
    expect(readFileSync(f.marker, "utf8")).toBe("en9");
  });
  test("서버 종료: 껐다 켜는 사이 서버가 끝나도 셸은 따로 가고, 표시가 남은 채 다시 뜨면 곧바로 켠다", async () => {
    const f = mac(); f.net.loss = 50; f.cycle = () => { f.guard.stop(); };
    await f.ticks(3); expect(f.calls).toHaveLength(1); expect(existsSync(f.marker)).toBe(true);
    f.cycle = () => rmSync(f.marker, { force: true }); f.net.loss = 0;
    f.restart(); f.guard.restorePower();
    expect(f.calls.at(-1)!.at(-3)).toBe("on"); expect(f.calls.at(-1)).toContain("en9");
    f.guard.restorePower(); expect(f.calls).toHaveLength(2);
    // 앞 서버가 껐다 켠 덕에 좋아진 것도 알아본다.
    await f.ticks(2); expect(f.recovered).toHaveLength(1); expect(f.recovered[0]).not.toBeNull();
    expect(f.guard.link()!.lastReconnectWorked).toBe(true);
  });
  test("표시가 없으면 켜지 않고, 이상한 표시로는 명령을 만들지 않는다", () => {
    const f = mac(); f.net.power = "Off"; f.guard.restorePower();
    writeFileSync(f.marker, "en9; reboot"); f.guard.restorePower(); expect(f.calls).toHaveLength(0);
  });
  test("권한 거부: 까닭을 하루에 한 번만 알리고, 껐다 켠 것으로 적지 않는다", async () => {
    const f = mac(); f.net.loss = 50;
    f.cycle = () => { writeFileSync(`${f.marker}.log`, "off=1\nseen=Wi-Fi Power (en9): On\n** Error: needs administrator privileges.\n"); rmSync(f.marker, { force: true }); };
    await f.ticks(23 * 60);
    expect(f.calls).toHaveLength(6); expect(f.failed).toEqual(["needs administrator privileges."]);
    expect(f.guard.link()).toMatchObject({ lastReconnectAt: null, lastReconnectWorked: null });
  });
  test("표시를 남기지 못하거나 셸을 띄우지 못하면 끄지 않은 것으로 끝낸다", async () => {
    const f = mac(join(tempDir(), "missing")); f.net.loss = 50; await f.ticks(4);
    expect(f.calls).toHaveLength(0); expect(f.failed).toHaveLength(1);
    const g = mac(); g.net.loss = 50; g.cycle = () => { throw new Error("spawn failed"); }; await g.ticks(4);
    expect(g.failed).toEqual(["spawn failed"]); expect(existsSync(g.marker)).toBe(false);
  });
  test("IP 를 받지 못하면 45초만 기다리고, 경로가 없어도 간격을 지켜 다시 한다", async () => {
    const f = mac(); f.net.loss = 50; let first = 0;
    f.cycle = () => { rmSync(f.marker, { force: true }); f.net.dev = null; f.net.online = false; first ||= f.now; };
    await f.ticks(2); await f.guard.tick();
    expect(f.now - first).toBe(45_000); expect(f.guard.link()).toMatchObject({ kind: "wifi", lastReconnectWorked: false });
    await f.ticks(5); expect(f.guard.link()!.state).toBe("offline"); f.restart();
    f.cycle = () => { rmSync(f.marker, { force: true }); Object.assign(f.net, { dev: "en9", loss: 0, online: true }); };
    await f.ticks(8); expect(f.calls).toHaveLength(2); expect(f.guard.link()).toMatchObject({ state: "good", lastReconnectWorked: true });
  });
});

/** 진짜 셸에 가짜 networksetup 을 물린다. 받은 명령을 적고 전원 상태를 파일에 둔다. */
function shell(body = "") {
  const dir = tempDir(), tool = join(dir, "networksetup"), log = join(dir, "calls"), power = join(dir, "power"), marker = join(dir, "wifi-reconnect");
  writeFileSync(power, "On"); writeFileSync(marker, "en9"); writeFileSync(log, "");
  writeFileSync(tool, `#!/bin/sh\ncd '${dir}'\nif [ "$1" = -getairportpower ]; then echo "Wi-Fi Power ($2): $(cat power)"; exit 0; fi\necho "$3" >> calls\n${body}\nif [ "$3" = on ]; then echo On > power; else echo Off > power; fi\n`);
  chmodSync(tool, 0o755);
  const argv = (mode = "cycle", out = `${marker}.log`, unit = "0.02", beat = "0.5") => ["/bin/sh", "-c", RECONNECT_SCRIPT, "iamceo-wifi", tool, "en9", marker, out, mode, unit, beat];
  return { dir, marker, argv, calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean), power: () => readFileSync(power, "utf8").trim(), log: () => readFileSync(`${marker}.log`, "utf8"),
    run: async (...args: Parameters<typeof argv>) => Bun.spawn(argv(...args), { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited };
}

describe("껐다 켜는 셸", () => {
  test("끄고 두 번 켠 뒤 표시를 지운다", async () => {
    const f = shell(); expect(await f.run()).toBe(0);
    expect(f.calls()).toEqual(["off", "on", "on"]); expect(f.power()).toBe("On"); expect(existsSync(f.marker)).toBe(false); expect(offFailure(f.log())).toBeNull();
  });
  test("켜기만 할 때는 끄지 않는다", async () => { const f = shell(); await f.run("on"); expect(f.calls()).toEqual(["on", "on"]); });
  test("켜기가 몇 번 실패해도 켜질 때까지 하고, 그동안 표시를 남긴다", async () => {
    const f = shell(`if [ "$3" = on ] && [ "$(grep -c on calls)" -lt 5 ]; then exit 1; fi`);
    expect(await f.run()).toBe(0); expect(f.calls()).toEqual(["off", "on", "on", "on", "on", "on"]); expect(f.power()).toBe("On"); expect(existsSync(f.marker)).toBe(false);
  });
  test("끝내 켜지지 않으면 표시를 남기고 끝낸다", async () => {
    const f = shell(`[ "$3" = on ] && exit 1`); expect(await f.run("cycle", undefined, "0.001")).toBe(1); expect(f.power()).toBe("Off"); expect(existsSync(f.marker)).toBe(true);
  });
  test("권한이 없어 끄지 못했으면 까닭이 남는다", async () => {
    const f = shell(`echo "** Error: needs administrator privileges."; exit 1`); await f.run();
    expect(offFailure(f.log())).toBe("needs administrator privileges."); expect(f.power()).toBe("On"); expect(existsSync(f.marker)).toBe(false);
  });
  test("결과를 적을 수 없어도 켠다", async () => {
    const f = shell(); expect(await f.run("cycle", join(f.dir, "없는 폴더", "log"))).toBe(0); expect(f.calls()).toEqual(["off", "on", "on"]);
  });
  test("끄는 명령이 끝나지 않아도 켠다", async () => {
    const f = shell(`if [ "$3" = off ]; then echo Off > power; exec sleep 600; fi`); expect(await f.run("cycle", undefined, "0.02", "0.05")).toBe(0); expect(f.power()).toBe("On"); expect(f.calls().slice(0, 3)).toEqual(["off", "on", "on"]);
  });
  test("띄운 서버가 끄자마자 강제로 죽고 셸이 종료 신호를 받아도 켠다", async () => {
    const f = shell(), pidFile = join(f.dir, "pid");
    const parent = Bun.spawn([process.execPath, "-e", `const c = Bun.spawn(${JSON.stringify(f.argv("cycle", undefined, "0.2"))}, { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true }); c.unref(); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`], { stdout: "ignore", stderr: "ignore" });
    await until("Wi-Fi 꺼짐", () => f.power() === "Off" && existsSync(pidFile));
    parent.kill("SIGKILL"); await parent.exited;
    const pid = Number(readFileSync(pidFile, "utf8")); for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.kill(-pid, signal);
    expect(f.power()).toBe("Off");
    await until("표시 지움", () => !existsSync(f.marker)); expect(f.power()).toBe("On"); expect(f.calls()).toEqual(["off", "on", "on"]);
  });
});

describe("진짜 명령은 운영 서버에만 붙는다", () => {
  test("시험에서는 만들 수 없다", async () => {
    expect(() => systemNetworkCommands(true)).toThrow();
    expect(await networkCommands("/any")).toBeUndefined();
    expect(await networkCommands("/any", { test: false, platform: "linux" })).toBeUndefined();
    await expect(networkCommands("/any", { test: false, platform: "darwin", accountHome: () => "/any" })).rejects.toThrow();
  });
  test("껐다 켜는 것은 기본 자료 폴더의 서버만 한다", () => {
    expect([ownsWifi("/Users/a/.iamceo", "/Users/a"), ownsWifi("/tmp/x/.iamceo", "/Users/a"), ownsWifi("/Users/a/.iamceo", undefined)]).toEqual([true, false, false]);
  });
  test("붙이는 곳은 serve 하나이고, Wi-Fi 를 바꾸는 명령은 감시 파일에만 있다", async () => {
    const root = join(import.meta.dir, ".."), found: Record<string, string[]> = { "systemNetworkCommands(": [], "setairportpower": [], "networkCommands(": [] };
    for (const path of new Bun.Glob("{bin,server,shared,scripts}/**/*.ts").scanSync({ cwd: root })) {
      const text = readFileSync(join(root, path), "utf8");
      for (const word of Object.keys(found)) if (text.includes(word)) found[word]!.push(path);
    }
    expect(found["systemNetworkCommands("]!.sort()).toEqual(["bin/iamceo.ts", "server/network-guard.ts"]);
    expect(found["setairportpower"]).toEqual(["server/network-guard.ts"]);
    const cli = readFileSync(join(root, "bin/iamceo.ts"), "utf8");
    expect(cli.match(/await networkCommands\(/g)).toHaveLength(1);
    expect(cli.slice(cli.indexOf("async function serve()")).split("\nasync function ")[0]).toContain("await networkCommands(config.home)");
  });
});
