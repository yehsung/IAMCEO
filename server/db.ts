import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, readdirSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileSearchMigration, scheduleFileSearchBackfill } from "./store.ts";
import { reconcileHoldCodes } from "./hold-codes.ts";
import { ensureArtifactPictureSchema, plainSchemaVersion } from "./artifact-pictures.ts";
import { dbErrorCode, ensureV34Columns, retryNote, V34_TABLES } from "./db-v34.ts";
import { cloneDatabase } from "./db-copy.ts";
import { isStorageFull, StorageError } from "./storage-errors.ts";

export const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_hq INTEGER NOT NULL DEFAULT 0,
    cwd TEXT NOT NULL,
    backend TEXT NOT NULL,
    permission_mode TEXT NOT NULL,
    model TEXT,
    runner_enabled INTEGER NOT NULL,
    now TEXT NOT NULL DEFAULT '',
    now_at TEXT,
    herdr_workspace_id TEXT,
    herdr_tab_id TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE members (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    origin TEXT NOT NULL,
    cli TEXT NOT NULL DEFAULT 'claude',
    status TEXT NOT NULL,
    now TEXT NOT NULL DEFAULT '',
    next TEXT NOT NULL DEFAULT '',
    cwd TEXT NOT NULL,
    session_id TEXT,
    pane_id TEXT,
    context_pct REAL,
    subagents INTEGER NOT NULL DEFAULT 0,
    parallel INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    token TEXT NOT NULL UNIQUE,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, handle)
  );

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT,
    who TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '[]',
    rec TEXT,
    grp TEXT,
    file_id TEXT,
    images TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL,
    choice TEXT,
    note TEXT,
    batch INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    answered_at TEXT,
    delivered_at TEXT
  );
  CREATE INDEX decisions_project ON decisions(project_id, status);
  CREATE INDEX decisions_member ON decisions(member_id, status);

  CREATE TABLE todos (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT,
    who TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    done INTEGER NOT NULL DEFAULT 0,
    done_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX todos_project ON todos(project_id, done);

  CREATE TABLE work (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sec TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    who TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL,
    done_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX work_project ON work(project_id, sort_order);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    mine INTEGER NOT NULL DEFAULT 0,
    member_id TEXT,
    who TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    target_member_id TEXT,
    target_name TEXT,
    decision_id TEXT,
    file_id TEXT,
    attachments TEXT NOT NULL DEFAULT '[]',
    delivery TEXT,
    delivery_note TEXT
  );
  CREATE INDEX messages_project ON messages(project_id, at);

  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    who TEXT NOT NULL DEFAULT '',
    member_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    path TEXT,
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    sort_order INTEGER NOT NULL
  );
  CREATE INDEX files_project ON files(project_id, sort_order);

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    wake INTEGER NOT NULL DEFAULT 1,
    urgent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    hold_reason TEXT,
    ref_type TEXT,
    ref_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT
  );
  CREATE INDEX deliveries_member ON deliveries(member_id, status);

  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX activity_member ON activity(member_id, id);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 받을 사람이 없어 '했음'을 아직 못 알린 할 일.
  `ALTER TABLE todos ADD COLUMN notice_pending INTEGER NOT NULL DEFAULT 0;`,
  // 결재 상태는 되돌아갈 수 있다(전달 실패 → 다시 열림). 화면이 새 값과 늦게 온 응답을 가르는 판 번호.
  `ALTER TABLE decisions ADD COLUMN updated_at TEXT;
   UPDATE decisions SET updated_at = COALESCE(delivered_at, answered_at, created_at);`,
  // 어디서도 쓰지 않았다. 탭 번호만 둔다(§5).
  `ALTER TABLE projects DROP COLUMN herdr_workspace_id;`,
  // 설정을 전체 하나로 통일한다. 프로젝트 값은 지우기 전에 직원과 보관 표로 옮겨 잃지 않는다.
  `CREATE TABLE project_settings_v4 AS SELECT id AS project_id, backend, permission_mode, model FROM projects;
   ALTER TABLE members ADD COLUMN backend TEXT;
   ALTER TABLE members ADD COLUMN model_override TEXT;
   ALTER TABLE members ADD COLUMN effort_override TEXT;
   ALTER TABLE members ADD COLUMN applied_config TEXT;
   UPDATE members SET backend = (SELECT p.backend FROM projects p WHERE p.id = members.project_id)
     WHERE origin != 'manual' AND (session_id IS NOT NULL OR pane_id IS NOT NULL);
   UPDATE members SET model_override = (SELECT p.model FROM projects p WHERE p.id = members.project_id) WHERE origin != 'manual';
   UPDATE members SET applied_config = json_object('model', model_override, 'effort', NULL, 'staffModel', NULL, 'staffEffort', NULL)
     WHERE origin = 'runner' AND session_id IS NOT NULL;
   UPDATE settings SET key = 'backend' WHERE key = 'defaultBackend';
   UPDATE settings SET key = 'permissionMode', value = CASE value WHEN '"acceptEdits"' THEN '"auto"' ELSE value END WHERE key = 'defaultPermissionMode';
   ALTER TABLE projects DROP COLUMN backend;
   ALTER TABLE projects DROP COLUMN permission_mode;
   ALTER TABLE projects DROP COLUMN model;`,
  // 자료의 모양과 아티팩트 원본. 원본은 화면 상태에 싣지 않고 따로 받는다.
  `ALTER TABLE files ADD COLUMN kind TEXT;
   ALTER TABLE files ADD COLUMN html TEXT;`,
  // 편입으로 들어온 세션의 표시. 해제할 때 되돌릴 것을 적어 둔다(JSON). 가져온 명부의 빈 자리(세션 없음)는 편입이 아니다.
  `ALTER TABLE members ADD COLUMN adopted_info TEXT;
   UPDATE members SET adopted_info = '{"turnedOnRunner":false}' WHERE origin = 'adopted' AND session_id IS NOT NULL;`,
  // 다시 열린 결재의 직전 답과 이유. 전달 실패로 대표의 메모가 사라지지 않게 한다.
  // 실행을 켠 것이 편입인가는 프로젝트의 사실이다. 켠 직원이 먼저 해제되면 직원 표시는 행과 함께 사라진다.
  `ALTER TABLE decisions ADD COLUMN last_choice TEXT;
   ALTER TABLE decisions ADD COLUMN last_note TEXT;
   ALTER TABLE decisions ADD COLUMN reopen_note TEXT;
   ALTER TABLE projects ADD COLUMN runner_by_adopt INTEGER NOT NULL DEFAULT 0;
   UPDATE projects SET runner_by_adopt = 1
     WHERE runner_enabled = 1 AND id IN (SELECT project_id FROM members WHERE json_extract(adopted_info, '$.turnedOnRunner') = 1);`,
  // v4→v5 이주가 옛 프로젝트의 승인 필요·오토를 조용히 바이패스로 올렸다. 저장한 전역 값과 프로젝트 값 중 가장 엄격한 것을 적는다.
  // 옛 기본은 auto 다. acceptEdits·모르는 값도 바이패스로 올리지 않는다. 프로젝트가 없는 새 DB 만 바이패스 기본을 쓴다.
  // 어느 값이든 바뀌었으면 대표에게 알린다. 바이패스는 대표가 설정에서 직접 고른다.
  `CREATE TEMP TABLE perm_repair AS
     SELECT saved, CASE
       WHEN saved = '"default"' OR strict = '"default"' THEN '"default"'
       WHEN strict = '"bypassPermissions"' AND (saved IS NULL OR saved = '"bypassPermissions"') THEN '"bypassPermissions"'
       ELSE '"auto"' END AS final
     FROM (SELECT
       (SELECT value FROM settings WHERE key = 'permissionMode') AS saved,
       CASE
         WHEN EXISTS (SELECT 1 FROM project_settings_v4 WHERE permission_mode = 'default') THEN '"default"'
         WHEN EXISTS (SELECT 1 FROM project_settings_v4 WHERE permission_mode IS NULL OR permission_mode != 'bypassPermissions') THEN '"auto"'
         ELSE '"bypassPermissions"' END AS strict)
     WHERE EXISTS (SELECT 1 FROM project_settings_v4);
   INSERT INTO messages (id, project_id, at, who, kind, body)
     SELECT 'msg_permkept', 'hq', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '시스템', '시스템',
       '설정을 전체 하나로 합치면서 권한 모드를 지정했던 값 중 가장 엄격한 ' || CASE final WHEN '"default"' THEN '모두 승인' ELSE '오토' END || ' 으로 정했습니다. 바이패스를 쓰려면 설정에서 직접 골라 주세요.'
     FROM perm_repair
     WHERE EXISTS (SELECT 1 FROM projects WHERE id = 'hq')
       AND ((saved IS NOT NULL AND saved != final)
         OR EXISTS (SELECT 1 FROM project_settings_v4 WHERE permission_mode IS NULL OR json_quote(permission_mode) != final));
   INSERT OR REPLACE INTO settings (key, value) SELECT 'permissionMode', final FROM perm_repair;
   DROP TABLE perm_repair;`,
  // 프로젝트 모델이 이주 시점의 직원에게만 옮겨져 새 직원이 그 값을 잃었다. 하나로 모이면 직급 기본값으로 올리고 직원별 지정을 푼다(그래야 설정의 직급 값이 먹는다).
  // 갈리면 직급 값을 정할 수 없다. 직원별 지정은 두고 대표에게 알린다.
  // 직급 값이 이미 저장돼 있으면 빈 칸만 채운다. 대표가 고른 모델은 덮지 않고, 그 직급의 직원별 지정은 남긴다.
  `INSERT OR IGNORE INTO settings (key, value)
     SELECT 'ranks', json_object(
       'manager', json_object('model', m.model, 'effort', NULL),
       'lead', json_object('model', m.model, 'effort', NULL),
       'staff', json_object('model', NULL, 'effort', NULL))
     FROM (SELECT MAX(model) AS model FROM project_settings_v4 WHERE model IS NOT NULL HAVING COUNT(DISTINCT model) = 1) m;
   UPDATE settings SET value = json_set(value,
       '$.manager', json_object('model', COALESCE(json_extract(value, '$.manager.model'), (SELECT MAX(model) FROM project_settings_v4)), 'effort', json_extract(value, '$.manager.effort')),
       '$.lead', json_object('model', COALESCE(json_extract(value, '$.lead.model'), (SELECT MAX(model) FROM project_settings_v4)), 'effort', json_extract(value, '$.lead.effort')))
     WHERE key = 'ranks' AND (SELECT COUNT(DISTINCT model) FROM project_settings_v4 WHERE model IS NOT NULL) = 1;
   UPDATE members SET model_override = NULL
     WHERE origin != 'manual' AND model_override IS NOT NULL
       AND (SELECT COUNT(DISTINCT model) FROM project_settings_v4 WHERE model IS NOT NULL) = 1
       AND model_override = (SELECT MAX(model) FROM project_settings_v4)
       AND (SELECT json_extract(value, CASE WHEN members.kind IN ('root', 'conductor') THEN '$.manager.model' ELSE '$.lead.model' END) FROM settings WHERE key = 'ranks') = model_override;
   INSERT INTO messages (id, project_id, at, who, kind, body)
     SELECT 'msg_modellift', 'hq', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '시스템', '시스템',
       '설정을 전체 하나로 합치면서 프로젝트에 지정했던 모델 ' || (SELECT MAX(model) FROM project_settings_v4) || ' 을 부장·팀장 기본값으로 옮겼습니다. 모델을 지정하지 않았던 프로젝트의 세션도 이 값을 따릅니다. 설정의 직급별 모델을 확인해 주세요.'
     WHERE (SELECT COUNT(DISTINCT model) FROM project_settings_v4 WHERE model IS NOT NULL) = 1
       AND (SELECT json_extract(value, '$.manager.model') FROM settings WHERE key = 'ranks') = (SELECT MAX(model) FROM project_settings_v4)
       AND (SELECT json_extract(value, '$.lead.model') FROM settings WHERE key = 'ranks') = (SELECT MAX(model) FROM project_settings_v4)
       AND EXISTS (SELECT 1 FROM projects WHERE id = 'hq');
   INSERT INTO messages (id, project_id, at, who, kind, body)
     SELECT 'msg_modelkept', 'hq', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '시스템', '시스템',
       '설정을 전체 하나로 합치면서 프로젝트에 지정했던 모델 ' || (SELECT MAX(model) FROM project_settings_v4) || ' 은 저장된 직급 기본값과 달라 직원별 지정으로 남겼습니다. 앞으로 새로 뜨는 직원은 직급 기본값을 따릅니다. 설정의 직급별 모델을 확인해 주세요.'
     WHERE (SELECT COUNT(DISTINCT model) FROM project_settings_v4 WHERE model IS NOT NULL) = 1
       AND NOT (COALESCE((SELECT json_extract(value, '$.manager.model') FROM settings WHERE key = 'ranks') = (SELECT MAX(model) FROM project_settings_v4), 0)
         AND COALESCE((SELECT json_extract(value, '$.lead.model') FROM settings WHERE key = 'ranks') = (SELECT MAX(model) FROM project_settings_v4), 0))
       AND EXISTS (SELECT 1 FROM projects WHERE id = 'hq');
   INSERT INTO messages (id, project_id, at, who, kind, body)
     SELECT 'msg_modelsplit', 'hq', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '시스템', '시스템',
       '설정을 전체 하나로 합치면서 프로젝트마다 달랐던 모델은 직원별 지정으로 옮겼습니다. 앞으로 새로 뜨는 직원은 직급 기본값을 따릅니다. 설정의 직급별 모델을 확인해 주세요.'
     WHERE (SELECT COUNT(DISTINCT model) FROM project_settings_v4 WHERE model IS NOT NULL) > 1
       AND EXISTS (SELECT 1 FROM projects WHERE id = 'hq');`,
  // 총괄 이름에 프로젝트 이름을 붙인다. 핸들은 칸 소유 판정에 쓰여 여기서 바꾸지 않는다.
  `UPDATE members SET name = substr((SELECT name FROM projects WHERE projects.id = members.project_id) || ' 총괄', 1, 40)
   WHERE kind = 'conductor' AND name = '총괄';`,
  // 판 정리. 결재를 닫은 이유·닫은 이, 할 일의 끝남/필요 없어짐과 이유, 프로젝트의 마지막 판 정리 시각.
  // 이미 닫힌 결재는 직원이 명부에서 빠질 때 함께 닫힌 것뿐이다. 이유를 채워 결재된 항목에 보이게 한다.
  `ALTER TABLE decisions ADD COLUMN close_kind TEXT;
   ALTER TABLE decisions ADD COLUMN close_reason TEXT;
   ALTER TABLE decisions ADD COLUMN close_quote TEXT;
   ALTER TABLE decisions ADD COLUMN closed_by TEXT;
   ALTER TABLE decisions ADD COLUMN closed_at TEXT;
   UPDATE decisions SET close_reason = '물은 직원이 명부에서 빠져 함께 닫혔습니다', closed_by = '시스템', closed_at = COALESCE(updated_at, created_at)
     WHERE status = 'closed';
   ALTER TABLE todos ADD COLUMN outcome TEXT;
   ALTER TABLE todos ADD COLUMN close_reason TEXT;
   ALTER TABLE todos ADD COLUMN closed_by TEXT;
   ALTER TABLE todos ADD COLUMN updated_at TEXT;
   UPDATE todos SET outcome = 'done' WHERE done = 1;
   UPDATE todos SET updated_at = COALESCE(done_at, created_at);
   ALTER TABLE projects ADD COLUMN board_tidied_at TEXT;`,
  // Keep previous CLI generations for audit and handoff without reusing another provider's session.
  `ALTER TABLE projects ADD COLUMN chief_cli TEXT NOT NULL DEFAULT 'claude';
   ALTER TABLE members ADD COLUMN session_generation INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE member_session_history (
     id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     cli TEXT NOT NULL, backend TEXT, session_id TEXT, pane_id TEXT, generation INTEGER NOT NULL,
     applied_config TEXT, archived_at TEXT NOT NULL, reason TEXT NOT NULL
   );`,
  // 직원별로 상태줄에서 배운 문맥 창 크기. herdr 는 상태줄이 잘리면 토큰을 200k 로 나눠 1M 세션의 % 를 5배로 부풀렸다.
  // 그렇게 적힌 값이 다음 전달 때 압축을 부르지 않게 비운다(다음 턴 끝에 바로 다시 잰다). headless 값은 실제 창 크기로 잰 것이라 둔다.
  `ALTER TABLE members ADD COLUMN context_window INTEGER;
   ALTER TABLE members ADD COLUMN context_window_source TEXT;
   UPDATE members SET context_pct = NULL WHERE backend IS NOT 'headless';`,
  // 새 keyset 조회만 BINARY (at,id)를 쓴다. 구형 rowid 조회 인덱스는 보존한다.
  `CREATE INDEX messages_project_page ON messages(project_id, at COLLATE BINARY, id COLLATE BINARY);
   CREATE INDEX messages_member_page ON messages(project_id, member_id, at COLLATE BINARY, id COLLATE BINARY);
   CREATE INDEX messages_target_page ON messages(project_id, target_member_id, at COLLATE BINARY, id COLLATE BINARY);`,
  // 외부 쓰기 전에 봉투/기준선/시도를 commit한다. 옛 입력에 새 수신 증거를 만들지 않는다.
  `CREATE TABLE delivery_recovery (
     delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id) ON DELETE CASCADE,
     marker TEXT UNIQUE,
     phase TEXT NOT NULL DEFAULT 'none'
       CHECK (phase IN ('none','checking','waiting','retry_wait','needs_owner','resolved','stopped')),
     reason TEXT,
     version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
     auto_attempts INTEGER NOT NULL DEFAULT 0 CHECK (auto_attempts >= 0),
     check_count INTEGER NOT NULL DEFAULT 0 CHECK (check_count >= 0),
     active_check_ms INTEGER NOT NULL DEFAULT 0 CHECK (active_check_ms >= 0),
     next_check_at TEXT,
     last_checked_at TEXT,
     evidence_json TEXT NOT NULL DEFAULT '[]',
     updated_at TEXT NOT NULL
   );
   INSERT INTO delivery_recovery (delivery_id, updated_at)
     SELECT id, COALESCE(delivered_at, created_at) FROM deliveries;
   CREATE INDEX delivery_recovery_due ON delivery_recovery(phase, next_check_at);
   CREATE TABLE delivery_dispatches (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     bundle_marker TEXT NOT NULL UNIQUE,
     cli TEXT NOT NULL,
     backend TEXT NOT NULL,
     generation INTEGER NOT NULL CHECK (generation >= 0),
     native_session_id TEXT,
     terminal_identity_json TEXT NOT NULL,
     baseline_json TEXT NOT NULL,
     wire_text TEXT NOT NULL,
     wire_sha256 TEXT NOT NULL,
     transport_state TEXT NOT NULL
       CHECK (transport_state IN ('prepared','write_started','accepted','rejected','unknown')),
     submit_attempts INTEGER NOT NULL DEFAULT 0 CHECK (submit_attempts BETWEEN 0 AND 1),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX delivery_dispatches_member ON delivery_dispatches(member_id, created_at);
   CREATE TABLE delivery_dispatch_items (
     dispatch_id TEXT NOT NULL REFERENCES delivery_dispatches(id) ON DELETE CASCADE,
     delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
     ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
     source_revision TEXT,
     PRIMARY KEY (dispatch_id, delivery_id),
     UNIQUE (dispatch_id, ordinal)
   );
   CREATE INDEX delivery_dispatch_items_delivery ON delivery_dispatch_items(delivery_id);
   CREATE TABLE delivery_recovery_operations (
     operation_id TEXT PRIMARY KEY,
     delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
     request_json TEXT NOT NULL,
     result_json TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   ALTER TABLE activity ADD COLUMN delivery_event_key TEXT;
   CREATE UNIQUE INDEX activity_delivery_event ON activity(delivery_event_key)
     WHERE delivery_event_key IS NOT NULL;`,
  // 기존 실측 window 열을 재추가하거나 값을 초기화하지 않는다. 상태는 같은 세대에서 lazy 생성한다.
  `CREATE TABLE member_context_state (
     member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
     generation INTEGER NOT NULL CHECK (generation >= 0),
     binding_nonce TEXT NOT NULL,
     rollout_path TEXT,
     rollout_offset INTEGER NOT NULL DEFAULT 0 CHECK (rollout_offset >= 0),
     measurement_json TEXT,
     compaction_json TEXT,
     baseline_json TEXT,
     updated_at TEXT NOT NULL
   );`,
  // 생성/종료 의도와 실제 실행은 별개다. 명부 삭제 뒤에도 신원과 중단 통지 증거를 보존한다.
  `CREATE TABLE lifecycle_journal (
     operation_id TEXT PRIMARY KEY,
     member_id TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     intent TEXT NOT NULL CHECK (intent IN ('start','sleep','close','archive','fresh_session')),
     phase TEXT NOT NULL CHECK (phase IN ('prepared','started','unknown','confirmed','refused')),
     generation INTEGER NOT NULL CHECK (generation >= 0),
     terminal_identity_json TEXT NOT NULL,
     run_id TEXT,
     delivery_ids_json TEXT NOT NULL DEFAULT '[]',
     baseline_json TEXT,
     reason TEXT,
     exit_code INTEGER,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX lifecycle_journal_pending ON lifecycle_journal(phase, updated_at);
   CREATE INDEX lifecycle_journal_member ON lifecycle_journal(member_id, generation, created_at);
   CREATE TABLE execution_journal (
     run_id TEXT PRIMARY KEY,
     member_id TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     generation INTEGER NOT NULL CHECK (generation >= 0),
     terminal_identity_json TEXT NOT NULL,
     turn INTEGER,
     delivery_ids_json TEXT NOT NULL DEFAULT '[]',
     phase TEXT NOT NULL CHECK (phase IN ('received','starting','running','ended','interrupted','unknown')),
     input_received_at TEXT,
     started_at TEXT,
     last_progress_at TEXT,
     ended_at TEXT,
     result TEXT CHECK (result IN ('success','error','interrupted')),
     reason TEXT,
     exit_code INTEGER,
     interruption_notified_at TEXT,
     report_requested_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX execution_journal_member ON execution_journal(member_id, generation, phase);
   CREATE INDEX execution_journal_pending ON execution_journal(phase, updated_at);
   CREATE TABLE terminal_leases (
     member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
     claim_id TEXT NOT NULL UNIQUE,
     lease_id TEXT NOT NULL UNIQUE,
     generation INTEGER NOT NULL CHECK (generation >= 0),
     terminal_identity_json TEXT NOT NULL,
     expires_at INTEGER NOT NULL,
     last_input_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_input_sequence >= 0)
   );
   CREATE INDEX terminal_leases_expiry ON terminal_leases(expires_at);
   CREATE TABLE operation_receipts (
     operation_id TEXT PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('fresh_session','terminal_control','settings','member_config','todo_done')),
     project_id TEXT,
     member_id TEXT,
     status TEXT NOT NULL CHECK (status IN ('pending','applied','refused','unknown')),
     request_json TEXT NOT NULL,
     result_json TEXT,
     code TEXT,
     error TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     CHECK ((status = 'pending' AND result_json IS NULL AND code IS NULL AND error IS NULL)
       OR (status = 'applied' AND result_json IS NOT NULL AND code IS NULL AND error IS NULL)
       OR (status IN ('refused','unknown') AND result_json IS NULL AND code IS NOT NULL AND error IS NOT NULL))
   );
   CREATE INDEX operation_receipts_member ON operation_receipts(member_id, created_at);
   CREATE TABLE agent_operation_receipts (
     operation_id TEXT PRIMARY KEY,
     member_id TEXT NOT NULL,
     project_id TEXT NOT NULL,
     tool_name TEXT NOT NULL,
     request_json TEXT NOT NULL,
     result_json TEXT NOT NULL,
     created_at TEXT NOT NULL
   );`,
  // CAS는 도메인 변경과 같은 transaction에서 증가시킨다. 옛 판 검토/활동 시각을 추정하지 않는다.
  `CREATE TABLE domain_revisions (
     domain TEXT PRIMARY KEY,
     revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
   );
   INSERT INTO domain_revisions (domain) VALUES ('settings');
   ALTER TABLE members ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 0 CHECK (config_revision >= 0);
   ALTER TABLE members ADD COLUMN status_observation_json TEXT;
   ALTER TABLE members ADD COLUMN blocked_reason TEXT;
   ALTER TABLE members ADD COLUMN subagent_state_json TEXT;
   ALTER TABLE members ADD COLUMN now_at TEXT;
   ALTER TABLE members ADD COLUMN manual_activity_at TEXT;
   ALTER TABLE members ADD COLUMN lifecycle_state_json TEXT;
   ALTER TABLE todos ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
   ALTER TABLE projects ADD COLUMN board_revision INTEGER NOT NULL DEFAULT 0 CHECK (board_revision >= 0);
   ALTER TABLE projects ADD COLUMN board_requested_revision INTEGER CHECK (board_requested_revision >= 0);
   ALTER TABLE projects ADD COLUMN board_completed_revision INTEGER CHECK (board_completed_revision >= 0);
   ALTER TABLE projects ADD COLUMN board_reviewed_revision INTEGER CHECK (board_reviewed_revision >= 0);
   ALTER TABLE projects ADD COLUMN board_requested_at TEXT;
   ALTER TABLE projects ADD COLUMN board_completed_at TEXT;
   ALTER TABLE deliveries ADD COLUMN next_attempt_at TEXT;
   ALTER TABLE deliveries ADD COLUMN source_revision TEXT;
   ALTER TABLE deliveries ADD COLUMN retry_scope TEXT;
   ALTER TABLE deliveries ADD COLUMN retry_reason TEXT;
   ALTER TABLE deliveries ADD COLUMN correction_revision INTEGER CHECK (correction_revision >= 0);
   CREATE INDEX deliveries_due ON deliveries(status, next_attempt_at, member_id);
   CREATE INDEX deliveries_reference ON deliveries(ref_type, ref_id, member_id);
   ALTER TABLE decisions ADD COLUMN follow_up_json TEXT;
   CREATE TABLE report_references (
     source_message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     file_ids_json TEXT NOT NULL DEFAULT '[]',
     decision_ids_json TEXT NOT NULL DEFAULT '[]',
     authored_at TEXT NOT NULL,
     sequence INTEGER NOT NULL CHECK (sequence >= 0),
     corrects_message_id TEXT
   );
   CREATE INDEX report_references_order ON report_references(project_id, sequence);
   CREATE TABLE manual_inbox_batches (
     id TEXT PRIMARY KEY,
     member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL,
     acknowledged_at TEXT
   );
   CREATE UNIQUE INDEX manual_inbox_open ON manual_inbox_batches(member_id) WHERE acknowledged_at IS NULL;
   CREATE TABLE manual_inbox_items (
     batch_id TEXT NOT NULL REFERENCES manual_inbox_batches(id) ON DELETE CASCADE,
     delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
     ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
     PRIMARY KEY (batch_id, delivery_id),
     UNIQUE (delivery_id),
     UNIQUE (batch_id, ordinal)
   );`,
  // SQL은 서버 ID나 과거 사건을 만들지 않는다. PushStore가 초기화/episode baseline을 소유한다.
  `CREATE TABLE push_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     server_id TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL
   );
   CREATE TABLE push_devices (
     id TEXT PRIMARY KEY,
     label TEXT NOT NULL,
     platform TEXT NOT NULL CHECK (platform = 'ios'),
     bundle_id TEXT NOT NULL,
     environment TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
     token TEXT,
     authorization TEXT NOT NULL CHECK (authorization IN ('authorized','provisional','ephemeral','denied','notDetermined')),
     enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
     preferences TEXT NOT NULL DEFAULT '{"decision":true,"approval_wait":true,"error":true,"report_complete":true}',
     state TEXT NOT NULL CHECK (state IN ('active','revoked','invalid','expired')),
     revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
     registration_generation INTEGER NOT NULL DEFAULT 1 CHECK (registration_generation > 0),
     registered_at TEXT NOT NULL,
     last_seen_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     revoked_at TEXT,
     invalidated_at TEXT,
     last_accepted_at TEXT,
     last_failure TEXT CHECK (last_failure IN ('token_invalid','provider_error','temporary_error'))
   );
   CREATE UNIQUE INDEX push_devices_token ON push_devices(bundle_id, environment, token) WHERE token IS NOT NULL;
   CREATE INDEX push_devices_expiry ON push_devices(state, expires_at);
   CREATE TABLE push_events (
     id TEXT PRIMARY KEY,
     source_key TEXT NOT NULL UNIQUE,
     kind TEXT NOT NULL CHECK (kind IN ('decision','approval_wait','error','report_complete','test')),
     project_id TEXT,
     member_id TEXT,
     target TEXT NOT NULL,
     occurred_at TEXT NOT NULL,
     expires_at TEXT NOT NULL
   );
   CREATE INDEX push_events_expiry ON push_events(expires_at);
   CREATE TABLE push_episodes (
     member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
     blocked_generation INTEGER NOT NULL DEFAULT 0 CHECK (blocked_generation >= 0),
     blocked_active INTEGER NOT NULL DEFAULT 0 CHECK (blocked_active IN (0,1)),
     error_generation INTEGER NOT NULL DEFAULT 0 CHECK (error_generation >= 0),
     error_active INTEGER NOT NULL DEFAULT 0 CHECK (error_active IN (0,1)),
     error_digest TEXT
   );
   CREATE TABLE push_deliveries (
     id TEXT PRIMARY KEY,
     event_id TEXT NOT NULL REFERENCES push_events(id) ON DELETE CASCADE,
     device_id TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
     registration_generation INTEGER NOT NULL CHECK (registration_generation > 0),
     state TEXT NOT NULL CHECK (state IN ('queued','sending','retry','accepted','cancelled','invalid','expired','failed','unknown')),
     attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
     next_attempt_at TEXT NOT NULL,
     lease_until TEXT,
     last_status INTEGER,
     last_reason TEXT,
     accepted_at TEXT,
     expires_at TEXT NOT NULL,
     finished_at TEXT,
     UNIQUE (event_id, device_id)
   );
   CREATE INDEX push_deliveries_due ON push_deliveries(state, next_attempt_at);`,
  // 첫 보고 시각 + 120초의 고정 창. 보고 순서와 최초 수신 집합/취소 표식을 정규화해 보존한다.
  `CREATE TABLE push_report_groups (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     member_id TEXT NOT NULL,
     opened_at TEXT NOT NULL,
     closes_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', opened_at, '+120 seconds') IS NOT NULL
       AND closes_at = strftime('%Y-%m-%dT%H:%M:%fZ', opened_at, '+120 seconds')),
     last_message_id TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','cancelled')),
     event_id TEXT UNIQUE REFERENCES push_events(id) ON DELETE SET NULL,
     closed_at TEXT
   );
   CREATE UNIQUE INDEX push_report_groups_open ON push_report_groups(project_id, member_id) WHERE state = 'open';
   CREATE INDEX push_report_groups_due ON push_report_groups(state, closes_at);
   CREATE TABLE push_report_group_reports (
     group_id TEXT NOT NULL REFERENCES push_report_groups(id) ON DELETE CASCADE,
     message_id TEXT NOT NULL UNIQUE,
     ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
     PRIMARY KEY (group_id, ordinal)
   );
   CREATE TABLE push_report_group_recipients (
     group_id TEXT NOT NULL REFERENCES push_report_groups(id) ON DELETE CASCADE,
     device_id TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
     registration_generation INTEGER NOT NULL CHECK (registration_generation > 0),
     cancelled_at TEXT,
     PRIMARY KEY (group_id, device_id)
   );`,
  // 예전 실행기는 직원 보고를 총괄에게 넣을 때 원본 메시지 연결(ref)을 남기지 않았다. 그 보고들을 '전달 기록 없음'으로
  // 보고 시작 복구가 총괄에게 다시 넣지 않도록, 이 시점까지의 메시지는 보고 전달 추적 대상에서 뺀다.
  `CREATE TABLE report_delivery_tracking (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     legacy_max_rowid INTEGER NOT NULL CHECK (legacy_max_rowid >= 0)
   );
   INSERT INTO report_delivery_tracking (id, legacy_max_rowid) SELECT 1, COALESCE(MAX(rowid), 0) FROM messages;`,
  // 생성 때 대표가 쓴 목표 원문. now 변경과 독립하며 과거 프로젝트는 소급하지 않는다.
  `ALTER TABLE projects ADD COLUMN creation_goal TEXT;`,
  // CLI 작업 시각은 상태 패치와 분리한다. 기존 활동은 직원별로 한 번만 집계한다.
  `ALTER TABLE members ADD COLUMN last_active_at TEXT;
   UPDATE members SET last_active_at = recent.at
     FROM (SELECT member_id, MAX(at) AS at FROM activity
       WHERE kind IN ('turn_start', 'turn_end', 'tool', 'tool_result')
       GROUP BY member_id) AS recent
     WHERE members.id = recent.member_id;`,
  // 대표 지시 턴의 배정 확인. 활동 보관 한도와 무관하게 재시작·재전달을 합친다.
  `CREATE TABLE delegation_ack_turns (
     run_id TEXT PRIMARY KEY,
     member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     source_ids TEXT NOT NULL,
     assignments TEXT NOT NULL DEFAULT '[]',
     posted INTEGER NOT NULL DEFAULT 0,
     ended INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX delegation_ack_member ON delegation_ack_turns(member_id, ended);`,
  // UX-T1: 직원·원문별 배정 확인과 정체 알림은 재시작해도 중복되지 않는다.
  `ALTER TABLE members ADD COLUMN config_deferred_json TEXT;
   ALTER TABLE delegation_ack_turns ADD COLUMN post_texts TEXT NOT NULL DEFAULT '[]';
   CREATE TABLE delegation_ack_receipts (
     member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     source_id TEXT NOT NULL,
     target_id TEXT NOT NULL,
     PRIMARY KEY(member_id, source_id, target_id)
   );
   INSERT OR IGNORE INTO delegation_ack_receipts
     SELECT t.member_id, s.value, json_extract(a.value, '$.memberId')
     FROM delegation_ack_turns t, json_each(t.source_ids) s, json_each(t.assignments) a WHERE t.ended = 1;
   CREATE TABLE delivery_stalls (
     delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id) ON DELETE CASCADE,
     detected_at TEXT NOT NULL
   );
   CREATE TABLE decision_close_audit (
     id INTEGER PRIMARY KEY,
     decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
     answered_decision_id TEXT NOT NULL REFERENCES decisions(id),
     actor_id TEXT NOT NULL,
     same_issue TEXT,
     answer_quote TEXT NOT NULL,
     created_at TEXT NOT NULL
   );`,
  // UX-T2: 원문과 자료 맥락은 재시작·지연 전달에서도 보존한다.
  `ALTER TABLE messages ADD COLUMN context_file_id TEXT;
   ALTER TABLE todos ADD COLUMN completion_note TEXT;
   ALTER TABLE todos ADD COLUMN completion_file_ids TEXT NOT NULL DEFAULT '[]';`,
  // Passive deliveries wait for a later execution, including across restarts.
  `ALTER TABLE deliveries ADD COLUMN next_turn_after_run INTEGER NOT NULL DEFAULT 0;
   UPDATE deliveries SET next_turn_after_run = COALESCE((
     SELECT MAX(e.rowid) FROM execution_journal e
     WHERE e.member_id = deliveries.member_id AND e.project_id = deliveries.project_id
       AND e.created_at <= deliveries.created_at
   ), 0);
   ALTER TABLE delivery_stalls ADD COLUMN resolved_at TEXT;`,
  // Delivery snapshots can cross between WS, POST and GET. Persist ordering across retries/restarts.
  `ALTER TABLE messages ADD COLUMN delivery_revision INTEGER NOT NULL DEFAULT 0;`,
  // Todo hygiene: durable passive reminder and stale-board review throttles.
  `ALTER TABLE todos ADD COLUMN stale_notified_at TEXT;
   ALTER TABLE projects ADD COLUMN stale_review_at TEXT;`,
  // Owner decisions for legacy messages without a recipient; also the durable idempotency receipt/audit.
  `CREATE TABLE unassigned_message_recoveries (
     message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
     operation_id TEXT PRIMARY KEY,
     request_json TEXT NOT NULL,
     result_json TEXT NOT NULL,
     action TEXT NOT NULL CHECK (action IN ('send_to_conductor','dismiss')),
     actor TEXT NOT NULL CHECK (actor = 'owner'),
     member_id TEXT,
     created_at TEXT NOT NULL
   );
   CREATE INDEX unassigned_recoveries_message ON unassigned_message_recoveries(message_id);`,
  // File search schema and durable invalidations only; body backfill yields after startup.
  fileSearchMigration(),
  // v33: durable API recovery, usage notifications and delivery ownership/alerts.
  `CREATE TABLE api_recovery_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   ALTER TABLE decisions ADD COLUMN usage_limit_json TEXT;
   ALTER TABLE deliveries ADD COLUMN assigned_by TEXT;
   ALTER TABLE deliveries ADD COLUMN delay_notified_at TEXT;`,
  // v34: 0.4.0 의 새 표(db-v34.ts). 있던 표의 칸은 openDb 가 ensureV34Columns 로 더한다. 33 으로 내리는 길: iamceo db step-down 33.
  V34_TABLES,
];

