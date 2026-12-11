// 0.2.13: Claude Code 2.1.341 '다른 계정 세션' 창(2026-12-11 라이브 화면을 본뜸, 메일 주소만 가짜로 바꿈).
const divider = "▔".repeat(120);
const above = ["  지금은 대기 중입니다.", "✻ Cogitated for 36s · done", "❯ /model", "  ⎿  Kept model as Fable 5.2", ""];
const CHOOSE = ["Exit Claude Code", "Change login", "Copy to new@example.com and continue", "Continue, and don't ask again for old@example.com → new@example.com"];
export function accountChooseScreen(selected = 0, rows: string[] = CHOOSE): string {
  return [...above, divider, "  This session belongs to another account", "", "  Started as    old@example.com", "  Logged in as  new@example.com", "",
    ...rows.map((row, i) => `  ${i === selected ? "❯" : " "} ${row}`), "", "  Enter to confirm · Esc to exit", ""].join("\n");
}
export function accountConfirmScreen(selected = 1): string {
  return [...above, divider, "  Continue this session as new@example.com?", "",
    "  Continuing this conversation in a new account shares its history, including the files that Claude read, with that account. You won't be asked again about",
    "  sessions started as old@example.com while you're logged in as new@example.com.", "",
    `  ${selected === 0 ? "❯" : " "} Continue`, `  ${selected === 1 ? "❯" : " "} Go Back`, "", "  Enter to confirm · Esc to cancel", ""].join("\n");
}
export const idleAfterAccountScreen = ["  결과 파일: ~/RESULT.md", "─".repeat(120), "❯ ", "─".repeat(120), "  ⏵⏵ bypass permissions on (shift+tab to cycle)", ""].join("\n");
