import { type Bot, type Context, InlineKeyboard } from "grammy";
import { escapeTaskText } from "./cards";
import { extractTaskInput, MAX_TASK_INPUT_LENGTH, parseTaskAction } from "./input";
import type { TaskService, TaskWorker } from "./service";
import { strings } from "./strings";
import type { WorkspaceInput } from "./store";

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

export function setupTaskHandlers(bot: Bot, service: TaskService, worker: TaskWorker) {
  const store = service.store;
  const help = (ctx: Context) => reply(ctx, strings.help(bot.botInfo.username ?? "TaskouBot"));
  bot.command(["start", "help"], help);

  bot.command("settaskstopic", async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    if (!info.is_forum || !ctx.msg?.message_thread_id) return reply(ctx, strings.setupTopicOnly);
    try {
      const anonymousAdmin = ctx.msg?.sender_chat?.id === ctx.chat.id;
      const admins = anonymousAdmin ? [] : await bot.api.getChatAdministrators(ctx.chat.id);
      if (!anonymousAdmin && !admins.some((member) => member.user.id === ctx.from?.id)) {
        return reply(ctx, strings.setupAdminOnly);
      }
      const workspace = await store.workspace(info);
      await store.linkTopic(workspace.id, ctx.msg?.message_thread_id);
      await reply(ctx, strings.topicLinked);
      void worker.kick();
    } catch {
      await reply(ctx, strings.setupFailed);
    }
  });

  bot.command("tasks", async (ctx) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    try {
      const workspace = await store.workspace(info);
      const completed = ctx.match.trim().toLowerCase() === "done";
      const tasks = await store.tasks(workspace.id, completed);
      const failed = await store.failedRequests(workspace.id);
      const keyboard = new InlineKeyboard();
      const lines = [completed ? strings.completedTasks : strings.openTasks];
      for (const task of tasks) {
        lines.push((task.completed ? "✅ " : "☐ ") + escapeTaskText(task.title.slice(0, 100)));
        if (keyboard.inline_keyboard[0].length) keyboard.row();
        keyboard.text(strings.showCard + ": " + task.title.slice(0, 35), "task:show:" + task.id);
      }
      if (!tasks.length) lines.push(strings.noTasks);
      if (failed.length) {
        lines.push("", strings.failedRequests);
        for (const request of failed) {
          lines.push("• " + escapeTaskText(request.request_text.slice(0, 80)));
          if (keyboard.inline_keyboard[0].length) keyboard.row();
          keyboard.text(strings.retry + ": " + request.request_text.slice(0, 35), "task:retry:" + request.id);
        }
      }
      await ctx.reply(lines.join("\n"), {
        message_thread_id: ctx.msg?.message_thread_id,
        parse_mode: "HTML",
        reply_markup: keyboard,
      });
    } catch {
      await reply(ctx, strings.unavailable);
    }
  });

  const create = async (ctx: Context) => {
    const info = group(ctx);
    if (!info) return reply(ctx, strings.groupOnly);
    const message = ctx.msg;
    if (!message || ("is_automatic_forward" in message && message.is_automatic_forward)) return;
    // Anonymous group admins have a sender_chat identity; never invent a user ID.
    if (ctx.from?.is_bot && !message.sender_chat) return;
    const actorId = message.sender_chat?.id ?? ctx.from?.id;
    if (!actorId) return;
    const input = extractTaskInput(message, bot.botInfo);
    if (input === null) return;
    if (!input) return reply(ctx, strings.describeTask);
    if (input.length > MAX_TASK_INPUT_LENGTH) return reply(ctx, strings.inputTooLong);
    try {
      const workspace = await store.workspace(info);
      const result = await store.reserve({
        workspace_id: workspace.id,
        source_chat_id: BigInt(ctx.chat!.id),
        source_message_id: message.message_id,
        source_thread_id: message.message_thread_id ?? null,
        requested_by_telegram_id: BigInt(actorId),
        request_text: input,
      });
      if (result.created) await service.status(result.request);
      void worker.kick();
    } catch {
      await reply(ctx, strings.failed);
    }
  };
  bot.command("task", create);

  // Acknowledge before waiting for a task lock or database request.
  bot.on("callback_query:data", async (ctx) => {
    void ctx.answerCallbackQuery().catch(() => {});
    const info = group(ctx);
    const action = parseTaskAction(ctx.callbackQuery.data);
    if (!info || !action) return;
    try {
      const workspace = await store.workspace(info);
      if (action.action === "retry") {
        const request = await store.request(action.id);
        if (!request || request.workspace_id !== workspace.id) return reply(ctx, strings.unavailable);
        if (await store.retry(action.id, workspace.id, new Date())) {
          await service.status(request, strings.queued);
          void worker.kick();
        }
        return;
      }
      const task =
        action.action === "show"
          ? await service.show(action.id, workspace)
          : await service.setCompleted(action.id, workspace, action.action === "done", BigInt(ctx.from.id));
      if (!task) await reply(ctx, strings.unavailable);
    } catch {
      await reply(ctx, strings.updateFailed);
    }
  });

  bot.on("my_chat_member", async (ctx) => {
    const info = group(ctx);
    if (!info) return;
    const status = ctx.myChatMember.new_chat_member.status;
    if (status === "member" || status === "administrator") {
      await store.workspace(info).catch(() => {});
    }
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