/**
 * E4: 살아 있는 것만 빨리 찾는 색인과 오래된 안쪽 기록을 정리할 때 쓰는 색인.
 * MIGRATIONS 에 넣지 않는다: 이주 한 단계는 user_version 을 올리고, 옛 서버는 자기보다 높은 판의 DB 를 열지 않는다(supportedVersion).
 * 색인은 옛 서버가 몰라도 그대로 쓰고 지나가므로, 판 번호를 두지 않고 열 때마다 IF NOT EXISTS 로 만든다.
 * 부분 색인의 WHERE 는 store.ts 의 쿼리 조건과 글자까지 같아야 SQLite 가 고른다(tests/record-retention.test.ts 가 쿼리 계획으로 본다).
 * 표·열은 여기서 만들거나 바꾸지 않는다.
 */
export const LIVE_INDEXES: readonly string[] = [
  // listPendingExecutions: 끝나지 않은 실행만. 실행기 사건마다 불린다.
  `CREATE INDEX IF NOT EXISTS execution_journal_open ON execution_journal(created_at) WHERE phase NOT IN ('ended','interrupted')`,
  // 직원 목록(MEMBER_SELECT)이 세대별 마지막 실행 하나를 고른다.
  `CREATE INDEX IF NOT EXISTS execution_journal_member_recent ON execution_journal(member_id, generation, created_at)`,
  // 전달 읽기 묶음(withDeliveryRead)의 직원별 마지막 시작 실행과 결과 보고 누락 안내. 이 색인이 없으면 실행 기록 전체를 훑었다.
  `CREATE INDEX IF NOT EXISTS execution_journal_project ON execution_journal(project_id, member_id)`,
  // 전달 읽기 묶음이 프로젝트의 전달을 읽는다. 이 색인이 없으면 모든 프로젝트의 전달을 훑었다.
  `CREATE INDEX IF NOT EXISTS deliveries_project ON deliveries(project_id)`,
  // 재시작 복구가 아직 쓰지 않은 봉투만 찾는다.
  `CREATE INDEX IF NOT EXISTS delivery_dispatches_prepared ON delivery_dispatches(created_at) WHERE transport_state = 'prepared'`,
  // 시작할 때 결과를 모르는 영수증만 찾는다.
  `CREATE INDEX IF NOT EXISTS operation_receipts_pending ON operation_receipts(created_at) WHERE status = 'pending'`,
  // 보존 기한 정리(Store.pruneInternalRecords)가 끝난 것만 시각 순으로 찾는다.
  `CREATE INDEX IF NOT EXISTS delivery_dispatches_settled ON delivery_dispatches(updated_at) WHERE transport_state IN ('accepted','rejected')`,
  `CREATE INDEX IF NOT EXISTS operation_receipts_settled ON operation_receipts(updated_at) WHERE status != 'pending'`,
  `CREATE INDEX IF NOT EXISTS agent_operation_receipts_created ON agent_operation_receipts(created_at)`,
  `CREATE INDEX IF NOT EXISTS delivery_recovery_operations_created ON delivery_recovery_operations(created_at)`,
  // 0.2.10: 쌓인 전달 이력 전체를 읽지 않고 살아 있는 것만 찾는다(docs/spec.md '전달 이력 읽기').
  // 글 조립(정정된 보고의 supersededBy)과 30초 틱의 고아 보고 점검. 없으면 글 하나마다 그 프로젝트의 보고 출처를 다 훑었다.
  `CREATE INDEX IF NOT EXISTS report_references_corrects ON report_references(corrects_message_id, sequence) WHERE corrects_message_id IS NOT NULL`,
  // 전달 읽기 묶음·전달 알림: 아직 전달되지 않은 전달만.
  `CREATE INDEX IF NOT EXISTS deliveries_open ON deliveries(project_id) WHERE status != 'delivered'`,
  // 펌프 진입(fenced)·수신 확인: 쓰기 결과를 모르는 봉투만. 없으면 그 팀장의 봉투 이력 전체를 읽었다.
  `CREATE INDEX IF NOT EXISTS delivery_dispatches_physical ON delivery_dispatches(member_id, created_at) WHERE transport_state IN ('prepared','write_started','unknown')`,
  // 처리된 결재를 최근 순으로(상태 묶음·결재됨 목록·인용 대조). 없으면 그 프로젝트의 처리된 결재 전부를 정렬했다.
  `CREATE INDEX IF NOT EXISTS decisions_done_order ON decisions(project_id, COALESCE(answered_at, created_at)) WHERE status != 'open'`,
  // 홈 요약의 대표 판단 수: 실패한 대표 글만(최근 순 정렬까지 이 색인으로).
  `CREATE INDEX IF NOT EXISTS messages_owner_failed ON messages(project_id, at, id) WHERE mine = 1 AND delivery = 'failed'`,
  // 30초 틱의 고아 대표 글 점검(listMessagesMissingDeliveries): 아직 나가지 않은 대표 글만. 없으면 프로젝트의 대화 전체를 훑었다.
  `CREATE INDEX IF NOT EXISTS messages_owner_pending ON messages(project_id, at, id) WHERE mine = 1 AND delivery IN ('queued','held')`,
];

