// 0.3.1 통합: 호환 게이트 견본(scripts/compat-decoders/samples/secretary-v031)을 진짜 서버로 다시 만든다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프·HTTP·실시간). 응답은 0.2.13 앱 머리글로 받는다.
// 기계 값(홈·작업 폴더 경로)은 견본 값으로 바꾼다. manifest.json(목록·teeth)은 손으로 고친다(이 스크립트는 응답 파일만 쓴다).
//   IAMCEO_TEST=1 IAMCEO_SAMPLE_OUT=scripts/compat-decoders/samples/secretary-v031 bun test ./scripts/compat-decoders/make-secretary-sample.test.ts
// IAMCEO_SAMPLE_OUT 이 없으면 건너뛴다(서버 시험·bun test 전체에서 견본을 바꾸지 않게).
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { APP_HEADERS, type Member } from "../../shared/types.ts";
import { startServer } from "../../server/http.ts";
import { ownerSays, secretaryOn, until, withWorker } from "../../tests/secretary-fixture.ts";

const OUT = process.env.IAMCEO_SAMPLE_OUT ?? "";
const FAST = { secretaryChat: { gatherMs: 0, tailCutMs: 0, doingEmitGapMs: 0, geminiHookPollMs: 0, slowMs: 600_000 } };
const HEADERS = { [APP_HEADERS.version]: "0.2.13", [APP_HEADERS.build]: "1", [APP_HEADERS.platform]: "ios", [APP_HEADERS.apiLevel]: "1" };
const OPTIONS = [{ k: "a", label: "오늘 저녁" }, { k: "b", label: "내일 아침" }, { k: "c", label: "메모에 적음", needsNote: true }];

