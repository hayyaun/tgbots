import { ACTIVE_TASK_STATUSES } from "./types";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { CardAddress, RequestInput, TaskListFilter, TaskStore, WorkspaceInput } from "./store";
import type { Deadline, RequestState, TaskAssignee, TaskDraft, TaskRequest, TaskPriority, TaskStatus } from "./types";

const dueWhere = (now: Date): Prisma.TaskRequestWhereInput => ({
  OR: [{ state: "pending" }, { state: "processing", OR: [{ lease_until: null }, { lease_until: { lte: now } }] }],
});
const overdueWhere = (now: Date): Prisma.TaskWhereInput => ({
  status: { in: ACTIVE_TASK_STATUSES },
  due_at: { lt: now },
  assignee_telegram_id: { not: null },
  overdue_reminded_at: null,
  OR: [{ overdue_reminder_lease_until: null }, { overdue_reminder_lease_until: { lte: now } }],
});
const uniqueConflict = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class PrismaTaskStore implements TaskStore {
  constructor(private readonly db: PrismaClient) {}
  async ready() {
    await this.db.taskWorkspace.findFirst({ select: { id: true, timezone: true, next_task_number: true } });
    await this.db.taskRequest.findFirst({
      select: { initial_assignee_telegram_id: true, initial_assignee_name: true },
    });
    await this.db.task.findFirst({
      select: {
        number: true,
        status: true,
        due_at: true,
        assignee_telegram_id: true,
        overdue_reminded_at: true,
        overdue_reminder_lease_until: true,
      },
    });
  }

  async workspace(input: WorkspaceInput) {
    return this.db.taskWorkspace.upsert({
      where: { telegram_chat_id: input.telegram_chat_id },
      create: input,
      update: { title: input.title, is_forum: input.is_forum },
    });
  }
  async setTimezone(id: string, timezone: string) {
    return this.db.taskWorkspace.update({ where: { id }, data: { timezone } });
  }
  async workspaceById(id: string) {
    return this.db.taskWorkspace.findUnique({ where: { id } });
  }

  async migrateWorkspace(oldChatId: bigint, input: WorkspaceInput) {
    // Telegram can deliver updates for the new group concurrently with migration.
    // Preserve the old workspace identity and merge any newly registered workspace.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.$transaction(
          async (tx) => {
            const old = await tx.taskWorkspace.findUnique({ where: { telegram_chat_id: oldChatId } });
            if (!old)
              return tx.taskWorkspace.upsert({
                where: { telegram_chat_id: input.telegram_chat_id },
                create: input,
                update: input,
              });
            const newer = await tx.taskWorkspace.findUnique({ where: { telegram_chat_id: input.telegram_chat_id } });
            if (newer && newer.id !== old.id) {
              await tx.taskRequest.updateMany({ where: { workspace_id: newer.id }, data: { workspace_id: old.id } });
              const moving = await tx.task.findMany({ where: { workspace_id: newer.id }, orderBy: { number: "asc" } });
              for (const task of moving) {
                const counter = await tx.taskWorkspace.update({
                  where: { id: old.id },
                  data: { next_task_number: { increment: 1 } },
                  select: { next_task_number: true },
                });
                await tx.task.update({
                  where: { id: task.id },
                  data: { workspace_id: old.id, number: counter.next_task_number - 1 },
                });
              }
              await tx.taskWorkspace.delete({ where: { id: newer.id } });
            }
            return tx.taskWorkspace.update({
              where: { id: old.id },
              data: { ...input, tasks_thread_id: newer?.tasks_thread_id ?? old.tasks_thread_id },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034" || attempt >= 2)
          throw error;
      }
    }
  }
  async linkTopic(id: string, threadId: number) {
    return this.db.taskWorkspace.update({
      where: { id },
      data: { tasks_thread_id: threadId, topic_lease_until: null },
    });
  }
  async claimTopic(id: string, now: Date, until: Date) {
    const result = await this.db.taskWorkspace.updateMany({
      where: { id, tasks_thread_id: null, OR: [{ topic_lease_until: null }, { topic_lease_until: { lte: now } }] },
      data: { topic_lease_until: until },
    });
    return result.count === 1;
  }
  async finishTopic(id: string, lease: Date, threadId: number | null) {
    await this.db.taskWorkspace.updateMany({
      where: { id, topic_lease_until: lease },
      data: { ...(threadId === null ? {} : { tasks_thread_id: threadId }), topic_lease_until: null },
    });
  }

  async reserve(input: RequestInput) {
    try {
      return { request: await this.db.taskRequest.create({ data: input }), created: true };
    } catch (error) {
      if (!uniqueConflict(error)) throw error;
      const request = await this.db.taskRequest.findUniqueOrThrow({
        where: {
          source_chat_id_source_message_id: {
            source_chat_id: input.source_chat_id,
            source_message_id: input.source_message_id,
          },
        },
      });
      return { request, created: false };
    }
  }
  async request(id: string) {
    return this.db.taskRequest.findUnique({ where: { id } });
  }
  async acknowledge(id: string, messageId: number) {
    await this.db.taskRequest.update({ where: { id }, data: { acknowledgement_message_id: messageId } });
  }
  async due(now: Date, limit: number) {
    return this.db.taskRequest.findMany({ where: dueWhere(now), orderBy: { created_at: "asc" }, take: limit });
  }
  async claim(id: string, now: Date, until: Date) {
    const result = await this.db.taskRequest.updateMany({
      where: { id, ...dueWhere(now) },
      data: { state: "processing", lease_until: until, attempts: { increment: 1 }, error_code: null },
    });
    return result.count ? this.request(id) : null;
  }
  async finish(id: string, lease: Date, state: RequestState, errorCode?: string) {
    const result = await this.db.taskRequest.updateMany({
      where: { id, state: "processing", lease_until: lease },
      data: { state, lease_until: null, error_code: errorCode ?? null },
    });
    return result.count === 1;
  }
  async retry(id: string, workspaceId: string, now: Date) {
    const result = await this.db.taskRequest.updateMany({
      where: {
        id,
        workspace_id: workspaceId,
        OR: [
          { state: "failed" },
          { state: "pending" },
          { state: "processing", OR: [{ lease_until: null }, { lease_until: { lte: now } }] },
        ],
      },
      data: { state: "pending", lease_until: null, error_code: null },
    });
    return result.count === 1;
  }
  async task(id: string) {
    return this.db.task.findUnique({ where: { id } });
  }
  async taskByRequest(requestId: string) {
    return this.db.task.findUnique({ where: { request_id: requestId } });
  }

  async saveDraft(request: TaskRequest, lease: Date, draft: TaskDraft) {
    return this.db.$transaction(async (tx) => {
      const owned = await tx.taskRequest.updateMany({
        where: { id: request.id, state: "processing", lease_until: lease },
        data: { error_code: null },
      });
      if (!owned.count) return null;
      const current = await tx.taskRequest.findUniqueOrThrow({
        where: { id: request.id },
        select: { workspace_id: true, initial_assignee_telegram_id: true, initial_assignee_name: true },
      });
      const existing = await tx.task.findUnique({ where: { request_id: request.id } });
      if (existing) return existing;
      const counter = await tx.taskWorkspace.update({
        where: { id: current.workspace_id },
        data: { next_task_number: { increment: 1 } },
        select: { next_task_number: true },
      });
      return tx.task.create({
        data: {
          ...draft,
          workspace_id: current.workspace_id,
          request_id: request.id,
          number: counter.next_task_number - 1,
          assignee_telegram_id: current.initial_assignee_telegram_id,
          assignee_name: current.initial_assignee_name,
        },
      });
    });
  }
  async card(id: string, address: CardAddress) {
    return this.db.task.update({ where: { id }, data: address });
  }
  async taskByNumber(workspaceId: string, number: number) {
    return this.db.task.findUnique({ where: { workspace_id_number: { workspace_id: workspaceId, number } } });
  }
  async assign(id: string, assignee: TaskAssignee) {
    return this.db.task.update({ where: { id }, data: assignee });
  }
  async priority(id: string, priority: TaskPriority) {
    return this.db.task.update({ where: { id }, data: { priority } });
  }
  async deadline(id: string, deadline: Deadline) {
    return this.db.task.update({
      where: { id },
      data: { ...deadline, overdue_reminded_at: null, overdue_reminder_lease_until: null },
    });
  }
  async transition(id: string, desired: TaskStatus, actorId: bigint, now: Date) {
    const result = await this.db.task.updateMany({
      where: { id, status: { not: desired } },
      data: {
        status: desired,
        completed_by_telegram_id: desired === "done" ? actorId : null,
        completed_at: desired === "done" ? now : null,
      },
    });
    return { task: await this.db.task.findUniqueOrThrow({ where: { id } }), changed: result.count === 1 };
  }
  async remove(id: string, workspaceId: string) {
    return this.db.$transaction(async (tx) => {
      const task = await tx.task.findUnique({ where: { id } });
      if (!task || task.workspace_id !== workspaceId) return null;
      // Cancel the durable request before deleting its draft, preventing any retry/recovery from resurrecting it.
      await tx.taskRequest.update({
        where: { id: task.request_id },
        data: {
          state: "ignored",
          lease_until: null,
          error_code: "TASK_DELETED",
          request_text: "",
          initial_assignee_telegram_id: null,
          initial_assignee_name: null,
        },
      });
      const deleted = await tx.task.deleteMany({ where: { id, workspace_id: workspaceId } });
      if (!deleted.count) throw new Error("TASK_CHANGED");
      return task;
    });
  }
  async tasks(workspaceId: string, filter: TaskListFilter) {
    return this.db.task.findMany({
      where: {
        workspace_id: workspaceId,
        ...(filter.status ? { status: filter.status } : filter.all ? {} : { status: { in: ACTIVE_TASK_STATUSES } }),
        ...(filter.assigneeId !== undefined ? { assignee_telegram_id: filter.assigneeId } : {}),
        ...(filter.overdueAt
          ? { due_at: { lt: filter.overdueAt }, AND: { status: { in: ACTIVE_TASK_STATUSES } } }
          : {}),
      },
      orderBy: { number: "desc" },
      take: 20,
    });
  }
  async overdue(now: Date, limit: number) {
    return this.db.task.findMany({ where: overdueWhere(now), orderBy: { due_at: "asc" }, take: limit });
  }
  async claimReminder(id: string, now: Date, until: Date) {
    const claimed = await this.db.task.updateMany({
      where: { id, ...overdueWhere(now) },
      data: { overdue_reminder_lease_until: until },
    });
    return claimed.count === 1 ? this.db.task.findUnique({ where: { id } }) : null;
  }
  async finishReminder(id: string, lease: Date, now: Date) {
    const result = await this.db.task.updateMany({
      where: { id, overdue_reminder_lease_until: lease, overdue_reminded_at: null },
      data: { overdue_reminded_at: now, overdue_reminder_lease_until: null },
    });
    return result.count === 1;
  }
  async failedRequests(workspaceId: string) {
    return this.db.taskRequest.findMany({
      where: { workspace_id: workspaceId, state: "failed" },
      orderBy: { created_at: "desc" },
      take: 10,
    });
  }
}
