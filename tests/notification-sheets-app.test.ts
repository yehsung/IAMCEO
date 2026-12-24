import { expect, test } from "bun:test";
import { join } from "node:path";

// iPhone 에서 알림이나 위젯을 누르면 CESheet 는 스스로 닫힌다. 적던 글을 화면에만 들고 있는 시트가 holdsForNotification 을 빠뜨리면
// 묻지 않고 글을 버린다. 새 시트가 빠뜨려도 여기서 걸린다.
const SILENT: Record<string, string> = {
  FolderPickerView: "폴더 이름 하나라 다시 고르면 된다. 부른 시트가 자기 글을 지킨다",
  ProjectManageView: "바꾼 값을 저장하지 않고 닫히는 것은 예전부터 같다. 저장 버튼을 눌러야 남는다",
};

test("적던 글이 있는 시트는 알림을 눌러도 말없이 닫히지 않는다", async () => {
  const root = join(import.meta.dir, "../native/Sources/IAMCEO"), found: string[] = [], missing: string[] = [];
  for await (const path of new Bun.Glob("**/*.swift").scan(root)) {
    // 맨 바깥 선언마다 자른다.
    for (const part of (await Bun.file(join(root, path)).text()).split(/^(?=(?:private |fileprivate |@\w+ )*(?:struct|extension|final class|class|enum) )/m)) {
      const name = /\bstruct (\w+)[^\n{]*: View\b/.exec(part)?.[1];
      if (!name || !part.includes("CESheet(")) continue;
      const typed = [...part.matchAll(/@State private var (\w+)(?:: String)? = ""/g)].some(match => new RegExp(`\\$${match[1]}\\b`).test(part));
      if (!typed) continue;
      found.push(name);
      if (!part.includes(".holdsForNotification(") && !SILENT[name]) missing.push(`${path}: ${name}`);
    }
  }
  expect(missing).toEqual([]);
  // 읽는 법이 어긋나 아무것도 못 찾으면 통과로 보이지 않게 한다.
  expect(found).toEqual(expect.arrayContaining(["GitHubThreadsView", "GitHubIssuesView", "OutboxSheet", "GitHubCloneView", "CLILoginSheet", ...Object.keys(SILENT)]));
});
