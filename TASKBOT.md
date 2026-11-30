# TaskouBot (تسکو)

TaskouBot manages group-owned tasks in the shared five-bot process. All replies, menus, status/priority labels and buttons are Persian with a varied Shirazi tone. Task titles remain clear; AI descriptions use colloquial phrasing without changing facts or technical identifiers.

## Commands and controls

- `/task <instruction>` or an addressed `@TaskouBot` message creates a task. Reply to another message to include its text/caption as context.
- `/task 24` shows task #24 in the current group. Numbers are unique within a workspace and are never reused after removal.
- `/tasks` lists the latest 20 active tasks. Filters: `mine`, `overdue`, `todo`, `in_progress`, `blocked`, `done`, `cancelled`, `all`. Compatible filters can be combined, such as `/tasks mine overdue` or `/tasks done mine`.
- `/assign 24` takes responsibility yourself. Reply to a person's message with `/assign 24` to assign that person; Telegram identity mentions are also supported. A plain username is accepted only if it matches a verified user object in that update, such as its sender/replied-to user. Unknown names are never converted into guessed user IDs. Anonymous group identities and bots cannot be assignees. `/unassign 24` clears the assignee.
- `/due 24 2026-12-06 18:00` sets a Gregorian deadline. `/due 24 1405/09/15` sets a Persian date-only deadline. Persian/Arabic digits are supported. `/due 24 clear` removes it. Hyphens identify Gregorian dates and slashes Persian dates.
- `/status 24 todo|in_progress|blocked|done|cancelled` changes status. Persian alternatives include باز, شروع, گیر, انجام and لغو.
- `/timezone` shows the workspace timezone. An administrator can use `/timezone Asia/Tehran` or another valid IANA timezone. Defaults to Asia/Tehran. Changing this setting changes display and future input interpretation; stored UTC deadline instants remain unchanged.
- `/settaskstopic` selects the current forum topic for new task cards; group administrator only. `/start` and `/help` show instructions.

Task cards have explicit state buttons with emojis. Active cards place the trash button beside Done. Terminal cards provide Reopen plus trash. Anyone in the group can use the collaboration controls. Claiming an already assigned task does not silently replace its assignee; an explicit assignment command can reassign it. Repeated state taps are idempotent; the first completion actor/time is preserved until the task leaves Done.

Lists use the supported Telegram `sendRichMessage` API with `rich_message.html` and `is_rtl: true`, including a compact table, status icons, assignee links, deadlines and inline task-number buttons. All dynamic text is escaped. List previews are bounded for rich-message limits; full task descriptions remain on their cards. Rich messages were introduced in Bot API10.2 and remain available in10.5; grammY1.48 already exposes the API without a custom transport.

## Deadlines and AI

GPT-6 Luna uses the supported Responses API with strict structured output, reasoning effort none, store:false, no SDK retries, a20-second timeout and1200-output-token ceiling. The selected model and dedicated key are configured explicitly. Only the addressed message and explicitly replied-to text/caption are sent, with a combined10000 UTF-16-unit input limit. No whole-group history is collected.

The AI extracts calendar components rather than converting Persian dates itself. `@internationalized/date` validates Gregorian/Persian dates and converts them in the workspace timezone. Date-only deadlines mean the end of that local day; an explicit time is kept to minute precision. Ambiguous/nonexistent DST wall-clock times are rejected. Relative-day extraction is bounded to a decade in either direction and calculated from the original Telegram message time and snapshotted request timezone, including after a queue retry or later timezone change.

If a deadline needs clarification, the request is marked ignored with the controlled DUE_CLARIFICATION code and the bot asks for the full task request again with a precise deadline. It does not create a task with an invented date or keep charging for retries of the same ambiguous request. Task text is always Persian; proper names, links and code identifiers are preserved. Numeric token usage is logged without request text/provider response bodies.

## Permanent removal

Trash opens a five-minute confirmation bound to the requesting Telegram user and workspace. Confirmation edits target the saved confirmation-message address, never an arbitrary callback-origin message. Cancellation, another user/group, expiration or a process restart cannot delete the task.

