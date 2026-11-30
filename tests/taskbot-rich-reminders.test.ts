import { describe, expect, it, vi } from "vitest";
import { harness, htmlOf } from "./support/taskbot-harness";
import { defaultDeadline } from "../src/taskbot/dates";
import { TaskAnalysisError } from "../src/taskbot/ai";
import { TaskWorker } from "../src/taskbot/service";
import { strings } from "../src/taskbot/strings";
import { TASK_STATUSES } from "../src/taskbot/types";

type H = Awaited<ReturnType<typeof harness>>;
const taskOf = (h: H) => [...h.store.records.values()][0];
const reminders = (h: H) =>
  h.calls.filter((c) => c.method === "sendRichMessage" && htmlOf(c).includes("چرا انجامم ندادی"));
function promptOf(h: H) {
  const call = h.calls.filter((c) => (c.payload.reply_markup as { force_reply?: boolean })?.force_reply).at(-1)!;
  return { call, id: 1001 + h.calls.indexOf(call) };
}
async function respond(
  h: H,
  text: string,
  options: { actor?: number; thread?: number; chatId?: number; promptId?: number } = {},
) {
  const prompt = promptOf(h);
  await h.message(text, {
    thread: options.thread,
    chatId: options.chatId,
    extra: {
      from: { id: options.actor ?? 7, is_bot: false, first_name: "User" },
      reply_to_message: {
        message_id: options.promptId ?? prompt.id,
        date: 1,
        from: { id: 42, is_bot: true, first_name: "TaskouBot" },
        chat: { id: options.chatId ?? -1001, type: "supergroup", title: "Group" },
      },
    },
  });
}
async function overdue(h: H) {
  await h.message();
  const task = taskOf(h);
  const workspace = [...h.store.workspaces.values()][0];
  await h.service.assign(task.id, workspace, { assignee_telegram_id: BigInt(19), assignee_name: "<Alice & Co>" });
  await h.service.setDeadline(task.id, workspace, { due_at: new Date(Date.now() - 1000), due_has_time: true });
  return { task, workspace };
}

