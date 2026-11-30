import { defaultDeadline } from "./dates";
import { TaskAnalysisError } from "./ai";
import { TaskCardMenus, type TaskCardMenu, type TaskMenuChoice } from "./menus";
import { TASK_PRIORITIES, TASK_STATUSES } from "./types";
import { ResourceLocks } from "./locks";
import type { TaskStore } from "./store";
import { strings } from "./strings";
import { TaskDeliveryError, type TaskTelegram } from "./telegram";
import type { Deadline, Task, TaskAnalysis, TaskAssignee, TaskRequest, TaskStatus, Workspace } from "./types";

export type TaskAnalyzer = (
  input: string,
  signal?: AbortSignal,
  context?: { requestedAt: Date; timezone: string },
) => Promise<TaskAnalysis>;
export type TaskLog = (code: string, metadata: { requestId?: string; taskId?: string }) => void;
const LEASE_MS = 120_000;

export class TaskService {
  private readonly menus = new TaskCardMenus();
  private readonly taskLocks = new ResourceLocks();
  private readonly statusLocks = new ResourceLocks();
  private readonly topicLocks = new ResourceLocks();
  constructor(
    readonly store: TaskStore,
    private readonly telegram: TaskTelegram,
    private readonly analyze: TaskAnalyzer,
    private readonly log: TaskLog = () => {},
  ) {}

  async status(request: TaskRequest, pendingText = strings.creating) {
    return this.statusLocks.run(request.id, async () => {
      try {
        const fresh = await this.store.request(request.id);
        if (!fresh) return;
        const workspace = await this.store.workspaceById(fresh.workspace_id);
        // Old basic-group messages cannot reliably be edited after chat migration.
        if (!workspace || workspace.telegram_chat_id !== fresh.source_chat_id) return;
        let text = fresh.state === "pending" ? pendingText : strings.creating;
        const retry = fresh.state === "pending" || fresh.state === "processing" || fresh.state === "failed";
        if (fresh.state === "ignored")
          text =
            fresh.error_code === "TASK_DELETED"
              ? strings.deleted
              : fresh.error_code === "DUE_CLARIFICATION"
                ? strings.unclearDue
                : strings.ignored;
        if (fresh.state === "completed" || fresh.state === "failed") {
          const task = await this.store.taskByRequest(fresh.id);
          text =
            fresh.state === "completed" && task
              ? strings.created(task.title, task.number)
              : task
                ? strings.deliveryFailed
                : strings.failed;
        }
        const messageId = await this.telegram.acknowledge(fresh, text, retry);
        if (fresh.acknowledgement_message_id === null) await this.store.acknowledge(fresh.id, messageId);
      } catch {
        this.log("ACKNOWLEDGEMENT_FAILED", { requestId: request.id });
      }
    });
  }

  private async destination(workspace: Workspace): Promise<number | null> {
    if (!workspace.is_forum) return null;
    return this.topicLocks.run(workspace.id, async () => {
      const current = await this.store.workspaceById(workspace.id);
      if (!current) throw new TaskDeliveryError("DELIVERY_FAILED");
      if (!current.is_forum) return null;
      if (current.tasks_thread_id !== null) return current.tasks_thread_id;
      const lease = new Date(Date.now() + LEASE_MS);
      if (!(await this.store.claimTopic(current.id, new Date(), lease))) throw new TaskDeliveryError("TOPIC_BUSY");
      try {
        const threadId = await this.telegram.createTopic(current);
        await this.store.finishTopic(current.id, lease, threadId);
        const linked = await this.store.workspaceById(current.id);
        if (linked?.tasks_thread_id === null || !linked) throw new TaskDeliveryError("DELIVERY_FAILED");
        return linked.tasks_thread_id;
      } catch (error) {
        await this.store.finishTopic(current.id, lease, null).catch(() => {});
        throw error;
      }
    });
  }

