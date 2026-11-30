BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "task_requests"
  ADD COLUMN "initial_assignee_telegram_id" BIGINT,
  ADD COLUMN "initial_assignee_name" VARCHAR(255),
  ADD CONSTRAINT "task_requests_initial_assignee_check" CHECK (
    ("initial_assignee_telegram_id" IS NULL AND "initial_assignee_name" IS NULL)
    OR ("initial_assignee_telegram_id" IS NOT NULL AND "initial_assignee_telegram_id" > 0
      AND "initial_assignee_name" IS NOT NULL AND length(btrim("initial_assignee_name")) > 0)
  );
ALTER TABLE "tasks"
  ADD COLUMN "overdue_reminded_at" TIMESTAMPTZ(3),
  ADD COLUMN "overdue_reminder_lease_until" TIMESTAMPTZ(3);
CREATE INDEX "tasks_status_overdue_reminded_at_due_at_idx"
  ON "tasks" ("status", "overdue_reminded_at", "due_at");
COMMIT;