describe("Compact rich cards and deadline replies", () => {
  it("keeps field controls inside rich HTML and Done in its native keyboard", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    const card = h.cards()[0];
    const html = htmlOf(card);
    expect(card.payload).toMatchObject({
      rich_message: { is_rtl: true },
      reply_markup: {
        inline_keyboard: [[{ text: strings.markDone, callback_data: "task:done:" + task.id, style: "success" }]],
      },
    });
    expect(html).not.toContain("task:delete:");
    expect(html).toContain('data="task:edit_status:' + task.id + '"');
    expect(html).toContain('data="task:edit_priority:' + task.id + '"');
    expect(html).toContain('data="task:claim:' + task.id + '">➕</tg-button>');
    expect(html).toContain('data="task:due:' + task.id + '">✏️</tg-button>');
    for (const action of ["cancelled", "blocked", "in_progress"])
      expect(html).not.toContain('data="task:' + action + ":");
    expect(html).toContain("&lt;کاربر&gt;");
    await h.tap(task);
    expect(h.edits().at(-1)!.payload).not.toHaveProperty("text");
    expect(h.edits().at(-1)!.payload.reply_markup).toMatchObject({
      inline_keyboard: [[{ text: strings.reopen, callback_data: "task:open:" + task.id, style: "primary" }]],
    });
  });
  it("uses the approved image-free field table with left-side emoji controls", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    const card = htmlOf(h.cards()[0]);
    expect(card).toMatch(/^<p><b>⏳ #1 /);
    expect(card).not.toContain("📋");
    expect(card).not.toContain("<img");
    expect(h.cards()[0].payload.rich_message).not.toHaveProperty("media");
    expect(card).toContain("<table bordered compact>");
    const rows = [...card.matchAll(/<tr>(.*?)<\/tr>/g)].map((match) => match[1]);
    expect(rows).toHaveLength(4);
    for (const [index, label] of [strings.status, strings.priority, strings.assignee, strings.due].entries()) {
      expect(rows[index].startsWith('<td align="right"><b>' + label + '</b></td><td align="right">')).toBe(true);
      expect(rows[index].match(/<td /g)).toHaveLength(3);
      expect(rows[index]).toMatch(/<td align="left"><tg-button .*<\/tg-button><\/td>$/);
    }
    for (const [index, action] of ["edit_status", "edit_priority", "claim", "due"].entries())
      expect(rows[index]).toContain('data="task:' + action + ":" + task.id + '"');
    expect(htmlOf(h.cards()[0])).toContain('data="task:due:' + task.id + '">✏️</tg-button>');
    expect(htmlOf(h.cards()[0])).toContain('data="task:claim:' + task.id + '">➕</tg-button>');
    await h.tap(task, "claim");
    expect(htmlOf(h.edits().at(-1)!)).toContain('data="task:release:' + task.id + '">➖</tg-button>');
    await h.tap(task, "release");
    expect(taskOf(h).assignee_telegram_id).toBeNull();
    expect(htmlOf(h.edits().at(-1)!)).toContain('data="task:claim:' + task.id + '">➕</tg-button>');
    await h.message("/tasks all");
    expect(htmlOf(h.calls.at(-1)!)).not.toContain("<p>📋</p>");
    expect(htmlOf(h.calls.at(-1)!)).toContain("<table bordered striped compact>");
    expect(h.calls.filter((c) => c.method === "sendMessage").every((c) => !htmlOf(c).startsWith("📋"))).toBe(true);
  });
  it("uses native keyboard controls on small notices and clears them on completion", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    const request = h.store.requests.get(task.request_id)!;
    const pending = h.calls.find((c) => c.method === "sendMessage" && c.payload.text === strings.creating)!;
    expect(pending.payload).not.toHaveProperty("rich_message");
    expect(pending.payload).not.toHaveProperty("parse_mode");
    expect(pending.payload.reply_markup).toMatchObject({
      inline_keyboard: [[{ text: strings.retry, callback_data: "task:retry:" + request.id }]],
    });
    const completed = h.calls.find(
      (c) => c.method === "editMessageText" && c.payload.text === strings.created(task.title, task.number),
    )!;
    expect(completed.payload.reply_markup).toEqual({ inline_keyboard: [] });
    expect(completed.payload).not.toHaveProperty("parse_mode");
    expect(completed.payload.text).toContain("<کاربر>"); // Plain text must keep user-provided angle brackets literal.
  });
  it("uses a native keyboard card link on a small overdue reminder", async () => {
    const h = await harness();
    const { task } = await overdue(h);
    await h.service.remind(task.id);
    const sent = reminders(h)[0];
    expect(htmlOf(sent)).not.toContain("<tg-button");
    expect(sent.payload.reply_markup).toMatchObject({
      inline_keyboard: [[{ text: strings.showCard, callback_data: "task:show:" + task.id }]],
    });
  });
  it("opens a selective reply prompt in the card's topic and applies its date", async () => {
    const h = await harness();
    await h.message(undefined, { forum: true, thread: 12 });
    const task = taskOf(h);
    await h.tap(task, "due");
    expect(promptOf(h).call.payload).toMatchObject({
      message_thread_id: 99,
      reply_markup: { force_reply: true, selective: true },
    });
    expect(htmlOf(promptOf(h).call)).toContain("tg://user?id=7");
    await respond(h, "۱۴۰۵/۰۹/۱۵ ۱۸:۰۰", { thread: 99 });
    expect(h.store.records.get(task.id)).toMatchObject({
      due_at: new Date("2026-12-06T14:30:00Z"),
      due_has_time: true,
    });
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it.each(["actor", "topic", "chat"])("does not let another %s consume a deadline reply", async (scope) => {
    const h = await harness();
    await h.message(undefined, { forum: true, thread: 12 });
    const task = taskOf(h);
    const before = h.store.records.get(task.id)!.due_at;
    await h.tap(task, "due");
    await respond(h, "2026-12-06", {
      actor: scope === "actor" ? 8 : 7,
      thread: scope === "topic" ? 12 : 99,
      chatId: scope === "chat" ? -2002 : -1001,
    });
    expect(h.store.records.get(task.id)!.due_at).toEqual(before);
    await respond(h, "2026-12-06", { thread: 99 });
    expect(h.store.records.get(task.id)!.due_at).toEqual(new Date("2026-12-06T20:29:59.999Z"));
  });
  it("leaves unrelated chat messages alone and re-prompts invalid dates", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    const before = h.store.records.get(task.id)!.due_at;
    await h.message("2026-12-06");
    expect(h.store.records.get(task.id)!.due_at).toEqual(before);
    await respond(h, "2026-02-30");
    expect(h.store.records.get(task.id)!.due_at).toEqual(before);
    expect(htmlOf(promptOf(h).call)).toContain(strings.invalidDue);
    await respond(h, "2026-12-06 18:00");
    expect(h.store.records.get(task.id)!.due_at).toEqual(new Date("2026-12-06T14:30:00Z"));
  });
  it.each(["بیخیال", "/cancel"])("cancels with %s without changing the deadline", async (text) => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    const before = task.due_at;
    await respond(h, text);
    expect(h.store.records.get(task.id)!.due_at).toEqual(before);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.promptCancelled);
  });
  it("clears a deadline explicitly without replacing it with the creation default", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    await respond(h, "پاک");
    expect(h.store.records.get(task.id)).toMatchObject({ due_at: null, due_has_time: false });
  });
  it("expires prompts and ignores replay after a successful response", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    const old = promptOf(h).id;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
    try {
      await respond(h, "2026-12-06", { promptId: old });
    } finally {
      clock.mockRestore();
    }
    expect(h.calls.at(-1)!.payload.text).toBe(strings.promptExpired);
    await h.tap(task, "due");
    const current = promptOf(h).id;
    await respond(h, "2026-12-06", { promptId: current });
    await respond(h, "2027-01-01", { promptId: current });
    expect(h.store.records.get(task.id)!.due_at).toEqual(new Date("2026-12-06T20:29:59.999Z"));
  });
  it("serializes duplicate replies so a second message cannot overwrite an in-flight answer", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    const id = promptOf(h).id;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = vi.fn();
    h.bot.api.config.use(async (previous, method, payload, signal) => {
      if (
        method === "editMessageText" &&
        (payload as { rich_message?: { html?: string } }).rich_message?.html?.startsWith("<p><b>")
      ) {
        entered();
        await gate;
      }
      return previous(method, payload, signal);
    });
    const first = respond(h, "2026-12-06", { promptId: id });
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    await respond(h, "2027-01-01", { promptId: id });
    release();
    await first;
    expect(h.store.records.get(task.id)!.due_at).toEqual(new Date("2026-12-06T20:29:59.999Z"));
    expect(entered).toHaveBeenCalledOnce();
  });
  it("does not mutate a removed task from a pending prompt", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "due");
    await h.service.remove(task.id, [...h.store.workspaces.values()][0]);
    await respond(h, "2026-12-06");
    expect(h.store.records.size).toBe(0);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.unavailable);
  });
});

