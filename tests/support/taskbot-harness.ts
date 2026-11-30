import { vi } from "vitest";
import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { MemoryTaskStore } from "./taskbot-store";
import { TaskService, TaskWorker, type TaskAnalyzer } from "../../src/taskbot/service";
import { BotTaskTelegram } from "../../src/taskbot/telegram";
import { setupTaskHandlers } from "../../src/taskbot/controller";
import { strings } from "../../src/taskbot/strings";
import type { Task } from "../../src/taskbot/types";

export type Call = { method: string; payload: Record<string, unknown> };
export function htmlOf(call: Call): string {
  return (call.payload.rich_message as { html?: string } | undefined)?.html ?? String(call.payload.text ?? "");
}
export const draft = {
  title: "رفع خطای ورود <کاربر>",
  description: "کاکو، خطای ورود رو بررسی کن & نتیجه رو بگو.",
  priority: "high" as const,
  due_at: null,
  due_has_time: false,
};
export async function harness(analyzer?: TaskAnalyzer) {
  const store = new MemoryTaskStore();
  const calls: Call[] = [];
  const state = {
    canManageTopics: true,
    admin: true,
    failSend: false,
    failEdit: false,
    failDelete: false,
    failRich: false,
    failReminder: false,
  };
  const bot = new Bot("42:TEST_ONLY");
  bot.api.config.use(async (_previous, method, payload) => {
    const data = payload as Record<string, unknown>;
    calls.push({ method, payload: data });
    let result: unknown = true;
    if (method === "getMe") result = { id: 42, first_name: "تسکو", username: "TaskouBot", is_bot: true };
    else if (method === "getChatAdministrators")
      result = state.admin ? [{ status: "administrator", user: { id: 7, is_bot: false, first_name: "Admin" } }] : [];
    else if (method === "getChatMember")
      result = state.canManageTopics ? { status: "administrator", can_manage_topics: true } : { status: "member" };
    else if (method === "createForumTopic") result = { name: strings.topicName, message_thread_id: 99, icon_color: 0 };
    else if (method === "sendRichMessage") {
      if (
        (state.failReminder && htmlOf({ method, payload: data }).includes("چرا انجامم ندادی")) ||
        state.failRich ||
        (state.failSend && htmlOf({ method, payload: data }).startsWith("<p>📋</p>\n<p><b>"))
      )
        throw new Error("rich delivery unavailable");
      result = {
        message_id: 1000 + calls.length,
        date: 1,
        chat: { id: Number(data.chat_id), type: "supergroup", title: "Test" },
        rich_message: { blocks: [], is_rtl: true },
      };
    } else if (method === "deleteMessage") {
      if (state.failDelete) throw new Error("message deletion unavailable");
    } else if (method === "sendMessage") {
      if (state.failSend && data.parse_mode === "HTML") throw new Error("delivery unavailable");
      result = {
        message_id: 1000 + calls.length,
        date: 1,
        chat: { id: Number(data.chat_id), type: "supergroup", title: "Test" },
        text: data.text,
      };
    } else if (
      method === "editMessageText" &&
      state.failEdit &&
      htmlOf({ method, payload: data }).startsWith("<p>📋</p>\n<p><b>")
    )
      throw new Error("card unavailable");
    else if (!["answerCallbackQuery", "editMessageText"].includes(method))
      throw new Error("Unexpected method: " + method);
    return { ok: true, result } as never;
  });
  await bot.init();
  const analyze = vi.fn<TaskAnalyzer>(analyzer ?? (async () => ({ kind: "task", task: draft })));
  const log = vi.fn();
  const service = new TaskService(store, new BotTaskTelegram(bot), analyze, log);
  const worker = new TaskWorker(service, log);
  setupTaskHandlers(bot, service, worker);
  let updateId = 1;
  let messageId = 1;
  async function message(
    text = "@TaskouBot خطای ورود رو درست کن",
    options: {
      chatId?: number;
      forum?: boolean;
      thread?: number;
      id?: number;
      private?: boolean;
      extra?: Record<string, unknown>;
      date?: number;
    } = {},
  ) {
    const first = text.split(" ")[0];
    const message = {
      message_id: options.id ?? messageId++,
      date: options.date ?? Math.floor(Date.now() / 1000),
      chat: options.private
        ? { id: 7, type: "private", first_name: "User" }
        : {
            id: options.chatId ?? -1001,
            type: "supergroup",
            title: "گروه",
            is_forum: options.forum ? true : undefined,
          },
      from: { id: 7, is_bot: false, first_name: "User" },
      message_thread_id: options.thread,
      text,
      entities: first.startsWith("/")
        ? [{ type: "bot_command", offset: 0, length: first.length }]
        : first === "@TaskouBot"
          ? [{ type: "mention", offset: 0, length: 10 }]
          : [],
      ...options.extra,
    };
    await bot.handleUpdate({ update_id: updateId++, message } as Update);
    await worker.idle();
    return message;
  }
  async function tap(
    task: Task,
    action = "done",
    options: { chatId?: number; actorId?: number; raw?: string; messageId?: number } = {},
  ) {
    await bot.handleUpdate({
      update_id: updateId++,
      callback_query: {
        id: String(updateId),
        chat_instance: "test",
        data: options.raw ?? "task:" + action + ":" + task.id,
        from: { id: options.actorId ?? 7, is_bot: false, first_name: "User" },
        message: {
          message_id: options.messageId ?? task.card_message_id ?? 1,
          message_thread_id: task.card_thread_id ?? undefined,
          date: 1,
          chat: {
            id: options.chatId ?? -1001,
            type: "supergroup",
            title: "گروه",
            is_forum: [...store.workspaces.values()].find((w) => w.telegram_chat_id === BigInt(options.chatId ?? -1001))
              ?.is_forum
              ? true
              : undefined,
          },
          text: "card",
        },
      },
    } as Update);
    await worker.idle();
  }
  const cards = () =>
    calls.filter((c) => c.method === "sendRichMessage" && htmlOf(c).startsWith("<p>📋</p>\n<p><b>☐ "));
  const edits = () => calls.filter((c) => c.method === "editMessageText" && htmlOf(c).startsWith("<p>📋</p>\n<p><b>"));
  return { bot, store, service, worker, analyze, calls, state, message, tap, cards, edits, log };
}
