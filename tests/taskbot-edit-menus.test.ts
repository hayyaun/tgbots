import { describe, expect, it, vi } from "vitest";
import { harness, htmlOf } from "./support/taskbot-harness";
import { strings } from "../src/taskbot/strings";
import { TASK_PRIORITIES, TASK_STATUSES } from "../src/taskbot/types";
import { TaskService } from "../src/taskbot/service";
import { BotTaskTelegram } from "../src/taskbot/telegram";

type H = Awaited<ReturnType<typeof harness>>;
type Button = { text: string; callback_data: string; style?: string };
const taskOf = (h: H) => [...h.store.records.values()][0];
const keyboard = (h: H) => (h.edits().at(-1)!.payload.reply_markup as { inline_keyboard: Button[][] }).inline_keyboard;
const pick = (h: H, action: string) =>
  keyboard(h)
    .flat()
    .find((button) => button.callback_data.startsWith("task:" + action + ":"))!.callback_data;
const expectDefault = (h: H) => {
  const task = taskOf(h);
  const terminal = task.status === "done" || task.status === "cancelled";
  expect(keyboard(h)).toEqual([
    [
      {
        text: terminal ? strings.reopen : strings.markDone,
        callback_data: "task:" + (terminal ? "open" : "done") + ":" + task.id,
        style: terminal ? "primary" : "success",
      },
    ],
  ]);
};