describe("Reply-based ownership and default deadlines", () => {
  it("assigns /task to the replied-to person before queued analysis and preserves the identity on retry", async () => {
    let attempt = 0;
    const h = await harness(async () => {
      if (++attempt === 1) throw new TaskAnalysisError("AI_UNAVAILABLE");
      return {
        kind: "task",
        task: { title: "Task", description: "Description", priority: "normal", due_at: null, due_has_time: false },
      };
    });
    await h.message("/task کارو بساز", {
      date: 1796076000,
      extra: {
        reply_to_message: {
          message_id: 90,
          date: 1,
          text: "source",
          from: { id: 19, is_bot: false, first_name: "<Alice>" },
        },
      },
    });
    const request = [...h.store.requests.values()][0];
    expect(request).toMatchObject({ initial_assignee_telegram_id: BigInt(19), initial_assignee_name: "<Alice>" });
    await h.store.setTimezone(request.workspace_id, "UTC");
    await h.store.retry(request.id, request.workspace_id, new Date());
    await h.worker.kick();
    await h.worker.idle();
    expect(taskOf(h)).toMatchObject({
      assignee_telegram_id: BigInt(19),
      assignee_name: "<Alice>",
      ...defaultDeadline(new Date(1796076000000), "Asia/Tehran"),
    });
    expect(htmlOf(h.cards()[0])).toContain("&lt;Alice&gt;");
  });
  it.each(["bot", "anonymous"])("does not assign a replied-to %s identity", async (kind) => {
    const h = await harness();
    await h.message("/task بساز", {
      extra: {
        reply_to_message: {
          message_id: 90,
          from: { id: 19, is_bot: kind === "bot", first_name: "Name" },
          ...(kind === "anonymous" ? { sender_chat: { id: -1001 } } : {}),
        },
      },
    });
    expect(taskOf(h).assignee_telegram_id).toBeNull();
  });
  it("preserves explicit AI deadlines instead of applying seven days", async () => {
    const due = new Date("2027-01-01T12:00:00Z");
    const h = await harness(async () => ({
      kind: "task",
      task: { title: "T", description: "D", priority: "normal", due_at: due, due_has_time: true },
    }));
    await h.message();
    expect(taskOf(h).due_at).toEqual(due);
  });
  it.each(["Asia/Tehran", "America/New_York", "Pacific/Kiritimati"])(
    "defaults to the end of the seventh local day in %s",
    (timezone) => {
      const start = new Date("2026-03-04T23:30:00Z");
      const due = defaultDeadline(start, timezone);
      const format = (date: Date) =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23",
        }).format(date);
      expect(format(due.due_at!)).toMatch(/23:59:59$/);
      expect(due.due_has_time).toBe(false);
      const expected: Record<string, string> = {
        "Asia/Tehran": "2026-03-12T20:29:59.999Z",
        "America/New_York": "2026-03-12T03:59:59.999Z",
        "Pacific/Kiritimati": "2026-03-12T09:59:59.999Z",
      };
      expect(due.due_at!.toISOString()).toBe(expected[timezone]);
    },
  );
});

