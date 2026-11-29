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
    db.task.upsert.mockResolvedValue({ id: "task" });
    const request = { id: "request", ...input } as TaskRequest;
    const draft = { title: "کار", description: "توضیح", priority: "normal" as const };
    expect(await store.saveDraft(request, lease, draft)).toEqual({ id: "task" });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.task.upsert).toHaveBeenCalledWith({
      where: { request_id: "request" },
      create: { ...draft, workspace_id: "migrated-workspace", request_id: "request" },
      update: {},
    });
    db.taskRequest.updateMany.mockResolvedValue({ count: 0 });
    db.task.upsert.mockClear();
    expect(await store.saveDraft(request, lease, draft)).toBeNull();
    expect(db.task.upsert).not.toHaveBeenCalled();
  });
  it("updates completion metadata only when the target state changes", async () => {
    const { db, store } = database();
    const now = new Date();
    db.task.updateMany.mockResolvedValue({ count: 0 });
    db.task.findUniqueOrThrow.mockResolvedValue({ completed: true });
    expect(await store.complete("id", true, BigInt(7), now)).toEqual({ changed: false, task: { completed: true } });
    expect(db.task.updateMany).toHaveBeenLastCalledWith({
      where: { id: "id", completed: false },
      data: { completed: true, completed_by_telegram_id: BigInt(7), completed_at: now },
    });
    await store.complete("id", false, BigInt(7), now);
    expect(db.task.updateMany).toHaveBeenLastCalledWith({
      where: { id: "id", completed: true },
      data: { completed: false, completed_by_telegram_id: null, completed_at: null },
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
    db.taskWorkspace.update.mockResolvedValue({ id: "old", telegram_chat_id: -BigInt(2002) });
    const replacement = { telegram_chat_id: -BigInt(2002), title: "Group", is_forum: true };
    expect(await store.migrateWorkspace(-BigInt(1001), replacement)).toEqual({
      id: "old",
      telegram_chat_id: -BigInt(2002),
    });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
    for (const delegate of [db.task, db.taskRequest])
      expect(delegate.updateMany).toHaveBeenCalledWith({
        where: { workspace_id: "new" },
        data: { workspace_id: "old" },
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
    await store.tasks("one", false);
    await store.failedRequests("one");
    await store.retry("request", "one", now);
    expect(db.task.findMany).toHaveBeenCalledWith({
      where: { workspace_id: "one", completed: false },
      orderBy: { created_at: "desc" },
      take: 20,
    });
    expect(db.taskRequest.findMany).toHaveBeenCalledWith({
      where: { workspace_id: "one", state: "failed" },
      orderBy: { created_at: "desc" },
      take: 10,
    });
    expect(db.taskRequest.updateMany.mock.calls[0][0].where).toMatchObject({ id: "request", workspace_id: "one" });
  });
});