  private async publishUnlocked(task: Task, workspace: Workspace, changed = false, forceNew = false): Promise<Task> {
    const hadMenu = this.menus.closeTask(task.id);
    if (!forceNew && task.card_chat_id === workspace.telegram_chat_id && task.card_message_id !== null) {
      if (!changed && !hadMenu) return task;
      try {
        await this.telegram.editCard(task, workspace);
        return task;
      } catch {
        // Clear the address so a repeated explicit action can restore a failed card.
        // No API error-text parsing is needed, and no task/answer data is discarded.
        await this.store.card(task.id, { card_chat_id: null, card_message_id: null, card_thread_id: null });
        throw new TaskDeliveryError("DELIVERY_FAILED");
      }
    }
    const threadId = await this.destination(workspace);
    const messageId = await this.telegram.sendCard(workspace, task, threadId);
    return this.store.card(task.id, {
      card_chat_id: workspace.telegram_chat_id,
      card_message_id: messageId,
      card_thread_id: threadId,
    });
  }

  async process(requestId: string, signal?: AbortSignal) {
    const lease = new Date(Date.now() + LEASE_MS);
    const request = await this.store.claim(requestId, new Date(), lease);
    if (!request) return;
    let task: Task | null = null;
    try {
      task = await this.store.taskByRequest(request.id);
      if (signal?.aborted) throw new Error("stopped");
      if (!task) {
        const analysis = await this.analyze(request.request_text, signal, {
          requestedAt: request.requested_at,
          timezone: request.request_timezone,
        });
        if (signal?.aborted) throw new Error("stopped");
        if (analysis.kind === "not_task") {
          if (await this.store.finish(request.id, lease, "ignored")) await this.status(request);
          return;
        }
        task = await this.store.saveDraft(
          request,
          lease,
          analysis.task.due_at === null
            ? { ...analysis.task, ...defaultDeadline(request.requested_at, request.request_timezone) }
            : analysis.task,
        );
        if (!task) return;
      }
      const current = await this.store.request(request.id);
      if (current?.state !== "processing" || current.lease_until?.getTime() !== lease.getTime()) return;
      const workspace = await this.store.workspaceById(current.workspace_id);
      if (!workspace) throw new TaskDeliveryError("DELIVERY_FAILED");
      const savedTask = task;
      await this.taskLocks.run(task.id, async () => {
        if (signal?.aborted) throw new Error("stopped");
        const latest = await this.store.task(savedTask.id);
        if (!latest) throw new TaskDeliveryError("DELIVERY_FAILED");
        await this.publishUnlocked(latest, workspace);
      });
      if (await this.store.finish(request.id, lease, "completed")) await this.status(request);
    } catch (error) {
      if (signal?.aborted) {
        await this.store.finish(request.id, lease, "pending").catch(() => {});
        return;
      }
      if (error instanceof TaskAnalysisError && error.code === "DUE_CLARIFICATION") {
        if (await this.store.finish(request.id, lease, "ignored", error.code)) await this.status(request);
        return;
      }
      if (error instanceof TaskDeliveryError && error.code === "TOPIC_BUSY") {
        await this.store.finish(request.id, lease, "pending");
        return;
      }
      const code =
        error instanceof TaskAnalysisError || error instanceof TaskDeliveryError ? error.code : "PROCESSING_FAILED";
      this.log(code, { requestId: request.id });
      if (await this.store.finish(request.id, lease, "failed", code)) {
        await this.status(request);
      }
    }
  }

