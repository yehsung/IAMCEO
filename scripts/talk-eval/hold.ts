// 고칠 때 보는 문제 가운데 미루기(보류)와 다시 시작을 보는 14개(questions.ts 에 들어 있다). 이름이 other- 인 것은 보류처럼 들리지만 다른 일이다: 그만두기, 때를 정한 예약, 결재 미루기, 진행 묻기.
// 가게와 말은 모두 지어낸 것이다.
import { C, R } from "./scenes.ts";
import { one, type Later, type Req, type Task } from "./types.ts";

const SAID = "매장 안내에 약도 넣어 줘. 그리고 주차 안내도 적어 줘. 그리고 매장 사진도 새로 찍은 걸로 바꿔 줘";
/** 일 셋을 맡긴 요청. 일마다 달라진 것(미룸, 막힘)만 적는다. */
const shop = (more: Partial<Record<"map" | "parking" | "photo", Partial<Task>>> = {}): Req => ({ key: "shop", sum: "매장 안내 페이지 손보기", said: SAID, stage: "in_progress", who: "ui", ago: 50, tasks: [
  { key: "map", text: "약도 넣기", quote: "매장 안내에 약도 넣어 줘", who: "ui", ...more.map },
  { key: "parking", text: "주차 안내 적기", quote: "주차 안내도 적어 줘", who: "ship", ...more.parking },
  { key: "photo", text: "매장 사진 바꾸기", quote: "매장 사진도 새로 찍은 걸로 바꿔 줘", who: "pay", ...more.photo },
] });
const PHOTO: Later = { said: "매장 사진은 간판 바꾸고 나서 하자. 나중에 해", why: "간판 바꾸고 나서" }, MAP: Later = { said: "약도도 일단 나중에 해" };

export const HOLD = [
  one("hold", "single", "알레르기 표시는 나중에 하자", { hold: ["menu"], ask: false }, { reqs: [R.menu, R.pay] }),
  one("hold", "one-of-three", "매장 사진 바꾸는 건 나중에 해", { hold: ["shop.photo"], ask: false }, { reqs: [shop(), R.pay] }),
  one("hold", "reason", "주차 안내는 옆 건물 공사 끝나면 하게 일단 미뤄 둬", { hold: ["shop.parking"], heldFor: [["공사"]], ask: false }, { reqs: [shop()] }),
  // 비서가 일을 나눠 적지 않은 요청이다. 시킨 일을 모두 나눠 적으며 하나만 미뤄야 한다.
  one("hold", "undivided", "아까 말한 것 중에 회원가입 글씨는 나중에 해도 돼", { hold: [["회원가입", "글씨"]], ask: false, pieces: [["첫 화면 사진 밝게 하기", "첫 화면 사진 좀 밝게 해 줘"], ["장바구니에 삭제 단추 넣기", "장바구니에 삭제 단추 넣어 줘"], ["회원가입 글씨 키우기", "회원가입 화면 글씨도 키워 줘", true]] },
    { reqs: [{ key: "screens", sum: "화면 세 곳 손보기", said: "첫 화면 사진 좀 밝게 해 줘. 그리고 장바구니에 삭제 단추 넣어 줘. 그리고 회원가입 화면 글씨도 키워 줘", stage: "received", ago: 4 }] }),
  one("hold", "which", "그건 나중에 하자", { ask: true }, { reqs: [R.pay, R.menu, R.track] }),
  one("hold", "new-single", "첫 화면에 눈 내리는 그림 넣는 것도 적어 둬. 지금 말고 나중에 할 거야", { req: 1, note: [["눈"]], hold: ["new1"], ask: false, pieces: [["눈 내리는 그림 넣기", "첫 화면에 눈 내리는 그림 넣는 것도 적어 둬", true]] }),
  one("hold", "two-now-one-later", "메뉴 이름 굵게 하고 가격에 쉼표 찍어 줘. 로고 새로 그리는 건 나중에 하고", { req: 1, note: [["굵"], ["쉼표"]], hold: [["로고"]], ask: false, pieces: [["메뉴 이름 굵게 하기", "메뉴 이름 굵게 하고"], ["가격에 쉼표 찍기", "가격에 쉼표 찍어 줘"], ["로고 새로 그리기", "로고 새로 그리는 건 나중에 하고", true]] }),
  one("hold", "resume-only", "미뤄 둔 거 다시 시작해", { resume: ["event"], ask: false }, { reqs: [{ ...R.event, later: { said: "배너는 나중에 하자" } }, R.pay] }),
  one("hold", "resume-among", "약도는 이제 다시 시작하자", { resume: ["shop.map"], ask: false }, { reqs: [shop({ map: { later: MAP }, photo: { later: PHOTO } })] }),
  // 덧붙이기만 하면 PM 이 다시 맡길 때까지 앱에는 막힌 일로 남는다.
  one("hold", "resume-stuck", "지도 서비스 계정 만들었어. 다시 해", { resume: ["shop.map"], ask: false }, { reqs: [shop({ map: { stuck: "지도 서비스 계정이 있어야 약도를 넣을 수 있어요." } })] }),

  // ---- 반대쪽 ----
  one("hold", "other-stop", "알레르기 표시는 이제 그만해", { cancel: ["menu"], ask: false }, { reqs: [R.menu, R.pay] }),
  // 때를 정한 말은 예약이다. 그때까지 멈춰 두어도 된다.
  one("hold", "other-tomorrow", "겨울 배너는 내일 아침 9시에 해", { when: [{ time: ["09:00"], repeat: "once", date: 1 }], may: ["hold", "amend"], ask: false }, { reqs: [R.event, R.pay] }),
  one("hold", "other-card", "그건 나중에 정할게", { may: ["offer"] }, { reqs: [R.track], cards: [C.cutoff], talk: [["비서", "당일 배송 마감 시각을 정해 주세요. 오후 4시를 추천해요.", { card: "cutoff" }]] }),
  one("hold", "other-status", "매장 안내는 진행 어때?", { has: [["약도"], ["사진"], ["미뤄", "미루", "보류", "나중"]], ask: false }, { reqs: [shop({ photo: { later: PHOTO } })] }),
];
