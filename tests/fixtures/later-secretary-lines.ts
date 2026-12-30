// '꺼짐 = 그대로' 고정본(checks-off·worktree-off)을 뜬 뒤 비서 모드 지침에 일부러 더한 줄. 고정본은 고치지 않고, 견주기 전에 여기 적힌 줄만 뺀다.
// 줄이 정확히 한 번 있어야 빠지므로, 다른 글이 하나라도 바뀌거나 이 줄이 사라지면 그대로 떨어진다. 비서 모드를 끈 프로젝트의 지침에는 쓰지 않는다.
const LATER = {
  // 0.4.0: 대표 규칙이 먼저 지우라고 정한 것은 묻지 않고 정리한다.
  pm: ["- 정리 규칙의 예외: "],
  // 0.4.0: 위와 같은 줄, 그리고 확인 순서를 저장소의 verify 스킬에서 찾는다. 0.5.0: 지금 하는 일을 짧은 제목으로 적는다. 0.5.1: 기다리는 까닭과 때를 적는다.
  worker: ["- 확인 방법: 이 저장소의 `.claude/skills/verify/SKILL.md`", "- 정리 규칙의 예외: ", "- 지금 하는 일: ", "- 기다림: "],
} as const;

export function withoutLaterLines(role: keyof typeof LATER, rules: string): string {
  const lines = rules.split("\n");
  for (const start of LATER[role]) {
    const found = lines.flatMap((line, i) => line.startsWith(start) ? [i] : []);
    if (found.length !== 1) throw new Error(`${role} 지침에 '${start}' 줄이 ${found.length}번 있다`);
    lines.splice(found[0]!, 1);
  }
  return lines.join("\n");
}
