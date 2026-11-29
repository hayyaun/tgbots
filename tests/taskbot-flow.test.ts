import { describe, expect, it, vi } from "vitest";
import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { MemoryTaskStore } from "./support/taskbot-store";
import { TaskService, TaskWorker, type TaskAnalyzer } from "../src/taskbot/service";
import { BotTaskTelegram } from "../src/taskbot/telegram";
import { setupTaskHandlers } from "../src/taskbot/controller";
import { TaskAnalysisError } from "../src/taskbot/ai";
import { strings } from "../src/taskbot/strings";
import type { Task } from "../src/taskbot/types";

type Call = { method: string; payload: Record<string, unknown> };
const draft = {
  title: "رفع خطای ورود <کاربر>",
  description: "کاکو، خطای ورود رو بررسی کن & نتیجه رو بگو.",
  priority: "high" as const,
};
async function harness(analyzer?: TaskAnalyzer) {
  const store = new MemoryTaskStore();
  const calls: Call[] = [];
  const state = { canManageTopics: true, admin: true, failSend: false, failEdit: false };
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
    else if (method === "sendMessage") {
      if (state.failSend && data.parse_mode === "HTML") throw new Error("delivery unavailable");
      result = {
        message_id: 1000 + calls.length,
        date: 1,
        chat: { id: Number(data.chat_id), type: "supergroup", title: "Test" },
        text: data.text,
      };
    } else if (method === "editMessageText" && state.failEdit && data.parse_mode === "HTML")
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
    } = {},
  ) {
    const first = text.split(" ")[0];
    const message = {
      message_id: options.id ?? messageId++,
      date: 1,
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
  async function tap(task: Task, action = "done", options: { chatId?: number; actorId?: number; raw?: string } = {}) {
    await bot.handleUpdate({
      update_id: updateId++,
      callback_query: {
        id: String(updateId),
        chat_instance: "test",
        data: options.raw ?? "task:" + action + ":" + task.id,
        from: { id: options.actorId ?? 7, is_bot: false, first_name: "User" },
        message: {
          message_id: task.card_message_id ?? 1,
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
    calls.filter(
      (c) => c.method === "sendMessage" && c.payload.parse_mode === "HTML" && String(c.payload.text).startsWith("☐ "),
    );
  const edits = () => calls.filter((c) => c.method === "editMessageText" && c.payload.parse_mode === "HTML");
  return { bot, store, service, worker, analyze, calls, state, message, tap, cards, edits, log };
}

describe("تسکو full Telegram task flow", () => {
  it("creates an escaped Persian task card in an ordinary group and confirms it", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    expect(task).toMatchObject({ ...draft, completed: false, card_chat_id: -BigInt(1001), card_thread_id: null });
    expect([...h.store.requests.values()][0]).toMatchObject({
      state: "completed",
      requested_by_telegram_id: BigInt(7),
    });
    expect(h.analyze).toHaveBeenCalledTimes(1);
    expect(h.cards()).toHaveLength(1);
    expect(h.cards()[0].payload.text).toContain("&lt;کاربر&gt;");
    expect(h.cards()[0].payload.text).toContain("&amp;");
    expect(h.cards()[0].payload.reply_markup).toMatchObject({
      inline_keyboard: [[{ text: strings.markDone, callback_data: "task:done:" + task.id }]],
    });
    expect(h.calls.some((c) => c.method === "createForumTopic")).toBe(false);
    expect(h.calls.some((c) => c.payload.text === strings.created(draft.title))).toBe(true);
  });
  it("done/reopen uses explicit states, preserves first completer on duplicate taps, and clears metadata on reopen", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task);
    const completedAt = h.store.records.get(task.id)!.completed_at;
    await h.tap(task, "done", { actorId: 8 });
    expect(h.store.records.get(task.id)).toMatchObject({
      completed: true,
      completed_by_telegram_id: BigInt(7),
      completed_at: completedAt,
    });
    expect(h.edits()).toHaveLength(1);
    expect(h.edits()[0].payload.reply_markup).toMatchObject({
      inline_keyboard: [[{ text: strings.reopen, callback_data: "task:open:" + task.id }]],
    });
    await h.tap(task, "open");
    await h.tap(task, "open");
    expect(h.store.records.get(task.id)).toMatchObject({
      completed: false,
      completed_by_telegram_id: null,
      completed_at: null,
    });
    expect(h.edits()).toHaveLength(2);
    expect(h.calls.filter((c) => c.method === "answerCallbackQuery")).toHaveLength(4);
  });
  it("serializes conflicting taps to leave the last explicit state on both card and record", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await Promise.all([h.tap(task, "done"), h.tap(task, "open"), h.tap(task, "done", { actorId: 8 })]);
    expect(h.store.records.get(task.id)).toMatchObject({ completed: true, completed_by_telegram_id: BigInt(8) });
    expect(String(h.edits().at(-1)?.payload.text)).toContain(strings.done);
  });
  it("never mutates a task from another group, even with a valid callback ID", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    for (const action of ["done", "open", "show", "retry"]) await h.tap(task, action, { chatId: -2002 });
    expect(h.store.records.get(task.id)!.completed).toBe(false);
    expect(h.edits()).toHaveLength(0);
    expect(h.cards()).toHaveLength(1);
  });
  it("deduplicates repeated Telegram updates before AI use and card delivery", async () => {
    const h = await harness();
    await Promise.all([h.message(undefined, { id: 55 }), h.message(undefined, { id: 55 })]);
    await h.message(undefined, { id: 55 });
    expect(h.store.requests.size).toBe(1);
    expect(h.store.records.size).toBe(1);
    expect(h.analyze).toHaveBeenCalledTimes(1);
    expect(h.cards()).toHaveLength(1);
  });
  it("keeps identical message IDs separate across groups", async () => {
    const h = await harness();
    await h.message(undefined, { id: 55 });
    await h.message(undefined, { id: 55, chatId: -2002 });
    expect(h.store.records.size).toBe(2);
    expect(h.analyze).toHaveBeenCalledTimes(2);
  });
  it("creates one Persian topic and routes all cards there while acknowledging in the source topic", async () => {
    const h = await harness();
    await Promise.all([
      h.message(undefined, { forum: true, thread: 12 }),
      h.message(undefined, { forum: true, thread: 13 }),
    ]);
    expect(h.calls.filter((c) => c.method === "createForumTopic")).toHaveLength(1);
    expect(h.calls.find((c) => c.method === "createForumTopic")!.payload.name).toBe("کارها");
    expect(h.cards()).toHaveLength(2);
    expect(h.cards().every((c) => c.payload.message_thread_id === 99)).toBe(true);
    expect(h.calls.some((c) => c.payload.text === strings.creating && c.payload.message_thread_id === 12)).toBe(true);
  });
  it("persists a draft when topic permission fails and retries delivery without charging for AI again", async () => {
    const h = await harness();
    h.state.canManageTopics = false;
    await h.message(undefined, { forum: true, thread: 12 });
    const request = [...h.store.requests.values()][0];
    const task = [...h.store.records.values()][0];
    expect(request).toMatchObject({ state: "failed", error_code: "TOPIC_PERMISSION" });
    expect(task.card_message_id).toBeNull();
    h.state.canManageTopics = true;
    await h.tap(task, "retry", { raw: "task:retry:" + request.id });
    expect(h.store.requests.get(request.id)!.state).toBe("completed");
    expect(h.analyze).toHaveBeenCalledTimes(1);
    expect(h.cards()).toHaveLength(1);
  });
  it("retries a failed AI request, with no partially created task", async () => {
    let count = 0;
    const h = await harness(async () => {
      if (++count === 1) throw new TaskAnalysisError("AI_UNAVAILABLE");
      return { kind: "task", task: draft };
    });
    await h.message();
    const request = [...h.store.requests.values()][0];
    expect(request.state).toBe("failed");
    expect(h.store.records.size).toBe(0);
    const workspace = [...h.store.workspaces.values()][0];
    expect(await h.store.retry(request.id, workspace.id, new Date())).toBe(true);
    await h.worker.kick();
    await h.worker.idle();
    expect(h.store.records.size).toBe(1);
    expect(h.analyze).toHaveBeenCalledTimes(2);
  });
  it("does not make a task from a greeting and does not allow its completed request to retry", async () => {
    const h = await harness(async () => ({ kind: "not_task", task: null }));
    await h.message("@TaskouBot سلام");
    const request = [...h.store.requests.values()][0];
    expect(request.state).toBe("ignored");
    expect(h.store.records.size).toBe(0);
    expect(await h.store.retry(request.id, request.workspace_id, new Date())).toBe(false);
    expect(h.calls.some((c) => c.payload.text === strings.ignored)).toBe(true);
  });
  it("enforces admin-only topic linking and uses an existing topic without creating another", async () => {
    const h = await harness();
    h.state.admin = false;
    await h.message("/settaskstopic", { forum: true, thread: 77 });
    expect(h.calls.some((c) => c.payload.text === strings.setupAdminOnly)).toBe(true);
    expect(h.store.workspaces.size).toBe(0);
    h.state.admin = true;
    await h.message("/settaskstopic", { forum: true, thread: 77 });
    await h.message(undefined, { forum: true, thread: 12 });
    expect(h.cards()[0].payload.message_thread_id).toBe(77);
    expect(h.calls.some((c) => c.method === "createForumTopic")).toBe(false);
  });
  it("accepts anonymous group-admin identity for topic setup and task authorship", async () => {
    const h = await harness();
    h.state.admin = false;
    const extra = {
      sender_chat: { id: -1001, type: "supergroup", title: "گروه" },
      from: { id: 1087968824, is_bot: true, first_name: "Group" },
    };
    await h.message("/settaskstopic", { forum: true, thread: 77, extra });
    await h.message(undefined, { forum: true, thread: 12, extra });
    expect([...h.store.requests.values()][0].requested_by_telegram_id).toBe(-BigInt(1001));
    expect(h.cards()[0].payload.message_thread_id).toBe(77);
  });
  it("ignores ambient messages, bot messages, automatic forwards, private creation and oversized input", async () => {
    const h = await harness();
    await h.message("سلام");
    await h.message(undefined, { private: true });
    await h.message(undefined, { extra: { from: { id: 8, is_bot: true, first_name: "Other bot" } } });
    await h.message(undefined, { extra: { is_automatic_forward: true } });
    await h.message("@TaskouBot");
    await h.message("@TaskouBot " + "x".repeat(10_001));
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.store.requests.size).toBe(0);
  });
  it("recovers a failed edit by preserving task state and republishing on repeated explicit action", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    h.state.failEdit = true;
    await h.tap(task);
    expect(h.store.records.get(task.id)).toMatchObject({ completed: true, card_message_id: null });
    h.state.failEdit = false;
    await h.tap(task);
    const latest = h.store.records.get(task.id)!;
    expect(latest.completed).toBe(true);
    expect(latest.card_message_id).not.toBeNull();
    expect(h.calls.filter((c) => c.method === "sendMessage" && String(c.payload.text).startsWith("✅ "))).toHaveLength(
      1,
    );
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("lists only the current group's requested task state and restores a card with Show", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task);
    await h.message("/tasks done");
    const list = h.calls.at(-1)!;
    expect(list.payload.text).toContain(strings.completedTasks);
    expect(list.payload.reply_markup).toMatchObject({ inline_keyboard: [[{ callback_data: "task:show:" + task.id }]] });
    await h.message("/tasks", { chatId: -2002 });
    expect(h.calls.at(-1)!.payload.text).toContain(strings.noTasks);
    const oldCard = task.card_message_id;
    await h.tap(task, "show");
    expect(h.store.records.get(task.id)!.card_message_id).not.toBe(oldCard);
  });
  it("acknowledges button taps before waiting for database work", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const original = h.store.workspace.bind(h.store);
    vi.spyOn(h.store, "workspace").mockImplementation(async (input) => {
      await gate;
      return original(input);
    });
    const pending = h.tap(task);
    await vi.waitFor(() => expect(h.store.workspace).toHaveBeenCalledTimes(1));
    expect(h.calls.at(-1)!.method).toBe("answerCallbackQuery");
    unblock();
    await pending;
  });
  it("preserves workspace identity on a Telegram group migration", async () => {
    const h = await harness();
    await h.message();
    const workspace = [...h.store.workspaces.values()][0];
    await h.message("", { extra: { migrate_to_chat_id: -2002 } });
    expect(h.store.workspaces.get(workspace.id)!.telegram_chat_id).toBe(-BigInt(2002));
    const task = [...h.store.records.values()][0];
    await h.tap(task, "done", { chatId: -2002 });
    expect(h.store.records.get(task.id)).toMatchObject({
      workspace_id: workspace.id,
      completed: true,
      card_chat_id: -BigInt(2002),
    });
  });
});