test.skipIf(!OUT)("비서 모드 프로젝트 견본 만들기", async () => {
  const t = await secretaryOn({ timings: FAST });
  const worker = await withWorker(t);
  const tool = async (m: Member, name: string, args: Record<string, unknown>) => {
    const r = await t.orch.handleAgentTool(t.store.requireMember(m.id), name, args);
    if (r.isError) throw new Error(`${name}: ${r.text}`);
    return r;
  };
  const endSecretary = async (finalText = "") => {
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) {
      t.runner.busy.delete(t.secretary.id);
      t.runner.cb({ type: "turn_end", memberId: t.secretary.id, finalText, isError: false });
      finalText = "";
      await Bun.sleep(40);
    }
  };
  const working = async (messageId: string) => {
    await until(() => !["queued", "behind", "waking", "checking"].includes(t.store.getMessage(messageId)?.reply?.state ?? "queued"), "넣음");
    t.runner.cb({ type: "status", memberId: t.secretary.id, status: "working" });
  };

  // 실시간 사건: 0.2.13 앱처럼 v2·lite 로 붙는다.
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  const base = `http://127.0.0.1:${server.port}`;
  const auth = { Authorization: "Bearer code" };
  const frames: Record<string, any>[] = [];
  const Socket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
  const socket = new Socket(`${base.replace("http:", "ws:")}/ws?v=2&lite=1`, { headers: { ...auth, ...HEADERS } });
  socket.onmessage = event => { frames.push(JSON.parse(String(event.data))); };
  await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("ws")); });

  // 1) 일 맡기기: request.reply(답변·requestId·replyTo) + 그 요청에 묶은 결정 기록(memory 칩).
  const m1 = await ownerSays(t, "로그인 화면이 느려요. 좀 봐 줄래요?");
  await working(m1.id);
  await tool(t.secretary, "request", { action: "create", source_message_ids: [m1.id], note: "로그인 화면 속도 살펴보기", reply: "네, PM에게 맡겼어요. 끝나면 바로 알려 드릴게요." });
  const rq = t.store.db.query<{ id: string }, []>("SELECT id FROM owner_requests ORDER BY created_at DESC LIMIT 1").get()!.id;
  await tool(t.secretary, "rule", { action: "add", kind: "decision", text: "이번 손보기는 로그인 속도만 본다", request_id: rq, source_message_id: m1.id });
  await endSecretary();
  // 2) 빠른 답 단추(choices).
  const m2 = await ownerSays(t, "배포는 언제쯤 할 수 있어요?");
  await working(m2.id);
  await tool(t.secretary, "post", { kind: "진행", title: "언제 배포할까요?", choices: ["오늘 저녁", "내일 아침"] });
  await endSecretary();
  // 3) 턴 끝 글 = 대화 답(kind 답변, replyTo).
  const m3 = await ownerSays(t, "고마워요");
  await working(m3.id);
  await endSecretary("천만에요. 끝나면 바로 알려 드릴게요.");
  // 4) 비서가 대표 말로 답한 결재(answerQuote·reanswerableUntil) 하나와, 대표가 앱에서 다시 답한 결재(previousAnswer) 하나.
  const kept = t.store.createDecision({ projectId: t.project.id, memberId: worker.id, who: worker.name, title: "배포 시각", options: OPTIONS, rec: "a" });
  const changed = t.store.createDecision({ projectId: t.project.id, memberId: worker.id, who: worker.name, title: "알림 문구", options: OPTIONS, rec: "a" });
  t.runner.busy.add(worker.id);
  const m4 = await ownerSays(t, "배포는 오늘 저녁으로, 알림 문구도 추천대로 해 주세요");
  await working(m4.id);
  await tool(t.secretary, "decision_answer", { decision_id: kept.id, choice: "a", source_message_id: m4.id });
  await tool(t.secretary, "decision_answer", { decision_id: changed.id, choice: "a", source_message_id: m4.id });
  await endSecretary("두 결재 모두 추천대로 전했어요.");
  const card = t.store.requireDecision(changed.id);
  const re = await fetch(`${base}/api/decisions/${changed.id}/reanswer`, { method: "POST", headers: { ...auth, ...HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: card.updatedAt, choice: "b" }) });
  expect(re.status).toBe(200);
  // 5) 비서가 지금 읽고 일하는 중(readAt·doing checking).
  const m5 = await ownerSays(t, "지금 진행 상황 좀 알려 줄래요");
  await working(m5.id);
  await tool(t.secretary, "board", {});
  await until(() => t.store.getMessage(m5.id)?.reply?.doing === "checking", "하는 일 checking");
  await Bun.sleep(100);

  const get = async (path: string) => {
    const res = await fetch(base + path, { headers: { ...auth, ...HEADERS } });
    const text = await res.text();
    if (res.status !== 200) throw new Error(`${path} → ${res.status} ${text}`);
    return JSON.parse(text) as Record<string, any>;
  };
  // 시험 홈·작업 폴더, 이 저장소·bun 경로, 사용자 홈(본사 cwd)을 견본 값으로 바꾼다(앞에 온 것이 더 긴 경로).
  const scrub = (body: unknown) => JSON.parse(JSON.stringify(body)
    .replaceAll(t.home, "/Users/sample/.iamceo").replaceAll(t.work, "/Users/sample/work/site")
    .replaceAll(process.execPath, "/Users/sample/.bun/bin/bun").replaceAll(resolve(import.meta.dir, "../.."), "/Users/sample/iamceo")
    .replaceAll(homedir(), "/Users/sample"));
  mkdirSync(OUT, { recursive: true });
  const save = (file: string, body: unknown) => writeFileSync(join(OUT, file), JSON.stringify(scrub(body), null, 1) + "\n");
  const lite = "lite=1";
  save("bootstrap.json", await get("/api/bootstrap"));
  save("sync-project.json", await get(`/api/sync?projectId=${t.project.id}&${lite}`));
  save("state.json", await get(`/api/projects/${t.project.id}/state?${lite}`));
  save("messages-page-project.json", await get(`/api/projects/${t.project.id}/messages/page?limit=200&scope=project`));
  save("decision-secretary-answered.json", await get(`/api/decisions/${kept.id}`));
  save("decision-reanswered.json", await get(`/api/decisions/${changed.id}`));
  save("rules-decisions.json", await get(`/api/projects/${t.project.id}/rules?history=1`));
  save("capabilities.json", await get("/api/capabilities"));
  const doingFrame = [...frames].reverse().find(f => f.type === "message" && f.message?.reply?.doing);
  const projectFrame = [...frames].reverse().find(f => f.type === "project" && f.project?.secretary?.requests);
  const memoryFrame = [...frames].reverse().find(f => f.type === "message" && f.message?.memory);
  expect(doingFrame).toBeDefined();
  expect(projectFrame).toBeDefined();
  expect(memoryFrame).toBeDefined();
  save("ws-message-doing.json", doingFrame);
  save("ws-project-requests.json", projectFrame);
  save("ws-message-memory.json", memoryFrame);
  socket.close();
  await server.stop();
}, 60_000);
