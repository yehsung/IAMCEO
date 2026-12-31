// 0.2.6 Y: 서버가 만들어 DB 에 남기는 글(대화의 시스템 메시지·서버가 만드는 결재 카드·팀장 활동 줄)의 문장 표와 그리기.
//
// 원칙
// - 글은 만들 때의 '보고 언어'(Settings.reportLanguage)로 그려 지금처럼 문장(title·body·text·detail…)에 저장한다.
//   출시된 앱(0.2.5 이하)은 그 문장을 그대로 보인다. 보고 언어 한국어면 문장은 바꾸기 전과 글자까지 같다(tests/server-text.test.ts 대조).
// - 함께 '코드와 값'(ServerTextRef)과 그린 언어를 선택 필드로 싣는다(Message.textCode/textParams/textLang 등).
//   새 앱은 자기 화면 언어가 textLang 과 다르면 코드로 다시 그린다(앱 사본: native/…/Models/ServerTextCatalog.swift, 문구 표 server.text.*).
//   모르는 코드·빠진 값이면 문장을 그대로 보인다.
// - 서버는 응답에 실을 때 코드로 다시 그린 문장이 저장된 문장과 같은지 확인한다. 다르면(이전 판 서버가 문장만 고쳤거나 잘렸으면) 코드를 싣지 않는다.
// - AI 에게 주는 글(역할 지침, [대표]·[총괄]·[시스템] 머리, 전달 글)은 여기 넣지 않는다. 바꾸지 않는다.
//
// 틀 문법: {이름} 은 값, 한국어 틀의 {이름:이}·{이름:을}·{이름:은}·{이름:으로} 는 값 뒤에 조사를 붙인다(roles.ts josa, api-outage.ts particleRo 와 같은 규칙).
// 값 자리에 다른 코드(중첩)나 시각({ at }), 언어별 글자({ ko, en }: 서버가 자른 글의 '…(N자 더 있음)' 같은 붙임말처럼 서버가 언어마다
// 따로 만든 값)를 넣을 수 있다. 값 안의 { } 는 다시 풀지 않는다.
// 0.4.0: 값 이름 ownerAddress 는 비워 둔다. 대표를 부르는 이름을 바꾼 서버가 '대표님'이 든 글에 함께 적는 이름이다(callOwnerKo).
// 코드 이름: 소문자와 밑줄을 점으로 이은 것(숫자 없음). 앱 문구 표 열쇠가 `server.text.<코드>` 다.
// 대화 글의 제목은 `<코드>.title` 이 있으면 그것이다. 'notice.' 로 시작하는 코드는 서버의 Mac 스크립트 알림 전용이라 앱 표에 넣지 않는다.

export type TextLang = "ko" | "en";
/** 시각 값. 한국어는 '11월 14일 오후 3시', 영어는 'Nov 14, 3 PM'(서버가 도는 Mac 의 시간대). */
export interface ServerTextDate { at: string }
/** 언어별 글자. 서버가 두 언어로 따로 만든 값(도구 승인 카드의 '대상'처럼 붙임말이 든 값). 그 언어 쪽을 쓴다. */
export interface ServerTextLangs { ko: string; en: string }
export type ServerTextParam = string | ServerTextRef | ServerTextDate | ServerTextLangs;
export interface ServerTextRef { code: string; params?: Record<string, ServerTextParam> }
export interface ServerTextTemplate { ko: string; en: string }

const ELSEWHERE_KO = "(고를 버튼이 없으면 팀장 설정에서 모델을 바꾸세요)";
const ELSEWHERE_EN = " (if there is no button to pick one, change the model in the staff member's settings)";
const ANOTHER_ACCOUNT_KO = "다른 계정으로 로그인했거나 한도를 늘렸다면 '이어가기'를 누르세요.";
const ANOTHER_ACCOUNT_EN = "If you signed in with another account or raised your limit, press 'Continue'.";
const PICK_MODEL_KO = `바로 이어가려면 다른 모델을 고르세요${ELSEWHERE_KO}. `;
const PICK_MODEL_EN = `To continue right away, pick another model${ELSEWHERE_EN}. `;
const TOOL_WAIT_KO = "{name:이} 터미널의 승인 창 앞에서 기다립니다. 허용하면 이번 한 번만 실행합니다.\n\n**{action}**\n{bar}\n{target}\n{bar}";
const TOOL_WAIT_EN = "{name} is waiting at an approval prompt in the terminal. Allowing runs it this one time only.\n\n**{action}**\n{bar}\n{target}\n{bar}";
const TOOL_TAIL_KO = "\n\n{minutes}분 안에 답하지 않으면 이 카드는 닫히고, 터미널의 승인 창에서 직접 답해야 합니다. 터미널에서 먼저 답해도 닫힙니다.\n허용·거절 가운데 하나를 고르세요. 메모만 보내면 거절로 처리합니다.";
const TOOL_TAIL_EN = "\n\nIf you don't answer within {minutes} min, this card closes and you have to answer at the approval prompt in the terminal. It also closes if you answer in the terminal first.\nChoose Allow or Deny. Sending only a note counts as Deny.";