  async openEditMenu(id: string, workspace: Workspace, kind: TaskCardMenu["kind"], sourceMessageId?: number) {
    return this.taskLocks.run(id, async () => {
      const task = await this.store.task(id);
      if (!task || task.workspace_id !== workspace.id) return null;
      const current = await this.publishUnlocked(
        task,
        workspace,
        false,
        sourceMessageId !== undefined && sourceMessageId !== task.card_message_id,
      );
      const menu = this.menus.issue(current.id, workspace.id, kind);
      try {
        await this.telegram.editCard(current, workspace, menu);
      } catch {
        this.menus.closeTask(current.id);
        await this.store.card(current.id, { card_chat_id: null, card_message_id: null, card_thread_id: null });
        throw new TaskDeliveryError("DELIVERY_FAILED");
      }
      return current;
    });
  }
  async selectEditMenu(
    token: string,
    workspace: Workspace,
    choice: TaskMenuChoice,
    actorId: bigint,
  ): Promise<"ok" | "expired" | "unavailable"> {
    const pending = this.menus.peek(token);
    if (!pending) return "expired";
    if (pending.workspaceId !== workspace.id) return "unavailable";
    return this.taskLocks.run(pending.taskId, async () => {
      const menu = this.menus.peek(token);
      if (!menu) return "expired";
      const task = await this.store.task(menu.taskId);
      if (!task || task.workspace_id !== workspace.id) {
        this.menus.closeTask(menu.taskId);
        return "unavailable";
      }
      if (menu.expires <= Date.now()) {
        await this.publishUnlocked(task, workspace);
        return "expired";
      }
      if (choice.kind !== "cancel" && choice.kind !== menu.kind) return "expired";
      let current = task;
      let changed = false;
      if (choice.kind === "status") {
        if (!TASK_STATUSES.includes(choice.value)) return "expired";
        const result = await this.store.transition(task.id, choice.value, actorId, new Date());
        current = result.task;
        changed = result.changed;
      } else if (choice.kind === "priority") {
        if (!TASK_PRIORITIES.includes(choice.value)) return "expired";
        changed = task.priority !== choice.value;
        if (changed) current = await this.store.priority(task.id, choice.value);
      }
      await this.publishUnlocked(current, workspace, changed);
      return "ok";
    });
  }
  async setCompleted(id: string, workspace: Workspace, desired: boolean, actorId: bigint) {
    return this.setStatus(id, workspace, desired ? "done" : "todo", actorId);
  }
  async setStatus(id: string, workspace: Workspace, desired: TaskStatus, actorId: bigint) {
    return this.taskLocks.run(id, async () => {
      const previous = await this.store.task(id);
      if (!previous || previous.workspace_id !== workspace.id) return null;
      const result = await this.store.transition(id, desired, actorId, new Date());
      await this.publishUnlocked(result.task, workspace, result.changed);
      return result.task;
    });
  }
  async assign(id: string, workspace: Workspace, assignee: TaskAssignee, claimOnly = false) {
    if (
      (assignee.assignee_telegram_id === null) !== (assignee.assignee_name === null) ||
      (assignee.assignee_telegram_id !== null && assignee.assignee_telegram_id <= BigInt(0)) ||
      (assignee.assignee_name !== null && (!assignee.assignee_name.trim() || [...assignee.assignee_name].length > 255))
    )
      throw new Error("INVALID_ASSIGNEE");
    return this.taskLocks.run(id, async () => {
      const previous = await this.store.task(id);
      if (!previous || previous.workspace_id !== workspace.id) return null;
      if (
        claimOnly &&
        previous.assignee_telegram_id !== null &&
        previous.assignee_telegram_id !== assignee.assignee_telegram_id
      )
        return null;
      const changed =
        previous.assignee_telegram_id !== assignee.assignee_telegram_id ||
        previous.assignee_name !== assignee.assignee_name;
      const task = changed ? await this.store.assign(id, assignee) : previous;
      await this.publishUnlocked(task, workspace, changed);
      return task;
    });
  }
  async setDeadline(id: string, workspace: Workspace, deadline: Deadline) {
    if ((deadline.due_has_time && !deadline.due_at) || (deadline.due_at && !Number.isFinite(deadline.due_at.getTime())))
      throw new Error("INVALID_DEADLINE");
    return this.taskLocks.run(id, async () => {
      const previous = await this.store.task(id);
      if (!previous || previous.workspace_id !== workspace.id) return null;
      const changed =
        previous.due_at?.getTime() !== deadline.due_at?.getTime() || previous.due_has_time !== deadline.due_has_time;
      const task = changed ? await this.store.deadline(id, deadline) : previous;
      await this.publishUnlocked(task, workspace, changed);
      return task;
    });
  }
  async remove(id: string, workspace: Workspace) {
    return this.taskLocks.run(id, async () => {
      const task = await this.store.remove(id, workspace.id);
      if (!task) return null;
      this.menus.closeTask(task.id);
      await this.telegram.removeCard(task).catch(() => {
        this.log("TASK_CARD_REMOVAL_FAILED", { taskId: id });
      });
      const request = await this.store.request(task.request_id);
      if (request) await this.status(request);
      return task;
    });
  }
  async remind(id: string, signal?: AbortSignal) {
    return this.taskLocks.run(id, async () => {
      if (signal?.aborted) return;
      const lease = new Date(Date.now() + LEASE_MS);
      const task = await this.store.claimReminder(id, new Date(), lease);
      if (!task) return;
      try {
        const workspace = await this.store.workspaceById(task.workspace_id);
        if (!workspace || signal?.aborted) return;
        const threadId = await this.destination(workspace);
        if (signal?.aborted || lease.getTime() <= Date.now()) return;
        await this.telegram.remind(workspace, task, threadId);
        if (!(await this.store.finishReminder(task.id, lease, new Date())))
          this.log("OVERDUE_RECEIPT_FAILED", { taskId: task.id });
      } catch {
        this.log("OVERDUE_SEND_FAILED", { taskId: task.id });
      }
    });
  }
  async show(id: string, workspace: Workspace) {
    return this.taskLocks.run(id, async () => {
      const task = await this.store.task(id);
      if (!task || task.workspace_id !== workspace.id) return null;
      return this.publishUnlocked(task, workspace, false, true);
    });
  }
}

