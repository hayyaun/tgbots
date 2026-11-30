# TaskouBot (تسکو)

TaskouBot manages group-owned tasks in the shared five-bot process. All replies, menus, status/priority labels and buttons are Persian with a varied Shirazi tone. Task titles remain clear; AI descriptions use colloquial phrasing without changing facts or technical identifiers.

## Commands and controls

- `/task <instruction>` or an addressed `@TaskouBot` message creates a task. Reply to another message to include its text/caption as context. A /task command replying to a real person also assigns the task to that person; bot/anonymous-chat identities are excluded. The identity is saved before queued AI processing, so retries preserve it.
- `/task 24` shows task #24 in the current group. Numbers are unique within a workspace and are never reused after removal.
- `/tasks` lists the latest 20 active tasks. Filters: `mine`, `overdue`, `todo`, `in_progress`, `blocked`, `done`, `cancelled`, `all`. Compatible filters can be combined, such as `/tasks mine overdue` or `/tasks done mine`.
- `/assign 24` takes responsibility yourself. Reply to a person's message with `/assign 24` to assign that person; Telegram identity mentions are also supported. A plain username is accepted only if it matches a verified user object in that update, such as its sender/replied-to user. Unknown names are never converted into guessed user IDs. Anonymous group identities and bots cannot be assignees. `/unassign 24` clears the assignee.
- `/due 24 2026-12-06 18:00` sets a Gregorian deadline. `/due 24 1405/09/15` sets a Persian date-only deadline. Persian/Arabic digits are supported. `/due 24 clear` removes it. Hyphens identify Gregorian dates and slashes Persian dates.
- `/status 24 todo|in_progress|blocked|done|cancelled` changes status. Persian alternatives include باز, شروع, گیر, انجام and لغو.
- `/timezone` shows the workspace timezone. An administrator can use `/timezone Asia/Tehran` or another valid IANA timezone. Defaults to Asia/Tehran. Changing this setting changes display and future input interpretation; stored UTC deadline instants remain unchanged.
- `/settaskstopic` selects the current forum topic for new task cards; group administrator only. `/start` and `/help` show instructions.

Task cards are rich RTL HTML with separate title/description/details. Their default native keyboard has only Done (انجام شد, success style); completed/cancelled tasks show Reopen (primary style). Status and priority have inline pencil controls; each replaces the native keyboard with its existing choices plus انصراف. Selecting or cancelling returns to the default keyboard; same-value choices still close the menu without changing completion metadata. Priorities remain فوری/زیاد/معمولی/کم (urgent/high/normal/low), with no P1–P4 schema rename. A + beside an unassigned owner claims the task; − releases it. Assign someone else with the existing reply-based /assign command. Deadline + opens the existing actor/chat/topic-bound ForceReply prompt. Telegram controls native dimensions; no sm/md/lg/full-width attribute is exposed.

Picker state is bounded to 1000 tasks in memory and expires after five minutes or restart. Group members keep the existing cooperative editing permissions. Opaque, single-use tokens bind choices to a task/workspace/picker kind; another task update or opening another menu invalidates old choices. Task locks serialize menu choices with field/status edits. Expired choices ask users to reopen the pencil control; a still-known expired menu restores the default keyboard. Opening an editor from an old copied card publishes a fresh canonical card. Missing-card edit failures retain task data and allow another explicit action to restore delivery.

Cards and task lists use the supported sendRichMessage/editMessageText APIs with rich_message.html and is_rtl: true. Small creation/retry notices and deletion confirmations use ordinary messages with native inline keyboards; reminder bodies remain rich with a native card-link keyboard. Confirmation results remove their keyboard. Dynamic text is escaped. The /tasks list remains a compact, bordered, striped HTML table: its original six columns (number, title, status, priority, assignee, deadline) are followed by an icon-only trash column; task-number links open fresh cards. Task cards do not display deletion controls; removal is opened only from the task list. The table retains task-number links and native actor-bound deletion confirmation. Legacy keyboards are cleared when cards are edited. Rich messages were introduced in Bot API 10.1 and inline rich buttons in 10.3; grammY 1.48 exposes these APIs directly.

## Deadlines and AI

GPT-6 Luna uses the supported Responses API with strict structured output, reasoning effort none, store:false, no SDK retries, a20-second timeout and1200-output-token ceiling. The selected model and dedicated key are configured explicitly. Only the addressed message and explicitly replied-to text/caption are sent, with a combined10000 UTF-16-unit input limit. No whole-group history is collected.

The AI extracts calendar components rather than converting Persian dates itself. `@internationalized/date` validates Gregorian/Persian dates and converts them in the workspace timezone. Date-only deadlines mean the end of that local day; an explicit time is kept to minute precision. Ambiguous/nonexistent DST wall-clock times are rejected. Relative-day extraction is bounded to a decade in either direction and calculated from the original Telegram message time and snapshotted request timezone, including after a queue retry or later timezone change.

If no deadline is stated, creation defaults to the end of the seventh local calendar day after the original message date, using its saved timezone. This applies to new tasks; historical undated tasks and an explicitly cleared deadline retain NULL. Explicit dates take precedence. Vague “in a few days” without an exact count requires clarification.

If a deadline needs clarification, the request is marked ignored with the controlled DUE_CLARIFICATION code and the bot asks for the full task request again with a precise deadline. It does not create a task with an invented date or keep charging for retries of the same ambiguous request. Task text is always Persian; proper names, links and code identifiers are preserved. Numeric token usage is logged without request text/provider response bodies.

## Permanent removal

The final task-list trash column opens a five-minute confirmation bound to the requesting Telegram user and workspace. Confirmation edits target the saved confirmation-message address, never an arbitrary callback-origin message. Cancellation, another user/group, expiration or a process restart cannot delete the task.

Confirmation permanently deletes the Task record in a transaction and clears its stored request text. Initial-assignee metadata is also cleared. A minimal ignored request receipt (TASK_DELETED) retains source identifiers for deduplication, so old updates/retry buttons cannot resurrect it. Numbers are not reused. The bot removes its canonical Telegram card when permitted. The owner explicitly approved replacing an undeletable card with a short deleted notice and no controls; Telegram's deletion limit is48hours. If even editing is unavailable, a controlled failure is logged while the task remains removed. Earlier copied cards/list messages are not an exhaustive message-history registry; their stale actions no longer find the removed task.

## Overdue reminders

Approved migration 20261130020000_task_assignment_reminders adds two nullable initial-assignee fields on task_requests, two nullable reminder fields on tasks, a paired-assignee check and a status/reminder/deadline index. Existing task content and deadlines stay unchanged. This additive schema supports applying the migration before app recreation without restarting data services.

The worker scans overdue assigned Todo/In progress/Blocked tasks and sends one rich Persian reminder with a sad emoji, a Telegram identity mention and the “why didn't you finish me?” question. It uses the Tasks destination and replies to the canonical card when it belongs to the same chat/topic. Done/Cancelled/unassigned/undated/future tasks are excluded. The current assignee is read under the same task lock used by edits. Reminders and creation jobs share two slots with alternating priority. A 120-second database lease prevents concurrent sends and hot retries; successful sends save a receipt. Failures retry after lease expiry. Changing a deadline resets its receipt; reassigning or reopening alone does not repeat a delivered reminder.

Delivery is at least once: a crash or ambiguous response after Telegram sends but before saving success can duplicate a reminder. The Bot API has no client send-idempotency key. The single-poller constraint and existing ordering limitations still apply. Existing assigned active tasks already overdue become eligible after rollout. Tests never connect to a local database.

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
