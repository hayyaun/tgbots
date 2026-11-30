import { describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { PrismaTaskStore } from "../src/taskbot/prisma-store";
import type { TaskRequest } from "../src/taskbot/types";

function database() {
  const delegate = () => ({
    create: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  });
  const db = { task: delegate(), taskRequest: delegate(), taskWorkspace: delegate(), $transaction: vi.fn() };
  db.$transaction.mockImplementation(async (action) => action(db));
  return { db, store: new PrismaTaskStore(db as unknown as PrismaClient) };
}
function known(code: string) {
  return new Prisma.PrismaClientKnownRequestError("test", { code, clientVersion: "7.2.0" });
}
const input = {
  workspace_id: "workspace",
  source_chat_id: -BigInt(1001),
  source_message_id: 3,
  source_thread_id: null,
  requested_by_telegram_id: BigInt(7),
  request_text: "کار",
  requested_at: new Date("2026-11-30T10:00:00Z"),
  request_timezone: "Asia/Tehran",
};

describe("TaskouBot public Prisma persistence contracts (no database access)", () => {
  it("deduplicates only a unique-key conflict by original Telegram chat and message", async () => {
    const { db, store } = database();
    db.taskRequest.create.mockRejectedValueOnce(known("P2002"));
    db.taskRequest.findUniqueOrThrow.mockResolvedValue({ id: "existing" });
    expect(await store.reserve(input)).toEqual({ request: { id: "existing" }, created: false });
    expect(db.taskRequest.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { source_chat_id_source_message_id: { source_chat_id: -BigInt(1001), source_message_id: 3 } },
    });
    db.taskRequest.create.mockRejectedValueOnce(known("P2024"));
    await expect(store.reserve(input)).rejects.toMatchObject({ code: "P2024" });
  });
  it("claims pending or expired work atomically and never overwrites an active lease", async () => {
    const { db, store } = database();
    const now = new Date();
    const until = new Date(now.getTime() + 120_000);
    db.taskRequest.updateMany.mockResolvedValue({ count: 0 });
    expect(await store.claim("id", now, until)).toBeNull();
    expect(db.taskRequest.findUnique).not.toHaveBeenCalled();
    expect(db.taskRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "id",
        OR: [{ state: "pending" }, { state: "processing", OR: [{ lease_until: null }, { lease_until: { lte: now } }] }],
      },
      data: { state: "processing", lease_until: until, attempts: { increment: 1 }, error_code: null },
    });
  });
  it("finishes only the processing request owned by the exact lease", async () => {
    const { db, store } = database();
    const lease = new Date();
    db.taskRequest.updateMany.mockResolvedValue({ count: 0 });
    expect(await store.finish("id", lease, "completed")).toBe(false);
    expect(db.taskRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "id", state: "processing", lease_until: lease },
      data: { state: "completed", lease_until: null, error_code: null },
    });
  });
  it("guards drafts with a row lock and uses the current workspace after a concurrent group migration", async () => {
    const { db, store } = database();
    const lease = new Date();
    db.taskRequest.updateMany.mockResolvedValue({ count: 1 });
    db.taskRequest.findUniqueOrThrow.mockResolvedValue({ workspace_id: "migrated-workspace" });
    db.task.create.mockResolvedValue({ id: "task" });
    db.taskWorkspace.update.mockResolvedValue({ next_task_number: 2 });
    const request = { id: "request", ...input } as TaskRequest;
    const draft = {
      title: "کار",
      description: "توضیح",
      priority: "normal" as const,
      due_at: null,
      due_has_time: false,
    };
    expect(await store.saveDraft(request, lease, draft)).toEqual({ id: "task" });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.task.create).toHaveBeenCalledWith({
      data: { ...draft, workspace_id: "migrated-workspace", request_id: "request", number: 1 },
    });
    expect(db.taskWorkspace.update).toHaveBeenCalledWith({
      where: { id: "migrated-workspace" },
      data: { next_task_number: { increment: 1 } },
      select: { next_task_number: true },
    });
    db.taskRequest.updateMany.mockResolvedValue({ count: 0 });
    db.task.create.mockClear();
    expect(await store.saveDraft(request, lease, draft)).toBeNull();
    expect(db.task.create).not.toHaveBeenCalled();
  });
  it("updates completion metadata only when the target state changes", async () => {
    const { db, store } = database();
    const now = new Date();
    db.task.updateMany.mockResolvedValue({ count: 0 });
    db.task.findUniqueOrThrow.mockResolvedValue({ status: "done" });
    expect(await store.transition("id", "done", BigInt(7), now)).toEqual({ changed: false, task: { status: "done" } });
    expect(db.task.updateMany).toHaveBeenLastCalledWith({
      where: { id: "id", status: { not: "done" } },
      data: { status: "done", completed_by_telegram_id: BigInt(7), completed_at: now },
    });
    await store.transition("id", "todo", BigInt(7), now);
    expect(db.task.updateMany).toHaveBeenLastCalledWith({
      where: { id: "id", status: { not: "todo" } },
      data: { status: "todo", completed_by_telegram_id: null, completed_at: null },
    });
  });
  it("does not overwrite an admin's selected topic when a topic-creation lease is stale", async () => {
    const { db, store } = database();
    const lease = new Date();
    await store.finishTopic("workspace", lease, 99);
    expect(db.taskWorkspace.updateMany).toHaveBeenCalledWith({
      where: { id: "workspace", topic_lease_until: lease },
      data: { tasks_thread_id: 99, topic_lease_until: null },
    });
  });
  it("merges concurrent new-group rows into the original workspace in a serializable transaction", async () => {
    const { db, store } = database();
    db.taskWorkspace.findUnique
      .mockResolvedValueOnce({ id: "old", tasks_thread_id: null })
      .mockResolvedValueOnce({ id: "new", tasks_thread_id: 88 });
    db.task.findMany.mockResolvedValue([
      { id: "moving1", number: 1 },
      { id: "moving2", number: 2 },
    ]);
    let next = 5;
    db.taskWorkspace.update.mockImplementation(async (args) =>
      args.data.next_task_number ? { next_task_number: ++next } : { id: "old", telegram_chat_id: -BigInt(2002) },
    );
    const replacement = { telegram_chat_id: -BigInt(2002), title: "Group", is_forum: true };
    expect(await store.migrateWorkspace(-BigInt(1001), replacement)).toEqual({
      id: "old",
      telegram_chat_id: -BigInt(2002),
    });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
    expect(db.taskRequest.updateMany).toHaveBeenCalledWith({
      where: { workspace_id: "new" },
      data: { workspace_id: "old" },
    });
    expect(db.task.update).toHaveBeenNthCalledWith(1, {
      where: { id: "moving1" },
      data: { workspace_id: "old", number: 5 },
    });
    expect(db.task.update).toHaveBeenNthCalledWith(2, {
      where: { id: "moving2" },
      data: { workspace_id: "old", number: 6 },
    });
    expect(db.taskWorkspace.delete).toHaveBeenCalledWith({ where: { id: "new" } });
    expect(db.taskWorkspace.update).toHaveBeenCalledWith({
      where: { id: "old" },
      data: { ...replacement, tasks_thread_id: 88 },
    });
  });
  it("retries only serialization conflicts and bounds recovery attempts", async () => {
    const { db, store } = database();
    db.$transaction.mockRejectedValue(known("P2034"));
    await expect(
      store.migrateWorkspace(-BigInt(1001), { telegram_chat_id: -BigInt(2002), title: "Group", is_forum: false }),
    ).rejects.toMatchObject({ code: "P2034" });
    expect(db.$transaction).toHaveBeenCalledTimes(3);
  });
  it("scopes lists and retries to the current workspace", async () => {
    const { db, store } = database();
    const now = new Date();
    db.taskRequest.updateMany.mockResolvedValue({ count: 0 });
    await store.tasks("one", {});
    await store.failedRequests("one");
    await store.retry("request", "one", now);
    expect(db.task.findMany).toHaveBeenCalledWith({
      where: { workspace_id: "one", status: { in: ["todo", "in_progress", "blocked"] } },
      orderBy: { number: "desc" },
      take: 20,
    });
    expect(db.taskRequest.findMany).toHaveBeenCalledWith({
      where: { workspace_id: "one", state: "failed" },
      orderBy: { created_at: "desc" },
      take: 10,
    });
    expect(db.taskRequest.updateMany.mock.calls[0][0].where).toMatchObject({ id: "request", workspace_id: "one" });
  });
  it("reuses an existing request's task without allocating another short number", async () => {
    const { db, store } = database();
    const lease = new Date();
    db.taskRequest.updateMany.mockResolvedValue({ count: 1 });
    db.taskRequest.findUniqueOrThrow.mockResolvedValue({ workspace_id: "one" });
    db.task.findUnique.mockResolvedValue({ id: "existing", number: 8 });
    expect(
      await store.saveDraft({ id: "request", ...input } as TaskRequest, lease, {
        title: "کار",
        description: "توضیح",
        priority: "normal",
        due_at: null,
        due_has_time: false,
      }),
    ).toEqual({ id: "existing", number: 8 });
    expect(db.taskWorkspace.update).not.toHaveBeenCalled();
    expect(db.task.create).not.toHaveBeenCalled();
  });
  it("ignores the durable request before deletion and scopes permanent removal to its workspace", async () => {
    const { db, store } = database();
    db.task.findUnique.mockResolvedValue({ id: "task", workspace_id: "one", request_id: "request" });
    db.task.deleteMany.mockResolvedValue({ count: 1 });
    expect(await store.remove("task", "other")).toBeNull();
    expect(db.taskRequest.update).not.toHaveBeenCalled();
    expect(await store.remove("task", "one")).toMatchObject({ id: "task" });
    expect(db.taskRequest.update).toHaveBeenCalledWith({
      where: { id: "request" },
      data: {
        state: "ignored",
        lease_until: null,
        error_code: "TASK_DELETED",
        request_text: "",
        initial_assignee_telegram_id: null,
        initial_assignee_name: null,
      },
    });
    expect(db.task.deleteMany).toHaveBeenCalledWith({ where: { id: "task", workspace_id: "one" } });
    expect(db.taskRequest.update.mock.invocationCallOrder[0]).toBeLessThan(
      db.task.deleteMany.mock.invocationCallOrder[0],
    );
  });
  it("aborts the deletion transaction if a concurrent workspace change prevents the row deletion", async () => {
    const { db, store } = database();
    db.task.findUnique.mockResolvedValue({ id: "task", workspace_id: "one", request_id: "request" });
    db.task.deleteMany.mockResolvedValue({ count: 0 });
    await expect(store.remove("task", "one")).rejects.toThrow("TASK_CHANGED");
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
  it("combines mine/status/overdue predicates without overriding the explicit status", async () => {
    const { db, store } = database();
    const now = new Date();
    await store.tasks("one", { status: "blocked", assigneeId: BigInt(7), overdueAt: now });
    expect(db.task.findMany).toHaveBeenCalledWith({
      where: {
        workspace_id: "one",
        status: "blocked",
        assignee_telegram_id: BigInt(7),
        due_at: { lt: now },
        AND: { status: { in: ["todo", "in_progress", "blocked"] } },
      },
      orderBy: { number: "desc" },
      take: 20,
    });
  });
});

