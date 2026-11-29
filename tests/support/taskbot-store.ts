import { randomUUID } from "node:crypto";
import type { CardAddress, RequestInput, TaskStore, WorkspaceInput } from "../../src/taskbot/store";
import type { RequestState, Task, TaskDraft, TaskRequest, Workspace } from "../../src/taskbot/types";

// External persistence boundary only. Handlers, queue, domain service and Telegram adapter stay real.
export class MemoryTaskStore implements TaskStore {
  workspaces = new Map<string, Workspace>();
  requests = new Map<string, TaskRequest>();
  records = new Map<string, Task>();
  async ready() {}
  async workspace(input: WorkspaceInput) {
    const existing = [...this.workspaces.values()].find((w) => w.telegram_chat_id === input.telegram_chat_id);
    const row = existing ?? { id: randomUUID(), tasks_thread_id: null, topic_lease_until: null, ...input };
    Object.assign(row, input);
    this.workspaces.set(row.id, row);
    return { ...row };
  }
  async workspaceById(id: string) {
    return this.workspaces.has(id) ? { ...this.workspaces.get(id)! } : null;
  }
  async migrateWorkspace(oldChatId: bigint, input: WorkspaceInput) {
    const old = [...this.workspaces.values()].find((w) => w.telegram_chat_id === oldChatId);
    if (!old) return this.workspace(input);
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
      completed: false,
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
  async complete(id: string, desired: boolean, actorId: bigint, now: Date) {
    const row = this.records.get(id)!;
    const changed = row.completed !== desired;
    if (changed)
      Object.assign(row, {
        completed: desired,
        completed_by_telegram_id: desired ? actorId : null,
        completed_at: desired ? now : null,
      });
    return { task: { ...row }, changed };
  }
  async tasks(workspaceId: string, completed: boolean) {
    return [...this.records.values()]
      .filter((t) => t.workspace_id === workspaceId && t.completed === completed)
      .slice(-20)
      .reverse()
      .map((t) => ({ ...t }));
  }
  async failedRequests(workspaceId: string) {
    return [...this.requests.values()]
      .filter((r) => r.workspace_id === workspaceId && r.state === "failed")
      .slice(-10)
      .reverse()
      .map((r) => ({ ...r }));
  }
}
