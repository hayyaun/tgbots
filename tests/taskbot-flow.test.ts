import { describe, expect, it, vi } from "vitest";
import { harness, draft, htmlOf } from "./support/taskbot-harness";
import { TaskAnalysisError } from "../src/taskbot/ai";
import { defaultDeadline } from "../src/taskbot/dates";
import { richNotice } from "../src/taskbot/cards";
import { strings } from "../src/taskbot/strings";

describe("تسکو full Telegram task flow", () => {
  it("creates an escaped Persian task card in an ordinary group and confirms it", async () => {
    const h = await harness();
    const incoming = await h.message();
    const task = [...h.store.records.values()][0];
    expect(task).toMatchObject({
      ...draft,
      ...defaultDeadline(new Date(incoming.date * 1000), "Asia/Tehran"),
      status: "todo",
      card_chat_id: -BigInt(1001),
      card_thread_id: null,
    });
    expect([...h.store.requests.values()][0]).toMatchObject({
      state: "completed",
      requested_by_telegram_id: BigInt(7),
    });
    expect(h.analyze).toHaveBeenCalledTimes(1);
    expect(h.cards()).toHaveLength(1);
    expect(htmlOf(h.cards()[0])).toContain("&lt;کاربر&gt;");
    expect(htmlOf(h.cards()[0])).toContain("&amp;");
    expect(h.cards()[0].payload.reply_markup).toEqual({ inline_keyboard: [] });
    expect(htmlOf(h.cards()[0])).toContain('data="task:done:' + task.id + '"');
    expect(htmlOf(h.cards()[0])).toContain('data="task:delete:' + task.id + '"');
    expect(htmlOf(h.cards()[0])).toContain(strings.markDone);
    expect(htmlOf(h.cards()[0])).toContain(">🗑️</tg-button>");
    expect(h.calls.some((c) => c.method === "createForumTopic")).toBe(false);
    expect(
      h.calls.some(
        (c) => htmlOf(c) === richNotice(strings.created(draft.title, [...h.store.records.values()][0].number)),
      ),
    ).toBe(true);
  });
  it("done/reopen uses explicit states, preserves first completer on duplicate taps, and clears metadata on reopen", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task);
    const completedAt = h.store.records.get(task.id)!.completed_at;
    await h.tap(task, "done", { actorId: 8 });
    expect(h.store.records.get(task.id)).toMatchObject({
      status: "done",
      completed_by_telegram_id: BigInt(7),
      completed_at: completedAt,
    });
    expect(h.edits()).toHaveLength(1);
    expect(h.edits()[0].payload.reply_markup).toEqual({ inline_keyboard: [] });
    expect(htmlOf(h.edits()[0])).toContain('data="task:open:' + task.id + '"');
    expect(htmlOf(h.edits()[0])).toContain('data="task:delete:' + task.id + '"');
    expect(htmlOf(h.edits()[0])).toContain(strings.reopen);
    await h.tap(task, "open");
    await h.tap(task, "open");
    expect(h.store.records.get(task.id)).toMatchObject({
      status: "todo",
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
    expect(h.store.records.get(task.id)).toMatchObject({ status: "done", completed_by_telegram_id: BigInt(8) });
    expect(htmlOf(h.edits().at(-1)!)).toContain(strings.done);
  });
  it("never mutates a task from another group, even with a valid callback ID", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    for (const action of ["done", "open", "show", "retry"]) await h.tap(task, action, { chatId: -2002 });
    expect(h.store.records.get(task.id)!.status).toBe("todo");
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
    expect(
      h.calls.some((c) => htmlOf(c).startsWith(richNotice(strings.creating)) && c.payload.message_thread_id === 12),
    ).toBe(true);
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
    expect(h.calls.some((c) => htmlOf(c) === richNotice(strings.ignored))).toBe(true);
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
    expect(h.store.records.get(task.id)).toMatchObject({ status: "done", card_message_id: null });
    h.state.failEdit = false;
    await h.tap(task);
    const latest = h.store.records.get(task.id)!;
    expect(latest.status).toBe("done");
    expect(latest.card_message_id).not.toBeNull();
    expect(h.calls.filter((c) => c.method === "sendRichMessage" && htmlOf(c).startsWith("<p><b>✅ "))).toHaveLength(1);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("lists only the current group's requested task state and restores a card with Show", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task);
    await h.message("/tasks done");
    const list = h.calls.at(-1)!;
    expect(list.method).toBe("sendRichMessage");
    expect((list.payload.rich_message as { html: string }).html).toContain(strings.completedTasks);
    expect((list.payload.rich_message as { html: string }).html).toContain('data="task:show:' + task.id + '"');
    await h.message("/tasks", { chatId: -2002 });
    expect((h.calls.at(-1)!.payload.rich_message as { html: string }).html).toContain(strings.noTasks);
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
      status: "done",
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
      if (
        method === "sendRichMessage" &&
        (payload as { rich_message?: { html?: string } }).rich_message?.html?.startsWith(richNotice(strings.creating))
      ) {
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
    expect(
      h.calls.filter((c) => c.method === "sendRichMessage" && htmlOf(c).startsWith(richNotice(strings.creating))),
    ).toHaveLength(1);
    expect(htmlOf(h.calls.at(-1)!)).toBe(
      richNotice(strings.created(draft.title, [...h.store.records.values()][0].number)),
    );
    expect(h.calls.at(-1)!.payload.reply_markup).toMatchObject({ inline_keyboard: [] });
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
    expect(h.cards().at(-1)!.payload.message_thread_id).toBe(22);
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
      h.store.records.set(id, { ...sample, id, number: index + 1, title: "ک".repeat(160) });
    }
    for (let index = 1; index <= 10; index++) {
      const { request } = await h.store.reserve({
        workspace_id: workspace.id,
        source_chat_id: -BigInt(1001),
        source_message_id: 100 + index,
        source_thread_id: null,
        requested_by_telegram_id: BigInt(7),
        request_text: "ک".repeat(1000),
        requested_at: new Date(),
        request_timezone: "Asia/Tehran",
      });
      h.store.requests.get(request.id)!.state = "failed";
    }
    await h.message("/tasks");
    const list = h.calls.at(-1)!.payload;
    const html = (list.rich_message as { html: string }).html;
    expect(Buffer.byteLength(html, "utf8")).toBeLessThanOrEqual(32768);
    expect(html).toContain('data="task:show:00000000-0000-0000-0000-000000000019"');
    expect(html.match(/<tg-button /g)).toHaveLength(30);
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
        requested_at: new Date(),
        request_timezone: "Asia/Tehran",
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