describe("TaskouBot delivery and status regressions", () => {
  it("serializes an initial acknowledgement with completion and never restores stale preparing text", async () => {
    const h = await harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = vi.fn();
    h.bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage" && (payload as { text?: string }).text === strings.creating) {
        entered();
        await gate;
      }
      return previous(method, payload, signal);
    });
    const incoming = h.message();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
    await h.worker.kick();
    await vi.waitFor(() => expect(h.cards()).toHaveLength(1));
    release();
    await incoming;
    await h.worker.idle();
    const request = [...h.store.requests.values()][0];
    await h.service.status(request);
    expect(h.calls.filter((c) => c.method === "sendMessage" && c.payload.text === strings.creating)).toHaveLength(1);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.created(draft.title));
    expect(h.calls.at(-1)!.payload.reply_markup).toMatchObject({ inline_keyboard: [[]] });
  });
  it("recovers delivery to a replaced topic without running AI again", async () => {
    const h = await harness();
    await h.message("/settaskstopic", { forum: true, thread: 11 });
    h.state.failSend = true;
    await h.message(undefined, { forum: true, thread: 12 });
    const request = [...h.store.requests.values()][0];
    expect(request.state).toBe("failed");
    expect(h.store.records.size).toBe(1);
    h.state.failSend = false;
    await h.message("/settaskstopic", { forum: true, thread: 22 });
    const task = [...h.store.records.values()][0];
    await h.tap(task, "retry", { raw: "task:retry:" + request.id });
    expect(h.store.requests.get(request.id)!.state).toBe("completed");
    expect(
      h.calls.filter((c) => c.method === "sendMessage" && c.payload.parse_mode === "HTML").at(-1)!.payload
        .message_thread_id,
    ).toBe(22);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("keeps the maximum task/failed-request list below Telegram's text limit", async () => {
    const h = await harness();
    await h.message();
    const sample = [...h.store.records.values()][0];
    const workspace = [...h.store.workspaces.values()][0];
    h.store.records.clear();
    for (let index = 0; index < 20; index++) {
      const id = "00000000-0000-0000-0000-" + String(index).padStart(12, "0");
      h.store.records.set(id, { ...sample, id, title: "ک".repeat(160) });
    }
    for (let index = 1; index <= 10; index++) {
      const { request } = await h.store.reserve({
        workspace_id: workspace.id,
        source_chat_id: -BigInt(1001),
        source_message_id: 100 + index,
        source_thread_id: null,
        requested_by_telegram_id: BigInt(7),
        request_text: "ک".repeat(1000),
      });
      h.store.requests.get(request.id)!.state = "failed";
    }
    await h.message("/tasks");
    const list = h.calls.at(-1)!.payload;
    expect(String(list.text).replace(/<[^>]*>/g, "").length).toBeLessThanOrEqual(4096);
    expect(list.reply_markup).toMatchObject({
      inline_keyboard: expect.arrayContaining([
        expect.arrayContaining([
          expect.objectContaining({ callback_data: "task:show:00000000-0000-0000-0000-000000000019" }),
        ]),
      ]),
    });
    expect((list.reply_markup as { inline_keyboard: unknown[] }).inline_keyboard).toHaveLength(30);
  });
  it("reports transient queue read failures and recovers on the next scan", async () => {
    const h = await harness();
    vi.spyOn(h.store, "due").mockRejectedValueOnce(new Error("DB unavailable"));
    await h.worker.kick();
    expect(h.log).toHaveBeenCalledWith("QUEUE_READ_FAILED", {});
    await h.message();
    expect(h.store.records.size).toBe(1);
  });
});