export const SERVER_TEXTS = {
  // ---- 대화의 시스템 글 ----
  "chat.member_error": { ko: "{name} 오류: {error}", en: "{name} error: {error}" },
  "chat.run_interrupted": { ko: "{name}: 실행 {run} 중단 — {why}", en: "{name}: run {run} stopped — {why}" },
  "chat.run_restart_resumed": { ko: "{name}: 실행 {run} — 재시작으로 끊겨 이어서 하게 했습니다", en: "{name}: run {run} — cut off by a restart; told to pick up where it left off" },
  "chat.usage_model_resumed": { ko: "{name}: 실행 {run} — 사용 한도로 멈춰 모델을 {model:으로} 바꿔 이어서 하게 했습니다", en: "{name}: run {run} — stopped at the usage limit; switched to {model} and told to continue" },
  // 0.2.8: 대표가 앱에서 다른 계정으로 로그인한 뒤(사용 한도) 또는 다시 로그인한 뒤(로그인 오류) 같은 대화를 이어 열었다.
  "chat.usage_account_resumed": { ko: "{name}: 실행 {run} — 사용 한도로 멈춰 다른 계정으로 로그인한 뒤 같은 대화를 이어서 하게 했습니다", en: "{name}: run {run} — stopped at the usage limit; signed in with another account and told to continue the same conversation" },
  "chat.login_resumed": { ko: "{name}: 실행 {run} — 로그인 오류로 멈춰 다시 로그인한 뒤 이어서 하게 했습니다", en: "{name}: run {run} — stopped by a sign-in error; signed in again and told to continue" },
  "chat.missing_report": { ko: "{name}의 결과 보고가 보완 요청 뒤에도 등록되지 않았습니다. 기존 업무를 다시 실행하지 말고 결과를 확인해 주세요.", en: "{name} still left no result report after being asked for one. Check the result without running the work again." },
  "chat.missing_report.title": { ko: "결과 보고 누락", en: "Missing result report" },
  "chat.quick_exit": { ko: "{name}의 세션이 시작 직후 반복해서 종료되어 자동으로 다시 깨우지 않습니다. 터미널에서 원인을 확인한 뒤 팀원을 깨워 주세요.", en: "{name}'s session keeps ending right after it starts, so it won't be woken automatically. Check the cause in the terminal, then wake the staff member." },
  "chat.quick_exit_error": { ko: "{name}의 세션이 시작 직후 반복해서 종료되어 자동으로 다시 깨우지 않습니다. 터미널에서 원인을 확인한 뒤 팀원을 깨워 주세요. ({error})", en: "{name}'s session keeps ending right after it starts, so it won't be woken automatically. Check the cause in the terminal, then wake the staff member. ({error})" },
  "chat.owner_message_late": { ko: "{name}에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다. 전달 #{id}를 확인해 주세요.", en: "Your message to {name} has not been delivered for over 30 minutes. Check delivery #{id}." },
  "chat.owner_message_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.owner_answer_late": { ko: "{name}에게 보낸 대표님 결재 응답이 30분 넘게 전달되지 않았습니다. 전달 #{id}를 확인해 주세요.", en: "Your decision answer to {name} has not been delivered for over 30 minutes. Check delivery #{id}." },
  "chat.owner_answer_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  // 0.3.1(C5): 비서 모드 프로젝트의 같은 알림. 대표가 보는 글에 전달 번호(#dl_…)를 싣지 않는다(PM 사본에만 서버가 붙인다). 꺼진 프로젝트는 위 글 그대로다.
  "chat.owner_message_late_plain": { ko: "{name}에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "Your message to {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_message_late_plain.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.owner_answer_late_plain": { ko: "{name}에게 보낸 대표님 결재 응답이 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "Your decision answer to {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_answer_late_plain.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.delivery_failed": { ko: "{name}에게 전달하지 못했습니다: {detail}", en: "Couldn't deliver to {name}: {detail}" },
  "chat.delivery_stalled": { ko: "{name}에게 메시지가 전달되지 않고 있습니다. 전달 정보에서 '다시 확인'을 눌러 주세요. 같은 내용을 두 번 보내지 않습니다.", en: "Messages to {name} aren't being delivered. Press 'Check again' in the delivery details. Nothing will be sent twice." },
  "chat.delivery_stalled.title": { ko: "전달 확인 필요", en: "Delivery needs checking" },
  // 0.5.0: 한 팀장에게 갈 전달이 여럿 멈췄다. 전달마다 알리지 않고 하나로 묶는다.
  "chat.delivery_stalled_many": { ko: "{name}에게 보낸 메시지 {count}건이 전달되지 않고 있습니다. 전달 정보에서 '다시 확인'을 눌러 주세요. 같은 내용을 두 번 보내지 않습니다.", en: "Messages to {name} not being delivered: {count}. Press 'Check again' in the delivery details. Nothing will be sent twice." },
  "chat.delivery_stalled_many.title": { ko: "전달 확인 필요", en: "Delivery needs checking" },
  // 0.2.7 묶음 1(점검 D1-3·D5-2): 대표의 일이 30분 넘게 기다리는 까닭이 '받는 팀장이 하던 일을 마치는 중'이면 막힘이 아니라 이 알림(푸시 없음)이다.
  // 0.2.7 배포 전 확인(문제 3): 대표 화면에 내부 번호(#dl_…)를 싣지 않는다(총괄 사본에는 서버가 따로 붙인다). {since} 는 오늘이면 시각만(sinceParam).
  "chat.owner_delivery_behind": { ko: "{name:이} {since}부터 하던 일을 마치는 중입니다. 그 일이 끝나면 {what:이} 전달됩니다.", en: "{name} has been finishing earlier work since {since}. When it ends, {what} goes in." },
  "chat.owner_delivery_behind.title": { ko: "전달 대기", en: "Delivery waiting" },
  // 대표 원문을 실은 총괄 지시·할 일 완료 소식이 진짜로 막혔을 때(막힘·푸시). 결재 답·대표 메시지는 위의 예전 글 그대로다.
  "chat.owner_instruction_late": { ko: "{name}에게 넘긴 대표님 요청(총괄 지시)이 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "The lead's instruction carrying your request to {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_instruction_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  // 0.3.1(C5·PM 이름): 비서 모드의 PM 이 대표 요청을 옮겨 맡긴 지시가 늦다. 꺼진 프로젝트는 위 '총괄 지시' 글 그대로다.
  "chat.owner_pm_instruction_late": { ko: "{name}에게 넘긴 대표님 요청(PM 지시)이 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "The PM's instruction carrying your request to {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_pm_instruction_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  // 0.3.0 비서 모드: 비서가 PM 에게 넘긴 대표 요청(kind request)이 30분 넘게 들어가지 않았다.
  "chat.owner_request_late": { ko: "{name}에게 넘긴 대표님 요청(비서 요청)이 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "The request the assistant passed to {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_request_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.owner_todo_done_late": { ko: "{name}에게 보낸 할 일 완료 소식이 30분 넘게 전달되지 않았습니다. 팀 화면에서 {name}의 상태를 확인해 주세요.", en: "Your to-do completion for {name} has not been delivered for over 30 minutes. Check {name}'s status in Team." },
  "chat.owner_todo_done_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  // 0.4.0(S12): 30분 넘게 못 들어간 까닭과 대표가 할 일(server/late-reason.ts). 비서 모드를 켠 프로젝트만 쓴다. 까닭을 모르면 위 문장 그대로다.
  "chat.owner_late_why": { ko: "{what:이} 30분 넘게 {name}에게 전달되지 않았어요. {why}. {todo}.", en: "For over 30 minutes, {what} hasn't reached {name}. {why}. {todo}." },
  "chat.owner_late_why.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "late.input_hold": { ko: "터미널 입력창에 쓰던 글이 남아 있어요", en: "There is unsent text in the terminal's input box" },
  "late.input_hold_do": { ko: "터미널에서 그 글을 보내거나 지우면 이어서 전달돼요", en: "Send or clear that text in the terminal and it will go in" },
  "late.receipt": { ko: "앞서 보낸 메시지를 받았는지 확인하는 중이에요", en: "IAMCEO is still checking whether the previous message arrived" },
  "late.receipt_do": { ko: "전달 대기에서 '다시 확인'을 눌러 주세요", en: "Choose \"Check again\" in the queue" },
  "late.compacting": { ko: "대화 정리가 끝나지 않고 있어요", en: "Compacting the conversation hasn't finished" },
  "late.compacting_do": { ko: "팀 화면에서 터미널을 보고 '중단'을 눌러 주세요", en: "Check the terminal in Team and press \"Interrupt\"" },
  "late.session": { ko: "세션을 열지 못하고 있어요", en: "The session won't open" },
  "late.session_do": { ko: "팀 화면에서 세션을 다시 열어 주세요", en: "Reopen the session in Team" },
  "late.runner_off": { ko: "이 프로젝트의 실행이 꺼져 있거나 연결되지 않았어요", en: "Running is turned off or disconnected for this project" },
  "late.runner_off_do": { ko: "팀 화면에서 시작하면 이어서 전달돼요", en: "Press Start in Team and it will go in" },
  "late.manual": { ko: "터미널을 직접 조작하고 있어요", en: "You are controlling the terminal directly" },
  "late.manual_do": { ko: "조작을 끝내면 이어서 전달돼요", en: "It will go in when you finish" },
  "late.config": { ko: "새 설정을 적용하지 못했어요", en: "The new settings couldn't be applied" },
  "late.config_do": { ko: "팀장 설정을 확인해 주세요", en: "Check the staff member's settings" },
  "late.silent": { ko: "하던 일이 30분 넘게 그대로예요", en: "The current work hasn't moved for over 30 minutes" },
  "late.silent_do": { ko: "터미널을 보고 멈춰 있으면 '중단'을 눌러 주세요", en: "Check the terminal and, if it is stuck, press \"Interrupt\"" },
  // 0.2.7 배포 전 확인(real-cli P2): 대표의 일이 Codex 가 남긴 백그라운드 프로그램 뒤에서 30분 넘게 기다린다. 스스로 풀리지 않으므로 막힘·푸시다.
  "chat.owner_delivery_background": { ko: "{name:이} 턴은 끝냈지만 Codex가 띄운 백그라운드 프로그램({count}개)이 남아 있어 {what:이} 전달되지 않습니다. {name}의 터미널에서 /ps로 확인하고 /stop으로 닫으면 전달됩니다.", en: "{name} finished its turn, but background programs that Codex started ({count}) are still running, so {what} can't go in. In {name}'s terminal, /ps lists them and /stop closes them; then it goes in." },
  "chat.owner_delivery_background.title": { ko: "전달 막힘", en: "Delivery blocked" },
  // 0.2.7 묶음 1(점검 D1-1): 넣은 압축의 끝을 10분 안에 확인하지 못했다. 그 팀장에게 가는 전달이 모두 멈춰 있다(막힘·푸시).
  "chat.compact_unconfirmed": { ko: "{name}의 컨텍스트 정리(압축)가 끝났는지 10분 넘게 확인되지 않아 {name}에게 보낼 전달을 멈춰 두었습니다. 팀 화면에서 {name}의 터미널을 보고, 압축이 끝났으면 '중단'을 눌러 주세요. 대기하던 전달이 이어서 진행됩니다.", en: "{name}'s context compaction hasn't been confirmed as finished for over 10 minutes, so deliveries to {name} are on hold. Check {name}'s terminal in Team, and if the compaction has finished, press 'Interrupt'. The waiting deliveries then go out." },
  "chat.compact_unconfirmed.title": { ko: "압축 확인 필요", en: "Compaction needs a check" },
  "chat.assigned": { ko: "총괄이 {name}에게 맡겼습니다: {summary}", en: "The lead handed {name} a task: {summary}" },
  "chat.assigned_queued": { ko: "총괄이 {name}에게 맡겼습니다: {summary} (앞선 일 끝나면 시작)", en: "The lead handed {name} a task: {summary} (starts after the current work)" },
  // 0.3.1(C5·PM 이름): 비서 모드의 PM 턴의 배정 확인(팀 소식). 저장된 이름('X 총괄') 대신 'PM' 이라 부른다. 꺼진 프로젝트는 위 글 그대로다.
  "chat.pm_assigned": { ko: "PM이 {name}에게 맡겼습니다: {summary}", en: "The PM handed {name} a task: {summary}" },
  "chat.pm_assigned_queued": { ko: "PM이 {name}에게 맡겼습니다: {summary} (앞선 일 끝나면 시작)", en: "The PM handed {name} a task: {summary} (starts after the current work)" },
  // 0.3.0 비서 모드: 비서가 대표 글을 request 도구로 PM 에게 넘긴 턴의 확인 글(대표 대화). 맡김 = 답함이다.
  // 0.3.1(검토 talk-9): 덧붙임·취소 확인 글과 같은 해요체로(옛 글도 이 틀로 다시 그린다. 그때의 글자는 '비서가 …에게 요청을 넘겼습니다').
  "chat.request_handed": { ko: "{name}에게 맡겼어요: {summary}", en: "Handed it to {name}: {summary}" },
  "chat.request_handed_queued": { ko: "비서가 {name}에게 요청을 넘겼습니다: {summary} (앞선 일 끝나면 시작)", en: "The assistant passed your request to {name}: {summary} (starts after the current work)" },
  // 0.3.1(문제 3): 비서가 진행 중인 요청에 덧붙임·취소를 PM 에게 넘긴 턴의 확인 글(대표 대화). summary 는 요청 요약이다(PM 에게 주는 지시문이 아니다).
  // 검토 뒤(talk-9): 요약은 덧붙인 조건이 아니라 그 요청이다. 대상 자리에 둔다('「메뉴 페이지 신규 제작」에 덧붙인 조건을 PM에게 전했어요').
  "chat.request_amend_handed": { ko: "「{summary}」에 추가한 조건을 {name}에게 전했어요", en: "Passed your added condition for “{summary}” to {name}" },
  "chat.request_amend_cancel_handed": { ko: "「{summary}」에 추가했다가 취소한 일은 하지 않도록 {name}에게 전했어요. 앞서 끝난 일은 그대로 있어요", en: "Told {name} not to do what you added to “{summary}” and then canceled. The work already finished stays as is" },
  "chat.request_cancel_handed": { ko: "「{summary}」 취소를 {name}에게 전했어요", en: "Passed your cancellation of “{summary}” to {name}" },
  // 0.5.1: 시킨 일을 나중으로 미루거나 다시 시작하라고 PM 에게 넘긴 턴의 확인 글. summary 는 요청 요약이다.
  "chat.request_hold_handed": { ko: "「{summary}」에서 말씀하신 일을 보류하도록 {name}에게 전했어요", en: "Told {name} to put that work in “{summary}” on hold" },
  "chat.request_resume_handed": { ko: "「{summary}」에서 말씀하신 일을 다시 시작하도록 {name}에게 전했어요", en: "Told {name} to resume that work in “{summary}”" },
  // 0.3.0 비서 모드: 팀 소식 칸의 요청 기록 글(쓴 이는 비서).
  // 0.3.1(C5): 대표가 보는 글에서 요청 번호를 뺐다. 값 id 는 그대로 싣는다(앱이 그 글을 요청판의 줄과 잇는다. 문장에는 쓰지 않는다).
  // 0.3.0 서버가 남긴 글('요청 #rq_…: …')은 이 틀로 다시 그리면 달라 코드 없이 문장 그대로 간다(서버의 코드 확인 규칙).
  "chat.request_record": { ko: "요청: {summary}", en: "Request: {summary}" },
  "chat.request_record.title": { ko: "비서 요청", en: "Assistant request" },
  "chat.request_cancel_record": { ko: "요청 취소: {summary}", en: "Request canceled: {summary}" },
  "chat.request_cancel_record.title": { ko: "비서 요청 취소", en: "Assistant request canceled" },
  // 0.3.1(C2): 비서가 진행 중인 요청에 대표가 덧붙인 조건을 PM 에게 넘긴 기록(팀 소식 칸, 쓴 이는 비서). 값 id 는 요청판 잇기용.
  "chat.request_files_only": { ko: "첨부로 보낸 내용", en: "Attached files" },
  "chat.request_amend_cancel_record": { ko: "추가한 내용 취소: {summary}", en: "Added request canceled: {summary}" },
  "chat.request_amend_cancel_record.title": { ko: "비서 요청 덧붙임 취소", en: "Assistant request update canceled" },
  "chat.request_amend_record": { ko: "요청 내용 추가: {summary}", en: "Request updated: {summary}" },
  "chat.request_amend_record.title": { ko: "비서 요청 덧붙임", en: "Assistant request updated" },
  // 0.5.1: summary 는 미룬(다시 시작한) 일의 이름이다. 요청 전체면 요청 요약이다.
  "chat.request_hold_record": { ko: "보류: {summary}", en: "On hold: {summary}" },
  "chat.request_hold_record.title": { ko: "비서 요청 보류", en: "Assistant request on hold" },
  "chat.request_resume_record": { ko: "다시 시작: {summary}", en: "Resumed: {summary}" },
  "chat.request_resume_record.title": { ko: "비서 요청 다시 시작", en: "Assistant request resumed" },
  // 0.3.1(T11): 비서 턴이 대표에게 답하기 전에 오류로 끝났고 서버가 같은 글을 한 번 다시 넣어도 또 멈췄다. 오류 원문은 비서 활동에만 남는다.
  "chat.secretary_choices_fallback": { ko: "고를 것: {choices}", en: "Options: {choices}" },
  // ---- 0.4.0 먼저 제안하기(server/suggestions.ts): 서버가 비서 이름으로 남기는 물음과 버튼. title 은 요청 요약이나 대표 글이라 작은따옴표 바로 뒤에 조사를 붙이지 않는다 ----
  "opener.stuck": { ko: "'{title}' 일이 {n}번 막혔어요. 다른 방법을 찾아보라고 할까요?", en: "'{title}' has been blocked {n} times. Should I ask them to try another approach?" },
  "digest.stalled_work": { ko: "{request}: {elapsed}째 멈춰 있습니다. PM에게 알렸지만 아직 다시 시작하지 않았습니다", en: "{request}: stalled for {elapsed}. The PM was told but has not restarted it" },
  "opener.quiet": { ko: "'{title}' 일이 {n}시간째 소식이 없어요. 어디까지 됐는지 PM에게 물어볼까요?", en: "No news on '{title}' for {n} hours. Should I ask the PM where it stands?" },
  "opener.unmerged": { ko: "'{title}' 일은 다 만들었는데 아직 프로젝트에 합치지 않았어요. 지금 합칠까요?", en: "'{title}' is built but not merged yet. Merge it now?" },
  "opener.repeat": { ko: "'{title}' 부탁을 요즘 {n}번 하셨어요. {when}에 제가 알아서 하도록 예약해 둘까요?", en: "You've asked for '{title}' {n} times lately. Should I schedule it for {when}?" },
  // 대표가 스스로 하겠다고 한 일(server/promises.ts). when 은 '12월 25일(금) 오전 9시', day 는 '오늘'이나 '12월 25일(금)에'다.
  "opener.promise": { ko: "{title}, {when}에 다시 말씀드릴까요?", en: "Should I remind you about '{title}' {when}?" },
  "opener.promise_yes": { ko: "네, 알려 주세요", en: "Yes, remind me" },
  "opener.promise_no": { ko: "안 알려 줘도 돼요", en: "No need" },
  "opener.promise_done": { ko: "{title}, 하셨어요?", en: "Did you get to '{title}'?" },
  "opener.promise_done_yes": { ko: "했어요", en: "Done" },
  "opener.promise_done_no": { ko: "아직이에요", en: "Not yet" },
  "chat.promise_due": { ko: "{title}, {day} 하기로 하셨어요.", en: "Reminder: you planned to do '{title}' {day}." },
  "opener.choice_yes": { ko: "그렇게 해 줘", en: "Go ahead" },
  "opener.choice_no": { ko: "괜찮아", en: "No thanks" },
  "opener.choice_stop": { ko: "제안 그만 받기", en: "Stop suggestions" },
  // 0.3.1(검토 r4-3): 작업본 팀장이 만들었고 아직 본판에 넣지 않은 요청을 대표가 취소했다. 멈출 것이 없어 비서의 '멈추라고 전했어요' 대신 서버가 남기는 답(비서 글).
  "chat.secretary_cancel_amend": { ko: "네, 추가한 일({what})은 하지 않을게요. 앞서 끝난 일은 그대로 둘게요.", en: "Got it. I won't do what you added ({what}). The work already finished stays as is." },
  "chat.secretary_cancel_amend_part": { ko: "네, 추가한 일 가운데 {what}만 하지 않을게요. 나머지는 그대로 할게요.", en: "Got it. Of what you added, I'll skip only {what}. The rest goes ahead as planned." },
  "chat.secretary_cancel_unmerged": { ko: "네, 이미 만든 것은 프로젝트에 합치지 않게 PM에게 전했어요.", en: "Got it. I told the PM not to merge what was already built." },
  // 0.5.0: 비서의 AI 가 바뀌었다(server/secretary-switch.ts).
  "chat.secretary_switched": { ko: "이제 {to:으로} 답할게요. 나눈 이야기와 맡긴 일은 이어받았어요.", en: "I'll answer with {to} from now on. I've picked up our conversation and the work in progress." },
  "chat.secretary_switched_quota": { ko: "{from} 한도가 풀릴 때까지 {to:으로} 이어서 답할게요. 나눈 이야기와 맡긴 일은 이어받았어요.", en: "I'll keep answering with {to} until the {from} limit resets. I've picked up our conversation and the work in progress." },
  "chat.secretary_switched_quota_until": { ko: "{from} 한도가 차서 {at}까지 {to:으로} 이어서 답할게요. 나눈 이야기와 맡긴 일은 이어받았어요.", en: "The {from} limit is used up, so I'll keep answering with {to} until {at}. I've picked up our conversation and the work in progress." },
  // 0.5.0: 비서 AI 자동 전환(server/secretary-auto-switch.ts). 대표 대화에 비서의 이름으로 올라간다. 뒤에 _at 이 붙은 것은 풀리는 때를 알 때다.
  "chat.secretary_ai_switched_at": { ko: "{from} 사용 한도가 차서 지금부터 {to:으로} 답할게요. {at}에 한도가 풀리면 {from:으로} 돌아가요.", en: "{from} reached its usage limit, so I'm answering with {to} for now. I'll go back to {from} when the limit resets on {at}." },
  "chat.secretary_ai_switched": { ko: "{from} 사용 한도가 차서 지금부터 {to:으로} 답할게요. 한도가 풀리면 {from:으로} 돌아가요.", en: "{from} reached its usage limit, so I'm answering with {to} for now. I'll go back to {from} when the limit resets." },
  "chat.secretary_ai_returned": { ko: "{from} 사용 한도가 풀려서 다시 {from:으로} 답할게요.", en: "The {from} usage limit has reset, so I'm answering with {from} again." },
  "chat.secretary_ai_extended_at": { ko: "{from}의 5시간 한도는 풀렸지만 주간 한도가 거의 남지 않았어요. {at}에 주간 한도가 풀릴 때까지 계속 {to:으로} 답할게요.", en: "{from}'s 5-hour limit has reset, but its weekly limit is almost used up. I'll keep answering with {to} until the weekly limit resets on {at}." },
  "chat.secretary_ai_extended": { ko: "{from}의 5시간 한도는 풀렸지만 주간 한도가 거의 남지 않았어요. 주간 한도가 풀릴 때까지 계속 {to:으로} 답할게요.", en: "{from}'s 5-hour limit has reset, but its weekly limit is almost used up. I'll keep answering with {to} until the weekly limit resets." },
  "chat.secretary_ai_went_back_at": { ko: "{from:으로} 돌아왔어요. {at}에 사용 한도가 풀리면 이어서 답할게요.", en: "I'm back on {from}. I'll continue when the usage limit resets on {at}." },
  "chat.secretary_ai_went_back": { ko: "{from:으로} 돌아왔어요. 사용 한도가 풀리면 이어서 답할게요.", en: "I'm back on {from}. I'll continue when the usage limit resets." },
  "chat.secretary_ai_kept": { ko: "앞으로도 {to:으로} 답할게요. 프로젝트 설정에서 언제든 바꿀 수 있어요.", en: "I'll keep answering with {to}. You can change this anytime in the project settings." },
  "chat.secretary_ai_ask_at": { ko: "{from} 사용 한도가 찼어요. {at}에 풀리는데, 그때까지 {to:으로} 답할까요? 대화와 진행 상황이 {company:으로} 전송되고, {to} 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.", en: "{from} reached its usage limit, which resets on {at}. Should I answer with {to} until then? Your chat and project progress would be sent to {company}, and your {to} usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings." },
  "chat.secretary_ai_ask": { ko: "{from} 사용 한도가 찼어요. 풀릴 때까지 {to:으로} 답할까요? 대화와 진행 상황이 {company:으로} 전송되고, {to} 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.", en: "{from} reached its usage limit. Should I answer with {to} until it resets? Your chat and project progress would be sent to {company}, and your {to} usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings." },
  "chat.secretary_ai_ask_many_at": { ko: "{from} 사용 한도가 찼어요. {at}에 풀리는데, 그때까지 다른 AI로 답할까요? 대화와 진행 상황이 그 AI를 만든 회사로 전송되고, 그 AI의 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.", en: "{from} reached its usage limit, which resets on {at}. Should I answer with another AI until then? Your chat and project progress would be sent to the company that makes it, and its usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings." },
  "chat.secretary_ai_ask_many": { ko: "{from} 사용 한도가 찼어요. 풀릴 때까지 다른 AI로 답할까요? 대화와 진행 상황이 그 AI를 만든 회사로 전송되고, 그 AI의 사용 한도를 함께 써요. 다음부터는 묻지 않고 자동으로 바꿔요. 설정에서 끌 수 있어요.", en: "{from} reached its usage limit. Should I answer with another AI until it resets? Your chat and project progress would be sent to the company that makes it, and its usage limit would be shared. Next time I'll switch without asking. You can turn that off in Settings." },
  "chat.secretary_ai_waited_at": { ko: "알겠어요. {at}에 {from} 한도가 풀리면 이어서 답할게요. 자동 전환은 설정에서 언제든 바꿀 수 있어요.", en: "Okay. I'll continue when the {from} limit resets on {at}. You can change automatic switching anytime in Settings." },
  "chat.secretary_ai_waited": { ko: "알겠어요. {from} 한도가 풀리면 이어서 답할게요. 자동 전환은 설정에서 언제든 바꿀 수 있어요.", en: "Okay. I'll continue when the {from} limit resets. You can change automatic switching anytime in Settings." },
  "chat.secretary_ai_soon": { ko: "{from} 사용 한도가 {at}에 풀려요. 그때 바로 이어서 답할게요.", en: "The {from} usage limit resets on {at}. I'll continue right after that." },
  "chat.secretary_ai_all_limited_at": { ko: "{from} 사용 한도가 찼는데 다른 AI도 한도가 얼마 남지 않아 바꾸지 않았어요. {at}에 {from} 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, and there isn't much left on any other AI either, so I didn't switch. I'll continue when the {from} limit resets on {at}." },
  "chat.secretary_ai_all_limited": { ko: "{from} 사용 한도가 찼는데 다른 AI도 한도가 얼마 남지 않아 바꾸지 않았어요. {from} 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, and there isn't much left on any other AI either, so I didn't switch. I'll continue when the {from} limit resets." },
  "chat.secretary_ai_unavailable_at": { ko: "{from} 사용 한도가 찼는데 {to} 연결이 되지 않아 바꾸지 못했어요. 로그인을 확인해 주세요. {at}에 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, but I couldn't switch to {to}. Please check that it's signed in. I'll continue when the limit resets on {at}." },
  "chat.secretary_ai_unavailable": { ko: "{from} 사용 한도가 찼는데 {to} 연결이 되지 않아 바꾸지 못했어요. 로그인을 확인해 주세요. 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, but I couldn't switch to {to}. Please check that it's signed in. I'll continue when the limit resets." },
  "chat.secretary_ai_unopened_at": { ko: "{from} 사용 한도가 찼는데 지금은 {to:으로}도 답할 수 없어요. 조금 뒤에 다시 시도하고, {at}에 {from} 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, and I can't answer with {to} right now either. I'll try again in a little while, and I'll continue when the {from} limit resets on {at}." },
  "chat.secretary_ai_unopened": { ko: "{from} 사용 한도가 찼는데 지금은 {to:으로}도 답할 수 없어요. 조금 뒤에 다시 시도하고, {from} 한도가 풀리면 이어서 답할게요.", en: "{from} reached its usage limit, and I can't answer with {to} right now either. I'll try again in a little while, and I'll continue when the {from} limit resets." },
  "chat.secretary_ai_relapsed_at": { ko: "{from} 사용 한도가 아직 풀리지 않아서 다시 {to:으로} 답할게요. {at}에 한도가 풀리면 {from:으로} 돌아가요.", en: "The {from} usage limit hasn't reset yet, so I'm answering with {to} again. I'll go back to {from} when it resets on {at}." },
  "chat.secretary_ai_relapsed": { ko: "{from} 사용 한도가 아직 풀리지 않아서 다시 {to:으로} 답할게요. 한도가 풀리면 {from:으로} 돌아가요.", en: "The {from} usage limit hasn't reset yet, so I'm answering with {to} again. I'll go back to {from} when it resets." },
  "chat.secretary_ai_drained_at": { ko: "{to} 사용 한도도 다 차서 여기서 멈출게요. {at}에 {from} 한도가 풀리면 이어서 답할게요.", en: "{to} reached its usage limit too, so I'll stop here. I'll continue when the {from} limit resets on {at}." },
  "chat.secretary_ai_drained": { ko: "{to} 사용 한도도 다 차서 여기서 멈출게요. {from} 한도가 풀리면 이어서 답할게요.", en: "{to} reached its usage limit too, so I'll stop here. I'll continue when the {from} limit resets." },
  "chat.secretary_ai_covered": { ko: "비서 터미널에 열린 창이 입력칸을 가리고 있어 다른 AI로 바꾸지 못했어요. 터미널에서 그 창을 닫아 주시면 바로 이어서 답할게요.", en: "A dialog in my terminal is covering the input box, so I couldn't switch to another AI. Close it in the terminal and I'll pick up right away." },
  "chat.secretary_ai_typed": { ko: "비서 터미널에 보내지 않은 글이 있어 그대로 두고, 다른 AI로 바꾸지 않았어요. 터미널에서 그 글을 보내거나 지워 주시면 바로 이어서 답할게요.", en: "There's unsent text in my terminal, so I left it alone and didn't switch to another AI. Send or clear it in the terminal and I'll pick up right away." },
  "chat.secretary_turn_failed": { ko: "비서가 답을 만들다 멈췄어요. 같은 말씀을 다시 보내 주시면 이어서 할게요", en: "The assistant stopped before finishing its reply. Send the same message again and it'll pick up from there." },
  "chat.secretary_model_refused": { ko: "비서가 쓰는 AI 모델을 지금 계정으로는 쓸 수 없어요. 팀 화면에서 비서의 모델이나 AI를 바꾸면 기다리던 말씀에 이어서 답할게요", en: "Your account can't use the AI model your assistant is set to. Change the assistant's model or AI in Team and it'll answer the message that's waiting." },
  // ---- 0.5.0 지금 계정이 쓸 수 없는 모델(server/model-refusal.ts). 바꿔 띄운 것은 같은 까닭마다 한 번만 알린다 ----
  "chat.model_replaced": { ko: "이 계정에서 쓸 수 없는 모델({model})이 설정에 있어 {use:으로} 시작했어요.", en: "The model in your settings ({model}) isn't available to this account, so {use} is being used instead." },
  // 설정이 아니라 IAMCEO 가 고른 기본(비서)일 때.
  "chat.model_replaced_own": { ko: "{model} 모델을 이 계정에서 쓸 수 없어 {use:으로} 시작했어요.", en: "{model} isn't available to this account, so {use} is being used instead." },
  "chat.model_replaced_default": { ko: "지금 설정된 기본 모델을 이 계정에서 쓸 수 없어 {use:으로} 시작했어요.", en: "The default model isn't available to this account, so {use} is being used instead." },
  "chat.model_replaced_cli": { ko: "{model} 모델을 이 계정에서 쓸 수 없어 AI의 기본 모델로 시작했어요.", en: "{model} isn't available to this account, so the AI's default model is being used instead." },
  "chat.model_refused_midway": { ko: "{name:이} 일하던 중에 쓰던 모델을 이 계정에서 더 쓸 수 없게 됐어요. 같은 일을 두 번 하지 않도록 거기서 멈췄어요. 이어서 하라고 말씀하시면 {use:으로} 이어서 할게요.", en: "{name}'s model became unavailable to this account partway through. The work was not repeated, so nothing is done twice. Say to continue and it'll pick up with {use}." },
  "chat.model_refused_chosen": { ko: "{name:이} 쓰는 {model} 모델을 이 계정에서는 쓸 수 없어 멈췄어요. 팀 화면에서 {name}의 모델을 {use:으로} 바꾸면 기다리던 일을 이어서 해요.", en: "{name} stopped because this account can't use {model}. Change {name}'s model to {use} in Team and the waiting work will continue." },
  "chat.model_refused_rank": { ko: "{name:이} 쓰는 {model} 모델을 이 계정에서는 쓸 수 없어 멈췄어요. 설정 › AI 모델에서 {use:으로} 바꾸면 기다리던 일을 이어서 해요.", en: "{name} stopped because this account can't use {model}. Change it to {use} in Settings › AI models and the waiting work will continue." },
  "chat.model_refused_stopped": { ko: "이 계정에서 쓸 수 있는 모델을 찾지 못해 {name:이} 멈췄어요. 팀 화면에서 {name}의 모델이나 AI를 바꾸면 기다리던 일을 이어서 해요.", en: "{name} stopped because no model that works with this account was found. Change {name}'s model or AI in Team and the waiting work will continue." },
  // ---- 0.4.0 비서 없던 때에서 옮겨 온 프로젝트의 첫 인사(server/secretary-adopt.ts): 세 줄이고 줄마다 형편에 맞는 코드를 고른다. waiting 은 결재가 없으면 빈 글이다 ----
  "chat.secretary_arrived": { ko: "{hello}\n{work}\n{past}", en: "{hello}\n{work}\n{past}" },
  "chat.secretary_arrived_hello": { ko: "안녕하세요, 이제부터 제가 말씀을 받을게요.", en: "Hi, I'll be taking your messages from now on." },
  "chat.secretary_arrived_again": { ko: "다시 인사드려요. 이제 모든 프로젝트에서 제가 말씀을 받아요.", en: "Hi again. I now take your messages in every project." },
  "chat.secretary_arrived_going": { ko: "하던 일은 그대로 이어지고 있어요.{waiting}", en: "Everything in progress is still going.{waiting}" },
  // 0.1.0 때 herdr 로 연 총괄. 지금 방식으로 스스로 옮기지 않는다(그 터미널이 살아 있을 수 있다).
  "chat.secretary_arrived_legacy": { ko: "PM은 예전 방식으로 열린 세션이라 새 일을 받지 못하고 있어요. 팀 화면에서 PM을 열고 '새 세션으로 이어가기'를 누르면 이어서 할게요.{waiting}", en: "The PM is still in a session opened the old way and can't take new work. Open the PM in Team and press 'Continue in a new session' and I'll carry on.{waiting}" },
  // 실행을 꺼 둔 프로젝트. 이어지는 일이 없고 비서도 시작한 뒤에 답한다.
  "chat.secretary_arrived_stopped": { ko: "지금은 실행이 꺼져 있어요. 팀 화면에서 시작하면 제가 답할게요.{waiting}", en: "This project is stopped right now. Press Start in Team and I'll be able to answer.{waiting}" },
  "chat.secretary_arrived_kept": { ko: "보관해 두신 내용은 모두 그대로예요.{waiting}", en: "Everything you archived is just as you left it.{waiting}" },
  "chat.secretary_arrived_decision": { ko: " 답을 기다리는 결재가 {count}건 있어요.", en: " {count} decision is waiting for you." },
  "chat.secretary_arrived_decisions": { ko: " 답을 기다리는 결재가 {count}건 있어요.", en: " {count} decisions are waiting for you." },
  "chat.secretary_arrived_lead": { ko: "총괄과 나눈 대화는 이 메시지 위에 그대로 있어요. 총괄은 이제 PM으로 일을 나눠요.", en: "Your earlier chat with the lead is right above this. The lead is now the PM and hands out the work." },
  "chat.secretary_arrived_no_lead": { ko: "앞서 나눈 대화는 이 메시지 위에 그대로 있어요.", en: "Your earlier chat is right above this." },
  // 0.3.1(R4): 대표가 비서가 대표 말로 답한 결재를 앱에서 '다르게 답하기'로 바꿨다(대표 대화의 시스템 글). before·after 는 고른 선택지 이름(메모만이면 '메모').
  "chat.decision_reanswered": { ko: "대표님이 '{title}' 결재 응답을 바꿨습니다: {before} → {after}", en: "You changed the answer to '{title}': {before} → {after}" },
  // 0.4.0(server/decision-retire.ts): 끝난 결재의 답을 더는 따르지 않기로 했거나 다시 따르기로 했다. 코드 되돌리기와 헷갈리지 않게 무엇이 그대로인지 적는다.
  "chat.decision_retired": { ko: "'{title}' 결재의 답을 이제 따르지 않아요. 기록은 남고, 이미 끝난 일과 코드는 그대로예요.", en: "You're no longer following the answer to '{title}'. It stays on record, and finished work and code aren't changed." },
  // 그 답과 이어진 결정 기록이 아직 살아 있다.
  "chat.decision_retired_kept": { ko: "'{title}' 결재의 답을 이제 따르지 않아요. 기록은 남고, 이미 끝난 일과 코드는 그대로예요. 이 답과 이어진 결정 기록 {count}개는 계속 따라요. 그것도 따르지 않게 하려면 결정 기록에서 바꿔 주세요.", en: "You're no longer following the answer to '{title}'. It stays on record, and finished work and code aren't changed. Decisions linked to it that you still follow: {count}. You can stop following those in the decision record." },
  "chat.decision_unretired": { ko: "'{title}' 결재의 답을 다시 따라요.", en: "You're following the answer to '{title}' again." },
  "chat.api_resume_failed": { ko: "인터넷 연결 복구 후 {name}의 작업 재개가 3회 실패했습니다. 터미널을 확인해 주세요.", en: "{name} failed to continue 3 times after the internet connection came back. Check the terminal." },
  "chat.api_outage": { ko: "인터넷 연결이 불안정해 팀원 {count}명이 멈췄습니다. 연결이 돌아오면 자동으로 이어갑니다.", en: "The internet connection is unstable, so some members stopped ({count}). They continue automatically when it is back." },
  "chat.api_recovered": { ko: "인터넷 연결이 돌아와 팀원 {count}명이 이어서 일합니다.", en: "The internet connection is back, and the members that stopped are working again ({count})." },
  // 0.5.0(network-guard.ts): Wi-Fi 를 껐다 켜서 되살렸다. {from} 은 나빠진 때, {to} 는 다시 연결한 때.
  "chat.wifi_reconnected": { ko: "Wi-Fi 연결이 {from}부터 불안정해서 {to}에 Wi-Fi를 껐다 켜 다시 연결했습니다. 멈췄던 일은 이어서 합니다.", en: "Wi-Fi had been unstable since {from}, so it was turned off and on again at {to}. Work that stopped is continuing." },
  "chat.wifi_reconnect_failed": { ko: "Wi-Fi 연결이 {from}부터 불안정한데 Wi-Fi를 껐다 켜지 못했습니다. Mac에서 직접 껐다 켜 주세요. ({error})", en: "Wi-Fi has been unstable since {from}, but it couldn't be turned off and on. Do it on the Mac yourself. ({error})" },
  // 0.5.0: AI 회사 서버의 장애(529·5xx). 인터넷 끊김과 나눈다.
  "chat.provider_outage": { ko: "지금 {cli} 서버에 장애가 있거나 사용자가 몰려 팀원이 멈췄습니다. 이 Mac의 인터넷 문제는 아닙니다. 1분 뒤부터 간격을 늘려 가며 될 때까지 자동으로 다시 시도합니다.", en: "{cli}'s servers are down or overloaded right now, so members stopped. This isn't a problem with this Mac's internet. IAMCEO tries again after 1 minute, then at longer intervals until it works." },
  "chat.provider_recovered": { ko: "{cli} 서버가 다시 응답해 팀원들이 이어서 일합니다.", en: "{cli}'s servers are responding again, and the members that stopped are working again." },
  // 0.2.7(D2-4·D4-2): 재시작(Mac·실행 엔진)으로 꺼진 팀원을 서버가 다시 연 한 묶음의 요약. 팀원마다 '오류' 알림을 보내던 것을 대신한다.
  "chat.restart_reopened_summary": { ko: "Mac이나 실행 엔진이 다시 시작되어 종료됐던 팀원 {count}명의 세션을 다시 열었습니다.", en: "The Mac or the engine restarted. Closed sessions reopened: {count}." },
  "chat.restart_reopen_failed_summary": { ko: "Mac이나 실행 엔진이 다시 시작되어 종료됐던 팀원 {total}명 가운데 {opened}명의 세션을 다시 열었습니다. 다시 열지 못한 팀원: {names}. 팀 화면에서 깨워 주세요.", en: "The Mac or the engine restarted; closed sessions reopened: {opened} of {total}. Couldn't reopen: {names}. Wake them in Team." },
  // 실행이 끊긴 까닭(chat.run_interrupted 의 why)
  "why.restart_session_off": { ko: "Mac이나 실행 엔진이 다시 시작되어 세션이 꺼졌습니다", en: "the Mac or the engine restarted and the session closed" },
  "why.session_vanished": { ko: "종료 근거 없이 세션이 사라졌습니다", en: "the session disappeared without a recorded exit" },
  "why.restart_cut": { ko: "Mac이나 실행 엔진이 다시 시작되어 끊겼습니다", en: "cut off because the Mac or the engine restarted" },
  "why.restart_cut_reopen_failed": { ko: "Mac이나 실행 엔진이 다시 시작되어 끊겼습니다. 세션을 다시 열지 못했습니다", en: "cut off because the Mac or the engine restarted. The session couldn't be reopened" },
  "why.usage_model_new_session": { ko: "사용 한도로 멈췄습니다. 모델을 {model:으로} 바꿨지만 이어 열 세션 기록이 없어 새 세션으로 엽니다", en: "stopped at the usage limit. Switched to {model}, but there is no session record to continue, so it opens a new session" },
  "why.usage_account_new_session": { ko: "사용 한도로 멈췄습니다. 다른 계정으로 로그인했지만 이어 열 세션 기록이 없어 새 세션으로 엽니다", en: "stopped at the usage limit. Signed in with another account, but there is no session record to continue, so it opens a new session" },
  "why.login_new_session": { ko: "로그인 오류로 멈췄습니다. 다시 로그인했지만 이어 열 세션 기록이 없어 새 세션으로 엽니다", en: "stopped by a sign-in error. Signed in again, but there is no session record to continue, so it opens a new session" },
  // 0.2.10: 이어 연 줄 알았던 Gemini(Antigravity CLI) 대화가 실제로는 새 대화였다(재시작 이어가기로 처리했던 실행을 중단으로 다시 알린다).
  "why.gemini_resume_lost": { ko: "이전 대화를 이어 열지 못해 새 대화로 열렸습니다(앞 대화의 맥락 없음)", en: "the previous conversation couldn't be reopened, so a new one was opened (the earlier context is gone)" },
  // 실행 중단의 까닭(endExecution 의 사유). journal 에는 한국어 문장 그대로 남는다.
  "why.input_unstarted": { ko: "넣은 글이 시작되지 않은 채 멈춰 있어 '중단'으로 닫았습니다", en: "the text that was typed never started a turn, so Interrupt closed it" },
  "why.slept": { ko: "팀원을 잠재워 실행을 종료했습니다", en: "the staff member was put to sleep, which ended the run" },
  "why.closed": { ko: "팀원을 닫아 실행을 종료했습니다", en: "the staff member was closed, which ended the run" },
  "why.settings_changed": { ko: "세션 설정을 변경했습니다", en: "the session settings changed" },
  "why.fresh_session": { ko: "명시적 새 세션으로 전환했습니다", en: "switched to a new session on request" },
  "why.terminal_absent": { ko: "소유 터미널의 부재를 확인했습니다", en: "its terminal was confirmed gone" },
  "why.terminal_absent_rejoin": { ko: "재결합 조회에서 소유 터미널의 부재를 확인했습니다", en: "a reconnect check confirmed its terminal was gone" },
  "why.terminal_ended": { ko: "소유 터미널이 종료되었습니다", en: "its terminal ended" },
  "why.terminal_ended_or_gone": { ko: "소유 터미널이 종료되거나 사라졌습니다", en: "its terminal ended or disappeared" },
  "why.delivery_failed": { ko: "전달 실패", en: "delivery failed" },
  "why.usage_cli_new_session": { ko: "사용 한도로 멈췄습니다. CLI를 {cli:으로} 바꿔 새 세션으로 엽니다(이전 CLI의 대화는 이어지지 않습니다)", en: "stopped at the usage limit. Switched the CLI to {cli} and opens a new session (the previous CLI's conversation does not carry over)" },

  // ---- 팀장 활동 줄 ----
  "word.error": { ko: "오류", en: "Error" },
  "why.compact_stopped": { ko: "대표가 압축을 중단했습니다", en: "you stopped the compaction" },
  "why.compact_ended": { ko: "AI 도구가 압축이 끝났거나 실패했다고 알렸습니다", en: "the AI tool reported that compaction ended or failed" },
  "activity.approval_chosen": { ko: "대표가 승인 창에서 {n}번 '{label}' 을 골랐습니다 · {summary}", en: "You chose {n}. '{label}' at the approval prompt · {summary}" },
  "activity.compact_wait_released": { ko: "사용자 확인으로 압축 대기를 해제했습니다", en: "The wait for compaction was cleared after you confirmed it" },
  "activity.turn_end": { ko: "턴 끝", en: "Turn ended" },
  "activity.start_cancelled": { ko: "세션 기동 결과를 확인하지 못했고 터미널이 생기지 않아 기동을 취소했습니다. 필요하면 다시 깨웁니다", en: "Couldn't confirm the session start and no terminal appeared, so the start was canceled. It is woken again when needed" },
  "activity.reopen_live_stop": { ko: "세션을 다시 열려던 작업이 끊겨 있었습니다. 터미널이 그대로 살아 있어 그 작업을 닫았습니다. 바꾸려던 설정이나 새 세션은 적용되지 않았으니 다시 해 주세요", en: "An attempt to reopen the session had been cut off. The terminal is still running, so that attempt was closed. The settings change or new session was not applied; please do it again" },
  "activity.reopen_gone_stop": { ko: "세션을 다시 열려던 작업이 끊겨 있었습니다. 터미널이 끝난 것을 확인해 그 작업을 닫았습니다. 바꾸려던 설정이나 새 세션이 적용되지 않았으면 다시 해 주세요", en: "An attempt to reopen the session had been cut off. The terminal was confirmed closed, so that attempt was closed. If the settings change or new session was not applied, please do it again" },
  "activity.parallel_released": { ko: "병렬 설정을 받은 터미널이 끝나 그 설정의 확인 대기를 풀었습니다. 밀린 전달을 이어 갑니다", en: "The terminal that received the parallel setting closed, so the wait for its confirmation was released. Pending deliveries continue" },
  "activity.lease_released": { ko: "직접 조작하던 터미널이 끝나 그 조작권을 거뒀습니다. 밀린 전달을 이어 갑니다", en: "The terminal under direct control closed, so control was released. Pending deliveries continue" },
  "activity.restart_exit": { ko: "Mac이나 실행 엔진이 다시 시작되어 세션이 꺼졌습니다. 말을 걸거나 깨우면 하던 대화를 이어서 엽니다", en: "The Mac or the engine restarted and the session closed. Message it or wake it to reopen the same conversation" },
  "activity.exit": { ko: "초기/실행 종료: {reason} (exit_code={code})", en: "Session ended: {reason} (exit code {code})" },
  "activity.decision_closed_by_answer": { ko: "결재 #{id}를 대표 답 #{answer}에 따라 닫았습니다: {issue}", en: "Closed decision #{id} based on your answer #{answer}: {issue}" },
  "activity.decision_closed_by_answer_group": { ko: "결재 #{id}를 대표 답 #{answer}에 따라 닫았습니다 (같은 그룹)", en: "Closed decision #{id} based on your answer #{answer} (same group)" },
  "activity.idle_slept": { ko: "{hours}시간 넘게 쉬어 잠재웠습니다. 일을 맡기면 대화를 이어서 엽니다", en: "Put to sleep after being idle for over {hours} hours. It reopens when you give it work" },
  "activity.restart_reopened": { ko: "Mac이나 실행 엔진이 다시 시작되어 꺼졌던 세션을 이어서 열었습니다", en: "The Mac or the engine restarted; the session that closed was reopened to continue" },
  // 0.2.10: Gemini(Antigravity CLI)는 이어 열 대화를 열지 못하면 오류 없이 새 대화를 연다. 대화 id 가 바뀐 것으로 안다.
  "activity.gemini_auto_fallback": { ko: "Antigravity CLI가 이번 실행에서 auto 모드로 뜨지 않았습니다. 쉬는 때에 같은 대화를 auto 대신의 모드(파일 고치기·샌드박스 안 명령만 자동 승인)로 다시 엽니다", en: "Antigravity CLI didn't start in auto mode this time. When idle, the same conversation reopens in a mode that stands in for auto (only file edits and sandboxed commands are approved automatically)" },
  "activity.gemini_resume_lost": { ko: "이전 대화를 이어 열지 못해 새 대화로 열렸습니다. 앞 대화의 맥락은 없습니다", en: "Couldn't reopen the previous conversation, so a new one was opened. The earlier context is gone" },
  "activity.gemini_conversation_changed": { ko: "대화가 새로 열렸습니다. 앞 대화의 맥락은 이어지지 않습니다", en: "A new conversation was opened. The earlier context doesn't carry over" },
  "activity.missing_report_final": { ko: "결과 보고 누락: 보완 요청 뒤에도 결과가 남지 않았습니다", en: "Missing result report: no result even after it was asked for" },
  "activity.missing_report_requested": { ko: "필수 보고가 없어 보고 보완을 요청했습니다", en: "The required report was missing, so it was asked for" },
  "activity.late_receipt": { ko: "늦게 도착한 수신 확인으로 전달을 확정했습니다", en: "A late confirmation showed the delivery was received" },
  "activity.late_not_written": { ko: "늦게 도착한 결과로 넣지 못한 것을 확인했습니다. 다시 보냅니다", en: "A late result showed it was not entered. Sending again" },
  "activity.pump_stuck": { ko: "전달 처리가 {seconds}초째 끝나지 않았습니다(대기 단계: {stage}). 자동으로 다시 넣거나 중단하지 않습니다", en: "Delivery processing has not finished for {seconds} s (waiting at: {stage}). IAMCEO won't resend it or interrupt anything automatically" },
  "activity.overrides_reset": { ko: "CLI 변경으로 지원하지 않는 {fields} 지정을 비우고 직급 기본값으로 되돌렸습니다", en: "The CLI change cleared the unsupported {fields} setting and went back to the role default" },
  "activity.settings_held_session": { ko: "설정 적용 보류: 같은 대화의 세션 ID를 확인하지 못했습니다. 다음 자연 기동 때 적용합니다", en: "Settings change on hold: couldn't confirm the session ID of the same conversation. It will be applied the next time the session starts" },
  "activity.usage_reopen_model_continue": { ko: "사용 한도로 멈춘 세션의 모델을 {model:으로} 바꿔 같은 대화를 이어 엽니다", en: "Switching the session stopped at the usage limit to {model} and reopening the same conversation" },
  "activity.usage_reopen_model_new": { ko: "사용 한도로 멈춘 세션의 모델을 {model:으로} 바꿔 새 세션으로 엽니다", en: "Switching the session stopped at the usage limit to {model} and opening a new session" },
  "activity.usage_reopen_cli_continue": { ko: "사용 한도로 멈춘 세션의 CLI를 {cli:으로} 바꿔 같은 대화를 이어 엽니다", en: "Switching the session stopped at the usage limit to the {cli} CLI and reopening the same conversation" },
  "activity.usage_reopen_cli_new": { ko: "사용 한도로 멈춘 세션의 CLI를 {cli:으로} 바꿔 새 세션으로 엽니다", en: "Switching the session stopped at the usage limit to the {cli} CLI and opening a new session" },
  "activity.usage_reopen_account_continue": { ko: "사용 한도로 멈춘 세션을 새로 로그인한 계정으로 같은 대화를 이어 엽니다", en: "Reopening the session stopped at the usage limit in the same conversation with the newly signed-in account" },
  "activity.usage_reopen_account_new": { ko: "사용 한도로 멈춘 세션을 새로 로그인한 계정으로 새 세션으로 엽니다", en: "Opening a new session with the newly signed-in account for the session stopped at the usage limit" },
  "activity.login_reopen_continue": { ko: "다시 로그인해 로그인 오류로 멈춘 세션을 같은 대화로 이어 엽니다", en: "Signed in again; reopening the session stopped by the sign-in error in the same conversation" },
  "activity.login_reopen_new": { ko: "다시 로그인해 로그인 오류로 멈춘 세션을 새 세션으로 엽니다", en: "Signed in again; opening a new session for the session stopped by the sign-in error" },
  "activity.account_reopen": { ko: "CLI 계정이 바뀌어(대표가 다른 계정으로 로그인) 같은 대화를 새 계정으로 이어 열었습니다", en: "The CLI account changed (you signed in with another account), so the same conversation was reopened with the new account" },
  // 0.2.11: 대표가 앱에서 CLI 를 새 판으로 올린 뒤 쉬는 때에 같은 대화를 새 판으로 다시 열었다(Orchestrator.cliUpdated). 출시 앱은 이 코드를 몰라 받은 문장(보고 언어)을 그대로 보인다.
  "activity.cli_update_reopen": { ko: "CLI를 새 판으로 업데이트해 같은 대화를 새 판으로 이어 열었습니다", en: "The CLI was updated, so the same conversation was reopened with the new version" },
  "activity.orphan_compact_own": { ko: "압축을 받은 터미널이 끝나 그 압축을 닫았습니다. 밀린 전달을 이어 갑니다", en: "The terminal running the compaction closed, so the compaction was marked as ended. Pending deliveries continue" },
  "activity.orphan_compact_left": { ko: "넣지 못한 압축이 확인 대기로 남아 있어 닫았습니다. 밀린 전달을 이어 갑니다", en: "A compaction that was never entered was left waiting for confirmation, so it was closed. Pending deliveries continue" },
  "activity.stale_turn_cleared": { ko: "끝난 턴의 표시가 남아 전달이 멈춰 있었습니다. 표시를 지우고 다시 보냅니다", en: "A finished turn was still marked as running and held up delivery. Cleared the mark and sending again" },
  "activity.waiting_notices_tidied": { ko: "대기 중이던 지난 알림 {count}건을 반영하지 않고 정리했습니다", en: "Left out {count} waiting notice(s) that were out of date" },
  "activity.source_changed": { ko: "원본이 바뀐 전달을 보내지 않고 거뒀습니다 ({id})", en: "Withdrew a delivery whose original changed instead of sending it ({id})" },
  "activity.parallel_on": { ko: "병렬 켬", en: "Parallel on" },
  "activity.parallel_off": { ko: "병렬 끔", en: "Parallel off" },
  "activity.parallel_failed": { ko: "병렬 설정 실패: {detail}", en: "Couldn't change the parallel setting: {detail}" },
  "activity.compact_start": { ko: "압축 시작 (문맥 {pct})", en: "Compaction started (context {pct})" },
  "activity.compact_done": { ko: "압축 완료", en: "Compaction done" },
  "activity.compact_unconfirmed": { ko: "압축 완료를 확인할 수 없어 후속 자동 입력을 보류합니다", en: "Couldn't confirm the compaction finished, so further automatic input is on hold" },
  "activity.compact_uncertain": { ko: "압축 응답을 확인할 수 없어 자동 재전송을 중지했습니다", en: "Couldn't confirm the compaction response, so automatic resending stopped" },
  // 0.2.7 묶음 1(점검 D5-1): 대표 원문을 실은 급한 지시로 하던 턴을 멈춤('하던 턴 멈추고 넣기').
  // 0.2.7 배포 전 확인(문제 3): 대표가 보는 활동 줄에 내부 번호(#dl_…)를 싣지 않는다.
  "activity.urgent_interrupt": { ko: "대표의 급한 지시를 넣으려고 하던 턴을 멈췄습니다", en: "Stopped the current turn to put in your urgent instruction" },
  // 0.3.1(C5): 비서가 대표에게 보낸 글에서 서버가 내부 번호(#msg_·rq_·d_·dl_·r_·f_)를 지웠다(비서 활동 줄, 지침 개선에 쓴다).
  "activity.internal_ids_removed": { ko: "대표에게 보낸 글에서 내부 번호 {count}개를 지웠습니다", en: "Internal IDs removed from a message to you: {count}" },
  // 0.3.1(C2·C3·C4·T11): 비서 대화의 서버 동작(비서 활동 줄).
  "activity.secretary_news_restart": { ko: "소식만 받은 턴에 대표 글이 와서 그 턴을 멈추고 대표 글과 소식을 한 번에 다시 넣었습니다", en: "Your message arrived during a news-only turn, so that turn was stopped and your message went in together with the news" },
  // 0.3.1(재실측 문제 8·14): 답하기 전의 대표 글 턴·준비 턴을 새 대표 글로 멈췄다.
  "activity.secretary_owner_restart": { ko: "답하기 전에 대표가 이어 쓴 글이 와서 그 턴을 멈추고 앞 글과 새 글을 한 번에 다시 넣었습니다", en: "You added a message before the reply, so that turn was stopped and your earlier and new messages went in together" },
  "activity.secretary_prep_stop": { ko: "준비 턴 도중 대표 글이 와서 준비 턴을 멈추고 대표 글을 넣었습니다", en: "Your message arrived during the warm-up turn, so the warm-up was stopped and your message went in" },
  "activity.secretary_tail_cut": { ko: "대표에게 이미 답한 턴의 꼬리를 멈추고 기다리던 글을 넣었습니다", en: "Stopped the tail of a turn that had already answered you and put in the waiting messages" },
  "activity.secretary_tail_end": { ko: "대표에게 이미 답한 턴의 마무리를 기다리지 않고 멈췄습니다", en: "Stopped the wrap-up of a turn that had already answered you" },
  "activity.secretary_default_model_refused": { ko: "비서 기본 모델({model})로 띄운 Gemini 가 곧바로 끝나 CLI 기본 모델로 다시 띄웁니다(모델 목록을 받으면 다시 그 모델로 엽니다)", en: "Gemini exited right after starting with the assistant default model ({model}), so it will start again with the CLI default model (it goes back to that model once the model list arrives)" },
  "activity.news_already_told": { ko: "비서가 이미 대표에게 전한 소식 {count}건을 다시 넣지 않았습니다", en: "News skipped because the assistant had already told you: {count}" },
  "activity.news_reopened_skipped": { ko: "다시 연 요청의 지난 '끝' 소식 {count}건은 비서에게 넣지 않았습니다(추가한 일을 하는 중)", en: "Outdated 'done' updates for a reopened request, not passed to the assistant: {count} (the added work is still in progress)" },
  "activity.news_closed_decision_skipped": { ko: "그 사이 닫힌 결재 소식 {count}건은 비서에게 넣지 않았습니다", en: "Left out {count} news item(s) about decisions that were closed in the meantime" },
  "activity.secretary_turn_error": { ko: "비서 턴 오류: {error}", en: "Assistant turn error: {error}" },
  "activity.secretary_switch_returned": { ko: "비서가 다시 {to:으로} 답합니다", en: "The assistant is answering with {to} again" },
  "activity.secretary_switch_reverted": { ko: "{to:이} 실행되지 않아 비서를 {from:으로} 되돌렸습니다", en: "{to} didn't start, so the assistant went back to {from}" },
  "activity.secretary_cut_resumed": { ko: "비서 턴이 답을 마치기 전에 끊겨, 하던 말을 이어서 넣었습니다", en: "The assistant's turn was cut off before it finished, so the same conversation was picked up again" },
  "activity.secretary_turn_retry": { ko: "비서 턴이 답하기 전에 오류로 끝나 같은 글을 한 번 다시 넣었습니다", en: "The assistant's turn ended with an error before answering, so the same messages went in once more" },
  "activity.secretary_monologue": { ko: "비서의 턴 끝 글이 대표에게 하는 말이 아니라 남기지 않았습니다: {text}", en: "The assistant's final text wasn't addressed to you, so it wasn't posted: {text}" },
  "activity.secretary_final_dropped": { ko: "비서가 이 턴에 이미 대표에게 답해 턴 끝 글은 남기지 않았습니다: {text}", en: "The assistant had already answered you in this turn, so its final text wasn't posted: {text}" },
  "activity.urgent_interrupt_failed": { ko: "대표의 급한 지시를 넣으려고 하던 턴을 멈추려 했지만 멈추지 못했습니다. 그 턴이 끝나면 들어갑니다 ({detail})", en: "Tried to stop the current turn for your urgent instruction but couldn't. It goes in when that turn ends ({detail})" },
  "activity.urgent_interrupt_unconfirmed": { ko: "대표의 급한 지시를 넣으려고 하던 턴에 멈춤 키를 보냈지만 바로 멈춘 것은 확인하지 못했습니다. 멈추거나 그 턴이 끝나면 들어갑니다 ({detail})", en: "Sent the stop key to the current turn for your urgent instruction but couldn't confirm it stopped right away. It goes in when the turn stops or ends ({detail})" },
  // 0.2.7 배포 전 확인(real-cli P1): Codex 의 턴은 멈췄지만 실행하던 셸 명령이 백그라운드 터미널로 계속 돈다. IAMCEO 는 그 명령을 끄지 않는다.
  "activity.urgent_interrupt_background": { ko: "대표의 급한 지시를 넣으려고 하던 턴을 멈췄지만, 실행하던 명령(백그라운드 터미널 {count}개)이 계속 돌고 있습니다. 그 명령이 끝나거나 터미널에서 /stop 으로 닫아야 급한 지시가 들어갑니다. IAMCEO는 그 명령을 끄지 않습니다", en: "Stopped the current turn for your urgent instruction, but the command it was running keeps going in background terminals ({count}). The urgent instruction goes in when that command ends or you close it with /stop in the terminal. IAMCEO doesn't stop it" },
  "activity.compact_failed_engine": { ko: "압축 실패: 실행 엔진이 제때 답하지 않아 압축을 시작하지 못했습니다. 기다리던 전달을 먼저 보냅니다", en: "Compaction failed: the engine didn't answer in time, so compaction couldn't start. Waiting deliveries go first" },
  "activity.compact_failed_busy": { ko: "압축 실패: 입력칸의 글이나 CLI 화면 때문에 압축을 시작하지 못했습니다. 기다리던 전달을 먼저 보냅니다", en: "Compaction failed: text in the input box or the CLI screen kept it from starting. Waiting deliveries go first" },
  "activity.compact_failed": { ko: "압축 실패: {detail}", en: "Compaction failed: {detail}" },
  // 0.2.7 배포 전 확인(real-cli P3): Claude 의 도는 압축을 '중단'하면 Claude 가 끊긴 /compact 명령을 입력칸에 되돌려 전달이 막혔다.
  // IAMCEO 가 넣은 그 명령과 글자까지 같을 때만 지운다(대표가 쓴 글은 지우지 않는다). 같다고 확인하지 못하면 지우지 않고 안내만 남긴다.
  "activity.compact_draft_cleared": { ko: "압축을 멈춘 뒤 입력칸에 되살아난 IAMCEO의 압축 명령을 지웠습니다(IAMCEO가 넣은 글과 글자까지 같을 때만 지웁니다). 기다리던 전달을 이어 넣습니다", en: "After the compaction was stopped, the compaction command IAMCEO had typed came back in the input box, so it was cleared (only text identical to what IAMCEO typed is cleared). Waiting deliveries continue" },
  "activity.compact_draft_left": { ko: "압축을 멈춘 뒤 입력칸에 글이 남아 있어 전달을 기다립니다. IAMCEO가 넣은 압축 명령이 되살아난 것이면 터미널에서 지워 주세요(대표가 쓴 글일 수 있어 IAMCEO는 지우지 않습니다)", en: "Text was left in the input box after the compaction was stopped, so deliveries wait. If it is the compaction command IAMCEO typed, clear it in the terminal (IAMCEO doesn't clear it because it may be yours)" },
  // 0.3.1 4차 확인(새 문제 1): 서버가 생각 중인 Claude 의 턴을 멈추면 Claude 가 그 입력을 입력칸에 되살린다. IAMCEO 가 넣은 글과 같을 때만 지운다.
  "activity.stopped_draft_cleared": { ko: "멈춘 턴의 입력이 입력칸에 되살아나 지웠습니다(IAMCEO가 넣은 글과 같을 때만 지웁니다). 기다리던 전달을 이어 넣습니다", en: "The input of the stopped turn came back in the input box, so it was cleared (only text IAMCEO typed is cleared). Waiting deliveries continue" },
  // 0.2.7 배포 전 재확인(real-cli-3 곁 문제): Claude 가 압축할 대화가 적어 압축 명령을 'Not enough messages to compact.' 로 끝냈다. 막힘이 아니다.
  "activity.compact_nothing": { ko: "압축하지 않았습니다: 압축할 대화가 아직 적다고 Claude가 답했습니다. 기다리던 전달을 이어 넣습니다", en: "Not compacted: Claude said there isn't enough conversation to compact yet. Waiting deliveries continue" },
  // Gemini(Antigravity CLI): 서버가 넣은 자동 압축 뒤의 첫 측정도 기준 이상이면 그 세션에서는 자동 압축을 더 하지 않는다(일마다 되풀이 막기).
  "activity.gemini_auto_compact_off": { ko: "자동 압축 뒤에도 문맥이 {pct}로 기준 이상이라 이 세션에서는 자동 압축을 더 하지 않습니다. 필요하면 팀 화면에서 직접 압축하세요", en: "Context is still {pct}, above the threshold, after automatic compaction, so automatic compaction is off for this session. Compact it yourself from Team if needed" },
  "activity.trust_auto": { ko: "프로젝트를 만들 때 대표가 이 폴더를 신뢰한다고 답해, 폴더 신뢰 확인 창에서 '{label}' 을 골랐습니다 · {cwd}", en: "You said you trust this folder when creating the project, so '{label}' was chosen at the folder trust prompt · {cwd}" },
  "activity.tidy": { ko: "판 정리: {text}", en: "Board tidy-up: {text}" },
  // 0.2.13: 대표가 앱(프로젝트 설정의 '상시 규칙')에서 규칙을 뺐다. 총괄(본사는 본사 AI)의 활동에 남는다. where 는 언어별 값(iPhone 앱·Mac 앱·앱).
  "activity.rule_removed_by_owner": { ko: "대표가 {where}에서 상시 규칙 #{id} \"{text}\"를 뺐습니다", en: "You removed standing rule #{id} \"{text}\" in {where}" },
  // 0.3.1(R3): 비서 모드가 켜진 프로젝트에서 대표가 앱의 '결정 기록' 화면에서 더하고·고치고(대신하기)·뺐다. PM 의 활동에 남는다. 꺼진 프로젝트는 위 줄 그대로다.
  "activity.record_added_by_owner": { ko: "대표가 {where}에서 결정 기록 #{id} \"{text}\"를 남겼습니다", en: "You added record #{id} \"{text}\" in {where}" },
  "activity.record_replaced_by_owner": { ko: "대표가 {where}에서 결정 기록 #{old}를 고쳤습니다(새 기록 #{id}): \"{text}\"", en: "You revised record #{old} in {where} (new record #{id}): \"{text}\"" },
  "activity.record_removed_by_owner": { ko: "대표가 {where}에서 결정 기록 #{id} \"{text}\"를 뺐습니다", en: "You removed record #{id} \"{text}\" in {where}" },
  "activity.delivery_stalled": { ko: "전달이 진행되지 않고 있습니다. 다시 확인해 주세요", en: "Delivery is not moving. Please check it again" },
  "activity.delivery_corrected": { ko: "전달 기록에서 수신을 확인해 표시를 바로잡았습니다 ({id})", en: "The delivery record showed it was received, so the status was corrected ({id})" },
  "activity.submit_only": { ko: "입력칸의 지시를 다시 넣지 않고 제출합니다 ({id})", en: "Submitting the instruction already in the input box without entering it again ({id})" },
  "activity.resend_risk": { ko: "중복 위험 동의를 받아 지시를 재전송합니다 ({id})", en: "Resending the instruction with your consent to the duplicate risk ({id})" },
  "activity.resend_auto": { ko: "미전달을 확인해 같은 지시를 자동 재전송합니다 ({id})", en: "Confirmed it was not delivered; resending the same instruction automatically ({id})" },
  "activity.gone_resend_risk": { ko: "전달을 받던 터미널이 끝났습니다. 중복 위험 동의를 받아 다시 열린 세션에 다시 보냅니다 ({id})", en: "The terminal receiving the delivery closed. Sending again to the reopened session with your consent to the duplicate risk ({id})" },
  "activity.gone_resend": { ko: "전달을 받던 터미널이 끝났고 세션 기록에 받은 흔적이 없습니다. 다시 열린 세션에 다시 보냅니다 ({id})", en: "The terminal receiving the delivery closed and the session record shows no sign it was received. Sending again to the reopened session ({id})" },
  "activity.resize_unconfirmed": { ko: "경고: 2초 안에 터미널 크기 복원을 확인하지 못해 계속 진행합니다", en: "Warning: couldn't confirm the terminal size was restored within 2 seconds; continuing" },
  "activity.control_dropped": { ko: "터미널 연결이 끊겨 직접 조작을 자동으로 끝냈습니다", en: "The terminal connection dropped, so direct control ended automatically" },
  "activity.control_started": { ko: "대표가 터미널에서 직접 입력을 시작했습니다", en: "You started typing in the terminal directly" },
  "activity.control_ended": { ko: "대표가 터미널에서 직접 입력을 마쳤습니다", en: "You finished typing in the terminal directly" },
  "activity.tool_requested": { ko: "도구 승인 요청을 결재함에 올렸습니다 · {action}: {target}", en: "Posted a tool approval request to the Inbox · {action}: {target}" },
  "activity.tool_allowed": { ko: "대표가 결재함에서 도구 승인 요청을 허용했습니다 · {action}: {target}", en: "You allowed the tool approval request in the Inbox · {action}: {target}" },
  "activity.tool_denied": { ko: "대표가 결재함에서 도구 승인 요청을 거절했습니다 · {action}: {target}", en: "You denied the tool approval request in the Inbox · {action}: {target}" },
  "activity.tool_allowed_plain": { ko: "대표가 결재함에서 도구 승인 요청을 허용했습니다", en: "You allowed the tool approval request in the Inbox" },
  "activity.tool_denied_plain": { ko: "대표가 결재함에서 도구 승인 요청을 거절했습니다", en: "You denied the tool approval request in the Inbox" },
  "activity.screen_requested": { ko: "터미널의 확인 창을 결재함에 올렸습니다 · {action}: {target}", en: "Posted the terminal prompt to the Inbox · {action}: {target}" },
  "activity.screen_answered": { ko: "대표가 결재함에서 고른 답을 터미널에 눌렀습니다 · {choice}", en: "Pressed your Inbox answer in the terminal · {choice}" },
  "activity.screen_unclear": { ko: "대표가 결재함에서 고른 답을 터미널에 보냈지만 받아들여졌는지 확인하지 못했습니다. 다시 보내지 않습니다 · {choice}", en: "Sent your Inbox answer to the terminal, but couldn't confirm it was accepted. It won't be sent again · {choice}" },
  "activity.tool_card_closed": { ko: "도구 승인 카드를 닫았습니다 · {reason}", en: "Closed the tool approval card · {reason}" },
  // Codex 가 띄우고 남겨 둔 백그라운드 터미널: 그동안 실행 엔진은 일하는 중으로 알린다(CoreRunner.codexBackground, server/runner/codex-turn.ts).
  "activity.codex_background_left": { ko: "턴은 끝났습니다. Codex가 띄운 백그라운드 프로그램({count}개)이 아직 돌고 있어, 다음 전달은 그 프로그램이 끝날 때까지 기다립니다. IAMCEO는 그 프로그램을 끄지 않습니다. 터미널에서 /ps 로 보고 /stop 으로 닫을 수 있습니다", en: "The turn ended. Background programs that Codex started ({count}) are still running, so the next delivery waits until they finish. IAMCEO doesn't stop them. In the terminal, /ps lists them and /stop closes them" },
  // 0.2.7 배포 전 확인(real-cli P1): 중단(turn_aborted)으로 끝난 턴의 명령이 백그라운드 터미널로 남았다.
  "activity.codex_background_after_stop": { ko: "턴은 멈췄지만 실행하던 명령(백그라운드 터미널 {count}개)이 계속 돌고 있습니다. 그 명령이 끝나거나 터미널에서 /stop 으로 닫아야 다음 전달이 들어갑니다. IAMCEO는 그 명령을 끄지 않습니다(/ps 로 볼 수 있습니다)", en: "The turn stopped, but the command it was running keeps going in background terminals ({count}). The next delivery goes in when that command ends or you close it with /stop in the terminal. IAMCEO doesn't stop it (/ps lists it)" },
  "activity.codex_background_unverified": { ko: "Codex가 띄운 백그라운드 프로그램({count}개) 때문에 일하는 중으로 보입니다. 턴이 끝났는지 확인하지 못해 그대로 둡니다: {why}", en: "It shows as working because of background programs that Codex started ({count}). Couldn't confirm the turn ended, so it is left as is: {why}" },
  "why.codex_log_unbound": { ko: "Codex 세션 기록을 아직 이 팀장과 연결하지 못했습니다", en: "the Codex session record isn't linked to this staff member yet" },
  "why.codex_turn_unconfirmed": { ko: "Codex 세션 기록에서 이 턴이 끝났다는 기록을 찾지 못했습니다", en: "the Codex session record doesn't show that this turn finished" },
  "why.codex_log_unreadable": { ko: "Codex 세션 기록을 끝까지 읽지 못했습니다", en: "couldn't read the Codex session record to the end" },
  // Claude 가 자기 근거(세션 기록의 턴 끝·훅)로 끝낸 턴인데 실행 엔진은 working 을 알린다(CoreRunner.claudeQuiet, server/runner/claude-turn.ts).
  "activity.claude_background_left": { ko: "턴은 끝났습니다. Claude가 띄운 뒤 작업(워크플로·백그라운드 에이전트·셸 등)이 아직 돌고 있어 쉬는 중으로 둡니다. 그동안 온 전달은 바로 넣고, 잠재우기·CLI 바꾸기·설정 적용·문맥 압축은 그 작업이 끝난 뒤에 합니다. 작업이 끝나면 Claude가 그 알림을 받아 스스로 이어 갑니다", en: "The turn ended. Background work that Claude started (workflows, background agents, shells and so on) is still running, so it shows as idle. New deliveries go in right away; sleep, CLI switch, settings changes and context compaction wait until that work ends. When it ends, Claude gets notified and continues on its own" },
  "activity.start_retry": { ko: "띄운 뒤 60초 넘게 준비를 알리지 않아 같은 대화로 한 번 다시 열었습니다", en: "It hadn't reported ready for over 60 seconds after starting, so the same conversation was reopened once" },
  // 0.3.0 비서 모드: 모드를 껐는데 비서를 잠재우지 못했다(대표 글은 이미 총괄이 받는다). 팀 화면에서 잠재우면 된다.
  "activity.secretary_sleep_failed": { ko: "비서 모드를 껐지만 비서를 잠재우지 못했습니다: {error}. 대표 글은 이제 총괄이 받습니다. 팀 화면에서 잠재워 주세요", en: "Assistant mode is off, but the assistant couldn't be put to sleep: {error}. The lead now gets your messages. Put it to sleep from the Team screen" },
  "todo.disk_low.title": { ko: "메인 컴퓨터 저장 공간이 {free} 남았습니다", en: "Only {free} free on the server Mac" },
  "todo.disk_critical.title": { ko: "메인 컴퓨터 저장 공간이 {free}뿐입니다 · 곧 팀장들이 멈출 수 있습니다", en: "Only {free} free on the server Mac · staff may stop soon" },
  "todo.disk_low.detail": { ko: "저장 공간이 가득 차면 실행 엔진이 터미널 상태를 저장하지 못해 모든 팀장이 멈추고, 대화와 자료도 저장하지 못합니다. 시스템 설정 > 일반 > 저장 공간에서 큰 파일·캐시·안 쓰는 빌드 산출물을 지워 주세요. 남은 공간이 {recovered}를 넘으면 이 할 일은 자동으로 닫힙니다.", en: "When the disk fills up, the engine can't save terminal state, so every staff member stops, and messages and files can't be saved. Free up large files, caches and unused build output in System Settings > General > Storage. This to-do closes by itself once more than {recovered} is free." },
  "todo.engine_fault.title": { ko: "실행 엔진이 터미널 상태를 저장하지 못하고 있습니다", en: "The engine can't save terminal state" },
  "todo.engine_fault.detail": { ko: "팀장 상태를 읽거나 일을 넣지 못해 팀장들이 '상태 확인 불가'로 보입니다. 대개 저장 공간이 가득 찬 탓입니다(지금 남은 공간 {free}). 공간을 비운 뒤 Mac을 다시 시작하면 서버가 팀장 세션을 같은 대화로 다시 엽니다. 엔진 오류: {error}", en: "Staff status can't be read and work can't be sent, so staff show as 'status unknown'. This is usually a full disk ({free} free now). Free up space and restart the Mac; the server reopens the staff sessions with the same conversations. Engine error: {error}" },
  "todo.backup_failing.title": { ko: "메인 컴퓨터의 백업이 이틀 넘게 실패하고 있습니다", en: "Backups on the server Mac have been failing for over two days" },
  "todo.backup_failing.detail_space": { ko: "저장 공간이 모자라 백업하지 못하고 있습니다. 시스템 설정 > 일반 > 저장 공간에서 공간을 비워 주세요. 다시 성공하면 이 할 일은 자동으로 닫힙니다.", en: "There isn't enough free space to make a backup. Free up space in System Settings > General > Storage. This closes by itself once a backup succeeds." },
  "todo.backup_failing.detail_other": { ko: "원인: {cause}. 메인 컴퓨터의 ~/.iamceo/logs/server.err.log에서 [backup]이 적힌 줄을 확인해 주세요. 다시 성공하면 이 할 일은 자동으로 닫힙니다.", en: "Cause: {cause}. Check the lines marked [backup] in ~/.iamceo/logs/server.err.log on the server Mac. This closes by itself once a backup succeeds." },
  "todo.closed.disk_recovered": { ko: "저장 공간이 {free}로 돌아왔습니다", en: "Free space is back to {free}" },
  "todo.closed.disk_escalated": { ko: "남은 공간이 더 줄어 더 급한 할 일로 바꿨습니다", en: "Replaced with a more urgent to-do as free space dropped further" },
  "todo.login_needed.title": { ko: "{cli} 로그인이 필요합니다", en: "{cli} needs you to sign in" },
  "todo.login_needed.detail": { ko: "{count}명이 로그인을 기다리며 멈춰 있습니다: {names}. 설정 > AI 모델 > AI 계정에서 {cli}에 로그인하면 모두 같은 대화로 이어 가고, 이 할 일은 자동으로 닫힙니다.", en: "{count} waiting for you to sign in: {names}. Sign in to {cli} from Settings > AI models > AI accounts and they all pick up in the same conversation. This closes by itself." },
  "todo.closed.login_recovered": { ko: "로그인을 기다리는 사람이 더 없습니다", en: "No one is waiting for a sign-in anymore" },
  "todo.closed.backup_recovered": { ko: "백업이 다시 성공했습니다", en: "Backups are working again" },
  "todo.closed.engine_recovered": { ko: "실행 엔진이 다시 정상으로 답합니다", en: "The engine is answering normally again" },
  "activity.claude_login_required": { ko: "Claude 로그인(계정) 오류로 이 턴이 끝났습니다. 터미널에서 /login 으로 다시 로그인하세요. 다음 턴이 정상으로 돌 때까지 이 팀장에게 가는 전달은 보류합니다", en: "This turn ended with a Claude sign-in (account) error. Run /login in the terminal to sign in again. Deliveries to this staff member are held until the next turn runs normally" },
  "activity.claude_subscription_unavailable": { ko: "Claude 구독을 쓸 수 없어(대개 결제 연체) 이 턴이 끝났습니다. 결제를 확인하거나 터미널에서 /login 으로 다른 계정에 로그인하세요. 계정이 바뀌면 같은 대화로 다시 열어 이어 갑니다. 그때까지 이 팀장에게 가는 전달은 보류합니다", en: "This turn ended because the Claude subscription can't be used (usually a past-due payment). Check billing, or run /login in the terminal to sign in with another account. When the account changes, the same conversation reopens and continues. Deliveries to this staff member are held until then" },
  "activity.claude_idle_compacted": { ko: "쉬는 동안 Claude가 스스로 대화를 압축했습니다(턴이 아닙니다). 문맥 사용량은 압축 뒤 값으로 다시 잽니다", en: "Claude compacted the conversation on its own while idle (not a turn). Context usage is measured again after compaction" },

  // ---- 서버가 만드는 결재 카드 ----
  "card.work_folders.title": { ko: "오래된 작업 폴더와 기록 약 {size:을} 휴지통으로 옮길까요?", en: "Move about {size} of old work folders and records to the Trash?" },
  "card.work_folders": { ko: "{parts}\n\n고르기 전에는 아무것도 옮기지 않습니다. 옮기기 직전에 다시 확인해서 그사이 바뀐 것은 남깁니다. 저장 공간은 휴지통을 비워야 늘어납니다.\n일부만 옮기고 싶으면 메모로 적어 주세요. 그때는 서버가 옮기지 않고 팀에 전합니다.", en: "{parts}\n\nNothing moves until you choose. Everything is checked again right before moving, and anything that changed is left alone. Space is freed only after you empty the Trash.\nTo move only some of these, write a note. The server then moves nothing and passes the note to the team." },
  "card.work_folders.both": { ko: "{folders}\n\n{records}", en: "{folders}\n\n{records}" },
  "card.work_folders.folders": { ko: "**작업 폴더 {count}개, 약 {size}**\n팀장이 테스트하고 빌드하면서 만든 폴더입니다. 모두 14일 넘게 바뀌지 않았습니다. 앱 보관본(xcarchive·ipa·dSYM)이나 커밋·푸시하지 않은 작업이 있는 폴더는 뺐습니다.\n{list}", en: "**Work folders: {count}, about {size}**\nFolders the staff made while testing and building. None has changed for 14 days. Folders with app archives (xcarchive, ipa, dSYM) or uncommitted or unpushed work are left out.\n{list}" },
  "card.work_folders.line": { ko: "- {name} · {size} · 마지막 변경 {at}", en: "- {name} · {size} · last changed {at}" },
  "card.work_folders.line_handoff": { ko: "- {name} · {size} · 마지막 변경 {at} · 인계 파일 있음", en: "- {name} · {size} · last changed {at} · has a handoff file" },
  "card.work_folders.records": { ko: "**서브에이전트 기록 {count}개, 약 {size}**\n서브에이전트가 일한 과정을 적은 파일로, 30일 넘게 바뀌지 않은 것만 골랐습니다. 팀장과 나눈 대화와 결과물은 그대로 남습니다. 옮기면 중단된 워크플로를 이어서 실행할 수 없습니다.", en: "**Sub-agent records: {count}, about {size}**\nFiles that logged how sub-agents worked, unchanged for 30 days. Conversations with the staff and their results stay. Workflows that stopped back then can no longer be resumed." },
  // 0.4.0(S13): 보내지 않은 첨부, 팀 기억에서 가리키는 폴더.
  "card.work_folders.line_memory": { ko: "- {name} · {size} · 마지막 변경 {at} · 팀 기억에 언급됨", en: "- {name} · {size} · last changed {at} · mentioned in team memory" },
  "card.work_folders.with_unsent": { ko: "{parts}\n\n**보내지 않은 첨부 {count}개, 약 {size}**\n올려 두고 어디에도 보내지 않은 파일로, 30일 넘은 것만 골랐습니다. '모두 휴지통으로'를 고를 때만 옮깁니다. 앱에 쓰다 만 글이 있으면 그 글의 첨부는 다시 올려야 합니다.", en: "{parts}\n\n**Unsent attachments: {count}, about {size}**\nFiles uploaded more than 30 days ago but never sent. They move only if you choose “Move everything to the Trash”. If an unfinished draft uses one, you'll need to upload it again." },
  "card.work_folders.option_everything": { ko: "모두 휴지통으로", en: "Move everything to the Trash" },
  "card.work_folders.option_everything_desc": { ko: "보내지 않은 첨부까지 위에 적은 것을 모두 옮깁니다", en: "Moves everything listed above, including the unsent attachments" },
  "chat.work_folders_moved_unsent": { ko: "휴지통으로 옮겼습니다: 작업 폴더 {folders}개, 서브에이전트 기록 {files}개, 보내지 않은 첨부 {unsent}개(약 {size}). 휴지통을 비우면 저장 공간이 늘어납니다", en: "Moved to the Trash (work folders: {folders}, sub-agent records: {files}, unsent attachments: {unsent}, about {size}). Empty the Trash to free the space" },
  "chat.work_folders_moved_unsent_some": { ko: "휴지통으로 옮겼습니다: 작업 폴더 {folders}개, 서브에이전트 기록 {files}개, 보내지 않은 첨부 {unsent}개(약 {size}). 그사이 바뀌었거나 옮기지 못한 {left}개는 남겨 두었습니다. 휴지통을 비우면 저장 공간이 늘어납니다", en: "Moved to the Trash (work folders: {folders}, sub-agent records: {files}, unsent attachments: {unsent}, about {size}). Left alone because they changed or couldn't be moved: {left}. Empty the Trash to free the space" },
  "card.work_folders.option_all": { ko: "모두 휴지통으로", en: "Move both to the Trash" },
  "card.work_folders.option_all_desc": { ko: "작업 폴더와 서브에이전트 기록을 모두 옮깁니다", en: "Moves the work folders and the sub-agent records" },
  "card.work_folders.option_folders": { ko: "작업 폴더만 휴지통으로", en: "Move the work folders only" },
  "card.work_folders.option_folders_desc": { ko: "위 목록의 작업 폴더를 옮깁니다", en: "Moves the work folders listed above" },
  "card.work_folders.option_records": { ko: "서브에이전트 기록만 휴지통으로", en: "Move the sub-agent records only" },
  "card.work_folders.option_records_desc": { ko: "30일 넘은 서브에이전트 기록을 옮깁니다", en: "Moves sub-agent records older than 30 days" },
  "card.work_folders.option_keep": { ko: "그대로 두기", en: "Keep everything" },
  "card.work_folders.option_keep_desc": { ko: "아무것도 옮기지 않고 30일 동안 다시 묻지 않습니다", en: "Moves nothing and doesn't ask about these again for 30 days" },
  "chat.work_folders_moved": { ko: "휴지통으로 옮겼습니다: 작업 폴더 {folders}개, 서브에이전트 기록 {files}개(약 {size}). 휴지통을 비우면 저장 공간이 늘어납니다", en: "Moved to the Trash (work folders: {folders}, sub-agent records: {files}, about {size}). Empty the Trash to free the space" },
  "chat.work_folders_moved_some": { ko: "휴지통으로 옮겼습니다: 작업 폴더 {folders}개, 서브에이전트 기록 {files}개(약 {size}). 그사이 바뀌었거나 옮기지 못한 {left}개는 남겨 두었습니다. 휴지통을 비우면 저장 공간이 늘어납니다", en: "Moved to the Trash (work folders: {folders}, sub-agent records: {files}, about {size}). Left alone because they changed or couldn't be moved: {left}. Empty the Trash to free the space" },
  "chat.work_folders_none": { ko: "휴지통으로 옮긴 것이 없습니다. 그사이 바뀌었거나 쓰는 중이라 모두 남겨 두었습니다", en: "Nothing was moved to the Trash. Everything changed or is in use, so it was all left alone" },
  "chat.work_folders_records_stuck": { ko: "서브에이전트 기록 {files}개(약 {size})는 휴지통에 넣지 못했습니다. {path} 폴더에 모아 두었고, 하루에 한 번 다시 시도합니다. 그때까지는 휴지통을 비워도 이만큼의 저장 공간은 늘어나지 않습니다", en: "Sub-agent records that couldn't be moved to the Trash: {files} (about {size}). They are collected in {path}, and IAMCEO will try again once a day. Until then, emptying the Trash won't free this space" },
  "chat.work_folders_records_late": { ko: "모아 두었던 서브에이전트 기록 {files}개(약 {size})를 휴지통에 넣었습니다. 휴지통을 비우면 저장 공간이 늘어납니다", en: "Collected sub-agent records moved to the Trash: {files} (about {size}). Empty the Trash to free the space" },
  "card.tool_permission.title": { ko: "{action}: {titleTarget}", en: "{action}: {titleTarget}" },
  "card.tool_permission": { ko: `${TOOL_WAIT_KO}{folderLine}${TOOL_TAIL_KO}`, en: `${TOOL_WAIT_EN}{folderLine}${TOOL_TAIL_EN}` },
  // 0.3.4: 훅 카드의 새 본문. 위의 card.tool_permission 은 그 전에 저장된 카드가 쓴다.
  "card.tool_permission.ask": {
    ko: "{name:이} 터미널의 승인 창 앞에서 기다립니다. 허용하면 이번 한 번만 실행합니다.{aboutLine}\n\n{why}{deletesLine}{maskedLine}{cutLine}\n\n**{action}**\n{bar}\n{target}\n{bar}{folderLine}\n\n{minutes}분 안에 답하지 않으면 이 카드는 닫힙니다. 터미널에서 먼저 답해도 닫힙니다.\n허용·거절 가운데 하나를 고르세요. 메모만 보내면 거절로 처리합니다.",
    en: "{name} is waiting at an approval prompt in the terminal. Allowing runs it this one time only.{aboutLine}\n\n{why}{deletesLine}{maskedLine}{cutLine}\n\n**{action}**\n{bar}\n{target}\n{bar}{folderLine}\n\nIf you don't answer within {minutes} min, this card closes. It also closes if you answer in the terminal first.\nChoose Allow or Deny. Sending only a note counts as Deny.",
  },
  "card.tool_permission.ask.title": { ko: "{action}: {titleTarget}", en: "{action}: {titleTarget}" },
  "card.tool_permission.about": { ko: "\n\n직원의 설명: {description}", en: "\n\nWhat the staff member says it does: {description}" },
  "card.tool_permission.why_delete_guard": { ko: "삭제 명령일 수 있어 Claude가 스스로 멈추고 물었습니다.", en: "Claude stopped on its own to ask, because this could be a delete command." },
  "card.tool_permission.why_safety": { ko: "안전을 위해 확인이 필요하다고 보고 AI가 멈추고 물었습니다.", en: "The AI stopped to ask because it judged this needs a safety check." },
  "card.tool_permission.why_ask": { ko: "이 직원은 이런 일을 하기 전에 먼저 묻도록 설정되어 있습니다.", en: "This staff member is set to ask before doing things like this." },
  "card.tool_permission.why_unsandboxed": { ko: "{why} 보호 장치(샌드박스) 밖에서 실행하려고 합니다.", en: "{why} It wants to run outside the sandbox that limits it." },
  "card.tool_permission.why_screen_again": { ko: "이전 응답의 결과를 확인할 수 없습니다. 같은 창이 터미널에 그대로 떠 있습니다.", en: "The result of your earlier answer is unknown. The same prompt is still showing in the terminal." },
  "card.tool_permission.why_screen": { ko: "터미널에 답을 기다리는 창이 떠 있어 일이 멈췄습니다.", en: "Work is paused because the terminal shows a prompt waiting for an answer." },
  "card.tool_permission.deletes": { ko: " 지우는 명령이 들어 있습니다({word}).", en: " It contains a delete command ({word})." },
  // git reset --hard·git clean·git stash drop 등: 파일을 지운다기보다 하던 일을 버리는 명령
  "card.tool_permission.irreversible": { ko: " 되돌리기 어려운 명령이 들어 있습니다({word}).", en: " It contains a command that is hard to undo ({word})." },
  "card.tool_permission.masked": { ko: " 민감한 정보로 보이는 값 {count}곳은 가렸습니다.", en: " Values that look secret are hidden (places: {count})." },
  "card.tool_permission.deletes_none": { ko: " 지우는 명령은 보이지 않습니다.", en: " No delete command is visible." },
  "card.tool_permission.deletes_unseen": { ko: " 보이는 부분에는 지우는 명령이 없지만, 뒷부분은 확인하지 못했습니다.", en: " The visible part has no delete command, but the rest couldn't be checked." },
  "card.tool_permission.cut": { ko: "\n\n**내용이 길어 다 보이지 않습니다. 그래서 여기서는 허용할 수 없습니다.** 거절하거나 터미널에서 직접 보고 답해 주세요.", en: "\n\n**It is too long to show in full, so you can't allow it here.** Deny it, or read it and answer in the terminal." },
  // 0.3.4: 화면 카드(서버가 터미널 화면에서 읽은 확인 창)
  "card.tool_permission.screen": {
    ko: "{name:이} 터미널의 확인 창 앞에서 멈춰 있습니다. 여기서 고르면 그 답을 터미널에 대신 입력합니다.{againLine}{deletesLine}{maskedLine}{aboutLine}{cutLine}{commandBlock}\n\n**터미널에 보이는 내용**\n{bar}\n{screen}\n{bar}{folderLine}\n\n터미널에서 먼저 답하거나 창이 닫히면 이 카드도 닫힙니다.{textLine}",
    en: "{name} is stopped at a prompt in the terminal. Your choice here is pressed in the terminal for you.{againLine}{deletesLine}{maskedLine}{aboutLine}{cutLine}{commandBlock}\n\n**What the terminal shows**\n{bar}\n{screen}\n{bar}{folderLine}\n\nThis card closes if you answer in the terminal first or the prompt goes away.{textLine}",
  },
  "card.tool_permission.screen.title": { ko: "{action}: {titleTarget}", en: "{action}: {titleTarget}" },
  "card.tool_permission.screen_cut": { ko: "\n\n**내용이 길어 다 보이지 않습니다. 그래서 여기서는 거절만 할 수 있습니다.** 허용하려면 터미널에서 직접 보고 답해 주세요.", en: "\n\n**It is too long to show in full, so you can only deny it here.** To allow it, read it and answer in the terminal." },
  "card.tool_permission.screen_text": { ko: "\n선택지 대신 글로 답하려면 메모에 적어 보내세요. 그 글을 터미널에 넣고 Enter를 누릅니다.", en: "\nTo answer with text instead, send it as a note. It is typed into the terminal, followed by Enter." },
  "card.tool_permission.screen_command": { ko: "\n\n**실행하려는 명령**\n{bar}\n{command}\n{bar}", en: "\n\n**The command to run**\n{bar}\n{command}\n{bar}" },
  "card.tool_permission.screen_again": { ko: "\n\n**이전 응답의 결과를 확인할 수 없습니다.** 같은 창이 그대로 떠 있습니다. 답이 전달되지 않았거나 같은 내용을 다시 묻는 것입니다.", en: "\n\n**The result of your earlier answer is unknown.** The same prompt is still showing: either the answer didn't go through, or it is asking the same thing again." },
  "card.tool_permission.text_sent": { ko: "터미널에 글을 보냈습니다(내용은 저장하지 않습니다)", en: "Sent text to the terminal (the text itself isn't stored)" },
  "card.tool_permission.screen_option": { ko: "{label}", en: "{label}" },
  "card.tool_permission.screen_option_desc": { ko: "터미널에서 {number}번을 고릅니다", en: "Picks option {number} in the terminal" },
  "card.tool_permission.screen_option_always": { ko: "이번뿐 아니라 앞으로도 같은 일은 묻지 않게 됩니다", en: "From now on it won't ask about this kind of thing again" },
  "card.tool_permission.screen_enter": { ko: "Enter 누르기", en: "Press Enter" },
  "card.tool_permission.screen_enter_desc": { ko: "지금 터미널에 선택된 항목으로 진행합니다", en: "Goes ahead with what is currently selected in the terminal" },
  "card.tool_permission.screen_esc": { ko: "Esc 누르기", en: "Press Esc" },
  "card.tool_permission.screen_esc_desc": { ko: "대개 창을 닫고 하던 일을 멈춥니다", en: "Usually cancels the prompt and stops what it was doing" },
  "card.tool_permission.closed_screen_gone": { ko: "터미널의 확인 창이 닫혀 함께 닫았습니다. 터미널에서 먼저 답했을 수 있습니다", en: "Closed because the terminal prompt went away. It may have been answered in the terminal" },
  "card.tool_permission.closed_replaced": { ko: "같은 창의 요청이 도구 승인 카드로 다시 올라와 이 카드를 닫았습니다", en: "Closed because the same prompt came in again as a tool-approval card" },
  "card.tool_permission.closed_screen_changed": { ko: "터미널의 창이 다른 내용으로 바뀌어 닫았습니다. 창이 남아 있으면 새 카드로 올립니다", en: "Closed because the terminal prompt changed. If a prompt is still there, a new card appears" },
  "card.tool_permission.folder": { ko: "\n폴더: {folder}", en: "\nFolder: {folder}" },
  "card.tool_permission.allow": { ko: "허용", en: "Allow" },
  "card.tool_permission.allow_desc": { ko: "이번 한 번만 실행합니다", en: "Runs it this one time only" },
  "card.tool_permission.deny": { ko: "거절", en: "Deny" },
  "card.tool_permission.deny_desc": { ko: "실행하지 않고 팀장에게 알립니다", en: "Doesn't run it and tells the staff member" },
  "card.tool_permission.closed_restart": { ko: "서버가 다시 시작되어 승인 요청이 끊겼습니다. 터미널의 승인 창에서 답해 주세요", en: "The server restarted and the approval request was cut off. Answer at the approval prompt in the terminal" },
  "card.tool_permission.closed_cut": { ko: "승인 요청이 끊겼습니다. 터미널의 승인 창에서 답해 주세요", en: "The approval request was cut off. Answer at the approval prompt in the terminal" },
  "card.tool_permission.closed_terminal_side_ended": { ko: "터미널 쪽 요청이 끝나 닫았습니다. 터미널에서 답했거나 일이 멈췄습니다", en: "Closed because the request ended on the terminal side. It was answered in the terminal or the work stopped" },
  "card.tool_permission.closed_already_over": { ko: "승인 요청이 이미 끝났습니다. 터미널의 승인 창에서 답해 주세요", en: "The approval request already ended. Answer at the approval prompt in the terminal" },
  "card.tool_permission.closed_terminal_ended": { ko: "팀장의 터미널이 종료되어 닫았습니다", en: "Closed because the staff member's terminal ended" },
  "card.tool_permission.closed_answered_in_terminal": { ko: "터미널에서 먼저 답해 승인 창이 닫혔습니다", en: "It was answered in the terminal first, so the approval prompt closed" },
  "card.tool_permission.closed_terminal_side_cut": { ko: "터미널 쪽 요청이 끊겨 닫았습니다. 터미널의 승인 창에서 답해 주세요", en: "Closed because the request was cut off on the terminal side. Answer at the approval prompt in the terminal" },
  "card.tool_permission.closed_timeout": { ko: "{minutes}분 동안 답이 없어 터미널의 승인 창으로 넘겼습니다", en: "No answer for {minutes} min, so it went back to the approval prompt in the terminal" },
  "card.tool_permission.closed_server_stopped": { ko: "서버가 멈춰 승인 요청이 끊겼습니다. 터미널의 승인 창에서 답해 주세요", en: "The server stopped and the approval request was cut off. Answer at the approval prompt in the terminal" },
  // 도구 승인 카드의 '무엇을'(ToolPermissionInfo.action)
  "tool.action.bash": { ko: "명령 실행", en: "Run a command" },
  "tool.action.bash_output": { ko: "명령 출력 읽기", en: "Read command output" },
  "tool.action.kill_shell": { ko: "실행 중인 명령 끝내기", en: "Stop a running command" },
  "tool.action.edit": { ko: "파일 고치기", en: "Edit a file" },
  "tool.action.write": { ko: "파일 쓰기", en: "Write a file" },
  "tool.action.notebook_edit": { ko: "노트북 고치기", en: "Edit a notebook" },
  "tool.action.read": { ko: "파일 읽기", en: "Read a file" },
  "tool.action.glob": { ko: "파일 찾기", en: "Find files" },
  "tool.action.grep": { ko: "파일 내용 찾기", en: "Search file contents" },
  "tool.action.ls": { ko: "폴더 보기", en: "List a folder" },
  "tool.action.web_fetch": { ko: "웹 페이지 가져오기", en: "Fetch a web page" },
  "tool.action.web_search": { ko: "웹 검색", en: "Search the web" },
  "tool.action.task": { ko: "하위 작업 맡기기", en: "Hand off a subtask" },
  "tool.action.skill": { ko: "스킬 쓰기", en: "Use a skill" },
  "tool.action.slash_command": { ko: "명령어 쓰기", en: "Use a slash command" },
  "tool.action.screen_prompt": { ko: "터미널 확인 창", en: "Terminal prompt" },
  "tool.action.mcp": { ko: "연결 도구 쓰기({server})", en: "Use a connected tool ({server})" },
  "tool.action.other": { ko: "도구 쓰기({tool})", en: "Use a tool ({tool})" },
  // 한국어로 그린 '무엇을'이 60자를 넘을 때(예전 clip(action, 60) 과 같은 글자): 값은 잘린 앞부분, count 는 잘려 나간 글자 수.
  "tool.action.mcp_clipped": { ko: "연결 도구 쓰기({server}…({count}자 더 있음)", en: "Use a connected tool ({server}… {count} more characters)" },
  "tool.action.other_clipped": { ko: "도구 쓰기({tool}…({count}자 더 있음)", en: "Use a tool ({tool}… {count} more characters)" },
  // 0.4.0: 무엇에 대한 승인인지 한 문장(server/permission-explain.ts). full 이 문장과 덧붙이는 말을 잇는다. 끝에 마침표를 두지 않는다(카드의 머리글).
  "tool.explain.full": { ko: "{what}{more}{admin}{word}{check}", en: "{what}{more}{admin}{word}{check}" },
  "tool.explain.more": { ko: " (외 {count}가지)", en: " (and {count} more)" },
  "tool.explain.admin": { ko: ". 관리자 권한으로 실행합니다", en: ". It runs with administrator rights" },
  "tool.explain.word": { ko: ". 지우거나 되돌리기 어려운 명령으로 보이는 표현({word})이 들어 있습니다", en: ". It contains wording that looks like a delete or hard-to-undo command ({word})" },
  "tool.explain.check": { ko: ". 내용을 확인해 주세요", en: ". Check the details" },
  "tool.explain.check_rest": { ko: ". 확인하지 못한 명령도 있으니 내용을 확인해 주세요", en: ". Some of it couldn't be identified, so check the details" },
  "tool.explain.check_script": { ko: ". 스크립트 안의 내용은 확인하지 못했습니다", en: ". What the script does inside wasn't checked" },
  "tool.explain.check_code": { ko: ". 이 명령이 하는 일은 확인하지 못했으니 내용을 확인해 주세요", en: ". What it does wasn't checked, so check the details" },
  "tool.explain.command": { ko: "명령을 실행하는 요청입니다", en: "Asks to run a command" },
  "tool.explain.command_named": { ko: "{name} 프로그램을 실행하는 요청입니다", en: "Asks to run the program {name}" },
  "tool.explain.disk": { ko: "디스크를 지우거나 덮어쓰는 요청입니다", en: "Asks to erase or overwrite a disk" },
  "tool.explain.delete": { ko: "파일이나 폴더를 지우는 요청입니다", en: "Asks to delete files or folders" },
  "tool.explain.delete_file": { ko: "{name} 파일을 지우는 요청입니다", en: "Asks to delete the file {name}" },
  "tool.explain.delete_folder": { ko: "{name} 폴더를 지우는 요청입니다", en: "Asks to delete the folder {name}" },
  "tool.explain.delete_tree": { ko: "{name} 전체를 지우는 요청입니다", en: "Asks to delete all of {name}" },
  "tool.explain.delete_tree_folder": { ko: "{name} 폴더 전체를 지우는 요청입니다", en: "Asks to delete everything in the folder {name}" },
  "tool.explain.delete_in": { ko: "{folder} 폴더의 파일 {count}개를 지우는 요청입니다", en: "Asks to delete {count} files in the folder {folder}" },
  "tool.explain.delete_many": { ko: "{name} 등 {count}개를 지우는 요청입니다", en: "Asks to delete {count} items, including {name}" },
  "tool.explain.delete_several": { ko: "{name} 등 여러 개를 지우는 요청입니다", en: "Asks to delete several items, including {name}" },
  "tool.explain.delete_match": { ko: "{pattern} 조건에 맞는 것을 모두 지우는 요청입니다", en: "Asks to delete everything matching {pattern}" },
  "tool.explain.delete_found": { ko: "조건에 맞는 파일을 찾아 모두 지우는 요청입니다", en: "Asks to find matching files and delete them all" },
  "tool.explain.delete_found_in": { ko: "{folder} 폴더에서 조건에 맞는 파일을 찾아 모두 지우는 요청입니다", en: "Asks to find matching files in the folder {folder} and delete them all" },
  "tool.explain.delete_root": { ko: "이 컴퓨터의 파일 전체를 지우는 요청입니다", en: "Asks to delete every file on this computer" },
  "tool.explain.delete_home": { ko: "홈 폴더 전체를 지우는 요청입니다", en: "Asks to delete the entire home folder" },
  "tool.explain.delete_up": { ko: "상위 폴더 전체를 지우는 요청입니다", en: "Asks to delete the entire parent folder" },
  "tool.explain.delete_here": { ko: "현재 폴더 전체를 지우는 요청입니다", en: "Asks to delete everything in the current folder" },
  "tool.explain.delete_remote": { ko: "다른 컴퓨터의 파일이나 폴더를 지우는 요청입니다", en: "Asks to delete files or folders on another computer" },
  "tool.explain.empty": { ko: "파일의 내용을 비우는 요청입니다", en: "Asks to empty a file" },
  "tool.explain.empty_named": { ko: "{name} 파일의 내용을 비우는 요청입니다", en: "Asks to empty the file {name}" },
  "tool.explain.sync_delete": { ko: "두 폴더를 똑같이 맞추면서 남는 파일을 지우는 요청입니다", en: "Asks to sync folders and delete the leftover files" },
  "tool.explain.package_remove": { ko: "설치된 패키지를 제거하는 요청입니다", en: "Asks to uninstall packages" },
  "tool.explain.service_delete": { ko: "서버나 온라인 서비스, 컨테이너에 있는 것을 지우는 요청입니다", en: "Asks to delete something on a server, online service, or container" },
  "tool.explain.db_delete": { ko: "데이터베이스의 데이터를 지우는 요청입니다", en: "Asks to delete data from a database" },
  "tool.explain.git_clean": { ko: "Git에 추가하지 않은 새 파일을 모두 지우는 요청입니다", en: "Asks to delete all new files not added to Git" },
  "tool.explain.git_reset": { ko: "커밋하지 않은 변경 사항을 모두 버리는 요청입니다", en: "Asks to throw away all uncommitted changes" },
  "tool.explain.git_reset_to": { ko: "커밋하지 않은 변경 사항을 모두 버리고 지정한 커밋으로 되돌리는 요청입니다", en: "Asks to throw away all uncommitted changes and go back to a chosen commit" },
  "tool.explain.git_discard": { ko: "파일의 커밋하지 않은 변경 사항을 버리는 요청입니다", en: "Asks to throw away uncommitted changes in files" },
  "tool.explain.git_stash_drop": { ko: "임시로 보관한 변경 사항(stash)을 지우는 요청입니다", en: "Asks to delete stashed changes" },
  "tool.explain.git_ref_delete": { ko: "Git 브랜치나 태그를 지우는 요청입니다", en: "Asks to delete a Git branch or tag" },
  "tool.explain.git_remote_delete": { ko: "원격 저장소의 브랜치나 태그를 지우는 요청입니다", en: "Asks to delete a branch or tag in the remote repository" },
  "tool.explain.git_worktree_remove": { ko: "Git 작업 폴더(worktree)를 지우는 요청입니다", en: "Asks to delete a Git worktree folder" },
  "tool.explain.git_push_force": { ko: "원격 저장소의 기록을 강제로 덮어쓰는 요청입니다", en: "Asks to force-overwrite history in the remote repository" },
  "tool.explain.git_push": { ko: "원격 저장소에 올리는 요청입니다", en: "Asks to push to the remote repository" },
  "tool.explain.git_history": { ko: "커밋 기록을 고쳐 쓰는 요청입니다", en: "Asks to rewrite commit history" },
  "tool.explain.git_commit": { ko: "변경 사항을 커밋하는 요청입니다", en: "Asks to commit changes" },
  "tool.explain.git_checkout": { ko: "Git 브랜치를 바꾸거나 파일을 이전 상태로 되돌리는 요청입니다", en: "Asks to switch the Git branch or restore files to an earlier state" },
  "tool.explain.git_change": { ko: "이 컴퓨터의 Git 저장소 상태를 바꾸는 요청입니다", en: "Asks to change the state of the local Git repository" },
  "tool.explain.git_get": { ko: "원격 저장소의 내용을 받아 오는 요청입니다", en: "Asks to download from the remote repository" },
  "tool.explain.git_config": { ko: "Git 설정을 바꾸는 요청입니다", en: "Asks to change Git settings" },
  "tool.explain.git_look": { ko: "Git 상태나 기록을 보는 요청입니다", en: "Asks to view Git status or history" },
  "tool.explain.github_merge": { ko: "GitHub에서 PR을 합치는 요청입니다", en: "Asks to merge a pull request on GitHub" },
  "tool.explain.github_change": { ko: "GitHub의 내용을 바꾸는 요청입니다", en: "Asks to change something on GitHub" },
  "tool.explain.github_look": { ko: "GitHub의 내용을 보는 요청입니다", en: "Asks to view something on GitHub" },
  "tool.explain.remote_script": { ko: "인터넷에서 받은 내용을 바로 실행하는 요청입니다", en: "Asks to run something straight from the internet" },
  "tool.explain.remote_script_from": { ko: "{host}에서 받은 내용을 바로 실행하는 요청입니다", en: "Asks to run something straight from {host}" },
  "tool.explain.publish": { ko: "외부에 배포하거나 공개하는 요청입니다", en: "Asks to deploy or publish" },
  "tool.explain.send": { ko: "인터넷으로 데이터를 보내는 요청입니다", en: "Asks to send data over the internet" },
  "tool.explain.send_to": { ko: "{host}에 데이터를 보내는 요청입니다", en: "Asks to send data to {host}" },
  "tool.explain.ssh": { ko: "다른 컴퓨터에서 명령을 실행하는 요청입니다", en: "Asks to run commands on another computer" },
  "tool.explain.ssh_to": { ko: "다른 컴퓨터({host})에서 명령을 실행하는 요청입니다", en: "Asks to run commands on another computer ({host})" },
  "tool.explain.copy_remote": { ko: "다른 컴퓨터와 파일을 주고받는 요청입니다", en: "Asks to transfer files to or from another computer" },
  "tool.explain.cloud_change": { ko: "서버나 클라우드 설정을 바꾸는 요청입니다", en: "Asks to change server or cloud settings" },
  "tool.explain.cloud_look": { ko: "서버나 클라우드의 상태나 내용을 보는 요청입니다", en: "Asks to view something on a server or cloud service" },
  "tool.explain.get": { ko: "인터넷에서 내용을 가져오는 요청입니다", en: "Asks to fetch something from the internet" },
  "tool.explain.get_from": { ko: "{host}에서 내용을 가져오는 요청입니다", en: "Asks to fetch something from {host}" },
  "tool.explain.download": { ko: "인터넷에서 파일을 내려받는 요청입니다", en: "Asks to download a file from the internet" },
  "tool.explain.download_from": { ko: "{host}에서 파일을 내려받는 요청입니다", en: "Asks to download a file from {host}" },
  "tool.explain.system": { ko: "이 컴퓨터의 시스템 설정을 바꾸는 요청입니다", en: "Asks to change system settings on this computer" },
  "tool.explain.system_delete": { ko: "이 컴퓨터의 시스템 설정을 지우는 요청입니다", en: "Asks to delete system settings on this computer" },
  "tool.explain.power": { ko: "컴퓨터를 끄거나 다시 시작하는 요청입니다", en: "Asks to shut down or restart the computer" },
  "tool.explain.service": { ko: "이 컴퓨터에서 실행되는 서비스를 바꾸는 요청입니다", en: "Asks to change services running on this computer" },
  "tool.explain.kill": { ko: "실행 중인 프로그램을 종료하는 요청입니다", en: "Asks to stop a running program" },
  "tool.explain.permission": { ko: "파일의 권한이나 소유자를 바꾸는 요청입니다", en: "Asks to change file permissions or ownership" },
  "tool.explain.keychain": { ko: "키체인에 저장된 비밀번호나 인증서를 다루는 요청입니다", en: "Asks to access passwords or certificates in the keychain" },
  "tool.explain.db": { ko: "데이터베이스에서 명령을 실행하는 요청입니다", en: "Asks to run commands on a database" },
  "tool.explain.db_change": { ko: "데이터베이스의 내용을 바꾸는 요청입니다", en: "Asks to change data in a database" },
  "tool.explain.db_read": { ko: "데이터베이스의 내용을 읽는 요청입니다", en: "Asks to read from a database" },
  "tool.explain.install": { ko: "패키지를 설치하는 요청입니다", en: "Asks to install packages" },
  "tool.explain.install_named": { ko: "{name} 패키지를 설치하는 요청입니다", en: "Asks to install the package {name}" },
  "tool.explain.install_from": { ko: "{host}에서 받은 패키지를 설치하는 요청입니다", en: "Asks to install a package from {host}" },
  "tool.explain.run_fetched": { ko: "인터넷에서 프로그램을 받아 실행하는 요청입니다", en: "Asks to download and run a program" },
  "tool.explain.run_fetched_named": { ko: "{name} 프로그램을 실행하는 요청입니다. 없으면 인터넷에서 내려받습니다", en: "Asks to run the program {name}, downloading it if needed" },
  "tool.explain.run_script": { ko: "스크립트를 실행하는 요청입니다", en: "Asks to run a script" },
  "tool.explain.run_script_named": { ko: "{name} 스크립트를 실행하는 요청입니다", en: "Asks to run the script {name}" },
  "tool.explain.run_code": { ko: "명령에 직접 적힌 코드를 실행하는 요청입니다", en: "Asks to run code written in the command" },
  "tool.explain.container": { ko: "컨테이너에서 프로그램을 실행하는 요청입니다", en: "Asks to run a program in a container" },
  "tool.explain.test": { ko: "테스트를 실행하는 요청입니다", en: "Asks to run tests" },
  "tool.explain.build": { ko: "프로젝트를 빌드하는 요청입니다", en: "Asks to build the project" },
  "tool.explain.code_check": { ko: "코드에 문제가 없는지 검사하는 요청입니다", en: "Asks to check the code for problems" },
  "tool.explain.open": { ko: "앱이나 파일, 웹 페이지를 여는 요청입니다", en: "Asks to open an app, file, or web page" },
  "tool.explain.write": { ko: "파일을 만들거나 덮어쓰는 요청입니다", en: "Asks to create or overwrite files" },
  "tool.explain.write_named": { ko: "{name} 파일을 만들거나 덮어쓰는 요청입니다", en: "Asks to create or overwrite the file {name}" },
  "tool.explain.edit": { ko: "파일을 고치는 요청입니다", en: "Asks to edit files" },
  "tool.explain.edit_named": { ko: "{name} 파일을 고치는 요청입니다", en: "Asks to edit the file {name}" },
  "tool.explain.move": { ko: "파일을 옮기거나 이름을 바꾸는 요청입니다", en: "Asks to move or rename files" },
  "tool.explain.copy": { ko: "파일을 복사하는 요청입니다", en: "Asks to copy files" },
  "tool.explain.link": { ko: "파일 링크를 만드는 요청입니다", en: "Asks to create a file link" },
  "tool.explain.mkdir": { ko: "폴더를 만드는 요청입니다", en: "Asks to create folders" },
  "tool.explain.mkdir_named": { ko: "{name} 폴더를 만드는 요청입니다", en: "Asks to create the folder {name}" },
  "tool.explain.touch": { ko: "빈 파일을 만드는 요청입니다", en: "Asks to create empty files" },
  "tool.explain.touch_named": { ko: "{name} 파일을 만드는 요청입니다", en: "Asks to create the file {name}" },
  "tool.explain.archive": { ko: "파일을 압축하거나 압축을 푸는 요청입니다", en: "Asks to compress or extract files" },
  "tool.explain.read": { ko: "파일이나 폴더의 내용을 보는 요청입니다", en: "Asks to view files or folders" },
  "tool.explain.read_named": { ko: "{name} 파일을 읽는 요청입니다", en: "Asks to read the file {name}" },
  "tool.explain.list_named": { ko: "{name} 폴더의 목록을 보는 요청입니다", en: "Asks to list the folder {name}" },
  "tool.explain.search": { ko: "파일을 찾거나 내용을 검색하는 요청입니다", en: "Asks to find or search files" },
  "tool.explain.info": { ko: "이 컴퓨터나 프로그램의 정보를 보는 요청입니다", en: "Asks to view information about this computer or its programs" },
  "tool.explain.print": { ko: "화면에 텍스트를 출력하는 요청입니다", en: "Asks to print text on the screen" },
  "tool.explain.wait": { ko: "잠시 기다리는 요청입니다", en: "Asks to wait for a moment" },
  "tool.explain.web_page": { ko: "웹 페이지를 가져오는 요청입니다", en: "Asks to fetch a web page" },
  "tool.explain.web_page_from": { ko: "{host} 웹 페이지를 가져오는 요청입니다", en: "Asks to fetch a web page from {host}" },
  "tool.explain.web_search": { ko: "웹을 검색하는 요청입니다", en: "Asks to search the web" },
  "tool.explain.subtask": { ko: "하위 작업을 맡기는 요청입니다", en: "Asks to hand off a subtask" },
  "tool.explain.skill": { ko: "스킬을 사용하는 요청입니다", en: "Asks to use a skill" },
  "tool.explain.skill_named": { ko: "{name} 스킬을 사용하는 요청입니다", en: "Asks to use the skill {name}" },
  "tool.explain.output": { ko: "실행 중인 명령의 출력을 읽는 요청입니다", en: "Asks to read the output of a running command" },
  "tool.explain.mcp": { ko: "연결 도구 {server}의 {tool} 기능을 사용하는 요청입니다", en: "Asks to use {tool} from the connected tool {server}" },
  "tool.explain.tool": { ko: "{tool} 도구를 사용하는 요청입니다", en: "Asks to use the tool {tool}" },
  "tool.explain.prompt": { ko: "터미널에 뜬 질문에 답해 달라는 요청입니다", en: "Asks for an answer to a prompt in the terminal" },
  "tool.explain.question": { ko: "여러 선택지 중 하나를 골라 달라는 요청입니다", en: "Asks you to pick an option" },
  "tool.explain.trust": { ko: "이 폴더를 신뢰할지 묻는 요청입니다", en: "Asks whether to trust this folder" },
  // 사용 한도 카드
  "card.usage_limit.title_initial": { ko: "사용 한도 도달", en: "Usage limit reached" },
  "card.usage_limit.title": { ko: "{cli} 사용 한도 도달 · 팀원 {count}명 멈춤", en: "{cli} usage limit reached · members stopped: {count}" },
  "card.usage_limit": { ko: "{lead}\n\n{names}\n\n{raw}", en: "{lead}\n\n{names}\n\n{raw}" },
  "card.usage_limit.short": { ko: "{lead}\n\n{names}", en: "{lead}\n\n{names}" },
  "card.usage_limit.short.title": { ko: "{cli} 사용 한도 도달 · 팀원 {count}명 멈춤", en: "{cli} usage limit reached · members stopped: {count}" },
  "card.usage_limit.still_models": { ko: `아직 한도가 풀리지 않았습니다. 기다리거나 다른 모델을 고르세요${ELSEWHERE_KO}.`, en: `The usage limit hasn't reset yet. Wait, or pick another model${ELSEWHERE_EN}.` },
  "card.usage_limit.still_wait": { ko: "아직 한도가 풀리지 않았습니다. 한도가 풀리면 자동으로 이어갑니다.", en: "The usage limit hasn't reset yet. Work continues automatically when it does." },
  "card.usage_limit.lead": { ko: `{core} ${ANOTHER_ACCOUNT_KO}`, en: `{core} ${ANOTHER_ACCOUNT_EN}` },
  "card.usage_limit.lead_models": { ko: `{core} ${PICK_MODEL_KO}${ANOTHER_ACCOUNT_KO}`, en: `{core} ${PICK_MODEL_EN}${ANOTHER_ACCOUNT_EN}` },
  "card.usage_limit.credit_named": { ko: "{model} 사용 크레딧이 떨어졌습니다. 다른 모델로 바꾸면 바로 이어갑니다. 기다리면 크레딧이 채워질 때 자동으로 이어갑니다.", en: "{model} is out of usage credits. Switching to another model continues right away. If you wait, it continues automatically when the credits refill." },
  "card.usage_limit.credit_named_at": { ko: "{model} 사용 크레딧이 떨어졌습니다. 다른 모델로 바꾸면 바로 이어갑니다. 기다리면 {at}에 크레딧이 채워질 때 자동으로 이어갑니다.", en: "{model} is out of usage credits. Switching to another model continues right away. If you wait, it continues automatically when the credits refill at {at}." },
  "card.usage_limit.credit": { ko: "이 모델의 사용 크레딧이 떨어졌습니다. 다른 모델로 바꾸면 바로 이어갑니다. 기다리면 크레딧이 채워질 때 자동으로 이어갑니다.", en: "This model is out of usage credits. Switching to another model continues right away. If you wait, it continues automatically when the credits refill." },
  "card.usage_limit.credit_at": { ko: "이 모델의 사용 크레딧이 떨어졌습니다. 다른 모델로 바꾸면 바로 이어갑니다. 기다리면 {at}에 크레딧이 채워질 때 자동으로 이어갑니다.", en: "This model is out of usage credits. Switching to another model continues right away. If you wait, it continues automatically when the credits refill at {at}." },
  "card.usage_limit.reset_at": { ko: "{at}에 한도가 풀리면 자동으로 이어갑니다. 기다리셔도 됩니다.", en: "It continues automatically when the limit resets at {at}. You can just wait." },
  "card.usage_limit.probe": { ko: "한도가 풀렸는지 주기적으로 다시 확인해 자동으로 이어갑니다. 기다리셔도 됩니다.", en: "It checks now and then whether the limit has reset and continues automatically. You can just wait." },
  "card.usage_limit.unsent_text": { ko: "입력칸에 보내지 않은 글이 있습니다. 터미널에서 보내거나 지워 주세요", en: "There's unsent text in the input box. Send or clear it in the terminal" },
  "card.usage_limit.press_esc": { ko: "창이 떠 있습니다. 터미널에서 Esc를 눌러 주세요", en: "A dialog is open. Press Esc in the terminal" },
  "card.usage_limit.option_model": { ko: "{model:으로} 바꿔 이어가기", en: "Switch to {model} and continue" },
  "card.usage_limit.option_answer": { ko: "비서는 {cli:으로} 답하기", en: "Assistant answers with {cli}" },
  "card.usage_limit.option_wait": { ko: "풀릴 때까지 기다리기", en: "Wait for the reset" },
  "card.usage_limit.option_resume": { ko: "계정을 바꿨거나 한도를 늘렸어요 · 이어가기", en: "I switched accounts or raised my limit · Continue" },
  // ---- 0.4.0(S5) 반영 카드(flows/worktree-merge.ts askMerge·cards/merge.ts). summary 는 총괄이 쓴 글이다 ----
  "card.merge.title": { ko: "{name}의 작업을 합칠까요?", en: "Merge {name}'s work?" },
  "card.merge": { ko: "{summary}\n\n바뀐 파일 {files}개, 커밋 {commits}개{extra}", en: "{summary}\n\nChanged files: {files}, commits: {commits}{extra}" },
  "card.merge.option_merge": { ko: "합치기", en: "Merge" },
  "card.merge.option_fix": { ko: "고칠 게 있어요", en: "Something needs fixing" },
  "card.merge.risks": { ko: "확인할 것: {list}", en: "Please check: {list}" },
  "card.merge.big": { ko: "변경이 많습니다. 파일과 커밋 수를 확인해 주세요", en: "This is a large change. Please check the number of files and commits" },
  "card.merge.secret_history": { ko: "바뀐 파일 목록에는 보이지 않지만, 합칠 커밋에 민감한 정보로 보이는 값이 있습니다. 합치면 기록에 남습니다", en: "The commits contain text that looks like a secret, even though the list of changed files doesn't show it. Merging keeps it in the history" },
  "card.merge.large_history": { ko: "지금 파일에는 없지만 앞선 커밋에 5MB가 넘는 파일이 있습니다. 합치면 기록에 남습니다", en: "An earlier commit has a file over 5 MB that is no longer there. Merging keeps it in the history" },
  "card.merge.submodule": { ko: "서브모듈이 다른 커밋을 가리키게 됩니다. 서브모듈 안에서 바뀐 내용은 여기에 보이지 않습니다", en: "A submodule will point to a different commit. What changed inside it isn't shown here" },
  "card.merge.lines": { ko: "바뀐 줄이 {count}줄로 많습니다", en: "This changes a lot of lines: {count}" },
  "card.merge.others": { ko: "아직 합치지 않은 다른 팀장의 작업도 함께 들어갑니다: {list}", en: "Includes other staff members' work that hasn't been merged yet: {list}" },
  "card.merge.diverged": { ko: "프로젝트 폴더와 GitHub 등에 서로 없는 커밋이 있습니다. 합쳐도 GitHub 등의 새 변경 사항은 들어오지 않습니다", en: "The project folder and GitHub or another remote each have commits the other doesn't. Merging won't bring in the remote's new changes" },
  "card.merge.incoming": { ko: "GitHub 등에 먼저 올라가 있던 다른 변경 {count}개도 함께 들어옵니다", en: "Other changes already on GitHub or another remote that will come in too: {count}" },
  "card.merge.into": { ko: "넣을 브랜치: {branch}", en: "Goes into: {branch}" },
  "card.merge.not_done": { ko: "아직 끝났다고 보고하지 않은 작업입니다", en: "This work hasn't been reported as finished yet" },
  "card.merge.after_done": { ko: "끝났다고 보고한 뒤에 추가된 커밋 {count}개가 들어 있습니다", en: "Commits added after it was reported as finished: {count}" },
  "card.merge.after_done_unknown": { ko: "끝났다고 보고한 뒤에 바뀐 내용이 들어 있습니다", en: "Includes changes made after it was reported as finished" },
  "card.merge.onto": { ko: "이 작업은 {from}에서 시작했는데 프로젝트 폴더는 지금 {to}에 있습니다. 누르면 {to}에 합칩니다. {from}에 합치려면 '고칠 게 있어요'에 적어 주세요", en: "This work started from {from}, but the project folder is now on {to}. Pressing Merge merges it into {to}. To merge into {from} instead, say so under 'Something needs fixing'" },
  "card.merge.dropped": { ko: "취소한 일의 변경 사항도 들어 있습니다: {list}", en: "Includes work you canceled: {list}" },
  "card.merge.risk_deleted": { ko: "지운 파일", en: "deleted files" },
  "card.merge.risk_database": { ko: "DB 구조", en: "database structure" },
  "card.merge.risk_env": { ko: "환경 설정", en: "environment settings" },
  "card.merge.risk_dependency": { ko: "의존성", en: "dependencies" },
  "card.merge.risk_ci": { ko: "CI 설정", en: "CI settings" },
  "card.merge.risk_secret": { ko: "민감한 정보로 보이는 값", en: "text that looks like a secret" },
  "card.merge.risk_large": { ko: "큰 파일", en: "large files" },
  "card.merge_moved": { ko: "카드를 올린 뒤 작업이 더 들어와 합치지 않았습니다. 바뀐 내용을 정리해 새 카드로 다시 여쭙겠습니다", en: "More work came in after this card was made, so nothing was merged. A new card with the updated changes will follow" },
  "card.merge_branch": { ko: "카드를 올린 뒤 프로젝트 폴더가 {branch} 말고 다른 브랜치로 바뀌어 합치지 않았습니다. 어디에 합칠지 새 카드로 다시 여쭙겠습니다", en: "The project folder moved off {branch} after this card was made, so nothing was merged. A new card will ask where it should go" },
  "card.merge_busy": { ko: "{name:이} 일하는 중이거나 프로젝트 폴더에서 다른 작업이 진행 중이라 합치지 못했습니다. 잠시 뒤 다시 눌러 주세요", en: "Nothing was merged because {name} is working or something else is running in the project folder. Try again in a moment" },
  "card.merge_restarted": { ko: "합치는 중에 서버가 다시 시작되어 끝내지 못했습니다. 다시 눌러 주세요", en: "The server restarted during the merge, so it didn't finish. Please try again" },
  "card.merge_gone": { ko: "작업 폴더를 치워 더 합칠 것이 없습니다", en: "The work folder was cleared, so there is nothing left to merge" },
  "card.merge_already": { ko: "이미 합쳤습니다", en: "Already merged" },
  // ---- 0.4.0 바뀐 파일 보기와 줄 의견(server/changes.ts·review-notes.ts) ----
  "changes.shared_title": { ko: "프로젝트 전체의 변경 사항", en: "Changes across the project" },
  "changes.review_line": { ko: "{line}번 줄", en: "line {line}" },
  "changes.review_line_old": { ko: "{line}번 줄(고치기 전)", en: "line {line} (before the change)" },
  // ---- 0.4.0(S6) 되돌리기(server/checkpoints.ts). note 는 대표에게, 나머지는 그 팀장에게 ----
  "checkpoint.low_space": { ko: "저장 공간이 15GB보다 적게 남아 이때의 상태를 저장하지 않았습니다", en: "Less than 15 GB of storage was free, so the files weren't saved at this point" },
  "checkpoint.many_files": { ko: "Git에 넣지 않은 파일이 너무 많아 이때의 상태를 저장하지 않았습니다. 필요 없는 폴더는 .gitignore에 넣어 주세요", en: "There were too many files not in Git, so the files weren't saved at this point. Add folders you don't need to .gitignore" },
  "checkpoint.no_label": { ko: "지난 지시", en: "an earlier instruction" },
  "checkpoint.restored": { ko: "대표가 파일 {count}개를 '{label}' 앞의 상태로 되돌렸다. 기억하는 내용과 다르니 파일을 다시 읽고 시작한다. 되돌린 것을 다시 만들지 말고 다음 지시를 따른다", en: "The owner restored {count} files to how they were before '{label}'. They no longer match what you remember, so read them again before you start. Don't redo what was undone; follow the next instruction" },
  "checkpoint.restored_commit": { ko: "대표가 파일 {count}개를 '{label}' 앞의 상태로 되돌렸다. 커밋 기록은 그대로라 되돌린 내용이 커밋하지 않은 변경으로 남아 있다. 파일을 다시 읽어 확인하고, 되돌린 것을 커밋한 뒤 보고한다. 되돌린 것을 다시 만들지 않는다", en: "The owner restored {count} files to how they were before '{label}'. The commits are unchanged, so the restored content is left as uncommitted changes. Read the files again, commit what was restored, then report. Don't redo what was undone" },
  "checkpoint.undone": { ko: "대표가 방금 한 되돌리기를 취소해 파일 {count}개가 되돌리기 전으로 돌아왔다. 파일을 다시 읽고 시작한다", en: "The owner undid the restore, so {count} files are back to how they were before it. Read the files again before you start" },
  // ---- GitHub(S7). card.* 와 not_installed·signed_out·no_permission·offline 은 대표가 보고, 나머지는 총괄·팀장이 읽는다 ----
  "card.push.title": { ko: "GitHub에 올릴까요?", en: "Push to GitHub?" },
  "card.push": { ko: "{top}{summary}\n\n커밋 {commits}개, 바뀐 파일 {files}개 · {repo}의 {branch}{extra}", en: "{top}{summary}\n\nCommits: {commits}, changed files: {files} · {branch} in {repo}{extra}" },
  "card.push.option_push": { ko: "올리기", en: "Push" },
  "card.push.public": { ko: "공개 저장소입니다. 올리면 누구나 볼 수 있습니다", en: "This repository is public. Anyone will be able to see this" },
  "card.push.private": { ko: "비공개 저장소입니다", en: "This repository is private" },
  "card.push.secret": { ko: "민감한 정보로 보이는 값이 들어 있습니다. 올리기 전에 꼭 확인해 주세요", en: "This includes text that looks like a secret. Check it before you push" },
  "card.push.secret_history": { ko: "지금 파일에는 없지만 이전 커밋이나 커밋 메시지에 민감한 정보로 보이는 값이 남아 있습니다. 올리면 GitHub에서도 볼 수 있습니다", en: "Earlier commits or commit messages include text that looks like a secret, even though the current files don't. It will be visible on GitHub" },
  "card.pr.title": { ko: "{name}의 작업을 PR로 올릴까요?", en: "Open a pull request with {name}'s work?" },
  "card.pr": { ko: "{top}**{title}**\n{summary}\n\n이 제목과 설명이 GitHub에 그대로 실립니다\n커밋 {commits}개, 바뀐 파일 {files}개 · {repo}{extra}", en: "{top}**{title}**\n{summary}\n\nThis title and description will appear on GitHub as written\nCommits: {commits}, changed files: {files} · {repo}{extra}" },
  "card.pr.option_pr": { ko: "PR로 올리기", en: "Open pull request" },
  "card.pr.others": { ko: "아직 GitHub에 올리지 않은 다른 작업의 커밋 {count}개도 함께 올라갑니다", en: "Also includes commits from other work that isn't on GitHub yet: {count}" },
  "card.pr_again.title": { ko: "{name:이} 고친 내용을 PR #{number}에 올릴까요?", en: "Push {name}'s fixes to pull request #{number}?" },
  "card.pr_again": { ko: "{top}{summary}\n\nPR #{number}의 커밋 {commits}개, 바뀐 파일 {files}개 · {repo}{extra}", en: "{top}{summary}\n\nPull request #{number} · commits: {commits}, changed files: {files} · {repo}{extra}" },
  "card.pr_again.option_pr": { ko: "올리기", en: "Push" },
  "card.github_off": { ko: "GitHub 연결을 꺼서 닫았습니다", en: "Closed because GitHub was turned off" },
  "card.github_moved": { ko: "카드를 올린 뒤 GitHub나 브랜치의 내용이 달라져 올리지 않았습니다. 확인한 뒤 새 카드로 다시 여쭙겠습니다", en: "Nothing was pushed because GitHub or the branch changed after this card was made. A new card will follow" },
  "card.github_now_public": { ko: "카드를 올린 뒤 저장소가 공개로 바뀌어 올리지 않았습니다. 새 카드로 다시 여쭙겠습니다", en: "Nothing was pushed because the repository became public after this card was made. A new card will follow" },
  "card.github_offline": { ko: "GitHub에 연결하지 못해 올라갔는지 확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요. 이미 올라간 것은 다시 올리지 않습니다", en: "Couldn't reach GitHub to check whether this was pushed. Try again in a moment. Anything already there won't be pushed twice" },
  "card.github_signed_out": { ko: "GitHub 연결이 필요해 아직 올리지 않았어요. 연결한 뒤 다시 눌러 주세요", en: "Nothing was pushed yet because GitHub isn't connected. Connect it, then press the button again" },
  "card.github_restarted": { ko: "올리는 중에 서버가 다시 시작되어 끝내지 못했습니다. 다시 눌러 주세요. 이미 올라간 것은 다시 올리지 않습니다", en: "The server restarted while pushing, so it didn't finish. Please try again. Anything already there won't be pushed twice" },
  "github.off": { ko: "이 프로젝트는 GitHub 연결이 꺼져 있습니다", en: "GitHub is turned off for this project" },
  "github.not_installed": { ko: "이 Mac에 GitHub CLI(gh)나 git이 없습니다. 설치한 뒤 다시 켜 주세요", en: "The GitHub CLI (gh) or git isn't installed on this Mac. Install it, then try again" },
  "github.signed_out": { ko: "GitHub에 로그인하지 않았습니다. 앱에서 GitHub를 연결해 주세요. 연결 버튼이 없으면 앱을 최신 버전으로 업데이트해 주세요", en: "You're not signed in to GitHub. Connect GitHub in the app. If you don't see a connect button, update the app to the latest version" },
  "github.signed_out_env": { ko: "GitHub에 로그인하지 않았습니다.", en: "You're not signed in to GitHub." },
  "github.login_no_gh": { ko: "이 Mac에 GitHub CLI(gh)가 없어요. 설치한 뒤 다시 눌러 주세요", en: "The GitHub CLI (gh) isn't installed on this Mac. Install it, then try again" },
  "github.login_old": { ko: "GitHub CLI(gh)가 오래된 버전이에요. 업데이트한 뒤 다시 눌러 주세요", en: "The GitHub CLI (gh) on this Mac is out of date. Update it, then try again" },
  "github.login_env": { ko: "이 Mac의 환경 변수 {name}에 설정된 GitHub 토큰이 올바르지 않아요. 값을 고치거나 지운 뒤 서버를 다시 시작해 주세요", en: "The GitHub token in this Mac's {name} environment variable isn't valid. Fix or remove it, then restart the server" },
  "github.login_offline": { ko: "GitHub에 연결하지 못했어요. Mac의 인터넷 연결을 확인한 뒤 다시 눌러 주세요", en: "Couldn't reach GitHub. Check the Mac's internet connection, then try again" },
  "github.login_expired": { ko: "코드를 쓸 수 있는 시간이 지났어요. 다시 눌러 새 코드를 받아 주세요", en: "The code has expired. Try again to get a new one" },
  "github.login_denied": { ko: "GitHub에서 연결을 허용하지 않았어요. 연결하려면 다시 눌러 주세요", en: "The connection wasn't allowed on GitHub. Try again if you want to connect" },
  "github.login_failed": { ko: "GitHub에 연결하지 못했어요. 다시 눌러 주세요", en: "Couldn't connect to GitHub. Please try again" },
  "github.login_unverified": { ko: "연결됐는지 확인하지 못했어요. 다시 누르면 이어서 확인해요", en: "Couldn't confirm the connection. Try again to check it" },
  "github.no_permission": { ko: "이 GitHub 저장소에 올릴 권한이 없습니다. 로그인한 계정과 저장소 권한을 확인해 주세요", en: "You don't have permission to push to this GitHub repository. Check the signed-in account and its access" },
  "github.offline": { ko: "GitHub에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요", en: "Can't connect to GitHub. Try again in a moment" },
  "github.repo_changed": { ko: "origin이 다른 저장소를 가리킵니다. 설정에서 GitHub를 다시 켜 주세요", en: "origin points to a different repository. Turn GitHub on again in settings" },
  "github.no_origin": { ko: "이 프로젝트의 origin이 GitHub 저장소가 아닙니다. git 원격 origin을 github.com 주소로 설정한 뒤 다시 켜 주세요", en: "This project's origin isn't a GitHub repository. Set the git remote origin to a github.com address, then try again" },
  "github.not_top": { ko: "프로젝트 폴더가 git 저장소의 최상위 폴더가 아니라 연결할 수 없습니다", en: "The project folder must be the top folder of a git repository" },
  "github.renamed": { ko: "GitHub에서 저장소 이름이 {repo}(으)로 바뀌었습니다. origin 주소를 고친 뒤 다시 켜 주세요", en: "This repository was renamed to {repo} on GitHub. Update the origin address, then try again" },
  "github.git_config": { ko: "git 설정을 읽지 못해 올릴 주소를 확인할 수 없습니다", en: "Couldn't read the git settings to check where this would be pushed" },
  "github.fetch_failed": { ko: "GitHub에 올라와 있는 커밋을 읽지 못했습니다", en: "Couldn't read the commits already on GitHub" },
  "github.no_branch": { ko: "프로젝트 폴더가 브랜치 위에 있지 않다. 브랜치를 checkout 한 뒤 다시 올린다", en: "The project folder isn't on a branch. Check out a branch and try again" },
  "github.nothing": { ko: "{branch} 에는 이미 모두 올라가 있다. 올릴 것이 없다", en: "Everything is already on {branch}. There is nothing to push" },
  "github.remote_ahead": { ko: "GitHub 의 {branch} 브랜치를 먼저 프로젝트 폴더에 합친 뒤 다시 올린다. 강제로 올리지 않는다", en: "Merge {branch} from GitHub into the project folder first, then post again. Never force-push" },
  "github.pr_ahead": { ko: "PR #{number} 의 브랜치에 작업본에 없는 커밋이 있다. 그 커밋을 작업본에 합친 뒤 다시 올린다", en: "The branch of PR #{number} has commits the worktree doesn't. Merge them into the worktree first, then post again" },
  "github.base_missing": { ko: "GitHub 에 {branch} 브랜치가 없다. github push 로 먼저 올린다", en: "GitHub has no {branch} branch yet. Post a github push card first" },
  "github.private_text": { ko: "title·summary 에 대표가 한 말이나 IAMCEO 안의 번호가 들어 있다. GitHub 에 그대로 실리므로 빼고 새로 쓴다", en: "The title or summary includes the owner's own words or an internal IAMCEO id. It goes on GitHub as written, so rewrite it without them" },
  "github.unreadable": { ko: "대표에게 보일 '확인할 것'을 알 수 없어 카드를 올리지 않았다. 잠시 뒤 다시 올린다", en: "The card wasn't posted because there's no way to show the owner what to check. Try again in a moment" },
  "github.card_asked": { ko: "GitHub 카드 #{id} 를 올렸다(파일 {files}, 커밋 {commits}). 대표가 누르면 서버가 올리고 결과를 알려 준다. 그때까지 같은 것을 다시 올리지 않는다. 턴을 끝낸다", en: "Posted GitHub card #{id} ({files} files, {commits} commits). When the owner presses it, the server pushes and tells you the result. Don't post it again until then. End your turn" },
  "github.card_done": { ko: "대표가 카드 #{id} 를 눌러 GitHub 에 올렸다({what}). {url} 검사 결과는 서버가 지켜보고 알려 준다", en: "The owner pressed the button on card #{id} and it was pushed to GitHub ({what}). {url} The server watches the checks and tells you the result" },
  "github.card_failed": { ko: "대표가 카드 #{id}({what})를 눌렀지만 GitHub 에 올리지 못했다. 까닭을 풀고 카드를 다시 올린다.", en: "The owner pressed the button on card #{id} ({what}), but it couldn't be pushed to GitHub. Fix the cause and post the card again." },
  "github.card_moved": { ko: "대표가 카드 #{id}({what})를 눌렀지만, 카드를 올린 뒤 GitHub 나 브랜치가 달라져 올리지 않고 다시 열었다. github status 로 확인하고 새 카드를 올린다(앞 카드는 서버가 닫는다)", en: "The owner pressed the button on card #{id} ({what}), but GitHub or the branch changed after it was posted, so nothing was pushed and the card was reopened. Check with github status and post a new card; the server closes the old one" },
  "github.pr_files": { ko: "바뀐 파일 {files}개", en: "Changed files: {files}" },
  "github.no_targets": { ko: "아직 올린 것이 없다", en: "Nothing has been pushed yet" },
  "github.assign_issue": { ko: "GitHub 이슈 {issue} 맡아 줘.", en: "Please take GitHub issue {issue}." },
  "github.assign_threads": { ko: "PR #{number}의 리뷰 의견 {count}개를 확인해 줘.", en: "Please look at the review comments on PR #{number} ({count})." },
  "github.passed": { ko: "GitHub 검사를 모두 통과했다({what})", en: "All GitHub checks passed ({what})" },
  "github.merged": { ko: "{what} 이 GitHub 에서 합쳐졌다. 프로젝트 폴더는 대표가 앱에서 '맞추기'를 누르면 맞춘다", en: "{what} was merged on GitHub. The project folder is brought up to date when the owner presses Sync in the app" },
  "github.merged_first": { ko: "이 작업본의 PR #{number} 은 GitHub 에서 이미 합쳐졌다. 지금 올리면 합쳐진 커밋까지 다시 들어간다. 대표에게 앱에서 PR #{number} 의 '맞추기'를 눌러 달라고 한다. 작업본에 그 뒤의 커밋이 있으면 맞춘 다음 팀장이 기준 브랜치를 작업본에 합친 뒤 다시 올린다", en: "PR #{number} from this worktree was already merged on GitHub. Posting now would include those commits again. Ask the owner to press Sync on PR #{number} in the app. If the worktree has newer commits, have the staff member merge the base branch into it after that, then post again" },
  "github.pr_left_out": { ko: "커밋은 브랜치에 올라갔지만 PR #{number} 에는 들어가지 않았다. 올리는 사이 GitHub 에서 그 PR 이 끝났다.", en: "The commits reached the branch but didn't make it into PR #{number}, because it was merged or closed on GitHub during the push." },
  "github.log_cut": { ko: "실패한 줄을 찾지 못해 기록의 끝부분만 싣는다. 전체 기록:", en: "Couldn't find the failing line, so only the end of the log is included. Full log:" },
  "github.closed": { ko: "{what} 이 GitHub 에서 합쳐지지 않고 닫혔다", en: "{what} was closed on GitHub without merging" },
  "github.failed_lead": { ko: "네가 맡은 일의 GitHub 검사가 실패했다({what}): {names}. {url} 까닭을 고쳐 커밋하고 완료로 보고한다. GitHub 에 올리는 일은 총괄이 한다", en: "GitHub checks failed on your work ({what}): {names}. {url} Fix the cause, commit, and report it done. The lead will push it to GitHub" },
  "github.failed_pm": { ko: "GitHub 검사가 실패했다({what}): {names}. {url} 고칠 팀장을 정해 맡기고, 고친 뒤 카드를 다시 올린다", en: "GitHub checks failed ({what}): {names}. {url} Assign someone to fix it, then post a new card" },
  "github.failed_again": { ko: "GitHub 검사가 또 실패했다({what}): {names}. {url} 팀장에게 이미 두 번 알렸으므로 이번에는 너에게만 알린다. 까닭을 보고 어떻게 할지 정한다", en: "GitHub checks failed again ({what}): {names}. {url} The staff member was already told twice, so only you are told this time. Look at the cause and decide what to do" },
  "github.failed_note": { ko: "GitHub 검사가 실패해 {name}에게 기록을 보냈다({what}): {names}. 고쳤다는 보고를 받으면 카드를 다시 올린다", en: "GitHub checks failed and {name} was sent the log ({what}): {names}. Post a new card once the fix is reported" },
  "github.sync_not_merged": { ko: "아직 합쳐지지 않은 PR입니다", en: "This pull request hasn't been merged yet" },
  "github.sync_branch": { ko: "프로젝트 폴더가 {branch} 브랜치에 있지 않거나 끝나지 않은 git 작업이 있어 맞추지 못했습니다", en: "Couldn't update because the project folder isn't on {branch}, or a git operation is unfinished" },
  "github.sync_dirty": { ko: "프로젝트 폴더에 커밋하지 않은 변경 사항이 있어 맞추지 못했습니다. 커밋한 뒤 다시 시도해 주세요", en: "Couldn't update because the project folder has uncommitted changes. Commit them, then try again" },
  "github.sync_ahead": { ko: "프로젝트 폴더에 GitHub에 없는 커밋이 있어 자동으로 맞추지 못했습니다. 대화에서 두 내용을 합쳐 달라고 말해 주세요", en: "Couldn't update automatically because the project folder has commits that aren't on GitHub. Ask in Chat to have them combined" },
  "github.sync_ignored": { ko: "맞추면 덮어쓰게 되는 파일이 프로젝트 폴더에 있어 그만두었습니다({files}). 옮긴 뒤 다시 시도해 주세요", en: "Stopped because files in the project folder would be overwritten ({files}). Move them, then try again" },
  "github.sync_failed": { ko: "프로젝트 폴더를 맞추지 못했습니다", en: "Couldn't bring the project folder up to date" },
  "github.sync_wt_failed": { ko: "{name}의 작업 폴더는 맞추지 못했습니다", en: "Couldn't bring {name}'s work folder up to date" },
  "github.sync_wt_busy": { ko: "{name:이} 일하는 중이라 작업 폴더는 그대로 두었습니다. 일이 끝난 뒤 다시 눌러 주세요", en: "{name} is working, so the work folder was left as is. Try again when the work is done" },
  "github.sync_wt_dirty": { ko: "{name}의 작업 폴더에 커밋하지 않은 파일이나 끝나지 않은 git 작업이 있어 그대로 두었습니다", en: "{name}'s work folder was left as is because it has uncommitted files or an unfinished git operation" },
  "github.sync_wt_ahead": { ko: "{name}의 작업 폴더에 PR에 없는 커밋이 있어 그대로 두었습니다. 대화에서 기준 브랜치를 그 폴더에 합쳐 달라고 말해 주세요", en: "{name}'s work folder was left as is because it has commits that weren't in the pull request. Ask in Chat to have the base branch merged into it" },
  // 결재 카드의 닫힘·다시 열림
  "card.closed_member_removed": { ko: "{name:이} 팀원 목록에서 빠져 함께 닫혔습니다", en: "Closed along with {name}, who left the team" },
  // 0.3.1(T07): 비서 모드에서 대표가 요청을 취소해, 그 일로 팀장이 올린 열린 결재를 서버가 함께 닫았다.
  "card.closed_request_cancelled": { ko: "대표가 이 일을 취소해 함께 닫혔습니다", en: "Closed because you canceled this work" },
  "card.reopen_undelivered": { ko: "전달하지 못했습니다. 다시 결정해 주세요", en: "It couldn't be delivered. Please decide again" },
  "card.reopen_not_connected": { ko: "연결 전이라 전달되지 않았습니다. 다시 결정해 주세요", en: "It wasn't delivered because nothing was connected yet. Please decide again" },
  // 0.2.7 묶음 1(점검 D3-10): 대표가 결재 답의 전달을 그만뒀다.
  "card.reopen_stopped": { ko: "전달이 중단된 응답입니다. {name:이} 받지 못했을 수 있으니 다시 결정해 주세요", en: "You stopped delivering this answer, so {name} may not have it. Please decide again" },
  // 0.4.0: 답하면 서버가 실행하는 카드(server/server-cards.ts)를 실행하기 바로 앞에서 다시 보니 대상이 달라졌다.
  "card.server_changed": { ko: "카드를 올린 뒤 내용이 바뀌어 실행하지 않았습니다. 다시 확인해 주세요", en: "It wasn't carried out because things changed after this card was made. Please check it again" },
  "card.reopen_by_owner": { ko: "{who:이} 닫았던 결재를 대표가 다시 열었습니다", en: "You reopened the decision {who} had closed" },
  "card.reopen_by_owner_reason": { ko: "{who:이} 닫았던 결재를 대표가 다시 열었습니다(닫은 이유: {reason})", en: "You reopened the decision {who} had closed (reason it was closed: {reason})" },
  // 0.2.7 묶음 4: ask 도구 replaces 로 새 카드가 앞 카드를 대신해 닫힌 이유.
  // 0.2.7 배포 전 확인(문제 3): 내부 번호(#d_…)를 싣지 않는다. 새 카드는 앱의 '새 카드 보기'(replacedBy)로 간다.
  "card.provisional_started": { ko: "답이 없어 추천안으로 먼저 진행 중입니다. 다른 답을 고르면 되돌립니다.", en: "There was no answer, so work has started on the recommendation. Choose another answer and it will be undone." },
  "card.replaced": { ko: "새 카드로 대체했습니다", en: "Replaced by a newer card" },
  // 0.3.5 목록 결재: 항목을 모르는 옛 앱에 보이는 본문과 선택지.
  "card.items_irreversible": { ko: "되돌리기 어려움", en: "hard to undo" },
  "card.items_answered": { ko: "답함: {answer}", en: "Answered: {answer}" },
  "card.items_rec": { ko: "추천: {label} ({reason})", en: "Recommended: {label} ({reason})" },
  "card.items_how": { ko: "답할 때는 메모에 번호와 함께 적어 주세요. 예: 1번은 추천대로, 2번은 두 번째 것으로", en: "To answer, write the numbers in the note. For example: 1 as recommended, 2 the second option" },
  "card.items_all_rec": { ko: "추천대로 모두", en: "All as recommended" },
  "card.items_by_item": { ko: "항목별로 답함", en: "Answered item by item" },
  "card.items_all_rec_desc": { ko: "남은 {count}개를 모두 추천대로 정합니다", en: "Settles the remaining {count} as recommended" },

  // ---- 낱말 ----
  "word.default_model": { ko: "AI의 기본 모델", en: "the AI's default model" },
  "word.other_model": { ko: "다른 모델", en: "another model" },
  "word.unknown": { ko: "알 수 없음", en: "unknown" },
  "word.unknown_cause": { ko: "원인 미확인", en: "unknown cause" },
  // 0.5.0: chat.member_error 의 {error} 자리. CLI 의 영어 원문은 활동에 남긴다.
  "word.error_login": { ko: "로그인이 필요해 멈췄습니다. 설정 › AI 모델 › AI 계정에서 {cli}에 로그인하면 이어 갑니다", en: "stopped because you need to sign in. Sign in to {cli} from Settings › AI models › AI accounts to continue" },
  "word.error_storage_full": { ko: "저장 공간이 부족해 멈췄습니다. Mac의 디스크 공간을 비우면 이어서 합니다", en: "stopped because this Mac is out of storage. Free up disk space and it will continue" },
  // 0.2.7 묶음 1: chat.owner_delivery_behind 의 {what}
  "word.owner_answer": { ko: "대표 결재 답", en: "your decision answer" },
  "word.owner_message": { ko: "대표 메시지", en: "your message" },
  "word.owner_todo_done": { ko: "할 일 완료 소식", en: "your to-do completion" },
  "word.owner_instruction": { ko: "대표 요청을 옮긴 총괄 지시", en: "the lead's instruction with your request" },
  // 0.3.1(C5·PM 이름): 비서 모드의 PM 이 옮긴 지시. 꺼진 프로젝트는 위 낱말 그대로다.
  "word.owner_pm_instruction": { ko: "대표 요청을 옮긴 PM 지시", en: "the PM's instruction with your request" },
  "word.owner_request": { ko: "비서가 넘긴 대표 요청", en: "your request passed on by the assistant" },

  // ---- 0.3.0 팀장별 작업본(server/flows/worktree.ts). ① 서버 바닥: 만들기·준비·깨우기·정리·켜기 경고 ----
  "worktree.add_reply": { ko: "자기 작업본 `.worktrees/{dir}`(브랜치 {branch}) · 산출물 자리 `.worktrees/.out/{dir}` · 준비: {setup}", en: "Own worktree `.worktrees/{dir}` (branch {branch}) · output folder `.worktrees/.out/{dir}` · setup: {setup}" },
  "worktree.add_repeat": { ko: "이 턴에 같은 이름으로 이미 띄운 팀장입니다", en: "This staff member was already started under the same name in this turn" },
  // 0.4.0: 폴더를 나누지 않고 프로젝트 폴더를 함께 쓰는 까닭(앱의 프로젝트 설정, team_add·workspace 의 답, 팀장 활동).
  "worktree.off.not_git": { ko: "git 저장소가 아니에요", en: "This isn't a git repository" },
  "worktree.off.not_repo_root": { ko: "저장소의 최상위 폴더가 아니에요", en: "This isn't the top folder of its repository" },
  "worktree.off.no_commits": { ko: "아직 커밋이 없어요", en: "There are no commits yet" },
  "worktree.off.git_unavailable": { ko: "git 2.38 이상이 필요해요", en: "Git 2.38 or later is needed" },
  "worktree.off.submodules": { ko: "서브모듈이 있어 작업 폴더를 따로 만들지 않아요", en: "It uses submodules, so separate work folders aren't created" },
  "worktree.off.base_detached": { ko: "프로젝트 폴더가 어느 브랜치에도 있지 않아요", en: "The project folder isn't on a branch" },
  "worktree.off.low_disk": { ko: "저장 공간이 모자라요", en: "Storage is running low" },
  "worktree.off.limit": { ko: "합치지 않은 작업 폴더가 많아요", en: "Too many work folders haven't been merged" },
  "worktree.off.full": { ko: "이 프로젝트의 작업 폴더 {count}개를 모두 쓰고 있어요", en: "All {count} of this project's work folders are in use" },
  "worktree.off.limit_total": { ko: "다른 프로젝트까지 합쳐 작업 폴더 {count}개를 모두 쓰고 있어요", en: "All {count} work folders on this Mac are in use, counting other projects" },
  "worktree.off.create_failed": { ko: "폴더를 만들지 못했어요", en: "The folder couldn't be made" },
  "worktree.off.cwd": { ko: "작업 폴더(cwd)를 따로 정했어요", en: "A work folder (cwd) was given" },
  "worktree.off.paused": { ko: "이 서버에서 새 작업 폴더를 만들지 않게 해 두었어요", en: "This server is set not to make new work folders" },
  "worktree.add_shared": { ko: "프로젝트 폴더에서 함께 일함. 까닭: {reason}", en: "Working in the shared project folder. Reason: {reason}" },
  "worktree.shared_fallback": { ko: "작업 폴더를 따로 받지 못해 프로젝트 폴더에서 일합니다: {reason}", en: "Working in the project folder because no separate one was available: {reason}" },
  "worktree.wake_shared": { ko: "네 작업본 폴더를 다시 만들지 못해({reason}) 이번에는 프로젝트 폴더에서 연다. 하던 일은 브랜치 {branch} 에 그대로 있다. 저장소 파일을 고쳐야 하면 workspace 도구로 폴더를 다시 받는다", en: "Your worktree folder couldn't be remade ({reason}), so this time you're in the project folder. Your work is still on branch {branch}. To change repository files, get the folder back with the workspace tool" },
  "worktree.piled_up": { ko: "합치지 않은 작업본이 {count}개다: {list}. 끝난 일은 확인하고 team_merge 로 반영한다. 하는 중인 일은 그대로 둔다", en: "{count} worktrees haven't been merged: {list}. Check finished work and merge it with team_merge. Leave work in progress as it is" },
  "worktree.watchers": { ko: "이 프로젝트는 이제 팀장마다 `.worktrees/` 아래에 사본을 둔다. 본판의 검사 설정이 그 사본까지 훑을 수 있다: {files}. 검사가 느려지거나 남의 코드로 실패하면 `.worktrees` 를 빼는 설정을 넣게 한다", en: "This project now keeps a copy per staff member under `.worktrees/`. These settings in the main copy may scan the copies too: {files}. If checks slow down or fail on someone else's code, have a staff member exclude `.worktrees`" },
  "worktree.first_folder_auto": { ko: "이제 팀장마다 작업 폴더를 따로 써요. 끝난 일은 묻지 않고 프로젝트에 합친 뒤 알려 드릴게요. 지운 파일이나 DB, 민감한 정보처럼 확인할 것이 있거나 변경이 크면 카드로 먼저 여쭤볼게요.", en: "Each staff member now has their own work folder. Finished work goes into your project without asking, and you'll be told when it does. If files were deleted, the database or a secret is involved, or the change is large, you'll get a card first." },
  "worktree.first_folder": { ko: "이제 팀장마다 작업 폴더를 따로 써요. 끝난 일을 프로젝트에 합칠 때는 카드로 여쭤볼게요.", en: "Each staff member now has their own work folder. You'll get a card when finished work is ready to go into your project." },
  "worktree.attached": { ko: "작업본을 준비했다: `{path}`, 브랜치 {branch}. 이제부터 파일을 고치고 시험하고 커밋하는 일은 모두 여기서 한다. 대화는 그대로 이어진다", en: "Your worktree is ready: `{path}`, branch {branch}. From now on, edit, test and commit only there. This conversation continues as it is" },
  "worktree.attached_codex": { ko: "작업본을 준비했다: `{path}`, 브랜치 {branch}. 이번 턴은 여기서 끝낸다. 서버가 이 대화를 다시 연 뒤에 그 폴더에서 이어서 고치고 커밋한다", en: "Your worktree is ready: `{path}`, branch {branch}. End this turn now. After the server reopens this conversation, continue editing and committing in that folder" },
  "worktree.attach_failed": { ko: "작업 폴더를 따로 받지 못했다. 지금처럼 프로젝트 폴더에서 이어서 일한다. 까닭: {reason}", en: "No separate work folder was available. Keep working in the project folder. Reason: {reason}" },
  "worktree.attach_unread": { ko: "프로젝트 폴더의 git 상태를 지금 읽지 못해, 네가 하던 변경이 남아 있는지 알 수 없다. 작업 폴더를 아직 만들지 않았다. 1분쯤 뒤 workspace 를 다시 부르고, 그래도 안 되면 PM 에게 알린다", en: "The project folder's git state can't be read right now, so it's not clear whether your own changes are still there. No work folder was made. Call workspace again in about a minute, and tell the PM if it still fails" },
  "worktree.attach_dirty": { ko: "프로젝트 폴더에 커밋 안 한 변경이 {count}개 있다: {files}. 네가 하던 변경이 있으면 먼저 커밋하거나 PM 에게 알린다. 폴더를 받은 뒤에는 프로젝트 폴더에서 고치거나 커밋할 수 없다. 네 것이 없으면 `ready: true` 로 다시 부른다", en: "The project folder has {count} uncommitted changes: {files}. If any are yours, commit them first or tell the PM. After you get the folder, you can't edit or commit in the project folder. If none are yours, call again with `ready: true`" },
  "worktree.attach_activity": { ko: "작업 폴더를 따로 받았습니다(.worktrees/{dir})", en: "Got a separate work folder (.worktrees/{dir})" },
  "worktree.recreated": { ko: "작업본 폴더가 사라져 브랜치 {branch}에서 다시 만들었다. 커밋하지 않은 변경은 없다", en: "The worktree folder was gone, so it was remade from branch {branch}. Uncommitted changes are gone" },
  "worktree.recreated_lead": { ko: "{name}의 작업본 폴더가 사라져 브랜치 {branch}에서 다시 만들었다. 커밋하지 않은 변경은 없다", en: "{name}'s worktree folder was gone, so it was remade from branch {branch}. Uncommitted changes are gone" },
  "worktree.setup_copied": { ko: "무시된 파일 {count}개 복사", en: "copied {count} ignored files" },
  "worktree.setup_cloned": { ko: "node_modules {count}곳 복제({seconds}초)", en: "cloned node_modules in {count} places ({seconds} s)" },
  "worktree.setup_install": { ko: "의존성 설치 필요(잠금 파일이 본판과 다름): {command}", en: "dependencies need installing (the lock file differs from the main copy): {command}" },
  "worktree.setup_skipped": { ko: "{count}개는 크기 상한을 넘거나 복사하지 못해 건너뜀", en: "skipped {count} over the size limit or not copyable" },
  "worktree.setup_timeout": { ko: "준비가 시간 안에 끝나지 않아 일부만 했다", en: "setup didn't finish in time, so only part was done" },
  "worktree.setup_none": { ko: "복사·복제할 것이 없었다", en: "nothing to copy or clone" },
  "worktree.swept": { ko: "오래 쓰지 않은 작업 폴더 {dir}를 치웠습니다. 깨우면 같은 자리에 다시 만듭니다", en: "Cleared the work folder {dir} because it hadn't been used in a while. It is remade in the same place when woken" },
  "worktree.builds_cleared": { ko: "쉬는 동안 저장 공간이 모자라 네 작업본의 빌드 결과를 비웠다: {dirs}. 처음 빌드는 오래 걸릴 수 있다", en: "Storage ran low while you were asleep, so build results in your worktree were cleared: {dirs}. The first build may take a while" },
  "worktree.builds_cleared_install": { ko: "쉬는 동안 저장 공간이 모자라 네 작업본의 빌드 결과를 비웠다: {dirs}. 의존성은 다시 넣지 못했다. 시험이나 실행 전에 설치한다: {command}", en: "Storage ran low while you were asleep, so build results in your worktree were cleared: {dirs}. Dependencies couldn't be put back. Install them before testing or running: {command}" },
  "worktree.remove_failed": { ko: "작업 폴더 {dir}를 치우지 못해 그대로 두었습니다", en: "The work folder {dir} couldn't be cleared, so it was left as it was" },
  "worktree.kept_on_close": { ko: "닫은 {name}의 작업본({id})에 반영 안 된 커밋 {ahead} · 커밋 안 한 변경 {dirty} · 새 무시 파일 {ignored}이 있어 남겼다. 커밋 안 한 변경이 없으면 team_merge(worktree: {id})로 반영할 수 있고, 아니면 대표가 앱 프로젝트 설정의 작업 폴더 목록에서 보관하고 치운다\n남긴 까닭: {reasons}", en: "{name} was closed, but its worktree ({id}) has {ahead} unmerged commits, {dirty} uncommitted changes and {ignored} new ignored files, so it was kept. If it has no uncommitted changes, merge it with team_merge(worktree: {id}); otherwise the owner archives and clears it from the work folder list in the app's project settings\nWhy it was kept: {reasons}" },
  // 정리 판정이 작업본을 남긴 까닭(safeToRemove reasons). kept 알림의 {reasons} 에 쉼표로 이어 싣는다.
  "worktree.keep_reason.unmerged": { ko: "본판에 반영 안 된 커밋", en: "commits not in the main copy" },
  "worktree.keep_reason.head": { ko: "브랜치 밖(떼어진 HEAD 등)의 커밋", en: "commits outside the branch (detached HEAD or another branch)" },
  "worktree.keep_reason.in_progress": { ko: "멈춰 있는 rebase·merge·cherry-pick·bisect", en: "an unfinished rebase, merge, cherry-pick or bisect" },
  "worktree.keep_reason.dirty": { ko: "커밋 안 한 변경", en: "uncommitted changes" },
  "worktree.keep_reason.ignored": { ko: "새로 생기거나 바뀐 무시 파일", en: "new or changed ignored files" },
  "worktree.keep_reason.fingerprint": { ko: "무시 파일을 셀 수 없음", en: "ignored files couldn't be counted" },
  "worktree.keep_reason.nested": { ko: "안에 다른 git 작업본", en: "another git worktree inside" },
  "worktree.keep_reason.lock": { ko: "다른 까닭의 잠금(lock)", en: "locked for another reason" },
  "worktree.keep_reason.submodule": { ko: "초기화된 서브모듈", en: "an initialized submodule" },
  "worktree.keep_reason.unknown": { ko: "git 상태를 읽지 못함", en: "couldn't read the git state" },
  "worktree.kept_todo": { ko: "{project}: 합치지 않고 남은 작업 폴더 {count}개", en: "{project}: work folders left unmerged ({count})" },
  "worktree.kept_todo_detail": { ko: "닫은 팀장의 일이 아직 프로젝트에 합쳐지지 않았습니다. 필요한 일이면 합쳐 달라고 말하고, 아니면 앱 프로젝트 설정의 작업 폴더 목록에서 보관 후 삭제합니다.", en: "Work by staff you closed isn't in your project yet. If you need it, ask to have it merged. If not, archive and clear it from the work folder list in the app's project settings." },
  "worktree.kept_todo_closed": { ko: "남은 작업 폴더가 없어 닫았습니다", en: "Closed because no work folders are left" },
  "todo.disk_biggest": { ko: "용량을 많이 차지하는 폴더({at} 기준): {list}", en: "Largest folders (measured {at}): {list}" },
  "worktree.disk_todo_extra": { ko: "작업 폴더: 합치지 않고 남은 폴더 {kept}개 · 빌드 결과가 큰 폴더 {top}", en: "Work folders: {kept} left unmerged · largest build results {top}" },
  "worktree.archive_commit": { ko: "IAMCEO 보관: {name}", en: "IAMCEO archive: {name}" },
  "worktree.delete_left": { ko: "작업 폴더 {left}개는 지우지 않고 잠금만 풀어 일반 git 작업 폴더로 남겼습니다(지운 폴더 {removed}개). 터미널에서 git worktree list로 볼 수 있습니다", en: "Work folders not deleted: {left} (deleted: {removed}). They were only unlocked and left as plain git worktrees. See them in Terminal with git worktree list" },
  "worktree.delete_branches": { ko: "폴더 없이 남은 브랜치 {count}개는 지우지 않았습니다. 합치지 않은 커밋이 있을 수 있습니다: {names}", en: "Branches left without a work folder, not deleted: {count}. They may have commits that weren't merged: {names}" },
  // ---- 0.3.0 팀장별 작업본 ②: 턴 끝 점검(W9)·동시 상한 대기(W15)·위험한 git·파일 쓰기 막기의 까닭(W8, 훅 설정 파일에 그 언어의 틀을 박는다) ----
  "worktree.op_in_progress": { ko: "네 작업본에 진행 중인 rebase·merge·cherry-pick 이 있다({ops}). --continue 로 끝내거나 --abort 로 그만둔다", en: "Your worktree has a rebase, merge or cherry-pick in progress ({ops}). Finish it with --continue or stop it with --abort" },
  "worktree.branch_changed": { ko: "작업본 브랜치가 {branch}가 아니다(지금 {head}). 그 위에서 만든 커밋이 있으면 sha 를 적어 두고, git switch {branch} 로 돌아간 뒤 git merge <sha> 로 가져온다. 브랜치를 바꾸지 마라", en: "The worktree branch isn't {branch} (now {head}). If you made commits there, note their sha, go back with git switch {branch}, then bring them in with git merge <sha>. Don't change branches" },
  "worktree.wrote_base": { ko: "네 턴 동안 본판(프로젝트 폴더)에서 {files} 이 바뀌었다. 네가 한 것이면 같은 변경을 네 작업본 {worktree} 의 같은 상대 경로에 하고, 본판 쪽은 되돌리지 말고 보고에 적는다", en: "During your turn {files} changed in the main copy (the project folder). If you did it, make the same change at the same relative path in your worktree {worktree}, don't revert the main copy, and say so in your report" },
  "worktree.wrote_base_lead": { ko: "작업본 팀장 {name}의 턴 동안 본판이 바뀌었다: {files}. 대표나 다른 프로그램일 수도 있다. 본판에 커밋하지 않은 변경은 작업본 반영을 막을 수 있다", en: "The main copy changed during {name}'s turn in a worktree: {files}. It may be the owner or another program. Uncommitted changes in the main copy can block merging worktrees" },
  "worktree.run_limit_wait": { ko: "프로젝트의 작업본 팀장 동시 상한({used}/{limit})", en: "Project limit on staff working in worktrees at once ({used}/{limit})" },
  "worktree.guard_prefix": { ko: "IAMCEO 작업본 규칙: ", en: "IAMCEO worktree rule: " },
  "worktree.guard_stash": { ko: "git stash 는 쓰지 않는다(stash 는 모든 작업본이 함께 쓴다). 대신 지금 변경을 커밋한다.", en: "Don't use git stash (every worktree shares the stash). Commit the changes instead." },
  "worktree.guard_worktree": { ko: "작업본은 IAMCEO 서버가 만들고 지운다. git worktree·EnterWorktree·ExitWorktree 를 쓰지 않는다. 폴더가 없는데 저장소 파일을 고쳐야 하면 workspace 도구로 네 폴더를 받는다.", en: "IAMCEO's server makes and removes worktrees. Don't use git worktree, EnterWorktree or ExitWorktree. If you have no folder and need to change repository files, get your own with the workspace tool." },
  "worktree.guard_worktree_remove": { ko: "전에 스스로 만든 작업 폴더도 지우지 않는다. 무시된 파일(.env 등)과 브랜치에 없는 커밋은 경고 없이 함께 사라지고, 다른 팀장이 쓰는 폴더일 수도 있다. 치울 것이 있으면 경로와 남은 일을 PM 에게 알려 대표가 정하게 한다.", en: "Don't remove work folders, even ones made earlier by hand. Ignored files (.env and the like) and commits on no branch vanish without a warning, and another staff member may be using the folder. If one should go, tell the PM its path and what's left in it so the owner can decide." },
  "worktree.guard_agent_isolation": { ko: "하위 에이전트에 isolation(worktree·remote)을 주지 않는다. isolation 없이 지금 폴더에서 띄운다.", en: "Don't give sub-agents isolation (worktree or remote). Start them without isolation in this folder." },
  "worktree.guard_agent_cwd_own": { ko: "하위 에이전트는 네 작업본 {worktree} 안에서 띄운다.", en: "Start sub-agents inside your worktree {worktree}." },
  "worktree.guard_agent_cwd_shared": { ko: "하위 에이전트를 .worktrees/ 아래에서 띄우지 않는다(팀장마다의 작업본이다).", en: "Don't start sub-agents under .worktrees/ (those are each staff member's worktrees)." },
  "worktree.guard_clone": { ko: "이 프로젝트 저장소를 clone 하지 않는다. 사본(작업본)은 IAMCEO 서버가 만든다. 폴더가 없으면 workspace 도구로 받는다.", en: "Don't clone this project's repository. IAMCEO's server makes the copies (worktrees). If you have none, get one with the workspace tool." },
  "worktree.guard_clean": { ko: "git clean 의 -x·-X·-ff 는 쓰지 않는다(무시된 .env·다른 작업본까지 지운다). 추적하지 않는 파일만 지우려면 git clean -fd.", en: "Don't use -x, -X or -ff with git clean (it also deletes ignored .env files and other worktrees). To delete only untracked files, use git clean -fd." },
  "worktree.guard_push_force": { ko: "force push·--mirror·--all·--prune·지우는 push 는 쓰지 않는다. 브랜치 하나를 force 없이 push 한다.", en: "Don't force-push or use --mirror, --all, --prune or deleting pushes. Push one branch without force." },
  "worktree.guard_push_base": { ko: "기준 브랜치({base})로 push 하지 않는다. 본판 반영은 서버가 한다(PM 의 team_merge).", en: "Don't push to the base branch ({base}). The server merges into the main copy (the PM's team_merge)." },
  "worktree.guard_refs": { ko: "git {cmd} 는 쓰지 않는다(저장소의 참조·기록을 바꾼다).", en: "Don't use git {cmd} (it rewrites the repository's refs or history)." },
  "worktree.guard_config_own": { ko: "git config·git remote 를 바꾸지 않는다(.git/config 는 본판과 모든 작업본이 함께 쓴다). 읽기(--get·--list)만 한다.", en: "Don't change git config or git remote (.git/config is shared by the main copy and every worktree). Only read it (--get, --list)." },
  "worktree.guard_config_shared": { ko: "이 git 설정은 바꾸지 않는다(--global·--system 과 core·alias·user·branch·remote 같은 키는 모든 작업본과 서버 반영에 번진다).", en: "Don't change this git setting (--global, --system and keys like core, alias, user, branch and remote spread to every worktree and to server merges)." },
  "worktree.guard_dash_c": { ko: "git -c alias.*·core.* 는 쓰지 않는다. 편집기는 GIT_EDITOR 로 정한다.", en: "Don't use git -c alias.* or core.*. Set the editor with GIT_EDITOR." },
  "worktree.guard_repo_env_own": { ko: "--git-dir·--work-tree·GIT_DIR·GIT_WORK_TREE·GIT_COMMON_DIR·GIT_INDEX_FILE 을 쓰지 않는다. 네 작업본 {worktree} 에서 그대로 git 을 부른다.", en: "Don't use --git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR or GIT_INDEX_FILE. Run git as is in your worktree {worktree}." },
  "worktree.guard_repo_env_shared": { ko: "이 프로젝트 저장소에는 --git-dir·GIT_DIR 없이 프로젝트 폴더에서 git 을 부른다.", en: "For this project's repository, run git in the project folder without --git-dir or GIT_DIR." },
  "worktree.guard_branch_own": { ko: "브랜치를 바꾸거나 만들거나 지우지 않는다. 네 브랜치는 {branch} 하나다(돌아갈 때는 git switch {branch}). 파일 되돌리기는 git restore <파일>.", en: "Don't switch, create or delete branches. Your only branch is {branch} (go back with git switch {branch}). To restore a file, use git restore <file>." },
  "worktree.guard_branch_shared": { ko: "iamceo/ 브랜치와 기준 브랜치({base})는 지우거나 옮기지 않는다.", en: "Don't delete or move iamceo/ branches or the base branch ({base})." },
  "worktree.guard_pull": { ko: "원격을 받아 합치지 않는다(git pull). 본판의 새 변경은 git merge {base} 로 받는다.", en: "Don't pull from a remote (git pull). Take new changes from the main copy with git merge {base}." },
  "worktree.guard_remote_ref": { ko: "원격 브랜치(origin/… 등)를 받아 합치지 않는다. 본판의 새 변경은 git merge {base} 로 받는다.", en: "Don't merge remote branches (origin/… and the like). Take new changes from the main copy with git merge {base}." },
  "worktree.guard_add_force": { ko: "무시된 파일은 커밋하지 않는다(git add -f·--force). 저장소에 들어갈 파일만 git add <경로>.", en: "Don't commit ignored files (git add -f or --force). Add only files that belong in the repository with git add <path>." },
  "worktree.guard_outside_own": { ko: "본판과 다른 작업본에서는 읽기만 한다. 이 일은 네 작업본 {worktree} 에서 한다(명령 앞에 `cd {worktree} &&`).", en: "Only read in the main copy and in other worktrees. Do this in your worktree {worktree} (start the command with `cd {worktree} &&`)." },
  "worktree.guard_rm_repo": { ko: "{target} 는 지우지 않는다(저장소·본판·작업본 폴더다).", en: "Don't delete {target} (it's a repository, main copy, or worktree folder)." },
  "worktree.guard_write_base": { ko: "본판 파일은 고치지 않는다. 같은 파일을 네 작업본 경로 {suggest} 로 고친다.", en: "Don't edit files in the main copy. Edit the same file at your worktree path {suggest}." },
  "worktree.guard_write_other": { ko: "다른 팀장의 작업본은 읽기만 한다.", en: "Only read other staff members' worktrees." },
  "worktree.guard_write_shared": { ko: ".worktrees/ 아래 다른 팀장의 작업본은 고치지 않는다. 저장소 파일을 고치려면 workspace 도구로 네 폴더를 받는다.", en: "Don't change other staff members' worktrees under .worktrees/. To change repository files, get your own folder with the workspace tool." },
  "worktree.guard_write_git": { ko: "git 관리 파일(.git)은 직접 고치지 않는다.", en: "Don't edit git's own files (.git) directly." },
  // 0.4.0(S2): 추천안으로 먼저 하는 동안의 올리기·배포.
  "worktree.guard_provisional": { ko: "결재 #{decision} 의 추천안으로 먼저 하고 있거나 그 일을 바로잡는 동안에는 {cmd} 를 하지 않는다. 커밋까지만 하고 완료로 보고한다. 대표가 추천안을 고르면 풀린다.", en: "Don't run {cmd} while you are going ahead on the recommendation of decision #{decision}, or putting that work right. Stop at commits and report it done. This lifts when the owner picks the recommendation." },
  // ---- 0.3.0 팀장별 작업본 ③: 완료 보고의 서버 줄·지시 응답 줄(W10), 본판 반영 team_merge 와 그 기동 복구(W11, server/flows/worktree-merge.ts) ----
  "worktree.report_line": { ko: "[서버 확인] 작업본 {branch} · 본판({base})보다 {ahead}커밋 앞섬 · 커밋 안 한 변경 {dirty}", en: "[Server check] Worktree {branch} · {ahead} commits ahead of the main copy ({base}) · {dirty} uncommitted changes" },
  "worktree.uncommitted_on_done": { ko: "커밋 안 한 변경 {count}개({files}). 저장소에 들어갈 코드·시험·문서만 git add <경로> 로 골라 커밋하고, 산출물·스크린샷·임시 파일은 {out} 로 옮기거나 지운 뒤 다시 '완료' 로 보고한다(커밋하지 않은 변경은 본판에 들어가지 않는다)", en: "{count} uncommitted changes ({files}). Commit only the code, tests and docs that belong in the repository with git add <path>; move outputs, screenshots and temporary files to {out} or delete them, then post a done report again (uncommitted changes never reach the main copy)" },
  "worktree.unmerged_on_assign": { ko: "이 팀장의 작업본에 반영 안 된 커밋 {count}개가 있다. 관련 없는 일이면 반영(team_merge) 뒤에 맡기거나 2호를 띄운다", en: "This staff member's worktree has commits not merged yet: {count}. If this is unrelated work, assign it after the merge (team_merge) or start a second staff member" },
  "worktree.request_mix_on_assign": { ko: "반영 안 된 일은 요청 {old} 의 것이다. 이 지시({now})를 얹으면 두 요청이 한 번에 반영되고, 반영 근거인 대표 원문은 두 요청이 모두 생긴 뒤의 글이어야 한다", en: "The unmerged work belongs to request {old}. Adding this instruction ({now}) merges both requests together, and the owner's words used for the merge must come after both requests were made" },
  "worktree.shared_member_note": { ko: "이 팀장은 아직 작업본이 없다. 저장소 파일을 고치는 일이면 스스로 workspace 도구로 받는다", en: "This staff member doesn't have a worktree yet. If the work changes repository files, they get one with the workspace tool" },
  "worktree.merge_done": { ko: "반영했습니다: {base} ← {branch} (커밋 {commits}, 파일 {files}, {sha}). 들어간 커밋: {subjects}. push 는 하지 않았습니다", en: "Merged: {base} ← {branch} ({commits} commits, {files} files, {sha}). Commits merged: {subjects}. Nothing was pushed" },
  "worktree.merge_requests": { ko: "함께 반영된 요청: {list}", en: "Requests merged together: {list}" },
  "worktree.merge_more": { ko: "외 {count}개", en: "and {count} more" },
  "worktree.merge_after_done": { ko: "마지막 완료 보고 뒤의 커밋 {count}개도 함께 들어갔다", en: "{count} commits made after the last done report went in too" },
  "worktree.merge_no_done_report": { ko: "이 작업본의 완료 보고 기록이 없는 채로 반영했다", en: "Merged without a done report recorded for this worktree" },
  "worktree.merge_ff_later": { ko: "팀장 브랜치를 본판 끝으로 맞추는 일은 그 팀장이 쉬는 때 서버가 한다", en: "The server moves the staff member's branch to the main copy's tip when they are idle" },
  // 12-21 실측: 일하는 중이라 team_merge 를 거절당한(merge_member_working) 총괄·PM 을 그 팀장의 턴 끝에 한 번 깨우는 시스템 전달.
  "worktree.merge_member_idle": { ko: "{name:이} 쉬는 중이 되었다. team_merge 를 다시 부를 수 있다", en: "{name} is now idle. You can call team_merge again" },
  "worktree.merge_ff_blocked": { ko: "팀장 작업본을 본판 끝으로 맞추지 못했다: 본판이 새로 추적하는 경로가 그 작업본에 무시된 로컬 파일로 있다({count}개: {files}). 덮어쓰지 않았고 그 팀장에게 알렸다. 팀장이 그 파일을 옮기면 턴 끝에 서버가 맞춘다", en: "Couldn't bring the staff member's worktree up to the main copy's tip: paths the main copy now tracks exist as ignored local files in that worktree ({count}: {files}). They weren't overwritten and the staff member was told. Once they move them, the server catches up at the end of a turn" },
  "worktree.ff_ignored_blocked": { ko: "네 작업본을 본판 {base}의 끝으로 맞추지 못했다: 본판이 새로 추적하는 파일이 네 작업본에 무시된 로컬 파일로 있다({files}). 덮어쓰지 않았다. 그 파일을 다른 곳으로 옮기면 다음 턴 끝에 서버가 맞춘다", en: "Couldn't bring your worktree up to the tip of {base}: files the main copy now tracks exist as ignored local files in your worktree ({files}). They weren't overwritten. Move them elsewhere and the server catches up at the end of your next turn" },
  "worktree.merge_kept_cleared": { ko: "닫힌 팀장의 남은 작업본을 지웠다", en: "The closed staff member's kept worktree was cleared" },
  "worktree.merge_kept_left": { ko: "닫힌 팀장의 작업본은 남겼다({reasons}). 대표가 앱 프로젝트 설정의 작업 폴더 목록에서 보관하고 치운다", en: "The closed staff member's worktree was kept ({reasons}). The owner archives and clears it from the work folder list in the app's project settings" },
  "worktree.merge_auto_tell": { ko: "대표에게 묻지 않고 반영했다. owner_notify(맡은 요청이면 완료, 아니면 알림)로 무엇이 달라졌고 프로젝트에 합쳤다는 것을 한 번 알린다. 대표가 되돌려 달라고 하면 그 팀장에게 작업본에서 git revert -m 1 {sha} 를 맡기고, 완료 보고를 받아 다시 반영한다", en: "Merged without asking the owner. Tell them once with owner_notify (done for a request, otherwise a notice) what changed and that it's in the project. If they want it undone, have that staff member run git revert -m 1 {sha} in the worktree, then merge again after the done report" },
  "worktree.merge_auto_dependency": { ko: "의존성이 바뀌었다. 그 알림에 무엇이 더해지거나 바뀌었는지 함께 적는다", en: "Dependencies changed. Say in that notice what was added or changed" },
  "worktree.merge_revert_hint": { ko: "되돌리려면 본판에서 git revert -m 1 {sha}", en: "To undo it: git revert -m 1 {sha} in the main copy" },
  "worktree.merge_activity": { ko: "프로젝트에 합침 {sha} · 커밋 {commits} · 파일 {files} · 요청 {requests} · 되돌리기 git revert -m 1 {sha}", en: "Merged into the project {sha} · {commits} commits · {files} files · requests {requests} · undo with git revert -m 1 {sha}" },
  "worktree.merge_conflict": { ko: "충돌이라 반영하지 않았다: {files}. team_assign 으로 그 팀장에게 \"작업본에서 git merge {base} 로 받아 충돌을 풀고 시험·커밋 뒤 다시 완료 보고\"를 맡긴다. 두 번 실패하면 이 파일 목록을 붙여 ask 로 대표에게 묻는다", en: "Conflicts, so nothing was merged: {files}. Use team_assign to have that staff member \"run git merge {base} in the worktree, resolve the conflicts, test, commit and report done again\". If it fails twice, ask the owner (ask) with this file list" },
  "worktree.merge_conflict_kept": { ko: "충돌이라 반영하지 않았다: {files}. 닫힌 팀장의 작업본이라 풀 팀장이 없다. ask 로 대표에게 묻는다(대표는 앱 프로젝트 설정의 작업 폴더 목록에서 보관하고 치울 수 있다)", en: "Conflicts, so nothing was merged: {files}. It's a closed staff member's worktree, so no staff member can resolve them. Ask the owner (ask); they can archive and clear it from the work folder list in the app's project settings" },
  "worktree.merge_recovered": { ko: "서버가 다시 켜지기 전에 {name}의 반영이 끝났다({branch} → {base}, {sha})", en: "{name}'s merge finished before the server restarted ({branch} → {base}, {sha})" },
  "worktree.merge_reverted_on_restart": { ko: "{name}의 반영 중 서버가 다시 켜져 본판을 되돌렸다. 다시 team_merge 를 부른다", en: "The server restarted during {name}'s merge, so the main copy was put back. Call team_merge again" },
  "worktree.merge_touched": { ko: "{name}의 반영 중 서버가 다시 켜졌고 그사이 본판이 바뀌어 손대지 않았다. 본판 상태(git status)를 확인한다", en: "The server restarted during {name}'s merge and the main copy changed meanwhile, so it was left alone. Check the main copy (git status)" },
  "worktree.merge_left_dirty": { ko: "{name}의 반영을 되돌리지 못해 본판({path})이 합치는 중 상태로 남았다. 서버는 더 손대지 않고 대표 할 일로 알렸다", en: "{name}'s merge couldn't be undone, so the main copy ({path}) was left mid-merge. The server won't touch it further and added a to-do for the owner" },
  // 0.4.0(S5) 반영 카드의 결과. PM 에게만.
  "worktree.card_why.pr": { ko: "PR 이 열려 있음", en: "a PR is open" },
  "worktree.card_why.not_done": { ko: "마지막 커밋까지 완료로 보고하지 않음", en: "the latest commit wasn't reported as done" },
  "worktree.card_why.kept": { ko: "닫은 팀장의 남은 작업 폴더임", en: "it's a closed staff member's kept worktree" },
  "worktree.card_why.branch": { ko: "일을 시작한 뒤 프로젝트 폴더가 다른 브랜치로 옮겨 감", en: "the project folder moved to another branch after the work started" },
  "worktree.card_why.dropped": { ko: "취소한 요청의 일이 들어 있음", en: "it includes a request the owner canceled" },
  "worktree.card_why.held": { ko: "대표가 이 일을 합치자는 물음에 아직 좋다고 하지 않음", en: "the owner was asked about merging this and hasn't agreed" },
  "worktree.card_why.secret_history": { ko: "중간 커밋에 비밀 값으로 보이는 글이 있거나 확인하지 못함", en: "an earlier commit has text that looks like a secret, or couldn't be checked" },
  "worktree.card_why.big": { ko: "커밋 100개나 파일 300개를 넘거나 원격에서 온 커밋이 있음", en: "over 100 commits or 300 files, or commits from a remote" },
  "worktree.card_why.lines": { ko: "바뀐 줄이 5,000줄을 넘음", en: "over 5,000 changed lines" },
  "worktree.card_why.large_history": { ko: "중간 커밋에 5MB가 넘는 파일이 있거나 확인하지 못함", en: "an earlier commit has a file over 5 MB, or couldn't be checked" },
  "worktree.card_why.submodule": { ko: "하위 모듈이 가리키는 커밋이 바뀜", en: "a submodule points to a different commit" },
  "worktree.card_why.others": { ko: "아직 본판에 없는 다른 팀장의 커밋이 섞여 있음", en: "it includes another staff member's commits that aren't in the main copy yet" },
  "worktree.card_why.diverged": { ko: "프로젝트 폴더와 원격이 갈라져 있음(서로 없는 커밋이 있음)", en: "the project folder and its remote have diverged" },
  "worktree.card_why.review": { ko: "완료 보고 뒤에 대표가 코드에 의견을 달았음. 고쳐서 다시 완료로 보고받은 뒤 반영한다", en: "the owner commented on the code after the done report. Have it fixed and reported done again before merging" },
  "worktree.undelivered_item": { ko: "{name}({id}, 커밋 {count}개)", en: "{name} ({id}, {count} commits)" },
  "worktree.undelivered": { ko: "끝난 일이 아직 본판에 없다: {list}. 확인하고 team_merge 로 반영하거나, 대표가 정할 일이면 team_merge(ask: true, summary)로 카드를 올린다. 일부러 두는 것이면 그 까닭을 보고에 적는다", en: "Finished work isn't in the main copy yet: {list}. Check it and merge with team_merge, or post a card with team_merge(ask: true, summary) if the owner should decide. If you're leaving it on purpose, say why in your report" },
  "worktree.undelivered_free": { ko: "막혔던 반영을 이제 다시 할 수 있다: {list}. team_merge 를 다시 부르거나 카드를 올린다", en: "A blocked merge can be tried again: {list}. Call team_merge again or post a card" },
  "worktree.left_unfinished": { ko: "{name:이} 끝맺지 않은 일을 두고 잠들었다(커밋 {ahead}개, 커밋 안 한 파일 {dirty}개). 이어서 맡기거나 정리하게 한다", en: "{name} went to sleep with unfinished work ({ahead} commits, {dirty} uncommitted files). Assign the rest or have it cleaned up" },
  "worktree.merge_card_asked": { ko: "반영 카드 #{id} 를 올렸다(파일 {files}, 커밋 {commits}). 대표가 누르면 서버가 반영하고 결과를 알려 준다. 말로 답하면 그 답이 너에게 오고, 그때는 네가 team_merge 를 부른다. 그때까지 이 작업본에 team_merge 를 다시 부르지 않는다. 그 팀장의 커밋이 늘면 카드를 다시 올린다. 턴을 끝낸다", en: "Posted merge card #{id} ({files} files, {commits} commits). When the owner presses Merge, the server merges and tells you the result. If the owner answers in words, you'll get that answer and you call team_merge yourself. Don't call team_merge for this worktree until then. If the staff member adds commits, post the card again. End your turn" },
  // 비서가 옮긴 말이나 메모로 온 '반영하기'. 서버는 단추로 누른 것만 맡는다.
  "worktree.merge_card_relayed": { ko: "이 답은 서버가 반영하지 않는다. 대표 원문이 반영하라는 뜻이면 그 원문을 user_quote 에 실어 네가 지금 team_merge 를 부른다. 카드를 올린 뒤 커밋이 늘었으면 새 카드를 올린다", en: "The server doesn't merge on this answer. If the owner's words mean to merge, call team_merge now yourself with those words in user_quote. If commits were added after the card, post a new card" },
  "worktree.merge_card_said_moved": { ko: "대표가 카드에 답한 뒤 커밋이나 이어진 요청이 달라져 합치지 않았습니다. 대표가 본 내용과 다르니 바뀐 것을 확인하고 team_merge(ask: true, summary)로 새 카드를 올립니다", en: "Commits or linked requests have changed since the card the owner answered, so nothing was merged. It isn't what the owner saw: check what changed and post a new card with team_merge(ask: true, summary)" },
  "worktree.merge_card_said_branch": { ko: "대표가 답한 카드에 적힌 브랜치 {branch} 가 아닌 다른 브랜치에 프로젝트 폴더가 있어 합치지 않았습니다. 지금 브랜치에 넣을 것이면 team_merge(ask: true, summary)로 새 카드를 올립니다", en: "The project folder isn't on {branch}, the branch on the card the owner answered, so nothing was merged. To merge into the current branch, post a new card with team_merge(ask: true, summary)" },
  "worktree.merge_card_hint": { ko: "받은 답이 없으면 ask 대신 team_merge(ask: true, summary)로 반영 카드를 올립니다", en: "If the owner hasn't answered yet, post a merge card with team_merge(ask: true, summary) instead of ask" },
  "worktree.merge_card_done": { ko: "대표가 반영 카드 #{id} 를 눌러 {name}의 작업을 반영했다", en: "The owner pressed the button on merge card #{id}, and {name}'s work was merged" },
  "worktree.merge_card_already": { ko: "대표가 반영 카드 #{id} 를 눌렀는데, {name}의 작업은 이미 본판에 들어 있어 다시 반영하지 않았다. 이 카드는 끝났다", en: "The owner pressed the button on merge card #{id}, but {name}'s work was already in the main copy, so it wasn't merged again. This card is finished" },
  "worktree.merge_card_unreadable": { ko: "대표에게 보일 '확인할 것'을 알 수 없어 반영 카드를 올리지 않았습니다. 잠시 뒤 다시 올리고, 계속 안 되면 ask 로 물어 받은 답을 user_quote 에 싣습니다", en: "The merge card wasn't posted because there's no way to show the owner what to check. Try again in a moment; if it keeps failing, ask with ask and put the answer in user_quote" },
  "worktree.merge_card_failed": { ko: "대표가 반영 카드 #{id}({name})를 눌렀지만 반영하지 못했다. 까닭을 풀고 카드를 다시 올린다", en: "The owner pressed the button on merge card #{id} ({name}), but it couldn't be merged. Fix the cause and post the card again" },
  "worktree.merge_card_moved": { ko: "대표가 반영 카드 #{id}({name})를 눌렀지만, 카드를 올린 뒤 커밋이나 이어진 요청이 늘어 반영하지 않고 다시 열었다. 바뀐 내용을 확인하고 team_merge(ask: true, summary)로 새 카드를 올린다(앞 카드는 서버가 닫는다)", en: "The owner pressed the button on merge card #{id} ({name}), but commits or linked requests were added after it was posted, so nothing was merged and the card was reopened. Check what changed and post a new card with team_merge(ask: true, summary); the server closes the old one" },
  "worktree.merge_card_branch": { ko: "대표가 반영 카드 #{id}({name})를 눌렀지만, 카드에 적힌 브랜치 {branch} 가 아닌 다른 브랜치에 프로젝트 폴더가 있어 반영하지 않고 다시 열었다. 프로젝트 폴더를 {branch} 로 되돌리거나, 지금 브랜치에 넣을 것이면 team_merge(ask: true, summary)로 새 카드를 올린다(앞 카드는 서버가 닫는다)", en: "The owner pressed the button on merge card #{id} ({name}), but the project folder isn't on {branch}, the branch on the card, so nothing was merged and the card was reopened. Put the project folder back on {branch}, or post a new card with team_merge(ask: true, summary) if the work should go into the current branch; the server closes the old one" },
  "worktree.merge_card_cancelled": { ko: "카드를 올린 뒤 대표가 취소한 요청이 이 작업본에 들어 있다. 그 변경을 빼거나 대표에게 확인한다", en: "This worktree includes a request the owner canceled after the card was posted. Take that change out, or check with the owner" },
  // 0.4.0(S5) 작업본끼리의 겹침(server/worktree-overlap.ts). PM 에게만, 깨우지 않는다.
  "worktree.overlap": { ko: "작업본 겹침({a}, {b}): 두 팀장이 같은 파일을 고쳤다. {files}", en: "Overlapping worktrees ({a}, {b}): both staff members changed the same files. {files}" },
  "worktree.overlap_conflict": { ko: "충돌 예상({a}, {b}): 두 팀장이 고친 같은 파일이 합쳐지지 않는다. {files}. 먼저 끝나는 쪽을 반영하고, 다른 쪽에는 본판을 받아 풀게 한다", en: "Conflict expected ({a}, {b}): both staff members changed the same files in ways that don't merge. {files}. Merge whichever finishes first, then have the other staff member take in the main copy and resolve it" },
  "worktree.overlap_base": { ko: "충돌 예상({a}, 본판 {b}): 본판에 들어간 변경과 합쳐지지 않는다. {files}. 그 팀장에게 본판을 받아 풀게 한다", en: "Conflict expected ({a}, main copy {b}): the work doesn't merge with changes already in the main copy. {files}. Have that staff member take in the main copy and resolve it" },
  // merge.autostash 를 켠 저장소에서 반영이 도중에 멈춰, git 이 치워 둔 대표의 변경을 되돌리지 못했다.
  "worktree.merge_autostash_left": { ko: "본판({path})에서 고치던 저장 안 된 변경을 반영하는 동안 git 이 치워 두었는데, 되돌리지 못해 git stash({sha})에 남아 있다. 대표 할 일로 알렸다. 그 변경을 지우지 않는다", en: "During the merge, git set aside uncommitted changes in the main copy ({path}). They couldn't be put back and are still in git stash ({sha}). A to-do was added for the owner. Don't delete them" },
  "worktree.merge_autostash_todo": { ko: "프로젝트 폴더 {path}에서 고치던 변경 사항이 git stash에 남아 있습니다", en: "Changes you were making in the project folder {path} are in git stash" },
  "worktree.merge_autostash_todo_detail": { ko: "팀장의 작업을 합치는 동안 git이 커밋하지 않은 변경 사항을 잠시 보관했는데, 다시 적용하지 못했습니다. 변경 사항은 지워지지 않았습니다. 터미널에서 git stash list로 확인하고 git stash apply {sha}로 다시 적용합니다.", en: "While a staff member's work was being merged, git set aside your uncommitted changes and they couldn't be put back. Nothing was lost. Check with git stash list in a terminal, then run git stash apply {sha} to put them back." },
  "worktree.merge_left_dirty_todo": { ko: "프로젝트 폴더 {path}가 합치던 도중에 멈춘 상태로 남았습니다", en: "The project folder {path} was left mid-merge" },
  "worktree.merge_left_dirty_todo_detail": { ko: "터미널에서 git status 로 확인합니다. 합치기를 그만두려면 git merge --abort, 남은 index.lock 은 다른 git 이 돌지 않을 때만 지웁니다.", en: "Check it with git status in a terminal. To stop the merge run git merge --abort; delete a leftover index.lock only when no other git is running." },
  // ---- 0.4.0(S9) 켜 둔 프로그램(server/runs.ts). card.* 는 대표에게, run.* 는 그 팀장에게 깨우지 않고 ----
  "card.run_start.title": { ko: "{name:이} 프로그램을 켜도 될까요?", en: "Let {name} start a program?" },
  "card.run_start": { ko: "켜면 끌 때까지 계속 실행됩니다. 24시간 동안 쓰지 않으면 자동으로 꺼집니다.\n\n{fence}\n{command}\n{fence}\n\n폴더: {folder}", en: "It keeps running until someone stops it, or until it goes unused for 24 hours.\n\n{fence}\n{command}\n{fence}\n\nFolder: {folder}" },
  "card.run_start.option_on": { ko: "켜기", en: "Start it" },
  "card.run_start.option_off": { ko: "켜지 않기", en: "Don't start it" },
  "card.run_start_gone": { ko: "프로그램을 켤 필요가 없어져 닫았습니다", en: "Closed because the program is no longer needed" },
  "run.crashed": { ko: "켜 둔 프로그램이 스스로 꺼졌다: {name}(종료 코드 {code}). 서버는 다시 켜지 않는다. 까닭은 run logs 로 본다", en: "The program '{name}' stopped on its own (exit code {code}). It won't restart by itself. Use run logs to see why" },
  "run.ended": { ko: "켜 둔 프로그램이 일을 마치고 끝났다: {name}", en: "The program '{name}' finished and exited" },
  "run.idle": { ko: "24시간 동안 쓰지 않은 프로그램을 껐다: {name}. 필요하면 run start 로 다시 켠다", en: "The program '{name}' went unused for 24 hours, so it was stopped. Use run start if you need it again" },
  "run.start_failed": { ko: "대표가 허락했지만 프로그램을 켜지 못했다: {name}. {reason}", en: "The owner allowed it, but '{name}' couldn't be started: {reason}" },
  // ---- 0.4.0 예약(server/schedule-runs.ts). 비서(본사는 본사 AI)의 이름으로 남긴다. 제때 하지 못한 까닭은 서버가 늘 알지 못해 말하지 않는다 ----
  "chat.schedule_missed_one": { ko: "{when}에 잡아 둔 '{title}' 예약을 제때 실행하지 못했어요. 지금 할까요?", en: "I couldn't run '{title}' as scheduled ({when}). Should I do it now?" },
  "chat.schedule_missed_repeat": { ko: "{when} '{title}' 예약을 제때 실행하지 못해 이번에는 건너뛰었어요. 다음은 {next}에 할게요.", en: "I missed '{title}' ({when}), so I'm skipping this one. Next is {next}." },
  "chat.schedule_missed_many": { ko: "예약 {count}건을 제때 실행하지 못했어요. 지금 할 것이 있으면 말해 주세요.", en: "{count} scheduled tasks didn't run on time. Tell me if any should run now." },
  "chat.schedule_skipped": { ko: "지난번 '{title}' 일이 아직 안 끝나서 이번에는 건너뛰었어요. 다음은 {next}에 할게요.", en: "The last '{title}' isn't finished, so I skipped this one. Next is {next}." },
  // ---- 0.4.0 대화창에서 사이트 로그인(server/site-login/sessions.ts). 카드의 글은 로그인 칸을 그리지 못하는 옛 앱이 읽는다 ----
  "card.site_login_own.title": { ko: "{host} 로그인이 필요해요", en: "Sign in to {host}" },
  "card.site_login_aside.title": { ko: "{host} 로그인이 필요해요", en: "Sign in to {host}" },
  "card.site_login_custom.title": { ko: "{host} 로그인이 필요해요", en: "Sign in to {host}" },
  // 0.4.0 앱의 사전에는 card.site_login 이 'Aside 에서 로그인' 이라는 다른 글로 들어 있다. 이름을 새로 지어, 모르는 앱은 서버가 적은 글을 그대로 보인다.
  "card.site_login_own": { ko: "로그인 필요 이유: {reason}\n\nIAMCEO 앱을 최신 버전으로 업데이트하면 이 카드에서 바로 로그인할 수 있어요. 비밀번호는 대화나 메모에 적지 마세요.", en: "Why sign-in is needed: {reason}\n\nUpdate the IAMCEO app to the latest version to sign in right from this card. Don't write your password in the chat or in a note." },
  // 0.5.0: 고른 브라우저가 Aside 일 때, 직접 정한 것일 때. 옛 앱에서도 Mac 에서 로그인한 뒤 누르면 된다.
  "card.site_login_aside": { ko: "로그인 필요 이유: {reason}\n\nMac의 Aside에서 **{host}**에 직접 로그인한 뒤 '로그인했어요'를 눌러 주세요. 비밀번호는 대화나 메모에 적지 마세요.", en: "Why sign-in is needed: {reason}\n\nSign in to **{host}** yourself in Aside on your Mac, then press “I've signed in”. Don't write your password in the chat or in a note." },
  "card.site_login_custom": { ko: "로그인 필요 이유: {reason}\n\nMac의 {browser}에서 **{host}**에 직접 로그인한 뒤 '로그인했어요'를 눌러 주세요. 비밀번호는 대화나 메모에 적지 마세요.", en: "Why sign-in is needed: {reason}\n\nSign in to **{host}** yourself in {browser} on your Mac, then press “I've signed in”. Don't write your password in the chat or in a note." },
  "card.site_login.option_done": { ko: "로그인했어요", en: "I've signed in" },
  "card.site_login.option_skip": { ko: "로그인하지 않기", en: "Don't sign in" },
  "card.site_login_update": { ko: "아직 로그인되지 않았어요. 앱을 업데이트하면 이 카드에서 로그인할 수 있어요", en: "Not signed in yet. Update the app to sign in from this card" },
  "card.site_login_not_yet": { ko: "아직 로그인되지 않았어요. Mac의 Aside에서 로그인한 뒤 다시 눌러 주세요", en: "Not signed in yet. Sign in with Aside on your Mac, then press the button again" },
  "card.site_login_unsure": { ko: "로그인됐는지 확인하지 못했어요. 로그인된 것이 맞으면 한 번 더 눌러 주세요", en: "Couldn't confirm the sign-in. If you're signed in, press the button again" },
  "card.site_login_no_aside": { ko: "이 Mac에서 Aside를 찾지 못했어요. 설정에서 IAMCEO 브라우저로 바꾸면 이어서 할 수 있어요", en: "Aside wasn't found on this Mac. Switch to the IAMCEO browser in Settings to continue" },
  "card.site_login_gone": { ko: "이 카드로는 로그인할 수 없어 닫았어요", en: "Closed because this card can't be used to sign in" },
  "card.site_login_refused": { ko: "사이트에서 이 브라우저의 로그인을 막아 닫았어요", en: "Closed because the site doesn't accept sign-ins from this browser" },
  "card.site_login_restarted": { ko: "확인하던 중에 서버가 다시 시작됐어요. 한 번 더 눌러 주세요", en: "The server restarted while checking. Press the button again" },
  // 로그인 카드의 답을 말하는 글에는 누가 요청했는지 적지 않는다(보통 결재는 card.reopen_stopped, chat.owner_answer_late_plain, chat.owner_delivery_behind).
  "card.site_login_stopped": { ko: "전달이 중단된 응답입니다. 전달되지 않았을 수 있으니 다시 결정해 주세요", en: "You stopped delivering this answer, so it may not have arrived. Please decide again" },
  "chat.site_login_skip_late": { ko: "'로그인하지 않기' 답이 30분 넘게 전달되지 않았습니다. 팀 화면에서 상태를 확인해 주세요.", en: "Your “Don't sign in” answer has not been delivered for over 30 minutes. Check the status in Team." },
  "chat.site_login_skip_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.site_login_skip_behind": { ko: "'로그인하지 않기' 답은 지금 하는 일이 끝나면 전달됩니다.", en: "Your “Don't sign in” answer goes in when the current work ends." },
  "chat.site_login_skip_behind.title": { ko: "전달 대기", en: "Delivery waiting" },
  "card.github_connect.title": { ko: "GitHub 연결이 필요해요", en: "Connect GitHub" },
  // 이 카드를 모르는 앱이 보는 글이다. 아는 앱은 제 화면을 그린다.
  "card.github_connect": { ko: "GitHub 계정을 연결해 주세요. 로그인은 GitHub 화면에서 하고, 비밀번호는 IAMCEO에 보이지 않아요.\n\nIAMCEO 앱을 최신 버전으로 업데이트하면 이 카드에서 바로 연결할 수 있어요.", en: "Connect your GitHub account. You sign in on GitHub, and IAMCEO never sees your password.\n\nUpdate the IAMCEO app to the latest version to connect right from this card." },
  "card.github_connect.option_done": { ko: "연결했어요", en: "I've connected it" },
  "card.github_connect.option_skip": { ko: "연결하지 않기", en: "Don't connect" },
  "card.github_connect_update": { ko: "아직 연결되지 않았어요. 앱을 업데이트하면 이 카드에서 연결할 수 있어요", en: "Not connected yet. Update the app to connect from this card" },
  "chat.github_connect": { ko: "GitHub를 연결하면 하던 일을 이어서 할게요.", en: "Connect GitHub and I'll pick up where we left off." },
  "chat.github_connected": { ko: "@{account} 연결됐어요. 하던 일을 이어서 할게요.", en: "Connected as @{account}. I'll pick up where we left off." },
  "chat.github_connect_skip_late": { ko: "'연결하지 않기' 답이 30분 넘게 전달되지 않았습니다. 팀 화면에서 상태를 확인해 주세요.", en: "Your “Don't connect” answer has not been delivered for over 30 minutes. Check the status in Team." },
  "chat.github_connect_skip_late.title": { ko: "대표님 메시지 전달 지연", en: "Delivery delayed" },
  "chat.github_connect_skip_behind": { ko: "'연결하지 않기' 답은 지금 하는 일이 끝나면 전달됩니다.", en: "Your “Don't connect” answer goes in when the current work ends." },
  "chat.github_connect_skip_behind.title": { ko: "전달 대기", en: "Delivery waiting" },
  "chat.site_login": { ko: "{host}에 로그인하면 하던 일을 이어서 할게요.", en: "Sign in to {host} and I'll pick up where we left off." },
  "chat.site_login_refused": { ko: "{host}에서 IAMCEO 브라우저의 로그인을 막고 있어요. 다시 해도 로그인되지 않아 카드를 닫았고, 다른 방법이 있는지 찾아볼게요.", en: "{host} doesn't accept sign-ins from the IAMCEO browser. Trying again won't help, so I closed the card and will look for another way." },
  "chat.site_login_refused_aside": { ko: "{host}에서 Aside의 로그인을 막고 있어요. 다시 해도 로그인되지 않아 카드를 닫았고, 다른 방법이 있는지 찾아볼게요.", en: "{host} doesn't accept sign-ins from Aside. Trying again won't help, so I closed the card and will look for another way." },
  "chat.site_login_new": { ko: "{host}에 로그인이 필요해요. IAMCEO에서 처음 로그인하는 사이트라 주소가 맞는지 먼저 확인해 주세요.", en: "Sign-in is needed for {host}. It's your first sign-in on this site through IAMCEO, so check that the address is right." },
  // ---- 0.4.0(S12, A-8) 입력칸에 남은 글(server/cards/draft-clear.ts). 비서 모드를 켠 프로젝트에만 있다 ----
  "card.draft_clear.title": { ko: "{name}에게 지시가 전달되지 않고 있어요", en: "Instructions can't reach {name}" },
  "card.draft_clear": { ko: "터미널 입력창에 쓰던 글이 남아 있어요: \"{text}\"\n\n지우면 기다리던 지시가 이어서 전달돼요. 지운 글은 팀장 활동에 남겨 둘게요.", en: "There is unsent text in the terminal's input box: \"{text}\"\n\nIf you clear it, the waiting instructions will go in. The cleared text is kept in the staff member's activity." },
  "card.draft_clear.option_clear": { ko: "지우고 이어서 전달", en: "Clear it and continue" },
  "card.draft_clear.option_keep": { ko: "그대로 두기", en: "Leave it" },
  "card.draft_clear_gone": { ko: "입력창의 글이 없어지거나 바뀌어 닫았습니다", en: "Closed because the text in the input box is gone or has changed" },
  "chat.draft_stuck": { ko: "{name}에게 지시가 전달되지 않고 있어요. 터미널 입력창에 붙여 넣은 글이나 긴 글이 남아 있는데, 앱에서 지우면 되살릴 수 없어서 그대로 두었어요. 터미널에서 그 글을 보내거나 지우면 이어서 전달돼요.", en: "Instructions can't reach {name}. Pasted or long text is left in the terminal's input box, and it was left alone because it couldn't be recovered if the app cleared it. Send or clear that text in the terminal and they will go in." },
  "activity.draft_cleared": { ko: "입력창에 남아 있던 글을 지우고 기다리던 전달을 이어 넣습니다. 지운 글: {text}", en: "Cleared the text left in the input box; waiting deliveries continue. Cleared text: {text}" },
  "activity.draft_clear_busy": { ko: "지금은 입력창의 글을 지울 수 없어 그대로 두었습니다(일하는 중이거나 터미널을 직접 조작하는 중)", en: "The text in the input box was left as is because it can't be cleared right now (working, or the terminal is under direct control)" },
  "activity.draft_clear_unknown": { ko: "입력창의 글을 지웠는지 확인하지 못했습니다. 터미널에서 확인해 주세요", en: "Couldn't confirm that the text in the input box was cleared. Check the terminal" },
  // ---- 0.4.0(S3) 빌드 줄(server/build-lane.ts). activity.* 는 활동, build.* 는 그 팀장의 CLI 에게 ----
  "activity.build_waited": { ko: "다른 빌드가 끝나기를 {minutes}분 기다린 뒤 시작했습니다: {label}", en: "Started after waiting {minutes} min for another build: {label}" },
  "activity.build_waited_out": { ko: "다른 빌드가 {minutes}분 넘게 끝나지 않아 더 기다리지 않고 시작했습니다: {label}", en: "Another build was still running after {minutes} min, so this one started without waiting any longer: {label}" },
  "activity.build_waiting_ahead": { ko: "앞의 빌드가 끝나지 않아 {minutes}분째 기다리고 있습니다: {label}", en: "Waiting {minutes} min so far for an earlier build to finish: {label}" },
  "activity.build_waiting_alone": { ko: "단독 실행 작업이 끝나지 않아 {minutes}분째 기다리고 있습니다: {label}", en: "Waiting {minutes} min so far for a job that has to run alone: {label}" },
  "activity.build_waiting_memory": { ko: "이 Mac의 메모리에 여유가 없어 {minutes}분째 기다리고 있습니다: {label}", en: "Waiting {minutes} min so far because this Mac is short on memory: {label}" },
  "activity.build_waiting_disk": { ko: "이 Mac의 저장 공간이 부족해 {minutes}분째 기다리고 있습니다: {label}", en: "Waiting {minutes} min so far because this Mac is low on storage: {label}" },
  "activity.build_waiting_busy": { ko: "다른 작업이 이 Mac의 CPU를 모두 쓰고 있어 {minutes}분째 기다리고 있습니다: {label}", en: "Waiting {minutes} min so far because other work is using all of this Mac's CPU: {label}" },
  "build.new_message": { ko: "새 글이 왔습니다. 읽고 나서 필요하면 빌드를 다시 하세요.", en: "A new message has arrived. Read it, then run the build again if you still need it." },
  "build.disk_critical": { ko: "이 Mac의 저장 공간이 {free}뿐이라 빌드를 시작하지 않았습니다. 직접 만든 빌드 결과부터 정리한 뒤 다시 하세요.", en: "This Mac has only {free} free, so the build wasn't started. Clean up build output you created, then try again." },
  "build.hand_off": { ko: "이 Mac이 다른 무거운 일로 바빠 아직 시작하지 않았습니다(앞에 {ahead}개, {minutes}분쯤 더). 이 명령을 run의 job: \"heavy\"로 맡기면 차례가 될 때 서버가 돌리고 끝나면 알려 줍니다. 그동안 다른 일을 하거나 턴을 끝내세요. 셸로 다시 부르면 선 자리 그대로 기다립니다.", en: "This Mac is busy with other heavy work, so this hasn't started yet ({ahead} ahead, about {minutes} more min). Hand this command to run with job: \"heavy\" and the server will run it when it's its turn and tell you when it ends. Meanwhile do something else or end your turn. If you call it from the shell again, it keeps its place and waits." },
  "build.hand_off_waited": { ko: "이 Mac이 다른 무거운 일로 바빠 {minutes}분을 기다려도 차례가 오지 않았습니다(앞에 {ahead}개). 이 명령을 run의 job: \"heavy\"로 맡기면 선 자리 그대로 기다렸다가 서버가 돌리고 끝나면 알려 줍니다. 그동안 다른 일을 하거나 턴을 끝내세요. 셸로 다시 부르면 더 기다리지 않고 시작하지만, 도는 일과 겹쳐 모두 느려집니다.", en: "This Mac is busy with other heavy work, and after {minutes} min it still isn't this command's turn ({ahead} ahead). Hand it to run with job: \"heavy\": it keeps its place, and the server will run it when it's its turn and tell you when it ends. Meanwhile do something else or end your turn. If you call it from the shell again, it starts without waiting, but it overlaps the running work and slows everything down." },
  "build.program_waiting": { ko: "다른 빌드가 끝나기를 기다립니다. 차례가 되면 시작합니다.", en: "Waiting for another build to finish. This starts when it's its turn." },
  // ---- 서버의 Mac 스크립트 알림(osascript) 전용. 앱 표에는 넣지 않는다 ----
  "notice.api_usage.title": { ko: "API 연결·사용 한도", en: "Internet connection · usage limit" },
  "notice.approval_wait.title": { ko: "{name} 승인 대기", en: "{name} is waiting for approval" },
  "notice.tool_card_unanswered": { ko: "도구 승인 요청에 답이 없어 카드를 닫았습니다. 터미널의 승인 창에서 답해 주세요", en: "No answer to the tool approval request, so the card was closed. Answer at the approval prompt in the terminal" },
  "notice.start_failed.title": { ko: "{name} 세션 시작 실패", en: "{name} session didn't start" },
  "notice.account_seen.title": { ko: "{cli} 계정이 바뀌었습니다", en: "{cli} account changed" },
  "notice.account_seen": { ko: "IAMCEO 밖에서 바뀐 로그인을 확인했습니다. 떠 있는 세션을 같은 대화로 새 계정에 다시 엽니다", en: "A sign-in changed outside IAMCEO. Running sessions reopen the same conversation on the new account" },
  "notice.start_slow.title": { ko: "{name} 시작 지연", en: "{name} is slow to start" },
  "notice.start_login": { ko: "로그인하지 않아 시작하지 못하고 있을 수 있습니다. 터미널을 열거나 설정의 AI 계정에서 로그인해 주세요", en: "It may be stuck because you're not signed in. Open the terminal, or sign in from AI accounts in Settings" },
  "notice.start_slow": { ko: "시작이 늦어지고 있습니다. 터미널을 열어 화면을 확인해 주세요", en: "Starting is taking long. Open the terminal and check the screen" },
  "notice.check_needed.title": { ko: "{name} 확인 필요", en: "{name} needs a check" },
  "notice.trust_unreadable": { ko: "폴더 신뢰 확인 창을 읽지 못했습니다. 터미널을 열어 직접 답해 주세요", en: "Couldn't read the folder trust prompt. Open the terminal and answer it yourself" },
  "notice.gemini_setup": { ko: "Antigravity CLI의 로그인·첫 설정이 끝나지 않았습니다. 터미널을 열어 직접 끝내 주세요", en: "Antigravity CLI hasn't finished sign-in or first-run setup. Open the terminal and finish it yourself" },
  "notice.gemini_folder_trust": { ko: "Antigravity CLI가 이 폴더를 신뢰할지 묻고 있습니다. IAMCEO는 이 창에 답하지 않으니 터미널을 열어 직접 답해 주세요", en: "Antigravity CLI is asking whether to trust this folder. IAMCEO never answers it, so open the terminal and answer it yourself" },
  "notice.approval_prompt": { ko: "승인 창 앞에서 멈췄습니다", en: "Stopped at an approval prompt" },
  "notice.approval_summary": { ko: "{summary} · 결재함에서 승인·거절할 수 있습니다", en: "{summary} · you can approve or deny it in the Inbox" },
  "notice.screen_in_terminal": { ko: "확인 창 앞에서 멈췄습니다. 이 창은 앱에서 답할 수 없으니 터미널에서 답하세요", en: "Stopped at a prompt that can't be answered in the app. Answer it in the terminal" },
  "notice.screen_unclear": { ko: "답을 보냈지만 받아들여졌는지 확인하지 못했습니다. 터미널을 확인해 주세요", en: "Your answer was sent, but couldn't be confirmed. Check the terminal" },
  "notice.tool_permission.title": { ko: "{name} 도구 승인", en: "{name} tool approval" },
  "notice.decision.title": { ko: "{name}의 결재", en: "Decision from {name}" },
  "notice.site_login.title": { ko: "사이트 로그인", en: "Site sign-in" },
  "notice.github_connect.title": { ko: "GitHub 연결", en: "GitHub connection" },
  "notice.request.title": { ko: "{name}의 부탁", en: "Request from {name}" },
} as const satisfies Record<string, ServerTextTemplate>;

export type ServerTextCode = keyof typeof SERVER_TEXTS;

/** 앱 표(Localizable.xcstrings 의 server.text.*)에 넣지 않는 코드: 서버의 Mac 스크립트 알림 전용. */
export function isServerOnlyText(code: string): boolean { return code.startsWith("notice."); }

export function isServerTextCode(code: unknown): code is ServerTextCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(SERVER_TEXTS, code);
}

/** 보고 언어 값을 고른다. "en" 만 영어, 그 밖에(없음 포함) 한국어. */
export function textLang(value: unknown): TextLang { return value === "en" ? "en" : "ko"; }

/** 코드와 값을 묶는다. */
export function textRef(code: ServerTextCode, params?: Record<string, ServerTextParam>): ServerTextRef {
  return params && Object.keys(params).length ? { code, params } : { code };
}

/** 0.3.1: 비서 모드 프로젝트에서 대표가 보는 글이 PM(모드의 총괄)을 부르는 이름. ko·en 이 같다. */
export const PM_LABEL = "PM";

/**
 * 이름 뒤 조사(이·을·은). 받침이 없으면 가·를·는. 한글이 아닌 끝은 받침 없는 것으로 친다(server/roles.ts josa 와 같다).
 * 0.3.1: 값이 정확히 'PM'(PM_LABEL)이면 '피엠'으로 읽어 받침 있음('PM이'). 'PM' 으로 끝나는 다른 이름('결제 PM')은 예전 그대로다.
 */
export function josaKo(word: string, withFinal: "이" | "을" | "은"): string {
  if (word === PM_LABEL) return word + withFinal;
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const hasFinal = code >= 0 && code <= 11171 && code % 28 !== 0;
  return word + (hasFinal ? withFinal : { 이: "가", 을: "를", 은: "는" }[withFinal]);
}

/** '로'/'으로'(server/api-outage.ts particleRo 와 같다). 숫자·영문은 우리말로 읽을 때의 끝소리로, 정할 수 없으면 '(으)로'. */
export function particleRoKo(word: string): string {
  const text = word.trim();
  const last = text.at(-1) ?? "";
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28 === 0 || code % 28 === 8 ? "로" : "으로";
  if (/[0-9]/.test(last)) return "036".includes(last) ? "으로" : "로";
  const lower = text.toLowerCase();
  if (!/[a-z]$/.test(lower)) return "(으)로";
  return /(?:ng|[mnbckpt])$/.test(lower) ? "으로" : "로";
}

/** 사용 한도가 풀리는 때. 한국어는 예전 카드와 같은 '11월 14일 오후 3시 30분', 영어는 'Nov 14, 3:30 PM'. 서버가 도는 Mac 의 시간대. */
export function formatTextDate(at: string, lang: TextLang): string | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (lang === "ko") {
    const parts = new Intl.DateTimeFormat("ko-KR", { timeZone, month: "long", day: "numeric", hour: "numeric", minute: "numeric", hour12: true }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? "";
    return `${part("month")} ${part("day")}일 ${part("dayPeriod")} ${part("hour")}시${Number(part("minute")) ? ` ${Number(part("minute"))}분` : ""}`;
  }
  const minute = Number(new Intl.DateTimeFormat("en-US", { timeZone, minute: "numeric" }).format(date));
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", ...(minute ? { minute: "2-digit" } : {}), hour12: true }).format(date);
}

/**
 * 0.2.7 배포 전 확인(문제 3): 시각만. 한국어 '오후 3시 23분'(정각이면 '오후 3시'), 영어 '3:23 PM'(정각이면 '3 PM'). formatTextDate 의 시각 부분과 같은 꼴이다.
 */
export function formatTextTime(at: string, lang: TextLang): string | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (lang === "ko") {
    const parts = new Intl.DateTimeFormat("ko-KR", { timeZone, hour: "numeric", minute: "numeric", hour12: true }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? "";
    return `${part("dayPeriod")} ${part("hour")}시${Number(part("minute")) ? ` ${Number(part("minute"))}분` : ""}`;
  }
  const minute = Number(new Intl.DateTimeFormat("en-US", { timeZone, minute: "numeric" }).format(date));
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", ...(minute ? { minute: "2-digit" } : {}), hour12: true }).format(date);
}

/**
 * 0.2.7 배포 전 확인(문제 3): '…부터' 같은 시각 값. 글을 만드는 지금과 같은 날(서버가 도는 Mac 의 시간대)이면 시각만('오후 3시 23분부터'),
 * 다른 날이면 날짜까지({ at }: '11월 15일 오후 11시 40분부터'). 같은 날인지는 만들 때 정해 언어별 글자로 싣는다: 앱이 나중에(다음 날) 다시 그려도
 * 저장된 문장과 같게 나온다(코드로 다시 그린 문장이 저장된 문장과 같을 때만 코드를 싣는 규칙).
 */
export function sinceParam(at: string, now: number = Date.now()): ServerTextParam {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return { at };
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  if (day(date) !== day(new Date(now))) return { at };
  const ko = formatTextTime(at, "ko"), en = formatTextTime(at, "en");
  return ko && en ? langsParam(ko, en) : { at };
}

const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9_]*)(?::(이|을|은|으로))?\}/g;

function isRef(value: ServerTextParam): value is ServerTextRef {
  return typeof value === "object" && value !== null && typeof (value as ServerTextRef).code === "string";
}

function isLangs(value: unknown): value is ServerTextLangs {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 2 && typeof (value as ServerTextLangs).ko === "string" && typeof (value as ServerTextLangs).en === "string";
}

function paramText(value: ServerTextParam | undefined, lang: TextLang, depth: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  if (isRef(value)) return depth >= 4 ? null : render(value, lang, depth + 1);
  if (isLangs(value)) return value[lang];
  if (typeof (value as ServerTextDate).at === "string") return formatTextDate((value as ServerTextDate).at, lang);
  return null;
}

/** 언어별 글자 값. 두 언어가 같으면 그냥 글자로 둔다(저장이 짧고, 그 앞 판의 앱도 그대로 읽는다). */
export function langsParam(ko: string, en: string): string | ServerTextLangs {
  return ko === en ? ko : { ko, en };
}

/**
 * 0.4.0: 틀에서 대표를 부르는 말 '대표님'을 그 글에 함께 저장된 이름(값 ownerAddress)과 알맞은 조사로 바꾼다. 값을 채우기 전에 하므로 대표나 팀장이 쓴
 * 글 속의 '대표님'은 그대로다. 이름에는 중괄호가 올 수 없다(server/owner-address.ts). 값이 없으면 틀 그대로다.
 */
function callOwnerKo(template: string, name: ServerTextParam | undefined): string {
  if (typeof name !== "string" || !name) return template;
  return template.replace(/대표님(이|을|은|으로)?/g, (_whole, particle: string | undefined) =>
    !particle ? name : particle === "으로" ? `${name}${particleRoKo(name)}` : josaKo(name, particle as "이" | "을" | "은"));
}

function render(ref: ServerTextRef, lang: TextLang, depth: number): string | null {
  if (!isServerTextCode(ref.code)) return null;
  const template = lang === "ko" ? callOwnerKo(SERVER_TEXTS[ref.code].ko, ref.params?.ownerAddress) : SERVER_TEXTS[ref.code][lang];
  let missing = false;
  const out = template.replace(PLACEHOLDER, (_whole, name: string, particle: string | undefined) => {
    const value = paramText(ref.params?.[name], lang, depth);
    if (value === null) { missing = true; return ""; }
    if (!particle || lang !== "ko") return value;
    return particle === "으로" ? `${value}${particleRoKo(value)}` : josaKo(value, particle as "이" | "을" | "은");
  });
  return missing ? null : out;
}

/** 코드와 값을 그 언어의 문장으로. 모르는 코드나 빠진 값이 있으면 null. */
export function renderServerText(ref: ServerTextRef, lang: TextLang): string | null {
  return render(ref, lang, 0);
}

/** 그릴 수 있어야 하는 자리(서버가 방금 만든 글). 못 그리면 예외: 코드 표와 부르는 쪽이 어긋난 버그다. */
export function mustRender(ref: ServerTextRef, lang: TextLang): string {
  const text = renderServerText(ref, lang);
  if (text === null) throw new Error(`server text cannot be rendered: ${ref.code}`);
  return text;
}

/** 대화 글의 제목 코드(`<코드>.title`). 없으면 null. */
export function titleCodeOf(code: string): ServerTextCode | null {
  const title = `${code}.title`;
  return isServerTextCode(title) ? title : null;
}

/** 값 모양 검사(저장된 JSON 을 읽을 때). 문자열·{code,params}·{at}·{ko,en} 만 받는다. */
export function isServerTextRef(value: unknown, depth = 0): value is ServerTextRef {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 4) return false;
  const ref = value as Record<string, unknown>;
  if (typeof ref.code !== "string") return false;
  if (ref.params === undefined) return true;
  if (!ref.params || typeof ref.params !== "object" || Array.isArray(ref.params)) return false;
  return Object.values(ref.params as Record<string, unknown>).every(param =>
    typeof param === "string" || isServerTextRef(param, depth + 1) || isLangs(param) ||
    (!!param && typeof param === "object" && !Array.isArray(param) && typeof (param as ServerTextDate).at === "string" && Object.keys(param).length === 1));
}
