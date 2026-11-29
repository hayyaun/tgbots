# TaskouBot (تسکو)

TaskouBot is the fifth bot in the shared tgbots process. Its replies, command descriptions, task cards, priority/status labels and buttons are Persian with a light Shirazi tone. AI-generated task titles and descriptions are Persian while preserving proper names, URLs and technical identifiers. The introduction uses the owner's chosen name: تسکو, همون تسکه.

## Configuration

The additions below belong in the existing shared `.env`. `.env.example` intentionally leaves credentials empty and is not a complete replacement for that shared file.

- `TASKBOT_BOT_KEY`: BotFather token for `@TaskouBot`. If absent, the application skips this bot.
- `TASKBOT_OPENAI_API_KEY`: dedicated OpenAI project key, taking precedence over an existing `OPENAI_API_KEY`. Other bots' credentials are unchanged.
- `TASKBOT_OPENAI_MODEL`: explicitly selected model; the owner chose `gpt-6-luna`.

The supplied token and dedicated key are configured locally in the ignored `.env`, after a verified private pre-change backup. The three dedicated TaskouBot settings are also configured in the server shared environment after a verified private backup; all 18 existing effective settings were verified preserved. No credential is tracked or included here.

The supported OpenAI Responses API uses strict structured output, `store: false`, reasoning effort `none`, no automatic SDK retries, a 20-second timeout and a 1,200-output-token ceiling. Only the addressed message and explicitly replied-to text/caption are sent, with a combined 10,000 UTF-16-unit input limit. No group history is collected. Logs contain numeric input/output/cached/reasoning token counts and the model, without request text or provider response bodies. Actual consumed tokens determine usage. Request text and task records persist in PostgreSQL; no automatic retention policy is implemented.

The Telegram client uses a 15-second request timeout. This bot clamps the shared `POLLING_TIMEOUT` to at most 10 seconds so long polling stays below that timeout. Other bots' polling settings are unchanged.

## Group setup and commands

Add `@TaskouBot` to the group. Privacy mode can remain enabled: mention the bot or use `/task`. To include quoted context, reply to a message and write an addressed instruction such as `@TaskouBot اینو درست کن`.

- `/start`, `/help`: introduction and usage.
- `/task <instruction>`: create one task in the current group.
- `/tasks`: latest 20 open tasks, plus up to 10 failed requests with retry buttons.
- `/tasks done`: latest 20 completed tasks.
- `/settaskstopic`: group-admin-only command inside an existing forum topic to select it for new cards.

Ordinary groups receive cards in the group. In forum groups, the bot creates a topic named `کارها` when none is configured. Automatic creation requires administrator status and Manage Topics permission. The Bot API cannot enumerate existing topics by name: select an existing Tasks/کارها topic with `/settaskstopic`. No guessed topic IDs or user-account APIs are used. A renamed topic retains its configured ID. If a topic is deleted/closed or access is insufficient, the draft remains saved; restore access or select a working topic, then use the retry button or `/tasks`.

Any group member can mark a task done or reopen it. Buttons set an explicit target state and acknowledge the tap before database/AI work. Repeated taps preserve the first completion actor/time and cannot act on another group's task. Reopening clears completion metadata. Show-card buttons post a fresh card in the configured destination and make it canonical. Earlier copies still address the same task; updates apply to its canonical card.

## Persistence and recovery

The additive migration is `prisma/migrations/20261130000000_add_taskbot/migration.sql`. It adds `task_workspaces`, `task_requests` and `tasks`, two enums, foreign keys, unique request/task constraints, queue/list indexes and checks for completion metadata/card-address consistency. Existing tables are unchanged. Initial approval covered schema/client/migration file creation only. The owner subsequently explicitly authorized the agent to execute the production migration, configure the server and deploy. No local database is accessed.

Requests are stored before AI work. A worker processes at most two jobs concurrently with atomic 120-second request/topic leases. Restart recovers pending and expired processing requests. Completed/ignored requests cannot be retried. A saved draft is reused after delivery failure, avoiding repeat AI generation. Status updates are serialized and rendered from current persisted state. Admin topic selection supersedes a topic-creation lease. Group-to-supergroup migration preserves the original workspace and merges concurrent new-group records in a serializable transaction.

Run one application/poller instance per token. Per-task/card/status serialization is in-process; database leases do not make concurrent replicas safe for card editing. Telegram sends and database checkpoints are separate: a crash or ambiguous network response after sending but before saving an ID can cause a duplicate card/topic on retry. There is no exactly-once Telegram-send guarantee. Failed acknowledgement delivery does not discard the durable request; `/tasks` offers recovery. Startup checks the workspace table before polling. The module exposes the supported runner/worker stop hook for administrative restarts; hard termination relies on lease recovery.

## Verification and rollout

Run `npm test`, `npm run test:typecheck`, `npx tsc --noEmit`, `npx eslint src/taskbot tests/taskbot*.ts tests/support/taskbot-store.ts src/index.ts` and `npx prisma validate`. Tests use real grammY handlers, the queue/service, Telegram adapter and OpenAI SDK parsing; external I/O is simulated. Public Prisma transaction/CAS contracts are tested without a database. All 969 tests passed: the existing 902 unchanged tests plus 67 new TaskouBot cases. Production/test typechecks, changed-file ESLint, Prisma validation and whitespace checks also passed. A database-free schema diff confirmed that the migration is additive; its two additional SQL check constraints were reviewed separately.

A live call using the supplied dedicated key and `gpt-6-luna` returned a Persian task from an English login-bug request while preserving `auth.ts` and `/api/login`; a second greeting was classified as not a task. Total usage: 513 input tokens, 70 output tokens, zero reasoning tokens. This establishes model/key/structured-output connectivity, not live Telegram group behavior or database persistence.

For this rollout, the owner explicitly authorized the agent to apply the migration in production, superseding the default owner-only execution policy. The actual server `.env` at `/home/hayyaun/projects/tgbots/.env` contains the three settings above from the private handoff, with a verified pre-change backup. Then rebuild/recreate only the app and check startup, health, polling and a real group flow. Keep PostgreSQL and Redis running. Container startup automatically deploys pending migrations, so deployment must respect the separate database-execution boundary. Migration execution, app recreation and live verification are gated on the exact image tests; final rollout evidence is recorded in DOCKER-RESOURCES.md. No diagnostic user/group message is required to establish startup.


## Image configuration

Compose supplies the shared `.env` as runtime environment variables through `env_file`. `.dockerignore` excludes actual environment files, Git metadata, local dependencies and generated outputs from the build context. The image does not contain `.env`; keep the required private environment file beside `docker-compose.yml` on the server. Container environment values remain visible to authorized Docker operators.


## Completed production rollout

Release79c8d16 was built and deployed on 2026-11-30 (Asia/Tehran). All969 tests passed in the exact Alpine image, with no failures/skips. The new migration applied successfully; all9 migrations are current. Startup5/5, independent Telegram identities/commands/polling, HTTPhealth200, RedisPONG and a server-side GPT-6 Luna Persian task-generation check passed. PostgreSQL and Redis were not restarted. Runtime configuration matches all21 expected settings; the image contains no real environment file. Complete image/container/backup/resource evidence is in DOCKER-RESOURCES.md.

For use, add @TaskouBot to a Telegram group. Grant administrator/Manage Topics permission for automatic creation of کارها, or let a group administrator select an existing topic with /settaskstopic. This owner setup is separate from the completed deployment. No live user/group message was sent for diagnostics; the full real group interaction remains unverified. Converslation's previously deferred translation model/billing issue remains unchanged.
