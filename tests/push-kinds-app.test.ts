import { expect, test } from "bun:test";
import { join } from "node:path";

// 서버가 보내는 알림 종류를 앱이 모르면 눌러도 아무 일이 없고, 앱을 보는 동안에는 뜨지도 않는다(tailnet_off 가 그랬다).
test("서버가 보내는 알림 종류를 앱이 모두 읽는다", async () => {
  const root = join(import.meta.dir, "..");
  const shared = await Bun.file(join(root, "shared/push.ts")).text(), app = await Bun.file(join(root, "native/Sources/IAMCEO/Services/NotificationLink.swift")).text();
  const words = (text: string | undefined) => [...(text ?? "").matchAll(/"([a-z_]+)"/g)].map(match => match[1]!);
  const sent = [...words(/PUSH_KINDS = \[([^\]]*)\]/.exec(shared)?.[1]), ...words(/type PushEventKind = ([^;]*);/.exec(shared)?.[1])];
  const read = words(/switch \(value\.kind, value\.target\) \{([\s\S]*?)default: return nil/.exec(app)?.[1]);
  expect(sent.length).toBeGreaterThan(8);
  expect(sent.toSorted()).toEqual(read.toSorted());
});
