import { describe, expect, it, vi } from "vitest";
import { harness, draft, htmlOf } from "./support/taskbot-harness";
import { TaskAnalysisError } from "../src/taskbot/ai";
import { renderRichTaskList, renderTaskCard, richNotice, taskKeyboard } from "../src/taskbot/cards";
import { TASK_STATUSES } from "../src/taskbot/types";
import { strings } from "../src/taskbot/strings";

type Harness = Awaited<ReturnType<typeof harness>>;
function html(h: Harness) {
  const call = h.calls.filter((c) => c.method === "sendRichMessage").at(-1)!;
  return (call.payload.rich_message as { html: string; is_rtl: boolean }).html;
}
function confirmation(h: Harness) {
  const call = h.calls
    .filter(
      (c) =>
        c.method === "sendMessage" &&
        c.payload.text === strings.deleteQuestion([...h.store.records.values()][0].number),
    )
    .at(-1)!;
  const keyboard = call.payload.reply_markup as { inline_keyboard: { callback_data: string }[][] };
  expect(keyboard.inline_keyboard[0]).toHaveLength(2);
  expect(call.payload).not.toHaveProperty("rich_message");
  return { data: keyboard.inline_keyboard[0][0].callback_data, messageId: 1001 + h.calls.indexOf(call) };
}

describe("TaskouBot numbered tasks and assignment", () => {
  it("allocates concurrent numbers once per request and independently per group", async () => {
    const h = await harness();
    await Promise.all([h.message(undefined, { id: 1 }), h.message(undefined, { id: 2 })]);
    await h.message(undefined, { id: 1 });
    await h.message(undefined, { id: 1, chatId: -2002 });
    expect(
      [...h.store.records.values()]
        .filter((t) => t.card_chat_id === -BigInt(1001))
        .map((t) => t.number)
        .sort(),
    ).toEqual([1, 2]);
    expect([...h.store.records.values()].find((t) => t.card_chat_id === -BigInt(2002))!.number).toBe(1);
    expect(h.analyze).toHaveBeenCalledTimes(3);
    await h.message("/task #۲");
    expect(htmlOf(h.calls.at(-1)!)).toContain("#2");
  });
  it("does not automatically assign the creator and serializes competing self-claims", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    expect(task.assignee_telegram_id).toBeNull();
    await Promise.all([h.tap(task, "claim", { actorId: 7 }), h.tap(task, "claim", { actorId: 8 })]);
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBe(BigInt(7));
    expect(h.calls.some((c) => c.payload.text === strings.alreadyAssigned)).toBe(true);
    await h.tap(task, "release");
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBeNull();
  });
  it("assigns a replied-to user by Telegram ID and escapes their display name", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.message("/assign #۱", {
      extra: {
        reply_to_message: {
          message_id: 90,
          date: 1,
          chat: { id: -1001, type: "supergroup", title: "Test" },
          from: { id: 19, is_bot: false, first_name: "<Alice & Co>", username: "alice" },
          text: "Hello",
        },
      },
    });
    expect(h.store.records.get(task.id)).toMatchObject({
      assignee_telegram_id: BigInt(19),
      assignee_name: "<Alice & Co>",
    });
    expect(htmlOf(h.edits().at(-1)!)).toContain('href="tg://user?id=19"');
    expect(htmlOf(h.edits().at(-1)!)).toContain("&lt;Alice &amp; Co&gt;");
    await h.message("/unassign 1");
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBeNull();
  });
  it("accepts a Telegram identity mention but does not guess an unknown username", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.message("/assign 1 @unknown");
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBeNull();
    expect(h.calls.at(-1)!.payload.text).toBe(strings.invalidAssignee);
    await h.message("/assign 1 Alice", {
      extra: {
        entities: [
          { type: "bot_command", offset: 0, length: 7 },
          { type: "text_mention", offset: 10, length: 5, user: { id: 21, is_bot: false, first_name: "Alice" } },
        ],
      },
    });
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBe(BigInt(21));
  });
  it("does not assign fake anonymous-admin or bot identities", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.message("/assign 1", {
      extra: {
        sender_chat: { id: -1001, type: "supergroup", title: "Group" },
        from: { id: 1087968824, is_bot: true, first_name: "Group" },
      },
    });
    expect(h.store.records.get(task.id)!.assignee_telegram_id).toBeNull();
    expect(h.calls.at(-1)!.payload.text).toBe(strings.invalidAssignee);
  });
  it("scopes the same short number to its own group for assignments and deadlines", async () => {
    const h = await harness();
    await h.message();
    const first = [...h.store.records.values()][0];
    await h.message(undefined, { chatId: -2002 });
    await h.message("/assign 1", { chatId: -2002 });
    await h.message("/due 1 2026-12-06", { chatId: -2002 });
    expect(h.store.records.get(first.id)).toMatchObject({ assignee_telegram_id: null, due_at: expect.any(Date) });
    const other = [...h.store.records.values()].find((t) => t.id !== first.id)!;
    expect(other.assignee_telegram_id).toBe(BigInt(7));
    expect(other.due_at).not.toBeNull();
  });
});

