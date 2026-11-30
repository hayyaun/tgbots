import { ACTIVE_TASK_STATUSES } from "../../src/taskbot/types";
import { randomUUID } from "node:crypto";
import type { CardAddress, RequestInput, TaskListFilter, TaskStore, WorkspaceInput } from "../../src/taskbot/store";
import type {
  Deadline,
  RequestState,
  Task,
  TaskAssignee,
  TaskDraft,
  TaskRequest,
  TaskPriority,
  TaskStatus,
  Workspace,
} from "../../src/taskbot/types";

// External persistence boundary only. Handlers, queue, domain service and Telegram adapter stay real.
export class MemoryTaskStore implements TaskStore {
  workspaces = new Map<string, Workspace>();
  requests = new Map<string, TaskRequest>();
  records = new Map<string, Task>();
  async ready() {}
  async workspace(input: WorkspaceInput) {
    const existing = [...this.workspaces.values()].find((w) => w.telegram_chat_id === input.telegram_chat_id);
    const row = existing ?? {
      id: randomUUID(),
      tasks_thread_id: null,
      topic_lease_until: null,
      timezone: "Asia/Tehran",
      next_task_number: 1,
      ...input,
    };
    Object.assign(row, input);
    this.workspaces.set(row.id, row);
    return { ...row };
  }
  async setTimezone(id: string, timezone: string) {
    const row = this.workspaces.get(id)!;
    row.timezone = timezone;
    return { ...row };
  }
  async workspaceById(id: string) {
    return this.workspaces.has(id) ? { ...this.workspaces.get(id)! } : null;
  }
  async migrateWorkspace(oldChatId: bigint, input: WorkspaceInput) {
    const old = [...this.workspaces.values()].find((w) => w.telegram_chat_id === oldChatId);
    if (!old) return this.workspace(input);
    const newer = [...this.workspaces.values()].find(
      (w) => w.telegram_chat_id === input.telegram_chat_id && w.id !== old.id,
    );
    if (newer) {
      for (const request of this.requests.values())
        if (request.workspace_id === newer.id) request.workspace_id = old.id;
      const moving = [...this.records.values()]
        .filter((t) => t.workspace_id === newer.id)
        .sort((a, b) => a.number - b.number);
      for (const task of moving) {
        task.workspace_id = old.id;
        task.number = old.next_task_number++;
      }
      old.tasks_thread_id = newer.tasks_thread_id ?? old.tasks_thread_id;
      this.workspaces.delete(newer.id);
    }
    Object.assign(old, input);
    return { ...old };
  }
  async linkTopic(id: string, threadId: number) {
    const row = this.workspaces.get(id)!;
    Object.assign(row, { tasks_thread_id: threadId, topic_lease_until: null });
    return { ...row };
  }
  async claimTopic(id: string, now: Date, until: Date) {
    const row = this.workspaces.get(id)!;
    if (row.tasks_thread_id !== null || (row.topic_lease_until && row.topic_lease_until > now)) return false;
    row.topic_lease_until = until;
    return true;
  }
  async finishTopic(id: string, lease: Date, threadId: number | null) {
    const row = this.workspaces.get(id)!;
    if (row.topic_lease_until?.getTime() !== lease.getTime()) return;
    row.topic_lease_until = null;
    if (threadId !== null) row.tasks_thread_id = threadId;
  }
  async reserve(input: RequestInput) {
    const existing = [...this.requests.values()].find(
      (r) => r.source_chat_id === input.source_chat_id && r.source_message_id === input.source_message_id,
    );
    if (existing) return { request: { ...existing }, created: false };
    const request: TaskRequest = {
      id: randomUUID(),
      ...input,
      initial_assignee_telegram_id: input.initial_assignee_telegram_id ?? null,
      initial_assignee_name: input.initial_assignee_name ?? null,
      state: "pending",
      lease_until: null,
      attempts: 0,
      error_code: null,
      acknowledgement_message_id: null,
    };
    this.requests.set(request.id, request);
    return { request: { ...request }, created: true };
  }
  async request(id: string) {
    return this.requests.has(id) ? { ...this.requests.get(id)! } : null;
  }
  async acknowledge(id: string, messageId: number) {
    this.requests.get(id)!.acknowledgement_message_id = messageId;
  }
  eligible(row: TaskRequest, now: Date) {
    return row.state === "pending" || (row.state === "processing" && (!row.lease_until || row.lease_until <= now));
  }
  async due(now: Date, limit: number) {
    return [...this.requests.values()]
      .filter((r) => this.eligible(r, now))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async claim(id: string, now: Date, until: Date) {
    const row = this.requests.get(id);
    if (!row || !this.eligible(row, now)) return null;
    Object.assign(row, { state: "processing", lease_until: until, attempts: row.attempts + 1, error_code: null });
    return { ...row };
  }
  async finish(id: string, lease: Date, state: RequestState, errorCode?: string) {
    const row = this.requests.get(id)!;
    if (row.state !== "processing" || row.lease_until?.getTime() !== lease.getTime()) return false;
    Object.assign(row, { state, lease_until: null, error_code: errorCode ?? null });
    return true;
  }
  async retry(id: string, workspaceId: string, now: Date) {
    const row = this.requests.get(id);
    if (!row || row.workspace_id !== workspaceId || (row.state !== "failed" && !this.eligible(row, now))) return false;
    Object.assign(row, { state: "pending", lease_until: null, error_code: null });
    return true;
  }
  async task(id: string) {
    return this.records.has(id) ? { ...this.records.get(id)! } : null;
  }
  async taskByRequest(id: string) {
    const row = [...this.records.values()].find((t) => t.request_id === id);
    return row ? { ...row } : null;
  }
  async saveDraft(request: TaskRequest, lease: Date, draft: TaskDraft) {
    const current = this.requests.get(request.id)!;
    if (current.state !== "processing" || current.lease_until?.getTime() !== lease.getTime()) return null;
    const existing = await this.taskByRequest(request.id);
    if (existing) return existing;
    const row: Task = {
      id: randomUUID(),
      request_id: request.id,
      workspace_id: current.workspace_id,
      ...draft,
      status: "todo",
      number: this.workspaces.get(current.workspace_id)!.next_task_number++,
      assignee_telegram_id: current.initial_assignee_telegram_id,
      assignee_name: current.initial_assignee_name,
      overdue_reminded_at: null,
      overdue_reminder_lease_until: null,
      completed_at: null,
      completed_by_telegram_id: null,
      card_chat_id: null,
      card_message_id: null,
      card_thread_id: null,
    };
    this.records.set(row.id, row);
    return { ...row };
  }
  async card(id: string, address: CardAddress) {
    const row = this.records.get(id)!;
    Object.assign(row, address);
    return { ...row };
  }
  async taskByNumber(workspaceId: string, number: number) {
    const row = [...this.records.values()].find((t) => t.workspace_id === workspaceId && t.number === number);
    return row ? { ...row } : null;
  }
  async assign(id: string, assignee: TaskAssignee) {
    const row = this.records.get(id)!;
    Object.assign(row, assignee);
    return { ...row };
  }
  async priority(id: string, priority: TaskPriority) {
    const row = this.records.get(id)!;
    row.priority = priority;
    return { ...row };
  }
  async deadline(id: string, deadline: Deadline) {
    const row = this.records.get(id)!;
    Object.assign(row, deadline, { overdue_reminded_at: null, overdue_reminder_lease_until: null });
    return { ...row };
  }
  async transition(id: string, desired: TaskStatus, actorId: bigint, now: Date) {
    const row = this.records.get(id)!;
    const changed = row.status !== desired;
    if (changed)
      Object.assign(row, {
        status: desired,
        completed_by_telegram_id: desired === "done" ? actorId : null,
        completed_at: desired === "done" ? now : null,
      });
    return { task: { ...row }, changed };
  }
  async remove(id: string, workspaceId: string) {
    const row = this.records.get(id);
    if (!row || row.workspace_id !== workspaceId) return null;
    Object.assign(this.requests.get(row.request_id)!, {
      state: "ignored",
      lease_until: null,
      error_code: "TASK_DELETED",
      request_text: "",
      initial_assignee_telegram_id: null,
      initial_assignee_name: null,
    });
    this.records.delete(id);
    return { ...row };
  }
  async tasks(workspaceId: string, filter: TaskListFilter) {
    const statuses = filter.status ? [filter.status] : filter.all ? null : ACTIVE_TASK_STATUSES;
    return [...this.records.values()]
      .filter(
        (t) =>
          t.workspace_id === workspaceId &&
          (!statuses || statuses.includes(t.status)) &&
          (filter.assigneeId === undefined || t.assignee_telegram_id === filter.assigneeId) &&
          (!filter.overdueAt || (ACTIVE_TASK_STATUSES.includes(t.status) && !!t.due_at && t.due_at < filter.overdueAt)),
      )
      .sort((a, b) => b.number - a.number)
      .slice(0, 20)
      .map((t) => ({ ...t }));
  }
  reminderEligible(task: Task, now: Date) {
    return (
      ACTIVE_TASK_STATUSES.includes(task.status) &&
      !!task.due_at &&
      task.due_at < now &&
      task.assignee_telegram_id !== null &&
      task.overdue_reminded_at === null &&
      (!task.overdue_reminder_lease_until || task.overdue_reminder_lease_until <= now)
    );
  }
  async overdue(now: Date, limit: number) {
    return [...this.records.values()]
      .filter((t) => this.reminderEligible(t, now))
      .sort((a, b) => a.due_at!.getTime() - b.due_at!.getTime())
      .slice(0, limit)
      .map((t) => ({ ...t }));
  }
  async claimReminder(id: string, now: Date, until: Date) {
    const task = this.records.get(id);
    if (!task || !this.reminderEligible(task, now)) return null;
    task.overdue_reminder_lease_until = until;
    return { ...task };
  }
  async finishReminder(id: string, lease: Date, now: Date) {
    const task = this.records.get(id);
    if (!task || task.overdue_reminder_lease_until?.getTime() !== lease.getTime() || task.overdue_reminded_at !== null)
      return false;
    task.overdue_reminded_at = now;
    task.overdue_reminder_lease_until = null;
    return true;
  }
  async failedRequests(workspaceId: string) {
    return [...this.requests.values()]
      .filter((r) => r.workspace_id === workspaceId && r.state === "failed")
      .slice(-10)
      .reverse()
      .map((r) => ({ ...r }));
  }
}
