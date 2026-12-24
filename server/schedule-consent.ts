// 0.4.0: 대표 글을 다른 일의 근거(QuoteSource)로 만드는 하나뿐인 자리. 대표 글로 근거를 만드는 곳은 모두 ownerMessageSource 를 부른다
// (tests/schedule-consent.test.ts 가 다른 곳에서 직접 만들지 않는지 본다). SQL 만 쓰고 다른 흐름을 부르지 않는다.
import type { Database } from "bun:sqlite";
import type { QuoteSource } from "./delivery-text.ts";

export function ownerMessageSource(_db: Database, message: { id: string; body: string; at: string }): QuoteSource {
  return { id: message.id, text: message.body, at: message.at };
}
