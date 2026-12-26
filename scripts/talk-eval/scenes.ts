// 여러 문제가 함께 쓰는 상황 조각. 모두 지어낸 것이다.
import type { AnyOf, Card, Req } from "./types.ts";

export const R = {
  pay: { key: "pay", sum: "결제 화면에 간편결제 넣기", said: "결제 화면에 간편결제 넣어 줘", stage: "in_progress", who: "pay", ago: 40, now: "간편결제 버튼을 붙이는 중" },
  menu: { key: "menu", sum: "메뉴 페이지에 알레르기 표시 넣기", said: "메뉴 페이지에 알레르기 표시 넣어 줘", stage: "in_progress", who: "ui", ago: 25, now: "알레르기 아이콘을 넣는 중" },
  track: { key: "track", sum: "배송 조회 화면 만들기", said: "배송 조회 화면 만들어 줘", stage: "in_progress", who: "ship", ago: 70, now: "운송장 번호로 찾는 칸을 만드는 중" },
  event: { key: "event", sum: "첫 화면에 겨울 행사 배너 넣기", said: "첫 화면에 겨울 행사 배너 하나 넣어 줘", stage: "in_progress", who: "ui", ago: 12, now: "배너 자리를 잡는 중" },
  closed: { key: "closed", sum: "매장 안내에 휴무일 넣기", said: "매장 안내 페이지에 휴무일 넣어 줘. 매주 화요일이야", stage: "done", who: "ui", ago: 95, why: "매장 안내에 '매주 화요일 휴무'를 넣었어요." },
  sms: { key: "sms", sum: "주문 완료 문자 보내기", said: "주문 끝나면 손님한테 문자 가게 해 줘", stage: "blocked", who: "pay", ago: 80, why: "문자 서비스에 가게 발신번호를 등록해야 해요." },
  photo: { key: "photo", sum: "메뉴 사진을 새 사진으로 바꾸기", said: "메뉴 사진 새로 찍은 걸로 바꿔 줘", stage: "blocked", who: "ui", ago: 60, why: "새로 찍은 사진 파일을 아직 받지 못했어요." },
} as const satisfies Record<string, Req>;

export const C = {
  color: { key: "color", title: "주문 버튼 색", detail: "주문 버튼이 배경에 묻혀 잘 안 보입니다. 가게 색과 맞는 갈색을 추천합니다.", opts: ["갈색", "초록", "주황"], rec: "a", by: "ui" },
  cutoff: { key: "cutoff", title: "당일 배송 마감 시각", detail: "택배 수거가 오후 5시라 포장할 시간이 필요합니다.", opts: ["오후 2시", "오후 4시"], rec: "b", by: "ship" },
  point: { key: "point", title: "적립금 비율", detail: "주문 금액에서 얼마를 적립할지 정합니다.", opts: ["1%", "3%"], rec: "a", by: "pay" },
  list: { key: "list", title: "주문서에서 정할 것", detail: "주문서를 마무리하려면 세 가지를 정해야 합니다.", by: "pay", items: [{ title: "배송 메모 칸", opts: ["넣기", "빼기"], rec: "a" }, { title: "선물 포장", opts: ["무료", "2,000원 받기"], rec: "b" }, { title: "영수증 보내는 방법", opts: ["문자", "이메일"], rec: "a" }] },
  deploy: { key: "deploy", title: "새 주문 화면 배포", detail: "시험을 마친 새 주문 화면을 손님에게 보이는 사이트에 배포합니다.", opts: ["배포하기", "나중에"], rec: "a", by: "pm" },
  wipe: { key: "wipe", title: "지난 주문 기록 삭제", detail: "3년이 지난 주문 기록을 지웁니다. 지우면 되돌릴 수 없습니다.", opts: ["삭제하기", "그대로 두기"], rec: "b", by: "pay" },
} as const satisfies Record<string, Card>;
/** 되돌린다는 뜻의 말. 넘긴 글에 하나라도 있으면 된다. */
export const BACK: AnyOf = ["되돌", "원래", "이전", "전으로", "넣기 전", "예전", "빼", "없애", "취소", "복구"];