/** 색인이 하나 실패해도(디스크 부족 등) 서버는 뜬다. 색인은 빠르게 할 뿐 결과를 바꾸지 않는다. */
export function ensureLiveIndexes(db: Database): string[] {
  const failed: string[] = [], why = new Set<string>();
  for (const sql of LIVE_INDEXES) {
    try { db.exec(sql); }
    catch (error) { failed.push(/INDEX IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? sql); why.add(dbErrorCode(error)); }
  }
  if (failed.length) console.warn(`[db] 보조 색인을 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

/**
 * G(C3): 기기마다 따로 주는 열쇠(auth_devices)와 접속 기록(auth_events), 공용 접속 코드의 마지막 접속(auth_shared_seen).
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다.
 * 이전 판은 이 표들을 모른 채 그대로 지나가고(기기 열쇠는 받지 않고 공용 코드만 받는다), 다시 올리면 그대로 쓴다.
 * 열쇠는 원문이 아니라 SHA-256 만 둔다. 코드·열쇠 값은 어느 표에도 넣지 않는다(server/devices.ts).
 */
export const AUTH_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS auth_devices (
     id TEXT PRIMARY KEY,
     secret_hash TEXT NOT NULL,
     name TEXT NOT NULL,
     platform TEXT,
     created_at TEXT NOT NULL,
     created_address TEXT,
     last_seen_at TEXT,
     last_address TEXT,
     revoked_at TEXT,
     revoked_reason TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS auth_shared_seen (
     platform TEXT PRIMARY KEY,
     last_seen_at TEXT NOT NULL,
     last_address TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS auth_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,
     at TEXT NOT NULL,
     last_at TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 1,
     reason TEXT,
     address TEXT,
     device_id TEXT,
     device_name TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS auth_events_last_at ON auth_events(last_at)`,
];

/** 만들지 못해도 서버는 뜬다. 그때 공용 접속 코드는 그대로 통하고, 짝 맺기는 열쇠를 저장하지 못해 503 으로 답하며 기록은 남기지 않는다(server/devices.ts). */
export function ensureAuthTables(db: Database): boolean {
  try {
    db.transaction(() => { for (const sql of AUTH_TABLES) db.exec(sql); })();
    return true;
  } catch (error) {
    console.warn(`[db] 기기 열쇠·접속 기록 표를 만들지 못했습니다${retryNote([dbErrorCode(error)])}`);
    return false;
  }
}

/**
 * 0.3.4: 위젯·실시간 표시의 푸시 토큰(server/push/glance-store.ts). 기기와 종류(widget·activity·activity_start)마다 한 줄.
 * 표만 더한다: 이전 판 서버는 모른 채 지나간다. auth_device_id 는 등록한 기기 열쇠(공용 접속 코드로 올렸으면 NULL)이고, 끊긴 기기의 줄을 지우는 데 쓴다.
 * activity_started_at·start_after·start_log·ended_started_at 은 밀리초다.
 */
export const GLANCE_TABLE = `CREATE TABLE IF NOT EXISTS glance_subscriptions (
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  token TEXT NOT NULL,
  environment TEXT NOT NULL,
  language TEXT,
  auth_device_id TEXT,
  activity_id TEXT,
  activity_started_at INTEGER,
  start_log TEXT NOT NULL DEFAULT '[]',
  start_after INTEGER,
  ended_started_at INTEGER,
  registered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (device_id, kind)
)`;

/** 만들지 못해도 서버는 뜬다. 그때는 토큰을 받지 않는다(capabilities.glancePush 가 false). */
export function ensureGlanceTable(db: Database): boolean {
  try { db.exec(GLANCE_TABLE); return true; } catch (error) {
    console.warn(`[db] 위젯·실시간 표시 등록 표를 만들지 못했습니다${retryNote([dbErrorCode(error)])}`);
    return false;
  }
}

/**
 * F(E9): 보류·거절 사유 코드 열. members.fence_code(lastError 가 뜻하는 보류), messages.delivery_code(deliveryNote 가 뜻하는 보류),
 * operation_receipts.reason(넓은 거절 코드 아래의 좁은 사유). server/hold-codes.ts 가 쓰고 맞춘다.
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 열을 더하기만 한다(지우거나 이름을 바꾸지 않는다).
 */
export const ERROR_CODE_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["members", "fence_code"],
  ["messages", "delivery_code"],
  ["operation_receipts", "reason"],
];

