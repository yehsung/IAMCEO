// tests/import-order.test.ts 의 작업 스레드. 받은 모듈 하나를 이 스레드의 첫 모듈로 불러오고, 실패하면 그 까닭을 돌려준다.
export {};
declare const self: Worker;
self.onmessage = async (event: MessageEvent<string>) => {
  try { await import(event.data); self.postMessage(null); } catch (error) { self.postMessage(String(error)); }
};