describe("TaskouBot inline field editors and native selection keyboards", () => {
  it("shows status and priority edit buttons in the card, with deletion only in the final table cell", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    const card = htmlOf(h.cards()[0]);
    expect(card).toContain('data="task:edit_status:' + task.id + '">✏️</tg-button>');
    expect(card).toContain('data="task:edit_priority:' + task.id + '">✏️</tg-button>');
    expect(card).not.toContain('data="task:delete:');
    expect(card).not.toContain('data="task:done:');
    await h.message("/tasks");
    const html = htmlOf(h.calls.at(-1)!);
    expect(html.match(/<th>(.*?)<\/th>/g)).toEqual(
      [
        strings.taskNumber,
        strings.taskTitle,
        strings.status,
        strings.priority,
        strings.assignee,
        strings.due,
        strings.removeColumn,
      ].map((label) => "<th>" + label + "</th>"),
    );
    expect(html).toContain(
      '<td><tg-button type="callback_data" style="danger" data="task:delete:' + task.id + '">🗑️</tg-button></td></tr>',
    );
    // Follow the actual table action through the existing actor-bound confirmation.
    const raw = /data="(task:delete:[^"]+)"/.exec(html)![1];
    await h.tap(task, "delete", { raw });
    const confirm = h.calls.at(-1)!.payload.reply_markup as { inline_keyboard: Button[][] };
    expect(h.store.records.size).toBe(1);
    await h.tap(task, "delete_confirm", { raw: confirm.inline_keyboard[0][0].callback_data });
    expect(h.store.records.size).toBe(0);
  });
  it.each(TASK_STATUSES)("selects %s, refreshes its text and restores the default keyboard", async (status) => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_status");
    expect(
      keyboard(h)
        .flat()
        .map((b) => b.text),
    ).toEqual([
      ...TASK_STATUSES.map((value) => strings.statusIcons[value] + " " + strings.statusNames[value]),
      strings.cancelEdit,
    ]);
    await h.tap(task, "status_" + status, { raw: pick(h, "status_" + status), actorId: 19 });
    expect(taskOf(h).status).toBe(status);
    expectDefault(h);
    expect(htmlOf(h.edits().at(-1)!)).toContain(strings.statusNames[status]);
    expect(taskOf(h).completed_by_telegram_id).toBe(status === "done" ? BigInt(19) : null);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it.each(TASK_PRIORITIES)(
    "selects existing %s priority without changing task ownership or deadline",
    async (priority) => {
      const h = await harness();
      await h.message();
      const task = taskOf(h);
      const before = { ...task };
      await h.tap(task, "edit_priority");
      expect(
        keyboard(h)
          .flat()
          .map((b) => b.text),
      ).toEqual(
        [...TASK_PRIORITIES]
          .reverse()
          .map((value) => strings.priorityNames[value])
          .concat(strings.cancelEdit),
      );
      await h.tap(task, "priority_" + priority, { raw: pick(h, "priority_" + priority) });
      expect(taskOf(h)).toMatchObject({
        priority,
        assignee_telegram_id: before.assignee_telegram_id,
        due_at: before.due_at,
        status: before.status,
        overdue_reminded_at: before.overdue_reminded_at,
      });
      expectDefault(h);
      expect(htmlOf(h.edits().at(-1)!)).toContain(strings.priorityNames[priority]);
    },
  );
  it.each(["status", "priority"] as const)("cancels a %s edit without changing any task data", async (kind) => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    const before = { ...task };
    await h.tap(task, "edit_" + kind);
    await h.tap(task, "edit_cancel", { raw: pick(h, "edit_cancel") });
    expect(taskOf(h)).toEqual(before);
    expectDefault(h);
  });
  it("restores Reopen after cancelling an editor on a completed task", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "done");
    const completed = taskOf(h).completed_at;
    await h.tap(task, "edit_status");
    await h.tap(task, "edit_cancel", { raw: pick(h, "edit_cancel") });
    expect(taskOf(h).completed_at).toEqual(completed);
    expectDefault(h);
  });
  it("preserves the first completion metadata when selecting Done again", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "done");
    const before = { ...taskOf(h) };
    await h.tap(task, "edit_status");
    await h.tap(task, "status_done", { raw: pick(h, "status_done"), actorId: 19 });
    expect(taskOf(h)).toEqual(before);
    expectDefault(h);
  });
  it("consumes a menu once even with conflicting concurrent choices", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const first = pick(h, "priority_low"),
      second = pick(h, "priority_urgent");
    await Promise.all([h.tap(task, "priority_low", { raw: first }), h.tap(task, "priority_urgent", { raw: second })]);
    expect(taskOf(h).priority).toBe("low");
    expectDefault(h);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.editExpired);
  });
  it("does not consume a valid menu from another group", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const raw = pick(h, "priority_low");
    await h.tap(task, "priority_low", { raw, chatId: -2002 });
    expect(taskOf(h).priority).toBe("high");
    await h.tap(task, "priority_low", { raw });
    expect(taskOf(h).priority).toBe("low");
    expectDefault(h);
  });
  it("rejects an old menu after another editor replaces it", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_status");
    const old = pick(h, "status_done");
    await h.tap(task, "edit_priority");
    const current = pick(h, "priority_urgent");
    await h.tap(task, "status_done", { raw: old });
    expect(taskOf(h).status).toBe("todo");
    await h.tap(task, "priority_urgent", { raw: current });
    expect(taskOf(h).priority).toBe("urgent");
    expectDefault(h);
  });
  it("rejects the wrong picker kind without invalidating its valid choices", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_status");
    const raw = pick(h, "status_done");
    await h.tap(task, "priority_low", { raw: raw.replace("status_done", "priority_low") });
    expect(taskOf(h).priority).toBe("high");
    await h.tap(task, "status_done", { raw });
    expect(taskOf(h).status).toBe("done");
    expectDefault(h);
  });
  it("invalidates choices when another normal field/status action refreshes the card", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const old = pick(h, "priority_low");
    await h.tap(task, "done");
    await h.tap(task, "priority_low", { raw: old });
    expect(taskOf(h)).toMatchObject({ status: "done", priority: "high" });
    expectDefault(h);
  });
  it("expires a menu and restores its default keyboard without a mutation", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const raw = pick(h, "priority_low");
    const before = { ...taskOf(h) };
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
    try {
      await h.tap(task, "priority_low", { raw });
    } finally {
      clock.mockRestore();
    }
    expect(taskOf(h)).toEqual(before);
    expectDefault(h);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.editExpired);
  });
  it("cannot apply an old choice after the task was deleted", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const raw = pick(h, "priority_low");
    await h.service.remove(task.id, [...h.store.workspaces.values()][0]);
    await h.tap(task, "priority_low", { raw });
    expect(h.store.records.size).toBe(0);
  });
  it("restores editor state safely after a failed Telegram edit", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    h.state.failEdit = true;
    await h.tap(task, "edit_priority");
    expect(taskOf(h)).toMatchObject({ priority: "high", card_message_id: null });
    h.state.failEdit = false;
    await h.tap(task, "edit_priority");
    await h.tap(task, "priority_low", { raw: pick(h, "priority_low") });
    expect(taskOf(h).priority).toBe("low");
    expectDefault(h);
  });
  it("opens a fresh canonical editor when a user taps an old copied card", async () => {
    const h = await harness();
    await h.message();
    const old = { ...taskOf(h) };
    await h.service.show(old.id, [...h.store.workspaces.values()][0]);
    const previous = taskOf(h).card_message_id;
    await h.tap(old, "edit_status");
    expect(taskOf(h).card_message_id).not.toBe(previous);
    expect(h.edits().at(-1)!.payload.message_id).toBe(taskOf(h).card_message_id);
    await h.tap(old, "status_blocked", { raw: pick(h, "status_blocked"), messageId: 999999 });
    expect(taskOf(h).status).toBe("blocked");
    expect(h.edits().at(-1)!.payload.message_id).toBe(taskOf(h).card_message_id);
    expectDefault(h);
  });
  it("does not revive menu tokens after a process restart", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    await h.tap(task, "edit_priority");
    const token = pick(h, "priority_low").split(":")[2];
    const restarted = new TaskService(h.store, new BotTaskTelegram(h.bot), h.analyze);
    expect(
      await restarted.selectEditMenu(
        token,
        [...h.store.workspaces.values()][0],
        { kind: "priority", value: "low" },
        BigInt(7),
      ),
    ).toBe("expired");
    expect(taskOf(h).priority).toBe("high");
  });
  it("keeps every menu callback within 64 UTF-8 bytes and acknowledges before the first card edit", async () => {
    const h = await harness();
    await h.message();
    const task = taskOf(h);
    for (const kind of ["status", "priority"]) {
      const start = h.calls.length;
      await h.tap(task, "edit_" + kind);
      expect(h.calls[start].method).toBe("answerCallbackQuery");
      for (const button of keyboard(h).flat())
        expect(Buffer.byteLength(button.callback_data, "utf8")).toBeLessThanOrEqual(64);
    }
  });
});
