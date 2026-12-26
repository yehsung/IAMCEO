// 0.5.0: 비서가 인자 이름을 짐작하다 틀리던 도구의 맞는 모양. 지침(roles.ts·owner-memory-text.ts)과 거절 글(agent-tools.ts)이 같은 글을 쓴다. AI 에게 주는 글이고 순수 상수다.
export const SCHEDULE_CREATE_EXAMPLE = '{"action":"create","title":"재고 정리","source_message_ids":["msg_…"],"user_quote":"내일 아침 9시에 재고 정리해 줘","day":"tomorrow","time":"09:00"}';
export const SCHEDULE_OFFER_EXAMPLE = '{"action":"offer","title":"견적서 보내기","source_message_ids":["msg_…"],"user_quote":"견적서는 내가 금요일까지 보낼게","day":"fri","reply":"네, 알겠어요."}';
export const REMEMBER_EXAMPLE = '{"action":"add","text":"설명은 짧은 것을 좋아한다","source_message_id":"msg_…","user_quote":"앞으로 설명은 짧게 해 줘"}';
