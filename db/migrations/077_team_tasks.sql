-- 077_team_tasks.sql — «Команда → Задачи» (12.11.2026): доски по темам → колонки → задачи
-- (исполнитель, срок, метки, описание) + чек-лист + чат в задаче. Замена YouGile внутри панели.
-- Логика — lib/teamTasks.js (чистая) и lib/teamTasksData.js (запись). Идемпотентно.
BEGIN;

CREATE TABLE IF NOT EXISTS tenant.task_boards (
    cabinet_id  BIGINT      NOT NULL,
    id          BIGSERIAL   NOT NULL,
    name        TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
    color       TEXT        NOT NULL DEFAULT '#5B7BE0',
    position    INTEGER     NOT NULL DEFAULT 0,
    archived_at TIMESTAMPTZ,
    created_by  BIGINT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (cabinet_id, id)
);

CREATE TABLE IF NOT EXISTS tenant.task_columns (
    cabinet_id  BIGINT      NOT NULL,
    id          BIGSERIAL   NOT NULL,
    board_id    BIGINT      NOT NULL,
    name        TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
    color       TEXT        NOT NULL DEFAULT '#9A9CA3',
    position    INTEGER     NOT NULL DEFAULT 0,
    is_done     BOOLEAN     NOT NULL DEFAULT false,
    PRIMARY KEY (cabinet_id, id),
    FOREIGN KEY (cabinet_id, board_id) REFERENCES tenant.task_boards (cabinet_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tenant.tasks (
    cabinet_id   BIGINT      NOT NULL,
    id           BIGSERIAL   NOT NULL,
    board_id     BIGINT      NOT NULL,
    column_id    BIGINT      NOT NULL,
    title        TEXT        NOT NULL CHECK (length(btrim(title)) > 0),
    description  TEXT,
    assignee_id  BIGINT,
    due_date     DATE,
    labels       TEXT[]      NOT NULL DEFAULT '{}',
    position     INTEGER     NOT NULL DEFAULT 0,
    created_by   BIGINT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (cabinet_id, id),
    FOREIGN KEY (cabinet_id, board_id)  REFERENCES tenant.task_boards  (cabinet_id, id) ON DELETE CASCADE,
    FOREIGN KEY (cabinet_id, column_id) REFERENCES tenant.task_columns (cabinet_id, id)
);
CREATE INDEX IF NOT EXISTS tasks_board_idx ON tenant.tasks (cabinet_id, board_id, column_id, position);

CREATE TABLE IF NOT EXISTS tenant.task_checklist (
    cabinet_id  BIGINT      NOT NULL,
    id          BIGSERIAL   NOT NULL,
    task_id     BIGINT      NOT NULL,
    text        TEXT        NOT NULL CHECK (length(btrim(text)) > 0),
    done        BOOLEAN     NOT NULL DEFAULT false,
    position    INTEGER     NOT NULL DEFAULT 0,
    PRIMARY KEY (cabinet_id, id),
    FOREIGN KEY (cabinet_id, task_id) REFERENCES tenant.tasks (cabinet_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tenant.task_messages (
    cabinet_id  BIGINT      NOT NULL,
    id          BIGSERIAL   NOT NULL,
    task_id     BIGINT      NOT NULL,
    user_id     BIGINT,
    kind        TEXT        NOT NULL DEFAULT 'msg' CHECK (kind IN ('msg','sys')),
    body        TEXT        NOT NULL CHECK (length(btrim(body)) > 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (cabinet_id, id),
    FOREIGN KEY (cabinet_id, task_id) REFERENCES tenant.tasks (cabinet_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS task_messages_task_idx ON tenant.task_messages (cabinet_id, task_id, id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_boards','task_columns','tasks','task_checklist','task_messages'] LOOP
    EXECUTE format('ALTER TABLE tenant.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='tenant_iso_'||t) THEN
      EXECUTE format($p$CREATE POLICY %I ON tenant.%I FOR ALL TO saas_app
                       USING (cabinet_id = current_setting('app.cabinet_id')::bigint)
                       WITH CHECK (cabinet_id = current_setting('app.cabinet_id')::bigint)$p$, 'tenant_iso_'||t, t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='tenant' AND tablename=t AND policyname='panel_local_ro_cab1') THEN
      EXECUTE format('CREATE POLICY panel_local_ro_cab1 ON tenant.%I FOR SELECT TO panel_local_ro USING (cabinet_id = 1)', t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON tenant.%I TO saas_app', t);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE tenant.%I TO saas_app', t || '_id_seq');
    EXECUTE format('GRANT SELECT ON tenant.%I TO panel_local_ro', t);
  END LOOP;
END $$;

COMMIT;