describe("TaskouBot lifecycle transitions", () => {
  const pairs = TASK_STATUSES.flatMap((from) => TASK_STATUSES.map((to) => [from, to] as const));
  it.each(pairs)("%s → %s preserves metadata rules and updates the card", async (from, to) => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    const workspace = [...h.store.workspaces.values()][0];
    await h.service.setStatus(task.id, workspace, from, BigInt(7));
    const before = { ...h.store.records.get(task.id)! };
    await h.tap(task, to === "todo" ? "open" : to, { actorId: 8 });
    const current = h.store.records.get(task.id)!;
    expect(current.status).toBe(to);
    if (to === "done")
      expect(current).toMatchObject({
        completed_by_telegram_id: BigInt(from === "done" ? 7 : 8),
        completed_at: expect.any(Date),
      });
    else expect(current).toMatchObject({ completed_by_telegram_id: null, completed_at: null });
    if (from === to) expect(current.completed_at).toEqual(before.completed_at);
    expect(htmlOf(h.edits().at(-1) ?? h.cards()[0])).toContain(strings.statusNames[to]);
  });
  it("keeps deletion off cards and every inline/native callback within Telegram's 64-byte limit", async () => {
    expect(TASK_STATUSES).toEqual(["todo", "in_progress", "blocked", "done", "cancelled"]);
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    for (const status of TASK_STATUSES) {
      const content = renderTaskCard({ ...task, status });
      expect(content).not.toContain('data="task:delete:');
      const keyboard = taskKeyboard({ ...task, status }).inline_keyboard;
      expect(keyboard).toHaveLength(1);
      expect(keyboard[0]).toHaveLength(1);
      expect(keyboard[0][0].text).toBe(status === "done" || status === "cancelled" ? strings.reopen : strings.markDone);
      for (const row of keyboard)
        for (const button of row)
          if ("callback_data" in button) expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
      expect(content).toContain('data="task:claim:' + task.id + '">➕</tg-button>');
      expect(content).toContain('data="task:due:' + task.id + '">✏️</tg-button>');
      for (const removed of ["in_progress", "blocked", "cancelled"])
        expect(content).not.toContain('data="task:' + removed + ":");
      for (const match of content.matchAll(/data="([^"]+)"/g))
        expect(Buffer.byteLength(match[1])).toBeLessThanOrEqual(64);
    }
  });
  it("supports Persian status commands and excludes cancelled tasks from the default list", async () => {
    const h = await harness();
    await h.message();
    await h.message();
    await h.message("/status 1 لغو");
    await h.message("/status 2 شروع");
    await h.message("/tasks");
    expect(html(h)).not.toContain(
      'data="task:show:' + [...h.store.records.values()].find((t) => t.number === 1)!.id + '"',
    );
    expect(html(h)).toContain(strings.statusNames.in_progress);
    await h.message("/tasks cancelled");
    expect(html(h)).toContain(strings.statusNames.cancelled);
    await h.message("/status 1 باز");
    expect([...h.store.records.values()].find((t) => t.number === 1)!.status).toBe("todo");
  });
});

