-- Approved cutover migration: pause the shared app before execution.
BEGIN;
CREATE TYPE "task_status" AS ENUM ('todo', 'in_progress', 'blocked', 'done', 'cancelled');
ALTER TABLE "task_workspaces"
  ADD COLUMN "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Tehran',
  ADD COLUMN "next_task_number" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "task_workspaces_number_check" CHECK ("next_task_number" > 0);
ALTER TABLE "task_requests"
  ADD COLUMN "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "request_timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Tehran';
UPDATE "task_requests" SET "requested_at" = "created_at";
ALTER TABLE "tasks"
  ADD COLUMN "number" INTEGER,
  ADD COLUMN "status" "task_status" NOT NULL DEFAULT 'todo',
  ADD COLUMN "assignee_telegram_id" BIGINT,
  ADD COLUMN "assignee_name" VARCHAR(255),
  ADD COLUMN "due_at" TIMESTAMPTZ(3),
  ADD COLUMN "due_has_time" BOOLEAN NOT NULL DEFAULT false;
WITH numbered AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "workspace_id" ORDER BY "created_at", "id") AS n
  FROM "tasks"
)
UPDATE "tasks" SET "number" = numbered.n FROM numbered WHERE "tasks"."id" = numbered."id";
UPDATE "task_workspaces" AS w SET "next_task_number" = (
  SELECT COALESCE(MAX(t."number"), 0) + 1 FROM "tasks" AS t WHERE t."workspace_id" = w."id"
);
UPDATE "tasks" SET "status" = CASE WHEN "completed" THEN 'done'::"task_status" ELSE 'todo'::"task_status" END;
ALTER TABLE "tasks"
  ALTER COLUMN "number" SET NOT NULL,
  DROP CONSTRAINT "tasks_completion_metadata_check",
  DROP COLUMN "completed",
  ADD CONSTRAINT "tasks_number_check" CHECK ("number" > 0),
  ADD CONSTRAINT "tasks_assignee_check" CHECK (
    ("assignee_telegram_id" IS NULL AND "assignee_name" IS NULL) OR
    ("assignee_telegram_id" IS NOT NULL AND "assignee_telegram_id" > 0 AND "assignee_name" IS NOT NULL)
  ),
  ADD CONSTRAINT "tasks_due_check" CHECK (NOT "due_has_time" OR "due_at" IS NOT NULL),
  ADD CONSTRAINT "tasks_completion_metadata_check" CHECK (
    ("status" = 'done' AND "completed_by_telegram_id" IS NOT NULL AND "completed_at" IS NOT NULL) OR
    ("status" <> 'done' AND "completed_by_telegram_id" IS NULL AND "completed_at" IS NULL)
  );
-- Dropping completed also drops its old composite index.
CREATE UNIQUE INDEX "tasks_workspace_id_number_key" ON "tasks"("workspace_id", "number");
CREATE INDEX "tasks_workspace_id_status_created_at_idx" ON "tasks"("workspace_id", "status", "created_at");
CREATE INDEX "tasks_workspace_id_assignee_telegram_id_status_idx" ON "tasks"("workspace_id", "assignee_telegram_id", "status");
CREATE INDEX "tasks_workspace_id_status_due_at_idx" ON "tasks"("workspace_id", "status", "due_at");
COMMIT;