Confirmation permanently deletes the Task record in a transaction and clears its stored request text. A minimal ignored request receipt (TASK_DELETED) retains source identifiers for deduplication, so old updates/retry buttons cannot resurrect it. Numbers are not reused. The bot removes its canonical Telegram card when permitted. The owner explicitly approved replacing an undeletable card with a short deleted notice and no controls; Telegram's deletion limit is48hours. If even editing is unavailable, a controlled failure is logged while the task remains removed. Earlier copied cards/list messages are not an exhaustive message-history registry; their stale actions no longer find the removed task.

## Configuration and group setup

The existing shared `.env` needs `TASKBOT_BOT_KEY`, `TASKBOT_OPENAI_API_KEY`, and `TASKBOT_OPENAI_MODEL=gpt-6-luna`. A nonempty dedicated key takes precedence over the existing OPENAI_API_KEY; other bots' credentials/models remain unchanged. The supplied credentials are already configured locally and on the server after verified private backups. No new environment variables are required for these features; timezone is a workspace setting. `.env.example` lists additions, not a full replacement shared environment.

Compose loads `.env` using `env_file`; `.dockerignore` excludes environment files, Git metadata, local dependencies and generated output. The image contains no real environment file or credential configuration. Keep the private runtime file beside docker-compose.yml. Telegram requests time out after15seconds; TaskouBot caps POLLING_TIMEOUT at10seconds so polling fits within that timeout.

Add the bot to a group. Privacy mode can stay enabled. Ordinary groups receive cards directly. In forum groups, automatic creation of کارها needs administrator/Manage Topics permission; otherwise select an existing topic using `/settaskstopic`. The Bot API cannot enumerate topics by name. A renamed topic retains its ID; after deletion/closure, restore access or select a new topic and retry delivery. A saved draft is reused without another AI call.

## Persistence, migration and rollout

The first migration created task_workspaces/task_requests/tasks. Approved migration `20261130010000_task_lifecycle` adds timezone/counters, source-time context, assignee/deadline/number fields and replaces completed with the five-state enum. Existing tasks are numbered by created_at/id per workspace; true completed becomes Done, otherwise Todo. Counters are initialized above the maximum. Assignee/deadline remain empty. Completion metadata and task identities are preserved. SQL checks enforce positive numbers, paired assignee metadata, deadline precision and completion actor/time; indexes support group/status, assignee and deadline filters.

This is an application/schema cutover. The old application cannot run against the new status schema. The owner explicitly approved schema files, production execution and a brief pause of all five bots. Build and exact-image tests happen first. Pause only app, take/verify the final database backup, apply the transactional migration, verify backfill and recreate app. PostgreSQL/Redis stay running. Before traffic resumes, failed cutover recovery can restore the verified backup and previous image. No local database connection/query/migration is permitted.

Requests are durable with two concurrent jobs and120-second request/topic leases. Expired processing jobs recover after restart. Number allocation occurs inside the draft transaction using the workspace counter, with request/task uniqueness preventing duplicate allocation. Group migration preserves the old workspace identity and numbers; tasks from a concurrently created temporary new-group workspace are assigned fresh numbers to avoid collisions. Their UUID buttons still identify the same tasks; old copied card text may require showing a fresh card.

Run one poller/application instance per token. Task/card/status serialization is in-process; database leases do not provide distributed card-edit ordering. Telegram sends and database checkpoints are separate, so a crash or ambiguous response between sending and saving an ID can duplicate a message/topic on retry. Completed/ignored requests cannot be retried. Failed acknowledgements do not discard requests. An administrative restart uses the runner/worker stop hook; hard termination relies on lease recovery.

## Verification

Run npm test, npm run test:typecheck, npx tsc --noEmit, changed-file ESLint and npx prisma validate. Tests use real grammY handlers/service/queue/Telegram adapter/OpenAI SDK parsing and simulate external I/O. Original902 quiz/framework test sources are hash-verified unchanged. Existing TaskouBot tests are adapted to the approved status schema and rich API while preserving their behavioral checks; additional cases cover all25 state transitions, assignments, calendars/DST, relative context, numbering/merge, filters, deletion and stale actions. No tests are skipped to make the suite pass.

Production resource IDs, backup evidence, exact-image test counts, migration cutover and live startup checks are maintained in DOCKER-RESOURCES.md. Converslation's earlier deferred translation-provider issue remains outside this feature and unchanged.