/** 열이 없으면 더하고, 이전 판 서버가 고쳤을지 모르는 행의 코드를 문장에서 다시 맞춘다. 실패하면 서버가 뜨지 않는다(이 열을 늘 쓴다). */
export function ensureErrorCodeColumns(db: Database): void {
  db.transaction(() => {
    for (const [table, column] of ERROR_CODE_COLUMNS) {
      const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
      if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
    reconcileHoldCodes(db);
  })();
}

/**
 * L(E3): 팀장마다 전달 펌프의 마지막 판정 한 줄. 화면의 대기 사유는 이 줄만 읽는다(server/pump-verdict.ts).
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다.
 * 이전 판 서버는 이 표를 모른 채 지나가고(예전처럼 대기 사유를 추측한다), 팀장을 지우면 ON DELETE CASCADE 가 함께 지운다.
 */
export const DELIVERY_VERDICT_TABLE = `CREATE TABLE IF NOT EXISTS member_delivery_verdicts (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  wait_reason TEXT NOT NULL,
  since TEXT NOT NULL,
  detail_json TEXT,
  overdue_at TEXT,
  updated_at TEXT NOT NULL
)`;

/** 만들지 못해도 서버는 뜬다. 그때는 판정을 남기지 못해 미전달이 '이유 없는 대기'로 보이고, 정체 점검이 스스로 다시 민다. */
export function ensureDeliveryVerdicts(db: Database): boolean {
  try {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'member_delivery_verdicts'").get()) db.exec(DELIVERY_VERDICT_TABLE);
    return true;
  } catch (error) {
    console.warn(`[db] 전달 판정 표를 만들지 못했습니다${retryNote([dbErrorCode(error)])}`);
    return false;
  }
}

/**
 * K(E2): 도구 승인 카드의 요약 열(decisions.tool_permission_json). 있으면 그 결재는 kind "tool_permission" 이다.
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 열을 더하기만 한다.
 * 이전 판 서버는 이 열을 모른 채 그 카드를 보통 결재로 본다. 그래서 열린 카드는 서버가 멈출 때 닫고(ToolPermissions.dispose),
 * 비정상 종료로 남은 것은 새 서버가 시작할 때 닫는다(closeLeftovers).
 * 실패하면 서버가 뜨지 않는다: 결재 조회가 이 열을 늘 쓴다.
 */
export function ensureToolPermissionColumn(db: Database): void {
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(decisions)").all();
  if (!columns.some(c => c.name === "tool_permission_json")) db.exec("ALTER TABLE decisions ADD COLUMN tool_permission_json TEXT");
}

/**
 * 큰 영상 올리기: 영상에서 뽑은 장면 그림(attachments.scenes_json, store.ts 의 StoredScenes).
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 열을 더하기만 한다.
 * 실패하면 서버가 뜨지 않는다: 첨부를 만들 때 이 열을 늘 쓴다.
 */
export function ensureAttachmentScenesColumn(db: Database): void {
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(attachments)").all();
  if (!columns.some(c => c.name === "scenes_json")) db.exec("ALTER TABLE attachments ADD COLUMN scenes_json TEXT");
}

/**
 * T(F6): 사용량 보기. 팀장별·날짜별로 모은 CLI 보고값(usage_daily), 세션마다 마지막으로 본 누적값(usage_sessions, 다음 증가분을 셀 기준),
 * 계정 한도의 마지막 사용률(usage_limits). 모으고 읽는 것은 server/usage.ts 가 한다.
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 이전 판은 이 표들을 모른 채 지나간다.
 * 팀장 행을 지워도(닫기) 사용량은 남긴다(이름을 함께 적어 둔다). 프로젝트를 지우면 ON DELETE CASCADE 가 그 프로젝트의 사용량도 지운다.
 * 보존 기한은 안쪽 기록과 같은 90일(storage-maintenance.ts RECORD_RETENTION_MS)이다.
 */
export const USAGE_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS usage_daily (
     day TEXT NOT NULL,
     member_id TEXT NOT NULL,
     provider TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     member_name TEXT NOT NULL,
     member_kind TEXT NOT NULL,
     cost_usd REAL,
     input_tokens INTEGER,
     output_tokens INTEGER,
     samples INTEGER NOT NULL DEFAULT 0,
     last_at TEXT NOT NULL,
     PRIMARY KEY (day, member_id, provider)
   )`,
  `CREATE INDEX IF NOT EXISTS usage_daily_project ON usage_daily(project_id, day)`,
  `CREATE TABLE IF NOT EXISTS usage_sessions (
     provider TEXT NOT NULL,
     session_id TEXT NOT NULL,
     member_id TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     cost_usd REAL,
     input_tokens INTEGER,
     output_tokens INTEGER,
     sample_at INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (provider, session_id)
   )`,
  `CREATE INDEX IF NOT EXISTS usage_sessions_project ON usage_sessions(project_id)`,
  `CREATE TABLE IF NOT EXISTS usage_limits (
     provider TEXT NOT NULL,
     window_id TEXT NOT NULL,
     window_minutes INTEGER,
     used_pct REAL NOT NULL,
     resets_at TEXT,
     observed_at TEXT NOT NULL,
     PRIMARY KEY (provider, window_id)
   )`,
];

/**
 * 0.4.0: 대화 기록에서 센 토큰(server/usage-tokens.ts). 표만 더한다: 0.3.4 로 내려도 옛 표(usage_daily·usage_sessions)를 예전처럼 이어 쓰고,
 * 다시 올리면 읽은 자리부터 이어 센다. usage_daily 의 토큰 칸은 상태줄에서 온 값이라 0.4.0 은 보이지 않는다(옛 판을 위해 계속 적는다).
 * usage_token_ids 는 이미 센 응답 id 의 해시(두 번 세지 않게), usage_token_files 는 파일마다 읽은 자리다. 둘 다 35일만 둔다.
 */
export const USAGE_TOKEN_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS usage_tokens (
     day TEXT NOT NULL,
     member_id TEXT NOT NULL,
     provider TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     member_name TEXT NOT NULL,
     member_kind TEXT NOT NULL,
     input_tokens INTEGER NOT NULL,
     cache_write_tokens INTEGER NOT NULL,
     cache_read_tokens INTEGER NOT NULL,
     output_tokens INTEGER NOT NULL,
     last_at TEXT NOT NULL,
     PRIMARY KEY (day, member_id, provider)
   )`,
  `CREATE INDEX IF NOT EXISTS usage_tokens_project ON usage_tokens(project_id, day)`,
  `CREATE TABLE IF NOT EXISTS usage_token_files (
     provider TEXT NOT NULL,
     session_id TEXT NOT NULL,
     name TEXT NOT NULL,
     read_offset INTEGER NOT NULL,
     size INTEGER NOT NULL,
     mtime_ms REAL NOT NULL,
     anchor TEXT NOT NULL,
     state TEXT NOT NULL,
     PRIMARY KEY (provider, session_id, name)
   )`,
  `CREATE TABLE IF NOT EXISTS usage_token_ids (id INTEGER PRIMARY KEY, day INTEGER NOT NULL)`,
];