describe("TaskouBot durable reminder claims", () => {
  it("does not read or send a reminder after losing its atomic claim", async () => {
    const { db, store } = database();
    db.task.updateMany.mockResolvedValue({ count: 0 });
    expect(await store.claimReminder("task", new Date(), new Date())).toBeNull();
    expect(db.task.findUnique).not.toHaveBeenCalled();
  });
  it("requires an overdue active assigned task and an expired or absent lease", async () => {
    const { db, store } = database();
    const now = new Date();
    const until = new Date(now.getTime() + 120000);
    db.task.updateMany.mockResolvedValue({ count: 1 });
    db.task.findUnique.mockResolvedValue({ id: "task" });
    await store.claimReminder("task", now, until);
    expect(db.task.updateMany).toHaveBeenCalledWith({
      where: {
        id: "task",
        status: { in: ["todo", "in_progress", "blocked"] },
        due_at: { lt: now },
        assignee_telegram_id: { not: null },
        overdue_reminded_at: null,
        OR: [{ overdue_reminder_lease_until: null }, { overdue_reminder_lease_until: { lte: now } }],
      },
      data: { overdue_reminder_lease_until: until },
    });
  });
  it("rejects a stale reminder receipt after deadline reset or lease replacement", async () => {
    const { db, store } = database();
    const lease = new Date();
    const now = new Date();
    db.task.updateMany.mockResolvedValue({ count: 0 });
    expect(await store.finishReminder("task", lease, now)).toBe(false);
    expect(db.task.updateMany).toHaveBeenCalledWith({
      where: { id: "task", overdue_reminder_lease_until: lease, overdue_reminded_at: null },
      data: { overdue_reminded_at: now, overdue_reminder_lease_until: null },
    });
  });
  it("clears reminder eligibility metadata only when changing a deadline", async () => {
    const { db, store } = database();
    const due = { due_at: new Date(), due_has_time: true };
    await store.deadline("task", due);
    expect(db.task.update).toHaveBeenCalledWith({
      where: { id: "task" },
      data: { ...due, overdue_reminded_at: null, overdue_reminder_lease_until: null },
    });
  });
});

describe("Existing task priority updates", () => {
  it("writes only the existing priority field and preserves deadline/reminder metadata", async () => {
    const { db, store } = database();
    await store.priority("task", "urgent");
    expect(db.task.update).toHaveBeenCalledWith({ where: { id: "task" }, data: { priority: "urgent" } });
  });
});
