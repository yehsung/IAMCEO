// 앱은 답을 못 받은 글이 서버에 없다고 확인되면(404) 같은 id 로 한 번 저절로 다시 보낸다. 첫 요청이 늦게 도착해 겹쳐도 글과 전달은 하나여야 한다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { Message } from "../shared/types.ts";
import { api, mergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

test("없다고 확인된 뒤 같은 id 로 다시 보낸 글과 늦게 도착한 첫 요청은 글 하나, 전달 하나다", async () => {
  const t = await mergeWorld(closers), call = await api(closers, t);
  const id = "5b0c3a52-7d0f-4b53-9c1c-0d5a2f6e7a11", body = { id, text: "환불 화면부터 봐 주세요" };
  const mine = () => t.store.listMessages(t.project.id).filter(m => m.mine);
  const delivered = () => t.notes(t.lead).filter(n => n.text.includes(body.text));

  expect((await call("GET", `/api/messages/${id}`)).status).toBe(404);
  const both = await Promise.all([call("POST", "messages", body), call("POST", "messages", body)]);
  expect(both.map(r => r.status)).toEqual([200, 200]);
  expect(await Promise.all(both.map(async r => (await r.json() as Message).id))).toEqual([id, id]);
  // 훨씬 늦게 온 요청도 있던 글을 돌려받는다.
  const late = await call("POST", "messages", body);
  expect(late.status).toBe(200);
  expect(await late.json()).toMatchObject({ id, body: body.text });
  expect(mine().map(m => m.id)).toEqual([id]);
  expect(delivered()).toHaveLength(1);
  expect((await call("GET", `/api/messages/${id}`)).status).toBe(200);
});