describe("TaskouBot deadlines and rich lists", () => {
  it("edits/clears deadlines and preserves the original value on invalid input", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.message("/due ۱ ۱۴۰۵/۰۹/۱۵ ۱۸:۰۰");
    expect(h.store.records.get(task.id)).toMatchObject({
      due_at: new Date("2026-12-06T14:30:00Z"),
      due_has_time: true,
    });
    await h.message("/due 1 2026-02-29");
    expect(h.store.records.get(task.id)!.due_at?.toISOString()).toBe("2026-12-06T14:30:00.000Z");
    expect(h.calls.at(-1)!.payload.text).toBe(strings.invalidDue);
    await h.message("/due 1 clear");
    expect(h.store.records.get(task.id)).toMatchObject({ due_at: null, due_has_time: false });
  });
  it("requires an administrator to change timezone and snapshots the request's original time/zone", async () => {
    const h = await harness();
    h.state.admin = false;
    await h.message("/timezone UTC");
    expect([...h.store.workspaces.values()][0].timezone).toBe("Asia/Tehran");
    h.state.admin = true;
    await h.message("/timezone Mars/Olympus");
    expect(h.calls.at(-1)!.payload.text).toBe(strings.timezoneHelp);
    await h.message("/timezone UTC");
    await h.message(undefined, { date: 1796032800 });
    const request = [...h.store.requests.values()][0];
    expect(request.request_timezone).toBe("UTC");
    expect(request.requested_at).toEqual(new Date(1796032800 * 1000));
    expect(h.analyze.mock.calls[0][2]).toEqual({ requestedAt: request.requested_at, timezone: "UTC" });
  });
  it("asks for clarification without creating a guessed deadline or repeatedly charging on Retry", async () => {
    const h = await harness(async () => {
      throw new TaskAnalysisError("DUE_CLARIFICATION");
    });
    await h.message();
    const request = [...h.store.requests.values()][0];
    expect(request).toMatchObject({ state: "ignored", error_code: "DUE_CLARIFICATION" });
    expect(h.store.records.size).toBe(0);
    expect(htmlOf(h.calls.at(-1)!)).toBe(strings.unclearDue);
    expect(await h.store.retry(request.id, request.workspace_id, new Date())).toBe(false);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("renders actual rich HTML with RTL, escaped task content, actionable task numbers and correct topic", async () => {
    const h = await harness();
    await h.message(undefined, { forum: true, thread: 12 });
    await h.message("/tasks", { forum: true, thread: 12 });
    const call = h.calls.at(-1)!;
    expect(call.method).toBe("sendRichMessage");
    expect(call.payload).toMatchObject({ message_thread_id: 12, rich_message: { is_rtl: true } });
    expect(html(h)).toContain("<table bordered striped compact>");
    expect(html(h).match(/<th>/g)).toHaveLength(7);
    expect(html(h).match(/<td>/g)).toHaveLength(7);
    expect(html(h).match(/<tr>/g)).toHaveLength(2);
    for (const header of [
      strings.taskNumber,
      strings.taskTitle,
      strings.status,
      strings.priority,
      strings.assignee,
      strings.due,
      strings.removeColumn,
    ])
      expect(html(h)).toContain("<th>" + header + "</th>");
    expect(html(h)).toContain("&lt;کاربر&gt;");
    expect(html(h)).toContain('type="callback_data"');
    expect(html(h)).toContain("#1");
  });
  it("filters mine/overdue/status together without mixing completed or cancelled tasks", async () => {
    const h = await harness();
    for (let i = 0; i < 3; i++) await h.message();
    await h.message("/assign 1");
    await h.message("/assign 2");
    await h.message("/due 1 2020-01-01");
    await h.message("/due 2 2020-01-01");
    await h.message("/due 3 2020-01-01");
    await h.message("/status 2 انجام");
    await h.message("/status 3 لغو");
    await h.message("/tasks mine overdue");
    const tasks = [...h.store.records.values()];
    expect(html(h)).toContain('data="task:show:' + tasks[0].id + '"');
    for (const task of tasks.slice(1)) expect(html(h)).not.toContain('data="task:show:' + task.id + '"');
    await h.message("/tasks done mine");
    expect(html(h)).toContain('data="task:show:' + tasks[1].id + '"');
  });
});

describe("TaskouBot permanent removal", () => {
  it("requires an actor-bound confirmation, deletes the task/card and prevents resurrection", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task, "delete");
    const confirm = confirmation(h);
    expect(h.store.records.size).toBe(1);
    await h.tap(task, "delete_confirm", { raw: confirm.data, actorId: 8 });
    expect(h.store.records.size).toBe(1);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.deletionOwnerOnly);
    await h.tap(task, "delete_confirm", { raw: confirm.data, messageId: 7654321 });
    expect(h.store.records.size).toBe(0);
    const request = h.store.requests.get(task.request_id)!;
    expect(request).toMatchObject({
      state: "ignored",
      error_code: "TASK_DELETED",
      lease_until: null,
      request_text: "",
    });
    expect(h.calls.some((c) => c.method === "deleteMessage" && c.payload.message_id === task.card_message_id)).toBe(
      true,
    );
    expect(h.calls.at(-1)!.payload.message_id).toBe(confirm.messageId); // Never edit a forged callback-origin message.
    await h.worker.kick();
    await h.worker.idle();
    await h.tap(task, "retry", { raw: "task:retry:" + request.id });
    expect(h.store.records.size).toBe(0);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
  it("rejects confirmation in another group without invalidating the owner's request", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task, "delete");
    const confirm = confirmation(h);
    await h.tap(task, "delete_confirm", { raw: confirm.data, chatId: -2002 });
    expect(h.store.records.size).toBe(1);
    await h.tap(task, "delete_confirm", { raw: confirm.data });
    expect(h.store.records.size).toBe(0);
  });
  it("cancels or expires confirmation without deleting anything", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    await h.tap(task, "delete");
    let confirm = confirmation(h);
    await h.tap(task, "delete_cancel", { raw: confirm.data.replace("delete_confirm", "delete_cancel") });
    expect(h.store.records.size).toBe(1);
    await h.tap(task, "delete");
    confirm = confirmation(h);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 301000);
    try {
      await h.tap(task, "delete_confirm", { raw: confirm.data });
    } finally {
      clock.mockRestore();
    }
    expect(h.store.records.size).toBe(1);
    expect(h.calls.at(-1)!.payload.text).toBe(strings.deletionExpired);
  });
  it("uses the approved deleted notice when Telegram refuses to remove an old card", async () => {
    const h = await harness();
    await h.message();
    const task = [...h.store.records.values()][0];
    h.state.failDelete = true;
    await h.tap(task, "delete");
    const confirm = confirmation(h);
    await h.tap(task, "delete_confirm", { raw: confirm.data });
    expect(h.store.records.size).toBe(0);
    expect(h.calls).toContainEqual(
      expect.objectContaining({
        method: "editMessageText",
        payload: expect.objectContaining({
          message_id: task.card_message_id,
          rich_message: { html: richNotice(strings.deleted), is_rtl: true },
          reply_markup: { inline_keyboard: [] },
        }),
      }),
    );
  });
  it("also cancels a failed-delivery draft's request, so an old retry cannot recreate it", async () => {
    const h = await harness();
    h.state.failSend = true;
    await h.message();
    const task = [...h.store.records.values()][0];
    expect(h.store.requests.get(task.request_id)!.state).toBe("failed");
    await h.tap(task, "delete");
    const confirm = confirmation(h);
    await h.tap(task, "delete_confirm", { raw: confirm.data });
    h.state.failSend = false;
    await h.tap(task, "retry", { raw: "task:retry:" + task.request_id });
    expect(h.store.records.size).toBe(0);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });
});

