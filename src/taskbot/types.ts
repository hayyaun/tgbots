export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type RequestState = "pending" | "processing" | "completed" | "failed" | "ignored";

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const ACTIVE_TASK_STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked"];
export interface Deadline {
  due_at: Date | null;
  due_has_time: boolean;
}
export interface TaskAssignee {
  assignee_telegram_id: bigint | null;
  assignee_name: string | null;
}

export interface TaskDraft extends Deadline {
  title: string;
  description: string;
  priority: TaskPriority;
}

export interface Workspace {
  id: string;
  telegram_chat_id: bigint;
  title: string;
  is_forum: boolean;
  tasks_thread_id: number | null;
  topic_lease_until: Date | null;
  timezone: string;
  next_task_number: number;
}

export interface TaskRequest {
  id: string;
  workspace_id: string;
  source_chat_id: bigint;
  source_message_id: number;
  source_thread_id: number | null;
  requested_by_telegram_id: bigint;
  request_text: string;
  requested_at: Date;
  request_timezone: string;
  initial_assignee_telegram_id: bigint | null;
  initial_assignee_name: string | null;
  state: RequestState;
  lease_until: Date | null;
  attempts: number;
  error_code: string | null;
  acknowledgement_message_id: number | null;
}

export interface Task extends TaskDraft, TaskAssignee {
  id: string;
  workspace_id: string;
  request_id: string;
  status: TaskStatus;
  overdue_reminded_at: Date | null;
  overdue_reminder_lease_until: Date | null;
  number: number;
  completed_by_telegram_id: bigint | null;
  completed_at: Date | null;
  card_chat_id: bigint | null;
  card_message_id: number | null;
  card_thread_id: number | null;
}

export type TaskAnalysis = { kind: "task"; task: TaskDraft } | { kind: "not_task"; task: null };
