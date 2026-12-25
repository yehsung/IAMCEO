// 0.5.0: 프로젝트 폴더를 바꾸면(새 Mac 으로 옮김, 폴더 이름 바꿈) 그 폴더에서 일하던 총괄·비서·팀장의 작업 폴더(members.cwd)도 따라가게 한다.
// 예전에는 작업본을 가진 팀장만 따라가서(flows/worktree.ts followMove) 나머지는 없어진 폴더에서 열리려다 꺼진 채로 남았다.
// - 앞 폴더는 settings 의 projectFormerFolders 에 남긴다. 일하는 중이던 세션은 쉴 때, 잠든 세션은 깨울 때 옮긴다(서버를 다시 켜도 이어진다).
// - 그 폴더(와 함께 옮겨진 하위 폴더)에서 일하던 직원만 옮긴다. 다른 폴더를 정해 준 팀장, 작업본이 있는 팀장, 대표의 터미널에서 넘겨받아 살아 있는 세션은 그대로 둔다.
// - Claude·Gemini 는 다른 폴더에서도 대화 ID 로 이어 연다(Claude 2.1.353 으로 확인). Codex 의 기록은 시작한 폴더에 묶여 있어 새 세션으로 연다.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import type { Member, Project } from "../../shared/types.ts";
import { formatSystem, normalizeSpace } from "../delivery-text.ts";
import type { Store } from "../store.ts";

export interface FolderMoveDeps {
  store: Store;
  /** 띄우거나 끝내는 결과를 아직 모르는 직원은 건드리지 않는다. */
  unsettled(memberId: string): boolean;
  /** 본사가 일하는 이 Mac 의 홈 폴더(시험은 가짜). */
  home?: string;
}

export class FolderMove {
  constructor(private readonly deps: FolderMoveDeps) {}
  private get home(): string { return this.deps.home ?? homedir(); }

  /** 이 직원이 옮겨 가야 할 폴더. 옮길 것이 없으면 null. */
  target(member: Member): string | null {
    const former = this.deps.store.formerProjectFolders(member.projectId);
    if (!former.length || member.origin === "manual" || member.origin === "adopted" && !!(member.sessionId || member.paneId)) return null;
    const project = this.deps.store.getProject(member.projectId);
    if (!project || member.cwd === project.cwd) return null;
    const left = former.filter(f => f.at >= member.createdAt);
    if (left.some(f => f.cwd === member.cwd)) return project.cwd;
    // 프로젝트 안의 하위 폴더를 받은 팀장: 그 폴더가 없어졌고 새 자리에 같은 폴더가 있으면 함께 옮겨진 것이다. 작업본은 followMove 가 옮긴다.
    const parent = left.findLast(f => member.cwd.startsWith(f.cwd + sep));
    if (!parent || existsSync(member.cwd) || this.deps.store.getWorktreeForMember(member.id)) return null;
    const inside = join(project.cwd, relative(parent.cwd, member.cwd));
    return inside !== member.cwd && existsSync(inside) ? inside : null;
  }

  /** 떠 있지 않은 직원의 폴더를 바로 바꾼다. 떠 있으면 그대로 돌려준다(쉴 때 설정 적용이 같은 대화로 다시 연다). */
  settle(member: Member): Member {
    const to = this.target(member), open = member.status !== "asleep" && member.status !== "offline" && !!(member.sessionId || member.paneId);
    if (!to || open || this.deps.unsettled(member.id)) return member;
    return this.deps.store.transaction(() => {
      const fresh = member.cli === "codex" && !!member.sessionId;
      const moved = this.deps.store.patchMember(member.id, { cwd: to, lastError: null, ...(fresh ? { sessionId: null, contextPct: null } : {}) });
      const last = [member.now && `지금 일: ${normalizeSpace(member.now)}`, member.next && `다음: ${normalizeSpace(member.next)}`].filter(Boolean).join(" · ");
      this.deps.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", wake: false,
        text: formatSystem(`프로젝트 폴더가 바뀌었습니다. 이제 ${to} 에서 일하세요. 앞 폴더는 ${member.cwd} 입니다.${fresh ? ` 새 세션으로 시작합니다.${last ? ` 마지막 일: ${last}` : ""}` : ""}`) });
      return moved;
    });
  }

  /** 폴더를 바꾼 뒤, 그리고 서버를 켤 때. 옮긴(또는 쉴 때 옮길) 직원을 돌려준다. */
  settleProject(project: Project): Member[] {
    return this.deps.store.listMembers(project.id).filter(member => this.target(member)).map(member => this.settle(member));
  }

  /**
   * 예전 판에서 이미 어긋난 프로젝트를 찾는다: 총괄·비서·본사 AI 는 늘 프로젝트 폴더에서 일하는데, 그 폴더가 지금 프로젝트 폴더와 다르고 디스크에도 없다.
   * 폴더가 남아 있으면 대표가 일부러 둔 것일 수 있어 건드리지 않는다.
   */
  findDrift(project: Project): Project {
    // 본사는 이 Mac 의 홈 폴더에서 일한다. 사용자 이름이 다른 새 Mac 으로 옮기면 그 폴더가 없고, 앱의 폴더 고르기는 홈 자체를 고르게 두지 않아 사람이 고칠 길도 없다.
    if (project.isHq && project.cwd !== this.home && !existsSync(project.cwd) && existsSync(this.home)) {
      this.deps.store.noteFormerProjectFolder(project.id, project.cwd);
      project = this.deps.store.patchProject(project.id, { cwd: this.home });
    }
    for (const lead of this.deps.store.listMembers(project.id)) {
      if (lead.kind === "worker" || lead.origin !== "runner" || lead.cwd === project.cwd || this.deps.store.getWorktreeForMember(lead.id)) continue;
      if (existsSync(project.cwd) && !existsSync(lead.cwd)) this.deps.store.noteFormerProjectFolder(project.id, lead.cwd);
    }
    return project;
  }
}
