// 작은 본문을 읽는 길: 정한 바이트까지만, 정한 시간 안에만 받는다. 접속 코드를 보기 전에 받는 본문(QR 교환)과 알림 등록이 함께 쓴다.
// 큰 본문을 다 받은 뒤에 크기를 보면 그 사이 메모리가 찬다. 그래서 머리의 길이와 실제로 받은 바이트를 함께 본다.
import { ApiError } from "./store.ts";

/** 어긋난 까닭마다 답할 것(상태·문장·코드). 코드는 부르는 쪽이 정한다(출시된 앱이 아는 코드를 그대로 둔다). */
export interface SmallBodyErrors {
  length: () => ApiError; tooLarge: () => ApiError; unreadable: () => ApiError; slow?: () => ApiError;
}

/** UTF-8 글로 돌려준다. timeoutMs 를 주면 그 안에 다 오지 않은 본문은 버린다. */
export async function readSmallBody(req: Request, maxBytes: number, errors: SmallBodyErrors, timeoutMs?: number): Promise<string> {
  const length = req.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw errors.length();
    if (Number(length) > maxBytes) throw errors.tooLarge();
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = timeoutMs === undefined ? null : new Promise<never>((_, reject) => { timer = setTimeout(() => reject((errors.slow ?? errors.unreadable)()), timeoutMs); });
  try {
    while (true) {
      const { done, value } = await (late ? Promise.race([reader.read(), late]) : reader.read());
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw errors.tooLarge();
      chunks.push(value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof ApiError) throw error;
    throw errors.unreadable();
  } finally {
    clearTimeout(timer);
    try { reader.releaseLock(); } catch { /* 아직 기다리는 읽기가 있으면 취소가 끝날 때 풀린다 */ }
  }
}
