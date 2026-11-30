import { type Bot, type Context } from "grammy";
import type { User } from "grammy/types";
import { escapeTaskText, deletionKeyboard, renderRichTaskList, richNotice } from "./cards";
import { DeleteConfirmations } from "./confirmations";
import { parseDeadlineCommand, validTimezone } from "./dates";
import { extractTaskInput, MAX_TASK_INPUT_LENGTH, parseTaskAction, parseTaskNumber } from "./input";
import type { TaskService, TaskWorker } from "./service";
import { strings } from "./strings";
import type { TaskListFilter, WorkspaceInput } from "./store";
import {
  TASK_STATUSES,
  type TaskAssignee,
  type TaskStatus,
  type TaskPriority,
  type Task,
  type Workspace,
} from "./types";
import { TaskInputPrompts, type TaskPrompt } from "./prompts";

function group(ctx: Context): WorkspaceInput | null {
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) return null;
  return {
    telegram_chat_id: BigInt(chat.id),
    title: chat.title,
    is_forum: chat.type === "supergroup" && chat.is_forum === true,
  };
}
async function reply(ctx: Context, text: string) {
  await ctx.reply(text, { message_thread_id: ctx.msg?.message_thread_id }).catch(() => {});
}
async function administrator(bot: Bot, ctx: Context): Promise<boolean> {
  if (ctx.msg?.sender_chat?.id === ctx.chat?.id) return true;
  return (await bot.api.getChatAdministrators(ctx.chat!.id)).some((member) => member.user.id === ctx.from?.id);
}
function actor(ctx: Context): bigint {
  return BigInt(ctx.msg?.sender_chat?.id ?? ctx.from!.id);
}
function userAssignee(user: User): TaskAssignee | null {
  if (user.is_bot || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
  return {
    assignee_telegram_id: BigInt(user.id),
    assignee_name: [...[user.first_name, user.last_name].filter(Boolean).join(" ")].slice(0, 255).join(""),
  };
}
function selectAssignee(ctx: Context, rest: string): TaskAssignee | null {
  const message = ctx.msg;
  if (!message) return null;
  const mentions = (message.entities ?? message.caption_entities ?? []).filter(
    (entity) => entity.type === "text_mention",
  );
  if (mentions.length > 1) return null;
  if (mentions.length === 1) return userAssignee(mentions[0].user);
  const reference = message.reply_to_message;
  if (["me", "من", "خودم"].includes(rest.toLowerCase()))
    return !message.sender_chat && ctx.from ? userAssignee(ctx.from) : null;
  if (rest) {
    const candidates = [ctx.from, reference?.from].filter((user): user is User => !!user && !user.is_bot);
    const user = candidates.find(
      (candidate) => candidate.username && "@" + candidate.username.toLowerCase() === rest.toLowerCase(),
    );
    return user ? userAssignee(user) : null;
  }
  if (reference) return reference.from && !reference.sender_chat ? userAssignee(reference.from) : null;
  return !message.sender_chat && ctx.from ? userAssignee(ctx.from) : null;
}
const statusAliases: Record<string, TaskStatus> = {
  todo: "todo",
  open: "todo",
  باز: "todo",
  "انجام نشده": "todo",
  in_progress: "in_progress",
  شروع: "in_progress",
  "در حال انجام": "in_progress",
  blocked: "blocked",
  گیر: "blocked",
  "گیر کرده": "blocked",
  done: "done",
  انجام: "done",
  "انجام شده": "done",
  cancelled: "cancelled",
  لغو: "cancelled",
  "لغو شده": "cancelled",
};

export function setupTaskHandlers(bot: Bot, service: TaskService, worker: TaskWorker) {
  const store = service.store;
  const confirmations = new DeleteConfirmations();
  const prompts = new TaskInputPrompts();
  async function promptFor(ctx: Context, task: Task, workspace: Workspace, hint = "") {
    if (!ctx.from || ctx.from.is_bot || ctx.msg?.sender_chat) return reply(ctx, strings.invalidAssignee);
    const text = (hint ? hint + "\n\n" : "") + strings.deadlinePrompt(task.number, workspace.timezone);
    const sent = await bot.api.sendRichMessage(
      ctx.chat!.id,
      {
        html:
          '<p><a href="tg://user?id=' +
          ctx.from.id +
          '">' +
          escapeTaskText(ctx.from.first_name) +
          "</a></p>" +
          richNotice(text),
        is_rtl: true,
      },
      {
        message_thread_id: ctx.msg?.message_thread_id,
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: strings.promptPlaceholder },
      },
    );
    prompts.bind({
      taskId: task.id,
      workspaceId: workspace.id,
      chatId: ctx.chat!.id,
      threadId: ctx.msg?.message_thread_id ?? null,
      actorId: ctx.from.id,
      messageId: sent.message_id,
    });
  }
  async function handlePrompt(ctx: Context, prompt: TaskPrompt) {
    let complete = false;
    try {
      if (["بیخیال", "بی خیال", "cancel", "/cancel"].includes(ctx.msg?.text?.trim().toLowerCase() ?? "")) {
        complete = true;
        return await reply(ctx, strings.promptCancelled);
      }
      const workspace = await store.workspaceById(prompt.workspaceId);
      const task = await store.task(prompt.taskId);
      if (
        !workspace ||
        workspace.telegram_chat_id !== BigInt(ctx.chat!.id) ||
        !task ||
        task.workspace_id !== workspace.id
      ) {
        complete = true;
        return await reply(ctx, strings.unavailable);
      }
      let deadline;
      try {
        deadline = parseDeadlineCommand(ctx.msg?.text?.trim() ?? "", workspace.timezone);
      } catch {
        return await promptFor(ctx, task, workspace, strings.invalidDue);
      }
      if (!(await service.setDeadline(task.id, workspace, deadline))) return await reply(ctx, strings.unavailable);
      complete = true;
      await reply(ctx, strings.promptSaved(task.number));
    } catch {
      await reply(ctx, strings.updateFailed);
    } finally {
      prompts.finish(prompt, complete);
    }
  }
  bot.use(async (ctx, next) => {
    const info = group(ctx);
    if (info && ctx.chat) {
      if (ctx.message?.reply_to_message?.from?.id === bot.botInfo.id) {
        const match = prompts.acquire(
          ctx.chat.id,
          ctx.message.reply_to_message.message_id,
          ctx.message.message_thread_id ?? null,
          ctx.message.sender_chat || !ctx.from || ctx.from.is_bot ? 0 : ctx.from.id,
        );
        if (match.result === "ok") {
          await handlePrompt(ctx, match.prompt);
          return;
        }
        if (match.result === "foreign" || match.result === "expired") {
          await reply(ctx, match.result === "foreign" ? strings.promptOwnerOnly : strings.promptExpired);
          return;
        }
        if (match.result === "busy") return;
      }
    }
    await next();
  });
  bot.command(["start", "help"], (ctx) => reply(ctx, strings.help(bot.botInfo.username ?? "TaskouBot")));

  bot.command("settaskstopic", async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    if (!info.is_forum || !ctx.msg?.message_thread_id) return reply(ctx, strings.setupTopicOnly);
    try {
      if (!(await administrator(bot, ctx))) return reply(ctx, strings.setupAdminOnly);
      const workspace = await store.workspace(info);
      await store.linkTopic(workspace.id, ctx.msg.message_thread_id);
      await reply(ctx, strings.topicLinked);
      void worker.kick();
    } catch {
      await reply(ctx, strings.setupFailed);
    }
  });
  bot.command("timezone", async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    try {
      const workspace = await store.workspace(info);
      const timezone = ctx.match.trim();
      if (!timezone) return reply(ctx, strings.timezoneCurrent(workspace.timezone));
      if (!(await administrator(bot, ctx))) return reply(ctx, strings.setupAdminOnly);
      if (!validTimezone(timezone)) return reply(ctx, strings.timezoneHelp);
      await store.setTimezone(workspace.id, timezone);
      await reply(ctx, strings.timezoneUpdated(timezone));
    } catch {
      await reply(ctx, strings.setupFailed);
    }
  });

  bot.command("tasks", async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    try {
      const workspace = await store.workspace(info);
      const filter: TaskListFilter = {};
      for (const token of ctx.match.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
        if (token === "mine") {
          if (ctx.msg?.sender_chat || ctx.from?.is_bot) return reply(ctx, strings.invalidAssignee);
          filter.assigneeId = BigInt(ctx.from!.id);
        } else if (token === "overdue") filter.overdueAt = new Date();
        else if (token === "all") filter.all = true;
        else if (TASK_STATUSES.includes(token as TaskStatus)) filter.status = token as TaskStatus;
        else return reply(ctx, strings.tasksHelp);
      }
      const tasks = await store.tasks(workspace.id, filter);
      const failed = await store.failedRequests(workspace.id);
      const title =
        filter.status === "done" ? strings.completedTasks : !ctx.match.trim() ? strings.openTasks : strings.listTitle;
      await bot.api.sendRichMessage(
        ctx.chat.id,
        { html: renderRichTaskList(tasks, failed, workspace.timezone, title), is_rtl: true },
        { message_thread_id: ctx.msg?.message_thread_id },
      );
    } catch {
      await reply(ctx, strings.unavailable);
    }
  });

  bot.command(["assign", "unassign", "due", "status"], async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    const command = ctx.message?.text?.split(/[ @]/)[0].slice(1);
    const parsed = parseTaskNumber(ctx.match);
    if (!parsed)
      return reply(
        ctx,
        command === "assign" || command === "unassign"
          ? strings.assignHelp
          : command === "status"
            ? strings.statusHelp
            : strings.invalidNumber,
      );
    try {
      const workspace = await store.workspace(info);
      const task = await store.taskByNumber(workspace.id, parsed.number);
      if (!task) return reply(ctx, strings.unavailable);
      if (command === "assign") {
        const assignee = selectAssignee(ctx, parsed.rest);
        if (!assignee) return reply(ctx, strings.invalidAssignee);
        await service.assign(task.id, workspace, assignee);
      } else if (command === "unassign") {
        if (parsed.rest) return reply(ctx, strings.assignHelp);
        await service.assign(task.id, workspace, { assignee_telegram_id: null, assignee_name: null });
      } else if (command === "due") {
        if (!parsed.rest) return reply(ctx, strings.dueHelp(task.number));
        let deadline;
        try {
          deadline = parseDeadlineCommand(parsed.rest, workspace.timezone);
        } catch {
          return reply(ctx, strings.invalidDue);
        }
        await service.setDeadline(task.id, workspace, deadline);
      } else {
        const status = statusAliases[parsed.rest.toLowerCase()];
        if (!status) return reply(ctx, strings.statusHelp);
        await service.setStatus(task.id, workspace, status, actor(ctx));
      }
    } catch {
      await reply(ctx, strings.updateFailed);
    }
  });

  const create = async (ctx: Context) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    const message = ctx.msg;
    if (!message || ("is_automatic_forward" in message && message.is_automatic_forward)) return;
    if (ctx.from?.is_bot && !message.sender_chat) return;
    const actorId = message.sender_chat?.id ?? ctx.from?.id;
    if (!actorId) return;
    const input = extractTaskInput(message, bot.botInfo);
    if (input === null) return;
    if (!input) return reply(ctx, strings.describeTask);
    if (input.length > MAX_TASK_INPUT_LENGTH) return reply(ctx, strings.inputTooLong);
    try {
      const workspace = await store.workspace(info);
      const reference = message.reply_to_message;
      const assignee =
        /^\/task(?:@\w+)?(?:\s|$)/i.test(message.text ?? "") && reference?.from && !reference.sender_chat
          ? userAssignee(reference.from)
          : null;
      const result = await store.reserve({
        workspace_id: workspace.id,
        source_chat_id: BigInt(ctx.chat!.id),
        source_message_id: message.message_id,
        source_thread_id: message.message_thread_id ?? null,
        requested_by_telegram_id: BigInt(actorId),
        request_text: input,
        requested_at: new Date(message.date * 1000),
        request_timezone: workspace.timezone,
        initial_assignee_telegram_id: assignee?.assignee_telegram_id ?? null,
        initial_assignee_name: assignee?.assignee_name ?? null,
      });
      if (result.created) await service.status(result.request);
      void worker.kick();
    } catch {
      await reply(ctx, strings.failed);
    }
  };
  bot.command("task", async (ctx) => {
    const parsed = parseTaskNumber(ctx.match);
    if (parsed && !parsed.rest) {
      const info = group(ctx);
      if (!info) return reply(ctx, strings.groupOnly);
      try {
        const workspace = await store.workspace(info);
        const task = await store.taskByNumber(workspace.id, parsed.number);
        if (!task) return reply(ctx, strings.unavailable);
        await service.show(task.id, workspace);
      } catch {
        await reply(ctx, strings.updateFailed);
      }
      return;
    }
    return create(ctx);
  });

  bot.on("callback_query:data", async (ctx) => {
    void ctx.answerCallbackQuery().catch(() => {});
    const info = group(ctx);
    const action = parseTaskAction(ctx.callbackQuery.data);
    if (!info || !action) return;
    try {
      const workspace = await store.workspace(info);
      if (action.action === "delete_confirm" || action.action === "delete_cancel") {
        const confirmation = confirmations.consume(action.id, workspace.id, ctx.from.id);
        if (confirmation.result !== "ok")
          return reply(ctx, confirmation.result === "foreign" ? strings.deletionOwnerOnly : strings.deletionExpired);
        if (action.action === "delete_cancel")
          await bot.api
            .editMessageText(workspace.telegram_chat_id.toString(), confirmation.messageId, strings.deletionCancelled, {
              reply_markup: { inline_keyboard: [] },
            })
            .catch(() => {});
        else {
          await service.remove(confirmation.taskId, workspace);
          await bot.api
            .editMessageText(workspace.telegram_chat_id.toString(), confirmation.messageId, strings.deleted, {
              reply_markup: { inline_keyboard: [] },
            })
            .catch(() => {});
        }
        return;
      }
      if (action.action === "retry") {
        const request = await store.request(action.id);
        if (!request || request.workspace_id !== workspace.id) return reply(ctx, strings.unavailable);
        if (await store.retry(action.id, workspace.id, new Date())) {
          await service.status(request, strings.queued);
          void worker.kick();
        }
        return;
      }
      if (
        action.action === "edit_cancel" ||
        action.action.startsWith("status_") ||
        action.action.startsWith("priority_")
      ) {
        const choice =
          action.action === "edit_cancel"
            ? { kind: "cancel" as const }
            : action.action.startsWith("status_")
              ? { kind: "status" as const, value: action.action.slice(7) as TaskStatus }
              : { kind: "priority" as const, value: action.action.slice(9) as TaskPriority };
        const result = await service.selectEditMenu(action.id, workspace, choice, BigInt(ctx.from.id));
        if (result !== "ok") await reply(ctx, result === "expired" ? strings.editExpired : strings.unavailable);
        return;
      }
      const task = await store.task(action.id);
      if (!task || task.workspace_id !== workspace.id) return reply(ctx, strings.unavailable);
      if (action.action === "edit_status" || action.action === "edit_priority") {
        await service.openEditMenu(
          task.id,
          workspace,
          action.action === "edit_status" ? "status" : "priority",
          ctx.msg?.message_id,
        );
        return;
      }
      if (action.action === "delete") {
        const token = confirmations.issue(task.id, workspace.id, ctx.from.id);
        const sent = await bot.api.sendMessage(ctx.chat!.id, strings.deleteQuestion(task.number), {
          message_thread_id: ctx.msg?.message_thread_id,
          reply_markup: deletionKeyboard(token),
        });
        confirmations.bind(token, sent.message_id);
        return;
      }
      if (action.action === "due") return promptFor(ctx, task, workspace);
      if (action.action === "show") {
        await service.show(task.id, workspace);
        return;
      }
      if (action.action === "claim") {
        const assignee = userAssignee(ctx.from);
        if (!assignee) return reply(ctx, strings.invalidAssignee);
        if (!(await service.assign(task.id, workspace, assignee, true))) await reply(ctx, strings.alreadyAssigned);
        return;
      }
      if (action.action === "release") {
        await service.assign(task.id, workspace, { assignee_telegram_id: null, assignee_name: null });
        return;
      }
      const status = action.action === "open" ? "todo" : action.action;
      if (TASK_STATUSES.includes(status as TaskStatus))
        await service.setStatus(task.id, workspace, status as TaskStatus, BigInt(ctx.from.id));
    } catch {
      await reply(ctx, strings.updateFailed);
    }
  });

  bot.on("my_chat_member", async (ctx) => {
    const info = group(ctx);
    if (!info) return;
    const status = ctx.myChatMember.new_chat_member.status;
    if (status === "member" || status === "administrator") await store.workspace(info).catch(() => {});
  });
  bot.on("message", async (ctx) => {
    const message = ctx.message;
    const info = group(ctx);
    if (info && "migrate_to_chat_id" in message && message.migrate_to_chat_id) {
      await store.migrateWorkspace(BigInt(ctx.chat.id), {
        ...info,
        telegram_chat_id: BigInt(message.migrate_to_chat_id),
      });
      return;
    }
    if (info && "migrate_from_chat_id" in message && message.migrate_from_chat_id) {
      await store.migrateWorkspace(BigInt(message.migrate_from_chat_id), info);
      return;
    }
    if (info) await create(ctx);
  });
}
