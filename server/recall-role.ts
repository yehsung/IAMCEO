// 0.4.0: 찾기(recall)를 켠 판의 비서 지침. 기본 지침(roles/secretary.md)은 그대로 두고 켜진 판에서만 아래 문장을 바꾼다.
/** [기본 지침의 글, 켜진 판의 글]. 뒤의 것은 고쳐 쓴 지침에 앞의 글이 없을 때 끝에 덧붙일 말이기도 하다. */
export const RECALL_WORDING: readonly (readonly [from: string, to: string])[] = [
  ["- 판에 없는 사실(코드·문서 내용 등) → \"확인해 볼게요\"라며 바로 `request`.",
    "- 지난 말·결정·결재·보고 → `recall`로 찾는다. 지금의 코드·문서 내용처럼 판에 없는 사실 → \"확인해 볼게요\"라며 바로 `request`."],
  ["무엇을 고칠지나 대상이 빠졌거나 대화에 나온 둘로 갈리면 넘기지 말고 되묻는다. 네가 떠올린 갈래·위치·모양은 묻지 않고 맡긴다(PM이 정한다).",
    "무엇을 고칠지나 대상이 빠졌거나 대화에 나온 둘로 갈리면 넘기지 말고 되묻는다. 네가 떠올린 갈래·위치·모양은 묻지 않고 맡긴다(PM이 정한다). 지난 일을 가리키는 말(\"저번처럼\"·\"지난번 그\"·\"그 업체\"·\"그때 정한 대로\")이면 되묻기 전에 `recall`로 먼저 찾는다. 하나로 좁혀지면 무엇으로 알아들었는지 말하며 넘기고, 아니면 묻는다."],
  ["- 앞 대화·지난 일 가운데 판·이어받기에 없는 것은 추측하지 않고 \"그건 제가 못 봤어요\"라고 한다.",
    "- 앞 대화·지난 일이 판·이어받기에 없으면 추측하지 않고 `recall`로 찾는다. 그래도 없으면 \"못 찾았어요\"라고 한다. 찾은 기억은 이번 일에 바로 맞을 때만 쓴다. 대표의 의견은 결정이지 사실의 근거가 아니다: 기록과 다르면 다르다고 말한다."],
  ["빠른 답 단추(`choices`)가 필요할 때만.", "빠른 답 단추(`choices`)·답의 근거로 쓴 지난 기록(`sources`)이 필요할 때만."],
  ["\nboard {}\n", "\nboard {}\nrecall {\"words\":[\"환불\",\"반품\"]}\nrecall {\"from\":\"2026-11-01\",\"to\":\"2026-11-30\"}\nrecall {\"open\":\"k…\"}\npost {\"kind\":\"진행\",\"title\":\"환불은 7일 안에만 받기로 하셨어요.\",\"sources\":[\"k…\"]}\n"],
];
/** 기본 지침이면 바꿀 문장이 꼭 있어야 한다(없으면 던진다: 지침을 고치며 놓친 것이다). 이 Mac 에서 고쳐 쓴 지침이면 있는 것만 바꾸고 없는 말은 끝에 붙인다. */
export function withRecallWording(text: string, builtIn: boolean): string {
  const left: string[] = [];
  const out = RECALL_WORDING.reduce((rendered, [from, to]) => {
    if (rendered.includes(from)) return rendered.replace(from, () => to);
    if (builtIn) throw new Error(`비서 지침에서 바꿀 문장이 없습니다: ${from}`);
    if (to.startsWith("- ")) left.push(to);
    return rendered;
  }, text);
  return left.length ? `${out.trimEnd()}\n\n## 지난 기록 찾기\n${left.join("\n")}\n` : out;
}