describe("Durable overdue reminders", () => {
  it.each(TASK_STATUSES)("handles overdue %s tasks according to lifecycle status", async (status) => {
    const h = await harness();
    const { task, workspace } = await overdue(h);
    await h.service.setStatus(task.id, workspace, status, BigInt(7));
    await h.worker.kick();
    await h.worker.idle();
    expect(reminders(h)).toHaveLength(status === "done" || status === "cancelled" ? 0 : 1);
  });
  it("tags the current assignee once, escapes content, and survives worker recreation", async () => {
    const h = await harness();
    const { task } = await overdue(h);
    await Promise.all([h.worker.kick(), h.worker.kick(), h.service.remind(task.id)]);
    await h.worker.idle();
    expect(reminders(h)).toHaveLength(1);
    expect(htmlOf(reminders(h)[0])).toContain('href="tg://user?id=19"');
    expect(htmlOf(reminders(h)[0])).toContain("&lt;Alice &amp; Co&gt;");
    expect(htmlOf(reminders(h)[0])).toContain("😢");
    expect(h.store.records.get(task.id)!.overdue_reminded_at).toBeInstanceOf(Date);
    const restarted = new TaskWorker(h.service);
    await restarted.kick();
    await restarted.idle();
    await restarted.stop();
    expect(reminders(h)).toHaveLength(1);
  });
  it.each(["unassigned", "future", "no deadline"])("does not send a reminder for %s tasks", async (mode) => {
    const h = await harness();
    const { task, workspace } = await overdue(h);
    if (mode === "unassigned")
      await h.service.assign(task.id, workspace, { assignee_telegram_id: null, assignee_name: null });
    else
      await h.service.setDeadline(task.id, workspace, {
        due_at: mode === "future" ? new Date(Date.now() + 86400000) : null,
        due_has_time: false,
      });
    await h.worker.kick();
    await h.worker.idle();
    expect(reminders(h)).toHaveLength(0);
  });
  it("retries a failed send after its lease, without a hot retry loop", async () => {
    const h = await harness();
    const { task } = await overdue(h);
    h.state.failReminder = true;
    await h.worker.kick();
    await h.worker.idle();
    const count = reminders(h).length;
    expect(count).toBe(1);
    expect(h.store.records.get(task.id)!.overdue_reminded_at).toBeNull();
    h.state.failReminder = false;
    await h.worker.kick();
    await h.worker.idle();
    expect(reminders(h)).toHaveLength(count);
    const lease = h.store.records.get(task.id)!.overdue_reminder_lease_until!;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(lease.getTime() + 1);
      await h.service.remind(task.id);
    } finally {
      vi.useRealTimers();
    }
    expect(reminders(h)).toHaveLength(2);
    expect(h.store.records.get(task.id)!.overdue_reminded_at).toBeInstanceOf(Date);
  });
  it("uses a changed assignee, and a new deadline re-enables exactly one reminder", async () => {
    const h = await harness();
    const { task, workspace } = await overdue(h);
    await h.service.assign(task.id, workspace, { assignee_telegram_id: BigInt(23), assignee_name: "Bob" });
    await h.service.remind(task.id);
    expect(htmlOf(reminders(h)[0])).toContain("tg://user?id=23");
    await h.service.assign(task.id, workspace, { assignee_telegram_id: BigInt(24), assignee_name: "Carol" });
    await h.service.remind(task.id);
    expect(reminders(h)).toHaveLength(1);
    await h.service.setDeadline(task.id, workspace, { due_at: new Date(Date.now() - 30000), due_has_time: true });
    await h.service.remind(task.id);
    await h.service.remind(task.id);
    expect(reminders(h)).toHaveLength(2);
    expect(htmlOf(reminders(h)[1])).toContain("tg://user?id=24");
  });
  it("routes a forum reminder to Tasks and replies to its current canonical card", async () => {
    const h = await harness();
    await h.message(undefined, { forum: true, thread: 12 });
    const task = taskOf(h);
    const workspace = [...h.store.workspaces.values()][0];
    await h.service.assign(task.id, workspace, { assignee_telegram_id: BigInt(19), assignee_name: "Alice" });
    await h.service.setDeadline(task.id, workspace, { due_at: new Date(0), due_has_time: true });
    await h.service.remind(task.id);
    expect(reminders(h)[0].payload).toMatchObject({
      chat_id: "-1001",
      message_thread_id: 99,
      reply_parameters: {
        message_id: h.store.records.get(task.id)!.card_message_id,
        allow_sending_without_reply: true,
      },
    });
  });
  it("does not remind a deleted task or run after worker stop", async () => {
    const h = await harness();
    const { task, workspace } = await overdue(h);
    await h.service.remove(task.id, workspace);
    await h.service.remind(task.id);
    await h.worker.stop();
    await h.worker.kick();
    expect(reminders(h)).toHaveLength(0);
  });
});