describe("TaskouBot recovery invariants", () => {
  it("keeps the original request timezone across retries after an admin changes the workspace timezone", async () => {
    let attempts = 0;
    const h = await harness(async () => {
      if (++attempts === 1) throw new TaskAnalysisError("AI_UNAVAILABLE");
      return { kind: "task", task: draft };
    });
    await h.message(undefined, { date: 1796076000 });
    const request = [...h.store.requests.values()][0];
    await h.message("/timezone UTC");
    await h.store.retry(request.id, request.workspace_id, new Date());
    await h.worker.kick();
    await h.worker.idle();
    expect(h.analyze.mock.calls[1][2]).toEqual({ requestedAt: request.requested_at, timezone: "Asia/Tehran" });
    expect(h.store.requests.get(request.id)!.state).toBe("completed");
  });
  it("merges temporary new-group tasks without colliding with the old group's short numbers", async () => {
    const h = await harness();
    await h.message();
    const old = [...h.store.workspaces.values()][0];
    await h.message(undefined, { chatId: -2002 });
    const replacement = [...h.store.records.values()].find((task) => task.workspace_id !== old.id)!;
    await h.message("", { extra: { migrate_to_chat_id: -2002 } });
    expect(h.store.workspaces.size).toBe(1);
    expect(h.store.records.get(replacement.id)).toMatchObject({ workspace_id: old.id, number: 2 });
    await h.message(undefined, { chatId: -2002 });
    expect([...h.store.records.values()].map((task) => task.number).sort()).toEqual([1, 2, 3]);
  });
});

describe("Rich-list escaping and payload budget", () => {
  it("bounds a maximal list even when every title/name/request character expands to an HTML entity", async () => {
    const h = await harness();
    await h.message();
    const sample = [...h.store.records.values()][0];
    const request = [...h.store.requests.values()][0];
    const tasks = Array.from({ length: 20 }, (_, index) => ({
      ...sample,
      number: index + 1,
      title: "&".repeat(160),
      assignee_telegram_id: BigInt(7),
      assignee_name: "&".repeat(255),
      due_at: new Date("2026-12-06T10:00:00Z"),
      due_has_time: true,
    }));
    const requests = Array.from({ length: 10 }, () => ({ ...request, request_text: "&".repeat(1000) }));
    const content = renderRichTaskList(tasks, requests, "America/Argentina/ComodRivadavia", strings.listTitle);
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(32768);
    expect(content.match(/<tg-button /g)).toHaveLength(50);
    expect(content.match(/data="task:show:/g)).toHaveLength(20);
    expect(content.match(/data="task:delete:/g)).toHaveLength(20);
    expect(content.match(/data="task:retry:/g)).toHaveLength(10);
    expect(content).toContain("&amp;&amp;");
  });
});