export class TaskWorker {
  private timer?: ReturnType<typeof setInterval>;
  private readonly controller = new AbortController();
  private readonly inFlight = new Map<string, Promise<void>>();
  private scanning?: Promise<void>;
  private stopped = false;
  private preferReminders = false;
  constructor(
    private readonly service: TaskService,
    private readonly log: TaskLog = () => {},
  ) {}

  start() {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      void this.kick();
    }, 1000);
    this.timer.unref();
    void this.kick();
  }
  kick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.scanning) return this.scanning;
    const scan = this.scan().catch(() => {
      this.log("QUEUE_READ_FAILED", {});
    });
    this.scanning = scan;
    void scan.finally(() => {
      if (this.scanning === scan) this.scanning = undefined;
    });
    return scan;
  }
  private async scan() {
    const room = 2 - this.inFlight.size;
    if (room <= 0 || this.stopped) return;
    const now = new Date();
    const [requests, reminders] = await Promise.all([
      this.service.store.due(now, room),
      this.service.store.overdue(now, room),
    ]);
    const jobs = [];
    this.preferReminders = !this.preferReminders;
    for (let i = 0; i < room; i++) {
      const request = requests[i]
        ? { key: requests[i].id, run: () => this.service.process(requests[i].id, this.controller.signal) }
        : null;
      const reminder = reminders[i]
        ? {
            key: "reminder:" + reminders[i].id,
            run: () => this.service.remind(reminders[i].id, this.controller.signal),
          }
        : null;
      for (const job of this.preferReminders ? [reminder, request] : [request, reminder]) if (job) jobs.push(job);
    }
    for (const job of jobs) {
      if (this.stopped || this.inFlight.size >= 2) break;
      if (this.inFlight.has(job.key)) continue;
      const work = job
        .run()
        .catch(() => this.log("QUEUE_JOB_FAILED", {}))
        .finally(() => this.inFlight.delete(job.key));
      this.inFlight.set(job.key, work);
    }
  }

  async idle() {
    await this.scanning;
    await Promise.all([...this.inFlight.values()]);
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.controller.abort();
    await this.idle();
  }
}
