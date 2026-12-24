// 0.4.0: 지난 기록에서 낱말 찾기. 띄어쓰기와 대소문자는 달라도 찾되 적힌 그대로 맞은 글을 앞에 둔다. 글자만 견주는 순수 함수다.
const fold = (text: string): string => text.normalize("NFC").toLowerCase();
const squash = (text: string): string => fold(text).replace(/\s+/g, "");
/** 낱말 끝의 흔한 토씨. 도구 설명은 떼고 달라고 하지만 붙여 줄 때가 있다. 떼고 맞은 글은 뒤에 둔다. */
const PARTICLE = /(?:에서|으로|이랑|하고|은|는|이|가|을|를|의|에|로|도|와|과|랑)$/;

export interface Wanted { word: string; exact: string; squashed: string; stem: string | null }
export function wantedWords(words: readonly string[]): Wanted[] {
  const out = new Map<string, Wanted>();
  for (const word of words) {
    const exact = fold(word).replace(/\s+/g, " ").trim(), squashed = squash(word), stem = squashed.replace(PARTICLE, "");
    if (squashed && !out.has(squashed)) out.set(squashed, { word: word.trim(), exact, squashed, stem: stem !== squashed && Array.from(stem).length >= 2 ? stem : null });
  }
  return [...out.values()];
}
/** SQL 로 거를 때 쓸 가장 느슨한 꼴(빈칸 없는 소문자). 여기에 든 글만 matchWords 로 다시 본다. */
export const looseForm = (want: Wanted): string => want.stem ?? want.squashed;

/**
 * 자료 본문의 색인(세 글자씩 끊어 적힌 그대로)에 물을 꼴들. 색인은 띄어쓰기를 넘지 못하므로 네 글자부터는 한 곳을 띄어 쓴 꼴도 함께 묻는다. 물을 것이 없으면 빈 목록이다.
 * 여기서 나온 글은 matchWords 로 다시 본다.
 */
export function bodyForms(want: Wanted): string[] {
  const size = (text: string) => Array.from(text).length, letters = Array.from(want.squashed), base = size(looseForm(want)) >= 3 ? looseForm(want) : want.squashed;
  const spaced = letters.length >= 4 && letters.length <= 12 ? letters.slice(1).map((_, i) => `${letters.slice(0, i + 1).join("")} ${letters.slice(i + 1).join("")}`) : [];
  return [...new Set([base, want.exact, ...spaced])].filter(form => size(form) >= 3);
}

export interface Match { words: number; /** 적힌 그대로 맞은 낱말의 수. */ exact: number; /** 맞은 낱말들. */ which: readonly Wanted[] }
/** 띄어쓰기를 빼야만 맞는 것은 세 글자부터 친다. 두 글자는 엉뚱한 글이 너무 많이 맞는다('기한' ← '…하기 한 번'). */
export function matchWords(text: string, wanted: readonly Wanted[]): Match {
  const plain = fold(text).replace(/\s+/g, " "), joined = squash(text);
  const which: Wanted[] = [];
  let exact = 0;
  for (const want of wanted) {
    if (plain.includes(want.exact)) { which.push(want); exact++; }
    else if (Array.from(want.squashed).length >= 3 && joined.includes(want.squashed) || want.stem && plain.includes(want.stem)) which.push(want);
  }
  return { words: which.length, exact, which };
}

/** 맞은 자리를 가운데 두고 max 자까지 자른 한 줄. 맞은 자리가 없으면 앞에서부터다. */
export function around(text: string, wanted: readonly Wanted[], max: number): string {
  const line = Array.from(text.normalize("NFC").replace(/\s+/g, " ").trim());
  if (line.length <= max) return line.join("");
  // 글자마다 낮춘 꼴의 길이가 달라질 수 있어 자리는 글자 수로 센다.
  const low = line.map(c => c.toLowerCase()), plain = low.join("");
  const starts = wanted.flatMap(w => [w.exact, w.stem ?? ""]).filter(Boolean).map(w => plain.indexOf(w)).filter(i => i >= 0);
  const first = starts.length ? Math.min(...starts) : 0;
  let chars = 0, at = 0;
  while (at < low.length && chars < first) chars += low[at++]!.length;
  const from = at < max * 0.7 ? 0 : Math.min(at - Math.floor(max / 3), line.length - max);
  return `${from > 0 ? "…" : ""}${line.slice(from, from + max).join("")}${from + max < line.length ? "…" : ""}`;
}