/** 만들지 못해도 서버는 뜬다. 그때 사용량은 모으지 않고, GET /api/usage 는 빈 보고를 준다(server/usage.ts). */
export function ensureUsageTables(db: Database): boolean {
  try {
    db.transaction(() => { for (const sql of [...USAGE_TABLES, ...USAGE_TOKEN_TABLES]) db.exec(sql); })();
    return true;
  } catch (error) {
    console.warn(`[db] 사용량 표를 만들지 못했습니다${retryNote([dbErrorCode(error)])}`);
    return false;
  }
}

/**
 * 0.2.6 Y: 서버가 만든 글의 코드와 값(shared/server-text.ts). messages·decisions·activity 의 text_ref 는 {lang, code, params, …} JSON.
 * 없으면(NULL) 예전처럼 문장만 있다. (알림 기기의 언어 열 push_devices.language 는 server/push/schema.ts 가 더한다.)
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 열을 더하기만 한다.
 * 이전 판 서버는 이 열을 모른 채 문장만 쓰고 고친다. 응답에 실을 때 문장과 코드가 맞는지 다시 보므로(store.ts) 낡은 코드는 나가지 않는다.
 * 실패하면 서버가 뜨지 않는다: 글을 쓰고 읽을 때 이 열을 늘 쓴다.
 */
export const SERVER_TEXT_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["messages", "text_ref"],
  ["decisions", "text_ref"],
  ["activity", "text_ref"],
];

