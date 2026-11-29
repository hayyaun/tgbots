-- Additive task-bot schema. Existing tables and records are unchanged.
CREATE TYPE "task_request_state" AS ENUM ('pending', 'processing', 'completed', 'failed', 'ignored');
CREATE TYPE "task_priority" AS ENUM ('low', 'normal', 'high', 'urgent');

CREATE TABLE "task_workspaces" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "telegram_chat_id" BIGINT NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "is_forum" BOOLEAN NOT NULL DEFAULT false,
  "tasks_thread_id" INTEGER,
  "topic_lease_until" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_workspaces_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id" UUID NOT NULL,
  "source_chat_id" BIGINT NOT NULL,
  "source_message_id" INTEGER NOT NULL,
  "source_thread_id" INTEGER,
  "requested_by_telegram_id" BIGINT NOT NULL,
  "request_text" TEXT NOT NULL,
  "state" "task_request_state" NOT NULL DEFAULT 'pending',
  "lease_until" TIMESTAMPTZ(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "error_code" VARCHAR(64),
  "acknowledgement_message_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_requests_workspace_id_fkey" FOREIGN KEY ("workspace_id")
    REFERENCES "task_workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "description" TEXT NOT NULL,
  "priority" "task_priority" NOT NULL DEFAULT 'normal',
  "completed" BOOLEAN NOT NULL DEFAULT false,
  "completed_by_telegram_id" BIGINT,
  "completed_at" TIMESTAMPTZ(3),
  "card_chat_id" BIGINT,
  "card_message_id" INTEGER,
  "card_thread_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tasks_workspace_id_fkey" FOREIGN KEY ("workspace_id")
    REFERENCES "task_workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tasks_request_id_fkey" FOREIGN KEY ("request_id")
    REFERENCES "task_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tasks_completion_metadata_check" CHECK (
    ("completed" AND "completed_by_telegram_id" IS NOT NULL AND "completed_at" IS NOT NULL) OR
    (NOT "completed" AND "completed_by_telegram_id" IS NULL AND "completed_at" IS NULL)
  ),
  CONSTRAINT "tasks_card_address_check" CHECK (
    ("card_chat_id" IS NULL) = ("card_message_id" IS NULL)
  )
);

CREATE UNIQUE INDEX "task_workspaces_telegram_chat_id_key" ON "task_workspaces"("telegram_chat_id");
CREATE UNIQUE INDEX "task_requests_source_chat_id_source_message_id_key" ON "task_requests"("source_chat_id", "source_message_id");
CREATE INDEX "task_requests_state_lease_until_idx" ON "task_requests"("state", "lease_until");
CREATE INDEX "task_requests_workspace_id_created_at_idx" ON "task_requests"("workspace_id", "created_at");
CREATE UNIQUE INDEX "tasks_request_id_key" ON "tasks"("request_id");
CREATE INDEX "tasks_workspace_id_completed_created_at_idx" ON "tasks"("workspace_id", "completed", "created_at");