describe("TaskouBot durable queue and shutdown", () => {
  async function queued(h: Awaited<ReturnType<typeof harness>>, id: number) {
    const workspace = await h.store.workspace({ telegram_chat_id: -BigInt(1001), title: "Test", is_forum: false });
    return (
      await h.store.reserve({
        workspace_id: workspace.id,
        source_chat_id: -BigInt(1001),
        source_message_id: id,
        source_thread_id: null,
        requested_by_telegram_id: BigInt(7),
        request_text: "کار",
      })
    ).request;
  }
  it("recovers expired jobs, but leaves another worker's unexpired lease alone", async () => {
    const h = await harness();
    const expired = await queued(h, 1);
    const active = await queued(h, 2);
    await h.store.claim(expired.id, new Date(), new Date(Date.now() - 1));
    await h.store.claim(active.id, new Date(), new Date(Date.now() + 60_000));
    await h.worker.kick();
    await h.worker.idle();
    expect(h.store.requests.get(expired.id)).toMatchObject({ state: "completed", attempts: 2 });
    expect(h.store.requests.get(active.id)).toMatchObject({ state: "processing", attempts: 1 });
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("does not accept a stale worker's draft after the lease is replaced", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = await harness(async () => {
      await gate;
      return { kind: "task", task: draft };
    });
    const request = await queued(h, 1);
    const processing = h.service.process(request.id);
    await vi.waitFor(() => expect(h.analyze).toHaveBeenCalledTimes(1));
    const row = h.store.requests.get(request.id)!;
    row.lease_until = new Date(Date.now() + 900_000);
    release();
    await processing;
    expect(h.store.records.size).toBe(0);
    expect(h.cards()).toHaveLength(0);
  });
  it("limits model concurrency to two and returns interrupted work to the durable queue", async () => {
    let running = 0;
    let max = 0;
    const h = await harness(async (_input, signal) => {
      running++;
      max = Math.max(max, running);
      await new Promise<void>((_resolve, reject) =>
        signal!.addEventListener(
          "abort",
          () => {
            running--;
            reject(new Error("aborted"));
          },
          { once: true },
        ),
      );
      return { kind: "task", task: draft };
    });
    for (let i = 1; i <= 3; i++) await queued(h, i);
    await h.worker.kick();
    await vi.waitFor(() => expect(h.analyze).toHaveBeenCalledTimes(2));
    await h.worker.kick();
    expect(max).toBe(2);
    await h.worker.stop();
    expect([...h.store.requests.values()].every((r) => r.state === "pending")).toBe(true);
    expect(h.store.records.size).toBe(0);
    await h.worker.kick();
    expect(h.analyze).toHaveBeenCalledTimes(2);
  });
});