export function ensureServerTextColumns(db: Database): void {
  db.transaction(() => {
    for (const [table, column] of SERVER_TEXT_COLUMNS) {
      const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
      if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
  })();
}

/**
 * 0.2.7 묶음 5(D5-5): 대표 상시 규칙. 총괄(본사는 본사 AI)이 대표 원문을 실어 `rule` 도구로 프로젝트에 남긴다(server/project-rules.ts).
 * 뺀 규칙도 행은 남긴다(removed_at). 프로젝트(알림은 팀장도)를 지우면 ON DELETE CASCADE 가 함께 지운다.
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 이전 판은 이 표를 모른 채 지나간다.
 */
export const PROJECT_RULES_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_rules (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     text TEXT NOT NULL,
     quote TEXT NOT NULL,
     source_id TEXT,
     source_at TEXT,
     added_by TEXT NOT NULL,
     created_at TEXT NOT NULL,
     removed_at TEXT,
     removed_by TEXT,
     remove_quote TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS project_rules_project ON project_rules(project_id, created_at)`,
  // 묶음 5 검토: 깨어 있는 세션에 알릴 '바뀐 규칙'·'압축 뒤 다시 알릴 목록'. 대기열(deliveries)에 깨우지 않는 글로 미리 두면 쉬는 팀장마다
  // 대기열 수가 1로 남아(앱 '대기열 1', AI CLI 전환 막힘, 잠재울 후보에서 빠짐) 여기 적어 두고, 그 팀장에게 실제로 봉투를 보낼 때 한 건으로 만들어 싣는다.
  `CREATE TABLE IF NOT EXISTS project_rule_notices (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     rule_id TEXT,
     created_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS project_rule_notices_member ON project_rule_notices(member_id, id)`,
];

/**
 * 0.3.0 결정 기록(.pumasi/secretary/SPEC-0.3.0.md S9): 비서가 남기는 대표 결정 기록은 상시 규칙 표의 행이다. 판 번호를 올리지 않고 열만 더한다.
 * entry_kind 'rule'|'decision'(NULL 은 지금까지의 상시 규칙), reason 까닭, supersedes 이 행이 대신한 앞 행, superseded_by 이 행을 대신한 뒤 행,
 * added_by_id 남긴 세션 id(added_by 는 화면 이름 그대로). 비서가 남긴 행에만 값이 들어간다(모드를 켜지 않은 프로젝트의 행은 예전과 같다).
 * 이전 판 서버는 이 열을 모른 채 지나간다: 살아 있는 행(removed_at IS NULL)을 모두 상시 규칙으로 싣는다.
 */
export const PROJECT_RULE_DECISION_COLUMNS: readonly (readonly [column: string, type: string])[] = [
  ["entry_kind", "TEXT"],
  ["reason", "TEXT"],
  ["supersedes", "TEXT"],
  ["superseded_by", "TEXT"],
  ["added_by_id", "TEXT"],
];

/**
 * 0.3.1(.pumasi/secretary/SPEC-0.3.1.md T13·R3): 결정 기록의 두 열. 판 번호를 올리지 않고 열만 더한다.
 * request_id 는 이 결정이 묶인 요청(`rq_…`, 비서의 rule 도구 kind decision 의 request_id). 그 요청이 끝나면(done·dropped) 결정을 지난 기록으로 내린다.
 * added_via 는 NULL(세션이 남김) | 'owner_app'(대표가 앱에서 직접 씀, POST /api/projects/:id/rules).
 * 결정 기록 열(PROJECT_RULE_DECISION_COLUMNS)과 따로 더한다: 이 열을 못 더해도 0.3.0 결정 기록은 그대로 돈다(ProjectRuleBook.hasRecordColumns).
 * 이전 판 서버는 이 열을 모른 채 지나간다(대표가 앱에서 쓴 행은 quote = 본문이라 '대표 원문 "본문"'으로 맞게 실린다).
 */
export const PROJECT_RULE_RECORD_COLUMNS: readonly (readonly [column: string, type: string])[] = [
  ["request_id", "TEXT"],
  ["added_via", "TEXT"],
];

/** 만들지 못해도 서버는 뜬다. 그때 상시 규칙은 지침에 실리지 않고, `rule` 도구는 저장소 오류로 답한다(server/project-rules.ts). */
export function ensureProjectRules(db: Database): boolean {
  try {
    db.transaction(() => { for (const sql of PROJECT_RULES_TABLES) db.exec(sql); })();
  } catch (error) {
    console.warn(`[db] 대표 상시 규칙 표를 만들지 못했습니다${retryNote([dbErrorCode(error)])}`);
    return false;
  }
  // 0.3.0(S9): 결정 기록 열. 따로 더한다: 열을 더하지 못해도 상시 규칙은 지금처럼 돌고 결정 기록만 못 쓴다(ProjectRuleBook.hasDecisionColumns).
  try {
    db.transaction(() => {
      const columns = db.query<{ name: string }, []>("PRAGMA table_info(project_rules)").all();
      for (const [column, type] of PROJECT_RULE_DECISION_COLUMNS) if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE project_rules ADD COLUMN ${column} ${type}`);
    })();
  } catch (error) {
    console.warn(`[db] 대표 결정 기록 열을 더하지 못했습니다${retryNote([dbErrorCode(error)])}`);
  }
  // 0.3.1(T13·R3): 묶인 요청·대표가 앱에서 씀 열. 위와 따로 더한다(못 더해도 상시 규칙·0.3.0 결정 기록은 돈다).
  try {
    db.transaction(() => {
      const columns = db.query<{ name: string }, []>("PRAGMA table_info(project_rules)").all();
      for (const [column, type] of PROJECT_RULE_RECORD_COLUMNS) if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE project_rules ADD COLUMN ${column} ${type}`);
    })();
  } catch (error) {
    console.warn(`[db] 대표 결정 기록의 0.3.1 열을 더하지 못했습니다${retryNote([dbErrorCode(error)])}`);
  }
  return true;
}

/**
 * 0.2.7 묶음 4: 결재·자료의 판 갈이와 결재 답 첨부. decisions.replaces·replaced_by(ask 도구 replaces 로 잇는 앞뒤 카드),
 * decisions.answer_attachments(결재 답에 붙인 첨부 Attachment[] JSON)·last_answer_attachments(다시 열린 카드의 직전 답 첨부),
 * files.replaces·replaced_by(file 도구 replaces 로 잇는 앞뒤 판).
 * 색인과 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 열을 더하기만 한다.
 * 이전 판 서버는 이 열을 모른 채 지나간다(옛 판도 자료 목록에 다시 보이고, 결재 답 첨부는 전달 글에만 남는다).
 * 실패하면 서버가 뜨지 않는다: 자료·결재 조회가 이 열을 늘 쓴다.
 */
export const REVISION_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["decisions", "replaces"],
  ["decisions", "replaced_by"],
  ["decisions", "answer_attachments"],
  ["decisions", "last_answer_attachments"],
  // 0.3.5 목록 결재: 카드의 항목과 항목별 답(server/decision-items.ts StoredItems). 이전 판 서버는 detail·options 로 보통 결재처럼 다룬다.
  ["decisions", "items_json"],
  ["files", "replaces"],
  ["files", "replaced_by"],
];

export function ensureRevisionColumns(db: Database): void {
  db.transaction(() => {
    for (const [table, column] of REVISION_COLUMNS) {
      const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
      if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
  })();
}

/**
 * 0.2.10: 자료 판 잇기의 보조 색인과 기록 표. ensureRevisionColumns 뒤에 만든다(판 열이 있어야 색인을 만든다).
 * 색인·표와 같은 까닭으로 MIGRATIONS 에 넣지 않는다: 판 번호를 올리면 이전 판 서버가 이 DB 를 열지 못한다. 이전 판 서버는 모른 채 지나간다
 * (색인은 SQLite 가 알아서 고치고, 기록 표는 읽지 않는다. 프로젝트를 지우면 기록 행은 외래 키로 함께 지워진다).
 * - files_revisions: 판 연결(replaces·replaced_by)만 읽는 덮는 색인. 판 열은 html 뒤에 ALTER 로 붙어 있어 표에서 읽으면
 *   큰 html 의 넘침 페이지를 끝까지 따라간다(실측: 판이 이어진 아티팩트가 많으면 자료 목록 2.4 ms → 28 ms). store.ts 가 INDEXED BY 로 고른다.
 * - files_member_recent: 자동 잇기가 같은 팀장의 최근 자료만 본다.
 * - file_chain_journal: 서버가 고른 판 잇기(자동 잇기 source='auto', iamceo files tidy source='tidy')와 팀장이 바로잡은 것(unchain 으로 끊은 쌍 source='unchain',
 *   new_item:true 로 올린 자료 source='new_item': 정리가 다시 잇지 않게 남긴다. replaces 가 NOT NULL 이라 new_item 행은 표지 '*' 를 쓴다)의 기록.
 *   정리 계획·되돌리기·팀장의 잇기 끊기가 쓴다. 표 정의는 그대로다(행의 source 만 늘었다).
 * 실패해도 서버는 뜬다(색인이 없으면 예전처럼 표에서 읽는다: 느릴 뿐 결과는 같다. 기록 표가 없으면 정리 적용을 거절한다). 다음 시작 때 다시 한다.
 */
export const FILE_VERSION_SCHEMA: readonly string[] = [
  `CREATE INDEX IF NOT EXISTS files_revisions ON files(project_id, id, replaces, replaced_by)`,
  `CREATE INDEX IF NOT EXISTS files_member_recent ON files(project_id, member_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS file_chain_journal (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     batch_id TEXT NOT NULL,
     source TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     file_id TEXT NOT NULL,
     replaces TEXT NOT NULL,
     basis TEXT NOT NULL,
     created_at TEXT NOT NULL,
     undone_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS file_chain_journal_batch ON file_chain_journal(batch_id)`,
  `CREATE INDEX IF NOT EXISTS file_chain_journal_file ON file_chain_journal(file_id)`,
];

export function ensureFileVersionSchema(db: Database): string[] {
  const failed: string[] = [], why = new Set<string>();
  // 0.2.10 개발 중 한 갈래가 같은 이름의 '부분 색인'(WHERE replaces IS NOT NULL OR replaced_by IS NOT NULL)을 만들었다.
  // 그 색인으로는 store.ts 의 INDEXED BY 한 건 조회가 풀리지 않으므로('no query solution'), 남아 있으면 지우고 덮는 색인으로 다시 만든다.
  const partialRevisionIndex = () => db.query<{ name: string; partial: number }, []>("PRAGMA index_list(files)").all().some(i => i.name === "files_revisions" && i.partial === 1);
  try {
    if (partialRevisionIndex()) db.exec("DROP INDEX files_revisions");
  } catch { /* 잠금 등으로 지우지 못하면 아래에서 부분 색인이 남은 것을 보고 실패로 적는다. Store 는 덮는 색인일 때만 INDEXED BY 를 쓴다. */ }
  for (const sql of FILE_VERSION_SCHEMA) {
    try { db.exec(sql); }
    catch (error) { failed.push(/(?:INDEX|TABLE) IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? sql); why.add(dbErrorCode(error)); }
  }
  // 부분 색인이 그대로면 CREATE INDEX IF NOT EXISTS 가 아무것도 하지 않고 성공한다. 느린 길(표에서 읽기)이 조용히 남지 않게 실패로 적는다.
  try { if (partialRevisionIndex() && !failed.includes("files_revisions")) failed.push("files_revisions"); } catch { /* 읽지 못하면 넘어간다 */ }
  if (failed.length) console.warn(`[db] 자료 판 색인·기록 표를 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

/**
 * 0.3.0 비서 모드(.pumasi/secretary/SPEC-0.3.0.md). 판 번호를 올리지 않고 열·색인·표를 더하기만 한다(이전 판 서버도 이 DB 를 그대로 연다).
 * - messages.channel: NULL 은 대표 대화, 'team' 은 팀 소식(PM·팀장의 글, 팀 운영 시스템 글, 비서의 요청 기록). 모드가 꺼진 프로젝트의 글은 늘 NULL 이다.
 *   대표 글은 모드가 켜진 프로젝트에서 비서에게 보낸 것(받는 이 없음·비서)이 NULL, PM·팀장을 골라 보낸 비상구 글이 'team' 이다(Store.channelOf).
 *   비서의 결재 답(decision_answer)·요청(request)의 근거는 NULL 인 대표 글만 받는다.
 *   이전 판 서버는 이 열을 모른 채 NULL 로 쓴다(모드를 모르는 서버의 글은 모두 대표 대화다).
 * 뒤 단계(요청 추적판·소식 묶음·결재 답 근거·결정 기록)의 열·표도 이 목록에 더한다.
 */
export const SECRETARY_COLUMNS: readonly (readonly [table: string, column: string, type: string])[] = [
  ["messages", "channel", "TEXT"],
  // S7: 결재에 누가 답했나. NULL 은 대표(옛 답·앱의 답). 'secretary' 면 비서가 대표의 대화 글(answer_source_message_id)을 근거로 답했다.
  // answered_by_member 는 그 비서, answer_quote 는 그 대표 글의 원문 사본(팀장에게 가는 답 글에 싣는다). 다시 열면 모두 지운다.
  ["decisions", "answered_by", "TEXT"],
  ["decisions", "answered_by_member", "TEXT"],
  ["decisions", "answer_source_message_id", "TEXT"],
  ["decisions", "answer_quote", "TEXT"],
  // 0.3.1(.pumasi/secretary/SPEC-0.3.1.md C2·R5): 비서 글의 덧칸. 비서 글에만 값이 들어간다(대표 글·팀장 글·모드가 꺼진 프로젝트의 글은 NULL).
  // reply_to 는 그 글이 답한 대표 글 id, choices_json 은 빠른 답 단추(string[] JSON), memory_json 은 '기록함' 칩({ruleId,text} JSON).
  ["messages", "reply_to", "TEXT"],
  ["messages", "choices_json", "TEXT"],
  ["messages", "memory_json", "TEXT"],
  // 0.3.1(C4): 비서 글이 다룬 요청 id(Message.requestId). request.reply 글과 요청 끝·막힘 소식을 전한 글에만 값이 있다.
  ["messages", "request_id", "TEXT"],
  // 0.5.0: 비서의 AI 가 바뀐 것을 알리는 비서 글(MessageSecretaryAi JSON). 대표 글에 대한 답이 아니므로 '답함'·'소식을 전함' 판정은 이 글을 뺀다(secretary-ai-text.ts NOT_AI_NOTICE).
  ["messages", "secretary_ai_json", "TEXT"],
  // 0.5.1: 대표 글이 답장한 원글 id(Message.quote, server/message-quote.ts). 대표 글에만 값이 있다. 비서 글이 답한 대표 글은 위의 reply_to 로, 뜻이 다르다.
  ["messages", "quote_message_id", "TEXT"],
  // 0.3.1(R4): 비서가 대표 말로 답한 결재를 대표가 다시 답한 기록. previous_answer_json 은 앞 답(DecisionPreviousAnswer 모양에 내부 칸을 더한 JSON),
  // reanswered_at 은 다시 답한 때. 다시 열면(reopenDecision) 둘 다 지운다.
  ["decisions", "previous_answer_json", "TEXT"],
  ["decisions", "reanswered_at", "TEXT"],
];
/**
 * 0.3.1(C3·R2·C2): 요청 추적판(owner_requests)의 덧열. 표는 아래 SECRETARY_SCHEMA 가 만들므로 표를 만든 뒤에 더하고, 못 더해도 서버는 뜬다
 * (표가 없거나 열이 없으면 칸을 싣지 않는다: 0.3.0 요청 줄 그대로). reply_message_id 는 request.reply 로 남긴 비서 글,
 * result_message_id 는 끝냄·막힘을 알린 글, amended_at 은 마지막 덧붙임(request action amend) 때.
 */
export const OWNER_REQUEST_COLUMNS: readonly (readonly [column: string, type: string])[] = [
  ["reply_message_id", "TEXT"],
  ["result_message_id", "TEXT"],
  ["amended_at", "TEXT"],
  // 0.3.2: 이 요청이 되돌리는 앞 요청. 되돌리기가 끝나면 서버가 PM 정리만 남은(reported) 앞 요청도 끝낸다.
  ["reverts_request_id", "TEXT"],
];
export const SECRETARY_SCHEMA: readonly string[] = [
  // 팀 소식 칸(scope=team)의 쪽 읽기. 대표 대화(channel IS NULL)는 글 대부분이라 messages_project_page 로 읽는다.
  `CREATE INDEX IF NOT EXISTS messages_team_page ON messages(project_id, at COLLATE BINARY, id COLLATE BINARY) WHERE channel = 'team'`,
  // S7: 한 대표 글은 결재 하나의 답 근거로만 쓴다(server/flows/secretary.ts answerDecision).
  `CREATE INDEX IF NOT EXISTS decisions_answer_source ON decisions(answer_source_message_id) WHERE answer_source_message_id IS NOT NULL`,
  // S4 요청 추적판(server/secretary-book.ts). 비서가 request 도구로 PM 에게 넘긴 대표 요청 하나가 한 줄이다. 지우지 않는다(프로젝트를 지우면 CASCADE).
  // source_message_id 는 첫 대표 글(같은 첫 글로 다시 부르면 같은 요청), quote 는 서버가 복사한 대표 원문(여러 글이면 이어 붙임), summary·note 는 비서의 요약·메모.
  // stage: received → accepted → assigned → in_progress → reported → done | blocked | dropped. close_note 는 막힌 까닭·끝낸 말·취소 까닭.
  // record_message_id 는 팀 소식의 요청 기록 글, delivery_id 는 PM 에게 넣은 request 전달(PM 의 team_assign 이 이 요청에 이어지는 근거).
  `CREATE TABLE IF NOT EXISTS owner_requests (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     source_message_id TEXT NOT NULL,
     source_message_ids_json TEXT NOT NULL,
     secretary_id TEXT,
     pm_id TEXT,
     summary TEXT NOT NULL,
     quote TEXT NOT NULL,
     note TEXT,
     stage TEXT NOT NULL,
     stage_at TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     closed_at TEXT,
     close_note TEXT,
     record_message_id TEXT,
     delivery_id TEXT
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS owner_requests_source ON owner_requests(project_id, source_message_id)`,
  `CREATE INDEX IF NOT EXISTS owner_requests_project ON owner_requests(project_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS owner_requests_delivery ON owner_requests(delivery_id) WHERE delivery_id IS NOT NULL`,
  // 요청에 이어진 팀장 지시(PM 의 team_assign 이 만든 instruction 전달)와 그 팀장의 완료·막힘 보고.
  `CREATE TABLE IF NOT EXISTS owner_request_links (
     request_id TEXT NOT NULL REFERENCES owner_requests(id) ON DELETE CASCADE,
     delivery_id TEXT NOT NULL,
     member_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     reported_kind TEXT,
     reported_at TEXT,
     report_message_id TEXT,
     PRIMARY KEY (request_id, delivery_id)
   )`,
  `CREATE INDEX IF NOT EXISTS owner_request_links_delivery ON owner_request_links(delivery_id)`,
  // S5 소식 묶음. 프로젝트마다 열린 창은 하나다. closes_at 이 NULL 이면 깨우지 않는 항목만 쌓인 창(다음 깨우는 항목이 오면 시각이 정해진다).
  // 닫힐 때(state 'sent') 비서에게 news 전달 한 건(delivery_id)을 넣는다. 보낸 창은 recordMs(90일) 뒤 지운다(Store.pruneInternalRecords).
  `CREATE TABLE IF NOT EXISTS owner_digests (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     secretary_id TEXT,
     state TEXT NOT NULL,
     opened_at TEXT NOT NULL,
     closes_at TEXT,
     sent_at TEXT,
     delivery_id TEXT
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS owner_digests_open ON owner_digests(project_id) WHERE state = 'open'`,
  `CREATE INDEX IF NOT EXISTS owner_digests_sent ON owner_digests(sent_at) WHERE state = 'sent'`,
  `CREATE TABLE IF NOT EXISTS owner_digest_items (
     digest_id TEXT NOT NULL REFERENCES owner_digests(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     kind TEXT NOT NULL,
     wake INTEGER NOT NULL,
     ref_type TEXT,
     ref_id TEXT,
     request_id TEXT,
     text TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (digest_id, seq)
   )`,
  // 0.3.1(R2): 요청의 끝냄·막힘 알림 글 찾기(열 result_message_id 가 없는 0.3.0 요청 줄)와 끝난 요청의 되풀이 알림 판정(closedNoticeOf).
  `CREATE INDEX IF NOT EXISTS owner_digest_items_request ON owner_digest_items(request_id, created_at) WHERE request_id IS NOT NULL`,
];

/** 0.3.2 점검: 서버가 멈춘 턴의 입력(StoppedInputState JSON). 팀장마다 한 줄이고, 다시 실은 전달이 받아들여지면 지운다. */
const STOPPED_INPUT_SCHEMA = `CREATE TABLE IF NOT EXISTS stopped_inputs (
     member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
     state_json TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`;
/** 0.5.0: 비서 AI 자동 전환의 기록(secretary-auto-store.ts). 비서가 다른 AI 를 빌린 채 옛 서버로 되돌려도, 옛 서버는 이 표를 모른 채 명부에 적힌 AI 로 이어 간다. */
const AI_SWITCH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS secretary_ai_switches (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, state_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS secretary_ai_episodes (id TEXT PRIMARY KEY, state_json TEXT NOT NULL)`,
];
/** 열은 실패하면 서버가 뜨지 않는다(글을 쓰고 읽을 때 늘 본다). 색인·표는 만들지 못해도 뜨고 다음 시작 때 다시 한다. */
export function ensureSecretarySchema(db: Database): string[] {
  db.transaction(() => {
    for (const [table, column, type] of SECRETARY_COLUMNS) {
      const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
      if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  })();
  const failed: string[] = [], why = new Set<string>();
  for (const sql of [...SECRETARY_SCHEMA, STOPPED_INPUT_SCHEMA, ...AI_SWITCH_SCHEMA]) {
    try { db.exec(sql); }
    catch (error) { failed.push(/(?:INDEX|TABLE) IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? sql); why.add(dbErrorCode(error)); }
  }
  // 0.3.1: 요청 표의 덧열(표가 있을 때만).
  try {
    db.transaction(() => {
      const columns = db.query<{ name: string }, []>("PRAGMA table_info(owner_requests)").all();
      if (!columns.length) return;
      for (const [column, type] of OWNER_REQUEST_COLUMNS) if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE owner_requests ADD COLUMN ${column} ${type}`);
    })();
  } catch (error) { failed.push("owner_requests 0.3.1 열"); why.add(dbErrorCode(error)); }
  // 0.5.0: 비서가 한도로 멈춘 동안 서버가 알림으로 먼저 보낸 소식 항목의 때. NULL 이면 비서가 전할 소식이다. 옛 판은 이 열을 모른 채 예전처럼 비서가 전한다.
  try {
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(owner_digest_items)").all();
    if (columns.length && !columns.some(c => c.name === "alerted_at")) db.exec("ALTER TABLE owner_digest_items ADD COLUMN alerted_at TEXT");
  } catch (error) { failed.push("owner_digest_items.alerted_at"); why.add(dbErrorCode(error)); }
  if (failed.length) console.warn(`[db] 비서 모드 색인·표를 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

/**
 * 0.3.5 자동 검사(server/checks/book.ts). 판 번호를 올리지 않고 표를 더하기만 한다(이전 판 서버도 이 DB 를 그대로 연다: 모르는 표는 보지 않는다).
 * 대표 글은 베끼지 않는다: 글·결재 번호와 시작·끝 자리(UTF-16), 그때 원문의 지문(source_hash)만 적는다.
 * - request_items: 대표가 시킨 일 하나. text 가 NULL 이면 아직 나누지 않은 통째 항목. request_items_place 가 같은 자리를 두 번 만들지 않게 한다.
 * - request_item_links: 그 항목을 맡은 직원(지시·결재 답 전달마다 한 줄)과 그 답. - keep_texts·keep_waivers: 글자 그대로 지킬 대표 글과 대표 말로 풀린 곳.
 * - check_runs: 검사 기록(숫자·id·자리·지문만). recordMs(90일) 뒤 지운다(Store.pruneInternalRecords). - agent_tool_shapes: 그 세션이 받아 간 도구 모양.
 */
export const CHECKS_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS request_items (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     request_id TEXT REFERENCES owner_requests(id) ON DELETE CASCADE,
     n INTEGER NOT NULL,
     source_kind TEXT NOT NULL,
     source_id TEXT NOT NULL,
     start_at INTEGER, end_at INTEGER,
     source_hash TEXT NOT NULL,
     attachment_id TEXT,
     text TEXT,
     state TEXT NOT NULL DEFAULT 'open',
     state_note TEXT, state_ref TEXT,
     state_by TEXT, state_via TEXT,
     state_at TEXT,
     wait_for TEXT, wait_until TEXT,
     returns INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS request_items_request ON request_items(request_id, n)`,
  `CREATE INDEX IF NOT EXISTS request_items_open ON request_items(project_id) WHERE state = 'open'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS request_items_place ON request_items
     (source_kind, source_id, COALESCE(attachment_id,''), COALESCE(start_at,-1), COALESCE(end_at,-1)) WHERE state <> 'replaced'`,
  `CREATE TABLE IF NOT EXISTS request_item_links (
     item_id TEXT NOT NULL REFERENCES request_items(id) ON DELETE CASCADE,
     delivery_id TEXT NOT NULL,
     member_id TEXT NOT NULL,
     state TEXT,
     note TEXT, ref TEXT, report_message_id TEXT, answered_at TEXT,
     created_at TEXT NOT NULL,
     PRIMARY KEY (item_id, delivery_id)
   )`,
  `CREATE INDEX IF NOT EXISTS request_item_links_delivery ON request_item_links(delivery_id)`,
  `CREATE TABLE IF NOT EXISTS keep_texts (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     source_kind TEXT NOT NULL, source_id TEXT NOT NULL, source_hash TEXT NOT NULL,
     kind TEXT NOT NULL,
     start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
     context_file_id TEXT,
     added_by TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'on',
     off_reason TEXT, off_source_id TEXT, off_start INTEGER, off_end INTEGER,
     passed_at TEXT,
     asked_extra_json TEXT NOT NULL DEFAULT '[]',
     returns INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS keep_texts_place ON keep_texts(source_kind, source_id, kind, start_at, end_at)`,
  `CREATE TABLE IF NOT EXISTS keep_waivers (
     keep_id TEXT NOT NULL REFERENCES keep_texts(id) ON DELETE CASCADE,
     piece_start INTEGER NOT NULL, piece_end INTEGER NOT NULL,
     now_hash TEXT NOT NULL,
     source_kind TEXT NOT NULL, source_id TEXT NOT NULL,
     quote_start INTEGER NOT NULL, quote_end INTEGER NOT NULL,
     member_id TEXT NOT NULL, created_at TEXT NOT NULL,
     PRIMARY KEY (keep_id, piece_start, piece_end, now_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS check_runs (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     at TEXT NOT NULL, mode TEXT NOT NULL,
     place TEXT NOT NULL,
     member_id TEXT, run_id TEXT, request_id TEXT, file_id TEXT, keep_id TEXT,
     result TEXT NOT NULL,
     code TEXT,
     attempt_hash TEXT,
     detail_json TEXT NOT NULL DEFAULT '{}'
   )`,
  `CREATE INDEX IF NOT EXISTS check_runs_page ON check_runs(project_id, at)`,
  `CREATE INDEX IF NOT EXISTS check_runs_run ON check_runs(run_id) WHERE run_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS check_runs_keep ON check_runs(keep_id, at) WHERE keep_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS check_runs_file ON check_runs(file_id) WHERE file_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS agent_tool_shapes (
     member_id TEXT PRIMARY KEY, shape TEXT NOT NULL, seen_at TEXT NOT NULL
   )`,
];

/** 만들지 못해도 서버는 뜬다(표가 하나라도 없으면 검사는 off 로 돈다: ChecksBook.available). 다음 시작 때 다시 한다. */
export function ensureChecksSchema(db: Database): string[] {
  const failed: string[] = [], why = new Set<string>();
  for (const sql of CHECKS_SCHEMA) {
    try { db.exec(sql); }
    catch (error) { failed.push(/(?:INDEX|TABLE) IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? sql); why.add(dbErrorCode(error)); }
  }
  if (failed.length) console.warn(`[db] 자동 검사 표를 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

/**
 * 0.3.0 팀장별 작업본 기록(member_worktrees). 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다: 모르는 표는 보지 않는다).
 * 팀장 응답(Member.worktree)이 이 표를 읽으므로 표는 못 만들면 서버가 뜨지 않는다. 색인은 못 만들어도 뜨고 다음 시작 때 다시 한다.
 * member_id 는 FK 가 없다: 닫기(removeMember)가 팀장 행을 지워도 정리 판단에 쓸 기록이 남는다. 시각은 모두 ms 정수다.
 */
export const WORKTREE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS member_worktrees (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT,
    member_name TEXT NOT NULL,
    handle TEXT NOT NULL,
    dir TEXT NOT NULL,
    path TEXT NOT NULL,
    branch TEXT NOT NULL,
    base_ref TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    state TEXT NOT NULL,
    setup_json TEXT,
    last_ahead INTEGER, last_behind INTEGER, last_dirty INTEGER, last_checked_at INTEGER,
    last_active_at INTEGER,
    last_build_kb INTEGER, last_build_at INTEGER,
    done_head TEXT,
    ff_pending INTEGER NOT NULL DEFAULT 0,
    merge_started_at INTEGER, merge_target TEXT,
    merged_at INTEGER, merge_commit TEXT, merge_base_before TEXT,
    archive_ref TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, removed_at INTEGER
  )`;
const WORKTREE_INDEXES = [
  "CREATE INDEX IF NOT EXISTS member_worktrees_member ON member_worktrees(member_id)",
  "CREATE INDEX IF NOT EXISTS member_worktrees_project ON member_worktrees(project_id, state)",
  `CREATE UNIQUE INDEX IF NOT EXISTS member_worktrees_live_path ON member_worktrees(project_id, path)
    WHERE state IN ('active','removing','removed','closing','kept')`,
];

export function ensureWorktreeSchema(db: Database): string[] {
  db.exec(WORKTREE_TABLE_SQL);
  const failed: string[] = [], why = new Set<string>();
  for (const sql of WORKTREE_INDEXES) {
    try { db.exec(sql); }
    catch (error) { failed.push(/INDEX IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? sql); why.add(dbErrorCode(error)); }
  }
  if (failed.length) console.warn(`[db] 작업본 색인을 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

const PRE_MIGRATION_KEEP = 3;
const PRE_MIGRATION_KEEP_MS = 86_400_000;

/** 이 DB가 만든 이주 전 사본만 고른다(최신순). 이름이 다른 수동 사본·링크·폴더는 건드리지 않는다. */
function preMigrationBackups(path: string): { path: string; version: number; at: number }[] {
  const dir = dirname(path), prefix = `${basename(path)}.pre-v`;
  const found: { path: string; version: number; at: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const match = /^(\d+)-(\d+)-[a-f0-9]{8}\.bak$/.exec(name.slice(prefix.length));
    if (!match) continue;
    try { if (!lstatSync(join(dir, name)).isFile()) continue; } catch { continue; }
    found.push({ path: join(dir, name), version: Number(match[1]), at: Number(match[2]) });
  }
  return found.sort((a, b) => b.at - a.at || b.path.localeCompare(a.path));
}

/** 정리 실패는 시작을 막지 않는다. 지운 것은 한 줄로 남긴다. */
function removePreMigrationBackups(path: string, select: (all: ReturnType<typeof preMigrationBackups>) => ReturnType<typeof preMigrationBackups>): void {
  try {
    const removed: string[] = [];
    for (const entry of select(preMigrationBackups(path))) {
      try { unlinkSync(entry.path); removed.push(basename(entry.path)); } catch { /* 다음 이주 때 다시 본다. */ }
    }
    if (removed.length) console.info(`[db] 이주 전 사본 ${removed.length}개 정리: ${removed.join(", ")}`);
  } catch { /* 목록을 못 읽으면 그대로 둔다. */ }
}

/**
 * 0.3.5: 연결마다 보관할 준비된 SQL 문장 수. Bun 의 기본은 처음 부른 20문장뿐이고(먼저 온 것이 끝까지 남는다) 이주 때 쓴 문장이 그 자리를 채워,
 * 서버가 자주 쓰는 큰 문장도 부를 때마다 새로 준비했다(쉬는 팀장 31명 전달 처리 한 바퀴: 쿼리 1,813번 가운데 1,519번, CPU 70ms → 23ms).
 * 서버가 쓰는 문장은 수백 가지다. IN 목록처럼 길이가 달라지는 문장이 끝없이 쌓이지 않게 상한을 둔다(넘친 문장은 예전처럼 그때그때 준비한다).
 */
export const STATEMENT_CACHE_SIZE = 1_000;

/** 파일이 상하지 않았는가(표의 모양까지. 상한 파일은 오류를 던지기도 한다). */
function soundDatabase(db: Database): boolean {
  try { return db.query<{ quick_check: string }, []>("PRAGMA quick_check(1)").get()?.quick_check === "ok"; } catch { return false; }
}

/** 0.5.0: 디스크가 꽉 차 못 연 것을 알아보게 바꾼다(storage_full). 꽉 찬 디스크에서 SQLite 는 'disk I/O error'·'unable to open' 으로도 답해, 남은 자리를 함께 본다. */
export function openFailure(error: unknown, path: string, free = freeBytes(path)): unknown {
  if (error instanceof StorageError || !(error instanceof Error)) return error;
  let full = isStorageFull(error);
  if (!full && /^SQLITE_(IOERR|CANTOPEN)/.test(String((error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code))) {
    full = free !== null && free < OPEN_NEEDS_FREE;
  }
  return full ? new StorageError("storage_full", error.message, error) : error;
}
const OPEN_NEEDS_FREE = 16 * 1024 * 1024;
/** 모르면 null: 원래 오류를 그대로 둔다. */
function freeBytes(path: string): number | null {
  try { const disk = statfsSync(dirname(path)); return Number(disk.bavail) * Number(disk.bsize); } catch { return null; }
}

export function openDb(path: string): Database {
  try { return openDatabase(path); } catch (error) { throw openFailure(error, path); }
}

function openDatabase(path: string): Database {
  let backup: string | undefined;
  // 읽기/쓰기 연결은 close만으로도 남아 있던 WAL을 checkpoint할 수 있다.
  // 기존 DB의 버전 검사와 이주 전 백업은 읽기 전용 연결에서 끝내야 실패 시 원본이 그대로다.
  // 복제(cloneDatabase)만 WAL 을 본 파일로 옮긴다: 이 폴더에 이 이름으로 복제할 수 있는지 먼저 보고(cloneWorks), 안 되면 원본을 열지 않는다.
  if (path !== ":memory:" && path !== "" && existsSync(path)) {
    let probe = new Database(path, { readonly: true });
    try {
      let current: number;
      try {
        current = supportedVersion(probe);
      } catch (error) {
        // WAL 모드 DB 파일만 복사·복원되어 -wal/-shm 이 없으면 읽기 전용 연결은 공유 메모리 파일을 만들지 못해
        // SQLITE_CANTOPEN 이 난다. 커밋 안 된 WAL 내용이 없을 때만 내용을 쓰지 않는 읽기/쓰기 연결로 다시 연다.
        if ((error as { code?: string }).code !== "SQLITE_CANTOPEN" || !walIsEmpty(path)) throw error;
        probe.close();
        probe = new Database(path, { readwrite: true, create: false });
        current = supportedVersion(probe);
      }
      probe.exec("PRAGMA busy_timeout = 5000");
      if (current < MIGRATIONS.length &&
          (current > 0 || probe.query("SELECT 1 FROM sqlite_schema LIMIT 1").get())) {
        const target = `${path}.pre-v${current}-${Date.now()}-${randomBytes(4).toString("hex")}.bak`;
        const fresh = !existsSync(target);
        try {
          // 정기 백업·업그레이드 직전 사본과 같이 APFS 복제로 담는다(DB 크기와 상관없이 바로 끝난다). WAL 은 본 파일로 다 옮긴 뒤 복제하므로 사본에 들어 있다.
          // probe 는 열어 둔다: 복제하지 못했을 때 예전 방식이 그대로 이어받는다.
          // VACUUM INTO는 읽기 전용 원본에서도 commit된 WAL을 포함하는 독립 snapshot을 만든다.
          // 복제는 상한 곳까지 그대로 담는다. VACUUM INTO 는 DB 를 다 읽어 상했으면 이주 전에 멈췄으므로, 검사가 깨끗하지 않으면 예전 방식에 맡긴다.
          const cloned = cloneWorks(path, target) && cloneDatabase(path, target);
          if (cloned && !soundDatabase(probe)) unlinkSync(target);
          if (!cloned || !existsSync(target)) probe.query("VACUUM INTO ?").run(target);
          chmodSync(target, 0o600);
        } catch (e) {
          // 만들다 만 사본은 되돌리는 데 쓸 수 없고 디스크만 차지한다.
          if (fresh) for (const file of [target, `${target}-journal`]) try { unlinkSync(file); } catch { /* 만들어지지 않았다. */ }
          throw new Error(`마이그레이션 전 백업을 만들지 못했습니다. 원본은 변경하지 않았습니다: ${(e as Error).message}`, { cause: e });
        }
        backup = target;
        // 실패한 이주는 그 단계를 되돌려 같은 버전에 머문다. 다시 뜰 때마다 쌓이지 않게 같은 버전의 앞선 사본은 방금 것으로 갈음한다.
        removePreMigrationBackups(path, all => all.filter(entry => entry.version === current && basename(entry.path) !== basename(target)));
      }
    } finally { probe.close(); }
  }
  const db = new Database(path, { create: true });
  // 표 모양이 바뀌는 동안에는 문장을 보관하지 않는다: Bun 은 보관한 문장의 열 이름을 다시 읽지 않아, 열을 더하거나 표를 다시 만든 뒤의
  // `SELECT *` 가 옛 이름으로 읽힌다. 이주가 끝난 뒤부터 보관한다(값은 프로세스 전체의 것이라 끝나면 늘 되돌린다).
  Database.MAX_QUERY_CACHE_SIZE = 0;
  try {
    // 홈 배타 잠금은 호출자가 소유한다. 새/빈 DB를 포함해 실제 사용 연결에서도 재확인한다.
    supportedVersion(db);
    db.exec("PRAGMA busy_timeout = 5000");
    // 토큰과 대화가 들어 있다. 본인만 읽게 한다(폴더가 700 이어도 옮겨지면 소용없다).
    try {
      chmodSync(path, 0o600);
    } catch {
      // 메모리 DB 등. 권한을 걸 파일이 없다.
    }
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA synchronous = NORMAL");
    migrate(db);
    // E4: 판 번호를 올리지 않는 보조 색인. 이전 판 서버도 이 DB 를 그대로 연다.
    ensureLiveIndexes(db);
    // G: 기기 열쇠·접속 기록 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureAuthTables(db);
    // F: 보류·거절 사유 코드 열. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureErrorCodeColumns(db);
    // L: 전달 펌프의 판정 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureDeliveryVerdicts(db);
    // K: 도구 승인 카드 열. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureToolPermissionColumn(db);
    // 큰 영상 올리기: 영상의 장면 그림 열. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureAttachmentScenesColumn(db);
    // T: 사용량 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureUsageTables(db);
    // Y: 서버가 만든 글의 코드·값. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureServerTextColumns(db);
    // 0.2.7 묶음 5: 대표 상시 규칙 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureProjectRules(db);
    // 0.2.7 묶음 4: 결재·자료의 판 갈이와 결재 답 첨부. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureRevisionColumns(db);
    // 0.2.10: 자료 판 잇기의 색인과 기록 표. 판 열 뒤에 만든다. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureFileVersionSchema(db);
    // 0.3.0: 비서 모드의 채널 열과 색인. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureSecretarySchema(db);
    // 0.3.5: 자동 검사의 표(요청 항목·지킬 글·검사 기록). 요청 표를 가리키므로 그 뒤에 만든다. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureChecksSchema(db);
    // 0.3.0: 팀장별 작업본 기록 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureWorktreeSchema(db);
    // 0.4.0: 있던 표에 더하는 칸. 위에서 만든 표(자동 검사)에도 더하므로 그 뒤에 한다.
    ensureV34Columns(db);
    // 0.3.4: 위젯·실시간 표시의 토큰 표. 판 번호를 올리지 않는다(이전 판 서버도 이 DB 를 그대로 연다).
    ensureGlanceTable(db);
    // 0.3.5: 자료 그림을 옮긴 기록 표. 판 번호를 올리지 않는다(옮긴 자료가 없으면 이전 판 서버도 이 DB 를 그대로 연다).
    ensureArtifactPictureSchema(db);
    // 최근 사본 몇 개만 남긴다. 하루 안에 만든 것은 개수와 상관없이 둔다(방금 만든 사본은 늘 가장 최근 것이다).
    // 11-22: 예전에는 번호 이주가 실제로 돈 시작 때만 정리했는데, v33 뒤의 스키마 변경은 모두 ensure* 라 이주가 없어
    // v12~v32 사본 11개(263 MB)가 그대로 남았다. 이제 DB 를 열 때마다 본다(파일 목록 한 번이라 시작 시간에 영향이 없다).
    // 0.5.0: 셋 안에 있어도 30일이 지나면 저장소 정리가 지운다(old-db-copies.ts). 시계가 미래로 갔을 때 만든 이름은 최근 셋에 넣지 않는다: 진짜 최근 것이 밀려난다.
    if (path !== ":memory:" && path !== "") {
      const now = Date.now();
      removePreMigrationBackups(path, all => all.filter(entry => entry.at <= now).slice(PRE_MIGRATION_KEEP).filter(entry => now - entry.at > PRE_MIGRATION_KEEP_MS && entry.path !== backup));
    }
    // Source parsing/index failures cannot roll back the schema or delay server startup.
    // Durable pending rows survive shutdown and resume in bounded, best-effort batches.
    scheduleFileSearchBackfill(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  } finally {
    Database.MAX_QUERY_CACHE_SIZE = STATEMENT_CACHE_SIZE;
  }
}

/**
 * 이 DB 를 target 자리에 APFS 복제로 담을 수 있는가. 원본 대신 같은 길이의 이름을 가진 한 글자 파일로 본다(만든 것은 지운다).
 * 링크로 놓인 DB 는 복제하지 않는다: macOS 의 복제는 링크를 따라가지 않아 사본도 링크가 된다.
 */
function cloneWorks(path: string, target: string): boolean {
  const from = target.replace(/\.bak$/, ".try"), to = target.replace(/\.bak$/, ".cln");
  try {
    if (!lstatSync(path).isFile()) return false;
    writeFileSync(from, "x", { flag: "wx", mode: 0o600 });
    copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch { return false; }
  finally { for (const file of [from, to]) try { rmSync(file, { force: true }); } catch { /* 만들어지지 않았다. */ } }
}

function walIsEmpty(path: string): boolean {
  try {
    return statSync(`${path}-wal`).size === 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

function supportedVersion(db: Database): number {
  const current = plainSchemaVersion(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version);
  if (current > MIGRATIONS.length) {
    throw new Error(`지원하지 않는 미래 DB 스키마입니다 (DB v${current}, 지원 v${MIGRATIONS.length}). 호스트를 업데이트해 주세요.`);
  }
  if (current < 0) throw new Error(`잘못된 DB 스키마 버전입니다 (v${current}).`);
  return current;
}

function migrate(db: Database): void {
  const { user_version: stored } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
  // 0.3.5: 자료 그림을 파일로 옮긴 DB 의 표시(PICTURE_SCHEMA_FENCE)는 이주가 지우지 않는다.
  const current = plainSchemaVersion(stored), fence = stored - current;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${fence + v + 1}`);
    })();
  }
}

export function newId(prefix: string): string {
  return prefix + randomBytes(9).toString("base64url").replace(/[-_]/g, "x");
}

export function nowIso(): string {
  return new Date().toISOString();
}
